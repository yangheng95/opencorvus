import type { IconName } from "../components/ui/Icon"

const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "bmp",
  "ico",
  "avif",
  "tif",
  "tiff",
  "heic",
  "heif",
])

const MARKUP_EXTENSIONS = new Set(["html", "htm", "xhtml", "xml", "xsl", "xslt", "rss", "atom"])

const STYLE_EXTENSIONS = new Set(["css", "scss", "sass", "less", "styl", "pcss"])

const CODE_EXTENSIONS = new Set([
  "js",
  "mjs",
  "cjs",
  "jsx",
  "ts",
  "mts",
  "cts",
  "tsx",
  "py",
  "pyi",
  "pyw",
  "rs",
  "go",
  "java",
  "kt",
  "kts",
  "swift",
  "c",
  "cc",
  "cpp",
  "cxx",
  "h",
  "hh",
  "hpp",
  "cs",
  "rb",
  "php",
  "lua",
  "r",
  "scala",
  "zig",
  "dart",
  "vue",
  "svelte",
  "astro",
  "sql",
  "graphql",
  "gql",
  "proto",
  "wasm",
])

const STRUCTURED_DATA_EXTENSIONS = new Set([
  "json",
  "jsonl",
  "ndjson",
  "jsonc",
  "json5",
  "yaml",
  "yml",
  "toml",
  "ini",
  "cfg",
  "conf",
  "env",
  "properties",
])

const SPREADSHEET_EXTENSIONS = new Set(["xlsx", "xls", "xlsm", "xlsb", "csv", "tsv", "ods", "numbers", "parquet"])

const PRESENTATION_EXTENSIONS = new Set(["pptx", "ppt", "pptm", "odp", "key"])

const ARCHIVE_EXTENSIONS = new Set(["zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar", "zst"])

const SHELL_EXTENSIONS = new Set(["sh", "bash", "zsh", "fish", "ps1", "psm1", "bat", "cmd"])

const AUDIO_EXTENSIONS = new Set(["mp3", "wav", "ogg", "flac", "aac", "m4a", "opus", "wma", "aiff"])

const VIDEO_EXTENSIONS = new Set(["mp4", "webm", "mov", "mkv", "avi", "m4v", "wmv", "flv", "ogv"])

const MODEL_3D_EXTENSIONS = new Set(["glb", "gltf", "obj", "stl", "fbx", "usdz", "ply", "3mf"])

const DATABASE_EXTENSIONS = new Set(["db", "sqlite", "sqlite3", "duckdb", "mdb"])

function normalizedExtension(path?: string | null): string {
  const raw = String(path || "").trim()
  if (!raw) return ""
  const base = raw.split(/[\\/]/).at(-1) || ""
  const dot = base.lastIndexOf(".")
  if (dot <= 0 || dot === base.length - 1) return ""
  return base.slice(dot + 1).toLowerCase()
}

/**
 * Single-source semantic file-type icon resolver backed by the overlay's
 * open-source Lucide icon registry.
 */
export function fileIconName(path?: string | null, mediaType?: string | null): IconName {
  const ext = normalizedExtension(path)
  if (ext) {
    if (IMAGE_EXTENSIONS.has(ext)) return "file-image"
    if (MARKUP_EXTENSIONS.has(ext)) return "file-markup"
    if (STYLE_EXTENSIONS.has(ext)) return "file-style"
    if (CODE_EXTENSIONS.has(ext)) return "file-code"
    if (STRUCTURED_DATA_EXTENSIONS.has(ext)) return "file-braces"
    if (SPREADSHEET_EXTENSIONS.has(ext)) return "file-spreadsheet"
    if (PRESENTATION_EXTENSIONS.has(ext)) return "presentation"
    if (ARCHIVE_EXTENSIONS.has(ext)) return "file-archive"
    if (SHELL_EXTENSIONS.has(ext)) return "file-terminal"
    if (AUDIO_EXTENSIONS.has(ext)) return "file-audio"
    if (VIDEO_EXTENSIONS.has(ext)) return "file-video"
    if (MODEL_3D_EXTENSIONS.has(ext)) return "file-model"
    if (DATABASE_EXTENSIONS.has(ext)) return "database"
  }

  const mime = String(mediaType || "")
    .split(";")[0]
    ?.trim()
    .toLowerCase()
  if (mime) {
    if (mime.startsWith("image/")) return "file-image"
    if (mime.startsWith("audio/")) return "file-audio"
    if (mime.startsWith("video/")) return "file-video"
    if (mime.startsWith("model/")) return "file-model"
    if (mime === "text/html" || mime === "application/xhtml+xml" || mime.endsWith("+xml") || mime === "application/xml" || mime === "text/xml") {
      return "file-markup"
    }
    if (mime === "text/css") return "file-style"
    if (mime === "application/json" || mime.endsWith("+json") || mime === "application/x-ndjson" || mime === "application/yaml" || mime === "text/yaml") {
      return "file-braces"
    }
    if (
      mime === "text/csv" ||
      mime === "text/tab-separated-values" ||
      mime === "application/vnd.ms-excel" ||
      mime.includes("spreadsheetml")
    ) {
      return "file-spreadsheet"
    }
    if (mime === "application/vnd.ms-powerpoint" || mime.includes("presentationml")) {
      return "presentation"
    }
    if (
      mime === "application/zip" ||
      mime === "application/x-zip-compressed" ||
      mime === "application/gzip" ||
      mime === "application/x-tar" ||
      mime === "application/x-7z-compressed"
    ) {
      return "file-archive"
    }
    if (
      mime === "application/javascript" ||
      mime === "text/javascript" ||
      mime === "application/typescript" ||
      mime === "text/x-python" ||
      mime === "application/sql"
    ) {
      return "file-code"
    }
    if (mime === "application/x-sh" || mime === "text/x-shellscript") return "file-terminal"
    if (mime === "application/vnd.sqlite3" || mime === "application/x-sqlite3") return "database"
  }

  return "file-document"
}
