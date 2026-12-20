import type { MarkdownBlockSource } from "../utils/markdown-source-map"
import type { readingStats } from "../utils/markdown-reading"
import type { loadedLocaleCatalog } from "../utils/i18n"

// A fenced block in a conversation keeps its source until it intersects the
// viewport. The same worker renders that source with normal Markdown rules.
export type MarkdownOutput = string | { code: string; lines: number } | {
  html: string
  images?: string[]
  source?: MarkdownBlockSource
  stats?: ReturnType<typeof readingStats>
}

export type MarkdownRenderRequest = {
  output?: boolean
  document?: boolean
  deferCode: boolean
  owner: number
  revision: number
  text: string
  streaming: boolean
  userInput: boolean
  locale: string
  localeSeq: number
  catalog?: ReturnType<typeof loadedLocaleCatalog>
  copyIcon: string
}

export type MarkdownRenderReply = {
  owner: number
  revision: number
  start: number
  html: MarkdownOutput[]
  done: boolean
  error?: string
}
