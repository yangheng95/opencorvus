import z from "zod"
import { RsiAssetKindSchema, RsiScopeSchema, DeploymentRefSchema } from "./genome"

const RsiTriggerPolicySchema = z
  .strictObject({
    minOccurrences: z.number().int().positive(),
    minSignals: z.number().int().positive(),
    cooldownHours: z.number().int().nonnegative(),
  })
  .meta({ ref: "RsiTriggerPolicy" })
export type RsiTriggerPolicy = z.infer<typeof RsiTriggerPolicySchema>

export const triggerLimits = Object.freeze({
  minimum: Object.freeze({ minOccurrences: 2, minSignals: 1, cooldownHours: 0 }),
  maximum: Object.freeze({ minOccurrences: 1000, minSignals: 200, cooldownHours: 720 }),
})

export const longTermWindowLimits = Object.freeze({
  productionWindowThresholdHours: 24,
  minActiveDays: 2,
  minObservationSpanHours: 12,
  minSignalSessions: 2,
  minSignalSpanHours: 12,
})

const RsiTriggerReadinessReasonSchema = z.enum([
  "ready",
  "auto_evolve_disabled",
  "factory_mode",
  "operation_in_flight",
  "staged_approval_pending",
  "cooldown_active",
  "window_accumulating",
  "insufficient_occurrences",
  "insufficient_signal_confidence",
  "insufficient_cross_project_clusters",
])
export type RsiTriggerReadinessReason = z.infer<typeof RsiTriggerReadinessReasonSchema>

export const RsiTriggerReadinessSchema = z
  .strictObject({
    ready: z.boolean(),
    reason: RsiTriggerReadinessReasonSchema,
    newOccurrences: z.number().int().nonnegative(),
    requiredOccurrences: z.number().int().positive(),
    activeDays: z.number().int().nonnegative(),
    requiredActiveDays: z.number().int().positive(),
    windowElapsedHours: z.number().int().nonnegative(),
    windowRequiredHours: z.number().int().nonnegative(),
    recurringSignals: z.number().int().nonnegative(),
    requiredSignals: z.number().int().positive(),
    freshSignals: z.number().int().nonnegative(),
    signalSessions: z.number().int().nonnegative(),
    signalSpanHours: z.number().int().nonnegative(),
    qualifyingProjects: z.number().int().nonnegative(),
    requiredProjects: z.number().int().positive(),
    lastAutoEvolutionAt: z.number().int().nullable(),
    nextEligibleAt: z.number().int().nullable(),
    cooldownHours: z.number().int().nonnegative(),
  })
  .meta({ ref: "RsiTriggerReadiness" })
export type RsiTriggerReadiness = z.infer<typeof RsiTriggerReadinessSchema>

export const RsiOperatorPolicySummarySchema = z
  .strictObject({
    allowedModules: z.array(RsiAssetKindSchema).nullable(),
    minEvidence: z.number().int().positive().nullable(),
    operationLimitUsd: z.number().nonnegative().nullable(),
    planLimitUsd: z.number().nonnegative().nullable(),
    gatewayDailyLimitUsd: z.number().nonnegative().nullable(),
  })
  .meta({ ref: "RsiOperatorPolicySummary" })
export type RsiOperatorPolicySummary = z.infer<typeof RsiOperatorPolicySummarySchema>

export const RsiPointerSummarySchema = z
  .object({
    scopeKey: z.string(),
    scope: RsiScopeSchema,
    projectID: z.string().nullable(),
    repoPath: z.string(),
    factoryMode: z.boolean(),
    deployment: DeploymentRefSchema,
    stagedOperationID: z.string().nullable(),
    uncertainMicro: z.number(),
    activeCommit: z.string(),
    lastKnownGoodCommit: z.string(),
    stagedCommit: z.string().nullable(),
    consecutiveBootFailures: z.number().int().nonnegative(),
    activeCommitVerifiedRuns: z.number().int().nonnegative(),
    autoEvolveEnabled: z.boolean(),
    projectAutoActivation: z.boolean(),
    allowBuiltinToolEvolution: z.boolean(),
    operatorPolicy: RsiOperatorPolicySummarySchema,
    triggerPolicy: RsiTriggerPolicySchema,
    triggerLimits: z.strictObject({ minimum: RsiTriggerPolicySchema, maximum: RsiTriggerPolicySchema }),
    triggerReadiness: RsiTriggerReadinessSchema,
    dailyBudgetUsd: z.number().nonnegative(),
    spentTodayUsd: z.number().nonnegative(),
    reservedBudgetUsd: z.number().nonnegative(),
    cycleCounter: z.number().int().nonnegative(),
    timeUpdated: z.number().int(),
  })
  .strict()
export type RsiPointerSummary = z.infer<typeof RsiPointerSummarySchema>

// Trigger statistics belong to the operator overview. Resolving a deployment must
// not scan every observation or recursively compile the policy of its own tree.
export const RsiPointerStateSchema = RsiPointerSummarySchema.omit({ triggerReadiness: true })
export type RsiPointerState = z.infer<typeof RsiPointerStateSchema>
