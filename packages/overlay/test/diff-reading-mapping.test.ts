import { expect, test } from "bun:test"
import { Chunk } from "@codemirror/merge"
import { EditorState } from "@codemirror/state"
import { diffExpansionPositions, diffReadingChanges } from "../src/services/diff-reading"

test("native Merge changes map complete shared contexts in both directions across insertions and deletions", () => {
  const shared = (group: string) => Array.from({ length: 32 }, (_, n) => `# shared ${group} ${n} Ω😀\n`).join("")
  const original = "old header\n" + shared("first") + "remove this old block\n" + shared("second") + "old end"
  const modified = "reviewed header\nextra line\n" + shared("first") + shared("second") + "reviewed end with more text"
  const a = EditorState.create({ doc: original }).doc, b = EditorState.create({ doc: modified }).doc
  const mapping = diffReadingChanges(a, b, Chunk.build(a, b))
  expect([mapping.length, mapping.newLength]).toEqual([original.length, modified.length])
  for (const group of ["first", "second"]) {
    for (const n of [0, 7, 18, 31]) {
      const token = `# shared ${group} ${n} Ω😀`
      const atA = original.indexOf(token), atB = modified.indexOf(token)
      expect(diffExpansionPositions(mapping, "original", atA)).toEqual({ original: atA, modified: atB })
      expect(diffExpansionPositions(mapping, "modified", atB)).toEqual({ original: atA, modified: atB })
    }
  }
})

test("native positions retain an unchanged document and its end-of-file boundary", () => {
  const source = "# 原始 context 😀\nunchanged tail"
  const a = EditorState.create({ doc: source }).doc
  const mapping = diffReadingChanges(a, a, Chunk.build(a, a))
  expect([mapping.length, mapping.newLength]).toEqual([source.length, source.length])
  for (const at of [0, source.indexOf("😀"), source.indexOf("tail"), source.length]) {
    expect(diffExpansionPositions(mapping, "original", at)).toEqual({ original: at, modified: at })
    expect(diffExpansionPositions(mapping, "modified", at)).toEqual({ original: at, modified: at })
  }
})
