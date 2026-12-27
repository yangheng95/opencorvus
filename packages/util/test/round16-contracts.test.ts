import { describe, expect, test } from "bun:test"
import {
  MAX_SQLITE_GLOB_PATTERN_BYTES,
  SearchPatternTooComplexError,
  unicodeCaseInsensitiveGlob,
  unicodeCaseInsensitiveIncludes,
} from "../src/unicode-search"
import { isValidHttpDestinationUrl, parseHttpDestinationUrl } from "../src/http-url"

describe("Round 16 util contracts (BM-02, BM-06, BO-10)", () => {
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
