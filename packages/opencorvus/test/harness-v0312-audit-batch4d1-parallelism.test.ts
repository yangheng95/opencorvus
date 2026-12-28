import { afterEach, expect, test } from "bun:test"
import { DispatchOutcome } from "@/agent/dispatch-outcome"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { EngineConfig } from "@/engine/config"
import { ControlLeaseFenceLostError } from "@/engine/control-lease"
import {
  claimDispatchLineage,
  createDispatchLineageOrigin,
  listDispatchLineage,
  releaseDispatchAdmission,
  TaskDispatchCapacityError,
} from "@/engine/dispatch-lineage"
import { findDispatchSettlementByDispatchID, recordDispatchSettlement } from "@/engine/dispatch-settlement"
import { Event } from "@/engine/model"
import { joinProcessLiveness } from "@/engine/process-liveness"
import { EngineProtocol } from "@/engine/protocol"
import { setEngineTaskBudget } from "@/engine/task"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { taskDispatchOwnershipInTransaction } from "@/engine/task-observation"
import { acceptTaskRootIngressInTransaction } from "@/engine/task-root-fact-store"
import { TestHooks as TaskControl } from "@/engine/task-root-ingress-delivery"
import { latestTaskIngressFrontierInTransaction } from "@/engine/task-stop-fence"
import { selectedWorkflowBinding } from "@/engine/workflow-binding"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { Identifier } from "@/id/id"
import { waitForDetachedDispatchPipelinesForTest } from "@/orchestrator/dispatch-agent-tool"
import { createExactOrchestratorTool, OrchestratorToolsTestHooks } from "@/orchestrator/tools"
import { Instance } from "@/project/instance"
import { sendSchedulerMessage } from "@/protocol/scheduler-message"
import { currentRuntimeOccurrenceID } from "@/runtime/process-occurrence"
import { Session } from "@/session"
import { Database } from "@/storage/db"
import { defer } from "@/util/defer"
import { startControlledStreamingProvider, writeControlledProject } from "./fixture/controlled-streaming-provider"
import { materializeTestDispatchCreatorOccurrence } from "./fixture/dispatch-lineage"
import { persistEstablishedTask } from "./fixture/engine-task"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

const model = { providerID: "dispatch-budget", modelID: "local-stream" }
type Provider = ReturnType<typeof startControlledStreamingProvider>

afterEach(resetMemoryDatabase)

async function withProject(limit: number, run: (provider: Provider) => Promise<void>) {
  using _drain = Bus.TestHooks.suppressAutomaticDurableDrain()
  await using project = await memoryProject()
  const provider = startControlledStreamingProvider()
  try {
    await writeControlledProject(project.path, model, provider.apiURL, { assistant: { max_executor_groups: limit } })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const owner = joinProcessLiveness(currentRuntimeOccurrenceID())
        using _owner = defer(() => owner.release())
        using _runner = TaskControl.replaceTaskIngressRunner({ runner: async () => ({}) })
        try {
          await run(provider)
        } finally {
          for (const request of provider.requests) request.release()
          await waitForDetachedDispatchPipelinesForTest()
        }
      },
    })
  } finally {
    provider.server.stop(true)
  }
}

async function taskFixture(maxExecutorGroups?: number) {
  const config = await Config.get()
  const projection = await PromptProfileResolver.resolveSkillProjection({
    projectDirectory: Instance.directory,
    config,
  })
  const worker = projection.projectedAgents.find((agent) => agent.identity.agentID === "base-researcher")
  if (!worker) throw new Error("Expected base researcher")
  const target = worker.identity.agentID
  const taskID = Identifier.ascending("task")
  const projectID = Instance.project.id
  const now = Date.now()
  const root = Session.prepareRootNext({
    kind: "root",
    directory: Instance.directory,
    title: "Parallelism",
    metadata: { configOverlay: { model: config.model, prompt_profile: { active: worker.packageRevision.id } } },
  })
  persistEstablishedTask({
    taskID,
    projectID,
    rootSession: root,
    now,
    title: "Parallelism",
    request: "Research the independent partitions",
    productPillar: "code",
    source: "test",
    priority: "normal",
    metadata: {},
    packageRevision: worker.packageRevision,
    ...(maxExecutorGroups === undefined ? {} : { budget: { maxExecutorGroups } }),
    executionCapsuleBinding: await prepareTaskProcessBinding({
      mode: "native",
      taskID,
      projectID,
      rootDirectory: Instance.directory,
      packageRevisionSHA256: worker.packageRevision.packageDigest,
      timeCreated: now,
    }),
  })
  const orchestrator = await Session.create({ kind: "orchestrator", parentID: root.id, title: "Dispatcher" })
  const workflowBinding = selectedWorkflowBinding({ projection: worker, workflowID: null })
  const project = await EngineConfig.get()
  const initial = (partition: number) => ({
    dispatch: {
      target,
      work_scope: { kind: "task" },
      turn: {
        kind: "initial",
        workflow_subject: { kind: "direct" },
        use_worktree: false,
        input: { question: "What evidence belongs to partition " + partition + "?", reason: "Verify independent work" },
      },
    },
  })

  const occurrence = (count?: number, source?: { dispatchID: string; sessionID: string; occurrenceID: string }) => {
    const toolID = count ? "dispatch_agents" : "dispatch_agent"
    const identity = {
      sessionID: orchestrator.id,
      messageID: Identifier.ascending("message"),
      toolCallID: Identifier.ascending("call"),
      toolPartID: Identifier.ascending("part"),
      visibleToolName: toolID,
    }
    const payload = count
      ? {
          team: Array.from({ length: count }, (_, index) => ({
            name: "member-" + index,
            target,
            responsibility: "Research partition " + index,
            boundary: "Partition " + index,
            expected_result: "Evidence for partition " + index,
            depends_on: [],
          })),
          dispatches: Array.from({ length: count }, (_, index) => initial(index)),
        }
      : source
        ? {
            dispatch: {
              target,
              work_scope: { kind: "task" },
              turn: {
                kind: "continuation",
                authority: { kind: "prior_dispatch", continuation_dispatch_id: source.dispatchID },
                guidance: "Verify the same evidence",
                evidence_locators: [],
              },
            },
          }
        : initial(0)
    const origin = createDispatchLineageOrigin({
      taskID,
      orchestratorSessionID: orchestrator.id,
      orchestratorMessageID: identity.messageID,
      toolPartID: identity.toolPartID,
      toolCallID: identity.toolCallID,
      toolName: toolID,
      ...(count ? { collectionMemberIndex: 0, collectionMemberCount: count } : {}),
      ...(source ? { continuationOfDispatchID: source.dispatchID, workflowOccurrenceID: source.occurrenceID } : {}),
      targetAgentID: target,
      projectedWorkerIdentity: worker.identity,
      workScope: { kind: "task" },
      workflowBinding,
      workflowNodeID: null,
      adapterInput: initial(0).dispatch.turn.input,
    })
    const childSessionID =
      source?.sessionID ?? Identifier.deterministic("session", "dispatch-worker-session\0" + origin.dispatchID)
    const input = { origin, childSessionID }
    materializeTestDispatchCreatorOccurrence(input, { completeAssistant: false, toolInput: payload })
    return {
      dispatchID: origin.dispatchID,
      sessionID: childSessionID,
      occurrenceID: origin.workflowOccurrenceID!,
      claim: () => claimDispatchLineage(input, project),
      async execute(abortSignal?: AbortSignal): Promise<unknown> {
        const tool = createExactOrchestratorTool({
          toolID,
          taskID,
          agentSessionID: orchestrator.id,
          sendSchedulerMessage,
          dispatchAgents: [worker],
        })
        if (!tool.execute) throw new Error("Missing executable dispatch tool")
        const options = {
          toolCallId: identity.toolCallID,
          opencorvus: identity,
          messages: [],
          context: {},
          abortSignal,
        }
        return await tool.execute(payload, options)
      },
    }
  }
  const active = () =>
    Database.use(
      (db) =>
        taskDispatchOwnershipInTransaction(db, {
          taskID,
          executionEpoch: latestTaskIngressFrontierInTransaction(db, taskID).epoch,
          childSessionID: "",
        }).active,
    )
  const outcome = (dispatchID: string) => findDispatchSettlementByDispatchID({ taskID, dispatchID })?.payload.outcome
  return { taskID, projectID, occurrence, active, outcome }
}

async function waitForPrompts(provider: Provider, count: number) {
  const deadline = Date.now() + 15_000
  while (provider.promptRequests().length < count) {
    if (Date.now() > deadline)
      throw new Error("Expected " + count + " worker requests, observed " + provider.promptRequests().length)
    await Bun.sleep(10)
  }
  return provider.promptRequests()
}

for (const limit of [1, 2]) {
  test(
    "dispatch_agents and a concurrent dispatch_agent share " + limit + " detached worker slots",
    async () => {
      await withProject(1, async (provider) => {
        const task = await taskFixture(limit === 1 ? undefined : limit)
        const observed: number[] = []
        using _claims = OrchestratorToolsTestHooks.replaceAfterDispatchLineageClaim(() => {
          const unsettled = listDispatchLineage(task.taskID).filter((row) => !task.outcome(row.dispatchID))
          observed.push(new Set(unsettled.map((row) => row.payload.child_session_id)).size)
        })
        const collection = task.occurrence(3)
        const direct = task.occurrence()
        const receipts = Promise.all([collection.execute(), direct.execute()])
        for (let i = 0; i < 4; i++) {
          const width = Math.min(4, i + limit)
          const requests = await waitForPrompts(provider, width)
          if (i + limit <= 4) expect(task.active()).toBe(limit)
          requests[i]!.release()
        }
        expect(await receipts).toMatchObject([{ metadata: { completed_count: 3 } }, { kind: "accepted" }])
        await waitForDetachedDispatchPipelinesForTest()
        expect(observed).toEqual(limit === 1 ? [1, 1, 1, 1] : [1, 2, 2, 2])
        expect(listDispatchLineage(task.taskID).map((row) => task.outcome(row.dispatchID)?.kind)).toEqual(
          Array(4).fill("terminal_success"),
        )
        expect(task.active()).toBe(0)
      })
    },
    60_000,
  )
}

test("single admission replays a detached owner, cancels waiters, and resumes its Session after settlement", async () => {
  await withProject(2, async (provider) => {
    const task = await taskFixture(1)
    const first = task.occurrence()
    const [accepted, concurrentReplay] = await Promise.all([first.execute(), first.execute()])
    expect(accepted).toMatchObject({ kind: "accepted", session_id: first.sessionID })
    expect(concurrentReplay).toEqual(accepted)
    const requests = await waitForPrompts(provider, 1)
    const descriptor = WorkerTurnDescriptor.findForDispatch({
      sessionID: first.sessionID,
      dispatchID: first.dispatchID,
    })
    expect(descriptor?.payload.dispatchTurn?.current_dispatch_id).toBe(first.dispatchID)
    await Database.awaitEffectIdle(30_000)
    Database.close()
    Database.Client()
    expect(await first.execute()).toEqual(accepted)
    const pending = task.occurrence()
    expect(pending.claim).toThrow(TaskDispatchCapacityError)
    const stop = new AbortController()
    const cancelled = new DOMException("Cancelled while waiting for Task capacity", "AbortError")
    const waiting = pending.execute(stop.signal)
    const collection = task.occurrence(2).execute(stop.signal)
    const joined = Promise.allSettled([waiting, collection])
    await Bun.sleep(150)
    stop.abort(cancelled)
    for (const result of await joined) expect(result).toEqual({ status: "rejected", reason: cancelled })
    expect(task.active()).toBe(1)
    const next = pending.execute()
    requests[0]!.release()
    expect(await next).toMatchObject({ kind: "accepted", session_id: pending.sessionID })
    expect(task.outcome(first.dispatchID)).toMatchObject({ kind: "terminal_success", session_id: first.sessionID })
    const continuation = task.occurrence(undefined, first)
    expect(continuation.claim).toThrow(TaskDispatchCapacityError)
    const successor = continuation.execute()
    const second = await waitForPrompts(provider, 2)
    second[1]!.release()
    expect(await successor).toMatchObject({ kind: "accepted", session_id: first.sessionID })
    const third = await waitForPrompts(provider, 3)
    third[2]!.release()
    await waitForDetachedDispatchPipelinesForTest()
    expect(task.outcome(continuation.dispatchID)).toMatchObject({
      kind: "terminal_success",
      session_id: first.sessionID,
    })
    expect(task.active()).toBe(0)
  })
}, 60_000)

test("cancellation during preparation settles only its fenced claim and immediately admits the next worker", async () => {
  await withProject(1, async () => {
    const task = await taskFixture()
    const first = task.occurrence()
    const controller = new AbortController()
    const reason = new DOMException("Withdrawn before worker acceptance", "AbortError")
    using _abort = OrchestratorToolsTestHooks.replaceAfterDispatchLineageClaim(() => controller.abort(reason))
    await expect(first.execute(controller.signal)).rejects.toBe(reason)
    expect(task.outcome(first.dispatchID)).toMatchObject({
      kind: "infrastructure_failure",
      message: reason.message,
      recovery_authority: { occurrence_status: "occurrence_committed", dispatch_id: first.dispatchID },
    })
    expect(task.active()).toBe(0)
    expect(task.occurrence().claim()).toMatchObject({ createdNow: true })
  })
}, 30_000)

test("a live continuation owns one distinct Session until both dispatches settle", async () => {
  await withProject(1, async () => {
    const task = await taskFixture()
    const initial = task.occurrence()
    const original = initial.claim()
    const continuation = task.occurrence(undefined, initial)
    expect(continuation.claim().lineage.payload).toMatchObject({
      continuation_of_dispatch_id: initial.dispatchID,
      child_session_id: initial.sessionID,
    })
    expect(initial.claim()).toMatchObject({ lineage: original.lineage, createdNow: false })
    const peer = task.occurrence()
    const settle = (dispatchID: string) =>
      recordDispatchSettlement({
        taskID: task.taskID,
        dispatchID,
        outcome: DispatchOutcome.terminal({
          sessionID: initial.sessionID,
          finalMessageID: Identifier.ascending("message"),
        }),
      })
    expect(task.active()).toBe(1)
    settle(initial.dispatchID)
    expect(peer.claim).toThrow(TaskDispatchCapacityError)
    settle(continuation.dispatchID)
    expect(peer.claim()).toMatchObject({ createdNow: true, lineage: { dispatchID: peer.dispatchID } })
  })
}, 30_000)

test("reopened admission recovers abandoned preparation and reuses the slot after an exact failure", async () => {
  await withProject(1, async (provider) => {
    const task = await taskFixture()
    const orphan = task.occurrence()
    const claim = orphan.claim()
    expect(releaseDispatchAdmission(claim.admission!)).toBe(true)
    await Database.awaitEffectIdle(30_000)
    Database.close()
    Database.Client()
    const failed = task.occurrence()
    expect(failed.claim).toThrow(TaskDispatchCapacityError)
    const fault = new Error("Preparation failed after capacity became available")
    {
      using _fault = OrchestratorToolsTestHooks.replaceAfterDispatchLineageClaim(() => {
        throw fault
      })
      await expect(failed.execute()).rejects.toBe(fault)
    }
    expect([orphan, failed].map((item) => task.outcome(item.dispatchID))).toMatchObject(
      [orphan, failed].map((item) => ({
        kind: "infrastructure_failure",
        operation: "prepare-dispatch-admission",
        recovery_authority: { occurrence_status: "occurrence_committed", dispatch_id: item.dispatchID },
      })),
    )
    expect(task.active()).toBe(0)
    const replacement = task.occurrence()
    expect(await replacement.execute()).toMatchObject({ kind: "accepted", session_id: replacement.sessionID })
    const requests = await waitForPrompts(provider, 1)
    requests[0]!.release()
    await waitForDetachedDispatchPipelinesForTest()
    expect(task.outcome(replacement.dispatchID)?.kind).toBe("terminal_success")
  })
}, 60_000)

test("a settled Task stop releases the covered worker and fences its waiting creator across reopen", async () => {
  await withProject(1, async () => {
    const task = await taskFixture()
    const { taskID } = task
    const worker = task.occurrence()
    worker.claim()
    const pending = task.occurrence()
    expect(pending.claim).toThrow(TaskDispatchCapacityError)
    Database.immediateTransaction((db) => {
      const { epoch, sequence } = latestTaskIngressFrontierInTransaction(db, taskID)
      const boundary = {
        taskID,
        stopped_through_epoch: epoch,
        stopped_through_sequence: sequence,
        reason: "Operator stop",
      }
      const source = { source: "task.cancel", correlationID: worker.dispatchID, emittedAt: Date.now() }
      const request = EngineProtocol.emitInTransaction(
        Event.TaskStopRequested,
        {
          ...boundary,
          actor: "user",
          surface: "api",
          summary: "Stop workers",
        },
        source,
      )
      EngineProtocol.emitInTransaction(
        Event.TaskStopSettled,
        { ...boundary, summary: "Workers stopped" },
        { ...source, causationID: request.id },
      )
      acceptTaskRootIngressInTransaction(db, {
        taskID,
        executionEpoch: epoch,
        source: "inline",
        sourceID: "follow-up",
        inlinePayload: { note: "Follow-up after cancellation" },
        semanticTurnLimit: 1,
        activationLimit: 1,
        now: Date.now(),
      })
    })
    await Database.awaitEffectIdle(30_000)
    Database.close()
    Database.Client()
    expect(task.active()).toBe(0)
    expect(pending.claim).toThrow(ControlLeaseFenceLostError)
    expect(task.occurrence().claim()).toMatchObject({ createdNow: true })
    expect(task.active()).toBe(1)
  })
}, 30_000)

test("distinct Tasks and Projects retain their own live limits and transactional overrides", async () => {
  await using other = await memoryProject("other-dispatch-project")
  await withProject(1, async (provider) => {
    const first = await taskFixture()
    const second = await taskFixture()
    first.occurrence().claim()
    second.occurrence().claim()
    const waiting = first.occurrence()
    expect(waiting.claim).toThrow(TaskDispatchCapacityError)
    await writeControlledProject(other.path, model, provider.apiURL, { assistant: { max_executor_groups: 2 } })
    const third = await Instance.provide({
      directory: other.path,
      fn: async () => {
        const task = await taskFixture()
        task.occurrence().claim()
        task.occurrence().claim()
        expect(task.occurrence().claim).toThrow(TaskDispatchCapacityError)
        return task
      },
    })
    expect(new Set([first.projectID, second.projectID, third.projectID]).size).toBe(2)
    expect([first.active(), second.active(), third.active()]).toEqual([1, 1, 2])
    Database.immediateTransaction((db) =>
      setEngineTaskBudget(db, {
        taskID: first.taskID,
        budget: { max_executor_groups: 2 },
      }),
    )
    expect(waiting.claim().createdNow).toBe(true)
    expect([first.active(), second.active(), third.active()]).toEqual([2, 1, 2])
  })
}, 45_000)

test("a Task can own more than 64 distinct worker Sessions under its configured budget", async () => {
  await withProject(1, async () => {
    const task = await taskFixture(65)
    for (let index = 0; index < 65; index++) task.occurrence().claim()
    expect(task.active()).toBe(65)
    expect(task.occurrence().claim).toThrow(TaskDispatchCapacityError)
  })
}, 60_000)
