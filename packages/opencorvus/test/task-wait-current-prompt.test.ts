import { afterEach, expect, test } from "bun:test"
import { describeTask, renderTaskDescription } from "@/engine/describe"
import { EngineTaskRootIngressTable } from "@/engine/engine.sql"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { acceptTaskRootIngressInTransaction, acquireTaskRootIngressLease } from "@/engine/task-root-fact-store"
import { Event } from "@/engine/model"
import { EngineProtocol } from "@/engine/protocol"
import { createTaskWait, listTaskWaits } from "@/engine/task-wait"
import { Identifier } from "@/id/id"
import { currentOrchestratorControlMessage } from "@/orchestrator/agent"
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
  const projections = []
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
          { source: "task.cancel", taskID: task.taskID, correlationID: "wait-prompt-stop", emittedAt: task.now + 100 },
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
            taskID: task.taskID,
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
      const currentWaits = await createWaitBatch({
        taskID: task.taskID,
        sessionID: task.scheduler.id,
        executionEpoch: followUpIngress.execution_epoch,
        creatorIngressID: followUpIngress.id,
        now: followUpTime + 20,
        waits: [
          { duration: 700_000, reason: "follow-up-seven" },
          { duration: 100_000, reason: "follow-up-one-a" },
          { duration: 600_000, reason: "follow-up-six" },
          { duration: 100_000, reason: "follow-up-one-b" },
          { duration: 500_000, reason: "follow-up-five" },
          { duration: 300_000, reason: "follow-up-three" },
          { duration: 400_000, reason: "follow-up-four" },
        ],
      })

      const description = await describeTask(task.taskID)
      const prompt = renderTaskDescription(description)
      const promptWaitLines = prompt.split("\n").filter((line) => line.startsWith("- pending job="))
      const promptWaitReasons = promptWaitLines.map((line) => line.slice(line.lastIndexOf(": ") + 2))
      const history = listTaskWaits(task.taskID)
      const orderedCurrentWaits = currentWaits.toSorted(
        (left, right) => left.dueAt - right.dueAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
      )
      const expectedCurrentRows = orderedCurrentWaits.slice(0, 5)

      expect({
        completeHistory: history.map(({ id, executionEpoch, status, ingressID }) => ({
          id, executionEpoch, status, ingressID,
        })),
        promptWaits: description.task_scheduled_waits?.map((wait) => ({
          reason: wait.reason,
          nextRun: wait.next_run,
        })),
        promptWaitReasons,
      }).toEqual({
        completeHistory: [
          ...orderedCurrentWaits.map(({ id, executionEpoch }) => ({ id, executionEpoch, status: "scheduled", ingressID: undefined })),
          ...originalWaits.map(({ id, executionEpoch }) => ({ id, executionEpoch, status: "superseded", ingressID: followUpIngress.id })),
        ],
        promptWaits: expectedCurrentRows.map((row) => ({ reason: row.reason, nextRun: row.dueAt })),
        promptWaitReasons: expectedCurrentRows.map((row) => row.reason),
      })
    },
  })
})
