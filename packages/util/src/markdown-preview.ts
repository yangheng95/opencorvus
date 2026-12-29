import { Marked, type Token, type Tokens } from "marked"
import markedCjkFriendly from "marked-cjk-friendly"

/** Share the grammar while keeping output-specific renderers local to their parser. */
export function createMarkdownParser() {
  return new Marked({ async: false, gfm: true, breaks: false }, markedCjkFriendly())
}

const previewParser = createMarkdownParser()

function tokenText(tokens: readonly Token[], separator = "", linkDestinations = false): string {
  return tokens
    .map((token): string => {
      if (token.type === "space" || token.type === "br" || token.type === "hr") return " "
      if (token.type === "list") {
        const list = token as Tokens.List
        return list.items
          .map((item, index) => {
            const marker = item.task
              ? item.checked
                ? "☑ "
                : "☐ "
              : list.ordered
                ? `${Number(list.start) + index}. `
                : ""
            return marker + tokenText(item.tokens, " ", linkDestinations)
          })
          .join("; ")
      }
      if (token.type === "table") {
        const table = token as Tokens.Table
        return [table.header, ...table.rows]
          .map((row) => row.map((cell) => tokenText(cell.tokens, "", linkDestinations)).join(" · "))
          .join("; ")
      }
      if (linkDestinations && (token.type === "link" || token.type === "image")) {
        const link = token as Tokens.Link | Tokens.Image
        return `${tokenText(link.tokens, "", linkDestinations)} (${link.href})`
      }
      if ("tokens" in token && token.tokens)
        return tokenText(token.tokens, token.type === "blockquote" ? " " : "", linkDestinations)
      return "text" in token ? String(token.text) : ""
    })
    .join(separator)
}

function previewTokens(markdown: string): readonly Token[] {
  return previewParser.lexer(markdown)
}

/** Strip LaTeX math block/inline delimiters (`$$...$$`, `$...$`) without disturbing prose currency amounts like `$100`. */
function stripMathDelimiters(text: string): string {
  return text
    .replace(/\$\$([\s\S]+?)\$\$/gu, (_, expr: string) => expr.trim())
    .replace(/(^|[^\p{L}\p{N}\\$])\$([^\s$][^$\n]*?[^\s$]|[^\s$\\$])\$(?=$|[^\p{L}\p{N}$])/gu, "$1$2")
}

/** Readable text from complete Markdown; apply presentation bounds afterwards. */
export function markdownPreviewText(text: string, options?: { linkDestinations?: boolean }): string {
  return stripMathDelimiters(tokenText(previewTokens(text), " ", options?.linkDestinations))
}

export function markdownListPreviewItems(markdown: string): { markdown: string; text: string }[] {
  return previewTokens(markdown).flatMap((token) => {
    if (token.type !== "list") return []
    return (token as Tokens.List).items.map((item) => ({
      markdown: item.text,
      text: tokenText(item.tokens, " ").replace(/\s+/gu, " ").trim(),
    }))
  })
}
