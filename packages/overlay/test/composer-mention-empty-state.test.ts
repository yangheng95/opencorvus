import { describe, expect, test } from "bun:test"
import { resolveComposerReferenceEmptyState } from "../src/services/composer-mention"

describe("resolveComposerReferenceEmptyState", () => {
  test("returns matches when filtered results are present even if catalog warnings exist", () => {
    expect(
      resolveComposerReferenceEmptyState({
        loading: false,
        matchCount: 3,
        catalogItemCount: 33,
        hasError: true,
      }),
    ).toBe("matches")
  })

  test("returns loading when no matches are visible while search is still in flight", () => {
    expect(
      resolveComposerReferenceEmptyState({
        loading: true,
        matchCount: 0,
        catalogItemCount: 33,
        hasError: false,
      }),
    ).toBe("loading")
  })

  test("returns error_only when a reference source failed and zero matches are visible even with partial catalog items", () => {
    expect(
      resolveComposerReferenceEmptyState({
        loading: false,
        matchCount: 0,
        catalogItemCount: 33,
        hasError: true,
      }),
    ).toBe("error_only")
  })

  test("returns no_matches when healthy catalog has zero references or zero query matches", () => {
    expect(
      resolveComposerReferenceEmptyState({
        loading: false,
        matchCount: 0,
        catalogItemCount: 0,
        hasError: false,
      }),
    ).toBe("no_matches")
  })

  test("returns error_only when total catalog load failed with zero loaded references", () => {
    expect(
      resolveComposerReferenceEmptyState({
        loading: false,
        matchCount: 0,
        catalogItemCount: 0,
        hasError: true,
      }),
    ).toBe("error_only")
  })
})
