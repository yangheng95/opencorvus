import { afterEach, expect, spyOn, test } from "bun:test"
import { Instance } from "../src/project/instance"
import { createExecutionCancellationOrigin, ExecutionCancellationError } from "../src/session/prompt/cancellation"
import { SessionWake } from "../src/session/wake"
import { Session } from "../src/session"
import { createRightSidebarConversationSession } from "@/chat/session"
import { InvalidAutomationRecurrenceError } from "@/scheduler/recurrence"
import { EngineService } from "../src/task-api"
import { Identifier } from "../src/id/id"
import { ensureMissionSession } from "@/mission/session"
import { closeMissionExecutionOperation, MissionExecutionClosureTestHooks } from "@/mission/execution-closure"
import { openMissionThroughRealWake } from "./fixture/mission-opened"
import { AutomationService } from "../src/scheduler/automation-service"
import { AutomationFireFrontierTable, AutomationRunReceiptTable } from "../src/scheduler/automation.sql"
import {
  automationFrontierEntriesForDefinitionsInTransaction,
  latestAutomationDefinitionInTransaction,
  projectAutomationFrontierInTransaction,
  projectAutomationInTransaction,
} from "../src/scheduler/automation-projection"
import { Database, eq } from "../src/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

function stamp(time: number) {
  return new Date(time)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z")
}

function completedWake() {
  return AutomationService.TestHooks.installWakeExecutor(async (input) => ({
    sessionID: input.sessionID!,
    messageID: input.messageID!,
    activation: Promise.resolve({ owner: new AbortController().signal }),
    completion: Promise.resolve({ ok: true as const }),
  }))
}

test("a serial project run publishes the finished target while its sibling still owns the same Fire", async () => {
  await using first = await memoryProject()
  await using second = await memoryProject()
  const peer = await Instance.provide({ directory: second.path, fn: async () => Instance.project.id })
  await Instance.provide({ directory: first.path, fn: async () => {
    const target = Instance.project.id
    const rule = await AutomationService.create({
      name: "individual settlement", target: { scope: "project", projectIds: [target, peer] },
      recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY",
      prompt: "inspect both workbooks",
    })
    using _capacity = AutomationService.TestHooks.installExecutionCapacity(1)
    const observed = Promise.withResolvers<ReturnType<typeof AutomationService.listRuns>>()
    const release = Promise.withResolvers<{ ok: true }>()
    using _wake = AutomationService.TestHooks.installWakeExecutor(async (input) => {
      const waiting = Instance.project.id === peer
      if (waiting) observed.resolve(AutomationService.listRuns(rule.id))
      return {
        sessionID: input.sessionID!, messageID: input.messageID!,
        activation: Promise.resolve({ owner: new AbortController().signal }),
        completion: waiting ? release.promise : Promise.resolve({ ok: true as const }),
      }
    })
    const request = AutomationService.runNow(rule.id, "serial-members")
    try {
      const snapshot = await observed.promise
      const completed = snapshot.find((run) => run.targetProjectId === target)!
      expect(completed).toMatchObject({ outcome: "succeeded", completedAt: expect.any(Number) })
      expect(snapshot.find((run) => run.targetProjectId === peer)).toMatchObject({
        fireId: completed.fireId, outcome: "running", completedAt: null,
      })
      expect(AutomationService.list().find((row) => row.id === rule.id)).toMatchObject({
        pendingState: "running", nextRun: null,
      })
      await expect(AutomationService.runNow(rule.id, "serial-members")).rejects.toMatchObject({
        name: "AutomationManualRunPendingError", data: { state: "running", fireID: completed.fireId },
      })
    } finally {
      release.resolve({ ok: true })
      await request
    }
    expect((await request).map((run) => run.outcome)).toEqual(["succeeded", "succeeded"])
    expect(AutomationService.list().find((row) => row.id === rule.id)).toMatchObject({
      pendingState: null, nextRun: rule.nextRun,
    })
  } })
}, 30_000)

test("failure after a durable project receipt retries only the remaining target of that Fire", async () => {
  await using first = await memoryProject()
  await using second = await memoryProject()
  const peer = await Instance.provide({ directory: second.path, fn: async () => Instance.project.id })
  await Instance.provide({ directory: first.path, fn: async () => {
    const target = Instance.project.id
    const rule = await AutomationService.create({
      name: "recover between receipts", target: { scope: "project", projectIds: [target, peer] },
      recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY",
      prompt: "verify each chart",
    })
    const failure = "interrupted after first receipt"
    {
      using _interrupt = AutomationService.TestHooks.installAfterRunReservation(({ runIDs }) => {
        Database.immediateTransaction((tx) => {
          tx.insert(AutomationRunReceiptTable).values({
            id: Identifier.ascending("automation"), run_id: runIDs[0]!, outcome: "succeeded", time_created: Date.now(),
          }).run()
        })
        throw new Error(failure)
      })
      await expect(AutomationService.runNow(rule.id, "recover-members")).rejects.toThrow(failure)
    }
    const fire = AutomationService.listFireHistory(rule.id).find((row) => row.origin === "manual_api")!
    expect(fire.state).toBe("retry_wait")
    expect(fire.retryAt).toBeGreaterThan(fire.startedAt!)
    const runs = await AutomationService.runNow(rule.id, "recover-members")
    const done = runs.find((run) => run.targetProjectId === target)!
    expect(done.outcome).toBe("succeeded")
    expect(done.completedAt).toBeGreaterThanOrEqual(done.startedAt)
    expect(runs.find((run) => run.targetProjectId === peer)).toMatchObject({
      fireId: done.fireId, outcome: "retry_wait", error: failure,
    })
    const owner = "recover-partial"
    using _clock = spyOn(Date, "now").mockImplementation(() => fire.retryAt!)
    using _wake = completedWake()
    const job = AutomationService.TestHooks.claim(rule.id, owner, fire.retryAt!, false, fire.fireId)!
    expect(job.pending_state).toBe("running")
    using _inspect = AutomationService.TestHooks.installAfterRunReservation(async () => {
      const active = AutomationService.listFireHistory(rule.id).find((row) => row.fireId === done.fireId)!
      expect(active).toMatchObject({ state: "running", retryAt: null, error: null, attemptCount: 2 })
      expect(active.runs.find((run) => run.targetProjectId === peer)).toMatchObject({
        outcome: "running", error: null, completedAt: null,
      })
      await expect(AutomationService.runNow(rule.id, "recover-members")).rejects.toMatchObject({
        name: "AutomationManualRunPendingError", data: { state: "running", fireID: done.fireId },
      })
    })
    await AutomationService.TestHooks.executeClaimedOccurrence({ job, owner, now: fire.retryAt! })
    const settled = await AutomationService.runNow(rule.id, "recover-members")
    expect(settled.find((run) => run.targetProjectId === target)).toEqual(done)
    expect(settled.find((run) => run.targetProjectId === peer)).toMatchObject({
      fireId: done.fireId, outcome: "succeeded", completedAt: fire.retryAt,
    })
    expect(AutomationService.list().find((row) => row.id === rule.id)).toMatchObject({
      pendingState: null, nextRun: rule.nextRun, failureCount: 0,
    })
  } })
}, 30_000)

test("admission exhaustion after a partial run closes only the pending member and releases every frontier", async () => {
  await using first = await memoryProject()
  await using second = await memoryProject()
  const peer = await Instance.provide({ directory: second.path, fn: async () => Instance.project.id })
  await Instance.provide({ directory: first.path, fn: async () => {
    let now = Date.now()
    using _clock = spyOn(Date, "now").mockImplementation(() => now)
    const target = Instance.project.id
    const rule = await AutomationService.create({
      name: "partial retry admission", target: { scope: "project", projectIds: [target, peer] },
      recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY",
      prompt: "inspect each shipment",
    })
    const history = () => AutomationService.listFireHistory(rule.id).find((row) => row.origin === "manual_api")!
    const projections = () => Database.use((db) => {
      const definition = latestAutomationDefinitionInTransaction(db, rule.id)!
      return [
        projectAutomationInTransaction(db, definition),
        projectAutomationFrontierInTransaction(db, definition),
        automationFrontierEntriesForDefinitionsInTransaction(db, [definition])[0]!.row,
      ]
    })
    {
      using _wake = AutomationService.TestHooks.installWakeExecutor(async (input) => ({
        sessionID: input.sessionID!, messageID: input.messageID!,
        activation: Promise.resolve({ owner: new AbortController().signal }),
        completion: Promise.resolve(Instance.project.id === peer
          ? { ok: false as const, error: "temporary failure" } : { ok: true as const }),
      }))
      await AutomationService.runNow(rule.id, "admission-replay")
    }
    const firstRun = history()
    const succeeded = firstRun.runs.find((run) => run.targetProjectId === target)!
    expect(succeeded.outcome).toBe("succeeded")
    {
      using _fail = AutomationService.TestHooks.installBeforeRunReservation(() => {
        throw new Error("project admission interrupted")
      })
      for (let i = 2; i <= 5; i++) {
        const owner = "admission-" + i
        now = history().retryAt!
        const job = AutomationService.TestHooks.claim(rule.id, owner, now, false, firstRun.fireId)!
        for (const row of projections()) expect(row).toMatchObject({
          pending_fire_id: firstRun.fireId, pending_state: "running", failure_count: i - 1, last_error: null,
        })
        await expect(AutomationService.TestHooks.executeWithRuntimeSettlement(job, owner, now))
          .rejects.toThrow("project admission interrupted")
        const failedAttempt = history()
        expect(failedAttempt).toMatchObject({ state: i === 5 ? "partial" : "retry_wait", attemptCount: i })
        if (i < 5) {
          expect(failedAttempt.retryAt).toBeGreaterThan(now)
          expect(failedAttempt.runs.find((run) => run.targetProjectId === peer)).toMatchObject({
            outcome: "retry_wait", completedAt: now, error: "project admission interrupted",
          })
          for (const row of projections()) expect(row).toMatchObject({
            pending_fire_id: firstRun.fireId, pending_state: "retry_wait", next_run: failedAttempt.retryAt,
            failure_count: i, last_error: "project admission interrupted",
          })
        }
      }
    }
    const final = history()
    expect(final).toMatchObject({ completedAt: now, retryAt: null, error: "project admission interrupted" })
    expect(final.runs.find((run) => run.targetProjectId === target)).toEqual(succeeded)
    const replay = await AutomationService.runNow(rule.id, "admission-replay")
    expect(replay.find((run) => run.targetProjectId === peer)).toMatchObject({
      outcome: "failed", completedAt: now, error: "project admission interrupted",
    })
    for (const row of projections()) expect(row).toMatchObject({
      pending_fire_id: null, pending_state: null, next_run: rule.nextRun, failure_count: 5,
    })
    now++
    using _wake = completedWake()
    const next = await AutomationService.runNow(rule.id, "fresh-admission")
    expect(next.map((run) => run.outcome)).toEqual(["succeeded", "succeeded"])
  } })
}, 60_000)

test("a stopped target stays superseded while a peer retries an ordinary failure with the same text", async () => {
  await using first = await memoryProject()
  await using second = await memoryProject()
  const peer = await Instance.provide({ directory: second.path, fn: async () => Instance.project.id })
  await Instance.provide({ directory: first.path, fn: async () => {
    const target = Instance.project.id
    const definition = await AutomationService.create({
      name: "independent cancellation", target: { scope: "project", projectIds: [target, peer] },
      recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY",
      prompt: "inspect this project",
    })
    const calls = { stopped: 0, peer: 0 }
    using _wake = AutomationService.TestHooks.installWakeExecutor(async (input) => {
      const sessionID = input.sessionID!
      const stopped = Instance.project.id === target
      if (stopped) calls.stopped++
      else calls.peer++
      const cancellation = createExecutionCancellationOrigin({
        actor: "right_sidebar_conversation", source: "right_sidebar.abort", surface: "right_sidebar",
        reason: "stop this inspection", targetSessionID: sessionID,
      })
      return {
        sessionID, messageID: input.messageID!,
        activation: Promise.resolve({ owner: new AbortController().signal }),
        completion: Promise.resolve(stopped || calls.peer === 1
          ? { ok: false as const, error: cancellation.reason, ...(stopped ? { cancellation } : {}) }
          : { ok: true as const }),
      }
    })
    const runs = await AutomationService.runNow(definition.id)
    expect(runs.find((run) => run.targetProjectId === target)).toMatchObject({
      outcome: "disposition", disposition: "superseded",
    })
    expect(runs.find((run) => run.targetProjectId === peer)?.outcome).toBe("retry_wait")
    const fire = AutomationService.listFireHistory(definition.id).find((row) => row.origin === "manual_api")!
    const owner = "remaining-target"
    const job = AutomationService.TestHooks.claim(definition.id, owner, fire.retryAt!, false, fire.fireId)!
    await AutomationService.TestHooks.executeClaimedOccurrence({ job, owner, now: fire.retryAt! })
    expect(calls).toEqual({ stopped: 1, peer: 2 })
    expect(AutomationService.listRuns(definition.id).find((run) => run.targetProjectId === peer)?.outcome).toBe("succeeded")
    expect(AutomationService.list().find((entry) => entry.id === definition.id)).toMatchObject({
      nextRun: definition.nextRun, pendingState: null, failureCount: 0,
    })
  } })
}, 60_000)

test("a recovered Mission Automation receives the claim cancellation and stays bound across reopening", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const mission = await ensureMissionSession({
      missionID: "recover-automation", defaultCwd: project.path, productPillar: "work", heldExpertSquadIDs: ["base"],
    })
    const target = { sessionID: mission.id, missionID: mission.missionID }
    const open = (requestID: string) => openMissionThroughRealWake({ ...target, source: "mission.wake", requestID })
    await open("original-automation-opening")
    const rule = await AutomationService.create({
      name: "recover the same input", target: { scope: "session", sessionId: mission.id },
      recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY", prompt: "inspect delivery",
    })
    let messageID!: string
    {
      using loop = SessionWake.TestHooks.installWakeLoopExecutor(async input => {
        messageID = input.messageID
        throw new Error("first execution failed")
      })
      expect(await AutomationService.runNow(rule.id)).toMatchObject([{
        outcome: "retry_wait", error: "Scheduled Automation Session wake failed: first execution failed",
      }])
      const scheduled = (await Session.messages({ sessionID: mission.id })).find(row => row.info.id === messageID)
      expect(scheduled?.info).toMatchObject({
        agent: "mission", author: "orchestrator",
        extra: { surface: "panel", wake_reason: { source: "scheduler.automation" } },
      })
    }
    const retry = (owner: string, runtimeSignal?: AbortSignal) => {
      const fire = AutomationService.listFireHistory(rule.id).find(row => row.origin === "manual_api")!
      const job = AutomationService.TestHooks.claim(rule.id, owner, fire.retryAt!, false, fire.fireId)!
      return AutomationService.TestHooks.executeClaimedOccurrence({ job, owner, now: fire.retryAt!, runtimeSignal })
    }
    {
      const controller = new AbortController()
      const reason = new Error("cancel Automation recovery")
      const owner = Promise.withResolvers<{ messageID: string; signal: AbortSignal }>()
      const release = Promise.withResolvers<void>()
      using loop = SessionWake.TestHooks.installWakeLoopExecutor(async input => {
        owner.resolve(input)
        await release.promise
        input.signal.throwIfAborted()
      })
      const recovery = retry("cancel-retry", controller.signal)
      try {
        const wake = await owner.promise
        expect(wake.messageID).toBe(messageID)
        controller.abort(reason)
        expect(wake.signal.reason).toMatchObject({
          name: "ExecutionCancellationError",
          origin: { source: "runtime.prompt_owner", targetSessionID: mission.id, messageID },
        })
      } finally {
        release.resolve()
        await recovery
      }
      expect(AutomationService.listRuns(rule.id)).toMatchObject([{ outcome: "retry_wait" }])
    }
    let closingID!: string
    using lease = MissionExecutionClosureTestHooks.installAfterCloseLeaseAcquired(closing => {
      closingID = closing.eventID
    })
    using admission = AutomationService.TestHooks.installBeforeMissionSessionAdmission(async () => {
      await closeMissionExecutionOperation({
        ...target, source: "mission.abort", requestID: "close-retry",
        provenance: { kind: "request", surface: "api", reason: "Close the original Automation occurrence" },
      })
      await open("next-automation-opening")
    })
    await retry("closed-retry")
    expect(AutomationService.listRuns(rule.id)).toMatchObject([{
      outcome: "disposition", disposition: "mission_closed", closureEventID: closingID,
    }])
  } })
}, 60_000)

test("a wake retains typed operator cancellation through live failure and exact persisted recovery", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "operator stop" })
    const target = { sessionID: session.id, messageID: Identifier.ascending("message"), directory: session.directory }
    const cancellation = createExecutionCancellationOrigin({
      actor: "user", source: "session.abort", surface: "session",
      reason: "finish this occurrence", targetSessionID: session.id,
    })
    const expected = { ok: false, error: cancellation.reason, cancellation }
    {
      using _executor = SessionWake.TestHooks.installWakeLoopExecutor(async () => {
        throw new ExecutionCancellationError({
          sessionID: session.id, source: "session_prompt", message: cancellation.reason, origin: cancellation,
        })
      })
      expect(await SessionWake.resumePersistedWake(target)).toEqual(expected)
    }
    const model = { providerID: "test", modelID: "wake" }
    await Session.updateMessage({
      id: target.messageID, sessionID: session.id, role: "user", author: "orchestrator", agent: "work",
      time: { created: Date.now() }, model,
    })
    await Session.updateMessage({
      id: Identifier.ascending("message"), sessionID: session.id, parentID: target.messageID,
      acceptedInputMessageIDs: [target.messageID], role: "assistant", author: "work", agent: "work", ...model,
      path: { cwd: session.directory, root: session.directory }, time: { created: Date.now(), completed: Date.now() },
      cost: 0, tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      finish: "error", error: { name: "MessageAbortedError", data: { message: cancellation.reason, cancellation } },
    })
    expect(await SessionWake.resumePersistedWake({ ...target, retryFailedReply: true })).toEqual(expected)
  } })
}, 30_000)

test("one manual API request observes its exact Fire while active and replays the original run after a revision", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const automation = await AutomationService.create({
        name: "manual request identity",
        target: { scope: "project", projectIds: [Instance.project.id] },
        recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY",
        prompt: "report the project state",
      })
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      using _wake = AutomationService.TestHooks.installWakeExecutor(async (input) => {
        entered.resolve()
        return {
          sessionID: input.sessionID!,
          messageID: input.messageID!,
          activation: Promise.resolve({ owner: new AbortController().signal }),
          completion: release.promise.then(() => ({ ok: true as const })),
        }
      })
      const requestID = "one-manual-request"
      const first = AutomationService.runNow(automation.id, requestID)
      let fireID: string | undefined
      try {
        await entered.promise
        fireID = AutomationService.listFireHistory(automation.id).find((fire) => fire.origin === "manual_api")?.fireId
        expect(fireID).toEqual(expect.any(String))
        expect(AutomationService.list().find((entry) => entry.id === automation.id)).toMatchObject({
          pendingState: "running", nextRun: null,
        })
        await expect(AutomationService.runNow(automation.id, requestID)).rejects.toMatchObject({
          name: "AutomationManualRunPendingError",
          data: { automationID: automation.id, fireID, state: "running" },
        })
      } finally {
        release.resolve()
      }
      const completed = await first
      const updated = await AutomationService.update({
        id: automation.id, expectedRevisionId: automation.revisionId, name: "manual request identity revised",
      })
      expect(completed).toMatchObject([{ fireId: fireID, outcome: "succeeded" }])
      expect(await AutomationService.runNow(automation.id, requestID)).toEqual(completed)
      const independent = await AutomationService.runNow(automation.id, "another-manual-request")
      const byFire = new Map(AutomationService.listFireHistory(automation.id).map((fire) => [fire.fireId, fire]))
      expect([fireID, independent[0]!.fireId].map((id) => byFire.get(id!)?.automationRevisionId)).toEqual([
        automation.revisionId, updated.revisionId,
      ])
    },
  })
}, 30_000)

test("a manual Fire with no target runs returns its exact pending and terminal receipt errors", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      let now = Date.now()
      using _clock = spyOn(Date, "now").mockImplementation(() => now)
      using _failure = AutomationService.TestHooks.installBeforeRunReservation(() => {
        throw new Error("manual target admission unavailable")
      })
      const automation = await AutomationService.create({
        name: "manual target admission failure",
        target: { scope: "project", projectIds: [Instance.project.id] },
        recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY;COUNT=1",
        prompt: "report the project state",
      })
      const requestID = "exact-manual-target-admission"
      await expect(AutomationService.runNow(automation.id, requestID)).rejects.toThrow("manual target admission unavailable")
      const readManual = () => AutomationService.listFireHistory(automation.id).find((fire) => fire.origin === "manual_api")!
      const fireID = readManual().fireId
      await expect(AutomationService.runNow(automation.id, requestID)).rejects.toMatchObject({
        name: "AutomationManualRunPendingError",
        data: { automationID: automation.id, fireID, state: "retry_wait" },
      })
      for (let attempt = 2; attempt <= 5; attempt++) {
        now = readManual().retryAt!
        const owner = `manual-recovery:${attempt}`
        const job = AutomationService.TestHooks.claim(automation.id, owner, now, false, fireID)!
        await expect(AutomationService.TestHooks.executeWithRuntimeSettlement(job, owner, now))
          .rejects.toThrow("manual target admission unavailable")
      }
      expect(readManual()).toMatchObject({ fireId: fireID, attemptCount: 5, state: "failed" })
      await expect(AutomationService.runNow(automation.id, requestID)).rejects.toMatchObject({
        name: "AutomationManualRunReceiptUnavailableError",
        data: { automationID: automation.id, fireID, state: "failed", message: "manual target admission unavailable" },
      })
    },
  })
}, 30_000)

test("the final finite scheduled Fire commits success and exposes an exhausted schedule", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      let now = Math.floor(Date.now() / 1_000) * 1_000
      using _clock = spyOn(Date, "now").mockImplementation(() => now)
      const due = now + 1_000
      const automation = await AutomationService.create({
        name: "finite success",
        target: { scope: "project", projectIds: [Instance.project.id] },
        recurrence: `DTSTART:${stamp(due)}\nRRULE:FREQ=DAILY;COUNT=1`,
        prompt: "finish once",
      })
      expect(automation.nextRun).toBe(due)
      now = due + 5
      using _wake = completedWake()
      await AutomationService.TestHooks.runDueWithSignal(new AbortController().signal)
      expect(AutomationService.list().find((entry) => entry.id === automation.id)).toMatchObject({
        nextRun: null,
        status: "active",
      })
      expect(
        AutomationService.listFireHistory(automation.id).map((entry) => ({ state: entry.state, origin: entry.origin })),
      ).toEqual([{ state: "succeeded", origin: "scheduled" }])
      const manual = await AutomationService.runNow(automation.id)
      expect(manual.map((entry) => entry.outcome)).toEqual(["succeeded"])
      expect(AutomationService.list().find((entry) => entry.id === automation.id)).toMatchObject({
        nextRun: null,
        status: "active",
      })
    },
  })
}, 30_000)

test("paused manual API execution settles while preserving the paused definition", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const automation = await AutomationService.create({
        name: "paused manual",
        target: { scope: "project", projectIds: [Instance.project.id] },
        recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY",
        prompt: "manual command",
      })
      await AutomationService.update({ id: automation.id, expectedRevisionId: AutomationService.list().find((row) => row.id === automation.id)!.revisionId, status: "paused" })
      using _wake = completedWake()
      expect((await AutomationService.runNow(automation.id)).map((entry) => entry.outcome)).toEqual(["succeeded"])
      expect(AutomationService.list().find((entry) => entry.id === automation.id)).toMatchObject({ status: "paused" })
      expect(
        AutomationService.listFireHistory(automation.id)
          .filter((entry) => entry.origin === "manual_api")
          .map((entry) => entry.state),
      ).toEqual(["succeeded"])
    },
  })
}, 30_000)

test("an active revision needs a future occurrence at edit time even after an earlier manual run", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      let now = Date.now()
      using _clock = spyOn(Date, "now").mockImplementation(() => now)
      const automation = await AutomationService.create({
        name: "new finite revision",
        target: { scope: "project", projectIds: [Instance.project.id] },
        recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY",
        prompt: "project current definition",
      })
      using _wake = completedWake()
      expect((await AutomationService.runNow(automation.id)).map((entry) => entry.outcome)).toEqual(["succeeded"])
      const pastOccurrence = now + 2_000
      now += 5_000
      await expect(AutomationService.update({
        id: automation.id, expectedRevisionId: automation.revisionId,
        recurrence: `DTSTART:${stamp(pastOccurrence)}\nRRULE:FREQ=DAILY;COUNT=1`,
      })).rejects.toBeInstanceOf(InvalidAutomationRecurrenceError)
      expect(AutomationService.list().find(entry => entry.id === automation.id)).toMatchObject({
        revisionId: automation.revisionId, nextRun: Date.UTC(2099, 0, 1), status: "active",
      })
    },
  })
}, 30_000)

test.each(["active", "paused"] as const)(
  "a %s manual retry keeps its exact Fire and restores its prior timer eligibility",
  async (status) => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const automation = await AutomationService.create({
          name: "manual retry",
          target: { scope: "project", projectIds: [Instance.project.id] },
          recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY",
          prompt: "retry exact occurrence",
        })
        if (status === "paused") await AutomationService.update({ id: automation.id, expectedRevisionId: AutomationService.list().find((row) => row.id === automation.id)!.revisionId, status })
        const prior = Database.use((db) =>
          db
            .select()
            .from(AutomationFireFrontierTable)
            .where(eq(AutomationFireFrontierTable.definition_id, automation.id))
            .get(),
        )
        {
          using _failure = AutomationService.TestHooks.installBeforeRunReservation(() => {
            throw new Error("transient admission")
          })
          await expect(AutomationService.runNow(automation.id)).rejects.toThrow("transient admission")
        }
        const retry = AutomationService.listFireHistory(automation.id).find((entry) => entry.origin === "manual_api")!
        expect(retry).toMatchObject({ state: "retry_wait", attemptCount: 1 })
        expect(AutomationService.list().find((entry) => entry.id === automation.id)).toMatchObject({
          status, pendingState: "retry_wait", nextRun: status === "paused" ? null : retry.retryAt,
        })
        using _wake = completedWake()
        using _clock = spyOn(Date, "now").mockImplementation(() => retry.retryAt!)
        const owner = `retry:${retry.fireId}`
        const claimed = AutomationService.TestHooks.claim(automation.id, owner, retry.retryAt!, false, retry.fireId)!
        await AutomationService.TestHooks.executeClaimedOccurrence({ job: claimed, owner, now: retry.retryAt! })
        const settled = AutomationService.listFireHistory(automation.id).find((entry) => entry.fireId === retry.fireId)!
        expect({
          state: settled.state,
          origin: settled.origin,
          due: settled.scheduledDueAt,
          attempts: settled.attemptCount,
        }).toEqual({ state: "succeeded", origin: "manual_api", due: retry.scheduledDueAt, attempts: 2 })
        const frontiers = Database.use((db) =>
          db
            .select()
            .from(AutomationFireFrontierTable)
            .where(eq(AutomationFireFrontierTable.definition_id, automation.id))
            .all(),
        )
        if (prior) expect(frontiers).toEqual([prior])
        expect(AutomationService.list().find((entry) => entry.id === automation.id)).toMatchObject({
          status, pendingState: null, nextRun: status === "paused" ? null : automation.nextRun,
        })
      },
    })
  },
  30_000,
)

test("the final finite Fire records its fifth pre-reservation failure as terminal", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      let now = Math.floor(Date.now() / 1_000) * 1_000
      using _clock = spyOn(Date, "now").mockImplementation(() => now)
      const due = now + 1_000
      const automation = await AutomationService.create({
        name: "finite failed admission",
        target: { scope: "project", projectIds: [Instance.project.id] },
        recurrence: `DTSTART:${stamp(due)}\nRRULE:FREQ=DAILY;COUNT=1`,
        prompt: "settle admission failure",
      })
      expect(automation.nextRun).toBe(due)
      now = due + 5
      using _failure = AutomationService.TestHooks.installBeforeRunReservation(() => {
        throw new Error("admission unavailable")
      })
      for (let attempt = 1; attempt <= 5; attempt++) {
        const owner = `finite-failure:${attempt}`
        const job = AutomationService.TestHooks.claim(automation.id, owner, now)!
        await expect(AutomationService.TestHooks.executeWithRuntimeSettlement(job, owner, now)).rejects.toThrow(
          "admission unavailable",
        )
        const fire = AutomationService.listFireHistory(automation.id).find((entry) => entry.origin === "scheduled")!
        expect(fire).toMatchObject({ state: attempt === 5 ? "failed" : "retry_wait", attemptCount: attempt })
        now = fire.retryAt ?? now
      }
      expect(AutomationService.list().find((entry) => entry.id === automation.id)).toMatchObject({
        nextRun: null,
        status: "active",
      })
    },
  })
}, 30_000)

test("the Automation poll fills a free slot from the next page while the first Fire is still running", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      let finalDue = 0
      for (let index = 0; index < 65; index++) {
        const automation = await AutomationService.create({
          name: `page ${index}`,
          target: { scope: "project", projectIds: [Instance.project.id] },
          recurrence: `DTSTART:${stamp(Date.now() + 60_000)}\nRRULE:FREQ=DAILY;COUNT=1`,
          prompt: "fill available slot",
        })
        expect(automation.nextRun).toBeGreaterThan(Date.now())
        finalDue = Math.max(finalDue, automation.nextRun!)
      }
      using _clock = spyOn(Date, "now").mockImplementation(() => finalDue + 5)
      const blocked = Promise.withResolvers<{ ok: true }>()
      const reachedNextPage = Promise.withResolvers<number>()
      let admitted = 0
      using _capacity = AutomationService.TestHooks.installExecutionCapacity(2)
      using _wake = AutomationService.TestHooks.installWakeExecutor(async (input) => {
        admitted++
        if (admitted === 65) reachedNextPage.resolve(admitted)
        return {
          sessionID: input.sessionID!,
          messageID: input.messageID!,
          activation: Promise.resolve({ owner: new AbortController().signal }),
          completion: admitted === 1 ? blocked.promise : Promise.resolve({ ok: true as const }),
        }
      })
      const polling = AutomationService.TestHooks.runDueWithSignal(new AbortController().signal)
      try {
        expect(
          await Promise.race([
            reachedNextPage.promise,
            Bun.sleep(20_000).then(() => {
              throw new Error(`Only ${admitted} Fires reached execution`)
            }),
          ]),
        ).toBe(65)
        const first = AutomationService.list().find((entry) => entry.pendingState === "running")
        expect(first).toMatchObject({ pendingState: "running", lastRun: finalDue + 5, nextRun: null })
      } finally {
        blocked.resolve({ ok: true })
        await polling
      }
      expect(AutomationService.list().map(({ nextRun, pendingState }) => ({ nextRun, pendingState })))
        .toEqual(Array(65).fill({ nextRun: null, pendingState: null }))
    },
  })
}, 60_000)

test("the active poll admits a newly due Fire into its idle slot", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      let now = Math.floor(Date.now() / 1_000) * 1_000
      using _clock = spyOn(Date, "now").mockImplementation(() => now)
      const due = now + 1_000
      const first = await AutomationService.create({
        name: "slow first",
        target: { scope: "project", projectIds: [Instance.project.id] },
        recurrence: `DTSTART:${stamp(due)}\nRRULE:FREQ=DAILY;COUNT=1`,
        prompt: "remain running",
      })
      expect(first.nextRun).toBe(due)
      now = due + 5
      const blocked = Promise.withResolvers<{ ok: true }>()
      const firstAdmitted = Promise.withResolvers<void>()
      const newlyAdmitted = Promise.withResolvers<void>()
      let admissions = 0
      using _capacity = AutomationService.TestHooks.installExecutionCapacity(2)
      using _wake = AutomationService.TestHooks.installWakeExecutor(async (input) => {
        admissions++
        if (admissions === 1) firstAdmitted.resolve()
        else newlyAdmitted.resolve()
        return {
          sessionID: input.sessionID!,
          messageID: input.messageID!,
          activation: Promise.resolve({ owner: new AbortController().signal }),
          completion: admissions === 1 ? blocked.promise : Promise.resolve({ ok: true as const }),
        }
      })
      const polling = AutomationService.TestHooks.runDueWithSignal(new AbortController().signal)
      try {
        await firstAdmitted.promise
        const laterDue = due + 1_000
        const later = await AutomationService.create({
          name: "new future input",
          target: { scope: "project", projectIds: [Instance.project.id] },
          recurrence: `DTSTART:${stamp(laterDue)}\nRRULE:FREQ=DAILY;COUNT=1`,
          prompt: "use idle slot",
        })
        expect(later.nextRun).toBe(laterDue)
        now = laterDue + 5
        await AutomationService.TestHooks.runDueWithSignal(new AbortController().signal)
        await Promise.race([
          newlyAdmitted.promise,
          Bun.sleep(3_000).then(() => {
            throw new Error("New due Fire lost its idle slot")
          }),
        ])
        expect(admissions).toBe(2)
      } finally {
        blocked.resolve({ ok: true })
        await polling
      }
    },
  })
}, 30_000)

test("exact-Fire admission errors release a handed-off physical permit for the next command", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const automation = await AutomationService.create({
        name: "release admission error",
        target: { scope: "project", projectIds: [Instance.project.id] },
        recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY",
        prompt: "retain capacity",
      })
      const job = Database.use((db) =>
        projectAutomationInTransaction(db, latestAutomationDefinitionInTransaction(db, automation.id)!),
      )
      using _capacity = AutomationService.TestHooks.installExecutionCapacity(1)
      const release = await AutomationService.TestHooks.acquireExecutionPermit()
      await expect(
        AutomationService.TestHooks.executeWithRuntimeSettlement(
          job,
          "invalid-admission",
          Date.now(),
          undefined,
          undefined,
          release,
        ),
      ).rejects.toThrow("execution requires its exact claimed Fire")
      using _wake = completedWake()
      const outcome = await Promise.race([
        AutomationService.runNow(automation.id),
        Bun.sleep(3_000).then(() => {
          throw new Error("Admission leaked its physical permit")
        }),
      ])
      expect(outcome.map((entry) => entry.outcome)).toEqual(["succeeded"])
    },
  })
}, 30_000)

test("listRuns keeps the successful receipt when its Work conversation is permanently deleted", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await createRightSidebarConversationSession("work", { title: "Harbor Target" })
      const automation = await AutomationService.create({
        name: "Harbor daily",
        target: { scope: "session", sessionId: session.id },
        recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY",
        prompt: "Reply with Harbor",
      })
      using _wake = completedWake()
      const liveRuns = await AutomationService.runNow(automation.id, "live-run")
      expect(liveRuns).toHaveLength(1)
      expect(liveRuns[0]?.session).toMatchObject({ id: session.id, title: "Harbor Target" })

      await Session.setArchived({ sessionID: session.id, time: Date.now() })
      await EngineService.deleteSession(session.id, { projectID: session.projectID })

      const afterDeleteView = AutomationService.list().find((row) => row.id === automation.id)
      expect(afterDeleteView).toMatchObject({
        target: { scope: "session", sessionId: session.id }, targetSession: null, nextRun: null,
      })

      const deletedRuns = AutomationService.listRuns(automation.id)
      expect(deletedRuns).toMatchObject([{ id: liveRuns[0]!.id, outcome: "succeeded", session: null }])
    },
  })
}, 30_000)
