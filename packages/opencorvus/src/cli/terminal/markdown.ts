import { displayWidth, padCells, stripAnsi, wrapCells } from "./width"
import type { Terminal } from "./capabilities"
import { t } from "../interactive/i18n"

type Options = Partial<Pick<Terminal, "width" | "color" | "hyperlinks">>

export function sanitize(text: string) {
  return stripAnsi(text.replace(/\r\n/g, "\n")).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "")
}

function cells(row: string) {
  return row
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replaceAll("\\|", "|"))
}

/** A split line stays pending until its syntax is known. Only tables need
 * lookahead beyond a single line to measure the column widths. */
export class MarkdownStream {
  private buffer = ""
  private header?: string
  private table: string[][] = []
  private fence = ""
  constructor(private readonly options: Options = {}) {}

  private paint(code: string, text: string) {
    return this.options.color ? `\x1b[${code}m${text}\x1b[0m` : text
  }
  private inline(text: string) {
    return text.replace(
      /\x60([^\x60]+)\x60|\*\*(.+?)\*\*|__(.+?)__|~~(.+?)~~|\*([^*]+)\*|(?<!\w)_([^_]+)_(?!\w)|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
      (_, code, bold, strong, strike, italic, em, label, url) => {
        if (url)
          return this.options.hyperlinks
            ? `\x1b]8;;${url}\x1b\\${this.paint("4;36", label)}\x1b]8;;\x1b\\`
            : `${label} (${url})`
        return this.paint(
          code ? "33" : strike ? "9" : bold || strong ? "1" : "3",
          code ?? bold ?? strong ?? strike ?? italic ?? em,
        )
      },
    )
  }

  private flushTable() {
    const rows = this.table
    this.table = []
    const header = this.header
    this.header = undefined
    if (header !== undefined) return this.renderLine(header)
    if (!rows.length) return ""
    const width = this.options.width ?? 80
    const cols = rows[0]!.length
    const limit = Math.max(2, Math.floor((width - (cols - 1) * 3) / cols))
    const sizes = rows[0]!.map((_, i) =>
      rows.reduce((n, row) => Math.min(limit, Math.max(n, displayWidth(row[i] ?? ""))), 1),
    )
    return rows
      .map((row, i) => {
        const columns = sizes.map((size, j) => wrapCells(row[j] ?? "", size))
        const lines = Array.from({ length: Math.max(...columns.map((c) => c.length)) }, (_, k) =>
          columns.map((column, j) => padCells(column[k] ?? "", sizes[j]!)).join(" │ "),
        )
        if (!i) lines.push(sizes.map((s) => "─".repeat(s)).join("─┼─"))
        return lines.join("\n") + "\n"
      })
      .join("")
  }

  private renderLine(line: string) {
    const width = this.options.width ?? 80
    const marker = /^\s*(\x60{3,}|~{3,})\s*(.*)$/.exec(line)
    let output: string
    if (this.fence) {
      if (marker && marker[1]!.startsWith(this.fence) && !marker[2]) {
        this.fence = ""
        return this.paint("90", "╰──") + "\n"
      }
      output =
        "│ " +
        line.replace(
          /(["'][^"']*["'])|(\/\/.*$|# .*$)|\b(const|let|var|return|function|async|import|from|class|if|else|true|false|null|def|await|export|\d+)\b/g,
          (word, str, comment) => this.paint(str ? "32" : comment ? "90" : "35", word),
        )
    } else if (marker) {
      this.fence = marker[1]!
      output = this.paint("1;36", "╭─ " + (marker[2] || t("code")))
    } else if (/^#{1,6}\s/.test(line)) output = this.paint("1;36", this.inline(line.replace(/^#+\s+/, "")))
    else if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) output = this.paint("90", "─".repeat(Math.min(72, width)))
    else if (/^\s*>/.test(line)) output = this.paint("2", "▏ " + this.inline(line.replace(/^\s*>\s?/, "")))
    else output = this.inline(line.replace(/^(\s*)[-+*]\s+/, "$1• "))
    return wrapCells(output, width).join("\n") + "\n"
  }

  private line(raw: string) {
    const line = sanitize(raw).replaceAll("\t", "    ")
    if (!this.fence && line.includes("|")) {
      const values = cells(line)
      if (this.header !== undefined && values.every((c) => /^:?-{3,}:?$/.test(c))) {
        const header = cells(this.header)
        if (header.length === values.length) {
          this.header = undefined
          this.table = [header.map((c) => this.inline(c))]
          return ""
        }
      }
      if (this.table.length && values.length === this.table[0]!.length) {
        this.table.push(values.map((c) => this.inline(c)))
        return ""
      }
      const previous = this.flushTable()
      this.header = line
      return previous
    }
    return this.flushTable() + this.renderLine(line)
  }

  push(chunk: string) {
    const lines = (this.buffer + chunk).split("\n")
    this.buffer = lines.pop()!
    return lines.map((line) => this.line(line)).join("")
  }

  /** Format the pending line/table without consuming its lookahead or closing a fence. */
  preview() {
    const copy = new MarkdownStream(this.options)
    copy.buffer = this.buffer
    copy.header = this.header
    copy.table = this.table.slice()
    copy.fence = this.fence
    return copy.finish()
  }

  finish() {
    const pending = this.buffer
    this.buffer = ""
    const result = (pending ? this.line(pending) : "") + this.flushTable()
    this.fence = ""
    return pending ? result.replace(/\n$/, "") : result
  }
}

export function renderMarkdown(text: string, options: Options = {}) {
  const stream = new MarkdownStream(options)
  return stream.push(text) + stream.finish()
}
