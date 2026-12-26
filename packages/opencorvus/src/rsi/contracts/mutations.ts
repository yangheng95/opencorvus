import z from "zod"
import {
  RsiScopeSchema,
  DeploymentRefSchema,
  RsiDomainSchema,
  RsiEvalBucketSchema,
  RsiTierSchema,
  RsiAssetKindSchema,
} from "./genome"

export const RsiMutationSchema = z.strictObject({
  scope: RsiScopeSchema,
  projectID: z.string().min(1).nullable(),
  expected: DeploymentRefSchema,
  idempotencyKey: z.string().trim().min(1).max(200),
})
const evidenceRef = z.string().min(1)
export const VerifierSpecSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("workspace"),
    checkerID: z.literal("artifact-content"),
    checkerRevision: z.literal("1"),
    expectedArtifactRefs: z.array(evidenceRef).nonempty(),
    proof: z.literal("snapshot_transition").optional(),
    failureRef: evidenceRef,
    successRef: evidenceRef,
  }),
  z.strictObject({
    kind: z.literal("micro_tool"),
    toolID: evidenceRef,
    cases: z
      .array(
        z.strictObject({
          category: z.enum(["normal", "boundary", "domain_error", "holdout"]),
          input: z.record(z.string(), z.unknown()),
          expectedOutput: z.unknown(),
          expectedEffects: z.array(z.string()),
        }),
      )
      .min(5),
  }),
  z.strictObject({
    kind: z.literal("multi_turn_rubric"),
    rubricID: evidenceRef,
    requiredEvidence: z.array(evidenceRef).nonempty(),
    dimensions: z.array(evidenceRef).nonempty(),
    minScore: z.number().positive().max(1),
  }),
])
export const RsiQualificationSchema = z.strictObject({
  domain: RsiDomainSchema.optional(),
  sourceOccurrenceIDs: z.array(evidenceRef).nonempty(),
  authorized: z.literal(true),
  includeInitialSessionMemory: z
    .literal(true)
    .optional()
    .describe(
      "Authorize project workspace replays to reuse the first session prompt's frozen memory, including any injected user preferences.",
    ),
  familyID: evidenceRef,
  bucket: RsiEvalBucketSchema,
  verifier: VerifierSpecSchema,
})
export const RsiCurationBriefSchema = z
  .strictObject({
    curationOperationID: z.string().min(1),
    summary: z.string().trim().min(5).max(2000),
    hypothesis: z.string().trim().min(5).max(2000),
    focusFingerprints: z.array(z.string().min(1)).max(12).optional(),
    reviewedOccurrences: z.number().int().nonnegative(),
    reviewedSignals: z.number().int().nonnegative(),
    reviewedClusters: z.number().int().nonnegative(),
    activeDays: z.number().int().nonnegative(),
    windowHours: z.number().int().nonnegative(),
  })
  .meta({ ref: "RsiCurationBrief" })
export type RsiCurationBrief = z.infer<typeof RsiCurationBriefSchema>

export const RsiEvolveRequestSchema = RsiMutationSchema.extend({
  note: z.string().trim().min(1).max(1000).optional(),
  qualification: RsiQualificationSchema.optional(),
  curation: RsiCurationBriefSchema.optional(),
  skillName: z.string().min(1).optional(),
  mode: z.enum(["curate", "crystallize", "evolve", "prune", "qualify", "ablate"]).default("evolve"),
  sessionID: z.string().optional(),
  occurrenceID: z.string().optional(),
  maxTier: RsiTierSchema.default(2),
  targetModules: z.array(RsiAssetKindSchema).min(1).max(RsiAssetKindSchema.options.length).optional(),
})
export const RsiRollbackRequestSchema = RsiMutationSchema.extend({
  targetActivationID: z.string().min(1),
  reason: z.string().trim().min(1).max(400),
})
export const RsiRevertRequestSchema = RsiMutationSchema.extend({
  revertedActivationID: z.string().min(1),
  reason: z.string().trim().min(1).max(400),
})
export const RsiPromoteRequestSchema = RsiMutationSchema.extend({
  stagedOperationID: z.string().min(1),
  candidateCommit: z.string().regex(/^[a-f0-9]{40}$/),
})
const limit = z.number().min(0).max(100000)
const POLICY_UPDATE_FIELDS = [
  "allowedModules",
  "minEvidence",
  "autoEvolveEnabled",
  "projectAutoActivation",
  "allowBuiltinToolEvolution",
  "minTriggerOccurrences",
  "minTriggerSignals",
  "cooldownHours",
  "dailyBudgetUsd",
  "operationLimitUsd",
  "planLimitUsd",
  "gatewayDailyLimitUsd",
] as const

export const RsiPolicyUpdateRequestSchema = RsiMutationSchema.extend({
  allowedModules: z.array(RsiAssetKindSchema).nonempty().optional(),
  minEvidence: z.number().int().positive().optional(),
  autoEvolveEnabled: z.boolean().optional(),
  projectAutoActivation: z.boolean().optional(),
  allowBuiltinToolEvolution: z.boolean().optional(),
  minTriggerOccurrences: z.number().int().optional(),
  minTriggerSignals: z.number().int().optional(),
  cooldownHours: z.number().int().optional(),
  dailyBudgetUsd: limit.optional(),
  operationLimitUsd: limit.nullable().optional(),
  planLimitUsd: limit.nullable().optional(),
  gatewayDailyLimitUsd: limit.nullable().optional(),
}).superRefine((value, ctx) => {
  if (!POLICY_UPDATE_FIELDS.some((field) => value[field] !== undefined)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [],
      message: "Policy update requires at least one policy field",
    })
  }
})
export const RsiAssetEditRequestSchema = RsiMutationSchema.extend({
  microToolSource: z.string().min(1).nullable().optional(),
  extraEdits: z
    .array(
      z.strictObject({
        path: z.string().min(1),
        content: z.string().nullable(),
      }),
    )
    .max(47)
    .optional(),
  path: z.string().min(1),
  content: z.string().nullable(),
  title: z.string().min(1).max(200),
  hypothesis: z.string().max(2000).optional(),
})
export const RsiSkillActionRequestSchema = RsiMutationSchema.extend({
  skillName: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  action: z.enum(["activate", "promote_global", "archive"]),
  source: DeploymentRefSchema.optional(),
})
export const RsiBudgetResolveRequestSchema = RsiMutationSchema.extend({
  callID: z.string().min(1),
  action: z.enum(["settle_uncertain", "acknowledge_overrun"]),
  resolvedMicroUsd: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  reason: z.string().trim().min(1).max(400),
})
export type RsiMutation = z.infer<typeof RsiMutationSchema>
export type RsiEvolveRequest = z.infer<typeof RsiEvolveRequestSchema>
export type RsiPolicyUpdateRequest = z.infer<typeof RsiPolicyUpdateRequestSchema>
export type RsiSkillActionRequest = z.infer<typeof RsiSkillActionRequestSchema>
export type RsiBudgetResolveRequest = z.infer<typeof RsiBudgetResolveRequestSchema>
