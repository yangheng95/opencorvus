import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import http from "node:http"
import type { AddressInfo } from "node:net"
import path from "node:path"
import { asSchema, tool as aiTool } from "ai"
import z from "zod"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import {
  buildFollowUpToolStepMessages,
  createToolExecutionBatchMonitor,
  executeCollectedToolCalls,
  startSpeculativeToolExecution,
} from "@/runtime/tool-pipeline"
import { Session } from "@/session"
import { LLM } from "@/session/llm"
import {
  consumePersistedUserMessageReceipt,
  materializeUserMessage,
  persistMaterializedUserMessage,
  prepareUserMessage,
} from "@/session/prompt/parts"
import { RequestBudget } from "@/session/request-budget"
import { Skill } from "@/skill/skill"
import { AttachmentStore } from "@/storage/attachment-store"
import { CapabilitySearchTool } from "@/tool/capability-search"
import { ExternalCodeSearchTool } from "@/tool/codesearch"
import { exaMcpCall, EXA_MCP_TOOLS } from "@/tool/exa-mcp"
import { SkillTool } from "@/tool/skill"
import { Tool } from "@/tool/tool"
import { WebSearchTool } from "@/tool/websearch"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Harness Round 8: LLM Proxy, Exa Sandbox/Abort, Bounded Attachments, Skill Escaping/Redaction, Pipeline Pairing & Static Search Schemas", () => {
  test("R8-1: LLM.stream Proxy supports AI SDK getters (.text/.usage/.finishReason) and aborts stalled fullStream immediately", async () => {
    const server = http.createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(Buffer.from(c))
      const raw = Buffer.concat(chunks).toString("utf8")
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      })
      if (raw.includes("STALL_FULLSTREAM")) {
        // Send headers and keep socket parked so abortableIterable on fullStream must wake immediately.
        res.write(": keepalive\n\n")
        return
      }
      res.write(
        `data: ${JSON.stringify({
          id: "cmpl_r8_getters",
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta: { role: "assistant", content: "R8_PROXY_GETTER_OK" }, finish_reason: null }],
        })}\n\n`,
      )
      res.write(
        `data: ${JSON.stringify({
          id: "cmpl_r8_getters",
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 21, completion_tokens: 7, total_tokens: 28 },
        })}\n\n`,
      )
      res.write("data: [DONE]\n\n")
      res.end()
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const port = (server.address() as AddressInfo).port

    try {
      await using project = await memoryProject("r8-llm-proxy")
      await fs.mkdir(path.join(project.path, ".opencorvus"), { recursive: true })
      await fs.writeFile(
        path.join(project.path, ".opencorvus", "opencorvus.jsonc"),
        JSON.stringify({
          provider: {
            "r8-local": {
              name: "R8 Local",
              npm: "@ai-sdk/openai-compatible",
              api: `http://127.0.0.1:${port}/v1`,
              options: { apiKey: "test-key", baseURL: `http://127.0.0.1:${port}/v1` },
              models: {
                fast: {
                  id: "fast",
                  name: "Fast",
                  attachment: false,
                  reasoning: false,
                  temperature: true,
                  tool_call: true,
                  limit: { context: 128_000, output: 4_096 },
                },
              },
            },
          },
        }),
        "utf8",
      )

      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const { Provider } = await import("@/provider/provider")
          const model = await Provider.getModel("r8-local", "fast")
          const session = await Session.create({ kind: "assistant", title: "R8 proxy check" })
          const agent = { name: "coding", options: {}, permission: [] } as unknown as LLM.StreamInput["agent"]

          // 1. Proxied AI SDK getters (.text, .finishReason, .usage) resolve cleanly on target.
          const stream = await LLM.stream({
            requestID: Identifier.ascending("message"),
            sessionID: session.id,
            model,
            agentID: "coding",
            agent,
            system: ["Be brief."],
            systemPrecomposed: true,
            toolsPreResolved: true,
            abort: new AbortController().signal,
            messages: [{ role: "user", content: "Return getter token" }],
            tools: {},
          })
          const [text, finishReason, usage] = await Promise.all([stream.text, stream.finishReason, stream.usage])
          expect(text).toBe("R8_PROXY_GETTER_OK")
          expect(finishReason).toBe("stop")
          expect(usage.totalTokens).toBe(28)

          // 2. Stalled fullStream aborts promptly when caller signal aborts.
          const abortController = new AbortController()
          const stalled = await LLM.stream({
            requestID: Identifier.ascending("message"),
            sessionID: session.id,
            model,
            agentID: "coding",
            agent,
            system: ["Be brief."],
            systemPrecomposed: true,
            toolsPreResolved: true,
            abort: abortController.signal,
            messages: [{ role: "user", content: "STALL_FULLSTREAM" }],
            tools: {},
          })
          const abortReason = new DOMException("Caller cancelled fullStream", "AbortError")
          setTimeout(() => abortController.abort(abortReason), 80)
          const startedAt = Date.now()
          await expect(
            (async () => {
              for await (const _part of stalled.fullStream) {
                // drain until abort
              }
            })(),
          ).rejects.toThrow(/Caller cancelled fullStream/i)
          expect(Date.now() - startedAt).toBeLessThan(3_000)
        },
      })
    } finally {
      server.closeAllConnections?.()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  test("R8-2: exaMcpCall enforces Sandbox egress policy and preserves caller AbortError instead of mislabeling as timeout", async () => {
    await using project = await memoryProject("r8-exa-sandbox-abort")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const authority = {
          kind: "conversation" as const,
          sessionID: "ses_r8_exa",
          projectID: Instance.project.id,
          directory: project.path,
        }

        // 1. Sandbox allow_network: false blocks Exa MCP through Sandbox.fetchWithRedirectGuard.
        await Config.updateProjectPatch({
          sandbox: { mode: "workspace-write", allow_network: false },
        })
        await expect(
          exaMcpCall({
            name: EXA_MCP_TOOLS.webSearch,
            arguments: { query: "test", numResults: 3 },
            timeoutMs: 5_000,
            label: "Web search",
            executionAuthority: authority,
          }),
        ).rejects.toThrow(/Sandbox network policy/i)

        // 2. Caller-aborted signal rethrows caller cancellation instead of rewriting as timeout.
        await Config.updateProjectPatch({
          sandbox: { mode: "workspace-write", allow_network: true },
        })
        const callerAbort = new AbortController()
        callerAbort.abort(new DOMException("Operator cancelled search", "AbortError"))
        await expect(
          exaMcpCall({
            name: EXA_MCP_TOOLS.webSearch,
            arguments: { query: "test", numResults: 3 },
            timeoutMs: 30_000,
            signal: callerAbort.signal,
            label: "Web search",
            executionAuthority: authority,
          }),
        ).rejects.toThrow(/Operator cancelled search/i)
      },
    })
  })

  test("R8-3: AttachmentStore.readBoundedLocalFile enforces size guard and materializeUserMessage preserves fingerprint integrity", async () => {
    await using project = await memoryProject("r8-bounded-attachment")
    const smallPath = path.join(project.path, "small.bin")
    const overPath = path.join(project.path, "over.bin")
    await fs.writeFile(smallPath, Buffer.from("hello-binary"))
    await fs.writeFile(overPath, Buffer.alloc(2_048, 0x42))

    const smallBytes = await AttachmentStore.readBoundedLocalFile(smallPath, 1_024)
    expect(smallBytes.toString("utf8")).toBe("hello-binary")
    await expect(AttachmentStore.readBoundedLocalFile(overPath, 1_024)).rejects.toThrow(/exceeds 1024 byte limit/i)

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "R8 prompt integrity" })
        const promptInput = {
          sessionID: session.id,
          author: "user" as const,
          agent: "coding",
          model: { providerID: "openai", modelID: "gpt-5.4" },
          parts: [{ type: "text" as const, text: "Check integrity" }],
        }
        const prepared = await prepareUserMessage(promptInput)
        const materialized = await materializeUserMessage(promptInput, { prepared })
        const receipt = await persistMaterializedUserMessage(materialized)
        const persisted = consumePersistedUserMessageReceipt(promptInput, receipt)
        expect(persisted.info.sessionID).toBe(session.id)

        // Mutated input after prepare is still rejected cleanly.
        const prepared2 = await prepareUserMessage(promptInput)
        await expect(
          materializeUserMessage(
            { ...promptInput, parts: [{ type: "text" as const, text: "Tampered input" }] },
            { prepared: prepared2 },
          ),
        ).rejects.toThrow(/input changed/i)
      },
    })
  })

  test("R8-4: SkillTool escapes XML in search results, redacts inline base64 in SKILL.md, and keeps compact schema", async () => {
    await using project = await memoryProject("r8-skill-escape-redact")
    const fakePng = "data:image/png;base64," + "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ".repeat(4)
    const skillInfo = Skill.Info.parse({
      name: `alpha&<beta>"'`,
      description: `Handles <xml> & "quotes" safely`,
      aliases: ["alias<1>&2"],
      content: `# Title <1> & 2\nEmbedded image ${fakePng} redacted here.`,
      location: "virtual://skills/alpha&beta",
    })

    const loader = await SkillTool.init({
      skillSurface: {
        family: "production",
        tool_id: "skill",
        agent: "coding",
        base_role: "coding",
        scope: "project",
        tool_available: true,
        unmounted_pool_count: 0,
        skills: [{ ...skillInfo, enabled: true, skill: skillInfo }],
      },
    })
    const schemaChars = loader.description.length + JSON.stringify(asSchema(loader.parameters).jsonSchema).length
    expect(schemaChars).toBeLessThan(1_150)

    const ctx: Tool.Context = {
      sessionID: "ses_r8_skill",
      messageID: "msg_r8_skill",
      agent: "coding",
      abort: new AbortController().signal,
      messages: [],
      metadata() {},
      executionSurface: Tool.executionSurface(["skill"], []),
    }

    const searchResult = await loader.execute({ query: `<xml> & "quotes"` }, ctx)
    expect(searchResult.output).toContain("<query>&lt;xml&gt; &amp; &quot;quotes&quot;</query>")
    expect(searchResult.output).toContain("<name>alpha&amp;&lt;beta&gt;&quot;&apos;</name>")
    expect(searchResult.output).toContain("<description>Handles &lt;xml&gt; &amp; &quot;quotes&quot; safely</description>")
    expect(searchResult.output).toContain("<aliases>alias&lt;1&gt;&amp;2</aliases>")

    const loaded = await loader.execute({ name: skillInfo.name }, ctx)
    expect(loaded.output).toContain(`<skill_content name="alpha&amp;&lt;beta&gt;&quot;&apos;">`)
    expect(loaded.output).toContain("inline_binary_omitted(kind=data_url")
  })

  test("R8-5: executeCollectedToolCalls pairs unmounted tools with error outcomes and awaits aborted speculative settlement", async () => {
    const controller = new AbortController()
    const monitor = createToolExecutionBatchMonitor({ idleMs: 5_000, signal: controller.signal })
    try {
      const errorsRecorded: string[] = []
      let speculativeSettledBeforeReturn = false

      const slowSpecTool = aiTool({
        inputSchema: z.object({ id: z.string() }),
        execute: async (_args, options) => {
          await new Promise<void>((resolve) => {
            options.abortSignal?.addEventListener(
              "abort",
              () => {
                setTimeout(() => {
                  speculativeSettledBeforeReturn = true
                  resolve()
                }, 20)
              },
              { once: true },
            )
          })
          return "aborted"
        },
      })
      const okTool = aiTool({
        inputSchema: z.object({ id: z.string() }),
        execute: async ({ id }) => `ok:${id}`,
      })

      const spec = startSpeculativeToolExecution({
        call: { toolCallId: "call_missing", toolName: "unmounted_tool", input: { id: "x" } },
        execute: slowSpecTool.execute!,
        messages: [],
        externalAbort: controller.signal,
      })
      const speculativeExecutions = new Map([["call_missing", spec]])
      const calls = [
        { toolCallId: "call_missing", toolName: "unmounted_tool", input: { id: "x" } },
        { toolCallId: "call_ok", toolName: "ok_tool", input: { id: "y" } },
      ]
      const tools = { ok_tool: okTool }

      const result = await executeCollectedToolCalls({
        calls,
        tools,
        messages: [],
        monitor,
        externalAbort: controller.signal,
        speculativeExecutions,
        onCompleted() {},
        onError(call, error) {
          errorsRecorded.push(`${call.toolCallId}:${error instanceof Error ? error.message : String(error)}`)
        },
      })

      expect(result.outcomes).toHaveLength(2)
      expect(result.outcomes[0]).toMatchObject({
        status: "error",
        toolCallId: "call_missing",
        toolName: "unmounted_tool",
      })
      expect(result.outcomes[1]).toMatchObject({
        status: "completed",
        toolCallId: "call_ok",
        output: "ok:y",
      })
      expect(errorsRecorded[0]).toContain(`Tool "unmounted_tool" is not available`)

      // Verify 1:1 tool_call <-> tool_result pairing in follow-up messages.
      const followUp = await buildFollowUpToolStepMessages({
        calls,
        outcomes: result.outcomes,
        tools,
      })
      const toolMessage = followUp[1] as { role: string; content: Array<{ toolCallId: string; output: { type: string } }> }
      expect(toolMessage.content.map((item) => item.toolCallId)).toEqual(["call_missing", "call_ok"])
      expect(toolMessage.content[0]!.output.type).toBe("error-text")

      // Verify leftover speculative execution in finally settles before executeCollectedToolCalls resolves.
      speculativeSettledBeforeReturn = false
      const spec2 = startSpeculativeToolExecution({
        call: { toolCallId: "call_leftover", toolName: "slow_spec", input: { id: "z" } },
        execute: slowSpecTool.execute!,
        messages: [],
        externalAbort: controller.signal,
      })
      const leftoverMap = new Map([["call_leftover", spec2]])
      await executeCollectedToolCalls({
        calls: [{ toolCallId: "call_fatal", toolName: "ok_tool", input: { id: "f" } }],
        tools,
        messages: [],
        monitor,
        externalAbort: controller.signal,
        speculativeExecutions: leftoverMap,
        beforeExecute: () => ({ fatal: true, error: new Error("stop batch") }),
        onCompleted() {},
        onError() {},
      })
      expect(speculativeSettledBeforeReturn).toBe(true)
    } finally {
      monitor.dispose()
    }
  })

  test("R8-6 & R8-7: RequestBudget.estimateSystemPayload matches single-source estimate and search tool schemas are static and compact", async () => {
    const blocks = ["You are a coding assistant.", "中文规则上下文与代码校验。"]
    const sys = RequestBudget.estimateSystemPayload(blocks)
    const full = RequestBudget.estimate({ system: blocks, messages: [] })
    expect(sys.tokensEst).toBe(full.systemTokensEst)
    expect(sys.chars).toBe(blocks[0]!.length + blocks[1]!.length)

    const [websearch, codesearch, capSearch] = await Promise.all([
      WebSearchTool.init(),
      ExternalCodeSearchTool.init(),
      CapabilitySearchTool.init(),
    ])
    const descProp = Object.getOwnPropertyDescriptor(websearch, "description")
    expect(descProp?.get).toBeUndefined()
    expect(typeof websearch.description).toBe("string")
    expect(websearch.description).toContain("session calendar")
    expect(websearch.description.length).toBeLessThan(400)
    expect(codesearch.description.length + JSON.stringify(asSchema(codesearch.parameters).jsonSchema).length).toBeLessThan(650)
    expect(capSearch.description.length).toBeLessThan(260)
  })
})
