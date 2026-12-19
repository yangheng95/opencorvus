// Count grapheme clusters, so combining marks and joined emoji share their base's cells.
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })
const wide =
  /[\u1100-\u115f\u2329\u232a\u2e80-\u303e\u3040-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{16fe0}-\u{18dff}\u{1aff0}-\u{1b2ff}\u{20000}-\u{3fffd}]/u

export function displayWidth(text: string): number {
  let cells = 0
  for (const { segment } of graphemes.segment(text)) {
    if (/^[\p{Mark}\p{Control}\p{Format}]+$/u.test(segment)) continue
    cells += wide.test(segment) || /[\p{Emoji_Presentation}\ufe0f\u20e3]/u.test(segment) ? 2 : 1
  }
  return cells
}

export function padCells(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - displayWidth(text)))
}
