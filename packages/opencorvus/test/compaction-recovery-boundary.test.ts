import { afterEach, expect, spyOn, test } from "bun:test"
import { Config } from "@/config/config"
import { acquireControlLease, currentControlLease, releaseControlLease } from "@/engine/control-lease"
import { Plugin } from "@/plugin"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { readReplyForAdmission } from "@/session/completed-reply"
import { isSettledReplyToUserMessage } from "@/session/reply-boundary"
import { SessionCompaction } from "@/session/compaction"
import { SessionControl } from "@/session/control"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { SessionLoop } from "@/session/loop"
import { SessionPrompt } from "@/session/prompt"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { Database, sql } from "@/storage/db"
import { timelineMessageOrderKey } from "@/timeline/order"
import { CompactionPolicyCase } from "../script/compaction-policy-case"
import { configurePermissionProject, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

test("a rolled-back terminal receipt releases the attempt and a reopened loop reuses its exact checkpoint", async () => {
  await using project = await memoryProject()
  const model = { providerID: "local-commit-recovery", modelID: "session-prompt-owner-model" }
  const provider = startControlledStreamingProvider({ autoRelease: true })
  try {
    await configurePermissionProject(project.path, model, provider.apiURL)
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ compaction: { tail_turns: 0 } })
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Receipt rollback" })
      const history = await CompactionPolicyCase.history({ target: model, project: project.path })
      const source = await history.user(sessionID, "Review the shipment.")
      await history.assistant(sessionID, source.id, "Shipment reviewed. ".repeat(500))
      const control = await SessionCompaction.create({ sessionID, source, auto: false, model })
      Database.use(db => db.run(sql`CREATE TEMP TRIGGER refuse_receipt BEFORE INSERT ON session_control_event
        WHEN NEW.kind = 'consumed' BEGIN SELECT RAISE(ABORT, 'injected receipt rollback'); END`))
      let summaryID: string | undefined
      const attempt = SessionLoop.TestHooks.executeCompactionControl({
        sessionID, control, run: async leaseSignal => {
          const result = await SessionCompaction.process({
            sessionID, parentID: source.id, auto: false, model, abort: AbortSignal.timeout(60_000), leaseSignal,
          })
          if (result.status === "completed") summaryID = result.summaryMessageID
          return result
        },
      })
      await expect(attempt).rejects.toThrow("injected receipt rollback")
      expect(summaryID).toEqual(expect.any(String))
      await Database.awaitEffectIdle(10_000)
      Database.close()
      expect(SessionControl.get(control.id)).toEqual(control)
      expect(currentControlLease("session_control", control.id)!.expires_at).toBeLessThanOrEqual(Date.now())
      const recovered = await SessionLoop.loop({
        sessionID, result_mode: "summary", summary_source_message_id: source.id, summary_control_id: control.id,
      })
      expect(recovered.info.id).toBe(summaryID!)
      expect(SessionControl.get(control.id)).toMatchObject({
        status: "consumed", payload: { source_user_message_id: source.id, result_summary_message_id: summaryID },
      })
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 90_000)

test.each(["reported", "thrown"])("a %s compaction failure survives a second failure recording its receipt", async mode => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID } = await Session.create({ kind: "assistant", title: "Failed receipt rollback" })
    const control = SessionControl.create({ sessionID, kind: "compaction_request", payload: {} })
    const original = new Error("Compaction interrupted")
    const run = () => SessionLoop.TestHooks.executeCompactionControl({
      sessionID, control, run: async () => {
        if (mode === "thrown") throw original
        return { status: "failed", error: original }
      },
    })
    Database.use(db => db.run(sql`CREATE TEMP TRIGGER refuse_failure BEFORE INSERT ON session_control_event
      WHEN NEW.kind = 'failed' BEGIN SELECT RAISE(ABORT, 'injected failure receipt rollback'); END`))
    await expect(run()).rejects.toMatchObject({
      cause: original, errors: [original, expect.objectContaining({ message: "injected failure receipt rollback" })],
    })
    expect(SessionControl.get(control.id)).toEqual(control)
    Database.use(db => db.run(sql`DROP TRIGGER refuse_failure`))
    await expect(run()).rejects.toBe(original)
    expect(SessionControl.get(control.id)).toMatchObject({
      status: "failed", payload: { error: "Error: Compaction interrupted" },
    })
  } })
}, 60_000)

const handoffs = (["manual_summarize", "compaction_request"] as const).flatMap(kind =>
  (["released", "consumed", "failed"] as const).map(action => ({ kind, action })),
)
test.each(handoffs)("a published checkpoint settles its original control after another turn ($kind, $action)", async ({ kind, action }) => {
  const auto = kind === "compaction_request"
  await using project = await memoryProject()
  const model = { providerID: "local-recover-control", modelID: "session-prompt-owner-model" }
  const provider = startControlledStreamingProvider({ autoRelease: true })
  try {
    await configurePermissionProject(project.path, model, provider.apiURL)
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ compaction: { tail_turns: 0 } })
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Reopened source control" })
      const history = await CompactionPolicyCase.history({ target: model, project: project.path })
      const source = await history.user(sessionID, "Review the archived invoices.")
      await history.assistant(sessionID, source.id, "Verified archived invoice. ".repeat(500))
      const control = await SessionCompaction.create({ sessionID, source, auto, model })
      const { lease, acquired } = acquireControlLease({
        target: "session_control", targetID: control.id, ownerOccurrenceID: "publishing-owner",
        now: Date.now(), leaseMilliseconds: 120_000,
      })
      expect(acquired).toBe(true)
      const queued = await SessionCompaction.create({ sessionID, source, auto: false, model })
      // Stop at the durable boundary between publication and control settlement.
      const published = await SessionCompaction.process({
        sessionID, parentID: source.id, auto, model, abort: AbortSignal.timeout(60_000),
      })
      if (published.status !== "completed") throw published.error
      const next = await history.user(sessionID, "Report the new order count.")
      const reply = await history.assistant(sessionID, next.id, "Three orders.")
      Database.close()
      expect(SessionControl.get(control.id)).toMatchObject({ kind, status: "pending" })
      const waiters: string[] = []
      using observer = SessionLoop.TestHooks.installStandbyObserver(id => {
        if (id !== sessionID || SessionControl.get(control.id)?.status !== "pending") return
        waiters.push(SessionPromptOwner.current(id)!.generation)
        const held = { leaseID: lease.id, ownerOccurrenceID: lease.owner_occurrence_id }
        if (action === "released") {
          expect(releaseControlLease({ target: "session_control", targetID: control.id, ...held, now: Date.now() })).toBe(true)
        } else if (action === "consumed") {
          SessionControl.consume({
            sessionID, id: control.id, lease: held,
            payload: { ...control.payload, result_summary_message_id: published.summaryMessageID },
          })
        } else {
          SessionControl.fail({ sessionID, id: control.id, lease: held, error: "Peer failed during publication" })
        }
      })
      const summarize = (id: string) => SessionLoop.loop({
        sessionID, result_mode: "summary", summary_source_message_id: source.id, summary_control_id: id,
      })
      const result = summarize(control.id)
      const nextResult = summarize(queued.id)
      if (action === "failed") {
        await expect(result).rejects.toMatchObject({
          name: "SessionPromptSummaryControlError",
          message: `Session ${sessionID} summary control ${control.id} failed: Peer failed during publication`,
        })
      } else expect((await result).info.id).toBe(published.summaryMessageID)
      expect((await nextResult).info.id).toBe(published.summaryMessageID)
      Database.close()
      expect(SessionControl.get(queued.id)).toMatchObject({
        status: "consumed",
        payload: { source_user_message_id: source.id, result_summary_message_id: published.summaryMessageID },
      })
      expect(SessionControl.get(control.id)).toMatchObject(action === "failed" ? {
        status: "failed", payload: { error: "Peer failed during publication" },
      } : {
        status: "consumed",
        payload: { source_user_message_id: source.id, result_summary_message_id: published.summaryMessageID },
      })
      const settled = currentControlLease("session_control", control.id)!
      expect({ waiters, owner: settled.owner_occurrence_id, released: settled.expires_at <= Date.now() })
        .toEqual({ waiters: [expect.any(String)], owner: action === "released" ? waiters[0] : lease.owner_occurrence_id, released: true })
      const replay = await Message.filterCompacted(MessageStore.stream(sessionID))
      expect(replay.map(message => message.info.id)).toEqual([source.id, published.summaryMessageID, next.id, reply.id])
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 120_000)

test("maintenance observes a new queued input once and delivers it on its own turn", async () => {
  await using project = await memoryProject()
  const model = { providerID: "local-recover-control", modelID: "session-prompt-owner-model" }
  const provider = startControlledStreamingProvider({ autoRelease: true })
  try {
    await configurePermissionProject(project.path, model, provider.apiURL)
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ compaction: { tail_turns: 0 } })
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Queued during maintenance" })
      const history = await CompactionPolicyCase.history({ target: model, project: project.path })
      const prior = await history.user(sessionID, "Check the prior invoices.")
      await history.assistant(sessionID, prior.id, "Reconciled line item. ".repeat(500))
      const current = await history.user(sessionID, "Report the balance.")
      const control = await SessionCompaction.create({ sessionID, source: current, auto: true, model })
      const held = acquireControlLease({
        target: "session_control", targetID: control.id, ownerOccurrenceID: "pending-owner",
        now: Date.now(), leaseMilliseconds: 120_000,
      })
      expect(held.acquired).toBe(true)
      const observed: { after: string | undefined; pending: number }[] = []
      let queued: Message.WithParts | undefined
      using positions = spyOn(MessageStore, "hasUserMessageAfter")
      using observer = SessionLoop.TestHooks.installStandbyObserver(async id => {
        if (id !== sessionID || SessionControl.get(control.id)?.status !== "pending") return
        observed.push({ after: positions.mock.calls.at(-1)?.[1], pending: MessageStore.pendingInputCount(id) })
        if (!queued) {
          queued = await SessionPrompt.prompt({
            sessionID, model, agent: "chat", author: "user", noReply: true,
            parts: [{ type: "text", text: "Check the next invoice." }],
          })
          return
        }
        expect(releaseControlLease({
          target: "session_control", targetID: control.id, leaseID: held.lease.id,
          ownerOccurrenceID: held.lease.owner_occurrence_id, now: Date.now(),
        })).toBe(true)
      })
      const reply = (id: string) => SessionLoop.loop({ sessionID, result_mode: "reply", reply_to_message_id: id })
      const first = await reply(current.id)
      if (!queued) throw new Error("Expected the next input to arrive while waiting for compaction")
      const next = await reply(queued.info.id)
      expect(first.info).toMatchObject({ parentID: current.id, acceptedInputMessageIDs: [current.id], finish: "stop" })
      expect(next.info).toMatchObject({ parentID: queued.info.id, acceptedInputMessageIDs: [queued.info.id], finish: "stop" })
      expect(SessionControl.get(control.id)).toMatchObject({ status: "consumed" })
      expect(observed).toEqual([
        { after: timelineMessageOrderKey({ info: current }), pending: 0 },
        { after: timelineMessageOrderKey(queued), pending: 1 },
      ])
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 120_000)

test.each(["manual_summarize", "compaction_request"] as const)("a failed preparation preserves its error across retry (%s)", async kind => {
  await using project = await memoryProject()
  const model = { providerID: "local-fold-retry", modelID: "session-prompt-owner-model" }
  const provider = startControlledStreamingProvider({ autoRelease: true })
  try {
    await configurePermissionProject(project.path, model, provider.apiURL)
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ compaction: { tail_turns: 0 } })
      const session = await Session.create({ kind: "assistant", title: "Preparation retry" })
      const history = await CompactionPolicyCase.history({ target: model, project: project.path })
      const source = await history.user(session.id, "Summarize the inventory.")
      const original = await history.assistant(session.id, source.id, "Reviewed invoice totals. ".repeat(500))
      const failure = new Error("Inventory evidence unavailable during preparation")
      let attempts = 0
      await (await Plugin.extensionHost()).register({
        id: "test:fold-retry",
        kind: "js-plugin",
        register(ctx) {
          ctx.registerHook("experimental.session.compacting", () => {
            if (++attempts === 1) throw failure
          })
        },
      })
      const compact = () => SessionHarnessDriver.open(session.id).submit({
        type: "compact", auto: kind === "compaction_request", wait: true, model,
      })
      await expect(compact()).rejects.toThrow(failure.message)
      const control = SessionControl.list(session.id).find(c => c.kind === kind)
      expect(control).toMatchObject({
        status: "failed", payload: { source_user_message_id: source.id, error: failure.toString() },
      })
      const transcript = await Session.messages({ sessionID: session.id })
      const failed = transcript.at(-1)!
      expect(failed.info).toMatchObject({
        role: "assistant", author: "compaction", parentID: source.id, summary: false,
        finish: "error", error: { name: "UnknownError", data: { message: failure.toString() } },
        time: { completed: expect.any(Number) },
      })
      expect(transcript.filter(message => isSettledReplyToUserMessage(message, source.id)).map(message => message.info.id))
        .toEqual([original.id])
      for (const mode of ["success", "settled", "retry"] as const) {
        expect(readReplyForAdmission(session.id, source.id, mode).reply?.info.id).toBe(original.id)
      }
      const retry = await compact()
      expect(retry.detail).toMatchObject({ validSummary: true, summaryMessageID: expect.any(String) })
      expect(JSON.stringify(provider.promptRequests().at(-1)!.body)).toContain(failure.message)
      Database.close()
      expect((await MessageStore.get({ sessionID: session.id, messageID: failed.info.id })).info).toEqual(failed.info)
      expect(readReplyForAdmission(session.id, source.id, "settled").reply?.info.id).toBe(original.id)
      expect(SessionControl.list(session.id).map(c => c.status)).toEqual(["failed", "consumed"])
      expect(attempts).toBe(2)
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 120_000)

for (const overflow of [false, true]) {
  for (const repeated of [false, true]) {
    test(`a recovered ${repeated ? "repeated" : "first"} checkpoint preserves later accepted input (overflow=${overflow})`, async () => {
      const target = { providerID: "compaction-recovery-boundary", modelID: "checkpoint" }
      const requests: unknown[] = []
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
          const body = await request.json()
          requests.push(body)
          const chunk = (delta: unknown, finish: string | null) =>
            `data: ${JSON.stringify({ id: "recovery-summary", object: "chat.completion.chunk", created: 1, model: target.modelID, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
          return new Response(
            chunk(
              {
                role: "assistant",
                content:
                  "Prior work inspected TRACE-RECOVERY-731. Preserve original source identities and continue the latest accepted input.",
              },
              null,
            ) +
              chunk({}, "stop") +
              "data: [DONE]\n\n",
            { headers: { "content-type": "text/event-stream" } },
          )
        },
      })
      try {
        await using project = await memoryProject()
        await Instance.provide({
          directory: project.path,
          fn: async () => {
            await Config.updateProjectPatch({
              model: `${target.providerID}/${target.modelID}`,
              enabled_providers: [target.providerID],
              compaction: { tail_turns: 0 },
              provider: {
                [target.providerID]: {
                  name: "Local recovery boundary transport",
                  npm: "@ai-sdk/openai-compatible",
                  api: `http://127.0.0.1:${server.port}/v1`,
                  models: {
                    [target.modelID]: {
                      name: "Checkpoint",
                      tool_call: true,
                      modalities: { input: ["text"], output: ["text"] },
                      limit: { context: 1_000_000, output: 16_000 },
                    },
                  },
                },
              },
            })
            const session = await Session.create({ kind: "assistant", title: "Recovery input boundary" })
            const history = await CompactionPolicyCase.history({ target, project: project.path })
            const source = await history.user(session.id, "Inspect prior evidence and preserve its trace.")
            await history.assistant(session.id, source.id, "TRACE-RECOVERY-731 observed prior work. ".repeat(1000))
            // Read after control ownership has been acquired, as the production loop does.
            const runControl = async () => {
              const control = await SessionCompaction.create({
                sessionID: session.id,
                source,
                auto: true,
                overflow,
                model: target,
              })
              await SessionLoop.TestHooks.executeCompactionControl({
                sessionID: session.id,
                control,
                run: async (signal) =>
                  SessionCompaction.process({
                    sessionID: session.id,
                    parentID: source.id,
                    abort: signal,
                    auto: true,
                    overflow,
                    model: target,
                  }),
              })
              expect(SessionControl.get(control.id)).toMatchObject({ status: "consumed" })
              return SessionControl.get(control.id)!.payload.result_summary_message_id as string
            }
            if (repeated) {
              await runControl()
              await history.assistant(session.id, source.id, "Additional confirmed prior evidence. ".repeat(1000))
            }
            const partial = await history.assistant(
              session.id,
              source.id,
              "Persisted unfinished compaction evidence.",
              false,
            )
            const helper = await Session.updateMessage({
              ...partial,
              author: "compaction",
              agent: "compaction",
              finish: undefined,
              time: { created: partial.time.created },
            })
            const original = await MessageStore.get({ sessionID: session.id, messageID: helper.id })
            const accepted = await history.user(
              session.id,
              "The current accepted input owns continuation: retain this exact message and correction.",
            )
            const correction = await history.user(session.id, "Later correction: keep both accepted inputs in order.")
            using lookups = spyOn(MessageStore, "byIDs")
            const summaryID = await runControl()
            expect(lookups.mock.calls[0]?.[0]).toEqual({
              sessionID: session.id, messageIDs: [helper.id], partIDs: [],
            })
            Database.close()
            const projected = await Message.filterCompacted(MessageStore.stream(session.id))
            const latest = projected.findLast((m) => m.info.role === "user")!
            expect(latest.info.id).toBe(correction.id)
            expect(latest.parts).toEqual(
              (await MessageStore.get({ sessionID: session.id, messageID: correction.id })).parts,
            )
            expect(projected.find((message) => message.info.id === accepted.id)?.parts).toEqual(
              (await MessageStore.get({ sessionID: session.id, messageID: accepted.id })).parts,
            )
            const summary = await MessageStore.get({ sessionID: session.id, messageID: summaryID })
            expect(summary.parts.find((p) => p.type === "compaction")).toMatchObject({ tail_start_id: accepted.id })
            const interrupted = await MessageStore.get({ sessionID: session.id, messageID: helper.id })
            expect(interrupted.info).toMatchObject({
              role: "assistant",
              finish: "error",
              error: { name: "ProcessExecutionInterruptedError" },
              time: { completed: expect.any(Number) },
            })
            expect(interrupted.parts).toEqual(original.parts)
            expect(JSON.stringify(requests.at(-1))).toContain("ProcessExecutionInterruptedError")
            await CompactionPolicyCase.checkCheckpoint(session.id, summaryID)
          },
        })
      } finally {
        await server.stop(true)
      }
    }, 60_000)
  }
}
