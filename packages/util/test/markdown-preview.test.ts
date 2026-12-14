import { expect, test } from "bun:test"
import { markdownListPreviewItems, markdownPreviewText } from "../src/markdown-preview"

test("search text reads emphasis across East Asian punctuation and preserves literal syntax", () => {
  expect(markdownPreviewText("**桌面首屏观感：**顶部")).toBe("桌面首屏观感：顶部")
  expect(markdownPreviewText("**原图（第二次回执）：**三次")).toBe("原图（第二次回执）：三次")
  expect(markdownPreviewText("これは**「例」**です")).toBe("これは「例」です")
  expect(markdownPreviewText("**结果：**已见 `**示例：**原文`")).toBe("结果：已见 **示例：**原文")
  expect(markdownPreviewText("\\*\\*示例：\\*\\*原文")).toBe("**示例：**原文")
  expect(markdownPreviewText("foo_bar_baz and **bold**")).toBe("foo_bar_baz and bold")
})

test("list summaries retain source markup and search links retain their destinations", () => {
  const markdown = "**重点：**查看[详情](https://example.org/a_b)"
  expect(markdownListPreviewItems("- " + markdown)).toEqual([{ markdown, text: "重点：查看详情" }])
  expect(markdownPreviewText(markdown, { linkDestinations: true })).toBe("重点：查看详情 (https://example.org/a_b)")
})
