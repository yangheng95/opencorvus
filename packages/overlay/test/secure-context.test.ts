import { afterEach, expect, test } from "bun:test"
import { inSecureContext } from "../src/utils/secure-context"

const original = Object.getOwnPropertyDescriptor(globalThis, "isSecureContext")

function withSecureContext(value: unknown): void {
  Object.defineProperty(globalThis, "isSecureContext", { configurable: true, value })
}

afterEach(() => {
  if (original) Object.defineProperty(globalThis, "isSecureContext", original)
  else delete (globalThis as Record<string, unknown>).isSecureContext
})

for (const [value, expected] of [[false, false], [true, true], [undefined, true]] as const) {
  test(`secure context flag ${value} resolves to ${expected}`, () => {
    withSecureContext(value)
    expect(inSecureContext()).toBe(expected)
  })
}
