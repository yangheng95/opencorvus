import { parseFileReference } from "../src/utils/file-reference"
import { markdownProjectFileReference } from "../src/utils/markdown.links"
import { Lexer } from "marked"
import { reviewPatch } from "../src/services/diff"
import { setLocale } from "../src/utils/i18n"
await setLocale("en-US")
import { describe, expect, test } from "bun:test"
import {
  appendToDraftText,
  cleanTerminalOutputForCopy,
  formatBrowserScreenshotForChat,
  formatBrowserConsoleForChat, formatBrowserNetworkForChat, formatBrowserElementForChat, formatBrowserPerfForChat,
  formatBrowserUrlForChat,
  formatDiffContextForChat,
  formatDiffLineCommentForChat,
  formatDocumentContextForChat,
  formatFileContextForChat,
  formatFileLineReference,
  formatProblemDiagnosticForChat,
  formatProblemsSummaryForChat,
  formatTerminalCommandBlockForChat,
  formatTerminalContextForChat,
  formatWorkspaceSearchResultsForChat,
  registerRightDockChatComposerBridge,
  sendContextToChat,
  type RightDockChatContext,
} from "../src/services/right-dock-chat-bridge"

function destination(text: string) {
  const link = Lexer.lexInline(text).find(token => token.type === "link")
  if (link?.type !== "link") throw new Error("Expected a project file destination")
  return markdownProjectFileReference(link.href)
}

describe("right dock chat bridge", () => {
  test("a moved line keeps its historical source, destination and the selected version's language", () => {
    const move = {
      previousPath: "旧馆 #2/dispatch.py",
      path: "联办 #2/dispatch.ts",
      comment: "核对箱数",
    }
    const before = formatDiffLineCommentForChat({
      ...move, side: "before", line: 10, lineText: "boxes = demand // capacity",
    }).split("\n")
    const after = formatDiffLineCommentForChat({
      ...move, side: "after", line: 14, lineText: "const boxes = Math.ceil(demand / capacity)",
    }).split("\n")
    for (const lines of [before, after]) {
      const original = Lexer.lexInline(lines[0]!).map(token => "text" in token ? token.text : token.raw).join("")
      expect(original).toContain(move.previousPath)
      expect(lines.at(-1)).toBe(move.comment)
    }
    expect(before[0]).toContain("L10")
    expect(destination(before[1]!)).toEqual({ path: "./" + move.path })
    expect(before.slice(2, 4)).toEqual(["```python", "boxes = demand // capacity"])
    expect(destination(after[1]!)).toEqual({ path: "./" + move.path, line: 14 })
    expect(after.slice(2, 4)).toEqual(["```typescript", "const boxes = Math.ceil(demand / capacity)"])
  })

  test("project file destinations retain exact names, literal escapes and source ranges", () => {
    for (const path of ["换票改期 147/换票复核 #147.pdf", "票单.md", "收据/终审 [%23] & (终版).csv"]) {
      expect(destination(formatFileContextForChat({ path, projectFile: true }))).toEqual({ path: "./" + path })
    }
    const path = "交班 #12/抄件%23.txt"
    expect(destination(formatFileContextForChat({
      path, projectFile: true, startLine: 3, endLine: 7, selectedText: "Notice",
    }).split("\n")[0]!)).toEqual({ path: "./" + path, line: 3, endLine: 7 })
    const summary = formatWorkspaceSearchResultsForChat({
      query: "copy", fileCount: 1, matches: [{ path, lineNumber: 5, matchCount: 1, lineText: "copy" }],
    })
    expect(destination(summary.split("\n")[1]!)).toEqual({ path: "./" + path, line: 5 })
  })

  test("file citations round-trip cursor and selection coordinates through chat", () => {
    const path = "src/lib.ts"
    expect(parseFileReference(formatFileLineReference({ path, startLine: 12, endLine: 17 })))
      .toEqual({ path, line: 12, endLine: 17 })
    const citation = formatFileContextForChat({ path: "C:/project/lib.ts", startLine: 12 })
    expect(parseFileReference(citation.slice(1, -1))).toEqual({ path: "lib.ts", line: 12 })
  })
  const label = (key: string) => key.slice("document.".length)
  test("keeps quoted fences, locations and a single comment separate from an existing draft", () => {
    const quote = formatDocumentContextForChat({
      kind: "pdf", name: "/private/a·b.pdf", pages: [{ page: 3, text: "````" }, { page: 4, text: "next" }],
    }, "Why?", label, "en-US")
    const draft = appendToDraftText("Ask", quote)
    expect(draft.split("\n").slice(3, 9)).toEqual(["`````text", "page 3", "````", "", "page 4", "next"])
    expect(draft.split("Why?")).toHaveLength(2)
    expect(draft.split("\n")[2]).toContain("a\\·b.pdf")
  })

  test("grapheme clipping and quoted sheet cell coordinates preserve the original data", () => {
    const prefix = "a".repeat(7999)
    const clipped = formatDocumentContextForChat({ kind: "markdown", name: "/attachment/p/d", text: prefix + "👨‍👦" },
      "", label, "zh-CN")
    expect(clipped.split("\n")[2]).toBe(prefix)
    const sheet = formatDocumentContextForChat({ kind: "xlsx", name: "data.xlsx", sheetName: "Q'1!", range: "AA1",
      cells: [{ address: "AA1", formula: "=A1", value: false, displayText: "否" }], truncated: true,
    }, "", label, "zh-CN")
    expect(sheet.split("\n")[0]).toBe("data.xlsx · 'Q''1\\!'!AA1")
    expect(sheet.split("\n")[2].match(/AA1|=A1|false|"否"/g)).toEqual(["AA1", "=A1", "false", '"否"'])
  })

  test("addresses the current draft and appends exactly once after an unavailable target recovers", () => {
    let ready = false, draft = "prior"
    const unregister = registerRightDockChatComposerBridge(text => {
      if (!ready || typeof text !== "string") return false
      draft = appendToDraftText(draft, text)
      return true
    }, () => "second")
    try {
      const text = formatDocumentContextForChat({
        kind: "docx", name: "notes.docx", pages: [1, 4], text: "excerpt", truncated: true,
      }, "review", label, "en-US")
      const first = sendContextToChat(text, "second")
      ready = true
      const stale = sendContextToChat(text, "first")
      const retry = sendContextToChat(text, "second")
      expect([first, stale, retry, draft]).toEqual([false, false, true, "prior\n\n" + text + "\n"])
    } finally {
      unregister()
    }
  })

  test("formats one location and a fenced summary of workspace errors", () => {
    const error = { severity: "error" as const, source: "ts", code: 2322, line: 2, character: 7,
      endLine: 2, endCharacter: 10, message: "Expected number" }
    const expected = "```text\nmain.ts:2:7 · error [ts 2322]\nExpected number\n```"
    expect(formatProblemDiagnosticForChat("main.ts", error)).toBe(expected)
    expect(formatProblemsSummaryForChat({ totalErrors: 1, totalWarnings: 1, files: [
      { path: "main.ts", errors: 1, warnings: 1, diagnostics: [error, { ...error, severity: "warning" }] },
    ] })).toBe(expected)
  })
  test("fences console and network evidence including source, failure and embedded Markdown", () => {
    const url = "https://example.org"
    const entry = { id: "log", timestamp: 1, url }
    const consoleText = formatBrowserConsoleForChat({ url, entries: [{ ...entry, level: "error", text: "```", lineNumber: 3 }] })
    expect(consoleText).toContain("````json")
    expect(consoleText).toContain('"lineNumber": 3')
    const network = formatBrowserNetworkForChat({ url, entries: [{ ...entry, method: "POST", resourceType: "fetch", status: 503 }] })
    expect(network).toContain('"status": 503')
    expect(network).toContain('"method": "POST"')
  })

  test("keeps user review separate from element evidence and preserves raw performance units", () => {
    const url = "https://example.org"
    const text = formatBrowserElementForChat({ url, comment: "Align this", element: {
      tag: "button", selector: "#save", classes: [], attributes: { title: "Save" }, rect: { x: 1, y: 2, width: 40, height: 32 },
      computedStyles: { display: "flex", position: "relative", color: "black", backgroundColor: "white", fontSize: "12px",
        fontFamily: "serif", fontWeight: "400", padding: "0px", margin: "0px", borderRadius: "0px", width: "40px", height: "32px" },
    } })
    expect(text).toContain('"selector": "#save"')
    expect(text).toContain("```\n\nAlign this")
    const perf = formatBrowserPerfForChat({ url, title: "Docs", perf: { ttfbMs: 12, domContentLoadedMs: 80, loadMs: 100,
      resourceCount: 3, transferBytes: 1024, jsHeapUsedBytes: null } })
    expect(perf).toContain('"transferBytes": 1024')
    expect(perf).toContain('"title": "Docs"')
  })

  test("inserts a stored screenshot and its source link into Markdown", () => {
    expect(formatBrowserScreenshotForChat({
      title: "Docs [1]", url: "https://example.org/a(b)", filename: "browser.png",
      width: 640, height: 480, attachmentUrl: "attachment://project/browser.png",
    })).toBe("![browser.png · 640 × 480](attachment://project/browser.png)\n[Docs \\[1\\]](https://example.org/a%28b%29)")
  })

  test("formats file references with and without selected code ranges", () => {
    expect(formatFileContextForChat({ path: "src\\components\\App.tsx" })).toBe("`src/components/App.tsx`")

    expect(
      formatFileContextForChat({
        path: "src/main.ts",
        startLine: 12,
        endLine: 15,
      }),
    ).toBe("`src/main.ts:L12-L15`")

    expect(
      formatFileContextForChat({
        path: "src/main.ts",
        startLine: 4,
        endLine: 5,
        selectedText: "const answer = 42\nreturn answer\n",
      }),
    ).toBe("`src/main.ts:4-5`\n```typescript\nconst answer = 42\nreturn answer\n```")
  })

  test("chooses a longer code fence when selected text contains triple backticks", () => {
    const formatted = formatFileContextForChat({
      path: "README.md",
      startLine: 1,
      selectedText: "```ts\nconsole.log(1)\n```",
    })
    expect(formatted).toBe("`README.md:1`\n````markdown\n```ts\nconsole.log(1)\n```\n````")
  })

  test("strips ANSI escapes and includes metadata when formatting terminal context", () => {
    const formatted = formatTerminalContextForChat({
      title: "PowerShell",
      exitCode: 1,
      fromSelection: true,
      text: "\n\u001b[31mError:\u001b[0m tests failed   \r\n  at src/app.ts:12:4  \n\n",
    })
    expect(formatted.split("\n")[0].match(/PowerShell|\d+/g)).toEqual(["PowerShell", "1"])
    expect(formatted.split("\n").slice(1)).toEqual(["```text", "Error: tests failed", "  at src/app.ts:12:4", "```"])
  })

  test("keeps command and cleaned output inside one longer fence with exit metadata", () => {
    const command = formatTerminalCommandBlockForChat({
      title: "Shell", command: "bun test", exitCode: 2, output: "\x1b[31merror\x1b[0m\r\n`````",
    })
    expect(command.split("\n")[0].match(/Shell|\d+/g)).toEqual(["Shell", "2"])
    expect(command.split("\n").slice(1)).toEqual(["``````text", "$ bun test", "error", "`````", "``````"])
    const clipped = formatTerminalCommandBlockForChat({ command: "ls", output: "a".repeat(9000) })
    expect(clipped.split("\n").slice(2, 4)).toEqual(["$ ls", "a".repeat(7995)])
  })

  test("formats compact unified diff context for AI review", () => {
    const formatted = formatDiffContextForChat({
      path: "src/math.ts",
      status: "modified",
      additions: 1,
      deletions: 1,
      patch: reviewPatch({
        file: "src/math.ts", openPath: "src/math.ts", status: "modified",
        isText: true, additions: 1, deletions: 1, evidence: { kind: "complete", receipts: [] },
        before: "export const add = (a: number, b: number) => a - b\n",
        after: "export const add = (a: number, b: number) => a + b\n",
      }, "/workspace"),
    })
    expect(formatted).toContain("`src/math.ts` (modified, +1 -1)")
    expect(formatted).toContain("```diff")
    expect(formatted).toContain("-export const add = (a: number, b: number) => a - b")
    expect(formatted).toContain("+export const add = (a: number, b: number) => a + b")
  })

  test("appends context cleanly onto empty and existing composer drafts and dispatches through the bridge", () => {
    expect(appendToDraftText("", "`src/a.ts`")).toBe("`src/a.ts`\n")
    expect(appendToDraftText("Please review:", "`src/a.ts`")).toBe("Please review:\n\n`src/a.ts`\n")
    expect(appendToDraftText("Line 1\n", "`src/a.ts`")).toBe("Line 1\n\n`src/a.ts`\n")

    const received: RightDockChatContext[] = []
    const unregister = registerRightDockChatComposerBridge((text) => received.push(text))
    try {
      expect(sendContextToChat("  `src/a.ts`  ")).toBe(true)
      expect(received).toEqual(["`src/a.ts`"])
    } finally {
      unregister()
    }
  })

  test("formats inline diff line comments, workspace search summaries, and browser URLs for chat", () => {
    const comment = formatDiffLineCommentForChat({
      path: "src\\store\\right-dock.ts",
      line: 42,
      side: "after",
      lineText: "const ratio = clampSplitRatio(next)",
      comment: "Should we also clamp NaN here?",
    })
    expect(comment).toContain("`src/store/right-dock.ts:L42`")
    expect(comment).toContain("const ratio = clampSplitRatio(next)")
    expect(comment).toContain("Should we also clamp NaN here?")

    const searchSummary = formatWorkspaceSearchResultsForChat({
      query: "rightDockSplitTabID",
      fileCount: 2,
      matches: [
        { path: "src/store/right-dock.ts", lineNumber: 65, matchCount: 1, lineText: "const [rightDockSplitTabID] = createSignal()" },
        { path: "src/main.tsx", lineNumber: 4010, matchCount: 1, lineText: "splitTabID={rightDockSplitTabID}" },
      ],
    })
    expect(searchSummary.split("\n")[0].match(/rightDockSplitTabID|\d+/g)).toEqual(["rightDockSplitTabID", "2", "2"])
    expect(searchSummary).toContain("- `src/store/right-dock.ts:65` —")

    expect(formatBrowserUrlForChat({ url: "http://localhost:5173/ui", title: "OpenCorvus" })).toBe(
      "[OpenCorvus](http://localhost:5173/ui)",
    )
    expect(formatBrowserUrlForChat({ url: "http://localhost:5173/ui" })).toBe("http://localhost:5173/ui")
  })

  test("reports multiple occurrences on a single POSIX search row", () => {
    const rows = formatWorkspaceSearchResultsForChat({
      query: "foo", fileCount: 1, matches: [{ path: "a\\b", lineNumber: 1, lineText: "foo foo", matchCount: 2 }],
    }).split("\n")
    expect(rows[0].match(/foo|\d+/g)).toEqual(["foo", "2", "1"])
    expect(destination(rows[1]!)).toEqual({ path: "./a\\b", line: 1, workbenchOnly: true })
  })

  test("routes same-name screenshot originals in the selected order to the active draft", () => {
    const received: RightDockChatContext[] = []
    const unregister = registerRightDockChatComposerBridge(item => received.push(item), () => "active")
    try {
      const second = { url: "/attachment/prj_flowers/second.png", filename: "inventory.png" }
      const first = { url: "/attachment/prj_flowers/first.png", filename: "inventory.png" }
      sendContextToChat(second, "active")
      sendContextToChat(first, "active")
      expect(received).toEqual([second, first])
    } finally {
      unregister()
    }
  })

  test("formats exact file line references and cleaned terminal output", () => {
    expect(formatFileLineReference({ path: "src\\main.tsx", line: 42 })).toBe("src/main.tsx:L42")
    expect(formatFileLineReference({ path: "src/main.tsx", startLine: 10, endLine: 18 })).toBe("src/main.tsx:L10-L18")
    expect(formatFileLineReference({ path: "README.md" })).toBe("README.md")

    expect(cleanTerminalOutputForCopy("\n\u001b[32mPASS\u001b[0m line1  \r\nline2\nline3\n\n", 2)).toBe("line2\nline3")
  })
})
