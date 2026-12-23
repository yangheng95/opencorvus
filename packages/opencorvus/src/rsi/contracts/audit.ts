import z from "zod"
import { RsiScopeSchema, RsiAssetKindSchema, DeploymentRefSchema, RsiTierSchema, RsiChangedAssetSchema } from "./genome"

export const RsiAuditActionSchema = z.enum([
  "cancel",
  "evolution_cycle",
  "skill_crystallize",
  "ablation_prune",
  "generation_commit",
  "generation_promote",
  "generation_rollback",
  "circuit_breaker_rollback",
  "policy_update",
  "asset_edit",
  "skill_action",
  "daemon_maintenance",
  "budget_resolution",
])
export type RsiAuditAction = z.infer<typeof RsiAuditActionSchema>

export const RsiAuditActorSchema = z.enum(["user", "daemon", "fast_loop", "circuit_breaker", "system"])
export type RsiAuditActor = z.infer<typeof RsiAuditActorSchema>

export const RsiAuditStatusSchema = z.enum(["ok", "staged", "noop", "rejected", "error"])
export type RsiAuditStatus = z.infer<typeof RsiAuditStatusSchema>

export const RsiAuditLogItemSchema = z
  .object({
    seq: z.number().int(),
    operationID: z.string().nullable(),
    correlationID: z.string().nullable(),
    id: z.string(),
    scopeKey: z.string(),
    scope: RsiScopeSchema,
    projectID: z.string().nullable(),
    action: RsiAuditActionSchema,
    actor: RsiAuditActorSchema,
    status: RsiAuditStatusSchema,
    commitSha: z.string().nullable(),
    previousCommitSha: z.string().nullable(),
    modules: z.array(RsiAssetKindSchema),
    title: z.string(),
    summary: z.string(),
    details: z.record(z.string(), z.unknown()),
    costUsd: z.number().nonnegative(),
    timeCreated: z.number().int(),
  })
  .strict()
export type RsiAuditLogItem = z.infer<typeof RsiAuditLogItemSchema>

export const RsiAuditLogsResponseSchema = z
  .object({
    logs: z.array(RsiAuditLogItemSchema),
    nextBeforeSeq: z.number().nullable(),
  })
  .strict()
export type RsiAuditLogsResponse = z.infer<typeof RsiAuditLogsResponseSchema>

export const RsiDurableEventSchema = z
  .strictObject({
    seq: z.number().int(),
    auditID: z.string(),
    operationID: z.string().nullable(),
    correlationID: z.string().nullable(),
    scope: z.strictObject({ scope: RsiScopeSchema, projectID: z.string().nullable() }),
    kind: z.enum(["audit", "stage", "activate", "rollback", "breaker", "supersede"]),
    deploymentBefore: DeploymentRefSchema.nullable(),
    deploymentAfter: DeploymentRefSchema.nullable(),
    generationCommit: z.string().nullable(),
    effectiveTier: RsiTierSchema.nullable(),
    modules: z.array(RsiAssetKindSchema),
    changedAssets: z.array(RsiChangedAssetSchema),
    costMicroUsd: z.number().nullable(),
    title: z.string(),
    versionNotes: z.string(),
    createdAt: z.number(),
    reasonCode: z.string(),
    status: RsiAuditStatusSchema,
  })
  .meta({ ref: "RsiDurableEvent" })
export type RsiDurableEvent = z.infer<typeof RsiDurableEventSchema>
export const RsiEventPageSchema = z.strictObject({
  gatewayInstanceID: z.string(),
  events: z.array(RsiDurableEventSchema),
  nextCursor: z.number(),
  highWatermark: z.number(),
  hasMore: z.boolean(),
  retainedFrom: z.number(),
  recovery: z
    .array(z.strictObject({ deployment: DeploymentRefSchema, stagedOperationID: z.string().nullable() }))
    .optional(),
})
