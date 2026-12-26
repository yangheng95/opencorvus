import { afterEach, describe, expect, spyOn, test } from "bun:test"
import yargs from "yargs"
import { Database as SQLite } from "bun:sqlite"
import { Bus } from "@/bus"
import fs from "node:fs"
import path from "node:path"
import { SessionCommand } from "@/cli/cmd/session"
import { Global } from "@/global"
import { FormatError } from "@/cli/error"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { createHarnessLiveEventStream, type HarnessTransientLiveEvent } from "@/runtime/harness-protocol"
import { Session, Message } from "@/session"
import { Config } from "@/config/config"
import { startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"
import { streamingModelMetadata } from "../fixture/streaming-language"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { SessionControl } from "@/session/control"
import { SessionControlEventTable, SessionControlRecordTable, SessionTable, ToolPartOutcomeTable } from "@/session/session.sql"
import { toolOutcomePartIdentity } from "@/session/tool-outcome-facts"
import { SessionCompaction } from "@/session/compaction"
import { Database, eq } from "@/storage/db"
import { SessionEventLog } from "@/session/event-log"
import { SessionWakeHub } from "@/session/wake-hub"
import { withTimeout } from "@/util/await-with-timeout"
import { SessionLoop } from "@/session/loop"
import { MessageStore } from "@/session/message-store"
import { SessionRuntimeContext } from "@/session/runtime-context"
import { timelineMessageOrderKey } from "@/timeline/order"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Append-only SessionEventLog and event-driven standby wake", () => {
  test("one statement reads the first matching baseline strictly after this session's latest checkpoint", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Baseline" })
        const peer = await Session.create({ kind: "assistant", title: "Independent checkpoint" })
        const checkpoint = (id: string) => SessionEventLog.append({
          sessionID: id, kind: "compaction_checkpoint", refID: Identifier.ascending("part"), payload: {},
        })
        // Imported history can contain multiple baseline receipts from an earlier process.
        const save = (agent: string, name: string) => SessionEventLog.append({
          sessionID, kind: "session_control", refID: `${agent}:skill`,
          payload: {
            control_kind: SessionRuntimeContext.SKILL_BASELINE_CONTROL_KIND, agent, tool_id: "skill",
            baseline_entries: [{ name, description: "" }], stable_section: name,
          },
        })
        const read = () => SessionRuntimeContext.loadSkillSurfaceBaseline(sessionID, "coding", "skill")
        save("coding", "initial")
        expect(read()?.stableSection).toBe("initial")
        expect(SessionEventLog.latestSeq(sessionID, "compaction_checkpoint")).toBe(0)
        checkpoint(sessionID)
        save("coding", "middle")
        checkpoint(sessionID)
        save("work", "unrelated")
        save("coding", "current")
        save("coding", "later")
        for (let i = 0; i < 8; i++) checkpoint(peer.id)
        await Database.awaitEffectIdle(10_000)

        const options = { checkpointKind: "compaction_checkpoint", kinds: ["session_control"], refID: "coding:skill" } as const
        expect(SessionEventLog.latestSeq(sessionID, "compaction_checkpoint")).toBe(4)
        expect(SessionEventLog.latestSeq(peer.id, "compaction_checkpoint")).toBe(8)
        expect(SessionEventLog.listAfterLatestKind(sessionID, { ...options, limit: 1 }).map((e) => e.seq)).toEqual([6])
        expect(SessionEventLog.listAfterLatestKind(sessionID, options).map((e) => e.seq)).toEqual([6, 7])
        // A second statement would allow a peer commit between the boundary and the data.
        using prepared = spyOn(Database.Client().$client, "prepare")
        expect(read()).toMatchObject({ stableSection: "current", baselineEntries: [{ name: "current", description: "" }] })
        expect(prepared).toHaveBeenCalledTimes(1)
      },
    })
  })

  test("both ports page filtered replay to its initial boundary and resume from the last delivery", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Paged event replay" })
        const append = (count: number) => Database.immediateTransaction(db =>
          SessionEventLog.appendBatchInTransaction(db, sessionID, Array.from({ length: count }, (_, index) => ({
            kind: index % 2 === 0 ? "tool_call" : "tool_result",
            refID: `step-${index}`, payload: { tool: "read" },
          }))),
        )
        const rows = append(521)
        expect(rows.map(row => row.seq)).toEqual(Array.from({ length: 521 }, (_, i) => i + 1))
        await Database.awaitEffectIdle(10_000)
        const port = SessionHarnessDriver.open(sessionID)
        const afterSeq = rows[4]!.seq
        const calls = rows.filter((row) => row.seq > afterSeq && row.kind === "tool_call").map((row) => row.seq)
        const delivered: number[] = []
        for await (const event of port.events({ afterSeq, kinds: ["tool_call"] })) {
          delivered.push(event.seq)
          if (delivered.length === 1) append(1)
        }
        expect(delivered).toEqual(calls)
        const resumed = await Array.fromAsync(port.stream({ afterSeq: calls.at(-1), stopWhenIdle: true }))
        expect(resumed).toMatchObject([{ type: "event", event: { seq: rows.at(-1)!.seq + 1, kind: "tool_call" } }])
        const page = await Array.fromAsync(port.stream({ afterSeq, follow: false, kinds: ["tool_call"], maxEvents: 129 }))
        expect(page.map((frame) => frame.type === "event" && frame.event.seq)).toEqual(calls.slice(0, 129))

        for (const method of ["events", "stream"] as const) {
          const abort = new AbortController()
          const iterator = port[method]({ afterSeq, signal: abort.signal })[Symbol.asyncIterator]()
          const next = await iterator.next()
          const expected = { seq: afterSeq + 1, kind: "tool_result" }
          expect(next.value).toMatchObject(method === "events" ? expected : { type: "event", event: expected })
          abort.abort()
          expect(await iterator.next()).toEqual({ done: true, value: undefined })
          const zero = port[method]({ maxEvents: 0 })[Symbol.asyncIterator]()
          expect(await zero.next()).toEqual({ done: true, value: undefined })
          const tail = port[method]({ afterSeq: Number.MAX_SAFE_INTEGER, follow: false })[Symbol.asyncIterator]()
          expect(await tail.next()).toEqual({ done: true, value: undefined })
          for (const field of ["afterSeq", "maxEvents"] as const) {
            for (const value of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
              const invalid = port[method]({ [field]: value })[Symbol.asyncIterator]()
              await expect(invalid.next()).rejects.toThrow(new RangeError(`${field} must be a nonnegative safe integer`))
            }
          }
        }
      },
    })
  })

  test("session events reports malformed numeric options before opening the session", () => {
    function parse(args: string[]) {
      const cli = yargs().exitProcess(false).command(SessionCommand).fail((message, error) => {
        throw error ?? new Error(message)
      })
      try {
        return cli.parseSync(["session", "events", "ses_cursor", ...args])
      } catch (error) {
        return FormatError(error)
      }
    }
    for (const flag of ["--after-seq", "--max-events"]) {
      for (const args of [[flag], [flag + "="], [flag, "abc"], [flag, "1", flag, "2"]]) {
        expect(parse(args)).toBe(`${flag} must be a nonnegative safe integer`)
      }
    }
  })

  test("multiple project observers share a database watch and receive peer commits in their own context", async () => {
    await using first = await memoryProject()
    await using second = await memoryProject()
    const create = (directory: string) => Instance.provide({
      directory, fn: () => Session.create({ kind: "assistant", title: "Before peer write" }),
    })
    const a = await create(first.path)
    const b = await create(second.path)
    await Database.awaitEffectIdle(10_000)
    using watches = spyOn(fs, "watch")
    using statements = spyOn(Database, "allFinalized")
    using active = new DisposableStack()
    const observe = (session: typeof a) => {
      const received = Promise.withResolvers<{ projectID: string; title: string }>()
      const stop = SessionWakeHub.subscribeExternalDatabase(() => {
        try {
          const row = Database.use(db => db.select({ title: SessionTable.title }).from(SessionTable)
            .where(eq(SessionTable.id, session.id)).get())
          received.resolve({ projectID: Instance.project.id, title: row!.title })
        } catch (error) {
          received.reject(error)
        }
      })
      active.defer(stop)
      return { stop, result: received.promise }
    }
    await Instance.provide({ directory: a.directory, fn: async () => {
      const left = observe(a)
      await Instance.provide({ directory: b.directory, fn: async () => {
        const right = observe(b)
        const withdrawn = observe(b)
        withdrawn.stop()
        withdrawn.stop()
        const countWatches = () => watches.mock.calls.filter(([file]) => file === path.dirname(Database.Path())).length
        const reads = statements.mock.calls.filter(([query]) => query === "PRAGMA data_version").length
        const peer = new SQLite(Database.Path(), { readwrite: true })
        try {
          peer.run("UPDATE session SET title = CASE id WHEN ? THEN 'Left' ELSE 'Right' END WHERE id IN (?, ?)", [a.id, a.id, b.id])
          expect(await withTimeout(Promise.all([left.result, right.result]), 10_000, "peer commit")).toEqual([
            { projectID: a.projectID, title: "Left" }, { projectID: b.projectID, title: "Right" },
          ])
          expect({ watches: countWatches(), reads }).toEqual({ watches: 1, reads: 1 })
          left.stop()
          right.stop()
          const reconnected = observe(b)
          peer.run("UPDATE session SET title = 'Reconnected' WHERE id = ?", [b.id])
          expect(await withTimeout(reconnected.result, 10_000, "reconnected peer commit")).toEqual({
            projectID: b.projectID, title: "Reconnected",
          })
          expect(countWatches()).toBe(2)
        } finally {
          peer.close()
        }
      } })
    } })
  }, 60_000)

  test("an unexpected watch close recovers active and later subscribers through the next peer commits", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Before close" })
      await Database.awaitEffectIdle(10_000)
      using watches = spyOn(fs, "watch")
      using active = new DisposableStack()
      const first = Promise.withResolvers<string>()
      const retained = Promise.withResolvers<string>()
      const later = Promise.withResolvers<string>()
      const readTitle = () => Database.use(db => db.select({ title: SessionTable.title }).from(SessionTable)
        .where(eq(SessionTable.id, session.id)).get()!.title)
      active.defer(SessionWakeHub.subscribeExternalDatabase(() => {
        const title = readTitle()
        if (title === "During restart") first.resolve(title)
        if (title === "After restart") retained.resolve(title)
      }))
      const index = watches.mock.calls.findIndex(([file]) => file === path.dirname(Database.Path()))
      const acquired = watches.mock.results[index]
      if (acquired?.type !== "return") throw new Error("Expected the test database's own directory watch")
      const peer = new SQLite(Database.Path(), { readwrite: true })
      try {
        acquired.value.close()
        peer.run("UPDATE session SET title = 'During restart' WHERE id = ?", [session.id])
        expect(await withTimeout(first.promise, 5_000, "commit during watcher restart")).toBe("During restart")
        active.defer(SessionWakeHub.subscribeExternalDatabase(() => later.resolve(readTitle())))
        peer.run("UPDATE session SET title = 'After restart' WHERE id = ?", [session.id])
        expect(await withTimeout(Promise.all([retained.promise, later.promise]), 5_000, "shared replacement")).toEqual([
          "After restart", "After restart",
        ])
      } finally {
        peer.close()
      }
    } })
  }, 60_000)

  test.each(["two early closes", "initial open failure"])("a retained database observer recovers from %s", async fault => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Before interruption" })
      await Database.awaitEffectIdle(10_000)
      using watches = spyOn(fs, "watch")
      if (fault === "initial open failure") watches.mockImplementationOnce(() => { throw new Error("Watch unavailable") })
      using active = new DisposableStack()
      const during = Promise.withResolvers<string>()
      const after = Promise.withResolvers<string>()
      active.defer(SessionWakeHub.subscribeExternalDatabase(() => {
        const title = Database.use(db => db.select({ title: SessionTable.title }).from(SessionTable)
          .where(eq(SessionTable.id, session.id)).get()!.title)
        if (title === "During outage") during.resolve(title)
        if (title === "After recovery") after.resolve(title)
      }))
      if (fault === "two early closes") {
        for (const ordinal of [0, 1]) {
          const entry = watches.mock.results[ordinal]
          if (entry?.type !== "return" || watches.mock.calls[ordinal]?.[0] !== path.dirname(Database.Path()))
            throw new Error("Expected this session's own directory watcher")
          const closed = Promise.withResolvers<void>()
          entry.value.once("close", closed.resolve)
          entry.value.close()
          await withTimeout(closed.promise, 5_000, "closing the interrupted database watcher")
        }
      }
      const peer = new SQLite(Database.Path(), { readwrite: true })
      try {
        peer.run("UPDATE session SET title = 'During outage' WHERE id = ?", [session.id])
        expect(await withTimeout(during.promise, 5_000, "commit during watch outage")).toBe("During outage")
        peer.run("UPDATE session SET title = 'After recovery' WHERE id = ?", [session.id])
        expect(await withTimeout(after.promise, 5_000, "commit on recovered watch")).toBe("After recovery")
      } finally {
        peer.close()
      }
    } })
  }, 60_000)

  test("a watch opened from another runtime root follows the physical database through reopen", async () => {
    await using project = await memoryProject()
    const session = await Instance.provide({ directory: project.path, fn: () =>
      Session.create({ kind: "assistant", title: "Initial" }) })
    await Database.awaitEffectIdle(10_000)
    const filename = Database.Client().$client.filename
    const changed = Promise.withResolvers<{ title: string; epoch: number }>()
    const stop = Global.provideRoot(path.join(project.path, "callback-root"), () =>
      SessionEventLog.subscribeExternalDatabaseWake(() => {
        const row = Database.use(db => db.select({ title: SessionTable.title }).from(SessionTable)
          .where(eq(SessionTable.id, session.id)).get())
        if (row?.title === "Reopened") changed.resolve({ title: row.title, epoch: Database.physicalConnectionEpoch() })
      }))
    try {
      Database.close()
      const epoch = Database.physicalConnectionEpoch()
      const peer = new SQLite(filename, { readwrite: true })
      try {
        peer.run("UPDATE session SET title = 'Reopened' WHERE id = ?", [session.id])
        expect(await withTimeout(changed.promise, 10_000, "reopened database wake")).toEqual({ title: "Reopened", epoch })
      } finally {
        peer.close()
      }
    } finally {
      stop()
    }
  }, 60_000)

  test("retrying a partially opened wake delivers the committed event to the active observer", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Restart wake" })
      await Database.awaitEffectIdle(10_000)
      const baseline = Bus.subscriptionStats().callbacks
      const delivered: string[] = []
      const open = (name: string) => SessionWakeHub.subscribe({
        sessionID, sources: ["event_log", "message_updated", "external_db"],
        onWake: ({ source }) => {
          if (source === "event_log") delivered.push(`${name}:${SessionEventLog.latestSeq(sessionID)}`)
        },
      })
      const failure = new Error("Database observation could not start")
      {
        using external = spyOn(SessionEventLog, "subscribeExternalDatabaseWake")
          .mockImplementationOnce(() => { throw failure })
        expect(() => open("interrupted")).toThrow(failure)
      }
      const close = open("current")
      try {
        const event = SessionEventLog.append({
          sessionID, kind: "session_control", refID: "ready", payload: { control_kind: "ready" },
        })
        await Database.awaitEffectIdle(10_000)
        expect({ delivered, callbacks: Bus.subscriptionStats().callbacks }).toEqual({
          delivered: [`current:${event.seq}`], callbacks: baseline + 1,
        })
      } finally {
        close()
      }
      expect(Bus.subscriptionStats().callbacks).toBe(baseline)
    } })
  })

  test("both following ports and standby settle on shared cancellation and resume from the last durable event", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Follow cancellation" })
      const append = (refID: string) => SessionEventLog.append({
        sessionID, kind: "session_control", refID, payload: { control_kind: refID },
      })
      const afterSeq = SessionEventLog.latestSeq(sessionID)
      const initial = append("before")
      await Database.awaitEffectIdle(10_000)
      const port = SessionHarnessDriver.open(sessionID)
      const owner = new AbortController()
      owner.signal.addEventListener("abort", event => event.stopImmediatePropagation(), { once: true })
      const options = { afterSeq, follow: true, signal: owner.signal }
      const durable = port.events(options)[Symbol.asyncIterator]()
      const live = port.stream(options)[Symbol.asyncIterator]()
      expect((await durable.next()).value).toMatchObject({ seq: initial.seq, refID: "before" })
      expect((await live.next()).value).toMatchObject({ type: "event", event: { seq: initial.seq, refID: "before" } })
      const standby = SessionWakeHub.waitUntil({
        sessionID, sources: ["event_log", "inbox", "status", "external_db"], abort: owner.signal,
        isReady: () => SessionEventLog.latestSeq(sessionID) > initial.seq,
      })
      const waiting = Promise.all([durable.next(), live.next(), standby])
      try {
        owner.abort()
        expect(await withTimeout(waiting, 3_000, "shared port and standby cancellation")).toEqual([
          { done: true, value: undefined }, { done: true, value: undefined }, undefined,
        ])
      } finally {
        append("after")
        await Database.awaitEffectIdle(10_000)
      }
      const resumed = await Array.fromAsync(port.events({ afterSeq: initial.seq }))
      expect(resumed).toMatchObject([{ seq: initial.seq + 1, sessionID, refID: "after" }])
    } })
  })

  test("aborting during live delivery releases every subscription before the consumer resumes", async () => {
    const abort = new AbortController()
    abort.signal.addEventListener("abort", event => event.stopImmediatePropagation(), { once: true })
    const closed: string[] = []
    let publish!: (frame: HarnessTransientLiveEvent) => void
    const stream = createHarnessLiveEventStream({
      listAfter: () => [],
      subscribeLive: (listener) => {
        publish = listener
        return () => closed.push("live")
      },
      subscribeWake: () => () => closed.push("wake"),
      subscribeExternalWake: () => () => closed.push("external"),
    }, { signal: abort.signal, types: ["text_delta"] })
    const first = stream.next()
    // Unsent deltas for one part coalesce. Keep a second part queued at abort.
    for (const [partID, delta] of [["prt_first", "a"], ["prt_queued", "b"]] as const) {
      publish({
        version: 1, type: "text_delta", sessionID: "ses_stream", messageID: "msg_live",
        partID, delta, value: delta, timestamp: Date.now(),
      })
    }
    expect(await first).toMatchObject({ done: false, value: { type: "text_delta", partID: "prt_first", delta: "a" } })
    abort.abort()
    expect(closed.sort()).toEqual(["external", "live", "wake"])
    expect(await stream.next()).toEqual({ done: true, value: undefined })
  })

  test("compaction replay returns its winner and publishes each committed transition once", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Replay control" })
        const source = await Session.updateMessage({
          id: Identifier.ascending("message"), sessionID, role: "user", author: "user", agent: "coding",
          model: { providerID: "test-provider", modelID: "test-model" }, time: { created: Date.now() },
        })
        if (source.role !== "user") throw new Error("Expected the stored user message")
        await Database.awaitEffectIdle(10_000)
        const id = Identifier.ascending("session_control")
        const create = () => SessionCompaction.create({ id, sessionID, source, auto: true })
        const wakeSequences: number[] = []
        const start = SessionEventLog.latestSeq(sessionID)
        const unsubscribe = SessionEventLog.subscribeWake(sessionID, () => {
          wakeSequences.push(SessionEventLog.latestSeq(sessionID))
        })
        try {
          const [first, second, third] = await Promise.all([create(), create(), create()])
          expect(first).toMatchObject({ id, sessionID, status: "pending" })
          expect([second, third]).toEqual([first, first])
          const request = { id, sessionID, kind: first.kind, payload: first.payload }
          const conflict = `Session control identity ${id} belongs to different persisted semantics`
          expect(() => SessionControl.create({ ...request, status: "consumed" })).toThrow(conflict)
          const winner = SessionControl.Record.parse(SessionControl.fail({ id, sessionID, error: "interrupted" }))
          expect(await create()).toEqual(winner)
          const terminal = { ...request, status: "failed" as const }
          expect(SessionControl.create({ ...terminal, payload: { ...request.payload, error: "interrupted" } })).toEqual(winner)
          expect(() => SessionControl.create({ ...terminal, payload: { ...request.payload, error: "different" } }))
            .toThrow(conflict)
          expect(() => SessionControl.create({ ...request, status: "consumed" })).toThrow(conflict)
          await Database.awaitEffectIdle(10_000)
          expect(SessionControl.list(sessionID)).toEqual([winner])
          expect(SessionEventLog.list(sessionID, { afterSeq: start }).map((event) => [event.ref_id, event.payload.action]))
            .toEqual([[id, "created"], [id, "failed"]])
          expect(wakeSequences).toEqual([start + 1, start + 2])
        } finally {
          unsubscribe()
        }
      },
    })
  }, 30_000)

  test("an already consumed wake replays its original receipt and a different owner conflicts", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Consumed wake" })
        const peer = await Session.create({ kind: "assistant", title: "Separate session" })
        const id = Identifier.ascending("session_control")
        const request = {
          id, sessionID, kind: "wake_reason" as const, status: "consumed" as const, owner: "test-owner",
          payload: { messageID: Identifier.ascending("message") },
        }
        const receipt = SessionControl.create(request)
        expect(receipt).toMatchObject({ sessionID, status: "consumed", time: { consumed: expect.any(Number) } })
        expect(SessionControl.create(request)).toEqual(receipt)
        expect(() => SessionControl.create({ ...request, sessionID: peer.id }))
          .toThrow(`Session control identity ${id} belongs to different persisted semantics`)
        expect(SessionEventLog.list(sessionID, { kinds: ["session_control"] }).map((event) => event.payload))
          .toEqual([{ control_id: id, control_kind: "wake_reason", action: "consumed" }])
      },
    })
  })

  test.each(["failed", "consumed"] as const)("a %s control retains the exact terminal result after the clock moves behind its revision", async status => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Control after clock rollback" })
      const source = Identifier.ascending("message")
      const payload = { source_user_message_id: source }
      const control = SessionControl.create({ sessionID, kind: "manual_summarize", payload })
      const amended = { ...payload, focus: "current" }
      const revisedAt = control.time.created + 60_000
      Database.immediateTransaction(db => db.insert(SessionControlEventTable).values({
        id: Identifier.ascending("session_control"), control_id: control.id, kind: "amended",
        payload: amended, time_created: revisedAt,
      }).run())
      expect(SessionControl.pending(sessionID)).toMatchObject([{ id: control.id, payload: amended }])
      const summary = Identifier.ascending("message")
      const outcome = status === "failed" ? { error: "Model stopped" } : { result_summary_message_id: summary }
      const terminal = SessionControl.Record.parse(status === "failed"
        ? SessionControl.fail({ sessionID, id: control.id, error: "Model stopped" })
        : SessionControl.consume({ sessionID, id: control.id, payload: { ...amended, result_summary_message_id: summary } }))
      expect(terminal).toMatchObject({ status, payload: { ...amended, ...outcome } })
      expect(terminal.time.updated).toBeGreaterThan(revisedAt)
      await Database.awaitEffectIdle(10_000)
      Database.close()
      expect(SessionControl.get(control.id)).toEqual(terminal)
      expect(SessionControl.list(sessionID)).toEqual([terminal])
      expect(SessionEventLog.list(sessionID, { kinds: ["session_control"] }).map(event => event.payload.action))
        .toEqual(["created", status])
    } })
  }, 60_000)

  test("reopening out-of-order control receipts preserves terminal errors and the consumed revision", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Prior control receipts" })
      const source = Identifier.ascending("message")
      const request = { sessionID, kind: "manual_summarize" as const, payload: { source_user_message_id: source } }
      const failed = SessionControl.create(request)
      const consumed = SessionControl.create(request)
      const timestamp = consumed.time.created + 1
      const revision = { ...request.payload, focus: "latest request" }
      const result = { ...revision, result_summary_message_id: Identifier.ascending("message") }
      const amend = (control_id: string, time_created: number, payload: typeof revision) => ({
        id: Identifier.ascending("session_control"), control_id, time_created, kind: "amended" as const, payload,
      })
      Database.immediateTransaction(db => db.insert(SessionControlEventTable).values([
        amend(failed.id, timestamp + 60_000, revision),
        amend(consumed.id, timestamp + 60_000, revision),
        amend(consumed.id, timestamp, result),
        { id: Identifier.ascending("session_control"), control_id: consumed.id, time_created: timestamp,
          kind: "consumed", payload: null },
        { id: Identifier.ascending("session_control"), control_id: failed.id, time_created: timestamp,
          kind: "failed", payload: { error: "Interrupted before completion" } },
      ]).run())
      await Database.awaitEffectIdle(10_000)
      Database.close()
      expect(SessionControl.list(sessionID)).toMatchObject([
        { id: failed.id, status: "failed", payload: { ...revision, error: "Interrupted before completion" }, time: { updated: timestamp } },
        { id: consumed.id, status: "consumed", payload: result, time: { updated: timestamp, consumed: timestamp } },
      ])
    } })
  }, 60_000)

  test.each(["consumed", "failed"] as const)("a %s settlement and its competing retry read the request once and deliver one terminal", async status => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Terminal retry" })
      const payload = { source_user_message_id: Identifier.ascending("message"), focus: "x".repeat(64 * 1024) }
      const { id } = SessionControl.create({ sessionID, kind: "manual_summarize", payload })
      const summary = Identifier.ascending("message")
      const result = { ...payload, result_summary_message_id: summary }
      const settle = (kind: string) => kind === "consumed"
        ? SessionControl.consume({ sessionID, id, payload: result })
        : SessionControl.fail({ sessionID, id, error: "Interrupted" })
      const finish = () => {
        using requests = spyOn(SessionControlRecordTable.payload, "mapFromDriverValue")
        const receipt = SessionControl.Record.parse(settle(status))
        settle(status === "consumed" ? "failed" : "consumed")
        return { receipt, reads: requests.mock.calls.map(([raw]) => String(raw).length) }
      }
      const { receipt, reads } = finish()
      expect(receipt).toMatchObject({ id, sessionID, status, payload: status === "consumed" ? result : { ...payload, error: "Interrupted" } })
      await Database.awaitEffectIdle(10_000)
      Database.close()
      expect(SessionControl.get(id)).toEqual(receipt)
      expect(SessionEventLog.list(sessionID, { kinds: ["session_control"] }).map(event => event.payload.action))
        .toEqual(["created", status])
      expect(reads).toEqual([JSON.stringify(payload).length])
    } })
  }, 60_000)

  test("pending control details decode one effective payload across replacement history", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Control revision history" })
      const source_user_message_id = Identifier.ascending("message")
      const prior = { source_user_message_id, focus: "x".repeat(64 * 1024) }
      const control = SessionControl.create({ sessionID, kind: "manual_summarize", payload: prior })
      const current = { source_user_message_id, focus: "latest" }
      const revisions = Array.from({ length: 8 }, (_, index) => ({
        id: Identifier.ascending("session_control"), control_id: control.id, kind: "amended" as const,
        payload: index === 7 ? current : { ...prior, index }, time_created: control.time.created,
      }))
      Database.immediateTransaction(db => db.insert(SessionControlEventTable).values(revisions.reverse()).run())
      await Database.awaitEffectIdle(10_000)
      using requests = spyOn(SessionControlRecordTable.payload, "mapFromDriverValue")
      using receipts = spyOn(SessionControlEventTable.payload, "mapFromDriverValue")
      expect(SessionControl.pending(sessionID)).toEqual([{ ...control, payload: current }])
      const decoded = [...requests.mock.calls, ...receipts.mock.calls].map(([raw]) => String(raw).length)
      expect(decoded).toEqual([JSON.stringify(current).length])
    } })
  })

  test("pending, list and get fold amendments in receipt order and retain the exact terminal payload", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Control projection" })
        const peer = await Session.create({ kind: "assistant", title: "Peer control" })
        const source = Identifier.ascending("message")
        const request = { sessionID, kind: "manual_summarize" as const, payload: { source_user_message_id: source } }
        const first = SessionControl.create(request)
        const second = SessionControl.create({ ...request, kind: "compaction_request" })
        const separate = SessionControl.create({ ...request, sessionID: peer.id })
        const amended = { ...request.payload, focus: "current revision" }
        const timestamp = first.time.created
        const entries = [request.payload, amended].map((payload) => ({
          id: Identifier.ascending("session_control"), control_id: first.id, kind: "amended" as const,
          payload, time_created: timestamp,
        }))
        Database.immediateTransaction((db) => db.insert(SessionControlEventTable).values(entries.reverse()).run())
        expect(SessionControl.pending(sessionID)).toEqual([{ ...first, payload: amended }, second])
        const failure = SessionControl.Record.parse(SessionControl.fail({ sessionID, id: first.id, error: "cancelled" }))
        expect(failure).toMatchObject({ status: "failed", payload: { ...amended, error: "cancelled" } })
        expect(SessionControl.pending(sessionID)).toEqual([second])
        const payload = { ...second.payload, result_summary_message_id: Identifier.ascending("message") }
        const success = SessionControl.Record.parse(SessionControl.consume({ sessionID, id: second.id, payload }))
        expect(success).toMatchObject({ status: "consumed", payload, time: { consumed: expect.any(Number) } })
        expect(SessionControl.get(first.id)).toEqual(failure)
        expect(SessionControl.get(second.id)).toEqual(success)
        expect(SessionControl.list(sessionID)).toEqual([failure, success])
        expect(SessionControl.pending(peer.id)).toEqual([separate])
      },
    })
  })

  test("canonical Session writes append strictly monotonic session_event entries and roundtrip through JSONL Rollout", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Event Log Contract" })
        const now = Date.now()
        const userID = Identifier.ascending("message")
        const user = await Session.updateMessage({
          id: userID,
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "coding",
          model: { providerID: "test-provider", modelID: "test-model" },
          time: { created: now },
        })
        const assistantID = Identifier.ascending("message")
        // The parts receive the same creation time, so their identities break the tie.
        const assistantTime = now + 60_000
        await Session.updateMessage({
          id: assistantID,
          sessionID: session.id,
          role: "assistant",
          author: "coding",
          parentID: user.id,
          agent: "coding",
          providerID: "test-provider",
          modelID: "test-model",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 15, input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: assistantTime },
        })
        const toolPartID = Identifier.ascending("part")
        await Session.updatePart({
          id: toolPartID,
          sessionID: session.id,
          messageID: assistantID,
          type: "tool",
          callID: "call_read_1",
          tool: "read",
          state: {
            status: "running",
            input: { filePath: "README.md" },
            time: { start: now + 2 },
          },
        })
        await Session.persistCompletedToolResult({
          tool: {
            id: toolPartID,
            sessionID: session.id,
            messageID: assistantID,
            type: "tool",
            callID: "call_read_1",
            tool: "read",
            state: {
              status: "completed",
              input: { filePath: "README.md" },
              output: "hello",
              title: "read README.md",
              metadata: {},
              time: { start: now + 2, end: now + 3 },
            },
          },
        })
        const literal = `Original reference ${toolPartID} and data:text/plain;base64,SGVsbG8=`
        const textPartID = Identifier.ascending("part")
        await Session.updatePart({
          id: textPartID, sessionID: session.id, messageID: assistantID, type: "text", text: literal,
        })
        await Session.updatePart({
          id: Identifier.ascending("part"), sessionID: session.id, messageID: assistantID, type: "reasoning",
          text: literal, time: { start: assistantTime, end: assistantTime + 1 },
        })
        const control = SessionControl.create({
          sessionID: session.id,
          kind: "compaction_request",
          payload: { source_user_message_id: user.id },
        })
        SessionControl.consume({ id: control.id, sessionID: session.id })

        const events = SessionEventLog.list(session.id)
        expect(events.map((event) => ({ seq: event.seq, kind: event.kind, ref: event.ref_id }))).toEqual([
          { seq: 1, kind: "user_input", ref: userID },
          { seq: 2, kind: "assistant_turn", ref: assistantID },
          { seq: 3, kind: "tool_call", ref: toolPartID },
          { seq: 4, kind: "tool_result", ref: toolPartID },
          { seq: 5, kind: "session_control", ref: control.id },
          { seq: 6, kind: "session_control", ref: control.id },
        ])
        expect(SessionEventLog.latestSeq(session.id)).toBe(6)
        expect(MessageStore.latestPosition(session.id)).toEqual({ id: assistantID, timeCreated: assistantTime })
        expect(MessageStore.latestPosition(session.id, "user")).toEqual({ id: userID, timeCreated: now })

        // Pure-function projection summary
        const summary = SessionEventLog.projectSummary(events)
        expect(summary).toEqual({
          totalEvents: 6,
          latestSeq: 6,
          counts: {
            user_input: 1,
            assistant_turn: 1,
            tool_call: 1,
            tool_result: 1,
            compaction_checkpoint: 0,
            permission_decision: 0,
            session_control: 2,
          },
          toolCallCounts: { read: 1 },
        })

        // JSONL Rollout export -> parse -> import into replay session
        const jsonl = await SessionEventLog.exportJsonl(session.id)
        const parsed = SessionEventLog.parseJsonl(jsonl)
        expect(parsed).toHaveLength(6)
        expect(parsed[0]!.version).toBe(1)

        const replay = await Session.create({ kind: "assistant", title: "Replay Target" })
        type MutableRollout = {
          session_id: string
          payload: {
            outcome_id?: string
            _rollout_hydration: {
              messages: Array<{
                time_created: number | null
                parts: Array<{ data: Record<string, unknown> }>
                tool_requests: Array<{
                  data: Record<string, unknown>
                  outcome?: { data: { output: string | null } }
                }>
              }>
            }
          }
        }
        const damaged = async (mutate: (lines: MutableRollout[]) => void, inlinePartID?: string) => {
          const rows = structuredClone(parsed)
          mutate(rows as unknown as MutableRollout[])
          const invalid = rows.map((row) => JSON.stringify(row)).join("\n")
          const imported = SessionEventLog.importJsonl(replay.id, invalid)
          if (inlinePartID) {
            await expect(imported).rejects.toMatchObject({ name: "InlineBase64InPartError", partID: inlinePartID })
          } else {
            await expect(imported).rejects.toThrow(SessionEventLog.ImportError)
          }
        }
        const binary = "data:text/plain;base64,SGVsbG8="
        await damaged(([first]) => {
          first.payload._rollout_hydration.messages[1].parts[0].data.metadata = { evidence: binary }
        }, textPartID)
        await damaged(([first]) => {
          Object.assign(first.payload._rollout_hydration.messages[1].parts[0].data, {
            kind: "context", source: "system", text: binary,
          })
        }, textPartID)
        await damaged(([first]) => {
          first.payload._rollout_hydration.messages[1].tool_requests[0].data.metadata = { source: binary }
        }, toolPartID)
        await damaged(([first]) => {
          first.payload._rollout_hydration.messages[1].tool_requests[0].outcome!.data.output = binary
        }, toolPartID)
        await damaged(([first]) => { first.payload._rollout_hydration.messages[0].time_created = null })
        await damaged(([first]) => { first.payload._rollout_hydration.messages.shift() })
        await damaged(([first]) => { first.payload._rollout_hydration.messages[1].tool_requests[0].outcome!.data.output = null })
        await damaged(([first]) => { delete first.payload._rollout_hydration.messages[1].tool_requests[0].outcome })
        await damaged((rows) => { rows[3].payload.outcome_id = Identifier.ascending("part") })
        await damaged(([first]) => { first.payload._rollout_hydration.messages.push(first.payload._rollout_hydration.messages[0]) })
        await damaged((rows) => { rows[1].session_id = replay.id })
        const imported = await SessionEventLog.importJsonl(replay.id, jsonl)
        expect(imported.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6])
        Database.close()
        await expect(SessionEventLog.importJsonl(replay.id, jsonl)).rejects.toThrow(SessionEventLog.ImportError)
        const audit = await Session.create({ kind: "assistant", title: "Event-only target" })
        const controls = parsed.filter((event) => event.kind === "session_control").map((event) => JSON.stringify(event)).join("\n")
        expect((await SessionEventLog.importJsonl(audit.id, controls)).map((event) => event.seq)).toEqual([1, 2])
        await expect(SessionEventLog.importJsonl(audit.id, jsonl)).rejects.toThrow(SessionEventLog.ImportError)
        expect((await SessionEventLog.importJsonl(audit.id, controls)).map((event) => event.seq)).toEqual([3, 4])
        expect(SessionEventLog.projectSummary(SessionEventLog.list(replay.id))).toEqual(summary)
        const [parent, answer] = await Session.messages({ sessionID: replay.id })
        expect(answer!.info).toMatchObject({ parentID: parent!.info.id })
        expect(imported[1]!.payload).toMatchObject({ parent_id: parent!.info.id, message_id: answer!.info.id })
        expect(answer!.parts).toMatchObject([
          { type: "tool", callID: "call_read_1" }, { type: "text", text: literal }, { type: "reasoning", text: literal },
        ])
        const copied = answer!.parts[0]!
        const outcome = Database.use(db => db.select().from(ToolPartOutcomeTable)
          .where(eq(ToolPartOutcomeTable.request_part_id, copied.id)).get())
        expect(outcome?.id).toBe(toolOutcomePartIdentity(copied.id))
        expect(imported[3]!).toMatchObject({
          ref_id: copied.id, payload: { outcome_id: outcome!.id, part_id: copied.id, message_id: answer!.info.id },
        })
        expect(await Session.updatePart(copied)).toMatchObject({ id: copied.id, state: { status: "completed", output: "hello" } })
        expect(SessionEventLog.projectSummary(SessionEventLog.list(replay.id))).toEqual(summary)
      },
    })
  })

  test("standby observes the committed input in the same event loop turn as publication", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Event-Driven Wake" })
        const t0 = Date.now()
        const seed = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "coding",
          model: { providerID: "test-provider", modelID: "test-model" },
          time: { created: t0 },
        })
        const afterOrderKey = timelineMessageOrderKey({ info: seed })
        await Database.awaitEffectIdle(10_000)
        const afterSeq = SessionEventLog.latestSeq(session.id)
        const followUpID = Identifier.ascending("message")
        const order: string[] = []
        const controller = new AbortController()
        const stop = SessionEventLog.subscribeWake(session.id, () => {
          order.push("published")
          setImmediate(() => order.push("next turn"))
        })
        try {
          const waiting = SessionLoop.TestHooks.waitForUserMessage({
            sessionID: session.id, abort: controller.signal, afterOrderKey,
          }).then(() => {
            order.push("awake")
            return SessionEventLog.list(session.id, { afterSeq })
          })
          await Promise.resolve()
          // The writer advances the second input requested in the same millisecond.
          await Session.persistMessage({
            info: {
              id: followUpID,
              sessionID: session.id,
              role: "user",
              author: "user",
              agent: "coding",
              model: { providerID: "test-provider", modelID: "test-model" },
              time: { created: t0 },
            },
            parts: [{
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: followUpID,
              type: "text",
              text: "event-driven wake signal",
            }],
          })
          expect(await waiting).toMatchObject([{ seq: afterSeq + 1, kind: "user_input", ref_id: followUpID }])
          await new Promise<void>((resolve) => setImmediate(resolve))
          expect(order).toEqual(["published", "awake", "next turn"])
          expect(MessageStore.latestPosition(session.id, "user")).toEqual({ id: followUpID, timeCreated: t0 + 1 })
        } finally {
          stop()
          controller.abort()
        }
      },
    })
  })
})

test("preserves a streamed code literal across chunk boundaries, completion, import and fork", async () => {
  await using project = await memoryProject("streamed-literal")
  const reasoning = "Inspect the example.\t  \n\n"
  const chunks = ["A short example:\n", "const x='data:text/plain;base", "64,SGV", "sbG8=';\t ", "\r\n\r\n"]
  const provider = startControlledStreamingProvider({
    promptDeltas: [{ reasoning_content: reasoning }, ...chunks.map(content => ({ content }))],
  })
  const model = { providerID: "local-e2e", modelID: "session-prompt-owner-model" }
  const release = setInterval(() => provider.promptRequests().forEach(request => request.release()), 25)
  try {
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({
        enabled_providers: [model.providerID], model: `${model.providerID}/${model.modelID}`,
        provider: { [model.providerID]: {
          name: "Local streaming fixture", npm: "@ai-sdk/openai-compatible", api: provider.apiURL,
          options: { apiKey: "local-test-fixture" },
          models: { [model.modelID]: {
            name: model.modelID, tool_call: true, modalities: { input: ["text"], output: ["text"] },
            limit: { context: 128_000, output: 8192 },
          } },
        } },
      })
      const session = await Session.create({ kind: "assistant", title: "Source example" })
      const text = "Explain this line: const x='data:text/plain;base64,SGVsbG8=';"
      await SessionHarnessDriver.open(session.id).submit({ type: "user_turn", text, model, wait: true })
      expect(provider.promptRequests().map(request => request.body)).toMatchObject([{ stream: true, model: model.modelID }])
      const imported = await Session.create({ kind: "assistant", title: "Imported example" })
      await SessionEventLog.importJsonl(imported.id, await SessionEventLog.exportJsonl(session.id))
      const fork = await Session.fork({ sessionID: imported.id })
      await Database.awaitEffectIdle(10_000)
      Database.close()
      for (const copy of [session, imported, fork]) {
        const messages = await Session.messages({ sessionID: copy.id })
        const reply = messages.find(row => row.info.role === "assistant")!
        expect(reply.info).toMatchObject({ finish: "stop" })
        expect(reply.parts.filter(p => p.type === "reasoning" || p.type === "text")).toMatchObject([
          { type: "reasoning", text: reasoning, time: { end: expect.any(Number) } },
          { type: "text", text: chunks.join(""), time: { end: expect.any(Number) } },
        ])
        const replay = await Message.toModelMessages(messages, streamingModelMetadata)
        expect(replay.find(row => row.role === "assistant")?.content)
          .toMatchObject([{ type: "reasoning", text: reasoning }, { type: "text", text: chunks.join("") }])
      }
      await SessionHarnessDriver.open(fork.id).submit({ type: "user_turn", text: "Continue", model, wait: true })
      expect(structuredClone(provider.promptRequests().at(1)?.body)).toMatchObject({
        stream: true,
        messages: expect.arrayContaining([
          expect.objectContaining({ role: "assistant", content: chunks.join(""), reasoning_content: reasoning }),
        ]),
      })
    } })
  } finally {
    clearInterval(release)
    await provider.server.stop(true)
  }
}, 90_000)
