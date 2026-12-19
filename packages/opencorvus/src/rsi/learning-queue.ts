import { Database, eq, sql } from "@/storage/db"
import { RsiGenomePointerTable, RsiOperationTable } from "./rsi.sql"
import { deployment, globalProjectMinimum, resolveTriggerPolicy, type OperatorPolicy } from "./operator-policy"
import { EffectiveGenome } from "./effective-genome"
import { admitWindow, lastSettledCurationWatermarkMs, observationWindow } from "./trace-projection"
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

// Anchor both admission and curation to the first successful turn in this window.
export const activeDaysInWindow = sql`(SELECT count(DISTINCT CAST(
  (at_ms - (SELECT min(at_ms) FROM successful)) / 86400000 AS INTEGER
)) FROM successful)`

// Parent rotation, pruning and the operator view count the same completed cycles.
export const completedEvolutionCycle = sql`${RsiOperationTable.kind}='evolve'
  AND json_extract(${RsiOperationTable.request},'$.mode') IN ('evolve','crystallize')
  AND ${RsiOperationTable.state} IN ('activated','promoted','noop','rejected')`

export { lastSettledCurationWatermarkMs }

type TriggerOptions = { now?: number; hasPruneCandidate?: boolean }

export function assessAutoEvolutionTrigger(db: Database.TxOrDb, scopeKey: string, options?: TriggerOptions): RsiTriggerReadiness {
  return assessPatrol(db, scopeKey, options).readiness
}

export function assessPatrol(db: Database.TxOrDb, scopeKey: string, options?: TriggerOptions) {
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
    WITH ${observationWindow(scopeKey, sinceMs, now)}
    SELECT
      (SELECT count(DISTINCT occurrence) FROM successful) AS newOccurrences,
      (SELECT min(at_ms) FROM successful) AS firstObservedAt,
      (SELECT max(at_ms) FROM successful) AS latestObservedAt,
      ${activeDaysInWindow} AS activeDays,
      count(DISTINCT occurrence) FILTER (WHERE qualified) AS recurringSignals,
      count(DISTINCT session_id) FILTER (WHERE qualified) AS signalSessions,
      coalesce(max(at_ms) FILTER (WHERE qualified) - min(at_ms) FILTER (WHERE qualified), 0) AS signalSpanMs,
      count(DISTINCT occurrence) AS freshSignals,
      ${
        isGlobal
          ? sql`(SELECT coalesce(max(n), 0) FROM (
              SELECT count(DISTINCT project) n FROM signals GROUP BY fingerprint
            ))`
          : sql`EXISTS(SELECT 1 FROM successful)`
      } AS qualifyingProjects
    FROM signal_occurrences
  `)!

  const firstObservedAt = stats.firstObservedAt
  const latestObservedAt = stats.latestObservedAt
  const isLongTermWindow = trigger.cooldownHours >= longTermWindowLimits.productionWindowThresholdHours
  const requiredActiveDays = isLongTermWindow ? longTermWindowLimits.minActiveDays : 1
  const requiredObservationSpanMs = isLongTermWindow ? longTermWindowLimits.minObservationSpanHours * HOUR_MS : 0
  const requiredSignalSessions = isLongTermWindow ? longTermWindowLimits.minSignalSessions : 1
  const requiredSignalSpanMs = isLongTermWindow ? longTermWindowLimits.minSignalSpanHours * HOUR_MS : 0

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

  const timeThreshold = windowReadyAt ?? cooldownUntil
  const nextEligibleAt = timeThreshold !== null && now < timeThreshold ? timeThreshold : null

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

  const readiness = RsiTriggerReadinessSchema.parse({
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
  return { readiness, matureAt: windowReadyAt }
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

  // The transaction and in-flight check serialize patrols. A failed attempt
  // remains auditable and gives the next patrol a distinct request identity.
  const failed = db.get<{ id: string }>(sql`
    SELECT id FROM rsi_operation WHERE scope_key=${scopeKey} AND kind='evolve'
      AND json_extract(request,'$.automatic')=1 AND json_extract(request,'$.mode')='curate'
      AND created_ms>=${readiness.lastAutoEvolutionAt ?? 0}
      AND state IN ('failed','conflict','rejected')
    ORDER BY rowid DESC LIMIT 1
  `)
  const boundary = readiness.lastAutoEvolutionAt === now
    ? db.get<{ id: string }>(sql`SELECT id FROM rsi_operation WHERE scope_key=${scopeKey}
        AND created_ms=${now} AND kind='evolve' AND json_extract(request,'$.automatic')=1
        AND json_extract(request,'$.curation') IS NULL ORDER BY rowid DESC LIMIT 1`)
    : undefined
  const windowKey = `curate:rev${expected.revision}:after${readiness.lastAutoEvolutionAt ?? 0}:occ${readiness.newOccurrences}` +
    (boundary ? ":boundary:" + boundary.id : "")
  const idem = failed ? `${windowKey}:retry:${failed.id}` : windowKey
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
  if (scheduled) scheduled.result = { window: admitWindow(db, scheduled) }
  return { scheduled: scheduled ?? null, readiness }
}
