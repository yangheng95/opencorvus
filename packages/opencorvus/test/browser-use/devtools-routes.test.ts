import { expect, test } from "bun:test"
import { BrowserInspectElementInput, BrowserOperatorEvalInput } from "@/browser-use/protocol"

test("operator input normalizes expressions and accepts exactly one inspection target", () => {
  expect(BrowserOperatorEvalInput.parse({ expression: "  1 + 2  " })).toEqual({ expression: "1 + 2" })
  expect(BrowserOperatorEvalInput.safeParse({ expression: "a".repeat(16001) }).error?.issues[0].code).toBe("too_big")
  expect(BrowserInspectElementInput.parse({ x: 0, y: 0 })).toEqual({ x: 0, y: 0 })
  expect(BrowserInspectElementInput.parse({ selector: " #save " })).toEqual({ selector: "#save" })
  for (const target of [{}, { x: 2 }, { selector: "button", x: 0, y: 0 }]) {
    expect(BrowserInspectElementInput.safeParse(target).error?.issues[0].code).toBe("custom")
  }
})
