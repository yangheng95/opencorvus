import { describe, expect, test } from "bun:test"
import { polishText, splitText } from "../src/message-formatter"

describe("channel runtime text formatting", () => {
  test("polishes whitespace for chat readability", () => {
    const text = "  hello \r\n\r\n\r\nworld  \r\n"

    expect(polishText(text)).toBe("hello\n\nworld")
  })

  test("splits long text without truncation", () => {
    const text = "a".repeat(4500)
    const parts = splitText(text, 3000)

    expect(parts).toHaveLength(2)
    expect(parts[0]?.length).toBe(3000)
    expect(parts[1]?.length).toBe(1500)
    expect(parts.join("")).toBe(text)
  })
})
