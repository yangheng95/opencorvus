// Count grapheme clusters, so combining marks and joined emoji share their base's cells.
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })
const wide =
  /[\u1100-\u115f\u2329\u232a\u2e80-\u303e\u3040-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{16fe0}-\u{18dff}\u{1aff0}-\u{1b2ff}\u{20000}-\u{3fffd}]/u

const escape =
  /(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c|$)|\x1b[P^_X][\s\S]*?(?:\x1b\\|$)|(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|\x1b[ -/]*[0-~]/g

export function stripAnsi(text: string) {
  return text.replace(escape, "")
}

function cellWidth(segment: string) {
  if (/^[\p{Mark}\p{Control}\p{Format}]+$/u.test(segment)) return 0
  return wide.test(segment) || /[\p{Emoji_Presentation}\ufe0f\u20e3]/u.test(segment) ? 2 : 1
}

export function displayWidth(text: string): number {
  let cells = 0
  for (const { segment } of graphemes.segment(stripAnsi(text))) cells += cellWidth(segment)
  return cells
}

export function padCells(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - displayWidth(text)))
}

function* tokens(text: string) {
  let start = 0
  for (const match of text.matchAll(escape)) {
    yield* graphemes.segment(text.slice(start, match.index))
    yield { segment: match[0] }
    start = match.index + match[0].length
  }
  yield* graphemes.segment(text.slice(start))
}

function layout(text: string, width: number, clip: boolean, cursor?: { offset: number; row: number; column: number }) {
  let offset = 0
  let positioned = false
  const position = () => {
    // Control spans between the cursor and its following glyph occupy no cells.
    if (cursor && !positioned && cursor.offset <= offset) {
      cursor.row = rows.length
      cursor.column = used
      positioned = true
    }
  }
  const rows: string[] = []
  let row = "",
    style = "",
    link = "",
    used = 0
  const close = () => (link && "\x1b]8;;\x1b\\") + (style && "\x1b[0m")
  for (const { segment } of tokens(text)) {
    if (/^[\x1b\x9b\x9d]/.test(segment)) {
      if (/^\x1b\[.*m$/.test(segment)) style = /^\x1b\[0?m$/.test(segment) ? "" : style + segment
      if (segment.startsWith("\x1b]8;")) link = /^\x1b\]8;;(?:\x07|\x1b\\)$/.test(segment) ? "" : segment
      offset += segment.length
      row += segment
      continue
    }
    const cells = cellWidth(segment)
    const newline = segment.endsWith("\n")
    if (newline) position()
    if (newline || (used + cells > width && (clip || used))) {
      if (clip) break
      rows.push(row + close())
      row = style + link
      used = 0
      if (newline) {
        offset += segment.length
        continue
      }
    }
    position()
    offset += segment.length
    row += segment
    used += cells
  }
  position()
  rows.push(row + close())
  return rows
}

export function wrapCursor(before: string, after: string, width: number) {
  const cursor = { offset: before.length, row: 0, column: 0 }
  const rows = layout(before + after, Math.max(1, width), false, cursor)
  return { rows, row: cursor.row, column: cursor.column }
}

export function wrapCells(text: string, width: number) {
  return layout(text, Math.max(1, width), false)
}

export function truncateCells(text: string, width: number, suffix = "…") {
  if (width <= 0) return ""
  if (displayWidth(text) <= width) return text
  const reserve = displayWidth(suffix)
  return reserve > width ? "" : layout(text, width - reserve, true)[0]! + suffix
}
