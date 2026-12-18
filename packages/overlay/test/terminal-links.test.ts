import { describe, expect, test } from "bun:test"
import {
  collectWrappedTerminalLine,
  findTerminalLinksInLine,
  mapLogicalSpanToBufferRange,
  resolveTerminalFileLink,
  type TerminalBufferLineLike,
} from "../src/utils/terminal-links"

describe("terminal link detection and workspace path resolution", () => {
  test("extracts HTTP(S) URLs while trimming trailing sentence punctuation and balanced parens", () => {
    const line = "Server ready at (http://127.0.0.1:4096/ui?tab=1), docs: https://example.com/a(b)/c."
    const links = findTerminalLinksInLine(line)

    expect(links).toEqual([
      {
        kind: "url",
        startIndex: line.indexOf("http://127.0.0.1:4096/ui?tab=1"),
        endIndex: line.indexOf("http://127.0.0.1:4096/ui?tab=1") + "http://127.0.0.1:4096/ui?tab=1".length,
        text: "http://127.0.0.1:4096/ui?tab=1",
        url: "http://127.0.0.1:4096/ui?tab=1",
      },
      {
        kind: "url",
        startIndex: line.indexOf("https://example.com/a(b)/c"),
        endIndex: line.indexOf("https://example.com/a(b)/c") + "https://example.com/a(b)/c".length,
        text: "https://example.com/a(b)/c",
        url: "https://example.com/a(b)/c",
      },
    ])
  })

  test("extracts POSIX, Windows, and TypeScript compiler file:line:col references", () => {
    const stackLine = "  at render (packages/overlay/src/main.tsx:420:12) and src\\app.ts(18,4) and README.md:7"
    const links = findTerminalLinksInLine(stackLine)

    expect(links.map((item) => (item.kind === "file" ? { rawPath: item.rawPath, line: item.line, column: item.column } : item))).toEqual([
      { rawPath: "packages/overlay/src/main.tsx", line: 420, column: 12 },
      { rawPath: "src\\app.ts", line: 18, column: 4 },
      { rawPath: "README.md", line: 7, column: undefined },
    ])
  })

  test("resolves relative and absolute in-project paths and rejects paths outside the project", () => {
    expect(resolveTerminalFileLink("./src/index.ts", "D:\\repo\\demo")).toBe("src/index.ts")
    expect(resolveTerminalFileLink("D:\\repo\\demo\\src\\utils\\math.ts", "D:\\repo\\demo")).toBe("src/utils/math.ts")
    expect(resolveTerminalFileLink("/workspace/app/src/index.ts", "/workspace/app")).toBe("src/index.ts")
    expect(resolveTerminalFileLink("../outside/secret.txt", "/workspace/app")).toBeNull()
  })

  test("joins soft-wrapped terminal rows and maps multi-row URL and file links back to exact xterm buffer ranges", () => {
    const makeRow = (raw: string, isWrapped: boolean): TerminalBufferLineLike => ({
      isWrapped,
      translateToString: (trimRight?: boolean) => (trimRight ? raw.replace(/\s+$/, "") : raw),
    })

    // Simulate a 40-column narrow terminal where a URL wraps across 2 rows and a file path wraps across 2 rows.
    const rows: TerminalBufferLineLike[] = [
      makeRow("Listening on http://127.0.0.1:4096/ui?ta", false),
      makeRow("b=terminal&view=split                   ", true),
      makeRow("Error at packages/overlay/src/components", false),
      makeRow("/RightDock.tsx:128:4                    ", true),
    ]

    const wrappedUrl = collectWrappedTerminalLine((idx) => rows[idx], rows.length, 1)
    expect(wrappedUrl).toEqual({
      startRowIndex: 0,
      endRowIndex: 1,
      text: "Listening on http://127.0.0.1:4096/ui?tab=terminal&view=split",
      rowLengths: [40, 21],
    })
    const urlLinks = findTerminalLinksInLine(wrappedUrl!.text)
    expect(urlLinks).toHaveLength(1)
    expect(urlLinks[0]).toMatchObject({
      kind: "url",
      url: "http://127.0.0.1:4096/ui?tab=terminal&view=split",
    })
    expect(mapLogicalSpanToBufferRange(wrappedUrl!, urlLinks[0]!.startIndex, urlLinks[0]!.endIndex)).toEqual({
      start: { x: 14, y: 1 },
      end: { x: 21, y: 2 },
    })

    const wrappedFile = collectWrappedTerminalLine((idx) => rows[idx], rows.length, 2)
    expect(wrappedFile?.text).toBe("Error at packages/overlay/src/components/RightDock.tsx:128:4")
    const fileLinks = findTerminalLinksInLine(wrappedFile!.text)
    expect(fileLinks).toHaveLength(1)
    expect(fileLinks[0]).toMatchObject({
      kind: "file",
      rawPath: "packages/overlay/src/components/RightDock.tsx",
      line: 128,
      column: 4,
    })
    expect(mapLogicalSpanToBufferRange(wrappedFile!, fileLinks[0]!.startIndex, fileLinks[0]!.endIndex)).toEqual({
      start: { x: 10, y: 3 },
      end: { x: 20, y: 4 },
    })
  })
})
