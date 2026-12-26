import { expect, test } from "bun:test"
import {
  decideHunk, diskBaseForReview, migrateDecisions, pendingHunks, ReviewConflict, type DocumentReview, type ReviewSnapshot,
} from "../src/utils/document-review"
import { compareText } from "../src/utils/text-comparison"

function open(before: string, after: string, mode: ReviewSnapshot["mode"] = "disk-draft"): DocumentReview {
  return {
    snapshot: {
      session: {}, file: "project/text", authority: 7, loadGeneration: 2, resourceID: "file1",
      baselineRevision: "base", diskRevision: "disk", draftRevision: 3, mode, data: compareText(before, after),
    },
    kept: new Set(),
  }
}

function decide(review: DocumentReview, index: number, action: "keep" | "replace"): DocumentReview {
  const { snapshot, snapshot: { data } } = review
  const block = data.hunks[index]
  const result = decideHunk(review, snapshot, block, action)
  if (result.kind === "keep") return { snapshot, kept: result.kept }
  const next = { ...snapshot, draftRevision: snapshot.draftRevision + 1, data: compareText(data.before, result.draft) }
  return { snapshot: next, kept: migrateDecisions(review, block, next) }
}

test("keep and adopt address repeated passages and migrate exact siblings by the replacement delta", () => {
  const original = open("重复\r\nlonger\r\n重复\nlast\rend", "重复\r\nX\n重复\nX\rend")
  expect(pendingHunks(original)).toBe(2)
  const kept = decide(original, 1, "keep")
  expect(kept.snapshot.data.after).toBe("重复\r\nX\n重复\nX\rend")
  expect(pendingHunks(kept)).toBe(1)
  const applied = decide(kept, 0, "replace")
  expect(applied.snapshot.data.after).toBe("重复\r\nlonger\r\n重复\nX\rend")
  expect(applied.snapshot.data.hunks[0].right.from).toBe("重复\r\nlonger\r\n重复\n".length)
  expect(pendingHunks(applied)).toBe(0)
})

test("pure insertion and deletion replace the empty anchor at the original position", () => {
  const review = open("first\nA\r\nB\n", "A\r\nB\nlast")
  expect(review.snapshot.data.hunks[0].right).toEqual({ from: 0, to: 0, line: 1, count: 0, text: "" })
  expect(review.snapshot.data.hunks[1].left).toEqual({ from: 11, to: 11, line: 4, count: 0, text: "" })
  const adopted = decide(review, 0, "replace")
  expect(adopted.snapshot.data.after).toBe("first\nA\r\nB\nlast")
  expect(decide(adopted, 0, "replace").snapshot.data.after).toBe("first\nA\r\nB\n")
})

test("accept and reject use local base when disk could not be read", () => {
  const review = open("base\nkeep\nold", "draft\nkeep\nnew", "base-draft")
  review.snapshot.diskRevision = undefined
  const accepted = decide(review, 0, "keep")
  const rejected = decide(accepted, 1, "replace")
  expect(rejected.snapshot.data.after).toBe("draft\nkeep\nold")
  expect(pendingHunks(rejected)).toBe(0)
})

test("session, authority, resource and version changes reject stale actions with a conflict", () => {
  const review = open("one\n", "two\n")
  const block = review.snapshot.data.hunks[0]
  for (const change of [
    { session: {} }, { file: "other" }, { authority: 8 }, { resourceID: "replaced" }, { baselineRevision: "old" },
    { diskRevision: "new" }, { loadGeneration: 3 }, { draftRevision: 4 }, { mode: "base-disk" as const },
  ]) expect(() => decideHunk(review, { ...review.snapshot, ...change }, block, "replace")).toThrow(ReviewConflict)
  for (const side of ["before", "after"] as const) {
    const original = open("left", "right")
    const { snapshot } = original
    const invalid = { ...original, snapshot: { ...snapshot, data: { ...snapshot.data, [side]: "another value" } } }
    expect(() => decide(invalid, 0, "replace")).toThrow(ReviewConflict)
  }
  expect(() => decide(open("base", "disk", "base-disk"), 0, "replace")).toThrow(ReviewConflict)
})

test("ambiguous alignments and unrelated edits return to pending", () => {
  const review = decide(open("old\nsame\nold", "new\nsame\nnew"), 1, "keep")
  const { snapshot } = review
  const next = decide(review, 0, "replace").snapshot
  const migrate = () => pendingHunks({ snapshot: next, kept: migrateDecisions(review, snapshot.data.hunks[0], next) })
  next.session = {}
  expect(migrate()).toBe(1)
  next.session = snapshot.session
  next.data.hunks.push({ ...next.data.hunks[0] })
  expect(migrate()).toBe(2)
})

test("a fully reviewed unchanged draft adopts only the same resource for the next conditional save", () => {
  const base = { revision: "base", content: "mine", resourceID: "file1" }
  const disk = { ...base, content: "external", revision: "disk" }
  const review = open(disk.content, base.content)
  const kept = decide(review, 0, "keep")
  const saveBase = (state: DocumentReview, resource = disk) =>
    diskBaseForReview(state, resource, base, state.snapshot.data.after) ?? base
  expect(saveBase(review)).toEqual(base)
  expect(saveBase(kept, { ...disk, resourceID: "different" })).toEqual(base)
  expect(saveBase(kept, { ...disk, revision: "later" })).toEqual(base)
  expect({ content: kept.snapshot.data.after, expectedRevision: saveBase(kept).revision })
    .toEqual({ content: "mine", expectedRevision: "disk" })
})

test("whole comparison restrictions report explicit reasons", () => {
  expect(compareText("a\r\n", "a\n").reason).toBe("endings")
  expect(compareText(" a\n", "a\n", true).reason).toBe("whitespace")
  expect(compareText("a\nsame\n".repeat(600), "b\nsame\n".repeat(600)).reason).toBe("budget")
})
