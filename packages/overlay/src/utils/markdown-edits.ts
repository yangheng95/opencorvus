import { externalUrl } from "./external-url"
import { decodeMarkdownFilePath } from "./server-path"
import { markdownResourceReference } from "../services/artifact-export"

export type MarkdownCommand =
  | { kind: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6 }
  | { kind: "bold" | "italic" | "code" | "fence" | "bullet" | "number" | "task" | "table" | "quote" }
  | { kind: "link"; href: string }
  | { kind: "image"; references: readonly string[] }

export function validateProjectReference(value: string) {
  let decoded = value
  for (;;) {
    if (!decoded || /[:\\\u0000-\u001f\u007f]/.test(decoded) ||
      decoded.split("/").some(part => !part.trim() || /^\.\.?$/.test(part.trim()))) throw new RangeError("invalid-path")
    if (!/%[\da-f]{2}/i.test(decoded)) return value
    const next = decodeMarkdownFilePath(decoded)
    if (next.split("/").length !== decoded.split("/").length) throw new RangeError("invalid-path")
    decoded = next
  }
}

export function markdownLink(value: string) {
  const href = value.trim()
  try {
    if (/[\u0000-\u001f\\<>]/.test(href)) throw new Error()
    if (/^https?:\/\//i.test(href)) return externalUrl(href).href
    if (/^#[^\s#]+$/.test(href)) return href
    if (href.startsWith("#") || href.includes("?")) throw new Error()
    validateProjectReference(href.split("#")[0])
    return href
  } catch {
    throw new RangeError("invalid-link")
  }
}

export function markdownEdit(text: string, from: number, to: number, command: MarkdownCommand, placeholder: string) {
  const eol = text.match(/\r\n?|\n/)?.[0] ?? "\n"
  const result = (insert: string, start = insert.length, end = start) =>
    ({ from, to, insert, anchor: from + start, head: from + end })
  const selected = text.slice(from, to)
  const content = selected || placeholder
  const wrap = (before: string, after = before) => result(before + content + after, before.length, before.length + content.length)
  const ticks = (min: number) => "`".repeat(Array.from(content.matchAll(/`+/g))
    .reduce((length, match) => Math.max(length, match[0].length + 1), min))
  switch (command.kind) {
    case "bold": return wrap("**")
    case "italic": return wrap("*")
    case "code": {
      const pad = /^`|`$|^ .* $/s.test(content) ? " " : ""
      return wrap(ticks(1) + pad, pad + ticks(1))
    }
    case "fence": {
      const fence = ticks(3)
      return wrap((from && !/[\r\n]/.test(text[from - 1]) ? eol : "") + fence + eol,
        eol + fence + (to < text.length && !/[\r\n]/.test(text[to]) ? eol : ""))
    }
    case "image": return result(command.references.join(eol))
    case "link": {
      const insert = markdownResourceReference(content, markdownLink(command.href))
      return result(insert, 1, insert.indexOf("](<"))
    }
    case "table": {
      const prefix = from && !/[\r\n]/.test(text[from - 1]) ? eol : ""
      const cell = content.replaceAll("|", "\\|").replace(/\r\n?|\n/g, " ")
      const table = ["| " + cell + " | " + placeholder + " |", "| --- | --- |", "|   |   |"].join(eol)
      return result(prefix + table + eol, prefix.length + 2, prefix.length + 2 + cell.length)
    }
  }
  from = !from ? 0 : Math.max(text.lastIndexOf("\n", from - 1), text.lastIndexOf("\r", from - 1)) + 1
  if (selected && /[\r\n]$/.test(selected)) to -= selected.endsWith("\r\n") ? 2 : 1
  else to += text.slice(to).match(/^[^\r\n]*/)![0].length
  const lines = text.slice(from, to).split(/(\r\n?|\n)/)
  let first = 0
  const insert = lines.map((line, i) => {
    if (i % 2 || (!line && lines.length > 1)) return line
    const indent = line.match(/^[ \t]*(?:>[ \t]*)*/)![0]
    const rest = line.slice(indent.length)
    const list = rest.match(/^(?:[-+*]|\d+[.)])[ \t]+(?:\[[xX ]\][ \t]+)?/)?.[0] ?? ""
    const body = rest.slice(list.length)
    const task = list.match(/\[[xX ]\][ \t]+$/)?.[0] ?? ""
    let prefix = indent
    let value = body
    switch (command.kind) {
      case "heading": prefix += list + "#".repeat(command.level) + " "; value = body.replace(/^#{1,6}[ \t]+/, ""); break
      case "quote": prefix += "> "; value = rest; break
      case "task": prefix += (list.slice(0, list.length - task.length) || "- ") + (task || "[ ] "); break
      case "bullet": prefix += "- " + task; break
      case "number": prefix += (i / 2 + 1) + ". " + task; break
    }
    if (!i) first = prefix.length
    return prefix + (value || placeholder)
  }).join("")
  return result(insert, first, insert.length)
}
