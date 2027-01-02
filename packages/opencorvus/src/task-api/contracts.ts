import z from "zod"
import { TaskObservationAnchorSchema } from "@/engine/task-observation-schema"
import { NamedError } from "@opencorvus-ai/util/error"
import type { ProjectDeletionAdmission } from "@/project/instance"
import { type TaskCancellationOrigin as TaskCancellationOriginValue } from "@/engine/cancellation-origin"
import { Identifier } from "@/id/id"
import { ArtifactReadLocatorSchema } from "@opencorvus-ai/plugin/artifact-catalog"

export const TaskEmptyMessageError = NamedError.create(
  "TaskEmptyMessageError",
  z.object({
    message: z.string(),
    taskID: z.string(),
  }),
)

export const TaskOperatorMessageRequestConflictError = NamedError.create(
  "TaskOperatorMessageRequestConflictError",
  z.object({
    message: z.string(),
    taskID: Identifier.schema("task"),
    requestID: z.string().min(1),
    messageID: Identifier.schema("message"),
  }),
)

export const ExternalChildTaskLineageError = NamedError.create(
  "ExternalChildTaskLineageError",
  z.object({
    message: z.string(),
    source: z.string().optional(),
  }),
)

const TaskCleanupResidue = z.object({
  message: z.string().min(1),
  residuePaths: z.array(z.string().min(1)).min(1),
})

export const TaskArtifactDeletionCommittedError = NamedError.create(
  "TaskArtifactDeletionCommittedError",
  TaskCleanupResidue.extend({
    committed: z.literal(true),
    taskIDs: z.array(z.string()).min(1),
  }),
)

const TaskDeletionCommit = z.strictObject({
  taskID: Identifier.schema("task"),
  committed: z.literal(true),
  disposition: z.literal("tombstoned"),
  auditGraphRetained: z.literal(true),
  browserPreviewEvidenceRetained: z.boolean(),
})
export const TaskDeleteResult = z.discriminatedUnion("outcome", [
  TaskDeletionCommit.extend({ outcome: z.literal("deleted") }),
  TaskDeletionCommit.extend({ outcome: z.literal("deleted_with_residue"), ...TaskCleanupResidue.shape }),
]).meta({ ref: "TaskDeleteResult" })
export type TaskDeleteResult = z.infer<typeof TaskDeleteResult>

const SessionDeletionResidue = z.object({ path: z.string().min(1), message: z.string().min(1) }).strict()
const retainedProjectMemoryEntries = z.number().int().nonnegative().optional().describe(
  "Count of unresolved pending project-memory user_message entries referencing this Session tree that remain retained per project-memory recovery rules.",
)
const SessionDeletionRetainedWorktree = z
  .object({ directory: z.string().min(1), owner: z.literal("project_sandbox") })
  .strict()

export const SessionDeleteResult = z
  .discriminatedUnion("status", [
    z
      .object({
        ok: z.literal(true),
        status: z.literal("tombstoned"),
        sessionID: z.string().min(1),
        sessionHistoryRetained: z.literal(true),
        authorizationAuditRetained: z.literal(true),
        retainedProjectMemoryEntries,
        residue: z.array(SessionDeletionResidue),
      })
      .strict(),
    z
      .object({
        ok: z.literal(true),
        status: z.literal("physically_deleted"),
        sessionID: z.string().min(1),
        sessionHistoryRetained: z.literal(false),
        authorizationAuditRetained: z.literal(true),
        retainedProjectMemoryEntries,
        cleanupOperationID: z.string().min(1),
        residue: z.array(SessionDeletionResidue).max(0),
        retainedWorktrees: z.array(SessionDeletionRetainedWorktree).min(1).optional(),
      })
      .strict(),
    z
      .object({
        ok: z.literal(true),
        status: z.literal("physically_deleted_with_residue"),
        sessionID: z.string().min(1),
        sessionHistoryRetained: z.literal(false),
        authorizationAuditRetained: z.literal(true),
        retainedProjectMemoryEntries,
        cleanupOperationID: z.string().min(1),
        residue: z.array(SessionDeletionResidue).min(1),
        retainedWorktrees: z.array(SessionDeletionRetainedWorktree).min(1).optional(),
      })
      .strict(),
  ])
  .meta({ ref: "SessionDeleteResult" })

export type SessionDeleteResult = z.infer<typeof SessionDeleteResult>

export const SessionDeletionInProgressError = NamedError.create(
  "SessionDeletionInProgressError",
  z
    .object({
      message: z.string(),
      sessionID: z.string().min(1),
      operationID: z.string().min(1),
      ownerOccurrenceID: z.string().min(1),
    })
    .strict(),
)

export const MissionTaskResumeLifecycleConflictError = NamedError.create(
  "MissionTaskResumeLifecycleConflictError",
  z.object({
    message: z.string(),
    taskID: z.string(),
    reviewedTaskObservation: TaskObservationAnchorSchema,
    currentTaskObservation: TaskObservationAnchorSchema,
    currentStatus: z.enum(["running", "inactive"]),
  }),
)

export const MissionTaskResumeEvidenceError = NamedError.create(
  "MissionTaskResumeEvidenceError",
  z.object({
    message: z.string(),
    taskID: z.string(),
    unreadEvidenceLocators: z.array(ArtifactReadLocatorSchema),
  }),
)

/**
 * A Session cannot be physically deleted while a Task still owns it as its
 * root execution Session. The caller must explicitly delete the bound Task so
 * the Task row and Session tree settle atomically.
 */
export const TaskBoundSessionDeletionError = NamedError.create(
  "TaskBoundSessionDeletionError",
  z.object({
    message: z.string(),
    sessionID: z.string(),
    taskIDs: z.array(z.string()),
  }),
)

interface TaskCancellationSettlementOptions {
  /** Override prompt-settle inactivity (ms). Tests use this to keep zombie checks small. */
  promptSettleInactivityMs?: number
  /** Override durable-ingress settlement inactivity (ms). */
  ingressSettleInactivityMs?: number
}

export interface CancelTaskOptions extends TaskCancellationSettlementOptions {
  origin: TaskCancellationOriginValue
  expectedStopRevision?: string
  /** Caller-supplied stable retry key (e.g. Idempotency-Key / X-Request-Id) bound to one stop wave. */
  idempotencyKey?: string
  projectDeletionAdmission?: ProjectDeletionAdmission
}

export interface DestructiveTaskOptions extends TaskCancellationSettlementOptions {
  origin?: TaskCancellationOriginValue
  projectID?: string
  projectDeletionAdmission?: ProjectDeletionAdmission
}
