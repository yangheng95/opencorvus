import { expect, test } from "bun:test"
import { EditorState } from "@codemirror/state"
import { history, undo } from "@codemirror/commands"
import { markdownEdit, markdownLink } from "../src/utils/markdown-edits"

test("edits nested lines with original separators and selects inserted text", () => {
  const text = "> - alpha\r\n>   - beta\nend"
  const edit = markdownEdit(text, 3, text.indexOf("end"), { kind: "task" }, "Text")
  expect(text.slice(0, edit.from) + edit.insert + text.slice(edit.to)).toBe("> - [ ] alpha\r\n>   - [ ] beta\nend")
  expect(markdownEdit("- [X] done", 0, 0, { kind: "number" }, "Text").insert).toBe("1. [X] done")
  expect(markdownEdit("", 0, 0, { kind: "bold" }, "Text"))
    .toEqual({ from: 0, to: 0, insert: "**Text**", anchor: 2, head: 6 })
  for (const level of [1,2,3,4,5,6] as const)
    expect(markdownEdit("> ## title", 5, 6, { kind: "heading", level }, "Text").insert).toBe("> " + "#".repeat(level) + " title")
})

test("format commands produce one reversible CodeMirror transaction", () => {
  for (const kind of ["bold","italic","code","fence","bullet","number","task","table","quote"] as const) {
    const state = EditorState.create({ doc: "word", extensions: [history()] })
    const edit = markdownEdit("word", 0, 4, { kind }, "Text")
    const next = state.update({ changes: edit, selection: { anchor: edit.anchor, head: edit.head } }).state
    expect(next.doc.toString()).toBe(edit.insert)
    let restored = ""
    undo({ state: next, dispatch: tr => { restored = tr.state.doc.toString() } })
    expect(restored).toBe("word")
  }
  expect(markdownEdit("a`b", 0, 3, { kind: "code" }, "Text").insert).toBe("``a`b``")
  expect(markdownEdit("a```b", 0, 5, { kind: "fence" }, "Text").insert).toBe("````\na```b\n````")
  expect(markdownEdit("", 0, 0, { kind: "image", references: ["![a](a.png)"] }, "Text").insert).toBe("![a](a.png)")
})

test("serializes web, heading and project links and reports unsafe inputs", () => {
  expect(markdownLink("https://example.org/a b")).toBe("https://example.org/a%20b")
  expect(markdownLink("#section")).toBe("#section")
  expect(markdownEdit("Go", 0, 2, { kind: "link", href: "docs/a b.md" }, "Text").insert).toBe("[Go](<docs/a%20b.md>)")
  for (const href of ["javascript:alert(1)", "//bad", "https://a:b@host", "%252e%252e/file", "C:/path"])
    expect(() => markdownLink(href)).toThrow("invalid-link")
})
