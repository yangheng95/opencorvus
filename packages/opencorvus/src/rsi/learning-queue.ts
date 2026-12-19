import { Database, eq, sql } from "@/storage/db"
import { RsiGenomePointerTable, RsiOperationTable } from "./rsi.sql"
import { deployment, globalProjectMinimum, resolveTriggerPolicy, type OperatorPolicy } from "./operator-policy"
import { EffectiveGenome } from "./effective-genome"
import { GenomeTreeCache } from "./tree-cache"
import {
  RsiTriggerReadinessSchema,
  rsiScopeKey,
  type RsiScope,
  type RsiTriggerReadiness,
  type RsiTriggerReadinessReason,
} from "./types"

const HOUR_MS = 3_600_000

// Parent rotation, pruning and the operator view count the same completed cycles.
export const completedEvolutionCycle = sql`${RsiOperationTable.kind}='evolve'
  AND json_extract(${RsiOperationTable.request},'$.mode') IN ('evolve','crystallize')
  AND ${RsiOperationTable.state} IN ('activated','promoted','noop','rejected')`

export function assessAutoEvolutionTrigger(
  db: Database.TxOrDb,
  scopeKey: string,
  options?: { now?: number },
): RsiTriggerReadiness {
  const now = options?.now ?? Date.now()
  const isGlobal = scopeKey === "global"
  const row = db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get()
  const policy = (row?.policy ?? { autoEvolveEnabled: false, revision: 1 }) as unknown as OperatorPolicy
  const trigger = resolveTriggerPolicy(policy)
  const requiredProjects = isGlobal
    ? globalProjectMinimum(EffectiveGenome.resolveMetaPolicy({ projectID: null, ignoreAmbientPin: true }))
    : 1

  // A cancellation ends an attempt. It does not return its observations to the queue.
  const lastAutoRow = db.get<{ lastAt: number | null }>(sql`
    SELECT max(created_ms) AS lastAt
    FROM rsi_operation
    WHERE scope_key = ${scopeKey}
      AND kind = 'evolve'
      AND json_extract(request, '$.automatic') = 1
      AND json_extract(request, '$.mode') IN ('evolve', 'crystallize')
  `)
  const lastAutoEvolutionAt = lastAutoRow?.lastAt ?? null
  const sinceMs = lastAutoEvolutionAt ?? 0
  const nextEligibleAt = lastAutoEvolutionAt !== null ? lastAutoEvolutionAt + trigger.cooldownHours * HOUR_MS : null

  const inFlight = Boolean(
    db.get(sql`
      SELECT 1
      FROM rsi_operation
      WHERE scope_key = ${scopeKey}
        AND kind = 'evolve'
        AND state IN ('queued', 'running', 'cancelling', 'reconciling')
      LIMIT 1
    `),
  )
  const staged = Boolean(
    db.get(sql`
      SELECT 1
      FROM rsi_operation
      WHERE scope_key = ${scopeKey}
        AND state = 'staged'
      LIMIT 1
    `),
  )

  const { newOccurrences, recurringSignals, freshSignals, qualifyingProjects } = db.get<{
    newOccurrences: number
    recurringSignals: number
    freshSignals: number
    qualifyingProjects: number
  }>(sql`
    WITH observed AS (
      SELECT o.idem occurrence, p.id project, o.created_ms at_ms
      FROM rsi_operation o JOIN project p ON o.scope_key = 'project:' || p.id
      WHERE o.kind='observe' AND o.state='done' AND p.replay_run_id IS NULL
        AND ${isGlobal ? sql`1` : sql`o.scope_key=${scopeKey}`}
        AND json_extract(o.result,'$.terminal') IN ('completed','resolved','accepted')
    ), signals AS (
      SELECT o.occurrence, o.project, o.at_ms, e.fingerprint
      FROM observed o JOIN rsi_friction_event e
        ON e.occurrence_id=o.occurrence AND e.project_id=o.project
      WHERE e.kind IN ('verified_error_recovery','verifier_rejection_recovery',
        'repeat_execution','post_edit_correction','skill_contract_failure','prefix_cache_regression')
    ), eligible AS (
      SELECT DISTINCT j.value occurrence
      FROM rsi_capsule_revision r JOIN rsi_family f ON f.id=r.family_id
      JOIN json_each(r.spec_ref,'$.sourceOccurrenceIDs') j
      WHERE r.scope_key=${scopeKey} AND f.bucket='hot' AND r.state='eligible' AND r.expires_ms>${now}
    )
    SELECT (SELECT count(DISTINCT occurrence) FROM observed WHERE at_ms>${sinceMs}) newOccurrences,
      (SELECT count(DISTINCT occurrence) FROM signals JOIN eligible USING(occurrence)) recurringSignals,
      (SELECT count(DISTINCT occurrence) FROM signals WHERE at_ms>${sinceMs}) freshSignals,
      ${
        isGlobal
          ? sql`(SELECT coalesce(max(n),0) FROM (
        SELECT count(DISTINCT project) n FROM signals GROUP BY fingerprint HAVING max(at_ms)>${sinceMs}
      ))`
          : sql`EXISTS(SELECT 1 FROM observed WHERE at_ms>${sinceMs})`
      } qualifyingProjects
  `)!

  let reason: RsiTriggerReadinessReason = "ready"
  if (GenomeTreeCache.isFactoryMode()) reason = "factory_mode"
  else if (!row || !policy.autoEvolveEnabled) reason = "auto_evolve_disabled"
  else if (inFlight) reason = "operation_in_flight"
  else if (staged) reason = "staged_approval_pending"
  else if (nextEligibleAt !== null && now < nextEligibleAt) reason = "cooldown_active"
  else if (newOccurrences < trigger.minOccurrences) reason = "insufficient_occurrences"
  else if (isGlobal && qualifyingProjects < requiredProjects) reason = "insufficient_cross_project_clusters"
  else if (freshSignals < 1 || recurringSignals < trigger.minSignals) reason = "insufficient_signal_confidence"

  return RsiTriggerReadinessSchema.parse({
    ready: reason === "ready",
    reason,
    newOccurrences,
    requiredOccurrences: trigger.minOccurrences,
    recurringSignals,
    requiredSignals: trigger.minSignals,
    freshSignals,
    qualifyingProjects,
    requiredProjects,
    lastAutoEvolutionAt,
    nextEligibleAt,
    cooldownHours: trigger.cooldownHours,
  })
}

export function scheduleAutomaticEvolution(
  db: Database.TxOrDb,
  input: {
    scope: RsiScope
    projectID: string | null
    mode: "crystallize" | "evolve"
    now?: number
    correlationID?: string
  },
) {
  const scopeKey = rsiScopeKey(input.scope, input.projectID)
  const now = input.now ?? Date.now()
  const readiness = assessAutoEvolutionTrigger(db, scopeKey, { now })
  if (!readiness.ready) return { scheduled: null, readiness }
  const expected = deployment(db, scopeKey)
  if (!expected) return { scheduled: null, readiness }

  const idem = `auto:${input.mode}:rev${expected.revision}:after${readiness.lastAutoEvolutionAt ?? 0}:occ${readiness.newOccurrences}`
  const id = crypto.randomUUID()
  const scheduled = db
    .insert(RsiOperationTable)
    .values({
      id,
      scope_key: scopeKey,
      correlation_id: input.correlationID ?? id,
      idem,
      kind: "evolve",
      request: {
        scope: input.scope,
        projectID: input.projectID,
        expected,
        idempotencyKey: idem,
        mode: input.mode,
        automatic: true,
        maxTier: 2,
      },
      state: "queued",
      phase: "queued",
      due_ms: now,
      created_ms: now,
      updated_ms: now,
    })
    .onConflictDoNothing()
    .returning()
    .get()
  if (scheduled) {
    Database.effect(async () => {
      const { GatewayRsiDaemon } = await import("./gateway-daemon")
      GatewayRsiDaemon.wake(scheduled)
    })
  }
  return { scheduled: scheduled ?? null, readiness }
}

// Either settlement or authorization can supply the final missing fact.
// Run the decision after persisting that fact, before the transaction commits.
export function enqueueLearning(db: Database.TxOrDb, projectID: string, correlationID: string, now?: number) {
  return scheduleAutomaticEvolution(db, { scope: "project", projectID, mode: "crystallize", correlationID, now })
}
