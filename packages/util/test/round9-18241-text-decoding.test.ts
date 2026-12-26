import { describe, expect, test } from "bun:test"
import { TextDecodingError, assertWellFormedUnicode, isWellFormedUnicode } from "../src/text-decoding"

describe("Round 9 text-decoding Unicode well-formedness contract", () => {
  test("accepts ASCII, CJK, and valid surrogate-pair emoji strings", () => {
    const sample = "OpenCorvus 第九轮审计 🦉🚀"
    expect(isWellFormedUnicode(sample)).toBe(true)
    expect(assertWellFormedUnicode(sample, "round9 sample")).toBe(sample)
  })

  test("rejects lone high and lone low UTF-16 surrogates with structured TextDecodingError", () => {
    const loneHigh = "prefix\uD800suffix"
    const loneLow = "prefix\uDC00suffix"
    expect(isWellFormedUnicode(loneHigh)).toBe(false)
    expect(isWellFormedUnicode(loneLow)).toBe(false)

    let highErr: unknown
    try {
      assertWellFormedUnicode(loneHigh, "quicknote text")
    } catch (error) {
      highErr = error
    }
    expect(highErr).toBeInstanceOf(TextDecodingError)
    expect((highErr as TextDecodingError).code).toBe("INVALID_TEXT_ENCODING")
    expect(((highErr as TextDecodingError).cause as Error).message).toContain("quicknote text contains an unpaired UTF-16 surrogate")

    let lowErr: unknown
    try {
      assertWellFormedUnicode(loneLow, "write content")
    } catch (error) {
      lowErr = error
    }
    expect(lowErr).toBeInstanceOf(TextDecodingError)
    expect(((lowErr as TextDecodingError).cause as Error).message).toContain("write content contains an unpaired UTF-16 surrogate")
  })
})
