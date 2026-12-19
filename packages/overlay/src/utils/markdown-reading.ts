import type { Token } from "marked"

export function readableMarkdown(token: Token): string {
  if (token.type === "list") return token.items.map(readableMarkdown).join("\n")
  if (token.type === "table") return [token.header, ...token.rows].flat()
    .map(cell => cell.tokens.map(readableMarkdown).join("")).join("\n")
  if (token.type === "br" || token.type === "space") return "\n"
  if ("tokens" in token && token.tokens) return token.tokens.map(readableMarkdown)
    .join(token.type === "list_item" || token.type === "blockquote" ? "\n" : "")
  return "text" in token ? token.text : ""
}

export function readingStats(text: string, locale: string) {
  let words = 0, characters = 0
  for (const segment of new Intl.Segmenter(locale, { granularity: "word" }).segment(text))
    if (segment.isWordLike) words++
  for (const segment of new Intl.Segmenter(locale, { granularity: "grapheme" }).segment(text))
    if (/\S/u.test(segment.segment)) characters++
  return { words, characters, minutes: Math.ceil(words / 200) }
}

export type ReadingSide = "source" | "preview"
export type ReadingAnchor = Record<ReadingSide, number>

export function interpolateReading(anchors: readonly ReadingAnchor[], from: ReadingSide, position: number) {
  const to = from === "source" ? "preview" : "source"
  let a = anchors[0]
  if (!a || position <= a[from]) return a?.[to] ?? 0
  for (let i = 1; i < anchors.length; i++) {
    const b = anchors[i]
    if (position <= b[from] && b[from] > a[from])
      return a[to] + (b[to] - a[to]) * (position - a[from]) / (b[from] - a[from])
    a = b
  }
  return a[to]
}

export function readingEcho() {
  let expected: { side: ReadingSide; offset: number; generation: number } | undefined
  let generation = 0
  return {
    takeOver() { expected = undefined; return ++generation },
    expect(side: ReadingSide, offset: number, id: number) {
      if (generation === id) expected = { side, offset, generation }
    },
    consume(side: ReadingSide, offset: number) {
      if (expected?.side !== side || expected.generation !== generation) return false
      const hit = Math.abs(expected.offset - offset) <= 1
      expected = undefined
      return hit
    },
  }
}
