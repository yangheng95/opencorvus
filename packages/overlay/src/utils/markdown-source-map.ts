import type { Token, Tokens } from "marked"

export type TaskMarker = { offset: number; mark: string }
export type MarkdownBlockSource = {
  startLine: number
  endLine: number
  tasks: TaskMarker[]
}

function listItems(token: Token, items: Tokens.ListItem[]) {
  if (token.type === "list") {
    for (const item of token.items as Tokens.ListItem[]) {
      items.push(item)
      for (const child of item.tokens) listItems(child, items)
    }
  } else if (token.type === "blockquote") {
    for (const child of token.tokens as Token[]) listItems(child, items)
  }
}

type ListPrefix = { start: number; end: number; marker: string }

function scanListPrefixes(source: string, start: number, end: number): ListPrefix[] {
  const prefixes: ListPrefix[] = []
  let fence: { char: string; length: number } | undefined
  let cursor = start
  while (cursor < end) {
    const lineEnd = source.indexOf("\n", cursor)
    const next = lineEnd === -1 || lineEnd >= end ? end : lineEnd
    const line = source.slice(cursor, next)
    // Strip leading blockquote markers and indentation to inspect the active block line.
    const leading = /^(?:[ \t]*>[ \t]?)*[ \t]*/.exec(line)?.[0] ?? ""
    const restStart = cursor + leading.length
    const rest = line.slice(leading.length)
    if (fence) {
      const close = new RegExp(`^${fence.char}{${fence.length},}[ \\t]*$`)
      if (close.test(rest)) fence = undefined
    } else {
      const open = /^(`{3,}|~{3,})/.exec(rest)
      if (open && !(open[1][0] === "`" && rest.slice(open[1].length).includes("`"))) {
        fence = { char: open[1][0], length: open[1].length }
      } else {
        const list = /^([-+*]|\d{1,9}[.)])(?:[ \t]+|$)/.exec(rest)
        if (list) {
          prefixes.push({ start: restStart, end: restStart + list[0].length, marker: list[1] })
        }
      }
    }
    cursor = next + 1
  }
  return prefixes
}

// Both Marked and CodeMirror use a single unit for each line break.
// Match every item, including plain parents, before trusting any checkbox in a block.
export function markdownSourceMap(input: string, tokens: readonly Token[]): (MarkdownBlockSource | undefined)[] {
  const source = input.replace(/\r\n?/g, "\n")
  const hasCheckbox = /\[[ xX]\]/.test(source)
  let offset = 0, line = 1
  const blocks: (MarkdownBlockSource | undefined)[] = []
  for (const token of tokens) {
    if (!source.startsWith(token.raw, offset)) break
    const start = offset, startLine = line
    offset += token.raw.length
    line += token.raw.split("\n").length - 1
    if (token.type === "space") continue
    const tasks: TaskMarker[] = []
    const endLine = line - (token.raw.match(/\n+$/)?.[0].length ?? 0)
    blocks.push({ startLine, endLine: Math.max(startLine, endLine), tasks })
    if (!hasCheckbox) continue
    const items: Tokens.ListItem[] = []
    listItems(token, items)
    if (!items.length) continue
    const prefixes = scanListPrefixes(source, start, offset)
    if (prefixes.length !== items.length) continue
    for (const [i, item] of items.entries()) {
      const pos = prefixes[i]
      const raw = item.raw.trimStart()
      const check = /^\[([ xX])\](?=\s|$)/.exec(source.slice(pos.end, pos.end + 4))
      if (pos.start < start || !raw.startsWith(pos.marker) || !!item.task !== !!check ||
          (check && (item.checked !== (check[1] !== " ") ||
            !raw.slice(pos.marker.length).trimStart().startsWith(check[0].slice(0, 3))))) {
        tasks.length = 0
        break
      }
      if (check) tasks.push({ offset: pos.end + 1, mark: check[1] })
    }
  }
  return blocks
}

export function taskChange(source: string, task: TaskMarker) {
  if (!/^[ xX]$/.test(task.mark) || source.slice(task.offset - 1, task.offset + 2) !== "[" + task.mark + "]")
    throw new RangeError("stale-task")
  return { from: task.offset, to: task.offset + 1, insert: task.mark === " " ? "x" : " " }
}
