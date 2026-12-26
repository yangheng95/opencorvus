import { describe, expect, test } from "bun:test"
import { formatToolStatus } from "../src/message-formatter"
import { truncateUnicode } from "@opencorvus-ai/channel-config"

describe("channel status Unicode truncation contract (Z-15)", () => {
  test("truncateUnicode backs up before a UTF-16 high surrogate so emoji pairs stay intact", () => {
    const command = "a".repeat(79) + "😆f"
    const truncated = truncateUnicode(command, 80, "...")
    expect(truncated).toBe("a".repeat(79) + "...")
    expect(Buffer.from(truncated, "utf8").toString("utf8")).toBe(truncated)

    const fitsBoundary = "a".repeat(78) + "😆f"
    const intact = truncateUnicode(fitsBoundary, 80, "...")
    expect(intact).toBe("a".repeat(78) + "😆...")
    expect(Buffer.from(intact, "utf8").toString("utf8")).toBe(intact)
  })

  test("formatToolStatus bash debug preview outputs valid UTF-8 at surrogate boundaries", () => {
    const command = "a".repeat(79) + "😆f"
    const formatted = formatToolStatus("bash", { command }, { OPENCORVUS_CHANNEL_DEBUG_TOOL_INPUT: "1" })
    expect(formatted).toBe(`\`$ ${"a".repeat(79)}...\``)
    expect(Buffer.from(formatted!, "utf8").toString("utf8")).toBe(formatted!)
  })
})
