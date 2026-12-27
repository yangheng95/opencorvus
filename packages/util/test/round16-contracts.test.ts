import { describe, expect, test } from "bun:test"
import {
  MAX_SQLITE_GLOB_PATTERN_BYTES,
  SearchPatternTooComplexError,
  unicodeCaseInsensitiveGlob,
  unicodeCaseInsensitiveIncludes,
} from "../src/unicode-search"
import { isCanonicalProjectRelativePath } from "../src/project-path"
import { isValidHttpDestinationUrl, parseHttpDestinationUrl } from "../src/http-url"

describe("Round 16 util contracts (BM-02, BM-06, BO-10)", () => {
  test("canonical paths preserve Unicode identity through UTF-8 encoding", () => {
    for (const name of ["dir/\u{1f310}.txt", "dir/\ufffd.txt"]) {
      expect(isCanonicalProjectRelativePath(name)).toBe(true)
      expect(new TextDecoder().decode(new TextEncoder().encode(name))).toBe(name)
    }
    for (const name of ["dir/\ud800.txt", "dir/\udfff.txt"]) {
      expect(isCanonicalProjectRelativePath(name)).toBe(false)
    }
  })

  test("GLOB budgets cover framing, encoded folds and escaped metacharacters", () => {
    for (const [term, pattern] of [["", "**"], ["\0", "[]"], ["*", "*[*]*"], ["é", "*[éÉ]*"]] as const) {
      const maxBytes = new TextEncoder().encode(pattern).length
      expect(unicodeCaseInsensitiveGlob(term, { maxBytes })).toBe(pattern)
      expect(() => unicodeCaseInsensitiveGlob(term, { maxBytes: maxBytes - 1 })).toThrow(SearchPatternTooComplexError)
    }
    for (const maxBytes of [NaN, Infinity, 0, -1, 1.5, MAX_SQLITE_GLOB_PATTERN_BYTES + 1]) {
      expect(() => unicodeCaseInsensitiveGlob("", { maxBytes })).toThrow(RangeError)
    }
    const maxBytes = MAX_SQLITE_GLOB_PATTERN_BYTES
    expect(unicodeCaseInsensitiveGlob("1".repeat(maxBytes - 2), { maxBytes })).toHaveLength(maxBytes)
  })

  test("BM-02: unicodeCaseInsensitiveGlob ignores positional array index arguments from Array.prototype.map", () => {
    const mapped = ["ready.", "foo-bar.ts", "v1.2.3"].map(
      unicodeCaseInsensitiveGlob as unknown as (term: string, index: number) => string,
    )
    expect(mapped).toHaveLength(3)
    expect(mapped[0]).toContain(".")

    let caught: unknown
    try {
      unicodeCaseInsensitiveGlob("abcd", { maxBytes: 4 })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(SearchPatternTooComplexError)
    expect((caught as SearchPatternTooComplexError).maxBytes).toBe(4)
    expect(MAX_SQLITE_GLOB_PATTERN_BYTES).toBe(50_000)
  })

  test("BM-06: unicodeCaseInsensitiveGlob and Includes preserve lossless case folding for NFC-normalized queries", () => {
    const nfc = "Caf\u00e9.txt"
    const nfd = "Cafe\u0301.txt"
    expect(unicodeCaseInsensitiveGlob(nfd.normalize("NFC"))).toBe(unicodeCaseInsensitiveGlob(nfc))
    expect(unicodeCaseInsensitiveIncludes(nfc, nfd.normalize("NFC"))).toBe(true)
    expect(unicodeCaseInsensitiveIncludes("prefix\u212bsuffix", "\u00c5")).toBe(true)
  })

  test("BO-10: parseHttpDestinationUrl rejects port zero and accepts valid HTTP(S) destinations", () => {
    expect(isValidHttpDestinationUrl("http://127.0.0.1:18343/mcp")).toBe(true)
    expect(isValidHttpDestinationUrl("https://example.com/api")).toBe(true)
    expect(parseHttpDestinationUrl("http://127.0.0.1:0")).toBeUndefined()
    expect(isValidHttpDestinationUrl("http://127.0.0.1:0/mcp")).toBe(false)
    expect(isValidHttpDestinationUrl("ftp://example.com")).toBe(false)
    expect(isValidHttpDestinationUrl("   ")).toBe(false)
  })
})
