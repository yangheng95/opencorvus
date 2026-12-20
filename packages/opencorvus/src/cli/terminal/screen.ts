import { capabilities, type ColorPolicy } from "./capabilities"
import { displayWidth, truncateCells, wrapCells, wrapCursor } from "./width"
import { paint, type Profile } from "./theme"
import { sanitize } from "./markdown"

function move(rows: number) {
  return rows ? "\x1b[" + Math.abs(rows) + (rows > 0 ? "B" : "A") : ""
}

type View = {
  live: string[]
  card?: string[] | ((width: number, height: number) => string[])
  before: string
  after: string
  chips?: string[]
  footer: string[]
}
type Draft = ReturnType<typeof wrapCursor> & { before: string; after: string; width: number }
type Device = Pick<NodeJS.WriteStream, "columns" | "rows" | "isTTY" | "write" | "once">

/** Only the live frame is addressable. Settled blocks go to native scrollback. */
export class Screen {
  private readonly leader = "› "
  readonly leaderWidth = displayWidth(this.leader)
  theme: Profile = "auto"
  private previous: string[] = []
  private cursor = 0
  private column = 0
  private columns = 0
  private height = 0
  private committed: string[] = []
  private clearRequested = false
  private draft?: Draft
  private cache = new Map<string, string[]>()
  private pending?: View
  private draining?: Promise<void>

  constructor(
    private policy?: ColorPolicy,
    private stream: Device = process.stdout,
  ) {}
  get terminal() {
    const terminal = capabilities(this.stream, this.policy)
    // Leave the rightmost cell free to avoid the platform-dependent wrap latch.
    return { ...terminal, theme: this.theme, columns: terminal.width, width: Math.max(2, terminal.width - 1) }
  }

  commit(block: string) {
    this.committed.push(block.replace(/\n$/, ""))
  }
  clear() {
    this.clearRequested = true
  }
  async flush() {
    this.pending = undefined
    if (this.draining) await this.draining
    this.draw()
    if (this.draining) await this.draining
  }
  private layout(view: View, terminal: Screen["terminal"]) {
    const { width, height } = terminal
    const cache = new Map<string, string[]>()
    const physical = (block: string) => {
      const prior = width === this.columns && this.cache.get(block)
      const rows = prior || wrapCells(block.replaceAll("\t", "    "), width)
      cache.set(block, rows)
      return rows
    }
    // Reserve one editable row and the two rules when sizing the current page.
    let free = Math.max(1, height - 1)
    const budget = Math.max(1, free - 5)
    const card = (typeof view.card === "function" ? view.card(width, budget) : (view.card ?? [])).flatMap(physical)
    const visible = card.length > 0 && card.length < free && width > this.leaderWidth
    const decision = card.slice(0, Math.max(0, free - 1))
    free -= decision.length
    const footer = view.footer
      .slice(0, Math.min(2, free - 1))
      .flatMap(physical)
      .slice(0, Math.min(2, free - 1))
    free -= footer.length
    const rule = free >= 3 ? [paint(terminal, "border", "─".repeat(width))] : []
    free -= rule.length * 2
    let draft = this.draft
    if (!draft || draft.width !== width || draft.before !== view.before || draft.after !== view.after) {
      const before = this.leader + sanitize(view.before).replaceAll("\t", "    ")
      const after = view.after.replaceAll("\t", "    ")
      draft = this.draft = { ...wrapCursor(before, after, width), width, before: view.before, after: view.after }
    }
    const cap = card.length ? 1 : Math.min(free, Math.max(1, Math.floor(height / 3)))
    const start = Math.max(0, draft.row - cap + 1)
    const editor = draft.rows.slice(start, start + cap)
    free -= editor.length
    const chips =
      !card.length && free && view.chips?.length
        ? [paint(terminal, "accent", truncateCells(sanitize(view.chips.join("  ")), width))]
        : []
    free -= chips.length
    const live: string[][] = []
    for (let i = view.live.length - 1; i >= 0 && free > 0; i--) {
      const group = physical(view.live[i]!)
      const shown = group.length > free ? group.slice(-free) : group
      live.unshift(shown)
      free -= shown.length
    }
    this.cache = cache
    const rows = [...live.flat(), ...decision, ...rule, ...chips]
    const cursor = rows.length + draft.row - start
    rows.push(...editor, ...rule, ...footer)
    return { rows, cursor, column: draft.column, visible }
  }
  draw(view?: View) {
    if (this.draining) {
      this.pending = view
      return false
    }
    const terminal = this.terminal
    const { width, height, synchronized } = terminal
    const { rows, cursor, column, visible } = view
      ? this.layout(view, terminal)
      : { rows: [], cursor: 0, column: 0, visible: false }
    const resized = width !== this.columns || height !== this.height
    let out = ""
    if (!resized && !this.committed.length && !this.clearRequested && rows.length === this.previous.length) {
      let position = this.cursor
      for (let i = 0; i < rows.length; i++) {
        if (rows[i] === this.previous[i]) continue
        out += "\r" + move(i - position) + "\x1b[2K" + rows[i]
        position = i
      }
      if (!out && cursor === this.cursor && column === this.column) return visible
      out += "\r" + move(cursor - position)
    } else {
      let from = this.cursor
      if (width < this.columns) {
        from = this.previous.slice(0, this.cursor).reduce((n, row) => n + wrapCells(row, width + 1).length, 0)
        from += Math.floor(this.column / (width + 1))
      }
      out = this.clearRequested ? "\x1b[2J\x1b[H" : "\r" + move(-Math.min(from, height - 1)) + "\x1b[J"
      for (const block of this.committed) out += wrapCells(block.replaceAll("\t", "    "), width).join("\r\n") + "\r\n"
      out += rows.join("\r\n") + "\r" + move(cursor - Math.max(0, rows.length - 1))
    }
    out = "\x1b[?25l" + out + (column ? "\x1b[" + column + "C" : "") + "\x1b[?25h"
    if (!this.stream.write(synchronized ? "\x1b[?2026h" + out + "\x1b[?2026l" : out)) {
      this.draining = new Promise<void>((resolve) => {
        this.stream.once("drain", () => {
          this.draining = undefined
          const latest = this.pending
          this.pending = undefined
          if (latest) this.draw(latest)
          resolve()
        })
      })
    }
    this.committed = []
    this.clearRequested = false
    this.columns = width
    this.height = height
    this.previous = rows
    this.cursor = cursor
    this.column = column
    return visible && !this.draining
  }
}
