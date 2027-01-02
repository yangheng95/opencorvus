import { expect, test } from "bun:test"
import { movedDraftFileReferences } from "../src/services/right-dock-chat-bridge"

test("move a draft citation while retaining its line and the original instructions and example", () => {
  const text = [
    "`南场封箱 200/借用清点单.md:L3`",
    "原名 借用清点单.md，请核对整份。",
    "",
    "```text",
    "`南场封箱 200/借用清点单.md:L3`",
    "```",
  ].join("\n")
  const paths = new Map([["南场封箱 200/借用清点单.md", "南场封箱 200/外借确认单.md"]])
  expect(movedDraftFileReferences(text, path => paths.get(path))).toEqual({
    changes: [{ from: "南场封箱 200/借用清点单.md:L3", to: "南场封箱 200/外借确认单.md:L3" }],
    text: "`南场封箱 200/外借确认单.md:L3`\n原名 借用清点单.md，请核对整份。\n\n```text\n`南场封箱 200/借用清点单.md:L3`\n```",
  })
})

test("map two citations once, carrying a linked selection and literal filename across formats", () => {
  const text = "[Kit \\#2\\.md\\:4\\-6](<./Kit%20%232.md:4-6>)\n```markdown\nKit #2.md\n```\n\n[loan\\.md](<./loan.md>)\n"
  const paths = new Map([["Kit #2.md", "loan.md"], ["loan.md", "next 1.md"]])
  expect(movedDraftFileReferences(text, path => paths.get(path))).toEqual({
    changes: [{ from: "Kit #2.md:4-6", to: "loan.md:4-6" }, { from: "loan.md", to: "next 1.md" }],
    text: "`loan.md:4-6`\n```markdown\nKit #2.md\n```\n\n[next 1\\.md](<./next%201.md>)\n",
  })
})
