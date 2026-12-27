import path from "node:path"
import { visibleMentionDirectiveRanges } from "@opencorvus-ai/transport-protocol"
import { sliceUtf16 } from "@/util/utf8"

export function boundTitleLine(line: string) {
  return line.length <= 80 ? line : sliceUtf16(line, 0, 77) + "..."
}

const TITLE_LINE_SEPARATOR_RE = /\r\n|[\r\n\u2028\u2029]/u

/** Filenames are literal labels, even when they look like mention directives. */
export function deriveFileTitle(filename: string) {
  const name = path.win32.basename(filename).replace(/[\r\n\u2028\u2029]+/gu, " ").trim()
  return name ? boundTitleLine(name) : undefined
}

export function deriveTitle(request: string, prefix = "") {
  let bodyStart = 0
  for (const reference of visibleMentionDirectiveRanges(request)) {
    if (!reference.value.trim() || request.slice(bodyStart, reference.start).trim()) break
    bodyStart = reference.end
  }
  const body = request.slice(bodyStart)
  const titleText = body.trim() ? body : request
  const line = titleText
    .split(TITLE_LINE_SEPARATOR_RE)
    .map((item) => item.trim())
    .find(Boolean)
  return boundTitleLine(prefix + (line ?? "Untitled task"))
}
