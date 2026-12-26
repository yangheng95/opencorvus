import { createHash } from "node:crypto"
import path from "node:path"
import type {
  ArtifactSpaceCategory,
  ArtifactSpaceSubtitleMetric,
  ArtifactSpaceDownloadTarget,
  ArtifactSpaceOwnerKind,
} from "@opencorvus-ai/transport-protocol"
import { sanitizeConversationSearchText } from "@/memory/sanitize-text"
import { rightSidebarConversationExperience } from "@/chat/identity"

const MAX_SEARCH_TEXT_CHARS = 4_000
const WORK_ARTIFACT_VALIDATION_RECEIPT_MIME = "application/vnd.opencorvus.work-artifact-validation-receipt+json"

const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation"
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

const SCREENSHOT_TOOL_PREFIXES = ["browser_", "computer_", "desktop_", "cua_"] as const

export function interactiveSpaceEntryID(sessionID: string, artifactID: string): string {
  return `ia:${sessionID}:${artifactID}`
}

export function taskResourceSpaceEntryID(taskID: string, locatorIdentity: string): string {
  const digest = createHash("sha256").update(locatorIdentity).digest("hex").slice(0, 24)
  return `tr:${taskID}:${digest}`
}

export function sessionFileSpaceEntryID(messageID: string, urlOrPartID: string): string {
  const digest = createHash("sha256").update(urlOrPartID).digest("hex").slice(0, 24)
  return `sf:${messageID}:${digest}`
}

export function isScreenshotToolName(toolName?: string | null): boolean {
  if (!toolName) return false
  const lower = toolName.trim().toLowerCase()
  if (!lower) return false
  if (lower.includes("screenshot") || lower.includes("screen_capture")) return true
  return SCREENSHOT_TOOL_PREFIXES.some((prefix) => lower.startsWith(prefix))
}

export function isInternalReceiptOrNoiseAttachment(input: {
  url?: string | null
  mime?: string | null
  filename?: string | null
}): boolean {
  const mime = (input.mime ?? "").trim().toLowerCase()
  const filename = (input.filename ?? "").trim().toLowerCase()
  if (mime === WORK_ARTIFACT_VALIDATION_RECEIPT_MIME) return true
  if (filename.endsWith("validation-receipt.json") || filename.endsWith("validation_receipt.json")) return true
  return false
}

export function isEditableOfficeSourceMime(mime?: string | null, filename?: string | null): boolean {
  const normalizedMime = (mime ?? "").trim().toLowerCase()
  if (normalizedMime === PPTX_MIME || normalizedMime === DOCX_MIME || normalizedMime === XLSX_MIME) return true
  const ext = path.extname((filename ?? "").trim().toLowerCase())
  return ext === ".pptx" || ext === ".docx" || ext === ".xlsx"
}

export function officeCategoryFromMimeOrFilename(
  mime?: string | null,
  filename?: string | null,
): "presentation" | "document" | "spreadsheet" | undefined {
  const normalizedMime = (mime ?? "").trim().toLowerCase()
  const ext = path.extname((filename ?? "").trim().toLowerCase())
  if (normalizedMime === PPTX_MIME || ext === ".pptx") return "presentation"
  if (normalizedMime === DOCX_MIME || ext === ".docx") return "document"
  if (normalizedMime === XLSX_MIME || ext === ".xlsx") return "spreadsheet"
  return undefined
}

export function categoryForInteractiveRenderer(
  renderer: string,
  options?: { officeSourceMime?: string | null; officeSourceFilename?: string | null; payload?: Record<string, unknown> },
): ArtifactSpaceCategory {
  const officeCategory = officeCategoryFromMimeOrFilename(options?.officeSourceMime, options?.officeSourceFilename)
  if (officeCategory) return officeCategory
  switch (renderer) {
    case "document@1":
      return "document"
    case "file-preview@1": {
      const source =
        options?.payload && typeof options.payload.source === "object" && options.payload.source !== null
          ? (options.payload.source as Record<string, unknown>)
          : undefined
      const mime = typeof source?.mime === "string" ? source.mime : undefined
      const filename = typeof source?.filename === "string" ? source.filename : undefined
      if (mime || filename) {
        const derived = categoryForMimeAndPath(mime, filename)
        if (derived !== "file") return derived
      }
      return "document"
    }
    case "presentation@1":
      return "presentation"
    case "spreadsheet@1":
    case "table@1":
      return "spreadsheet"
    case "chart@1":
    case "dashboard@1":
    case "candlestick@1":
    case "diagram@1":
    case "timeline@1":
    case "network@1":
    case "tree@1":
    case "map@1":
      return "chart_dashboard"
    case "code@1":
    case "diff@1":
    case "notebook@1":
    case "terminal@1":
      return "code_diff"
    case "mcp-app@1":
      return "interactive_app"
    case "media@1":
    case "model-3d@1":
      return "media"
    default:
      return "file"
  }
}

const CODE_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".rs", ".go", ".java", ".kt", ".c", ".cc", ".cpp", ".h", ".hpp",
  ".cs", ".rb", ".php", ".swift", ".sh", ".bash", ".zsh", ".ps1", ".sql", ".css", ".scss", ".less", ".json", ".jsonc",
  ".yaml", ".yml", ".toml", ".xml", ".graphql", ".proto", ".diff", ".patch", ".ipynb",
])

export function categoryForMimeAndPath(
  mime?: string | null,
  filenameOrPath?: string | null,
  options?: { isScreenshotTool?: boolean },
): ArtifactSpaceCategory {
  const normalizedMime = (mime ?? "").trim().toLowerCase().split(";", 1)[0]?.trim() ?? ""
  const ext = path.extname((filenameOrPath ?? "").trim().toLowerCase())

  const office = officeCategoryFromMimeOrFilename(normalizedMime, filenameOrPath)
  if (office) return office

  if (normalizedMime.startsWith("image/")) {
    return options?.isScreenshotTool ? "screenshot" : "media"
  }
  if (normalizedMime.startsWith("audio/") || normalizedMime.startsWith("video/") || normalizedMime.startsWith("model/")) {
    return "media"
  }
  if (normalizedMime === "text/html" || ext === ".html" || ext === ".htm") {
    return "interactive_app"
  }
  if (
    normalizedMime === "text/csv" ||
    normalizedMime === "text/tab-separated-values" ||
    ext === ".csv" ||
    ext === ".tsv" ||
    ext === ".xls" ||
    ext === ".ods"
  ) {
    return "spreadsheet"
  }
  if (
    normalizedMime === "application/pdf" ||
    normalizedMime === "text/markdown" ||
    ext === ".pdf" ||
    ext === ".md" ||
    ext === ".markdown" ||
    ext === ".doc" ||
    ext === ".rtf" ||
    ext === ".txt"
  ) {
    return "document"
  }
  if (ext === ".ppt" || ext === ".key" || ext === ".odp") {
    return "presentation"
  }
  if (
    CODE_EXTENSIONS.has(ext) ||
    normalizedMime.includes("javascript") ||
    normalizedMime.includes("typescript") ||
    normalizedMime.includes("python") ||
    normalizedMime === "application/json" ||
    normalizedMime === "text/css" ||
    normalizedMime === "text/x-diff"
  ) {
    return "code_diff"
  }
  return "file"
}

export function sideChatSourceSessionID(metadata?: Record<string, unknown> | null): string | undefined {
  if (!metadata || typeof metadata !== "object") return undefined
  const sideChat = metadata.sideChat
  if (!sideChat || typeof sideChat !== "object" || Array.isArray(sideChat)) return undefined
  const source = (sideChat as Record<string, unknown>).sourceSessionID
  return typeof source === "string" && source.trim() ? source.trim() : undefined
}

export function ownerKindFromSession(input: {
  kind: string
  metadata?: Record<string, unknown> | null
  taskID?: string | null
}): ArtifactSpaceOwnerKind {
  if (input.taskID) return "task"
  if (input.kind === "mission") return "mission"
  if (
    rightSidebarConversationExperience({
      kind: input.kind as "assistant" | "mission" | "system",
      metadata: input.metadata,
    }) === "work"
  ) {
    return "work"
  }
  const meta = input.metadata
  if (meta && typeof meta === "object" && meta.mission && typeof meta.mission === "object") {
    return "mission"
  }
  return "chat"
}

export function boundedSearchText(parts: ReadonlyArray<string | null | undefined>): string {
  const joined = parts
    .map((part) => (typeof part === "string" ? part.trim() : ""))
    .filter(Boolean)
    .join(" ")
  if (!joined) return ""
  const sanitized = sanitizeConversationSearchText(joined).trim()
  return sanitized.length > MAX_SEARCH_TEXT_CHARS ? sanitized.slice(0, MAX_SEARCH_TEXT_CHARS) : sanitized
}

export function extractInteractivePreviewMeta(payload: Record<string, unknown>): {
  title: string
  renderer: string
  subtitle: string | null
  subtitleMetrics: ArtifactSpaceSubtitleMetric[]
  coverUrl: string | null
  byteSize: number | null
  sourceDownload: ArtifactSpaceDownloadTarget | null
  searchText: string
} {
  const renderer = typeof payload.renderer === "string" && payload.renderer.trim() ? payload.renderer.trim() : "document@1"
  const title = typeof payload.title === "string" && payload.title.trim() ? payload.title.trim() : renderer
  const subtitleMetrics: ArtifactSpaceSubtitleMetric[] = []
  let subtitle: string | null = null
  let coverUrl: string | null = null
  let byteSize: number | null = null
  let sourceDownload: ArtifactSpaceDownloadTarget | null = null
  const extraSearch: string[] = [title, renderer]

  const sourceObj = payload.source && typeof payload.source === "object" ? (payload.source as Record<string, unknown>) : undefined
  if (sourceObj && typeof sourceObj.url === "string" && typeof sourceObj.mime === "string") {
    const size = typeof sourceObj.size === "number" && Number.isFinite(sourceObj.size) ? Math.max(0, Math.floor(sourceObj.size)) : undefined
    const filename = typeof sourceObj.filename === "string" && sourceObj.filename.trim() ? sourceObj.filename.trim() : undefined
    const sha = typeof sourceObj.sha === "string" && sourceObj.sha.trim() ? sourceObj.sha.trim() : undefined
    if (size !== undefined) byteSize = size
    if (filename) extraSearch.push(filename)
    sourceDownload = {
      kind: "attachment",
      url: sourceObj.url,
      mime: sourceObj.mime,
      ...(filename ? { filename } : {}),
      ...(size !== undefined ? { bytes: size } : {}),
      ...(sha ? { sha } : {}),
    }
    if (renderer === "media@1" && payload.kind === "image") {
      coverUrl = sourceObj.url
    }
  }

  switch (renderer) {
    case "presentation@1": {
      const slides = Array.isArray(payload.slides) ? payload.slides : []
      subtitleMetrics.push({ kind: "slides", count: slides.length })
      const firstSlide = slides[0] && typeof slides[0] === "object" ? (slides[0] as Record<string, unknown>) : undefined
      const firstImage = firstSlide?.image && typeof firstSlide.image === "object" ? (firstSlide.image as Record<string, unknown>) : undefined
      if (typeof firstImage?.url === "string" && firstImage.url) coverUrl = firstImage.url
      for (const slide of slides.slice(0, 20)) {
        if (slide && typeof slide === "object" && typeof (slide as Record<string, unknown>).title === "string") {
          extraSearch.push(String((slide as Record<string, unknown>).title))
        }
      }
      break
    }
    case "document@1": {
      const markdown = typeof payload.markdown === "string" ? payload.markdown : ""
      if (markdown) {
        byteSize = Buffer.byteLength(markdown, "utf8")
        const snippet = markdown
          .replace(/```[\s\S]*?```/g, " ")
          .replace(/^\|?\s*:?-{3,}:?(?:\s*\|\s*:?-{3,}:?)+\s*\|?\s*$/gm, " ")
          .replace(/^\s*\|/gm, "")
          .replace(/\|\s*$/gm, "")
          .replace(/\s*\|\s*/g, " · ")
          .replace(/^#+\s*/gm, "")
          .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
          .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
          .replace(/(\*\*|__|\*|_|~~|`)(.*?)\1/g, "$2")
          .replace(/[*_`~]+/g, "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 140)
        subtitle = snippet || null
        extraSearch.push(markdown.slice(0, 1_500))
      }
      break
    }
    case "table@1": {
      const columns = Array.isArray(payload.columns) ? payload.columns : []
      const rows = Array.isArray(payload.rows) ? payload.rows : []
      subtitle = `${columns.length} × ${rows.length}`
      for (const col of columns.slice(0, 30)) {
        if (col && typeof col === "object" && typeof (col as Record<string, unknown>).label === "string") {
          extraSearch.push(String((col as Record<string, unknown>).label))
        }
      }
      break
    }
    case "spreadsheet@1": {
      const sheets = Array.isArray(payload.sheets) ? payload.sheets : []
      const names = sheets
        .map((sheet) => (sheet && typeof sheet === "object" && typeof (sheet as Record<string, unknown>).name === "string" ? String((sheet as Record<string, unknown>).name) : ""))
        .filter(Boolean)
      subtitle = names.slice(0, 3).join(", ") || null
      extraSearch.push(...names)
      break
    }
    case "code@1": {
      const filename = typeof payload.filename === "string" && payload.filename.trim() ? payload.filename.trim() : null
      const language = typeof payload.language === "string" ? payload.language : null
      const source = typeof payload.source === "string" ? payload.source : ""
      if (source) byteSize = Buffer.byteLength(source, "utf8")
      subtitle = [filename, language].filter(Boolean).join(" · ") || null
      if (filename) extraSearch.push(filename)
      if (language) extraSearch.push(language)
      break
    }
    case "diff@1": {
      const language = typeof payload.language === "string" ? payload.language : null
      const modifiedLabel = typeof payload.modifiedLabel === "string" ? payload.modifiedLabel : null
      subtitle = [modifiedLabel, language].filter(Boolean).join(" · ") || null
      if (modifiedLabel) extraSearch.push(modifiedLabel)
      break
    }
    case "dashboard@1": {
      const views = Array.isArray(payload.views) ? payload.views : []
      const metrics = Array.isArray(payload.metrics) ? payload.metrics : []
      if (metrics.length) subtitleMetrics.push({ kind: "metrics", count: metrics.length })
      if (views.length) subtitleMetrics.push({ kind: "views", count: views.length })
      for (const view of views.slice(0, 12)) {
        if (view && typeof view === "object" && typeof (view as Record<string, unknown>).title === "string") {
          extraSearch.push(String((view as Record<string, unknown>).title))
        }
      }
      break
    }
    case "media@1": {
      const caption = typeof payload.caption === "string" && payload.caption.trim() ? payload.caption.trim() : null
      const alt = typeof payload.alt === "string" && payload.alt.trim() ? payload.alt.trim() : null
      subtitle = caption ?? alt
      if (caption) extraSearch.push(caption)
      if (alt) extraSearch.push(alt)
      break
    }
    case "model-3d@1": {
      const poster = payload.poster && typeof payload.poster === "object" ? (payload.poster as Record<string, unknown>) : undefined
      if (typeof poster?.url === "string" && poster.url) coverUrl = poster.url
      subtitle = typeof payload.alt === "string" && payload.alt.trim() ? payload.alt.trim() : null
      break
    }
    case "mcp-app@1": {
      const server = payload.server && typeof payload.server === "object" ? (payload.server as Record<string, unknown>) : undefined
      const tool = payload.tool && typeof payload.tool === "object" ? (payload.tool as Record<string, unknown>) : undefined
      subtitle = [typeof server?.id === "string" ? server.id : "", typeof tool?.name === "string" ? tool.name : ""]
        .filter(Boolean)
        .join(" · ") || null
      if (subtitle) extraSearch.push(subtitle)
      break
    }
    case "notebook@1": {
      const cells = Array.isArray(payload.cells) ? payload.cells : []
      subtitleMetrics.push({ kind: "cells", count: cells.length })
      for (const cell of cells.slice(0, 30)) {
        if (!cell || typeof cell !== "object") continue
        const cellRec = cell as Record<string, unknown>
        if (typeof cellRec.source === "string" && cellRec.source.trim()) {
          extraSearch.push(cellRec.source.slice(0, 300))
        }
        if (typeof cellRec.markdown === "string" && cellRec.markdown.trim()) {
          extraSearch.push(cellRec.markdown.slice(0, 300))
        }
        if (!coverUrl && Array.isArray(cellRec.outputs)) {
          for (const output of cellRec.outputs) {
            if (!output || typeof output !== "object") continue
            const outRec = output as Record<string, unknown>
            const outSrc = outRec.source && typeof outRec.source === "object" ? (outRec.source as Record<string, unknown>) : undefined
            if (
              outRec.kind === "media" &&
              typeof outSrc?.url === "string" &&
              typeof outSrc?.mime === "string" &&
              outSrc.mime.toLowerCase().startsWith("image/")
            ) {
              coverUrl = outSrc.url
              break
            }
          }
        }
      }
      break
    }
    case "chart@1": {
      const data = Array.isArray(payload.data) ? payload.data : []
      subtitleMetrics.push({ kind: "rows", count: data.length })
      break
    }
    case "diagram@1": {
      const source = typeof payload.source === "string" ? payload.source.trim() : ""
      const firstLine = source.split(/\r?\n/, 1)[0]?.trim() ?? ""
      const diagramKind = firstLine.split(/\s+/, 1)[0]?.trim() || null
      subtitle = diagramKind
      if (source) extraSearch.push(source.slice(0, 500))
      break
    }
    case "candlestick@1": {
      const series = Array.isArray(payload.series) ? payload.series : []
      subtitleMetrics.push({ kind: "bars", count: series.length })
      break
    }
    case "timeline@1": {
      const items = Array.isArray(payload.items) ? payload.items : []
      subtitleMetrics.push({ kind: "items", count: items.length })
      for (const item of items.slice(0, 20)) {
        if (item && typeof item === "object" && typeof (item as Record<string, unknown>).content === "string") {
          extraSearch.push(String((item as Record<string, unknown>).content))
        }
      }
      break
    }
    case "network@1": {
      const nodes = Array.isArray(payload.nodes) ? payload.nodes : []
      const edges = Array.isArray(payload.edges) ? payload.edges : []
      subtitleMetrics.push({ kind: "nodes", count: nodes.length })
      subtitleMetrics.push({ kind: "edges", count: edges.length })
      for (const node of nodes.slice(0, 25)) {
        if (node && typeof node === "object" && typeof (node as Record<string, unknown>).label === "string") {
          extraSearch.push(String((node as Record<string, unknown>).label))
        }
      }
      break
    }
    case "tree@1": {
      const nodes = Array.isArray(payload.nodes) ? payload.nodes : []
      subtitleMetrics.push({ kind: "nodes", count: nodes.length })
      for (const node of nodes.slice(0, 25)) {
        if (node && typeof node === "object" && typeof (node as Record<string, unknown>).label === "string") {
          extraSearch.push(String((node as Record<string, unknown>).label))
        }
      }
      break
    }
    case "map@1": {
      const geojson = payload.geojson && typeof payload.geojson === "object" ? (payload.geojson as Record<string, unknown>) : undefined
      const features = Array.isArray(geojson?.features) ? geojson.features : []
      subtitleMetrics.push({ kind: "features", count: features.length })
      break
    }
    case "terminal@1": {
      const command = typeof payload.command === "string" && payload.command.trim() ? payload.command.trim() : null
      const workingDirectory =
        typeof payload.workingDirectory === "string" && payload.workingDirectory.trim() ? payload.workingDirectory.trim() : null
      subtitle = command ?? workingDirectory
      if (command) extraSearch.push(command)
      if (workingDirectory) extraSearch.push(workingDirectory)
      break
    }
    case "file-preview@1": {
      const filename = typeof sourceObj?.filename === "string" && sourceObj.filename.trim() ? sourceObj.filename.trim() : null
      subtitle = filename ?? (typeof payload.kind === "string" ? payload.kind.toUpperCase() : null)
      break
    }
    default:
      break
  }

  return {
    title,
    renderer,
    subtitle,
    subtitleMetrics,
    coverUrl,
    byteSize,
    sourceDownload,
    searchText: boundedSearchText(extraSearch),
  }
}

export function basenameOfPath(value: string): string {
  const normalized = value.replace(/\\/g, "/").replace(/\/+$/, "")
  const index = normalized.lastIndexOf("/")
  return index >= 0 ? normalized.slice(index + 1) || normalized : normalized
}
