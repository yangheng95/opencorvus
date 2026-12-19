import { Decimal } from "decimal.js"
import { type Database, eq, sql } from "@/storage/db"
import { RsiGenomePointerTable as Pointer } from "./rsi.sql"
import {
  RsiDomainError,
  RsiAssetKindSchema,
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
  minTriggerOccurrences: 3,
  defaultTriggerOccurrences: 5,
  maxTriggerOccurrences: 200,
  minTriggerSignals: 2,
  defaultTriggerSignals: 3,
  maxTriggerSignals: 100,
  minCooldownHours: 1,
  defaultCooldownHours: 6,
  maxCooldownHours: 168,
})

export function resolveTriggerPolicy(operator: Pick<OperatorPolicy, "minTriggerOccurrences" | "minTriggerSignals" | "cooldownHours">) {
  const clamp = (value: number | undefined, fallback: number, min: number, max: number) => {
    const chosen = typeof value === "number" && Number.isInteger(value) ? value : fallback
    return Math.min(max, Math.max(min, chosen))
  }
  return {
    minOccurrences: clamp(
      operator.minTriggerOccurrences,
      evolutionLimits.defaultTriggerOccurrences,
      evolutionLimits.minTriggerOccurrences,
      evolutionLimits.maxTriggerOccurrences,
    ),
    minSignals: clamp(
      operator.minTriggerSignals,
      evolutionLimits.defaultTriggerSignals,
      evolutionLimits.minTriggerSignals,
      evolutionLimits.maxTriggerSignals,
    ),
    cooldownHours: clamp(
      operator.cooldownHours,
      evolutionLimits.defaultCooldownHours,
      evolutionLimits.minCooldownHours,
      evolutionLimits.maxCooldownHours,
    ),
  }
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
    minProjects: Math.max(evolutionLimits.minProjects, meta.min_cross_project_count_for_global),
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
export function updatePolicy(db: Database.TxOrDb, input: RsiPolicyUpdateRequest) {
  const key = input.expected.scopeKey
  const row = pointer(db, key)
  const policy = { ...row.policy, revision: row.policy.revision + 1 }
  if (input.allowedModules) policy.allowedModules = input.allowedModules
  if (input.minEvidence) policy.minEvidence = input.minEvidence
  if (input.projectAutoActivation !== undefined) {
    if (input.scope !== "project") throw new RsiDomainError("operator_policy_denied")
    if (input.projectAutoActivation) policy.projectAutoActivation = true
    else delete policy.projectAutoActivation
  }
  if (input.allowBuiltinToolEvolution !== undefined) {
    if (input.allowBuiltinToolEvolution) policy.allowBuiltinToolEvolution = true
    else delete policy.allowBuiltinToolEvolution
  }
  if (input.minTriggerOccurrences !== undefined) {
    if (
      input.minTriggerOccurrences < evolutionLimits.minTriggerOccurrences ||
      input.minTriggerOccurrences > evolutionLimits.maxTriggerOccurrences
    )
      throw new RsiDomainError("operator_policy_denied")
    policy.minTriggerOccurrences = input.minTriggerOccurrences
  }
  if (input.minTriggerSignals !== undefined) {
    if (
      input.minTriggerSignals < evolutionLimits.minTriggerSignals ||
      input.minTriggerSignals > evolutionLimits.maxTriggerSignals
    )
      throw new RsiDomainError("operator_policy_denied")
    policy.minTriggerSignals = input.minTriggerSignals
  }
  if (input.cooldownHours !== undefined) {
    if (input.cooldownHours < evolutionLimits.minCooldownHours || input.cooldownHours > evolutionLimits.maxCooldownHours)
      throw new RsiDomainError("operator_policy_denied")
    policy.cooldownHours = input.cooldownHours
  }
  if (input.autoEvolveEnabled !== undefined) {
    policy.autoEvolveEnabled = input.autoEvolveEnabled
    if (!input.autoEvolveEnabled) delete policy.projectAutoActivation
  }
  if (policy.projectAutoActivation && !policy.autoEvolveEnabled) throw new RsiDomainError("operator_policy_denied")
  if (input.gatewayDailyLimitUsd !== undefined && input.scope !== "global")
    throw new RsiDomainError("operator_policy_denied")
  for (const [field, value] of [
    ["operationLimitMicro", input.operationLimitUsd],
    ["planLimitMicro", input.planLimitUsd],
    ["gatewayDailyLimitMicro", input.gatewayDailyLimitUsd],
  ] as const) {
    if (value !== undefined) policy[field] = value === null ? null : toMicroUsd(value)
  }
  const daily_micro = input.dailyBudgetUsd === undefined ? row.daily_micro : toMicroUsd(input.dailyBudgetUsd)
  db.update(Pointer)
    .set({ policy, daily_micro, rev: row.rev + 1 })
    .where(eq(Pointer.scope_key, key))
    .run()
  return { before: { ...row.policy, dailyMicro: row.daily_micro }, after: { ...policy, dailyMicro: daily_micro } }
}
