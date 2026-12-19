import { afterEach, describe, expect, test } from "bun:test"
import { captureApiAuthority, renewApiAuthority } from "../src/services/api"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import type { HostTransport, TransportRequest, TransportResponse } from "../src/services/host-transport"
import {
  applyPreserveCase,
  prepareWorkspaceReplacePlan,
  executeWorkspaceReplacePlan,
  buildWorkspaceSearchGlobParam,
  computeWorkspaceTextReplacement,
  consumeWorkspaceSearchRequest,
  groupWorkspaceSearchMatches,
  highlightLineSegments,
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

  test("computes literal, whole-word, and regex capture replacements and inline preview segments", () => {
    const literalWholeWord = computeWorkspaceTextReplacement({
      content: "const foo = foobar + foo\n",
      pattern: "foo",
      replacement: "$bar",
      caseSensitive: true,
      regex: false,
      wholeWord: true,
    })
    expect(literalWholeWord).toEqual({
      nextContent: "const $bar = foobar + $bar\n",
      replacementCount: 2,
    })

    const regexReplace = computeWorkspaceTextReplacement({
      content: "item_1 and item_22",
      pattern: "item_(\\d+)",
      replacement: "entry-$1",
      caseSensitive: false,
      regex: true,
      wholeWord: false,
    })
    expect(regexReplace).toEqual({
      nextContent: "entry-1 and entry-22",
      replacementCount: 2,
    })

    const preview = highlightLineSegments(
      "item_42 done\n",
      [{ startByte: 0, endByte: 7, text: "item_42" }],
      {
        replacement: "entry-$1",
        regex: true,
        pattern: "item_(\\d+)",
        caseSensitive: false,
        wholeWord: false,
      },
    )
    expect(preview).toEqual([
      { text: "item_42", matched: true, replacement: "entry-42" },
      { text: " done", matched: false },
    ])
  })

  test("publishes and consumes external workspace search requests", () => {
    requestWorkspaceSearch({ directory: "/repo/demo", includeGlob: "src/**" })
    const req = workspaceSearchRequest()
    expect(req).toMatchObject({ directory: "/repo/demo", includeGlob: "src/**" })
    consumeWorkspaceSearchRequest(req!)
    expect(workspaceSearchRequest()).toBeUndefined()
  })

  test("preserves UPPER, lower, and Title casing during replacement", () => {
    expect(applyPreserveCase("USER", "account")).toBe("ACCOUNT")
    expect(applyPreserveCase("user", "ACCOUNT")).toBe("account")
    expect(applyPreserveCase("User", "account")).toBe("Account")
    expect(applyPreserveCase("uSeR", "account")).toBe("account")

    const replaced = computeWorkspaceTextReplacement({
      content: "USER, User, user",
      pattern: "user",
      replacement: "account",
      caseSensitive: false,
      regex: false,
      preserveCase: true,
    })
    expect(replaced).toEqual({
      nextContent: "ACCOUNT, Account, account",
      replacementCount: 3,
    })
  })
})

describe("workspace replacement receipts", () => {
  afterEach(() => __setHostTransportForTest(undefined))

  function workspace(paths: string[], content: string, onWrite?: () => void) {
    const disk = new Map(paths.map((path) => [path, { content, revision: "original" }]))
    const requests: string[] = []
    __setHostTransportForTest({
      kind: "browser",
      async request<T>(req: TransportRequest): Promise<TransportResponse<T>> {
        const body = req.body?.kind === "json"
          ? req.body.value as { path: string; expectedRevision: string; content: string }
          : undefined
        const path = body?.path ?? String(req.query?.path)
        requests.push(`${req.method} ${req.path} ${req.query?.directory} ${path}`)
        const current = disk.get(path)!
        if (body) {
          if (body.expectedRevision !== current.revision) {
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
      targets: paths.map((path) => ({ path, excludedLines: new Set<number>() })),
    }
    return { input, disk, requests }
  }

  test("200 visible rows show 400 matches and confirm exactly the 402 writes within the file", async () => {
    const raw = Array.from({ length: 201 }, (_, index) => ({
      path: { text: "a" }, lines: { text: "foo foo\n" }, line_number: index + 1, absolute_offset: index * 8,
      submatches: [0, 4].map((start) => ({ match: { text: "foo" }, start, end: start + 3 })),
    }))
    const preview = groupWorkspaceSearchMatches(raw, "/repo")
    expect(preview).toMatchObject({ truncated: true, totalMatches: 400, fileCount: 1 })
    const { input, disk, requests } = workspace(preview.groups.map((g) => g.path), "foo foo\n".repeat(201))
    const plan = (await prepareWorkspaceReplacePlan(input, () => true))!
    expect(plan.totalReplacements).toBe(402)
    expect(Object.isFrozen(plan.files[0])).toBe(true)
    input.replacement = "changed"
    const receipt = await executeWorkspaceReplacePlan(plan, () => true)
    expect(receipt.totalReplacements).toBe(402)
    expect(disk.get("a")?.content).toBe("bar bar\n".repeat(201))
    expect(requests).toEqual(["GET file/content /repo a", "PATCH file/content /repo a"])
  })

  test("a mixed-case plan counts the occurrences that actually change", async () => {
    const { input, disk } = workspace(["a"], "foo FOO Foo")
    const plan = (await prepareWorkspaceReplacePlan({ ...input, replacement: "foo", caseSensitive: false }, () => true))!
    expect(plan.totalReplacements).toBe(2)
    expect((await executeWorkspaceReplacePlan(plan, () => true)).totalReplacements).toBe(2)
    expect(disk.get("a")?.content).toBe("foo foo foo")
  })

  test("the first read freezes options and exclusions for every file", async () => {
    const { input, disk } = workspace(["a", "b"], "foo\nfoo\n")
    input.targets[1]!.excludedLines.add(2)
    const pending = prepareWorkspaceReplacePlan(input, () => true)
    input.targets[1]!.excludedLines.clear()
    input.replacement = "changed"
    const plan = (await pending)!
    expect(plan.totalReplacements).toBe(3)
    await executeWorkspaceReplacePlan(plan, () => true)
    expect(disk.get("b")?.content).toBe("bar\nfoo\n")
  })

  test("a post-confirmation concurrent edit returns the server conflict receipt", async () => {
    const { input, disk } = workspace(["a"], "foo")
    const plan = (await prepareWorkspaceReplacePlan(input, () => true))!
    disk.set("a", { content: "user edit", revision: "concurrent" })
    const receipt = await executeWorkspaceReplacePlan(plan, () => true)
    expect(receipt.outcomes).toMatchObject([{ path: "a", status: "conflict", error: { status: 409 } }])
    expect(disk.get("a")).toEqual({ content: "user edit", revision: "concurrent" })
  })

  test.each(["connection", "selectionEpoch", "directory"])("reports partial work on %s retirement", async (reason) => {
    let epoch = 7
    let directory = "/repo"
    const { input, requests } = workspace(["a", "b"], "foo", () => {
      if (reason === "connection") renewApiAuthority()
      if (reason === "selectionEpoch") epoch++
      if (reason === "directory") directory = "/other"
    })
    const owns = (scope: { selectionEpoch: number; directory: string }) =>
      scope.selectionEpoch === epoch && scope.directory === directory
    const plan = (await prepareWorkspaceReplacePlan(input, owns))!
    expect(await executeWorkspaceReplacePlan(plan, owns)).toEqual({
      outcomes: [{ path: "a", status: "replaced", replacementCount: 1 }],
      totalReplacements: 1, stopped: true, remaining: 1,
    })
    expect(requests).toEqual(["GET file/content /repo a", "GET file/content /repo b", "PATCH file/content /repo a"])
  })
})
