import type { ComparisonHunk, ComparisonRange, TextComparison } from "./text-comparison"

export type ComparisonMode = "disk-draft" | "base-disk" | "base-draft"
export type ReviewSnapshot = {
  session: object
  file: string
  authority: number
  loadGeneration: number
  resourceID: string
  baselineRevision: string
  diskRevision?: string
  draftRevision: number
  mode: ComparisonMode
  data: TextComparison
}
export type DocumentReview = { snapshot: ReviewSnapshot; kept: ReadonlySet<ComparisonHunk> }

export function pendingHunks(review: DocumentReview) {
  return review.snapshot.data.hunks.length - review.kept.size
}

export class ReviewConflict extends Error {
  constructor() { super("stale-review") }
}

function matches(text: string, range: ComparisonRange) {
  return range.from >= 0 && range.to >= range.from && range.to <= text.length &&
    text.slice(range.from, range.to) === range.text
}

function replacement(data: TextComparison, hunk: ComparisonHunk) {
  return data.after.slice(0, hunk.right.from) + hunk.left.text + data.after.slice(hunk.right.to)
}

// The snapshot is issued once for a specific comparison and pair of revisions.
// A stale click must never resolve by ordinal against freshly aligned blocks.
export function decideHunk(review: DocumentReview, current: ReviewSnapshot, hunk: ComparisonHunk, choice: "keep" | "replace") {
  const { data } = review.snapshot
  if (review.snapshot !== current || current.mode === "base-disk" || data.reason ||
      !data.hunks.includes(hunk) || !matches(data.before, hunk.left) || !matches(data.after, hunk.right))
    throw new ReviewConflict()
  if (choice === "keep") return { kind: "keep" as const, kept: new Set(review.kept).add(hunk) }
  return { kind: "replace" as const, draft: replacement(data, hunk) }
}

function sameRange(a: ComparisonRange, b: ComparisonRange, delta = 0) {
  return a.from + delta === b.from && a.to + delta === b.to && a.text === b.text
}

function sameReviewBasis(old: ReviewSnapshot, next: ReviewSnapshot): boolean {
  return (
    old.session === next.session &&
    old.file === next.file &&
    old.authority === next.authority &&
    old.resourceID === next.resourceID &&
    old.loadGeneration === next.loadGeneration &&
    old.baselineRevision === next.baselineRevision &&
    old.diskRevision === next.diskRevision &&
    old.draftRevision === next.draftRevision &&
    old.mode === next.mode &&
    !old.data.reason &&
    !next.data.reason &&
    old.data.before === next.data.before &&
    old.data.after === next.data.after
  )
}

/** Restore kept hunk decisions when returning to the exact same unchanged comparison basis. */
export function restoreModeReview(
  retained: DocumentReview | undefined,
  current: ReviewSnapshot,
): DocumentReview {
  if (!retained || !sameReviewBasis(retained.snapshot, current)) {
    return { snapshot: current, kept: new Set<ComparisonHunk>() }
  }
  if (retained.snapshot === current) return retained
  const kept = new Set<ComparisonHunk>()
  for (const original of retained.kept) {
    const candidates = current.data.hunks.filter(
      (candidate) => sameRange(original.left, candidate.left) && sameRange(original.right, candidate.right),
    )
    if (candidates.length === 1) kept.add(candidates[0]!)
  }
  return { snapshot: current, kept }
}

export function migrateDecisions(review: DocumentReview, applied: ComparisonHunk, next: ReviewSnapshot) {
  const kept = new Set<ComparisonHunk>()
  const old = review.snapshot
  if (old.session !== next.session || old.file !== next.file || old.authority !== next.authority ||
      old.resourceID !== next.resourceID || old.mode !== next.mode || old.mode === "base-disk" ||
      old.loadGeneration !== next.loadGeneration || old.baselineRevision !== next.baselineRevision ||
      old.diskRevision !== next.diskRevision || old.draftRevision + 1 !== next.draftRevision ||
      old.data.reason || next.data.reason || !old.data.hunks.includes(applied) ||
      old.data.before !== next.data.before || replacement(old.data, applied) !== next.data.after) return kept

  const delta = applied.left.text.length - applied.right.text.length
  for (const original of review.kept) {
    if (original === applied) continue
    const before = original.right.to <= applied.right.from && original.left.to <= applied.left.from
    const after = original.right.from >= applied.right.to && original.left.from >= applied.left.to
    if (before === after) continue
    const candidates = next.data.hunks.filter(h =>
      sameRange(original.left, h.left) && sameRange(original.right, h.right, after ? delta : 0))
    if (candidates.length === 1) kept.add(candidates[0])
  }
  return kept
}

type Baseline = { content: string; resourceID: string; revision: string }

// An unchanged draft is intentional only after every external difference in
// this precise disk/draft pair has been reviewed. Adoption itself never saves.
export function diskBaseForReview<T extends Baseline>(review: DocumentReview, disk: T, base: Baseline, draft: string) {
  const { snapshot } = review
  if (snapshot.mode !== "disk-draft" || snapshot.resourceID !== disk.resourceID || base.resourceID !== disk.resourceID ||
      snapshot.baselineRevision !== base.revision || snapshot.diskRevision !== disk.revision || disk.revision === base.revision ||
      snapshot.data.before !== disk.content || snapshot.data.after !== draft) return
  if (draft === base.content && (snapshot.data.reason || !snapshot.data.hunks.length || pendingHunks(review))) return
  return disk
}
