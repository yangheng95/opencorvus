import { findTask } from "@/engine/store"
import { setEngineTaskArchived } from "@/engine/task"
import { afterEach, expect, spyOn, test } from "bun:test"
import { Hono } from "hono"
import { GlobalRoutes } from "@/server/routes/global"
import { acquireControlLease, releaseControlLease } from "@/engine/control-lease"
import { Config } from "@/config/config"
import { reconcileGoalInBatch } from "@/continuous-goal/controller"
import { createContinuousGoal, goalContinuationIdentity, readGoalExecutionState, resolveGoalOwner } from "@/continuous-goal/store"
import { createOperatorSteerCoordinationRequest, listPendingAgentCoordinationRequests, findAgentCoordinationRequest } from "@/engine/agent-coordination"
import { createDispatchLineageOrigin } from "@/engine/dispatch-lineage"
import { assertTaskDispatchesSettledInTransaction, findDispatchSettlementByDispatchID } from "@/engine/dispatch-settlement"
import { EngineTaskRootIngressTable } from "@/engine/engine.sql"
import { assertStartedTaskProjectRecoverySucceeded, recoverStartedTaskExecutions } from "@/engine/host-recovery"
import { Event } from "@/engine/model"
import { Ownership } from "@/engine/ownership"
import { EngineProtocol } from "@/engine/protocol"
import { listRecoverableTaskIDs, requireTask } from "@/engine/store"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { TestHooks, TASK_INFRASTRUCTURE_INGRESS_BUDGET, persistTaskRootMessageIngressInTransaction } from "@/engine/task-root-ingress-delivery"
import { serverErrorResponse } from "@/server/error-handler"
import { listTaskStopWavesInTransaction, latestTaskIngressFrontierInTransaction } from "@/engine/task-stop-fence"
import { selectedWorkflowBinding } from "@/engine/workflow-binding"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { Identifier } from "@/id/id"
import { missionStatusRecord } from "@/mission/projection"
import { requireMissionSession } from "@/mission/session"
import { ProjectGC } from "@/project/gc"
import { Instance } from "@/project/instance"
import { Scheduler } from "@/scheduler"
import { Provider } from "@/provider/provider"
import { ProtocolStore } from "@/protocol/store"
import { AutomationService } from "@/scheduler/automation-service"
import {
  automationFrontierEntriesForDefinitionsInTransaction,
  latestAutomationDefinitionInTransaction,
  projectAutomationFrontierInTransaction,
  projectAutomationInTransaction,
} from "@/scheduler/automation-projection"
import { recoverScheduledToolPart } from "@/scheduler/tool-recovery"
import { Session } from "@/session"
import { SessionPrompt } from "@/session/prompt"
import { SessionPromptState } from "@/session/prompt/state"
import { Database, eq, sql } from "@/storage/db"
import { EngineService } from "@/task-api"
import { executeScheduleToolInput, ScheduleToolParameters } from "@/tool/schedule"
import { missionOwner } from "./fixture/continuous-goal-owner"
import { configurePermissionProject, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"
import { commitAcceptedDispatchDescriptor, recordTestDispatchLineage } from "./fixture/dispatch-lineage"
import { persistEstablishedTask, settleEstablishedTaskIdle } from "./fixture/engine-task"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { persistedScheduleRequest, waitForToolFire } from "./fixture/schedule-request"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

const recurrence = "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY"

function scheduled(name: string) {
  return AutomationService.create({
    name, prompt: name, recurrence, target: { scope: "project", projectIds: [Instance.project.id] },
  })
}

async function submit(sessionID: string, automationId: string, signal?: AbortSignal) {
  const { input, part } = await persistedScheduleRequest(sessionID, { action: "run", automationId })
  const receipt = await executeScheduleToolInput(input, {
    sessionID, projectID: Instance.project.id, signal,
    occurrence: { sessionID, messageID: part.messageID, toolPartID: part.id, toolCallID: part.callID, toolName: "schedule" },
  })
  return { part, fire: JSON.parse(receipt.output) }
}

test("a held single permit accepts nested schedule(run) and advances both Fires", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const first = await scheduled("A")
    const second = await scheduled("B")
    using capacity = AutomationService.TestHooks.installExecutionCapacity(1)
    const order: string[] = []
    let accepted
    using wake = AutomationService.TestHooks.installWakeExecutor(async (input) => {
      order.push(input.prompt)
      if (order.length === 1) accepted = (await submit(input.sessionID!, second.id, input.signal)).fire
      return {
        sessionID: input.sessionID!, messageID: input.messageID!,
        activation: Promise.resolve({ owner: new AbortController().signal }),
        completion: Promise.resolve({ ok: true as const }),
      }
    })
    const runs = await AutomationService.runNow(first.id)
    const completed = await waitForToolFire(second.id, 1)
    expect(accepted).toMatchObject({ state: "scheduled", attemptCount: 0, fireId: completed.fireId })
    expect(completed).toMatchObject({ state: "succeeded", attemptCount: 1 })
    expect([runs[0]!.outcome, order]).toEqual(["succeeded", ["A", "B"]])
  } })
})

test("Tool recovery observes retry_at until frontier admission of the same manual Fire", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const caller = await Session.create({ kind: "root" })
    const job = await scheduled("retry")
    let now = Date.now()
    using clock = AutomationService.TestHooks.installClaimClock(() => now)
    using wake = AutomationService.TestHooks.installWakeExecutor(async () => { throw new Error("target unavailable") })
    const { part } = await submit(caller.id, job.id)
    const first = await waitForToolFire(job.id, 1)
    now = first.retryAt! - 1
    expect(JSON.parse((await recoverScheduledToolPart(part))!.output)).toEqual(first)
    now++
    await recoverScheduledToolPart(part)
    expect(await waitForToolFire(job.id, 2)).toMatchObject({ fireId: first.fireId, attemptCount: 2, state: "retry_wait" })
  } })
})

test("overdue scheduled Fire exhausts its own five attempts behind a newer successful manual Fire", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    let now = Date.UTC(2030, 0, 1)
    using clock = spyOn(Date, "now").mockImplementation(() => now)
    const job = await AutomationService.create({
      name: "overtaken", prompt: "deliver", target: { scope: "project", projectIds: [Instance.project.id] },
      recurrence: "DTSTART:20300101T000001Z\nRRULE:FREQ=DAILY;COUNT=1",
    })
    now += 2000
    using wake = AutomationService.TestHooks.installWakeExecutor(async (input) => ({
      sessionID: input.sessionID!, messageID: input.messageID!,
      activation: Promise.resolve({ owner: new AbortController().signal }), completion: Promise.resolve({ ok: true as const }),
    }))
    expect((await AutomationService.runNow(job.id))[0]!.outcome).toBe("succeeded")
    using failure = AutomationService.TestHooks.installBeforeRunReservation(() => { throw new Error("reservation fault") })
    for (let attempt = 1; attempt <= 5; attempt++) {
      const owner = "scheduled-" + attempt
      const claimed = AutomationService.TestHooks.claim(job.id, owner, now)!
      expect(claimed.failure_count).toBe(attempt - 1)
      await expect(AutomationService.TestHooks.executeWithRuntimeSettlement(claimed, owner, now)).rejects.toThrow("reservation fault")
      const fire = AutomationService.listFireHistory(job.id).find((item) => item.origin === "scheduled")!
      expect(fire).toMatchObject({ state: attempt === 5 ? "failed" : "retry_wait", attemptCount: attempt })
      const counts = Database.readSnapshot((db) => {
        const row = latestAutomationDefinitionInTransaction(db, job.id)!
        return [projectAutomationInTransaction(db, row), projectAutomationFrontierInTransaction(db, row),
          automationFrontierEntriesForDefinitionsInTransaction(db, [row])[0]!.row].map((view) => view.failure_count)
      })
      expect(counts).toEqual(Array(3).fill(attempt === 5 ? 0 : attempt))
      now = fire.retryAt ?? now
    }
  } })
})

test("global worktree yields an executionMode validation issue at Tool and service boundaries", async () => {
  const fields = { name: "global", prompt: "run", recurrence, executionMode: "worktree" as const }
  const issue = { path: ["executionMode"], code: "custom", message: "Global automation requires local execution mode" }
  const parsed = ScheduleToolParameters.safeParse({ ...fields, action: "create", scope: "global" })
  expect(parsed.error?.issues).toMatchObject([issue])
  const app = new Hono().route("/global", GlobalRoutes())
  const response = await app.request("/global/automations", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...fields, target: { scope: "global" } }),
  })
  expect(response.status).toBe(400)
  await expect(AutomationService.create({ ...fields, target: { scope: "global" } })).rejects.toMatchObject({ issues: [issue] })
})

test("Mission status reads linked Task facts in a write-protected database snapshot", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const mission = await missionOwner()
    const { taskID } = await establishedTask(mission)
    settleEstablishedTaskIdle(taskID)
    const session = await requireMissionSession(mission.session.id)
    const changes = () => Database.use(db => db.get<{ count: number }>(sql`SELECT total_changes() AS count`)!.count)
    const before = changes()
    Database.use(db => db.run(sql`PRAGMA query_only = ON`))
    try {
      expect(missionStatusRecord(session)).toMatchObject({ tasks: [{ taskID, status: "inactive" }] })
      expect(changes()).toBe(before)
    } finally {
      Database.use(db => db.run(sql`PRAGMA query_only = OFF`))
    }
  } })
})

test("an idle release keeps the replacement marker for the next Task occurrence", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const target = { projectID: Instance.project.id, primaryWorktreeDir: project.path, taskID: Identifier.ascending("task") }
    const input = { ...target, sessionID: Identifier.ascending("session"), worktreeDir: project.path }
    await Ownership.Worktree.record({ ...input, now: 1 })
    await Ownership.Worktree.record({ ...input, sessionID: Identifier.ascending("session"), now: 2 })
    const release = Ownership.Worktree.captureTaskRelease(target)
    await Ownership.Worktree.record({ ...input, now: 3 })
    await release()
    expect((await Ownership.Worktree.snapshot(project.path)).entries).toMatchObject([{ marker: { createdAt: 3 } }])
    expect(await EngineService.reconcilePendingTaskCancellations()).toEqual({
      attempted: 0, ownedElsewhere: 0, settled: 0, failures: [],
    })
  } })
})

async function establishedTask(mission?: Awaited<ReturnType<typeof missionOwner>>) {
  const projectDirectory = Instance.directory
  const config = Config.Info.parse({ prompt_profile: { active: "base" }, mcp: {} })
  const scheduler = await PromptProfileResolver.resolveSchedulerCapability({ projectDirectory, config })
  const { packageRevision, virtualWorkflows } = scheduler
  const worker = await PromptProfileResolver.resolveWorkerCapability({
    projectDirectory, config, packageRevision, agentID: "base-developer",
  })
  const taskID = Identifier.ascending("task")
  const now = Date.now()
  const root = Session.prepareRootNext({
    kind: "root", directory: projectDirectory, title: "Recovery",
    metadata: { configOverlay: { prompt_profile: { active: packageRevision.id } } },
  })
  const projectID = Instance.project.id
  persistEstablishedTask({
    taskID, rootSession: root, projectID, packageRevision, now,
    title: "Dispatch recovery", request: "Recover an interrupted worker", priority: "normal",
    productPillar: "code", source: mission ? "mission" : "test",
    metadata: mission
      ? { actor: "mission", mission: { id: mission.missionID, session_id: mission.session.id } }
      : { actor: "user" },
    executionCapsuleBinding: await prepareTaskProcessBinding({
      mode: "native", taskID, projectID, rootDirectory: projectDirectory,
      packageRevisionSHA256: packageRevision.packageDigest, timeCreated: now,
    }),
  })
  const workflowBinding = selectedWorkflowBinding({ projection: { packageRevision, virtualWorkflows }, workflowID: null })
  async function dispatch(accept: boolean) {
    const child = await Session.create({ kind: worker.identity.sessionKind, parentID: root.id, title: "Worker" })
    const dispatchID = Identifier.ascending("artifact")
    const lineage = recordTestDispatchLineage({
      origin: createDispatchLineageOrigin({
        taskID, dispatchID, orchestratorSessionID: root.id, orchestratorMessageID: Identifier.ascending("message"),
        toolPartID: Identifier.ascending("part"), toolCallID: Identifier.ascending("call"),
        targetAgentID: worker.identity.agentID, projectedWorkerIdentity: worker.identity,
        workScope: { kind: "task" }, workflowBinding, workflowNodeID: null, adapterInput: {},
      }),
      childSessionID: child.id,
    })
    if (accept) await commitAcceptedDispatchDescriptor({ taskID, childSessionID: child.id, dispatchID, worker, scheduler, workflowBinding })
    return { dispatchID, child, lineage }
  }
  return { taskID, root, dispatch }
}

function stop(taskID: string, now = Date.now()) {
  Database.immediateTransaction((db) => {
    const frontier = latestTaskIngressFrontierInTransaction(db, taskID)
    const wave = {
      taskID, stopped_through_epoch: frontier.epoch, stopped_through_sequence: frontier.sequence,
      reason: "Operator stop", summary: "Operator stop",
    }
    const meta = { source: "task.cancel", correlationID: Identifier.ascending("call"), emittedAt: now }
    const request = EngineProtocol.emitInTransaction(Event.TaskStopRequested, { ...wave, actor: "user", surface: "api" }, meta)
    EngineProtocol.emitInTransaction(Event.TaskStopSettled, wave, { ...meta, causationID: request.id })
  })
}

async function operatorMessage(taskID: string) {
  const task = requireTask(taskID)
  const now = Date.now()
  const message = await Session.updateMessage({
    id: Identifier.ascending("message"), sessionID: task.session_id!, role: "user", author: "user", agent: "primary",
    model: { providerID: "test", modelID: "test" }, time: { created: now },
    extra: { task_root_message: { protocol: "task-root-message", taskID, kind: "operator", source: "test" } },
  })
  Database.immediateTransaction(db => persistTaskRootMessageIngressInTransaction(db, {
    task, kind: "operator", messageID: message.id, now,
  }))
}

test("cold discovery recovers the exact settled delivery after reopening an otherwise idle Task", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { taskID, dispatch } = await establishedTask()
    const { dispatchID } = await dispatch(true)
    settleEstablishedTaskIdle(taskID)
    using runner = TestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
    {
      using cut = TestHooks.replaceBeforeDispatchSettlementDelivery(() => { throw new Error("interrupted before handoff") })
      expect(await TestHooks.reconcileAbandonedDispatches(taskID)).toMatchObject({ retryRequired: true })
    }
    const failure = findDispatchSettlementByDispatchID({ taskID, dispatchID })!.payload.outcome
    if (failure.kind !== "infrastructure_failure") throw new Error("Expected abandoned worker failure")
    await Database.awaitEffectIdle(30_000)
    Database.close()
    expect(listRecoverableTaskIDs({ projectID: Instance.project.id })).toContain(taskID)
    expect(await TestHooks.reconcileAbandonedDispatches(taskID)).toMatchObject({ recovered: 1 })
    const ingress = Database.use(db => db.select().from(EngineTaskRootIngressTable)
      .where(eq(EngineTaskRootIngressTable.source_id, failure.infrastructure_error!.artifact_id)).get())
    expect(ingress).toMatchObject({ task_id: taskID, source: "engine_artifact" })
  } })
})

test("single dispatch interrupted between lineage and descriptor acquires preparation and settles", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { taskID, dispatch } = await establishedTask()
    const { dispatchID, lineage } = await dispatch(false)
    settleEstablishedTaskIdle(taskID)
    using runner = TestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
    expect(TestHooks.currentProjectFrontierSlice().taskIDs).toContain(taskID)
    expect(await TestHooks.reconcileAbandonedDispatches(taskID)).toMatchObject({ recovered: 1 })
    expect(findDispatchSettlementByDispatchID({ taskID, dispatchID })?.payload).toMatchObject({
      dispatch_lineage_id: lineage.artifactID, outcome: { kind: "infrastructure_failure", operation: "prepare-dispatch-admission" },
    })
    settleEstablishedTaskIdle(taskID)
    expect(requireTask(taskID).activity_status).toBe("inactive")
  } })
})

test("same-clock coordination and dispatch checkpoints respect the exact stopped ingress prefix", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    using runner = TestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
    const { taskID, dispatch } = await establishedTask()
    const { child } = await dispatch(true)
    const now = Date.now()
    const steer = () => createOperatorSteerCoordinationRequest({
      taskID, sessionID: child.id, sessionKind: child.kind, operatorMessage: "Review changes",
      operatorSteerID: Identifier.ascending("artifact"), now,
    })
    const first = await steer()
    stop(taskID, now)
    expect(Database.use(db => {
      assertTaskDispatchesSettledInTransaction(db, taskID)
      return findAgentCoordinationRequest({ taskID, requestID: first.artifactID })!.payload.status
    })).toBe("superseded")
    const next = await steer()
    expect(listPendingAgentCoordinationRequests(taskID).map(row => row.artifactID)).toEqual([next.artifactID])
  } })
})

test("the final suppressed worker settles the Mission child and a fresh operator request restores its budget", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const mission = await missionOwner()
    const { taskID, dispatch } = await establishedTask(mission)
    using runner = TestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
    for (let attempt = 0; attempt < TASK_INFRASTRUCTURE_INGRESS_BUDGET; attempt++) {
      await dispatch(false)
      expect(await TestHooks.reconcileAbandonedDispatches(taskID)).toMatchObject({ recovered: 1 })
      settleEstablishedTaskIdle(taskID)
    }
    const { dispatchID } = await dispatch(false)
    await TestHooks.reconcileAbandonedDispatches(taskID)
    const event = ProtocolStore.latestTaskEvent(taskID, "task.settled")!
    expect(event.payload).toMatchObject({ dispositionID: Identifier.deterministic("artifact", `dispatch-delivery-disposition-v1\0${taskID}\0${dispatchID}`) })
    expect(Database.use(db => db.get<{ kind: string }>(sql`SELECT json_extract(payload, '$.message_kind') AS kind
      FROM protocol_event WHERE type='scheduler.message' AND json_extract(payload, '$.source_settlement_event_id')=${event.id}`)))
      .toEqual({ kind: "notification" })
    stop(taskID)
    await operatorMessage(taskID)
    await dispatch(false)
    expect(await TestHooks.reconcileAbandonedDispatches(taskID)).toMatchObject({ recovered: 1 })
  } })
})

for (const shutdown of ["dispose", "rollback"] as const) {
  test(`a second project can finish registering existing maintenance during scheduler ${shutdown}`, async () => {
    await using first = await memoryProject()
    await using second = await memoryProject()
    await Instance.provide({ directory: first.path, fn: () => ProjectGC.init() })
    const opened = Promise.withResolvers<void>()
    const settled = Promise.withResolvers<string>()
    const id = "test.project-maintenance-overlap"
    Scheduler.register({
      id, interval: 60_000, runAtStart: true,
      async run(_, lifecycle) {
        try {
          const directory = await Instance.provide({
            directory: second.path,
            init: async () => {
              opened.resolve()
              await new Promise<void>(resolve => lifecycle.addEventListener("abort", () => resolve(), { once: true }))
              ProjectGC.init()
            },
            fn: () => Instance.directory,
          })
          settled.resolve(directory)
        } catch (error) {
          opened.reject(error)
          settled.reject(error)
        }
      },
    })
    await opened.promise
    {
      using gate = shutdown === "rollback" ? Scheduler.acquireGlobalSettlementGate() : undefined
      const draining = shutdown === "rollback" ? Scheduler.disposeGlobal() : Instance.disposeAll()
      const [directory] = await Promise.all([settled.promise, draining])
      expect(directory).toBe(second.path)
      if (gate) {
        expect(() => Scheduler.register({
          id: "test.new-maintenance", interval: 60_000, runAtStart: false, run: async () => {},
        })).toThrow('Cannot register scheduled task "test.new-maintenance" while the scheduler is settling')
      }
    }
    const next = Promise.withResolvers<string>()
    Scheduler.register({
      id: "test.new-maintenance", interval: 60_000, runAtStart: true,
      run: async () => next.resolve(await Instance.provide({ directory: second.path, fn: () => Instance.directory })),
    })
    expect(await next.promise).toBe(second.path)
  }, 30_000)
}

test("a slow project's admission deadline leaves an activated streamed goal reply with its own owner", async () => {
  await using project = await memoryProject()
  await using slow = await memoryProject()
  const provider = startControlledStreamingProvider({ autoRelease: false })
  const model = { providerID: "goal-batch", modelID: "review" }
  const batch = new AbortController()
  const lifecycle = new AbortController()
  try {
    await configurePermissionProject(project.path, model, provider.apiURL)
    await configurePermissionProject(slow.path, { ...model, modelID: "slow" }, provider.apiURL)
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id } = await Session.create({ kind: "assistant", title: "Streamed goal" })
      const owner = resolveGoalOwner({ kind: "chat", id })
      createContinuousGoal(owner, { requestID: "begin", objective: "Review the result", turnBudget: 1 }, "user")
      try {
        expect(await reconcileGoalInBatch(owner, batch.signal, lifecycle.signal)).toBe("accepted")
        const deadline = AbortSignal.timeout(30_000)
        while (!provider.promptRequests().length) {
          deadline.throwIfAborted()
          await Bun.sleep(20)
        }
        await Instance.provide({ directory: slow.path, fn: async () => {
          const other = await Session.create({ kind: "assistant" })
          const pending = resolveGoalOwner({ kind: "chat", id: other.id })
          createContinuousGoal(pending, { requestID: "slow", objective: "Review in parallel", turnBudget: 1 }, "user")
          const timeout = new Error("batch admission expired")
          const lookup = Provider.getModel
          using delayed = spyOn(Provider, "getModel").mockImplementation(async (...args) => {
            const selected = await lookup(...args)
            if (selected.id === "slow") batch.abort(timeout)
            return selected
          })
          await expect(reconcileGoalInBatch(pending, batch.signal, lifecycle.signal)).rejects.toBe(timeout)
        } })
        for (const request of provider.requests) request.release()
        const { messageID } = goalContinuationIdentity(readGoalExecutionState(owner)!.previous!)
        const reply = await SessionPrompt.loop({ sessionID: id, reply_to_message_id: messageID })
        expect(reply.info).toMatchObject({ finish: "stop", parentID: messageID, acceptedInputMessageIDs: [messageID] })
      } finally {
        await SessionPromptState.release(id, project.path)
      }
    } })
  } finally {
    for (const request of provider.requests) request.release()
    await provider.server.stop(true)
  }
})

test("startup reports peer-owned and then settled cancellation of one exact stop", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { taskID } = await establishedTask()
    const stop = Database.immediateTransaction(() => EngineProtocol.emitInTransaction(Event.TaskStopRequested, {
      taskID, stopped_through_epoch: 1, stopped_through_sequence: 1,
      actor: "user", surface: "api", reason: "interrupt", summary: "Stop requested: interrupt",
    }, { source: "task.cancel", correlationID: "peer-stop" }))
    const archivedAt = Date.now()
    Database.immediateTransaction(db => setEngineTaskArchived(db, {
      taskID, timeArchived: archivedAt, timeUpdated: archivedAt,
    }))
    const target = { target: "lifecycle" as const, targetID: stop.id, ownerOccurrenceID: "other-runtime" }
    const { lease } = acquireControlLease({ ...target, now: Date.now(), leaseMilliseconds: 60_000 })
    expect(await EngineService.reconcilePendingTaskCancellations()).toEqual({
      attempted: 1, ownedElsewhere: 1, settled: 0, failures: [],
    })
    releaseControlLease({ ...target, leaseID: lease.id, now: Date.now() })
    expect(await EngineService.reconcilePendingTaskCancellations()).toEqual({
      attempted: 1, ownedElsewhere: 0, settled: 1, failures: [],
    })
    expect(ProtocolStore.latestTaskEvent(taskID, "task.stop.settled")?.causationID).toBe(stop.id)
    expect(findTask(taskID)?.time_archived).toBe(archivedAt)
  } })
})

test("host recovery reports an owner release fault with its original stop and Task identities", async () => {
  await using project = await memoryProject()
  const { taskID, stopID } = await Instance.provide({ directory: project.path, fn: async () => {
    const { taskID, root } = await establishedTask()
    const marker = await Ownership.Worktree.record({
      primaryWorktreeDir: Instance.project.worktree, taskID, sessionID: root.id, worktreeDir: project.path,
    })
    await Bun.write(marker, "{}")
    const request = Database.immediateTransaction(() => EngineProtocol.emitInTransaction(Event.TaskStopRequested, {
      taskID, stopped_through_epoch: 1, stopped_through_sequence: 1, actor: "user", surface: "api",
      reason: "release failed", summary: "Stop requested: release failed",
    }, { source: "task.cancel", correlationID: "unreadable-owner" }))
    return { taskID, stopID: request.id }
  } })
  const result = await recoverStartedTaskExecutions({ scopeProjectWorktree: project.path })
  expect(result.failures).toMatchObject([{
    error: expect.stringContaining(`Task ${taskID} stop ${stopID}: Invalid owner`),
  }])
  expect(() => assertStartedTaskProjectRecoverySucceeded(result)).toThrow(AggregateError)
})

test("a second stop owns the follow-up ingress while the settled first stop drains worktrees", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { taskID } = await establishedTask()
    const held = Promise.withResolvers<void>()
    const draining = Promise.withResolvers<void>()
    const capture = Ownership.Worktree.captureTaskRelease
    using release = spyOn(Ownership.Worktree, "captureTaskRelease").mockImplementationOnce(input => {
      const finish = capture(input)
      return async () => {
        draining.resolve()
        await held.promise
        await finish()
      }
    })
    const cancel = (requestID: string) => EngineService.cancelTask(taskID, {
      origin: { actor: "user", source: "task.cancel", surface: "api", requestID, reason: requestID },
    })
    const a = cancel("stop-a")
    try {
      await Promise.race([draining.promise, a])
      await operatorMessage(taskID)
      expect(await cancel("stop-b")).toBe(true)
      const waves = Database.use(db => listTaskStopWavesInTransaction(db, taskID))
      expect(waves.map(wave => [wave.stoppedThroughSequence, ProtocolStore.requireEvent(wave.settledEventID!).causationID]))
        .toEqual([[1, waves[0]!.requestEventID], [2, waves[1]!.requestEventID]])
      expect(new Set(waves.map(wave => wave.requestEventID)).size).toBe(2)
    } finally {
      held.resolve()
      await a
    }
  } })
}, 60_000)

test("create and partial update report matching field issues and named recurrence errors", async () => {
  const app = new Hono().onError(serverErrorResponse).route("/global", GlobalRoutes())
  const valid = { name: "daily", prompt: "run", recurrence, target: { scope: "global" as const } }
  const job = await AutomationService.create(valid)
  for (const method of ["POST", "PATCH"]) {
    const send = (fields: object) => app.request("/global/automations" + (method === "PATCH" ? "/" + job.id : ""), {
      method, headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...(method === "PATCH" ? { expectedRevisionId: job.revisionId } : valid), ...fields }),
    })
    for (const [fields, path] of [
      [{ name: " " }, ["name"]], [{ prompt: "   " }, ["prompt"]],
      [{ target: { scope: "project", projectIds: ["a", "a"] } }, ["target", "projectIds"]],
      [{ reasoningEffort: "high" }, ["reasoningEffort"]],
      [{ model: { providerID: "a", modelID: " " } }, ["model", "modelID"]],
    ] as const) {
      const response = await send(fields)
      expect([response.status, await response.json()]).toMatchObject([400, { success: false, error: [{ path }] }])
    }
    const invalid = await send({ recurrence: "invalid" })
    expect([invalid.status, await invalid.json()]).toMatchObject([400, {
      name: "InvalidAutomationRecurrenceError", data: { recurrence: "invalid" },
    }])
  }
})

test("startup scans past settled stop pages and bounds physical cleanup of pending tasks", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const history = await establishedTask()
    for (let i = 0; i < 17; ++i) stop(history.taskID)
    const requests: { taskID: string; id: string }[] = []
    for (let i = 0; i < 6; ++i) {
      const { taskID } = await establishedTask()
      const request = Database.immediateTransaction(() => EngineProtocol.emitInTransaction(Event.TaskStopRequested, {
        taskID, stopped_through_epoch: 1, stopped_through_sequence: 1,
        actor: "user", surface: "api", reason: "recover", summary: "Recover requested stop",
      }, { source: "task.cancel", correlationID: "pending-" + i }))
      requests.push({ taskID, id: request.id })
    }
    const capture = Ownership.Worktree.captureTaskRelease
    const full = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let active = 0
    let peak = 0
    using holds = spyOn(Ownership.Worktree, "captureTaskRelease").mockImplementation(input => {
      const finish = capture(input)
      return async () => {
        peak = Math.max(peak, ++active)
        if (active === 4) full.resolve()
        try {
          await release.promise
          await finish()
        } finally { active-- }
      }
    })
    const reconciliation = EngineService.reconcilePendingTaskCancellations()
    try {
      await Promise.race([full.promise, reconciliation])
    } finally { release.resolve() }
    expect(await reconciliation).toEqual({ attempted: 6, settled: 6, ownedElsewhere: 0, failures: [] })
    expect(peak).toBe(4)
    expect(requests.map(({ taskID }) => ProtocolStore.latestTaskEvent(taskID, "task.stop.settled")?.causationID))
      .toEqual(requests.map(request => request.id))
  } })
}, 60_000)
