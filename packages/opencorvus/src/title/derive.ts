import { visibleMentionDirectiveRanges } from "@opencorvus-ai/transport-protocol"
import { sliceUtf16 } from "@/util/utf8"

export function boundTitleLine(line: string) {
  return line.length <= 80 ? line : sliceUtf16(line, 0, 77) + "..."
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
    .split("\n")
    .map((item) => item.trim())
    .find(Boolean)
  return boundTitleLine(prefix + (line ?? "Untitled task"))
}
