import { createHash } from "node:crypto"
import { OrchestratorEventSchema, type OrchestratorEvent } from "./orchestrator-event"
import { Database } from "@/storage/db"
import { type SchedulerDeliveryReference, type TaskRootMessageKind } from "@/protocol/task-root-message-schema"
import { type TaskRow } from "./store"
import { acceptTaskRootIngressInTransaction, DEFAULT_TASK_ROOT_INGRESS_POLICY } from "./task-root-fact-store"
import { TaskRootIngressError } from "./task-directory"

function sourceForEvent(event: OrchestratorEvent, identity: Record<string, string | undefined>) {
  const messageID = identity.messageID?.trim()
  if (messageID) return { source: "message" as const, sourceID: messageID }
  const lifecycleEventID = identity.lifecycleEventID?.trim()
  if (lifecycleEventID) return { source: "protocol_event" as const, sourceID: lifecycleEventID }
  const artifactID =
    identity.infrastructureFactID?.trim() || identity.recoveryFactID?.trim() || identity.requestID?.trim()
  if (artifactID) return { source: "engine_artifact" as const, sourceID: artifactID }
  const taskCreationID = identity.taskCreationID?.trim()
  if (taskCreationID) return { source: "task" as const, sourceID: taskCreationID }
  return {
    source: "inline" as const,
    sourceID: identity.waitJobID?.trim() || createHash("sha256").update(JSON.stringify(event)).digest("hex"),
    inlinePayload: event,
  }
}

export function persistTaskRootIngressInTransaction(
  db: Database.TxOrDb,
  task: Pick<TaskRow, "id" | "session_id">,
  event: OrchestratorEvent,
  identity: {
    messageID?: string
    requestID?: string
    recoveryFactID?: string
    infrastructureFactID?: string
    waitJobID?: string
    lifecycleEventID?: string
    taskCreationID?: string
  },
  now = Date.now(),
): string {
  if (!task.session_id)
    throw new TaskRootIngressError(`Task ${task.id} has no root Session`, "session_not_bound", task.id)
  return acceptTaskRootIngressInTransaction(db, {
    taskID: task.id,
    executionEpoch: "current",
    ...sourceForEvent(OrchestratorEventSchema.parse(event), identity),
    ...DEFAULT_TASK_ROOT_INGRESS_POLICY,
    now,
  }).id
}

export function persistTaskRootMessageIngressInTransaction(
  db: Database.TxOrDb,
  input: {
    task: TaskRow
    messageID: string
    kind: TaskRootMessageKind
    schedulerDelivery?: SchedulerDeliveryReference
    now: number
  },
): string {
  return persistTaskRootIngressInTransaction(
    db,
    input.task,
    {
      rootMessage: {
        messageID: input.messageID,
        kind: input.kind,
        ...(input.schedulerDelivery ? { schedulerDelivery: input.schedulerDelivery } : {}),
      },
    },
    { messageID: input.messageID },
    input.now,
  )
}

export function persistMissionAcceptanceResumeIngressInTransaction(
  db: Database.TxOrDb,
  input: { task: TaskRow; event: Extract<OrchestratorEvent, { missionAcceptanceResume?: unknown }>; now: number },
): string {
  const resume = input.event.missionAcceptanceResume
  if (!resume) throw new Error("Mission acceptance resume has no exact Message source")
  return persistTaskRootIngressInTransaction(db, input.task, input.event, { messageID: resume.messageID }, input.now)
}
