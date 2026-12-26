import { describe, expect, test } from "bun:test"
import { validateTerminalSearchRegex } from "../src/components/terminal/search"
import { resolveClearableSearchEscape } from "../src/utils/keyboard"

describe("terminal search regex validation", () => {
  test.each([
    { query: "[unclosed", regex: false, text: "literal [unclosed", match: "[unclosed" },
    { query: "error:\\s+\\d+", regex: true, text: "ERROR: 42", match: "ERROR: 42" },
    { query: "^PASS|FAIL$", regex: true, text: "PASS", match: "PASS" },
  ])("accepts $query for matching", ({ query, regex, text, match }) => {
    const diagnostic = validateTerminalSearchRegex(query, regex)
    if (diagnostic) throw new Error(diagnostic)
    expect(regex ? text.match(new RegExp(query, "gi"))?.[0] : text.slice(text.indexOf(query))).toBe(match)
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
