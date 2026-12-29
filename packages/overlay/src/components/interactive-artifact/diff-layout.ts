/**
 * Single width threshold governing DiffArtifact layout and cross-side alignment
 * (Slice CL-04). Horizontal alignment spacers (.cm-mergeSpacer) only apply when
 * the two editors are rendered side-by-side.
 */

export const DIFF_ARTIFACT_STACKED_MAX_WIDTH_PX = 560

export type DiffArtifactLayoutMode = "side-by-side" | "stacked"

export function resolveDiffArtifactLayoutMode(containerWidthPx: number, uiScale = 1): DiffArtifactLayoutMode {
  if (!Number.isFinite(containerWidthPx) || containerWidthPx <= 0) return "side-by-side"
  const scale = Number.isFinite(uiScale) && uiScale > 0 ? uiScale : 1
  return containerWidthPx <= DIFF_ARTIFACT_STACKED_MAX_WIDTH_PX * scale ? "stacked" : "side-by-side"
}
