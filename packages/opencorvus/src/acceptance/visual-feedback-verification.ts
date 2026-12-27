import { browserPreviewVerificationLevel } from "@/browser-preview/persist.schema"
import z from "zod"
import { artifactReadLocatorKey } from "@opencorvus-ai/plugin/artifact-read-locator-key"
import { browserPreviewRegionIdentityKey } from "@/browser-preview/region-schema"
import { BrowserPreviewViewportID } from "@/browser-preview/viewport"
import type { EngineArtifactLocator } from "@opencorvus-ai/plugin/artifact-catalog"
import type { PersistedBrowserPreviewEvidence } from "@/browser-preview/persist"
import { visualQaReferenceParityBlockerIssues } from "@/visual-qa/acceptance-semantics"
import type { VisualReviewArtifact } from "@/visual-qa/persist"

const ReferenceComparisonContentMetricsSchema = z
  .object({
    content_pixel_ratio: z.number().finite().nonnegative(),
    unique_color_count: z.number().finite().int().nonnegative(),
  })
  .strict()

const ReferenceComparisonCaptureSchema = z
  .object({
    operation: z.literal("reference-comparison").optional(),
    region: z
      .object({
        region_id: z.string().min(1),
        viewport_id: BrowserPreviewViewportID,
        state_id: z.string().min(1),
        crop_intent: z.string().min(1).optional(),
        source_bbox: z
          .object({
            x: z.number().finite().nonnegative(),
            y: z.number().finite().nonnegative(),
            width: z.number().finite().positive(),
            height: z.number().finite().positive(),
          })
          .strict()
          .optional(),
        source_image_size: z
          .object({
            width: z.number().finite().positive(),
            height: z.number().finite().positive(),
          })
          .strict()
          .optional(),
        visual: z
          .object({
            dimensions_match: z.boolean(),
            total_pixels: z.number().finite().positive(),
          })
          .passthrough()
          .optional(),
        coverage: z
          .object({
            implementation_matches_source_size: z.boolean(),
          })
          .passthrough()
          .optional(),
        content: z
          .object({
            source: ReferenceComparisonContentMetricsSchema,
            implementation: ReferenceComparisonContentMetricsSchema,
          })
          .strict()
          .optional(),
      })
      .passthrough(),
  })
  .passthrough()

export type VisualFeedbackVerificationArtifactRow = {
  id: string
  kind: string
  task_id: string
  payload: unknown
  time_created: number
}

export type VisualFeedbackVerificationEvidenceReader<Row extends VisualFeedbackVerificationArtifactRow> = Readonly<{
  engineArtifactByLocator(input: { taskID: string; locator: EngineArtifactLocator }): Row
  sessionMessages(sessionID: string): Promise<
    readonly {
      info: { id: string }
      parts: readonly {
        id: string
        type: string
        tool?: string
        callID?: string
        state?: { status: string; input?: unknown }
      }[]
    }[]
  >
  browserPreviewEvidence(input: {
    projectRoot: string
    row: Row
  }): Promise<{ evidence: PersistedBrowserPreviewEvidence; bytesByRole: ReadonlyMap<string, Buffer> }>
}>

/**
 * Why one visual-feedback check rejected the verification.
 *
 * The verdict used to be a bare `string[]` whose only consumer collapsed it to
 * 0 or 1, so "the source artifact could not be read" and "the rendered crop is
 * blank" were indistinguishable downstream. The code names which family of
 * gate rejected it; the detail stays human-readable.
 */
const VISUAL_FEEDBACK_VERIFICATION_ISSUE_CODES = [
  /** A fact points at a different task, target, artifact kind, or call identity. */
  "identity_mismatch",
  /** A required declaration, capture, or metric is absent. */
  "evidence_missing",
  /** Evidence exists but could not be read, or its bytes no longer match. */
  "evidence_unreadable",
  /** Evidence read cleanly and the check itself did not pass. */
  "verdict_failed",
  /** Carried through from the verification fact's own contract issues. */
  "contract_failed",
] as const

type VisualFeedbackVerificationIssueCode = (typeof VISUAL_FEEDBACK_VERIFICATION_ISSUE_CODES)[number]

export type VisualFeedbackVerificationIssue = {
  code: VisualFeedbackVerificationIssueCode
  detail: string
}

export async function validateVisualFeedbackVerification<Row extends VisualFeedbackVerificationArtifactRow>(input: {
  artifact: VisualReviewArtifact
  projectRoot: string
  expectedTaskID: string
  reader: VisualFeedbackVerificationEvidenceReader<Row>
}): Promise<{ passing: boolean; issues: VisualFeedbackVerificationIssue[]; summaries: string[] }> {
  const { reader } = input
  const issues: VisualFeedbackVerificationIssue[] = []
  const note = (code: VisualFeedbackVerificationIssueCode, detail: string) => issues.push({ code, detail })
  const summaries: string[] = []
  const { artifact } = input
  const { review, session_id, final_message_id, judgment_tool } = artifact.payload
  const parity = review.reference_parity
  summaries.push(
    `visual_review=${artifact.id} session=${session_id} final_message=${final_message_id} accepted=${review.accepted} ${review.summary ?? ""}`,
  )
  if (artifact.taskID !== input.expectedTaskID) note("identity_mismatch", "Visual review belongs to another Task")
  if (review.accepted !== true) note("verdict_failed", "Visual review was not accepted")
  const recordedCompleteness = new Set(artifact.payload.completeness_findings)
  for (const detail of artifact.payload.completeness_findings) note("contract_failed", detail)
  for (const detail of visualQaReferenceParityBlockerIssues(review)) {
    if (!recordedCompleteness.has(detail)) note("contract_failed", detail)
  }
  if (review.production_blockers.length || parity.blocker_ids.length || parity.missing_regions.length)
    note("verdict_failed", "Visual review records unresolved production blockers or regions")
  const messages = await reader.sessionMessages(session_id)
  if (!messages.some((message) => message.info.id === final_message_id)) {
    note(
      "evidence_missing",
      `verification ${artifact.id} final message ${final_message_id} was not found in Visual QA Session ${session_id}`,
    )
  }
  if (!judgment_tool) {
    note("evidence_missing", "Visual review requires a completed judgment tool call")
  } else {
    const message = messages.find((message) => message.info.id === judgment_tool.message_id)
    const part = message?.parts.find((part) => part.id === judgment_tool.part_id)
    if (
      part?.type !== "tool" ||
      part.tool !== "update_visual_qa_judgment" ||
      part.callID !== judgment_tool.call_id ||
      part.state?.status !== "completed"
    ) {
      note("identity_mismatch", "Recorded judgment call does not resolve to a completed Visual QA judgment")
    } else {
      const judgment = z.object({ accepted: z.boolean(), summary: z.string() }).safeParse(part.state.input)
      if (!judgment.success || judgment.data.accepted !== review.accepted || judgment.data.summary !== review.summary)
        note("identity_mismatch", "Judgment input differs from the persisted Visual QA review")
    }
  }
  const references = parity.reference_comparison_evidence_refs
  if (parity.required && (!references.length || !parity.required_regions.length))
    note("evidence_missing", "Required reference comparison evidence or regions are missing")
  const previews = new Map<string, { locator: EngineArtifactLocator; type: string }>()
  for (const item of review.evidence) {
    if (!["reference_comparison", "screenshot", "visual_diff"].includes(item.type)) continue
    if (item.ref.source !== "engine_artifact") note("identity_mismatch", `Invalid ${item.type} preview locator`)
    else previews.set(artifactReadLocatorKey(item.ref), { locator: item.ref, type: item.type })
  }
  for (const locator of references)
    previews.set(artifactReadLocatorKey(locator), { locator, type: "reference_comparison" })
  if (!previews.size) note("evidence_missing", "Visual review has no Browser Preview evidence")
  let target: string | undefined
  const coveredRegions = new Set<string>()
  for (const { locator, type } of previews.values()) {
    const ref = `browser_preview_evidence:${JSON.stringify(locator)}`
    let evidence: PersistedBrowserPreviewEvidence | undefined
    let evidenceBytes: ReadonlyMap<string, Buffer> | undefined
    try {
      const row = reader.engineArtifactByLocator({
        taskID: input.expectedTaskID,
        locator,
      })
      if (row.kind !== "browser_preview_evidence") {
        note("identity_mismatch", `${ref}: resolved kind ${row.kind}, expected browser_preview_evidence`)
        continue
      }
      const loaded = await reader.browserPreviewEvidence({
        projectRoot: input.projectRoot,
        row,
      })
      evidence = loaded.evidence
      evidenceBytes = loaded.bytesByRole
    } catch (error) {
      note("evidence_unreadable", `${ref}: ${error instanceof Error ? error.message : String(error)}`)
      continue
    }
    if (!evidence) {
      note("evidence_unreadable", `${ref}: browser_preview_evidence row was not found for task ${input.expectedTaskID}`)
      continue
    }
    if (browserPreviewVerificationLevel(evidence) === "interaction-observation") {
      note("verdict_failed", `${ref}: interaction observation requires separate page verification`)
      continue
    }
    summaries.push(`${ref}: ${evidence.operationKind} status=${evidence.status} ${evidence.summary}`)
    target ??= evidence.targetID
    if (target !== evidence.targetID) note("identity_mismatch", `${ref}: inconsistent preview target`)
    if (evidence.status !== "passed") note("verdict_failed", `${ref}: status=${evidence.status}`)
    if (type === "screenshot") {
      if (evidence.operationKind !== "preview-capture" || !evidenceBytes.has("capture"))
        note("identity_mismatch", `${ref}: expected preview capture`)
      continue
    }
    if (type === "visual_diff" && evidence.operationKind === "scroll-slice-comparison") continue
    if (evidence.operationKind !== "reference-comparison") {
      note("identity_mismatch", `${ref}: expected reference-comparison`)
      continue
    }
    for (const role of ["source_crop", "implementation_crop", "side_by_side"]) {
      if (!evidenceBytes.has(role)) note("evidence_missing", `${ref}: missing ${role}`)
    }
    const capture = validateReferenceComparisonCapture(evidence, ref)
    issues.push(...capture.issues)
    if (
      capture.regionKey &&
      references.some((item) => artifactReadLocatorKey(item) === artifactReadLocatorKey(locator))
    )
      coveredRegions.add(capture.regionKey)
  }

  for (const requiredRegion of parity.required_regions) {
    if (!coveredRegions.has(requiredRegion)) {
      note("verdict_failed", `required reference region lacks passed reference-comparison evidence: ${requiredRegion}`)
    }
  }

  return { passing: issues.length === 0, issues, summaries }
}

function validateReferenceComparisonCapture(
  evidence: PersistedBrowserPreviewEvidence,
  ref: string,
): { regionKey?: string; issues: VisualFeedbackVerificationIssue[] } {
  const issues: VisualFeedbackVerificationIssue[] = []
  const note = (code: VisualFeedbackVerificationIssueCode, detail: string) => issues.push({ code, detail })
  const parsed = ReferenceComparisonCaptureSchema.safeParse(evidence.capture)
  if (!parsed.success) {
    return {
      issues: [
        {
          code: "evidence_missing",
          detail: `${ref}: missing structured reference-comparison capture with region, source bbox, coverage, visual, and content metrics`,
        },
      ],
    }
  }
  const region = parsed.data.region
  const regionKey = browserPreviewRegionIdentityKey(region)
  if (
    region.region_id !== evidence.regionID ||
    region.state_id !== evidence.stateID ||
    region.viewport_id !== evidence.viewportID
  )
    note("identity_mismatch", `${ref}: comparison capture region differs from the evidence envelope`)
  if (!region.source_bbox) note("evidence_missing", `${ref}: missing source_bbox`)
  if (!region.source_image_size) note("evidence_missing", `${ref}: missing source_image_size`)
  if (!region.coverage?.implementation_matches_source_size) {
    note("verdict_failed", `${ref}: implementation crop does not match source size`)
  }
  if (!region.visual?.dimensions_match || region.visual.total_pixels <= 0) {
    note("evidence_missing", `${ref}: missing valid visual dimensions metrics`)
  }
  if (!region.content) {
    note("evidence_missing", `${ref}: missing source and implementation content metrics`)
    return { regionKey, issues }
  }
  if (
    region.content.source.content_pixel_ratio >= 0.002 &&
    region.content.implementation.content_pixel_ratio <= 0.0001
  ) {
    note("verdict_failed", `${ref}: implementation content metrics indicate a blank crop`)
  }
  if (region.content.source.unique_color_count >= 3 && region.content.implementation.unique_color_count <= 1) {
    note("verdict_failed", `${ref}: implementation unique color count indicates a monochrome blank crop`)
  }
  return { regionKey, issues }
}
