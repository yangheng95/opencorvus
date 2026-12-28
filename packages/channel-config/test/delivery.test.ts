import { expect, test } from "bun:test"
import { channelTextLimit, splitText } from "../src/delivery"

test("WeCom splits UTF-8 text at a complete character within the application message limit", () => {
  const text = "界".repeat(683)
  const parts = splitText(text, channelTextLimit("wecom"))
  expect(parts.map((part) => new TextEncoder().encode(part).byteLength)).toEqual([2046, 3])
  expect(parts.join("")).toBe(text)
})
