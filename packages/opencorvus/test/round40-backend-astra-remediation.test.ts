import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { ChannelAddressError, parseTelegramChatId } from "@opencorvus-ai/channel-config"
import { refineCreateTaskChannelBinding } from "@/panel/capability-schema"
import { CreateInput } from "@/worktree/contracts"
import { Ripgrep } from "@/file/ripgrep"
import { documentDiagnostics } from "@/lsp/typescript-service"
import z from "zod"

describe("Round 40 Wave 202 backend Astra remediation contracts", () => {
  test("FE-02: parseTelegramChatId enforces canonical decimal spelling without leading zeros or whitespace", () => {
    expect(parseTelegramChatId("123")).toBe(123)
    expect(parseTelegramChatId("-100123456")).toBe(-100123456)
    expect(parseTelegramChatId("0")).toBe(0)
    expect(() => parseTelegramChatId("0123")).toThrow(ChannelAddressError)
    expect(() => parseTelegramChatId(" 123 ")).toThrow(ChannelAddressError)
    expect(() => parseTelegramChatId("-0")).toThrow(ChannelAddressError)
  })

  test("FE-03: refineCreateTaskChannelBinding validates Telegram destination fields before execution", () => {
    const schema = z
      .object({
        platform: z.string().optional(),
        channel: z.string().optional(),
        thread: z.string().optional(),
      })
      .superRefine(refineCreateTaskChannelBinding)

    const invalid = schema.safeParse({ platform: "telegram", channel: "333", thread: "oops" })
    expect(invalid.success).toBe(false)
    if (!invalid.success) {
      expect(invalid.error.issues[0]?.path).toEqual(["thread"])
      expect(invalid.error.issues[0]?.message).toContain("Invalid Telegram reply message id")
    }

    const valid = schema.safeParse({ platform: "telegram", channel: "333", thread: "45" })
    expect(valid.success).toBe(true)
  })

  test("FF-03: Worktree CreateInput rejects blank or malformed taskID and sessionID", () => {
    expect(CreateInput.safeParse({ name: "blank", taskID: "", sessionID: "ses_123" }).success).toBe(false)
    expect(CreateInput.safeParse({ name: "typo", taskID: "foo", sessionID: "ses_123" }).success).toBe(false)
    expect(CreateInput.safeParse({ name: "standalone" }).success).toBe(true)
  })

  test("FF-04: TypeScript LSP refreshes newly created external module files on next diagnostics call", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "r40-ff04-"))
    try {
      await fs.writeFile(
        path.join(tmp, "tsconfig.json"),
        JSON.stringify({ compilerOptions: { strict: true }, include: ["*.ts"] }),
        "utf8",
      )
      const consumer = path.join(tmp, "consumer.ts")
      await fs.writeFile(consumer, 'import { value } from "./price";\nexport const total: number = value;\n', "utf8")

      const before = documentDiagnostics(tmp, consumer)
      expect(before.some((d) => d.code === 2307)).toBe(true)

      await fs.writeFile(path.join(tmp, "price.ts"), "export const value = 42;\n", "utf8")
      const after = documentDiagnostics(tmp, consumer)
      expect(after.filter((d) => d.code === 2307)).toEqual([])
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })

  test("FF-05: Ripgrep.files normalizes Windows exclusion globs and rejects unclosed brackets", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "r40-ff05-"))
    try {
      await fs.mkdir(path.join(tmp, "sub"), { recursive: true })
      await fs.writeFile(path.join(tmp, "a.txt"), "alpha\n", "utf8")
      await fs.writeFile(path.join(tmp, "sub", "b.txt"), "beta\n", "utf8")

      const collected: string[] = []
      for await (const file of Ripgrep.filesForHost({ cwd: tmp, glob: ["!sub\\*.txt"] })) {
        collected.push(file)
      }
      expect(collected).toEqual(["a.txt"])

      await expect(
        (async () => {
          for await (const _ of Ripgrep.filesForHost({ cwd: tmp, glob: ["sub/["] })) {
            // should throw before yielding
          }
        })(),
      ).rejects.toThrow(Ripgrep.InvalidQueryError)
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })
})
