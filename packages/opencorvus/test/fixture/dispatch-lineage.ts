import { taskRequestSHA256 } from "@/orchestrator/dispatch-turn-projection"
import { requireTask } from "@/engine/store"
import { selectedWorkflowBinding } from "@/engine/workflow-binding"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { Session } from "@/session"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import { recordDispatchLineage } from "../../src/engine/dispatch-lineage"
import { joinProcessLiveness } from "../../src/engine/process-liveness"
import { currentRuntimeOccurrenceID } from "../../src/runtime/process-occurrence"
import { acquireControlLeaseInTransaction } from "../../src/engine/control-lease"
import { EngineTaskRootIngressTable } from "../../src/engine/engine.sql"
import { MessageTable, ToolPartRequestTable } from "../../src/session/session.sql"
import { Database, and, desc, eq, sql } from "../../src/storage/db"
import { Identifier } from "../../src/id/id"
import type { Message } from "../../src/session/message"

export function materializeTestDispatchCreatorOccurrence(
  input: Parameters<typeof recordDispatchLineage>[0],
  options: { completeAssistant?: boolean; toolInput?: Record<string, unknown>; toolName?: string } = {},
): void {
  Database.immediateTransaction((db) => {
    const existing = db
      .select({ id: ToolPartRequestTable.id })
      .from(ToolPartRequestTable)
      .where(eq(ToolPartRequestTable.id, input.origin.toolPartID))
      .get()
    if (existing) return
    const ingress = db
      .select()
      .from(EngineTaskRootIngressTable)
      .where(eq(EngineTaskRootIngressTable.task_id, input.origin.taskID))
      .orderBy(desc(EngineTaskRootIngressTable.execution_epoch), desc(EngineTaskRootIngressTable.sequence))
      .get()
    if (!ingress) throw new Error(`Test dispatch ${input.origin.dispatchID} requires a Task-root creator ingress`)
    const now = input.now ?? Date.now()
    const existingMessage = db
      .select({ id: MessageTable.id })
      .from(MessageTable)
      .where(eq(MessageTable.id, input.origin.orchestratorMessageID))
      .get()
    let createdAssistantData: Omit<Message.Assistant, "id" | "sessionID"> | undefined
    if (!existingMessage) {
      const ownerOccurrenceID = currentRuntimeOccurrenceID()
      const { lease } = acquireControlLeaseInTransaction(db, {
        target: "task_root_ingress",
        targetID: ingress.id,
        ownerOccurrenceID,
        leaseID: Identifier.ascending("artifact"),
        now,
        leaseMilliseconds: 60_000,
      })
      if (lease.owner_occurrence_id !== ownerOccurrenceID) throw new Error("Test dispatch creator ingress is busy")
      const activationID = lease.id
      createdAssistantData = {
        parentID: Identifier.ascending("message"),
        role: "assistant",
        author: "orchestrator",
        time: { created: now },
        agent: "orchestrator",
        providerID: "test",
        modelID: "test-model",
        path: { cwd: "test", root: "test" },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        activationID,
      }
      db.insert(MessageTable)
        .values({
          id: input.origin.orchestratorMessageID,
          session_id: input.origin.orchestratorSessionID,
          time_created: now,
          data: createdAssistantData,
        })
        .run()
    }
    db.insert(ToolPartRequestTable)
      .values({
        id: input.origin.toolPartID,
        message_id: input.origin.orchestratorMessageID,
        data: {
          type: "tool-request",
          callID: input.origin.toolCallID,
          tool: options.toolName ?? input.origin.toolName ?? "dispatch_agent",
          input: options.toolInput ?? {},
          time: { start: now },
        },
        time_created: now,
      })
      .run()
    if (createdAssistantData && options.completeAssistant !== false) {
      const completedAssistantData: Omit<Message.Assistant, "id" | "sessionID"> = {
        ...createdAssistantData,
        time: { created: now, completed: now },
        finish: "stop",
      }
      db.update(MessageTable)
        .set({
          data: completedAssistantData,
        })
        .where(eq(MessageTable.id, input.origin.orchestratorMessageID))
        .run()
    }
    const linked = db
      .select({ id: ToolPartRequestTable.id })
      .from(ToolPartRequestTable)
      .innerJoin(MessageTable, eq(MessageTable.id, ToolPartRequestTable.message_id))
      .where(
        and(
          eq(ToolPartRequestTable.id, input.origin.toolPartID),
          sql`json_extract(${MessageTable.data}, '$.activationID') IS NOT NULL`,
        ),
      )
      .get()
    if (!linked) throw new Error(`Test dispatch ${input.origin.dispatchID} creator occurrence did not materialize`)
  })
}

/** Direct engine fixtures do not enter the production Task-control driver.
 * Give their exact lineage commit a registered process identity for the
 * duration of its writer transaction, then release local admission. */
export function recordTestDispatchLineage(
  input: Parameters<typeof recordDispatchLineage>[0],
  options: { joinLiveness?: boolean; completeCreatorAssistant?: boolean } = {},
) {
  const liveness = options.joinLiveness === false ? undefined : joinProcessLiveness(currentRuntimeOccurrenceID())
  try {
    materializeTestDispatchCreatorOccurrence(input, { completeAssistant: options.completeCreatorAssistant })
    return recordDispatchLineage(input)
  } finally {
    liveness?.release()
  }
}

export async function commitAcceptedDispatchDescriptor(input: {
  taskID: string
  childSessionID: string
  dispatchID: string
  worker: Awaited<ReturnType<typeof PromptProfileResolver.resolveWorkerCapability>>
  scheduler: Awaited<ReturnType<typeof PromptProfileResolver.resolveSchedulerCapability>>
  workflowBinding: ReturnType<typeof selectedWorkflowBinding>
  timeCreated?: number
}) {
  const task = requireTask(input.taskID)
  const now = Date.now()
  const message = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID: input.childSessionID,
    role: "user",
    author: "orchestrator",
    agent: input.worker.identity.agentID,
    model: { providerID: "test", modelID: "test-model" },
    time: { created: now },
  })
  const controlText = `Execute dispatch ${input.dispatchID}`
  const controlPart = await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID: input.childSessionID,
    messageID: message.id,
    type: "text",
    text: controlText,
  })
  const prepared = WorkerTurnDescriptor.prepare({
    sessionID: input.childSessionID,
    payload: {
      identity: input.worker.identity,
      expertSquadID: input.scheduler.packageRevision.id,
      packageRevision: input.scheduler.packageRevision,
      model: { selection: "explicit", providerID: "test", modelID: "test-model" },
      prompt: { systemMode: "complete", systemSha256: "c".repeat(64) },
      tools: { enabled: [], stageOwned: [], stageMaterializers: {} },
      output: { format: "text", resultMode: "reply" },
      lifecycle: { taskID: input.taskID, workScope: { kind: "task" } },
      messageAuthority: {
        user_message_id: message.id,
        control_text_parts: [{ part_id: controlPart.id, text_sha256: taskRequestSHA256(controlText) }],
      },
      dispatchTurn: {
        kind: "initial",
        current_dispatch_id: input.dispatchID,
        workflow_binding: input.workflowBinding,
        workflow_node_id: null,
        workflow_occurrence_id: input.dispatchID,
        delivery_slice_revision_ids: [],
        evidence_locators: [],
        task_authority: {
          task_id: input.taskID,
          root_session_id: task.session_id!,
          request_sha256: taskRequestSHA256(task.request),
          initial_control_text_parts: [],
        },
      },
    },
  })
  return WorkerTurnDescriptor.persistPrepared({
    descriptor:
      input.timeCreated === undefined
        ? prepared
        : { ...prepared, time: { created: input.timeCreated, updated: input.timeCreated } },
  })
}
