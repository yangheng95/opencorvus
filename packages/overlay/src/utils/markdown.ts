import type { LanguageFn } from "highlight.js"
import { createMarkdownParser } from "@opencorvus-ai/util/markdown-preview"
import { parseHistoryCitation } from "@opencorvus-ai/util/conversation-history"
import { Tokenizer, type Renderer, type Token, type Tokens, type TokensList } from "marked"
import { LinkifyIt } from "linkify-it"
import hljs from "highlight.js/lib/core"
import langTS from "highlight.js/lib/languages/typescript"
import langJS from "highlight.js/lib/languages/javascript"
import langPy from "highlight.js/lib/languages/python"
import langRust from "highlight.js/lib/languages/rust"
import langGo from "highlight.js/lib/languages/go"
import langJava from "highlight.js/lib/languages/java"
import langCpp from "highlight.js/lib/languages/cpp"
import langCSS from "highlight.js/lib/languages/css"
import langXML from "highlight.js/lib/languages/xml"
import langJSON from "highlight.js/lib/languages/json"
import langYAML from "highlight.js/lib/languages/yaml"
import langBash from "highlight.js/lib/languages/bash"
import langSQL from "highlight.js/lib/languages/sql"
import langMD from "highlight.js/lib/languages/markdown"
import langDiff from "highlight.js/lib/languages/diff"
import {
  fileReferenceHtmlAttributes,
  FILE_REFERENCE_PATH_ATTRIBUTE,
  PROJECT_FILE_REFERENCE_PATH_ATTRIBUTE,
  MARKDOWN_FILE_HREF_ATTRIBUTE,
} from "./file-reference"
import { iconHtml } from "./icon-html"
import { ATTACHMENT_ROUTE_PREFIX, parseAttachmentResourceUrl } from "@opencorvus-ai/transport-protocol"
import { imagePreviewTriggerHtmlAttributes } from "./image-preview-trigger"
import { localeTag, t } from "./i18n"
import { blockMathExtension, inlineMathExtension } from "./markdown-math"
import {
  MARKDOWN_DATA_IMAGE_CHAR_LIMIT,
  normalizePlainUrlMatch,
  escapeAttr,
  safeMarkdownHref,
  safeMarkdownImageSrc,
  isHttpUrl,
  browserPreviewAttrs,
  markdownProjectFileReference,
  extractFileReference,
  escapeHtml,
} from "./markdown.links"

export { extToLang, markdownProjectFileReference } from "./markdown.links"

// ── Markdown Renderer (powered by marked + highlight.js) ──

const MARKDOWN_RENDER_CHAR_LIMIT = 120_000
const CODE_BLOCK_RENDER_CHAR_LIMIT = 120_000
const CODE_BLOCK_RENDER_LINE_LIMIT = 2_000
const MARKDOWN_RENDER_CACHE_LIMIT = 512
function renderClipNotice(): string {
  return `\n\n[${t("markdown.display_clipped")}]`
}
const DATA_IMAGE_MARKDOWN_RE = /!\[([^\]]*)\]\((data:image\/(?:png|jpe?g|gif|webp|avif);base64,[^)]+)\)/gi
const plainUrlLinkifier = new LinkifyIt({ fuzzyEmail: false, fuzzyIP: false })
const markdownRenderCache = new Map<string, string>()

// Register languages (selective import keeps bundle small)
const LANGUAGES: [string, LanguageFn][] = [
  ["typescript", langTS],
  ["javascript", langJS],
  ["python", langPy],
  ["rust", langRust],
  ["go", langGo],
  ["java", langJava],
  ["cpp", langCpp],
  ["css", langCSS],
  ["xml", langXML],
  ["json", langJSON],
  ["yaml", langYAML],
  ["bash", langBash],
  ["sql", langSQL],
  ["markdown", langMD],
  ["diff", langDiff],
]
for (const [name, lang] of LANGUAGES) hljs.registerLanguage(name, lang)

// ── Configure marked with hljs code renderer ──

const marked = createMarkdownParser()

// Marked pads short rows and discards fields past the last header. In a
// prompt, the line after a pasted table can itself be an instruction.
function promptTableRow(line: string, columns: number): boolean {
  // Mask escape pairs so only unescaped pipes separate fields.
  const row = line.trim().replace(/\\./g, "x")
  if (!row.includes("|")) return false
  const fields = row.split("|").length - Number(row.startsWith("|")) - Number(row.endsWith("|"))
  return fields <= columns
}

// A table row occupies a single Markdown line. Treat a bare inline break
// as a Markdown break, leaving literal code and all other HTML untouched.
function tableInlineTokens(tokens: Token[], header: boolean): Token[] {
  return tokens.map((token) => {
    if (
      token.type === "html" &&
      !token.block &&
      !("inRawBlock" in token && token.inRawBlock) &&
      /^<br[ \t]*\/?>$/i.test(token.raw)
    ) {
      return { type: "br", raw: token.raw }
    }
    if (!header && token.type === "codespan") return { ...token, inTableBody: true }
    if ("tokens" in token && token.tokens?.length) {
      return { ...token, tokens: tableInlineTokens(token.tokens, header) }
    }
    return token
  })
}

export function resolveCodeFenceLanguage(lang?: string): {
  displayLanguage: string
  highlightLanguage: string | null
} {
  const displayLanguage = lang?.trim().split(/\s+/)[0] ?? ""
  const highlightLanguage = displayLanguage && hljs.getLanguage(displayLanguage) ? displayLanguage : null
  return { displayLanguage, highlightLanguage }
}

// Wrap a fenced code block with the language tag + copy affordance the
// overlay places in its own header row. Raw source goes into a data-attribute so the
// global click listener (installed in main.tsx) can write it to the
// clipboard without needing to re-decode the highlighted HTML.
function wrapCodeBlock(
  rawText: string,
  language: string,
  highlightedHtml: string,
  highlighted = Boolean(language),
): string {
  const langAttr = highlighted && language ? `language-${language}` : ""
  const langLabel = language || t("markdown.code_block")
  const dataSource = escapeAttr(rawText)
  const copyLabel = escapeAttr(t("markdown.copy_code"))
  return [
    `<div class="md-code" data-lang="${escapeAttr(language)}">`,
    `<div class="md-code-toolbar">`,
    `<span class="md-code-lang">${escapeHtml(langLabel)}</span>`,
    `<button type="button" class="oc-button md-code-copy" data-variant="ghost" data-size="icon" data-tone="neutral" data-chrome="icon-action" data-ui="markdown-code-copy" data-md-copy="${dataSource}" aria-label="${copyLabel}">`,
    iconHtml("copy", "compact"),
    `</button>`,
    `</div>`,
    `<pre><code class="${highlighted && language ? `hljs ${langAttr}` : ""}">${highlightedHtml}</code></pre>`,
    `</div>`,
  ].join("")
}

function attachmentLink(href: string, label: string) {
  return `<a href="#" data-api-resource-url="${escapeAttr(href)}">${label}</a>`
}

marked.use({
  tokenizer: {
    table(src) {
      if (!("userInput" in this.lexer.options && this.lexer.options.userInput)) return false
      const match = this.rules.block.table.exec(src)
      if (!match) return undefined
      const body = match[3]
      if (!body) return false
      const columns = match[2]!.replace(this.rules.other.tableAlignChars, "").split("|").length
      let end = src.indexOf("\n", src.indexOf("\n") + 1) + 1
      for (const line of body.split("\n")) {
        if (!promptTableRow(line, columns)) break
        end += line.length + 1
      }
      // Let the lexer consume the rest as ordinary blocks, preserving the
      // original text and its inline parsing context.
      return Tokenizer.prototype.table.call(this, src.slice(0, end))
    },
    // Typed operators and identifiers can form emphasis pairs across an
    // entire prompt. Keep them literal without touching links or code spans.
    emStrong() {
      return "userInput" in this.lexer.options && this.lexer.options.userInput ? undefined : false
    },
    del() {
      return "userInput" in this.lexer.options && this.lexer.options.userInput ? undefined : false
    },
    codespan(src) {
      if (!this.lexer.state.inLink) return false
      // An explicit link owns its destination, including code in its label.
      const token = Tokenizer.prototype.codespan.call(this, src)
      return token && { ...token, inLink: true }
    },
    url() {
      return false
    },
  },
  extensions: [
    blockMathExtension,
    inlineMathExtension,
    {
      name: "growingAttachment",
      renderer(token) {
        if (!token.image) {
          return `<span class="md-growing-link" aria-busy="true">${escapeHtml(token.text || t("common.loading"))}</span>`
        }
        const label = token.text || t("image_preview.title")
        return `<span class="md-document-image"><span class="md-document-image-loading" role="status">${escapeHtml(label)} · ${escapeHtml(t("common.loading"))}</span></span>`
      },
    },
    {
      name: "growingTableCell",
      renderer(token) {
        return `<span class="md-growing-cell">${this.parser.parseInline(token.tokens ?? [])}</span>`
      },
    },
    {
      name: "userWindowsPath",
      level: "inline",
      start(src: string) {
        const match = /(?:[A-Za-z]:\\|\\\\[^\s\\`"'<>|]+\\)/.exec(src)
        return match?.index
      },
      tokenizer(src: string) {
        if (!("userInput" in this.lexer.options) || !this.lexer.options.userInput) return undefined
        if (this.lexer.state.inLink) return undefined
        const match = /^(?:[A-Za-z]:\\[^\s`"'<>|]+|\\\\[^\s\\`"'<>|]+\\[^\s`"'<>|]+)/.exec(src)
        if (!match) return undefined
        const raw = match[0]!
        return {
          type: "userWindowsPath",
          raw,
          text: raw,
        }
      },
      renderer(token) {
        return escapeHtml(token.text)
      },
    },
    {
      name: "plainUrl",
      level: "inline",
      start(src: string) {
        return plainUrlLinkifier.match(src)?.[0]?.index
      },
      tokenizer(src: string) {
        const match = plainUrlLinkifier.match(src)?.[0]
        if (!match || match.index !== 0) return undefined
        const plainUrl = normalizePlainUrlMatch(match.raw)
        if (!plainUrl) return undefined
        return {
          type: "link",
          raw: plainUrl.raw,
          href: plainUrl.href,
          title: null,
          text: plainUrl.raw,
          tokens: [{ type: "text", raw: plainUrl.raw, text: plainUrl.raw }],
        }
      },
    },
  ],
  renderer: {
    heading({ tokens, depth }) {
      return `<h${depth} data-markdown-heading tabindex="-1">${this.parser.parseInline(tokens)}</h${depth}>\n`
    },
    table({ header, rows }) {
      const renderRow = (cells: typeof header) =>
        this.tablerow({
          text: cells.map((cell) => this.tablecell({
            ...cell, tokens: tableInlineTokens(cell.tokens, cell.header),
          })).join(""),
        })
      const head = renderRow(header)
      const body = rows.map(renderRow).join("")
      return `<table tabindex="0">\n<thead>\n${head}</thead>\n${body ? `<tbody>${body}</tbody>` : ""}</table>\n`
    },
    code({ text, lang }: { text: string; lang?: string }) {
      const { displayLanguage, highlightLanguage } = resolveCodeFenceLanguage(lang)
      if (!highlightLanguage) return wrapCodeBlock(text, displayLanguage, escapeHtml(text), false)
      const highlighted = hljs.highlight(text, { language: highlightLanguage }).value
      return wrapCodeBlock(text, highlightLanguage, highlighted, true)
    },
    codespan({ text, inLink, inTableBody }: { text: string; inLink?: boolean; inTableBody?: boolean }) {
      // `text` is the raw codespan content (before HTML escaping). Always
      // escape before emitting — the default renderer does the same.
      if (inLink) return `<code>${escapeHtml(text)}</code>`
      const href = text.trim()
      if (parseAttachmentResourceUrl(href)) {
        return `<code>${attachmentLink(href, escapeHtml(text))}</code>`
      }
      const reference = extractFileReference(text)
      if (reference) {
        const attributes = fileReferenceHtmlAttributes(FILE_REFERENCE_PATH_ATTRIBUTE, reference.reference, escapeAttr)
        return `<code><a class="file-link" href="#"${attributes}>${escapeHtml(reference.display)}</a></code>`
      }
      // Break at path and fragment boundaries, never inside an escaped entity.
      const label = inTableBody ? text.split(/(?=[.#/\\])/).map(escapeHtml).join("<wbr>") : escapeHtml(text)
      return `<code>${label}</code>`
    },
    html({ text }: { text: string }) {
      return escapeHtml(text)
    },
    link(this: Renderer, token: Tokens.Link) {
      const label = token.tokens ? this.parser.parseInline(token.tokens) : escapeHtml(token.text || token.href || "")
      if (parseHistoryCitation(token.href)) {
        return `<button type="button" class="md-history-citation" aria-haspopup="dialog" data-history-citation="${escapeAttr(token.href)}">${label}</button>`
      }
      const projectFile = markdownProjectFileReference(token.href)
      if (projectFile) {
        const attributes = fileReferenceHtmlAttributes(PROJECT_FILE_REFERENCE_PATH_ATTRIBUTE, projectFile, escapeAttr)
        return `<a href="#"${attributes} ${MARKDOWN_FILE_HREF_ATTRIBUTE}="${escapeAttr(token.href)}">${label}</a>`
      }
      const href = safeMarkdownHref(token.href)
      if (!href) return label
      if (parseAttachmentResourceUrl(href)) return attachmentLink(href, label)
      const external = isHttpUrl(href) ? ` target="_blank" rel="noopener noreferrer"` : ""
      return `<a href="${escapeAttr(href)}"${external}${browserPreviewAttrs(href)}>${label}</a>`
    },
    image({ href, text }: { href: string; title?: string | null; text: string }) {
      const src = safeMarkdownImageSrc(href)
      if (!src) return escapeHtml(text || href || "")
      const alt = escapeAttr(text || "")
      const triggerAttrs = imagePreviewTriggerHtmlAttributes({ src, alt: text || "" }, escapeAttr)
      return `<button ${triggerAttrs}><img class="md-img" src="${escapeAttr(src)}" alt="${alt}" loading="lazy"></button>`
    },
  },
})

// ── Core rendering functions ──

/** Render inline markdown only (no block-level elements). */
export function inlineMarkdown(text: string): string {
  return marked.parseInline(text) as string
}

/** Render full markdown (block + inline). */
export function renderMarkdown(text: string): string {
  const clipped = text.length > MARKDOWN_RENDER_CHAR_LIMIT
  const boundedText = clipped ? text.slice(0, MARKDOWN_RENDER_CHAR_LIMIT) : text
  const withoutOversizedImages = boundedText.replace(DATA_IMAGE_MARKDOWN_RE, (_match, alt: string, url: string) => {
    if (url.length <= MARKDOWN_DATA_IMAGE_CHAR_LIMIT) return _match
    return alt || `[${t("markdown.image_omitted")}]`
  })
  const source = clipped ? `${withoutOversizedImages}${renderClipNotice()}` : withoutOversizedImages
  const cacheKey = `${localeTag()}\u0000${source}`
  const cached = markdownRenderCache.get(cacheKey)
  if (cached !== undefined) {
    markdownRenderCache.delete(cacheKey)
    markdownRenderCache.set(cacheKey, cached)
    return cached
  }
  const rendered = marked.parse(source) as string
  markdownRenderCache.set(cacheKey, rendered)
  if (markdownRenderCache.size > MARKDOWN_RENDER_CACHE_LIMIT) {
    const oldest = markdownRenderCache.keys().next().value
    if (typeof oldest === "string") markdownRenderCache.delete(oldest)
  }
  return rendered
}

/** Worker documents preserve the full source and lexer-wide link context. */
export function lexMarkdown(text: string, userInput: boolean): TokensList {
  const options = { ...marked.defaults, userInput }
  return marked.lexer(text, options)
}

// Until the closing parenthesis, Marked treats a link or image destination as text.
// Keep the existing tokens before it and never turn a partial path into a URL.
function growingAttachmentTail(tokens: Token[]): Token[] {
  const tail = tokens.at(-1)
  if (tail?.type !== "text" || tail.tokens || tail.escaped || tail.raw !== tail.text) return tokens
  const bracket = tail.raw.lastIndexOf("[")
  if (bracket < 0 || tail.raw.slice(0, bracket).includes("`")) return tokens
  const image = tail.raw[bracket - 1] === "!"
  const start = image ? bracket - 1 : bracket
  const raw = tail.raw.slice(start)
  const match = /^!?\[([^\[\]\r\n]*)\]\(([^\s()<>]*)$/.exec(raw)
  if (!match) return tokens
  const destination = match[2]!
  const prefixPath = `${ATTACHMENT_ROUTE_PREFIX}/`
  // A chunk can stop just after "](" or midway through the route prefix.
  if (!destination.startsWith(prefixPath) && !prefixPath.startsWith(destination)) return tokens
  const result = tokens.slice(0, -1)
  const prefix = tail.raw.slice(0, start)
  if (prefix) result.push({ ...tail, raw: prefix, text: prefix })
  result.push({ type: "growingAttachment", raw, text: match[1], image })
  return result
}

function growingBlock(token: Token): Token {
  if ((token.type === "paragraph" || token.type === "text") && token.tokens) {
    const tokens = growingAttachmentTail(token.tokens)
    return tokens === token.tokens ? token : { ...token, tokens }
  }
  if (token.type === "list" || token.type === "blockquote" || token.type === "list_item") {
    const children: Token[] = "items" in token ? token.items : token.tokens ?? []
    const last = children.at(-1)
    if (!last) return token
    const next = growingBlock(last)
    if (next === last) return token
    const updated = [...children.slice(0, -1), next]
    return token.type === "list" ? { ...token, items: updated } : { ...token, tokens: updated }
  }
  if (token.type === "table" && !token.raw.trimEnd().endsWith("|")) {
    const rows: Tokens.TableCell[][] = token.rows
    const row = rows.at(-1)
    // Marked pads an unfinished row with empty cells. Only the last authored
    // cell can still change how its inline tokens are parsed.
    const current = row?.findLast((cell) => cell.text.length > 0)
    if (row && current) {
      const tail = row.map((cell) => cell === current
        ? { ...cell, tokens: [{ type: "growingTableCell", raw: cell.text, tokens: growingAttachmentTail(cell.tokens) }] }
        : cell)
      return { ...token, rows: [...rows.slice(0, -1), tail] }
    }
  }
  return token
}

export function renderMarkdownToken(token: Token, growingLine: boolean): string {
  return marked.parser([growingLine ? growingBlock(token) : token]) as string
}

// ── Code block rendering for tool outputs ──

export function renderCodeBlock(
  content: string,
  lang: string,
  maxLines = CODE_BLOCK_RENDER_LINE_LIMIT,
  copyText?: string,
): { html: string; truncated: boolean; totalLines: number } {
  const lines = content.split("\n")
  const requestedLineLimit = Number.isFinite(maxLines)
    ? Math.max(0, Math.floor(maxLines))
    : CODE_BLOCK_RENDER_LINE_LIMIT
  const lineLimit = Math.min(requestedLineLimit, CODE_BLOCK_RENDER_LINE_LIMIT)
  let clipped = lines.slice(0, lineLimit).join("\n")
  let truncated = lines.length > lineLimit
  if (clipped.length > CODE_BLOCK_RENDER_CHAR_LIMIT) {
    clipped = clipped.slice(0, CODE_BLOCK_RENDER_CHAR_LIMIT)
    truncated = true
  }
  const displayed = truncated ? `${clipped}${renderClipNotice()}` : clipped
  let html = renderMarkdown("```" + lang + "\n" + displayed + "\n```")
  if (copyText !== undefined) {
    const escapedCopy = escapeAttr(copyText)
    html = html.replace(/data-md-copy="[^"]*"/, () => `data-md-copy="${escapedCopy}"`)
  }
  return { html, truncated, totalLines: lines.length }
}
