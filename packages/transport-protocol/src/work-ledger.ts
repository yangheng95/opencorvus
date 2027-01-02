import { z } from "zod"
import { ProductPillarSchema } from "@opencorvus-ai/util/product-pillar"
import { ArtifactSpaceChangedEvent } from "./artifact-space"
import { MailboxChangeStreamEvent } from "./stream-contracts"

// ── Work Ledger projection and change stream ──

export const WorkLedgerChatStatus = z.enum(["active", "idle", "terminal"])
export const WorkLedgerActivityStatus = z.enum(["running", "inactive"])
export const WorkLedgerTaskPriority = z.enum(["critical", "high", "normal", "low"])
export const WorkLedgerMissionID = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9-]+$/, "missionID must be lowercase alphanumerics and hyphens only")

export const WorkLedgerTaskStats = z
  .object({
    total: z.number(),
    running: z.number(),
    inactive: z.number(),
  })
  .strict()

export const WorkLedgerProjectRow = z
  .object({
    kind: z.literal("project"),
    id: z.string(),
    title: z.string(),
    directory: z.string(),
    created: z.number(),
    updated: z.number(),
    pinned: z.boolean(),
  })
  .strict()

// Mirrors Identifier.canonicalPattern for the two route parameter kinds.
function backingID(prefix: "tsk" | "ses") {
  return z.string().regex(new RegExp("^" + prefix + "_(?:[A-Za-z0-9]|[A-Za-z0-9-][A-Za-z0-9._-]*[A-Za-z0-9])$"))
}

const taskBackingID = backingID("tsk")
const sessionBackingID = backingID("ses")

const WorkLedgerTaskRowObject = z
  .object({
    kind: z.literal("task"),
    id: taskBackingID,
    title: z.string(),
    disambiguator: z.string().min(1).optional(),
    description: z.string(),
    directory: z.string(),
    created: z.number(),
    started: z.number(),
    updated: z.number(),
    lastSettledAt: z.number().optional(),
    pinned: z.boolean(),
    cancellationStatus: z.enum(["none", "cancelling"]),
    activityStatus: WorkLedgerActivityStatus,
    stopRevision: z.string().min(1).optional(),
    priority: WorkLedgerTaskPriority,
    source: z.string(),
    productPillar: ProductPillarSchema,
    pendingInteractions: z.number().int().nonnegative(),
    archived: z.number().optional(),
    missionID: WorkLedgerMissionID.optional(),
    missionSessionID: z.string().optional(),
  })
  .strict()

export const WorkLedgerTaskRow = WorkLedgerTaskRowObject

export const WorkLedgerMissionTaskRow = WorkLedgerTaskRowObject.extend({
  missionID: WorkLedgerMissionID,
  missionSessionID: z.string(),
}).strict()

export const WorkLedgerMissionRow = z
  .object({
    kind: z.literal("mission"),
    id: WorkLedgerMissionID,
    missionID: WorkLedgerMissionID,
    sessionID: sessionBackingID,
    title: z.string(),
    disambiguator: z.string().min(1).optional(),
    pendingPromptText: z.string().optional(),
    directory: z.string(),
    created: z.number(),
    started: z.number(),
    updated: z.number(),
    lastSettledAt: z.number().optional(),
    pinned: z.boolean(),
    archived: z.number().optional(),
    interruptible: z.boolean(),
    stopRevision: z.string().min(1).optional(),
    outcome: z.enum(["accepted", "blocked"]).nullable(),
    productPillar: ProductPillarSchema,
    taskStats: WorkLedgerTaskStats,
    pendingInteractions: z.number().int().nonnegative(),
    tasks: WorkLedgerMissionTaskRow.array(),
  })
  .strict()

export const WorkLedgerForkInfo = z
  .object({
    sourceSessionID: z.string().min(1),
    sourceTitle: z.string().optional(),
    sourceDirectory: z.string().optional(),
    sourceExperience: z.enum(["chat", "work"]).optional(),
    sourceAvailable: z.boolean().optional(),
    rootSessionID: z.string().min(1),
    forkedAt: z.number(),
    forkPointMessageID: z.string().min(1).optional(),
    boundaryMode: z.enum(["full", "settled", "through_message", "before_message"]),
    inheritedMessageCount: z.number().int().nonnegative(),
    isolation: z.enum(["shared", "worktree"]),
    worktreeBranch: z.string().min(1).optional(),
  })
  .strict()

export type WorkLedgerForkInfo = z.infer<typeof WorkLedgerForkInfo>

export const WorkLedgerChatRow = z
  .object({
    kind: z.literal("chat"),
    experience: z.enum(["chat", "work"]),
    id: z.string(),
    sessionID: sessionBackingID,
    title: z.string(),
    directory: z.string(),
    projectDirectory: z.string().optional(),
    created: z.number(),
    started: z.number(),
    updated: z.number(),
    lastSettledAt: z.number().optional(),
    pinned: z.boolean(),
    archived: z.number().optional(),
    status: WorkLedgerChatStatus,
    pendingInteractions: z.number().int().nonnegative(),
    inputMessageID: z.string().min(1).optional(),
    fork: WorkLedgerForkInfo.optional(),
    forkCount: z.number().int().nonnegative().optional(),
    sideChat: z
      .object({
        sourceSessionID: sessionBackingID,
        sourceAvailable: z.boolean(),
      })
      .strict()
      .optional(),
  })
  .strict()

export const WorkLedgerRow = z.discriminatedUnion("kind", [
  WorkLedgerProjectRow,
  WorkLedgerMissionRow,
  WorkLedgerTaskRowObject,
  WorkLedgerChatRow,
])

export const WorkLedgerArchiveRow = z.discriminatedUnion("kind", [
  WorkLedgerMissionRow,
  WorkLedgerTaskRowObject,
  WorkLedgerChatRow,
])

export const WorkLedgerRowKey = z
  .string()
  .refine(
    (value) => {
      const idx = value.indexOf(":")
      if (idx <= 0) return false
      const kind = value.slice(0, idx)
      const id = value.slice(idx + 1)
      if (!id) return false
      if (kind === "project") return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)
      if (kind === "mission") return WorkLedgerMissionID.safeParse(id).success
      if (kind === "task") return taskBackingID.safeParse(id).success
      if (kind === "chat") return sessionBackingID.safeParse(id).success
      return false
    },
    "Expected a work ledger row key (project:<id>, mission:<id>, task:<id>, or chat:<id>)",
  )

export const WorkLedgerCursor = z
  .object({
    pinned: z.boolean(),
    updated: z.number(),
    rowKey: WorkLedgerRowKey,
  })
  .strict()

export const WorkLedgerList = z
  .object({
    rows: WorkLedgerRow.array(),
    nextCursor: WorkLedgerCursor.nullable(),
  })
  .strict()

export const WorkLedgerArchiveList = z
  .object({
    rows: WorkLedgerArchiveRow.array(),
    nextCursor: WorkLedgerCursor.nullable(),
  })
  .strict()

export const WorkLedgerItemPinKind = z.enum(["mission", "task", "chat"])
export type WorkLedgerItemPinKind = z.infer<typeof WorkLedgerItemPinKind>

export const WorkLedgerItemPinTarget = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("task"), itemID: taskBackingID }).strict(),
  z.object({ kind: z.literal("mission"), itemID: sessionBackingID }).strict(),
  z.object({ kind: z.literal("chat"), itemID: sessionBackingID }).strict(),
])
export type WorkLedgerItemPinTarget = z.infer<typeof WorkLedgerItemPinTarget>

export const WORK_LEDGER_ITEM_PIN_PARAM_DESCRIPTION =
  "Canonical backing identifier for the requested kind: Task row `id` (tsk_...) for kind=task; Mission row `sessionID` (ses_..., not missionID) for kind=mission; Chat row `sessionID` (ses_...) for kind=chat."

export function workLedgerItemPinTarget(
  row: WorkLedgerMissionRow | WorkLedgerTaskRow | WorkLedgerChatRow,
): WorkLedgerItemPinTarget {
  switch (row.kind) {
    case "task":
      return { kind: "task", itemID: row.id }
    case "mission":
      return { kind: "mission", itemID: row.sessionID }
    case "chat":
      return { kind: "chat", itemID: row.sessionID }
  }
}

export type WorkLedgerProjectRow = z.infer<typeof WorkLedgerProjectRow>
export type WorkLedgerTaskRow = z.infer<typeof WorkLedgerTaskRow>
export type WorkLedgerMissionTaskRow = z.infer<typeof WorkLedgerMissionTaskRow>
export type WorkLedgerMissionRow = z.infer<typeof WorkLedgerMissionRow>
export type WorkLedgerChatRow = z.infer<typeof WorkLedgerChatRow>
export type WorkLedgerRow = z.infer<typeof WorkLedgerRow>
export type WorkLedgerArchiveRow = z.infer<typeof WorkLedgerArchiveRow>
export type WorkLedgerArchiveList = z.infer<typeof WorkLedgerArchiveList>
export type WorkLedgerCursor = z.infer<typeof WorkLedgerCursor>
export type WorkLedgerList = z.infer<typeof WorkLedgerList>

const WorkLedgerConnectedEvent = z
  .object({
    type: z.literal("work-ledger.connected"),
    sourceType: z.string(),
    sequence: z.number(),
  })
  .strict()
const WorkLedgerHeartbeatEvent = z
  .object({
    type: z.literal("work-ledger.heartbeat"),
    sourceType: z.string(),
    sequence: z.number(),
  })
  .strict()

export const WorkLedgerChangedEvent = z
  .object({
    type: z.literal("work-ledger.changed"),
    source: z.string().optional(),
    sourceType: z.string(),
    automationID: z.string().min(1).optional(),
    projectID: z.string().optional(),
    directory: z.string().optional(),
    sessionID: z.string().optional(),
    conversationExperience: WorkLedgerChatRow.shape.experience.optional(),
    titleChanged: z.literal(true).optional(),
    archiveUpdated: z.literal(true).optional(),
    sessionArchived: z.literal(true).optional(),
    taskID: z.string().nullable().optional(),
    sequence: z.number(),
  })
  .strict()

export const WorkLedgerFileChangedEvent = z
  .object({
    type: z.literal("work-ledger.file-changed"),
    sourceType: z.enum(["file.edited", "file.watcher.updated"]),
    directory: z.string().min(1),
    path: z.string().min(1),
    membershipChanged: z.literal(true).optional(),
    resourceID: z.string().min(1).optional(),
    sequence: z.literal(0),
  })
  .strict()

export const WorkLedgerMissionHandoffEvent = z
  .object({
    type: z.literal("work-ledger.mission-handoff"),
    sourceType: z.literal("mission.handoff"),
    projectID: z.string().min(1),
    directory: z.string().min(1),
    missionID: WorkLedgerMissionID,
    sessionID: z.string().min(1),
    callerSessionID: z.string().min(1),
    callerExperience: z.enum(["chat", "work"]),
    callerMessageID: z.string().min(1),
    sequence: z.number(),
  })
  .strict()

export const WorkLedgerConversationHandoffEvent = z
  .object({
    type: z.literal("work-ledger.conversation-handoff"),
    sourceType: z.literal("conversation.handoff"),
    projectID: z.string().min(1),
    directory: z.string().min(1),
    sessionID: z.string().min(1),
    experience: z.literal("work"),
    callerSessionID: z.string().min(1),
    callerExperience: z.enum(["chat", "work"]),
    callerMessageID: z.string().min(1),
    sequence: z.number(),
  })
  .strict()

const WorkLedgerSideChatChangedEvent = z
  .object({
    type: z.literal("work-ledger.side-chat-changed"),
    sourceType: z.enum(["session.created", "session.updated", "session.deleted"]),
    projectID: z.string().min(1),
    directory: z.string().min(1),
    sourceSessionID: z.string().min(1),
    sessionID: z.string().min(1),
    sequence: z.literal(0),
  })
  .strict()

export const WorkLedgerActionEvent = z.discriminatedUnion("type", [
  WorkLedgerChangedEvent,
  WorkLedgerFileChangedEvent,
  WorkLedgerMissionHandoffEvent,
  WorkLedgerConversationHandoffEvent,
  WorkLedgerSideChatChangedEvent,
  ArtifactSpaceChangedEvent,
])
export const WorkLedgerEvent = z.discriminatedUnion("type", [
  WorkLedgerConnectedEvent,
  WorkLedgerHeartbeatEvent,
  ...WorkLedgerActionEvent.options,
  MailboxChangeStreamEvent,
])
export type WorkLedgerActionEvent = z.infer<typeof WorkLedgerActionEvent>
export type WorkLedgerEvent = z.infer<typeof WorkLedgerEvent>
