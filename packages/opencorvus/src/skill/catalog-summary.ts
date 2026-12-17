import { sliceUtf16 } from "@/util/utf8"

export function skillCatalogSummary(raw: string, maxChars = 240): string {
  const collapsed = raw.replace(/\s+/g, " ").trim()
  if (collapsed.length <= maxChars) return collapsed
  return `${sliceUtf16(collapsed, 0, maxChars - 1).trimEnd()}…`
}
