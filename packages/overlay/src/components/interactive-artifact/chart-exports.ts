import type { InteractiveArtifactPayload } from "../../services/interactive-artifact"
import { artifactExports, artifactLabelFilename, type ArtifactExport } from "../../services/artifact-export"

export type ChartArtifactPayload = Extract<InteractiveArtifactPayload, { renderer: "chart@1" }>

export interface ChartVegaExporter {
  toPngBlob(scaleFactor?: number): Promise<Blob>
  toSVG(): Promise<string>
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
      blob: () => exporter.toPngBlob(2),
    },
    {
      filename: `${stem}.svg`,
      mime: "image/svg+xml;charset=utf-8",
      blob: async () => new Blob([await exporter.toSVG()], { type: "image/svg+xml;charset=utf-8" }),
    },
    ...specExports,
  ]
}
