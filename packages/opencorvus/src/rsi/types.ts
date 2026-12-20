import z from "zod"

export const RsiScopeSchema = z.enum(["global", "project"])
export type RsiScope = z.infer<typeof RsiScopeSchema>

export const RsiTierSchema = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)])
export type RsiTier = z.infer<typeof RsiTierSchema>

export const RsiAssetKindSchema = z.enum(["prompt", "skill", "micro_tool", "hook", "meta", "expert_squad"])
export type RsiAssetKind = z.infer<typeof RsiAssetKindSchema>

export const RsiGenerationOriginSchema = z.enum([
  "seed",
  "fast_compile",
  "slow_evolve",
  "ablation_prune",
  "manual",
  "rollback",
])
export type RsiGenerationOrigin = z.infer<typeof RsiGenerationOriginSchema>

export const RsiGenerationStatusSchema = z.enum([
  "experimental",
  "staged_l2",
  "active",
  "rejected",
  "rolled_back",
  "pruned",
])
export type RsiGenerationStatus = z.infer<typeof RsiGenerationStatusSchema>

export const RsiCriticVerdictSchema = z.enum(["approved", "rejected", "inconclusive", "skipped"])
export type RsiCriticVerdict = z.infer<typeof RsiCriticVerdictSchema>

export const RsiEvaluationStatusSchema = z.enum(["evaluated", "unevaluated"])
export type RsiEvaluationStatus = z.infer<typeof RsiEvaluationStatusSchema>

export const RsiFrictionKindSchema = z.enum([
  "verified_error_recovery",
  "verifier_rejection_recovery",
  "unresolved_quality",
  "repeat_execution",
  "user_rewind",
  "post_edit_correction",
  "unattributed_edit",
  "prefix_cache_regression",
  "skill_contract_failure",
])
export type RsiFrictionKind = z.infer<typeof RsiFrictionKindSchema>

export const RsiEvalBucketSchema = z.enum(["hot", "anchor_holdout", "ood_holdout", "meta_holdout"])
export type RsiEvalBucket = z.infer<typeof RsiEvalBucketSchema>

export const RsiSkillLifecycleSchema = z.enum([
  "experimental",
  "active",
  "candidate_global",
  "prune_candidate",
  "archived",
])
export type RsiSkillLifecycle = z.infer<typeof RsiSkillLifecycleSchema>

export const RsiChangedAssetSchema = z
  .object({
    kind: RsiAssetKindSchema,
    key: z.string().min(1),
    action: z.enum(["added", "modified", "deleted"]),
    bytesDelta: z.number().int(),
  })
  .strict()
export type RsiChangedAsset = z.infer<typeof RsiChangedAssetSchema>

export const GenomeManifestSchema = z
  .object({
    schema_version: z.literal(1),
    scope: RsiScopeSchema,
    tier: RsiTierSchema,
    origin: RsiGenerationOriginSchema,
    title: z.string().min(1).max(240),
    hypothesis: z.string().min(1).max(4000),
    version_notes: z.string().max(4000).optional(),
    parent_commits: z.array(z.string()),
    changed_assets: z.array(RsiChangedAssetSchema),
    created_at: z.number().int().nonnegative(),
  })
  .strict()
export type GenomeManifest = z.infer<typeof GenomeManifestSchema>

export const GenomeMicroToolSpecSchema = z
  .object({
    id: z
      .string()
      .regex(/^[a-z][a-z0-9_]{2,63}$/, "Micro-tool ID must be lowercase alphanumeric/underscore (3..64 chars)"),
    description: z.string().min(1).max(1200),
    readonly: z.boolean().default(true),
    timeout_ms: z.number().int().min(500).max(60_000).default(15_000),
    parameters: z.record(z.string(), z.unknown()).default({
      type: "object",
      properties: {},
      additionalProperties: false,
    }),
  })
  .strict()
export type GenomeMicroToolSpec = z.infer<typeof GenomeMicroToolSpecSchema>

export const GenomeMetaPolicySchema = z
  .object({
    schema_version: z.literal(1),
    max_cost_micro_usd: z.number().int().nonnegative().optional(),
    min_evidence: z.number().int().positive().optional(),
    allowed_modules: z.array(RsiAssetKindSchema).nonempty().optional(),
    max_changed_assets_per_cycle: z.number().int().min(1).max(16),
    max_net_byte_growth: z.number().int().min(256).max(131_072),
    prune_every_n_cycles: z.number().int().min(2).max(20),
    min_cross_project_count_for_global: z.number().int().min(2).max(10),
    skill_promotion_min_invocations: z.number().int().min(1).max(50),
    skill_promotion_min_win_rate: z.number().min(0.5).max(1),
    skill_prune_unused_days: z.number().int().min(3).max(180),
    circuit_breaker_max_failures: z.number().int().min(2).max(10),
  })
  .strict()
export const GenomePolicyPatchSchema = GenomeMetaPolicySchema.omit({ schema_version: true })
  .partial()
  .extend({ schema_version: z.literal(1) })
  .strict()
export type GenomeMetaPolicy = z.infer<typeof GenomeMetaPolicySchema>

export function rsiScopeKey(scope: RsiScope, projectID?: string | null): string {
  if (scope === "global") return "global"
  if (!projectID || !projectID.trim()) {
    throw new Error("Project RSI scope requires a non-empty projectID")
  }
  return `project:${projectID.trim()}`
}

export const modelFamilies = ["openai", "claude", "gemini", "deepseek", "qwen", "general"] as const
export type ModelFamily = (typeof modelFamilies)[number]
export const RsiDomainSchema = z.enum([
  "coding",
  "research",
  "analysis",
  "task_recovery",
  "mission_coordination",
  "tool_compilation",
])

// The family belongs to the catalog entry, shared by its public and wire IDs.
export function normalizeModelFamily(family?: string | null): ModelFamily {
  const key = family
    ?.trim()
    .toLowerCase()
    .split(/[-_.:/]/)[0]
  switch (key) {
    case "gpt":
    case "codex":
    case "o1":
    case "o3":
    case "o4":
    case "openai":
      return "openai"
    case "anthropic":
    case "claude":
      return "claude"
    case "gemini":
    case "deepseek":
    case "qwen":
      return key
    default:
      return "general"
  }
}

export interface ClassifiedGenomePath {
  readonly kind: RsiAssetKind
  readonly tier: RsiTier
  readonly key: string
}

/**
 * Deterministic 4-tier blast-radius classification for every mutable path inside a Genome repository.
 */
export function classifyGenomeAssetPath(
  relativePath: string,
  options?: { microToolReadonly?: boolean; hookHasExecutableCommand?: boolean; expertSquadHighRisk?: boolean },
): ClassifiedGenomePath {
  const clean = relativePath.replaceAll("\\", "/").replace(/^\/+/, "")
  if (!clean || clean.includes("..") || clean.startsWith(".git/")) {
    throw new Error(`Illegal Genome asset path: ${JSON.stringify(relativePath)}`)
  }
  if (clean === "genome.json") {
    return { kind: "meta", tier: 1, key: clean }
  }
  if (clean.startsWith("skills/")) {
    return { kind: "skill", tier: 1, key: clean }
  }
  if (clean.startsWith("micro-tools/")) {
    const tier: RsiTier = options?.microToolReadonly === false ? 4 : 1
    return { kind: "micro_tool", tier, key: clean }
  }
  if (clean.startsWith("expert-squads/")) {
    const rest = clean.slice("expert-squads/".length)
    const slash = rest.indexOf("/")
    if (slash <= 0 || slash >= rest.length - 1) {
      throw new Error(`Illegal Expert Squad Genome asset path: ${JSON.stringify(relativePath)}`)
    }
    const rel = rest.slice(slash + 1)
    const highRiskByPath =
      rel.startsWith("tools/") ||
      rel.startsWith("mcp/") ||
      rel.startsWith("lib/") ||
      rel.startsWith("assets/") ||
      /^agents\/[^/]+\/(tools|mcp|lib)\//.test(rel)
    const tier: RsiTier = highRiskByPath || options?.expertSquadHighRisk === true ? 4 : 2
    return { kind: "expert_squad", tier, key: clean }
  }
  if (clean === "prompts/modes/memory.txt") {
    return { kind: "prompt", tier: 1, key: clean }
  }
  if (clean === "hooks/hooks.json") {
    // Any declarative hook that executes shell commands requires explicit Tier 4 L2 approval.
    const tier: RsiTier = options?.hookHasExecutableCommand !== false ? 4 : 2
    return { kind: "hook", tier, key: clean }
  }
  if (clean.startsWith("prompts/") || clean.startsWith("overrides/models/")) {
    return { kind: "prompt", tier: 3, key: clean }
  }
  if (clean.startsWith("meta/")) {
    return { kind: "meta", tier: 4, key: clean }
  }
  throw new Error(`Unrecognized Genome asset path outside declared mutable surface: ${JSON.stringify(clean)}`)
}

export class GenomeRuntimeFault extends Error {
  constructor(
    readonly scopeKey: string,
    readonly code: "boot" | "resolve" | "contract" | "hook",
    readonly assetPath: string,
    readonly evidenceRef: string,
  ) {
    super(code)
  }
}
export class GenomeRepositoryCorruptError extends Error {
  readonly code = "genome_corrupt" as const
  readonly scopeKey: string
  readonly repoPath: string

  constructor(input: { scopeKey: string; repoPath: string; message: string }) {
    super(input.message)
    this.name = "GenomeRepositoryCorruptError"
    this.scopeKey = input.scopeKey
    this.repoPath = input.repoPath
  }
}

export const DeploymentRefSchema = z
  .strictObject({
    scopeKey: z.string(),
    activationID: z.string().min(1),
    commitSha: z.string().min(1),
    revision: z.number().int().positive(),
  })
  .meta({ ref: "RsiDeploymentRef" })
export type DeploymentRef = z.infer<typeof DeploymentRefSchema>
export type ScopeRef = { scope: "global"; projectID: null } | { scope: "project"; projectID: string }
export const errorStatuses = {
  invalid_request: 400,
  project_identity_required: 400,
  operator_policy_denied: 403,
  builtin_tool_evolution_disabled: 403,
  factory_mode_locked: 403,
  project_not_found: 404,
  generation_not_found: 404,
  operation_not_found: 404,
  genome_conflict: 409,
  staged_superseded: 409,
  generation_not_head: 409,
  revert_dependency_conflict: 409,
  comparison_cohort_required: 422,
  policy_self_expansion: 422,
  insufficient_evidence: 422,
  idempotency_conflict: 409,
  lease_busy: 409,
  operation_cancelled: 409,
  operation_interrupted: 503,
  task_execution_failed: 422,
  event_cursor_expired: 410,
  invalid_genome: 422,
  invalid_meta_policy: 422,
  hook_target_unresolved: 422,
  hook_matcher_empty: 422,
  duplicate_hook_identity: 422,
  hook_destination_denied: 422,
  hook_dependency_conflict: 422,
  duplicate_instruction_block: 422,
  prefix_budget_exceeded: 422,
  skill_tool_unresolved: 422,
  holdout_family_exposed: 422,
  model_identity_mismatch: 422,
  workspace_unreproducible: 422,
  factory_revision_unavailable: 503,
  cross_module_invariant_failed: 422,
  tier_exceeded: 422,
  module_scope_exceeded: 422,
  generation_not_promotable: 422,
  generation_never_activated: 422,
  evaluation_incomplete: 422,
  replay_step_limit: 422,
  rubric_invalid_response: 422,
  rubric_unbound_evidence: 422,
  rubric_inconclusive: 422,
  model_not_configured: 422,
  no_changes: 422,
  skill_promotion_evidence_required: 422,
  invalid_oracle: 422,
  deployment_precondition_required: 428,
  genome_budget_exhausted: 429,
  operation_cost_cap_exceeded: 429,
  genome_corrupt: 503,
  sandbox_unavailable: 503,
  pricing_unavailable: 503,
  provider_unavailable: 503,
  budget_ledger_inconsistent: 503,
  quote_overrun: 503,
} as const
export type RsiErrorCode = keyof typeof errorStatuses
export class RsiDomainError extends Error {
  constructor(
    readonly code: RsiErrorCode | "timeout",
    readonly context: {
      operationID?: string
      correlationID?: string
      scopeKey?: string
      expected?: DeploymentRef
      actual?: DeploymentRef
      affectedAssets?: string[]
      subsequentActivations?: string[]
      retainedFrom?: number
      earliestSeq?: number | null
      gap?: { from: number; to: number }
      history?: string
    } = {},
    message: string = code,
  ) {
    super(message)
  }
  get status() {
    // A decision deadline is an internal operation outcome, outside the route error vocabulary.
    return this.code === "timeout" ? 503 : errorStatuses[this.code]
  }
  response() {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...this.context,
        correlationID: this.context.correlationID ?? crypto.randomUUID(),
        retryable: [409, 429, 503].includes(this.status),
      },
    }
  }
}
export function domainError(error: unknown) {
  if (error instanceof RsiDomainError) return error
  if (error instanceof GenomeRepositoryCorruptError)
    return new RsiDomainError("genome_corrupt", { scopeKey: error.scopeKey })
  if (error instanceof z.ZodError) return new RsiDomainError("invalid_request")
  return new RsiDomainError("provider_unavailable")
}
export const RsiOperationSchema = z
  .strictObject({
    operationID: z.string(),
    correlationID: z.string(),
    scopeKey: z.string(),
    state: z.enum([
      "queued",
      "running",
      "cancelling",
      "reconciling",
      "activated",
      "staged",
      "promoted",
      "superseded",
      "rejected",
      "cancelled",
      "failed",
      "conflict",
      "noop",
      "done",
    ]),
    phase: z.string(),
    reasonCode: z.string(),
    candidateCommit: z.string().nullable(),
    activationID: z.string().nullable(),
    auditID: z.string().nullable(),
    eventSeq: z.number().nullable(),
    costMicro: z.number(),
    pendingMicro: z.number(),
    evidence: z.record(z.string(), z.unknown()).nullable(),
    evaluation: z.record(z.string(), z.unknown()).nullable(),
  })
  .meta({ ref: "RsiOperation" })
export type RsiOperation = z.infer<typeof RsiOperationSchema>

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

export const RsiTriggerPolicySchema = z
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

export const RsiTriggerReadinessReasonSchema = z.enum([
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
    productPillars: z.array(z.enum(["code", "work"])).min(1).max(2),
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
export const RsiOverviewResponseSchema = z
  .object({
    eliteCommits: z.array(z.string()),
    gatewayInstanceID: z.string(),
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
  includeInitialSessionMemory: z.literal(true).optional().describe(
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
  targetModules: z.array(RsiAssetKindSchema).min(1).max(6).optional(),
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
export type RsiMutation = z.infer<typeof RsiMutationSchema>
export type RsiEvolveRequest = z.infer<typeof RsiEvolveRequestSchema>
export type RsiPolicyUpdateRequest = z.infer<typeof RsiPolicyUpdateRequestSchema>
export type RsiSkillActionRequest = z.infer<typeof RsiSkillActionRequestSchema>
