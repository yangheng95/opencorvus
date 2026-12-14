import { conversationAuthority } from "./fixture/conversation-authority"
import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Auth } from "../src/auth"
import { Format } from "../src/format"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { Message } from "../src/session/message"
import { assertValidDataUrlBase64, decodeDataUrlBase64Bytes } from "../src/session/text-mime"
import { assertRawBase64Payload, decodeRawBase64Payload } from "../src/util/base64"
import { isTransientTransportErrorCode } from "../src/util/stream-activity"
import { ProviderTransform } from "../src/provider/transform"
import { WriteTool, MAX_WRITE_INLINE_DIFF_CHARS } from "../src/tool/write"
import { EditTool } from "../src/tool/edit"
import { SearchCodeTool } from "../src/tool/grep"
import { FileTime } from "../src/file/time"

describe("Harness Round 18: Auth Stat Cache, Grep Abort/Single-Pass Redaction, Format Boolean & Zero-Reread Write/Edit, Zero-Alloc Base64/Transform, Surface/LLM Fast Paths & Message Transient Errors", () => {
  test("R18-1: Auth caches validated reads across stat hits and immediately reflects mutations and removals", async () => {
    const key = `r18-test-provider-${Date.now()}`
    try {
      await Auth.set(key, { type: "api", key: "secret-v1" })
      const read1 = await Auth.get(key)
      const read2 = await Auth.get(key)
      expect(read1).toEqual({ type: "api", key: "secret-v1" })
      expect(read2).toEqual({ type: "api", key: "secret-v1" })

      await Auth.set(key, { type: "api", key: "secret-v2" })
      const read3 = await Auth.get(key)
      expect(read3).toEqual({ type: "api", key: "secret-v2" })

      await Auth.remove(key)
      expect(await Auth.get(key)).toBeUndefined()
    } finally {
      await Auth.remove(key).catch(() => undefined)
    }
  })

  test("R18-2 & R18-3: Format.file returns false when no formatter matches, WriteTool & EditTool skip redundant re-reads, and SearchCodeTool redacts inline base64 in one pass", async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "r18-format-write-grep-"))
    try {
      await Instance.provide({
        directory: tempDir,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "R18 Format Write Edit Grep" })
          const plainFile = path.join(tempDir, "note.plainext")
          await fs.writeFile(plainFile, "hello\n", "utf8")
          const formatted = await Format.file(plainFile, { kind: "host", cwd: tempDir })
          expect(formatted).toBe(false)

          const ctx = {
            sessionID: session.id,
            messageID: "msg_r18_1",
            agent: "coding",
            abort: new AbortController().signal,
            callID: "call_r18_1",
            extra: {},
            messages: [],
            metadata: () => {},
            executionAuthority: await conversationAuthority(session.id),
          } as never

          // Write a large file (> MAX_WRITE_INLINE_DIFF_CHARS) to exercise zero-re-read + countLines loop.
          const largeFile = path.join(tempDir, "large.plainext")
          const lineCount = 5_000
          const linePayload = `${"x".repeat(60)}\n`
          const largeContent = linePayload.repeat(lineCount)
          expect(largeContent.length).toBeGreaterThan(MAX_WRITE_INLINE_DIFF_CHARS)

          const writeTool = await WriteTool.init()
          const writeResult = await writeTool.execute({ filePath: largeFile, content: largeContent }, ctx)
          expect(writeResult.output).toContain("Wrote file successfully.")
          expect(writeResult.metadata.filediff?.additions).toBe(lineCount + 1)
          expect(await fs.readFile(largeFile, "utf8")).toBe(largeContent)

          // EditTool create & modify path when no formatter matches.
          const editFile = path.join(tempDir, "edit.plainext")
          const editTool = await EditTool.init()
          await editTool.execute({ filePath: editFile, oldString: "", newString: "alpha\nbeta\n" }, ctx)
          expect(await fs.readFile(editFile, "utf8")).toBe("alpha\nbeta\n")
          await editTool.execute({ filePath: editFile, oldString: "beta", newString: "gamma" }, ctx)
          expect(await fs.readFile(editFile, "utf8")).toBe("alpha\ngamma\n")
          FileTime.clearSession(session.id)

          // SearchCodeTool single-pass redaction of inline base64 data URLs.
          const b64File = path.join(tempDir, "payload.plainext")
          const fakeB64 = "A".repeat(320)
          await fs.writeFile(b64File, `MARKER_R18 data:image/png;base64,${fakeB64} tail\n`, "utf8")
          const grepTool = await SearchCodeTool.init()
          const grepResult = await grepTool.execute({ pattern: "MARKER_R18", path: tempDir }, ctx)
          expect(grepResult.output).toContain("MARKER_R18")
          expect(grepResult.output).toContain("inline_binary_omitted(kind=data_url")
          expect(grepResult.output).toContain("media=image/png payload_chars=320")
        },
      })
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true })
    }
  })

  test("R18-4: Zero-allocation strict base64 validation matches Buffer round-trip semantics and ProviderTransform handles image/file parts cleanly", async () => {
    // Valid canonical inputs
    for (const valid of ["AA==", "AQ==", "AQ", "SGVsbG8=", "SGVsbG8", "AAAA"]) {
      assertRawBase64Payload(valid, "r18-valid")
      const bytes = decodeRawBase64Payload(valid, "r18-valid")
      expect(bytes.toString("base64").replace(/=+$/, "")).toBe(valid.replace(/=+$/, ""))
    }
    // Invalid inputs (non-canonical trailing bits, bad padding, empty, whitespace)
    for (const invalid of ["", "A", "A=", "AA=", "AB==", "AAB=", "AAAA==", " AAAA", "===="]) {
      expect(() => assertRawBase64Payload(invalid, "r18-invalid"))
        .toThrow(invalid ? "r18-invalid: invalid base64 payload" : "r18-invalid: expected non-empty base64 payload")
    }

    const pngHeaderB64 = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString("base64")
    const validDataUrl = `data:image/png;base64,${pngHeaderB64}`
    assertValidDataUrlBase64(validDataUrl, "r18-data-url")
    expect(decodeDataUrlBase64Bytes(validDataUrl, "r18-data-url").byteLength).toBe(8)

    const textOnlyModel = {
      id: "text-only",
      providerID: "openai",
      name: "Text Only",
      api: { id: "gpt-4o", url: "", npm: "@ai-sdk/openai" },
      status: "active",
      headers: {},
      options: {},
      cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
      limit: { context: 128_000, output: 4_096 },
      capabilities: {
        temperature: true,
        reasoning: false,
        attachment: false,
        toolcall: true,
        input: { text: true, audio: false, image: false, video: false, pdf: false },
        output: { text: true, audio: false, image: false, video: false, pdf: false },
        interleaved: false,
      },
      release_date: "2025-01-01",
    } as never

    const transformed = await ProviderTransform.message(
      [
        {
          role: "user",
          content: [
            { type: "text", text: "Check image" },
            { type: "image", image: validDataUrl },
          ],
        },
      ],
      textOnlyModel,
      {},
    )
    const userMsg = transformed[0]!
    expect(Array.isArray(userMsg.content)).toBe(true)
    const textParts = (userMsg.content as Array<{ type: string; text?: string }>).filter((p) => p.type === "text")
    expect(textParts.some((p) => p.text?.includes("does not support image input"))).toBe(true)

    // Invalid base64 data URL in image part still rejects explicitly.
    await expect(
      ProviderTransform.message(
        [
          {
            role: "user",
            content: [{ type: "image", image: "data:image/png;base64,AB==" }],
          },
        ],
        textOnlyModel,
        {},
      ),
    ).rejects.toThrow("ProviderTransform image input")
  })

  test("R18-7: isTransientTransportErrorCode and Message.fromError classify transient network errors as retryable APIError and safely format exotic thrown values", () => {
    expect(isTransientTransportErrorCode("ECONNRESET")).toBe(true)
    expect(isTransientTransportErrorCode("ETIMEDOUT")).toBe(true)
    expect(isTransientTransportErrorCode("UND_ERR_HEADERS_TIMEOUT")).toBe(true)
    expect(isTransientTransportErrorCode("EPIPE")).toBe(true)
    const opaqueCode = Object.defineProperty(new Error("opaque transport"), "code", {
      get() { throw new Error("code is not a data property") },
    })
    expect(Message.fromError(opaqueCode, { providerID: "openai" })).toMatchObject({ name: "UnknownError" })

    const resetErr = Object.assign(new Error("socket hang up"), { code: "ECONNRESET", syscall: "read" })
    const resetMapped = Message.fromError(resetErr, { providerID: "openai" })
    expect(resetMapped.name).toBe("APIError")
    expect((resetMapped as { data: { message: string; isRetryable: boolean } }).data.message).toBe(
      "Connection reset by server",
    )
    expect((resetMapped as { data: { isRetryable: boolean } }).data.isRetryable).toBe(true)

    const timeoutErr = Object.assign(new Error("headers timeout"), { code: "UND_ERR_HEADERS_TIMEOUT" })
    const timeoutMapped = Message.fromError(timeoutErr, { providerID: "openai" })
    expect(timeoutMapped.name).toBe("APIError")
    expect((timeoutMapped as { data: { isRetryable: boolean; metadata?: Record<string, string> } }).data.isRetryable).toBe(
      true,
    )
    expect((timeoutMapped as { data: { metadata?: Record<string, string> } }).data.metadata?.code).toBe(
      "UND_ERR_HEADERS_TIMEOUT",
    )

    // Exotic non-Error thrown values (BigInt, circular, undefined) never throw inside fromError.
    const cyclic: Record<string, unknown> = { tag: "r18-cyclic", id: 9876543210987654321n }
    cyclic.self = cyclic
    const cyclicMapped = Message.fromError(cyclic, { providerID: "openai" })
    expect(cyclicMapped.name).toBe("UnknownError")
    expect((cyclicMapped as { data: { message: string } }).data.message).toContain("9876543210987654321")

    const undefMapped = Message.fromError(undefined, { providerID: "openai" })
    expect(undefMapped.name).toBe("UnknownError")
    expect(typeof (undefMapped as { data: { message: string } }).data.message).toBe("string")
  })
})
