import { describe, expect, test } from "bun:test"
import { createMemo, createRoot, createSignal } from "solid-js"
import { captureApiAuthority, renewApiAuthority } from "../src/services/api"
import { createQuickOpenFileSearch } from "../src/services/quick-open-search"
import { fileReferenceRange } from "../src/utils/file-reference"
import { formatFileLineReference } from "../src/services/right-dock-chat-bridge"
import {
  mergeQuickOpenWorkspacePaths,
  parseQuickOpenQuery,
  rankQuickOpenCandidates,
  splitHighlightSegments,
} from "../src/utils/quick-open-query"

describe("quick open query parser and ranker", () => {
  test("copied editor locations round trip to the cited file and inclusive range", () => {
    const path = "资料/剧场复盘 #58.ipynb"
    const point = parseQuickOpenQuery(formatFileLineReference({ path, line: 104 }))
    expect(point).toEqual({ mode: "file", pathQuery: path, line: 104 })
    const selection = parseQuickOpenQuery(formatFileLineReference({ path, startLine: 41, endLine: 44 }))
    expect(selection).toEqual({ mode: "file", pathQuery: path, line: 41, endLine: 44 })
    expect(fileReferenceRange(selection)).toEqual({ startLine: 41, endLine: 44 })
    expect(fileReferenceRange(parseQuickOpenQuery("notes.md:41–44"))).toEqual({ startLine: 41, endLine: 44 })
  })

  test("parses plain queries, :line, :line:col, #LlineCcol, active-file :line, and @symbol syntax", () => {
    expect(parseQuickOpenQuery("  RightDock.tsx  ")).toEqual({ mode: "file", pathQuery: "RightDock.tsx" })
    expect(parseQuickOpenQuery("src/main.tsx:420")).toEqual({ mode: "file", pathQuery: "src/main.tsx", line: 420 })
    expect(parseQuickOpenQuery("src/main.tsx:420:12")).toEqual({
      mode: "file",
      pathQuery: "src/main.tsx",
      line: 420,
      column: 12,
    })
    expect(parseQuickOpenQuery("packages/overlay/src/App.tsx#L88C5")).toEqual({
      mode: "file",
      pathQuery: "packages/overlay/src/App.tsx",
      line: 88,
      column: 5,
    })
    expect(parseQuickOpenQuery(":")).toEqual({ mode: "line", pathQuery: "" })
    expect(parseQuickOpenQuery(":0")).toEqual({ mode: "line", pathQuery: "" })
    expect(parseQuickOpenQuery(":abc")).toEqual({ mode: "line", pathQuery: "" })
    expect(parseQuickOpenQuery(":0:8")).toEqual({ mode: "line", pathQuery: "" })
    expect(parseQuickOpenQuery(":42")).toEqual({ mode: "line", pathQuery: "", line: 42 })
    expect(parseQuickOpenQuery(":42:")).toEqual({ mode: "line", pathQuery: "", line: 42 })
    expect(parseQuickOpenQuery(":42:8")).toEqual({ mode: "line", pathQuery: "", line: 42, column: 8 })
    expect(parseQuickOpenQuery("src/main.tsx:0:5")).toEqual({ mode: "file", pathQuery: "src/main.tsx" })
    expect(parseQuickOpenQuery("@renderPane")).toEqual({ mode: "symbol", pathQuery: "", symbolQuery: "renderPane" })
  })

  test("prioritizes open tabs on empty query and deduplicates workspace paths", () => {
    const candidates = rankQuickOpenCandidates({
      query: "",
      openTabs: [
        { tabID: "file:1", path: "src\\components\\RightDock.tsx", dirty: true },
      ],
      workspacePaths: [
        "src/components/",
        "src/components/RightDock.tsx",
        "src/components/App.tsx",
        "README.md",
      ],
    })

    expect(candidates).toEqual([
      {
        path: "src/components/RightDock.tsx",
        fileName: "RightDock.tsx",
        directory: "src/components",
        isOpen: true,
        isDirty: true,
        tabID: "file:1",
      },
      {
        path: "src/components/App.tsx",
        fileName: "App.tsx",
        directory: "src/components",
        isOpen: false,
        isDirty: false,
        tabID: undefined,
      },
      {
        path: "README.md",
        fileName: "README.md",
        directory: "",
        isOpen: false,
        isDirty: false,
        tabID: undefined,
      },
    ])
  })

  test("fuzzy ranks matching files and boosts already-open matches", () => {
    const candidates = rankQuickOpenCandidates({
      query: "rdock",
      openTabs: [{ tabID: "file:2", path: "src/components/RightDock.tsx", dirty: false }],
      workspacePaths: [
        "src/components/RightDock.tsx",
        "src/store/right-dock.ts",
        "src/components/App.tsx",
      ],
    })

    expect(candidates[0]?.path).toBe("src/components/RightDock.tsx")
    expect(candidates[0]?.isOpen).toBe(true)
    expect(candidates[0]?.fileNameMatchIndexes?.length).toBeGreaterThan(0)
    expect(candidates.map((item) => item.path)).toContain("src/store/right-dock.ts")
  })

  test("orders open tabs by MRU recency and splits matched character highlight segments", () => {
    const candidates = rankQuickOpenCandidates({
      query: "",
      openTabs: [
        { tabID: "file:a", path: "src/a.ts", dirty: false },
        { tabID: "file:b", path: "src/b.ts", dirty: false },
        { tabID: "file:c", path: "src/c.ts", dirty: false },
      ],
      recentTabIDs: ["file:c", "file:a"],
      workspacePaths: [],
    })
    expect(candidates.map((item) => item.path)).toEqual(["src/c.ts", "src/a.ts", "src/b.ts"])

    expect(splitHighlightSegments("RightDock.tsx", [0, 5, 6, 7, 8])).toEqual([
      { text: "R", matched: true },
      { text: "ight", matched: false },
      { text: "Dock", matched: true },
      { text: ".tsx", matched: false },
    ])
  })

  test("mergeQuickOpenWorkspacePaths prioritizes latest matches and retains same-session baseline paths without duplicates", () => {
    const merged = mergeQuickOpenWorkspacePaths(
      ["docs/guide.md", "docs/deep/guide-extra.md"],
      ["README.md", "docs\\guide.md", "src/math.ts"],
    )
    expect(merged).toEqual([
      "docs/guide.md",
      "docs/deep/guide-extra.md",
      "README.md",
      "src/math.ts",
    ])
    // Refining or appending :line filters synchronously against retained workspace paths.
    const ranked = rankQuickOpenCandidates({
      query: parseQuickOpenQuery("guide:10").pathQuery,
      openTabs: [],
      workspacePaths: merged,
    })
    expect(ranked.map((item) => item.path)).toEqual(["docs/guide.md", "docs/deep/guide-extra.md"])
  })

  test("createQuickOpenFileSearch loads initial files on open without self-aborting, retains baseline across query/line edits, and isolates directory switches", async () => {
    const calls: Array<{ term: string; directory: string; aborted: boolean }> = []
    const [directory, setDirectory] = createSignal("/repo-a")
    const [open, setOpen] = createSignal(false)
    const [rawQuery, setRawQuery] = createSignal("")

    const { search, dispose } = createRoot((disposeRoot) => {
      const parsedQuery = createMemo(() => parseQuickOpenQuery(rawQuery()))
      const search = createQuickOpenFileSearch({
        directory,
        authority: captureApiAuthority,
        open,
        parsedQuery,
        debounceMs: 25,
        onScopeReset: (scope) => {
          if (!scope.open) setRawQuery("")
        },
        fetchPaths: async ({ term, directory: dir, signal }) => {
          const entry = { term, directory: dir, aborted: false }
          calls.push(entry)
          signal.addEventListener("abort", () => {
            entry.aborted = true
          })
          await Promise.resolve()
          if (dir === "/repo-a") {
            return term === "" ? ["README.md", "docs/guide.md", "src/math.ts"] : ["docs/guide.md"]
          }
          return ["other/app.ts"]
        },
      })
      return { search, dispose: disposeRoot }
    })

    try {
      setOpen(true)
      await Promise.resolve()
      await Promise.resolve()
      expect(calls).toEqual([{ term: "", directory: "/repo-a", aborted: false }])
      expect(search.workspacePaths()).toEqual(["README.md", "docs/guide.md", "src/math.ts"])
      expect(search.loading()).toBe(false)

      // Typing a query retains baseline paths synchronously during debounce while marking loading=true.
      setRawQuery("guide")
      expect(search.workspacePaths()).toEqual(["README.md", "docs/guide.md", "src/math.ts"])
      expect(search.loading()).toBe(true)

      await new Promise((resolve) => setTimeout(resolve, 45))
      expect(calls.length).toBe(2)
      expect(calls[1]).toEqual({ term: "guide", directory: "/repo-a", aborted: false })
      expect(search.workspacePaths()).toEqual(["docs/guide.md", "README.md", "src/math.ts"])
      expect(search.loading()).toBe(false)

      // Appending :10 keeps the same fileSearchTarget without re-fetching or clearing results.
      setRawQuery("guide:10")
      await new Promise((resolve) => setTimeout(resolve, 45))
      expect(calls.length).toBe(2)
      expect(search.workspacePaths()).toEqual(["docs/guide.md", "README.md", "src/math.ts"])

      // Switching to bare ":" enters active-file line mode cleanly without firing a file search.
      setRawQuery(":")
      await new Promise((resolve) => setTimeout(resolve, 45))
      expect(calls.length).toBe(2)
      expect(search.loading()).toBe(false)

      // Returning to file mode and switching directory isolates project results cleanly.
      setRawQuery("guide:10")
      setDirectory("/repo-b")
      await new Promise((resolve) => setTimeout(resolve, 45))
      expect(search.workspacePaths()).toEqual(["other/app.ts"])
    } finally {
      dispose()
    }
  })

  test("createQuickOpenFileSearch retry retains error feedback during retry, recovers cleanly, and ignores post-dispose settlement", async () => {
    let attempt = 0
    const retryPending = Promise.withResolvers<string[]>()
    const latePending = Promise.withResolvers<string[]>()
    const [directory] = createSignal("/repo-retry")
    const [open, setOpen] = createSignal(false)
    const [rawQuery, setRawQuery] = createSignal("")

    const { search, dispose } = createRoot((disposeRoot) => {
      const parsedQuery = createMemo(() => parseQuickOpenQuery(rawQuery()))
      const search = createQuickOpenFileSearch({
        directory,
        authority: captureApiAuthority,
        open,
        parsedQuery,
        debounceMs: 10,
        fetchPaths: async () => {
          attempt += 1
          if (attempt === 1) throw new Error("temporary failure")
          if (attempt === 2) return await retryPending.promise
          return await latePending.promise
        },
      })
      return { search, dispose: disposeRoot }
    })

    try {
      setOpen(true)
      await Promise.resolve()
      await Promise.resolve()
      expect(search.errorDetails()).toContain("temporary failure")
      expect(search.loading()).toBe(false)

      // Retry preserves error details while loading so the retry button remains mounted and focused.
      search.retry()
      expect(search.loading()).toBe(true)
      expect(search.errorDetails()).toContain("temporary failure")

      retryPending.resolve(["src/recovered.ts"])
      await Promise.resolve()
      await Promise.resolve()
      expect(search.loading()).toBe(false)
      expect(search.errorDetails()).toBe("")
      expect(search.workspacePaths()).toEqual(["src/recovered.ts"])

      // Disposing mid-flight cancels pending work and ignores late resolution.
      setRawQuery("late")
      await new Promise((resolve) => setTimeout(resolve, 25))
      expect(attempt).toBe(3)
      dispose()
      latePending.resolve(["src/stale.ts"])
      await Promise.resolve()
      await Promise.resolve()
      expect(search.workspacePaths()).toEqual(["src/recovered.ts"])
    } finally {
      dispose()
    }
  })

  test("createQuickOpenFileSearch retains active-authority results when a retired authority request settles with a non-abort error", async () => {
    const first = Promise.withResolvers<string[]>()
    const [directory] = createSignal("/repo-auth")
    const [open, setOpen] = createSignal(false)
    const [rawQuery, setRawQuery] = createSignal("")
    let calls = 0

    const { search, dispose } = createRoot((disposeRoot) => {
      const parsedQuery = createMemo(() => parseQuickOpenQuery(rawQuery()))
      const search = createQuickOpenFileSearch({
        directory,
        authority: captureApiAuthority,
        open,
        parsedQuery,
        debounceMs: 10,
        fetchPaths: async () => {
          calls += 1
          if (calls === 1) return await first.promise
          return ["src/current-authority.ts"]
        },
      })
      return { search, dispose: disposeRoot }
    })

    try {
      setOpen(true)
      await Promise.resolve()
      expect(calls).toBe(1)

      renewApiAuthority()
      await Promise.resolve()
      await Promise.resolve()
      expect(search.workspacePaths()).toEqual(["src/current-authority.ts"])
      expect(search.errorDetails()).toBe("")

      first.reject(new Error("late failure from retired authority"))
      await Promise.resolve()
      await Promise.resolve()
      expect(search.workspacePaths()).toEqual(["src/current-authority.ts"])
      expect(search.errorDetails()).toBe("")
      expect(search.loading()).toBe(false)
    } finally {
      dispose()
    }
  })
})
