import { sliceUtf16 } from "@/util/utf8"
import { createMarkdownParser } from "@opencorvus-ai/util/markdown-preview"
import { lazy } from "@opencorvus-ai/util/lazy"

const parser = lazy(createMarkdownParser)

/** A crystallized skill's scope must be visible before the model decides to load it. */
export function skillTriggerSignature(content: string) {
  const paragraphs: string[] = []
  let inSignature = false
  for (const block of parser().lexer(content)) {
    if (block.type === "heading" && block.depth <= 2) {
      if (inSignature) break
      inSignature = block.depth === 2 && block.text.trim() === "Trigger Signature"
    } else if (inSignature && (block.type === "paragraph" || block.type === "list")) {
      paragraphs.push(block.raw.trim())
    }
  }
  return paragraphs.join(" ")
}

export function skillCatalogSummary(raw: string, maxChars = 240): string {
  const collapsed = raw.replace(/\s+/g, " ").trim()
  if (collapsed.length <= maxChars) return collapsed
  return `${sliceUtf16(collapsed, 0, maxChars - 1).trimEnd()}…`
}
