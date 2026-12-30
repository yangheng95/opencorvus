import { Decimal } from "decimal.js"
import z from "zod"
import {
  NonBlankOpaqueRefSchema,
  RsiDomainError,
  DeploymentRefSchema,
  RsiDomainSchema,
  RsiEvalBucketSchema,
  RsiTierSchema,
  RsiAssetKindSchema,
} from "./genome"
import { triggerLimits } from "./pointer"

const mutationIdentity = z.discriminatedUnion("scope", [
  z.object({ scope: z.literal("global"), projectID: z.null() }),
  z.object({ scope: z.literal("project"), projectID: z.string().min(1).regex(/^\S(?:[\s\S]*\S)?$/) }),
])

export function assertMutationIdentity(
  input: { scope: string; projectID: string | null },
): asserts input is z.infer<typeof mutationIdentity> {
  if (mutationIdentity.safeParse(input).success) return
  if (input.scope === "project" && (typeof input.projectID !== "string" || !input.projectID.trim())) {
    throw new RsiDomainError("project_identity_required")
  }
  throw new RsiDomainError("invalid_request")
}

function mutationSchema<T extends z.ZodRawShape>(fields: T, branchMeta?: Record<string, unknown>) {
  const shape = {
    expected: DeploymentRefSchema,
    idempotencyKey: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .refine((value) => value.isWellFormed(), "idempotencyKey must contain valid Unicode scalar values"),
    ...fields,
  }
  const [global, project] = mutationIdentity.options
  const globalBranch = branchMeta ? global.strict().extend(shape).meta(branchMeta) : global.strict().extend(shape)
  const projectBranch = branchMeta ? project.strict().extend(shape).meta(branchMeta) : project.strict().extend(shape)
  return z.discriminatedUnion("scope", [globalBranch, projectBranch])
}

export const RsiMutationSchema = mutationSchema({})
const evidenceRef = z.string().min(1)
const workspaceExpectedArtifactRef = z
  .string()
  .min(1)
  .describe(
    'JSON-encoded workspace artifact expectation: {"path":"relative/file.txt","format":"text","content":"..."} or {"path":"relative/data.json","format":"json","content":{...}}. `path` must be a workspace-relative path without traversal.',
  )
export const VerifierSpecSchema = z.discriminatedUnion("kind", [
  z
    .strictObject({
      kind: z.literal("workspace"),
      checkerID: z.literal("artifact-content"),
      checkerRevision: z.literal("1"),
      expectedArtifactRefs: z
        .array(workspaceExpectedArtifactRef)
        .nonempty()
        .describe(
          'Non-empty list of JSON-serialized workspace artifact expectations, e.g. \'{"path":"out.txt","format":"text","content":"ok\\n"}\'. Each entry must fail on `failureRef` and pass on `successRef`.',
        ),
      proof: z
        .literal("snapshot_transition")
        .optional()
        .describe(
          'When set to "snapshot_transition", verifies that `expectedArtifactRefs` fail against the frozen `failureRef` tree (`replaySources.initialTree`) and pass against the `successRef` delivery snapshot (`replaySources.delivery`).',
        ),
      failureRef: evidenceRef.describe(
        "Pre-change frozen workspace snapshot tree OID from overview `replaySources.initialTree` (the before-state where expected artifacts must not yet pass).",
      ),
      successRef: evidenceRef.describe(
        "Terminal assistant message ID from overview `replaySources.delivery` identifying the recorded post-change workspace snapshot (must differ from `failureRef`).",
      ),
    })
    .describe(
      "Deterministic workspace artifact-content verifier comparing `failureRef` (snapshot tree OID from `replaySources.initialTree`) against `successRef` (terminal assistant message ID from `replaySources.delivery`) using JSON-serialized `expectedArtifactRefs`.",
    ),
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

export const RsiEvolveRequestSchema = mutationSchema(
  {
    note: z.string().trim().min(1).max(1000).optional(),
    qualification: RsiQualificationSchema.optional(),
    curation: RsiCurationBriefSchema.optional(),
    skillName: z.string().trim().min(1).optional(),
    mode: z.enum(["curate", "crystallize", "evolve", "prune", "qualify", "ablate"]).default("evolve"),
    sessionID: z.string().optional(),
    occurrenceID: z.string().optional(),
    maxTier: RsiTierSchema.default(2),
    targetModules: z.array(RsiAssetKindSchema).min(1).max(RsiAssetKindSchema.options.length).optional(),
  },
  {
    allOf: [
      {
        if: { properties: { mode: { const: "qualify" } }, required: ["mode"] },
        then: { required: ["qualification"] },
        else: { not: { required: ["qualification"] } },
      },
      {
        if: { properties: { mode: { const: "ablate" } }, required: ["mode"] },
        then: { required: ["skillName"] },
        else: { not: { required: ["skillName"] } },
      },
      {
        if: { properties: { mode: { const: "crystallize" } }, required: ["mode"] },
        then: { properties: { scope: { const: "project" } }, required: ["scope"] },
      },
    ],
  },
).superRefine((value, ctx) => {
  if (value.mode === "qualify" && value.qualification === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["qualification"],
      message: 'RSI evolve mode "qualify" requires qualification',
    })
  }
  if (value.mode !== "qualify" && value.qualification !== undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["qualification"],
      message: 'RSI evolve qualification is only valid when mode is "qualify"',
    })
  }
  if (value.mode === "ablate" && !value.skillName) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["skillName"],
      message: 'RSI evolve mode "ablate" requires a non-blank skillName',
    })
  }
  if (value.mode !== "ablate" && value.skillName !== undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["skillName"],
      message: 'RSI evolve skillName is only valid when mode is "ablate"',
    })
  }
  if (value.mode === "crystallize" && value.scope !== "project") {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["scope"],
      message: 'RSI evolve mode "crystallize" requires scope "project"',
    })
  }
})
export const RsiRollbackRequestSchema = mutationSchema({
  targetActivationID: NonBlankOpaqueRefSchema,
  reason: z.string().trim().min(1).max(400),
})
export const RsiRevertRequestSchema = mutationSchema({
  revertedActivationID: NonBlankOpaqueRefSchema,
  reason: z.string().trim().min(1).max(400),
})
export const RsiPromoteRequestSchema = mutationSchema({
  stagedOperationID: NonBlankOpaqueRefSchema,
  candidateCommit: z.string().regex(/^[a-f0-9]{40}$/),
})
export const RSI_BUDGET_MICRO_PER_USD = 1_000_000
export const RSI_BUDGET_MIN_USD = 0
export const RSI_BUDGET_MAX_USD = 100_000
export const RSI_BUDGET_LIMIT_KEYS: ReadonlySet<string> = new Set([
  "dailyBudgetUsd",
  "operationLimitUsd",
  "planLimitUsd",
  "gatewayDailyLimitUsd",
])

export type RsiBudgetValidationResult =
  | { ok: true; microUsd: number }
  | { ok: false; reason: "invalid" | "negative" | "above_max" | "precision"; message: string }

/**
 * Single exact-decimal validator for RSI USD budget limits.
 * Accepts either a raw JSON numeric literal (before float rounding) or a finite JS number,
 * returning distinct diagnostics for out-of-range amounts vs sub-microdollar precision.
 */
export function validateExactRsiBudgetUsd(value: string | number): RsiBudgetValidationResult {
  if (typeof value === "number" && !Number.isFinite(value)) {
    return { ok: false, reason: "invalid", message: "Budget limits must be a valid finite USD amount" }
  }
  const raw = typeof value === "string" ? value.trim() : String(value)
  if (!raw) {
    return { ok: false, reason: "invalid", message: "Budget limits must be a valid finite USD amount" }
  }
  let amount: Decimal
  try {
    const ExactDecimal = Decimal.clone({ precision: Math.max(64, raw.length + 12) })
    amount = new ExactDecimal(raw)
  } catch {
    return { ok: false, reason: "invalid", message: "Budget limits must be a valid finite USD amount" }
  }
  if (!amount.isFinite()) {
    return { ok: false, reason: "invalid", message: "Budget limits must be a valid finite USD amount" }
  }
  if (amount.lt(RSI_BUDGET_MIN_USD)) {
    return {
      ok: false,
      reason: "negative",
      message: `Budget limits must be at least ${RSI_BUDGET_MIN_USD} USD`,
    }
  }
  if (amount.gt(RSI_BUDGET_MAX_USD)) {
    return {
      ok: false,
      reason: "above_max",
      message: `Budget limits must be at most ${RSI_BUDGET_MAX_USD} USD`,
    }
  }
  const micro = amount.mul(RSI_BUDGET_MICRO_PER_USD)
  if (!micro.isInteger() || micro.gt(Number.MAX_SAFE_INTEGER)) {
    return {
      ok: false,
      reason: "precision",
      message: "Budget limits must be whole microdollars",
    }
  }
  return { ok: true, microUsd: micro.toNumber() }
}

export function exactMicroUsdLimit(usd: number): number | undefined {
  const result = validateExactRsiBudgetUsd(usd)
  return result.ok ? result.microUsd : undefined
}

const limit = z.number()
  .min(RSI_BUDGET_MIN_USD, `Budget limits must be at least ${RSI_BUDGET_MIN_USD} USD`)
  .max(RSI_BUDGET_MAX_USD, `Budget limits must be at most ${RSI_BUDGET_MAX_USD} USD`)
  .refine((usd) => validateExactRsiBudgetUsd(usd).ok, "Budget limits must be whole microdollars")
  .meta({ multipleOf: 1 / RSI_BUDGET_MICRO_PER_USD })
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

export const RsiPolicyUpdateRequestSchema = mutationSchema(
  {
    allowedModules: z.array(RsiAssetKindSchema).nonempty().optional(),
    minEvidence: z.number().int().positive().optional(),
    autoEvolveEnabled: z.boolean().optional(),
    projectAutoActivation: z.boolean().optional(),
    allowBuiltinToolEvolution: z.boolean().optional(),
    minTriggerOccurrences: z
      .number()
      .int()
      .min(triggerLimits.minimum.minOccurrences)
      .max(triggerLimits.maximum.minOccurrences)
      .optional(),
    minTriggerSignals: z
      .number()
      .int()
      .min(triggerLimits.minimum.minSignals)
      .max(triggerLimits.maximum.minSignals)
      .optional(),
    cooldownHours: z
      .number()
      .int()
      .min(triggerLimits.minimum.cooldownHours)
      .max(triggerLimits.maximum.cooldownHours)
      .optional(),
    dailyBudgetUsd: limit.optional(),
    operationLimitUsd: limit.nullable().optional(),
    planLimitUsd: limit.nullable().optional(),
    gatewayDailyLimitUsd: limit.nullable().optional(),
  },
  {
    anyOf: POLICY_UPDATE_FIELDS.map((field) => ({ required: [field] })),
  },
).superRefine((value, ctx) => {
  if (!POLICY_UPDATE_FIELDS.some((field) => value[field] !== undefined)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [],
      message: "Policy update requires at least one policy field",
    })
  }
})
export function validateCanonicalGenomeAssetPath(
  value: string,
  ctx: z.RefinementCtx,
  fieldPath: (string | number)[],
) {
  if (
    value === "genome.json" ||
    /[\0\r\n]/.test(value) ||
    value.includes("\\") ||
    value.startsWith("/") ||
    value.split("/").some((part) => !part || part === "." || part === "..")
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: fieldPath,
      message: "Genome asset path must be a canonical repository-relative forward-slash path",
    })
  }
}

export const RsiAssetEditRequestSchema = mutationSchema({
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
}).superRefine((value, ctx) => {
  validateCanonicalGenomeAssetPath(value.path, ctx, ["path"])
  if (value.extraEdits) {
    for (let index = 0; index < value.extraEdits.length; index++) {
      validateCanonicalGenomeAssetPath(value.extraEdits[index]!.path, ctx, ["extraEdits", index, "path"])
    }
  }
})
export const RsiSkillActionRequestSchema = mutationSchema({
  skillName: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  action: z.enum(["promote_global", "archive"]),
  source: DeploymentRefSchema.optional(),
})
export const RsiBudgetResolveRequestSchema = mutationSchema({
  callID: NonBlankOpaqueRefSchema,
  action: z.enum(["settle_uncertain", "acknowledge_overrun"]),
  resolvedMicroUsd: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  reason: z.string().trim().min(1).max(400),
})
/** Acknowledgments have no monetary effect, including when replaying a stored request. */
export function canonicalRsiRequest(kind: string, request: Record<string, unknown>) {
  if (kind !== "budget_resolve" || request.action !== "acknowledge_overrun") return request
  const { resolvedMicroUsd: _amount, ...identity } = request
  return identity
}

export type RsiMutation = z.infer<typeof RsiMutationSchema>
export type RsiEvolveRequest = z.infer<typeof RsiEvolveRequestSchema>
export type RsiPolicyUpdateRequest = z.infer<typeof RsiPolicyUpdateRequestSchema>
export type RsiBudgetResolveRequest = z.infer<typeof RsiBudgetResolveRequestSchema>
