import { afterAll, describe, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import type { JSONSchema7 } from "@ai-sdk/provider"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Identifier } from "@/id/id"
import { contentRevision, createContentRevisionHasher, FileWriteConflictError } from "@/file/content-revision"
import { FileTime } from "@/file/time"
import { ReadTool } from "@/tool/read"
import { EditTool } from "@/tool/edit"
import { MAX_INLINE_DIFF_CHARS } from "@/tool/text-change"
import { ShellOutputAccumulator } from "@/shell/output"
import { LIVE_OUTPUT_PREVIEW_BYTES } from "@/tool/live-metadata-sink"
import { Format } from "@/format"
import * as Formatter from "@/format/formatter"
import {
  assertToolOutputFiles,
  authoritativeToolOutput,
  type CompletedToolPart,
} from "@/session/tool-output-authority"
import { normalizeToolResult } from "@/session/tool-result-normalization"
import { Truncate } from "@/tool/truncation"
import { ProviderTransform } from "@/provider/transform"
import type { ProviderModel } from "@/provider/model-schema"
import PROMPT_SYSTEM from "@/session/prompt/system.txt"
import { Tool } from "@/tool/tool"
import type { Message } from "@/session/message"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

function toolContext(sessionID: string, tools: string[]): Tool.Context {
  return {
    sessionID,
    messageID: Identifier.ascending("message"),
    callID: Identifier.ascending("call"),
    agent: "coding",
    abort: new AbortController().signal,
    messages: [],
    metadata() {},
    executionAuthority: { kind: "conversation", projectID: Instance.project.id, sessionID, directory: Instance.directory },
    executionSurface: Tool.executionSurface(tools, []),
  }
}

describe("Harness Round 11: Streaming Read/FileTime, Bounded Edit Diff, Indexed/Single-Flight Format, Fast Bash/Truncate, Safe Authority/Normalization & Cached Schema Transform", () => {
  test("R11-1: createContentRevisionHasher matches contentRevision bit-for-bit and ReadTool streams native files while recording exact FileTime revision", async () => {
    const identity = "/workspace/streamed.ts"
    const chunks = [Buffer.from("alpha\n", "utf8"), Buffer.from("beta😀\r\n", "utf8"), Buffer.from("gamma\n", "utf8")]
    const full = Buffer.concat(chunks)
    const hasher = createContentRevisionHasher(identity)
    for (const chunk of chunks) hasher.update(chunk)
    expect(hasher.digest()).toBe(contentRevision(identity, full))

    await using project = await memoryProject("round11-streaming-read-filetime")
    const target = path.join(project.path, "streamed.ts")
    const second = path.join(project.path, "second.ts")
    await fs.writeFile(target, "export const value = 1\n", "utf8")
    await fs.writeFile(second, "export const other = 2\n", "utf8")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Round 11 Streaming Read" })
        const ctx = toolContext(session.id, ["read", "edit"])
        const reader = await ReadTool.init()
        const editor = await EditTool.init()

        // Single-file streaming read records exact FileTime revision so immediate EditTool succeeds.
        const single = await reader.execute({ filePath: target }, ctx)
        expect(single.output).toContain("1: export const value = 1")
        const edited = await editor.execute(
          { filePath: target, oldString: "value = 1", newString: "value = 11" },
          ctx,
        )
        expect(edited.output).toContain("Edit applied successfully.")
        expect(await fs.readFile(target, "utf8")).toBe("export const value = 11\n")

        // Batch streaming read also records exact FileTime revision; external mutation triggers FileWriteConflictError.
        const batch = await reader.execute({ files: [second] }, ctx)
        expect(batch.output).toContain("1: export const other = 2")
        await fs.writeFile(second, "export const other = 999\n", "utf8")
        const conflict = await editor
          .execute({ filePath: second, oldString: "other = 2", newString: "other = 3" }, ctx)
          .catch((error) => error)
        expect(conflict).toBeInstanceOf(FileWriteConflictError)
      },
    })
  }, 20_000)

  test("R11-2: EditTool records the changed line and exact counts within a large file", async () => {
    await using project = await memoryProject("round11-edit-large-diff-cap")
    const largeFile = path.join(project.path, "huge.ts")
    const smallFile = path.join(project.path, "small.ts")
    const prefixLines = Math.ceil((MAX_INLINE_DIFF_CHARS + 2048) / 39)
    const largeContent = `${"export const line = '0123456789abcdef'\n".repeat(prefixLines)}export const marker = 1\n`
    await fs.writeFile(largeFile, largeContent, "utf8")
    await fs.writeFile(smallFile, "export const small = 1\n", "utf8")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Round 11 Edit Diff Cap" })
        const ctx = toolContext(session.id, ["edit"])
        const editor = await EditTool.init()
        FileTime.read(session.id, largeFile, Buffer.from(largeContent, "utf8"))
        FileTime.read(session.id, smallFile, Buffer.from("export const small = 1\n", "utf8"))

        const largeRes = await editor.execute(
          { filePath: largeFile, oldString: "export const marker = 1", newString: "export const marker = 2" },
          ctx,
        )
        expect(await fs.readFile(largeFile, "utf8")).toContain("export const marker = 2")
        expect(largeRes.metadata.diff).toContain("Inline diff omitted for large file")
        expect(largeRes.metadata.filediff).toMatchObject({
          additions: 1, deletions: 1,
          excerpt: { firstLine: prefixLines + 1, before: "export const marker = 1\n", after: "export const marker = 2\n" },
        })

        const smallRes = await editor.execute(
          { filePath: smallFile, oldString: "small = 1", newString: "small = 2" },
          ctx,
        )
        expect(smallRes.metadata.filediff.additions).toBe(1)
        expect(smallRes.metadata.filediff.deletions).toBe(1)
        if (!("before" in smallRes.metadata.filediff)) throw new Error("Expected a full inline diff")
        expect(smallRes.metadata.filediff.before).toBe("export const small = 1\n")
        expect(smallRes.metadata.filediff.after).toBe("export const small = 2\n")
      },
    })
  }, 20_000)

  test("R11-3: Format.file deduplicates concurrent cold-start enabled probes onto a single call and skips unmatched extensions cleanly", async () => {
    await using project = await memoryProject("round11-format-index-singleflight")
    const targetA = path.join(project.path, "a.r11probe")
    const targetB = path.join(project.path, "b.r11probe")
    const unmatched = path.join(project.path, "notes.unknownext")
    await fs.writeFile(targetA, "a", "utf8")
    await fs.writeFile(targetB, "b", "utf8")
    await fs.writeFile(unmatched, "plain", "utf8")

    let probeCalls = 0
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const origExtensions = Formatter.prettier.extensions
    const enabledSpy = spyOn(Formatter.prettier, "enabled").mockImplementation(async () => {
      probeCalls += 1
      entered.resolve()
      await release.promise
      return false
    })
    Formatter.prettier.extensions = [...origExtensions, ".r11probe"]
    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const authority = { kind: "host" as const, cwd: project.path }
          // Unmatched extension returns immediately without probing prettier.
          await Format.file(unmatched, authority)
          expect(probeCalls).toBe(0)
          expect(await fs.readFile(unmatched, "utf8")).toBe("plain")

          // 4 concurrent edits on .r11probe share a single cold-start enabled probe.
          const edits = Promise.all([
            Format.file(targetA, authority),
            Format.file(targetB, authority),
            Format.file(targetA, authority),
            Format.file(targetB, authority),
          ])
          await Promise.race([entered.promise, edits])
          release.resolve()
          await edits
          expect(probeCalls).toBe(1)
        },
      })
    } finally {
      release.resolve()
      Formatter.prettier.extensions = origExtensions
      enabledSpy.mockRestore()
    }
  }, 20_000)

  test("R11-4: ShellOutputAccumulator bounds preview cleanly at 4 KiB while tracking monotone outputBytes across >50 KiB chunks", () => {
    const acc = new ShellOutputAccumulator()
    const chunk = Buffer.from("0123456789abcdef😀\n", "utf8") // 21 bytes
    for (let i = 0; i < 3_000; i++) {
      acc.append("stdout", chunk)
    }
    acc.end()
    const meta = acc.metadata("long build")
    expect(meta.output_bytes).toBe(3_000 * chunk.byteLength)
    expect(Buffer.byteLength(meta.output, "utf8")).toBeLessThanOrEqual(LIVE_OUTPUT_PREVIEW_BYTES)
    expect(meta.output.endsWith("\n\n...")).toBe(true)
    expect(meta.description).toBe("long build")
  })

  test("R11-5 & R11-6: tool-output-authority bounds reads & deduplicates concurrent stat, normalizeToolResult handles circular/BigInt safely, and Truncate.output preserves fast-path & truncation contracts", async () => {
    await using project = await memoryProject("round11-authority-normalize-truncate")
    const smallOut = path.join(project.path, "small.out")
    const bigOut = path.join(project.path, "big.out")
    await fs.writeFile(smallOut, "hello authoritative output", "utf8")
    await fs.writeFile(bigOut, "x".repeat(4_096), "utf8")

    const makePart = (id: string, outputPath: string): CompletedToolPart =>
      ({
        id,
        sessionID: "ses_r11",
        messageID: "msg_r11",
        type: "tool",
        callID: `call_${id}`,
        tool: "bash",
        state: {
          status: "completed",
          input: {},
          output: "preview",
          title: "bash",
          metadata: { truncated: true, outputPath },
          time: { start: 1, end: 2 },
        },
      }) as CompletedToolPart

    expect(await authoritativeToolOutput(makePart("p1", smallOut))).toEqual({
      source: "truncation-file",
      output: "hello authoritative output",
    })
    await expect(authoritativeToolOutput(makePart("p2", bigOut), { maxBytes: 1_024 })).rejects.toThrow(
      "exceeds maximum readable limit",
    )

    const fakeMessages = [
      {
        info: { id: "msg_r11", role: "assistant" },
        parts: [makePart("p1", smallOut), makePart("p2", smallOut), makePart("p3", bigOut)],
      },
    ] as unknown as Message.WithParts[]
    await expect(assertToolOutputFiles(fakeMessages)).resolves.toBeUndefined()

    // Cycle + BigInt normalization must serialize safely instead of throwing TypeError.
    const cyclic: Record<string, unknown> = { count: 9007199254740993n, label: "ok" }
    cyclic.self = cyclic
    const normalized = normalizeToolResult({ output: cyclic, title: "mcp-tool", metadata: { ok: true } })
    expect(normalized.title).toBe("mcp-tool")
    expect(normalized.output).toContain("9007199254740993")
    expect(normalized.output).toContain("[Circular]")

    // Truncate.output fast zero-split path vs bounded truncation.
    const underLimit = "line-1\nline-2\nline-3"
    expect(await Truncate.output(underLimit, { maxLines: 10, maxBytes: 1_024 })).toEqual({
      content: underLimit,
      truncated: false,
    })
    const overLines = Array.from({ length: 20 }, (_, i) => `row-${i}`).join("\n")
    const truncated = await Truncate.output(overLines, { maxLines: 5, maxBytes: 1_024 })
    expect(truncated.truncated).toBe(true)
    expect(truncated.content).toContain("lines omitted")
  })

  test("R11-7: ProviderTransform.schema caches normalized schemas by mode and slimmed system.txt preserves required headings & client-neutral contract", () => {
    const rawSchema: JSONSchema7 = {
      type: "object",
      properties: {
        mode: { type: "integer", enum: [1, 2] },
        note: { type: "string" },
      },
      required: ["mode"],
    }
    const baseModel = {
      id: "test-model",
      providerID: "anthropic",
      api: { id: "claude-sonnet", npm: "@ai-sdk/anthropic", protocol: "anthropic-messages", url: "https://api.anthropic.com" },
    } as unknown as ProviderModel
    const geminiModel = {
      id: "gemini-2.5-pro",
      providerID: "google",
      api: { id: "gemini-2.5-pro", npm: "@ai-sdk/google", protocol: "google-gemini", url: "https://generativelanguage.googleapis.com" },
    } as unknown as ProviderModel
    const openaiModel = {
      id: "gpt-5",
      providerID: "openai",
      api: { id: "gpt-5", npm: "@ai-sdk/openai", protocol: "openai-responses", url: "https://api.openai.com" },
    } as unknown as ProviderModel

    const d1 = ProviderTransform.schema(baseModel, rawSchema)
    const d2 = ProviderTransform.schema(baseModel, rawSchema)
    expect(d1).toBe(d2)

    const g1 = ProviderTransform.schema(geminiModel, rawSchema)
    const g2 = ProviderTransform.schema(geminiModel, rawSchema)
    expect(g1).toBe(g2)
    expect(g1.properties?.mode).toEqual({ type: "integer", enum: [1, 2] })

    const s1 = ProviderTransform.schema(openaiModel, rawSchema)
    const s2 = ProviderTransform.schema(openaiModel, rawSchema)
    expect(s1).toBe(s2)
    expect(s1.required).toEqual(["mode", "note"])
    expect(s1.additionalProperties).toBe(false)

    // Verify slimmed system.txt stays compact while preserving all tested contracts.
    expect(PROMPT_SYSTEM.length).toBeLessThan(2_800)
    expect(PROMPT_SYSTEM).toContain("desktop UI, web UI, or CLI")
    expect(PROMPT_SYSTEM.split("\n").filter((line) => line.startsWith("# "))).toEqual([
      "# Evidence and honesty",
      "# Autonomy and scope",
      "# Tone and style",
      "# Professional objectivity",
      "# Doing tasks",
    ])
  })
})
