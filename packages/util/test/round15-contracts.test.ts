import { describe, expect, test } from "bun:test"
import {
  MAX_SQLITE_GLOB_PATTERN_BYTES,
  SearchPatternTooComplexError,
  unicodeCaseInsensitiveGlob,
  unicodeSimpleCaseFold,
} from "../src/unicode-search"
import { isCanonicalProjectRelativePath, PROJECT_RELATIVE_PATH_CONTRACT } from "../src/project-path"

describe("Round 15 util contracts (BI-04, BI-06, BK-04)", () => {
  test("BI-04: unicodeCaseInsensitiveGlob enforces the 50,000-byte SQLite GLOB limit", () => {
    const fitting = unicodeCaseInsensitiveGlob("a".repeat(12_499))
    expect(Buffer.byteLength(fitting, "utf8")).toBe(49_998)
    expect(Buffer.byteLength(fitting, "utf8")).toBeLessThanOrEqual(MAX_SQLITE_GLOB_PATTERN_BYTES)

    let caught: unknown
    try {
      unicodeCaseInsensitiveGlob("a".repeat(12_500))
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(SearchPatternTooComplexError)
    const typed = caught as SearchPatternTooComplexError
    expect(typed.maxBytes).toBe(MAX_SQLITE_GLOB_PATTERN_BYTES)
    expect(typed.actualBytes).toBeGreaterThan(MAX_SQLITE_GLOB_PATTERN_BYTES)
  })

  test("BI-06: unicodeSimpleCaseFold equates Greek medial and final sigma", () => {
    expect(unicodeSimpleCaseFold("ΚΟΣΜΟΣ").includes(unicodeSimpleCaseFold("ΚΟΣ"))).toBe(true)
    expect(unicodeSimpleCaseFold("ΚΟΣΜΟΣ").includes(unicodeSimpleCaseFold("κοσ"))).toBe(true)
    expect(unicodeSimpleCaseFold("ΚΟΣΜΟΣ").includes(unicodeSimpleCaseFold("κοσμοσ"))).toBe(true)
  })

  test("BK-04: isCanonicalProjectRelativePath enforces NFC, forward slashes, and no leading space", () => {
    expect(PROJECT_RELATIVE_PATH_CONTRACT.length).toBeGreaterThan(0)
    expect(isCanonicalProjectRelativePath("caf\u00e9.txt")).toBe(true)
    expect(isCanonicalProjectRelativePath("资料/Note 文.txt")).toBe(true)
    expect(isCanonicalProjectRelativePath("cafe\u0301.txt")).toBe(false)
    expect(isCanonicalProjectRelativePath(" report.txt")).toBe(false)
    expect(isCanonicalProjectRelativePath("folder\\sub.ts")).toBe(false)
    expect(isCanonicalProjectRelativePath("C:/abs.txt")).toBe(false)
  })
})
