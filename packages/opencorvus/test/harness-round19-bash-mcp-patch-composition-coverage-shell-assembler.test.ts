import { conversationAuthority } from "./fixture/conversation-authority"
import { describe, expect, test } from "bun:test"
import crypto from "node:crypto"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { BashLiveOutputAccumulator, bashLiveProgressMetadata } from "../src/tool/bash"
import { ApplyPatchTool } from "../src/tool/apply_patch"
import { materializeMcpToolResult } from "../src/mcp/materialize"
import { AttachmentStore } from "../src/storage/attachment-store"
import { fingerprintPromptComposition } from "../src/session/prompt-composition"
import { CompactionCoverage } from "../src/session/compaction-coverage"
import { canonicalDigestSource } from "../src/util/canonical-digest"
import { safeStringify } from "../src/util/log-safety"
import { ShellOutputAccumulator } from "../src/shell/output"
import { Token } from "../src/util/token"
import { FileTime } from "../src/file/time"

describe("Harness Round 19: Bash Surrogate/Progress, MCP Concurrent & Inline Text Materialization, ApplyPatch Zero-Reread, Streaming PromptComposition, Streaming CompactionCoverage & Chunked ShellOutputAccumulator", () => {
  test("R19-1: BashLiveOutputAccumulator reuses tracked previewBytes and bounds live preview cleanly", () => {
    const acc = new BashLiveOutputAccumulator()
    const chunk = Buffer.from("line-output-data-0123456789\n".repeat(300), "utf8")
    acc.append("stdout", chunk)
    acc.end()
    const meta = acc.metadata("build step")
    expect(meta.output_bytes).toBe(chunk.byteLength)
    expect(meta.output.endsWith("\n\n...")).toBe(true)
    expect(Buffer.byteLength(meta.output, "utf8")).toBeLessThanOrEqual(4_096)

    const short = bashLiveProgressMetadata("short preview", 10_000, "desc", 13)
    expect(short.output).toBe("short preview\n\n...")
    expect(short.output_bytes).toBe(10_000)
  })

  test("R19-2: materializeMcpToolResult writes multiple blobs concurrently in order and materializes inline base64 data URLs inside MCP text", async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "r19-mcp-materialize-"))
    try {
      await Instance.provide({
        directory: tempDir,
        fn: async () => {
          const png1 = Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aH1cAAAAASUVORK5CYII=",
            "base64",
          )
          const png2 = Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
            "base64",
          )
          const inlineUrl = `data:image/png;base64,${png1.toString("base64")}`
          const materialized = await materializeMcpToolResult({
            projectID: Instance.project.id,
            serverName: "r19-mcp",
            result: {
              content: [
                { type: "image", mimeType: "image/png", data: png1.toString("base64") },
                { type: "image", mimeType: "image/png", data: png2.toString("base64") },
                { type: "text", text: `Captured preview: ${inlineUrl} done.` },
              ],
            },
          })

          expect(materialized.attachments).toHaveLength(3)
          expect(materialized.attachments.map((a) => a.mime)).toEqual(["image/png", "image/png", "image/png"])
          expect(materialized.text).toContain(`/attachment/${Instance.project.id}/`)
          expect(materialized.text).toContain("Captured preview: /attachment/")
          expect(materialized.text).toContain(" done.")

          const storedBytes0 = await AttachmentStore.read(
            Instance.project.id,
            `${materialized.attachments[0]!.sha}.png`,
          )
          const storedBytes1 = await AttachmentStore.read(
            Instance.project.id,
            `${materialized.attachments[1]!.sha}.png`,
          )
          expect(storedBytes0).toEqual(png1)
          expect(storedBytes1).toEqual(png2)
        },
      })
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true })
    }
  })

  test("R19-3: ApplyPatchTool commits multi-file add/update cleanly without redundant reads when Format.file returns false", async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "r19-apply-patch-"))
    try {
      await Instance.provide({
        directory: tempDir,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "R19 ApplyPatch" })
          const existingFile = path.join(tempDir, "existing.plainext")
          await fs.writeFile(existingFile, "before\n", "utf8")
          FileTime.read(session.id, existingFile, Buffer.from("before\n", "utf8"))

          const patchText = [
            "*** Begin Patch",
            "*** Update File: existing.plainext",
            "@@",
            "-before",
            "+after",
            "*** Add File: added.plainext",
            "+created-line",
            "*** End Patch",
          ].join("\n")

          const tool = await ApplyPatchTool.init()
          const result = await tool.execute(
            { patchText },
            {
              sessionID: session.id,
              messageID: "msg_r19_patch",
              agent: "coding",
              abort: new AbortController().signal,
              callID: "call_r19_patch",
              extra: {},
              messages: [],
              metadata: () => {},
              executionAuthority: await conversationAuthority(session.id),
            } as never,
          )
          expect(result.output).toContain("Success")
          expect(await fs.readFile(existingFile, "utf8")).toBe("after\n")
          expect(await fs.readFile(path.join(tempDir, "added.plainext"), "utf8")).toBe("created-line\n")
          FileTime.clearSession(session.id)
        },
      })
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true })
    }
  })

  test("R19-4 & R19-5: Streaming PromptComposition matches safeStringify SHA-256 bit-for-bit, and CompactionCoverage matches legacy canonicalDigestSource bit-for-bit", () => {
    const sharedObj = { nested: "ok", count: 42n }
    const complexMsg: Record<string, unknown> = {
      role: "user",
      content: [
        { type: "text", text: "Hello 世界", extra: undefined },
        sharedObj,
        sharedObj,
        { fn: function probe() {}, date: new Date("2026-12-14T00:00:00.000Z") },
      ],
    }
    complexMsg.loop = complexMsg

    const toolPayloads = [
      { name: "read", text: '{"type":"object","title":"读取"}' },
      { name: "edit", text: '{"type":"object","title":"编辑"}' },
    ]
    const fp = fingerprintPromptComposition({
      system: ["sys-header"],
      messages: [complexMsg],
      toolPayloads,
    })

    const expectedToolText = toolPayloads.map((item) => `${item.name}\n${item.text}`).join("\n")
    const expectedToolSha = crypto.createHash("sha256").update(expectedToolText).digest("hex").slice(0, 16)
    const expectedMsgSha = crypto.createHash("sha256").update(safeStringify(complexMsg)).digest("hex").slice(0, 16)

    expect(fp.blocks[0]!.chars).toBe(expectedToolText.length)
    expect(fp.blocks[0]!.tokensEst).toBe(Token.estimate(expectedToolText))
    expect(fp.blocks[0]!.sha256).toBe(expectedToolSha)
    expect(fp.blocks[2]!.sha256).toBe(expectedMsgSha)

    // CompactionCoverage streaming canonicalWireSha256 matches legacy double-copy canonicalDigestSource bit-for-bit.
    const part = {
      id: "prt_1",
      sessionID: "ses_1",
      messageID: "msg_1",
      type: "text" as const,
      text: "verified answer",
      metadata: { keep: true, dropMe: undefined },
    }
    const { id: _id, sessionID: _s, messageID: _m, ...payload } = part
    const legacyDigest = canonicalDigestSource(
      "compaction-covered-part-v1",
      JSON.parse(JSON.stringify({ role: "assistant", author: "agent", part: payload })),
    ).sha256
    expect(CompactionCoverage.digest({ role: "assistant", author: "agent" }, part as never)).toBe(legacyDigest)
  })

  test("R19-6: Chunked ShellOutputAccumulator preserves exact droppedBytes, surrogate safety, and result across high-volume streaming", () => {
    const cap = 2_048
    const acc = new ShellOutputAccumulator(cap)
    const unit = "0123456789abcdef🙂\n"
    let expectedRaw = ""
    for (let i = 0; i < 600; i += 1) {
      const chunk = `[${String(i).padStart(4, "0")}] ${unit}`
      expectedRaw += chunk
      acc.append("stdout", Buffer.from(chunk, "utf8"))
    }
    acc.end()

    const parsed = JSON.parse(acc.result) as { stdout: string; stderr: string }
    const firstNewline = parsed.stdout.indexOf("\n")
    const retained = parsed.stdout.slice(firstNewline + 1)
    expect(retained.length).toBeLessThanOrEqual(cap)
    expect(expectedRaw.endsWith(retained)).toBe(true)
    const expectedDropped = expectedRaw.slice(0, expectedRaw.length - retained.length)
    expect(acc.droppedBytes).toBe(Buffer.byteLength(expectedDropped, "utf8"))
    expect(parsed.stdout).toContain(`[... ${acc.droppedBytes} bytes truncated from earlier stdout ...]`)
  })
})
