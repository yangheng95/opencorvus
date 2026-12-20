import fs from "node:fs/promises"
import { createFrontendComparison, verifyFrontendComparison } from "./evidence"
import path from "node:path"
import {
  type CapturedVisualEvidence,
  FrontendVisualEvidenceCaptureToolInputSchema,
  RenderedSkeletonPreviewArtifactSchema,
  CapturedVisualEvidenceSchema,
  FrontendRenderReviewCaptureToolInputSchema,
  FrontendReferenceComparisonCaptureToolInputSchema,
} from "../schema"
import {
  renderVisualHtmlSkeletonScreenshotForValidation,
  FrontendVisualEvidencePageValidationError,
  frontendVisualEvidencePageValidationFailureResult,
  frontendVisualEvidenceToolchainFailureResult,
} from "./capture"
import { FrontendCaptureMaterializerInput } from "./model"
import { z } from "zod"
import {
  resolveEvidenceArtifactPath,
  verifiedEvidenceOutputPath,
  verifyEvidenceFile,
  isDecodedRasterImageFile,
} from "./files"
import { Filesystem } from "@/util/filesystem"
import { createHash } from "node:crypto"
import { tool } from "ai"
import { bindStageToolMaterializer } from "@/agent/stage-tool-materializer"

export function materializeFrontendCaptureVisualEvidenceTool(
  raw: Record<string, unknown>,
  onEvidence?: (evidence: CapturedVisualEvidence) => void,
  dependencies: {
    renderScreenshot?: typeof renderVisualHtmlSkeletonScreenshotForValidation
  } = {},
) {
  const context = FrontendCaptureMaterializerInput.parse(raw)
  const mode = context.mode
  const artifactRoot = path.resolve(context.artifactRoot)
  const workspaceRoot = path.resolve(context.workspaceRoot)
  const processIdentity = Object.freeze({ taskID: context.taskID, cwd: workspaceRoot })
  const execute = async (input: z.infer<typeof FrontendVisualEvidenceCaptureToolInputSchema>): Promise<string> => {
    if (mode === "greenfield_original" && input.kind !== "render_review") {
      return "Error: greenfield_original canonical capture accepts only kind=render_review and does not require external visual authority."
    }
    if (mode === "reference_parity" && input.kind !== "reference_comparison") {
      return "Error: reference_parity canonical capture requires kind=reference_comparison with declared source-reference evidence."
    }
    const rootInput = { artifactRoot, artifactRootRelative: context.artifactRootRelative }
    const entrypoint = resolveEvidenceArtifactPath(rootInput, input.rendered_entrypoint, "visual-html-skeleton")
    const screenshot = resolveEvidenceArtifactPath(rootInput, input.screenshot_artifact, "visual-html-skeleton")
    if (!entrypoint || !entrypoint.relativePath.endsWith(".html")) {
      return "Error: rendered_entrypoint must resolve to an HTML file under the task visual-html-skeleton artifact root."
    }
    if (!screenshot || !RenderedSkeletonPreviewArtifactSchema.safeParse(screenshot.relativePath).success) {
      return "Error: screenshot_artifact must resolve to a rendered screenshot path under the task visual-html-skeleton artifact root."
    }
    const outputPath = verifiedEvidenceOutputPath(artifactRoot, screenshot.absolutePath)
    if (!outputPath)
      return "Error: screenshot_artifact output parent must resolve inside the Task visual-html-skeleton root."
    const verifiedEntrypoint = verifyEvidenceFile(artifactRoot, entrypoint, "visual-html-skeleton")
    if (!verifiedEntrypoint) {
      return "Error: rendered_entrypoint is not a readable file under the real visual-html-skeleton artifact root."
    }
    let verifiedSourceReference: string | undefined
    if (input.kind === "reference_comparison") {
      const sourceReference = resolveEvidenceArtifactPath(rootInput, input.source_reference_artifact)
      verifiedSourceReference = sourceReference ? verifyEvidenceFile(artifactRoot, sourceReference) : undefined
      if (!verifiedSourceReference || !(await isDecodedRasterImageFile(verifiedSourceReference))) {
        return "Error: source_reference_artifact must resolve to a readable raster image under the real task artifact root."
      }
    }
    if (verifiedSourceReference) {
      const existingScreenshot = verifyEvidenceFile(artifactRoot, screenshot, "visual-html-skeleton")
      if (
        existingScreenshot === verifiedSourceReference ||
        path.resolve(outputPath) === path.resolve(verifiedSourceReference)
      ) {
        return "Error: screenshot_artifact must have a distinct path from the declared source_reference_artifact."
      }
    }
    let rendered: Buffer
    try {
      rendered = await (dependencies.renderScreenshot ?? renderVisualHtmlSkeletonScreenshotForValidation)({
        processIdentity,
        entrypointFile: verifiedEntrypoint,
        viewport: { width: input.viewport.width, height: input.viewport.height },
        captureMode: input.capture_mode,
        locationHash: input.location_hash,
      })
    } catch (error) {
      if (error instanceof FrontendVisualEvidencePageValidationError) {
        return frontendVisualEvidencePageValidationFailureResult(error)
      }
      return frontendVisualEvidenceToolchainFailureResult(error)
    }
    if (verifiedEvidenceOutputPath(artifactRoot, screenshot.absolutePath) !== outputPath) {
      return "Error: screenshot_artifact output parent changed during rendering."
    }
    await Filesystem.writeAtomic(outputPath, rendered)
    const screenshotSha256 = createHash("sha256").update(rendered).digest("hex")
    const base = {
      id: input.id,
      render_target: "visual-html-skeleton" as const,
      rendered_entrypoint: input.rendered_entrypoint,
      screenshot_artifact: input.screenshot_artifact,
      renderer: "node_playwright_static_file" as const,
      viewport: input.viewport,
      location_hash: input.location_hash,
      capture_mode: input.capture_mode,
      screenshot_sha256: screenshotSha256,
      review_status: "unreviewed",
    }
    let evidence: CapturedVisualEvidence
    if (input.kind === "render_review") {
      evidence = CapturedVisualEvidenceSchema.parse({ ...base, kind: input.kind })
    } else {
      const comparison = await createFrontendComparison(
        { path: input.source_reference_artifact, bytes: await fs.readFile(verifiedSourceReference!) },
        { path: input.screenshot_artifact, bytes: rendered },
        input.viewport,
      )
      const manifest = resolveEvidenceArtifactPath(rootInput, comparison.path, "visual-html-skeleton")
      const target = manifest && verifiedEvidenceOutputPath(artifactRoot, manifest.absolutePath)
      if (!target) return "Error: comparison manifest output must remain inside the Task visual-html-skeleton root."
      await Filesystem.writeAtomic(target, comparison.bytes)
      verifyFrontendComparison(comparison, {
        path: comparison.path,
        sha256: comparison.sha256,
        bytes: await fs.readFile(target),
      })
      evidence = CapturedVisualEvidenceSchema.parse({
        ...base,
        kind: input.kind,
        source_reference_artifact: input.source_reference_artifact,
        source_reference_sha256: comparison.manifest.source.sha256,
        diff_artifact: comparison.path,
        diff_sha256: comparison.sha256,
      })
    }
    onEvidence?.(evidence)
    return JSON.stringify({ ok: true, evidence })
  }
  const runtimeTool =
    mode === "greenfield_original"
      ? tool({
          description:
            "Render a visual-html-skeleton entrypoint with the canonical task-scoped Node/Playwright browser, atomically write the screenshot artifact, derive its SHA-256 digest, and record an unreviewed render_review. Inspect the screenshot before calling update_frontend_visual_evidence.",
          inputSchema: FrontendRenderReviewCaptureToolInputSchema,
          execute: async (value) => execute(FrontendRenderReviewCaptureToolInputSchema.parse(value)),
        })
      : tool({
          description:
            "Render a visual-html-skeleton entrypoint with the canonical task-scoped Node/Playwright browser, atomically write the screenshot artifact, derive its SHA-256 digest, and record an unreviewed reference_comparison. Inspect the capture and reference before calling update_frontend_visual_evidence.",
          inputSchema: FrontendReferenceComparisonCaptureToolInputSchema,
          execute: async (value) => execute(FrontendReferenceComparisonCaptureToolInputSchema.parse(value)),
        })
  return bindStageToolMaterializer(runtimeTool, { id: "frontend-design.capture-visual-evidence", input: context })
}
