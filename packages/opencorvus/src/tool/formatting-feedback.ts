import { createTwoFilesPatch } from "diff"
import { MAX_INLINE_DIFF_CHARS, toolTextChange } from "./text-change"

export function formattingFeedback(filePath: string, submitted: string, committed: string): string {
  if (submitted === committed) return ""
  if (submitted.length + committed.length > MAX_INLINE_DIFF_CHARS)
    return "Formatted on disk. " + toolTextChange(filePath, submitted, committed).diff
  return createTwoFilesPatch(filePath, filePath, submitted, committed, "submitted", "committed")
}
