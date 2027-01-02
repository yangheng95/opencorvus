import { createTwoFilesPatch } from "diff"
import stripAnsi from "strip-ansi"
import { isDecodableText } from "@opencorvus-ai/util/text-mime"
import { classifyEntryBasename } from "@opencorvus-ai/util/entry-basename"
import { markdownLiteralBlock } from "../utils/markdown-fence"
import type { InteractiveArtifact, InteractiveArtifactPayload } from "./interactive-artifact"
import { isStoredAttachmentUrl } from "../utils/attachment-resource"
import { isPreviewDocument } from "../utils/office-file"

export function artifactOriginalDocument(downloads: InteractiveArtifact["downloads"]) {
  return downloads?.find((file) =>
    isStoredAttachmentUrl(file.url) && isPreviewDocument(file.filename || file.url, file.mime))
}

export type ArtifactExport = { filename: string; mime: string } & (
  | { text: string }
  | { url: string }
  | { blob: () => Blob | Promise<Blob> }
)

type ExportFilename = (url: string) => string
type ExportText = string | ((filename: ExportFilename) => string)
type ArtifactExportPlan = { filename: string; mime: string } & ({ text: ExportText } | { url: string })

const SPREADSHEET_EXPORT_MAX_CELLS = 2_000_000

export class SpreadsheetExportLimitError extends Error {
  override readonly name = "SpreadsheetExportLimitError"
  readonly maxCells = SPREADSHEET_EXPORT_MAX_CELLS
  readonly cellCount: number

  constructor(readonly sheetName: string, readonly rowCount: number, readonly columnCount: number) {
    super(`CSV export exceeds ${SPREADSHEET_EXPORT_MAX_CELLS.toLocaleString("en-US")} cells. Reduce the used sheet range before exporting.`)
    this.cellCount = rowCount * columnCount
  }
}

export function assertSpreadsheetExportSize(sheetName: string, rowCount: number, columnCount: number): void {
  if (rowCount * columnCount > SPREADSHEET_EXPORT_MAX_CELLS)
    throw new SpreadsheetExportLimitError(sheetName, rowCount, columnCount)
}

export function artifactFilename(name: string): string {
  const filename = (name.split(/[\\/]/).at(-1)?.trim() || "artifact")
    .replace(/[<>:"|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/, "") || "artifact"
  return classifyEntryBasename(filename, true) === "windows-reserved" ? `_${filename}` : filename
}

/** Authored labels retain every segment; resource paths use artifactFilename. */
export function artifactLabelFilename(label: string): string {
  return artifactFilename(label.replace(/[\\/]/g, "_"))
}

export class ArtifactFilenameLimitError extends Error {
  override readonly name = "ArtifactFilenameLimitError"
  constructor(readonly filename: string, readonly byteLimit: number) {
    super(`Artifact filename cannot fit its extension and a stem within ${byteLimit} UTF-8 bytes: ${filename}`)
  }
}

export function artifactExportFilenames(input: readonly string[], options: { byteLimit?: number } = {}): string[] {
  const { byteLimit } = options
  if (byteLimit !== undefined && (!Number.isSafeInteger(byteLimit) || byteLimit < 1)) {
    throw new RangeError("Artifact filename byte limit must be a positive safe integer")
  }
  const encoder = new TextEncoder()
  const candidate = (name: string, suffix = "") => {
    const dot = name.lastIndexOf(".")
    const stem = dot > 0 ? name.slice(0, dot) : name
    const extension = dot > 0 ? name.slice(dot) : ""
    if (byteLimit === undefined) return `${stem}${suffix}${extension}`
    const fit = (prefix: string) => {
      const budget = byteLimit - encoder.encode(prefix + suffix + extension).byteLength
      if (budget < 1) throw new ArtifactFilenameLimitError(name, byteLimit)
      const { read } = encoder.encodeInto(stem, new Uint8Array(Math.min(budget, encoder.encode(stem).byteLength)))
      if (read === 0) throw new ArtifactFilenameLimitError(name, byteLimit)
      return `${prefix}${stem.slice(0, read)}${suffix}${extension}`
    }
    let filename = fit("")
    // Clipping a valid stem can itself produce a reserved component, e.g. CON.
    if (classifyEntryBasename(filename, true) !== "valid") filename = fit("_")
    return artifactFilename(filename)
  }
  const names = input.map((name) => candidate(artifactFilename(name)))
  const reserved = new Set(names.map((name) => name.toLowerCase()))
  const used = new Set<string>()
  return names.map((name) => {
    let filename = name
    if (used.has(filename.toLowerCase())) {
      let suffix = 2
      do filename = candidate(name, ` (${suffix++})`)
      while (used.has(filename.toLowerCase()) || reserved.has(filename.toLowerCase()))
    }
    used.add(filename.toLowerCase())
    return filename
  })
}

/** Read declared export metadata without invoking a mounted editor's export action. */
export function artifactCopyKind(
  payload: InteractiveArtifactPayload,
  downloads: NonNullable<InteractiveArtifact["downloads"]> = [],
): "text" | "filename" {
  const first = downloads[0] ?? rendererExports(payload)[0]
  return first && "url" in first && !isDecodableText(first.mime, first.filename) ? "filename" : "text"
}

export function markdownLiteralText(label: string): string {
  return label
    .replace(/[\u0021-\u002f\u003a-\u0040\u005b-\u0060\u007b-\u007e]/g, "\\$&")
    .replace(/[\t\n\r]/g, (character) => `&#${character.charCodeAt(0)};`)
}

export function markdownResourceReference(label: string, destination: string): string {
  const text = markdownLiteralText(label)
  const url = destination.replace(/[<>\u0000-\u0020]/g, (character) => encodeURIComponent(character))
  return `[${text}](<${url}>)`
}

export function artifactCSV(rows: unknown[][]): string {
  return rows
    .map((row) =>
      row
        .map((value) => {
          const text = value == null ? "" : String(value)
          // Preserve string cells as text when opened by a spreadsheet application.
          const literal = typeof value === "string" && /^[=+@\-\t\r]/.test(text) ? `'${text}` : text
          return `"${literal.replaceAll('"', '""')}"`
        })
        .join(","),
    )
    .join("\r\n")
}

export function artifactTableCSV(
  payload: Extract<InteractiveArtifactPayload, { renderer: "table@1" }>,
  rows = payload.rows,
): string {
  return artifactCSV([
    payload.columns.map((column) => column.label),
    ...rows.map((row) => payload.columns.map((column) => row[column.id])),
  ])
}

export const CODE_EXTENSIONS = {
  plaintext: "txt",
  css: "css",
  html: "html",
  javascript: "js",
  json: "json",
  markdown: "md",
  python: "py",
  typescript: "ts",
} as const

/** Export actual content in a named, reusable format, never an internal envelope. */
export function artifactExports(
  payload: InteractiveArtifactPayload,
  downloads: NonNullable<InteractiveArtifact["downloads"]> = [],
): ArtifactExport[] {
  const seen = new Set<string>()
  const plans = [
    ...downloads.map((file) => ({ ...file, filename: file.filename || file.url })),
    ...rendererExports(payload),
  ].filter((file) => {
    if (!("url" in file)) return true
    if (seen.has(file.url)) return false
    seen.add(file.url)
    return true
  })
  const filenames = artifactExportFilenames(plans.map((file) => file.filename))
  const resources = new Map<string, string>()
  const named = plans.map((file, index) => {
    const filename = filenames[index]!
    if ("url" in file) resources.set(file.url, filename)
    return { ...file, filename }
  })
  // Serialize generated links only after their companion names are final.
  return named.map((file) =>
    "text" in file
      ? { ...file, text: typeof file.text === "string" ? file.text : file.text((url) => resources.get(url)!) }
      : file,
  )
}

function rendererExports(payload: InteractiveArtifactPayload): ArtifactExportPlan[] {
  const name = artifactLabelFilename(payload.title)
  const withExtension = (extension: string) => {
    const suffix = `.${extension}`
    return name.toLowerCase().endsWith(suffix.toLowerCase()) ? name : `${name}${suffix}`
  }
  const text = (extension: string, content: ExportText, mime = "text/plain"): ArtifactExportPlan[] => [
    { filename: withExtension(extension), mime, text: content },
  ]
  const json = (value: unknown, extension = "json") =>
    text(extension, () => JSON.stringify(value, null, 2), "application/json")
  const csv = (rows: unknown[][]) => text("csv", () => artifactCSV(rows), "text/csv;charset=utf-8")
  switch (payload.renderer) {
    case "document@1":
      return text("md", payload.markdown, "text/markdown")
    case "code@1":
      return [
        {
          filename: artifactFilename(payload.filename || `${name}.${CODE_EXTENSIONS[payload.language]}`),
          mime: "text/plain",
          text: payload.source,
        },
      ]
    case "diagram@1":
      return text("mmd", payload.source)
    case "diff@1":
      return text(
        "patch",
        createTwoFilesPatch(
          payload.originalLabel || "original",
          payload.modifiedLabel || "modified",
          payload.original,
          payload.modified,
        ),
        "text/x-diff",
      )
    case "terminal@1":
      return text("txt", stripAnsi(payload.output))
    case "table@1":
      return text("csv", () => artifactTableCSV(payload), "text/csv;charset=utf-8")
    case "candlestick@1":
      return csv([
        ["time", "open", "high", "low", "close", "volume"],
        ...payload.series.map((point) => [point.time, point.open, point.high, point.low, point.close, point.volume]),
      ])
    case "chart@1":
      return json({ ...payload.spec, data: { values: payload.data } }, "vl.json")
    case "map@1":
      return json(payload.geojson, "geojson")
    case "media@1":
    case "file-preview@1":
    case "model-3d@1":
      return [
        {
          filename: artifactFilename(payload.source.filename || payload.source.url),
          mime: payload.source.mime,
          url: payload.source.url,
        },
      ]
    case "notebook@1":
      return [
        ...text(
          "ipynb",
          (filename) =>
            JSON.stringify(
              {
                nbformat: 4,
                nbformat_minor: 5,
                metadata: {},
                cells: payload.cells.map((cell, index) =>
                  cell.kind === "markdown"
                    ? { id: `cell-${index}`, cell_type: "markdown", metadata: {}, source: cell.markdown }
                    : {
                        id: `cell-${index}`,
                        cell_type: "code",
                        metadata: { language: cell.language },
                        source: cell.source,
                        execution_count: cell.executionCount ?? null,
                        outputs: cell.outputs.map((output) =>
                          output.kind === "text" && output.name
                            ? { output_type: "stream", name: output.name, text: output.text }
                            : {
                                output_type: "display_data",
                                metadata: {},
                                data:
                                  output.kind === "text"
                                    ? { "text/plain": output.text }
                                    : output.kind === "markdown"
                                      ? { "text/markdown": output.markdown }
                                      : {
                                          "text/markdown": `${output.source.mime.trim().toLowerCase().startsWith("image/") ? "!" : ""}${markdownResourceReference(output.alt, encodeURIComponent(artifactFilename(filename(output.source.url))))}`,
                                        },
                              },
                        ),
                      },
                ),
              },
              null,
              2,
            ),
          "application/json",
        ),
        ...payload.cells.flatMap((cell) =>
          cell.kind === "code"
            ? cell.outputs.flatMap((output) =>
                output.kind === "media"
                  ? [
                      {
                        filename: artifactFilename(output.source.filename || output.source.url),
                        mime: output.source.mime,
                        url: output.source.url,
                      },
                    ]
                  : [],
              )
            : [],
        ),
      ]
    case "presentation@1":
      return [
        ...text(
          "md",
          (filename) =>
            payload.slides
              .map(
                (slide) =>
                  `# ${slide.title}\n\n${slide.markdown}${slide.image ? `\n\n!${markdownResourceReference(slide.imageAlt!, encodeURIComponent(artifactFilename(filename(slide.image.url))))}` : ""}${slide.notes ? `\n\n${markdownLiteralBlock(slide.notes)}` : ""}`,
              )
              .join("\n\n---\n\n"),
          "text/markdown",
        ),
        ...payload.slides.flatMap((slide) =>
          slide.image
            ? [
                {
                  filename: artifactFilename(slide.image.filename || slide.image.url),
                  mime: slide.image.mime,
                  url: slide.image.url,
                },
              ]
            : [],
        ),
      ]
    case "spreadsheet@1":
      return payload.sheets.map((sheet) => {
        return {
          filename: `${name} - ${artifactLabelFilename(sheet.name)}.csv`,
          mime: "text/csv;charset=utf-8",
          text: () => {
            const cells = sheet.cells.map((cell) => {
              const letters = cell.address.match(/^[A-Z]+/)![0]
              return {
                row: Number(cell.address.slice(letters.length)) - 1,
                column: [...letters].reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0) - 1,
                value: "formula" in cell ? cell.computed ?? cell.formula : cell.value,
              }
            })
            const lastRow = Math.max(-1, ...cells.map((cell) => cell.row))
            const lastColumn = Math.max(-1, ...cells.map((cell) => cell.column))
            assertSpreadsheetExportSize(sheet.name, lastRow + 1, lastColumn + 1)
            const rows: unknown[][] = Array.from({ length: lastRow + 1 }, () => Array(lastColumn + 1).fill(""))
            for (const cell of cells) rows[cell.row][cell.column] = cell.value
            return artifactCSV(rows)
          },
        }
      })
    case "timeline@1": {
      const labels = new Map(payload.groups.map((group) => [group.id, group.label]))
      return csv([
        ["id", "content", "start", "end", "group", "groupLabel", "kind", "color"],
        ...payload.items.map((item) => [
          item.id, item.content, item.start, "end" in item ? item.end : "",
          item.group, labels.get(item.group), item.kind, item.color,
        ]),
      ])
    }
    case "network@1":
      return json({ nodes: payload.nodes, edges: payload.edges })
    case "tree@1":
      return json(payload.nodes)
    case "dashboard@1":
      return json({ metrics: payload.metrics, filters: payload.filters, views: payload.views, data: payload.data })
    case "mcp-app@1": {
      const lifecycle = payload.tool.lifecycle
      if (lifecycle.status !== "completed") return []
      const resultText = lifecycle.result.content
        .filter((item) => item.type === "text" && typeof item.text === "string")
        .map((item) => item.text)
        .join("\n\n")
      return [
        ...(resultText ? text("txt", resultText) : []),
        ...(lifecycle.result.structuredContent ? json(lifecycle.result.structuredContent) : []),
      ]
    }
  }
}

export function documentHtmlFilename(title: string): string {
  const stem = artifactLabelFilename(title).replace(/\.(?:md|markdown|mdown|mkd|mdx)$/i, "")
  return artifactExportFilenames([stem + ".html"], { byteLimit: 255 })[0]!
}
