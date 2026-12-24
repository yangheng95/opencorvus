import { describe, expect, test } from "bun:test"
import {
  clearReviewItemsViewed,
  countReviewedItems,
  findNextUnviewedRowKey,
  isReviewItemViewed,
  loadReviewedMap,
  markAllReviewItemsViewed,
  reviewEntryKey,
  reviewItemFingerprint,
  saveReviewedMap,
  sortReviewEntries,
  toggleReviewItemViewed,
  visibleChangeStatusFilters,
} from "../src/utils/review-viewed"

function createMemoryStorage(): Storage {
  const store = new Map<string, string>()
  return {
    get length() {
      return store.size
    },
    clear() {
      store.clear()
    },
    getItem(key: string) {
      return store.get(key) ?? null
    },
    key(index: number) {
      return [...store.keys()][index] ?? null
    },
    removeItem(key: string) {
      store.delete(key)
    },
    setItem(key: string, value: string) {
      store.set(key, value)
    },
  }
}

describe("review-viewed", () => {
  test("computes stable fingerprints and invalidates when file stats change", () => {
    const fp1 = reviewItemFingerprint({ status: "modified", additions: 5, deletions: 2 })
    const fp2 = reviewItemFingerprint({ status: "modified", additions: 6, deletions: 2 })
    const map = toggleReviewItemViewed({}, "src/app.ts", fp1)

    expect(isReviewItemViewed(map, "src/app.ts", fp1)).toBe(true)
    expect(isReviewItemViewed(map, "src/app.ts", fp2)).toBe(false)
  })

  test("toggles viewed state cleanly and counts reviewed files", () => {
    const fpA = reviewItemFingerprint({ status: "added", additions: 10, deletions: 0 })
    const fpB = reviewItemFingerprint({ status: "modified", additions: 3, deletions: 1 })
    const items = [
      { key: "a.ts", fingerprint: fpA },
      { key: "b.ts", fingerprint: fpB },
    ]

    const markedA = toggleReviewItemViewed({}, "a.ts", fpA)
    expect(countReviewedItems(items, markedA)).toBe(1)

    const markedBoth = toggleReviewItemViewed(markedA, "b.ts", fpB)
    expect(countReviewedItems(items, markedBoth)).toBe(2)

    const unmarkedA = toggleReviewItemViewed(markedBoth, "a.ts", fpA)
    expect(countReviewedItems(items, unmarkedA)).toBe(1)
    expect(isReviewItemViewed(unmarkedA, "a.ts", fpA)).toBe(false)
  })

  test("finds next unviewed row with wrap-around", () => {
    const rows = [
      { rowKey: "r1", fileKey: "a.ts", fingerprint: "modified:1:0:" },
      { rowKey: "r2", fileKey: "b.ts", fingerprint: "modified:2:0:" },
      { rowKey: "r3", fileKey: "c.ts", fingerprint: "modified:3:0:" },
    ]
    const reviewed = { "b.ts": "modified:2:0:", "c.ts": "modified:3:0:" }
    expect(findNextUnviewedRowKey(rows, "r2", reviewed)).toBe("r1")
    expect(findNextUnviewedRowKey(rows, "r1", { ...reviewed, "a.ts": "modified:1:0:" })).toBeNull()
  })

  test("persists viewed maps isolated by scopeKey", () => {
    const storage = createMemoryStorage()
    saveReviewedMap("git:/repo-a", { "src/a.ts": "modified:2:1:" }, storage)
    saveReviewedMap("git:/repo-b", { "src/b.ts": "added:4:0:" }, storage)

    expect(loadReviewedMap("git:/repo-a", storage)).toEqual({ "src/a.ts": "modified:2:1:" })
    expect(loadReviewedMap("git:/repo-b", storage)).toEqual({ "src/b.ts": "added:4:0:" })
  })

  test("marks all reviewed, clears reviewed keys, and sorts review entries by changes and path", () => {
    const items = [
      { key: "src/z.ts", fingerprint: "modified:2:0:" },
      { key: "src/a.ts", fingerprint: "modified:15:5:" },
    ]
    const allMarked = markAllReviewItemsViewed({ "other.ts": "added:1:0:" }, items)
    expect(countReviewedItems(items, allMarked)).toBe(2)

    const cleared = clearReviewItemsViewed(allMarked, ["src/z.ts", "src/a.ts"])
    expect(countReviewedItems(items, cleared)).toBe(0)
    expect(cleared["other.ts"]).toBe("added:1:0:")

    const rows = [
      { index: 0, file: "src/z.ts", additions: 2, deletions: 0 },
      { index: 1, file: "src/a.ts", additions: 15, deletions: 5 },
      { index: 2, file: "src/m.ts", additions: 4, deletions: 6 },
    ]
    expect(sortReviewEntries(rows, "default").map((r) => r.file)).toEqual(["src/z.ts", "src/a.ts", "src/m.ts"])
    expect(sortReviewEntries(rows, "changes").map((r) => r.file)).toEqual(["src/a.ts", "src/m.ts", "src/z.ts"])
    expect(sortReviewEntries(rows, "path").map((r) => r.file)).toEqual(["src/a.ts", "src/m.ts", "src/z.ts"])
  })

  test("scopes review keys by group so staged and unstaged entries for the same file track independently", () => {
    const stagedKey = reviewEntryKey("src/math.ts", "staged")
    const unstagedKey = reviewEntryKey("src/math.ts", "unstaged")
    const stagedFp = reviewItemFingerprint({ status: "modified", additions: 2, deletions: 0 })
    const unstagedFp = reviewItemFingerprint({ status: "modified", additions: 4, deletions: 1 })
    const items = [
      { key: stagedKey, fingerprint: stagedFp },
      { key: unstagedKey, fingerprint: unstagedFp },
    ]

    const afterStaged = toggleReviewItemViewed({}, stagedKey, stagedFp)
    expect(isReviewItemViewed(afterStaged, stagedKey, stagedFp)).toBe(true)
    expect(isReviewItemViewed(afterStaged, unstagedKey, unstagedFp)).toBe(false)
    expect(countReviewedItems(items, afterStaged)).toBe(1)

    const allMarked = markAllReviewItemsViewed(afterStaged, items)
    expect(countReviewedItems(items, allMarked)).toBe(2)
    expect(isReviewItemViewed(allMarked, stagedKey, stagedFp)).toBe(true)
    expect(isReviewItemViewed(allMarked, unstagedKey, unstagedFp)).toBe(true)
  })

  test("shows known status filters in order and only appends unknown status when present or active", () => {
    const knownOnly = { all: 6, changed: 0, modified: 2, added: 3, deleted: 1 }
    expect(visibleChangeStatusFilters(knownOnly, "all")).toEqual(["all", "modified", "added", "deleted"])
    expect(visibleChangeStatusFilters(knownOnly, "changed")).toEqual([
      "all",
      "modified",
      "added",
      "deleted",
      "changed",
    ])

    const withUnknown = { all: 7, changed: 1, modified: 2, added: 3, deleted: 1 }
    expect(visibleChangeStatusFilters(withUnknown, "all")).toEqual([
      "all",
      "modified",
      "added",
      "deleted",
      "changed",
    ])
  })
})
