import { afterAll, describe, expect, spyOn, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import path from "node:path"
import { drizzle } from "drizzle-orm/bun-sqlite"
import { DATABASE_MIGRATIONS } from "../src/storage/migrations"
import { SCHEMA_DDL } from "../src/storage/ddl"
import { readSchemaObjects } from "../src/storage/schema-contract"
import { DATABASE_APPLICATION_ID, migrateSchema, schemaVersion } from "../src/storage/schema-migration"
import {
  EngineTaskRootIngressPolicyTable,
  EngineTaskRootIngressTable,
  EngineTaskWaitRegistrationTable,
  EngineTaskWaitSettlementTable,
} from "../src/engine/engine.sql"
import { deleteEngineTasksForProjectSessions } from "../src/engine/task"
import {
  dispatchTaskLoop,
  readTaskRootIngressEvidence,
  reconcileTaskControlPlane,
  taskControlDriverSnapshot,
  taskRootIngressDebugProjection,
  TestHooks as TaskControlTestHooks,
  waitForIngressDeliveryHooksForTest,
} from "../src/engine/task-root-ingress-delivery"
import { prepareTaskProcessBinding } from "../src/engine/task-execution-capsule-binding"
import { createTaskWait, listTaskWaits, TaskWaitIngressLineageError } from "../src/engine/task-wait"
import { Event } from "../src/engine/model"
import { listRecoverableTaskIDs, requireTask } from "../src/engine/store"
import { currentTaskObservationAnchor } from "../src/engine/task-observation"
import { EngineProtocol } from "../src/engine/protocol"
import { acquireControlLease, releaseControlLease } from "../src/engine/control-lease"
import {
  acceptTaskRootIngressInTransaction,
  acquireTaskRootIngressLease,
  renewTaskRootIngressLease,
  taskRootIngressFactsInTransaction,
} from "../src/engine/task-root-fact-store"
import { TaskRootActivationSupersededError } from "../src/engine/task-root-ingress-integrity"
import { taskRootIngressActivationConsumed } from "../src/engine/task-root-ingress-reducer"
import { Identifier } from "../src/id/id"
import { childProcessIdentity } from "./fixture/process-liveness"
import { Instance } from "../src/project/instance"
import { ProtocolStore } from "../src/protocol/store"
import { currentOrchestratorControlMessage } from "../src/orchestrator/agent"
import {
  AutomationDelaySettlementTable,
  AutomationDefinitionTombstoneTable,
  AutomationFireAttemptTable,
  AutomationFireTable,
  AutomationRunReceiptTable,
  AutomationRunTable,
  AutomationTable,
} from "../src/scheduler/automation.sql"
import { AutomationService } from "../src/scheduler/automation-service"
import { deterministicAutomationID } from "../src/scheduler/automation-identity"
import { createDelayedSessionWake } from "../src/scheduler/delayed-wake-schedule"
import { createExecutionCancellationOrigin } from "../src/session/prompt/cancellation"
import { settleSessionDelaysAtAssistantAcceptanceInTransaction } from "../src/scheduler/session-delay-admission"
import { recoverScheduledToolPart } from "../src/scheduler/tool-recovery"
import { ScheduledToolOccurrenceConflictError } from "../src/scheduler/tool-occurrence"
import { Session } from "../src/session"
import { SessionLoop } from "../src/session/loop"
import { Message } from "../src/session/message"
import { MessageStore } from "../src/session/message-store"
import { SessionEventTable } from "../src/session/session.sql"
import { SessionWake } from "../src/session/wake"
import { createRightSidebarConversationSession } from "@/chat/session"
import { Config } from "../src/config/config"
import { Database, asc, eq } from "../src/storage/db"
import { persistEstablishedTask } from "./fixture/engine-task"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { Tool } from "../src/tool/tool"
import { WaitTool } from "../src/tool/wait"
import { createExactOrchestratorTool } from "../src/orchestrator/tools"
import { sendSchedulerMessage } from "../src/protocol/scheduler-message"
import { orchestratorDecisionToolResultCommits } from "../src/engine/decision-tool-names"
import { normalizeToolResult } from "../src/session/tool-result-normalization"
import { toolResultControl, toolResultDisposition } from "../src/session/tool-result-control"
import {
  recordTaskRootIngressDispositionInTransaction,
  restartTaskControlProjectFrontier,
} from "../src/engine/task-root-ingress-disposition"

afterAll(async () => {
  await waitForIngressDeliveryHooksForTest()
  await resetMemoryDatabase()
})

async function persistedToolOccurrence(input: {
  sessionID: string
  tool: "wait" | "schedule"
  toolInput: Record<string, unknown>
}) {
  const user = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID: input.sessionID,
    role: "user",
    author: "user",
    agent: "orchestrator",
    model: { providerID: "test", modelID: "scheduler-occurrence" },
    time: { created: Date.now() },
  })
  const messageID = Identifier.ascending("message")
  await Session.updateMessage({
    id: messageID,
    parentID: user.id,
    sessionID: input.sessionID,
    role: "assistant",
    author: "orchestrator",
    agent: "orchestrator",
    providerID: "test",
    modelID: "scheduler-occurrence",
    path: { cwd: Instance.directory, root: Instance.directory },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
    time: { created: Date.now() },
  })
  const toolPartID = Identifier.ascending("part")
  const toolCallID = Identifier.ascending("call")
  await Session.updatePart({
    id: toolPartID,
    sessionID: input.sessionID,
    messageID,
    type: "tool",
    callID: toolCallID,
    tool: input.tool,
    state: { status: "running", input: input.toolInput, time: { start: Date.now() } },
  })
  return { sessionID: input.sessionID, messageID, toolPartID, toolCallID }
}

async function persistedTaskWaitOccurrence(input: {
  taskID: string
  sessionID: string
  toolInput: Record<string, unknown>
  now?: number
}) {
  const now = input.now ?? Date.now()
  const ingress = Database.immediateTransaction((db) => {
    const existing = db
      .select()
      .from(EngineTaskRootIngressTable)
      .where(eq(EngineTaskRootIngressTable.task_id, input.taskID))
      .orderBy(asc(EngineTaskRootIngressTable.sequence), asc(EngineTaskRootIngressTable.id))
      .get()
    return (
      existing ??
      acceptTaskRootIngressInTransaction(db, {
        taskID: input.taskID,
        executionEpoch: 1,
        source: "inline",
        sourceID: `task-wait-source-${Identifier.uuid4First8()}`,
        inlinePayload: { purpose: "Task wait Tool occurrence" },
        semanticTurnLimit: 1,
        activationLimit: 1,
        now,
      })
    )
  })
  const ownerOccurrenceID = `task-wait-owner-${Identifier.uuid4First8()}`
  await using priorProcess = childProcessIdentity(ownerOccurrenceID)
  await priorProcess.exit()
  const lease = acquireTaskRootIngressLease({
    ingressID: ingress.id,
    ownerOccurrenceID,
    now: now + 1,
    leaseMilliseconds: 60_000,
    assertControlOwnerInTransaction: () => undefined,
  })
  if (!lease.acquired) throw new Error("Expected Task wait source ingress ownership")
  const control = currentOrchestratorControlMessage(
    { taskCreation: { taskID: input.taskID } },
    input.taskID,
    ingress.id,
    ingress.id,
  )
  if (!control) throw new Error("Expected Task wait control occurrence")
  await Session.persistMessage({
    info: {
      id: control.messageID,
      sessionID: input.sessionID,
      role: "user",
      author: "orchestrator",
      agent: "orchestrator",
      model: { providerID: "test", modelID: "scheduler-occurrence" },
      time: { created: now + 2 },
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
    modelID: "scheduler-occurrence",
    path: { cwd: Instance.directory, root: Instance.directory },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
    time: { created: now + 3 },
    activationID: lease.activationID,
  })
  const toolPartID = Identifier.ascending("part")
  const toolCallID = Identifier.ascending("call")
  await Session.updatePart({
    id: toolPartID,
    sessionID: input.sessionID,
    messageID,
    type: "tool",
    callID: toolCallID,
    tool: "wait",
    state: { status: "running", input: input.toolInput, time: { start: now + 4 } },
  })
  return {
    sessionID: input.sessionID,
    messageID,
    toolPartID,
    toolCallID,
    ingressID: ingress.id,
    activationID: lease.activationID,
    ownerOccurrenceID,
  }
}

async function establishedTask(title: string) {
  const taskID = Identifier.ascending("task")
  const root = Session.prepareRootNext({ kind: "root", directory: Instance.directory, title })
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
    title,
    request: "Resume from exact durable wait evidence",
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
  const scheduler = await Session.create({ kind: "orchestrator", parentID: root.id, title: `${title} scheduler` })
  return { taskID, root, scheduler }
}

function requestFirstIngressStop(taskID: string) {
  const frontier = { taskID, stopped_through_epoch: 1, stopped_through_sequence: 1, reason: "stop wave one" }
  const source = { source: "task.cancel", correlationID: "wait-stop-1" }
  const request = Database.immediateTransaction(() =>
    EngineProtocol.emitInTransaction(
      Event.TaskStopRequested,
      { ...frontier, actor: "user", surface: "api", summary: "Stop requested: stop wave one" },
      { ...source, emittedAt: Date.now() },
    ),
  )
  return () => Database.immediateTransaction(() =>
    EngineProtocol.emitInTransaction(
      Event.TaskStopSettled,
      { ...frontier, summary: "Task stopped" },
      { ...source, causationID: request.id, emittedAt: Date.now() + 1 },
    ),
  )
}

describe("native Task wait occurrence", () => {
  test("discovers a wait committed after the Project checkpoint with an older due time", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const task = await establishedTask("Late physical wait source")
        const now = Date.now()
        const firstOccurrence = await persistedTaskWaitOccurrence({
          taskID: task.taskID,
          sessionID: task.scheduler.id,
          toolInput: { duration_ms: 120_000, reason: "seed physical wait tail" },
          now,
        })
        createTaskWait({
          taskID: task.taskID,
          projectID: Instance.project.id,
          durationMs: 120_000,
          reason: "seed physical wait tail",
          occurrence: firstOccurrence,
          now,
        })
        releaseControlLease({
          target: "task_root_ingress",
          targetID: firstOccurrence.ingressID,
          leaseID: firstOccurrence.activationID,
          ownerOccurrenceID: firstOccurrence.ownerOccurrenceID,
          now: Date.now(),
        })
        let frontier = TaskControlTestHooks.currentProjectFrontierSlice()
        while (frontier.next) frontier = TaskControlTestHooks.currentProjectFrontierSlice(frontier.next)
        const checkpoint = restartTaskControlProjectFrontier(frontier.checkpoint)

        const lateTask = await establishedTask("Late physical wait commit")
        const lateOccurrence = await persistedTaskWaitOccurrence({
          taskID: lateTask.taskID,
          sessionID: lateTask.scheduler.id,
          toolInput: { duration_ms: 60_000, reason: "late commit with older due time" },
          now: Date.now(),
        })
        const lateWait = createTaskWait({
          taskID: lateTask.taskID,
          projectID: Instance.project.id,
          durationMs: 60_000,
          reason: "late commit with older due time",
          occurrence: lateOccurrence,
          now: Date.now(),
        })
        expect(TaskControlTestHooks.currentProjectFrontierSlice(checkpoint).taskIDs).toContain(lateTask.taskID)

        using _runner = TaskControlTestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
        await reconcileTaskControlPlane(lateTask.taskID)
        const armedWake = taskControlDriverSnapshot().find((entry) => entry.taskID === lateTask.taskID)?.wakeAt
        expect(armedWake).toBeDefined()
        expect(armedWake!).toBeLessThanOrEqual(lateWait.dueAt)
        expect(armedWake!).toBeGreaterThanOrEqual(lateWait.dueAt - 1_000)
      },
    })
  })

  test("materializes one due ingress and settles the exact wait in the current execution epoch", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const task = await establishedTask("Native due wait")
        const occurrence = await persistedTaskWaitOccurrence({
          taskID: task.taskID,
          sessionID: task.scheduler.id,
          toolInput: { duration_ms: 1_000, reason: "resume once" },
        })
        const wait = createTaskWait({
          taskID: task.taskID,
          projectID: Instance.project.id,
          durationMs: 1_000,
          reason: "resume once",
          occurrence,
          now: Date.now() - 2_000,
        })
        using runner = TaskControlTestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
        await reconcileTaskControlPlane(task.taskID)
        await waitForIngressDeliveryHooksForTest()

        const settlement = Database.use((db) =>
          db
            .select()
            .from(EngineTaskWaitSettlementTable)
            .where(eq(EngineTaskWaitSettlementTable.wait_id, wait.id))
            .get(),
        )
        const ingress = Database.use((db) =>
          db
            .select()
            .from(EngineTaskRootIngressTable)
            .where(eq(EngineTaskRootIngressTable.id, settlement!.ingress_id))
            .get(),
        )
        expect({ settlement, ingress, projection: listTaskWaits(task.taskID) }).toMatchObject({
          settlement: { wait_id: wait.id, disposition: "due_ingress_accepted" },
          ingress: {
            task_id: task.taskID,
            execution_epoch: 1,
            source: "inline",
            inline_payload: { taskWaitWake: { jobID: wait.id, dueAt: wait.dueAt } },
          },
          projection: [{ id: wait.id, executionEpoch: 1, status: "due_ingress_accepted" }],
        })
      },
    })
  }, 30_000)

  for (const change of ["same millisecond", "later millisecond", "new activation", "handback before clock rollback", "settled stop"] as const) {
    test(`a late wait reports its stale Task occurrence after a change of authority: ${change}`, async () => {
      await using project = await memoryProject()
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const task = await establishedTask("Late wait")
          const toolInput = { duration_ms: 60_000, reason: "external evidence" }
          const occurrence = await persistedTaskWaitOccurrence({
            taskID: task.taskID, sessionID: task.scheduler.id, toolInput,
          })
          const now = Date.now() + 10
          if (change === "handback before clock rollback") {
            expect(releaseControlLease({
              target: "task_root_ingress", targetID: occurrence.ingressID, leaseID: occurrence.activationID,
              ownerOccurrenceID: occurrence.ownerOccurrenceID, now: now + 500,
            })).toBe(true)
          } else if (change === "new activation") {
            const current = acquireControlLease({
              target: "task_root_ingress", targetID: occurrence.ingressID,
              ownerOccurrenceID: "replacement", supersedeLeaseID: occurrence.activationID,
              now, leaseMilliseconds: 60_000,
            })
            expect(current).toMatchObject({ acquired: true, lease: { owner_occurrence_id: "replacement" } })
          } else if (change === "settled stop") {
            Database.immediateTransaction(() => EngineProtocol.emitInTransaction(
              Event.TaskStopSettled,
              {
                taskID: task.taskID, stopped_through_epoch: 1, stopped_through_sequence: 1,
                reason: "stop the original execution", summary: "Task stopped",
              },
              { source: "task.cancel", correlationID: "late-wait", emittedAt: now },
            ))
          } else {
            const newer = Database.immediateTransaction(db => acceptTaskRootIngressInTransaction(db, {
              taskID: task.taskID, executionEpoch: "current", source: "inline", sourceID: "operator-follow-up",
              inlinePayload: { note: "New evidence" }, semanticTurnLimit: 1, activationLimit: 1, now,
            }))
            expect(newer).toMatchObject({ sequence: 2, time_accepted: now })
          }
          expect(() => createTaskWait({
            taskID: task.taskID, projectID: Instance.project.id, occurrence,
            durationMs: toolInput.duration_ms, reason: toolInput.reason,
            now: change === "later millisecond" ? now + 1 : now,
          })).toThrow(ScheduledToolOccurrenceConflictError)
        },
      })
    }, 30_000)
  }

  test("a newer accepted Task ingress atomically supersedes the current wait", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const task = await establishedTask("Superseded wait")
        const occurrence = await persistedTaskWaitOccurrence({
          taskID: task.taskID,
          sessionID: task.scheduler.id,
          toolInput: { duration_ms: 60_000, reason: "wait for evidence" },
        })
        const registration = {
          taskID: task.taskID,
          projectID: Instance.project.id,
          durationMs: 60_000,
          reason: "wait for evidence",
          occurrence,
        }
        const wait = createTaskWait(registration)
        using runner = TaskControlTestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
        await dispatchTaskLoop({ taskID: task.taskID, event: { note: "New operator evidence arrived" } })
        const history = listTaskWaits(task.taskID)
        expect(history).toMatchObject([
          { id: wait.id, executionEpoch: 1, status: "superseded", ingressID: expect.any(String) },
        ])
        Database.immediateTransaction(db => {
          using reads = spyOn(db, "select")
          expect(createTaskWait(registration)).toEqual(history[0]!)
          expect(reads.mock.calls.length).toBe(2)
        })
        expect(() => createTaskWait({ ...registration, projectID: Identifier.ascending("project") }))
          .toThrow(ScheduledToolOccurrenceConflictError)
      },
    })
  }, 30_000)

  test("a mismatched Task wait wake fails closed before one exact due ingress is materialized", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const task = await establishedTask("Exact due wait lineage")
        const occurrence = await persistedTaskWaitOccurrence({
          taskID: task.taskID,
          sessionID: task.scheduler.id,
          toolInput: { duration_ms: 1_000, reason: "accept only exact due identity" },
        })
        const wait = createTaskWait({
          taskID: task.taskID,
          projectID: Instance.project.id,
          durationMs: 1_000,
          reason: "accept only exact due identity",
          occurrence,
          now: Date.now() - 2_000,
        })
        using runner = TaskControlTestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
        let rejected: unknown
        try {
          await dispatchTaskLoop({
            taskID: task.taskID,
            event: {
              note: "mismatched due wake",
              taskWaitWake: { jobID: wait.id, fireID: "cal_wrong", dueAt: wait.dueAt },
            },
          })
        } catch (error) {
          rejected = error
        }
        expect(rejected).toBeInstanceOf(TaskWaitIngressLineageError)
        expect(rejected).toMatchObject({ code: "malformed_due_identity", waitID: wait.id })
        const due = {
          taskID: task.taskID,
          event: { note: "Explicitly dispatched deadline", taskWaitWake: { jobID: wait.id, fireID: wait.id, dueAt: wait.dueAt } },
        }
        const interrupted = new Error("Delivery interrupted after acceptance")
        await expect(dispatchTaskLoop({ ...due, beforeAcceptedWake() { throw interrupted } })).rejects.toBe(interrupted)
        const accepted = Database.use(db => db.select().from(EngineTaskRootIngressTable)
          .where(eq(EngineTaskRootIngressTable.source_id, wait.id)).get()!)
        expect(listTaskWaits(task.taskID)).toMatchObject([{
          id: wait.id, status: "due_ingress_accepted", ingressID: accepted.id,
        }])
        expect(await dispatchTaskLoop(due)).toBe("accepted")
        await reconcileTaskControlPlane(task.taskID)
        await waitForIngressDeliveryHooksForTest()
        const settlements = Database.use((db) =>
          db
            .select()
            .from(EngineTaskWaitSettlementTable)
            .where(eq(EngineTaskWaitSettlementTable.wait_id, wait.id))
            .all(),
        )
        const dueIngresses = Database.use((db) =>
          db.select().from(EngineTaskRootIngressTable).where(eq(EngineTaskRootIngressTable.source_id, wait.id)).all(),
        )
        expect({ settlements, dueIngresses }).toMatchObject({
          settlements: [{ wait_id: wait.id, disposition: "due_ingress_accepted" }],
          dueIngresses: [{ source: "inline", inline_payload: { taskWaitWake: { jobID: wait.id, fireID: wait.id } } }],
        })
      },
    })
  }, 30_000)

  test("upgrades a v9 accepted deadline without a settlement and preserves its backup", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        async function register(reason: string) {
          const task = await establishedTask(reason)
          const occurrence = await persistedTaskWaitOccurrence({
            taskID: task.taskID, sessionID: task.scheduler.id, toolInput: { duration_ms: 1_000, reason },
          })
          const wait = createTaskWait({
            taskID: task.taskID, projectID: Instance.project.id, occurrence,
            durationMs: 1_000, reason, now: Date.now() - 2_000,
          })
          return { wait, occurrence }
        }
        async function accept(wait: ReturnType<typeof createTaskWait>) {
          const interrupted = new Error("Stop after the durable ingress")
          await expect(dispatchTaskLoop({
            taskID: wait.taskID,
            event: { note: "Original notice", taskWaitWake: { jobID: wait.id, fireID: wait.id, dueAt: wait.dueAt } },
            beforeAcceptedWake() { throw interrupted },
          })).rejects.toBe(interrupted)
        }
        const { wait: prior } = await register("Already settled")
        await accept(prior)
        const previous = Database.use(db => db.select().from(EngineTaskWaitSettlementTable)
          .where(eq(EngineTaskWaitSettlementTable.wait_id, prior.id)).get()!)
        expect(previous).toMatchObject({ wait_id: prior.id, disposition: "due_ingress_accepted" })
        const { wait: pending } = await register("Still due")
        const { wait, occurrence } = await register("Original deadline")
        const databasePath = path.join(project.path, "wait-v9.db")
        const factsPath = path.join(project.path, "wait-facts.db")
        Database.Client().$client.run("VACUUM INTO ?", [factsPath])
        await accept(wait)
        const ingress = Database.use(db => db.select().from(EngineTaskRootIngressTable)
          .where(eq(EngineTaskRootIngressTable.source_id, wait.id)).get()!)
        const policy = Database.use(db => db.select().from(EngineTaskRootIngressPolicyTable)
          .where(eq(EngineTaskRootIngressPolicyTable.id, ingress.policy_id)).get()!)
        const upgrade = (sqlite: SQLite) => migrateSchema({
          sqlite, databasePath, migrations: DATABASE_MIGRATIONS, currentDDL: SCHEMA_DDL,
          applicationId: DATABASE_APPLICATION_ID, validate: () => undefined,
        })
        const settlement = (sqlite: SQLite) => drizzle({ client: sqlite }).select().from(EngineTaskWaitSettlementTable)
          .where(eq(EngineTaskWaitSettlementTable.wait_id, wait.id)).all()
        const expected: ReturnType<typeof settlement> = [{
          wait_id: wait.id, ingress_id: ingress.id, disposition: "due_ingress_accepted", time_created: ingress.time_accepted,
        }]
        const archive = new SQLite(databasePath)
        try {
          // Replay the v9 write set: registration, policy and ingress. Only the
          // automatic scheduler used to append the settlement afterwards.
          archive.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; BEGIN")
          for (const migration of DATABASE_MIGRATIONS.slice(0, 9)) archive.exec(migration.ddl ?? migration.sql!)
          archive.exec(`PRAGMA application_id=${DATABASE_APPLICATION_ID}; PRAGMA user_version=9`)
          archive.run("ATTACH DATABASE ? AS facts", [factsPath])
          // Restore committed rows like a SQLite dump. A completed message cannot
          // accept its original tool request again as a new append.
          const tables = [
            "project", "session", "message", "tool_part_request", "engine_task",
            "engine_task_root_ingress_policy", "engine_task_root_ingress",
            "engine_control_activation_lease", "engine_control_activation_lease_grant",
            "engine_task_wait_registration", "engine_task_wait_settlement",
          ]
          const triggers = readSchemaObjects(archive).filter(obj => obj.type === "trigger" && tables.includes(obj.table_name))
          for (const trigger of triggers) archive.exec(`DROP TRIGGER "${trigger.name}"`)
          for (const table of tables) {
            const columns = archive.query<{ name: string }, []>(`PRAGMA main.table_info("${table}")`)
              .all().map(column => `"${column.name}"`).join(", ")
            archive.exec(`INSERT INTO main."${table}" (${columns}) SELECT ${columns} FROM facts."${table}"`)
          }
          for (const trigger of triggers) archive.exec(trigger.sql!)
          archive.exec("COMMIT; DETACH DATABASE facts")
          const legacy = drizzle({ client: archive })
          legacy.insert(EngineTaskRootIngressPolicyTable).values(policy).onConflictDoNothing().run()
          legacy.insert(EngineTaskRootIngressTable).values(ingress).run()
          const receipt = upgrade(archive)
          expect(settlement(archive)).toEqual(expected)
          expect(legacy.select().from(EngineTaskWaitSettlementTable)
            .where(eq(EngineTaskWaitSettlementTable.wait_id, prior.id)).get()).toEqual(previous)
          expect(legacy.select({ reason: EngineTaskWaitRegistrationTable.reason, receipt: EngineTaskWaitSettlementTable })
            .from(EngineTaskWaitRegistrationTable)
            .leftJoin(EngineTaskWaitSettlementTable, eq(EngineTaskWaitSettlementTable.wait_id, EngineTaskWaitRegistrationTable.id))
            .where(eq(EngineTaskWaitRegistrationTable.id, pending.id)).get()).toEqual({ reason: pending.reason, receipt: null })
          expect(receipt).toMatchObject({ action: "migrated", from: 9, to: DATABASE_MIGRATIONS.at(-1)!.version })
          const backup = new SQLite(receipt.backupPath!, { readonly: true })
          try {
            expect(schemaVersion(backup)).toBe(9)
            expect(drizzle({ client: backup }).select().from(EngineTaskRootIngressTable)
              .where(eq(EngineTaskRootIngressTable.id, ingress.id)).get()).toEqual(ingress)
          } finally { backup.close() }
        } finally { archive.close() }
        const reopened = new SQLite(databasePath)
        try {
          expect(upgrade(reopened).action).toBe("validated")
          expect(settlement(reopened)).toEqual(expected)
          expect(drizzle({ client: reopened }).select().from(EngineTaskWaitRegistrationTable)
            .where(eq(EngineTaskWaitRegistrationTable.id, wait.id)).get())
            .toMatchObject({ reason: wait.reason, due_at: wait.dueAt, tool_part_id: occurrence.toolPartID })
        } finally { reopened.close() }
      },
    })
  }, 60_000)

  test("a wait remains bound to its creation epoch after terminal reopen", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const task = await establishedTask("Epoch-bound wait")
        const occurrence = await persistedTaskWaitOccurrence({
          taskID: task.taskID,
          sessionID: task.scheduler.id,
          toolInput: { duration_ms: 1, reason: "epoch one only" },
        })
        const wait = createTaskWait({
          taskID: task.taskID,
          projectID: Instance.project.id,
          durationMs: 1,
          reason: "epoch one only",
          occurrence,
        })
        const settleStop = requestFirstIngressStop(task.taskID)
        await Bun.sleep(Math.max(0, wait.dueAt - Date.now() + 1))
        const dispatch = () => dispatchTaskLoop({
          taskID: task.taskID,
          event: { taskWaitWake: { jobID: wait.id, fireID: wait.id, dueAt: wait.dueAt } },
          beforeAcceptedWake() { throw new Error("Unexpected acceptance of a stopped deadline") },
        })
        const stopped = { name: "TaskWaitIngressLineageError", code: "stopped_wait", waitID: wait.id }
        await expect(dispatch()).rejects.toMatchObject(stopped)
        settleStop()
        await expect(dispatch()).rejects.toMatchObject(stopped)
        expect(listTaskWaits(task.taskID)).toMatchObject([
          { id: wait.id, executionEpoch: 1, status: "terminal_inapplicable" },
        ])
      },
    })
  })

  for (const mode of ["owner cancelled", "call cancelled", "scheduled"] as const) {
    test(`orchestrator wait carries one result through execution and Task admission: ${mode}`, async () => {
      await using project = await memoryProject()
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const task = await establishedTask("Orchestrator wait")
          const input = { duration_ms: 60_000, reason: "waiting for the build" }
          const occurrence = await persistedTaskWaitOccurrence({
            taskID: task.taskID, sessionID: task.scheduler.id, toolInput: input,
          })
          const owner = new AbortController()
          const call = new AbortController()
          const wait = createExactOrchestratorTool({
            toolID: "wait", taskID: task.taskID, agentSessionID: task.scheduler.id,
            signal: owner.signal, dispatchAgents: [], sendSchedulerMessage,
          })
          if (!wait.execute) throw new Error("Expected the native orchestrator wait executor")
          const message = await MessageStore.get({ sessionID: task.scheduler.id, messageID: occurrence.messageID })
          const part = message.parts.find(p => p.id === occurrence.toolPartID)
          if (message.info.role !== "assistant" || part?.type !== "tool" || part.state.status !== "running") {
            throw new Error("Expected the live wait request")
          }
          if (mode === "owner cancelled") owner.abort()
          if (mode === "call cancelled") call.abort()
          const options = {
            toolCallId: occurrence.toolCallID, messages: [], context: {}, abortSignal: call.signal, opencorvus: occurrence,
          }
          const { title, output, metadata } = normalizeToolResult(await wait.execute(input, options))
          const live = { title, output, metadata }
          const end = Date.now()
          await Session.updatePart({
            ...part,
            state: { status: "completed", input, ...live, time: { start: part.state.time.start, end } },
          })
          const register = () => createTaskWait({
            taskID: task.taskID, projectID: Instance.project.id, occurrence,
            durationMs: input.duration_ms, reason: input.reason,
          })
          if (mode !== "scheduled") expect(register).toThrow(ScheduledToolOccurrenceConflictError)
          await Session.updateMessage({
            ...message.info,
            finish: toolResultDisposition(toolResultControl(metadata)) === "park" ? "tool-calls" : "stop",
            time: { ...message.info.time, completed: end },
          })
          const projection = taskRootIngressDebugProjection(task.taskID, end)[0]!.projection
          const disposition = toolResultDisposition(toolResultControl(metadata))
          const commits = orchestratorDecisionToolResultCommits("wait", input, live)
          const controlID = message.info.parentID
          const release = (evidenceID: string) => Database.immediateTransaction(db =>
            recordTaskRootIngressDispositionInTransaction(db, {
              taskID: task.taskID, ingressID: occurrence.ingressID, executionEpoch: 1,
              disposition: "resolved", evidenceIDs: [evidenceID], now: end,
              decisionOccurrence: {
                assistant_message_id: occurrence.messageID, control_message_id: controlID,
                predecessor_id: occurrence.ingressID, activation_id: occurrence.activationID,
              },
            }),
          )
          if (mode === "scheduled") {
            expect({ disposition, commits, projection }).toEqual({
              disposition: "park", commits: true, projection: { state: "resolved", decisionIDs: [part.id] },
            })
            expect(await recoverScheduledToolPart(part)).toEqual(live)
            expect(release(part.id)).toMatchObject({ created: true })
            expect(register()).toMatchObject({ id: metadata.jobID, dueAt: metadata.nextRun, status: "scheduled" })
            expect(() => renewTaskRootIngressLease({
              ingressID: occurrence.ingressID,
              activationID: occurrence.activationID,
              ownerOccurrenceID: occurrence.ownerOccurrenceID,
              leaseMilliseconds: 120_000,
            })).toThrow(TaskRootActivationSupersededError)
            const observe = () => {
              const row = requireTask(task.taskID)
              return {
                activity: row.activity_status, stopping: row.stopping,
                settled: currentTaskObservationAnchor(task.taskID).settled,
                recoverable: listRecoverableTaskIDs({ projectID: Instance.project.id }),
              }
            }
            const waiting: ReturnType<typeof observe> = { activity: "running", stopping: false, settled: false, recoverable: [task.taskID] }
            expect(observe()).toEqual(waiting)
            const settleStop = requestFirstIngressStop(task.taskID)
            expect(observe()).toEqual({ ...waiting, stopping: true })
            settleStop()
            expect(observe()).toEqual({ activity: "inactive", stopping: false, settled: true, recoverable: [] })
          } else {
            expect({ title, disposition, commits, projection }).toMatchObject({
              title: "Wait Not Scheduled", disposition: "continue", commits: false,
              projection: { state: "resolved", decisionIDs: [message.info.id] },
            })
            expect(output).toBe(`wait was not scheduled because the current execution was already aborted. Reason: ${input.reason}`)
            expect(() => release(part.id)).toThrow(
              "engine_artifact: Task-root ingress disposition requires exact immutable release evidence",
            )
            expect(release(message.info.id)).toMatchObject({ created: true })
            expect(register).toThrow(ScheduledToolOccurrenceConflictError)
          }
        },
      })
    }, 45_000)
  }

  test("the real Wait Tool and outer recovery replay one exact native Task wait result", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const task = await establishedTask("Task wait lost response")
        const input = { duration_ms: 60_000, reason: "recover exact native wait" }
        const occurrence = await persistedTaskWaitOccurrence({
          taskID: task.taskID,
          sessionID: task.scheduler.id,
          toolInput: input,
        })
        const persisted = await MessageStore.get({ sessionID: task.scheduler.id, messageID: occurrence.messageID })
        const part = persisted.parts.find((candidate) => candidate.id === occurrence.toolPartID)
        if (!part || part.type !== "tool") throw new Error("Expected persisted Task wait Tool request")
        const wait = await WaitTool.init()
        const live = await wait.execute(input, {
          sessionID: task.scheduler.id,
          messageID: occurrence.messageID,
          callID: occurrence.toolCallID,
          agent: "orchestrator",
          abort: new AbortController().signal,
          extra: { toolPartID: occurrence.toolPartID, projectID: Instance.project.id },
          messages: [],
          executionAuthority: {
            kind: "task",
            sessionID: task.scheduler.id,
            projectID: Instance.project.id,
            taskID: task.taskID,
            directory: project.path,
          },
          executionSurface: Tool.executionSurface(["wait"], []),
          metadata() {},
        })
        await expect(recoverScheduledToolPart({ ...part, callID: Identifier.ascending("call") }))
          .rejects.toBeInstanceOf(ScheduledToolOccurrenceConflictError)
        expect(await recoverScheduledToolPart(part)).toEqual(live)
        await expect(
          recoverScheduledToolPart({
            ...part,
            state: { ...part.state, input: { ...input, reason: "changed after commit" } },
          }),
        ).rejects.toBeInstanceOf(ScheduledToolOccurrenceConflictError)

        const completedAt = Date.now() + 1
        expect(
          await SessionLoop.terminalizeRecoveredIncompleteAssistant(task.scheduler.id, undefined, [
            { messageID: occurrence.messageID, completedAt },
          ]),
        ).toBe(true)
        const recovered = await MessageStore.get({ sessionID: task.scheduler.id, messageID: occurrence.messageID })
        const completions = Database.use(db => db.select().from(SessionEventTable)
          .where(eq(SessionEventTable.ref_id, occurrence.messageID)).all())
          .filter(event => event.kind === "assistant_turn" && event.payload.completed_at !== undefined)
          .map(event => ({ at: event.time_created, completed: event.payload.completed_at, finish: event.payload.finish }))
        expect(completions).toEqual([{ at: completedAt, completed: completedAt, finish: "tool-calls" }])
        expect(recovered.info).toMatchObject({ finish: "tool-calls", time: { completed: completedAt } })
        Database.close()
        const facts = Database.transaction(db =>
          taskRootIngressFactsInTransaction(db, occurrence.ingressID, readTaskRootIngressEvidence),
        )
        expect({
          turns: facts.turns,
          consumed: taskRootIngressActivationConsumed(facts, occurrence.activationID),
        }).toMatchObject({
          turns: [{ id: occurrence.messageID, activationID: occurrence.activationID, boundary: "wait" }],
          consumed: true,
        })
        expect(recovered.parts.find((candidate) => candidate.id === occurrence.toolPartID)).toMatchObject({
          type: "tool",
          state: { status: "completed", title: live.title, output: live.output, metadata: live.metadata },
        })
        expect(
          await SessionLoop.terminalizeRecoveredIncompleteAssistant(task.scheduler.id, undefined, [
            { messageID: occurrence.messageID, completedAt: completedAt + 1 },
          ]),
        ).toBe(false)
      },
    })
  }, 30_000)

  test("the Project session cleanup primitive cascades one settled native Task wait", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const task = await establishedTask("Task wait Project cleanup")
        const occurrence = await persistedTaskWaitOccurrence({
          taskID: task.taskID,
          sessionID: task.scheduler.id,
          toolInput: { duration_ms: 1_000, reason: "settle before Project cleanup" },
        })
        const wait = createTaskWait({
          taskID: task.taskID,
          projectID: Instance.project.id,
          durationMs: 1_000,
          reason: "settle before Project cleanup",
          occurrence,
          now: Date.now() - 2_000,
        })
        using runner = TaskControlTestHooks.replaceTaskIngressRunner({ runner: async () => ({}) })
        await reconcileTaskControlPlane(task.taskID)
        await waitForIngressDeliveryHooksForTest()

        Database.immediateTransaction((db) => {
          deleteEngineTasksForProjectSessions(db, {
            projectID: Instance.project.id,
            sessionIDs: [task.root.id],
          })
        })
        expect(
          Database.use((db) => ({
            registrations: db
              .select()
              .from(EngineTaskWaitRegistrationTable)
              .where(eq(EngineTaskWaitRegistrationTable.task_id, task.taskID))
              .all(),
            settlements: db
              .select()
              .from(EngineTaskWaitSettlementTable)
              .where(eq(EngineTaskWaitSettlementTable.wait_id, wait.id))
              .all(),
            ingresses: db
              .select()
              .from(EngineTaskRootIngressTable)
              .where(eq(EngineTaskRootIngressTable.task_id, task.taskID))
              .all(),
          })),
        ).toEqual({ registrations: [], settlements: [], ingresses: [] })
      },
    })
  }, 30_000)
})

function assistantAccepting(sessionID: string, inputMessageID: string, now: number): Message.Assistant {
  return {
    id: Identifier.ascending("message"),
    sessionID,
    parentID: inputMessageID,
    acceptedInputMessageIDs: [inputMessageID],
    role: "assistant",
    author: "primary",
    agent: "primary",
    providerID: "test",
    modelID: "session-delay",
    path: { cwd: Instance.directory, root: Instance.directory },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
    time: { created: now },
  }
}

function beginAssistantWithDelayAdmission(assistant: Message.Assistant) {
  return Session.beginAssistantReplyWithCommit(assistant, (db, acceptedInputs) => {
    settleSessionDelaysAtAssistantAcceptanceInTransaction(db, {
      sessionID: assistant.sessionID,
      assistantMessageID: assistant.id,
      acceptedInputs,
      now: assistant.time.created,
    })
  })
}

describe("Session one-shot delay admission", () => {
  test("an ordinary admission immediately after wait registration consumes that delay before restart", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const root = await Session.create({ kind: "root", title: "Wait owner" })
        const session = await Session.create({ kind: "assistant", parentID: root.id, title: "Pending wait" })
        const occurrence = await persistedToolOccurrence({
          sessionID: session.id, tool: "wait", toolInput: { duration_ms: 60_000, reason: "External review" },
        })
        const next = await Session.updateMessage({
          id: Identifier.ascending("message"), sessionID: session.id, role: "user", author: "user", agent: "primary",
          model: { providerID: "test", modelID: "session-delay" }, pendingDelivery: true, time: { created: Date.now() },
        })
        const assistant = assistantAccepting(session.id, next.id, Date.now() + 5)
        const request = {
          name: "session wait", sessionId: session.id, projectId: Instance.project.id,
          durationMs: 60_000, prompt: "External review", occurrence,
        }
        // Start acceptance without waiting for the tool's response to be delivered.
        const registration = createDelayedSessionWake(request)
        await beginAssistantWithDelayAdmission(assistant)
        const delay = await registration
        Database.close()
        const settled = Database.use(db => db.select({
          disposition: AutomationDelaySettlementTable.disposition,
          assistantID: AutomationDelaySettlementTable.assistant_message_id,
          inputs: AutomationDelaySettlementTable.accepted_input_message_ids,
          revision: AutomationDefinitionTombstoneTable.revision,
        }).from(AutomationDelaySettlementTable)
          .innerJoin(AutomationDefinitionTombstoneTable,
            eq(AutomationDefinitionTombstoneTable.definition_id, AutomationDelaySettlementTable.definition_id))
          .where(eq(AutomationDelaySettlementTable.definition_id, delay.id)).get())
        expect(settled).toEqual({ disposition: "input_accepted", assistantID: assistant.id, inputs: [next.id], revision: 2 })
        expect(await createDelayedSessionWake(request)).toEqual(delay)
      },
    })
  }, 30_000)

  test("a Session delay binds its request and replay to the same Session and Project", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "root", title: "Waiting Session" })
        const other = await Session.create({ kind: "root", title: "Unrelated Session" })
        const occurrence = await persistedToolOccurrence({
          sessionID: session.id, tool: "wait", toolInput: { duration_ms: 60_000, reason: "External review" },
        })
        const request = {
          name: "session wait", projectId: Instance.project.id, sessionId: session.id, durationMs: 60_000,
          prompt: "External review", occurrence,
        }
        const delay = await createDelayedSessionWake(request)
        await expect(createDelayedSessionWake({ ...request, projectId: Identifier.ascending("project") }))
          .rejects.toBeInstanceOf(ScheduledToolOccurrenceConflictError)
        const second = await persistedToolOccurrence({
          sessionID: session.id, tool: "wait", toolInput: { duration_ms: 60_000, reason: "Another review" },
        })
        await expect(createDelayedSessionWake({ ...request, sessionId: other.id, occurrence: second }))
          .rejects.toBeInstanceOf(ScheduledToolOccurrenceConflictError)
        expect(await createDelayedSessionWake(request)).toEqual(delay)
      },
    })
  }, 30_000)

  test("ordinary input supersedes an expired production delay reservation before wake dispatch", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          model: "session-delay-test/wake",
          provider: {
            "session-delay-test": {
              name: "Session delay test",
              npm: "@ai-sdk/openai-compatible",
              api: "http://127.0.0.1:1/v1",
              models: {
                wake: {
                  name: "Session delay wake",
                  tool_call: true,
                  modalities: { input: ["text"], output: ["text"] },
                  limit: { context: 32_000, output: 4_096 },
                },
              },
            },
          },
        })
        const session = await Session.create({ kind: "root", title: "Expired Session delay owner" })
        const occurrence = await persistedToolOccurrence({
          sessionID: session.id,
          tool: "wait",
          toolInput: { duration_ms: 1, reason: "expired owner race" },
        })
        const delay = await createDelayedSessionWake({
          name: "session wait",
          projectId: Instance.project.id,
          sessionId: session.id,
          durationMs: 1,
          prompt: "resume after expired owner",
          occurrence,
        })
        const definition = Database.use(
          (db) => db.select().from(AutomationTable).where(eq(AutomationTable.definition_id, delay.id)).get()!,
        )
        const owner = `expired-session-delay-${Identifier.uuid4First8()}`
        const claimedAt = delay.nextRun + 1
        const claim = AutomationService.TestHooks.claim(delay.id, owner, claimedAt)
        if (!claim) {
          throw new Error("Expected expired-owner Session delay claim")
        }
        expect({ ...claim }).toMatchObject({
          id: delay.id,
          revision_id: definition.id,
          pending_fire_id: expect.any(String),
          attempt_id: expect.any(String),
          lease_owner: owner,
        })
        expect(
          Database.use((db) =>
            db.select().from(AutomationFireTable).where(eq(AutomationFireTable.id, claim.pending_fire_id!)).get(),
          ),
        ).toMatchObject({
          id: claim.pending_fire_id,
          automation_revision_id: claim.revision_id,
        })
        let releaseReservation!: () => void
        const reservationGate = new Promise<void>((resolve) => {
          releaseReservation = resolve
        })
        let announceReservation!: () => void
        const reserved = new Promise<void>((resolve) => {
          announceReservation = resolve
        })
        using _reservation = AutomationService.TestHooks.installAfterRunReservation(async () => {
          announceReservation()
          await reservationGate
        })
        const execution = AutomationService.TestHooks.executeClaimedOccurrence({
          job: claim,
          owner,
          now: claimedAt,
        })
        let acceptedID: string
        try {
          await Promise.race([reserved, execution.then(() => { throw new Error("Execution settled before reservation") })])
          const takeoverAt = claimedAt + 2 * 60 * 1000 + 1
          using clock = spyOn(Date, "now").mockReturnValue(takeoverAt)
          const takeover = acquireControlLease({
            target: "automation",
            targetID: delay.id,
            ownerOccurrenceID: "expired-session-delay-takeover",
            now: takeoverAt,
            leaseMilliseconds: 60_000,
          })
          if (!takeover.acquired) throw new Error("Expected expired Session delay owner takeover")
          releaseControlLease({
            target: "automation",
            targetID: delay.id,
            leaseID: takeover.lease.id,
            ownerOccurrenceID: takeover.lease.owner_occurrence_id,
            now: Date.now(),
          })
          const ordinary = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "primary",
            model: { providerID: "test", modelID: "session-delay" },
            pendingDelivery: true,
            time: { created: takeoverAt + 2 },
          })
          acceptedID = ordinary.id
          await beginAssistantWithDelayAdmission(assistantAccepting(session.id, acceptedID, takeoverAt + 3))
        } finally {
          releaseReservation()
          await Promise.allSettled([execution])
        }
        await expect(execution).rejects.toThrow("lost its lease")

        const facts = Database.use((db) => {
          const run = db
            .select()
            .from(AutomationRunTable)
            .where(eq(AutomationRunTable.automation_revision_id, definition.id))
            .get()!
          return {
            settlement: db
              .select()
              .from(AutomationDelaySettlementTable)
              .where(eq(AutomationDelaySettlementTable.definition_id, delay.id))
              .get(),
            receipt: db
              .select()
              .from(AutomationRunReceiptTable)
              .where(eq(AutomationRunReceiptTable.run_id, run.id))
              .all()
              .at(-1),
            tombstone: db
              .select()
              .from(AutomationDefinitionTombstoneTable)
              .where(eq(AutomationDefinitionTombstoneTable.definition_id, delay.id))
              .get(),
          }
        })
        expect(facts).toMatchObject({
          settlement: {
            disposition: "input_accepted",
            accepted_input_message_ids: [acceptedID],
          },
          receipt: { outcome: "disposition", disposition: "superseded" },
          tombstone: { definition_id: delay.id, revision: 2 },
        })
      },
    })
  }, 60_000)

  test("a production due claim admits one exact wake before an ordinary concurrent input", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          model: "session-delay-test/wake",
          provider: {
            "session-delay-test": {
              name: "Session delay test",
              npm: "@ai-sdk/openai-compatible",
              api: "http://127.0.0.1:1/v1",
              models: {
                wake: {
                  name: "Session delay wake",
                  tool_call: true,
                  modalities: { input: ["text"], output: ["text"] },
                  limit: { context: 32_000, output: 4_096 },
                },
              },
            },
          },
        })
        const session = await Session.create({ kind: "root", title: "Production Session delay race" })
        const occurrence = await persistedToolOccurrence({
          sessionID: session.id,
          tool: "wait",
          toolInput: { duration_ms: 1, reason: "due production race" },
        })
        const delay = await createDelayedSessionWake({
          name: "session wait",
          projectId: Instance.project.id,
          sessionId: session.id,
          durationMs: 1,
          prompt: "resume due production race",
          occurrence,
        })
        const definition = Database.use(
          (db) => db.select().from(AutomationTable).where(eq(AutomationTable.definition_id, delay.id)).get()!,
        )
        const owner = `session-delay-race-${Identifier.uuid4First8()}`
        const claimedAt = delay.nextRun + 1
        const claim = AutomationService.TestHooks.claim(delay.id, owner, claimedAt)
        if (!claim) throw new Error("Expected production Session delay claim")
        expect({ ...claim }).toMatchObject({
          id: delay.id,
          revision_id: definition.id,
          pending_fire_id: expect.any(String),
          attempt_id: expect.any(String),
          lease_owner: owner,
        })
        let releaseWake!: () => void
        const wakeGate = new Promise<void>((resolve) => {
          releaseWake = resolve
        })
        let announceWake!: (messageID: string) => void
        const wakePersisted = new Promise<string>((resolve) => {
          announceWake = resolve
        })
        using _loop = SessionWake.TestHooks.installWakeLoopExecutor(async (input) => {
          announceWake(input.messageID)
          await wakeGate
        })
        const execution = AutomationService.TestHooks.executeClaimedOccurrence({
          job: claim,
          owner,
          now: claimedAt,
        })
        const wakeMessageID = await wakePersisted
        const ordinary = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "primary",
          model: { providerID: "session-delay-test", modelID: "wake" },
          pendingDelivery: true,
          time: { created: claimedAt + 1 },
        })
        const wakeReply = assistantAccepting(session.id, wakeMessageID, claimedAt + 3)
        const followUp = assistantAccepting(session.id, ordinary.id, claimedAt + 4)
        try {
          await expect(
            beginAssistantWithDelayAdmission(assistantAccepting(session.id, ordinary.id, claimedAt + 2)),
          ).rejects.toThrow("owns a live due occurrence")
          await beginAssistantWithDelayAdmission(wakeReply)
          expect((await MessageStore.get({ sessionID: session.id, messageID: ordinary.id })).info)
            .toMatchObject({ id: ordinary.id, pendingDelivery: true })
          await beginAssistantWithDelayAdmission(followUp)
        } finally {
          releaseWake()
          await execution
        }

        const facts = Database.use((db) => {
          const settlement = db
            .select()
            .from(AutomationDelaySettlementTable)
            .where(eq(AutomationDelaySettlementTable.definition_id, delay.id))
            .get()
          const run = db
            .select()
            .from(AutomationRunTable)
            .where(eq(AutomationRunTable.automation_revision_id, definition.id))
            .get()
          const receipt = run
            ? db
                .select()
                .from(AutomationRunReceiptTable)
                .where(eq(AutomationRunReceiptTable.run_id, run.id))
                .all()
                .at(-1)
            : undefined
          const tombstone = db
            .select()
            .from(AutomationDefinitionTombstoneTable)
            .where(eq(AutomationDefinitionTombstoneTable.definition_id, delay.id))
            .get()
          return { settlement, run, receipt, tombstone }
        })
        expect(facts).toMatchObject({
          settlement: {
            disposition: "due_accepted",
            assistant_message_id: wakeReply.id,
            accepted_input_message_ids: [wakeMessageID],
          },
          run: { automation_revision_id: definition.id },
          receipt: { outcome: "succeeded" },
          tombstone: { definition_id: delay.id, revision: 2 },
        })
        expect((await MessageStore.get({ sessionID: session.id, messageID: followUp.id })).info).toMatchObject({
          id: followUp.id, parentID: ordinary.id, acceptedInputMessageIDs: [ordinary.id],
        })
      },
    })
  }, 60_000)

  test("a delayed Automation cancels the exact persisted wake with its current execution", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await createRightSidebarConversationSession("work", { title: "Recover delayed Session" })
      const occurrence = await persistedToolOccurrence({
        sessionID: session.id, tool: "wait", toolInput: { duration_ms: 1, reason: "delayed recovery" },
      })
      const delay = await createDelayedSessionWake({
        name: "recover delay", projectId: Instance.project.id, sessionId: session.id,
        durationMs: 1, prompt: "recover persisted delay", occurrence,
      })
      const now = delay.nextRun + 1
      const owner = "recover-session-delay"
      const job = AutomationService.TestHooks.claim(delay.id, owner, now)!
      const fireID = job.pending_fire_id!
      const messageID = deterministicAutomationID("msg", deterministicAutomationID("atr", fireID, `session:${session.id}`))
      await Session.updateMessage({
        id: messageID, sessionID: session.id, role: "user", author: "orchestrator", agent: "work",
        model: { providerID: "test", modelID: "session-delay" }, time: { created: now },
        extra: SessionWake.reasonExtra({
          source: "scheduler.automation", jobID: delay.id, jobName: "recover delay", fireID, scope: "session", recurrence: null,
        }),
      })
      const controller = new AbortController()
      const reason = new Error("delay owner cancelled")
      let cancellation: unknown
      using loop = SessionWake.TestHooks.installWakeLoopExecutor(async input => {
        controller.abort(reason)
        cancellation = input.signal.reason
        input.signal.throwIfAborted()
      })
      await expect(AutomationService.TestHooks.executeClaimedOccurrence({
        job, owner, now, runtimeSignal: controller.signal,
      })).rejects.toBe(reason)
      expect(cancellation).toMatchObject({
        name: "ExecutionCancellationError",
        origin: { source: "runtime.prompt_owner", targetSessionID: session.id, messageID },
      })
    } })
  }, 30_000)

  test("an explicit operator stop consumes the exact due Session delay with a superseded receipt", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await createRightSidebarConversationSession("work", { title: "Stopped Session delay" })
      const occurrence = await persistedToolOccurrence({
        sessionID: session.id, tool: "wait", toolInput: { duration_ms: 1, reason: "prepare delayed stop" },
      })
      const delay = await createDelayedSessionWake({
        name: "operator stop", projectId: Instance.project.id, sessionId: session.id,
        durationMs: 1, prompt: "resume delayed work", occurrence,
      })
      const cancellation = createExecutionCancellationOrigin({
        actor: "user", source: "session.abort", surface: "session",
        targetSessionID: session.id, reason: "stop delayed work",
      })
      using _wake = AutomationService.TestHooks.installWakeExecutor(async (input) => ({
        sessionID: session.id, messageID: input.messageID!,
        activation: Promise.resolve({ owner: new AbortController().signal }),
        completion: Promise.resolve({ ok: false as const, error: cancellation.reason, cancellation }),
      }))
      const owner = "stop-session-delay"
      const now = delay.nextRun + 1
      const job = AutomationService.TestHooks.claim(delay.id, owner, now)!
      await AutomationService.TestHooks.executeClaimedOccurrence({ job, owner, now })
      const facts = Database.use((db) => ({
        receipt: db.select({ outcome: AutomationRunReceiptTable.outcome, disposition: AutomationRunReceiptTable.disposition })
          .from(AutomationRunTable).innerJoin(AutomationRunReceiptTable, eq(AutomationRunTable.id, AutomationRunReceiptTable.run_id))
          .where(eq(AutomationRunTable.automation_revision_id, job.revision_id)).all(),
        retired: db.select().from(AutomationDefinitionTombstoneTable)
          .where(eq(AutomationDefinitionTombstoneTable.definition_id, delay.id)).get()?.revision,
      }))
      expect(facts).toEqual({ receipt: [{ outcome: "disposition", disposition: "superseded" }], retired: 2 })
    } })
  }, 30_000)

  test("ordinary accepted input consumes the exact Session delay in the assistant acceptance transaction", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "root", title: "Session delay input winner" })
        const occurrence = await persistedToolOccurrence({
          sessionID: session.id,
          tool: "wait",
          toolInput: { duration_ms: 60_000, reason: "wait" },
        })
        const delay = await createDelayedSessionWake({
          name: "session wait",
          projectId: Instance.project.id,
          sessionId: session.id,
          durationMs: 60_000,
          prompt: "resume later",
          occurrence,
        })
        // Allocate IDs before delivery so primary-key order differs from admission order.
        const ids = Array.from({ length: 16 }, () => Identifier.ascending("message")).reverse()
        for (const id of ids) {
          await Session.updateMessage({
            id, sessionID: session.id, role: "user", author: "user", agent: "primary",
            model: { providerID: "test", modelID: "session-delay" },
            pendingDelivery: true, time: { created: Date.now() },
          })
        }
        const assistant = { ...assistantAccepting(session.id, ids.at(-1)!, Date.now() + 1), acceptedInputMessageIDs: ids }
        const missing = Identifier.ascending("message")
        await expect(beginAssistantWithDelayAdmission({
          ...assistant, acceptedInputMessageIDs: [ids[0]!, missing, ...ids.slice(1)],
        })).rejects.toThrow(`Assistant Message ${assistant.id} accepted missing Session input ${missing}`)
        expect(MessageStore.pendingInputCount(session.id)).toBe(ids.length)
        await beginAssistantWithDelayAdmission(assistant)
        const settlement = Database.use(db => db.select().from(AutomationDelaySettlementTable)
          .where(eq(AutomationDelaySettlementTable.definition_id, delay.id)).get())
        expect(settlement).toMatchObject({
          disposition: "input_accepted", assistant_message_id: assistant.id, accepted_input_message_ids: ids,
        })
        expect(
          Database.use((db) =>
            db
              .select()
              .from(AutomationDefinitionTombstoneTable)
              .where(eq(AutomationDefinitionTombstoneTable.definition_id, delay.id))
              .get(),
          ),
        ).toMatchObject({ definition_id: delay.id, revision: 2 })
        expect(MessageStore.pendingInputCount(session.id)).toBe(0)
        expect((await MessageStore.get({ sessionID: session.id, messageID: assistant.id })).info)
          .toMatchObject({ parentID: ids.at(-1), acceptedInputMessageIDs: ids })
      },
    })
  })

  test("a capacity-waiting Automation takes its lease from the fresh worker claim time", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const delays: Awaited<ReturnType<typeof createDelayedSessionWake>>[] = []
        for (const position of [1, 2]) {
          const session = await Session.create({ kind: "root", title: `Capacity delay ${position}` })
          const occurrence = await persistedToolOccurrence({
            sessionID: session.id,
            tool: "wait",
            toolInput: { duration_ms: 1, reason: `capacity ${position}` },
          })
          delays.push(
            await createDelayedSessionWake({
              name: `capacity delay ${position}`,
              projectId: Instance.project.id,
              sessionId: session.id,
              durationMs: 1,
              prompt: `resume capacity delay ${position}`,
              occurrence,
            }),
          )
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 5))
        const manualSession = await Session.create({ kind: "root", title: "Manual capacity peer" })
        const manualAutomation = await AutomationService.create({
          name: "manual capacity peer",
          target: { scope: "session", sessionId: manualSession.id },
          recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY",
          prompt: "run after the scheduled capacity owner settles",
        })

        const firstClaimAt = Date.now()
        let workerClaimAt = firstClaimAt
        let releaseFirst!: () => void
        const firstGate = new Promise<void>((resolve) => {
          releaseFirst = resolve
        })
        let announceFirst!: () => void
        const firstReserved = new Promise<void>((resolve) => {
          announceFirst = resolve
        })
        let reservationCount = 0
        using _capacity = AutomationService.TestHooks.installExecutionCapacity(1)
        using _clock = AutomationService.TestHooks.installClaimClock(() => workerClaimAt)
        using _reservation = AutomationService.TestHooks.installAfterRunReservation(async () => {
          reservationCount += 1
          if (reservationCount !== 1) return
          announceFirst()
          await firstGate
        })
        using _wake = AutomationService.TestHooks.installWakeExecutor(async (input) => ({
          sessionID: input.sessionID!,
          messageID: input.messageID!,
          activation: Promise.resolve({ owner: new AbortController().signal }),
          completion: Promise.resolve({ ok: true as const }),
        }))
        const run = AutomationService.runDueNow()
        let manualRun: ReturnType<typeof AutomationService.runNow>
        try {
          await Promise.race([firstReserved, run.then(() => { throw new Error("Due run settled before reservation") })])
          manualRun = AutomationService.runNow(manualAutomation.id)
          await Bun.sleep(25)
        } finally {
          workerClaimAt = firstClaimAt + 10 * 60 * 1000
          releaseFirst()
        }
        const [, manualRuns] = await Promise.all([run, manualRun])

        const attemptTimes = delays
          .map((delay) =>
            Database.use((db) => {
              const fire = db
                .select({ id: AutomationFireTable.id })
                .from(AutomationFireTable)
                .innerJoin(AutomationTable, eq(AutomationFireTable.automation_revision_id, AutomationTable.id))
                .where(eq(AutomationTable.definition_id, delay.id))
                .get()!
              return db
                .select({ timeCreated: AutomationFireAttemptTable.time_created })
                .from(AutomationFireAttemptTable)
                .where(eq(AutomationFireAttemptTable.fire_id, fire.id))
                .get()!.timeCreated
            }),
          )
          .sort((left, right) => left - right)
        expect({ attemptTimes, manualOutcomes: manualRuns.map((entry) => entry.outcome) }).toEqual({
          attemptTimes: [firstClaimAt, firstClaimAt + 10 * 60 * 1000],
          manualOutcomes: ["succeeded"],
        })
      },
    })
  }, 60_000)

  test("an accepted exact due wake retains the live due occurrence for its terminal receipt", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "root", title: "Session delay due winner" })
        const occurrence = await persistedToolOccurrence({
          sessionID: session.id,
          tool: "wait",
          toolInput: { duration_ms: 1, reason: "due" },
        })
        const delay = await createDelayedSessionWake({
          name: "session wait",
          projectId: Instance.project.id,
          sessionId: session.id,
          durationMs: 1,
          prompt: "resume due",
          occurrence,
        })
        const definition = Database.use(
          (db) => db.select().from(AutomationTable).where(eq(AutomationTable.definition_id, delay.id)).get()!,
        )
        const fireID = Database.use(
          (db) =>
            db
              .select({ id: AutomationFireTable.id })
              .from(AutomationFireTable)
              .where(eq(AutomationFireTable.automation_revision_id, definition.id))
              .get()!.id,
        )
        Database.immediateTransaction((db) => {
          db.insert(AutomationRunTable)
            .values({
              id: Identifier.ascending("automation"),
              automation_revision_id: definition.id,
              fire_id: fireID,
              started_at: Date.now(),
            })
            .run()
        })
        const now = Date.now()
        const lease = acquireControlLease({
          target: "automation",
          targetID: delay.id,
          ownerOccurrenceID: "session-delay-due-owner",
          now,
          leaseMilliseconds: 60_000,
        })
        if (!lease.acquired) throw new Error("Expected Session delay due owner")
        const wake = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "scheduler",
          agent: "primary",
          model: { providerID: "test", modelID: "session-delay" },
          pendingDelivery: true,
          extra: {
            wake_reason: {
              source: "scheduler.automation",
              jobID: delay.id,
              jobName: "session wait",
              fireID,
              scope: "session",
              recurrence: null,
            },
          },
          time: { created: now + 1 },
        })
        const first = assistantAccepting(session.id, wake.id, now + 2)
        await beginAssistantWithDelayAdmission(first)
        const next = assistantAccepting(session.id, wake.id, now + 3)
        await beginAssistantWithDelayAdmission(next)
        const recovered = assistantAccepting(session.id, wake.id, now + 60_001)
        await beginAssistantWithDelayAdmission(recovered)
        expect((await MessageStore.get({ sessionID: session.id, messageID: next.id })).info).toMatchObject({
          id: next.id,
          acceptedInputMessageIDs: [wake.id],
          parentID: wake.id,
        })
        expect((await MessageStore.get({ sessionID: session.id, messageID: recovered.id })).info).toMatchObject({
          id: recovered.id,
          acceptedInputMessageIDs: [wake.id],
          parentID: wake.id,
        })
        const other = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "primary",
          model: { providerID: "test", modelID: "session-delay" },
          time: { created: now + 60_002 },
        })
        const conflicting = assistantAccepting(session.id, wake.id, now + 60_003)
        conflicting.acceptedInputMessageIDs = [wake.id, other.id]
        conflicting.parentID = other.id
        await expect(beginAssistantWithDelayAdmission(conflicting)).rejects.toThrow(
          `Session delay ${delay.id} already has a conflicting assistant admission`,
        )
        Database.close()
        const followUp = assistantAccepting(session.id, other.id, now + 60_004)
        await beginAssistantWithDelayAdmission(followUp)
        expect((await MessageStore.get({ sessionID: session.id, messageID: followUp.id })).info).toMatchObject({
          id: followUp.id, parentID: other.id, acceptedInputMessageIDs: [other.id],
        })
        expect(
          Database.use((db) =>
            db
              .select()
              .from(AutomationDelaySettlementTable)
              .where(eq(AutomationDelaySettlementTable.definition_id, delay.id))
              .all(),
          ),
        ).toMatchObject([
          {
            definition_id: delay.id,
            disposition: "due_accepted",
            assistant_message_id: first.id,
            accepted_input_message_ids: [wake.id],
            fire_id: fireID,
          },
        ])
        expect(
          Database.use((db) =>
            db.select().from(AutomationTable).where(eq(AutomationTable.definition_id, delay.id)).get(),
          ),
        ).toMatchObject({ id: definition.id, due_at: delay.nextRun })
      },
    })
  })
})
