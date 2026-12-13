import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { asSchema, type ModelMessage, type Tool as AITool } from "ai"
import fs from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { FileTime } from "@/file/time"
import { Format } from "@/format"
import { Identifier } from "@/id/id"
import { LspManager } from "@/lsp/manager"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionContextDiagnostics } from "@/session/context-diagnostics"
import type { Message } from "@/session/message"
import { toolPayloadTexts } from "@/session/prompt-composition"
import { RequestBudget } from "@/session/request-budget"
import { SystemPrompt } from "@/session/system"
import { ToolContextPruning } from "@/session/tool-context-pruning"
import { CodeIntelTool } from "@/tool/code-intel"
import { EditTool } from "@/tool/edit"
import { MAX_PTC_LOG_CHARS, RunScriptTool } from "@/tool/run-script"
import { Tool } from "@/tool/tool"
import { Truncate } from "@/tool/truncation"
import { Token } from "@/util/token"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

function toolContext(sessionID: string, tools: string[]): Tool.Context {
  return {
    sessionID,
    messageID: Identifier.ascending("message"),
    callID: Identifier.ascending("call"),
    agent: "coding",
    abort: new AbortController().signal,
    messages: [],
    metadata() {},
    executionAuthority: { kind: "conversation", projectID: Instance.project.id, sessionID },
    executionSurface: Tool.executionSurface(tools, []),
  }
}

afterEach(async () => {
  await LspManager.disposeAll().catch(() => undefined)
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Harness Round 6: RunScript Bounded/Abort, Edit Rollback, LSP Single-Flight, Truncate O(K), Zero-Clone Budget, Diagnostics, System LRU", () => {
  test("R6-1: RunScriptTool bounds/redacts stdout logs, cancels slow in-flight host RPCs on timeout, and keeps schemas compact", async () => {
    await using project = await memoryProject("round6-runscript-bounds-abort")
    const slowServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        return new Promise<Response>((resolve) => {
          const timer = setTimeout(() => resolve(new Response("too-late", { status: 200 })), 20_000)
          req.signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer)
              resolve(new Response("aborted", { status: 499 }))
            },
            { once: true },
          )
        })
      },
    })

    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "Round 6 RunScript" })
          const runScript = await RunScriptTool.init()
          const codeIntel = await CodeIntelTool.init()
          expect(JSON.stringify(asSchema(runScript.parameters).jsonSchema).length).toBeLessThan(700)
          expect(JSON.stringify(asSchema(codeIntel.parameters).jsonSchema).length).toBeLessThan(820)

          // 1. Bounded stdout + inline base64 redaction.
          const flood = await runScript.execute(
            {
              code: `
                console.log("IMG data:image/png;base64," + "A".repeat(400));
                const chunk = "L".repeat(4000);
                for (let i = 0; i < 90; i++) console.log(chunk);
                return "done";
              `,
            },
            toolContext(session.id, ["run_script"]),
          )
          expect(flood.output).toContain("inline_binary_omitted(kind=data_url")
          expect(flood.output).toContain("chars truncated from PTC stdout output")
          expect(flood.output.length).toBeLessThan(MAX_PTC_LOG_CHARS + 1_024)

          // 2. Script timeout aborts slow in-flight webfetch RPC promptly rather than stalling 20s.
          const startedAt = Date.now()
          const timedOut = await runScript
            .execute(
              {
                code: `return await tools.webfetch({ url: ${JSON.stringify(`http://127.0.0.1:${slowServer.port}/slow`)}, format: "text" });`,
                timeout_ms: 800,
              },
              toolContext(session.id, ["run_script", "webfetch"]),
            )
            .catch((err) => err)
          const elapsedMs = Date.now() - startedAt
          expect(timedOut).toBeInstanceOf(Error)
          expect((timedOut as Error).message).toContain("PTC run_script timed out after 800ms")
          expect(elapsedMs).toBeLessThan(5_000)
        },
      })
    } finally {
      slowServer.stop(true)
    }
  }, 20_000)

  test("R6-2: EditTool rolls back both updated and newly created files when Format.file fails", async () => {
    await using project = await memoryProject("round6-edit-rollback")
    const existingPath = path.join(project.path, "existing.ts")
    const createdPath = path.join(project.path, "created.ts")
    await fs.writeFile(existingPath, "export const x = 1\n", "utf8")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Round 6 Edit Rollback" })
        const ctx = toolContext(session.id, ["edit"])
        FileTime.read(session.id, existingPath, await fs.readFile(existingPath))
        const edit = await EditTool.init()

        const formatSpy = spyOn(Format, "file").mockRejectedValue(new Error("edit-formatter-boom"))
        try {
          await expect(
            edit.execute({ filePath: existingPath, oldString: "export const x = 1", newString: "export const x = 2" }, ctx),
          ).rejects.toThrow("edit-formatter-boom")
          await expect(
            edit.execute({ filePath: createdPath, oldString: "", newString: "export const y = 1\n" }, ctx),
          ).rejects.toThrow("edit-formatter-boom")
        } finally {
          formatSpy.mockRestore()
        }

        expect(await fs.readFile(existingPath, "utf8")).toBe("export const x = 1\n")
        expect(await fs.stat(createdPath).catch((err: NodeJS.ErrnoException) => err.code)).toBe("ENOENT")
      },
    })
  }, 20_000)

  test("R6-3: LspManager deduplicates concurrent cold starts and normalizes workspace keys across drive-case aliases", async () => {
    await using project = await memoryProject("round6-lsp-singleflight")
    const startCountFile = path.join(project.path, "lsp-starts.log")
    const mockServerScript = path.join(project.path, "mock-lsp.ts")
    await fs.writeFile(
      mockServerScript,
      `
        import fs from "node:fs";
        fs.appendFileSync(${JSON.stringify(startCountFile)}, "start\\n");
        let buf = Buffer.alloc(0);
        process.stdin.on("data", (chunk) => {
          buf = Buffer.concat([buf, chunk]);
          while (true) {
            const sep = buf.indexOf("\\r\\n\\r\\n");
            if (sep === -1) break;
            const header = buf.subarray(0, sep).toString("ascii");
            const m = /Content-Length:\\s*(\\d+)/i.exec(header);
            if (!m) break;
            const len = Number(m[1]);
            const bodyStart = sep + 4;
            if (buf.length < bodyStart + len) break;
            const msg = JSON.parse(buf.subarray(bodyStart, bodyStart + len).toString("utf8"));
            buf = buf.subarray(bodyStart + len);
            if (msg.method === "initialize") {
              setTimeout(() => {
                const payload = JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { capabilities: {} } });
                process.stdout.write("Content-Length: " + Buffer.byteLength(payload, "utf8") + "\\r\\n\\r\\n" + payload);
              }, 120);
            } else if (msg.method === "shutdown") {
              const payload = JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: null });
              process.stdout.write("Content-Length: " + Buffer.byteLength(payload, "utf8") + "\\r\\n\\r\\n" + payload);
            } else if (msg.method === "exit") {
              process.exit(0);
            }
          }
        });
      `,
      "utf8",
    )

    const lspConfig = {
      enabled: true,
      servers: {
        mockts: {
          command: [process.execPath, mockServerScript],
          extensions: [".ts"],
        },
      },
    }
    const sampleFile = path.join(project.path, "a.ts")
    await fs.writeFile(sampleFile, "export const a = 1\n", "utf8")

    const altWorkspaceRoot =
      process.platform === "win32" && /^[A-Z]:/.test(project.path)
        ? project.path[0]!.toLowerCase() + project.path.slice(1)
        : project.path

    const [c1, c2, c3] = await Promise.all([
      LspManager.getOrStartClient({ workspaceRoot: project.path, filePath: sampleFile, config: lspConfig }),
      LspManager.getOrStartClient({ workspaceRoot: altWorkspaceRoot, filePath: sampleFile, config: lspConfig }),
      LspManager.getOrStartClient({ workspaceRoot: project.path, filePath: sampleFile, config: lspConfig }),
    ])

    expect(c1).toBeDefined()
    expect(c2).toBe(c1)
    expect(c3).toBe(c1)
    const starts = (await fs.readFile(startCountFile, "utf8")).trim().split("\n")
    expect(starts).toHaveLength(1)

    await LspManager.disposeWorkspace(altWorkspaceRoot)
    expect(c1!.isClosed).toBe(true)
  }, 20_000)

  test("R6-4: Truncate.output tail and head-tail modes retain exact chronological line order in linear time", async () => {
    await using project = await memoryProject("round6-truncate-linear-tail")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Round 6 Truncate" })
        const lines = Array.from({ length: 3_000 }, (_, i) => `line-${String(i + 1).padStart(4, "0")}`)
        const text = lines.join("\n")
        const surface = Tool.executionSurface(["read"], [])
        const authority = { kind: "conversation" as const, projectID: Instance.project.id, sessionID: session.id }

        const tail = await Truncate.output(
          text,
          { maxLines: 500, maxBytes: 100_000, direction: "tail", sessionID: session.id, executionAuthority: authority },
          surface,
        )
        expect(tail.truncated).toBe(true)
        const keptLines = tail.content.split("\n").filter((l) => l.startsWith("line-"))
        expect(keptLines).toHaveLength(500)
        expect(keptLines[0]).toBe("line-2501")
        expect(keptLines.at(-1)).toBe("line-3000")

        const both = await Truncate.output(
          text,
          { maxLines: 20, maxBytes: 100_000, direction: "both", sessionID: session.id, executionAuthority: authority },
          surface,
        )
        expect(both.truncated).toBe(true)
        expect(both.content).toContain("line-0001\nline-0002")
        expect(both.content).toContain("line-2999\nline-3000")
      },
    })
  })

  test("R6-5: RequestBudget single-pass estimator matches exact JSON char/token counts and shares WeakMap cache with PromptComposition", () => {
    const complexMessages = [
      {
        role: "user",
        content: [
          { type: "text", text: '季度财务报表 🚀😀 "quoted" \\slash\n\t\x01 \uD800' },
          { type: "file", mediaType: "image/png", data: `data:image/png;base64,${"B".repeat(5_000)}` },
        ],
      },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "c1",
            toolName: "read",
            input: { n: 42, ok: true, empty: null, skipped: undefined, arr: [1, undefined, "中😀", false] },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "c1",
            toolName: "read",
            output: {
              type: "content",
              value: [
                { type: "text", text: "inline data:application/pdf;base64,JVBERi0xLjQ=" },
                { type: "file-data", data: "RAW_FILE_BYTES_1234567890", mediaType: "application/octet-stream" },
              ],
            },
          },
        ],
      },
    ] as unknown as ModelMessage[]

    // Reference ground-truth JSON string for exact parity verification.
    const expectedSanitized = [
      {
        role: "user",
        content: [
          { type: "text", text: '季度财务报表 🚀😀 "quoted" \\slash\n\t\x01 \uD800' },
          { type: "file", mediaType: "image/png", data: "[image bytes omitted from text-token estimate]" },
        ],
      },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "c1",
            toolName: "read",
            input: { n: 42, ok: true, empty: null, arr: [1, undefined, "中😀", false] },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "c1",
            toolName: "read",
            output: {
              type: "content",
              value: [
                { type: "text", text: "inline data:application/pdf;base64,JVBERi0xLjQ=" },
                { type: "file-data", data: "[file bytes omitted from text-token estimate]", mediaType: "application/octet-stream" },
              ],
            },
          },
        ],
      },
    ]
    const referenceJson = JSON.stringify(expectedSanitized)

    const actual = RequestBudget.estimateModelMessagePayload(complexMessages)
    expect(actual.messagePayloadChars).toBe(referenceJson.length)
    expect(actual.messagePayloadTokensEst).toBe(Token.estimate(referenceJson))
    expect(actual.mediaCounts).toEqual({ image: 1, pdf: 0, file: 1, audio: 0, video: 0 })

    // Shared WeakMap cache between RequestBudget and PromptComposition.
    const schema = z.object({ query: z.string() })
    const toolObj: AITool = {
      description: "Sample tool",
      inputSchema: schema as never,
    }
    const tools = { sample_tool: toolObj }
    const firstBudget = RequestBudget.estimateToolPayload(tools)
    const texts = toolPayloadTexts(tools)
    expect(texts).toEqual([{ name: "sample_tool", text: RequestBudget.cachedToolPayload("sample_tool", toolObj).payloadText }])
    expect(firstBudget.chars).toBe("sample_tool".length + texts[0]!.text.length)
  })

  test("R6-6: SessionContextDiagnostics resets cache stall baseline across compaction summaries and accounts for latched micro-compaction receipts", () => {
    const policy = { threshold_chars: 4_000, head_chars: 1_200, tail_chars: 800 }
    const charsBefore = 10_000
    const charsAfter = ToolContextPruning.projectedChars(policy, charsBefore, ToolContextPruning.CURRENT_VERSION)
    const receipt = ToolContextPruning.Receipt.parse({
      version: ToolContextPruning.CURRENT_VERSION,
      actor: "orchestrator",
      policy,
      providerID: "openai",
      modelID: "gpt-5.4",
      charsBefore,
      charsAfter,
      timeCreated: 100,
      sourceMessageID: "msg_a1",
      promptGeneration: "prt_gen",
    })

    const baseAssistant = {
      sessionID: "ses_r6_diag",
      role: "assistant" as const,
      author: "coding" as const,
      parentID: "msg_u1",
      agent: "coding",
      providerID: "openai",
      modelID: "gpt-5.4",
      path: { cwd: "/repo", root: "/repo" },
      cost: 0,
      finish: "stop",
    }

    const messages: Message.WithParts[] = [
      {
        info: {
          ...baseAssistant,
          id: "msg_a1",
          time: { created: 1, completed: 2 },
          tokens: { total: 9_000, input: 1_000, output: 100, reasoning: 0, cache: { read: 8_000, write: 0 } },
        },
        parts: [
          {
            id: "prt_tool_1",
            sessionID: "ses_r6_diag",
            messageID: "msg_a1",
            type: "tool",
            callID: "call_1",
            tool: "bash",
            contextPruning: receipt,
            state: {
              status: "completed",
              input: { command: "echo big" },
              output: "x".repeat(charsBefore),
              title: "Big bash",
              metadata: {},
              time: { start: 1, end: 2 },
            },
          },
        ],
      },
      {
        info: {
          ...baseAssistant,
          id: "msg_summary",
          summary: true,
          time: { created: 3, completed: 4 },
          tokens: { total: 500, input: 500, output: 200, reasoning: 0, cache: { read: 0, write: 0 } },
        },
        parts: [],
      },
      {
        info: {
          ...baseAssistant,
          id: "msg_post_compact",
          time: { created: 5, completed: 6 },
          tokens: { total: 2_500, input: 2_500, output: 100, reasoning: 0, cache: { read: 0, write: 0 } },
        },
        parts: [],
      },
    ]

    const report = SessionContextDiagnostics.analyzeMessages("ses_r6_diag", messages)
    expect(report.compactionCount).toBe(1)
    expect(report.cacheHealth.stalledCacheSteps).toBe(0)
    expect(report.payloadChars.toolOutputChars).toBe(charsAfter)
    expect(report.topToolsByOutputChars[0]?.outputChars).toBe(charsAfter)
  })

  test("R6-8: SystemPrompt.sessionCalendar uses true LRU so active sessions survive >256 ephemeral sibling sessions", async () => {
    await using project = await memoryProject("round6-system-lru")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const day1 = new Date("2026-12-01T10:00:00Z")
        const day2 = new Date("2026-12-14T10:00:00Z")
        const anchorSnapshot = SystemPrompt.sessionCalendar("ses_long_lived_anchor", day1)

        // Create 200 ephemeral sessions, refresh anchor (LRU touch), then create 200 more (> 256 total).
        for (let i = 0; i < 200; i += 1) {
          SystemPrompt.sessionCalendar(`ses_ephemeral_a_${i}`, day2)
        }
        expect(SystemPrompt.sessionCalendar("ses_long_lived_anchor", day2)).toBe(anchorSnapshot)

        for (let i = 0; i < 200; i += 1) {
          SystemPrompt.sessionCalendar(`ses_ephemeral_b_${i}`, day2)
        }
        expect(SystemPrompt.sessionCalendar("ses_long_lived_anchor", day2)).toBe(anchorSnapshot)
      },
    })
  })
})
