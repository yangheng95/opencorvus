import type { EdgeSingular, NodeSingular } from "cytoscape"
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

const labelWords = new Intl.Segmenter(undefined, { granularity: "word" })

// Cytoscape measures and wraps at whitespace or zero-width spaces. Its
// "anywhere" mode splits UTF-16 code units, including inside a single glyph.
export function networkLabelText(element: NodeSingular | EdgeSingular): string {
  const label: string = element.data("label")
  return Array.from(labelWords.segment(label), word => word.segment).join("\u200b")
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
