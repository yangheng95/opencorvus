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

export const RsiEvaluationStatusSchema = z.enum(["evaluated", "unevaluated"])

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

export const RsiChangedAssetSchema = z
  .object({
    kind: RsiAssetKindSchema,
    key: z.string().min(1),
    action: z.enum(["added", "modified", "deleted"]),
    bytesDelta: z.number().int(),
  })
  .strict()

export const GenomeManifestSchema = z
  .object({
    schema_version: z.literal(1),
    scope: RsiScopeSchema,
    tier: RsiTierSchema,
    origin: RsiGenerationOriginSchema,
    title: z.string().min(1).max(240),
    hypothesis: z.string().min(1).max(4000),
    version_notes: z.string().max(4000).optional(),
    version_notes_source: z.enum(["explicit", "generated"]).optional(),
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
  if (/[\0\r\n]/.test(relativePath)) {
    throw new Error(`Illegal Genome asset path: ${JSON.stringify(relativePath)}`)
  }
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

export class GenomeGitError extends Error {
  readonly repoPath: string
  readonly command: string
  constructor(input: { repoPath: string; command: string; message: string }) {
    super(input.message)
    this.name = "GenomeGitError"
    this.repoPath = input.repoPath
    this.command = input.command
  }
}

export const NonBlankOpaqueRefSchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0, "Reference must not be blank")

export const DeploymentRefSchema = z
  .strictObject({
    scopeKey: NonBlankOpaqueRefSchema,
    activationID: NonBlankOpaqueRefSchema,
    commitSha: NonBlankOpaqueRefSchema,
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
  genome_size_limit_exceeded: 422,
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
      affectedProjectID?: string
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
        retryable: this.code === "lease_busy" || this.status === 429 || this.status === 503,
      },
    }
  }
}
export function domainError(error: unknown) {
  if (error instanceof RsiDomainError) return error
  if (error instanceof GenomeRepositoryCorruptError)
    return new RsiDomainError("genome_corrupt", { scopeKey: error.scopeKey })
  if (error instanceof GenomeGitError)
    return new RsiDomainError("genome_corrupt", {}, error.message)
  if (error instanceof z.ZodError) return new RsiDomainError("invalid_request")
  return new RsiDomainError("provider_unavailable")
}
