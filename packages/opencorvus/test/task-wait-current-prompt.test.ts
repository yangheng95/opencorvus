import { afterEach, expect, spyOn, test } from "bun:test"
import { DecisionLogTable } from "@/decision-log"
import { persistArchitectGoalProjection } from "@/engine/persist"
import { describeTask, renderTaskDescription } from "@/engine/describe"
import { EngineTaskRootIngressTable } from "@/engine/engine.sql"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { acceptTaskRootIngressInTransaction, acquireTaskRootIngressLease } from "@/engine/task-root-fact-store"
import { Event } from "@/engine/model"
import { EngineProtocol } from "@/engine/protocol"
import { createTaskWait, listCurrentTaskWaits, listTaskWaits, type TaskWaitProjection } from "@/engine/task-wait"
import { Identifier } from "@/id/id"
import { applyTaskProjectionDelta, currentOrchestratorControlMessage, renderTaskProjectionContext } from "@/orchestrator/agent"
import { Instance } from "@/project/instance"
import { ProtocolStore } from "@/protocol/store"
import { Session } from "@/session"
import { Database, asc, eq } from "@/storage/db"
import { persistEstablishedTask } from "./fixture/engine-task"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function establishedTask() {
  const taskID = Identifier.ascending("task")
  const root = Session.prepareRootNext({
    kind: "root",
    directory: Instance.directory,
    title: "Bounded current-epoch wait prompt",
  })
  const now = Date.now()
  const packageRevision = {
    scope: "built_in" as const,
    projectID: null,
    namespace: "builtin",
    id: "base",
    version: "2026.08.09.1",
    packageDigest: "a".repeat(64),
  }
  persistEstablishedTask({
    taskID,
    rootSession: root,
    now,
    title: "Bounded current-epoch wait prompt",
    request: "Render only the current bounded Task waits",
    productPillar: "code",
    source: "test",
    priority: "normal",
    metadata: { actor: "user" },
    projectID: Instance.project.id,
    packageRevision,
    executionCapsuleBinding: await prepareTaskProcessBinding({
      mode: "native",
      taskID,
      projectID: Instance.project.id,
      rootDirectory: Instance.directory,
      packageRevisionSHA256: packageRevision.packageDigest,
      timeCreated: now,
    }),
  })
  const scheduler = await Session.create({
    kind: "orchestrator",
    parentID: root.id,
    title: "Bounded current-epoch wait prompt scheduler",
  })
  return { taskID, root, scheduler, now }
}

async function createWaitBatch(input: {
  taskID: string
  sessionID: string
  executionEpoch: number
  creatorIngressID: string
  now: number
  waits: Array<{ duration: number; reason: string }>
}) {
  const lease = acquireTaskRootIngressLease({
    ingressID: input.creatorIngressID,
    ownerOccurrenceID: `task-wait-prompt-owner-${input.executionEpoch}`,
    now: input.now,
    leaseMilliseconds: 60_000,
    assertControlOwnerInTransaction: () => undefined,
  })
  if (!lease.acquired) throw new Error(`Expected Task wait epoch ${input.executionEpoch} activation owner`)
  const control = currentOrchestratorControlMessage(
    { taskCreation: { taskID: input.taskID } },
    input.taskID,
    input.creatorIngressID,
    input.creatorIngressID,
  )
  if (!control) throw new Error(`Expected Task wait epoch ${input.executionEpoch} control occurrence`)
  await Session.persistMessage({
    info: {
      id: control.messageID,
      sessionID: input.sessionID,
      role: "user",
      author: "orchestrator",
      agent: "orchestrator",
      model: { providerID: "test", modelID: "task-wait-current-prompt" },
      time: { created: input.now + 1 },
      extra: control.extra,
    },
    parts: [
      {
        id: control.partID,
        sessionID: input.sessionID,
        messageID: control.messageID,
        type: "text",
        text: control.text,
        kind: "control",
        source: "system",
      },
    ],
  })
  const messageID = Identifier.ascending("message")
  await Session.updateMessage({
    id: messageID,
    parentID: control.messageID,
    sessionID: input.sessionID,
    role: "assistant",
    author: "orchestrator",
    agent: "orchestrator",
    providerID: "test",
    modelID: "task-wait-current-prompt",
    path: { cwd: Instance.directory, root: Instance.directory },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
    time: { created: input.now + 2 },
    activationID: lease.activationID,
  })
  const projections: TaskWaitProjection[] = []
  for (const [index, wait] of input.waits.entries()) {
    const toolPartID = Identifier.ascending("part")
    const toolCallID = Identifier.ascending("call")
    await Session.updatePart({
      id: toolPartID,
      sessionID: input.sessionID,
      messageID,
      type: "tool",
      callID: toolCallID,
      tool: "wait",
      state: {
        status: "running",
        input: { duration_ms: wait.duration, reason: wait.reason },
        time: { start: input.now + 3 + index },
      },
    })
    projections.push(
      createTaskWait({
        taskID: input.taskID,
        projectID: Instance.project.id,
        durationMs: wait.duration,
        reason: wait.reason,
        occurrence: {
          sessionID: input.sessionID,
          messageID,
          toolPartID,
          toolCallID,
        },
        now: input.now + 20,
      }),
    )
  }
  return projections
}

test("a Goal acceptance summary keeps whole characters in the initial and replayed task context", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const task = await establishedTask()
      const before = await describeTask(task.taskID)
      const goalID = Identifier.ascending("goal")
      const heading = "• [essential] "
      const prefix = "验".repeat(299 - heading.length)
      const title = prefix + "🦉通过"
      const stored = Database.immediateTransaction(db => persistArchitectGoalProjection(db, {
        taskID: task.taskID,
        producer: {
          kind: "architect_turn", session_id: Identifier.ascending("session"),
          final_message_id: Identifier.ascending("message"),
        },
        architectGoals: [{
          goalID, llmID: goalID, title: "Check output", objective: "Review the saved report",
          owned_paths: [], priority: "blocking", kind: "feature",
          acceptance_specs: [{
            id: "report-check", title, severity: "essential",
            scorers: [{ type: "llm_judge", name: "content", criteria: "Does the saved report contain the full text?" }],
          }],
        }],
        removals: [], graph: { contracts: [] },
        fidelity: { sourceCoverage: [], referenceCoverage: [], assemblyOwners: [] },
        now: task.now + 1,
      }))
      expect(stored.persisted).toMatchObject([{ acceptance_specs: [{ title }] }])
      await Database.awaitEffectIdle(10_000)
      Database.close()
      const current = await describeTask(task.taskID)
      const fresh = JSON.parse(renderTaskProjectionContext(undefined, current).parts[0]!)
      const delta = renderTaskProjectionContext(before, current)
      const replay = applyTaskProjectionDelta(JSON.parse(delta.parts[0]!), delta.parts[1]!)
      for (const view of [fresh, replay]) {
        expect(view.goals[0].acceptance_summary).toBe(heading + prefix + "…")
      }
      expect(renderTaskDescription(current)).toContain(heading + prefix + "…")
    },
  })
}, 45_000)

test("Task context reads five recent agent errors in durable order across a restart", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const task = await establishedTask()
      const rows = Array.from({ length: 32 }, (_, index) => ({
        id: Identifier.ascending("decision_log"), task_id: task.taskID, phase: "agent_error",
        key: `worker-${index}`, value: `agent failed at step ${index}`, reason: "session error",
        goal_id: `subject-${index}`, time_created: task.now + Math.floor(index / 8),
      }))
      const newest = rows.slice(-8).sort((a, b) => a.id < b.id ? 1 : -1).slice(0, 5)
      Database.immediateTransaction(db => db.insert(DecisionLogTable).values([
        ...rows,
        { ...rows[0]!, id: Identifier.ascending("decision_log"), time_created: task.now - 1 },
        { ...rows[0]!, id: Identifier.ascending("decision_log"), phase: "plan", time_created: task.now + 10 },
        { ...rows[0]!, id: Identifier.ascending("decision_log"), task_id: Identifier.ascending("task"), time_created: task.now + 20 },
      ]).run())
      Database.close()
      using values = spyOn(DecisionLogTable.value, "mapFromDriverValue")
      const projection = await describeTask(task.taskID)
      expect(projection.recent_agent_failures).toEqual(newest.map(row => ({
        decision_id: row.id, time_created: row.time_created, key: row.key, reason: row.value, goal_id: row.goal_id,
      })))
      expect(values.mock.calls).toHaveLength(5)
    },
  })
}, 45_000)

test("Task prompt renders the five earliest active waits after a stop and follow-up in the same epoch", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const task = await establishedTask()
      const creationIngress = Database.use((db) =>
        db
          .select()
          .from(EngineTaskRootIngressTable)
          .where(eq(EngineTaskRootIngressTable.task_id, task.taskID))
          .orderBy(asc(EngineTaskRootIngressTable.sequence), asc(EngineTaskRootIngressTable.id))
          .get(),
      )
      if (!creationIngress) throw new Error("Expected the established Task creation ingress")
      const originalWaits = await createWaitBatch({
        taskID: task.taskID,
        sessionID: task.scheduler.id,
        executionEpoch: creationIngress.execution_epoch,
        creatorIngressID: creationIngress.id,
        now: task.now + 20,
        waits: Array.from({ length: 6 }, (_, index) => ({
          duration: 800_000 + index * 10_000,
          reason: `original-wait-${index + 1}`,
        })),
      })
      const followUpTime = task.now + 200
      Database.immediateTransaction(() => {
        const stopReq = EngineProtocol.emitInTransaction(
          Event.TaskStopRequested,
          {
            taskID: task.taskID,
            stopped_through_epoch: creationIngress.execution_epoch,
            stopped_through_sequence: creationIngress.sequence,
            actor: "user",
            surface: "api",
            reason: "stop wave one",
            summary: "Stop requested: stop wave one",
          },
          { source: "task.cancel", correlationID: "wait-prompt-stop", emittedAt: task.now + 100 },
        )
        EngineProtocol.emitInTransaction(
          Event.TaskStopSettled,
          {
            taskID: task.taskID,
            stopped_through_epoch: creationIngress.execution_epoch,
            stopped_through_sequence: creationIngress.sequence,
            reason: "stop wave one",
            summary: "Task stopped",
          },
          {
            source: "task.cancel",
            causationID: stopReq.id,
            correlationID: "wait-prompt-stop",
            emittedAt: task.now + 101,
          },
        )
      })
      expect(listTaskWaits(task.taskID).map(({ id, status }) => ({ id, status }))).toEqual(
        originalWaits.map(({ id }) => ({ id, status: "terminal_inapplicable" })),
      )
      const followUpIngress = Database.immediateTransaction((db) =>
        acceptTaskRootIngressInTransaction(db, {
          taskID: task.taskID,
          executionEpoch: creationIngress.execution_epoch,
          source: "inline",
          sourceID: "current-wait-prompt-follow-up",
          inlinePayload: { purpose: "Current Task wait prompt evidence" },
          semanticTurnLimit: 1,
          activationLimit: 1,
          now: followUpTime,
        }),
      )
      expect(followUpIngress).toMatchObject({
        execution_epoch: creationIngress.execution_epoch,
        sequence: creationIngress.sequence + 1,
      })
      const baseline = await describeTask(task.taskID)
      const prefix = "等".repeat(238)
      const longReason = prefix + "🦉完成"
      const currentWaits = await createWaitBatch({
        taskID: task.taskID,
        sessionID: task.scheduler.id,
        executionEpoch: followUpIngress.execution_epoch,
        creatorIngressID: followUpIngress.id,
        now: followUpTime + 20,
        waits: [
          { duration: 700_000, reason: "follow-up-seven" },
          { duration: 1_000, reason: "follow-up-one-a" },
          { duration: 600_000, reason: "follow-up-six" },
          { duration: 1_000, reason: "follow-up-one-b" },
          { duration: 500_000, reason: "follow-up-five" },
          { duration: 300_000, reason: longReason },
          { duration: 400_000, reason: "follow-up-four" },
        ],
      })

      const ordered = currentWaits.toSorted(
        (left, right) => left.dueAt - right.dueAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
      )
      await Bun.sleep(Math.max(0, ordered[0]!.dueAt - Date.now() + 1))
      const current = ordered.map<TaskWaitProjection>((row, index) => ({ ...row, status: index < 2 ? "due" : "scheduled" }))
      Database.transaction((db) => {
        using reads = spyOn(db, "select")
        expect(listCurrentTaskWaits({ taskID: task.taskID, limit: 1 })).toEqual(current.slice(0, 1))
        expect(reads.mock.calls.length).toBe(4)
      })
      const history = Database.transaction((db) => {
        using reads = spyOn(db, "select")
        const result = listTaskWaits(task.taskID)
        expect(reads.mock.calls.length).toBe(3)
        return result
      })
      expect(history.map(({ id, executionEpoch, status, ingressID }) => ({ id, executionEpoch, status, ingressID })))
        .toEqual([
          ...current.map(({ id, executionEpoch, status }) => ({ id, executionEpoch, status, ingressID: undefined })),
          ...originalWaits.map(({ id, executionEpoch }) => ({ id, executionEpoch, status: "superseded" as const, ingressID: followUpIngress.id })),
        ])
      const description = await describeTask(task.taskID)
      const expected = current.slice(0, 5).map(({ id, status, dueAt, reason }) => ({ id, status, dueAt, reason }))
      const live = renderTaskProjectionContext(baseline, description)
      const replay = applyTaskProjectionDelta(JSON.parse(live.parts[0]!), live.parts[1]!)
      const fresh = JSON.parse(renderTaskProjectionContext(undefined, description).parts[0]!)
      for (const view of [fresh, replay]) {
        expect(view.task_scheduled_waits).toEqual(expected)
        expect(view.task_scheduled_waits_truncated).toBe(true)
      }
      const prompt = renderTaskDescription(description)
      expect(prompt).toContain("## Active task waits (earliest 5 shown, more registered)")
      expect(prompt.split("\n").filter(line => line.startsWith("- wait="))).toEqual(
        expected.map(row => `- wait=${row.id} status=${row.status} due=${new Date(row.dueAt).toISOString()} reason=${row.reason === longReason ? prefix + "…" : row.reason}`),
      )
    },
  })
})
