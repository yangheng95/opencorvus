import { expect, test } from "bun:test"
import { lexMarkdown } from "../src/utils/markdown"
import { markdownSourceMap, taskChange } from "../src/utils/markdown-source-map"

test("maps nested, repeated tasks by occurrence before changing exactly one check character", () => {
  const source = "> - [ ] test\r\n>   - [X] test\n\n- [x] test\r\n\r\n~~~\n- [ ] literal\n~~~"
  const blocks = markdownSourceMap(source, lexMarkdown(source, false))
  expect(blocks.map(block => [block?.startLine, block?.endLine])).toEqual([[1, 2], [4, 4], [6, 8]])
  const tasks = blocks.flatMap(block => block?.tasks ?? [])
  expect(tasks).toEqual([{ offset: 5, mark: " " }, { offset: 20, mark: "X" }, { offset: 32, mark: "x" }])
  const canonical = source.replaceAll("\r\n", "\n")
  expect(taskChange(canonical, tasks[1])).toEqual({ from: 20, to: 21, insert: " " })
  expect(taskChange(canonical, tasks[0])).toEqual({ from: 5, to: 6, insert: "x" })
  expect(() => taskChange("- [x] changed", tasks[0])).toThrow("stale-task")
})

test("unprovable token state keeps a read-only block", () => {
  const text = "- [ ] item"
  const tokens = lexMarkdown(text, false)
  if (tokens[0].type === "list") tokens[0].items[0].checked = true
  expect(markdownSourceMap(text, tokens)).toEqual([{ startLine: 1, endLine: 1, tasks: [] }])
})

test("ignores fenced code blocks nested inside list items when mapping checkboxes", () => {
  const source = "- [ ] first\n  ```md\n  - [ ] literal\n  ```\n- [x] second"
  const blocks = markdownSourceMap(source, lexMarkdown(source, false))
  const tasks = blocks.flatMap(block => block?.tasks ?? [])
  expect(tasks.map(t => [t.mark, source.slice(t.offset - 1, t.offset + 2)])).toEqual([
    [" ", "[ ]"],
    ["x", "[x]"],
  ])
})
