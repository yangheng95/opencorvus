import katex from "katex"
import type { TokenizerAndRendererExtension } from "marked"

function escapeAttr(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
}

/** Render a TeX math expression using KaTeX with safe, non-throwing defaults
 *  and preserve the original TeX in `data-math-source` for clean document export. */
export function renderMathHtml(latex: string, displayMode: boolean): string {
  const rendered = katex.renderToString(latex, {
    displayMode,
    throwOnError: false,
    strict: "ignore",
    trust: false,
    maxExpand: 1000,
  })
  const source = escapeAttr(latex)
  return displayMode
    ? `<div class="md-math md-math--block" data-math-source="${source}">${rendered}</div>`
    : `<span class="md-math md-math--inline" data-math-source="${source}">${rendered}</span>`
}

function isUserInputLexer(lexer: { options?: unknown }): boolean {
  const options = lexer.options
  return Boolean(options && typeof options === "object" && "userInput" in options && (options as { userInput?: unknown }).userInput)
}

function isEscaped(src: string, index: number): boolean {
  let backslashes = 0
  for (let i = index - 1; i >= 0 && src[i] === "\\"; i--) backslashes += 1
  return backslashes % 2 === 1
}

function findInlineMathStart(src: string): number {
  for (let i = 0; i < src.length; i++) {
    if (src[i] !== "$") continue
    if (isEscaped(src, i)) continue
    if (src[i + 1] === "$") {
      i += 1
      continue
    }
    if (i + 1 < src.length && !/\s/.test(src[i + 1]!)) return i
  }
  return -1
}

export const blockMathExtension: TokenizerAndRendererExtension = {
  name: "blockMath",
  level: "block",
  start(src: string) {
    const match = /^ {0,3}\$\$/m.exec(src)
    return match ? match.index : undefined
  },
  tokenizer(src: string) {
    if (isUserInputLexer(this.lexer)) return undefined
    const singleLine = /^ {0,3}\$\$[ \t]*([^\n]+?)[ \t]*\$\$[ \t]*(?:\n+|$)/.exec(src)
    if (singleLine) {
      const body = singleLine[1]!.trim()
      if (body && !body.includes("$$")) {
        return { type: "blockMath", raw: singleLine[0], text: body }
      }
    }
    const multiLine = /^ {0,3}\$\$[ \t]*\n([\s\S]+?)\n {0,3}\$\$[ \t]*(?:\n+|$)/.exec(src)
    if (multiLine) {
      const body = multiLine[1]!.trim()
      if (body) {
        return { type: "blockMath", raw: multiLine[0], text: body }
      }
    }
    return undefined
  },
  renderer(token) {
    return `${renderMathHtml(String(token.text ?? ""), true)}\n`
  },
}

export const inlineMathExtension: TokenizerAndRendererExtension = {
  name: "inlineMath",
  level: "inline",
  start(src: string) {
    const index = findInlineMathStart(src)
    return index >= 0 ? index : undefined
  },
  tokenizer(src: string) {
    if (isUserInputLexer(this.lexer)) return undefined
    if (src[0] !== "$" || src[1] === "$" || src.length < 3) return undefined
    if (/\s/.test(src[1]!)) return undefined
    for (let i = 1; i < src.length; i++) {
      const ch = src[i]!
      if (ch === "`") return undefined
      if (ch === "\n" && src[i + 1] === "\n") return undefined
      if (ch !== "$") continue
      if (isEscaped(src, i)) continue
      if (/\s/.test(src[i - 1]!)) continue
      if (src[i + 1] === "$" || (src[i + 1] !== undefined && /[0-9]/.test(src[i + 1]!))) return undefined
      const body = src.slice(1, i)
      if (!body.trim()) return undefined
      return {
        type: "inlineMath",
        raw: src.slice(0, i + 1),
        text: body,
      }
    }
    return undefined
  },
  renderer(token) {
    return renderMathHtml(String(token.text ?? ""), false)
  },
}
