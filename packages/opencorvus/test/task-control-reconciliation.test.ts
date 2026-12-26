import * as TaskWait from "@/engine/task-wait"
import * as Dispositions from "@/engine/task-root-ingress-disposition"
import { surfaceOperatorGatedTaskRootIngress } from "@/engine/task-root-disposition"
import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import {
  EngineArtifactTable,
  EngineControlActivationLeaseTable,
  EngineInteractionRequestTable,
  EngineTaskTable,
} from "@/engine/engine.sql"
import { projectInteractionRowInTransaction } from "@/engine/store"
import { insertEngineArtifact } from "@/engine/artifact"
import { reconcileContinuousGoal } from "@/continuous-goal/controller"
import { createContinuousGoal, resolveGoalOwner } from "@/continuous-goal/store"
import { insertEngineInteractionRequest, resolveEngineInteractionRequest } from "@/engine/interaction-request"
import { recordTaskInfrastructureErrorInTransaction } from "@/engine/persist"
import {
  recordTaskRootIngressDispositionInTransaction,
  taskControlProjectFrontierSliceInTransaction,
  taskRootIngressReconciliationPageInTransaction,
  type TaskControlProjectFrontierCursor,
} from "@/engine/task-root-ingress-disposition"
import {
  reconcileTaskControlPlane,
  readTaskRootIngressEvidence,
  taskRootIngressDebugProjection,
  taskRootIngressContinuationFrontier,
  TestHooks as TaskControlTestHooks,
} from "@/engine/task-root-ingress-delivery"
import {
  acquireTaskRootIngressLease,
  acceptTaskRootIngressInTransaction,
  listTaskRootIngresses,
  projectTaskRootIngress,
} from "@/engine/task-root-fact-store"
import { currentOrchestratorControlMessage } from "@/orchestrator/agent"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { Identifier } from "@/id/id"
import { BusPublicationOutboxTable } from "@/bus/bus.sql"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { executeWait } from "@/tool/wait"
import { MessageTable, ToolPartOutcomeTable, ToolPartRequestTable } from "@/session/session.sql"
import { recordProviderActivityEvent } from "@/session/provider-activity-facts"
import { Database, and, asc, eq, sql } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { recordTestProcessIdentity } from "./fixture/process-liveness"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function completeTool(
  fixture: { orchestrator: { id: string }; assistantID: string },
  tool: string,
  input: Message.ToolInput,
  output = "completed",
) {
  const request = await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID: fixture.orchestrator.id,
    messageID: fixture.assistantID,
    type: "tool",
    callID: `call_${tool}_${Identifier.ascending("part")}`,
    tool,
    state: { status: "running", input, time: { start: Date.now() } },
  })
  if (request.type !== "tool" || request.state.status !== "running") throw new Error("Expected running tool")
  await Session.updatePart({
    ...request,
    state: {
      status: "completed",
      input,
      output,
      title: tool,
      metadata: {},
      time: { start: request.state.time.start, end: Math.max(Date.now(), request.state.time.start + 1) },
    },
  })
  return request.id
}

async function commitTaskWait(taskID: string, assistant: Pick<Message.Assistant, "id" | "sessionID">, signal?: AbortSignal) {
  const input = { duration_ms: 60_000, reason: "Wait for worker progress." }
  const start = Date.now()
  const request: Message.ToolPart = {
    id: Identifier.ascending("part"),
    sessionID: assistant.sessionID,
    messageID: assistant.id,
    type: "tool",
    callID: Identifier.ascending("call"),
    tool: "wait",
    state: { status: "running", input, time: { start } },
  }
  await Session.updatePart(request)
  const result = await executeWait({
    ...input,
    taskID,
    signal,
    sessionID: request.sessionID,
    occurrence: {
      sessionID: request.sessionID, messageID: request.messageID, toolPartID: request.id, toolCallID: request.callID,
    },
  })
  await Session.updatePart({
    ...request,
    state: { status: "completed", input, ...result, time: { start, end: Date.now() } },
  })
  return request.id
}

async function createExpiredDecisionGapFixture(input: {
  projectPath: string
  semanticTurnLimit: number
  activationLimit?: number
  predecessorID?: string
  active?: boolean
  label: string
}) {
  const taskID = Identifier.ascending("task")
  const root = await Session.create({ kind: "root", title: `${input.label} root` })
  const orchestrator = await Session.create({
    kind: "orchestrator",
    parentID: root.id,
    title: `${input.label} scheduler`,
  })
  const startedAt = Date.now() - 10_000
  const ingress = Database.immediateTransaction((db) => {
    db.insert(EngineTaskTable)
      .values({
        id: taskID,
        project_id: Instance.project.id,
        session_id: root.id,
        source: "test",
        product_pillar: "code",
        title: input.label,
        request: "Recover an exact decision gap after process loss",
        time_created: startedAt,
      })
      .run()
    return acceptTaskRootIngressInTransaction(db, {
      taskID,
      executionEpoch: 1,
      source: "inline",
      sourceID: `${input.label}-source`,
      inlinePayload: { note: "provider completed before assistant settlement" },
      semanticTurnLimit: input.semanticTurnLimit,
      activationLimit: input.activationLimit ?? 3,
      now: startedAt + 1,
    })
  })
  recordTestProcessIdentity(`${input.label}-dead-owner`, "dead")
  const lease = acquireTaskRootIngressLease({
    ingressID: ingress.id,
    ownerOccurrenceID: `${input.label}-dead-owner`,
    now: startedAt + 2,
    leaseMilliseconds: 60_000,
    assertControlOwnerInTransaction: () => undefined,
  })
  if (!lease.acquired) throw new Error("Expected an expired Task-root lease fixture")
  const control = currentOrchestratorControlMessage(
    { taskCreation: { taskID } }, taskID, ingress.id, input.predecessorID ?? ingress.id,
  )
  if (!control) throw new Error("Expected an initial Task-root control occurrence")
  await Session.persistMessage({
    info: {
      id: control.messageID,
      sessionID: orchestrator.id,
      role: "user",
      author: "orchestrator",
      time: { created: startedAt + 3 },
      agent: "orchestrator",
      model: { providerID: "openai", modelID: "gpt-5.6-terra" },
      extra: control.extra,
    },
    parts: [
      {
        id: control.partID,
        sessionID: orchestrator.id,
        messageID: control.messageID,
        type: "text",
        text: control.text,
        kind: "control",
        source: "system",
      } satisfies Message.TextPart,
    ],
  })
  const assistantID = Identifier.deterministic("message", `task-root-assistant-v1\0${control.messageID}`)
  await Session.updateMessage({
    id: assistantID,
    sessionID: orchestrator.id,
    parentID: control.messageID,
    role: "assistant",
    author: "orchestrator",
    time: { created: startedAt + 4 },
    agent: "orchestrator",
    providerID: "openai",
    modelID: "gpt-5.6-terra",
    path: { cwd: input.projectPath, root: input.projectPath },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
    activationID: lease.activationID,
  })
  const decisionGapStepID = Identifier.ascending("part")
  await Session.updatePart({
    id: decisionGapStepID,
    sessionID: orchestrator.id,
    messageID: assistantID,
    type: "step-finish",
    reason: "stop",
    cost: 0,
    tokens: { input: 1, output: 1, reasoning: 0, total: 2, cache: { read: 0, write: 0 } },
  })
  const providerRequestID = Identifier.ascending("part")
  recordProviderActivityEvent(assistantID, {
    type: "started",
    id: providerRequestID,
    ts: startedAt + 5,
    sessionID: orchestrator.id,
    provider: "openai",
    model: "gpt-5.6-terra",
  })
  recordProviderActivityEvent(assistantID, {
    type: "terminal",
    id: providerRequestID,
    ts: startedAt + 6,
    outcome: "done",
  })
  if (!input.active) {
    Database.use((db) =>
      db
        .update(EngineControlActivationLeaseTable)
        .set({ expires_at: startedAt + 1_000 })
        .where(eq(EngineControlActivationLeaseTable.id, lease.activationID))
        .run(),
    )
  }
  return { taskID, orchestrator, ingress, lease, assistantID, providerRequestID, decisionGapStepID }
}

describe("Task-control reconciliation", () => {
  test("one ingress snapshot keeps its lease and reply together across a peer commit", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { taskID, ingress, assistantID, lease } = await createExpiredDecisionGapFixture({
          projectPath: project.path, semanticTurnLimit: 2, active: true, label: "concurrent-reply",
        })
        // Inspect the fixture inside its first lease, after the provider receipt.
        const now = ingress.time_accepted + 10
        const peer = new SQLite(Database.Path())
        try {
          const active = taskRootIngressDebugProjection(taskID, now)[0]!.projection
          expect(active).toMatchObject({ state: "leased", activationID: lease.activationID })
          const snapshot = projectTaskRootIngress(ingress.id, now, (db, accepted, leases) => {
            peer.transaction(() => {
              peer.run("UPDATE message SET data=json_set(data,'$.time.completed',?,'$.finish','stop'), time_updated=? WHERE id=?", [
                now, now, assistantID,
              ])
              peer.run("UPDATE engine_control_activation_lease SET expires_at=? WHERE id=?", [now, lease.activationID])
            }).immediate()
            return readTaskRootIngressEvidence(db, accepted, leases)
          })
          expect(snapshot).toEqual(active)
          expect(taskRootIngressDebugProjection(taskID, now)[0]!.projection).toEqual({
            state: "resolved", decisionIDs: [assistantID],
          })
        } finally {
          peer.close(true)
        }
      },
    })
  })

  test("reports an unprojectable stored tool request as an ingress evidence fault", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const fixture = await createExpiredDecisionGapFixture({
          projectPath: project.path,
          semanticTurnLimit: 2,
          label: "malformed-tool",
        })
        const data = JSON.stringify({ type: "tool-request", tool: "read", input: {}, time: { start: Date.now() } })
        Database.use((db) => db.run(sql`
          INSERT INTO tool_part_request(id, message_id, data, time_created)
          VALUES (${Identifier.ascending("part")}, ${fixture.assistantID}, ${data}, ${Date.now()})
        `))
        expect(projectTaskRootIngress(fixture.ingress.id, Date.now(), readTaskRootIngressEvidence)).toEqual({
          state: "host_fault",
          reason: "evidence_violation",
        })
      },
    })
  })

  test("reduces a source-backed Question through its immutable Task owner event", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const fixture = await createExpiredDecisionGapFixture({
          projectPath: project.path,
          semanticTurnLimit: 2,
          label: "source-backed-question",
        })
        const occurrenceID = `bus-occurrence:${Identifier.ascending("artifact")}`
        const questionID = Identifier.ascending("question")
        const interactionID = Database.immediateTransaction((db) => {
          const timeCreated = Date.now()
          db.insert(BusPublicationOutboxTable)
            .values({
              occurrence_id: occurrenceID,
              project_id: Instance.project.id,
              directory: project.path,
              event_type: "question.asked",
              properties: {
                id: questionID,
                sessionID: fixture.orchestrator.id,
                questions: [{ header: "Recovery", question: "Choose the recovery action", options: [] }],
                tool: { messageID: fixture.assistantID, callID: "call_source_backed_question" },
                timeCreated,
              },
              time_created: timeCreated,
            })
            .run()
          return insertEngineInteractionRequest(db, {
            taskID: fixture.taskID,
            sessionID: fixture.orchestrator.id,
            externalID: questionID,
            requestType: "question",
            title: "Recovery",
            body: "Choose the recovery action",
            payload: {
              questions: [{ header: "Recovery", question: "Choose the recovery action", options: [] }],
              tool: { messageID: fixture.assistantID, callID: "call_source_backed_question" },
            },
            eventSource: "test.source-backed-question",
            eventSummary: "Recovery",
            timeCreated,
            source: { kind: "bus_question", id: occurrenceID },
          })
        })

        const evidence = Database.use((db) => readTaskRootIngressEvidence(db, fixture.ingress))
        expect({ interactions: evidence.interactions, projection: projectTaskRootIngress(
          fixture.ingress.id,
          Date.now(),
          readTaskRootIngressEvidence,
        ) }).toMatchObject({
          interactions: [{ id: interactionID, assistantMessageID: fixture.assistantID }],
          projection: { state: "waiting", interactionID },
        })
      },
    })
  })

  test("pages only current Project control candidates across retained terminal Task history", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const root = await Session.create({ kind: "root", title: "Project Task frontier root" })
        const startedAt = Date.now()
        const candidateIDs = Database.immediateTransaction((db) => {
          for (let index = 0; index < 70; index += 1) {
            const taskID = Identifier.ascending("task")
            db.insert(EngineTaskTable)
              .values({
                id: taskID,
                project_id: Instance.project.id,
                session_id: root.id,
                source: "test",
                product_pillar: "code",
                title: `retained terminal ${index}`,
                request: "retained history",
                metadata: { actor: "user" },
                time_created: startedAt + index,
              })
              .run()
          }
          return Array.from({ length: 33 }, (_, index) => {
            const taskID = Identifier.ascending("task")
            db.insert(EngineTaskTable)
              .values({
                id: taskID,
                project_id: Instance.project.id,
                session_id: root.id,
                source: "test",
                product_pillar: "code",
                title: `live candidate ${index}`,
                request: "bounded candidate",
                metadata: { actor: "user" },
                time_created: startedAt + 100 + index,
              })
              .run()
            acceptTaskRootIngressInTransaction(db, {
              taskID,
              executionEpoch: 1,
              source: "inline",
              sourceID: `project-frontier-${index}`,
              inlinePayload: { index },
              semanticTurnLimit: 2,
              activationLimit: 2,
              now: startedAt + 101 + index,
            })
            return taskID
          })
        })
        const pages: Array<ReturnType<typeof taskControlProjectFrontierSliceInTransaction>> = []
        let cursor: TaskControlProjectFrontierCursor | undefined
        do {
          const page = Database.use((db) =>
            taskControlProjectFrontierSliceInTransaction(db, {
              projectID: Instance.project.id,
              ...(cursor ? { cursor } : {}),
              perSourceLimit: 8,
            }),
          )
          pages.push(page)
          cursor = page.next
        } while (cursor)
        const restartedFirst = Database.use((db) =>
          taskControlProjectFrontierSliceInTransaction(db, {
            projectID: Instance.project.id,
            perSourceLimit: 8,
          }),
        )
        expect({
          scannedPageSizes: pages.map((page) => page.scannedCount),
          candidatePageSizes: pages.map((page) => page.taskIDs.length),
          candidates: pages.flatMap((page) => page.taskIDs),
          restartedFirst: restartedFirst.taskIDs,
        }).toEqual({
          scannedPageSizes: [8, 8, 8, 8, 1],
          candidatePageSizes: [8, 8, 8, 8, 1],
          candidates: candidateIDs,
          restartedFirst: candidateIDs.slice(0, 8),
        })
      },
    })
  })

  test("acquires with one bounded current-frontier read across retained released ingress history", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const taskID = Identifier.ascending("task")
        const root = await Session.create({ kind: "root", title: "Bounded ingress frontier root" })
        const now = Date.now()
        const history = Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: root.id,
              source: "test",
              product_pillar: "code",
              title: "Bounded ingress frontier",
              request: "Do not reduce settled history while acquiring the next ingress",
              metadata: { actor: "user" },
              time_created: now,
            })
            .run()
          return Array.from({ length: 257 }, (_, index) =>
            acceptTaskRootIngressInTransaction(db, {
              taskID,
              executionEpoch: 1,
              source: "inline",
              sourceID: `settled-${index}`,
              inlinePayload: { index },
              semanticTurnLimit: 2,
              activationLimit: 2,
              now: now + index + 1,
            }),
          )
        })
        const target = Database.immediateTransaction((db) => {
          for (const ingress of history) {
            const reason = "evidence_violation"
            const gateID = Identifier.deterministic(
              "artifact",
              `task-control-operator-gate-v2\0${ingress.id}\0host_fault\0${reason}`,
            )
            recordTaskInfrastructureErrorInTransaction(db, {
              id: gateID,
              taskID,
              component: "task-control",
              operation: "surface-operator-gated-ingress",
              reason: `Task-root ingress ${ingress.id} rests in host_fault (${reason})`,
              context: { ingressID: ingress.id, state: "host_fault", gateReason: reason },
              now: now + 100,
            })
            recordTaskRootIngressDispositionInTransaction(db, {
              taskID,
              ingressID: ingress.id,
              executionEpoch: 1,
              disposition: "operator_abandoned",
              evidenceIDs: [gateID],
              now: now + 101,
            })
          }
          return acceptTaskRootIngressInTransaction(db, {
            taskID,
            executionEpoch: 1,
            source: "inline",
            sourceID: "post-host-fault-target",
            inlinePayload: { kind: "operator_message" },
            semanticTurnLimit: 2,
            activationLimit: 2,
            now: now + 102,
          })
        })
        const currentPriorFrontier = Database.use((db) =>
          taskRootIngressReconciliationPageInTransaction(db, {
            taskID,
            executionEpoch: 1,
            beforeSequence: target.sequence,
            limit: 32,
          }),
        )
        expect(currentPriorFrontier).toEqual({ ingresses: [], scannedCount: 0, next: undefined })
        let evidenceReads = 0
        const acquired = acquireTaskRootIngressLease({
          ingressID: target.id,
          ownerOccurrenceID: "bounded-frontier-owner",
          now: now + 103,
          leaseMilliseconds: 60_000,
          readEvidence: () => {
            evidenceReads += 1
            return {
              turns: [],
              decisions: [],
              decisionGaps: [],
              interactions: [],
              activityRequests: [],
              activityOutcomes: [],
            }
          },
          assertControlOwnerInTransaction: () => undefined,
        })
        expect({ acquired: acquired.acquired, evidenceReads }).toEqual({ acquired: true, evidenceReads: 1 })
      },
    })
  }, 30_000)

  test("rejects a Task-root disposition without exact immutable release evidence", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const fixture = await createExpiredDecisionGapFixture({
          projectPath: project.path,
          semanticTurnLimit: 2,
          active: true,
          label: "invalid-ingress-disposition",
        })
        const ordinary = await completeTool(fixture, "read_task_message", {})
        const question = await completeTool(fixture, "question", { questions: [{ question: "Continue?" }] })
        const mutation = await completeTool(fixture, "manage_task", { action: "add_goal", goal: { title: "More" } })
        const owner = { id: fixture.assistantID, sessionID: fixture.orchestrator.id }
        const cancelled = await commitTaskWait(fixture.taskID, owner, AbortSignal.abort())
        const decision = await commitTaskWait(fixture.taskID, owner)
        const malformedSingle = await completeTool(fixture, "dispatch_agent", {}, JSON.stringify({ kind: "accepted" }))
        const malformedCollection = await completeTool(fixture, "dispatch_agents", {}, JSON.stringify({ members: [{ status: "completed", outcome: { kind: "accepted" } }] }))
        const assistant = (await Session.messages({ sessionID: fixture.orchestrator.id })).find(
          (message) => message.info.id === fixture.assistantID,
        )
        if (!assistant || assistant.info.role !== "assistant") throw new Error("Expected disposition assistant")
        await Session.updateMessage({
          ...assistant.info,
          time: { ...assistant.info.time, completed: Date.now() },
        })
        const control = currentOrchestratorControlMessage(
          { taskCreation: { taskID: fixture.taskID } },
          fixture.taskID,
          fixture.ingress.id,
          fixture.ingress.id,
        )!
        const exactOccurrence = {
          assistant_message_id: fixture.assistantID,
          control_message_id: control.messageID,
          predecessor_id: fixture.ingress.id,
          activation_id: fixture.lease.activationID,
        }
        const persistedControl = (await Session.messages({ sessionID: fixture.orchestrator.id })).find(
          (message) => message.info.id === control.messageID,
        )
        if (!persistedControl || persistedControl.info.role !== "user") {
          throw new Error("Expected the exact persisted Task-root control Message")
        }
        const arbitraryControlID = Identifier.ascending("message")
        const { id: _controlID, orderKey: _controlOrder, ...controlPayload } = persistedControl.info
        await Session.updateMessage({
          ...controlPayload,
          id: arbitraryControlID,
          time: { ...controlPayload.time, created: controlPayload.time.created + 1 },
        })
        const insertDisposition = (
          evidenceIDs: string[],
          options?: {
            decisionOccurrence?: Record<string, unknown>
            executionEpoch?: number
            ingressID?: string
            timeCreated?: number
          },
        ) =>
          Database.immediateTransaction((db) =>
            insertEngineArtifact(db, {
              id: Identifier.ascending("artifact"),
              taskID: fixture.taskID,
              kind: "task_root_ingress_disposition",
              label: "invalid-ingress-disposition",
              payload: {
                task_id: fixture.taskID,
                ingress_id: options?.ingressID ?? fixture.ingress.id,
                execution_epoch: options?.executionEpoch ?? 1,
                disposition: "resolved",
                evidence_ids: evidenceIDs,
                decision_occurrence: options?.decisionOccurrence ?? exactOccurrence,
                time_created: options?.timeCreated ?? Date.now(),
              },
              timeCreated: Date.now(),
            }),
          )
        for (const invalidEvidence of [["missing_tool_part"], [ordinary], [question], [mutation], [cancelled], [malformedSingle], [malformedCollection]]) {
          expect(() => insertDisposition(invalidEvidence)).toThrow(
            "engine_artifact: Task-root ingress disposition requires exact immutable release evidence",
          )
        }
        for (const invalidOccurrence of [
          { ...exactOccurrence, assistant_message_id: "msg_wrong_assistant" },
          { ...exactOccurrence, control_message_id: "msg_wrong_control" },
          { ...exactOccurrence, control_message_id: arbitraryControlID },
          { ...exactOccurrence, predecessor_id: "ingress_wrong_predecessor" },
          { ...exactOccurrence, predecessor_id: `${fixture.ingress.id}\u00a0` },
          { ...exactOccurrence, predecessor_id: `${fixture.ingress.id}\t` },
          { ...exactOccurrence, predecessor_id: `${fixture.ingress.id}\r\n` },
          { ...exactOccurrence, predecessor_id: fixture.ingress.id.replace("_h", "__") },
          { ...exactOccurrence, activation_id: "activation_wrong" },
          {
            assistant_message_id: exactOccurrence.assistant_message_id,
            control_message_id: exactOccurrence.control_message_id,
            activation_id: exactOccurrence.activation_id,
          },
        ]) {
          expect(() =>
            insertDisposition([decision], { decisionOccurrence: invalidOccurrence }),
          ).toThrow("engine_artifact: Task-root ingress disposition requires exact immutable release evidence")
        }
        expect(() => insertDisposition([decision], { timeCreated: 1.5 })).toThrow(
          "engine_artifact: Task-root ingress disposition requires exact immutable release evidence",
        )
        expect(() =>
          insertDisposition([decision], {
            timeCreated: Number.MAX_SAFE_INTEGER + 1,
          }),
        ).toThrow("engine_artifact: Task-root ingress disposition requires exact immutable release evidence")
        expect(() =>
          insertDisposition([decision], {
            executionEpoch: Number.MAX_SAFE_INTEGER + 1,
          }),
        ).toThrow("engine_artifact: Task-root ingress disposition requires exact immutable release evidence")
        for (const ingressID of [
          `${fixture.ingress.id}\u00a0`,
          `${fixture.ingress.id}\t`,
          `${fixture.ingress.id}\r\n`,
          fixture.ingress.id.replace("_h", "__"),
        ]) {
          expect(() => insertDisposition([decision], { ingressID })).toThrow(
            "engine_artifact: Task-root ingress disposition requires exact immutable release evidence",
          )
        }
        insertDisposition([decision], { timeCreated: Number.MAX_SAFE_INTEGER })
        const disposition = Database.use((db) =>
          db
            .select({ id: EngineArtifactTable.id })
            .from(EngineArtifactTable)
            .where(eq(EngineArtifactTable.kind, "task_root_ingress_disposition"))
            .get(),
        )!
        expect(() =>
          Database.use((db) => db.delete(EngineArtifactTable).where(eq(EngineArtifactTable.id, disposition.id)).run()),
        ).toThrow("engine_artifact: scheduling settlement or disposition is immutable until Task retention")
        expect(() =>
          Database.use((db) =>
            db
              .update(MessageTable)
              .set({ data: sql`json_set(${MessageTable.data}, '$.author', 'drift')` })
              .where(eq(MessageTable.id, control.messageID))
              .run(),
          ),
        ).toThrow("message: Task-root disposition control lineage is immutable")
        expect(() =>
          Database.use((db) =>
            db
              .delete(EngineControlActivationLeaseTable)
              .where(eq(EngineControlActivationLeaseTable.id, fixture.lease.activationID))
              .run(),
          ),
        ).toThrow("engine_control_activation_lease: disposition causal identity is immutable until Task retention")
        Database.immediateTransaction((db) =>
          db.delete(EngineTaskTable).where(eq(EngineTaskTable.id, fixture.taskID)).run(),
        )
        expect(
          Database.use((db) =>
            db
              .select({ id: EngineArtifactTable.id })
              .from(EngineArtifactTable)
              .where(eq(EngineArtifactTable.id, disposition.id))
              .get(),
          ),
        ).toBeUndefined()
      },
    })
  })

  test("rejects a self-consistent Task-root control occurrence with non-canonical identity bytes", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const fixture = await createExpiredDecisionGapFixture({
          projectPath: project.path,
          semanticTurnLimit: 2,
          label: "non-canonical-control-identity",
        })
        const occurrence = Database.immediateTransaction((db) => {
          const ingress = acceptTaskRootIngressInTransaction(db, {
            taskID: fixture.taskID,
            executionEpoch: 1,
            source: "inline",
            sourceID: "non-canonical-control-ingress",
            inlinePayload: { purpose: "prove exact control identity bytes" },
            semanticTurnLimit: 2,
            activationLimit: 2,
            now: Date.now(),
          })
          const activationID = Identifier.ascending("activity")
          db.insert(EngineControlActivationLeaseTable)
            .values({
              id: activationID,
              target: "task_root_ingress",
              target_id: ingress.id,
              owner_occurrence_id: "runtime:non-canonical-control",
              time_activated: Date.now(),
              expires_at: Date.now() + 60_000,
            })
            .run()
          return { ingress, activationID }
        })
        const canonical = currentOrchestratorControlMessage(
          { taskCreation: { taskID: fixture.taskID } },
          fixture.taskID,
          occurrence.ingress.id,
          occurrence.ingress.id,
        )!
        const predecessorID = `${occurrence.ingress.id} `
        const controlMessageID = `msg_task-root-control_${occurrence.ingress.id}_${predecessorID}`
        await Session.persistMessage({
          info: {
            id: controlMessageID,
            sessionID: fixture.orchestrator.id,
            role: "user",
            author: "orchestrator",
            agent: "orchestrator",
            model: { providerID: "test", modelID: "test" },
            time: { created: Date.now() },
            extra: {
              ...canonical.extra,
              orchestrator_control_ingress: {
                ...canonical.extra.orchestrator_control_ingress,
                predecessor_id: predecessorID,
              },
            },
          },
          parts: [],
        })
        const assistantID = Identifier.ascending("message")
        const assistantData = {
          parentID: controlMessageID,
          role: "assistant",
          author: "orchestrator",
          agent: "orchestrator",
          providerID: "test",
          modelID: "test",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
          time: { created: Date.now() },
          activationID: occurrence.activationID,
        } as const
        Database.immediateTransaction((db) =>
          db
            .insert(MessageTable)
            .values({
              id: assistantID,
              session_id: fixture.orchestrator.id,
              time_created: assistantData.time.created,
              data: assistantData,
            })
            .run(),
        )
        const requestID = Identifier.ascending("part")
        const requestStartedAt = Date.now()
        Database.immediateTransaction((db) => {
          db.insert(ToolPartRequestTable)
            .values({
              id: requestID,
              message_id: assistantID,
              data: {
                type: "tool-request",
                callID: Identifier.ascending("call"),
                tool: "dispatch_agent",
                input: { target: "base-developer" },
                time: { start: requestStartedAt },
              },
              time_created: requestStartedAt,
            })
            .run()
          db.insert(ToolPartOutcomeTable)
            .values({
              id: Identifier.ascending("part"),
              request_part_id: requestID,
              data: {
                outcome: "completed",
                output: "accepted",
                title: "Dispatch Agent",
                metadata: {},
                time: { end: Math.max(Date.now(), requestStartedAt + 1) },
              },
              time_created: Date.now(),
            })
            .run()
        })
        Database.immediateTransaction((db) =>
          db
            .update(MessageTable)
            .set({ data: { ...assistantData, time: { ...assistantData.time, completed: Date.now() } } })
            .where(eq(MessageTable.id, assistantID))
            .run(),
        )
        expect(() =>
          Database.immediateTransaction((db) =>
            insertEngineArtifact(db, {
              id: Identifier.ascending("artifact"),
              taskID: fixture.taskID,
              kind: "task_root_ingress_disposition",
              label: "non-canonical-control-identity",
              payload: {
                task_id: fixture.taskID,
                ingress_id: occurrence.ingress.id,
                execution_epoch: 1,
                disposition: "resolved",
                evidence_ids: [requestID],
                decision_occurrence: {
                  assistant_message_id: assistantID,
                  control_message_id: controlMessageID,
                  predecessor_id: predecessorID,
                  activation_id: occurrence.activationID,
                },
                time_created: Date.now(),
              },
              timeCreated: Date.now(),
            }),
          ),
        ).toThrow("engine_artifact: Task-root ingress disposition requires exact immutable release evidence")
      },
    })
  })

  test("rejects a resolved receipt when a completed decision sibling has malformed input", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const fixture = await createExpiredDecisionGapFixture({
          projectPath: project.path,
          semanticTurnLimit: 2,
          active: true,
          label: "malformed-decision-sibling",
        })
        const valid = await completeTool(fixture, "dispatch_agent", { agent: "base-researcher" })
        await completeTool(fixture, "respond_agent_coordination", { decision: "not-a-decision" })
        const assistant = (await Session.messages({ sessionID: fixture.orchestrator.id })).find(
          (message) => message.info.id === fixture.assistantID,
        )
        if (!assistant || assistant.info.role !== "assistant") throw new Error("Expected malformed sibling assistant")
        await Session.updateMessage({ ...assistant.info, time: { ...assistant.info.time, completed: Date.now() } })
        const control = currentOrchestratorControlMessage(
          { taskCreation: { taskID: fixture.taskID } },
          fixture.taskID,
          fixture.ingress.id,
          fixture.ingress.id,
        )!
        expect(() =>
          Database.immediateTransaction((db) =>
            insertEngineArtifact(db, {
              id: Identifier.ascending("artifact"),
              taskID: fixture.taskID,
              kind: "task_root_ingress_disposition",
              label: "malformed-decision-sibling",
              payload: {
                task_id: fixture.taskID,
                ingress_id: fixture.ingress.id,
                execution_epoch: 1,
                disposition: "resolved",
                evidence_ids: [valid],
                decision_occurrence: {
                  assistant_message_id: fixture.assistantID,
                  control_message_id: control.messageID,
                  predecessor_id: fixture.ingress.id,
                  activation_id: fixture.lease.activationID,
                },
                time_created: Date.now(),
              },
              timeCreated: Date.now(),
            }),
          ),
        ).toThrow("engine_artifact: Task-root ingress disposition requires exact immutable release evidence")
      },
    })
  })

  test("abandons a surfaced Host fault so repaired old evidence cannot execute after its successor", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const fixture = await createExpiredDecisionGapFixture({
          projectPath: project.path,
          semanticTurnLimit: 2,
          label: "host-fault-ordering",
        })
        const assistant = (await Session.messages({ sessionID: fixture.orchestrator.id })).find(
          (message) => message.info.id === fixture.assistantID,
        )
        if (!assistant || assistant.info.role !== "assistant") throw new Error("Expected Host-fault assistant")
        await Session.updateMessage({ ...assistant.info, time: { ...assistant.info.time, completed: Date.now() } })
        const interactionIDs = Database.immediateTransaction((db) =>
          ["first", "second"].map((label) =>
            insertEngineInteractionRequest(db, {
              taskID: fixture.taskID,
              sessionID: fixture.orchestrator.id,
              externalID: `host-fault-ordering-${label}`,
              requestType: "question",
              title: label,
              body: label,
              payload: { tool: { messageID: fixture.assistantID } },
              eventSource: "test.host-fault-ordering",
              eventSummary: label,
              timeCreated: Date.now(),
            }),
          ),
        )
        const successor = Database.immediateTransaction((db) =>
          acceptTaskRootIngressInTransaction(db, {
            taskID: fixture.taskID,
            executionEpoch: 1,
            source: "inline",
            sourceID: "host-fault-successor",
            inlinePayload: { note: "successor" },
            semanticTurnLimit: 2,
            activationLimit: 2,
            now: Date.now(),
          }),
        )
        const activated: string[] = []
        using _runner = TaskControlTestHooks.replaceTaskIngressRunner({
          runner: async ({ wakeID }) => {
            if (wakeID) activated.push(wakeID)
            return {}
          },
        })
        // Keep the original page while a second writer commits abandonment.
        const page = Dispositions.taskRootIngressReconciliationPageInTransaction
        using stalePage = spyOn(Dispositions, "taskRootIngressReconciliationPageInTransaction").mockImplementationOnce((db, input) => {
          const read = page(db, input)
          const now = Date.now()
          const projection = projectTaskRootIngress(fixture.ingress.id, now, readTaskRootIngressEvidence)
          expect(surfaceOperatorGatedTaskRootIngress({
            taskID: fixture.taskID, ingressID: fixture.ingress.id, projection, now,
          })).toBe(true)
          return read
        })
        await TaskControlTestHooks.scanTaskControlPlane(fixture.taskID, { pass: 0 })
        expect(activated).toEqual([successor.id])
        const abandoned = Database.use((db) =>
          db
            .select({ payload: EngineArtifactTable.payload })
            .from(EngineArtifactTable)
            .where(
              and(
                eq(EngineArtifactTable.task_id, fixture.taskID),
                eq(EngineArtifactTable.kind, "task_root_ingress_disposition"),
              ),
            )
            .get(),
        )
        Database.immediateTransaction((db) => {
          for (const interactionID of interactionIDs) {
            const row = db
              .select()
              .from(EngineInteractionRequestTable)
              .where(eq(EngineInteractionRequestTable.id, interactionID))
              .get()!
            resolveEngineInteractionRequest(db, {
              row: projectInteractionRowInTransaction(db, row),
              status: "answered",
              response: { answer: "repaired" },
              eventSource: "test.host-fault-ordering",
              timeResolved: Date.now(),
            })
          }
        })
        const owner = resolveGoalOwner({ kind: "task", id: fixture.taskID })
        createContinuousGoal(owner, { requestID: "recover-abandoned", objective: "Recover task delivery" }, "user")
        expect(await reconcileContinuousGoal(owner)).toBe("waiting")
        const repairedProjection = projectTaskRootIngress(fixture.ingress.id, Date.now(), readTaskRootIngressEvidence)
        const stalePageAcquire = acquireTaskRootIngressLease({
          ingressID: fixture.ingress.id,
          ownerOccurrenceID: "runtime:stale-page-owner",
          now: Date.now(),
          leaseMilliseconds: 1_000,
          readEvidence: readTaskRootIngressEvidence,
          assertControlOwnerInTransaction: () => undefined,
        })
        await reconcileTaskControlPlane(fixture.taskID)
        expect({ abandoned: abandoned?.payload, activated, repairedProjection, stalePageAcquire }).toMatchObject({
          abandoned: {
            ingress_id: fixture.ingress.id,
            disposition: "operator_abandoned",
          },
          activated: [successor.id],
          repairedProjection: { state: "operator_abandoned" },
          stalePageAcquire: { acquired: false, projection: { state: "operator_abandoned" } },
        })
      },
    })
  })

  test("resolves a visible no-action answer once and advances the FIFO to the next ingress", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const taskID = Identifier.ascending("task")
        const root = await Session.create({ kind: "root", title: "No-action reconciliation" })
        const orchestrator = await Session.create({
          kind: "orchestrator",
          parentID: root.id,
          title: "No-action scheduler",
        })
        const now = Date.now()
        const [first, second] = Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: root.id,
              source: "test",
              product_pillar: "code",
              title: "No-action FIFO",
              request: "Answer status, settle, then process the next ingress",
              time_created: now,
            })
            .run()
          return ["status", "next"].map((sourceID, index) =>
            acceptTaskRootIngressInTransaction(db, {
              taskID,
              executionEpoch: 1,
              source: "inline",
              sourceID,
              inlinePayload: { note: sourceID },
              semanticTurnLimit: 3,
              activationLimit: 4,
              now: now + index + 1,
            }),
          )
        })

        const activatedIngresses: string[] = []
        let waitID: string | undefined
        using _runner = TaskControlTestHooks.replaceTaskIngressRunner({
          runner: async ({ event, wakeID, activationID, predecessorID }) => {
            if (!event || !wakeID || !activationID || !predecessorID)
              throw new Error("Missing exact activation identity")
            activatedIngresses.push(wakeID)
            const control = currentOrchestratorControlMessage(event, taskID, wakeID, predecessorID)
            if (!control) throw new Error("Expected an Orchestrator control occurrence")
            await Session.persistMessage({
              info: {
                id: control.messageID,
                sessionID: orchestrator.id,
                role: "user",
                author: "orchestrator",
                time: { created: Date.now() },
                agent: "orchestrator",
                model: { providerID: "openai", modelID: "gpt-5.6-terra" },
                extra: control.extra,
              },
              parts: [
                {
                  id: control.partID,
                  sessionID: orchestrator.id,
                  messageID: control.messageID,
                  type: "text",
                  text: control.text,
                  kind: "control",
                  source: "system",
                } satisfies Message.TextPart,
              ],
            })
            const assistant = await Session.updateMessage({
              id: Identifier.ascending("message"),
              sessionID: orchestrator.id,
              parentID: control.messageID,
              role: "assistant",
              author: "orchestrator",
              time: { created: Date.now() },
              agent: "orchestrator",
              providerID: "openai",
              modelID: "gpt-5.6-terra",
              path: { cwd: project.path, root: project.path },
              cost: 0,
              tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
              finish: "tool-calls",
              activationID,
            })
            if (assistant.role !== "assistant") throw new Error("Expected the active assistant")
            if (wakeID === first.id) {
              await Session.updatePart({
                id: Identifier.ascending("part"),
                sessionID: orchestrator.id,
                messageID: assistant.id,
                type: "text",
                text: "The current workers are healthy; no new frontier is ready.",
                time: { start: Date.now(), end: Date.now() },
              })
            } else {
              waitID = await commitTaskWait(taskID, assistant)
            }
            await Session.updateMessage({
              ...assistant,
              finish: wakeID === first.id ? "stop" : "tool-calls",
              time: { ...assistant.time, completed: Date.now() },
            })
            return { finalMessageID: assistant.id }
          },
        })

        expect(await reconcileTaskControlPlane(taskID)).toBe(2)
        expect(await reconcileTaskControlPlane(taskID)).toBe(0)
        const firstEvidence = Database.use((db) => readTaskRootIngressEvidence(db, first))
        const debug = taskRootIngressDebugProjection(taskID)
        const dispositions = Database.use((db) =>
          db
            .select()
            .from(EngineArtifactTable)
            .where(eq(EngineArtifactTable.kind, "task_root_ingress_disposition"))
            .all(),
        )
        if (!waitID) throw new Error("Expected the second ingress to register its wait")
        expect(taskRootIngressContinuationFrontier(taskID)).toBe(second.id)
        const owner = resolveGoalOwner({ kind: "task", id: taskID })
        createContinuousGoal(owner, { requestID: "ordered-wait", objective: "Follow worker progress" }, "user")
        expect(await reconcileContinuousGoal(owner)).toBe("waiting")
        expect({
          activatedIngresses,
          firstProjection: projectTaskRootIngress(first.id, Date.now(), readTaskRootIngressEvidence),
          firstDecisions: firstEvidence.decisions.map((decision) => decision.command),
          firstTurns: firstEvidence.turns.map((turn) => turn.id),
          secondProjection: projectTaskRootIngress(second.id, Date.now(), readTaskRootIngressEvidence),
          dispositions: dispositions.map((artifact) => artifact.payload),
          debug: debug.map((entry) => ({
            ingressID: entry.ingressID,
            source: entry.source,
            activationCount: entry.activations.length,
            commands: entry.decisions.map((decision) => decision.command),
            state: entry.projection.state,
          })),
        }).toEqual({
          activatedIngresses: [first.id, second.id],
          firstProjection: { state: "resolved", decisionIDs: [expect.any(String)] },
          firstDecisions: [],
          firstTurns: [expect.any(String)],
          secondProjection: { state: "resolved", decisionIDs: [waitID] },
          dispositions: expect.arrayContaining([
            expect.objectContaining({ ingress_id: first.id, disposition: "resolved" }),
            expect.objectContaining({ ingress_id: second.id, disposition: "resolved" }),
          ]),
          debug: [
            {
              ingressID: first.id,
              source: "inline",
              activationCount: 1,
              commands: [],
              state: "resolved",
            },
            {
              ingressID: second.id,
              source: "inline",
              activationCount: 1,
              commands: ["wait"],
              state: "resolved",
            },
          ],
        })
      },
    })
  })

  test("a valid control identity with a disconnected predecessor projects an evidence fault", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const fixture = await createExpiredDecisionGapFixture({
        projectPath: project.path, semanticTurnLimit: 2, label: "Disconnected retry",
        predecessorID: Identifier.ascending("message"),
      })
      expect(projectTaskRootIngress(fixture.ingress.id, Date.now(), readTaskRootIngressEvidence))
        .toEqual({ state: "host_fault", reason: "evidence_violation" })
    } })
  })

  test("continues two interrupted turns in predecessor order across a clock rollback and resolves the exact decision", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const taskID = Identifier.ascending("task")
        const root = await Session.create({ kind: "root", title: "Fact-reduced continuation" })
        const orchestrator = await Session.create({
          kind: "orchestrator",
          parentID: root.id,
          title: "Fact-reduced continuation scheduler",
        })
        const now = Date.now()
        const ingress = Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: root.id,
              source: "test",
              product_pillar: "code",
              title: "Fact-reduced continuation",
              request: "Continue the same ingress until a decision exists",
              time_created: now,
            })
            .run()
          return acceptTaskRootIngressInTransaction(db, {
            taskID,
            executionEpoch: 1,
            source: "inline",
            sourceID: "continuation-source",
            inlinePayload: { note: "decide once" },
            semanticTurnLimit: 3,
            activationLimit: 4,
            now,
          })
        })

        let decisionID: string | undefined
        const calls: Array<{ activationID: string; predecessorID: string; assistantID: string }> = []
        using _runner = TaskControlTestHooks.replaceTaskIngressRunner({
          runner: async ({ event, wakeID, activationID, predecessorID }) => {
            if (!event || !wakeID || !activationID || !predecessorID)
              throw new Error("Missing exact activation identity")
            const control = currentOrchestratorControlMessage(event, taskID, wakeID, predecessorID)
            if (!control) throw new Error("Expected an Orchestrator control occurrence")
            await Session.persistMessage({
              info: {
                id: control.messageID,
                sessionID: orchestrator.id,
                role: "user",
                author: "orchestrator",
                time: { created: Date.now() },
                agent: "orchestrator",
                model: { providerID: "openai", modelID: "gpt-5.6-terra" },
                extra: control.extra,
              },
              parts: [
                {
                  id: control.partID,
                  sessionID: orchestrator.id,
                  messageID: control.messageID,
                  type: "text",
                  text: control.text,
                  kind: "control",
                  source: "system",
                } satisfies Message.TextPart,
              ],
            })
            const assistantInput: Message.Assistant = {
              id: Identifier.ascending("message"),
              sessionID: orchestrator.id,
              parentID: control.messageID,
              role: "assistant",
              author: "orchestrator",
              // The second failure is causally later even though its recorded clock went back.
              time: calls.length < 2
                ? { created: now + 100 - calls.length * 50, completed: now + 101 - calls.length * 50 }
                : { created: Date.now() },
              agent: "orchestrator",
              providerID: "openai",
              modelID: "gpt-5.6-terra",
              path: { cwd: project.path, root: project.path },
              cost: 0,
              tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
              finish: calls.length < 2 ? "error" : "tool-calls",
              activationID,
            }
            const assistant = await Session.updateMessage(assistantInput)
            if (assistant.role !== "assistant") throw new Error("Expected a retry assistant")
            calls.push({ activationID, predecessorID, assistantID: assistant.id })
            if (calls.length <= 2) return { finalMessageID: assistant.id }
            decisionID = await commitTaskWait(taskID, assistant)
            await Session.updateMessage({
              ...assistant,
              finish: "tool-calls",
              time: { ...assistant.time, completed: Date.now() },
            })
            return { finalMessageID: assistant.id }
          },
        })

        expect(await reconcileTaskControlPlane(taskID)).toBe(3)
        if (!decisionID) throw new Error("Expected the retry to register its wait")

        const leases = Database.use((db) =>
          db
            .select()
            .from(EngineControlActivationLeaseTable)
            .where(eq(EngineControlActivationLeaseTable.target_id, ingress.id))
            .orderBy(asc(EngineControlActivationLeaseTable.time_activated), asc(EngineControlActivationLeaseTable.id))
            .all(),
        )
        expect({
          ingresses: listTaskRootIngresses(taskID, 1).map((row) => row.id),
          predecessors: calls.map((call) => call.predecessorID),
          activations: calls.map((call) => call.activationID),
          leaseIDs: leases.map((lease) => lease.id),
          projection: projectTaskRootIngress(ingress.id, Date.now(), readTaskRootIngressEvidence),
        }).toEqual({
          ingresses: [ingress.id],
          predecessors: [ingress.id, calls[0]!.assistantID, calls[1]!.assistantID],
          activations: leases.map((lease) => lease.id),
          leaseIDs: leases.map((lease) => lease.id),
          projection: { state: "resolved", decisionIDs: [decisionID] },
        })
      },
    })
  })

  test("concurrent reconcilers terminalize one crashed assistant before one successor physical activation", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const fixture = await createExpiredDecisionGapFixture({
          projectPath: project.path,
          semanticTurnLimit: 2,
          label: "recover-below-limit",
        })
        let successor:
          | { activationID: string; predecessorID: string; controlID: string; assistantID: string }
          | undefined
        using _runner = TaskControlTestHooks.replaceTaskIngressRunner({
          runner: async ({ event, wakeID, activationID, predecessorID }) => {
            if (!event || !wakeID || !activationID || !predecessorID) {
              throw new Error("Missing recovered activation identity")
            }
            const control = currentOrchestratorControlMessage(event, fixture.taskID, wakeID, predecessorID)
            if (!control) throw new Error("Expected a successor Task-root control occurrence")
            await Session.persistMessage({
              info: {
                id: control.messageID,
                sessionID: fixture.orchestrator.id,
                role: "user",
                author: "orchestrator",
                time: { created: Date.now() },
                agent: "orchestrator",
                model: { providerID: "openai", modelID: "gpt-5.6-terra" },
                extra: control.extra,
              },
              parts: [
                {
                  id: control.partID,
                  sessionID: fixture.orchestrator.id,
                  messageID: control.messageID,
                  type: "text",
                  text: control.text,
                  kind: "control",
                  source: "system",
                } satisfies Message.TextPart,
              ],
            })
            const assistantID = Identifier.deterministic("message", `task-root-assistant-v1\0${control.messageID}`)
            const assistant = await Session.updateMessage({
              id: assistantID,
              sessionID: fixture.orchestrator.id,
              parentID: control.messageID,
              role: "assistant",
              author: "orchestrator",
              time: { created: Date.now() },
              agent: "orchestrator",
              providerID: "openai",
              modelID: "gpt-5.6-terra",
              path: { cwd: project.path, root: project.path },
              cost: 0,
              tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
              finish: "tool-calls",
              activationID,
            })
            if (assistant.role !== "assistant") throw new Error("Expected a successor assistant")
            const request = await Session.updatePart({
              id: Identifier.ascending("part"),
              sessionID: fixture.orchestrator.id,
              messageID: assistant.id,
              type: "tool",
              callID: "call_recovered_manage_task",
              tool: "manage_task",
              state: { status: "running", input: { action: "inspect" }, time: { start: Date.now() } },
            })
            if (request.type !== "tool" || request.state.status !== "running") throw new Error("Expected successor tool")
            const providerID = Identifier.ascending("part")
            recordProviderActivityEvent(assistant.id, {
              type: "started", id: providerID, ts: Date.now(), sessionID: assistant.sessionID,
              provider: assistant.providerID, model: assistant.modelID,
            })
            const pending = Database.use((db) => readTaskRootIngressEvidence(db, fixture.ingress))
            expect(pending.activityRequests.filter((item) => item.activationID === activationID)).toEqual(
              [request.id, providerID].map((id) => ({
                id, activationID, assistantMessageID: assistant.id, idempotency: "query_required",
              })),
            )
            expect(pending.activityOutcomes.map((item) => item.requestID)).toEqual([fixture.providerRequestID])
            recordProviderActivityEvent(assistant.id, { type: "terminal", id: providerID, ts: Date.now(), outcome: "done" })
            await Session.updatePart({
              ...request,
              state: {
                status: "completed",
                input: { action: "inspect" },
                output: "recovered decision committed",
                title: "Manage Task",
                metadata: {},
                time: { start: request.state.time.start, end: Math.max(Date.now(), request.state.time.start + 1) },
              },
            })
            await Session.updateMessage({
              ...assistant,
              finish: "stop",
              time: { ...assistant.time, completed: Date.now() },
            })
            successor = { activationID, predecessorID, controlID: control.messageID, assistantID }
            return { finalMessageID: assistant.id }
          },
        })

        const recoveryResults = await Promise.all([
          reconcileTaskControlPlane(fixture.taskID),
          reconcileTaskControlPlane(fixture.taskID),
        ])
        const sessionMessages = await Session.messages({ sessionID: fixture.orchestrator.id })
        const oldAssistant = sessionMessages.find((message) => message.info.id === fixture.assistantID)
        const assistantIDs = sessionMessages.flatMap((message) =>
          message.info.role === "assistant" ? [message.info.id] : [],
        )
        const controlIDs = sessionMessages.flatMap((message) => {
          if (message.info.role !== "user") return []
          const control = message.info.extra?.orchestrator_control_ingress
          return control?.ingress_id === fixture.ingress.id ? [message.info.id] : []
        })
        const evidence = Database.use((db) => readTaskRootIngressEvidence(db, fixture.ingress))
        const leases = Database.use((db) =>
          db
            .select()
            .from(EngineControlActivationLeaseTable)
            .where(eq(EngineControlActivationLeaseTable.target_id, fixture.ingress.id))
            .orderBy(asc(EngineControlActivationLeaseTable.time_activated), asc(EngineControlActivationLeaseTable.id))
            .all(),
        )
        const expectedSuccessorControl = currentOrchestratorControlMessage(
          { taskCreation: { taskID: fixture.taskID } },
          fixture.taskID,
          fixture.ingress.id,
          fixture.assistantID,
        )!
        expect({
          recoveryResults: recoveryResults.toSorted(),
          oldBoundary: oldAssistant?.info.role === "assistant" ? oldAssistant.info.finish : undefined,
          oldError: oldAssistant?.info.role === "assistant" ? oldAssistant.info.error?.name : undefined,
          oldErrorMessage:
            oldAssistant?.info.role === "assistant" && oldAssistant.info.error?.name === "UnknownError"
              ? oldAssistant.info.error.data.message
              : undefined,
          oldCompleted: oldAssistant?.info.role === "assistant" ? oldAssistant.info.time.completed : undefined,
          successor,
          assistantIDs,
          controlIDs,
          leaseIDs: leases.map((lease) => lease.id),
          activity: {
            requestCount: evidence.activityRequests.length,
            outcomes: evidence.activityOutcomes.map((outcome) => outcome.outcome).toSorted(),
          },
          projection: projectTaskRootIngress(fixture.ingress.id, Date.now(), readTaskRootIngressEvidence),
        }).toEqual({
          recoveryResults: [0, 1],
          oldBoundary: "error",
          oldError: "ProcessExecutionInterruptedError",
          oldErrorMessage: undefined,
          oldCompleted: expect.any(Number),
          successor: {
            activationID: leases[1]!.id,
            predecessorID: fixture.assistantID,
            controlID: expectedSuccessorControl.messageID,
            assistantID: Identifier.deterministic(
              "message",
              `task-root-assistant-v1\0${expectedSuccessorControl.messageID}`,
            ),
          },
          assistantIDs: [
            fixture.assistantID,
            Identifier.deterministic("message", `task-root-assistant-v1\0${expectedSuccessorControl.messageID}`),
          ],
          controlIDs: [
            currentOrchestratorControlMessage(
              { taskCreation: { taskID: fixture.taskID } },
              fixture.taskID,
              fixture.ingress.id,
              fixture.ingress.id,
            )!.messageID,
            expectedSuccessorControl.messageID,
          ],
          leaseIDs: [fixture.lease.activationID, leases[1]!.id],
          activity: { requestCount: 3, outcomes: ["completed", "completed", "completed"] },
          projection: { state: "resolved", decisionIDs: [expect.any(String)] },
        })
      },
    })
  })

  test("terminalizes a crashed assistant at the activation limit and converges exhausted", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const fixture = await createExpiredDecisionGapFixture({
          projectPath: project.path,
          semanticTurnLimit: 1,
          activationLimit: 1,
          label: "recover-at-limit",
        })
        using _runner = TaskControlTestHooks.replaceTaskIngressRunner({
          runner: async () => {
            throw new Error("An exhausted crash recovery must not start another Provider activation")
          },
        })

        {
          using _failedSurface = TaskControlTestHooks.replaceOperatorGateWriter(() => {
            throw new Error("injected operator-gate persistence failure")
          })
          const now = Date.now()
          const dueAt = now + 500
          using wait = spyOn(TaskWait, "listCurrentTaskWaitsInTransaction").mockReturnValue([{
            taskID: fixture.taskID, executionEpoch: 1, id: "wait-before-exhaustion", reason: "earlier wait",
            status: "scheduled", timeCreated: now, dueAt,
          }])
          expect(await TaskControlTestHooks.scanTaskControlPlane(fixture.taskID, { pass: 0 })).toMatchObject({
            activated: 0, wakeAt: dueAt,
          })
        }
        expect(
          Database.use((db) =>
            db
              .select()
              .from(EngineArtifactTable)
              .where(eq(EngineArtifactTable.task_id, fixture.taskID))
              .all()
              .filter(
                (artifact) =>
                  artifact.kind === "task-infrastructure-error" &&
                  (artifact.payload as { operation?: string }).operation === "surface-operator-gated-ingress",
              ),
          ),
        ).toHaveLength(0)
        expect(await reconcileTaskControlPlane(fixture.taskID)).toBe(0)
        const oldAssistant = (await Session.messages({ sessionID: fixture.orchestrator.id })).find(
          (message) => message.info.id === fixture.assistantID,
        )
        const evidence = Database.use((db) => readTaskRootIngressEvidence(db, fixture.ingress))
        const debug = taskRootIngressDebugProjection(fixture.taskID)[0]
        const leases = Database.use((db) =>
          db
            .select()
            .from(EngineControlActivationLeaseTable)
            .where(eq(EngineControlActivationLeaseTable.target_id, fixture.ingress.id))
            .all(),
        )
        const exhaustedDisposition = Database.use((db) =>
          db
            .select({ payload: EngineArtifactTable.payload })
            .from(EngineArtifactTable)
            .where(eq(EngineArtifactTable.kind, "task_root_ingress_disposition"))
            .get(),
        )
        const gateID = (exhaustedDisposition?.payload as { evidence_ids?: string[] } | undefined)?.evidence_ids?.[0]
        if (!gateID) throw new Error("Expected exhausted disposition gate evidence")
        expect(() =>
          Database.use((db) =>
            db.update(EngineArtifactTable).set({ label: "drift" }).where(eq(EngineArtifactTable.id, gateID)).run(),
          ),
        ).toThrow()
        expect(() =>
          Database.use((db) => db.delete(EngineArtifactTable).where(eq(EngineArtifactTable.id, gateID)).run()),
        ).toThrow("engine_artifact: scheduling disposition evidence is immutable until Task retention")
        expect({
          oldBoundary: oldAssistant?.info.role === "assistant" ? oldAssistant.info.finish : undefined,
          oldError: oldAssistant?.info.role === "assistant" ? oldAssistant.info.error?.name : undefined,
          oldErrorMessage:
            oldAssistant?.info.role === "assistant" && oldAssistant.info.error?.name === "UnknownError"
              ? oldAssistant.info.error.data.message
              : undefined,
          oldCompleted: oldAssistant?.info.role === "assistant" ? oldAssistant.info.time.completed : undefined,
          leaseIDs: leases.map((lease) => lease.id),
          providerActivity: {
            requests: evidence.activityRequests.map((request) => request.id),
            outcomes: evidence.activityOutcomes.map((outcome) => outcome.outcome),
          },
          semanticAttemptIDs: debug?.semanticAttemptIDs,
          projection: projectTaskRootIngress(fixture.ingress.id, Date.now(), readTaskRootIngressEvidence),
          surfacedGates: Database.use(
            (db) =>
              db
                .select()
                .from(EngineArtifactTable)
                .where(eq(EngineArtifactTable.task_id, fixture.taskID))
                .all()
                .filter(
                  (artifact) =>
                    artifact.kind === "task-infrastructure-error" &&
                    (artifact.payload as { operation?: string }).operation === "surface-operator-gated-ingress",
                ).length,
          ),
          dispositions: Database.use((db) =>
            db
              .select()
              .from(EngineArtifactTable)
              .where(eq(EngineArtifactTable.kind, "task_root_ingress_disposition"))
              .all()
              .map((artifact) => artifact.payload),
          ),
        }).toEqual({
          oldBoundary: "error",
          oldError: "ProcessExecutionInterruptedError",
          oldErrorMessage: undefined,
          oldCompleted: expect.any(Number),
          leaseIDs: [fixture.lease.activationID],
          providerActivity: { requests: [fixture.providerRequestID], outcomes: ["completed"] },
          semanticAttemptIDs: [],
          projection: { state: "exhausted", reason: "activation_limit" },
          surfacedGates: 1,
          dispositions: [expect.objectContaining({ ingress_id: fixture.ingress.id, disposition: "exhausted" })],
        })
      },
    })
  })
})
