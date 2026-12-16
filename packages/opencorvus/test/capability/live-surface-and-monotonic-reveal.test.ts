import { afterAll, describe, expect, spyOn, test } from "bun:test"
import type { LanguageModelV4StreamPart } from "@ai-sdk/provider"
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test"
import fs from "node:fs/promises"
import path from "node:path"
import { Bus } from "../../src/bus"
import { Config } from "../../src/config/config"
import { Instance } from "../../src/project/instance"
import { Provider } from "../../src/provider/provider"
import { Message, Session } from "../../src/session"
import { MessageStore } from "../../src/session/message-store"
import { SessionPrompt } from "../../src/session/prompt"
import { CAPABILITY_REVEAL_RECEIPT_METADATA_KEY } from "../../src/capability/reveal-receipt"
import { HostSessionMcpRuntime } from "../../src/mcp/host-session-runtime"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

function createModel(): Provider.Model {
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
  }
}

function call(toolCallId: string, toolName: string, input: unknown) {
  return { type: "tool-call" as const, toolCallId, toolName, input: JSON.stringify(input) }
}

// Feed raw model arguments through the installed SDK's schema validation and streaming pipeline.
function serveModel(model: Provider.Model, next: (step: number, names: string[]) => ReturnType<typeof call>[] | string) {
  let step = 0
  const language = new MockLanguageModelV4({
    provider: model.providerID,
    modelId: model.id,
    async doStream({ tools }) {
      const result = next(++step, tools?.map((item) => item.name) ?? [])
      const chunks: LanguageModelV4StreamPart[] = [{ type: "stream-start", warnings: [] }]
      if (typeof result === "string") {
        chunks.push(
          { type: "text-start", id: "done" },
          { type: "text-delta", id: "done", delta: result },
          { type: "text-end", id: "done" },
        )
      } else chunks.push(...result)
      const reason = typeof result === "string" ? "stop" : "tool-calls"
      chunks.push({
        type: "finish",
        finishReason: { unified: reason, raw: reason },
        usage: {
          inputTokens: { total: 2, noCache: 2, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
      })
      return { stream: convertArrayToReadableStream(chunks) }
    },
  })
  const metadata = spyOn(Provider, "getModel").mockResolvedValue(model)
  const provider = spyOn(Provider, "getProvider").mockResolvedValue({
    id: model.providerID, name: model.name, source: "custom", env: [], options: {}, models: { [model.id]: model },
  })
  const client = spyOn(Provider, "getLanguage").mockResolvedValue(language)
  return {
    [Symbol.dispose]() {
      client.mockRestore()
      provider.mockRestore()
      metadata.mockRestore()
    },
  }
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

// Each memoryProject already retires its instances and physical processes.
afterAll(resetMemoryDatabase)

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
        const observedKeyOrderByStep: string[][] = []
        using _model = serveModel(providerModel, (step, names) => {
          observedKeyOrderByStep.push(names)
          if (step === 1) {
            const zeta = HostSessionMcpRuntime.catalogToolRefs(session.id).find((ref) => ref.local_ref === "mono_zeta")
            if (!zeta) throw new Error("Missing zeta in the live MCP catalog")
            return [
              call("call_search_zeta", "capability_search", { queries: ["mono_zeta"] }),
              call("call_select_zeta", "capability_search", { exact_refs: [zeta] }),
            ]
          }
          if (step === 2) return [call("call_search_alpha", "capability_search", { queries: ["mono_alpha"] })]
          if (step === 3) return [
            call("call_run_zeta", "mono_zeta", { input: "first" }),
            call("call_run_alpha", "mono_alpha", { input: "second" }),
          ]
          return "Monotonic reveal complete."
        })

        const reply = await SessionPrompt.prompt({
          sessionID: session.id,
          author: "user",
          agent: "work",
          model: { providerID: providerModel.providerID, modelID: providerModel.id },
          parts: [{ type: "text", text: "Reveal zeta then alpha.", metadata: { client_tag: "kept" } }],
        })
        expect(reply.info).toMatchObject({ role: "assistant", finish: "stop" })

        // The real user TextPart retains its client metadata.
        if (reply.info.role !== "assistant") throw new Error("Expected an assistant reply")
        const user = await MessageStore.get({ sessionID: session.id, messageID: reply.info.parentID })
        const userText = user.parts.find((part) => part.type === "text")
        expect(userText?.type === "text" ? userText.metadata : undefined).toEqual({ client_tag: "kept" })

        const allMessages = await Session.messages({ sessionID: session.id })
        const toolParts = allMessages.flatMap((entry) => entry.parts).filter((part) => part.type === "tool")
        const byCallID = new Map(toolParts.map((part) => [part.callID, part]))
        expect(byCallID.get("call_search_zeta")?.state.input).toEqual({
          queries: ["mono_zeta"], exact_refs: [], limit: 5,
        })
        expect(byCallID.get("call_select_zeta")?.state.input).toMatchObject({
          queries: [""], exact_refs: [{ kind: "mcp_tool", local_ref: "mono_zeta" }], limit: 5,
        })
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

        // The SDK sends the permanent prefix followed by the tools in activation order.
        const [step1Keys, step2Keys, step3Keys, step4Keys] = observedKeyOrderByStep
        expect(step2Keys).toEqual([...step1Keys!, "mono_zeta"])
        expect(step3Keys).toEqual([...step1Keys!, "mono_zeta", "mono_alpha"])
        expect(step4Keys).toEqual([...step1Keys!, "mono_zeta", "mono_alpha"])
        expect(executedOutputs).toEqual(["executed:zeta:first", "executed:alpha:second"])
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
        const observedSurfaces: string[][] = []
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

        using _model = serveModel(providerModel, (step, names) => {
          observedSurfaces.push(names.filter((name) => name === "capability_search" || name.startsWith("hot_")))
          if (step === 1) return [call("call_hot_1", "capability_search", { queries: ["hot_first_tool"] })]
          if (step === 2) return [call("call_hot_2", "capability_search", { queries: ["hot_second_tool"] })]
          if (step === 3) return [call("call_hot_run_2", "hot_second_tool", { input: "live" })]
          return "Hot reload settled cleanly."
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
          const outputs = allMessages.flatMap((entry) => entry.parts.flatMap((part) =>
            part.type === "tool" && part.callID === "call_hot_run_2" && part.state.status === "completed"
              ? [part.state.output] : [],
          ))
          expect(reply.info).toMatchObject({ role: "assistant", finish: "stop" })
          expect(outputs).toEqual(["executed:second_tool:live"])
          expect(observedSurfaces).toEqual([
            ["capability_search"],
            ["capability_search", "hot_first_tool"],
            ["capability_search", "hot_first_tool", "hot_second_tool"],
            ["capability_search", "hot_second_tool"],
          ])
        } finally {
          unsubHotReload()
        }
      },
    })
  }, 60_000)
})
