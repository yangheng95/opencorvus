import { afterEach, describe, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Bus } from "../../src/bus"
import { Config } from "../../src/config/config"
import { Instance } from "../../src/project/instance"
import { Provider } from "../../src/provider/provider"
import type { Provider as ProviderType } from "../../src/provider/provider"
import { Message, Session } from "../../src/session"
import { LLM } from "../../src/session/llm"
import { SessionLoop } from "../../src/session/loop"
import { MessageStore } from "../../src/session/message-store"
import { SessionPrompt } from "../../src/session/prompt"
import { CAPABILITY_REVEAL_RECEIPT_METADATA_KEY } from "../../src/capability/reveal-receipt"
import { HostSessionMcpRuntime } from "../../src/mcp/host-session-runtime"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { mockPreparedStream } from "../fixture/mock-prepared-stream"

function createModel(): ProviderType.Model {
  return {
    id: "live-surface-test-model",
    providerID: "live-surface-provider",
    name: "Live surface test model",
    limit: { context: 1_000_000, input: 900_000, output: 4_096 },
    cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
    capabilities: {
      toolcall: true,
      attachment: false,
      reasoning: false,
      temperature: true,
      interleaved: false,
      input: { text: true, image: false, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
    },
    api: { id: "live-surface-test-model", url: "https://live-surface.test.invalid", npm: "@ai-sdk/anthropic" },
    options: {},
    headers: {},
    status: "active",
    release_date: "2026-12-11",
  } as ProviderType.Model
}

function usage() {
  return { inputTokens: 2, outputTokens: 1, totalTokens: 3 }
}

function finish(reason: "tool-calls" | "stop") {
  return [
    { type: "finish-step", finishReason: reason, usage: usage() },
    { type: "finish", finishReason: reason, totalUsage: usage() },
  ]
}

async function writeDynamicMcpServerScript(filePath: string) {
  await fs.writeFile(
    filePath,
    `
import fs from "node:fs"
import readline from "node:readline"

const statePath = process.argv[2]
const readState = () => JSON.parse(fs.readFileSync(statePath, "utf8"))
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n")

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line)
  if (request.method === "initialize") {
    return send({
      jsonrpc: "2.0",
      id: request.id,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "dynamic-live-mcp", version: "1" },
      },
    })
  }
  if (request.method === "tools/list") {
    const state = readState()
    return send({
      jsonrpc: "2.0",
      id: request.id,
      result: {
        tools: state.tools.map((name) => ({
          name,
          description: "Dynamic MCP tool " + name + " for live surface verification",
          inputSchema: {
            type: "object",
            properties: { input: { type: "string" } },
            required: ["input"],
            additionalProperties: false,
          },
        })),
      },
    })
  }
  if (request.method === "tools/call") {
    const name = request.params?.name ?? "unknown"
    const value = request.params?.arguments?.input ?? ""
    return send({
      jsonrpc: "2.0",
      id: request.id,
      result: { content: [{ type: "text", text: "executed:" + name + ":" + value }] },
    })
  }
})
`,
    "utf8",
  )
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("live capability surface and monotonic-append reveal", () => {
  test("preserves user TextPart metadata and appends revealed extensions in activation order", async () => {
    await using project = await memoryProject("live-surface-monotonic")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const serverScript = path.join(project.path, "dynamic-mcp.mjs")
        const statePath = path.join(project.path, "mono-state.json")
        await writeDynamicMcpServerScript(serverScript)
        await fs.writeFile(statePath, JSON.stringify({ tools: ["zeta", "alpha"] }), "utf8")
        await Config.updateProjectPatch({
          mcp: {
            mono: {
              type: "local",
              command: [process.execPath, serverScript, statePath],
              timeout: 10_000,
            },
          },
          primary_assistant_capabilities: {
            work: {
              skills: { policy: "explicit", enabled: [] },
              mcp_servers: { policy: "explicit", enabled: ["mono"] },
            },
          },
        })

        const providerModel = createModel()
        const session = await Session.create({ kind: "assistant", title: "Monotonic append KV prefix" })
        const provider = spyOn(Provider, "getModel").mockResolvedValue(providerModel)

        const observedKeyOrderByStep: string[][] = []
        let step = 0

        const stream = mockPreparedStream(async (input) => {
          step += 1
          observedKeyOrderByStep.push(Object.keys(input.tools))

          if (step === 1) {
            const params = { queries: ["mono_zeta"], exact_refs: [], limit: 5 }
            const zeta = HostSessionMcpRuntime.catalogToolRefs(session.id).find((ref) => ref.local_ref === "mono_zeta")
            if (!zeta) throw new Error("Missing zeta in the live MCP catalog")
            return {
              stream: (async function* () {
                yield { type: "start" }
                yield { type: "tool-call", toolCallId: "call_search_zeta", toolName: "capability_search", input: params }
                yield {
                  type: "tool-call", toolCallId: "call_select_zeta", toolName: "capability_search",
                  input: { queries: [""], exact_refs: [zeta], limit: 5 },
                }
                for (const event of finish("tool-calls")) yield event
              })(),
            } as unknown as Awaited<ReturnType<typeof LLM.stream>>
          }

          if (step === 2) {
            const params = { queries: ["mono_alpha"], exact_refs: [], limit: 5 }
            return {
              stream: (async function* () {
                yield { type: "start" }
                yield { type: "tool-call", toolCallId: "call_search_alpha", toolName: "capability_search", input: params }
                for (const event of finish("tool-calls")) yield event
              })(),
            } as unknown as Awaited<ReturnType<typeof LLM.stream>>
          }

          if (step === 3) {
            return {
              stream: (async function* () {
                yield { type: "start" }
                for (const [callId, toolName, value] of [
                  ["call_run_zeta", "mono_zeta", "first"],
                  ["call_run_alpha", "mono_alpha", "second"],
                ] as const) {
                  const args = { input: value }
                  yield { type: "tool-call", toolCallId: callId, toolName, input: args }
                }
                for (const event of finish("tool-calls")) yield event
              })(),
            } as unknown as Awaited<ReturnType<typeof LLM.stream>>
          }

          return {
            stream: (async function* () {
              yield { type: "start" }
              yield { type: "text-start", id: "done" }
              yield { type: "text-delta", id: "done", text: "Monotonic reveal complete." }
              yield { type: "text-end", id: "done" }
              for (const event of finish("stop")) yield event
            })(),
          } as unknown as Awaited<ReturnType<typeof LLM.stream>>
        })

        try {
          const reply = await SessionPrompt.prompt({
            sessionID: session.id,
            author: "user",
            agent: "work",
            model: { providerID: providerModel.providerID, modelID: providerModel.id },
            parts: [{ type: "text", text: "Reveal zeta then alpha.", metadata: { client_tag: "kept" } }],
          })
          expect(reply.info).toMatchObject({ role: "assistant", finish: "stop" })

          // The real user TextPart retains its client metadata.
          const user = await MessageStore.get({ sessionID: session.id, messageID: reply.info.parentID! })
          const userText = user.parts.find((part) => part.type === "text")
          expect(userText?.type === "text" ? userText.metadata : undefined).toEqual({ client_tag: "kept" })

          const allMessages = await Session.messages({ sessionID: session.id })
          const toolParts = allMessages.flatMap((entry) => entry.parts).filter((part) => part.type === "tool")
          const byCallID = new Map(toolParts.map((part) => [part.callID, part]))
          const receipts = ["call_search_zeta", "call_select_zeta", "call_search_alpha"].map((callID) => {
            const state = byCallID.get(callID)?.state
            if (state?.status === "error") throw new Error(`${callID}: ${state.failure.message}`)
            return state?.status === "completed" ? state.metadata?.[CAPABILITY_REVEAL_RECEIPT_METADATA_KEY] : undefined
          })
          expect(receipts).toMatchObject([
            { schema_version: 3, revision: 1, activated: [{ provider_name: "mono_zeta" }] },
            { schema_version: 3, revision: 2, activated: [{ provider_name: "mono_zeta" }] },
            { schema_version: 3, revision: 3, activated: [{ provider_name: "mono_alpha" }] },
          ])
          const executedOutputs = ["call_run_zeta", "call_run_alpha"].map((callID) => {
            const part = byCallID.get(callID)
            return part?.state.status === "completed" ? part.state.output : undefined
          })

          // 2. Strict monotonic append order: base prefix is immutable, zeta stays before alpha despite "alpha" < "zeta".
          const [step1Keys, step2Keys, step3Keys, step4Keys] = observedKeyOrderByStep
          expect(step2Keys).toEqual([...step1Keys!, "mono_zeta"])
          expect(step3Keys).toEqual([...step1Keys!, "mono_zeta", "mono_alpha"])
          expect(step4Keys).toEqual([...step1Keys!, "mono_zeta", "mono_alpha"])
          expect(executedOutputs).toEqual(["executed:zeta:first", "executed:alpha:second"])
        } finally {
          stream.mockRestore()
          provider.mockRestore()
        }
      },
    })
  }, 60_000)

  test("hot-reloads a new MCP tool mid-turn and gracefully omits a previously revealed tool removed mid-turn", async () => {
    await using project = await memoryProject("live-surface-hot-reload")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const serverScript = path.join(project.path, "hot-mcp.mjs")
        const statePath = path.join(project.path, "hot-state.json")
        await writeDynamicMcpServerScript(serverScript)
        await fs.writeFile(statePath, JSON.stringify({ tools: ["first_tool"] }), "utf8")
        await Config.updateProjectPatch({
          mcp: {
            hot: {
              type: "local",
              command: [process.execPath, serverScript, statePath],
              timeout: 10_000,
            },
          },
          primary_assistant_capabilities: {
            work: {
              skills: { policy: "explicit", enabled: [] },
              mcp_servers: { policy: "explicit", enabled: ["hot"] },
            },
          },
        })

        const providerModel = createModel()
        const session = await Session.create({ kind: "assistant", title: "Live hot reload & graceful omit" })
        const provider = spyOn(Provider, "getModel").mockResolvedValue(providerModel)

        let step = 0
        const observedSurfaces: { step: number; hasFirst: boolean; hasSecond: boolean }[] = []
        let reloadedAfterStep1 = false
        let reloadedAfterStep3 = false
        const unsubHotReload = Bus.subscribe(Message.Event.PartUpdated, async (event) => {
          const part = event.properties.part
          if (part.type !== "tool" || part.state.status !== "completed") return
          if (part.callID === "call_hot_1" && !reloadedAfterStep1) {
            reloadedAfterStep1 = true
            // Hot-reload MCP server mid-turn: add second_tool while keeping first_tool.
            await fs.writeFile(statePath, JSON.stringify({ tools: ["first_tool", "second_tool"] }), "utf8")
            await HostSessionMcpRuntime.prepareCatalog(await Config.get(), session.id, ["hot"])
          } else if (part.callID === "call_hot_run_2" && !reloadedAfterStep3) {
            reloadedAfterStep3 = true
            // Remove first_tool mid-turn: subsequent resolution must gracefully skip it instead of aborting.
            await fs.writeFile(statePath, JSON.stringify({ tools: ["second_tool"] }), "utf8")
            await HostSessionMcpRuntime.prepareCatalog(await Config.get(), session.id, ["hot"])
          }
        })

        const stream = mockPreparedStream(async (input) => {
          step += 1
          observedSurfaces.push({
            step,
            hasFirst: Object.hasOwn(input.tools, "hot_first_tool"),
            hasSecond: Object.hasOwn(input.tools, "hot_second_tool"),
          })

          if (step === 1) {
            const params = { queries: ["hot_first_tool"], exact_refs: [], limit: 5 }
            return {
              stream: (async function* () {
                yield { type: "start" }
                yield { type: "tool-call", toolCallId: "call_hot_1", toolName: "capability_search", input: params }
                for (const event of finish("tool-calls")) yield event
              })(),
            } as unknown as Awaited<ReturnType<typeof LLM.stream>>
          }

          if (step === 2) {
            const params = { queries: ["hot_second_tool"], exact_refs: [], limit: 5 }
            return {
              stream: (async function* () {
                yield { type: "start" }
                yield { type: "tool-call", toolCallId: "call_hot_2", toolName: "capability_search", input: params }
                for (const event of finish("tool-calls")) yield event
              })(),
            } as unknown as Awaited<ReturnType<typeof LLM.stream>>
          }

          if (step === 3) {
            return {
              stream: (async function* () {
                yield { type: "start" }
                const args = { input: "live" }
                yield { type: "tool-call", toolCallId: "call_hot_run_2", toolName: "hot_second_tool", input: args }
                for (const event of finish("tool-calls")) yield event
              })(),
            } as unknown as Awaited<ReturnType<typeof LLM.stream>>
          }

          return {
            stream: (async function* () {
              yield { type: "start" }
              yield { type: "text-start", id: "hot-done" }
              yield { type: "text-delta", id: "hot-done", text: "Hot reload settled cleanly." }
              yield { type: "text-end", id: "hot-done" }
              for (const event of finish("stop")) yield event
            })(),
          } as unknown as Awaited<ReturnType<typeof LLM.stream>>
        })

        try {
          const reply = await SessionPrompt.prompt({
            sessionID: session.id,
            author: "user",
            agent: "work",
            model: { providerID: providerModel.providerID, modelID: providerModel.id },
            parts: [{ type: "text", text: "Exercise mid-turn hot reload and removal." }],
          })
          const allMessages = await Session.messages({ sessionID: session.id })
          const outputs = allMessages
            .flatMap((entry) => entry.parts)
            .filter(
              (part): part is Extract<(typeof allMessages)[number]["parts"][number], { type: "tool" }> =>
                part.type === "tool" && part.callID === "call_hot_run_2" && part.state.status === "completed",
            )
            .map((part) => (part.state.status === "completed" ? part.state.output : ""))
          expect(reply.info).toMatchObject({ role: "assistant", finish: "stop" })
          expect(outputs).toEqual(["executed:second_tool:live"])
          expect(observedSurfaces).toEqual([
            { step: 1, hasFirst: false, hasSecond: false },
            { step: 2, hasFirst: true, hasSecond: false },
            { step: 3, hasFirst: true, hasSecond: true },
            { step: 4, hasFirst: false, hasSecond: true },
          ])
        } finally {
          unsubHotReload()
          stream.mockRestore()
          provider.mockRestore()
        }
      },
    })
  }, 60_000)
})
