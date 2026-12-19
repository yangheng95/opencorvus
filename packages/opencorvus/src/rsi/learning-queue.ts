import { Database, eq, sql } from "@/storage/db"
import { RsiGenomePointerTable, RsiOperationTable } from "./rsi.sql"
import { deployment, globalProjectMinimum, resolveTriggerPolicy, type OperatorPolicy } from "./operator-policy"
import { EffectiveGenome } from "./effective-genome"
import { GenomeTreeCache } from "./tree-cache"
import {
  RsiTriggerReadinessSchema,
  longTermWindowLimits,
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

export function lastSettledCurationWatermarkMs(db: Database.TxOrDb, scopeKey: string): number | null {
  // Settled automatic curation or evolution cycles establish the consumed observation watermark.
  // Transient infra/provider failures ('failed') and currently in-flight operations are excluded
  // so uncurated runtime observations are neither masked while running nor lost on outage.
  const row = db.get<{ lastAt: number | null }>(sql`
    SELECT max(created_ms) AS lastAt
    FROM rsi_operation
    WHERE scope_key = ${scopeKey}
      AND kind = 'evolve'
      AND json_extract(request, '$.automatic') = 1
      AND json_extract(request, '$.mode') IN ('curate', 'evolve', 'crystallize', 'prune')
      AND state NOT IN ('queued', 'running', 'cancelling', 'reconciling', 'failed')
  `)
  return row?.lastAt ?? null
}

export function assessAutoEvolutionTrigger(
  db: Database.TxOrDb,
  scopeKey: string,
  options?: { now?: number; hasPruneCandidate?: boolean },
): RsiTriggerReadiness {
  const now = options?.now ?? Date.now()
  const isGlobal = scopeKey === "global"
  const row = db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get()
  const policy = (row?.policy ?? { autoEvolveEnabled: false, revision: 1 }) as unknown as OperatorPolicy
  const trigger = resolveTriggerPolicy(policy)
  const requiredProjects = isGlobal
    ? globalProjectMinimum(EffectiveGenome.resolveMetaPolicy({ projectID: null, ignoreAmbientPin: true }))
    : 1

  const lastAutoEvolutionAt = lastSettledCurationWatermarkMs(db, scopeKey)
  const sinceMs = lastAutoEvolutionAt ?? 0
  const cooldownUntil = lastAutoEvolutionAt !== null ? lastAutoEvolutionAt + trigger.cooldownHours * HOUR_MS : null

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

  const stats = db.get<{
    newOccurrences: number
    firstObservedAt: number | null
    latestObservedAt: number | null
    activeDays: number
    recurringSignals: number
    signalSessions: number
    signalSpanMs: number
    freshSignals: number
    qualifyingProjects: number
  }>(sql`
    WITH observed AS (
      SELECT o.idem occurrence, p.id project, o.created_ms at_ms
      FROM rsi_operation o JOIN project p ON o.scope_key = 'project:' || p.id
      WHERE o.kind = 'observe' AND o.state = 'done' AND p.replay_run_id IS NULL
        AND ${isGlobal ? sql`1` : sql`o.scope_key = ${scopeKey}`}
        AND json_extract(o.result, '$.terminal') IN ('completed', 'resolved', 'accepted')
    ), window_observed AS (
      SELECT occurrence, project, at_ms
      FROM observed
      WHERE at_ms > ${sinceMs}
    ), signals AS (
      SELECT o.occurrence, o.project, o.at_ms, e.session_id, e.fingerprint
      FROM observed o JOIN rsi_friction_event e
        ON e.occurrence_id = o.occurrence AND e.project_id = o.project
      WHERE e.kind IN (
        'verified_error_recovery',
        'verifier_rejection_recovery',
        'repeat_execution',
        'post_edit_correction',
        'skill_contract_failure',
        'prefix_cache_regression'
      )
    ), eligible AS (
      SELECT DISTINCT j.value occurrence
      FROM rsi_capsule_revision r JOIN rsi_family f ON f.id = r.family_id
      JOIN json_each(r.spec_ref, '$.sourceOccurrenceIDs') j
      WHERE r.scope_key = ${scopeKey} AND f.bucket = 'hot' AND r.state = 'eligible' AND r.expires_ms > ${now}
    ), qualified_signals AS (
      SELECT s.occurrence, s.project, s.at_ms, s.session_id, s.fingerprint
      FROM signals s JOIN eligible USING(occurrence)
    )
    SELECT
      (SELECT count(DISTINCT occurrence) FROM window_observed) AS newOccurrences,
      (SELECT min(at_ms) FROM window_observed) AS firstObservedAt,
      (SELECT max(at_ms) FROM window_observed) AS latestObservedAt,
      (SELECT count(DISTINCT date(at_ms / 1000, 'unixepoch')) FROM window_observed) AS activeDays,
      (SELECT count(DISTINCT occurrence) FROM qualified_signals) AS recurringSignals,
      (SELECT count(DISTINCT session_id) FROM qualified_signals) AS signalSessions,
      (SELECT coalesce(max(at_ms) - min(at_ms), 0) FROM qualified_signals) AS signalSpanMs,
      (SELECT count(DISTINCT occurrence) FROM signals WHERE at_ms > ${sinceMs}) AS freshSignals,
      ${
        isGlobal
          ? sql`(SELECT coalesce(max(n), 0) FROM (
              SELECT count(DISTINCT project) n FROM signals GROUP BY fingerprint HAVING max(at_ms) > ${sinceMs}
            ))`
          : sql`EXISTS(SELECT 1 FROM window_observed)`
      } AS qualifyingProjects
  `)!

  const firstObservedAt = stats.firstObservedAt
  const latestObservedAt = stats.latestObservedAt
  const isLongTermWindow = trigger.cooldownHours >= longTermWindowLimits.productionWindowThresholdHours
  const requiredActiveDays = isLongTermWindow ? longTermWindowLimits.minActiveDays : 1
  const requiredObservationSpanMs = isLongTermWindow ? longTermWindowLimits.minObservationSpanHours * HOUR_MS : 0
  const requiredSignalSessions =
    isLongTermWindow && trigger.minSignals >= longTermWindowLimits.minSignalSessions
      ? longTermWindowLimits.minSignalSessions
      : 1
  const requiredSignalSpanMs = isLongTermWindow
    ? Math.min(longTermWindowLimits.minSignalSpanHours * HOUR_MS, Math.floor((trigger.cooldownHours * HOUR_MS) / 2))
    : 0

  const windowReadyAt = firstObservedAt !== null ? firstObservedAt + trigger.cooldownHours * HOUR_MS : null
  const windowElapsedHours = firstObservedAt !== null ? Math.max(0, Math.floor((now - firstObservedAt) / HOUR_MS)) : 0
  const signalSpanHours = Math.max(0, Math.floor(stats.signalSpanMs / HOUR_MS))

  const windowMature =
    firstObservedAt !== null &&
    latestObservedAt !== null &&
    now >= firstObservedAt + trigger.cooldownHours * HOUR_MS &&
    stats.activeDays >= requiredActiveDays &&
    latestObservedAt - firstObservedAt >= requiredObservationSpanMs

  const signalPersistent =
    stats.freshSignals >= 1 &&
    stats.recurringSignals >= trigger.minSignals &&
    stats.signalSessions >= requiredSignalSessions &&
    stats.signalSpanMs >= requiredSignalSpanMs

  const nextEligibleAt =
    cooldownUntil !== null && now < cooldownUntil
      ? cooldownUntil
      : windowReadyAt !== null && now < windowReadyAt
        ? windowReadyAt
        : null

  let reason: RsiTriggerReadinessReason = "ready"
  if (GenomeTreeCache.isFactoryMode()) reason = "factory_mode"
  else if (!row || !policy.autoEvolveEnabled) reason = "auto_evolve_disabled"
  else if (inFlight) reason = "operation_in_flight"
  else if (staged) reason = "staged_approval_pending"
  else if (cooldownUntil !== null && now < cooldownUntil) reason = "cooldown_active"
  else if (stats.newOccurrences === 0)
    reason = trigger.cooldownHours > 0 ? "window_accumulating" : "insufficient_occurrences"
  else if (!windowMature) reason = "window_accumulating"
  else if (stats.newOccurrences < trigger.minOccurrences) reason = "insufficient_occurrences"
  else if (isGlobal && stats.qualifyingProjects < requiredProjects) reason = "insufficient_cross_project_clusters"
  else if (!signalPersistent && !options?.hasPruneCandidate) reason = "insufficient_signal_confidence"

  return RsiTriggerReadinessSchema.parse({
    ready: reason === "ready",
    reason,
    newOccurrences: stats.newOccurrences,
    requiredOccurrences: trigger.minOccurrences,
    activeDays: stats.activeDays,
    requiredActiveDays,
    windowElapsedHours,
    windowRequiredHours: trigger.cooldownHours,
    recurringSignals: stats.recurringSignals,
    requiredSignals: trigger.minSignals,
    freshSignals: stats.freshSignals,
    signalSessions: stats.signalSessions,
    signalSpanHours,
    qualifyingProjects: stats.qualifyingProjects,
    requiredProjects,
    lastAutoEvolutionAt,
    nextEligibleAt,
    cooldownHours: trigger.cooldownHours,
  })
}

export function scheduleGatewayCuration(
  db: Database.TxOrDb,
  input: {
    scope: RsiScope
    projectID: string | null
    now?: number
    hasPruneCandidate?: boolean
  },
) {
  const scopeKey = rsiScopeKey(input.scope, input.projectID)
  const now = input.now ?? Date.now()
  const readiness = assessAutoEvolutionTrigger(db, scopeKey, {
    now,
    hasPruneCandidate: input.hasPruneCandidate,
  })
  if (!readiness.ready) return { scheduled: null, readiness }
  const expected = deployment(db, scopeKey)
  if (!expected) return { scheduled: null, readiness }

  const idem = `curate:rev${expected.revision}:after${readiness.lastAutoEvolutionAt ?? 0}:occ${readiness.newOccurrences}`
  const id = crypto.randomUUID()
  const scheduled = db
    .insert(RsiOperationTable)
    .values({
      id,
      scope_key: scopeKey,
      correlation_id: id,
      idem,
      kind: "evolve",
      request: {
        scope: input.scope,
        projectID: input.projectID,
        expected,
        idempotencyKey: idem,
        mode: "curate",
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
  return { scheduled: scheduled ?? null, readiness }
}
