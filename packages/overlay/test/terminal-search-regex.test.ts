import { describe, expect, test } from "bun:test"
import { validateTerminalSearchRegex } from "../src/components/terminal/search"
import { resolveClearableSearchEscape } from "../src/utils/keyboard"

describe("terminal search regex validation", () => {
  test("accepts empty queries and literal queries containing regex metacharacters", () => {
    expect(validateTerminalSearchRegex("", true)).toBeNull()
    expect(validateTerminalSearchRegex("[unclosed", false)).toBeNull()
    expect(validateTerminalSearchRegex("(unclosed", false, true)).toBeNull()
  })

  test("accepts valid regular expressions across case sensitivity modes", () => {
    expect(validateTerminalSearchRegex("error:\\s+\\d+", true, false)).toBeNull()
    expect(validateTerminalSearchRegex("^PASS|FAIL$", true, true)).toBeNull()
  })

  test("returns a diagnostic message for syntactically invalid regular expressions", () => {
    const bracketError = validateTerminalSearchRegex("[unclosed", true, false)
    const groupError = validateTerminalSearchRegex("(unclosed", true, true)
    expect(typeof bracketError).toBe("string")
    expect(bracketError!.length).toBeGreaterThan(0)
    expect(typeof groupError).toBe("string")
    expect(groupError!.length).toBeGreaterThan(0)
  })
})

describe("clearable search Escape contract", () => {
  test("clears non-empty queries before closing the host surface", () => {
    expect(resolveClearableSearchEscape("dynamic")).toBe("clear")
    expect(resolveClearableSearchEscape(" ")).toBe("clear")
    expect(resolveClearableSearchEscape("")).toBe("close")
  })
})
