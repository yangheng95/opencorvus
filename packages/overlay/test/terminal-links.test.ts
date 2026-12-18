import { describe, expect, test } from "bun:test"
import { findTerminalLinksInLine, resolveTerminalFileLink } from "../src/utils/terminal-links"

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
})
