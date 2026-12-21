import { afterEach, expect, spyOn, test } from "bun:test"
import path from "node:path"
import { writeFile } from "node:fs/promises"
import { startControlledStreamingProvider, writeControlledProject } from "./fixture/controlled-streaming-provider"
import { SessionPrompt } from "../src/session/prompt"
import { SessionPromptState } from "../src/session/prompt/state"
import { completedReplyToUserMessage, operatorInputStop, recordOperatorInputStop } from "../src/session/completed-reply"
import { CompactionPolicyCase } from "../script/compaction-policy-case"
import { Identifier } from "../src/id/id"
import { Instance } from "../src/project/instance"
import { collectLoopState, currentUnacceptedInputBatch, partitionPendingDelivery } from "../src/runtime/agent-loop"
import { Session } from "../src/session"
import { SessionEventLog } from "../src/session/event-log"
import { SessionHarnessDriver } from "../src/session/harness-driver"
import { SessionInboxRunner } from "../src/session/inbox-runner"
import { SessionInbox } from "../src/session/inbox"
import { claimAndAdmitSessionInbox } from "../src/session/inbox-admission"
import { holdPromptOwner } from "./fixture/session-prompt-owner"
import { SessionCompaction } from "../src/session/compaction"
import { CompactionCoverage } from "../src/session/compaction-coverage"
import { Message } from "../src/session/message"
import { MessageStore } from "../src/session/message-store"
import { SessionRuntimeContext } from "../src/session/runtime-context"
import { Database } from "../src/storage/db"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)
const target = { providerID: "chronology-contract", modelID: "continuation" }
type History = Awaited<ReturnType<typeof CompactionPolicyCase.history>>

async function prepareCheckpoint(history: History, sessionID: string, parentID: string, anchorID: string, tailID?: string) {
  const created = await history.assistant(
    sessionID,
    parentID,
    "The export is complete; recover its saved result next.",
    false,
  )
  const info = Message.Assistant.parse(
    await Session.updateMessage({
      ...created,
      author: "compaction",
      agent: "compaction",
      summary: true,
      time: { ...created.time, completed: Date.now() },
    }),
  )
  return {
    info,
    part: {
      id: Identifier.ascending("part"),
      messageID: info.id,
      sessionID,
      type: "compaction" as const,
      auto: true,
      anchor_id: anchorID,
      ...(tailID ? { tail_start_id: tailID } : {}),
    },
  }
}

async function checkpoint(...args: Parameters<typeof prepareCheckpoint>) {
  const input = await prepareCheckpoint(...args)
  await Session.publishCompactionCheckpoint(input)
  return input.info
}

async function tail(history: History, sessionID: string, parentID: string) {
  const info = await history.assistant(sessionID, parentID, "Export execution completed with a saved original.", false)
  const started = Date.now()
  await Session.updatePart({ id: Identifier.ascending("part"), messageID: info.id, sessionID, type: "step-start" })
  await Session.updatePart({
    id: Identifier.ascending("part"),
    messageID: info.id,
    sessionID,
    type: "tool",
    tool: "read",
    callID: "call_" + info.id,
    state: {
      status: "completed",
      input: { filePath: "inventory.json" },
      title: "Inventory",
      output: '{"rows":1500}',
      metadata: {},
      time: { start: started, end: started + 1 },
    },
  })
  return Message.Assistant.parse(
    await Session.updateMessage({
      ...info,
      finish: "tool-calls",
      time: { ...info.time, completed: Date.now() },
    }),
  )
}

async function arrange(placement: "none" | "before" | "at" | "after") {
  const session = await Session.create({ kind: "assistant", title: "User chronology" })
  const history = await CompactionPolicyCase.history({ target, project: Instance.directory })
  const initial = await history.user(session.id, "Inspect the export program first.")
  await history.assistant(session.id, initial.id, "The program and sources were inspected.")
  const before = placement === "before" ? await tail(history, session.id, initial.id) : undefined
  const current = await history.user(session.id, "Now run the export and recover the complete result.")
  const after = placement === "after" ? await tail(history, session.id, current.id) : undefined
  const retained = before ?? after ?? (placement === "at" ? current : undefined)
  const summary = await checkpoint(history, session.id, current.id, initial.id, retained?.id)
  return { session, history, initial, current, summary, retained }
}

for (const placement of ["none", "before", "at", "after"] as const) {
  test(`checkpoint separates covered input from ${placement} source tail`, async () => {
    await using project = await memoryProject("chronology-" + placement)
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const f = await arrange(placement)
        const original = await MessageStore.get({ sessionID: f.session.id, messageID: f.current.id })
        const projected = await Message.filterCompacted(MessageStore.stream(f.session.id))
        const expected =
          placement === "none"
            ? [f.initial.id, f.current.id, f.summary.id]
            : placement === "after"
              ? [f.initial.id, f.current.id, f.summary.id, f.retained!.id]
              : placement === "before"
                ? [f.initial.id, f.summary.id, f.retained!.id, f.current.id]
                : [f.initial.id, f.summary.id, f.current.id]
        expect(projected.map((m) => m.info.id)).toEqual(expected)
        expect(collectLoopState(projected).lastUser.id).toBe(f.current.id)
        const repeated = SessionCompaction.TestHooks.repeatedCompactionInput(projected, f.current.id)!
        expect(repeated.head.map((m) => m.info.id)).toEqual(expected.slice(expected.indexOf(f.summary.id)))
        expect(await MessageStore.get({ sessionID: f.session.id, messageID: f.current.id })).toEqual(original)
        Database.close()
        expect((await Message.filterCompacted(MessageStore.stream(f.session.id))).map((m) => m.info.id)).toEqual(
          expected,
        )
      },
    })
  })
}

test("covered intermediate instructions retain their chronological roles before the checkpoint", async () => {
  await using project = await memoryProject("chronology-intermediate")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Intermediate inputs" })
      const history = await CompactionPolicyCase.history({ target, project: project.path })
      const initial = await history.user(session.id, "Initial inventory scope.")
      const middle = await history.user(session.id, "Keep the south warehouse unchanged.")
      await history.assistant(session.id, middle.id, "The south constraint was received.")
      const current = await history.user(session.id, "Apply the north correction once.")
      const summary = await checkpoint(history, session.id, current.id, initial.id)
      const projected = await Message.filterCompacted(MessageStore.stream(session.id))
      expect(projected.map((m) => [m.info.id, m.info.role])).toEqual([
        [initial.id, "user"],
        [middle.id, "user"],
        [current.id, "user"],
        [summary.id, "assistant"],
      ])
      expect(projected.find((m) => m.info.id === middle.id)?.parts).toEqual(
        (await MessageStore.get({ sessionID: session.id, messageID: middle.id })).parts,
      )
    },
  })
})

test("a genuinely subsequent user remains after the completed checkpoint", async () => {
  await using project = await memoryProject("chronology-next-input")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const f = await arrange("none")
      const next = await f.history.user(f.session.id, "A genuinely new instruction after the checkpoint.")
      const projected = await Message.filterCompacted(MessageStore.stream(f.session.id))
      expect(projected.map((m) => m.info.id)).toEqual([f.initial.id, f.current.id, f.summary.id, next.id])
      expect(collectLoopState(projected).lastUser.id).toBe(next.id)
    },
  })
})

test("reply admission reads operator stops once per batch after reopening", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  const provider = startControlledStreamingProvider({ autoRelease: true })
  try {
    await writeControlledProject(directory, target, provider.apiURL)
    const measure = async (size: number) => {
      const { sessionID, stopped, accepted } = await Instance.provide({ directory, fn: async () => {
        const { id } = await Session.create({ kind: "assistant", title: "Batch receipts" })
        const history = await CompactionPolicyCase.history({ target, project: directory })
        const stopped = await history.user(id, "Withdraw this request.")
        {
          using owner = holdPromptOwner(id)
          Database.immediateTransaction(db => recordOperatorInputStop(db, id, stopped.id, owner.generation, {
            actor: "user", source: "session.abort", surface: "api", targetSessionID: id,
            requestID: "withdraw", reason: "Withdraw the first request.",
          }))
        }
        const accepted: string[] = []
        for (let i = 0; i < size; i++) accepted.push((await history.user(id, `Check invoice ${i}.`)).id)
        return { sessionID: id, stopped: stopped.id, accepted }
      } })
      await Instance.disposeAll()
      Database.close()
      return Instance.provide({ directory, fn: async () => {
        try {
          expect(operatorInputStop(sessionID, stopped)?.requestID).toBe("withdraw")
          using statements = spyOn(Database.Client().$client, "prepare")
          const reply = await SessionPrompt.loop({ sessionID, reply_to_message_id: accepted.at(-1)! })
          const reads = statements.mock.calls.filter(([sql]) => /^select /i.test(sql) && sql.includes("$.control_kind")).length
          const stored = (await Session.messages({ sessionID })).at(-1)!
          expect(stored.info).toMatchObject({
            id: reply.info.id, role: "assistant", parentID: accepted.at(-1), acceptedInputMessageIDs: accepted, finish: "stop",
          })
          return reads
        } finally {
          await SessionPromptState.release(sessionID, directory)
        }
      } })
    }
    const small = await measure(3)
    const large = await measure(17)
    expect(small).toBeGreaterThan(0)
    expect(large).toBe(small)
    expect(provider.promptRequests().map(r => (r.body as { stream: boolean }).stream)).toEqual([true, true])
  } finally {
    await provider.server.stop(true)
  }
}, 120_000)

test("a reopened checkpoint merges long queues on both sides in linear passes", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id } = await Session.create({ kind: "assistant", title: "Queued corrections" })
    const history = await CompactionPolicyCase.history({ target, project: project.path })
    const anchor = await history.user(id, "Collect receipts.")
    async function queue(label: string) {
      const ids: string[] = []
      for (let index = 0; index < 64; index++) {
        const user = await history.user(id, `${label} ${index}`)
        await Session.updateMessage({ ...user, pendingDelivery: true })
        ids.push(user.id)
      }
      return ids
    }
    const early = await queue("First batch")
    const source = await history.user(id, "Review all corrections.")
    const waiting = await queue("Next batch")
    const summary = await checkpoint(history, id, source.id, anchor.id)
    Database.close()
    const stored = await Session.messages({ sessionID: id })
    expect(MessageStore.pendingInputCount(id)).toBe(128)
    async function replay(size: number) {
      const before = [anchor.id, ...early.slice(0, size), source.id]
      const after = waiting.slice(0, size)
      const expected = [...before, summary.id, ...after]
      const included = new Set(expected)
      let visits = 0
      const rows = stored.filter(row => included.has(row.info.id)).map(row => ({
        get info() {
          visits++
          return row.info
        },
        parts: row.parts,
      }))
      const view = await Message.compactedHistory(rows.reverse())
      const cost = visits
      expect(view.messages.map(row => row.info.id)).toEqual(expected)
      expect(view.inputHistory.map(row => row.info.id)).toEqual([...before, ...after])
      expect(view.newest?.id).toBe(summary.id)
      return cost
    }
    const half = await replay(32)
    const full = await replay(64)
    expect(full).toBeLessThanOrEqual(half * 2)
  } })
}, 90_000)

test("a full checkpoint retains pending originals in order through their subsequent admission", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID } = await Session.create({ kind: "assistant", title: "Checkpoint delivery" })
    const history = await CompactionPolicyCase.history({ target, project: project.path })
    const anchor = await history.user(sessionID, "Main inventory.")
    const pending = async (text: string) => {
      const input = await history.user(sessionID, text)
      await Session.updateMessage({ ...input, pendingDelivery: true })
      return input.id
    }
    const original = "detail ".repeat(200) + "Preserve all receipts." + "evidence ".repeat(160)
    const earlier = await pending(original)
    const source = await history.user(sessionID, "Summarize previous progress.")
    const during = await pending("Queued before the checkpoint committed.")
    const summary = await checkpoint(history, sessionID, source.id, anchor.id)
    const later = await pending("Queued after the checkpoint committed.")
    const ids = [anchor.id, earlier, source.id, summary.id, during, later]
    const projected = () => Message.filterCompacted(MessageStore.stream(sessionID))
    const before = await projected()
    expect(before.map((m) => m.info.id)).toEqual(ids)
    expect(before[1]?.parts).toMatchObject([{ type: "text", text: original }])
    const id = Identifier.ascending("message")
    await Session.beginAssistantReplyWithCommit({
      id, sessionID, role: "assistant", agent: "chat", author: "chat",
      parentID: later, acceptedInputMessageIDs: [earlier, during, later],
      time: { created: Date.now() }, path: { cwd: project.path, root: project.path },
      ...target, cost: 0, tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    }, () => {})
    const admitted = await projected()
    expect(MessageStore.pendingInputCount(sessionID)).toBe(0)
    expect(admitted.map((m) => m.info.id)).toEqual([...ids, id])
    expect(admitted[1]?.parts).toEqual(before[1]?.parts)
    const fork = await Session.fork({ sessionID })
    Database.close()
    const copied = await Message.filterCompacted(MessageStore.stream(fork.id))
    const inputs = (messages: Message.WithParts[]) => messages
      .filter(message => message.info.role === "user")
      .map(message => message.parts.find(part => part.type === "text")?.text)
    expect(inputs(copied)).toEqual(inputs(admitted))
    expect(MessageStore.pendingInputCount(fork.id)).toBe(0)
  } })
}, 60_000)

test.each(["settled", "unanswered"] as const)("a reopened checkpoint delivers its earlier queue through a tool step when the later input is %s", async status => {
  const settled = status === "settled"
  await using project = await memoryDirectory()
  const directory = project.path
  const receipt = path.join(directory, "receipt.txt")
  const request = "Read receipt.txt. " + "item ".repeat(280) + "Keep reference R204." + " note".repeat(300)
  const provider = startControlledStreamingProvider({
    autoRelease: true,
    promptToolCalls: [{ name: "read", id: "review_receipt", arguments: { filePath: receipt } }],
  })
  try {
    await writeFile(receipt, "Receipt 204 approved.")
    await writeControlledProject(directory, target, provider.apiURL)
    const batch = await Instance.provide({ directory, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Open receipts" })
      const history = await CompactionPolicyCase.history({ target, project: directory })
      const anchor = await history.user(sessionID, "Reconcile the latest receipts.")
      const prior = await history.assistant(sessionID, anchor.id, "The prior receipts are reconciled.")
      const earlier = await history.user(sessionID, request)
      await Session.updateMessage({ ...earlier, pendingDelivery: true })
      const later = await history.user(sessionID, "Confirm the review date.")
      const answer = settled ? await history.assistant(sessionID, later.id, "Date confirmed.") : undefined
      const summary = await checkpoint(history, sessionID, later.id, anchor.id)
      return { sessionID, earlier: earlier.id, later: later.id, answer: answer?.id, summary: summary.id, anchor: anchor.id, prior: prior.id }
    } })
    await Instance.disposeAll()
    Database.close()
    const { sessionID, earlier, later, answer, summary } = batch
    await Instance.provide({ directory, fn: async () => {
      const projected = await Message.filterCompacted(MessageStore.stream(sessionID))
      expect(projected.slice(-3).map(m => m.info.id)).toEqual([earlier, later, summary])
      const expected = settled ? [earlier] : [earlier, later]
      try {
        const reply = await SessionPrompt.loop({ sessionID, reply_to_message_id: earlier })
        const turns = (await Session.messages({ sessionID })).slice(-2)
        expect(turns.map(({ info }) => info.role === "assistant" && [info.parentID, info.acceptedInputMessageIDs, info.finish])).toEqual([
          [expected.at(-1), expected, "tool-calls"], [expected.at(-1), expected, "stop"],
        ])
        expect(turns[0]?.parts.find(part => part.type === "tool")).toMatchObject({
          tool: "read", state: { status: "completed", output: expect.stringContaining("Receipt 204 approved.") },
        })
        expect((await completedReplyToUserMessage(sessionID, batch.anchor, false))?.info.id).toBe(batch.prior)
        expect((await completedReplyToUserMessage(sessionID, later, false))?.info.id).toBe(answer ?? reply.info.id)
        expect((await completedReplyToUserMessage(sessionID, earlier, false))?.info.id).toBe(reply.info.id)
        expect(MessageStore.pendingInputCount(sessionID)).toBe(0)
        expect(provider.promptRequests().map(r => (r.body as { stream: boolean }).stream)).toEqual([true, true])
      } finally {
        await SessionPromptState.release(sessionID, directory)
      }

      const copy = await Session.fork({ sessionID, purpose: settled ? "side-chat" : "fork" })
      await Database.awaitEffectIdle(10_000)
      Database.close()
      const copied = await Session.messages({ sessionID: copy.id })
      const input = copied.find(row => row.parts.some(part => part.type === "text" && part.text === request))!
      expect(copied.at(-1)!.info).toMatchObject({ acceptedInputMessageIDs: expect.arrayContaining([input.info.id]) })
      expect(MessageStore.pendingInputCount(copy.id)).toBe(0)
      try {
        const reply = await SessionPrompt.prompt({
          sessionID: copy.id, agent: "chat", author: "user", model: target,
          parts: [{ type: "text", text: "Which reference did we keep?" }],
        })
        const latest = (await Session.messages({ sessionID: copy.id })).at(-2)!
        expect(reply.info).toMatchObject({ finish: "stop", acceptedInputMessageIDs: [latest.info.id] })
        expect(provider.promptRequests().map(r => JSON.stringify(r.body).split(request).length - 1)).toEqual([1, 1, 1])
      } finally {
        await SessionPromptState.release(copy.id, directory)
      }
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 120_000)

test.each([
  "plain", "first batch", "before reply", "after tool", "later input", "queued", "compacted queue", "stopped",
  "steer then queue", "queue then steer", "stop before transfer", "stop after transfer",
] as const)("a reopened multi-input turn keeps every receipt across a checkpoint (%s)", async mode => {
  await using project = await memoryDirectory()
  const directory = project.path
  const provider = startControlledStreamingProvider({ autoRelease: true })
  try {
    await writeControlledProject(directory, target, provider.apiURL)
    const acrossMidnight = mode === "plain" || mode === "before reply" || mode === "after tool"
    const batch = await Instance.provide({ directory, fn: async () => {
      const now = Date.now.bind(Date)
      using yesterday = acrossMidnight
        ? spyOn(Date, "now").mockImplementation(() => now() - 86_400_000)
        : undefined
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Stock review" })
      const history = await CompactionPolicyCase.history({ target, project: directory })
      const anchor = await history.user(sessionID, "Verify the inventory.")
      const done = mode === "first batch" ? undefined : await history.assistant(sessionID, anchor.id, "Inventory verified.")
      const entries = ["Check the new invoice.", "Use the April statement."].map(text => ({
        input: {
          sessionID, author: "user", agent: "chat", noReply: true,
          parts: [{ type: "text" as const, text }],
        },
      }))
      await SessionPrompt.persistNoReplySequence(entries)
      const inputs = await Session.messages({ sessionID, limit: entries.length })
      const ids = inputs.map(row => row.info.id)
      if (!done) ids.unshift(anchor.id)
      const source = ids.at(-1)!
      const stopDuringTransfer = mode === "stop before transfer" || mode === "stop after transfer"
      const steered = stopDuringTransfer || mode === "steer then queue" || mode === "queue then steer"
      const stopped = stopDuringTransfer || mode === "stopped"
      const queueAfterTool = steered || stopped || mode === "queued" || mode === "compacted queue"
      if ((mode === "after tool" || queueAfterTool) && done) {
        const id = Identifier.ascending("message")
        const now = Date.now()
        await Session.persistMessage({
          info: {
            role: "assistant", id, sessionID, author: "chat", agent: "chat", ...target,
            path: done.path, tokens: done.tokens, cost: 0,
            parentID: source, acceptedInputMessageIDs: ids, finish: "tool-calls",
            time: { created: now, completed: now + 1 },
          },
          parts: [{
            type: "tool", id: Identifier.ascending("part"), sessionID, messageID: id,
            callID: "read_april", tool: "read",
            state: { status: "completed", input: { filePath: "april.txt" }, title: "April", output: "Paid.",
              metadata: {}, time: { start: now, end: now + 1 } },
          }],
        })
      }
      if (mode !== "plain" && mode !== "queued") await checkpoint(history, sessionID, source, anchor.id)
      if (mode === "before reply") {
        const original = Message.TextPart.parse(inputs.at(-1)!.parts[0])
        await expect(Session.updatePart({ ...original, text: "Edited after compaction." }))
          .rejects.toMatchObject({ code: "immutable_message" })
      }
      let queued: string | undefined
      if (queueAfterTool) {
        using owner = holdPromptOwner(sessionID)
        const queue = async () => {
          const next = await SessionPrompt.prompt({
            sessionID, agent: "chat", author: "user", model: target, noReply: true,
            parts: [{ type: "text", text: "Check the next invoice separately." }],
          })
          expect(next.info).toMatchObject({ role: "user", pendingDelivery: true })
          return next.info.id
        }
        if (mode === "queue then steer") queued = await queue()
        if (steered) {
          const items = ["Use the corrected April price.", "Apply the volume discount."].map(text =>
            SessionInbox.enqueue({
              sessionID, lane: "next_step", model: target, agent: "chat", parts: [{ type: "text", text }],
            }, { wakeup: false }).item.id,
          )
          const admitted = await claimAndAdmitSessionInbox({
            session: await Session.get(sessionID), target: "next_step",
            ownerGeneration: owner.generation, abort: new AbortController().signal,
          })
          expect(admitted).toBe(true)
          const steering = (await Session.messages({ sessionID })).slice(-items.length)
          expect(steering.map(row => row.info)).toMatchObject(
            items.map(sessionInboxItemID => ({ deliveryLane: "next_step", extra: { sessionInboxItemID } })),
          )
          ids.push(...steering.map(row => row.info.id))
        }
        queued ??= await queue()
        if (stopped) {
          const active = mode === "stop after transfer" ? ids.at(-1)! : source
          await Database.awaitEffectIdle(10_000)
          const start = SessionEventLog.latestSeq(sessionID)
          const observed: number[] = []
          const unsubscribe = SessionEventLog.subscribeWake(sessionID, () => observed.push(SessionEventLog.latestSeq(sessionID)))
          try {
            Database.immediateTransaction(db => recordOperatorInputStop(db, sessionID, active, owner.generation, {
              actor: "user", source: "session.abort", surface: "api", targetSessionID: sessionID,
              requestID: "stop-after-read", reason: "Stop after reading the statement.",
            }))
            await Database.awaitEffectIdle(10_000)
          } finally {
            unsubscribe()
          }
          const events = SessionEventLog.list(sessionID, { afterSeq: start })
          expect(events.map(event => [event.seq, event.ref_id, event.payload.control_kind]))
            .toEqual(ids.map((id, index) => [start + index + 1, id, "operator_input_stop"]))
          expect(observed).toEqual([start + ids.length])
        }
      }
      if (mode === "later input") ids.push((await history.user(sessionID, "Include March too.")).id)
      const size = (await Session.messages({ sessionID })).length
      return { sessionID, ids, queued, stopped, source: ids.at(-1)!, anchor: anchor.id, done: done?.id, size }
    } })
    await Instance.disposeAll()
    Database.close()
    const { sessionID, ids, source } = batch
    await Instance.provide({ directory, fn: async () => {
      try {
        if (batch.stopped) {
          expect(ids.map(id => operatorInputStop(sessionID, id)?.requestID)).toEqual(ids.map(() => "stop-after-read"))
        }
        const result = await SessionPrompt.loop({ sessionID, reply_to_message_id: batch.queued ?? source })
        const replies = (await Session.messages({ sessionID })).slice(batch.size).map(row => Message.Assistant.parse(row.info))
        const expected = batch.stopped ? [] : [ids]
        if (batch.queued) expected.push([batch.queued])
        expect(replies.map(row => [row.parentID, row.finish, row.acceptedInputMessageIDs]))
          .toEqual(expected.map(inputs => [inputs.at(-1), "stop", inputs]))
        expect(replies.at(-1)?.id).toBe(result.info.id)
        if (acrossMidnight) {
          const input = await MessageStore.get({ sessionID, messageID: source })
          const text = input.parts.flatMap(p => p.type === "text" ? [p.text] : [])
          const reminder = SessionRuntimeContext.formatCalendarUpdateText(SessionRuntimeContext.formatCalendar())
          const wire = JSON.stringify(provider.promptRequests()[0]!.body)
          expect({ text, dates: wire.match(/<current_time_reminder>/g)?.length ?? 0 }).toEqual({
            text: mode === "after tool" ? ["Use the April statement."] : ["Use the April statement.", reminder],
            dates: mode === "after tool" ? 0 : 1,
          })
        }
        if (batch.done) expect((await completedReplyToUserMessage(sessionID, batch.anchor, false))?.info.id).toBe(batch.done)
        for (const [index, inputs] of expected.entries()) {
          for (const id of inputs) expect((await completedReplyToUserMessage(sessionID, id, false))?.info.id).toBe(replies[index]!.id)
        }
        expect(provider.promptRequests().map(r => (r.body as { stream: boolean }).stream)).toEqual(expected.map(() => true))
      } finally {
        await SessionPromptState.release(sessionID, directory)
      }
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 120_000)

test.each(["plain", "open", "answered", "unanswered", "steer"] as const)("a reopened inbox wake admits the new turn before replying (%s)", async mode => {
  await using project = await memoryDirectory()
  const directory = project.path
  const provider = startControlledStreamingProvider({ autoRelease: true })
  try {
    await writeControlledProject(directory, target, provider.apiURL)
    const { sessionID, source, answer } = await Instance.provide({ directory, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Shipping receipts" })
      const history = await CompactionPolicyCase.history({ target, project: directory })
      const anchor = await history.user(sessionID, "Review shipping costs.")
      await history.assistant(sessionID, anchor.id, "Shipping costs verified.")
      const source = await history.user(sessionID, "Reconcile the April shipment.")
      const answer = mode === "open" || mode === "unanswered" ? undefined : await history.assistant(sessionID, source.id, "April reconciled.")
      if (mode !== "plain" && mode !== "open") await checkpoint(history, sessionID, source.id, anchor.id)
      return { sessionID, source: source.id, answer: answer?.id }
    } })
    await Instance.disposeAll()
    Database.close()
    await Instance.provide({ directory, fn: async () => {
      const port = SessionHarnessDriver.open(sessionID)
      const sent = await port.submit({
        type: "steer", lane: mode === "steer" ? "next_step" : "next_turn",
        text: "Include the May invoice.", wakeup: true, model: target,
      })
      await SessionInboxRunner.waitForDrainForTest(sessionID)
      const history = await Session.messages({ sessionID })
      const incoming = history.findLast(row => row.info.role === "user")!.info
      expect(incoming).toMatchObject({ extra: { sessionInboxItemID: sent.detail?.itemID } })
      expect(provider.promptRequests().map(r => (r.body as { stream: boolean }).stream)).toEqual([true])
      const final = history.at(-1)!.info
      expect(final).toMatchObject({
        parentID: incoming.id, acceptedInputMessageIDs: answer ? [incoming.id] : [source, incoming.id], finish: "stop",
      })
      expect((await completedReplyToUserMessage(sessionID, source, false))?.info.id).toBe(answer ?? final.id)
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 120_000)

test("a user queued during compaction retains its separate pending delivery", async () => {
  await using project = await memoryProject("chronology-queued-input")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Queued input" })
      const history = await CompactionPolicyCase.history({ target, project: project.path })
      const initial = await history.user(session.id, "Initial scope.")
      const current = await history.user(session.id, "Current accepted correction.")
      const queued = await history.user(session.id, "The next distinct request is waiting.")
      await Session.updateMessage({ ...queued, pendingDelivery: true })
      const summary = await checkpoint(history, session.id, current.id, initial.id, queued.id)
      const { messages: projected, inputHistory } = await Message.compactedHistory(MessageStore.stream(session.id))
      expect(projected.map((m) => m.info.id)).toEqual([initial.id, current.id, summary.id, queued.id])
      const partition = partitionPendingDelivery(projected, new Set([current.id]))
      expect(partition.visible.map((m) => m.info.id)).toEqual([initial.id, current.id, summary.id])
      expect(currentUnacceptedInputBatch(inputHistory, current, partition.deliver)).toEqual([initial.id, current.id])
      expect((await MessageStore.get({ sessionID: session.id, messageID: queued.id })).info).toMatchObject({
        role: "user",
        pendingDelivery: true,
      })
    },
  })
})

async function arrangeOwners(history: History, count: number) {
  const { id: sessionID } = await Session.create({ kind: "assistant" })
  const initial = await history.user(sessionID, "Record each observation.")
  const messageIDs: string[] = []
  for (let i = 0; i < count; i++) {
    const owner = await history.assistant(sessionID, initial.id, "Observation " + i, false)
    messageIDs.push(owner.id)
  }
  const rows = await MessageStore.byIDs({ sessionID, messageIDs })
  const coverage = CompactionCoverage.snapshot(rows)!
  expect(coverage.map(entry => entry.messageID)).toEqual(messageIDs)
  const { info, part } = await prepareCheckpoint(history, sessionID, initial.id, initial.id)
  const publish = (covered_parts = coverage) => Session.publishCompactionCheckpoint({
    info, part: { ...part, covered_parts },
  })
  return { info, coverage, publish }
}

test("checkpoint publication validates each captured owner in the same session with one batch of reads", async () => {
  await using project = await memoryProject("chronology-coverage")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const history = await CompactionPolicyCase.history({ target, project: project.path })
      const one = await arrangeOwners(history, 1)
      const batch = await arrangeOwners(history, 8)
      const publishBatch = async (sample: typeof one) => {
        const matching = MessageStore.matching
        let reads = 0
        // Sample only the synchronous source lookup, excluding publication effects on the shared connection.
        using lookup = spyOn(MessageStore, "matching").mockImplementation((input) => {
          using statements = spyOn(Database.Client().$client, "prepare")
          const result = matching(input)
          reads += statements.mock.calls.filter(([query]) => /^select /i.test(query)).length
          return result
        })
        const published = await sample.publish()
        expect(published.part.covered_parts).toEqual(sample.coverage)
        expect(lookup.mock.calls).toEqual([[{
          sessionID: sample.info.sessionID,
          messageIDs: sample.coverage.map((owner) => owner.messageID),
          partIDs: sample.coverage.flatMap((owner) => owner.parts.map((part) => part.partID)),
        }]])
        return reads
      }
      const baseline = await publishBatch(one)
      const first = batch.coverage[0]!
      const misplaced = batch.coverage[1]!.parts[0]!
      await expect(batch.publish([{ ...first, parts: [misplaced] }])).rejects.toMatchObject({
        name: "CompactionCoverageIntegrityError", data: { messageID: first.messageID, partID: misplaced.partID },
      })
      await expect(batch.publish(one.coverage)).rejects.toMatchObject({
        name: "CompactionCoverageIntegrityError", data: { messageID: one.coverage[0]!.messageID },
      })
      expect(baseline).toBeGreaterThan(0)
      expect(await publishBatch(batch)).toEqual(baseline)
      Database.close()
      const reloaded = await MessageStore.get({ sessionID: batch.info.sessionID, messageID: batch.info.id })
      expect(reloaded.parts.find(part => part.type === "compaction")?.covered_parts).toEqual(batch.coverage)
    },
  })
})

test("fork rebinds each checkpoint owner and preserves later text in one pass over the prefix", async () => {
  await using project = await memoryProject("chronology-copy")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const history = await CompactionPolicyCase.history({ target, project: project.path })
      const copy = async (count: number) => {
        const { info, coverage, publish } = await arrangeOwners(history, count)
        await publish()
        for (const [index, entry] of coverage.entries()) {
          await Session.updatePart({
            id: Identifier.ascending("part"), sessionID: info.sessionID, messageID: entry.messageID,
            type: "text", text: "Later " + index,
          })
        }
        let reads = 0
        const snapshot = MessageStore.forkSnapshot
        using observer = spyOn(MessageStore, "forkSnapshot").mockImplementation((db, sessionID) => {
          const result = snapshot(db, sessionID)
          const first = result.messages[0]!.info
          const id = first.id
          Object.defineProperty(first, "id", { enumerable: true, get() { reads++; return id } })
          return result
        })
        const fork = await Session.fork({ sessionID: info.sessionID })
        Database.close()
        const rows = await Session.messages({ sessionID: fork.id })
        const marker = rows.flatMap(row => row.parts).find(part => part.type === "compaction")!
        const owners = rows.slice(1, -1)
        expect(owners).toHaveLength(count)
        expect(marker.covered_parts?.map(entry => [entry.messageID, entry.parts.map(part => part.partID)]))
          .toEqual(owners.map(owner => [owner.info.id, [owner.parts[0]!.id]]))
        const projected = await Message.filterCompacted(MessageStore.stream(fork.id))
        expect(projected.slice(2).map(row => row.parts.map(part => part.type === "text" && part.text)))
          .toEqual(coverage.map((_, index) => ["Later " + index]))
        return reads
      }
      const single = await copy(1)
      expect(single).toBeGreaterThan(0)
      expect(await copy(8)).toEqual(single)
    },
  })
})

test("covered input precedes a checkpoint whose open assistant receives a later suffix", async () => {
  await using project = await memoryProject("chronology-open-suffix")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Open suffix" })
      const history = await CompactionPolicyCase.history({ target, project: project.path })
      const initial = await history.user(session.id, "Initial scope.")
      const current = await history.user(session.id, "Continue the same inventory.")
      const open = await history.assistant(session.id, current.id, "Earlier observation.", false)
      await Session.updateMessage({
        ...open, finish: "error",
        error: { name: "APIError", data: { message: "Inventory stream ended early", statusCode: 502, isRetryable: true } },
      })
      const source = await MessageStore.get({ sessionID: session.id, messageID: open.id })
      const created = await history.assistant(
        session.id,
        current.id,
        "Earlier observations are summarized; new results remain live.",
        false,
      )
      const info = Message.Assistant.parse(
        await Session.updateMessage({
          ...created,
          summary: true,
          author: "compaction",
          agent: "compaction",
          time: { ...created.time, completed: Date.now() },
        }),
      )
      await Session.publishCompactionCheckpoint({
        info,
        part: {
          id: Identifier.ascending("part"),
          messageID: info.id,
          sessionID: session.id,
          type: "compaction",
          auto: true,
          anchor_id: initial.id,
          covered_parts: CompactionCoverage.snapshot([source]),
        },
      })
      const suffix = {
        id: Identifier.ascending("part"),
        messageID: open.id,
        sessionID: session.id,
        type: "text" as const,
        text: "A new completed result after the checkpoint.",
      }
      await Session.updatePart(suffix)
      const projected = await Message.filterCompacted(MessageStore.stream(session.id))
      expect(projected.map((m) => m.info.id)).toEqual([initial.id, current.id, info.id, open.id])
      expect(projected.at(-1)?.parts.map((p) => p.id)).toEqual([suffix.id])
      expect(CompactionCoverage.coveredDiagnostics(projected)).toEqual(new Set([open.id]))
      const transcript = SessionCompaction.TestHooks.createCompactionTranscript(projected)
      const options = { system: [], promptText: "Continue the inventory", maxTokens: 10_000 }
      const suffixRow = transcript.render(options).messages.at(-2)!
      expect(JSON.stringify(suffixRow)).toContain(suffix.text)
      const chunks = transcript.partition({ ...options, maxTokens: 1 })
      const last = SessionCompaction.TestHooks.renderTranscript(chunks.at(-1)!, options)
      expect(last.messages[0]).toEqual(suffixRow)
      expect((await MessageStore.get({ sessionID: session.id, messageID: open.id })).parts.map((p) => p.id)).toEqual([
        ...source.parts.map((p) => p.id),
        suffix.id,
      ])
    },
  })
})

test("independent Projects retain their own covered user and checkpoint", async () => {
  await using first = await memoryProject("chronology-project-one")
  await using second = await memoryProject("chronology-project-two")
  const outcomes = await Promise.allSettled(
    [first, second].map((project) =>
      Instance.provide({
        directory: project.path,
        fn: async () => {
          const f = await arrange("none")
          const projected = await Message.filterCompacted(MessageStore.stream(f.session.id))
          return {
            actual: projected.map((m) => m.info.id),
            expected: [f.initial.id, f.current.id, f.summary.id],
            owner: (await Session.get(f.session.id)).projectID,
            project: Instance.project.id,
          }
        },
      }),
    ),
  )
  const projects = new Set<string>()
  for (const result of outcomes) {
    if (result.status === "rejected") throw result.reason
    expect(result.value.actual).toEqual(result.value.expected)
    expect(result.value.owner).toBe(result.value.project)
    projects.add(result.value.project)
  }
  expect(projects.size).toBe(2)
})

test("covered user and checkpoint submitted with an identical creation millisecond keep canonical order", async () => {
  await using project = await memoryProject("chronology-same-millisecond")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Same millisecond" })
      const history = await CompactionPolicyCase.history({ target, project: project.path })
      const initial = await history.user(session.id, "Original scope.")
      const stamp = Date.now()
      const current: Message.User = {
        id: Identifier.ascending("message"),
        sessionID: session.id,
        role: "user",
        author: "user",
        agent: "chat",
        model: target,
        time: { created: stamp },
      }
      await Session.persistMessage({
        info: current,
        parts: [
          {
            id: Identifier.ascending("part"),
            messageID: current.id,
            sessionID: session.id,
            type: "text",
            text: "The original second request is already covered.",
          },
        ],
      })
      const summary: Message.Assistant = {
        id: Identifier.ascending("message"),
        sessionID: session.id,
        parentID: current.id,
        role: "assistant",
        author: "compaction",
        agent: "compaction",
        summary: true,
        finish: "stop",
        providerID: target.providerID,
        modelID: target.modelID,
        time: { created: stamp, completed: stamp + 1 },
        cost: 0,
        path: { cwd: project.path, root: project.path },
        tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      }
      await Session.persistMessage({
        info: summary,
        parts: [
          {
            id: Identifier.ascending("part"),
            messageID: summary.id,
            sessionID: session.id,
            type: "text",
            text: "The second request is complete; continue its remaining checks.",
          },
        ],
      })
      await Session.publishCompactionCheckpoint({
        info: summary,
        part: {
          id: Identifier.ascending("part"),
          messageID: summary.id,
          sessionID: session.id,
          type: "compaction",
          auto: true,
          anchor_id: initial.id,
        },
      })
      expect((await MessageStore.get({ sessionID: session.id, messageID: current.id })).info.time.created).toBe(stamp)
      expect((await MessageStore.get({ sessionID: session.id, messageID: summary.id })).info.time.created).toBe(
        stamp + 1,
      )
      expect((await Message.filterCompacted(MessageStore.stream(session.id))).map((m) => m.info.id)).toEqual([
        initial.id,
        current.id,
        summary.id,
      ])
    },
  })
})
