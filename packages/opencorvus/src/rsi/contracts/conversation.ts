import z from "zod"
import { RsiTierSchema, RsiChangedAssetSchema, DeploymentRefSchema, RsiScopeSchema } from "./genome"
import { RsiOperationSchema } from "./operation"

export const RsiConversationRoleSchema = z.enum(["user", "assistant", "tool", "gateway"])
export const RsiConversationParticipantSchema = z.enum([
  "user",
  "curator",
  "proposer",
  "crystallizer",
  "critic",
  "tool",
  "gateway",
])
export const RsiConversationMessageKindSchema = z.enum([
  "request",
  "assistant_turn",
  "tool_call",
  "evaluation",
  "outcome",
])
export const RsiConversationMessageStatusSchema = z.enum(["streaming", "completed", "error"])
export const RsiConversationStatusSchema = z.enum([
  "running",
  "staged",
  "activated",
  "noop",
  "rejected",
  "failed",
  "cancelled",
])

export const RsiConversationMessageSchema = z
  .strictObject({
    seq: z.number().int().positive(),
    id: z.string(),
    correlationID: z.string(),
    operationID: z.string(),
    scopeKey: z.string(),
    role: RsiConversationRoleSchema,
    participant: RsiConversationParticipantSchema,
    kind: RsiConversationMessageKindSchema,
    status: RsiConversationMessageStatusSchema,
    content: z.string(),
    reasoning: z.string(),
    metadata: z.record(z.string(), z.unknown()),
    timeCreated: z.number().int(),
    timeUpdated: z.number().int(),
  })
  .meta({ ref: "RsiConversationMessage" })
export type RsiConversationMessage = z.infer<typeof RsiConversationMessageSchema>

export const RsiConversationStagedInfoSchema = z
  .strictObject({
    operationID: z.string(),
    candidateCommit: z.string(),
    baseCommitSha: z.string(),
    title: z.string(),
    versionNotes: z.string(),
    tier: RsiTierSchema,
    changedAssets: z.array(RsiChangedAssetSchema),
    deployment: DeploymentRefSchema,
  })
  .meta({ ref: "RsiConversationStagedInfo" })

export const RsiConversationRollbackTargetSchema = z
  .strictObject({
    activationID: z.string(),
    targetActivationID: z.string(),
    targetCommitSha: z.string(),
    currentCommitSha: z.string(),
    deployment: DeploymentRefSchema,
  })
  .meta({ ref: "RsiConversationRollbackTarget" })

export const RsiConversationSummarySchema = z
  .strictObject({
    correlationID: z.string(),
    scope: RsiScopeSchema,
    scopeKey: z.string(),
    projectID: z.string().nullable(),
    status: RsiConversationStatusSchema,
    automatic: z.boolean(),
    title: z.string(),
    summary: z.string(),
    reasonCode: z.string(),
    commitSha: z.string().nullable(),
    baseCommitSha: z.string().nullable(),
    activationID: z.string().nullable(),
    canRollback: z.boolean(),
    stagedOperationID: z.string().nullable(),
    messageCount: z.number().int().nonnegative(),
    costMicro: z.number().int().nonnegative(),
    createdAt: z.number().int(),
    updatedAt: z.number().int(),
  })
  .meta({ ref: "RsiConversationSummary" })
export type RsiConversationSummary = z.infer<typeof RsiConversationSummarySchema>

export const RsiConversationSnapshotSchema = RsiConversationSummarySchema.extend({
  activeOperationID: z.string().nullable(),
  stagedOperation: RsiConversationStagedInfoSchema.nullable(),
  rollbackTarget: RsiConversationRollbackTargetSchema.nullable(),
  latestOperation: RsiOperationSchema.nullable(),
  messages: z.array(RsiConversationMessageSchema),
}).meta({ ref: "RsiConversationSnapshot" })
export type RsiConversationSnapshot = z.infer<typeof RsiConversationSnapshotSchema>

export const RsiConversationListResponseSchema = z
  .strictObject({ conversations: z.array(RsiConversationSummarySchema) })
  .meta({ ref: "RsiConversationListResponse" })

export const RsiConversationStreamEventSchema = z
  .discriminatedUnion("type", [
    z.strictObject({ type: z.literal("conversation.connected"), snapshot: RsiConversationSnapshotSchema }),
    z.strictObject({ type: z.literal("message.upsert"), message: RsiConversationMessageSchema }),
    z.strictObject({
      type: z.literal("message.delta"),
      id: z.string(),
      correlationID: z.string(),
      field: z.enum(["content", "reasoning"]),
      delta: z.string(),
      timeUpdated: z.number().int(),
    }),
    z.strictObject({ type: z.literal("state.updated"), snapshot: RsiConversationSnapshotSchema }),
  ])
  .meta({ ref: "RsiConversationStreamEvent" })
export type RsiConversationStreamEvent = z.infer<typeof RsiConversationStreamEventSchema>
