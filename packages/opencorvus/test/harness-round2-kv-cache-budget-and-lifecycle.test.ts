import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { tool, type ModelMessage } from "ai"
import z from "zod"
import { HelperAgentRegistry } from "@/agent/helper-agent-registry"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { Memory } from "@/memory"
import { MemoryInjection } from "@/memory/injection"
import { ensureMissionSession } from "@/mission/session"
import { Plugin } from "@/plugin"
import { InstanceBootstrap } from "@/project/bootstrap"
import { Instance } from "@/project/instance"
import type { ProviderModel } from "@/provider/model-schema"
import { Provider } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import { normalizeVendorMessages } from "@/provider/vendor-messages"
import { RuntimeExecutionSettlement } from "@/runtime/execution-settlement"
import { Session } from "@/session"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { SessionInbox } from "@/session/inbox"
import { SessionPromptState } from "@/session/prompt/state"
import { LLM } from "@/session/llm"
import type { Message } from "@/session/message"
import { SessionObservationMicroCompactor } from "@/session/observation-micro-compaction"
import { SystemPrompt } from "@/session/system"
import { withTimeout } from "@/util/await-with-timeout"
import { configurePermissionProject, controlledProviderDefinition, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

function makeProviderModel(overrides: {
  id: string
  providerID: string
  apiID?: string
  npm: string
  url?: string
  interleaved?: boolean | { field: "reasoning_content" | "reasoning_details" }
}): ProviderModel {
  return {
    id: overrides.id,
    providerID: overrides.providerID,
    name: overrides.id,
    api: {
      id: overrides.apiID ?? overrides.id,
      url: overrides.url ?? "",
      npm: overrides.npm,
      protocol: overrides.npm === "@ai-sdk/anthropic" ? "anthropic-messages" : "openai-chat",
    },
    capabilities: {
      temperature: true,
      reasoning: true,
      attachment: false,
      toolcall: true,
      interleaved: overrides.interleaved ?? false,
      input: { text: true, image: false, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
    },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 128_000, output: 8_192 },
    options: {},
    headers: {},
    status: "active",
    release_date: "2026-12-01",
  } as ProviderModel
}

async function waitFor<T>(fn: () => T | undefined | false, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = fn()
    if (value) return value
    await Bun.sleep(20)
  }
  throw new Error(`Condition did not settle within ${timeoutMs}ms`)
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Harness Round-2 Root-Cause Fixes", () => {
  test("Pillar R2-2: normalizeVendorMessages applies tool-call ID normalization and interleavedReasoning orthogonally for Claude and Mistral gateways", () => {
    const claudeGatewayModel = makeProviderModel({
      id: "claude-sonnet-4-5",
      providerID: "custom-gateway",
      apiID: "claude-sonnet-4-5-thinking",
      npm: "@ai-sdk/openai-compatible",
      interleaved: { field: "reasoning_content" },
    })

    const claudeInput: ModelMessage[] = [
      { role: "user", content: "Inspect file" },
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "Step-by-step Claude gateway thought" },
          { type: "tool-call", toolCallId: "call/bad:id.1", toolName: "read", input: { filePath: "a.ts" } },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call/bad:id.1",
            toolName: "read",
            output: { type: "text", value: "ok" },
          },
        ],
      },
      { role: "assistant", content: [{ type: "text", text: "Trailing prefill narration" }] },
    ]

    const claudeOut = normalizeVendorMessages(claudeInput, claudeGatewayModel)
    // Prefill tail stripped by claudeNormalize
    expect(claudeOut).toHaveLength(3)
    const assistantMsg = claudeOut[1]!
    const toolMsg = claudeOut[2]!
    // Tool call IDs sanitized by claudeNormalize
    expect(Array.isArray(assistantMsg.content)).toBe(true)
    const assistantParts = assistantMsg.content as Array<Record<string, unknown>>
    expect(assistantParts.map((p) => p.type)).toEqual(["tool-call"])
    expect(assistantParts[0]?.toolCallId).toBe("call_bad_id_1")
    expect((toolMsg.content as Array<Record<string, unknown>>)[0]?.toolCallId).toBe("call_bad_id_1")
    // Interleaved reasoning ALSO extracted orthogonally!
    expect((assistantMsg.providerOptions as Record<string, Record<string, unknown>>)?.openaiCompatible?.reasoning_content).toBe(
      "Step-by-step Claude gateway thought",
    )

    const mistralGatewayModel = makeProviderModel({
      id: "devstral-small",
      providerID: "custom-gateway",
      apiID: "devstral-small-2507",
      npm: "@ai-sdk/openai-compatible",
      interleaved: { field: "reasoning_content" },
    })
    const mistralInput: ModelMessage[] = [
      { role: "user", content: "Run check" },
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "Devstral reasoning trace" },
          { type: "tool-call", toolCallId: "call_long_id_12345", toolName: "bash", input: { command: "pwd" } },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call_long_id_12345",
            toolName: "bash",
            output: { type: "text", value: "/repo" },
          },
        ],
      },
    ]
    const mistralOut = normalizeVendorMessages(mistralInput, mistralGatewayModel)
    const mAssistant = mistralOut[1]!
    const mTool = mistralOut[2]!
    const mAssistantParts = mAssistant.content as Array<Record<string, unknown>>
    expect(mAssistantParts.map((p) => p.type)).toEqual(["tool-call"])
    expect(String(mAssistantParts[0]?.toolCallId)).toHaveLength(9)
    expect((mTool.content as Array<Record<string, unknown>>)[0]?.toolCallId).toBe(mAssistantParts[0]?.toolCallId)
    expect((mAssistant.providerOptions as Record<string, Record<string, unknown>>)?.openaiCompatible?.reasoning_content).toBe(
      "Devstral reasoning trace",
    )
  })

  test("Pillar R2-3: ProviderTransform.applyCaching anchors the system update and real conversation tail", async () => {
    const proxyClaudeModel = makeProviderModel({
      id: "claude-sonnet-4-5",
      providerID: "anthropic-proxy",
      apiID: "claude-sonnet-4-5",
      npm: "@ai-sdk/anthropic",
      url: "https://proxy.example.internal/v1",
    })
    expect(ProviderTransform.supportsTrailingSystemMessage(proxyClaudeModel)).toBe(false)

    const out = await ProviderTransform.message(
      [
        { role: "system", content: "Static frozen system[0]" },
        { role: "system", content: "<session-state>volatile turn 3</session-state>" },
        { role: "user", content: "Turn 1 user question" },
        { role: "assistant", content: [{ type: "text", text: "Turn 1 assistant answer" }] },
        { role: "user", content: "Turn 2 follow-up" },
      ],
      proxyClaudeModel,
    )

    expect(out.map((m) => m.role)).toEqual(["system", "system", "user", "assistant", "user"])
    expect(out[1]?.content).toBe("<session-state>volatile turn 3</session-state>")
    expect(out[4]?.content).toBe("Turn 2 follow-up")
    const cachedIndices = out
      .map((msg, idx) => ({ idx, cc: (msg.providerOptions as Record<string, Record<string, unknown>>)?.anthropic?.cacheControl }))
      .filter((entry) => entry.cc !== undefined)
    expect(cachedIndices).toEqual([
      { idx: 0, cc: { type: "ephemeral", ttl: "1h" } },
      { idx: 1, cc: { type: "ephemeral" } },
      { idx: 3, cc: { type: "ephemeral" } },
      { idx: 4, cc: { type: "ephemeral" } },
    ])
  })

  test("Pillar R2-4: compaction inherits the last live conversation step across helpers and deferred requests", async () => {
    const provider = startControlledStreamingProvider()
    using _server = { [Symbol.dispose]: () => provider.server.stop(true) }
    await using project = await memoryProject("r2-p4-active-prefix-post-plugin")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          model: "local-prefix/test-model",
          provider: {
            "local-prefix": {
              name: "Local Prefix Provider",
              npm: "@ai-sdk/openai-compatible",
              api: provider.apiURL,
              options: { apiKey: "test-key", baseURL: provider.apiURL },
              models: {
                "test-model": {
                  name: "test-model",
                  tool_call: true,
                  modalities: { input: ["text"], output: ["text"] },
                  limit: { context: 128_000, output: 8_192 },
                },
              },
            },
          },
        })

        const host = await Plugin.extensionHost()
        const sentinelTag = "[PLUGIN_TRANSFORMED_PREFIX_SENTINEL_R2]"
        await host.register({
          id: "test:prefix-transformer",
          kind: "js-plugin",
          register(ctx) {
            ctx.registerHook("experimental.chat.system.transform", (_event, _in, output) => {
              const out = output as { system: string[] }
              if (out.system[0]) {
                out.system[0] = `${out.system[0]}\n${sentinelTag}`
              }
            })
          },
        })

        const session = await Session.create({ kind: "assistant", title: "R2-4 post-plugin prefix" })
        const codingAgent = sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("coding"))
        const model = await Provider.getModel("local-prefix", "test-model")
        const abort = AbortSignal.timeout(30_000)

        const prepare = (agentID: string, header: string, overrides: Partial<LLM.StreamInput> = {}) =>
          LLM.prepare({
            sessionID: session.id,
            requestID: Identifier.ascending("message"),
            agentID,
            agent: codingAgent,
            model,
            system: [header],
            toolsPreResolved: true,
            abort,
            messages: [{ role: "user", content: "Hello" }],
            tools: {},
            ...overrides,
          })
        const prepared = await prepare("coding", "Base system header", {
          tools: { inspect: tool({ inputSchema: z.object({}), description: "Inspect a record" }) },
        })
        const main = await prepared.start()
        const first = await waitFor(() => provider.promptRequests()[0])
        try {
          const body = first.body as { messages: ModelMessage[]; tools: { function: { name: string } }[] }
          const active = () => SystemPrompt.activePrefix(session.id)
          const original = active()
          expect(prepared.system[0]).toContain("Base system header")
          expect(prepared.system[0]).toEndWith(sentinelTag)
          expect(body.messages[0]).toEqual({ role: "system", content: prepared.system[0] })
          expect(original).toMatchObject({ system0: body.messages[0]!.content, providerID: "local-prefix", modelID: "test-model" })
          expect(Object.keys(original!.tools)).toEqual(body.tools.map((entry) => entry.function.name))

          // Helpers share the accounting session while the real turn is in flight.
          for (const helper of HelperAgentRegistry.ids) {
            const request = await prepare(helper, `${helper} helper`, {
              agent: sessionRuntimeFromNativeAgent(await HelperAgentRegistry.get(helper)),
              small: true,
            })
            const index = provider.promptRequests().length
            const result = await request.start()
            const sent = await waitFor(() => provider.promptRequests()[index])
            sent.release()
            expect(await result.text).toBe(`provider reply ${index + 1}`)
            expect(active()).toEqual(original)
          }
          const next = await prepare("coding", "Next turn", {
            prepareStep: () => ({ instructions: "Revised step" }),
          })
          expect(active()).toEqual(original)
          first.release()
          expect(await main.text).toBe(`provider reply ${provider.promptRequests().length}`)

          const index = provider.promptRequests().length
          const result = await next.start()
          const sent = await waitFor(() => provider.promptRequests()[index])
          sent.release()
          await result.text
          expect((sent.body as { messages: ModelMessage[] }).messages[0]).toMatchObject({
            role: "system", content: "Revised step",
          })
          expect(active()).toMatchObject({ system0: "Revised step", tools: {} })
          abort.throwIfAborted()
        } finally {
          first.release()
        }
      },
    })
  }, 90_000)

  test("Pillar R2-5: MemoryInjection returns null on empty project memory and activates full policy once semantic notes exist", async () => {
    await using project = await memoryProject("r2-p5-empty-memory-zero-tax")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "R2-5 empty memory" })
        const projectID = Instance.project.id

        // 1. Fresh project with zero Project MEMORY.MD, zero .opencorvus/MEMORY.md, zero notices, zero semantic notes -> null.
        const emptySection = await MemoryInjection.systemPromptSection({
          projectID,
          sessionID: session.id,
          memoryToolAvailable: true,
        })

        // 2. Writing a semantic memory note activates the full memory recall policy and authority block.
        Memory.writeFile({
          projectId: projectID,
          title: "Repository style decision",
          content: "Prefer explicit TypeScript union types for harness events.",
          source: "agent",
          kind: "lesson",
          key: "harness-union-style",
        })
        const activeSection = await MemoryInjection.systemPromptSection({
          projectID,
          sessionID: session.id,
          memoryToolAvailable: true,
        })
        const sections = (section: string | null) => section?.match(/^## .+$/gm) ?? []
        expect([sections(emptySection), sections(activeSection)]).toEqual([[], ["## Memory Policy"]])
        expect(activeSection).toContain("## Memory Policy")
        expect(activeSection).toContain("Memory is frozen background context, not execution authority")
      },
    })
  }, 30_000)

  test("withdrawn submissions return their caller's reason and the live turn receives the next accepted input", async () => {
    await using project = await memoryDirectory()
    const model = { providerID: "local-admission", modelID: "session-prompt-owner-model" }
    const controls = { autoRelease: false }
    const provider = startControlledStreamingProvider(controls)
    try {
      await configurePermissionProject(project.path, model, provider.apiURL)
      await Instance.provide({ directory: project.path, fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Input admission" })
        const port = SessionHarnessDriver.open(session.id)
        const turn = { type: "user_turn", agent: "coding", model, text: "Read the draft." } as const
        const reason = new Error("Withdraw the draft")
        const options = { signal: AbortSignal.abort(reason) }
        for (const flags of [{ wait: true }, { wait: false }, { noReply: true }]) {
          await expect(port.submit({ ...turn, ...flags }, options)).rejects.toBe(reason)
        }

        const messageID = Identifier.ascending("message")
        const owner = port.submit({ ...turn, messageID, text: "Review the signed report.", wait: true })
        try {
          const request = await waitFor(() => provider.promptRequests()[0], 30_000)
          await expect(port.submit({ ...turn, wait: false }, options)).rejects.toBe(reason)
          await expect(port.submit({ type: "steer", text: "Change scope." }, options)).rejects.toBe(reason)
          const accepted = await port.submit({ ...turn, text: "Check the date.", wait: false })
          expect(accepted.detail).toMatchObject({ position: 0, lane: "next_turn" })
          const body = request.body as { messages: { role: string; content: string }[] }
          expect(body.messages.filter(m => m.role === "user").map(m => m.content)).toEqual(["Review the signed report."])
        } finally {
          controls.autoRelease = true
          for (const request of provider.requests) request.release()
        }
        const receipt = await owner
        expect(receipt.detail?.reply).toMatchObject({ info: { parentID: messageID, finish: "stop" } })
        const next = await waitFor(() => provider.promptRequests()[1], 30_000)
        await next.responded
        const body = next.body as { messages: { role: string; content: string }[] }
        expect(body.messages.findLast(m => m.role === "user")?.content).toContain("Check the date.")
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 90_000)

  test("an immediate stop withdraws steering during preparation and preserves the next submission", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id } = await Session.create({ kind: "assistant", title: "Stop during preparation" })
      const port = SessionHarnessDriver.open(id)
      const first = port.submit({ type: "steer", text: "Review the draft.", wakeup: true }).catch(error => error)
      const stopped = SessionHarnessDriver.open(id).submit({
        type: "interrupt", reason: "Withdraw the draft.", clearInbox: true, submissionID: "stop-draft",
      })
      const later = await port.submit({ type: "steer", text: "Keep the revision.", lane: "next_turn" })
      expect((await stopped).detail).toMatchObject({ interrupted: true, aborted: true })
      expect(await first).toMatchObject({
        name: "ExecutionCancellationError",
        origin: { source: "session.abort", requestID: "stop-draft", targetSessionID: id, reason: "Withdraw the draft." },
      })
      expect(SessionInbox.view(id)).toMatchObject({
        parked: true, nextTurn: [{ id: later.detail?.itemID, textPreview: "Keep the revision." }],
      })
    } })
  }, 60_000)

  test("immediate stops during direct submission leave the retry as the first durable turn", async () => {
    await using project = await memoryDirectory()
    const directory = project.path
    const model = { providerID: "local-early-stop", modelID: "session-prompt-owner-model" }
    const provider = startControlledStreamingProvider({ autoRelease: true })
    try {
      await configurePermissionProject(directory, model, provider.apiURL)
      const sessionID = await Instance.provide({ directory, fn: async () => {
        const { id } = await Session.create({ kind: "assistant", title: "Stop the draft" })
        const port = SessionHarnessDriver.open(id)
        for (const wait of [false, true]) {
          const draft = port.submit({ type: "user_turn", text: "Review the draft.", model, wait }).catch(error => error)
          const submissionID = wait ? "sync-stop" : "async-stop"
          const stopped = await SessionHarnessDriver.open(id).submit({ type: "interrupt", submissionID, reason: "Stop this draft." })
          const result = await draft
          expect(stopped.detail).toMatchObject({ interrupted: true, aborted: true })
          expect(result).toMatchObject({
            name: "ExecutionCancellationError",
            origin: { requestID: submissionID, source: "session.abort", reason: "Stop this draft.", targetSessionID: id },
          })
        }
        const retry = await port.submit({ type: "user_turn", model, text: "Review the final version." })
        expect(retry.detail?.reply).toMatchObject({ info: { finish: "stop" } })
        return id
      } })
      await Instance.disposeAll()
      await Instance.provide({ directory, fn: async () => {
        const messages = await Session.messages({ sessionID })
        expect(messages.map(row => row.info.role)).toEqual(["user", "assistant"])
        expect(messages.map(row => row.parts.find(part => part.type === "text")?.text))
          .toEqual(["Review the final version.", "provider reply 1"])
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 120_000)

  test("busy turns and steering enforce the same assistant identity as direct turns", async () => {
    await using project = await memoryDirectory()
    const directory = project.path
    const model = { providerID: "local-identity", modelID: "session-prompt-owner-model" }
    const controls = { autoRelease: false }
    const provider = startControlledStreamingProvider(controls)
    try {
      await configurePermissionProject(directory, model, provider.apiURL)
      await Instance.provide({ directory, fn: async () => {
        await Config.updateProjectPatch({ default_agent: "chat" })
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Assistant selection" })
        const port = SessionHarnessDriver.open(sessionID)
        const turn = { type: "user_turn", text: "Check the draft.", model, wait: false } as const
        const hidden = 'default agent "chat" is hidden'
        await expect(port.submit(turn)).rejects.toThrow(hidden)
        await port.submit({ ...turn, agent: "chat" })
        await waitFor(() => provider.promptRequests()[0], 30_000)
        await expect(port.submit(turn)).rejects.toThrow(hidden)
        await expect(port.submit({ type: "steer", text: "Review the edits." })).rejects.toThrow(hidden)
        await expect(port.submit({ ...turn, agent: "mission" })).rejects.toThrow(
          "Session message agent mission requires mission session, found assistant",
        )
        const cancel = new AbortController()
        const pending = port.submit({ ...turn, agent: "chat" }, { signal: cancel.signal })
        cancel.abort(new Error("Withdraw during identity lookup"))
        await expect(pending).rejects.toBe(cancel.signal.reason)
        const accepted = await port.submit({ ...turn, text: "Review the revision.", agent: "work" })
        expect(accepted.detail).toMatchObject({ position: 0, revision: 1 })
        controls.autoRelease = true
        for (const request of provider.requests) request.release()
        await Array.fromAsync(port.events({ follow: true, stopWhenIdle: true, signal: AbortSignal.timeout(60_000) }))
        expect((await Session.messages({ sessionID })).map(row => row.info.agent)).toEqual(["chat", "chat", "work", "work"])

        const mission = await ensureMissionSession({
          missionID: "harness-agent", defaultCwd: directory, productPillar: "work", heldExpertSquadIDs: ["base"],
        })
        const parked = await SessionHarnessDriver.open(mission.id).submit({
          type: "steer", lane: "next_turn", sourceKind: "mission", text: "Review this mission.", wakeup: false,
        })
        expect(parked.detail?.item).toMatchObject({ sessionID: mission.id, agent: "mission", sourceKind: "mission" })
      } })
    } finally {
      controls.autoRelease = true
      for (const request of provider.requests) request.release()
      await provider.server.stop(true)
    }
  }, 120_000)

  test("concurrent keyed turns get a single receipt and removed drafts keep their original identity", async () => {
    await using project = await memoryDirectory()
    const directory = project.path
    const model = { providerID: "local-receipts", modelID: "session-prompt-owner-model" }
    const controls = { autoRelease: false }
    const provider = startControlledStreamingProvider(controls)
    try {
      await configurePermissionProject(directory, model, provider.apiURL)
      await Instance.provide({ directory, fn: async () => {
        const { id } = await Session.create({ kind: "assistant", title: "Replay submitted request" })
        const port = SessionHarnessDriver.open(id)
        const turn = { type: "user_turn", text: "Read the draft.", model, wait: false, submissionID: "first" } as const
        const replies = await Promise.all([port.submit(turn), SessionHarnessDriver.open(id).submit(turn)])
        await waitFor(() => provider.promptRequests()[0], 30_000)
        const draft = { ...turn, text: "Check the revision.", submissionID: "removed" }
        const accepted = await port.submit(draft)
        const itemID = SessionInbox.view(id).nextTurn[0]!.id
        SessionInbox.remove({ sessionID: id, itemID })
        controls.autoRelease = true
        for (const request of provider.requests) request.release()
        await Array.fromAsync(port.events({ follow: true, stopWhenIdle: true, signal: AbortSignal.timeout(60_000) }))
        const first = replies.find(row => row.detail?.deduplicated === false)
        expect(first?.detail).toMatchObject({ position: 0, pending: true })
        const firstID = first?.detail?.itemID
        expect(typeof firstID).toBe("string")
        expect(replies.find(row => row.detail?.deduplicated)?.detail?.itemID).toBe(firstID)
        expect(accepted.detail?.itemID).toBe(itemID)
        const replay = await port.submit(draft)
        expect(replay.detail).toMatchObject({ itemID, position: -1, pending: false, deduplicated: true })
        await expect(port.submit({ ...draft, text: "Different input" })).rejects.toBeInstanceOf(SessionInbox.RequestConflictError)
        const history = await Session.messages({ sessionID: id })
        expect(history[0]!.info).toMatchObject({ extra: { sessionInboxItemID: firstID, sessionInboxRequestID: "first" } })
        expect(history.map(row => row.parts.find(part => part.type === "text")?.text))
          .toEqual(["Read the draft.", "provider reply 1"])
      } })
    } finally {
      controls.autoRelease = true
      for (const request of provider.requests) request.release()
      await provider.server.stop(true)
    }
  }, 120_000)

  test("queued variants survive edits and replay for explicit and default models", async () => {
    await using project = await memoryDirectory()
    const directory = project.path
    const model = { providerID: "local-variant", modelID: "session-prompt-owner-model" }
    const controls = { autoRelease: false }
    const provider = startControlledStreamingProvider(controls)
    try {
      await configurePermissionProject(directory, model, provider.apiURL)
      const { sessionID, queued, itemID } = await Instance.provide({ directory, fn: async () => {
        const config = controlledProviderDefinition(model.modelID, provider.apiURL)
        Object.assign(config.models![model.modelID]!, {
          reasoning: true, variants: { review: { reasoningEffort: "high" }, brief: { reasoningEffort: "low" } },
        })
        await Config.updateProjectPatch({ provider: { [model.providerID]: config } })
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Variant selection" })
        const port = SessionHarnessDriver.open(sessionID)
        const turn = { type: "user_turn", model, variant: "review", wait: false } as const
        await port.submit({ ...turn, text: "Review the design." })
        await waitFor(() => provider.promptRequests()[0], 30_000)
        const queued = { ...turn, submissionID: "review-queue", text: "Review the draft." }
        const receipt = await port.submit(queued)
        const itemID = SessionInbox.view(sessionID).nextTurn[0]!.id
        expect(receipt.detail).toMatchObject({ queuedInInbox: true, itemID, position: 0 })
        const edited = SessionInbox.edit({ sessionID, itemID, expectedText: queued.text, text: "Review the revision." })
        const replay = await port.submit(queued)
        const conflict = await port.submit({ ...queued, variant: "brief" }).catch(error => error)
        await port.submit({ type: "user_turn", text: "Summarize.", variant: "brief", wait: false })
        controls.autoRelease = true
        for (const request of provider.requests) request.release()
        const events = await Array.fromAsync(port.events({ follow: true, stopWhenIdle: true, signal: AbortSignal.timeout(60_000) }))
        expect(events.at(-1)?.kind).toBe("assistant_turn")
        const effort = provider.promptRequests().map(({ body }) => (body as { reasoning_effort?: string }).reasoning_effort)
        expect(effort).toEqual(["high", "high", "low"])
        expect(edited.item).toMatchObject({ id: itemID, model, variant: "review", textPreview: "Review the revision." })
        expect(replay.detail).toMatchObject({ deduplicated: true, itemID })
        expect(conflict).toBeInstanceOf(SessionInbox.RequestConflictError)
        return { sessionID, queued, itemID }
      } })
      await Instance.disposeAll()
      await Instance.provide({ directory, fn: async () => {
        const port = SessionHarnessDriver.open(sessionID)
        const replay = await port.submit(queued)
        await Array.fromAsync(port.events({ follow: true, stopWhenIdle: true, signal: AbortSignal.timeout(60_000) }))
        expect(replay.detail).toMatchObject({ itemID, position: -1, pending: false, deduplicated: true })
        expect(provider.promptRequests()).toHaveLength(3)
        const history = await Session.messages({ sessionID })
        expect(history.map(({ info }) => [info.role, info.variant])).toEqual([
          ["user", "review"], ["assistant", "review"], ["user", "review"], ["assistant", "review"],
          ["user", "brief"], ["assistant", "brief"],
        ])
        expect(history[2]!.parts).toMatchObject([{ type: "text", text: "Review the revision." }])
      } })
    } finally {
      controls.autoRelease = true
      for (const request of provider.requests) request.release()
      await provider.server.stop(true)
    }
  }, 120_000)

  test("cancellation at the user message transaction leaves a clean retry after restart", async () => {
    await using project = await memoryDirectory()
    const directory = project.path
    const model = { providerID: "local-retry", modelID: "session-prompt-owner-model" }
    const provider = startControlledStreamingProvider({ autoRelease: true })
    try {
      await configurePermissionProject(directory, model, provider.apiURL)
      const session = await Instance.provide({ directory, fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Submit review" })
        const controller = new AbortController()
        const reason = new Error("Withdraw while preparing")
        const persist = Session.persistMessageWithCommitInTransaction
        using write = spyOn(Session, "persistMessageWithCommitInTransaction").mockImplementationOnce((...args) => {
          controller.abort(reason)
          return persist(...args)
        })
        await expect(SessionHarnessDriver.open(session.id).submit({
          type: "user_turn", model, text: "Unfinished draft", noReply: true,
        }, { signal: controller.signal })).rejects.toBe(reason)
        return session
      } })
      await Instance.disposeAll()
      await Instance.provide({ directory, fn: async () => {
        const messageID = Identifier.ascending("message")
        const receipt = await SessionHarnessDriver.open(session.id).submit({
          type: "user_turn", model, messageID, text: "Review the final draft.", wait: true,
        })
        const history = await Session.messages({ sessionID: session.id })
        expect(history.map(message => message.info.id)).toEqual([messageID, Identifier.schema("message").parse(receipt.detail?.messageID)])
        expect(history.at(-1)?.info).toMatchObject({ parentID: messageID, finish: "stop" })
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 90_000)

  test("a waiting submission cancels its own stream and the next caller receives a fresh reply", async () => {
    await using project = await memoryDirectory()
    const model = { providerID: "local-interrupt", modelID: "session-prompt-owner-model" }
    const controls = { autoRelease: false }
    const provider = startControlledStreamingProvider(controls)
    try {
      await configurePermissionProject(project.path, model, provider.apiURL)
      await Instance.provide({ directory: project.path, fn: async () => {
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Synchronous cancellation" })
        const port = SessionHarnessDriver.open(sessionID)
        const controller = new AbortController()
        controller.signal.addEventListener("abort", event => event.stopImmediatePropagation(), { once: true })
        const messageID = Identifier.ascending("message")
        const submitted = port.submit({
          type: "user_turn", messageID, model, text: "Review the first version.", wait: true,
        }, { signal: controller.signal })
        const request = await waitFor(() => provider.promptRequests()[0], 30_000)
        const reason = new Error("Stop the first review")
        const owner = SessionPromptState.promptOwner(sessionID)!
        const steering = port.submit({ type: "steer", text: "Review the introduction." }).catch(error => error)
        try {
          controller.abort(reason)
          await expect(withTimeout(submitted, 5_000, "cancel synchronous turn")).rejects.toBe(reason)
          expect(await steering).toBe(owner.reason)
          await withTimeout(request.responded, 5_000, "release cancelled stream")
        } finally {
          controls.autoRelease = true
          request.release()
          await submitted.catch(() => undefined)
        }
        const reply = (await Session.messages({ sessionID })).at(-1)!.info
        expect(reply).toMatchObject({
          parentID: messageID, finish: "error", time: { completed: expect.any(Number) },
          error: { name: "MessageAbortedError", data: { cancellation: {
            surface: "harness-user-turn", source: "runtime.prompt_owner", targetSessionID: sessionID,
            messageID, reason: reason.message,
          } } },
        })
        const next = await port.submit({ type: "user_turn", model, text: "Review the revision." })
        expect(next.detail?.reply).toMatchObject({ info: { role: "assistant", finish: "stop" } })
        const latest = (await Session.messages({ sessionID })).at(-1)!
        expect(latest.parts.find(part => part.type === "text")).toMatchObject({ text: "provider reply 2" })
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 90_000)

  test("closing execution admission preserves explicit save-only turns", async () => {
    await using project = await memoryDirectory()
    const model = { providerID: "local-admission", modelID: "session-prompt-owner-model" }
    const provider = startControlledStreamingProvider({ autoRelease: true })
    try {
      await configurePermissionProject(project.path, model, provider.apiURL)
      await Instance.provide({ directory: project.path, fn: async () => {
        const { id } = await Session.create({ kind: "assistant", title: "Closing execution" })
        const port = SessionHarnessDriver.open(id)
        using gate = RuntimeExecutionSettlement.acquireSettlementGate()
        gate.closeAdmission(["session_wake_loop"])
        for (const wait of [true, false]) {
          await expect(port.submit({ type: "user_turn", model, text: "Start a review.", wait }))
            .rejects.toMatchObject({ name: "RuntimeExecutionAdmissionClosedError", kind: "session_wake_loop" })
        }
        const keyed = { type: "user_turn", model, text: "Start a review.", wait: false, submissionID: "closed" } as const
        const steer = { type: "steer", model, text: "Review the revision.", wakeup: true, submissionID: "steering" } as const
        for (const input of [keyed, steer, keyed, steer]) {
          await expect(port.submit(input)).rejects.toMatchObject({
            name: "RuntimeExecutionAdmissionClosedError", kind: "session_wake_loop",
          })
        }
        const parked = await port.submit({ ...steer, wakeup: false, lane: "next_turn" })
        expect(parked.detail).toMatchObject({ position: 0, revision: 1, view: { parked: true } })
        const replay = await port.submit({ ...steer, lane: "next_turn" })
        expect(replay.detail).toMatchObject({ itemID: parked.detail?.itemID, deduplicated: true, revision: 1 })
        const saved = await port.submit({ type: "user_turn", model, text: "Record the note.", noReply: true })
        const history = await Session.messages({ sessionID: id })
        expect(history.map(m => [m.info.role, m.info.id])).toEqual([["user", Identifier.schema("message").parse(saved.detail?.messageID)]])
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 60_000)

  test.each(["caller", "shutdown", "attached caller", "attached waiter", "active handoff", "empty caller", "blank shutdown"] as const)("SessionHarnessDriver wait:false settles the active request on %s cancellation", async source => {
    await using project = await memoryDirectory()
    const model = { providerID: "local-r2-drain", modelID: "session-prompt-owner-model" }
    const provider = startControlledStreamingProvider()
    try {
      await configurePermissionProject(project.path, model, provider.apiURL)
      await Instance.provide({
        directory: project.path,
        init: InstanceBootstrap,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "Cancellation while streaming" })
          const port = SessionHarnessDriver.open(session.id)
          const controller = new AbortController()
          if (source === "caller") {
            controller.signal.addEventListener("abort", event => event.stopImmediatePropagation(), { once: true })
          }
          const receipt = await port.submit({
            type: "user_turn", text: "Start long-running async turn", model, wait: false,
          }, { signal: controller.signal })
          expect(receipt.detail?.pending).toBe(true)

          using gate = RuntimeExecutionSettlement.acquireSettlementGate()
          try {
            await waitFor(() => provider.promptRequests()[0], 30_000)
            expect((await port.snapshot()).busy).toBe(true)
            const message = `Controlled ${source} cancellation`
            const caller = source === "caller" || source === "empty caller"
            const reason = source === "empty caller" ? new Error() : source === "blank shutdown" ? "  " : new Error(message)
            if (source === "attached caller" || source === "attached waiter" || source === "active handoff") {
              const attached = new AbortController()
              const secondID = Identifier.ascending("message")
              const wait = source !== "attached caller"
              const second = port.submit({
                type: "user_turn", text: "Continue after the first reply", messageID: secondID, model, wait,
              }, { signal: attached.signal })
              if (!wait) expect((await second).detail?.messageID).toBe(secondID)
              await waitFor(() => SessionPromptState.attachedReplyTargets(session.id).includes(secondID))
              if (source === "active handoff") {
                provider.promptRequests()[0]!.release()
                await waitFor(() => provider.promptRequests()[1], 30_000)
              }
              attached.abort(reason)
              if (wait) await expect(withTimeout(second, 5_000, "withdraw attached wait")).rejects.toBe(reason)
              if (source === "active handoff") {
                expect(SessionPromptState.attachedReplyTargets(session.id)).toEqual([secondID])
              }
              const release = setInterval(() => {
                for (const request of provider.promptRequests()) request.release()
              }, 20)
              try {
                await gate.waitForIdle(["session_wake_loop"], 30_000)
                const replies = (await Session.messages({ sessionID: session.id }))
                  .flatMap(({ info }) => info.role === "assistant" ? [[info.parentID, info.finish]] : [])
                expect(replies).toEqual([[Identifier.schema("message").parse(receipt.detail?.messageID), "stop"], [secondID, "stop"]])
              } finally {
                clearInterval(release)
              }
              return
            }
            if (caller) controller.abort(reason)
            else {
              gate.closeAdmission(["session_wake_loop"])
              gate.requestCancellation(["session_wake_loop"], reason)
            }
            await gate.waitForIdle(["session_wake_loop"], 10_000)
            const history = await Session.messages({ sessionID: session.id })
            const reply = history.find(message => message.info.role === "assistant")
            expect(reply?.info).toMatchObject({
              parentID: receipt.detail?.messageID,
              time: { completed: expect.any(Number) },
              error: { name: "MessageAbortedError", data: { cancellation: {
                surface: "harness-user-turn",
                source: caller ? "runtime.prompt_owner" : "process.shutdown",
                targetSessionID: session.id,
                messageID: receipt.detail?.messageID,
                reason: source === "caller" || source === "shutdown" ? message : "The operation was aborted.",
              } } },
            })
            expect((await port.snapshot()).busy).toBe(false)
            if (caller) {
              const next = await port.submit({
                type: "user_turn", text: "Continue with a new input", model, wait: false,
              }, { signal: AbortSignal.timeout(30_000) })
              const request = await waitFor(() => provider.promptRequests()[1])
              request.release()
              await gate.waitForIdle(["session_wake_loop"], 10_000)
              const latest = (await Session.messages({ sessionID: session.id })).at(-1)
              expect(latest?.info).toMatchObject({ role: "assistant", parentID: next.detail?.messageID, finish: "stop" })
              expect(latest?.parts.find(part => part.type === "text")).toMatchObject({ text: "provider reply 2" })
            }
          } finally {
            controller.abort()
            for (const request of provider.promptRequests()) request.release()
          }
        },
      })
    } finally {
      await provider.server.stop(true)
    }
  }, 90_000)
})
