import type { ArtifactReadLocator } from "@opencorvus-ai/plugin/artifact-catalog"
import {
  assertVisualQaArtifactReadable,
  assertVisualQaEvidence,
  formatVisualQaArtifactLocator,
  visualQaArtifactLocatorKey,
} from "./evidence"
import { VISUAL_QA_MULTI_VIEWPORT_ALIGNMENT_CATEGORY, type VisualReview } from "./schema"

export interface VisualQaOutputToolContext {
  taskID?: string
  projectRoot?: string
  projectID?: string
  referenceParityRequired?: boolean
  requiredReferenceRegions?: string[]
}

function unknownVisualCheckIDs(
  knownCheckIDs: ReadonlyMap<string, VisualReview["check_items"][number]>,
  label: string,
  id: string,
  checkIDs: readonly string[],
): string[] {
  if (checkIDs.length === 0) return [`${label} "${id}" has no check_ids; register a check item and reference it.`]
  const unknown = checkIDs.filter((checkID) => !knownCheckIDs.has(checkID))
  return unknown.length > 0 ? [`${label} "${id}" references unknown check_ids: ${unknown.join(", ")}.`] : []
}

function visualQaEvidenceRefIssues(report: VisualReview): string[] {
  const evidenceByRef = new Map<string, VisualReview["evidence"]>()
  const evidenceRefsByCheckID = new Map<string, Set<string>>()
  for (const row of report.evidence) {
    const key = visualQaArtifactLocatorKey(row.ref)
    const existing = evidenceByRef.get(key) ?? []
    existing.push(row)
    evidenceByRef.set(key, existing)
    for (const checkID of row.check_ids) {
      const refs = evidenceRefsByCheckID.get(checkID) ?? new Set<string>()
      refs.add(key)
      evidenceRefsByCheckID.set(checkID, refs)
    }
  }
  const rows: Array<{
    label: string
    id: string
    refs: readonly ArtifactReadLocator[]
    checkIDs: readonly string[]
  }> = [
    ...report.check_items.map((row) => ({
      label: "check_item",
      id: row.id,
      refs: row.evidence_refs,
      checkIDs: [row.id],
    })),
    ...report.coverage.map((row, index) => ({
      label: "coverage",
      id: `${row.region || "row"}#${index + 1}`,
      refs: row.evidence_refs,
      checkIDs: row.check_ids,
    })),
    ...report.findings.map((row) => ({
      label: "finding",
      id: row.id,
      refs: row.evidence_refs,
      checkIDs: row.check_ids,
    })),
    ...report.production_blockers.map((row) => ({
      label: "production_blocker",
      id: row.id,
      refs: row.evidence_refs,
      checkIDs: row.check_ids,
    })),
    ...report.unresolved_code_module_problems.map((row) => ({
      label: "unresolved_code_module_problem",
      id: row.id,
      refs: row.evidence_refs,
      checkIDs: row.check_ids,
    })),
    ...report.problem_dom_regions.map((row) => ({
      label: "problem_dom_region",
      id: row.id,
      refs: row.evidence_refs,
      checkIDs: row.check_ids,
    })),
    {
      label: "reference_parity",
      id: "reference_comparison_evidence_refs",
      refs: report.reference_parity.reference_comparison_evidence_refs,
      checkIDs: [],
    },
  ]
  const issues: string[] = []
  for (const item of report.check_items) {
    const hasRegisteredEvidenceRow = (evidenceRefsByCheckID.get(item.id)?.size ?? 0) > 0
    if (item.evidence_refs.length === 0 && !hasRegisteredEvidenceRow) {
      issues.push(
        `check_item "${item.id}" has no evidence support; register evidence tied to this check_id or update the check_item with registered evidence_refs.`,
      )
    }
  }
  for (const row of rows) {
    for (const ref of row.refs) {
      const key = visualQaArtifactLocatorKey(ref)
      const display = formatVisualQaArtifactLocator(ref)
      const evidenceRows = evidenceByRef.get(key) ?? []
      if (evidenceRows.length === 0) {
        issues.push(`${row.label} "${row.id}" references unregistered evidence locator: ${display}.`)
        continue
      }
      if (
        row.checkIDs.length > 0 &&
        !evidenceRows.some((evidence) => evidence.check_ids.some((checkID) => row.checkIDs.includes(checkID)))
      ) {
        issues.push(
          `${row.label} "${row.id}" evidence locator ${display} is registered but not tied to its check_ids: ${row.checkIDs.join(", ")}.`,
        )
      }
    }
  }
  return issues
}

export async function visualQaLocatorInputIssues(input: {
  taskID?: string
  rows: readonly { label: string; locator: ArtifactReadLocator }[]
}): Promise<string[]> {
  const issues: string[] = []
  const verified = new Set<string>()
  for (const row of input.rows) {
    const key = visualQaArtifactLocatorKey(row.locator)
    if (verified.has(key)) continue
    try {
      await assertVisualQaArtifactReadable({
        taskID: input.taskID,
        locator: row.locator,
        label: row.label,
      })
      verified.add(key)
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause)
      issues.push(`${row.label} locator ${formatVisualQaArtifactLocator(row.locator)} is invalid: ${detail}`)
    }
  }
  return issues
}

export function pairedLocatorRows(input: {
  label: string
  sourceRefs?: readonly ArtifactReadLocator[]
  evidenceRefs?: readonly ArtifactReadLocator[]
}): Array<{ label: string; locator: ArtifactReadLocator }> {
  return [
    ...(input.sourceRefs ?? []).map((locator) => ({ label: `${input.label} source`, locator })),
    ...(input.evidenceRefs ?? []).map((locator) => ({ label: `${input.label} evidence`, locator })),
  ]
}

type VisualQaViewport = VisualReview["coverage"][number]["viewports"][number]
type VisualQaEvidence = VisualReview["evidence"][number]

const VISUAL_QA_SCREENSHOT_BEARING_EVIDENCE_TYPES = new Set<VisualQaEvidence["type"]>([
  "screenshot",
  "reference_comparison",
  "visual_diff",
])

function visualQaViewportKey(viewport: VisualQaViewport): string {
  const scale = viewport.device_scale_factor ?? 1
  return `${viewport.width}x${viewport.height}@${scale}`
}

function visualQaViewportKeySet(viewports: readonly VisualQaViewport[]): Set<string> {
  return new Set(viewports.map((viewport) => visualQaViewportKey(viewport)))
}

function collectVisualQaViewportKeys(report: VisualReview): Set<string> {
  const keys = new Set<string>()
  const add = (viewport?: VisualQaViewport): void => {
    if (viewport) keys.add(visualQaViewportKey(viewport))
  }
  for (const item of report.check_items) for (const viewport of item.viewports) add(viewport)
  for (const row of report.coverage) for (const viewport of row.viewports) add(viewport)
  for (const row of report.evidence) add(row.viewport)
  for (const row of report.problem_dom_regions) add(row.viewport)
  return keys
}

function visualQaEvidenceRowsForViewport(input: {
  report: VisualReview
  checkIDs: ReadonlySet<string>
  viewportKey: string
}): VisualQaEvidence[] {
  return input.report.evidence.filter((row) => {
    if (!row.viewport) return false
    if (visualQaViewportKey(row.viewport) !== input.viewportKey) return false
    if (!VISUAL_QA_SCREENSHOT_BEARING_EVIDENCE_TYPES.has(row.type)) return false
    return row.check_ids.some((checkID) => input.checkIDs.has(checkID))
  })
}

function visualQaMultiViewportAlignmentIssues(report: VisualReview): string[] {
  const viewportKeys = collectVisualQaViewportKeys(report)
  if (viewportKeys.size <= 1) return []
  const alignmentChecks = report.check_items.filter(
    (item) => item.category === VISUAL_QA_MULTI_VIEWPORT_ALIGNMENT_CATEGORY,
  )
  if (alignmentChecks.length === 0) {
    return [
      `visual QA report covers ${viewportKeys.size} distinct viewports but has no registered check_item with category=${VISUAL_QA_MULTI_VIEWPORT_ALIGNMENT_CATEGORY}.`,
    ]
  }
  const alignmentCheckIDs = new Set(alignmentChecks.map((item) => item.id))
  const alignmentCheckViewportKeys = visualQaViewportKeySet(alignmentChecks.flatMap((item) => item.viewports))
  const alignmentCheckViewportCount = alignmentCheckViewportKeys.size
  const alignmentCoverageRows = report.coverage.filter(
    (row) =>
      row.check_ids.some((checkID) => alignmentCheckIDs.has(checkID)) &&
      visualQaViewportKeySet(row.viewports).size >= 2,
  )
  const hasAlignmentCoverage = alignmentCoverageRows.length > 0
  const issues: string[] = []
  if (alignmentCheckViewportCount < 2) {
    issues.push(
      `multi-viewport alignment check_item must list at least two distinct viewports when the report covers ${viewportKeys.size}.`,
    )
  }
  if (!hasAlignmentCoverage) {
    issues.push("multi-viewport alignment check_item has no coverage row spanning at least two distinct viewports.")
  }
  const scopedViewportKeys = new Set<string>([
    ...alignmentCheckViewportKeys,
    ...alignmentCoverageRows.flatMap((row) => [...visualQaViewportKeySet(row.viewports)]),
  ])
  for (const viewportKey of [...scopedViewportKeys].sort()) {
    const evidenceRows = visualQaEvidenceRowsForViewport({ report, checkIDs: alignmentCheckIDs, viewportKey })
    if (evidenceRows.length === 0) {
      issues.push(
        `multi-viewport alignment check_item lacks screenshot-bearing evidence for viewport ${viewportKey}; layout-geometry is diagnostic only and cannot satisfy cross-viewport visual acceptance.`,
      )
    }
  }
  return issues
}

export async function visualQaToolResultAcceptanceIssues(
  report: VisualReview,
  context: VisualQaOutputToolContext,
): Promise<string[]> {
  const issues: string[] = []
  const readable = new Map<string, Promise<void>>()
  const verifyReadable = (locator: ArtifactReadLocator, label: string): Promise<void> => {
    const key = visualQaArtifactLocatorKey(locator)
    const existing = readable.get(key)
    if (existing) return existing
    const check = assertVisualQaArtifactReadable({
      taskID: context.taskID,
      locator,
      label,
    })
    readable.set(key, check)
    return check
  }
  const allLocatorRows: Array<{ label: string; locator: ArtifactReadLocator }> = [
    ...report.check_items.flatMap((row) => [
      ...row.source_refs.map((locator) => ({ label: `check_item "${row.id}" source`, locator })),
      ...row.evidence_refs.map((locator) => ({ label: `check_item "${row.id}" evidence`, locator })),
    ]),
    ...report.coverage.flatMap((row, index) => [
      ...row.source_refs.map((locator) => ({ label: `coverage "${row.region}#${index + 1}" source`, locator })),
      ...row.evidence_refs.map((locator) => ({
        label: `coverage "${row.region}#${index + 1}" evidence`,
        locator,
      })),
    ]),
    ...report.findings.flatMap((row) => [
      ...row.source_refs.map((locator) => ({ label: `finding "${row.id}" source`, locator })),
      ...row.evidence_refs.map((locator) => ({ label: `finding "${row.id}" evidence`, locator })),
    ]),
    ...report.production_blockers.flatMap((row) => [
      ...row.source_refs.map((locator) => ({ label: `production_blocker "${row.id}" source`, locator })),
      ...row.evidence_refs.map((locator) => ({ label: `production_blocker "${row.id}" evidence`, locator })),
    ]),
    ...report.unresolved_code_module_problems.flatMap((row) =>
      row.evidence_refs.map((locator) => ({
        label: `unresolved_code_module_problem "${row.id}" evidence`,
        locator,
      })),
    ),
    ...report.problem_dom_regions.flatMap((row) => [
      ...row.evidence_refs.map((locator) => ({ label: `problem_dom_region "${row.id}" evidence`, locator })),
      ...row.annotated_evidence_refs.map((locator) => ({
        label: `problem_dom_region "${row.id}" annotated evidence`,
        locator,
      })),
    ]),
    ...report.reference_parity.reference_comparison_evidence_refs.map((locator) => ({
      label: "reference parity comparison evidence",
      locator,
    })),
  ]
  for (const { label, locator } of allLocatorRows) {
    try {
      await verifyReadable(locator, label)
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause)
      issues.push(`${label} locator ${formatVisualQaArtifactLocator(locator)} is invalid: ${detail}`)
    }
  }
  for (const row of report.evidence) {
    try {
      await assertVisualQaEvidence({
        taskID: context.taskID,
        type: row.type,
        viewport: row.viewport,
        locator: row.ref,
        requirePassed: report.accepted === true,
      })
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause)
      issues.push(
        `visual QA ${row.type} evidence locator ${formatVisualQaArtifactLocator(row.ref)} is invalid: ${detail}`,
      )
    }
  }
  return [...new Set(issues)]
}

export function visualQaCheckGraphIssues(report: VisualReview, context: VisualQaOutputToolContext): string[] {
  const issues: string[] = []
  if (report.check_items.length === 0) {
    issues.push("visual QA report has no registered check_items; register each inspected region/problem first.")
    return issues
  }
  const checkByID = new Map(report.check_items.map((item) => [item.id, item]))
  const unresolvedCheckIDs = report.check_items
    .filter((item) => item.status === "failed" || item.status === "inconclusive")
    .map((item) => item.id)
  if (report.accepted && unresolvedCheckIDs.length > 0) {
    issues.push(`accepted=true was recorded with failed/inconclusive check_items: ${unresolvedCheckIDs.join(", ")}.`)
  }
  const checkRows: Array<{ label: string; id: string; checkIDs: string[] }> = [
    ...report.coverage.map((row, index) => ({
      label: "coverage",
      id: `${row.region || "row"}#${index + 1}`,
      checkIDs: row.check_ids,
    })),
    ...report.evidence.map((row) => ({
      label: "evidence",
      id: formatVisualQaArtifactLocator(row.ref),
      checkIDs: row.check_ids,
    })),
    ...report.findings.map((row) => ({ label: "finding", id: row.id, checkIDs: row.check_ids })),
    ...report.production_blockers.map((row) => ({
      label: "production_blocker",
      id: row.id,
      checkIDs: row.check_ids,
    })),
    ...report.problem_dom_regions.map((row) => ({
      label: "problem_dom_region",
      id: row.id,
      checkIDs: row.check_ids,
    })),
    ...report.unresolved_code_module_problems.map((row) => ({
      label: "unresolved_code_module_problem",
      id: row.id,
      checkIDs: row.check_ids,
    })),
  ]
  for (const row of checkRows) issues.push(...unknownVisualCheckIDs(checkByID, row.label, row.id, row.checkIDs))
  issues.push(...visualQaEvidenceRefIssues(report))
  for (const blocker of report.production_blockers) {
    const linked = blocker.check_ids.map((checkID) => checkByID.get(checkID)).filter((item) => item !== undefined)
    if (linked.length > 0 && linked.every((item) => item.status === "passed")) {
      issues.push(
        `production_blocker "${blocker.id}" references only passed check_items; blockers require a failed or inconclusive check.`,
      )
    }
  }
  issues.push(...visualQaMultiViewportAlignmentIssues(report))
  const requiredRegions = new Set(context.requiredReferenceRegions ?? [])
  if (context.referenceParityRequired === true) {
    for (const key of requiredRegions) {
      const hasCheck = report.check_items.some((item) => item.reference_region_key === key)
      if (!hasCheck) {
        issues.push(
          `reference parity required region ${key} has no registered check_item with reference_region_key=${key}.`,
        )
      }
    }
  }
  return issues
}
