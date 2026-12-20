import z from "zod"
import {
  RsiScopeSchema,
  RsiTierSchema,
  RsiFrictionKindSchema,
  RsiSkillLifecycleSchema,
  RsiGenerationOriginSchema,
  RsiAssetKindSchema,
  RsiChangedAssetSchema,
  RsiGenerationStatusSchema,
  RsiEvaluationStatusSchema,
  RsiCriticVerdictSchema,
} from "./genome"

export const RsiAssetInventoryCountsSchema = z
  .object({
    prompts: z.number().int().nonnegative(),
    skills: z.number().int().nonnegative(),
    microTools: z.number().int().nonnegative(),
    hooks: z.number().int().nonnegative(),
    meta: z.number().int().nonnegative(),
    expertSquads: z.number().int().nonnegative(),
    totalBytes: z.number().int().nonnegative(),
  })
  .strict()
export type RsiAssetInventoryCounts = z.infer<typeof RsiAssetInventoryCountsSchema>

export const RsiExpertSquadItemSchema = z
  .object({
    scopeKey: z.string(),
    scope: RsiScopeSchema,
    projectID: z.string().nullable(),
    id: z.string(),
    namespace: z.string(),
    name: z.string(),
    label: z.string(),
    description: z.string().optional(),
    version: z.string(),
    productPillars: z
      .array(z.enum(["code", "work"]))
      .min(1)
      .max(2),
    systemRole: z.enum(["expert_squad_generator"]).optional(),
    selectorSummary: z.string(),
    selectionGuidance: z.string(),
    agentCount: z.number().int().nonnegative(),
    agents: z.array(
      z.strictObject({
        id: z.string(),
        label: z.string(),
        description: z.string().optional(),
        baseRole: z.string(),
        hasPrompt: z.boolean(),
        capabilityRefCount: z.number().int().nonnegative(),
      }),
    ),
    workflowCount: z.number().int().nonnegative(),
    workflows: z.array(
      z.strictObject({
        id: z.string(),
        label: z.string(),
        description: z.string(),
        strategy: z.enum(["adaptive", "dag", "loop", "choice"]).optional(),
        nodeCount: z.number().int().nonnegative(),
      }),
    ),
    capabilitySetCount: z.number().int().nonnegative(),
    configurationFieldCount: z.number().int().nonnegative(),
    artifactPublisherCount: z.number().int().nonnegative(),
    skillCount: z.number().int().nonnegative(),
    toolCount: z.number().int().nonnegative(),
    mcpCount: z.number().int().nonnegative(),
    fileCount: z.number().int().positive(),
    totalBytes: z.number().int().nonnegative(),
    tier: RsiTierSchema,
    packageDigest: z.string(),
    files: z.array(z.string()),
  })
  .strict()
  .meta({ ref: "RsiExpertSquadItem" })
export type RsiExpertSquadItem = z.infer<typeof RsiExpertSquadItemSchema>

export const RsiFrictionClusterSchema = z
  .object({
    fingerprint: z.string(),
    kind: RsiFrictionKindSchema,
    severity: z.enum(["low", "medium", "high"]),
    summary: z.string(),
    occurrences: z.number().int().positive(),
    projectCount: z.number().int().positive(),
    latestAt: z.number().int(),
  })
  .strict()
export type RsiFrictionCluster = z.infer<typeof RsiFrictionClusterSchema>

export const RsiEvalBankSummarySchema = z
  .object({
    assistedPerGroup: z.number().int().positive(),
    automaticDevelopment: z.number().int().positive(),
    automaticHoldout: z.number().int().positive(),
    hot: z.number().int().nonnegative(),
    anchorHoldout: z.number().int().nonnegative(),
    oodHoldout: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
  })
  .strict()
export type RsiEvalBankSummary = z.infer<typeof RsiEvalBankSummarySchema>

export const RsiSkillItemSchema = z
  .object({
    scopeKey: z.string(),
    scope: RsiScopeSchema,
    projectID: z.string().nullable(),
    skillName: z.string(),
    origin: z.enum(["crystallized", "evolved", "builtin_override", "manual", "unknown"]),
    lifecycle: RsiSkillLifecycleSchema,
    description: z.string(),
    requiredTools: z.array(z.string()),
    bundleOID: z.string(),
    associations: z.number(),
    contribution: z.number().nullable(),
    pairedSamples: z.number(),
    invocations: z.number().int().nonnegative(),
    helpedCount: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
    winRate: z.number().min(0).max(1).nullable(),
    lastUsedAt: z.number().int().nullable(),
    timeUpdated: z.number().int().nullable(),
    contentPreview: z.string(),
  })
  .strict()
export type RsiSkillItem = z.infer<typeof RsiSkillItemSchema>

export const RsiGenerationItemSchema = z
  .object({
    scopeKey: z.string(),
    commitSha: z.string(),
    scope: RsiScopeSchema,
    projectID: z.string().nullable(),
    parentCommits: z.array(z.string()),
    tier: RsiTierSchema,
    origin: RsiGenerationOriginSchema,
    title: z.string(),
    hypothesis: z.string(),
    versionNotes: z.string(),
    modules: z.array(RsiAssetKindSchema),
    changedAssets: z.array(RsiChangedAssetSchema),
    status: RsiGenerationStatusSchema,
    evaluationStatus: RsiEvaluationStatusSchema,
    passRate: z.number().nullable(),
    holdoutPassRate: z.number().nullable(),
    tokenDeltaPct: z.number().nullable(),
    genomeBytes: z.number().int().nonnegative(),
    smokeBootOk: z.boolean(),
    criticVerdict: RsiCriticVerdictSchema,
    criticNotes: z.string().nullable(),
    activationID: z.string().nullable(),
    isActive: z.boolean(),
    isLastKnownGood: z.boolean(),
    isStaged: z.boolean(),
    timeCreated: z.number().int(),
  })
  .strict()
export type RsiGenerationItem = z.infer<typeof RsiGenerationItemSchema>

export const RsiAssetFileEntrySchema = z
  .object({
    path: z.string(),
    kind: RsiAssetKindSchema,
    tier: RsiTierSchema,
    overriddenInScope: z.boolean(),
    effectiveSource: z.enum(["factory", "global", "model_slice", "project"]),
    bytes: z.number().int().nonnegative(),
  })
  .strict()
export type RsiAssetFileEntry = z.infer<typeof RsiAssetFileEntrySchema>
