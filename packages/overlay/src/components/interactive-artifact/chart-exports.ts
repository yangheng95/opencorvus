import type { InteractiveArtifactPayload } from "../../services/interactive-artifact"
import { artifactExports, artifactLabelFilename, type ArtifactExport } from "../../services/artifact-export"

export type ChartArtifactPayload = Extract<InteractiveArtifactPayload, { renderer: "chart@1" }>

export interface ChartVegaExporter {
  toImageURL(type: "png", scaleFactor?: number): Promise<string>
  toSVG(): Promise<string>
}

export function dataUrlToBlob(dataUrl: string, fallbackMime: string): Blob {
  const comma = dataUrl.indexOf(",")
  if (comma < 0) throw new Error("Invalid chart data URL")
  const header = dataUrl.slice(0, comma)
  const payload = dataUrl.slice(comma + 1)
  const mimeMatch = /^data:([^;,]+)/i.exec(header)
  const mime = mimeMatch?.[1] || fallbackMime
  if (/;base64$/i.test(header)) {
    const binary = atob(payload)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
    return new Blob([bytes], { type: mime })
  }
  return new Blob([decodeURIComponent(payload)], { type: mime })
}

/**
 * Build one unified format list for Chart artifacts (PNG, SVG, Vega-Lite JSON)
 * so the frame's Download button exposes every export with explicit filenames.
 */
export function buildChartArtifactExports(
  payload: ChartArtifactPayload,
  exporter: ChartVegaExporter | undefined,
): ArtifactExport[] {
  const specExports = artifactExports(payload)
  if (!exporter) return specExports
  const stem = artifactLabelFilename(payload.title)
  return [
    {
      filename: `${stem}.png`,
      mime: "image/png",
      blob: async () => dataUrlToBlob(await exporter.toImageURL("png", 2), "image/png"),
    },
    {
      filename: `${stem}.svg`,
      mime: "image/svg+xml;charset=utf-8",
      blob: async () => new Blob([await exporter.toSVG()], { type: "image/svg+xml;charset=utf-8" }),
    },
    ...specExports,
  ]
}
