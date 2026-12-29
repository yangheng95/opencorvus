import { afterEach, describe, expect, test } from "bun:test"
import { captureApiAuthority, renewApiAuthority } from "../src/services/api"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import type { HostTransport, TransportRequest, TransportResponse } from "../src/services/host-transport"
import {
  prepareWorkspaceReplacePlan,
  executeWorkspaceReplacePlan,
  buildWorkspaceSearchGlobParam,
  consumeWorkspaceSearchRequest,
  groupWorkspaceSearchMatches,
  highlightLineSegments,
  leadingMatchContextBudget,
  windowHighlightSegments,
  requestWorkspaceSearch,
  splitBraceAwareGlobs,
  utf8ByteOffsetToCodeUnitIndex,
  workspaceSearchRequest,
} from "../src/services/workspace-search"

describe("workspace search service", () => {
  test("converts UTF-8 byte offsets accurately across ASCII, CJK, and emoji characters", () => {
    const line = "你好 😀 needle 结束"
    const needleIndex = line.indexOf("needle")
    const needleStartBytes = new TextEncoder().encode(line.slice(0, needleIndex)).length
    const needleEndBytes = needleStartBytes + "needle".length

    expect(utf8ByteOffsetToCodeUnitIndex(line, needleStartBytes)).toBe(needleIndex)
    expect(utf8ByteOffsetToCodeUnitIndex(line, needleEndBytes)).toBe(needleIndex + "needle".length)

    const segments = highlightLineSegments(line + "\n", [
      { startByte: needleStartBytes, endByte: needleEndBytes, text: "needle" },
    ])
    expect(segments).toEqual([
      { text: "你好 😀 ", matched: false },
      { text: "needle", matched: true },
      { text: " 结束", matched: false },
    ])
  })

  test("groups raw matches by normalized file path and detects limit truncation", () => {
    const raw = [
      {
        path: { text: "src\\app.ts" },
        lines: { text: "const alpha = 1\n" },
        line_number: 3,
        absolute_offset: 20,
        submatches: [{ match: { text: "alpha" }, start: 6, end: 11 }],
      },
      {
        path: { text: "src/app.ts" },
        lines: { text: "return alpha + 1\n" },
        line_number: 9,
        absolute_offset: 80,
        submatches: [{ match: { text: "alpha" }, start: 7, end: 12 }],
      },
      {
        path: { text: "README.md" },
        lines: { text: "alpha overview\n" },
        line_number: 1,
        absolute_offset: 0,
        submatches: [{ match: { text: "alpha" }, start: 0, end: 5 }],
      },
    ]

    const bounded = groupWorkspaceSearchMatches(raw, "C:/repo", 2)
    expect(bounded.truncated).toBe(true)
    expect(bounded.totalMatches).toBe(2)
    expect(bounded.fileCount).toBe(1)
    expect(bounded.groups[0]).toMatchObject({
      path: "src/app.ts",
      fileName: "app.ts",
      directory: "src",
    })
    expect(bounded.groups[0]?.matches.map((m) => [m.lineNumber, m.firstColumn])).toEqual([
      [3, 7],
      [9, 8],
    ])

    const posix = groupWorkspaceSearchMatches(raw, "/repo", 2)
    expect(posix.groups.map((group) => group.path)).toEqual(["src\\app.ts", "src/app.ts"])
    expect(posix.groups[0]?.fileName).toBe("src\\app.ts")

    const full = groupWorkspaceSearchMatches(raw, "C:/repo", 10)
    expect(full.truncated).toBe(false)
    expect(full.fileCount).toBe(2)
    expect(full.groups[1]).toMatchObject({ path: "README.md", fileName: "README.md", directory: "" })
  })

  test("splits brace-aware globs and combines include/exclude filters with negation prefixes", () => {
    expect(splitBraceAwareGlobs("src/**/*.{ts,tsx}, !dist/**")).toEqual(["src/**/*.{ts,tsx}", "!dist/**"])
    expect(buildWorkspaceSearchGlobParam("src/**/*.{ts,tsx}", "node_modules/**, !*.snap")).toBe(
      "src/**/*.{ts,tsx},!node_modules/**,!*.snap",
    )
  })

  test("projects backend capture expansions at the supplied byte ranges", () => {
    const preview = highlightLineSegments(
      "item_42 done\n",
      [{ startByte: 0, endByte: 7, text: "item_42" }],
      [{ startByte: 0, endByte: 7, text: "item_42", lineNumber: 1, replacement: "entry-42" }],
    )
    expect(preview).toEqual([
      { text: "item_42", matched: true, replacement: "entry-42" },
      { text: " done", matched: false },
    ])
  })

  test("windows long leading prefixes and trims indentation while preserving matches and replacement previews", () => {
    const indented = highlightLineSegments("      export interface CounterState {", [
      { startByte: 23, endByte: 35, text: "CounterState" },
    ])
    expect(windowHighlightSegments(indented)).toEqual([
      { text: "export interface ", matched: false },
      { text: "CounterState", matched: true },
      { text: " {", matched: false },
    ])

    const longLine = "export function increment(state: CounterState): CounterState {"
    const firstStart = longLine.indexOf("CounterState")
    const secondStart = longLine.lastIndexOf("CounterState")
    const windowed = windowHighlightSegments(
      highlightLineSegments(
        longLine,
        [
          { startByte: firstStart, endByte: firstStart + 12, text: "CounterState" },
          { startByte: secondStart, endByte: secondStart + 12, text: "CounterState" },
        ],
        [
          { startByte: firstStart, endByte: firstStart + 12, text: "CounterState", lineNumber: 6, replacement: "CounterModel" },
        ],
      ),
    )
    expect(windowed).toEqual([
      { text: "…increment(state: ", matched: false },
      { text: "CounterState", matched: true, replacement: "CounterModel" },
      { text: "): ", matched: false },
      { text: "CounterState", matched: true },
      { text: " {", matched: false },
    ])

    // Leading prefix length 16 with surrogate pair at code units 7..8; target start = 16 - 8 = 8 (low surrogate).
    const emojiLine = "0123456😀7890123needle = 1"
    const needleStart = new TextEncoder().encode(emojiLine.slice(0, emojiLine.indexOf("needle"))).length
    const emojiWindowed = windowHighlightSegments(
      highlightLineSegments(emojiLine, [{ startByte: needleStart, endByte: needleStart + 6, text: "needle" }]),
      10,
    )
    expect(emojiWindowed).toEqual([
      { text: "…7890123", matched: false },
      { text: "needle", matched: true },
      { text: " = 1", matched: false },
    ])

    const forecastLine = "export const forecast = (x: number) => Math.round(x * 2.14)"
    const forecastStart = forecastLine.indexOf("forecast")
    const forecastSegments = highlightLineSegments(
      forecastLine,
      [{ startByte: forecastStart, endByte: forecastStart + 8, text: "forecast" }],
      [{ startByte: forecastStart, endByte: forecastStart + 8, text: "forecast", lineNumber: 1, replacement: "" }],
    )
    expect(leadingMatchContextBudget(forecastSegments, 20)).toBe(9)
    expect(windowHighlightSegments(forecastSegments, leadingMatchContextBudget(forecastSegments, 20))).toEqual([
      { text: "…const ", matched: false },
      { text: "forecast", matched: true, replacement: "" },
      { text: " = (x: number) => Math.round(x * 2.14)", matched: false },
    ])
    expect(leadingMatchContextBudget(forecastSegments, 10)).toBe(0)
    expect(windowHighlightSegments(forecastSegments, 0)).toEqual([
      { text: "…", matched: false },
      { text: "forecast", matched: true, replacement: "" },
      { text: " = (x: number) => Math.round(x * 2.14)", matched: false },
    ])
  })

  test("publishes and consumes external workspace search requests", () => {
    requestWorkspaceSearch({ directory: "/repo/demo", includeGlob: "src/**" })
    const req = workspaceSearchRequest()
    expect(req).toMatchObject({ directory: "/repo/demo", includeGlob: "src/**" })
    requestWorkspaceSearch({ directory: "/repo/other", includeGlob: "test/**" })
    consumeWorkspaceSearchRequest(req!)
    expect(workspaceSearchRequest()).toMatchObject({ directory: "/repo/other", includeGlob: "test/**" })
    consumeWorkspaceSearchRequest(workspaceSearchRequest()!)
  })

})

describe("workspace replacement receipts", () => {
  afterEach(() => __setHostTransportForTest(undefined))

  function workspace(paths: string[], content: string, prepared: [string, number][], onWrite?: () => void) {
    const disk = new Map(paths.map((path) => [path, { content, revision: "original" }]))
    const requests: string[] = []
    __setHostTransportForTest({
      kind: "browser",
      async request<T>(req: TransportRequest): Promise<TransportResponse<T>> {
        if (req.method === "POST") {
          const { targets } = (req.body as { value: { targets: { path: string; excludedLines: number[] }[] } }).value
          requests.push(`POST ${req.path} ${req.query?.directory} ${targets.map(item => item.path)}`)
          const files = targets.map((target, index) => ({
            ...target, expectedRevision: "original", expectedEntryIdentity: "entry", changes: [],
            nextContent: prepared[index]![0], replacementCount: prepared[index]![1],
          }))
          return { status: 200, ok: true, headers: {}, body: {
            scope: "matches", files, totalReplacements: files.reduce((sum, file) => sum + file.replacementCount, 0),
          } as T }
        }
        const body = req.body?.kind === "json"
          ? req.body.value as { path: string; expectedRevision: string; expectedEntryIdentity: string; content: string }
          : undefined
        const path = body?.path ?? String(req.query?.path)
        requests.push(`${req.method} ${req.path} ${req.query?.directory} ${path}`)
        const current = disk.get(path)!
        if (body) {
          if (body.expectedRevision !== current.revision || body.expectedEntryIdentity !== "entry") {
            return { status: 409, ok: false, headers: {}, body: { name: "FileWriteConflictError", data: { path } } as T }
          }
          disk.set(path, { content: body.content, revision: "written" })
          onWrite?.()
        }
        return { status: 200, ok: true, headers: {}, body: { type: "text", ...disk.get(path) } as T }
      },
    } as HostTransport)
    const input = {
      authority: captureApiAuthority(), directory: "/repo", selectionEpoch: 7,
      pattern: "foo", replacement: "bar", regex: false, caseSensitive: true,
      targets: paths.map((path) => ({ path, matches: groupWorkspaceSearchMatches([{ path: { text: path }, lines: { text: content }, line_number: 1, absolute_offset: 0,
        submatches: [{ start: 0, end: 3, match: { text: "foo" } }] }], "/repo").groups[0]!.matches, excludedLines: new Set<number>() })),
    }
    return { input, disk, requests }
  }

  test.each([
    ["cat 猫cat", "cat", "X", "X 猫cat", 1],
    ["😀", ".", "X", "X", 1],
    ["x\nx", "x\\s*", "X", "X\nX", 2],
    ["alpha\nbeta", "\\w+\\s*", "X", "X\nX", 2],
    ["item_1\r\nitem_2\r\n", "item_(\\d+)", "entry-$1", "entry-1\r\nitem_2\r\n", 1],
  ] as const)("applies the exact backend payload for %s", async (source, pattern, replacement, next, count) => {
    const { input, disk } = workspace(["a"], source, [[next, count]])
    if (pattern.startsWith("item")) input.targets[0]!.excludedLines.add(2)
    const plan = (await prepareWorkspaceReplacePlan({
      ...input, pattern, replacement, regex: pattern !== "cat", wholeWord: pattern === "cat",
    }, () => true))!
    expect((await executeWorkspaceReplacePlan(plan, () => true)).totalReplacements).toBe(count)
    expect(disk.get("a")).toEqual({ content: next, revision: "written" })
  })

  test("200 visible rows show 400 matches and replace the 400 reviewed matches", async () => {
    const raw = Array.from({ length: 201 }, (_, index) => ({
      path: { text: "a" }, lines: { text: "foo foo\n" }, line_number: index + 1, absolute_offset: index * 8,
      submatches: [0, 4].map((start) => ({ match: { text: "foo" }, start, end: start + 3 })),
    }))
    const preview = groupWorkspaceSearchMatches(raw, "/repo")
    expect(preview).toMatchObject({ truncated: true, totalMatches: 400, fileCount: 1 })
    const { input, disk, requests } = workspace(preview.groups.map((g) => g.path), "foo foo\n".repeat(201), [["bar bar\n".repeat(200) + "foo foo\n", 400]])
    input.targets[0]!.matches = preview.groups[0]!.matches
    const plan = (await prepareWorkspaceReplacePlan(input, () => true))!
    expect(plan.totalReplacements).toBe(400)
    expect(Object.isFrozen(plan.files[0])).toBe(true)
    input.replacement = "changed"
    const receipt = await executeWorkspaceReplacePlan(plan, () => true)
    expect(receipt.totalReplacements).toBe(400)
    expect(disk.get("a")?.content).toBe("bar bar\n".repeat(200) + "foo foo\n")
    expect(requests).toEqual(["POST file/replace-plan /repo a", "PATCH file/content /repo a"])
  })

  test("a mixed-case plan counts the occurrences that actually change", async () => {
    const { input, disk } = workspace(["a"], "foo FOO Foo", [["foo foo foo", 2]])
    const plan = (await prepareWorkspaceReplacePlan({ ...input, replacement: "foo", caseSensitive: false }, () => true))!
    expect(plan.totalReplacements).toBe(2)
    expect((await executeWorkspaceReplacePlan(plan, () => true)).totalReplacements).toBe(2)
    expect(disk.get("a")?.content).toBe("foo foo foo")
  })

  test("the first read freezes options and exclusions for every file", async () => {
    const { input, disk } = workspace(["a", "b"], "foo\nfoo\n", [["bar\nbar\n", 2], ["bar\nfoo\n", 1]])
    input.targets[1]!.excludedLines.add(2)
    const pending = prepareWorkspaceReplacePlan(input, () => true)
    input.targets[1]!.excludedLines.clear()
    input.replacement = "changed"
    const plan = (await pending)!
    expect(plan.files[1]?.excludedLines).toEqual([2])
    expect(plan.totalReplacements).toBe(3)
    await executeWorkspaceReplacePlan(plan, () => true)
    expect(disk.get("b")?.content).toBe("bar\nfoo\n")
  })

  test("a post-confirmation concurrent edit returns the server conflict receipt", async () => {
    const { input, disk } = workspace(["a"], "foo", [["bar", 1]])
    const plan = (await prepareWorkspaceReplacePlan(input, () => true))!
    disk.set("a", { content: "user edit", revision: "concurrent" })
    const receipt = await executeWorkspaceReplacePlan(plan, () => true)
    expect(receipt.outcomes).toMatchObject([{ path: "a", status: "conflict", error: { status: 409 } }])
    expect(disk.get("a")).toEqual({ content: "user edit", revision: "concurrent" })
  })

  test.each(["connection", "selectionEpoch", "directory", "query"])("reports partial work on %s retirement", async (reason) => {
    let epoch = 7
    let directory = "/repo"
    const { input, requests } = workspace(["a", "b", "c"], "foo", [["bar", 1], ["bar", 1], ["bar", 1]], () => {
      if (reason === "query") input.pattern = "other"
      if (reason === "connection") renewApiAuthority()
      if (reason === "selectionEpoch") epoch++
      if (reason === "directory") directory = "/other"
    })
    const owns = (scope: { selectionEpoch: number; directory: string }) =>
      scope.selectionEpoch === epoch && scope.directory === directory && input.pattern === "foo"
    const plan = (await prepareWorkspaceReplacePlan(input, owns))!
    expect(await executeWorkspaceReplacePlan(plan, owns)).toEqual({
      outcomes: [{ path: "a", status: "replaced", replacementCount: 1 }],
      totalReplacements: 1, stopped: true, remaining: 2,
    })
    expect(requests).toEqual(["POST file/replace-plan /repo a,b,c", "PATCH file/content /repo a"])
  })
})
