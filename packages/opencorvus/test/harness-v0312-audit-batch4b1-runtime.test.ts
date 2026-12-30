import { afterEach, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { CONVERSATION_AGENT_ACTIVITY_LIMIT } from "@opencorvus-ai/transport-protocol"
import { inspectElement } from "@/browser-use/devtools"
import { BrowserExtensionRelay, type RelaySocketOwner } from "@/browser-use/extension-relay"
import { BrowserInspectElementInput, BrowserInspectResult } from "@/browser-use/protocol"
import { createRightSidebarConversationSession } from "@/chat/session"
import { Config } from "@/config/config"
import { Global } from "@/global"
import { Identifier } from "@/id/id"
import { closeMissionExecutionOperation } from "@/mission/execution-closure"
import { ensureMissionSession } from "@/mission/session"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { createGitCommitPlumbing, GenomeRepository } from "@/rsi/genome-repo"
import { RsiOperationStore } from "@/rsi/operation-store"
import { RsiOperationTable } from "@/rsi/rsi.sql"
import { AutomationService } from "@/scheduler/automation-service"
import { executeScheduleToolInput, normalizeScheduleToolInputForDigest, ScheduleToolParameters } from "@/scheduler/schedule-operation"
import { recoverScheduledToolPart } from "@/scheduler/tool-recovery"
import { ConversationAbortTarget, retainNativeControlPeer } from "@/server/native-control-peer"
import { BrowserExtensionRoutes } from "@/server/routes/browser-extension"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { SessionInbox } from "@/session/inbox"
import { SessionInboxRunner } from "@/session/inbox-runner"
import { MessageStore } from "@/session/message-store"
import { SessionPrompt } from "@/session/prompt"
import { SessionPromptState } from "@/session/prompt/state"
import { PartTable } from "@/session/session.sql"
import { publishSessionStatus } from "@/session/status-publication"
import { Database, eq } from "@/storage/db"
import { Tool } from "@/tool/tool"
import { Truncate } from "@/tool/truncation"
import { WebFetchTool } from "@/tool/webfetch"
import { writeControlledProject } from "./fixture/controlled-streaming-provider"
import { copyFixtureGit, runFixtureGit } from "./fixture/fixture"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"
import { persistedToolInput } from "./fixture/schedule-request"
import { holdPromptOwner } from "./fixture/session-prompt-owner"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
})

for (const auto of [false, true]) {
  test(`F-135 provider overflow with compaction.auto=${auto}`, async () => {
    await using project = await memoryDirectory()
    const model = { providerID: "audit-local", modelID: "audit-stream" }
    let content = "Observed inventory item. ".repeat(100)
    let rejectNext = false
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      async fetch(request) {
        await request.text()
        if (rejectNext) {
          rejectNext = false
          return Response.json({ error: {
            type: "invalid_request_error", code: "context_length_exceeded", message: "maximum context length exceeded",
          } }, { status: 400 })
        }
        const event = (delta: object, finish_reason: "stop" | null) =>
          `data: ${JSON.stringify({
            id: "audit", model: model.modelID, created: 1, object: "chat.completion.chunk",
            choices: [{ index: 0, delta, finish_reason }],
          })}\n\n`
        return new Response(event({ role: "assistant", content }, null) +
          event({}, "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
      },
    })
    try {
      await writeControlledProject(project.path, model, `${server.url}v1`)
      await Instance.provide({ directory: project.path, fn: async () => {
        await Config.updateProjectPatch({ snapshot: false, compaction: { auto }, experimental: { memory: { enabled: false } } })
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Review inventory" })
        const send = (text: string) => SessionPrompt.prompt({
          sessionID, agent: "chat", author: "user", model, parts: [{ type: "text", text }],
        })
        expect((await send("Check the inventory.")).info).toMatchObject({ finish: "stop" })
        content = "Inventory reviewed."
        rejectNext = true
        const result = await send("Report the totals.")
        const history = await Session.messages({ sessionID })
        const parentID = history.findLast(row => row.info.role === "user")!.info.id
        if (auto) {
          expect(history.map(row => row.info)).toContainEqual(expect.objectContaining({ parentID, summary: true }))
          expect(result.info).toMatchObject({ parentID, finish: "stop" })
        } else {
          expect(result.info).toMatchObject({ parentID, finish: "error", error: { name: "ContextOverflowError" } })
          expect(history.at(-1)!.info).toEqual(result.info)
          const explicit = await SessionHarnessDriver.open(sessionID).submit({ type: "compact", model, auto: false, wait: true })
          expect(explicit.detail).toMatchObject({ kind: "manual_summarize", validSummary: true })
          expect((await Session.messages({ sessionID })).at(-1)!.info).toMatchObject({ parentID, summary: true })
        }
      } })
    } finally {
      await server.stop(true)
    }
  }, 90_000)
}

test("F-145 WebFetch returns a useful byte prefix and saves the complete converted response for Read", async () => {
  await using project = await memoryDirectory()
  const body = "\n" + "雪".repeat(17_000)
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: () => new Response(body, { headers: { "content-type": "text/plain; charset=utf-8" } }),
  })
  try {
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Recover WebFetch" })
      const tool = await WebFetchTool.init()
      for (const tools of [["webfetch"], ["webfetch", "read"]]) {
        const result = await tool.execute({ url: server.url.href, format: "text" }, {
          sessionID: session.id, messageID: Identifier.ascending("message"), agent: "chat", messages: [],
          executionSurface: Tool.executionSurface(tools, []), abort: AbortSignal.timeout(15_000), metadata() {},
          executionAuthority: { kind: "conversation", sessionID: session.id, projectID: Instance.project.id, directory: project.path },
        })
        const prefix = "\n" + "雪".repeat(16_895)
        expect(Buffer.byteLength(result.output)).toBeLessThanOrEqual(Truncate.MAX_BYTES)
        expect(result.output.split("\n\n[webfetch")[0]).toEqual(prefix)
        expect(result.metadata).toMatchObject({
          truncated: true, webfetchOutputClipped: true, originalBytes: 51_001, shownBytes: 50_686, omittedBytes: 315,
        })
        if (tools.includes("read")) {
          const path = result.metadata.outputPath
          if (typeof path !== "string") throw new Error("Expected a readable tool output")
          expect(await readFile(path, "utf8")).toBe(body)
          expect(result.output).toContain(path)
        }
      }
    } })
  } finally {
    await server.stop(true)
  }
}, 60_000)

test("F-147 rewind includes later parts of admitted replies across sessions and physical pages", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const replies: { sessionID: string; inputMessageID: string; created: number; messageID: string }[] = []
    for (const title of ["First", "Second"]) {
      const { id: sessionID } = await Session.create({ kind: "assistant", title })
      const user = await createInput(sessionID)
      const reply = await Session.updateMessage({
        id: Identifier.ascending("message"), sessionID, parentID: user.id, role: "assistant", author: "chat", agent: "chat",
        providerID: "test", modelID: "audit", time: { created: Date.now() },
        path: { cwd: project.path, root: project.path }, cost: 0,
        tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      })
      replies.push({ sessionID, inputMessageID: user.id, created: reply.time.created, messageID: reply.id })
    }
    const beforeOrAt = Math.max(...replies.map(row => row.created))
    await Bun.sleep(2)
    for (const { sessionID, messageID } of replies) {
      await Session.updatePart({
        id: Identifier.ascending("part"), sessionID, messageID, type: "tool", tool: "schedule", callID: Identifier.ascending("call"),
        state: { status: "running", input: { action: "list" }, time: { start: Date.now() } },
      })
      const later = Date.now() + 1
      const rows = Array.from({ length: CONVERSATION_AGENT_ACTIVITY_LIMIT + 1 }, (_, index) => ({
        id: Identifier.ascending("part"), message_id: messageID,
        time_created: later + index, time_updated: later + index,
        data: { type: "text" as const, text: index ? " " : sessionID },
      }))
      Database.immediateTransaction(db => {
        db.insert(PartTable).values(rows).run()
      })
    }
    const activity = await MessageStore.latestConversationAgentActivityByExecution({ executions: replies, beforeOrAt })
    for (const { sessionID, inputMessageID, messageID } of replies) {
      const transcript = await Array.fromAsync(MessageStore.stream(sessionID, beforeOrAt))
      const reply = transcript.find(row => row.info.id === messageID)!
      expect(reply.parts.slice(0, 2).map(p => p.type)).toEqual(["tool", "text"])
      expect(activity.get(inputMessageID)?.map(item => item.id)).toEqual(reply.parts.slice(0, 2).map(p => p.id))
    }
  } })
}, 60_000)

test("F-148 a project-only update replaces the target once and replays its exact revision", async () => {
  await using project = await memoryDirectory()
  await using second = await memoryDirectory()
  const other = await Instance.provide({ directory: second.path, fn: () => Instance.project.id })
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID } = await Session.create({ kind: "assistant", title: "Reschedule" })
    const original = await AutomationService.create({
      name: "Daily", target: { scope: "global" }, prompt: "Check inventory",
      recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY",
    })
    const raw = {
      action: "update" as const, automationId: original.id, expectedRevisionId: original.revisionId,
      projectIds: [other, Instance.project.id],
    }
    const { part } = await persistedToolInput(sessionID, "schedule", raw)
    const acceptedRename = { action: "update", automationId: original.id, name: "Previously accepted" }
    expect(normalizeScheduleToolInputForDigest(acceptedRename)).toEqual(acceptedRename)
    expect(normalizeScheduleToolInputForDigest(raw)).toEqual({ ...raw, scope: "project" })
    const ctx = {
      sessionID, projectID: Instance.project.id,
      occurrence: { sessionID, messageID: part.messageID, toolPartID: part.id, toolCallID: part.callID, toolName: "schedule" as const },
    }
    const receipt = await executeScheduleToolInput(raw, ctx)
    const target = { scope: "project", projectIds: raw.projectIds }
    expect(JSON.parse(receipt.output)).toMatchObject({ target, revision: 2 })
    expect(await recoverScheduledToolPart(part)).toEqual(receipt)
    expect(await executeScheduleToolInput({ ...raw, scope: "project" }, ctx)).toEqual(receipt)
    const edit = {
      action: raw.action, automationId: original.id, name: "Weekly", expectedRevisionId: JSON.parse(receipt.output).revisionId,
    }
    const renamed = await persistedToolInput(sessionID, "schedule", edit)
    const updated = await executeScheduleToolInput(edit, {
      ...ctx, occurrence: {
        ...ctx.occurrence, messageID: renamed.part.messageID, toolPartID: renamed.part.id, toolCallID: renamed.part.callID,
      },
    })
    expect(JSON.parse(updated.output)).toMatchObject({ name: "Weekly", revision: 3, target })
    expect(await recoverScheduledToolPart(renamed.part)).toEqual(updated)
    for (const scope of ["global", "session"]) {
      const result = ScheduleToolParameters.safeParse({ ...raw, scope })
      expect(result.error?.issues).toMatchObject([{ code: "custom", path: ["projectIds"] }])
    }
  } })
}, 60_000)

function createInput(sessionID: string) {
  return Session.updateMessage({
    id: Identifier.ascending("message"), sessionID, role: "user", author: "user", agent: "chat",
    time: { created: Date.now() }, model: { providerID: "test", modelID: "audit" },
  })
}

test("F-166 an ambiguous selector refresh returns the missing-element protocol result", () => {
  const target = BrowserInspectElementInput.parse({ tabId: "tab_cards", selector: "section > article > div > button" })
  // A cardinality-only query exercises the worker boundary without a browser or rendered elements.
  const element = inspectElement(target, () => ({ length: 2 }))
  const page = { sessionId: "inspect", tabId: target.tabId, url: "https://example.org", title: "Cards" }
  expect(BrowserInspectResult.parse({ ...page, found: Boolean(element), element })).toMatchObject({ ...page, found: false })
})

test("F-169 send-first selects a parked turn, respects claims and recovers original order on reopen", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID, directory } = await Session.create({ kind: "assistant", title: "Parked turns" })
    const queue = (text: string, lane: SessionInbox.Lane) => SessionInbox.enqueue({
      sessionID, requestID: text, lane, parts: [{ type: "text", text }],
    }, { wakeup: false })
    const first = queue("First", "next_step")
    const selected = queue("Selected", "next_turn")
    const order = [selected.item.id, first.item.id]
    const send = () => SessionInboxRunner.sendNow({ sessionID, directory, itemID: selected.item.id })
    {
      using held = holdPromptOwner(sessionID)
      const sent = send()
      expect(sent.mode).toBe("resumed")
      expect(sent.view.nextTurn.map(item => item.id)).toEqual(order)
      expect(queue("Selected", "next_turn")).toMatchObject({ deduplicated: true, item: { id: selected.item.id } })
      const claimed = SessionInbox.claim({ sessionID, target: "next_turn", ownerGeneration: held.generation })
      expect(claimed?.claim.items.map(item => item.id)).toEqual([selected.item.id])
      expect(send).toThrow(SessionInbox.ItemNotPendingError)
    }
    Database.close()
    expect(SessionInbox.recoverDeadOwnerClaim(sessionID)).toBe(true)
    expect(SessionInbox.view(sessionID).nextTurn.map(item => item.id)).toEqual(order)
  } })
}, 60_000)

test("F-169 a stopped Mission resumes on its selected operator input and keeps the handoff queued", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID, missionID } = await ensureMissionSession({
      missionID: "mission-send-first", defaultCwd: project.path, productPillar: "work", heldExpertSquadIDs: ["base"],
    })
    const model = { providerID: "test", modelID: "inbox" }
    const report = SessionInbox.enqueue({
      sessionID, model, sourceKind: "subagent", author: "subagent", agent: "mission",
      parts: [{ type: "text", text: "Report ready" }],
    }, { wakeup: false })
    const operator = SessionInbox.enqueue({
      sessionID, model, sourceKind: "mission", author: "user", agent: "mission",
      parts: [{ type: "text", text: "Review it" }],
    }, { wakeup: false })
    const stopped = await closeMissionExecutionOperation({
      sessionID, missionID, source: "mission.abort", requestID: "pause",
      provenance: { kind: "request", surface: "api", reason: "Pause before review" },
    })
    expect(stopped.state).toBe("closed")
    const send = (itemID: string) => SessionInbox.move({ sessionID, itemID, kind: "send_now" })
    expect(() => send(report.item.id)).toThrow(SessionInbox.SteerUnavailableError)
    expect(send(operator.item.id).view.nextTurn.map(item => item.id)).toEqual([operator.item.id, report.item.id])
  } })
}, 60_000)

test("F-184 a stale uninstall preserves the paired listener, which can uninstall and reset mode", async () => {
  const old = new BrowserExtensionRelay(17921)
  const routes = BrowserExtensionRoutes()
  const post = async (relay: BrowserExtensionRelay, action: string, body: object) => {
    const res = await routes.request("/" + action, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }, { extensionRelay: relay })
    expect(res.status).toBe(200)
    return res.json()
  }
  const server = Bun.serve<RelaySocketOwner>({
    hostname: "127.0.0.1", port: 0,
    fetch: (req, server) => owner.upgrade(req, server),
    websocket: {
      open(ws) { ws.data.open(ws) },
      message(ws, message) { ws.data.message(message) },
      close(ws) { ws.data.close() },
      drain(ws) { ws.data.drain() },
    },
  })
  const owner = new BrowserExtensionRelay(server.port!)
  try {
    expect(await post(owner, "install", { enableMode: true })).toMatchObject({ installed: true, currentMode: "extension" })
    const token = await owner.bundle.readToken()
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/global/browser-extension/ws`)
    try {
      const ready = Promise.withResolvers<string>()
      socket.onopen = () => socket.send(JSON.stringify({
        type: "hello", extensionVersion: "1.0.0", browserName: "Chromium", userAgent: "Audit", tabs: [], paused: false, token,
      }))
      socket.onmessage = event => ready.resolve(String(event.data))
      socket.onclose = event => ready.reject(new Error("Relay closed with code " + event.code))
      expect(JSON.parse(await ready.promise)).toEqual({ type: "ready" })
      expect(await post(old, "uninstall", {})).toMatchObject({ portSync: "superseded", installed: true, currentMode: "extension" })
      expect(owner.status()).toMatchObject({ connected: true, browserName: "Chromium" })
      expect(await owner.portSyncStatus()).toBe("synced")
      expect(await post(owner, "uninstall", { resetMode: true })).toMatchObject({
        portSync: "not_installed", installed: false, connected: false, currentMode: "isolated",
      })
    } finally {
      socket.close()
    }
  } finally {
    old.dispose()
    owner.dispose()
    await server.stop(true)
  }
}, 60_000)

test("F-184 registration during mode reset takes ownership when the uninstall completes", async () => {
  const owner = new BrowserExtensionRelay(17922)
  let next: BrowserExtensionRelay | undefined
  try {
    await owner.bundle.exclusive(async () => {
      await owner.bundle.pair(false, true)
      const result = await owner.uninstall(async () => {
        next = new BrowserExtensionRelay(17923)
        expect(await owner.portSyncStatus()).toBe("not_installed")
      })
      expect(result).toBe("not_installed")
    })
    expect(await owner.portSyncStatus()).toBe("superseded")
    expect(await next?.portSyncStatus()).toBe("not_installed")
  } finally {
    owner.dispose()
    next?.dispose()
  }
}, 60_000)

test("F-188 acknowledgment retries share one operation while settlements retain the exact amount", async () => {
  RsiOperationStore.start()
  const expected = (await GenomeRepository.ensureInitialized({ scope: "global" })).deployment
  const common = { scope: "global" as const, projectID: null, expected, callID: "call-audit", reason: "Reviewed" }
  const ack = { ...common, action: "acknowledge_overrun", idempotencyKey: "audit-ack" }
  const enqueue = (input: typeof ack & { resolvedMicroUsd?: number }) => RsiOperationStore.enqueue("budget_resolve", input)
  const accepted = enqueue({ ...ack, resolvedMicroUsd: 42 })
  expect(accepted.created).toBe(true)
  expect(accepted.op.request).toEqual(ack)
  expect(enqueue(ack)).toMatchObject({ created: false, op: { id: accepted.op.id } })
  const stored = { ...ack, resolvedMicroUsd: 42 }
  Database.immediateTransaction(db => {
    db.update(RsiOperationTable).set({ request: stored }).where(eq(RsiOperationTable.id, accepted.op.id)).run()
  })
  const replay = enqueue({ ...ack, resolvedMicroUsd: 99 })
  expect(replay.op.id).toBe(accepted.op.id)
  expect(replay.op.request).toEqual(stored)
  const settlement = { ...common, action: "settle_uncertain", idempotencyKey: "audit-settle", resolvedMicroUsd: 10 }
  expect(enqueue(settlement).op.request).toEqual(settlement)
  expect(() => enqueue({ ...settlement, resolvedMicroUsd: 11 })).toThrow("idempotency_conflict")
}, 60_000)

function request(directory: string, route: string, body?: object, headers?: Record<string, string>) {
  return runOutsideInstanceContext(() => Server.App().request(route, {
    method: body ? "POST" : "GET",
    headers: { "x-opencorvus-directory": directory, "content-type": "application/json", ...headers },
    body: body && JSON.stringify(body),
  }))
}

async function peerRequests(directory: string, sessionID: string, itemID: string, stops: object[]) {
  const client = Bun.spawn([process.execPath, "--config=./test/empty-bunfig.toml", "-e", `
    import "./src/application/composition"
    import { Instance } from "./src/project/instance"
    import { Server } from "./src/server/server"
    import { Database } from "./src/storage/db"
    const { directory, sessionID, itemID, stops } = JSON.parse(process.env.AUDIT_CONTROLS)
    const send = async (route, method, body) => {
      const response = await Server.App().request(route, {
        method, headers: { "x-opencorvus-directory": directory, "content-type": "application/json" },
        body: JSON.stringify(body),
      })
      return [response.status, await response.json()]
    }
    try {
      const move = await send("/session/" + sessionID + "/inbox/" + itemID, "PATCH", { kind: "send_now" })
      const results = []
      for (const stop of stops) results.push(await send("/coding/work/session/" + sessionID + "/abort", "POST", stop))
      console.log(JSON.stringify({ move, results }))
    } finally {
      await Instance.disposeAll()
      Database.close()
    }
  `], {
    cwd: path.resolve(import.meta.dir, ".."), stdin: "ignore", stdout: "pipe", stderr: "pipe",
    env: { ...process.env, OPENCORVUS_HOME: Global.Path.root, AUDIT_CONTROLS: JSON.stringify({ directory, sessionID, itemID, stops }) },
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(client.stdout).text(), new Response(client.stderr).text(), client.exited,
  ])
  if (code !== 0) throw new Error(stderr)
  return JSON.parse(stdout.trim().split("\n").at(-1)!)
}

for (const location of ["local", "peer"]) {
  test(`F-169/F-200 ${location} active owner conflicts on send-first and accepts only the matching foreground stop`, async () => {
    await using project = await memoryDirectory()
    const directory = project.path
    await Instance.provide({ directory, fn: async () => {
      const session = await createRightSidebarConversationSession("work")
      const sessionID = session.id
      const input = await createInput(sessionID)
      const owner = SessionPromptState.start(sessionID, directory)
      if (!owner) throw new Error("Expected a fresh prompt owner")
      const release = retainNativeControlPeer(req => runOutsideInstanceContext(() => Server.App().fetch(req)))
      try {
        SessionPromptState.beginExecutionOccurrence(sessionID, input.id, owner)
        await publishSessionStatus(session, { type: "streaming" }, { inputMessageID: input.id, promptGenerationOwner: owner })
        const queued = SessionInbox.enqueue({ sessionID, lane: "next_turn", parts: [{ type: "text", text: "Next" }] }, { wakeup: false })
        const itemID = queued.item.id
        const route = "/coding/work/session/" + sessionID + "/abort"
        const foreground = { stopKind: "foreground", expectedInputMessageID: input.id, expectedUpdatedAt: 1 }
        expect(ConversationAbortTarget.parse(foreground)).toEqual({ stopKind: "foreground", expectedInputMessageID: input.id })
        const stops = [
          { stopKind: "background", expectedUpdatedAt: session.time.updated },
          { ...foreground, expectedInputMessageID: Identifier.ascending("message") },
          foreground,
        ]
        const retired = await request(directory, route, foreground, { "x-opencorvus-native-generation": "previous" })
        expect(await retired.json()).toMatchObject({ error: [{ code: "NATIVE_CONTROL_UNAVAILABLE" }] })
        const done = Promise.withResolvers<boolean>()
        owner.addEventListener("abort", () => {
          void SessionPromptState.finish(sessionID, owner, directory, owner.reason).then(done.resolve, done.reject)
        }, { once: true })
        if (location === "peer") {
          const peer = await peerRequests(directory, sessionID, itemID, stops)
          expect(peer.move).toMatchObject([409, { name: "SessionInboxMoveConflictError", data: { sessionID, itemID } }])
          expect(peer.results).toEqual([[200, false], [200, false], [200, true]])
        } else {
          expect(() => SessionInboxRunner.sendNow({ sessionID, itemID, directory })).toThrow(SessionInbox.MoveConflictError)
          expect(SessionInbox.view(sessionID)).toEqual(queued.view)
          expect(SessionInbox.move({ sessionID, itemID, kind: "steer" })).toMatchObject({
            steered: true, view: { nextStep: [{ id: itemID }] },
          })
          const results: [number, unknown][] = []
          for (const stop of stops) {
            const response = await request(directory, route, stop)
            results.push([response.status, await response.json()])
          }
          expect(results).toEqual([[200, false], [200, false], [200, true]])
        }
        await done.promise
        expect(owner.reason).toMatchObject({ origin: { source: "right_sidebar.abort", targetSessionID: sessionID } })
      } finally {
        release()
        await SessionPromptState.finish(sessionID, owner, directory)
      }
    } })
  }, 60_000)
}

test("F-200 a background stop requires the current idle session timestamp", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  const session = await Instance.provide({ directory, fn: () => createRightSidebarConversationSession("chat") })
  const stop = async (expectedUpdatedAt: number) => {
    const response = await request(directory, "/coding/chat/session/" + session.id + "/abort", {
      stopKind: "background", expectedUpdatedAt,
    })
    expect(response.status).toBe(200)
    return response.json()
  }
  expect(await stop(session.time.updated - 1)).toBe(false)
  expect(await stop(session.time.updated)).toBe(true)
}, 60_000)

test("F-201 valid base review reports an unborn HEAD and later compares committed revisions", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  await copyFixtureGit(directory, "unborn")
  const base = createGitCommitPlumbing({ repoDir: directory, tree: new Map([["inventory", "old\n"]]), parentCommits: [], message: "Base" })
  await runFixtureGit(directory, ["update-ref", "refs/heads/review-base", base])
  const review = () => request(directory, "/vcs/review?kind=base&revision=review-base")
  const unborn = await review()
  expect(unborn.status).toBe(412)
  expect(await unborn.json()).toMatchObject({ name: "VcsPrerequisiteError", data: { reason: "unborn_head" } })
  const head = createGitCommitPlumbing({
    repoDir: directory, tree: new Map([["inventory", "new\nline\n"]]), parentCommits: [base], message: "Change",
  })
  await runFixtureGit(directory, ["update-ref", "HEAD", head])
  const compared = await review()
  expect(compared.status).toBe(200)
  const payload = await compared.json()
  expect(payload).toMatchObject({
    base,
    head,
    files: 1,
    additions: 2,
    deletions: 1,
    changes: [
      {
        file: "inventory",
        status: "modified",
        additions: 2,
        deletions: 1,
      },
    ],
  })
  expect(payload.changes[0]?.patch).toContain("-old")
  expect(payload.changes[0]?.patch).toContain("+new")
  expect(payload.changes[0]?.patch).toContain("+line")
}, 60_000)
