import type { DecodedPNG } from "@/util/pixel-stats"
import type { EvaluationReport, VisualComparison } from "@/vision-toolkit/comparison"

export { type VisualComparison, encodeVisualDiff, VISUAL_COMPARISON_CONCURRENCY, withVisualComparison, withVisualInspection } from "@/vision-toolkit/comparison"

// SSIM means Structural Similarity Index Measure. Frontend replica visual
// comparison tool results pass only above this threshold; equality is failure.
export const WEBPAGE_REFERENCE_COMPARISON_SSIM_PASS_THRESHOLD = 0.95

export function isEvaluationReportPassing(
  report: Pick<EvaluationReport, "ssimScore">,
  threshold = WEBPAGE_REFERENCE_COMPARISON_SSIM_PASS_THRESHOLD,
): boolean {
  return report.ssimScore > threshold
}

type TrueSizeRegionVisualReport = {
  overallScore: number
  ssimScore: number
  pixelDiffPercent: number
  dimensionsMatch: boolean
  mismatchedPixels: number
  totalPixels: number
  diffImage?: DecodedPNG
  sourceSize: Pick<DecodedPNG, "width" | "height">
  implementationSize: Pick<DecodedPNG, "width" | "height">
}

export async function evaluateTrueSizeRegionVisual(input: {
  sourceCrop: DecodedPNG
  implementationCrop: DecodedPNG
  compare: VisualComparison
}): Promise<TrueSizeRegionVisualReport> {
  const sourceSize = { width: input.sourceCrop.width, height: input.sourceCrop.height }
  const implementationSize = { width: input.implementationCrop.width, height: input.implementationCrop.height }
  if (sourceSize.width === implementationSize.width && sourceSize.height === implementationSize.height) {
    const report = await input.compare({
      originalImage: input.sourceCrop,
      renderedImage: input.implementationCrop,
    })
    return {
      overallScore: report.overallScore,
      ssimScore: report.ssimScore,
      pixelDiffPercent: report.pixelDiffPercent,
      dimensionsMatch: report.dimensionsMatch,
      mismatchedPixels: report.mismatchedPixels,
      totalPixels: report.totalPixels,
      diffImage: report.diffImage,
      sourceSize,
      implementationSize,
    }
  }
  const totalPixels =
    Math.max(sourceSize.width, implementationSize.width) * Math.max(sourceSize.height, implementationSize.height)
  return {
    overallScore: 0,
    ssimScore: 0,
    pixelDiffPercent: 100,
    dimensionsMatch: false,
    mismatchedPixels: totalPixels,
    totalPixels,
    sourceSize,
    implementationSize,
  }
}
