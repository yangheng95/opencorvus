import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { handleMcpAppHostRequest } from "@/interactive-artifact/mcp-app-host"
import { createMcpAppToolLifecycle } from "@/interactive-artifact/mcp-app-lifecycle"
import { findInteractiveArtifact } from "@/interactive-artifact/persist"
import { MCP } from "@/mcp"
import { mcpConfigDigest } from "@/mcp/identity"
import { PermissionAuthority } from "@/permission/authority"
import { readPermissionRequestFacts } from "@/permission/ledger-facts"
import { Instance } from "@/project/instance"
import { collectLoopState } from "@/runtime/agent-loop"
import { Message, Session } from "@/session"
import { SessionCompaction } from "@/session/compaction"
import { CompactionRetainedUsers } from "@/session/compaction-retained-users"
import { createCompactionTranscript } from "@/session/compaction-transcript"
import { SessionEventLog } from "@/session/event-log"
import { MessageStore } from "@/session/message-store"
import { SessionPrompt } from "@/session/prompt"
import { SessionPromptState } from "@/session/prompt/state"
import { Database, sql } from "@/storage/db"
import { assistantOccurrence } from "./fixture/mcp-app"
import { startControlledStreamingProvider, writeControlledProject } from "./fixture/controlled-streaming-provider"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"
import { toolSchemaModel } from "./fixture/tool-schema-model"

afterEach(resetMemoryDatabase)

type App = { sessionID: string; artifactID: string }
const model = toolSchemaModel("test-model")

function context(app: App, text?: string) {
  return handleMcpAppHostRequest({
    ...app, request: { method: "ui/update-model-context", params: { content: text ? [{ type: "text", text }] : [] } },
  })
}

function call(app: App, value: string) {
  return handleMcpAppHostRequest({
    ...app, request: { method: "tools/call", params: { name: "echo", arguments: { value } } },
  })
}

async function publish(initial?: string) {
  const state = path.join(Instance.directory, "state.json")
  const log = path.join(Instance.directory, "calls.jsonl")
  await fs.writeFile(state, JSON.stringify({ version: 1 }))
  const server = {
    type: "local" as const, timeout: 10_000,
    command: [process.execPath, path.join(import.meta.dir, "fixture/search-native-mcp-server.mjs"), state, log],
  }
  await Config.updateProjectPatch({ permission_mode: "ask", mcp: { local: server } })
  const connection = { serverID: "local", configDigest: mcpConfigDigest("local", server) }
  const tool = await MCP.withAppClient(connection, async client => (await client.listTools()).tools[0]!)
  const { session, assistant } = await assistantOccurrence()
  const owner = { sessionID: session.id, messageID: assistant.id }
  const lifecycle = createMcpAppToolLifecycle({
    ...owner, authority: { kind: "configured" }, binding: { ...connection, tool, resourceURI: "ui://echo" },
  })
  const input = { value: "render" }
  const record = await lifecycle.input("publication", input)
  const app = { sessionID: session.id, artifactID: record.id }
  await lifecycle.complete("publication", input, { content: [{ type: "text", text: "ready" }] })
  await Session.updatePart({
    ...owner, type: "tool", id: Identifier.ascending("part"), callID: "publication", tool: "local_echo",
    state: { status: "completed", input, title: "echo", output: "ready", metadata: {}, time: Message.completedToolTime(Date.now()) },
  })
  if (initial) await context(app, initial)
  await Session.updateMessage({ ...assistant, finish: "stop", time: { ...assistant.time, completed: Date.now() } })
  return { app, assistant, log }
}

function publicationBytes(id: string) {
  return Database.transaction(db => ({
    message: db.get(sql`SELECT * FROM message WHERE id = ${id}`),
    parts: db.all(sql`SELECT * FROM part WHERE message_id = ${id} ORDER BY id`),
    artifact: db.get(sql`SELECT * FROM interactive_artifact WHERE message_id = ${id}`),
    requests: db.all(sql`SELECT * FROM tool_part_request WHERE message_id = ${id} ORDER BY id`),
    outcomes: db.all(sql`SELECT o.* FROM tool_part_outcome o JOIN tool_part_request r ON r.id = o.request_part_id
      WHERE r.message_id = ${id} ORDER BY o.id`),
  }))
}

function contextTexts(messages: Message.WithParts[]) {
  return messages.flatMap(row => row.parts.flatMap(part =>
    part.type === "text" && part.source === "mcp_app" ? [part.text] : []))
}

async function reopen() {
  await Database.awaitEffectIdle(60_000)
  Database.close()
}

test("completed publication admits independent App permissions and durable tool outcomes through the bound server", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { app, assistant, log } = await publish()
    const sealed = publicationBytes(assistant.id)
    const requests: PermissionAuthority.Request[] = []
    const stop = Bus.subscribe(PermissionAuthority.Event.Asked, async ({ properties }) => {
      requests.push(properties)
      await PermissionAuthority.reply({
        requestID: properties.id, actorID: "reviewer", decision: requests.length === 3 ? "deny" : "allow_once",
        autoReply: false,
      })
    })
    try {
      for (const value of ["one", "two"]) {
        expect(await call(app, value)).toEqual({ content: [{ type: "text", text: "executed-v1" }] })
      }
      expect(requests.map(request => request.providerKind)).toEqual(["mcp_app", "mcp_app"])
      const denied = await call(app, "three").catch((error: unknown) => error)
      expect(denied).toBeInstanceOf(PermissionAuthority.RejectedError)
    } finally {
      stop()
    }
    expect(new Set(requests.map(request => request.messageID)).size).toBe(3)
    expect(new Set(requests.map(request => request.toolCallID)).size).toBe(3)
    await reopen()
    const rows = await Session.messages({ sessionID: app.sessionID })
    const interactions = rows.filter(row => row.info.author === "mcp_app")
    expect(interactions.map(row => row.info.id)).toEqual(requests.map(request => request.messageID))
    for (const [index, request] of requests.entries()) {
      const success = index < 2
      const facts = Database.use(db => readPermissionRequestFacts(db, request.id))
      expect(facts).toMatchObject({
        request: { providerKind: "mcp_app", providerID: "local", sessionID: app.sessionID },
        decision: success ? "allow_once" : "deny", retirement: { event_type: "stale" },
        ...(success ? { outcome: { event_type: "execution_succeeded" } } : {}),
      })
      expect(interactions[index]).toMatchObject({
        info: { role: "user", author: "mcp_app", extra: { method: "tools/call", sourceArtifactID: app.artifactID } },
        parts: [{
          messageID: request.messageID, callID: request.toolCallID, type: "tool", tool: "local_echo",
          metadata: { origin: "mcp-app", mcpToolCallID: "publication", serverID: "local" },
          state: { input: { value: ["one", "two", "three"][index] },
            ...(success ? { status: "completed", output: "executed-v1" } : { status: "error" }) },
        }],
      })
    }
    const calls = (await fs.readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line))
    expect(calls.filter(row => row.event === "tools_call").map(row => row.params.arguments)).toEqual([
      { value: "one" }, { value: "two" },
    ])
    const projection = await Message.toModelProjection(rows, model)
    expect([...projection.toolResults.values()].map(item => item.part.callID)).toEqual(["publication"])
    const view = await Message.compactedHistory(MessageStore.stream(app.sessionID))
    expect(collectLoopState(view.messages).lastUser.id).toBe(assistant.parentID)
    expect(MessageStore.latestPosition(app.sessionID, "user")?.id).toBe(assistant.parentID)
    const transcript = createCompactionTranscript(rows).render({ system: [], promptText: "Summarize", maxTokens: 20_000 })
    expect(transcript.fits).toBe(true)
    for (const request of requests) expect(JSON.stringify(transcript.messages)).toContain(request.toolCallID)
    const archive = await SessionEventLog.exportJsonl(app.sessionID)
    const exported = JSON.parse(archive.split("\n")[0]!).payload._rollout_hydration.messages
    for (const [index, request] of requests.entries()) {
      expect(exported).toContainEqual(expect.objectContaining({
        id: request.messageID, data: expect.objectContaining({ author: "mcp_app" }),
        tool_requests: [expect.objectContaining({
          data: expect.objectContaining({ callID: request.toolCallID }),
          outcome: expect.objectContaining({
            data: expect.objectContaining(index < 2 ? { outcome: "completed", output: "executed-v1" } : { outcome: "failed" }),
          }),
        })],
      }))
    }
    const fork = await Session.fork({ sessionID: app.sessionID })
    const copied = await Session.messages({ sessionID: fork.id })
    const snapshot = copied.flatMap(row => row.parts).find(part => part.type === "interactive-artifact")!
    expect(copied.filter(row => row.info.author === "mcp_app")).toMatchObject(requests.map(request => ({
      info: { extra: { sourceArtifactID: snapshot.artifactID } },
      parts: [{ callID: request.toolCallID, state: { status: request === requests[2] ? "error" : "completed" } }],
    })))
    expect(publicationBytes(assistant.id)).toEqual(sealed)
  } })
})

test("a streamed reply, side chat and compaction checkpoint keep App evidence separate from the next input", async () => {
  await using project = await memoryDirectory()
  const provider = startControlledStreamingProvider({ autoRelease: true })
  const target = { providerID: "app-interaction-provider", modelID: "session-prompt-owner-model" }
  try {
    await writeControlledProject(project.path, target, provider.apiURL)
    await Instance.provide({ directory: project.path, fn: async () => {
      const { app, assistant } = await publish("original selection")
      const sealed = publicationBytes(assistant.id)
      const { sessionID } = app
      await Config.updateProjectPatch({ permission_mode: "full_access", compaction: { tail_turns: 0 } })
      await call(app, "review")
      await context(app, "selected invoice 204")
      const selection = (await Session.messages({ sessionID })).at(-1)!
      const text = "Review the selected invoice."
      try {
        const reply = await SessionPrompt.prompt({
          sessionID, agent: "chat", author: "user", model: target, parts: [{ type: "text", text }],
        })
        const input = (await Session.messages({ sessionID })).at(-2)!
        expect(input.parts).toContainEqual(expect.objectContaining({ type: "text", text }))
        expect(reply.info).toMatchObject({ finish: "stop", acceptedInputMessageIDs: [input.info.id] })
        const prompts = provider.promptRequests()
        expect(prompts.map(row => JSON.stringify(row.body).split("selected invoice 204").length - 1)).toEqual([1])
      } finally {
        await SessionPromptState.release(sessionID, project.path)
      }
      const side = await Session.fork({ sessionID, purpose: "side-chat" })
      const rows = await Session.messages({ sessionID: side.id })
      const snapshot = rows.flatMap(row => row.parts).find(part => part.type === "interactive-artifact")!
      expect(rows.filter(row => row.info.author === "mcp_app")).toMatchObject([
        { info: { extra: { sourceArtifactID: snapshot.artifactID } }, parts: [{ type: "tool", state: { output: "executed-v1" } }] },
        { info: { extra: { sourceArtifactID: snapshot.artifactID } }, parts: [{ type: "text", source: "mcp_app" }] },
      ])
      await context({ sessionID: side.id, artifactID: snapshot.artifactID }, "side selection")
      expect(contextTexts(await Message.filterCompacted(MessageStore.stream(side.id)))).toEqual(["[MCP App context: echo]\nside selection"])
      const parentID = MessageStore.latestPosition(sessionID, "user")!.id
      const checkpoint = await SessionCompaction.process({
        parentID, sessionID, model: target, auto: false, abort: AbortSignal.timeout(40_000),
      })
      if (checkpoint.status !== "completed") throw checkpoint.error
      await reopen()
      const compacted = await Message.filterCompacted(MessageStore.stream(sessionID))
      expect(compacted.map(row => row.info.id)).toContain(checkpoint.summaryMessageID)
      expect(contextTexts(compacted)).toEqual(["[MCP App context: echo]\nselected invoice 204"])
      await context(app, "selected invoice 205")
      expect(contextTexts(await Message.filterCompacted(MessageStore.stream(sessionID)))).toEqual(["[MCP App context: echo]\nselected invoice 205"])
      await context(app)
      const history = await Session.messages({ sessionID })
      const retained = CompactionRetainedUsers.select({
        chronological: history, cutoffMessageID: history.at(-1)!.info.id, alreadyIncludedIDs: new Set(),
      })
      expect(retained.map(row => row.info.id)).toEqual([parentID])
      expect(await MessageStore.parts(selection.info.id)).toEqual(selection.parts)
      expect(publicationBytes(assistant.id)).toEqual(sealed)
    } })
  } finally {
    await provider.server.stop(true)
  }
})

test("App context replaces one live Part, survives restart and clears independently on a fork", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { app, assistant } = await publish("initial")
    const sealed = publicationBytes(assistant.id)
    await context(app, "second")
    const live = (await Session.messages({ sessionID: app.sessionID })).at(-1)!
    await Config.updateProjectPatch({ permission_mode: "full_access" })
    await call(app, "refresh")
    await context(app, "third")
    await context(app, "third")
    await reopen()
    expect(await MessageStore.parts(live.info.id)).toMatchObject([
      { id: live.parts[0]!.id, type: "text", kind: "context", source: "mcp_app", text: "[MCP App context: echo]\nthird" },
    ])
    const active = (sessionID: string) => Message.filterCompacted(MessageStore.stream(sessionID))
    const current = ["[MCP App context: echo]\nthird"]
    expect(contextTexts(await active(app.sessionID))).toEqual(current)
    const fork = await Session.fork({ sessionID: app.sessionID })
    const rows = await active(fork.id)
    const snapshot = rows.flatMap(row => row.parts).find(part => part.type === "interactive-artifact")!
    const target = { sessionID: fork.id, artifactID: snapshot.artifactID }
    expect(new Set([target.artifactID, app.artifactID]).size).toBe(2)
    expect(findInteractiveArtifact({ ...target, projectID: Instance.project.id })).toMatchObject({
      messageID: snapshot.messageID, mcpToolCallID: "publication",
    })
    expect(contextTexts(rows)).toEqual(current)
    await context(target, "fork selection")
    expect(contextTexts(await active(fork.id))).toEqual(["[MCP App context: echo]\nfork selection"])
    await context(target)
    await reopen()
    expect(contextTexts(await active(fork.id))).toEqual([])
    expect(contextTexts(await active(app.sessionID))).toEqual(current)
    expect(publicationBytes(assistant.id)).toEqual(sealed)
  } })
})
