import stripAnsi from "strip-ansi"
import type { InteractiveArtifactPayload } from "./interactive-artifact"

export type NotebookArtifactPayload = Extract<InteractiveArtifactPayload, { renderer: "notebook@1" }>
type NotebookCell = NotebookArtifactPayload["cells"][number]
type NotebookCodeCell = Extract<NotebookCell, { kind: "code" }>
type NotebookCodeLanguage = NotebookCodeCell["language"]
type NotebookOutput = NotebookCodeCell["outputs"][number]

const MAX_NOTEBOOK_CELLS = 500
const MAX_CELL_OUTPUTS = 100
const INLINE_MEDIA_SHA = "0".repeat(64)

const IMAGE_MIME_ORDER = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/svg+xml",
] as const

const IMAGE_EXTENSIONS: Record<(typeof IMAGE_MIME_ORDER)[number], string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function joinNotebookText(value: unknown): string {
  if (typeof value === "string") return value
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string").join("")
  }
  return ""
}

function normalizeNotebookLanguage(raw: unknown): NotebookCodeLanguage {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : ""
  if (!value) return "python"
  if (value === "python" || value === "python3" || value === "ipython" || value === "py" || value.startsWith("python")) {
    return "python"
  }
  if (value === "typescript" || value === "ts" || value === "tsx") return "typescript"
  if (value === "javascript" || value === "js" || value === "jsx" || value === "node" || value === "nodejs") {
    return "javascript"
  }
  if (value === "json" || value === "jsonc") return "json"
  if (value === "html" || value === "htm") return "html"
  if (value === "css" || value === "scss" || value === "less") return "css"
  if (value === "markdown" || value === "md") return "markdown"
  return "plaintext"
}

function detectNotebookDefaultLanguage(root: Record<string, unknown>): NotebookCodeLanguage {
  const metadata = asRecord(root.metadata)
  const languageInfo = asRecord(metadata?.language_info)
  const kernelspec = asRecord(metadata?.kernelspec)
  const raw =
    languageInfo?.name ??
    kernelspec?.language ??
    kernelspec?.name
  return raw ? normalizeNotebookLanguage(raw) : "python"
}

function parseDisplayBundle(
  data: Record<string, unknown>,
  cellIndex: number,
  outputIndex: number,
): NotebookOutput | undefined {
  for (const mime of IMAGE_MIME_ORDER) {
    if (!(mime in data)) continue
    const raw = joinNotebookText(data[mime])
    if (!raw.trim()) continue
    const filename = `cell-${cellIndex + 1}-output-${outputIndex + 1}.${IMAGE_EXTENSIONS[mime]}`
    if (mime === "image/svg+xml") {
      const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(raw)}`
      const size = new TextEncoder().encode(raw).byteLength
      return {
        kind: "media",
        source: { sha: INLINE_MEDIA_SHA, url, mime, size, filename },
        alt: filename,
      }
    }
    const base64 = raw.replace(/\s+/g, "")
    if (!base64) continue
    const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0
    const size = Math.max(0, Math.floor((base64.length * 3) / 4) - padding)
    return {
      kind: "media",
      source: { sha: INLINE_MEDIA_SHA, url: `data:${mime};base64,${base64}`, mime, size, filename },
      alt: filename,
    }
  }

  if ("text/markdown" in data) {
    const markdown = joinNotebookText(data["text/markdown"])
    if (markdown.trim()) return { kind: "markdown", markdown }
  }

  if ("application/json" in data && data["application/json"] !== undefined) {
    const rawJson = data["application/json"]
    const text =
      typeof rawJson === "string"
        ? rawJson
        : JSON.stringify(rawJson, null, 2)
    if (text) return { kind: "text", text }
  }

  if ("text/plain" in data) {
    const text = stripAnsi(joinNotebookText(data["text/plain"]))
    if (text) return { kind: "text", text }
  }

  return undefined
}

function parseCellOutput(
  entry: unknown,
  cellIndex: number,
  outputIndex: number,
): NotebookOutput | undefined {
  const output = asRecord(entry)
  if (!output) return undefined
  const type = typeof output.output_type === "string" ? output.output_type : ""

  if (type === "stream") {
    const text = stripAnsi(joinNotebookText(output.text))
    if (!text) return undefined
    const name = output.name === "stderr" ? "stderr" : "stdout"
    return { kind: "text", name, text }
  }

  if (type === "error" || type === "pyerr") {
    const traceback = Array.isArray(output.traceback)
      ? output.traceback.filter((line): line is string => typeof line === "string").join("\n")
      : ""
    const fallback = [
      typeof output.ename === "string" ? output.ename : "",
      typeof output.evalue === "string" ? output.evalue : "",
    ]
      .filter(Boolean)
      .join(": ")
    const text = stripAnsi(traceback || fallback)
    return text ? { kind: "text", name: "stderr", text } : undefined
  }

  if (type === "execute_result" || type === "display_data" || type === "pyout") {
    const data = asRecord(output.data)
    if (data) return parseDisplayBundle(data, cellIndex, outputIndex)
    // nbformat v3 stores MIME fields directly on the output object (e.g. text/png/svg).
    const legacyData: Record<string, unknown> = {}
    if ("png" in output) legacyData["image/png"] = output.png
    if ("jpeg" in output) legacyData["image/jpeg"] = output.jpeg
    if ("svg" in output) legacyData["image/svg+xml"] = output.svg
    if ("text" in output) legacyData["text/plain"] = output.text
    return parseDisplayBundle(legacyData, cellIndex, outputIndex)
  }

  return undefined
}

function extractRawCells(root: Record<string, unknown>): unknown[] {
  if (Array.isArray(root.cells)) return root.cells
  if (Array.isArray(root.worksheets)) {
    const collected: unknown[] = []
    for (const worksheet of root.worksheets) {
      const sheet = asRecord(worksheet)
      if (!sheet || !Array.isArray(sheet.cells)) {
        throw new Error("Jupyter notebook worksheet is missing a valid cells array.")
      }
      collected.push(...sheet.cells)
    }
    return collected
  }
  throw new Error("Jupyter notebook JSON must contain a cells array.")
}

/**
 * Parse a Jupyter `.ipynb` (nbformat v3/v4) JSON document into the canonical
 * `notebook@1` payload consumed by `NotebookArtifact`.
 */
export function parseJupyterNotebook(title: string, rawJson: string): NotebookArtifactPayload {
  const parsed: unknown = JSON.parse(rawJson)
  const root = asRecord(parsed)
  if (!root) throw new Error("Jupyter notebook root must be a JSON object.")

  const rawCells = extractRawCells(root)
  const defaultLanguage = detectNotebookDefaultLanguage(root)
  const cells: NotebookCell[] = []

  for (let cellIndex = 0; cellIndex < rawCells.length && cells.length < MAX_NOTEBOOK_CELLS; cellIndex++) {
    const cell = asRecord(rawCells[cellIndex])
    if (!cell) continue
    const cellType = typeof cell.cell_type === "string" ? cell.cell_type : ""
    const source = joinNotebookText("source" in cell ? cell.source : cell.input)

    if (cellType === "markdown" || cellType === "heading") {
      const level =
        cellType === "heading" && typeof cell.level === "number" && Number.isInteger(cell.level)
          ? Math.min(6, Math.max(1, cell.level))
          : 0
      const markdown = level > 0 ? `${"#".repeat(level)} ${source}` : source
      if (markdown.trim()) cells.push({ kind: "markdown", markdown })
      continue
    }

    if (cellType === "code" || cellType === "raw") {
      const metadata = asRecord(cell.metadata)
      const vscodeMeta = asRecord(metadata?.vscode)
      const language: NotebookCodeLanguage =
        cellType === "raw"
          ? "plaintext"
          : metadata?.language || vscodeMeta?.languageId
            ? normalizeNotebookLanguage(metadata?.language ?? vscodeMeta?.languageId)
            : defaultLanguage
      const rawCount = cell.execution_count ?? cell.prompt_number
      const executionCount =
        typeof rawCount === "number" && Number.isInteger(rawCount) && rawCount >= 0
          ? rawCount
          : undefined
      const rawOutputs = Array.isArray(cell.outputs) ? cell.outputs : []
      const outputs: NotebookOutput[] = []
      for (let outputIndex = 0; outputIndex < rawOutputs.length && outputs.length < MAX_CELL_OUTPUTS; outputIndex++) {
        const converted = parseCellOutput(rawOutputs[outputIndex], cellIndex, outputIndex)
        if (converted) outputs.push(converted)
      }
      cells.push({
        kind: "code",
        language,
        source,
        ...(executionCount !== undefined ? { executionCount } : {}),
        outputs,
      })
    }
  }

  return {
    schemaVersion: "1",
    renderer: "notebook@1",
    title: title.trim() || "Notebook",
    cells,
  }
}
