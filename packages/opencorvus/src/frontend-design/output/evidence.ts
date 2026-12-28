import fs from "node:fs"
import { sameFileIdentity } from "@/task-artifact/file-digest"
import { isDeepStrictEqual } from "node:util"
import { evaluateTrueSizeRegionVisual, withVisualComparison } from "@/browser-preview/visual/evaluate"
import {
  sharp,
  type VisualEvidenceValidationDiagnostic,
  type VisualEvidenceValidationResult,
  type VisualEvidenceCaptureMode,
  type RenderedEntrypointScreenshotHashResult,
} from "./model"
import {
  FrontendComparisonManifest,
  type VisualValidationEvidence,
  type FrontendDesignPayload,
  RenderedSkeletonPreviewArtifactSchema,
  VisualValidationDiffArtifactSchema,
} from "../schema"
import { type FrontendSnapshotContext } from "./snapshot-context"
import { normalizeReportPath } from "./draft"
import { resolveEvidenceArtifactPath, verifyEvidenceFile, isDecodedRasterImageFile, sha256File } from "./files"
import { createHash } from "node:crypto"

type ComparisonImage = { path: string; bytes: Buffer }

export async function createFrontendComparison(
  source: ComparisonImage,
  rendered: ComparisonImage,
  viewport: VisualValidationEvidence["viewport"],
) {
  const decode = async ({ path, bytes }: ComparisonImage) => {
    const {
      data,
      info: { width, height },
    } = await sharp(bytes, { failOn: "warning" })
      .toColourspace("srgb")
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    return {
      image: { data, width, height },
      identity: { path, sha256: createHash("sha256").update(bytes).digest("hex"), crop: { x: 0, y: 0, width, height } },
    }
  }
  const [reference, implementation] = await Promise.all([decode(source), decode(rendered)])
  const report = await withVisualComparison(undefined, (compare) =>
    evaluateTrueSizeRegionVisual({
      sourceCrop: reference.image,
      implementationCrop: implementation.image,
      compare,
    }),
  )
  const { dimensionsMatch, mismatchedPixels, totalPixels, pixelDiffPercent } = report
  // Floating-point window averaging can exceed 1 on identical constant rasters.
  const ssimScore = dimensionsMatch && reference.image.data.equals(implementation.image.data)
    ? 1
    : report.ssimScore
  const manifest = FrontendComparisonManifest.parse({
    operation: "reference-comparison",
    viewport,
    source: reference.identity,
    rendered: implementation.identity,
    comparison: { dimensionsMatch, mismatchedPixels, totalPixels, pixelDiffPercent, ssimScore },
  })
  const bytes = Buffer.from(JSON.stringify(manifest))
  const sha256 = createHash("sha256").update(bytes).digest("hex")
  return { manifest, bytes, sha256, path: `${rendered.path}.${sha256}.comparison.json` }
}

export function verifyFrontendComparison(
  expected: Awaited<ReturnType<typeof createFrontendComparison>>,
  artifact: { path: string; sha256: string; bytes: Buffer },
) {
  if (
    artifact.path !== expected.path ||
    artifact.sha256 !== expected.sha256 ||
    createHash("sha256").update(artifact.bytes).digest("hex") !== artifact.sha256 ||
    !isDeepStrictEqual(FrontendComparisonManifest.parse(JSON.parse(artifact.bytes.toString("utf8"))), expected.manifest)
  )
    throw new Error("comparison_manifest_mismatch: manifest does not bind the source, rendered image and viewport")
}

function visualEvidenceDiagnostic(code: string, message: string): VisualEvidenceValidationDiagnostic {
  return { code, message }
}

function visualEvidenceFailure(code: string, message: string): VisualEvidenceValidationResult {
  return { ok: false, diagnostic: visualEvidenceDiagnostic(code, message) }
}

export function formatVisualEvidenceDiagnostic(diagnostic: VisualEvidenceValidationDiagnostic): string {
  return `${diagnostic.code}: ${diagnostic.message}`
}

function visualEvidenceLabel(item: VisualValidationEvidence): string {
  return `visual_validation_evidence[${item.id}]`
}

export async function inspectVisualEvidence(
  design: Pick<FrontendDesignPayload, "reference_artifacts" | "visual_validation_evidence">,
  options: FrontendSnapshotContext,
): Promise<VisualEvidenceValidationDiagnostic[]> {
  const findings: VisualEvidenceValidationDiagnostic[] = []
  const declared = new Set(design.reference_artifacts.map(normalizeReportPath))
  for (const item of design.visual_validation_evidence) {
    const label = visualEvidenceLabel(item)
    if ((item.kind === "reference_comparison") !== (options.mode === "reference_parity")) {
      findings.push(visualEvidenceDiagnostic("visual_evidence_mode", `${label} conflicts with ${options.mode}`))
    }
    if (item.kind === "reference_comparison" && !declared.has(normalizeReportPath(item.source_reference_artifact))) {
      findings.push(
        visualEvidenceDiagnostic("undeclared_reference", `${label} must cite a declared reference_artifact`),
      )
    }
    if (item.review_status === "reviewed_with_blocking_debt") {
      findings.push(visualEvidenceDiagnostic("visual_review_blocking_debt", `${label}: ${item.review_summary}`))
    }
    try {
      const result = await validateRenderedScreenshotEvidenceForSnapshot(item, options)
      if (!result.ok) findings.push(result.diagnostic)
    } catch (error) {
      findings.push(
        visualEvidenceDiagnostic(
          "visual_verification_failed",
          `${label}: ${error instanceof Error ? error.message : String(error)}`,
        ),
      )
    }
  }
  return findings
}

async function validateRenderedScreenshotEvidenceForSnapshot(
  item: VisualValidationEvidence,
  options: FrontendSnapshotContext,
): Promise<VisualEvidenceValidationResult> {
  const label = visualEvidenceLabel(item)
  if (item.render_target !== "visual-html-skeleton") {
    return visualEvidenceFailure("render_target_invalid", `${label} render_target must be visual-html-skeleton`)
  }

  const entrypoint = resolveEvidenceArtifactPath(options, item.rendered_entrypoint, "visual-html-skeleton")
  const screenshot = resolveEvidenceArtifactPath(options, item.screenshot_artifact, "visual-html-skeleton")
  const sourceReference =
    item.kind === "reference_comparison"
      ? resolveEvidenceArtifactPath(options, item.source_reference_artifact)
      : undefined
  const diff =
    item.kind === "reference_comparison" && item.diff_artifact
      ? resolveEvidenceArtifactPath(options, item.diff_artifact, "visual-html-skeleton")
      : undefined
  if (!entrypoint) {
    return visualEvidenceFailure(
      "rendered_entrypoint_path_invalid",
      `${label} rendered_entrypoint must resolve under visual-html-skeleton within the task artifact root`,
    )
  }
  if (!screenshot) {
    return visualEvidenceFailure(
      "screenshot_artifact_path_invalid",
      `${label} screenshot_artifact must resolve under visual-html-skeleton within the task artifact root`,
    )
  }
  if (item.kind === "reference_comparison" && !sourceReference) {
    return visualEvidenceFailure(
      "source_reference_artifact_path_invalid",
      `${label} source_reference_artifact must resolve within the task artifact root`,
    )
  }
  if (item.kind === "reference_comparison" && item.diff_artifact && !diff) {
    return visualEvidenceFailure(
      "diff_artifact_path_invalid",
      `${label} diff_artifact must resolve under visual-html-skeleton within the task artifact root`,
    )
  }
  if (!entrypoint.relativePath.endsWith(".html")) {
    return visualEvidenceFailure(
      "rendered_entrypoint_not_html",
      `${label} rendered_entrypoint must name a source-editable HTML file`,
    )
  }
  if (!RenderedSkeletonPreviewArtifactSchema.safeParse(screenshot.relativePath).success) {
    return visualEvidenceFailure(
      "screenshot_artifact_not_rendered_preview",
      `${label} screenshot_artifact must name a generated PNG (.png) preview under visual-html-skeleton`,
    )
  }
  if (diff && !VisualValidationDiffArtifactSchema.safeParse(diff.relativePath).success) {
    return visualEvidenceFailure(
      "diff_artifact_not_rendered_preview",
      `${label} diff_artifact must be a rendered visual diff/comparison artifact`,
    )
  }

  const verifiedEntrypoint = verifyEvidenceFile(options.artifactRoot, entrypoint, "visual-html-skeleton")
  const verifiedScreenshot = verifyEvidenceFile(options.artifactRoot, screenshot, "visual-html-skeleton")
  const verifiedSourceReference = sourceReference
    ? verifyEvidenceFile(options.artifactRoot, sourceReference)
    : undefined
  if (!verifiedEntrypoint) {
    return visualEvidenceFailure(
      "rendered_entrypoint_file_missing",
      `${label} rendered_entrypoint is not a readable file under the real visual-html-skeleton artifact root`,
    )
  }
  if (!verifiedScreenshot) {
    return visualEvidenceFailure(
      "screenshot_artifact_file_missing",
      `${label} screenshot_artifact is not a readable file under the real visual-html-skeleton artifact root`,
    )
  }
  if (item.kind === "reference_comparison" && !verifiedSourceReference) {
    return visualEvidenceFailure(
      "source_reference_artifact_file_missing",
      `${label} source_reference_artifact is not a readable file under the real task artifact root`,
    )
  }
  const verifiedDiff = diff && verifyEvidenceFile(options.artifactRoot, diff, "visual-html-skeleton")
  if (item.kind === "reference_comparison" && !verifiedDiff) {
    return visualEvidenceFailure(
      "diff_artifact_file_missing",
      `${label} diff_artifact is not a readable file under the real visual-html-skeleton artifact root`,
    )
  }
  if (
    verifiedSourceReference &&
    sameFileIdentity(
      fs.statSync(verifiedScreenshot, { bigint: true }),
      fs.statSync(verifiedSourceReference, { bigint: true }),
    )
  ) {
    return visualEvidenceFailure(
      "screenshot_artifact_is_source_reference",
      `${label} screenshot_artifact and source_reference_artifact must be separate files`,
    )
  }
  if (!(await isDecodedRasterImageFile(verifiedScreenshot, "generated"))) {
    return visualEvidenceFailure(
      "screenshot_artifact_not_raster",
      `${label} screenshot_artifact must decode as PNG and have a .png extension`,
    )
  }
  if (verifiedSourceReference && !(await isDecodedRasterImageFile(verifiedSourceReference))) {
    return visualEvidenceFailure(
      "source_reference_artifact_not_raster",
      `${label} source_reference_artifact must decode as a PNG, JPEG, or WebP image`,
    )
  }

  const screenshotSha = sha256File(verifiedScreenshot)
  if (screenshotSha !== item.screenshot_sha256.toLowerCase()) {
    return visualEvidenceFailure(
      "screenshot_sha256_mismatch",
      `${label} screenshot_sha256=${item.screenshot_sha256.toLowerCase()} does not match file hash ${screenshotSha}`,
    )
  }
  const sourceReferenceSha = verifiedSourceReference ? sha256File(verifiedSourceReference) : undefined
  if (item.kind === "reference_comparison" && sourceReferenceSha !== item.source_reference_sha256.toLowerCase()) {
    return visualEvidenceFailure(
      "source_reference_sha256_mismatch",
      `${label} source_reference_sha256=${item.source_reference_sha256.toLowerCase()} does not match file hash ${sourceReferenceSha}`,
    )
  }

  if (item.kind === "reference_comparison" && verifiedSourceReference && verifiedDiff) {
    const expected = await createFrontendComparison(
      { path: item.source_reference_artifact, bytes: fs.readFileSync(verifiedSourceReference) },
      { path: item.screenshot_artifact, bytes: fs.readFileSync(verifiedScreenshot) },
      item.viewport,
    )
    verifyFrontendComparison(expected, {
      path: item.diff_artifact,
      sha256: item.diff_sha256,
      bytes: fs.readFileSync(verifiedDiff),
    })
  }
  const rendered = await renderedEntrypointScreenshotHash({
    renderScreenshot: options.renderScreenshot,
    processIdentity: options.processIdentity,
    entrypointFile: verifiedEntrypoint,
    viewport: item.viewport,
    captureMode: item.capture_mode,
    locationHash: item.location_hash,
  })
  if (!rendered.ok) return visualEvidenceFailure(rendered.diagnostic.code, `${label}: ${rendered.diagnostic.message}`)
  if (rendered.sha256 !== screenshotSha) {
    return visualEvidenceFailure(
      "rendered_entrypoint_hash_mismatch",
      `${label} screenshot_artifact hash ${screenshotSha} does not match fresh ${item.capture_mode} render hash ${rendered.sha256} from ${item.rendered_entrypoint}${item.location_hash} at ${rendered.viewport.width}x${rendered.viewport.height}`,
    )
  }
  return { ok: true }
}

async function renderedEntrypointScreenshotHash(input: {
  renderScreenshot: FrontendSnapshotContext["renderScreenshot"]
  processIdentity: Readonly<{ taskID: string; cwd: string }>
  entrypointFile: string
  viewport: VisualValidationEvidence["viewport"]
  captureMode: VisualEvidenceCaptureMode
  locationHash: string
}): Promise<RenderedEntrypointScreenshotHashResult> {
  try {
    const { viewport } = input
    const rendered = await input.renderScreenshot({
      processIdentity: input.processIdentity,
      entrypointFile: input.entrypointFile,
      viewport,
      captureMode: input.captureMode,
      locationHash: input.locationHash,
    })
    return {
      ok: true,
      sha256: createHash("sha256").update(rendered).digest("hex"),
      viewport,
      captureMode: input.captureMode,
    }
  } catch (err) {
    return {
      ok: false,
      diagnostic: visualEvidenceDiagnostic(
        "rendered_entrypoint_render_failed",
        `fresh ${input.captureMode} render failed for ${input.entrypointFile}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      ),
    }
  }
}
