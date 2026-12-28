import type { ArtifactVisualTheme } from "./theme-color"

declare module "cytoscape" {
  interface BoundingBoxOptions {
    /** Supported by Cytoscape runtime (`defBbOpts.useCache`) to bypass stale rstyle label caches. */
    useCache?: boolean
  }
}

/** Compute readable Cytoscape label font size when zoomed out below 0.9x. */
export function readableNetworkLabelFontSize(zoom: number): number {
  return zoom > 0 && zoom < 0.9 ? Math.min(36, Math.max(12, Math.round(11 / zoom))) : 12
}

/**
 * Concentric selection ring for Cytoscape nodes: inner surface border separates
 * any node fill color from a high-contrast outer outline in both Light and Dark themes.
 */
export function selectedNetworkNodeStyle(theme: Pick<ArtifactVisualTheme, "surface" | "textStrong">) {
  return {
    "border-width": 3,
    "border-color": theme.surface,
    "outline-width": 3,
    "outline-color": theme.textStrong,
    "outline-offset": 3,
  } as const
}
