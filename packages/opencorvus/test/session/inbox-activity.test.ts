import * as ManagedOwner from "@/worktree/managed-session-owner"
import { Ownership } from "@/engine/ownership"
import { afterEach, expect, spyOn, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import { sql } from "drizzle-orm"
import { Database, eq } from "@/storage/db"
import { AttachmentStore } from "@/storage/attachment-store"
import { acquireProcessLock } from "@/util/process-lock"
import { withTimeout } from "@/util/await-with-timeout"
import { fn } from "@opencorvus-ai/util/fn"
import { ProviderUsageEventTable } from "@/usage/usage.sql"
import { SessionInboxEventTable, SessionInboxItemTable } from "@/session/session.sql"
import { Bus } from "@/bus"
import { Identifier } from "@/id/id"
import { ensureMissionSession } from "@/mission/session"
import { Instance } from "@/project/instance"
import { RuntimeExecutionAdmissionClosedError, RuntimeExecutionSettlement } from "@/runtime/execution-settlement"
import { UserInputProvenance } from "@/memory/user-input-provenance"
import { Session, SessionStatus } from "@/session"
import { settleInboxOnLoopExit } from "@/session/conversation-turn-adapter"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { SessionInbox } from "@/session/inbox"
import { claimAndAdmitSessionInbox } from "@/session/inbox-admission"
import { SessionPrompt } from "@/session/prompt"
import { MessageStore } from "@/session/message-store"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { configurePermissionProject, startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"
import { holdPromptOwner } from "../fixture/session-prompt-owner"
import { SessionInboxRunner } from "@/session/inbox-runner"
import { SessionPromptState } from "@/session/prompt/state"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test("queue replay reads the pending and claimed originals and restores the latest edited input", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Live queue entries" })
      const enqueue = (text: string) => SessionInbox.enqueue({
        sessionID, requestID: text,
        parts: [{ type: "text", text }],
        metadata: UserInputProvenance.create({ surface: "chat", literalText: text }),
      })
      const past = enqueue("removed")
      SessionInbox.remove({ sessionID, itemID: past.item.id })
      const original = enqueue("claimed")
      const text = "  edited\nwith detail  "
      SessionInbox.edit({ sessionID, itemID: original.item.id, expectedText: "claimed", text })
      using owner = holdPromptOwner(sessionID)
      const active = SessionInbox.claim({ sessionID, target: "next_turn", ownerGeneration: owner.generation })!
      const pending = enqueue("pending")

      const column = SessionInboxItemTable.parts
      const decode = column.mapFromDriverValue.bind(column)
      function observe<T>(run: () => T) {
        const originals: string[] = []
        using _read = spyOn(column, "mapFromDriverValue").mockImplementation((value) => {
          const parts = decode(value)
          originals.push(SessionInbox.literalText(SessionInbox.PartInput.array().parse(parts)))
          return parts
        })
        return { result: run(), originals: originals.sort() }
      }
      const { result: replay, originals } = observe(() => SessionInbox.state(sessionID))
      expect(originals).toEqual(["claimed", "pending"])
      expect(replay.nextTurn).toEqual([pending.item])
      expect(replay.activeClaim).toEqual(active.claim)
      expect(UserInputProvenance.read(replay.activeClaim!.items[0]!.metadata)?.literalText).toBe(text)
      enqueue("selected")
      const cleanup = observe(() => ["unpublished", "removed", "claimed", "selected"].map(requestID =>
        SessionInbox.removePendingRequests({ sessionID, sourceKind: "user", requestIDs: [requestID] }).removedCount,
      ))
      expect(cleanup).toEqual({ result: [0, 0, 0, 1], originals: ["claimed", "pending"] })
      const returned = SessionInbox.returnClaim({ sessionID, claimID: active.claim.claimID, reason: "interrupted" })!
      expect(returned.nextTurn.map((entry) => SessionInbox.literalText(entry.parts))).toEqual([text, "pending"])
      expect(enqueue("removed")).toMatchObject({ item: { id: past.item.id }, deduplicated: true, position: -1 })
    },
  })
})

test("scheduling decodes the events that determine lane membership and recovery keeps the edit", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Edited correction" })
      const queued = SessionInbox.enqueue({ sessionID, lane: "next_step", parts: [{ type: "text", text: "first" }] })
      const itemID = queued.item.id
      SessionInbox.edit({ sessionID, itemID, expectedText: "first", text: "updated" })
      SessionInbox.edit({ sessionID, itemID, expectedText: "updated", text: "final" })
      {
        const events: unknown[] = []
        const column = SessionInboxEventTable.payload
        const decode = column.mapFromDriverValue.bind(column)
        using _read = spyOn(column, "mapFromDriverValue").mockImplementation((raw) => {
          const payload = decode(raw)
          events.push(payload)
          return payload
        })
        expect(SessionInbox.hasPendingNextStep(sessionID)).toBe(true)
        expect(events).toEqual([{ itemID, lane: "next_step" }])
      }
      {
        using owner = holdPromptOwner(sessionID)
        const result = SessionInbox.claim({ sessionID, ownerGeneration: owner.generation, target: "next_step" })
        expect(result?.claim.items).toMatchObject([{ id: itemID, textPreview: "final" }])
      }
      expect(SessionInbox.recoverDeadOwnerClaim(sessionID)).toBe(true)
      expect(SessionInbox.view(sessionID)).toMatchObject({
        revision: 5, nextTurn: [{ id: itemID, textPreview: "final" }], parked: true,
      })
    },
  })
})

test("compound queue changes return the exact committed order and preserve original request lanes", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Compound queue transitions" })
      const enqueue = (requestID: string, lane: SessionInbox.Lane) =>
        SessionInbox.enqueue({ sessionID, requestID, lane, parts: [{ type: "text", text: requestID }] })

      const first = (() => {
        using closing = holdPromptOwner(sessionID)
        SessionPromptOwner.beginInboxClose(sessionID, closing.generation, "finish")
        return enqueue("deferred", "next_step")
      })()
      const a = enqueue("a", "next_step")
      const b = enqueue("b", "next_step")
      const moved = SessionInbox.move({ sessionID, itemID: first.item.id, toIndex: 0 })
      expect(moved.view.nextTurn.map((item) => item.id)).toEqual([first.item.id, a.item.id, b.item.id])
      expect(moved.view).toEqual(SessionInbox.view(sessionID))
      expect(enqueue("deferred", "next_step")).toMatchObject({
        item: { id: first.item.id, lane: "next_turn" }, view: moved.view, deduplicated: true, position: 0,
      })

      enqueue("background-a", "next_turn")
      enqueue("background-b", "next_step")
      const removed = SessionInbox.removePendingRequests({
        sessionID, sourceKind: "user", requestIDs: ["background-a", "background-b"],
      })
      expect(removed.removedCount).toBe(2)
      expect(removed.view).toEqual(SessionInbox.view(sessionID))
      using owner = holdPromptOwner(sessionID)
      const taken = SessionInbox.claim({ sessionID, ownerGeneration: owner.generation, target: "next_turn" })!
      expect(taken.claim.items.map((item) => item.id)).toEqual([first.item.id])
      const cleared = SessionInbox.clear({ sessionID })
      expect(cleared.removedCount).toBe(2)
      expect(SessionInbox.state(sessionID).activeClaim).toEqual(taken.claim)
      const restored = SessionInbox.returnClaim({
        sessionID, claimID: taken.claim.claimID, reason: "aborted_before_admission", activeExecution: false,
      })!
      expect(restored.nextTurn.map((item) => item.id)).toEqual([first.item.id])
      expect(restored).toEqual(SessionInbox.view(sessionID))
    },
  })
})

async function withInboxModel(
  run: (model: SessionInbox.ModelSelection, provider: ReturnType<typeof startControlledStreamingProvider>) => Promise<void>,
) {
  await using project = await memoryProject()
  const provider = startControlledStreamingProvider({ autoRelease: true })
  const model = { providerID: "inbox-claim-test", modelID: "controlled-chat" }
  try {
    await configurePermissionProject(project.path, model, provider.apiURL)
    await Instance.provide({ directory: project.path, fn: () => run(model, provider) })
  } finally {
    provider.server.stop(true)
  }
}

test("a rejected send preserves both lanes until the selected input can really be sent", async () => {
  await withInboxModel(async (model, provider) => {
    const { id: sessionID, directory } = await Session.create({ kind: "assistant", title: "Resume order" })
    const target = { sessionID, directory }
    const add = (lane: SessionInbox.Lane, text: string) => SessionInboxRunner.enqueueAndWake({
      ...target, lane, model, agent: "chat", wakeup: false, parts: [{ type: "text", text }],
    }).item
    const first = add("next_step", "First")
    const second = add("next_turn", "Second")
    const send = () => SessionInboxRunner.sendNow({ ...target, itemID: second.id })
    const parked = SessionInbox.view(sessionID)
    {
      using gate = RuntimeExecutionSettlement.acquireSettlementGate()
      gate.closeAdmission(["session_wake_loop"])
      expect(() => SessionInboxRunner.resumeParked(target)).toThrow(RuntimeExecutionAdmissionClosedError)
      expect(send).toThrow(RuntimeExecutionAdmissionClosedError)
      expect(SessionInbox.view(sessionID)).toEqual(parked)
    }
    expect(send()).toMatchObject({
      mode: "resumed", view: { parked: false, nextTurn: [{ id: second.id }, { id: first.id }] },
    })
    await SessionInboxRunner.waitForDrainForTest(sessionID)
    const history = await Session.messages({ sessionID })
    expect(history.map(row => row.parts.find(part => part.type === "text")?.text))
      .toEqual(["Second", "provider reply 1", "First", "provider reply 2"])
    expect(provider.promptRequests()).toHaveLength(2)
  })
}, 90_000)

test("the committed inbox message reaches the model when immediate receipt reads are interrupted", async () => {
  await withInboxModel(async (model, provider) => {
    const { id: sessionID } = await Session.create({ kind: "assistant", title: "Invoice review" })
    const port = SessionHarnessDriver.open(sessionID)
    const mark = SessionInbox.markAdmittedInTransaction
    const get = MessageStore.get
    let admitted: readonly string[] = []
    let duringHandoff = false
    using observe = spyOn(SessionInbox, "markAdmittedInTransaction").mockImplementation((db, input) => {
      mark(db, input)
      admitted = input.admittedMessageIDs
      duringHandoff = true
      queueMicrotask(() => { duringHandoff = false })
    })
    using fault = spyOn(MessageStore, "get").mockImplementation(fn(get.schema, async ref => {
      if (duringHandoff && admitted.includes(ref.messageID)) throw new Error("Immediate receipt read interrupted")
      return get.force(ref)
    }))
    const text = "Review invoice 9372 for the closing ledger."
    const queued = await port.submit({ type: "steer", lane: "next_turn", text, wakeup: true, model })
    await SessionInboxRunner.waitForDrainForTest(sessionID)
    const history = await Session.messages({ sessionID })
    expect(history.map(({ info }) => info.role)).toEqual(["user", "assistant"])
    expect(admitted).toEqual([history[0]!.info.id])
    expect(history[0]!.info).toMatchObject({ extra: { sessionInboxItemID: queued.detail?.itemID } })
    expect(history[1]!.info).toMatchObject({ parentID: admitted[0], finish: "stop" })
    expect(provider.promptRequests()).toHaveLength(1)
    expect(JSON.stringify(provider.promptRequests()[0])).toContain(text)
  })
}, 60_000)

test("following a waking steer covers startup and standby through the final assistant event", async () => {
  await withInboxModel(async (model, provider) => {
    const session = await Session.create({ kind: "assistant" })
    const port = SessionHarnessDriver.open(session.id)
    for (const text of ["first input", "after standby"]) {
      const before = await port.snapshot()
      await port.submit({ type: "steer", lane: "next_turn", wakeup: true, model, text })
      const snapshot = await port.snapshot()
      const live = await Array.fromAsync(port.events({
        afterSeq: before.latestSeq, follow: true, stopWhenIdle: true, signal: AbortSignal.timeout(30_000),
      }))
      await SessionInboxRunner.waitForDrainForTest(session.id)
      const replay = await Array.fromAsync(port.events({ afterSeq: before.latestSeq }))
      expect(snapshot).toMatchObject({ busy: true, pendingInboxCount: 1 })
      expect(live.at(-1)?.kind).toBe("assistant_turn")
      expect(live).toEqual(replay)
      expect(await port.snapshot()).toMatchObject({ busy: false, latestSeq: live.at(-1)!.seq, pendingInboxCount: 0 })
    }
    const parked = await port.submit({ type: "steer", text: "on request", lane: "next_turn", wakeup: false, model })
    expect(parked.detail).toMatchObject({ view: { parked: true } })
    const standby = await port.snapshot()
    expect(standby).toMatchObject({ pendingInboxCount: 1, busy: false })
    expect(SessionPromptOwner.current(session.id)).toMatchObject({ inbox_wake_seq: 0 })
    const resumed = SessionInboxRunner.resumeParked({ sessionID: session.id, directory: session.directory })
    expect(resumed).toMatchObject({ resumed: true, view: { nextTurn: [{ textPreview: "on request" }] } })
    const events = await Array.fromAsync(port.events({
      afterSeq: standby.latestSeq, follow: true, stopWhenIdle: true, signal: AbortSignal.timeout(30_000),
    }))
    expect(events.at(-1)?.kind).toBe("assistant_turn")
    expect((await Session.get(session.id)).title).toBe("provider reply 1")
    const calls = Database.use(db => db.select({ agent: ProviderUsageEventTable.agent_id })
      .from(ProviderUsageEventTable).where(eq(ProviderUsageEventTable.session_id, session.id))
      .orderBy(ProviderUsageEventTable.occurred_at, ProviderUsageEventTable.id).all())
    const history = await Session.messages({ sessionID: session.id })
    const replies = history.flatMap(({ info }) => info.role === "assistant" ? [info.agent] : [])
    expect(replies).toHaveLength(3)
    // The organizer also bills this session. Compare the title and assistant
    // executions with the same request population as provider.promptRequests().
    const turnAgents = new Set(["title", ...replies])
    expect(calls.flatMap(({ agent }) => agent && turnAgents.has(agent) ? [agent] : [])).toEqual(["title", ...replies])
    expect(provider.promptRequests()).toHaveLength(4)
    expect(SessionPromptOwner.current(session.id)).toMatchObject({ inbox_wake_seq: 0 })
  })
}, 90_000)

test("a competing drain hands off to the exact local owner and a fresh owner takes the queued revision", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Contended start" })
      const sessionID = session.id
      const input = SessionInbox.enqueue({ sessionID, parts: [{ type: "text", text: "pending" }] })
      const owner = SessionPromptState.start(sessionID, project.path)!
      try {
        const revision = () => input.view.revision
        expect(await SessionPrompt.drainInbox(sessionID, revision)).toBe("handed_off")
        expect(SessionPromptState.promptOwner(sessionID)).toBe(owner)
        SessionPromptState.beginTermination(sessionID, owner, session.directory)
        const caller = new AbortController()
        const waiting = SessionPrompt.drainInbox(sessionID, revision, { signal: caller.signal })
        await Bun.sleep(0)
        const reason = new Error("Withdraw the competing drain")
        caller.abort(reason)
        await expect(withTimeout(waiting, 2_000, "withdraw competing drain")).rejects.toBe(reason)
        expect(SessionInbox.view(sessionID).nextTurn).toEqual([input.item])
      } finally {
        await SessionPromptState.finish(sessionID, owner, project.path)
      }
      const started = SessionPromptOwner.acquire({
        sessionID, projectID: session.projectID, directory: session.directory, inboxWake: () => input.view.revision,
      })
      if (!started.acquired) throw new Error("Expected a new inbox owner")
      try {
        expect(SessionPromptOwner.current(sessionID)).toMatchObject({
          generation: started.authority.generation, inbox_wake_seq: input.view.revision,
        })
        const batch = SessionInbox.claim({ sessionID, target: "next_turn", ownerGeneration: started.authority.generation })
        expect(batch?.claim.items).toEqual([input.item])
      } finally {
        SessionPromptOwner.release(started.authority)
      }
    },
  })
})

test("withdrawing a wake during project startup leaves a passive replacement parked until resume", async () => {
  await withInboxModel(async (model, provider) => {
    for (const action of ["clear", "remove", "background"] as const) {
      const { id: sessionID, directory } = await Session.create({ kind: "assistant", title: action })
      const enqueue = (requestID: string, wakeup: boolean) => SessionInboxRunner.enqueueAndWake({
        sessionID, directory, requestID, model, wakeup, lane: "next_turn",
        parts: [{ type: "text", text: requestID }],
      })
      const old = enqueue("job:old", true)
      if (action === "clear") SessionInbox.clear({ sessionID })
      if (action === "remove") SessionInbox.remove({ sessionID, itemID: old.item.id })
      if (action === "background") SessionInbox.removePendingRequests({ sessionID, sourceKind: "user", requestIDs: ["job:old"] })
      const replacement = enqueue("later", false)
      await SessionInboxRunner.waitForDrainForTest(sessionID)
      expect(SessionInbox.view(sessionID)).toMatchObject({
        parked: true, revision: replacement.view.revision, nextTurn: [{ id: replacement.item.id }],
      })
      expect(SessionInboxRunner.resumeParked({ sessionID, directory }).resumed).toBe(true)
      await SessionInboxRunner.waitForDrainForTest(sessionID)
      const history = await Session.messages({ sessionID })
      expect(history.flatMap(({ info }) => info.role === "user" ? [info.extra?.sessionInboxItemID] : []))
        .toEqual([replacement.item.id])
    }
    expect(provider.promptRequests()).toHaveLength(3)
  })
}, 90_000)

test("interrupt covers accepted queue work before ownership and isolates later submissions", async () => {
  await withInboxModel(async (model, provider) => {
    const parked = await Session.create({ kind: "assistant", title: "Early stop" })
    const port = SessionHarnessDriver.open(parked.id)
    const submit = (text: string, wakeup = true) =>
      port.submit({ type: "steer", text, wakeup, model, lane: "next_turn" })
    await submit("first")
    await submit("second")
    expect((await port.submit({ type: "interrupt" })).detail).toMatchObject({ interrupted: true, aborted: true })
    expect(SessionInbox.view(parked.id)).toMatchObject({
      parked: true, nextTurn: [{ textPreview: "first" }, { textPreview: "second" }],
    })
    const fresh = await submit("later")
    expect(fresh.detail?.position).toBe(2)
    await SessionInboxRunner.waitForDrainForTest(parked.id)
    const history = await Session.messages({ sessionID: parked.id })
    expect(history.filter((message) => message.info.role === "user").map((user) =>
      user.parts.find((part) => part.type === "text")?.text)).toEqual(["first", "second", "later"])
    expect(provider.promptRequests()).toHaveLength(3)
  })
}, 90_000)

test("an early clear preserves only the passive input submitted after the interrupt", async () => {
  await withInboxModel(async model => {
    const session = await Session.create({ kind: "assistant", title: "Clear at startup" })
    const port = SessionHarnessDriver.open(session.id)
    await port.submit({ type: "steer", text: "old", wakeup: true, model })
    const stopped = port.submit({ type: "interrupt", clearInbox: true })
    const later = await port.submit({ type: "steer", text: "keep", lane: "next_turn", wakeup: false, model })
    expect((await stopped).detail).toMatchObject({ interrupted: true, aborted: true })
    expect(await port.snapshot()).toMatchObject({ busy: false, pendingInboxCount: 1 })
    expect(SessionInbox.view(session.id)).toMatchObject({
      parked: true, nextTurn: [{ id: later.detail?.itemID, textPreview: "keep" }],
    })
  })
})

test("an early stop preserves direct history and the next queued input owns the reply", async () => {
  await withInboxModel(async (model, provider) => {
    const session = await Session.create({ kind: "assistant", title: "Interrupt direct input" })
    const port = SessionHarnessDriver.open(session.id)
    const sent = await port.submit({ type: "user_turn", text: "canonical", model, agent: "chat", wait: false })
    expect((await port.submit({ type: "interrupt" })).detail).toMatchObject({ interrupted: true, aborted: true })
    expect(await port.snapshot()).toMatchObject({ busy: false, pendingInboxCount: 0 })
    expect((await Session.messages({ sessionID: session.id })).map((message) => message.info.id))
      .toEqual([Identifier.schema("message").parse(sent.detail?.messageID)])

    const queued = await port.submit({ type: "steer", lane: "next_turn", text: "new input", wakeup: true, model })
    await SessionInboxRunner.waitForDrainForTest(session.id)
    const history = await Session.messages({ sessionID: session.id })
    expect(history.map((row) => row.info.role)).toEqual(["user", "user", "assistant"])
    expect(history[1]!.info).toMatchObject({ extra: { sessionInboxItemID: queued.detail?.itemID } })
    expect(history[2]!.info).toMatchObject({
      parentID: history[1]!.info.id, acceptedInputMessageIDs: [sent.detail?.messageID, history[1]!.info.id], finish: "stop",
    })
    expect(provider.promptRequests()).toHaveLength(1)
  })
}, 60_000)

test("normal release transfers only the latest outstanding wake after a prior request was satisfied", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Wake scope" })
      const target = { sessionID, directory: project.path }
      const owner = SessionPromptState.start(sessionID, project.path)!
      using transfer = spyOn(SessionInboxRunner, "wakeReleased").mockReturnValue(true)
      let revision = 0
      try {
        const first = SessionInboxRunner.enqueueAndWake({ ...target, parts: [{ type: "text", text: "original" }] })
        expect(SessionInbox.shouldWakeFromStandby(sessionID, owner)).toBe(true)
        SessionInbox.remove({ sessionID, itemID: first.item.id })
        const queued = SessionInboxRunner.enqueueAndWake({
          ...target, parts: [{ type: "text", text: "wait for resume" }], wakeup: false,
        })
        SessionInbox.shouldWakeFromStandby(sessionID, owner)
        expect(SessionPromptOwner.current(sessionID)).toMatchObject({ inbox_wake_seq: 0 })
        await SessionPromptState.enterStandby(sessionID, owner)
        revision = queued.view.revision
        expect(SessionInboxRunner.resumeParked(target)).toMatchObject({ resumed: true, view: { revision } })
        expect(SessionPromptOwner.current(sessionID)).toMatchObject({ inbox_wake_seq: queued.view.revision })
      } finally {
        await SessionPromptState.finish(sessionID, owner, project.path)
      }
      expect(transfer).toHaveBeenCalledWith(sessionID, project.path, revision)
      using next = holdPromptOwner(sessionID)
      expect(SessionPromptOwner.current(sessionID)).toMatchObject({ generation: next.generation, inbox_wake_seq: revision })
      expect(SessionInbox.view(sessionID)).toMatchObject({ nextTurn: [{ textPreview: "wait for resume" }], parked: true })
    },
  })
})

test.each(["prompt", "sequence", "inbox"])("%s retries the original input after a failed activity write", async path => {
  await withInboxModel(async model => {
    const session = await Session.create({ kind: "assistant", title: "Atomic input" })
    const sessionID = session.id
    const input = (text: string) => ({
      sessionID, agent: "chat", author: "user", model, messageID: Identifier.ascending("message"),
      noReply: true, parts: [{ type: "text" as const, text }],
    })
    const opening = input("opening")
    await SessionPrompt.prompt(opening)
    const entries = (path === "sequence" ? ["first", "second"] : ["first"]).map(input)
    const queued = path === "inbox" ? SessionInbox.enqueue({
      sessionID, model, lane: "next_step", parts: entries[0]!.parts,
    }).item : undefined
    async function deliver(target: SessionInbox.Lane) {
      if (path === "prompt") return [await SessionPrompt.prompt(entries[0]!)]
      if (path === "sequence") {
        await SessionPrompt.persistNoReplySequence(entries.map(input => ({ input })))
      } else {
        using owner = holdPromptOwner(sessionID)
        const admitted = await claimAndAdmitSessionInbox({
          session, target, ownerGeneration: owner.generation, abort: new AbortController().signal,
        })
        expect(admitted).toBe(true)
      }
      return (await Session.messages({ sessionID })).slice(1)
    }

    await Database.awaitEffectIdle(10_000)
    Database.use(db => db.run(sql.raw(`CREATE TEMP TRIGGER fail_input_touch BEFORE UPDATE OF time_updated ON session
      WHEN OLD.id = '${sessionID}'
      BEGIN SELECT RAISE(ABORT, 'activity update interrupted'); END`)))
    try {
      await expect(deliver("next_step")).rejects.toThrow("activity update interrupted")
    } finally {
      Database.use(db => db.run(sql.raw("DROP TRIGGER fail_input_touch")))
    }
    await Database.awaitEffectIdle(10_000)
    Database.close()
    const history = () => Session.messages({ sessionID }).then(rows => rows.map(row => row.info.id))
    if (queued) expect(SessionInbox.state(sessionID).nextTurn.map(item => item.id)).toEqual([queued.id])
    expect(await history()).toEqual([opening.messageID])
    const delivered = await deliver("next_turn")
    if (queued) expect(delivered[0]!.info).toMatchObject({ extra: { sessionInboxItemID: queued.id } })
    else expect(delivered.map(row => row.info.id)).toEqual(entries.map(entry => entry.messageID))
    expect(await history()).toEqual([opening.messageID, ...delivered.map(row => row.info.id)])
  })
}, 60_000)

test("an owner change during preparation returns the original batch for the successor", async () => {
  await withInboxModel(async (model) => {
    const session = await Session.create({ kind: "assistant", title: "Transfer during admission" })
    const sessionID = session.id
    const enqueue = (text: string) => SessionInbox.enqueue({
      sessionID, model, lane: "next_step", parts: [{ type: "text", text }],
    }).item.id
    const ids = [enqueue("first correction"), enqueue("second correction")]
    using previous = holdPromptOwner(sessionID)
    const inflight = claimAndAdmitSessionInbox({
      session, target: "next_step", ownerGeneration: previous.generation, abort: new AbortController().signal,
    })
    expect(SessionInbox.state(sessionID).activeClaim?.items.map((item) => item.id)).toEqual(ids)
    using successor = holdPromptOwner(sessionID)
    await expect(inflight).rejects.toMatchObject({ name: "SessionPromptGenerationLostError", sessionID })
    expect(() => SessionInbox.claim({ sessionID, target: "next_turn", ownerGeneration: previous.generation }))
      .toThrow(SessionPromptOwner.GenerationLostError)
    expect(SessionInbox.state(sessionID).nextTurn.map((item) => item.id)).toEqual(ids)

    for (const id of ids) {
      const result = await claimAndAdmitSessionInbox({
        session, target: "next_turn", ownerGeneration: successor.generation, abort: new AbortController().signal,
      })
      expect(result).toBe(true)
      expect((await Session.messages({ sessionID })).at(-1)?.info).toMatchObject({ extra: { sessionInboxItemID: id } })
    }
    const messages = await Session.messages({ sessionID })
    expect(messages.map((item) => item.info.role === "user" && item.info.extra?.sessionInboxItemID)).toEqual(ids)
  })
})

test("interrupt returns an attachment batch while its first file is locked, then the next owner delivers it in order", async () => {
  await withInboxModel(async (model) => {
    const session = await Session.create({ kind: "assistant", title: "Attachment transfer" })
    const sessionID = session.id
    const files = await Promise.all(["first", "second"].map(async text => {
      const { mime, url, filename } = await AttachmentStore.write(session.projectID, Buffer.from(text), "text/plain", text + ".txt")
      return { type: "file" as const, mime, url, filename }
    }))
    const ids = [files, files.slice(1)].map(parts =>
      SessionInbox.enqueue({ sessionID, model, lane: "next_step", parts }).item.id)
    const first = AttachmentStore.nameFromUrl(files[0]!.url)!
    const unlock = await acquireProcessLock(AttachmentStore.resolveAbsolute(session.projectID, first.name)!, { realpath: false })
    const entered = Promise.withResolvers<void>()
    const previous = AttachmentStore.TestHooks.afterVerifiedBlobStat
    AttachmentStore.TestHooks.afterVerifiedBlobStat = ({ projectID, name }) => {
      if (projectID === session.projectID && name === AttachmentStore.nameFromUrl(files[1]!.url)!.name) entered.resolve()
    }
    const owner = SessionPromptState.start(sessionID, session.directory)!
    const pending = claimAndAdmitSessionInbox({
      session, ownerGeneration: SessionPromptOwner.current(sessionID)!.generation, target: "next_step", abort: owner,
    }).catch((error: unknown) => error).finally(() => SessionPromptState.finish(sessionID, owner, session.directory))
    try {
      await withTimeout(entered.promise, 10_000, "parallel attachment verification")
      const stopped = SessionHarnessDriver.open(sessionID).submit({ type: "interrupt", clearInbox: false })
      const [cause, receipt] = await withTimeout(Promise.all([pending, stopped]), 5_000, "stop during attachment lock")
      expect(receipt.detail).toMatchObject({ interrupted: true, aborted: true })
      expect(cause).toBe(owner.reason)
      expect(cause).toMatchObject({ name: "ExecutionCancellationError" })
      expect(SessionInbox.state(sessionID).nextTurn.map(item => item.id)).toEqual(ids)
    } finally {
      AttachmentStore.TestHooks.afterVerifiedBlobStat = previous
      await unlock()
      await pending
    }
    using successor = holdPromptOwner(sessionID)
    for (const id of ids) {
      const result = await claimAndAdmitSessionInbox({
        session, target: "next_turn", ownerGeneration: successor.generation, abort: new AbortController().signal,
      })
      expect(result).toBe(true)
      expect((await Session.messages({ sessionID })).at(-1)?.info).toMatchObject({ extra: { sessionInboxItemID: id } })
    }
    const messages = await Session.messages({ sessionID })
    expect(messages.map(message => message.parts)).toMatchObject([files, files.slice(1)])
  })
}, 30_000)

test("interrupt clears the in-flight batch and preserves a new input received while stopping", async () => {
  await withInboxModel(async (model) => {
    const session = await Session.create({ kind: "assistant", title: "Stop and clear" })
    const sessionID = session.id
    const enqueue = (text: string, lane: SessionInbox.Lane) =>
      SessionInbox.enqueue({ sessionID, model, lane, parts: [{ type: "text", text }] }).item.id
    const earlier = [enqueue("steer A", "next_step"), enqueue("steer B", "next_step"), enqueue("later", "next_turn")]
    const owner = SessionPromptState.start(sessionID, session.directory)!
    const pending = claimAndAdmitSessionInbox({
      session, ownerGeneration: SessionPromptOwner.current(sessionID)!.generation, target: "next_step", abort: owner,
    }).catch((error) => error.name).finally(() => SessionPromptState.finish(sessionID, owner, session.directory))
    const stopping = SessionHarnessDriver.open(sessionID).submit({ type: "interrupt", clearInbox: true })
    const fresh = SessionInbox.enqueue({
      sessionID, model, lane: "next_turn", parts: [{ type: "text", text: "new during release" }],
    }, { wakeup: false }).item.id
    expect(await pending).toBe("ExecutionCancellationError")
    expect((await stopping).detail).toMatchObject({ aborted: true, inboxRevision: 7 })
    expect(SessionInbox.view(sessionID).nextTurn.map((item) => item.id)).toEqual([fresh])
    const events = Database.use((db) => db.select().from(SessionInboxEventTable)
      .where(eq(SessionInboxEventTable.session_id, sessionID)).orderBy(SessionInboxEventTable.seq).all())
    expect(events.slice(-3)).toMatchObject([
      { kind: "returned" },
      { kind: "cleared", payload: { itemIDs: earlier } },
      { kind: "enqueued", payload: { itemID: fresh } },
    ])
  })
})

test("a closing generation hands off committed steering and same-revision resume in queue order", async () => {
  await withInboxModel(async (model, provider) => {
    for (const mode of ["steer", "resume"] as const) {
      const { id: sessionID, directory } = await Session.create({ kind: "assistant", title: mode })
      const owner = SessionPromptState.start(sessionID, directory)!
      const submit = (requestID: string, lane: SessionInbox.Lane) => SessionInbox.enqueue({
        sessionID, model, requestID, lane, parts: [{ type: "text", text: requestID }],
      })
      submit("earlier", "next_turn")
      SessionPromptState.beginTermination(sessionID, owner, directory)
      // The committing process has no access to the driver's in-memory state.
      if (mode === "steer") expect(submit("after", "next_step").item.lane).toBe("next_turn")
      else expect(SessionInbox.requestResume(sessionID).view.revision).toBe(1)
      SessionPromptState.beginTermination(sessionID, owner, directory)
      await SessionPromptState.finish(sessionID, owner, directory)
      await SessionInboxRunner.waitForDrainForTest(sessionID)
      const history = await Session.messages({ sessionID })
      expect(history.flatMap(({ info }) => info.role === "user" ? [info.extra?.sessionInboxRequestID] : []))
        .toEqual(mode === "steer" ? ["earlier", "after"] : ["earlier"])
    }
    expect(provider.promptRequests()).toHaveLength(3)
  })
}, 90_000)

test("an explicit clear counts stranded inputs and publishes the committed revision", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Clear after owner exit" })
      const first = SessionInbox.enqueue({ sessionID, parts: [{ type: "text", text: "stranded" }] })
      {
        using owner = holdPromptOwner(sessionID)
        SessionInbox.claim({ sessionID, ownerGeneration: owner.generation, target: "next_turn" })
      }
      expect(await SessionHarnessDriver.open(sessionID).snapshot()).toMatchObject({ busy: false, pendingInboxCount: 1 })
      const views: SessionInbox.View[] = []
      const unsubscribe = Bus.subscribe(SessionInbox.Event.Updated, ({ properties }) => views.push(properties.view))
      try {
        const cleared = SessionInbox.clear({ sessionID, reason: "operator_clear" })
        expect(cleared).toMatchObject({ removedCount: 1, view: { revision: 4, nextTurn: [], parked: false } })
        expect(views).toEqual([cleared.view])
        const retry = SessionInbox.enqueue({ sessionID, requestID: "new", parts: first.item.parts })
        expect(retry.view.nextTurn.map((item) => item.id)).toEqual([retry.item.id])
      } finally {
        unsubscribe()
      }
    },
  })
})

test("queue events, wakeups and cancellation handoff use the outer commit", async () => {
  await using project = await memoryProject()
  const directory = project.path
  await Instance.provide({
    directory,
    fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Queue commit" })
      const owner = SessionPromptState.start(sessionID, directory)!
      SessionInbox.enqueue({ sessionID, parts: [{ type: "text", text: "initial" }] })
      const views: SessionInbox.View[] = []
      const wakes: number[] = []
      const unsubscribe = Bus.subscribe(SessionInbox.Event.Updated, ({ properties }) => {
        if (properties.sessionID === sessionID) views.push(properties.view)
      })
      const stop = SessionInbox.subscribeWake(sessionID, () => wakes.push(SessionInbox.state(sessionID).revision))
      const rollback = (run: () => void) => {
        const cancel = new Error("cancel enclosing operation")
        expect(() => Database.immediateTransaction<void>(() => {
          run()
          throw cancel
        })).toThrow(cancel)
      }
      try {
        const resume = () => SessionInboxRunner.resumeParked({ sessionID, directory })
        rollback(resume)
        Database.immediateTransaction(resume)
        SessionPromptState.beginTermination(sessionID, owner, directory)
        const enqueue = (text: string) => SessionInboxRunner.enqueueAndWake({
          sessionID, directory, parts: [{ type: "text", text }],
        })
        rollback(() => enqueue("cancelled"))
        // Normal close retains the committed resume for revision 1. Only Stop clears it.
        expect(SessionPromptOwner.current(sessionID)).toMatchObject({ inbox_closing: true, inbox_wake_seq: 1 })
        const accepted = Database.immediateTransaction(() => enqueue("accepted"))
        expect(SessionPromptOwner.current(sessionID)).toMatchObject({ inbox_closing: true, inbox_wake_seq: 2 })

        expect(views).toEqual([accepted.view])
        expect(wakes).toEqual([1, 2])
        expect(accepted.view.nextTurn.map((item) => item.textPreview)).toEqual(["initial", "accepted"])
      } finally {
        stop()
        unsubscribe()
        await SessionPromptState.release(sessionID, directory)
      }
    },
  })
})

test("a peer queue replacement becomes visible with its own revision at the next scheduling read", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Queue replacement" })
      const first = SessionInbox.enqueue({ sessionID, parts: [{ type: "text", text: "First input" }] })
      const nextID = Identifier.ascending("session_inbox_item")
      const peer = new SQLite(Database.Path())
      try {
        // Commit after the original item rows are fetched. Decode the real stored value unchanged.
        const column = SessionInboxItemTable.parts
        const decode = column.mapFromDriverValue.bind(column)
        using _read = spyOn(column, "mapFromDriverValue").mockImplementationOnce((value) => {
          peer.transaction(() => {
            const now = Date.now()
            peer.run(
              "INSERT INTO session_inbox_item(id,session_id,source_kind,author,agent,parts,time_created) VALUES(?,?,?,?,?,?,?)",
              [nextID, sessionID, "user", "user", "chat", JSON.stringify([{ type: "text", text: "Replacement" }]), now],
            )
            for (const [seq, kind, payload] of [
              [2, "removed", { itemID: first.item.id }],
              [3, "enqueued", { itemID: nextID, lane: "next_step" }],
            ] as const) {
              peer.run(
                "INSERT INTO session_inbox_event(id,session_id,seq,kind,payload,time_created) VALUES(?,?,?,?,?,?)",
                [Identifier.ascending("session_inbox_event"), sessionID, seq, kind, JSON.stringify(payload), now],
              )
            }
          }).immediate()
          return decode(value)
        })
        expect(SessionInbox.state(sessionID)).toMatchObject({ revision: 1, nextTurn: [{ id: first.item.id }] })
        expect(SessionInbox.state(sessionID)).toMatchObject({ revision: 3, nextStep: [{ id: nextID }] })
      } finally {
        peer.close(true)
      }
    },
  })
})

test.each(["assistant", "mission"] as const)("%s publishes the parked inbox after the originating request exits", async (kind) => {
  await using project = await memoryProject(`inbox-exit-${kind}`)
  const exit = Promise.withResolvers<void>()
  const views: SessionInbox.View[] = []
  const run = await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = kind === "mission"
        ? await ensureMissionSession({
            missionID: "inbox-exit",
            defaultCwd: project.path,
            productPillar: "work",
            heldExpertSquadIDs: ["base"],
          })
        : await Session.create({ kind, title: "Queue exit" })
      const owner = SessionPromptState.start(session.id, project.path)!
      SessionStatus.markContinuingPromptGeneration(session.id, owner)
      const queued = SessionInbox.enqueue({
        sessionID: session.id,
        lane: "next_turn",
        parts: [{ type: "text", text: "Inspect the report" }],
      }, { wakeup: false })
      expect(queued.view.capabilities.steer).toBe(true)
      await SessionPromptState.finish(session.id, owner, project.path)
      const unsubscribe = Bus.subscribe(SessionInbox.Event.Updated, ({ properties }) => {
        if (properties.sessionID === session.id) views.push(properties.view)
      })
      return {
        queued,
        unsubscribe,
        finished: exit.promise.then(() => settleInboxOnLoopExit({ session, directory: project.path })),
      }
    },
  })
  try {
    exit.resolve()
    await run.finished
    expect(views).toMatchObject([{
      revision: run.queued.view.revision,
      nextTurn: [{ id: run.queued.item.id }],
      parked: true,
      capabilities: { resume: true },
    }])
  } finally {
    run.unsubscribe()
  }
})

test("inbox stays steerable between assistant steps and parks at standby", async () => {
  await using project = await memoryProject("inbox-activity")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Preparing step" })
      const other = await Session.create({ kind: "assistant", title: "Parked" })
      const sessionID = session.id
      const user = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID,
        role: "user",
        author: "user",
        agent: "work",
        model: { providerID: "test", modelID: "inbox-activity" },
        time: { created: Date.now() },
      })
      const owner = SessionPromptState.start(sessionID, project.path)
      if (!owner) throw new Error("Expected a local prompt owner")
      try {
        SessionPromptState.beginExecutionOccurrence(sessionID, user.id, owner)
        await SessionStatus.set(sessionID, { type: "streaming" }, { promptGenerationOwner: owner })
        expect(SessionPromptOwner.activeExecution(sessionID)?.inputMessageID).toBe(user.id)
        const parts = [{ type: "text" as const, text: "Also report returns" }]
        const queued = SessionInbox.enqueue({ sessionID, parts, lane: "next_turn" })
        expect(queued.view).toMatchObject({ parked: false, capabilities: { steer: true } })
        expect(SessionInbox.enqueue({ sessionID: other.id, parts, lane: "next_turn" }).view.parked).toBe(true)
        {
          using gate = RuntimeExecutionSettlement.acquireSettlementGate()
          gate.closeAdmission(["session_wake_loop"])
          expect(() => SessionInboxRunner.sendNow({ sessionID, directory: project.path, itemID: queued.item.id }))
            .toThrow(SessionInbox.MoveConflictError)
          expect(() => SessionInbox.move({ sessionID, itemID: queued.item.id, kind: "steer" }))
            .toThrow(RuntimeExecutionAdmissionClosedError)
          expect(SessionInbox.view(sessionID)).toEqual(queued.view)
        }
        const sent = SessionInbox.move({ sessionID, itemID: queued.item.id, kind: "steer" })
        expect(sent).toMatchObject({ steered: true, view: { nextStep: [{ id: queued.item.id }] } })
        await SessionPromptState.enterStandby(sessionID, owner)
        expect(SessionPromptOwner.current(sessionID)).toMatchObject({ active_input_message_id: null, inbox_closing: false })
        expect(SessionInbox.view(sessionID)).toMatchObject({ parked: true, capabilities: { resume: true } })
      } finally {
        await SessionPromptState.finish(sessionID, owner, project.path)
      }
    },
  })
})

test("a committed closing wake reaches one reply even when worktree release fails", async () => {
  await withInboxModel(async (model, provider) => {
    const { id: sessionID, directory } = await Session.create({ kind: "assistant", title: "Wake handoff" })
    const owner = SessionPromptState.start(sessionID, directory)!
    await Ownership.Worktree.record({
      taskID: Identifier.ascending("task"), sessionID, primaryWorktreeDir: Instance.worktree, worktreeDir: directory,
      now: Date.now(),
    })
    SessionPromptState.beginTermination(sessionID, owner, directory)
    const accepted = SessionInboxRunner.enqueueAndWake({
      sessionID, directory, model, agent: "chat", requestID: "handoff", parts: [{ type: "text", text: "Resume" }],
    })
    expect(accepted.view.revision).toBe(1)
    using release = spyOn(ManagedOwner, "releaseManagedWorktreeSessionOwner").mockRejectedValueOnce(new Error("release held"))
    await expect(SessionPromptState.finish(sessionID, owner, directory)).rejects.toThrow("release held")
    await SessionInboxRunner.waitForDrainForTest(sessionID)
    const history = await Session.messages({ sessionID })
    expect(history.map(row => row.parts.find(part => part.type === "text")?.text)).toEqual(["Resume", "provider reply 1"])
    expect(provider.promptRequests()).toHaveLength(1)
  })
}, 90_000)

test("transport retry recovers an interrupted handoff after reopening the database", async () => {
  await withInboxModel(async (model, provider) => {
    const { id: sessionID, directory } = await Session.create({ kind: "assistant", title: "Interrupted handoff" })
    const request = {
      sessionID, directory, model, agent: "chat", requestID: "recover-transfer",
      parts: [{ type: "text" as const, text: "Recover" }],
    }
    const owner = SessionPromptState.start(sessionID, directory)!
    SessionPromptState.beginTermination(sessionID, owner, directory)
    const accepted = SessionInboxRunner.enqueueAndWake(request)
    {
      using interrupted = spyOn(SessionInboxRunner, "wakeReleased").mockReturnValueOnce(false)
      await SessionPromptState.finish(sessionID, owner, directory)
    }
    await Database.awaitEffectIdle(10_000)
    Database.close()
    expect(SessionPromptOwner.pendingHandoff(sessionID)).toBe(accepted.view.revision)
    expect(SessionInboxRunner.enqueueAndWake(request)).toMatchObject({ deduplicated: true, item: { id: accepted.item.id } })
    await SessionInboxRunner.waitForDrainForTest(sessionID)
    const history = await Session.messages({ sessionID })
    expect(history.map(row => row.parts.find(part => part.type === "text")?.text)).toEqual(["Recover", "provider reply 1"])
    expect(provider.promptRequests()).toHaveLength(1)
    expect(SessionPromptOwner.pendingHandoff(sessionID)).toBe(0)
  })
}, 60_000)
