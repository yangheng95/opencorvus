import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { PrimaryAssistantRegistry } from "../../src/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "../../src/agent/session-agent-runtime"
import { CapabilitySearchInput } from "../../src/capability/descriptor"
import { normalizedProviderToolDefinition } from "../../src/capability/reveal-owner"
import * as revealReceipt from "../../src/capability/reveal-receipt"
import { Config } from "../../src/config/config"
import { createTurnToolSurfaceCache } from "../../src/tool/surface-resolver"
import { Identifier } from "../../src/id/id"
import { Instance } from "../../src/project/instance"
import type { Provider } from "../../src/provider/provider"
import { Message, Session } from "../../src/session"
import { SystemPrompt } from "../../src/session/system"
import { Shell } from "../../src/shell/shell"
import { SessionLoop } from "../../src/session/loop"
import { SessionHarnessDriver } from "../../src/session/harness-driver"
import { SessionPrompt } from "../../src/session/prompt"
import { SessionEventLog } from "../../src/session/event-log"
import { MessageStore } from "../../src/session/message-store"
import { SessionProcessor } from "../../src/session/processor"
import { ToolPartRequestTable } from "../../src/session/session.sql"
import { Database, eq } from "../../src/storage/db"
import { resolveTestCapabilityTools } from "../fixture/capability-occurrence"
import { configurePermissionProject, startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "../fixture/memory"

const model = {
  id: "reveal-request-contract",
  providerID: "reveal-request-test",
  name: "Reveal request contract",
  api: { id: "reveal-request-contract", npm: "@ai-sdk/anthropic" },
  options: {},
  limit: { context: 1000000, input: 900000, output: 4096 },
  cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
  capabilities: {
    toolcall: true,
    attachment: false,
    reasoning: false,
    temperature: true,
    input: { text: true, image: false, audio: false, video: false },
    output: { text: true, image: false, audio: false, video: false },
  },
} as Provider.Model

afterEach(resetMemoryDatabase)

async function occurrence(prior?: Session.Info) {
  const config = await Config.get()
  const agent = sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("coding", { config }))
  const session = prior ?? await Session.create({ kind: "assistant", title: "Provider metadata search" })
  const user = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID: session.id,
    role: "user",
    author: "user",
    agent: "coding",
    time: { created: Date.now() },
    model: { providerID: model.providerID, modelID: model.id },
  })
  await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID: session.id,
    messageID: user.id,
    type: "text",
    kind: "user_content",
    text: "Discover the requested file-reading capability.",
  })
  const assistant = Message.Assistant.parse({
    id: Identifier.ascending("message"),
    parentID: user.id,
    sessionID: session.id,
    role: "assistant",
    author: "coding",
    agent: "coding",
    path: { cwd: Instance.directory, root: Instance.worktree },
    cost: 0,
    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    modelID: model.id,
    providerID: model.providerID,
    time: { created: Date.now() },
  })
  const processor = SessionProcessor.create({
    assistantMessage: assistant,
    sessionID: session.id,
    model,
    abort: new AbortController().signal,
    retainAssistantForNextProviderStep: () => true,
  })
  const resolve = () =>
    resolveTestCapabilityTools({ config, model, session, assistant, processor, agent, agentID: "coding", messages: [] })
  const resolved = await resolve()
  return { session, user, assistant, processor, resolved, resolve, config, agent }
}

type Occurrence = Awaited<ReturnType<typeof occurrence>>
type Result = { output: string; title: string; metadata: Record<string, unknown> }

async function executeSearch(
  context: Occurrence,
  callID: string,
  queries: string[],
  metadata: Message.ToolPart["metadata"],
  selection?: Partial<Pick<CapabilitySearchInput, "limit" | "exact_refs" | "auto_reveal">>,
) {
  const params = CapabilitySearchInput.parse({ queries, ...selection })
  const running = await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID: context.session.id,
    messageID: context.assistant.id,
    type: "tool",
    tool: "capability_search",
    callID,
    metadata,
    state: { status: "running", input: params, time: { start: Date.now() } },
  })
  const readRequest = () =>
    Database.use((db) => db.select().from(ToolPartRequestTable).where(eq(ToolPartRequestTable.id, running.id)).get())
  const request = readRequest()
  const options = { toolCallId: callID, messages: [], context: {}, abortSignal: new AbortController().signal }
  const result = (await context.resolved.tools.capability_search!.execute!(params, options)) as Result
  const completed = (await MessageStore.parts(context.assistant.id)).find((part) => part.id === running.id)
  if (completed?.type !== "tool") throw new Error(`Missing persisted search tool ${running.id}`)
  expect(completed).toMatchObject({
    id: running.id,
    sessionID: context.session.id,
    messageID: context.assistant.id,
    tool: "capability_search",
    callID,
    metadata,
    state: {
      status: "completed",
      input: params,
      output: result.output,
      title: "Capability search",
      metadata: result.metadata,
    },
  })
  expect(readRequest()).toEqual(request)
  expect(JSON.parse(result.output).caller).toBe("conversation")
  const receipt = result.metadata[revealReceipt.CAPABILITY_REVEAL_RECEIPT_METADATA_KEY] as {
    occurrence_id: string
    search_call_id: string
    revision: number
  }
  expect(receipt).toMatchObject({ occurrence_id: context.user.id, search_call_id: callID })
  await context.processor.completeRecoveredToolPart({ toolCallID: callID, toolInput: params, output: result })
  expect((await MessageStore.parts(context.assistant.id)).find((part) => part.id === running.id)).toEqual(completed)
  return { params, options, result, completed, request, receipt }
}

test("selecting an extension twice on one surface commits both calls and charges one active definition", async () => {
  await using project = await memoryProject("repeat-exact-selection")
  await Instance.provide({ directory: project.path, fn: async () => {
    const context = await occurrence()
    const core = Object.keys(context.resolved.tools)
    const ref = context.resolved.occurrence.ref("browser_observe")
    const first = await executeSearch(context, "by_name", ["browser_observe"], {})
    const second = await executeSearch(context, "by_ref", [], {}, { exact_refs: [ref] })
    const { active_payload_chars, active_payload_tokens } = JSON.parse(first.result.output)
    expect(second.receipt).toMatchObject({
      prior_revision: 1, revision: 2, active_refs: [ref], active_payload_chars, active_payload_tokens,
      activated: [{ requested_ref: ref, executable_ref: ref, provider_name: "browser_observe" }],
    })
    expect(await context.resolved.tools.capability_search!.execute!(first.params, first.options)).toEqual(first.result)
    const { tools } = await context.resolve()
    expect(Object.keys(tools)).toEqual([...core, "browser_observe"])
    expect(SessionLoop.capabilityProjectionForResolvedTools(tools)).toMatchObject({
      revision: 2, active_payload_chars, active_payload_tokens,
    })
  } })
})

test("streams filter corrections and carries late activations into a precommitted turn and across reopen", async () => {
  await using project = await memoryProject("search-request-loop")
  const model = { providerID: "local-search-loop", modelID: "session-prompt-owner-model" }
  const names = ["browser_act", "browser_observe"]
  const provider = startControlledStreamingProvider({ autoRelease: true, promptToolCalls: [
    { id: "filter", name: "capability_search", arguments: {
      owner_refs: ["tool-registry"], next_owner_kinds: ["load_skill"], product_pillar: "code",
    } },
    { id: "activate", name: "capability_search", arguments: { queries: names } },
  ] })
  try {
    await configurePermissionProject(project.path, model, provider.apiURL)
    const sessionID = await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ browser: { enabled: true } })
      const session = await Session.create({ kind: "assistant", title: "Tool discovery" })
      let queued: Message.WithParts | undefined
      await SessionPrompt.withStepHook(session.id, async ({ turn }) => {
        if (turn !== "continue" || queued) return
        queued = await SessionPrompt.prompt({
          sessionID: session.id, agent: "coding", author: "user", model, noReply: true,
          parts: [{ type: "text", text: "Summarize the available tools separately." }],
        })
      }, () => SessionHarnessDriver.open(session.id).submit({
        type: "user_turn", agent: "coding", model, wait: true, text: "List the browser tools available in this project.",
      }))
      expect(queued?.info).toMatchObject({ role: "user", pendingDelivery: true })
      const queuedID = queued!.info.id
      const delivered = await SessionPrompt.loop({ sessionID: session.id, reply_to_message_id: queuedID })
      expect(delivered.info).toMatchObject({ role: "assistant", parentID: queuedID, finish: "stop" })
      return session.id
    } })
    await Instance.disposeAll()
    await Database.awaitEffectIdle(10_000)
    Database.close()
    await Instance.provide({ directory: project.path, fn: async () => {
      await SessionHarnessDriver.open(sessionID).submit({
        type: "user_turn", agent: "coding", model, wait: true, text: "Confirm the last summary.",
      })
      const requests = provider.promptRequests().map(request => request.body as {
        messages: { role: string; tool_call_id?: string; content: string }[]
        tools: { function: { name: string } }[]
      })
      const history = await Session.messages({ sessionID })
      const parts = history.flatMap(message => message.parts).filter(part => part.type === "tool")
      expect(parts.map(part => part.callID)).toEqual(["filter", "activate"])
      const queued = history.findIndex((row, index) => index > 0 && row.info.role === "user")
      const late = history.findIndex(row => row.info.id === parts[1]!.messageID)
      expect(queued).toBeGreaterThan(0)
      expect(late).toBeGreaterThan(queued)
      expect(history[late]!.info).toMatchObject({ parentID: history[0]!.info.id })
      const outputs = parts.map((part, index) => {
        if (part.state.status !== "completed") throw new Error(`Incomplete search ${part.callID}`)
        const sent = requests[index + 1]!.messages.find(item => item.tool_call_id === part.callID)
        expect(sent?.content).toBe(part.state.output)
        return JSON.parse(part.state.output)
      })
      expect(outputs[0].filter_diagnostic).toMatchObject({
        code: "incompatible_structural_filters", requested_kinds: [], compatible_next_owner_kinds: ["call_tool"],
      })
      expect(outputs[1].active_refs.map((ref: { local_ref: string }) => ref.local_ref)).toEqual(names)
      const surfaces = requests.map(request => request.tools.map(tool => tool.function.name))
      expect(surfaces[2]).toEqual([...surfaces[1]!, ...names])
      expect(surfaces[3]).toEqual(surfaces[2])
      expect(surfaces[4]).toEqual(surfaces[2])
    } })
  } finally {
    provider.server.stop(true)
  }
}, 120_000)

test("one search loads a combined native tool set and preserves the whole receipt", async () => {
  await using project = await memoryProject("combined-native-discovery")
  await Instance.provide({ directory: project.path, fn: async () => {
    const context = await occurrence()
    const base = Object.keys(context.resolved.tools)
    const queries = [
      "browser_act", "browser_eval", "browser_observe", "browser_session",
      "computer_act", "computer_discover", "computer_observe", "computer_session",
    ]
    using reduce = spyOn(revealReceipt, "reduceCapabilityRevealCandidate")
    const { params, result } = await executeSearch(context, "call_native_set", queries, {})
    expect(reduce.mock.calls.map(([candidate]) => candidate.activated.length)).toEqual([8, 8])
    expect(params.limit).toBe(8)
    const visible = JSON.parse(result.output)
    expect(visible.search_window.returned_count).toBe(8)
    expect(visible.active_refs.map((ref: { local_ref: string }) => ref.local_ref)).toEqual(queries)
    expect(Object.keys((await context.resolve()).tools)).toEqual([...base, ...queries])
    expect(CapabilitySearchInput.parse({ exact_refs: visible.active_refs }).limit).toBe(8)
    expect(CapabilitySearchInput.parse({ queries, limit: 3 }).limit).toBe(3)
    expect(CapabilitySearchInput.parse({ queries: ["browser"] }).limit).toBe(5)
  } })
})

test("opted-in fuzzy matches join an exact activation in the same receipt", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const context = await occurrence()
    const base = Object.keys(context.resolved.tools)
    const { result } = await executeSearch(context, "call_mixed", ["browser_observe", "browser_ac"], {}, {
      limit: 2, auto_reveal: true,
    })
    const visible = JSON.parse(result.output)
    expect(visible.active_refs.map((ref: { local_ref: string }) => ref.local_ref)).toEqual(["browser_observe", "browser_act"])
    expect(visible.tool_budget.added.count).toBe(2)
    expect(Object.keys((await context.resolve()).tools)).toEqual([...base, "browser_observe", "browser_act"])
  } })
})

test("name queries activate only the requested tool and fuzzy browsing preserves the inherited budget", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const context = await occurrence()
    const core = Object.keys(context.resolved.tools)
    await executeSearch(context, "call_observe", ["browser_observe"], {})
    const updated = await context.resolve()
    expect(Object.keys(updated.tools)).toEqual([...core, "browser_observe"])
    context.resolved = updated
    const { result } = await executeSearch(context, "call_browse", ["browser"], {})
    context.resolved = await context.resolve()
    expect(Object.keys(context.resolved.tools)).toEqual([...core, "browser_observe"])
    const { results, active_refs } = JSON.parse(result.output)
    expect(active_refs.map((ref: { local_ref: string }) => ref.local_ref)).toEqual(["browser_observe"])
    const selected = results.find((entry: { ref: { local_ref: string } }) => entry.ref.local_ref === "browser_act")
    expect(selected).toMatchObject({ availability: "visible", ref: { local_ref: "browser_act" } })
    await executeSearch(context, "call_selected", [], {}, { exact_refs: [selected.ref], auto_reveal: false })
    expect(Object.keys((await context.resolve()).tools)).toEqual([...core, "browser_observe", "browser_act"])
  } })
}, 30_000)

test("import and fork preserve a completed search under the destination project's current grants", async () => {
  await using source = await memoryProject("reveal-export")
  await using target = await memoryProject("reveal-import")
  const { jsonl, receipt, base } = await Instance.provide({
    directory: source.path,
    fn: async () => {
      const first = await occurrence()
      const base = Object.keys(first.resolved.tools)
      const { receipt } = await executeSearch(first, "call_across_projects", ["browser_observe"], {})
      return { jsonl: await SessionEventLog.exportJsonl(first.session.id), receipt, base }
    },
  })
  await Instance.provide({
    directory: target.path,
    fn: async () => {
      const imported = await Session.create({ kind: "assistant", title: "Imported search" })
      await SessionEventLog.importJsonl(imported.id, jsonl)
      Database.close()
      const fork = await Session.fork({ sessionID: imported.id })
      for (const copy of [imported, fork]) {
        const [user, assistant] = await Session.messages({ sessionID: copy.id })
        expect(assistant!.parts).toContainEqual(expect.objectContaining({
          tool: "capability_search",
          state: expect.objectContaining({
            metadata: expect.objectContaining({
              [revealReceipt.CAPABILITY_REVEAL_RECEIPT_METADATA_KEY]: { ...receipt, occurrence_id: user!.info.id },
            }),
          }),
        }))
        expect(Object.keys((await occurrence(copy)).resolved.tools)).toEqual([...base, "browser_observe"])
      }
      await Config.updateProjectPatch({ browser: { enabled: false } })
      expect(Object.keys((await occurrence(imported)).resolved.tools)).toEqual(base)
      await Config.updateProjectPatch({ browser: { enabled: true } })
      expect(Object.keys((await occurrence(imported)).resolved.tools)).toEqual([...base, "browser_observe"])
    },
  })
}, 60_000)

test("same-input replay and subsequent searches account for currently bound tools after grants or settings change", async () => {
  await using project = await memoryProject("live-occurrence-replay")
  await Instance.provide({ directory: project.path, fn: async () => {
    const context = await occurrence()
    const { session, agent, processor, user } = context
    const core = Object.keys(context.resolved.tools)
    const grants = context.resolved.occurrence.grants
    const cache = createTurnToolSurfaceCache()
    const names = ["browser_session", "computer_session"]
    const first = await executeSearch(context, "call_both", names, {})
    const checkStep = async (
      expected: string[],
      revision: number,
      harnessGrants = grants,
      switches?: Record<string, boolean>,
    ) => {
      const tools = await SessionLoop.resolveTools({
        session, agent, agentID: "coding", processor, model, messages: [], config: await Config.get(),
        occurrenceID: user.id, harnessGrants, surfaceCache: cache, tools: switches,
      })
      expect(Object.keys(tools)).toEqual([...core, ...expected])
      const projection = SessionLoop.capabilityProjectionForResolvedTools(tools)!
      const actual = revealReceipt.capabilityRevealBaseDefinitions(
        Object.entries(tools).map(([name, tool]) => normalizedProviderToolDefinition(name, tool)),
      )
      expect(projection.active_refs.map((ref) => ref.local_ref).sort()).toEqual([...core, ...expected].sort())
      expect(projection).toMatchObject({
        revision, active_payload_chars: actual.payloadChars, active_payload_tokens: actual.payloadTokens,
      })
      context.resolved.tools = tools
      return actual
    }
    await checkStep(names, 1)
    await checkStep(["computer_session"], 1, {
      ...grants, grants: grants.grants.filter((grant) => grant.ref.local_ref !== "browser_session"),
    })
    await checkStep(["browser_session"], 1, grants, { computer_session: false })
    await Config.updateProjectPatch({ browser: { enabled: false } })
    const narrowed = await checkStep(["computer_session"], 1)
    const next = await executeSearch(context, "call_refresh", ["read"], {})
    expect(JSON.parse(next.result.output)).toMatchObject({
      reveal_revision: 2,
      active_refs: [{ local_ref: "computer_session" }],
      active_payload_chars: narrowed.payloadChars,
      active_payload_tokens: narrowed.payloadTokens,
    })
    expect(await context.resolved.tools.capability_search!.execute!(first.params, first.options)).toEqual(first.result)
    await Config.updateProjectPatch({ browser: { enabled: true } })
    cache.clear()
    Database.close()
    await checkStep(names, 2)
  } })
}, 60_000)

test("cached session tools follow the current native settings and declared shell on each step", async () => {
  await using project = await memoryProject("live-native-settings")
  await Instance.provide({ directory: project.path, fn: async () => {
    const current = await occurrence()
    const { session, agent, processor, user } = current
    const core = Object.keys(current.resolved.tools)
    const cache = createTurnToolSurfaceCache()
    const names = ["browser_session", "computer_session"]
    await executeSearch(current, "call_native", names, {})
    const resolve = async () => {
      const config = await Config.get()
      const tools = await SessionLoop.resolveTools({
        session, agent, agentID: "coding", processor, model, messages: [], config,
        occurrenceID: user.id, harnessGrants: current.resolved.occurrence.grants, surfaceCache: cache,
      })
      const [environment] = await SystemPrompt.environment(model, { sessionID: session.id, config })
      return { tools, environment }
    }
    const initial = await resolve()
    expect(Object.keys(initial.tools)).toEqual([...core, ...names])
    expect(initial.tools.bash!.description).toContain(Shell.acceptable())
    await Config.updateProjectPatch({ sandbox: { mode: "read-only" } })
    const restricted = await resolve()
    expect(Object.keys(restricted.tools)).toEqual([...core, ...names])
    const shell = process.platform === "win32"
      ? path.join(process.env.SystemRoot!, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
      : Shell.acceptable()
    expect(restricted.tools.bash!.description).toContain(shell)
    expect(restricted.environment).toContain(`Shell: ${shell}`)
    await Config.updateProjectPatch({ browser: { enabled: false }, computer: { enabled: false } })
    expect(Object.keys((await resolve()).tools)).toEqual(core)
    for (const [name, code] of [["browser_session", "BROWSER_DISABLED"], ["computer_session", "COMPUTER_DISABLED"]] as const) {
      await expect(initial.tools[name]!.execute!({ action: "status" }, {
        toolCallId: Identifier.ascending("call"), messages: [], context: {}, abortSignal: new AbortController().signal,
      })).rejects.toMatchObject({ data: { code } })
    }
    await Config.updateProjectPatch({
      browser: { enabled: true }, computer: { enabled: true }, sandbox: { mode: "workspace-write" },
    })
    const restored = await resolve()
    expect(Object.keys(restored.tools)).toEqual([...core, ...names])
    expect(restored.tools.bash!.description).toBe(initial.tools.bash!.description)
  } })
}, 30_000)

test("a live conversation monotonically carries forward revealed tools in activation order across inputs under current grants and switches", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const first = await occurrence()
      const core = Object.keys(first.resolved.tools)
      await executeSearch(first, "call_browser", ["browser_act", "browser_observe", "browser_session"], {
        openai: { itemId: "fc_browser" },
      }, { limit: 3 })
      const active = await first.resolve()
      const names = Object.keys(active.tools)
      expect(names.slice(core.length)).toEqual(["browser_act", "browser_observe", "browser_session"])
      const next = await occurrence(first.session)
      const messages = await Promise.all([first.user, first.assistant, next.user].map((item) =>
        MessageStore.get({ sessionID: first.session.id, messageID: item.id })))
      const cache = createTurnToolSurfaceCache()
      const resolve = (opts?: { tools?: Record<string, boolean>; grants?: typeof next.resolved.occurrence.grants; history?: typeof messages }) =>
        SessionLoop.resolveTools({
          agent: next.agent,
          agentID: "coding",
          model,
          session: next.session,
          processor: next.processor,
          messages: opts?.history ?? messages,
          config: next.config,
          tools: opts?.tools,
          harnessGrants: opts?.grants ?? next.resolved.occurrence.grants,
          occurrenceID: next.user.id,
          surfaceCache: cache,
        })
      // Turn 2 preserves exact Byte-0 wire order & payload size monotonically without requiring a live browser session or re-searching.
      const continued = await resolve()
      expect(Object.keys(continued)).toEqual(names)
      const projection = SessionLoop.capabilityProjectionForResolvedTools(continued)!
      expect(projection.occurrence_id).toBe(next.user.id)
      expect(projection.revision).toBe(0)
      expect(projection.active_refs.map((ref) => ref.local_ref)).toContain("browser_act")
      expect(projection.active_payload_chars).toBe(SessionLoop.capabilityProjectionForResolvedTools(active.tools)!.active_payload_chars)
      // Live per-message switches and live Harness grant revocation still narrow carried-forward tools immediately.
      expect(Object.keys(await resolve({ tools: { browser_act: false } }))).toEqual([...core, "browser_observe", "browser_session"])
      const withoutBrowserActGrants = {
        ...next.resolved.occurrence.grants,
        grants: next.resolved.occurrence.grants.grants.filter((grant) => grant.ref.local_ref !== "browser_act"),
      }
      expect(Object.keys(await resolve({ grants: withoutBrowserActGrants }))).toEqual([...core, "browser_observe", "browser_session"])
      // A shorter model context keeps the durable reveal order under the current grants.
      cache.clear()
      expect(Object.keys(await resolve({ history: [messages[2]!] }))).toEqual(names)
    },
  })
}, 30_000)

test("the durable search history determines inherited tools across stale context, cache reuse and reopen", async () => {
  await using project = await memoryProject("retire-search-history")
  await Instance.provide({ directory: project.path, fn: async () => {
    const first = await occurrence()
    const core = Object.keys(first.resolved.tools)
    await executeSearch(first, "load_observer", ["browser_observe"], {})
    const second = await occurrence(first.session)
    await executeSearch(second, "load_session", ["browser_session"], {})
    expect(Object.keys((await first.resolve()).tools)).toEqual([...core, "browser_observe"])
    const turn = await occurrence(first.session)
    const { session, agent, processor, user, config } = turn
    const cache = createTurnToolSurfaceCache()
    const snapshot = await Session.messages({ sessionID: session.id })
    const resolve = async (messages: Message.WithParts[]) => Object.keys(await SessionLoop.resolveTools({
      session, agent, agentID: "coding", processor, model, messages, config, surfaceCache: cache,
      occurrenceID: user.id, harnessGrants: turn.resolved.occurrence.grants,
    }))
    expect(await resolve(snapshot)).toEqual([...core, "browser_observe", "browser_session"])
    await Session.removeMessage({ sessionID: session.id, messageID: first.assistant.id })
    const remaining = [...core, "browser_session"]
    expect(await resolve(await Session.messages({ sessionID: session.id }))).toEqual(remaining)
    cache.clear()
    expect(await resolve(snapshot)).toEqual(remaining)
    Database.close()
    cache.clear()
    expect(await resolve([])).toEqual(remaining)
  } })
}, 60_000)

test("metadata-bearing search commits its current request, current projection and exact replay after process restart", async () => {
  await using project = await memoryProject("reveal-metadata-restart")
  const statePath = path.join(project.path, "metadata-replay.json")
  let expectedParts: Message.Part[] = []
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const context = await occurrence()
      const first = await executeSearch(context, "call_metadata_one", [], { openai: { itemId: "fc_metadata_one" } })
      expect(first.receipt.revision).toBe(1)
      const second = await executeSearch(context, "call_metadata_two", ["webfetch"], {
        openai: { itemId: "fc_metadata_two", diagnostic: { source: "provider" } },
      })
      expect(second.receipt.revision).toBe(2)
      const rebuilt = await context.resolve()
      expect(SessionLoop.capabilityProjectionForResolvedTools(rebuilt.tools)).toMatchObject({
        occurrence_id: context.user.id,
        revision: 2,
        harness_projection_hash: rebuilt.occurrence.harnessProjection.projection_hash,
        catalog_revision: rebuilt.occurrence.liveCatalog.snapshot.catalog_revision,
      })
      expect(await rebuilt.tools.capability_search!.execute!(first.params, first.options)).toEqual(first.result)
      expectedParts = (await MessageStore.parts(context.assistant.id)).filter((part) => part.type === "tool")
      expect(expectedParts).toEqual([first.completed, second.completed])
      await fs.writeFile(
        statePath,
        JSON.stringify({
          sessionID: context.session.id,
          assistantID: context.assistant.id,
          userID: context.user.id,
          callID: first.options.toolCallId,
          params: first.params,
          model,
        }),
      )
    },
  })
  await Instance.disposeAll()
  // Existing backend replay fixture uses a controlled stream to re-deliver the
  // actual persisted call. This is a process recovery contract, not Provider E2E.
  const child = Bun.spawn(
    [process.execPath, "test/fixture/capability-search-processor-replay-worker.ts", project.path, statePath],
    { cwd: path.resolve(import.meta.dir, "../.."), env: { ...process.env }, stdout: "pipe", stderr: "pipe" },
  )
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  expect(exitCode, stderr).toBe(0)
  const marker = stdout.split(/\r?\n/).find((line) => line.startsWith("CAPABILITY_SEARCH_REPLAY="))
  if (!marker) throw new Error(`Replay worker returned no result: ${stdout}`)
  expect(JSON.parse(marker.slice("CAPABILITY_SEARCH_REPLAY=".length))).toEqual({ parts: expectedParts })
}, 120000)

test("parallel projects retain each exact metadata-bearing request with the same provider call ID", async () => {
  await using left = await memoryProject("reveal-metadata-left")
  await using right = await memoryProject("reveal-metadata-right")
  const results = await Promise.all(
    [left, right].map((project, index) =>
      Instance.provide({
        directory: project.path,
        fn: async () => {
          const context = await occurrence()
          const metadata = {
            provider: { itemId: `item_project_${index}`, nested: { ordinal: index, tags: ["request", "annotation"] } },
          }
          const completed = await executeSearch(context, "call_shared_between_projects", [], metadata)
          expect(completed.receipt.revision).toBe(1)
          return {
            projectID: Instance.project.id,
            sessionID: context.session.id,
            messageID: context.assistant.id,
            partID: completed.completed!.id,
            metadata,
            output: completed.result.output,
          }
        },
      }),
    ),
  )
  expect(new Set(results.map((result) => result.projectID)).size).toBe(2)
  expect(new Set(results.map((result) => result.sessionID)).size).toBe(2)
  for (const [index, project] of [left, right].entries()) {
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const expected = results[index]!
        const message = await MessageStore.get({ sessionID: expected.sessionID, messageID: expected.messageID })
        expect(Instance.project.id).toBe(expected.projectID)
        expect(message.parts.find((part) => part.id === expected.partID)).toMatchObject({
          sessionID: expected.sessionID,
          metadata: expected.metadata,
          state: { status: "completed", output: expected.output },
        })
      },
    })
  }
}, 120000)
