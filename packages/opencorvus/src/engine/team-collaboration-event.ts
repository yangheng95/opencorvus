import { EvidenceLocatorListSchema } from "@opencorvus-ai/plugin/artifact-catalog"
import { Identifier } from "@/id/id"
import { DispatchJoinModeSchema } from "./dispatch-collection-contract"
import z from "zod"

export const TEAM_MESSAGE_EVENT_TYPE = "task.team.message" as const
export const TEAM_BOARD_EVENT_TYPE = "task.team.board.event" as const

export const TeamMessageKind = z.enum(["finding", "contract", "question", "handoff", "warning", "reply"])
export type TeamMessageKind = z.infer<typeof TeamMessageKind>

export const TeamMessageRecipientType = z.enum(["all", "orchestrator", "member"])
export type TeamMessageRecipientType = z.infer<typeof TeamMessageRecipientType>

const TeamMessageCommonFields = {
  senderAgentID: z.string().min(1),
  senderMemberName: z.string().min(1),
  recipientType: TeamMessageRecipientType,
  recipientMemberName: z.string().min(1).optional(),
  recipientSessionID: Identifier.schema("session").optional(),
  kind: TeamMessageKind,
  subject: z.string().min(1),
  body: z.string().min(1),
  replyToMessageID: Identifier.schema("protocol_event").optional(),
  evidenceLocators: EvidenceLocatorListSchema.default([]),
  summary: z.string().min(1),
}

export const TeamMessagePayload = z
  .object({
    taskID: Identifier.schema("task"),
    sessionID: Identifier.schema("session"),
    ...TeamMessageCommonFields,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.recipientType === "member" && !value.recipientMemberName && !value.recipientSessionID) {
      ctx.addIssue({
        code: "custom",
        path: ["recipientMemberName"],
        message: "Member-addressed team messages must identify recipientMemberName or recipientSessionID",
      })
    }
    if (value.recipientType !== "member" && (value.recipientMemberName || value.recipientSessionID)) {
      ctx.addIssue({
        code: "custom",
        path: ["recipientType"],
        message: "Only member-addressed team messages may specify recipientMemberName or recipientSessionID",
      })
    }
  })
export type TeamMessagePayload = z.infer<typeof TeamMessagePayload>

const DurableTeamMessagePayload = z.object(TeamMessageCommonFields).strict()

export const TeamBoardItemPriority = z.enum(["critical", "high", "normal", "low"])
export type TeamBoardItemPriority = z.infer<typeof TeamBoardItemPriority>

export const TeamBoardItemStatus = z.enum(["open", "in_progress", "blocked", "completed", "cancelled"])
export type TeamBoardItemStatus = z.infer<typeof TeamBoardItemStatus>

export const TeamBoardItemDefinition = z
  .object({
    itemID: z.string().min(1),
    title: z.string().min(1),
    description: z.string().optional(),
    priority: TeamBoardItemPriority.default("normal"),
    dependsOn: z.array(z.string().min(1)).default([]),
    ownedPaths: z.array(z.string().min(1)).default([]),
    assigneeMemberName: z.string().min(1).optional(),
  })
  .strict()
export type TeamBoardItemDefinition = z.infer<typeof TeamBoardItemDefinition>

const TeamBoardCommonEnvelopeFields = {
  taskID: Identifier.schema("task"),
  sessionID: Identifier.schema("session"),
}

const TeamBoardCommonDurableFields = {
  actorAgentID: z.string().min(1),
  actorMemberName: z.string().min(1),
  summary: z.string().min(1),
}

const DurableTeamBoardCreatePayload = z
  .object({
    op: z.literal("create_items"),
    ...TeamBoardCommonDurableFields,
    items: z.array(TeamBoardItemDefinition).min(1),
  })
  .strict()

const DurableTeamBoardClaimPayload = z
  .object({
    op: z.literal("claim_item"),
    ...TeamBoardCommonDurableFields,
    itemID: z.string().min(1),
    ownerSessionID: Identifier.schema("session"),
    ownerAgentID: z.string().min(1),
    ownerMemberName: z.string().min(1),
  })
  .strict()

const DurableTeamBoardUpdatePayload = z
  .object({
    op: z.literal("update_item"),
    ...TeamBoardCommonDurableFields,
    itemID: z.string().min(1),
    status: TeamBoardItemStatus,
    note: z.string().min(1).optional(),
    evidenceLocators: EvidenceLocatorListSchema.default([]),
  })
  .strict()

const DurableTeamBoardEventPayload = z.discriminatedUnion("op", [
  DurableTeamBoardCreatePayload,
  DurableTeamBoardClaimPayload,
  DurableTeamBoardUpdatePayload,
])

export const TeamBoardEventPayload = z.discriminatedUnion("op", [
  DurableTeamBoardCreatePayload.extend(TeamBoardCommonEnvelopeFields).strict(),
  DurableTeamBoardClaimPayload.extend(TeamBoardCommonEnvelopeFields).strict(),
  DurableTeamBoardUpdatePayload.extend(TeamBoardCommonEnvelopeFields).strict(),
])
export type TeamBoardEventPayload = z.infer<typeof TeamBoardEventPayload>

type TeamProtocolEnvelope = {
  id: string
  aggregate_type: string
  aggregate_id: string
  task_id: string | null
  session_id: string | null
  payload: unknown
}

function taskIDFromEnvelope(event: TeamProtocolEnvelope): string {
  const taskID = event.aggregate_type === "task" ? event.aggregate_id : event.task_id
  if (!taskID) throw new Error(`Team collaboration event ${event.id} has no Task envelope identity`)
  return taskID
}

function sessionIDFromEnvelope(event: TeamProtocolEnvelope): string {
  if (!event.session_id) throw new Error(`Team collaboration event ${event.id} has no Session envelope identity`)
  return event.session_id
}

export function projectTeamMessagePayload(event: TeamProtocolEnvelope): TeamMessagePayload {
  return TeamMessagePayload.parse({
    taskID: taskIDFromEnvelope(event),
    sessionID: sessionIDFromEnvelope(event),
    ...DurableTeamMessagePayload.parse(event.payload),
  })
}

export function projectTeamBoardEventPayload(event: TeamProtocolEnvelope): TeamBoardEventPayload {
  return TeamBoardEventPayload.parse({
    taskID: taskIDFromEnvelope(event),
    sessionID: sessionIDFromEnvelope(event),
    ...DurableTeamBoardEventPayload.parse(event.payload),
  })
}

export const TeamMemberStatusSchema = z.enum(["running", "completed", "blocked", "partial", "failed"])
export type TeamMemberStatus = z.infer<typeof TeamMemberStatusSchema>

export const TeamRosterMemberSchema = z.object({
  memberName: z.string().min(1),
  targetAgentID: z.string().min(1),
  sessionID: z.string().min(1),
  dispatchID: z.string().min(1),
  dispatchArtifactID: z.string().min(1),
  responsibility: z.string().min(1),
  boundary: z.string().min(1),
  expectedResult: z.string().min(1),
  dependsOn: z.array(z.string().min(1)),
  ownedPaths: z.array(z.string().min(1)),
  model: z.string().min(1).optional(),
  maxSteps: z.number().int().positive().optional(),
  joinMode: DispatchJoinModeSchema,
  status: TeamMemberStatusSchema,
  finalMessageID: z.string().min(1).optional(),
  updatedAt: z.number().int().positive(),
})
export type TeamRosterMember = z.infer<typeof TeamRosterMemberSchema>

export const TeamBoardItemNoteSchema = z.object({
  eventID: z.string().min(1),
  at: z.number().int().positive(),
  actorMemberName: z.string().min(1),
  actorAgentID: z.string().min(1),
  status: TeamBoardItemStatus,
  note: z.string().optional(),
  evidenceLocators: EvidenceLocatorListSchema,
})
export type TeamBoardItemNote = z.infer<typeof TeamBoardItemNoteSchema>

export const TeamBoardItemSchema = z.object({
  itemID: z.string().min(1),
  title: z.string().min(1),
  description: z.string().optional(),
  priority: TeamBoardItemPriority,
  status: TeamBoardItemStatus,
  dependsOn: z.array(z.string().min(1)),
  unmetDependsOn: z.array(z.string().min(1)),
  ready: z.boolean(),
  ownedPaths: z.array(z.string().min(1)),
  assigneeMemberName: z.string().min(1).optional(),
  ownerSessionID: z.string().min(1).optional(),
  ownerAgentID: z.string().min(1).optional(),
  ownerMemberName: z.string().min(1).optional(),
  createdByMemberName: z.string().min(1),
  evidenceLocators: EvidenceLocatorListSchema,
  notes: z.array(TeamBoardItemNoteSchema),
  createdAt: z.number().int().positive(),
  updatedAt: z.number().int().positive(),
})
export type TeamBoardItem = z.infer<typeof TeamBoardItemSchema>

export const TeamBoardSnapshotSchema = z.object({
  items: z.array(TeamBoardItemSchema),
  counts: z.object({
    total: z.number().int().nonnegative(),
    open: z.number().int().nonnegative(),
    ready: z.number().int().nonnegative(),
    in_progress: z.number().int().nonnegative(),
    blocked: z.number().int().nonnegative(),
    completed: z.number().int().nonnegative(),
    cancelled: z.number().int().nonnegative(),
  }),
  readyItemIDs: z.array(z.string().min(1)),
  blockedItemIDs: z.array(z.string().min(1)),
  fileOwnershipMap: z.record(z.string(), z.array(z.string().min(1))),
})
export type TeamBoardSnapshot = z.infer<typeof TeamBoardSnapshotSchema>

export const TeamMessageItemSchema = z.object({
  id: z.string().min(1),
  taskID: z.string().min(1),
  sessionID: z.string().min(1),
  senderAgentID: z.string().min(1),
  senderMemberName: z.string().min(1),
  recipientType: TeamMessageRecipientType,
  recipientMemberName: z.string().min(1).optional(),
  recipientSessionID: z.string().min(1).optional(),
  kind: TeamMessageKind,
  subject: z.string().min(1),
  body: z.string().min(1),
  replyToMessageID: z.string().min(1).optional(),
  evidenceLocators: EvidenceLocatorListSchema,
  createdAt: z.number().int().positive(),
})
export type TeamMessageItem = z.infer<typeof TeamMessageItemSchema>

export const TaskTeamSnapshotSchema = z.object({
  members: z.array(TeamRosterMemberSchema),
  board: TeamBoardSnapshotSchema,
  messages: z.array(TeamMessageItemSchema),
})
export type TaskTeamSnapshot = z.infer<typeof TaskTeamSnapshotSchema>
