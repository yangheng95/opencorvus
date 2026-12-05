import { createTwoFilesPatch } from "diff"

export function formattingFeedback(filePath: string, submitted: string, committed: string): string {
  if (submitted === committed) return ""
  return createTwoFilesPatch(filePath, filePath, submitted, committed, "submitted", "committed")
}
