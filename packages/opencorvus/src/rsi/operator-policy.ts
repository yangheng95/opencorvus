import { Decimal } from "decimal.js"
import { type Database, eq, sql } from "@/storage/db"
import { RsiGenomePointerTable as Pointer } from "./rsi.sql"
import { RsiDomainError, type DeploymentRef, type RsiPolicyUpdateRequest } from "./types"

export function toMicroUsd(usd: Decimal.Value) {
  const amount = new Decimal(usd)
  const n = amount.mul(1_000_000).ceil()
  if (!n.isInteger() || amount.isNegative() || n.gt(Number.MAX_SAFE_INTEGER))
    throw new RsiDomainError("pricing_unavailable")
  return n.toNumber()
}
export interface OperatorPolicy {
  autoEvolveEnabled: boolean
  revision: number
  operationLimitMicro?: number | null
  planLimitMicro?: number | null
  gatewayDailyLimitMicro?: number | null
}
export function deployment(db: Database.TxOrDb, key: string) {
  return db.get<DeploymentRef>(sql`SELECT p.scope_key as scopeKey,p.active_id as activationID,p.rev as revision,a.commit_sha as commitSha
 FROM rsi_genome_pointer p JOIN rsi_activation a ON a.id=p.active_id WHERE p.scope_key=${key}`)
}
export function assertDeployment(db: Database.TxOrDb, expected: DeploymentRef) {
  const actual = deployment(db, expected.scopeKey)
  if (
    !actual ||
    actual.activationID !== expected.activationID ||
    actual.commitSha !== expected.commitSha ||
    actual.revision !== expected.revision
  )
    throw new RsiDomainError("genome_conflict", { scopeKey: expected.scopeKey, expected, actual })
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
  if (input.autoEvolveEnabled !== undefined) policy.autoEvolveEnabled = input.autoEvolveEnabled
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
