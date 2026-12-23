import { RsiOperationSchema } from "./operation"
import z from "zod"
import { RsiPointerSummarySchema } from "./pointer"
import {
  RsiAssetInventoryCountsSchema,
  RsiFrictionClusterSchema,
  RsiEvalBankSummarySchema,
  RsiSkillItemSchema,
  RsiExpertSquadItemSchema,
  RsiGenerationItemSchema,
  RsiAssetFileEntrySchema,
} from "./inventory"
import { RsiAuditLogItemSchema } from "./audit"
import { RsiScopeSchema, DeploymentRefSchema, RsiAssetKindSchema, RsiTierSchema } from "./genome"

export const RsiOperationDetailsSchema = RsiOperationSchema.extend({
  plans: z.array(
    z.strictObject({
      id: z.string(),
      purpose: z.string(),
      state: z.string(),
      modelID: z.string(),
      apiModelID: z.string(),
    }),
  ),
  runs: z.array(
    z.strictObject({
      id: z.string(),
      planID: z.string(),
      pairID: z.string(),
      arm: z.string(),
      rep: z.number(),
      attempt: z.number(),
      state: z.string(),
      revisionID: z.string(),
    }),
  ),
  charges: z.array(
    z.strictObject({
      callID: z.string(),
      runID: z.string().nullable(),
      usageID: z.string().nullable(),
      state: z.string(),
      micro: z.number().nullable(),
    }),
  ),
  edges: z.array(z.strictObject({ src: z.string(), rel: z.string(), dst: z.string() })),
  audits: z.array(z.strictObject({ seq: z.number(), id: z.string(), operationID: z.string() })),
  activations: z.array(z.strictObject({ id: z.string(), priorID: z.string().nullable(), commitSha: z.string() })),
}).meta({ ref: "RsiOperationDetails" })
export const RsiLineageSchema = z.strictObject({
  id: z.string(),
  priorID: z.string().nullable(),
  commitSha: z.string(),
  priorCommit: z.string().nullable(),
  time: z.number(),
})
export const RsiPlanSummarySchema = z.strictObject({
  id: z.string(),
  operationID: z.string(),
  state: z.enum([
    "sealed",
    "running",
    "draining",
    "passed",
    "regressed",
    "insufficient",
    "flaky",
    "infra",
    "timeout",
    "cancelled",
    "budget",
  ]),
  base: z.number(),
  candidate: z.number(),
  total: z.number(),
  reason: z.string().nullable(),
  verifiers: z.array(z.string()),
})
export const RsiReplayIsolationSchema = z
  .strictObject({
    available: z.boolean(),
    backend: z.string(),
    shellFilesystemEnforcement: z.string(),
    networkEnforcement: z.string(),
    reason: z.literal("sandbox_unavailable").optional(),
  })
  .meta({ ref: "RsiReplayIsolation" })
export type RsiReplayIsolation = z.infer<typeof RsiReplayIsolationSchema>

export const RsiOverviewResponseSchema = z
  .object({
    eliteCommits: z.array(z.string()),
    gatewayInstanceID: z.string(),
    replayIsolation: RsiReplayIsolationSchema,
    lineage: z.array(RsiLineageSchema),
    operations: z.array(RsiOperationSchema),
    plans: z.array(RsiPlanSummarySchema),
    global: RsiPointerSummarySchema,
    project: RsiPointerSummarySchema.nullable(),
    globalInventory: RsiAssetInventoryCountsSchema,
    projectInventory: RsiAssetInventoryCountsSchema.nullable(),
    frictionClusters: z.array(RsiFrictionClusterSchema),
    evalBank: RsiEvalBankSummarySchema,
    replaySources: z.array(
      z.strictObject({
        occurrenceID: z.string(),
        title: z.string(),
        time: z.number(),
        kind: z.enum(["session", "task", "mission"]),
        initialTree: z.string().nullable(),
        finalTree: z.string().nullable(),
        hasInitialSessionMemory: z.boolean(),
        delivery: z.string(),
        agent: z.string(),
      }),
    ),
    skills: z.array(RsiSkillItemSchema),
    expertSquads: z.array(RsiExpertSquadItemSchema),
    recentGenerations: z.array(RsiGenerationItemSchema),
    recentLogs: z.array(RsiAuditLogItemSchema),
    assets: z.array(RsiAssetFileEntrySchema),
  })
  .strict()
export type RsiOverviewResponse = z.infer<typeof RsiOverviewResponseSchema>

export const RsiGenerationDiffResponseSchema = z
  .object({
    scope: RsiScopeSchema,
    commitSha: z.string(),
    baseCommitSha: z.string(),
    diffText: z.string(),
    generation: RsiGenerationItemSchema.nullable(),
  })
  .strict()
export type RsiGenerationDiffResponse = z.infer<typeof RsiGenerationDiffResponseSchema>

export const RsiAssetContentResponseSchema = z
  .object({
    scope: RsiScopeSchema,
    projectID: z.string().nullable(),
    deployment: DeploymentRefSchema,
    baseCommit: z.string(),
    path: z.string(),
    kind: RsiAssetKindSchema,
    tier: RsiTierSchema,
    effectiveSource: z.enum(["factory", "global", "model_slice", "project"]),
    overriddenInScope: z.boolean(),
    content: z.string(),
    factoryContent: z.string().nullable(),
  })
  .strict()
export type RsiAssetContentResponse = z.infer<typeof RsiAssetContentResponseSchema>
