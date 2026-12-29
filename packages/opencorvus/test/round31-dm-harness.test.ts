import { afterEach, expect, test } from "bun:test"
import { EventSourceParserStream } from "eventsource-parser/stream"
import z from "zod"
import { BrowserRuntimeHost } from "@/browser-use/runtime-host"
import { SideChatIdentity, sideChatIdentity } from "@/chat/side-chat-identity"
import { ContinuousGoalOwnerBoundary } from "@/continuous-goal/projection"
import { createContinuousGoal, pauseChatContinuousGoalOnAbort, readContinuousGoal, resolveGoalOwner } from "@/continuous-goal/store"
import { Identifier } from "@/id/id"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { ProtocolStore } from "@/protocol/store"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { SessionEventLog } from "@/session/event-log"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { SessionInbox } from "@/session/inbox"
import { sessionDeletionEventID } from "@/session/retention-read"
import { SessionInboxEventTable, SessionTable } from "@/session/session.sql"
import { Database, and, eq } from "@/storage/db"
import { appendSessionDeletedBoundaryInTransaction } from "@/task-api/retention-boundaries"
import { withTimeout } from "@/util/await-with-timeout"
import { missionOwner, taskOwner } from "./fixture/continuous-goal-owner"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"
import { operation } from "./fixture/openapi"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
})

async function inProject(run: () => Promise<void>) {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: run })
}

function request(method: string, route: string, body?: unknown, requestID?: string) {
  const directory = Instance.directory
  return runOutsideInstanceContext(() => Server.App().request(route, {
    method,
    headers: {
      "x-opencorvus-directory": directory,
      ...(body !== undefined && { "content-type": "application/json" }),
      ...(requestID && { "x-opencorvus-request-id": requestID }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }))
}

async function json(status: number, method: string, route: string, body?: unknown, requestID?: string): Promise<unknown> {
  const response = await request(method, route, body, requestID)
  const result: unknown = await response.json()
  expect({ status: response.status, result }).toMatchObject({ status })
  return result
}

function storedMetadata(id: string) {
  return Database.use(db => db.select().from(SessionTable).where(eq(SessionTable.id, id)).get()!.metadata)
}

function validationIssues(run: () => unknown) {
  try {
    run()
  } catch (error) {
    if (error instanceof z.ZodError) return error.issues
    throw error
  }
  throw new Error("Expected a session input validation error")
}

test("DM-01 child abort commits its exact inbox clear and only a standalone owner pauses its goal", () => inProject(async () => {
  const primary = await Session.create({ kind: "assistant" })
  const owner = resolveGoalOwner({ kind: "chat", id: primary.id })
  const goal = createContinuousGoal(owner, { requestID: "start", objective: "Review the draft" }, "user")
  const child = await Session.create({ kind: "assistant", parentID: primary.id })
  const queued = SessionInbox.enqueue({
    sessionID: child.id, parts: [{ type: "text", text: "Review this section" }],
  }, { wakeup: false })
  expect(await json(200, "POST", `/session/${child.id}/abort`, { clearInbox: true })).toBe(true)
  const clear = Database.use(db => db.select().from(SessionInboxEventTable).where(and(
    eq(SessionInboxEventTable.session_id, child.id), eq(SessionInboxEventTable.kind, "cleared"),
  )).get())
  expect(clear).toMatchObject({ seq: queued.view.revision + 1, payload: { reason: "abort_clear_inbox", itemIDs: [queued.item.id] } })
  expect(readContinuousGoal(owner)).toMatchObject({ id: goal.id, revision: goal.revision, status: "active" })
  expect(await json(409, "POST", `/continuous-goal/chat/${child.id}`, { requestID: "child", objective: "Review" }))
    .toMatchObject({ name: "ContinuousGoalError", data: { code: "owner_forbidden" } })
  expect(await json(200, "POST", `/session/${primary.id}/abort`, { clearInbox: true })).toBe(true)
  expect(readContinuousGoal(owner)).toMatchObject({ id: goal.id, status: "paused", reason: "owner_cancelled" })
}), 30_000)

test("DM-01 abort lookup respects Task and Mission ownership and inactive session boundaries", () => inProject(async () => {
  const system = await Session.create({ kind: "system" })
  const archived = await Session.create({ kind: "assistant" })
  await Session.setArchived({ sessionID: archived.id, time: 0 })
  const mission = await missionOwner()
  const task = await taskOwner(mission.owner)
  const child = await Session.create({ kind: "assistant", parentID: task.root.id })
  const goal = createContinuousGoal(task.owner, { requestID: "task", objective: "Deliver result" }, "user")
  for (const id of [system.id, archived.id, mission.session.id, task.root.id, child.id, Identifier.ascending("session")]) {
    expect(pauseChatContinuousGoalOnAbort(id)).toBeUndefined()
  }
  expect(readContinuousGoal(task.owner)).toMatchObject({ id: goal.id, status: "active", revision: goal.revision })
}), 30_000)

test("DN-07 the generated read operation and archived goal response share the optional boundary header", () => inProject(async () => {
  const { id } = await Session.create({ kind: "assistant" })
  const goal = createContinuousGoal({ kind: "chat", id }, { requestID: "goal", objective: "Finish review" }, "user")
  await Session.setArchived({ sessionID: id, time: Date.now() })
  const header = "x-opencorvus-goal-owner-boundary"
  const response = await request("GET", `/continuous-goal/chat/${id}`)
  expect(response.status).toBe(200)
  expect(response.headers.get(header)).toBe("owner_archived")
  expect(await response.json()).toMatchObject({ id: goal.id, status: "paused", reason: "owner_archived" })
  const { value } = operation(await Server.openapi(), "continuousGoal.get")
  expect(ContinuousGoalOwnerBoundary.options).toEqual(["owner_unavailable", "owner_archived", "owner_cancelled", "mission_closed"])
  expect(value.responses?.["200"]).toMatchObject({
    headers: { [header]: { required: false, schema: { type: "string", enum: ContinuousGoalOwnerBoundary.options } } },
  })
}), 40_000)

test("DM-02 root and assistant parent rules agree across create, prepared insert and snapshot import", () => inProject(async () => {
  const root = Session.Info.parse(await json(200, "POST", "/session", { kind: "root" }))
  const child = Session.Info.parse(await json(200, "POST", "/session", { kind: "assistant", parentID: root.id }))
  expect(await Session.get(child.id)).toMatchObject({ kind: "assistant", parentID: root.id })
  const issue = { code: "custom", message: 'Child session cannot have kind="root"', path: ["parentID"] }
  for (const key of [undefined, "root-child"]) {
    expect(await json(400, "POST", "/session", { kind: "root", parentID: root.id }, key))
      .toMatchObject({ success: false, error: [issue] })
  }
  const prepared = Session.prepareRootNext({ kind: "root", directory: Instance.directory })
  const invalid = { ...prepared, parentID: root.id }
  expect(validationIssues(() => Session.persistPreparedNext(invalid))).toMatchObject([issue])
  expect(validationIssues(() => Session.importSnapshot.schema.parse({ info: invalid, messages: [] })))
    .toMatchObject([{ ...issue, path: ["info", "parentID"] }])
  await Session.importSnapshot({ schemaVersion: Session.SNAPSHOT_SCHEMA_VERSION, info: prepared, messages: [] })
  expect(await Session.get(prepared.id)).toMatchObject({ id: prepared.id, kind: "root" })
}), 30_000)

test("DM-03 keyed create compares immutable ordered input and replays the current public projection", () => inProject(async () => {
  const permission = [
    { permission: "edit", pattern: "*", action: "deny" },
    { permission: "edit", pattern: "notes/*", action: "allow" },
  ] as const
  const metadata = { label: "original", nested: { a: 1, b: ["x", "y"] } }
  const body = { kind: "assistant", title: "Original", metadata, permission }
  const create = (payload: unknown, status = 200) => json(status, "POST", "/session", payload, "create-once")
  const [first, second] = (await Promise.all([create(body), create(body)])).map(value => Session.Info.parse(value))
  expect(second.id).toBe(first.id)
  expect(first.metadata).toEqual(metadata)
  const sessionID = first.id
  const original = storedMetadata(sessionID)?.__opencorvusCreateIntent
  expect(original).toMatchObject({ version: 1, directory: Instance.directory, requestedTitle: body.title, metadata, permission })
  await Session.setTitle({ sessionID, title: "Renamed" })
  await Session.setPermission({ sessionID, permission: [] })
  const updated = await Session.mergeMetadata({
    sessionID, patch: { label: "updated", __opencorvusCreateIntent: { version: 99 }, __opencorvusOther: true },
  })
  expect(updated.metadata).toEqual({ ...metadata, label: "updated" })
  expect(storedMetadata(sessionID)?.__opencorvusCreateIntent).toEqual(original)
  const retry = await create({ ...body, metadata: { nested: { b: ["x", "y"], a: 1 }, label: "original" } })
  expect(retry).toMatchObject({ id: sessionID, title: "Renamed", permission: [] })
  expect(Session.Info.parse(retry).metadata).toEqual(updated.metadata)
  for (const change of [
    { title: "Renamed" }, { title: undefined }, { title: " Original " }, { metadata: updated.metadata },
    { metadata: { ...metadata, nested: { a: 1, b: ["y", "x"] } } },
    { permission: [...permission].reverse() }, { permission: [] }, { parentID: Identifier.ascending("session") },
  ]) {
    expect(await create({ ...body, ...change }, 409)).toMatchObject({
      name: "SessionCreateReplayConflictError", data: { sessionID, requestID: "create-once" },
    })
  }
  const copy = await Session.fork({ sessionID, metadata: { note: "copy", __opencorvusCreateIntent: original } })
  expect(storedMetadata(copy.id)).toEqual({ note: "copy", fork: copy.metadata?.fork })
  expect(await json(200, "DELETE", `/session/${sessionID}`)).toMatchObject({ sessionID, ok: true })
  expect(await create({ ...body, title: "Changed again" }, 410))
    .toMatchObject({ name: "ProjectConversationCreationUnavailableError", data: { sessionID } })
}), 30_000)

test("DM-03 a keyed row without a receipt conflicts and a generated title replays after rename", () => inProject(async () => {
  const requestID = "unrecorded"
  const id = Identifier.deterministic("session", JSON.stringify(["session_create", Instance.project.id, requestID]))
  await Session.createNext({ id, directory: Instance.directory, kind: "assistant" })
  expect(await json(409, "POST", "/session", { kind: "assistant" }, requestID))
    .toMatchObject({ name: "SessionCreateReplayConflictError", data: { sessionID: id, requestID } })
  const input = { kind: "assistant", requestID: "auto-title" } as const
  const current = await Session.createWithRequestID(input)
  await Session.setTitle({ sessionID: current.id, title: "Now named" })
  expect(await Session.createWithRequestID(input)).toMatchObject({ id: current.id, title: "Now named" })
}), 30_000)

test("DM-04 public metadata reserves side chat and internal keys while trusted imports validate identity", () => inProject(async () => {
  const source = await Session.create({ kind: "assistant", metadata: { topic: "Scope" } })
  const sideChat = { sourceSessionID: source.id, inheritedMessageIDs: [] }
  for (const metadata of [
    { sideChat: {} }, { sideChat: { sourceSessionID: source.id } }, { sideChat }, { sideChat: null },
    { __opencorvusCreateIntent: {} }, { __opencorvusFuture: true },
  ]) {
    expect(await json(400, "POST", "/session", { kind: "assistant", metadata }))
      .toMatchObject({ success: false, error: [{ code: "custom", path: ["metadata", Object.keys(metadata)[0]] }] })
  }
  const info = Session.prepareRootNext({ kind: "assistant", directory: Instance.directory, metadata: { sideChat } })
  const invalid = { ...info, metadata: { sideChat: { sourceSessionID: source.id } } }
  const path = ["metadata", "sideChat", "inheritedMessageIDs"]
  expect(validationIssues(() => Session.persistPreparedNext(invalid))).toMatchObject([{ path }])
  expect(validationIssues(() => Session.importSnapshot.schema.parse({ info: invalid, messages: [] })))
    .toMatchObject([{ path: ["info", ...path] }])
  await Session.importSnapshot({ schemaVersion: Session.SNAPSHOT_SCHEMA_VERSION, info, messages: [] })
  await expect(Session.mergeMetadata({ sessionID: info.id, patch: { sideChat: null } }))
    .rejects.toMatchObject({ name: "SideChatIdentityIntegrityError" })
  expect(sideChatIdentity((await Session.get(info.id)).metadata)).toEqual(sideChat)
}), 30_000)

test("DM-04 corrupt historical side chat identity yields a named conflict with the original evidence intact", () => inProject(async () => {
  const source = await Session.create({ kind: "assistant" })
  const metadata = { sideChat: { sourceSessionID: Identifier.ascending("session") }, note: "retained" }
  Database.immediateTransaction(db => db.update(SessionTable).set({ metadata }).where(eq(SessionTable.id, source.id)).run())
  for (const [method, route] of [
    ["POST", `/session/${source.id}/side-chat`],
    ["POST", `/session/${source.id}/fork`],
    ["GET", `/work-ledger/selection/session/${source.id}`],
  ]) {
    const error = await json(409, method, route, method === "POST" ? {} : undefined)
    expect(error).toMatchObject({
      name: "SideChatIdentityIntegrityError",
      data: { issues: [expect.stringContaining("metadata.sideChat.inheritedMessageIDs")] },
    })
  }
  expect(storedMetadata(source.id)).toEqual(metadata)
}), 30_000)

async function openStream(route: string) {
  const response = await request("GET", route)
  expect(response.status).toBe(200)
  const reader = response.body!.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream()).getReader()
  return {
    async next() {
      return withTimeout(reader.read(), 5_000, route)
    },
    async [Symbol.asyncDispose]() {
      await reader.cancel()
    },
  }
}

for (const status of ["physically_deleted", "tombstoned"] as const) {
  test(`DM-05 native controls and both harness iterators drain and finish on ${status}`, () => inProject(async () => {
    const { id } = await Session.create({ kind: "assistant" })
    if (status === "tombstoned") await Session.fork({ sessionID: id, purpose: "side-chat" })
    const sibling = await Session.create({ kind: "assistant" })
    const append = (refID: string, control: string) => SessionEventLog.append({
      sessionID: id, kind: "session_control", refID, payload: { control },
    })
    const afterSeq = SessionEventLog.latestSeq(id)
    const first = append("first", "browser_ownership_changed")
    await using native = await openStream(`/session/${id}/native-control-events`)
    await using harness = await openStream(`/session/${id}/harness/stream?afterSeq=${afterSeq}`)
    expect(JSON.parse((await native.next()).value!.data)).toEqual({ browser: true, computer: true })
    expect(JSON.parse((await harness.next()).value!.data)).toMatchObject({ type: "event", event: { seq: first.seq } })
    const port = SessionHarnessDriver.open(id)
    const controller = new AbortController()
    const options = { afterSeq, follow: true, signal: controller.signal }
    const durable = port.events(options)[Symbol.asyncIterator]()
    const live = port.stream({ ...options, types: ["event"] })[Symbol.asyncIterator]()
    try {
      expect((await durable.next()).value).toMatchObject({ seq: first.seq })
      expect((await live.next()).value).toMatchObject({ type: "event", event: { seq: first.seq } })
      await Session.setArchived({ sessionID: id, time: Date.now() })
      await Session.setArchived({ sessionID: id, time: null })
      expect(await json(200, "DELETE", `/session/${sibling.id}`)).toMatchObject({ sessionID: sibling.id, ok: true })
      const last = append("last", "computer_ownership_changed")
      expect(JSON.parse((await native.next()).value!.data)).toEqual({ browser: false, computer: true })
      expect(JSON.parse((await harness.next()).value!.data)).toMatchObject({ type: "event", event: { seq: last.seq } })
      expect((await durable.next()).value).toMatchObject({ seq: last.seq, refID: "last" })
      expect((await live.next()).value).toMatchObject({ type: "event", event: { seq: last.seq } })
      const pending = Promise.all([native.next(), harness.next(), durable.next(), live.next()])
      expect(await json(200, "DELETE", `/session/${id}`)).toMatchObject({ sessionID: id, ok: true, status })
      expect(ProtocolStore.requireEvent(sessionDeletionEventID(id)!)).toMatchObject({ type: "session.deleted", sessionID: id })
      const ends = await withTimeout(pending, 5_000, "session deletion")
      expect(ends.map(result => result.done)).toEqual([true, true, true, true])
    } finally {
      controller.abort()
    }
  }), 40_000)
}

test("DM-05 a single deletion commit delivers its last control refresh and durable frame before closing", () => inProject(async () => {
  const { id: sessionID } = await Session.create({ kind: "assistant" })
  await using native = await openStream(`/session/${sessionID}/native-control-events`)
  expect(JSON.parse((await native.next()).value!.data)).toEqual({ browser: true, computer: true })
  const first = SessionEventLog.append({ sessionID, kind: "session_control", refID: "start", payload: {} })
  const iterator = SessionHarnessDriver.open(sessionID).events({ follow: true, afterSeq: first.seq - 1 })[Symbol.asyncIterator]()
  expect((await iterator.next()).value).toMatchObject({ seq: first.seq })
  const final = Database.immediateTransaction(db => {
    const row = SessionEventLog.appendInTransaction(db, {
      sessionID, kind: "session_control", refID: "end", payload: { control: "browser_ownership_changed" },
    })
    appendSessionDeletedBoundaryInTransaction(db, sessionID)
    return row
  })
  expect(JSON.parse((await native.next()).value!.data)).toEqual({ browser: true, computer: false })
  expect((await native.next()).done).toBe(true)
  expect((await iterator.next()).value).toMatchObject({ seq: final.seq, refID: final.ref_id })
  expect((await withTimeout(iterator.next(), 5_000, "last durable frame")).done).toBe(true)
}), 30_000)

async function conversation(sessionID: string) {
  const model = { providerID: "test", modelID: "history" }
  const now = 1_000
  async function user(text: string, created: number) {
    const id = Identifier.ascending("message")
    await Session.persistMessage({
      info: { id, sessionID, role: "user", author: "user", agent: "chat", model, time: { created } },
      parts: [{ id: Identifier.ascending("part"), sessionID, messageID: id, type: "text", text }],
    })
    return id
  }
  const parentID = await user("Question", now)
  const id = Identifier.ascending("message")
  await Session.persistMessage({
    info: {
      id, sessionID, parentID, acceptedInputMessageIDs: [parentID], role: "assistant", author: "chat", agent: "chat",
      ...model, cost: 0, finish: "stop", time: { created: 1_100, completed: 1_200 },
      path: { cwd: Instance.directory, root: Instance.worktree },
      tokens: { total: 2, input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
    },
    parts: [
      { id: Identifier.ascending("part"), sessionID, messageID: id, type: "text", text: "Answer" },
      {
        id: Identifier.ascending("part"), sessionID, messageID: id, type: "tool", tool: "todo", callID: "todo-1",
        state: {
          status: "completed", input: {}, output: "1 item", title: "Updated todos", time: { start: 1_120, end: 1_130 },
          metadata: { todos: [{ content: "Review", status: "in_progress", priority: "high" }] },
        },
      },
    ],
  })
  const pending = await user("Pending", 2_000)
  return { answer: id, pending }
}

test("DM-06 bounded and settled copies preserve the source tool and text in persisted order", () => inProject(async () => {
  const { id: sessionID } = await Session.create({ kind: "assistant" })
  const { answer, pending } = await conversation(sessionID)
  const parts = [
    { type: "tool", tool: "todo", state: { status: "completed", output: "1 item" } },
    { type: "text", text: "Answer" },
  ]
  const source = await Session.messages({ sessionID })
  expect(source[1].parts).toMatchObject(parts)
  for (const boundary of [{ throughMessageID: answer }, { messageID: pending }, { settledOnly: true }]) {
    const fork = await Session.fork({ sessionID, ...boundary })
    const history = await Session.messages({ sessionID: fork.id })
    expect(history.map(message => message.info.role)).toEqual(["user", "assistant"])
    expect(history[1].parts).toMatchObject(parts)
  }
}), 30_000)

test("DM-06 equivalent side chat routes share a settled copy and replay historical unbounded events", () => inProject(async () => {
  const { id } = await Session.create({ kind: "assistant" })
  const { answer: throughMessageID } = await conversation(id)
  const fork = `/session/${id}/fork`
  const side = `/session/${id}/side-chat`
  const requestID = "shared-side"
  const body = { requestID, purpose: "side-chat" }
  const created = Session.Info.parse(await json(200, "POST", fork, { ...body, settledOnly: true }))
  const copied = await Session.messages({ sessionID: created.id })
  expect(copied.map(message => message.info.role)).toEqual(["user", "assistant"])
  expect(created.metadata?.sideChat).toEqual({
    sourceSessionID: id, inheritedMessageIDs: copied.map(message => message.info.id), boundaryMode: "settled",
  })
  const [event] = SessionEventLog.list(created.id, { refID: `fork:${id}` })
  expect(event.payload).toMatchObject({ purpose: "side-chat", boundary_mode: "settled", settled_only: true })
  expect(await json(200, "POST", side, { requestID })).toMatchObject({ id: created.id })
  expect(await json(200, "POST", fork, { ...body, settledOnly: false })).toMatchObject({ id: created.id })
  expect(await json(409, "POST", fork, { ...body, throughMessageID })).toMatchObject({ name: "SessionForkReplayConflictError" })
  const fromSide = Session.Info.parse(await json(200, "POST", side, { requestID: "from-side" }))
  expect(SideChatIdentity.parse(fromSide.metadata?.sideChat).inheritedMessageIDs).toHaveLength(2)
  expect(fromSide.metadata?.sideChat).toMatchObject({ boundaryMode: "settled" })
  expect(await json(200, "POST", fork, { ...body, requestID: "from-side", settledOnly: true })).toMatchObject({ id: fromSide.id })
  const ordinary = { requestID: "ordinary", title: "Copy" }
  expect(await json(200, "POST", fork, ordinary)).toMatchObject({ title: "Copy" })
  for (const delta of [{ settledOnly: true }, { title: "Another" }, { isolation: "worktree" }]) {
    expect(await json(409, "POST", fork, { ...ordinary, ...delta })).toMatchObject({ name: "SessionForkReplayConflictError" })
  }
  expect(await json(200, "DELETE", `/session/${created.id}`)).toMatchObject({ sessionID: created.id, ok: true })
  expect(await json(410, "POST", side, { requestID })).toMatchObject({ name: "ProjectConversationCreationUnavailableError" })
}), 40_000)

test("DM-06 a historical full side chat receipt replays as settled across both routes", () => inProject(async () => {
  const source = await Session.create({ kind: "assistant" })
  const requestID = "legacy-side"
  const id = Identifier.deterministic("session", JSON.stringify(["fork", source.projectID, source.id, requestID]))
  const sideChat = { sourceSessionID: source.id, inheritedMessageIDs: [], boundaryMode: "full" }
  await Session.createNext({ id, kind: "assistant", directory: source.directory, metadata: { sideChat } })
  SessionEventLog.append({
    sessionID: id, kind: "session_control", refID: `fork:${source.id}`,
    payload: {
      control_kind: "session_forked", purpose: "side-chat", source_session_id: source.id, root_session_id: source.id,
      boundary_mode: "full", settled_only: true, inherited_message_count: 0, isolation: "shared", directory: source.directory,
    },
  })
  expect(await json(200, "POST", `/session/${source.id}/fork`, { requestID, purpose: "side-chat", settledOnly: true }))
    .toMatchObject({ id, metadata: { sideChat } })
  expect(await json(200, "POST", `/session/${source.id}/side-chat`, { requestID })).toMatchObject({ id })
}), 30_000)

test("DO-08 the development host bundles the source worker and receives its Node process identity", async () => {
  const host = new BrowserRuntimeHost()
  try {
    const result = await host.request("round31", "ping")
    expect(result.ok).toBe(true)
    expect(z.number().int().positive().parse(result.pid)).toBeGreaterThan(0)
  } finally {
    await host.dispose()
  }
}, 30_000)
