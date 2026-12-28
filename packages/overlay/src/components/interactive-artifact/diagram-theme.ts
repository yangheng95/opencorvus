export type MermaidPieThemeVariables = Readonly<{
  pie1: string
  pie2: string
  pie3: string
  pie4: string
  pie5: string
  pie6: string
  pie7: string
  pie8: string
  pie9: string
  pie10: string
  pie11: string
  pie12: string
  pieOpacity: string
  pieStrokeColor: string
  pieStrokeWidth: string
  pieTitleTextColor: string
  pieLegendTextColor: string
  pieSectionTextColor: string
}>

const DARK_MERMAID_PIE_THEME: MermaidPieThemeVariables = Object.freeze({
  pie1: "#60a5fa",
  pie2: "#34d399",
  pie3: "#fbbf24",
  pie4: "#f472b6",
  pie5: "#a78bfa",
  pie6: "#fb923c",
  pie7: "#22d3ee",
  pie8: "#a3e635",
  pie9: "#f87171",
  pie10: "#2dd4bf",
  pie11: "#c084fc",
  pie12: "#facc15",
  pieOpacity: "0.92",
  pieStrokeColor: "#0f172a",
  pieStrokeWidth: "1.5px",
  pieTitleTextColor: "#f8fafc",
  pieLegendTextColor: "#e2e8f0",
  pieSectionTextColor: "#0b1120",
})

const LIGHT_MERMAID_PIE_THEME: MermaidPieThemeVariables = Object.freeze({
  pie1: "#2563eb",
  pie2: "#059669",
  pie3: "#d97706",
  pie4: "#db2777",
  pie5: "#7c3aed",
  pie6: "#ea580c",
  pie7: "#0891b2",
  pie8: "#65a30d",
  pie9: "#dc2626",
  pie10: "#0d9488",
  pie11: "#9333ea",
  pie12: "#ca8a04",
  pieOpacity: "0.92",
  pieStrokeColor: "#ffffff",
  pieStrokeWidth: "1.5px",
  pieTitleTextColor: "#0f172a",
  pieLegendTextColor: "#1e293b",
  pieSectionTextColor: "#ffffff",
})

/** High-contrast categorical pie palette shared by live Mermaid rendering and SVG export. */
export function mermaidPieThemeVariables(dark: boolean): MermaidPieThemeVariables {
  return dark ? DARK_MERMAID_PIE_THEME : LIGHT_MERMAID_PIE_THEME
}

/** Opaque edge-label backing shared by live Mermaid rendering and SVG export. */
export function mermaidThemeCSS(surfaceColor: string): string {
  return `.edgeLabel rect, .edgeLabel rect.background { fill: ${surfaceColor} !important; opacity: 1 !important; }`
}
