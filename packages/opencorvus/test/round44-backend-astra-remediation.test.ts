import { describe, expect, test } from "bun:test"
import { Pty } from "../src/pty"
import { collectMcpToolDefinitionPages } from "../src/mcp/pagination"
import { sliceUtf16 } from "../src/util/utf8"
import { validateConfigCandidate } from "../src/config/candidate-validation"

describe("Round 44 Wave 210 backend Astra remediation contracts", () => {
  test("FU-03: sliceUtf16 does not split leading surrogate pair when slicing symbol excerpt at offset 1", () => {
    const text = "🚀" + "x".repeat(79) + "@@" + "b".repeat(120)
    const idx = text.indexOf("@@")
    expect(idx).toBe(81)
    const excerpt = sliceUtf16(text, Math.max(0, idx - 80), Math.min(text.length, idx + 2 + 120))
    expect(excerpt.charCodeAt(0)).not.toBe(0xde80)
    expect(excerpt.startsWith("xxx")).toBe(true)
  })

  test("FU-04 & FU-05: validateConfigCandidate rejects slash in provider ID and blank wire model ID", () => {
    expect(() =>
      validateConfigCandidate({
        config: {
          provider: {
            "zone/east": {
              models: { chat: { id: "east-chat" } },
            },
          },
        } as any,
        root: "config",
      }),
    ).toThrow(/must not contain "\/"/)

    expect(() =>
      validateConfigCandidate({
        config: {
          provider: {
            "fu-zero": {
              models: { plain: { id: "" } },
            },
          },
        } as any,
        root: "config",
      }),
    ).toThrow(/Model wire ID must be non-empty/)
  })

  test("FV-01: Pty.Input rejects lone UTF-16 surrogates", () => {
    expect(Pty.Input.safeParse({ data: "a\ud83d\ude80b\r" }).success).toBe(true)
    expect(Pty.Input.safeParse({ data: "a\ud83d" }).success).toBe(false)
    expect(Pty.Input.safeParse({ data: "x\ud800y\r" }).success).toBe(false)
  })

  test("FV-02: collectMcpToolDefinitionPages continues pagination when nextCursor is empty string", async () => {
    const seenCursors: Array<string | undefined> = []
    const tools = await collectMcpToolDefinitionPages(async (cursor) => {
      seenCursors.push(cursor)
      if (cursor === undefined) {
        return {
          tools: [{ name: "fv_info", inputSchema: { type: "object" } }],
          nextCursor: "",
        }
      }
      return {
        tools: [{ name: "fv_echo", inputSchema: { type: "object" } }],
        nextCursor: undefined,
      }
    })
    expect(seenCursors).toEqual([undefined, ""])
    expect(tools.map((t) => t.name)).toEqual(["fv_echo", "fv_info"])
  })
})
