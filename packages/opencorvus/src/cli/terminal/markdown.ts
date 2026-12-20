import { existsSync } from "node:fs"
import { isAbsolute, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { t } from "../interactive/i18n"
import { highlighter } from "./highlight"
import { paint, paletteKey, type Palette, type Role } from "./theme"
import { displayWidth, stripAnsi, wrapCells } from "./width"

type Options = Palette & { width?: number; hyperlinks?: boolean; directory?: string | false }

export function sanitize(text: string) {
  return stripAnsi(text.replace(/\r\n/g, "\n")).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "")
}

type Span = { text: string; role?: Role; attrs: number[]; link?: string; literal?: boolean }
type Line = {
  prefix: string
  hanging: string
  spans: Span[]
  kind?: "rule" | "open" | "close" | "code"
  value?: string
}
type Block = Line | { table: Span[][][]; alignment: string[]; prefix: string; hanging: string }

// Keep the parser out of the startup and plain-output dependency paths.
function parseLines(raw: string) {
  const { parse, preprocess, postprocess } = require("micromark") as typeof import("micromark")
  const events = postprocess(
    parse()
      .document()
      .write(preprocess()(raw, undefined, true)),
  )
  const lines: Line[] = raw.split("\n").map(() => ({ prefix: "", hanging: "", spans: [] }))
  const containers: { marker: string; line: number }[] = []
  const attrs: number[] = []
  let heading = false
  let fence = -1
  let link: { labels: Span[]; destination: string } | undefined
  let destination = false
  function prefix(index: number) {
    const row = lines[index]!
    row.prefix = containers
      .map((c) => (c.line === index || c.marker === "▏ " ? c.marker : " ".repeat(c.marker.length)))
      .join("")
    row.hanging = containers.map((c) => (c.marker === "▏ " ? c.marker : " ".repeat(c.marker.length))).join("")
    return row
  }
  for (const [action, token, context] of events) {
    const enter = action === "enter"
    const index = token.start.line - 1
    const value = () => context.sliceSerialize(token)
    const append = (text: string, role?: Role, literal = false) => {
      const span: Span = { text, role: role ?? (heading ? "heading" : undefined), attrs: [...attrs], literal }
      prefix(index).spans.push(span)
      link?.labels.push(span)
    }
    switch (token.type) {
      case "blockQuote":
      case "listOrdered":
      case "listUnordered":
        if (enter) containers.push({ marker: token.type === "blockQuote" ? "▏ " : "", line: index })
        else containers.pop()
        break
      case "blockQuotePrefix":
        if (enter) prefix(index)
        break
      case "listItemPrefix":
        if (enter) {
          const label = value().trim()
          containers[containers.length - 1] = { marker: /^\d/.test(label) ? label + " " : "• ", line: index }
          prefix(index)
        }
        break
      case "atxHeading":
      case "setextHeading":
        heading = enter
        if (enter) attrs.push(1)
        else attrs.pop()
        break
      case "strong":
      case "emphasis":
        if (enter) attrs.push(token.type === "strong" ? 1 : 3)
        else attrs.pop()
        break
      case "thematicBreak":
        if (enter) prefix(index).kind = "rule"
        break
      case "codeFenced":
        if (enter) {
          fence = index
          for (let i = index; i < token.end.line; i++) prefix(i).kind = "code"
        } else fence = -1
        break
      case "codeFencedFence":
        if (enter) prefix(index).kind = fence === index ? "open" : "close"
        break
      case "codeFlowValue":
      case "codeFencedFenceInfo":
        if (enter) {
          const line = prefix(index)
          line.kind ??= "code"
          line.value = value()
        }
        break
      case "link":
      case "image":
        if (enter) link = { labels: [], destination: "" }
        else if (link) {
          if (link.destination) for (const span of link.labels) span.link = link.destination
          link = undefined
        }
        break
      case "resource":
      case "reference":
      case "definition":
        destination = enter
        break
      case "resourceDestinationString":
        if (enter && link) link.destination = value()
        break
      case "codeTextData":
        if (enter) append(value(), "codeString", true)
        break
      case "characterEscapeValue":
      case "characterReference":
        if (enter && !destination) append(value(), undefined, true)
        break
      case "autolinkProtocol":
      case "autolinkEmail":
      case "htmlFlowData":
      case "htmlTextData":
      case "data":
        if (enter && !destination && fence < 0) append(value())
        break
    }
  }
  return lines
}

function cells(spans: Span[]) {
  const result: Span[][] = [[]]
  for (const span of spans) {
    const pieces = span.literal || span.link ? [span.text] : span.text.split("|")
    pieces.forEach((text, index) => {
      if (index) result.push([])
      if (text) result.at(-1)!.push({ ...span, text })
    })
  }
  if (result.length < 2) return
  if (!result[0]!.length) result.shift()
  if (!result.at(-1)?.length) result.pop()
  for (const column of result) {
    if (!column.length) continue
    column[0]!.text = column[0]!.text.trimStart()
    column.at(-1)!.text = column.at(-1)!.text.trimEnd()
  }
  return result
}

function blocks(text: string) {
  const lines = parseLines(sanitize(text).replaceAll("\t", "    "))
  const result: Block[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const header = cells(line.spans)
    const alignment = header && cells(lines[i + 1]?.spans ?? [])?.map((c) => c.map((s) => s.text).join(""))
    if (!header?.length || alignment?.length !== header.length || !alignment.every((c) => /^:?-+:?$/.test(c))) {
      result.push(line)
      continue
    }
    i++
    const table = [header]
    while (lines[i + 1]) {
      const row = cells(lines[i + 1]!.spans)
      if (!row) break
      table.push(row)
      i++
    }
    result.push({ table, alignment, prefix: line.prefix, hanging: line.hanging })
  }
  return result
}

function validated(raw: string, directory: Options["directory"]) {
  if (/[\x00-\x1f\x7f-\x9f]|^(?:[\\/]{2}|file:\/\/[^/])/i.test(raw)) return
  try {
    if (/^https?:\/\//i.test(raw)) {
      const url = new URL(raw)
      if (!url.username && !url.password && url.hostname) return url.href
      return
    }
    if (directory === false) return
    const path = /^file:\/\//i.test(raw)
      ? fileURLToPath(raw)
      : isAbsolute(raw)
        ? raw
        : resolve(directory ?? process.cwd(), raw)
    if (!/^[\\/]{2}/.test(path) && existsSync(path)) return pathToFileURL(path).href
  } catch {
    return
  }
}

function inline(spans: Span[], options: Options) {
  const bare = /(?:https?:\/\/|file:\/\/\/|(?:^|(?<=\s))(?:[a-z]:[\\/]|\.{0,2}\/|[\w.-]+[\\/]))[^<>\s"'，。]+/gi
  const pieces = spans.flatMap((span) =>
    span.literal || !span.text.includes("~~")
      ? [span]
      : span.text
          .split(/(~~)/)
          .filter(Boolean)
          .map((text) => ({ ...span, text })),
  )
  let pairs = pieces.filter((s) => !s.literal && s.text === "~~").length
  let strike = false
  return pieces
    .map((span, i) => {
      if (!span.literal && span.text === "~~" && (strike || pairs > 1)) {
        strike = !strike
        pairs--
        return ""
      }
      const attrs = strike ? [...span.attrs, 9] : span.attrs
      const plain = (s: string) => paint(options, span.role, s, attrs)
      const clickable = (s: string, href: string) =>
        "\x1b]8;;" + href + "\x1b\\" + paint(options, "link", s, [...attrs, 4]) + "\x1b]8;;\x1b\\"
      if (span.link) {
        const target = options.hyperlinks && validated(span.link, options.directory)
        if (target) return clickable(span.text, target)
        return plain(span.text) + (pieces[i + 1]?.link === span.link ? "" : " (" + span.link + ")")
      }
      if (!options.hyperlinks) return plain(span.text)
      let output = "",
        start = 0
      for (const match of span.text.matchAll(bare)) {
        const label = match[0].replace(/[),.;:!?]+$/, "")
        const href = validated(label, options.directory)
        if (!href) continue
        output += plain(span.text.slice(start, match.index)) + clickable(label, href)
        start = match.index + label.length
      }
      return output + plain(span.text.slice(start))
    })
    .join("")
}

function tableRows(block: Extract<Block, { table: unknown }>, options: Options, width: number) {
  const { alignment } = block
  const rows = block.table.map((row) => alignment.map((_, i) => inline(row[i] ?? [], options)))
  const sizes = alignment.map((_, i) => rows.reduce((max, row) => Math.max(max, displayWidth(row[i]!)), 2))
  const budget = width - (sizes.length - 1) * 3
  if (budget < sizes.length * 2) return rows.flatMap((row) => wrapCells(row.join(" │ "), width))
  const demand = sizes.reduce((sum, n) => sum + n, 0)
  if (demand > budget) {
    let available = budget - sizes.length * 2
    let remaining = demand - sizes.length * 2
    sizes.forEach((size, i) => {
      const share = remaining ? Math.round(((size - 2) * available) / remaining) : 0
      sizes[i] = 2 + share
      available -= share
      remaining -= size - 2
    })
  }
  const result: string[] = []
  for (const [index, row] of rows.entries()) {
    const columns = row.map((value, i) => wrapCells(value, sizes[i]!))
    const height = Math.max(...columns.map((c) => c.length))
    for (let line = 0; line < height; line++) {
      result.push(
        columns
          .map((column, i) => {
            const value = column[line] ?? ""
            const diff = Math.max(0, sizes[i]! - displayWidth(value))
            const pad = alignment[i]!.endsWith(":") ? (alignment[i]!.startsWith(":") ? Math.floor(diff / 2) : diff) : 0
            return " ".repeat(pad) + value + " ".repeat(diff - pad)
          })
          .join(paint(options, "border", " │ ")),
      )
    }
    if (!index) result.push(paint(options, "border", sizes.map((s) => "─".repeat(s)).join("─┼─")))
  }
  return result
}

function render(blocks: Block[], options: Options) {
  let highlight = (s: string) => s
  return blocks
    .flatMap((block) => {
      const width = Math.max(2, (options.width ?? 80) - displayWidth(block.prefix))
      let rows: string[]
      if ("table" in block) rows = tableRows(block, options, width)
      else if (block.kind === "open") {
        highlight = highlighter(block.value ?? "", options)
        rows = wrapCells(paint(options, "codeBorder", "╭─ " + (block.value || t("code")), [1]), width)
      } else if (block.kind === "close") {
        rows = [paint(options, "codeBorder", "╰──")]
        highlight = (s) => s
      } else if (block.kind === "code") {
        rows = wrapCells(highlight(block.value ?? ""), width - 2).map((s) => paint(options, "codeBorder", "│ ") + s)
      } else if (block.kind === "rule") rows = [paint(options, "border", "─".repeat(width))]
      else rows = wrapCells(inline(block.spans, options), width)
      return rows.map((s, i) => {
        const prefix = i ? block.hanging : block.prefix
        return (prefix.trim() ? paint(options, prefix.includes("▏") ? "quote" : "accent", prefix) : prefix) + s
      })
    })
    .join("\n")
}

// A live part remains addressable until the server settles it. Spinner ticks reuse
// the formatted result, and resizing reuses the semantic document.
export class MarkdownStream {
  private raw = ""
  private parsed?: Block[]
  private cache = new Map<string, string>()
  constructor(private options: Options = {}) {}
  push(chunk: string) {
    if (chunk) {
      this.raw += chunk
      this.parsed = undefined
      this.cache.clear()
    }
  }
  resize(width: number) {
    this.options = { ...this.options, width }
  }
  preview(width = this.options.width, theme = this.options.theme) {
    const options = { ...this.options, width, theme }
    const { depth, theme: profile } = paletteKey(options)
    const key = [width, profile, depth].join("/")
    const cached = this.cache.get(key)
    if (cached !== undefined) return cached
    this.parsed ??= blocks(this.raw)
    const output = render(this.parsed, options)
    if (this.cache.size >= 3) this.cache.delete(this.cache.keys().next().value!)
    this.cache.set(key, output)
    return output
  }
  finish() {
    const result = this.preview()
    this.raw = ""
    this.cache.clear()
    this.parsed = undefined
    return result
  }
}

export function renderMarkdown(text: string, options: Options = {}) {
  return render(blocks(text), options)
}
