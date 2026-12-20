import { capabilities, type ColorPolicy } from "./capabilities"
import { displayWidth, wrapCells } from "./width"
import { sanitize } from "./markdown"

function up(rows: number) {
  return rows > 0 ? "\x1b[" + rows + "A" : ""
}

type View = { live: string[]; card?: string[]; before: string; after: string; footer: string[] }

/** Only the current frame is addressable. A committed line leaves the frame forever. */
export class Screen {
  private readonly leader = "› "
  readonly leaderWidth = displayWidth(this.leader)
  private previous: string[] = []
  private cursor = 0
  private columns = 0
  private committed: string[] = []
  private clearRequested = false

  constructor(
    private policy?: ColorPolicy,
    private stream: NodeJS.WriteStream = process.stdout,
  ) {}
  get terminal() {
    const terminal = capabilities(this.stream, this.policy)
    // Leave the rightmost cell free to avoid the platform-dependent wrap latch.
    return { ...terminal, width: Math.max(2, terminal.width - 1) }
  }

  commit(block: string) {
    this.committed.push(block.replace(/\n$/, ""))
  }
  clear() {
    this.clearRequested = true
  }
  draw(view?: View) {
    const { width, height, synchronized } = this.terminal
    const physical = (block: string) => wrapCells(block.replaceAll("\t", "    "), width)
    const rows: string[] = []
    let cardVisible = false
    let cursor = 0,
      column = 0
    if (view) {
      const before = this.leader + sanitize(view.before).replaceAll("\t", "    ")
      const prefix = physical(before)
      const after = view.after.replaceAll("\t", "    ")
      const draft = physical(before + after)
      let line = prefix.length - 1
      column = displayWidth(prefix[line]!)
      // A wide grapheme can wrap with one cell still available.
      if (draft[line + 1] !== undefined && !after.startsWith("\n") && column === displayWidth(draft[line]!)) {
        line++
        column = 0
      }
      const footer = view.footer.flatMap(physical).slice(0, Math.max(0, height - 3))
      const space = Math.max(1, height - footer.length - 1)
      // Keep the whole decision card above the editor even when feedback
      // wraps. An undersized viewport cannot arm a clipped request.
      const card = view.card?.flatMap(physical) ?? []
      const reserved = card.length || (view.live.length ? Math.min(6, Math.floor(space / 2)) : 0)
      const cap = Math.max(1, space - reserved)
      const start = Math.max(0, line - cap + 1)
      const visible = draft.slice(start, start + cap)
      const live = view.live.flatMap(physical).concat(card)
      cardVisible = card.length > 0 && card.length <= space - visible.length && width > this.leaderWidth
      rows.push(...live.slice(Math.max(0, live.length - space + visible.length)))
      cursor = rows.length + line - start
      rows.push(...visible, ...footer)
    }

    const resized = width !== this.columns
    let common = 0
    if (!resized && !this.committed.length && !this.clearRequested) {
      while (common < rows.length && rows[common] === this.previous[common]) common++
      if (common === rows.length && common === this.previous.length && cursor === this.cursor && column === this.column)
        return cardVisible
    }
    let from = this.cursor
    if (resized && width < this.columns) {
      from = this.previous.slice(0, this.cursor).reduce((n, row) => n + wrapCells(row, width + 1).length, 0)
      from += Math.floor(this.column / (width + 1))
    }
    let out = this.clearRequested ? "\x1b[2J\x1b[H" : "\r" + up(Math.min(from, height - 1))
    // Move down by writing line breaks when appending at the screen boundary.
    if (common) {
      const skip = Math.min(common, this.previous.length - 1, rows.length - 1)
      if (skip) out += "\x1b[" + skip + "B"
      if (common === this.previous.length && common < rows.length) out += "\r\n"
    }
    if (common < rows.length || this.previous.length > common || this.committed.length) {
      if (common && common === rows.length) out += "\r\n"
      out += "\x1b[J"
      for (const block of this.committed) out += physical(block).join("\r\n") + "\r\n"
      out += rows.slice(common).join("\r\n")
    }
    const last = common && common === rows.length && this.previous.length > common ? common : rows.length - 1
    out += "\r" + up(last - cursor) + (column ? "\x1b[" + column + "C" : "")
    out = "\x1b[?25l" + out + "\x1b[?25h"
    this.stream.write(synchronized ? "\x1b[?2026h" + out + "\x1b[?2026l" : out)
    this.committed = []
    this.clearRequested = false
    this.columns = width
    this.previous = rows
    this.cursor = cursor
    this.column = column
    return cardVisible
  }
  private column = 0
}
