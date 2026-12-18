import { createTwoFilesPatch } from "diff"
import stripAnsi from "strip-ansi"
import { extToLang } from "../utils/markdown"

const MAX_SNIPPET_CHARS = 8_000
const MAX_TERMINAL_LINES = 60

export interface FileChatContextInput {
  path: string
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
  path: string
  status?: "added" | "deleted" | "modified"
  additions?: number | null
  deletions?: number | null
  before?: string
  after?: string
}

export type RightDockChatComposerHandler = (formattedContext: string) => void

let composerHandler: RightDockChatComposerHandler | undefined

export function registerRightDockChatComposerBridge(handler: RightDockChatComposerHandler): () => void {
  composerHandler = handler
  return () => {
    if (composerHandler === handler) composerHandler = undefined
  }
}

export function sendContextToChat(formattedContext: string): boolean {
  const trimmed = formattedContext.trim()
  if (!trimmed || !composerHandler) return false
  composerHandler(trimmed)
  return true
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
    text: `${text.slice(0, maxChars)}\n… [truncated]`,
    truncated: true,
  }
}

export function formatFileContextForChat(input: FileChatContextInput): string {
  const normalizedPath = input.path.replace(/\\/g, "/").trim()
  if (!normalizedPath) return ""

  const selected = input.selectedText?.replace(/\r\n/g, "\n") ?? ""
  if (!selected.trim()) {
    if (input.startLine && input.startLine > 0) {
      const rangeSuffix =
        input.endLine && input.endLine > input.startLine
          ? `L${input.startLine}-L${input.endLine}`
          : `L${input.startLine}`
      return `\`${normalizedPath}:${rangeSuffix}\``
    }
    return `\`${normalizedPath}\``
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
  return `\`${normalizedPath}${lineRef}\`\n${fence}${lang}\n${body}\n${fence}`
}

export function formatTerminalContextForChat(input: TerminalChatContextInput): string {
  const cleaned = stripAnsi(input.text)
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))

  while (cleaned.length > 0 && cleaned[0] === "") cleaned.shift()
  while (cleaned.length > 0 && cleaned[cleaned.length - 1] === "") cleaned.pop()
  if (cleaned.length === 0) return ""

  const boundedLines = input.fromSelection ? cleaned : cleaned.slice(-MAX_TERMINAL_LINES)
  const { text: body } = truncateText(boundedLines.join("\n"))
  const fence = chooseFence(body)
  const metaParts: string[] = []
  if (input.title?.trim()) metaParts.push(input.title.trim())
  if (input.exitCode !== undefined && input.exitCode !== null) metaParts.push(`exit ${input.exitCode}`)
  const header = metaParts.length > 0 ? `Terminal (${metaParts.join(" · ")}):` : "Terminal:"
  return `${header}\n${fence}text\n${body}\n${fence}`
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

  if (typeof input.before === "string" && typeof input.after === "string" && input.before !== input.after) {
    const patch = createTwoFilesPatch(
      `a/${normalizedPath}`,
      `b/${normalizedPath}`,
      input.before,
      input.after,
      "",
      "",
      { context: 3 },
    )
    const trimmedPatch = patch
      .replace(/^=+\r?\n/, "")
      .replace(/^Index:.*\r?\n/, "")
      .trim()
    const { text: body } = truncateText(trimmedPatch)
    const fence = chooseFence(body)
    return `${heading}\n${fence}diff\n${body}\n${fence}`
  }

  return heading
}

export function appendToDraftText(existing: string, addition: string): string {
  const trimmedAddition = addition.trim()
  if (!trimmedAddition) return existing
  if (!existing.trim()) return `${trimmedAddition}\n`
  const base = existing.replace(/[ \t]+$/g, "")
  const separator = base.endsWith("\n\n") ? "" : base.endsWith("\n") ? "\n" : "\n\n"
  return `${base}${separator}${trimmedAddition}\n`
}
