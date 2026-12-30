import { isDeepStrictEqual } from "node:util"
import { Decimal } from "decimal.js"
import { type Database, eq, sql } from "@/storage/db"
import { RsiGenomePointerTable as Pointer } from "./rsi.sql"
import { exactMicroUsdLimit } from "./contracts/mutations"
import {
  RsiDomainError,
  RsiAssetKindSchema,
  longTermWindowLimits,
  triggerLimits,
  type RsiTriggerPolicy,
  type RsiAssetKind,
  type GenomeMetaPolicy,
  type DeploymentRef,
  type RsiPolicyUpdateRequest,
} from "./types"

export function toMicroUsd(usd: Decimal.Value) {
  const amount = new Decimal(usd)
  const n = amount.mul(1_000_000).ceil()
  if (!n.isInteger() || amount.isNegative() || n.gt(Number.MAX_SAFE_INTEGER))
    throw new RsiDomainError("pricing_unavailable")
  return n.toNumber()
}

function toExactMicroUsdLimit(usd: number) {
  const micro = exactMicroUsdLimit(usd)
  if (micro === undefined) throw new RsiDomainError("invalid_request")
  return micro
}

export interface OperatorPolicy {
  allowedModules?: RsiAssetKind[]
  minEvidence?: number
  autoEvolveEnabled: boolean
  projectAutoActivation?: boolean
  allowBuiltinToolEvolution?: boolean
  minTriggerOccurrences?: number
  minTriggerSignals?: number
  cooldownHours?: number
  revision: number
  operationLimitMicro?: number | null
  planLimitMicro?: number | null
  gatewayDailyLimitMicro?: number | null
}
// Blueprint §4.3. A repetition is a measurement, never another family.
export const releaseRequirements = Object.freeze({
  assistedPerGroup: 10,
  automaticDevelopment: 40,
  automaticHoldout: 30,
  minimumGain: 0.03,
  maxCostGrowth: 0.05,
  minimumSavings: 0.1,
})
export const evolutionLimits = Object.freeze({
  maxCost: 100_000 * 1e6,
  minEvidence: releaseRequirements.assistedPerGroup * 2,
  allowedModules: Object.freeze([...RsiAssetKindSchema.options]),
  minProjects: 5,
  triggerDefaults: Object.freeze({ minOccurrences: 15, minSignals: 4, cooldownHours: 24 }),
})

export function resolveTriggerPolicy(
  operator: Pick<OperatorPolicy, "minTriggerOccurrences" | "minTriggerSignals" | "cooldownHours">,
): RsiTriggerPolicy {
  const defaults = evolutionLimits.triggerDefaults
  const clamp = (value: number | undefined, key: keyof RsiTriggerPolicy) => {
    const raw = typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : defaults[key]
    return Math.min(triggerLimits.maximum[key], Math.max(triggerLimits.minimum[key], raw))
  }
  return {
    minOccurrences: clamp(operator.minTriggerOccurrences, "minOccurrences"),
    minSignals: clamp(operator.minTriggerSignals, "minSignals"),
    cooldownHours: clamp(operator.cooldownHours, "cooldownHours"),
  }
}

/** The scheduler and the curator must interpret the operator's window identically. */
export function observationRequirements(operator: OperatorPolicy) {
  const trigger = resolveTriggerPolicy(operator)
  const long = trigger.cooldownHours >= longTermWindowLimits.productionWindowThresholdHours
  return {
    ...trigger,
    minActiveDays: long ? longTermWindowLimits.minActiveDays : 1,
    minObservationSpanHours: long ? longTermWindowLimits.minObservationSpanHours : 0,
    minSignalSessions: long ? longTermWindowLimits.minSignalSessions : 1,
    minSignalSpanHours: long ? longTermWindowLimits.minSignalSpanHours : 0,
  }
}

function assertValidTriggerPolicy(
  operator: Pick<OperatorPolicy, "minTriggerOccurrences" | "minTriggerSignals" | "cooldownHours">,
): RsiTriggerPolicy {
  const defaults = evolutionLimits.triggerDefaults
  const policy = {
    minOccurrences: operator.minTriggerOccurrences ?? defaults.minOccurrences,
    minSignals: operator.minTriggerSignals ?? defaults.minSignals,
    cooldownHours: operator.cooldownHours ?? defaults.cooldownHours,
  }
  for (const key of Object.keys(policy) as (keyof RsiTriggerPolicy)[]) {
    const value = policy[key]
    if (!Number.isSafeInteger(value) || value < triggerLimits.minimum[key] || value > triggerLimits.maximum[key])
      throw new RsiDomainError("operator_policy_denied")
  }
  return policy
}

export function globalProjectMinimum(meta: GenomeMetaPolicy) {
  return Math.max(evolutionLimits.minProjects, meta.min_cross_project_count_for_global)
}

export function evolutionPolicy(operator: OperatorPolicy, daily: number, meta: GenomeMetaPolicy) {
  return {
    maxCost: Math.min(
      evolutionLimits.maxCost,
      daily,
      operator.operationLimitMicro ?? Infinity,
      operator.planLimitMicro ?? Infinity,
      meta.max_cost_micro_usd ?? Infinity,
    ),
    minEvidence: Math.max(evolutionLimits.minEvidence, operator.minEvidence ?? 0, meta.min_evidence ?? 0),
    allowedModules: evolutionLimits.allowedModules.filter(
      (k) =>
        (!operator.allowedModules || operator.allowedModules.includes(k)) &&
        (!meta.allowed_modules || meta.allowed_modules.includes(k)),
    ),
    minProjects: globalProjectMinimum(meta),
    allowBuiltinToolEvolution: operator.allowBuiltinToolEvolution === true,
  }
}
export function assertPolicyNarrowing(
  before: GenomeMetaPolicy,
  after: GenomeMetaPolicy,
  limits: ReturnType<typeof evolutionPolicy>,
) {
  if (
    (after.max_cost_micro_usd ?? Infinity) > (before.max_cost_micro_usd ?? Infinity) ||
    (after.max_cost_micro_usd !== before.max_cost_micro_usd &&
      (after.max_cost_micro_usd ?? Infinity) > limits.maxCost) ||
    (after.min_evidence ?? 0) < (before.min_evidence ?? 0) ||
    (after.min_evidence !== before.min_evidence && (after.min_evidence ?? 0) < limits.minEvidence) ||
    (after.allowed_modules ?? evolutionLimits.allowedModules).some(
      (k) => before.allowed_modules && !before.allowed_modules.includes(k),
    ) ||
    (after.allowed_modules &&
      JSON.stringify(after.allowed_modules) !== JSON.stringify(before.allowed_modules) &&
      after.allowed_modules.some((k) => !limits.allowedModules.includes(k))) ||
    after.max_changed_assets_per_cycle > before.max_changed_assets_per_cycle ||
    after.max_net_byte_growth > before.max_net_byte_growth ||
    after.circuit_breaker_max_failures > before.circuit_breaker_max_failures ||
    after.min_cross_project_count_for_global < before.min_cross_project_count_for_global ||
    after.skill_promotion_min_invocations < before.skill_promotion_min_invocations ||
    after.skill_promotion_min_win_rate < before.skill_promotion_min_win_rate
  )
    throw new RsiDomainError("policy_self_expansion")
}
export function deployment(db: Database.TxOrDb, key: string) {
  return db.get<DeploymentRef>(sql`SELECT p.scope_key as scopeKey,p.active_id as activationID,p.rev as revision,a.commit_sha as commitSha
 FROM rsi_genome_pointer p JOIN rsi_activation a ON a.id=p.active_id WHERE p.scope_key=${key}`)
}
export function assertDeployment(db: Database.TxOrDb, expected: DeploymentRef, rollback = false) {
  const actual = deployment(db, expected.scopeKey)
  if (
    !actual ||
    actual.activationID !== expected.activationID ||
    actual.commitSha !== expected.commitSha ||
    actual.revision !== expected.revision
  )
    throw new RsiDomainError(
      rollback && actual?.activationID !== expected.activationID ? "generation_not_head" : "genome_conflict",
      { scopeKey: expected.scopeKey, expected, actual },
    )
  return actual
}
export function pointer(db: Database.TxOrDb, key: string) {
  const row = db.select().from(Pointer).where(eq(Pointer.scope_key, key)).get()
  if (!row) throw new RsiDomainError("project_not_found")
  return { ...row, policy: row.policy as unknown as OperatorPolicy }
}
export function canonicalAllowedModules(modules: readonly RsiAssetKind[] | undefined): RsiAssetKind[] | undefined {
  if (!modules) return undefined
  const allowed = new Set(modules)
  return evolutionLimits.allowedModules.filter((kind) => allowed.has(kind))
}

export function updatePolicy(db: Database.TxOrDb, input: RsiPolicyUpdateRequest) {
  const key = input.expected.scopeKey
  const row = pointer(db, key)
  const beforeTrigger = resolveTriggerPolicy(row.policy)
  const beforeAllowedModules = canonicalAllowedModules(row.policy.allowedModules)
  const beforeNormalized: OperatorPolicy = {
    ...row.policy,
    ...(beforeAllowedModules ? { allowedModules: beforeAllowedModules } : {}),
    minTriggerOccurrences: beforeTrigger.minOccurrences,
    minTriggerSignals: beforeTrigger.minSignals,
    cooldownHours: beforeTrigger.cooldownHours,
  }
  if (!beforeAllowedModules) delete beforeNormalized.allowedModules
  for (const field of ["operationLimitMicro", "planLimitMicro", "gatewayDailyLimitMicro"] as const) {
    if (beforeNormalized[field] == null) delete beforeNormalized[field]
  }
  const candidate: OperatorPolicy = { ...beforeNormalized }
  if (input.allowedModules) candidate.allowedModules = canonicalAllowedModules(input.allowedModules)
  if (input.minEvidence !== undefined) {
    if (input.minEvidence < evolutionLimits.minEvidence) {
      throw new RsiDomainError("operator_policy_denied")
    }
    candidate.minEvidence = input.minEvidence
  }
  if (input.autoEvolveEnabled !== undefined) {
    candidate.autoEvolveEnabled = input.autoEvolveEnabled
  }
  if (input.projectAutoActivation !== undefined) {
    if (input.scope !== "project") throw new RsiDomainError("operator_policy_denied")
    if (input.projectAutoActivation) candidate.projectAutoActivation = true
    else delete candidate.projectAutoActivation
  } else if (input.autoEvolveEnabled === false) {
    delete candidate.projectAutoActivation
  }
  if (candidate.projectAutoActivation && !candidate.autoEvolveEnabled) {
    throw new RsiDomainError("operator_policy_denied")
  }
  if (input.allowBuiltinToolEvolution !== undefined) {
    if (input.allowBuiltinToolEvolution) candidate.allowBuiltinToolEvolution = true
    else delete candidate.allowBuiltinToolEvolution
  }
  candidate.minTriggerOccurrences = input.minTriggerOccurrences ?? beforeTrigger.minOccurrences
  candidate.minTriggerSignals = input.minTriggerSignals ?? beforeTrigger.minSignals
  candidate.cooldownHours = input.cooldownHours ?? beforeTrigger.cooldownHours
  assertValidTriggerPolicy(candidate)
  if (input.gatewayDailyLimitUsd !== undefined && input.scope !== "global")
    throw new RsiDomainError("operator_policy_denied")
  for (const [field, value] of [
    ["operationLimitMicro", input.operationLimitUsd],
    ["planLimitMicro", input.planLimitUsd],
    ["gatewayDailyLimitMicro", input.gatewayDailyLimitUsd],
  ] as const) {
    if (value === null) delete candidate[field]
    else if (value !== undefined) candidate[field] = toExactMicroUsdLimit(value)
  }
  const daily_micro = input.dailyBudgetUsd === undefined ? row.daily_micro : toExactMicroUsdLimit(input.dailyBudgetUsd)
  const { revision: _beforeRev, ...beforeComparable } = beforeNormalized
  const { revision: _afterRev, ...afterComparable } = candidate
  if (daily_micro === row.daily_micro && isDeepStrictEqual(beforeComparable, afterComparable)) {
    return { before: { ...row.policy, dailyMicro: row.daily_micro }, after: { ...row.policy, dailyMicro: row.daily_micro } }
  }
  const policy = { ...candidate, revision: row.policy.revision + 1 }
  db.update(Pointer)
    .set({ policy, daily_micro, rev: row.rev + 1 })
    .where(eq(Pointer.scope_key, key))
    .run()
  return { before: { ...row.policy, dailyMicro: row.daily_micro }, after: { ...policy, dailyMicro: daily_micro } }
}
