import { parseFileReference, type FileReference } from "./file-reference"
import { decodeMarkdownFilePath } from "./server-path"

export const MARKDOWN_DATA_IMAGE_CHAR_LIMIT = 120_000

// ── Extension → language mapping ──

const EXT_LANG: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  pyi: "python",
  rs: "rust",
  go: "go",
  java: "java",
  c: "cpp",
  h: "cpp",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  css: "css",
  scss: "css",
  less: "css",
  html: "xml",
  htm: "xml",
  xml: "xml",
  svg: "xml",
  json: "json",
  jsonc: "json",
  yaml: "yaml",
  yml: "yaml",
  toml: "yaml",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  sql: "sql",
  md: "markdown",
  mdx: "markdown",
  diff: "diff",
  patch: "diff",
}

export function extToLang(filePath: string): string {
  const ext = filePath.split(".").pop()?.toLowerCase() ?? ""
  return EXT_LANG[ext] ?? "plaintext"
}

export function normalizePlainUrlMatch(raw: string): { raw: string; href: string } | null {
  const bounded = trimPlainUrlBoundary(raw)
  if (!bounded) return null
  const href = /^www\./i.test(bounded) ? `http://${bounded}` : bounded
  return safeMarkdownHref(href) ? { raw: bounded, href } : null
}

function trimPlainUrlBoundary(raw: string): string {
  let url = raw
  const delimiterIndex = url.search(/["'`<>]/)
  if (delimiterIndex >= 0) url = url.slice(0, delimiterIndex)
  url = url.replace(/[.,;:!?]+$/g, "")
  url = trimUnbalancedClosing(url, "(", ")")
  url = trimUnbalancedClosing(url, "[", "]")
  url = trimUnbalancedClosing(url, "{", "}")
  return url
}

function trimUnbalancedClosing(value: string, open: string, close: string): string {
  let output = value
  while (output.endsWith(close) && countChar(output, close) > countChar(output, open)) {
    output = output.slice(0, -1)
  }
  return output
}

function countChar(value: string, char: string): number {
  let count = 0
  for (const item of value) {
    if (item === char) count++
  }
  return count
}

export function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/'/g, "&#39;")
}

function normaliseMarkdownUrl(raw: string): string {
  return String(raw || "")
    .trim()
    .replace(/[\u0000-\u001f\u007f\s]+/g, "")
}

function protocolForMarkdownUrl(raw: string): string {
  const match = normaliseMarkdownUrl(raw).match(/^([a-z][a-z0-9+.-]*):/i)
  return match ? match[1].toLowerCase() : ""
}

export function safeMarkdownHref(raw: string): string {
  const url = normaliseMarkdownUrl(raw)
  if (!url) return ""
  const protocol = protocolForMarkdownUrl(url)
  if (!protocol || protocol === "http" || protocol === "https" || protocol === "mailto") return url
  return ""
}

export function safeMarkdownImageSrc(raw: string): string {
  const url = normaliseMarkdownUrl(raw)
  if (!url) return ""
  const protocol = protocolForMarkdownUrl(url)
  if (!protocol || protocol === "http" || protocol === "https") return url
  if (/^data:image\/(?:png|jpe?g|gif|webp|avif);base64,/i.test(url)) {
    return url.length <= MARKDOWN_DATA_IMAGE_CHAR_LIMIT ? url : ""
  }
  return ""
}

export function isHttpUrl(raw: string): boolean {
  return /^https?:\/\//i.test(raw)
}

export function browserPreviewAttrs(raw: string): string {
  return isHttpUrl(raw) ? ` data-browser-preview-url="${escapeAttr(raw)}"` : ""
}

// Recognized extensions provide path evidence for codespans and retain the
// established opening policy for explicit Markdown file destinations.
const FILE_EXT_RE =
  /\.(?:ts|tsx|js|jsx|mts|cts|mjs|cjs|json|jsonl|ndjson|jsonc|md|mdx|css|scss|less|html|htm|xml|svg|svgz|png|jpg|jpeg|gif|bmp|webp|ico|tif|tiff|avif|apng|jxl|heic|heif|raw|cr2|nef|arw|dng|orf|raf|pef|x3f|yaml|yml|toml|py|pyi|rs|go|java|c|h|cpp|cc|cxx|hpp|sh|bash|zsh|sql|rb|php|lua|kt|swift|dart|vue|astro|conf|ini|env|lock|txt|pdf|csv|tsv|xls|xlsx|xlsm|ods|doc|docx|odt|ppt|pptx|odp)$/i

export function markdownProjectFileReference(raw: string): FileReference | null {
  // Split the cited location off first: `src/a.ts:42` has to clear the
  // `scheme:` guard and the end-anchored extension test on its path half alone.
  const reference = parseFileReference(String(raw || "").trim())
  const value = reference.path
  if (!value || /[\u0000-\u001f\u007f]/.test(value)) return null
  if (value.startsWith("#") || value.startsWith("//") || /^\/attachment(?:\/|$)/i.test(value)) return null
  const windowsAbsolutePath = /^[A-Za-z]:[\\/]/.test(value)
  if (!windowsAbsolutePath && /^[a-z][a-z0-9+.-]*:/i.test(value)) return null
  const fragmentIndex = value.indexOf("#")
  const path = fragmentIndex === -1 ? value : value.slice(0, fragmentIndex)
  const markdownSection = fragmentIndex === -1 ? undefined : value.slice(fragmentIndex + 1)
  if (path.includes("?")) return null
  let decoded: string
  try {
    decoded = decodeMarkdownFilePath(path)
  } catch {
    return null
  }
  if (!FILE_EXT_RE.test(decoded)) {
    if (markdownSection !== undefined) return null
    const filename = decoded.slice(Math.max(decoded.lastIndexOf("/"), decoded.lastIndexOf("\\")) + 1)
    if (!filename || filename === "." || filename === "..") return null
    // An authored filename carries its own evidence, including custom formats.
    // Explicit relative prefixes also identify extensionless local files.
    if (!/^\.\.?\//.test(path) && !/\.[^./\\]+$/.test(filename)) return null
    return { ...reference, path: decoded, workbenchOnly: true }
  }
  if (markdownSection === undefined) return { ...reference, path: decoded }
  if (!markdownSection || reference.line !== undefined || extToLang(decoded) !== "markdown") return null
  return { path: decoded, markdownSection }
}

/**
 * Decide whether a codespan's text is a file path reference. Returns the cited
 * reference — path plus the optional line, column or range, which is what
 * makes the click land on the cited line rather than the top of the file — and
 * the display label (original text). Returns null for non-path content
 * (commands, identifiers, URLs, etc.).
 */
export function extractFileReference(text: string): { display: string; reference: FileReference } | null {
  const s = text.trim()
  if (!s) return null
  // Reject URLs and protocol-ish strings.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return null
  if (s.startsWith("-")) return null
  // Split the cited location off; the guards below judge the path half.
  const reference = parseFileReference(s)
  const pathPart = reference.path
  // A rooted Windows drive prefix belongs to the path; its colon is not a
  // protocol or a cited location. The remaining path uses the same token
  // grammar as relative and Unix paths. Preserve letters, numbers and combining
  // marks from every script without normalizing the authored filename.
  if (!/^(?:[A-Za-z]:[\\/])?[\p{L}\p{N}\p{M}_./\\@~ -]+$/u.test(pathPart)) return null
  // Separators alone have no file component to identify; retain literal code.
  if (/^[\\/]+$/.test(pathPart)) return null
  const hasSlash = /[\/\\]/.test(pathPart)
  const hasFileExt = FILE_EXT_RE.test(pathPart)
  // Multiword code needs both a known filename suffix and an explicit
  // location. Preserve spaces inside the filename, including repeated ones.
  if (pathPart.includes(" ") && (!hasFileExt || reference.line === undefined)) return null
  // Rooted words also spell commands/routes. A single leading backslash can
  // introduce multiple literal escapes; extra separators do not identify a file.
  // Require an extension or cited location for these ambiguous forms, while
  // explicit relative, drive-qualified and UNC paths retain their own evidence.
  const ambiguousRoot = /^[\\/][^/\\]+[\\/]?$/.test(pathPart) || /^\\[^\\]/.test(pathPart)
  if (ambiguousRoot && !hasFileExt && reference.line === undefined) return null
  // Multi-segment slash paths without a file extension or cited line (e.g.
  // `/work-ledger/events`, `/global/config`) are typically HTTP/API routes rather
  // than workspace files unless rooted under a standard Unix system directory.
  const unixFilesystemRoot =
    /^\/(?:Users|home|tmp|var|etc|opt|srv|mnt|Volumes|root|usr|bin|sbin|lib|proc|sys|dev|run|private|Applications|System|Library)\//
  if (
    pathPart.startsWith("/") &&
    !pathPart.startsWith("//") &&
    !hasFileExt &&
    reference.line === undefined &&
    !unixFilesystemRoot.test(pathPart)
  ) {
    return null
  }
  const hasPathPrefix = /^(?:[A-Za-z]:[\\/]|[\\/]|\.{1,2}[\\/]|~[\\/])/.test(pathPart)
  // A bare filename can simply be code prose, and does not identify a file
  // in the current workspace. A separator also occurs in concepts and MIME
  // types, so unprefixed paths need a file extension. Explicit paths and
  // located filenames express a target;
  // explicit Markdown links use their own authored destinations.
  if (!hasPathPrefix && !(hasFileExt && (hasSlash || reference.line !== undefined))) return null
  // Reject isolated extensions like ".ts".
  if (/^\.\w+$/.test(pathPart)) return null
  return { display: s, reference }
}

export function escapeHtml(str: string): string {
  if (!str) return ""
  return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
}
