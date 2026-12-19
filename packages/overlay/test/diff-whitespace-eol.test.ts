import { describe, expect, test } from "bun:test"
import { EditorState } from "@codemirror/state"
import {
  codeEditorLineEndingExtensions,
  codeEditorValue,
  convertCodeEditorLineEndingEffects,
} from "../src/components/ui/code-editor-line-endings"
import { buildRichDiffLines, collapseRichDiffLines } from "../src/utils/inline-diff"

describe("diff whitespace/context and editor line-ending conversion", () => {
  test("ignoreWhitespace hides indentation-only hunks while strict mode preserves them", () => {
    const before = "function add(a, b) {\n  return a + b\n}\n"
    const after = "function add(a, b) {\n    return a + b\n}\n"

    const strict = buildRichDiffLines(before, after)
    expect(strict?.hunkCount).toBe(1)

    const ignored = buildRichDiffLines(before, after, { ignoreWhitespace: true })
    expect(ignored?.hunkCount).toBe(0)
  })

  test("collapseRichDiffLines honors expandAll option to eliminate skip chunks", () => {
    const contextLines = Array.from({ length: 14 }, (_, idx) => `const line${idx + 1} = ${idx + 1}`).join("\n") + "\n"
    const before = `${contextLines}const target = 1\n`
    const after = `${contextLines}const target = 2\n`
    const built = buildRichDiffLines(before, after)!

    const collapsed = collapseRichDiffLines(built.lines)
    expect(collapsed.some((op) => op.kind === "skip")).toBe(true)

    const expanded = collapseRichDiffLines(built.lines, { expandAll: true })
    expect(expanded.some((op) => op.kind === "skip")).toBe(false)
    expect(expanded.length).toBe(built.lines.length)
  })

  test("convertCodeEditorLineEndingEffects converts LF <-> CRLF atomically", () => {
    const initial = EditorState.create({
      doc: "alpha\nbeta\ngamma\n",
      extensions: codeEditorLineEndingExtensions("alpha\nbeta\ngamma\n"),
    })
    expect(codeEditorValue(initial)).toBe("alpha\nbeta\ngamma\n")

    const toCrlf = initial.update({
      effects: convertCodeEditorLineEndingEffects(initial, "\r\n"),
    }).state
    expect(codeEditorValue(toCrlf)).toBe("alpha\r\nbeta\r\ngamma\r\n")

    const backToLf = toCrlf.update({
      effects: convertCodeEditorLineEndingEffects(toCrlf, "\n"),
    }).state
    expect(codeEditorValue(backToLf)).toBe("alpha\nbeta\ngamma\n")
  })
})
