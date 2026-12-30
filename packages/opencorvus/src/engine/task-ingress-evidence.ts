import { orchestratorCommittedDecisionInPart } from "./decision-tool-names"
import { Message } from "@/session/message"
import { isSettledReplyToUserMessage } from "@/session/completed-reply"
import {
  MessageTable,
  ProviderActivityOutcomeTable,
  ProviderActivityRequestTable,
  ToolPartRequestTable,
  SessionTable,
} from "@/session/session.sql"
import { projectToolPartsInTransaction } from "@/session/tool-part-facts"
import { Database, asc, eq, inArray, sql } from "@/storage/db"
import { EngineTaskRootIngressTable, EngineTaskTable } from "./engine.sql"
import { interactionRowsInTransaction, projectInteractionRowInTransaction } from "./store"
import { taskRootIngressLeasesInTransaction, type TaskRootIngressEvidence } from "./task-root-fact-store"
import type {
  ActivityOutcomeFact,
  ActivityRequestFact,
  AssistantTurnFact,
  DecisionFact,
  InteractionFact,
  TaskRootIngressFacts,
} from "./task-root-ingress-reducer"
import { TaskRootIngressIntegrityError } from "./task-root-ingress-integrity"
import { orchestratorControlOccurrenceIdentity } from "./control-message-identity"
import { eventForTaskRootMessage } from "./task-ingress-event"

function interactionFacts(
  db: Database.TxOrDb,
  ingress: typeof EngineTaskRootIngressTable.$inferSelect,
  activationByAssistant: ReadonlyMap<string, string>,
  questionToolPartIDByCall: ReadonlyMap<string, string>,
): InteractionFact[] {
  const ingressID = ingress.id
  return (
    interactionRowsInTransaction(db, { taskIDs: [ingress.task_id] })
      .map((row) => projectInteractionRowInTransaction(db, row))
      .flatMap((row) => {
        const payload = row.payload as {
          tool?: { messageID?: string; callID?: string }
          expiry?: { timeExpires?: number }
          activity_reconciliation?: { ingress_id?: string; request_id?: string; assistant_message_id?: string }
        }
        const reconciliation = payload.activity_reconciliation
        const assistantMessageID =
          reconciliation?.ingress_id === ingressID ? reconciliation.assistant_message_id : payload.tool?.messageID
        if (!assistantMessageID || !activationByAssistant.has(assistantMessageID)) return []
        const questionToolPartID =
          row.request_type === "question" &&
          !reconciliation &&
          typeof payload.tool?.callID === "string"
            ? questionToolPartIDByCall.get(`${assistantMessageID}\0${payload.tool.callID}`)
            : undefined
        return [
          {
            id: row.id,
            ingressID,
            assistantMessageID,
            ...(row.status === "pending" ? {} : { outcome: row.status as "answered" | "rejected" | "expired" }),
            ...(Number.isSafeInteger(payload.expiry?.timeExpires) ? { resumeAt: payload.expiry!.timeExpires } : {}),
            ...(reconciliation?.request_id ? { activityRequestID: reconciliation.request_id } : {}),
            ...(questionToolPartID ? { questionToolPartID } : {}),
          },
        ]
      })
  )
}

/** Read canonical conversation/effect facts. Mutable transport rows are
 * interpreted only at their terminal immutable boundary; the Tool storage
 * normalization in the same cutover replaces the remaining transport shape. */
export function readTaskRootIngressEvidence(
  db: Database.TxOrDb,
  ingress: typeof EngineTaskRootIngressTable.$inferSelect,
  leases: TaskRootIngressFacts["leases"] = taskRootIngressLeasesInTransaction(db, ingress.id),
): TaskRootIngressEvidence {
  // Source identity violations must reduce to host_fault before acquisition,
  // rather than appearing only after the driver has projected this input ready.
  if (ingress.source === "message") eventForTaskRootMessage(ingress)
  if (leases.length === 0)
    return {
      turns: [],
      decisions: [],
      interactions: [],
      activityRequests: [],
      activityOutcomes: [],
    }
  const assistantRows = db
    .select()
    .from(MessageTable)
    .where(inArray(sql<string>`json_extract(${MessageTable.data}, '$.activationID')`, leases.map((lease) => lease.id)))
    .orderBy(asc(MessageTable.time_created), asc(MessageTable.id))
    .all()
  const decisions: DecisionFact[] = []
  const activityRequests: ActivityRequestFact[] = []
  const activityOutcomes: ActivityOutcomeFact[] = []
  const activationByAssistant = new Map<string, string>()
  const questionToolPartIDByCall = new Map<string, string>()
  const seenActivations = new Set<string>()
  const continuations = new Map<string, AssistantTurnFact | null>()
  const task = db
    .select({ sessionID: EngineTaskTable.session_id, projectID: EngineTaskTable.project_id })
    .from(EngineTaskTable)
    .where(eq(EngineTaskTable.id, ingress.task_id))
    .get()
  if (!task?.sessionID)
    throw new TaskRootIngressIntegrityError(ingress.id, `Task-root ingress ${ingress.id} has no root Session authority`)
  for (const row of assistantRows) {
    const parsedAssistant = Message.Assistant.safeParse({ ...row.data, id: row.id, sessionID: row.session_id })
    if (!parsedAssistant.success) {
      throw new TaskRootIngressIntegrityError(
        ingress.id,
        `Task-root assistant Message ${row.id} is not a well-formed assistant Message`,
      )
    }
    const assistant = parsedAssistant.data
    if (!assistant.activationID) continue
    const session = db
      .select({ parentID: SessionTable.parent_id, projectID: SessionTable.project_id, kind: SessionTable.kind })
      .from(SessionTable)
      .where(eq(SessionTable.id, row.session_id))
      .get()
    if (
      !session ||
      session.parentID !== task.sessionID ||
      session.projectID !== task.projectID ||
      session.kind !== "orchestrator" ||
      seenActivations.has(assistant.activationID)
    ) {
      throw new TaskRootIngressIntegrityError(
        ingress.id,
        `Task-root activation ${assistant.activationID} has conflicting assistant authority`,
      )
    }
    seenActivations.add(assistant.activationID)
    activationByAssistant.set(assistant.id, assistant.activationID)
    const parent = db
      .select({ data: MessageTable.data, sessionID: MessageTable.session_id })
      .from(MessageTable)
      .where(eq(MessageTable.id, assistant.parentID))
      .get()
    const control = (
      parent?.data as
        | { extra?: { orchestrator_control_ingress?: { ingress_id?: unknown; predecessor_id?: unknown } } }
        | undefined
    )?.extra?.orchestrator_control_ingress
    if (
      parent?.sessionID !== row.session_id ||
      control?.ingress_id !== ingress.id ||
      typeof control.predecessor_id !== "string" ||
      orchestratorControlOccurrenceIdentity(ingress.id, control.predecessor_id).messageID !== assistant.parentID
    ) {
      throw new TaskRootIngressIntegrityError(
        ingress.id,
        `Assistant Message ${assistant.id} is outside ingress ${ingress.id} continuation chain`,
      )
    }
    const requests = db
      .select()
      .from(ToolPartRequestTable)
      .where(eq(ToolPartRequestTable.message_id, assistant.id))
      .orderBy(asc(ToolPartRequestTable.time_created), asc(ToolPartRequestTable.id))
      .all()
    const { parts, outcomes } = projectToolPartsInTransaction(db, requests, new Map([[assistant.id, row.session_id]]))
    const toolParts: Message.ToolPart[] = []
    for (const request of requests) {
      const part = parts.get(request.id)
      if (!part) throw new TaskRootIngressIntegrityError(ingress.id, `Invalid tool request ${request.id} on ${assistant.id}`)
      toolParts.push(part)
      if (part.tool === "question") {
        questionToolPartIDByCall.set(`${assistant.id}\0${part.callID}`, part.id)
      }
      activityRequests.push({
        id: part.id,
        activationID: assistant.activationID,
        assistantMessageID: assistant.id,
        idempotency: "query_required",
      })
      const outcome = outcomes.get(part.id)
      if (outcome) {
        activityOutcomes.push({
          id: outcome.id,
          requestID: part.id,
          outcome: outcome.data.outcome === "completed" ? "completed" : "failed",
        })
      }
      const command = orchestratorCommittedDecisionInPart(part)
      if (command) decisions.push({ id: part.id, assistantMessageID: assistant.id, command })
    }
    const predecessorID = control.predecessor_id
    if (continuations.has(predecessorID)) {
      throw new TaskRootIngressIntegrityError(
        ingress.id,
        `Task-root continuation ${assistant.parentID} has multiple assistant Messages`,
      )
    }
    if (!assistant.time.completed) {
      continuations.set(predecessorID, null)
      continue
    }
    if (!isSettledReplyToUserMessage({ info: assistant, parts: toolParts }, assistant.parentID)) {
      throw new TaskRootIngressIntegrityError(
        ingress.id,
        `Completed Task-root assistant ${assistant.id} has no durable reply to ${assistant.parentID}`,
      )
    }
    // The settled-reply check above requires committed turn control for tool-calls.
    // The reducer checks all outstanding Tool and Provider requests together.
    const boundary: AssistantTurnFact["boundary"] =
      assistant.error || assistant.finish === "error"
        ? "provider_error"
        : assistant.finish === "tool-calls"
          ? "wait"
          : "final"
    continuations.set(predecessorID, {
      id: assistant.id,
      activationID: assistant.activationID,
      predecessorID,
      timeCompleted: assistant.time.completed,
      boundary,
    })
  }
  // A control occurrence names its predecessor. Only the tail can still be open.
  const turns: AssistantTurnFact[] = []
  let predecessor = ingress.id
  while (continuations.size) {
    const turn = continuations.get(predecessor)
    if (turn === undefined || (turn === null && continuations.size > 1)) {
      throw new TaskRootIngressIntegrityError(ingress.id, `Broken continuation chain after ${predecessor}`)
    }
    if (turn === null) break
    continuations.delete(predecessor)
    turns.push(turn)
    predecessor = turn.id
  }
  if (activationByAssistant.size > 0) {
    const providerRequests = db
      .select({
        id: ProviderActivityRequestTable.id,
        assistantID: ProviderActivityRequestTable.assistant_message_id,
        outcome: { id: ProviderActivityOutcomeTable.id, data: ProviderActivityOutcomeTable.data },
      })
      .from(ProviderActivityRequestTable)
      .leftJoin(ProviderActivityOutcomeTable, eq(ProviderActivityOutcomeTable.request_id, ProviderActivityRequestTable.id))
      .where(inArray(ProviderActivityRequestTable.assistant_message_id, [...activationByAssistant.keys()]))
      .all()
    for (const { id, assistantID, outcome } of providerRequests) {
      activityRequests.push({
        id,
        activationID: activationByAssistant.get(assistantID)!,
        assistantMessageID: assistantID,
        idempotency: "query_required",
      })
      if (outcome) {
        activityOutcomes.push({
          id: outcome.id,
          requestID: id,
          outcome: outcome.data.outcome === "done" ? "completed" : "failed",
        })
      }
    }
  }
  const interactions = interactionFacts(db, ingress, activationByAssistant, questionToolPartIDByCall)
  for (const interaction of interactions) {
    if (interaction.activityRequestID && interaction.outcome === "answered") {
      activityOutcomes.push({
        id: interaction.id,
        requestID: interaction.activityRequestID,
        outcome: "reconciled_unknown",
      })
    }
  }
  return { turns, decisions, interactions, activityRequests, activityOutcomes }
}
