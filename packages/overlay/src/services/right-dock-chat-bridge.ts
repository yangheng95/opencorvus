import { localeTag, t } from "../utils/i18n"
import type { EditorDiagnostic, WorkspaceProblems } from "@opencorvus-ai/sdk"
import { documentName, graphemePrefix, spreadsheetCellValueState, type DocumentSelection } from "../utils/document-selection"
import type { FileChange } from "../utils/file-change"
import stripAnsi from "strip-ansi"
import { extToLang } from "../utils/markdown"
import { Lexer } from "marked"
import { extractFileReference, markdownProjectFileReference } from "../utils/markdown.links"
import { markdownLiteralText, markdownResourceReference } from "./artifact-export"
import type { BrowserInspectedElement, BrowserNetworkEntry, BrowserPerfMetrics } from "./browser"
import type { ConsoleItem } from "../utils/browser-devtools"
import type { ComposerAttachmentInput } from "./composer-attachment-acceptance"
import type { TaskBoard } from "../store/board"

const MAX_SNIPPET_CHARS = 8_000
const MAX_TERMINAL_LINES = 60

export interface FileChatContextInput {
  path: string
  projectFile?: boolean
  selectedText?: string
  startLine?: number
  endLine?: number
}

export interface TerminalChatContextInput {
  title?: string
  directory?: string
  exitCode?: number | null
  text: string
  fromSelection: boolean
}

export interface DiffChatContextInput {
  patch?: string
  path: string
  status?: FileChange["status"] | "renamed"
  additions?: number | null
  deletions?: number | null
}

export interface DiffLineCommentChatInput {
  path: string
  previousPath?: string
  line: number
  side: "before" | "after"
  lineText: string
  comment: string
}

export interface WorkspaceSearchSummaryChatInput {
  query: string
  fileCount: number
  matches: readonly { path: string; lineNumber: number; lineText: string; matchCount: number }[]
}

export interface BrowserUrlChatInput {
  url: string
  title?: string
}

interface FileLineReferenceInput {
  path: string
  line?: number
  startLine?: number
  endLine?: number
}

export interface RequirementChatContextInput {
  index: number
  requirement: NonNullable<TaskBoard["requirements"]>[number]
  slices: readonly string[]
}

export interface GoalChatContextInput {
  label?: string
  title: string
  objective?: string
  acceptanceSummary?: string
}

export type RightDockChatContext = string | ComposerAttachmentInput
export type RightDockChatComposerHandler = (context: RightDockChatContext) => unknown

let composer: { handler: RightDockChatComposerHandler; target?: () => string; writableKey?: () => string | undefined } | undefined

export function registerRightDockChatComposerBridge(
  handler: RightDockChatComposerHandler,
  target?: () => string,
  writableKey?: () => string | undefined,
): () => void {
  const registration = { handler, target, writableKey }
  composer = registration
  return () => {
    if (composer === registration) composer = undefined
  }
}

export function documentChatTarget() {
  return composer?.target?.()
}

export function writableDocumentDraftKey() {
  return composer?.writableKey?.()
}

export function sendContextToChat(input: RightDockChatContext, target?: string): boolean {
  const context = typeof input === "string" ? input.trim() : input
  if (!context || !composer || (target !== undefined && target !== documentChatTarget())) return false
  return composer.handler(context) !== false
}

function chooseFence(content: string): string {
  const matches = content.match(/`{3,}/g)
  if (!matches) return "```"
  const longest = matches.reduce((max, item) => Math.max(max, item.length), 3)
  return "`".repeat(longest + 1)
}

function truncateText(text: string, maxChars = MAX_SNIPPET_CHARS): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false }
  return {
    text: `${graphemePrefix(text, maxChars)}\n… [${t("quote.truncated")}]`,
    truncated: true,
  }
}

export function formatDocumentContextForChat(
  selection: DocumentSelection,
  comment: string,
  label: (key: string) => string,
  locale: string,
): string {
  const escape = (s: string) => s.replace(/[\r\n\t\u2028\u2029]+/g, " ").replace(/[\\`|·!#*[\]<>]/g, "\\$&")
  const title = escape(documentName(selection.name) || label("document.untitled"))
  const number = new Intl.NumberFormat(locale, { useGrouping: false })
  const pages = (values: readonly number[]) => values.map(n => number.format(n)).join(", ")
  const header = [title]
  let body: string
  switch (selection.kind) {
    case "delimited":
      header.push(label("table_edit.record") + " " + number.format(selection.sourceRecord),
        label("table_edit.column") + " " + number.format(selection.column))
      body = selection.text
      break
    case "markdown":
      if (selection.heading) header.push(escape(selection.heading))
      if (selection.lines) {
        const [start, end] = selection.lines
        header.push(label(end === start ? "document.line" : "document.lines") + " " + number.format(start) + (end === start ? "" : "–" + number.format(end)))
      }
      body = selection.text
      break
    case "pdf":
      header.push(label(selection.pages.length === 1 ? "document.page" : "document.pages") + " " + pages(selection.pages.map(item => item.page)))
      body = selection.pages.map(({ page, text }) => selection.pages.length === 1 ? text :
        label("document.page") + " " + number.format(page) + "\n" + text).join("\n\n")
      break
    case "docx":
    case "pptx": {
      const singleKey = selection.kind === "docx" ? "document.page" : "document.slide"
      const pluralKey = selection.kind === "docx" ? "document.pages" : "document.slides"
      header.push(label(selection.pages.length === 1 ? singleKey : pluralKey) + " " + pages(selection.pages))
      body = selection.text
      break
    }
    case "xlsx":
      header.push("'" + escape(selection.sheetName.replaceAll("'", "''")) + "'!" + selection.range)
      body = selection.cells.map(cell => {
        const valueState = spreadsheetCellValueState(cell)
        return [
          cell.address,
          ...(cell.formula ? [label("document.formula") + " " + cell.formula] : []),
          label("document.value") + " " + (
            valueState === "uncached_formula"
              ? label("document.result_unavailable")
              : valueState === "empty"
                ? label("document.empty")
                : JSON.stringify(cell.value)
          ),
          ...(valueState === "uncached_formula"
            ? []
            : [label("document.display") + " " + JSON.stringify(cell.displayText)]),
        ].join(" · ")
      }).join("\n") || label("document.no_cells")
      break
  }
  const quote = graphemePrefix(body, MAX_SNIPPET_CHARS)
  const fence = chooseFence(quote)
  const lines = [header.join(" · "), fence + "text", quote, fence]
  if (selection.truncated || quote !== body) lines.push(label("document.truncated"))
  if (comment.trim()) lines.push("", label("document.note") + " " + comment.trim())
  return lines.join("\n")
}

function fileCitation(path: string, location: string, projectFile: boolean): string {
  const label = path + location
  if (projectFile && extractFileReference(label)?.reference.path !== path) {
    // Encode the filename before appending the line suffix. A literal # or
    // %23 in a filename must not become a section or another file's name.
    const destination = "./" + path.replace(/[%#?&:\\`]/g, encodeURIComponent) + location
    return markdownResourceReference(label, destination)
  }
  return `\`${label.replace(/[`\r\n]/g, encodeURI)}\``
}

/** Only offer the standalone citations emitted by the file tools. Preserve all other Markdown verbatim. */
export function movedDraftFileReferences(text: string, destination: (path: string) => string | undefined) {
  const changes: { from: string; to: string }[] = []
  let output = ""
  let offset = 0
  let copied = 0
  for (const block of Lexer.lex(text)) {
    if (!text.startsWith(block.raw, offset)) return
    const start = offset
    offset += block.raw.length
    if (block.type !== "paragraph") continue
    const token = block.tokens[0]
    if (!token || !(block.raw === token.raw || block.raw.startsWith(token.raw + "\n"))) continue
    const ref = token.type === "codespan" ? extractFileReference(token.text)?.reference
      : token.type === "link" ? markdownProjectFileReference(token.href) : undefined
    if (!ref) continue
    const path = ref.path.replace(/^\.\//, "")
    const next = destination(path)
    if (!next || next === path) continue
    const location = fileLocationSuffix({ path, startLine: ref.line, endLine: ref.endLine })
    const suffix = token.raw === fileCitation(path, location, true) ? location : location.replaceAll("L", "")
    if (token.raw !== fileCitation(path, suffix, true)) continue
    changes.push({ from: path + suffix, to: next + suffix })
    output += text.slice(copied, start) + fileCitation(next, suffix, true)
    copied = start + token.raw.length
  }
  if (changes.length) return { changes, text: output + text.slice(copied) }
}

export function formatFileContextForChat(input: FileChatContextInput): string {
  const normalizedPath = input.projectFile ? input.path : documentName(input.path)
  if (!normalizedPath) return ""

  const selected = input.selectedText?.replace(/\r\n/g, "\n") ?? ""
  if (!selected.trim()) {
    return fileCitation(normalizedPath, fileLocationSuffix(input), !!input.projectFile)
  }

  const lineRef =
    input.startLine && input.startLine > 0
      ? input.endLine && input.endLine > input.startLine
        ? `:${input.startLine}-${input.endLine}`
        : `:${input.startLine}`
      : ""
  const lang = extToLang(normalizedPath) || ""
  const { text: body } = truncateText(selected.replace(/\n+$/, ""))
  const fence = chooseFence(body)
  return `${fileCitation(normalizedPath, lineRef, !!input.projectFile)}\n${fence}${lang}\n${body}\n${fence}`
}

export function formatFileLineReference(input: FileLineReferenceInput): string {
  const normalizedPath = input.path.replace(/\\/g, "/").trim()
  return normalizedPath ? normalizedPath + fileLocationSuffix(input) : ""
}

function fileLocationSuffix(input: FileLineReferenceInput): string {
  const start = input.startLine && input.startLine > 0 ? Math.trunc(input.startLine) : undefined
  const end = input.endLine && input.endLine > 0 ? Math.trunc(input.endLine) : undefined
  const line = input.line && input.line > 0 ? Math.trunc(input.line) : undefined
  if (start && end && end > start) return `:L${start}-L${end}`
  const single = start ?? line
  return single ? `:L${single}` : ""
}

export interface ActiveFileLineReference {
  badge: string
  reference: string
  line: number
}

export function resolveFileLineReferenceTarget(input: {
  filePath: string
  inPreview: boolean
  previewSelection?: DocumentSelection
  sourceSelection?: {
    line: number
    startLine: number
    endLine: number
    selectedChars: number
  } | null
}): ActiveFileLineReference | undefined {
  const filePath = input.filePath.trim()
  if (!filePath) return undefined

  if (input.previewSelection?.kind === "markdown" && input.previewSelection.lines) {
    const [rawStart, rawEnd] = input.previewSelection.lines
    if (Number.isInteger(rawStart) && rawStart >= 1 && Number.isInteger(rawEnd) && rawEnd >= 1) {
      const startLine = Math.min(rawStart, rawEnd)
      const endLine = Math.max(rawStart, rawEnd)
      const reference = formatFileLineReference({ path: filePath, line: startLine, startLine, endLine })
      if (!reference) return undefined
      return {
        badge: endLine > startLine ? `L${startLine}-L${endLine}` : `L${startLine}`,
        reference,
        line: startLine,
      }
    }
  }

  if (input.inPreview) return undefined

  const info = input.sourceSelection
  if (!info) {
    const reference = formatFileLineReference({ path: filePath, line: 1 })
    return reference ? { badge: "L1", reference, line: 1 } : undefined
  }
  const hasRange = info.selectedChars > 0 && info.endLine > info.startLine
  const reference = formatFileLineReference({
    path: filePath,
    line: info.line,
    startLine: info.selectedChars > 0 ? info.startLine : undefined,
    endLine: info.selectedChars > 0 ? info.endLine : undefined,
  })
  if (!reference) return undefined
  return {
    badge: hasRange ? `L${info.startLine}-L${info.endLine}` : `L${info.line}`,
    reference,
    line: info.selectedChars > 0 ? info.startLine : info.line,
  }
}

export function cleanTerminalOutputForCopy(rawText: string, maxLines = 80): string {
  const cleaned = stripAnsi(rawText)
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))

  while (cleaned.length > 0 && cleaned[0] === "") cleaned.shift()
  while (cleaned.length > 0 && cleaned[cleaned.length - 1] === "") cleaned.pop()
  if (cleaned.length === 0) return ""
  return (maxLines > 0 ? cleaned.slice(-maxLines) : cleaned).join("\n")
}

export function formatTerminalContextForChat(input: TerminalChatContextInput): string {
  const bodyRaw = cleanTerminalOutputForCopy(input.text, input.fromSelection ? 0 : MAX_TERMINAL_LINES)
  if (!bodyRaw) return ""

  const { text: body } = truncateText(bodyRaw)
  const fence = chooseFence(body)
  const metaParts: string[] = []
  if (input.title?.trim()) metaParts.push(input.title.trim())
  if (input.exitCode !== undefined && input.exitCode !== null) metaParts.push(t("quote.exit", { code: input.exitCode }))
  const header = metaParts.length > 0 ? `${t("quote.terminal")} (${metaParts.join(" · ")}):` : `${t("quote.terminal")}:`
  return `${header}\n${fence}text\n${body}\n${fence}`
}

export function formatTerminalCommandBlockForChat(input: {
  command: string
  output: string
  exitCode?: number | null
  title?: string
}): string {
  return formatTerminalContextForChat({
    title: input.title,
    exitCode: input.exitCode,
    text: `$ ${input.command.trim()}\n${input.output}`,
    fromSelection: true,
  })
}

export function formatDiffContextForChat(input: DiffChatContextInput): string {
  const normalizedPath = input.path.replace(/\\/g, "/").trim()
  if (!normalizedPath) return ""
  const metaParts: string[] = []
  if (input.status) metaParts.push(input.status)
  if (typeof input.additions === "number" && typeof input.deletions === "number") {
    metaParts.push(`+${input.additions} -${input.deletions}`)
  }
  const heading = metaParts.length > 0 ? `\`${normalizedPath}\` (${metaParts.join(", ")})` : `\`${normalizedPath}\``

  if (input.patch) {
    const { text: body } = truncateText(input.patch.replace(/\n$/, ""))
    const fence = chooseFence(body)
    return `${heading}\n${fence}diff\n${body}\n${fence}`
  }

  return heading
}

export function formatDiffLineCommentForChat(input: DiffLineCommentChatInput): string {
  const normalizedPath = input.path.replace(/\\/g, "/").trim()
  const comment = input.comment.trim()
  if (!normalizedPath || !comment) return ""
  const before = input.side === "before"
  const side = t(before ? "quote.before" : "quote.after")
  const source = input.previousPath
  // The original path describes historical content. Only the destination
  // can be opened in the current project, and its line numbers may differ.
  const heading = source
    ? [
        `${t("diff.original_path")} · ${markdownLiteralText(source)}${before ? `:L${input.line} (${side})` : ""}`,
        `${t("diff.destination_path")} · ${fileCitation(normalizedPath, before ? "" : `:L${input.line}`, true)}${before ? "" : ` (${side})`}`,
      ].join("\n")
    : t("quote.review", { path: normalizedPath, line: input.line, side })
  const codeLine = input.lineText.replace(/\r?\n$/, "")
  const lang = extToLang(before && source ? source : normalizedPath) || ""
  if (!codeLine.trim()) {
    return `${heading}\n${comment}`
  }
  const fence = chooseFence(codeLine)
  return `${heading}\n${fence}${lang}\n${codeLine}\n${fence}\n${comment}`
}

export function formatWorkspaceSearchResultsForChat(input: WorkspaceSearchSummaryChatInput): string {
  const query = input.query
  if (!query.trim() || input.matches.length === 0) return ""
  const cap = 25
  const shown = input.matches.slice(0, cap)
  const lines = shown.map((item) => {
    const citation = fileCitation(item.path, `:${item.lineNumber}`, true)
    const snippet = item.lineText.replace(/\r?\n$/, "").trim()
    return `- ${citation} — ${snippet}`
  })
  const totalMatches = input.matches.reduce((sum, item) => sum + item.matchCount, 0)
  const remaining = input.matches.slice(cap).reduce((sum, item) => sum + item.matchCount, 0)
  const overflow = remaining > 0 ? `\n… (${t("quote.more", { count: remaining.toLocaleString(localeTag()) })})` : ""
  const heading = t(input.fileCount === 1 ? "quote.search_single" : "quote.search", {
    query, matches: totalMatches.toLocaleString(localeTag()), files: input.fileCount.toLocaleString(localeTag()),
  })
  return `${heading}\n${lines.join("\n")}${overflow}`
}

export function formatBrowserUrlForChat(input: BrowserUrlChatInput): string {
  const url = input.url.trim()
  if (!url) return ""
  const title = input.title?.trim()
  return title ? `[${title}](${url})` : url
}

export function resolveBrowserPreviewUrlActions(input: {
  url: string
  bookmarkUrl?: string
  title?: string
  embedFrameDiverged: boolean
  bookmarked?: boolean
}): {
  bookmarkUrl: string
  bookmarkLabelKey:
    | "browser_preview.bookmark.add"
    | "browser_preview.bookmark.remove"
    | "browser_preview.bookmark.add_start_url"
    | "browser_preview.bookmark.remove_start_url"
  copyLabelKey: "browser_preview.web.copy_url" | "browser_preview.web.copy_start_url"
  sendLabelKey: "browser_preview.send_url_to_chat" | "browser_preview.send_start_url_to_chat"
  openExternalLabelKey: "browser_preview.web.open_new_tab" | "browser_preview.web.open_start_url_new_tab"
  chatText: string
} {
  const bookmarkUrl = (input.bookmarkUrl ?? input.url).trim()
  if (input.embedFrameDiverged) {
    return {
      bookmarkUrl,
      bookmarkLabelKey: input.bookmarked
        ? "browser_preview.bookmark.remove_start_url"
        : "browser_preview.bookmark.add_start_url",
      copyLabelKey: "browser_preview.web.copy_start_url",
      sendLabelKey: "browser_preview.send_start_url_to_chat",
      openExternalLabelKey: "browser_preview.web.open_start_url_new_tab",
      chatText: formatBrowserUrlForChat({ url: input.url }),
    }
  }
  return {
    bookmarkUrl,
    bookmarkLabelKey: input.bookmarked ? "browser_preview.bookmark.remove" : "browser_preview.bookmark.add",
    copyLabelKey: "browser_preview.web.copy_url",
    sendLabelKey: "browser_preview.send_url_to_chat",
    openExternalLabelKey: "browser_preview.web.open_new_tab",
    chatText: formatBrowserUrlForChat({ url: input.url, title: input.title }),
  }
}

export function formatBrowserScreenshotForChat(input: BrowserUrlChatInput & {
  filename: string
  width: number
  height: number
  attachmentUrl: string
}): string {
  const label = (value: string) => value.trim().replace(/\s+/g, " ").replace(/[\\[\]]/g, "\\$&")
  const link = (value: string) => value.replace(/[()<>\s]/g, (char) => "%" + char.charCodeAt(0).toString(16).toUpperCase())
  const source = formatBrowserUrlForChat({ title: label(input.title || ""), url: link(input.url) })
  return `![${label(input.filename)} · ${input.width} × ${input.height}](${link(input.attachmentUrl)})\n${source}`
}

function browserEvidence(section: "console" | "network" | "elements" | "performance", data: object) {
  const { text } = truncateText(JSON.stringify(data, null, 2))
  const fence = chooseFence(text)
  return `### ${t("browser_devtools.title")} · ${t(`browser_devtools.${section}`)}\n${fence}json\n${text}\n${fence}`
}

export function formatBrowserConsoleForChat(input: { url: string; entries: readonly ConsoleItem[] }) {
  return browserEvidence("console", { url: input.url, entries: input.entries.map(({ id, ...entry }) => entry) })
}

export function formatBrowserNetworkForChat(input: { url: string; entries: readonly BrowserNetworkEntry[] }) {
  return browserEvidence("network", { url: input.url, entries: input.entries.map(({ id, ...entry }) => entry) })
}

export function formatBrowserElementForChat(input: { url: string; element: BrowserInspectedElement; comment?: string }) {
  const evidence = browserEvidence("elements", { url: input.url, element: input.element })
  return input.comment?.trim() ? `${evidence}\n\n${input.comment}` : evidence
}

export function formatBrowserPerfForChat(input: BrowserUrlChatInput & { perf: BrowserPerfMetrics }) {
  return browserEvidence("performance", input)
}

function parseQualifiedRequirementID(id: string | undefined): { setID?: string; localID: string } {
  const raw = (id ?? "").trim()
  if (!raw) return { localID: "" }
  const sep = raw.lastIndexOf(":")
  if (sep > 0 && sep < raw.length - 1) {
    return { setID: raw.slice(0, sep).trim(), localID: raw.slice(sep + 1).trim() }
  }
  return { localID: raw }
}

export function requirementDisplayCode(
  id: string | undefined,
  originalIndex: number,
  options?: { disambiguateSet?: boolean },
): string {
  const { setID, localID } = parseQualifiedRequirementID(id)
  const match = /^req(?:uirement)?[\s_-]*0*(\d+)$/i.exec(localID)
  const base = match
    ? `REQ ${String(Math.max(1, Number(match[1]))).padStart(2, "0")}`
    : localID || `REQ ${String(Math.max(1, originalIndex)).padStart(2, "0")}`
  if (options?.disambiguateSet && setID) {
    return `${base} · #${setID.slice(-4)}`
  }
  return base
}

export function formatRequirementContextForChat(
  input: RequirementChatContextInput & { disambiguateSet?: boolean },
): string {
  const { requirement, slices } = input
  const code = requirementDisplayCode(requirement.id, input.index, { disambiguateSet: input.disambiguateSet })
  const lines = [
    `${t("quote.requirement")} [${code}]: ${requirement.description.trim()}`,
    `${t("quote.acceptance")}: ${requirement.acceptanceCriteria}`,
    `${t("task_scope.non_goals")}: ${requirement.nonGoals}`,
  ]
  if (slices.length) lines.push(`${t("task_scope.goals")}:\n${slices.join("\n")}`)
  return lines.join("\n")
}

export function formatGoalContextForChat(input: GoalChatContextInput): string {
  const title = input.title.trim()
  if (!title) return ""
  const label = input.label?.trim()
  const heading = label
    ? t("progress.goal.title", { label: `[${label}]`, title })
    : `${t("task_scope.goals")}: ${title}`
  const lines = [heading]
  if (input.objective?.trim()) lines.push(`${t("quote.objective")}: ${input.objective.trim()}`)
  if (input.acceptanceSummary?.trim()) lines.push(`${t("quote.acceptance")}: ${input.acceptanceSummary.trim()}`)
  return lines.join("\n")
}

export function formatProblemDiagnosticForChat(path: string, item: EditorDiagnostic): string {
  const source = [item.source, item.code].filter(value => value !== undefined).join(" ")
  const text = path + ":" + item.line + ":" + item.character + " · " + item.severity +
    (source ? " [" + source + "]" : "") + "\n" + item.message
  const fence = chooseFence(text)
  return [fence + "text", text, fence].join("\n")
}

export function formatProblemsSummaryForChat(problems: WorkspaceProblems): string {
  return problems.files.flatMap(file => file.diagnostics.filter(item => item.severity === "error")
    .map(item => formatProblemDiagnosticForChat(file.path, item))).join("\n\n")
}

export function appendToDraftText(existing: string, addition: string): string {
  const trimmedAddition = addition.trim()
  if (!trimmedAddition) return existing
  if (!existing.trim()) return `${trimmedAddition}\n`
  const base = existing.replace(/[ \t]+$/g, "")
  const separator = base.endsWith("\n\n") ? "" : base.endsWith("\n") ? "\n" : "\n\n"
  return `${base}${separator}${trimmedAddition}\n`
}
