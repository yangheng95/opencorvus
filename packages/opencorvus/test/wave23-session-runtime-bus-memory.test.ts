import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { createHash } from "node:crypto"
import { Bus } from "@/bus"
import { BusPublicationDeliveryReceiptTable, BusPublicationPhaseReceiptTable } from "@/bus/bus.sql"
import { inspectDurablePublications, recoverReadyDeliveryOwners } from "@/bus/bus-durable-runtime"
import { durableAttemptProjection } from "@/bus/outbox-facts"
import { deleteProject } from "@/project/delete"
import { Global } from "@/global"
import { Identifier } from "@/id/id"
import { DefaultLLMActivityPolicy, withLLMActivity, type LLMActivityEvent } from "@/llm/activity"
import { MemoryRolloutSummaryTable } from "@/memory/memory.sql"
import { Instance } from "@/project/instance"
import { ProjectReplayContext } from "@/project/instance-context"
import { Project } from "@/project/project"
import { ExtensionHost, RUNTIME_PROFILES } from "@/runtime/extension-host"
import { InstanceBootstrap } from "@/project/bootstrap"
import { createHarnessLiveEventStream, type HarnessTransientLiveEvent } from "@/runtime/harness-protocol"
import { Session } from "@/session"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { SessionInbox } from "@/session/inbox"
import { SessionInboxRunner } from "@/session/inbox-runner"
import { Message } from "@/session/message"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionPromptState } from "@/session/prompt/state"
import { createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { SessionShell } from "@/session/shell-exec"
import { commitWorktreeChanges } from "@/session/subagent-apply"
import { RsiOperationTable } from "@/rsi/rsi.sql"
import { Database, eq, sql } from "@/storage/db"
import { EngineService } from "@/task-api"
import { timelineMessageOrderKey, timelinePartOrderKey } from "@/timeline/order"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { configurePermissionProject, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"

afterEach(resetMemoryDatabase)

const model = { providerID: "wave23-local", modelID: "session-prompt-owner-model" }
async function projectTest(fn: (directory: string) => Promise<void>) {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: () => fn(project.path) })
}

function bundle(sessionID: string) {
  const now = Date.now() - 5000
  const messageID = Identifier.ascending("message")
  const partID = Identifier.ascending("part")
  const info: Message.User = { sessionID, id: messageID, role: "user", author: "user", agent: "chat", model, time: { created: now } }
  info.orderKey = timelineMessageOrderKey({ info })
  const part: Message.TextPart = { sessionID, messageID, id: partID, type: "text", text: "current",
    orderKey: timelinePartOrderKey({ id: partID, timeCreated: now + 99 }) }
  return { info, parts: [part] }
}

test("a Shell launched from the main Project owns the registered worktree and transfers the accepted wake", async () => {
  await using child = await memoryDirectory()
  await projectTest(async directory => {
    await Project.addSandbox(Instance.project.id, child.path)
    await configurePermissionProject(child.path, model, "http://127.0.0.1:1/v1")
    const session = await Instance.provide({ directory: child.path, fn: () => Session.create({ kind: "assistant" }) })
    let revision = 0
    const transferred: unknown[] = []
    using handoff = spyOn(SessionInboxRunner, "wakeReleased").mockImplementation((...args) => { transferred.push(args); return true })
    SessionShell.TestHooks.afterPromptOwnerAcquired = ({ sessionID }) => {
      expect(Instance.directory).toBe(child.path)
      expect(SessionPromptOwner.current(sessionID)?.directory).toBe(child.path)
      revision = SessionInbox.enqueue({ sessionID, lane: "next_turn", parts: [{ type: "text", text: "follow up" }] }, { wakeup: true }).view.revision
    }
    try {
      const response = await SessionShell.shell({ sessionID: session.id, command: "echo wave23 > directory-proof.txt", agent: "chat", model })
      expect(response.info).toMatchObject({ path: { cwd: child.path, root: child.path }, finish: "stop" })
      expect((await fs.readFile(path.join(child.path, "directory-proof.txt"), "utf8")).trim()).toBe("wave23")
      expect(Instance.directory).toBe(directory)
      expect(transferred).toEqual([[session.id, child.path, revision]])
    } finally { SessionShell.TestHooks.afterPromptOwnerAcquired = undefined }
  })
})

test("active stop retires only the pre-stop wake and normal close preserves later work", () => projectTest(async directory => {
  const { id } = await Session.create({ kind: "assistant" })
  const owner = SessionPromptState.start(id, directory)!
  const enqueue = (text: string) => SessionInbox.enqueue({ sessionID: id, lane: "next_turn", parts: [{ type: "text", text }] }, { wakeup: true })
  const first = enqueue("before")
  expect(SessionPromptOwner.current(id)?.inbox_wake_seq).toBe(first.view.revision)
  SessionPromptState.cancel(id, directory, { origin: createExecutionCancellationOrigin({
    actor: "user", source: "session.abort", surface: "test", reason: "stop", targetSessionID: id,
  }) })
  expect(SessionPromptOwner.current(id)).toMatchObject({ inbox_closing: true, inbox_wake_seq: 0 })
  const next = enqueue("after")
  using handoff = spyOn(SessionInboxRunner, "wakeReleased").mockReturnValue(true)
  await SessionPromptState.finish(id, owner, directory)
  expect(handoff).toHaveBeenCalledWith(id, directory, next.view.revision)
}))

test("failed durable owner cleanup exposes the exact generation and can be retried", () => projectTest(async directory => {
  const { id } = await Session.create({ kind: "assistant" })
  const owner = SessionPromptState.start(id, directory)!
  const generation = SessionPromptOwner.current(id)!.generation
  const fault = Object.assign(new Error("storage failure"), { code: "SQLITE_CORRUPT" })
  const release = spyOn(SessionPromptOwner, "releaseWithInboxWake").mockImplementation(() => { throw fault })
  try {
    await expect(SessionPromptState.finish(id, owner, directory)).rejects.toBe(fault)
    expect(SessionPromptState.pendingOwnerReleases()).toContainEqual({ sessionID: id, generation, error: fault, attempts: 1 })
  } finally { release.mockRestore() }
  await SessionPromptState.release(id, directory)
  const next = SessionPromptState.start(id, directory)!
  expect(next).toBeInstanceOf(AbortSignal)
  await SessionPromptState.finish(id, next, directory)
}))

test("snapshot order, newer metadata, execution generation and live part revocation share durable identity", () => projectTest(async directory => {
  const session = await Session.create({ kind: "assistant", title: "old" })
  const sessionID = session.id
  const msg = bundle(sessionID)
  const part = msg.parts[0]!
  const ids = { sessionID, messageID: msg.info.id, partID: part.id }
  await Session.importSnapshot({ info: session, messages: [msg] })
  Database.immediateTransaction(() => Session.setTitleInTransaction({ sessionID, title: "current title" }))
  await Session.importSnapshot({ info: session, messages: [msg] })
  expect((await Session.get(sessionID)).title).toBe("current title")
  expect(await Session.messages({ sessionID })).toMatchObject([msg])
  const owner = SessionPromptState.start(sessionID, directory)!
  const write = Session.processorWrites(sessionID, owner)
  try {
    await expect(Session.removePart(ids)).rejects.toBeInstanceOf(Session.BusyError)
    await expect(Session.editPart(part)).rejects.toBeInstanceOf(Session.BusyError)
    await expect(Session.removeMessage(ids)).rejects.toBeInstanceOf(Session.BusyError)
  } finally { await SessionPromptState.finish(sessionID, owner, directory) }
  const stream = SessionHarnessDriver.open(sessionID).stream({ types: ["part_removed"], maxEvents: 1 })[Symbol.asyncIterator]()
  const frame = stream.next()
  await Session.removePart(ids)
  expect((await frame).value).toMatchObject({ type: "part_removed", ...ids })
  await expect(write(() => Session.updatePart(part))).rejects.toBeInstanceOf(SessionPromptOwner.GenerationLostError)
}))

test.each(["message", "part"])("deleting a %s advances the source clock and retires the rollout lease", mode => projectTest(async () => {
  const session = await Session.create({ kind: "assistant" })
  const sessionID = session.id
  const msg = bundle(sessionID)
  await Session.importSnapshot({ info: session, messages: [msg] })
  const independent = await Session.create({ kind: "assistant" })
  Database.immediateTransaction(db => db.insert(MemoryRolloutSummaryTable).values([{
    session_id: independent.id, project_id: session.projectID, directory: session.directory, keywords: [], pointers: [],
    global_preference_signals: [], extraction_status: "ready",
  }, {
    session_id: sessionID, project_id: session.projectID, directory: session.directory, keywords: [], pointers: [],
    global_preference_signals: [], extraction_status: "ready", lease_id: "stale", lease_expires_at: Date.now() + 60000,
  }]).run())
  const ids = { sessionID, messageID: msg.info.id, partID: msg.parts[0]!.id }
  if (mode === "message") await Session.removeMessage(ids)
  else await Session.removePart(ids)
  expect((await Session.get(sessionID)).time.updated).toBeGreaterThan(session.time.updated)
  const rows = Database.use(db => db.select({ sessionID: MemoryRolloutSummaryTable.session_id }).from(MemoryRolloutSummaryTable).all())
  expect(rows).toEqual([{ sessionID: independent.id }])
}))

test("a minimal restart preserves exact and wildcard obligations for full recovery in bounded pages", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  const ids: string[] = []
  const previous = process.env.OPENCORVUS_RUNTIME_PROFILE
  using restoreProfile = { [Symbol.dispose]() {
    if (previous === undefined) delete process.env.OPENCORVUS_RUNTIME_PROFILE
    else process.env.OPENCORVUS_RUNTIME_PROFILE = previous
  } }
  await Instance.provide({ directory, fn() {
    using held = Bus.TestHooks.suppressAutomaticDurableDrain()
    Bus.subscribeAll(() => {}, { durableID: "wave23.wildcard", effect: "idempotent_by_occurrence" })
    Bus.subscribe(Message.Event.PartRemoved, () => {}, { durableID: "wave23.message", effect: "idempotent_by_occurrence" })
    for (let i = 0; i < 19; i++) ids.push(Bus.publishOwned(Message.Event.PartRemoved, {
      sessionID: "session", messageID: "message", partID: String(i), partType: "text",
    }).occurrenceID)
  } })
  await Instance.disposeAll()
  Database.close()
  process.env.OPENCORVUS_RUNTIME_PROFILE = "cli-minimal"
  await Instance.provide({ directory, init: InstanceBootstrap, async fn() {
    const snapshot = inspectDurablePublications()
    expect(snapshot.unsettledCount).toBe(ids.length)
    expect(snapshot.publications.map(row => row.occurrenceID).sort()).toEqual([...ids].sort())
    expect(snapshot.oldestUnsettledAgeMs).toBe(Math.max(...snapshot.publications.map(row => row.ageMs)))
    expect(snapshot.publications[0]).toMatchObject({
      missingPhases: ["exact", "wildcard", "global"], deferredPhases: ["exact", "wildcard", "global"],
      owner: "bound", businessOwnersAvailable: false, attempts: 0, retryAt: null, recovery: "deferred",
    })
  } })
  await Instance.disposeAll()
  Database.close()
  process.env.OPENCORVUS_RUNTIME_PROFILE = "studio-full"
  const delivered: string[] = []
  const wildcard: string[] = []
  let active = 0, peak = 0
  await Instance.provide({ directory, async init() {
    Bus.subscribeAll(evt => {
      if (evt.type === Message.Event.PartRemoved.type) wildcard.push(evt.occurrenceID)
    }, { durableID: "wave23.wildcard", effect: "idempotent_by_occurrence" })
    Bus.subscribe(Message.Event.PartRemoved, async evt => {
      peak = Math.max(peak, ++active)
      await Bun.sleep(2)
      delivered.push(evt.occurrenceID)
      active--
    }, { durableID: "wave23.message", effect: "idempotent_by_occurrence" })
    await InstanceBootstrap()
  }, fn() {
    expect(inspectDurablePublications()).toMatchObject({ unsettledCount: 0, oldestUnsettledAgeMs: null })
    expect(wildcard.sort()).toEqual([...ids].sort())
    expect(delivered.sort()).toEqual([...ids].sort())
    expect(peak).toBeLessThanOrEqual(8)
    expect(Database.use(db => db.select().from(BusPublicationPhaseReceiptTable)
      .where(eq(BusPublicationPhaseReceiptTable.occurrence_id, ids[0]!)).all())).toHaveLength(3)
  } })
})

const minimal = RUNTIME_PROFILES["cli-minimal"].features
const full = RUNTIME_PROFILES["studio-full"].features
const removal = { sessionID: "session", messageID: "message", partID: "part", partType: "text" }

test("F-88 owner readiness during dispatch closes the original phases under one message drain", () => projectTest(async () => {
  Bus.configureDelivery(minimal)
  const entered = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const deliveries: string[] = []
  Bus.subscribe(Message.Event.PartRemoved, async event => {
    deliveries.push("base:" + event.occurrenceID)
    entered.resolve()
    await resume.promise
  }, { durableID: "wave13c.base", effect: "idempotent_by_occurrence" })
  const publication = Bus.publishOwned(Message.Event.PartRemoved, removal)
  await entered.promise
  try {
    expect(inspectDurablePublications().publications[0]).toMatchObject({
      occurrenceID: publication.occurrenceID, recovery: "running", deferredPhases: ["exact", "global"],
    })
    Bus.subscribe(Message.Event.PartRemoved, event => {
      deliveries.push("owner:" + event.occurrenceID)
    }, { durableID: "wave13c.ready", effect: "idempotent_by_occurrence" })
    await recoverReadyDeliveryOwners(full)
  } finally {
    resume.resolve()
  }
  await Bus.waitForPendingPublication(publication)
  expect(deliveries).toEqual(["base:" + publication.occurrenceID, "owner:" + publication.occurrenceID])
  expect(inspectDurablePublications()).toMatchObject({ unsettledCount: 0, oldestUnsettledAgeMs: null })
}))

test("F-88 a completed subscriber can unmount while deferred phases await the business owner", () => projectTest(async () => {
  Bus.configureDelivery(minimal)
  const delivered: string[] = []
  const stop = Bus.subscribe(Message.Event.PartRemoved, event => delivered.push(event.occurrenceID),
    { durableID: "wave13c.once", effect: "idempotent_by_occurrence" })
  const publication = Bus.publishOwned(Message.Event.PartRemoved, removal)
  await Bus.waitForPendingPublication(publication)
  stop()
  expect(inspectDurablePublications().publications[0]).toMatchObject({
    missingPhases: ["exact", "global"], deferredPhases: ["exact", "global"], recovery: "deferred",
  })
  await recoverReadyDeliveryOwners(full)
  expect(delivered).toEqual([publication.occurrenceID])
  expect(inspectDurablePublications().unsettledCount).toBe(0)
}))

test("F-88 recovery respects a failed attempt deadline and retries the original occurrence", () => projectTest(async () => {
  Bus.configureDelivery(full)
  const delivered: string[] = []
  const retried = Promise.withResolvers<void>()
  Bus.subscribe(Message.Event.PartRemoved, event => {
    delivered.push(event.occurrenceID)
    if (delivered.length === 1) throw new Error("retry this effect")
    retried.resolve()
  }, { durableID: "wave13c.retry", effect: "idempotent_by_occurrence" })
  const publication = Bus.publishOwned(Message.Event.PartRemoved, removal)
  await Bus.waitForPendingPublication(publication)
  const attempt = durableAttemptProjection(publication.occurrenceID)!
  expect(attempt).toMatchObject({ count: 1, error: "Durable Bus publication failed for message.part.removed" })
  const receipt = BusPublicationDeliveryReceiptTable
  expect(Database.use(db => db.select().from(receipt).where(eq(receipt.occurrence_id, publication.occurrenceID)).get()))
    .toMatchObject({ subscriber_id: "wave13c.retry", outcome: "failed", error: "retry this effect" })
  await recoverReadyDeliveryOwners(full)
  expect(inspectDurablePublications().publications[0]).toMatchObject({
    occurrenceID: publication.occurrenceID, missingPhases: ["exact"], deferredPhases: [],
    businessOwnersAvailable: true, attempts: 1, retryAt: attempt.retry_at, recovery: "retry_wait", recoveryEligible: false,
  })
  await retried.promise
  await Bus.waitForPendingPublication(publication)
  expect(delivered).toEqual([publication.occurrenceID, publication.occurrenceID])
  expect(inspectDurablePublications().unsettledCount).toBe(0)
}))

test("F-88 Project recovery isolates missing subscribers and retires the original generation with a verifier receipt", async () => {
  await using first = await memoryProject("wave13c-first")
  await using second = await memoryProject("wave13c-second")
  const original = await Project.fromDirectory(first.path)
  const id = "wave13c-retired"
  const subscription = { durableID: "wave13c.original", effect: "idempotent_by_occurrence" } as const
  await Instance.provide({ directory: first.path, async fn() {
    const stop = Bus.subscribe(Message.Event.PartRemoved, () => {}, subscription)
    Bus.publishOwnedExact(Message.Event.PartRemoved, removal, id)
    stop()
    await recoverReadyDeliveryOwners(full)
    expect(inspectDurablePublications().publications).toMatchObject([{
      occurrenceID: id, owner: "bound", missingPhases: ["exact"], deferredPhases: ["exact"], recovery: "deferred",
    }])
  } })
  await Instance.provide({ directory: second.path, async fn() {
    const delivered: string[] = []
    Bus.subscribe(Message.Event.PartRemoved, event => delivered.push(event.occurrenceID), subscription)
    Bus.publishOwnedExact(Message.Event.PartRemoved, removal, "wave13c-second")
    expect(inspectDurablePublications().publications).toMatchObject([{
      occurrenceID: "wave13c-second", businessOwnersAvailable: true, recoveryEligible: true, recovery: "ready",
    }])
    await recoverReadyDeliveryOwners(full)
    expect(delivered).toEqual(["wave13c-second"])
    expect(inspectDurablePublications().unsettledCount).toBe(0)
  } })
  const deletion = await deleteProject(original.project, {
    actor: "user", source: "project.delete", surface: "api", requestID: "wave13c-delete", reason: "Test generation retirement",
  })
  expect(deletion.status).toBe("committed")
  await Instance.provide({ directory: first.path, async fn() {
    expect(inspectDurablePublications().publications).toMatchObject([{
      occurrenceID: id, owner: "owner_retired", recovery: "retire", recoveryEligible: false, businessOwnersAvailable: false,
    }])
    await recoverReadyDeliveryOwners(full)
    expect(inspectDurablePublications().unsettledCount).toBe(0)
    const receipt = BusPublicationDeliveryReceiptTable
    expect(Database.use(db => db.select().from(receipt).where(eq(receipt.occurrence_id, id)).all())).toContainEqual(
      expect.objectContaining({ subscriber_id: "host:bus-publication-owner", outcome: "ignored",
        error: "BUS_PUBLICATION_OWNER_RETIRED: original source retained for review" }),
    )
  } })
}, 60_000)

for (const cls of ["external_abort", "total_timeout"] as const) {
  test(`a stalled plugin delivery releases its attempt on ${cls} and fences late writes`, () => projectTest(async () => {
    const session = await Session.create({ kind: "assistant" })
    const msg = bundle(session.id)
    await Session.importSnapshot({ info: session, messages: [msg] })
    const controller = new AbortController()
    const unblock = Promise.withResolvers<void>()
    const result = Promise.withResolvers<string>()
    const entered = Promise.withResolvers<void>()
    const unsubscribe = Bus.subscribeAll(event => Bus.deliverPluginEvent(event, async () => {
      entered.resolve()
      await unblock.promise
      try { await Session.updatePart({ ...msg.parts[0]!, text: "late" }) }
      catch (error) { result.resolve((error as Error).message) }
    }), { matches: type => type === Message.Event.PartDelta.type })
    const policy = { ...DefaultLLMActivityPolicy, totalMs: cls === "external_abort" ? 10000 : 100 }
    const terminal: LLMActivityEvent[] = []
    const activity = withLLMActivity({ sessionID: "s", provider: "local", model: "test" }, policy, controller.signal,
      run => Bus.publish(Message.Event.PartDelta, {
        sessionID: "s", messageID: "m", partID: "p", partType: "text", field: "text", delta: "x", value: "x",
      }, { signal: run.signal }), event => { if (event.type === "terminal") terminal.push(event) })
    await entered.promise
    const start = Date.now()
    if (cls === "external_abort") controller.abort(new Error("cancelled"))
    try {
      await expect(activity).rejects.toMatchObject({ cls })
      expect(terminal).toMatchObject([{ type: "terminal", cls }])
      expect(Date.now() - start).toBeLessThan(1500)
    } finally { unsubscribe(); unblock.resolve() }
    expect(await result.promise).toMatch(cls === "external_abort" ? /cancelled/ : /deadline/)
    expect(await Session.messages({ sessionID: session.id })).toMatchObject([msg])
  }))
}

test("the retry deadline starts at the completed cleanup boundary", async () => {
  let cleaned = 0
  const retries: Extract<LLMActivityEvent, { type: "retry" }>[] = []
  const value = await withLLMActivity({ sessionID: "s", provider: "local", model: "test" },
    { ...DefaultLLMActivityPolicy, maxRetries: { default: 1 }, backoffMs: () => 25 }, new AbortController().signal,
    async run => {
      if (run.attempt === 0) throw new Error("The socket connection was closed unexpectedly")
      return "done"
    }, event => { if (event.type === "retry") retries.push(event) },
    { beforeRetry: async () => { await Bun.sleep(45); cleaned = Date.now() } })
  expect(value).toBe("done")
  expect(retries[0]!.ts).toBeGreaterThanOrEqual(cleaned)
  expect(retries[0]!.nextRetryAt).toBe(retries[0]!.ts + 25)
})

test("the live stream coalesces unsent text and prioritizes resync, errors, permissions and terminal status", async () => {
  let push!: (frame: HarnessTransientLiveEvent) => void
  const frames = createHarnessLiveEventStream({
    listAfter: () => [], subscribeWake: () => () => {}, subscribeLive(listener) { push = listener; return () => {} },
  }, { follow: true })
  const first = frames.next()
  const common = { version: 1 as const, sessionID: "s", timestamp: 1 }
  const delta = { ...common, messageID: "m", type: "text_delta" as const, partID: "a", delta: "a", value: "a" }
  push(delta)
  push({ ...delta, delta: "b", value: "ab" })
  expect((await first).value).toMatchObject({ value: "ab", delta: "ab" })
  for (let i = 0; i < 400; i++) push({ ...delta, partID: String(i) })
  push({ ...delta, partID: "large", value: "x".repeat(1100000) })
  push({ ...common, type: "error", name: "Error", message: "failed" })
  push({ ...common, type: "permission_asked", messageID: "m", requestID: "req", toolCallID: "call", toolName: "read",
    effectClass: "read", choices: ["allow"], projectGrantEligible: false, summary: "read file" })
  push({ ...common, type: "status", status: { type: "terminal", reason: "error" } })
  const types: string[] = []
  for await (const frame of frames) {
    types.push(frame.type)
    if (frame.type === "status") break
  }
  expect(types[0]).toBe("resync_required")
  expect(types.length).toBeLessThanOrEqual(256)
  expect(types.slice(-3)).toEqual(["error", "permission_asked", "status"])
})

test("ExtensionHost reserves IDs before registration and waits for reverse rollback on dispose", async () => {
  const host = ExtensionHost.create()
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const order: string[] = []
  const registering = host.register({ id: "one", kind: "subsystem", async register(ctx) {
    ctx.onDispose(() => { order.push("first"); throw new Error("first") })
    entered.resolve()
    await release.promise
    return () => { order.push("last"); throw new Error("last") }
  } })
  await entered.promise
  await expect(host.register({ id: "one", kind: "subsystem", register() {} })).rejects.toMatchObject({ code: "EXTENSION_ALREADY_REGISTERED" })
  const disposal = host.dispose().catch(error => error as AggregateError)
  const failure = registering.catch(error => error as AggregateError)
  release.resolve()
  expect((await failure as AggregateError).errors.map(error => error.message)).toEqual(["Cannot mutate a disposed ExtensionHost", "last", "first"])
  expect((await disposal as AggregateError).errors.map(error => error.message)).toEqual(["last", "first"])
  expect(order).toEqual(["last", "first"])
})

test("a failed late initializer drains other serving leases before disposing their state", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  const serving = Promise.withResolvers<void>()
  const failed = Promise.withResolvers<void>()
  const leave = Promise.withResolvers<void>()
  const order: string[] = []
  const state = Instance.state(() => 1, async () => { order.push("disposed") }, "wave23-late-init")
  const service = Instance.provide({ directory, async fn() {
    state()
    serving.resolve()
    await leave.promise
    order.push("served")
  } })
  await serving.promise
  const late = Instance.provide({ directory, init: async () => { failed.resolve(); throw new Error("init failed") }, fn() {} })
  const rejected = expect(late).rejects.toThrow("init failed")
  await failed.promise
  await rejected
  leave.resolve()
  await service
  expect(order).toEqual(["served", "disposed"])
})

test("replay ownership survives warm, inherited and active Project reentry", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  const run = "wave23-replay"
  Database.immediateTransaction(db => {
    db.insert(RsiOperationTable).values({
      id: run, scope_key: "global", correlation_id: run, idem: run, kind: "evolve", request: {},
      state: "running", phase: "running", due_ms: 1, created_ms: 1, updated_ms: 1,
    }).run()
    db.run(sql`INSERT INTO rsi_family VALUES(${run},'hot')`)
    db.run(sql`INSERT INTO rsi_capsule_revision VALUES(${run},'global',${run},1,'{}','{}','eligible',${Date.now()+60000})`)
    db.run(sql`INSERT INTO rsi_evaluation_plan VALUES(${run},${run},'ablation','{}',1,0,'running')`)
    db.run(sql`INSERT INTO rsi_plan_member VALUES(${run},${run},${run},'{}',1)`)
    db.run(sql`INSERT INTO rsi_capsule_run(id,plan_id,pair_id,arm,rep,attempt,state)
      VALUES(${run},${run},${run},'base',1,1,'running')`)
  })
  const enter = () => Instance.provide({ directory, fn: () => Instance.project.id })
  const expected = await ProjectReplayContext.provide(directory, run, () => Instance.provide({
    directory, replayRunID: run, async fn() {
      const id = Instance.project.id
      expect(await enter()).toBe(id)
      await expect(ProjectReplayContext.provide(directory, "other", enter)).rejects.toThrow("owning execution")
      return id
    },
  }))
  await expect(Project.setPinned({ projectID: expected, pinned: true })).rejects.toMatchObject({ name: "NotFoundError" })
  await expect(enter()).rejects.toThrow("owning execution")
  await expect(Instance.tryProvideActive({ directory, fn: () => Instance.project.id })).rejects.toThrow("owning execution")
  await ProjectReplayContext.provide(directory, run, async () => {
    expect(await enter()).toBe(expected)
    await Instance.provide({ directory, fn: () => Instance.dispose() })
  })
})

test.each(["physical", "retained"])("cold %s parent deletion recovers an interrupted worktree cleanup", async mode => {
  await using project = await memoryDirectory()
  const directory = project.path
  const temp = await Global.createTemporaryDirectory("subagent-worktree-")
  const tree = path.join(temp, "wt")
  await fs.mkdir(tree)
  await fs.writeFile(path.join(tree, "change"), "child")
  const root = await Instance.provide({ directory, async fn() {
    await Project.addSandbox(Instance.project.id, tree)
    const parent = await Session.create({ kind: "assistant", metadata: mode === "retained" ? { globalChatStart: { request_id: "retained" } } : undefined })
    await Instance.provide({ directory: tree, fn: () => Session.create({
      kind: "assistant", parentID: parent.id, metadata: { delegation: {
        worktreeIsolation: true, worktreeState: "active", baseWorktree: directory, worktreeDirectory: tree,
      } },
    }) })
    return parent
  } })
  await Instance.disposeAll()
  Database.close()
  await Instance.provide({ directory, async fn() {
    const remove = fs.rm
    using fail = spyOn(fs, "rm").mockImplementation(async (target, options) => {
      if (target === temp) throw Object.assign(new Error("worktree locked"), { code: "EBUSY" })
      await remove(target, options)
    })
    const deleted = await EngineService.deleteSession(root.id, { projectID: root.projectID })
    expect(deleted).toMatchObject({ ok: true, residue: [{ path: tree }] })
  } })
  await Instance.disposeAll()
  Database.close()
  const { recoverSessionDeletionCleanup } = await import("@/session/deletion-cleanup")
  expect(await recoverSessionDeletionCleanup()).toEqual({ unreconciled: [] })
  await Instance.provide({ directory, async fn() {
    const replay = await EngineService.deleteSession(root.id, { projectID: root.projectID })
    expect(replay).toMatchObject({ ok: true, status: mode === "retained" ? "tombstoned" : "physically_deleted", residue: [] })
    await expect(fs.stat(tree)).rejects.toMatchObject({ code: "ENOENT" })
  } })
})

test("multi-file apply restores earlier writes and replaces the link itself on success", () => projectTest(async directory => {
  const session = await Session.create({ kind: "assistant" })
  const source = path.join(directory, "source")
  const first = path.join(directory, "first")
  const target = path.join(directory, "target")
  const link = path.join(directory, "link")
  await fs.writeFile(source, "new")
  await fs.writeFile(first, "original")
  await fs.writeFile(target, "protected")
  await fs.symlink(target, link, "file")
  const digest = (s: string) => createHash("sha256").update(s).digest("hex")
  const plan = (targetAbs: string, parentDigest: string) => ({ sourceAbs: source, targetAbs, parentDigest, worktreeDigest: digest("new") })
  const owner = { sessionID: session.id, signal: new AbortController().signal }
  const operations = [plan(first, digest("original")), plan(link, "symlink:" + digest(await fs.readlink(link)))]
  const failure = plan(path.join(directory, "late"), "<deleted>")
  const write = fs.writeFile
  using injected = spyOn(fs, "writeFile").mockImplementation(async (file, data, options) => {
    if (file === failure.targetAbs) throw Object.assign(new Error("disk full"), { code: "ENOSPC" })
    await write(file, data, options)
  })
  await expect(commitWorktreeChanges([...operations, failure], owner)).rejects.toThrow("disk full")
  expect(await fs.readFile(first, "utf8")).toBe("original")
  expect(await fs.realpath(link)).toBe(await fs.realpath(target))
  await commitWorktreeChanges(operations, owner)
  expect(await fs.readFile(link, "utf8")).toBe("new")
  expect(await fs.readFile(target, "utf8")).toBe("protected")
}))

test("processor cancellation settles a stalled step-start subscriber and accepts a fresh turn", async () => {
  await using project = await memoryDirectory()
  const provider = startControlledStreamingProvider({ autoRelease: true })
  try {
    await configurePermissionProject(project.path, model, provider.apiURL)
    await Instance.provide({ directory: project.path, init: InstanceBootstrap, async fn() {
      const { id } = await Session.create({ kind: "assistant", title: "Stalled preparation" })
      const port = SessionHarnessDriver.open(id)
      const entered = Promise.withResolvers<void>()
      const stalled = Promise.withResolvers<void>()
      const unsubscribe = Bus.subscribe(Message.Event.PartUpdated, event => {
        if (event.properties.part.sessionID !== id || event.properties.part.type !== "step-start") return
        return Bus.deliverPluginEvent(event, async () => {
          entered.resolve()
          await stalled.promise
        })
      })
      try {
        await port.submit({ type: "user_turn", text: "cancel preparation", agent: "chat", model, wait: false })
        await entered.promise
        const stop = await port.submit({ type: "interrupt" })
        expect(stop.detail).toMatchObject({ interrupted: true, aborted: true })
      } finally {
        unsubscribe()
        stalled.resolve()
      }
      await port.submit({ type: "user_turn", text: "fresh response", agent: "chat", model })
      const history = await Session.messages({ sessionID: id })
      expect(history.at(-1)!.info).toMatchObject({ role: "assistant", finish: "stop" })
    } })
  } finally { provider.server.stop(true) }
})

test("a busy SQLite writer retains the prompt generation until release succeeds", () => projectTest(async directory => {
  const { id } = await Session.create({ kind: "assistant" })
  const owner = SessionPromptState.start(id, directory)!
  const original = SessionPromptOwner.releaseWithInboxWake
  const generations: string[] = []
  const first = Promise.withResolvers<void>()
  using release = spyOn(SessionPromptOwner, "releaseWithInboxWake").mockImplementation(authority => {
    generations.push(authority.generation)
    if (generations.length === 1) {
      first.resolve()
      throw Object.assign(new Error("writer contention"), { code: "SQLITE_BUSY" })
    }
    return original(authority)
  })
  const closing = SessionPromptState.finish(id, owner, directory)
  await first.promise
  expect(SessionPromptState.promptPhase(id, directory)).toBe("closing")
  const generation = SessionPromptOwner.current(id)!.generation
  await closing
  expect(generations).toEqual([generation, generation])
}))

test("an isolated plugin deadline retires a subscriber even without upstream cancellation", async () => {
  const entered = Promise.withResolvers<AbortSignal>()
  const delivery = Bus.deliverPluginEvent({ occurrenceID: "local", type: "event", properties: {} }, async event => {
    entered.resolve(event.signal!)
    await new Promise<void>(() => {})
  })
  const signal = await entered.promise
  await expect(delivery).rejects.toThrow("Plugin event deadline exceeded")
  expect(signal.aborted).toBe(true)
})

test("rollout extraction commits only the current conversation revision", async () => {
  await using project = await memoryDirectory()
  const { SessionRolloutMemory } = await import("@/memory/rollout-summary")
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const provider = startControlledStreamingProvider({
    memoryModelID: model.modelID,
    async memoryReply() {
      entered.resolve()
      await release.promise
      return JSON.stringify({ noop: true })
    },
  })
  try {
    await configurePermissionProject(project.path, model, provider.apiURL)
    await Instance.provide({ directory: project.path, async fn() {
      const { id: sessionID } = await Session.create({ kind: "assistant" })
      async function addTurn() {
        const user = bundle(sessionID)
        delete user.info.orderKey
        delete user.parts[0]!.orderKey
        await Session.persistMessage(user)
        const id = Identifier.ascending("message")
        await Session.persistMessage({
          info: {
            id, sessionID, parentID: user.info.id, author: "chat", role: "assistant", agent: "chat", ...model,
            path: { cwd: project.path, root: project.path }, cost: 0, finish: "stop",
            time: { created: Date.now(), completed: Date.now() },
            tokens: { total: 1, input: 1, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          },
          parts: [{ sessionID, messageID: id, type: "text", text: "reviewed", id: Identifier.ascending("part") }],
        })
      }
      await addTurn()
      const extract = () => SessionRolloutMemory.extractEligibleForProject({ sessionID, minIdleMs: 0 })
      const pending = extract()
      await Promise.race([entered.promise, pending.then(result => { throw new Error(JSON.stringify(result)) })])
      await addTurn()
      release.resolve()
      expect(await pending).toMatchObject({ claimed: 1, noop: 0, failed: 0 })
      expect(await extract()).toMatchObject({ claimed: 1, noop: 1 })
    } })
  } finally {
    release.resolve()
    provider.server.stop(true)
  }
})

test("a retried streaming request revokes the failed step and finishes the original assistant", async () => {
  await using project = await memoryDirectory()
  const provider = startControlledStreamingProvider({ autoRelease: true })
  let requests = 0
  const local = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      if (++requests === 1) return Response.json({ error: { message: "Service unavailable" } }, { status: 503 })
      return fetch(provider.apiURL + "/chat/completions", { method: "POST", headers: { "content-type": "application/json" }, body: await request.text() })
    },
  })
  try {
    await configurePermissionProject(project.path, model, `http://127.0.0.1:${local.port}/v1`)
    await Instance.provide({ directory: project.path, init: InstanceBootstrap, async fn() {
      const session = await Session.create({ kind: "assistant", title: "retry" })
      const port = SessionHarnessDriver.open(session.id)
      const controller = new AbortController()
      const events = port.stream({ signal: controller.signal, types: ["error", "attempt_cleanup", "part_removed", "status"] })
      const frames: unknown[] = []
      const listening = (async () => {
        for await (const frame of events) {
          if (frame.type === "status" && frame.status.type === "terminal") return
          if (frame.type !== "status") frames.push(frame)
        }
      })()
      try {
        await port.submit({ type: "user_turn", text: "respond after retry", agent: "chat", model })
        await Database.awaitEffectIdle(15000)
        await Bus.TestHooks.disposeOwnedState()
        controller.abort()
        await listening
        const history = await Session.messages({ sessionID: session.id })
        const messageID = history.at(-1)!.info.id
        expect(history.at(-1)!.info).toMatchObject({ role: "assistant", finish: "stop" })
        expect(requests).toBe(2)
        expect(frames).toEqual(expect.arrayContaining([
          expect.objectContaining({ type: "part_removed", messageID, partType: "step-start" }),
          expect.objectContaining({ type: "attempt_cleanup", messageID, attempt: 1, disposition: "revoked" }),
        ]))
      } finally { controller.abort() }
    } })
  } finally {
    local.stop(true)
    provider.server.stop(true)
  }
})
