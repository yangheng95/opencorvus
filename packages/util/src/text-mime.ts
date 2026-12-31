import { baseMediaType } from "./mime.js"

const TEXT_APP_MIMES = new Set([
  "application/json",
  "application/jsonl",
  "application/x-ndjson",
  "application/xml",
  "application/yaml",
  "application/x-yaml",
  "application/toml",
  "application/x-toml",
  "application/javascript",
  "application/typescript",
  "application/x-sh",
  "application/x-shellscript",
  "application/sql",
])

const TEXT_EXTS = new Set([
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "py",
  "go",
  "rs",
  "c",
  "cpp",
  "h",
  "hpp",
  "java",
  "rb",
  "sh",
  "bat",
  "ps1",
  "html",
  "css",
  "scss",
  "less",
  "sql",
  "toml",
  "yaml",
  "yml",
  "json",
  "geojson",
  "ipynb",
  "jsonl",
  "ndjson",
  "xml",
  "csv",
  "tsv",
  "log",
  "md",
  "markdown",
  "mmd",
  "patch",
  "txt",
  "rst",
])

/**
 * Returns true if the MIME type (+ optional filename) represents text content
 * that should be decoded and injected as readable text, rather than passed as
 * a binary file part to the model.
 */
export function isDecodableText(mime: string, filename?: string): boolean {
  const normalizedMime = baseMediaType(mime)
  if (normalizedMime.startsWith("text/")) return true
  if (TEXT_APP_MIMES.has(normalizedMime)) return true
  if (normalizedMime.endsWith("+json") || normalizedMime.endsWith("+xml")) return true
  if (normalizedMime === "application/octet-stream" && filename) {
    const base = filename.split(/[\\/]/).pop() ?? ""
    const dot = base.lastIndexOf(".")
    const ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : ""
    return TEXT_EXTS.has(ext)
  }
  return false
}
