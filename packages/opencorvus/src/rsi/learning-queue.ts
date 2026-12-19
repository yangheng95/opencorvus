import { Database, eq, sql } from "@/storage/db"
import { RsiGenomePointerTable, RsiOperationTable } from "./rsi.sql"
import { deployment, evolutionLimits, resolveTriggerPolicy, type OperatorPolicy } from "./operator-policy"
import { GenomeTreeCache } from "./tree-cache"
import {
  RsiTriggerReadinessSchema,
  rsiScopeKey,
  type RsiScope,
  type RsiTriggerReadiness,
  type RsiTriggerReadinessReason,
} from "./types"

const HOUR_MS = 3_600_000

export function assessAutoEvolutionTrigger(
  db: Database.TxOrDb,
  scopeKey: string,
  options?: { now?: number; minProjects?: number },
): RsiTriggerReadiness {
  const now = options?.now ?? Date.now()
  const isGlobal = scopeKey === "global"
  const projectID = isGlobal ? null : scopeKey.startsWith("project:") ? scopeKey.slice("project:".length) : null
  const row = db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get()
  const policy = (row?.policy ?? { autoEvolveEnabled: false, revision: 1 }) as unknown as OperatorPolicy
  const trigger = resolveTriggerPolicy(policy)
  const requiredProjects = isGlobal ? Math.max(evolutionLimits.minProjects, options?.minProjects ?? 0) : 1

  const lastAutoRow = db.get<{ lastAt: number | null }>(sql`
    SELECT max(created_ms) AS lastAt
    FROM rsi_operation
    WHERE scope_key = ${scopeKey}
      AND kind = 'evolve'
      AND json_extract(request, '$.automatic') = 1
      AND json_extract(request, '$.mode') IN ('evolve', 'crystallize')
      AND state != 'cancelled'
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

  const newOccurrencesRow = isGlobal
    ? db.get<{ n: number }>(sql`
        SELECT count(DISTINCT o.idem) AS n
        FROM rsi_operation o
        JOIN project p ON o.scope_key = 'project:' || p.id
        WHERE o.kind = 'observe'
          AND o.state = 'done'
          AND o.created_ms > ${sinceMs}
          AND p.replay_run_id IS NULL
          AND coalesce(json_extract(o.result, '$.terminal'), 'completed') IN ('completed', 'resolved', 'accepted')
      `)
    : db.get<{ n: number }>(sql`
        SELECT count(DISTINCT idem) AS n
        FROM rsi_operation
        WHERE scope_key = ${scopeKey}
          AND kind = 'observe'
          AND state = 'done'
          AND created_ms > ${sinceMs}
          AND coalesce(json_extract(result, '$.terminal'), 'completed') IN ('completed', 'resolved', 'accepted')
      `)
  const newOccurrences = Number(newOccurrencesRow?.n ?? 0)

  const recurringSignalsRow = db.get<{ n: number }>(sql`
    SELECT count(DISTINCT e.occurrence_id) AS n
    FROM rsi_capsule_revision r
    JOIN rsi_family f ON f.id = r.family_id
    JOIN json_each(r.spec_ref, '$.sourceOccurrenceIDs') j
    JOIN rsi_friction_event e ON e.occurrence_id = j.value
    WHERE r.scope_key = ${scopeKey}
      AND f.bucket = 'hot'
      AND r.state = 'eligible'
      AND r.expires_ms > ${now}
      AND e.kind IN (
        'verified_error_recovery',
        'verifier_rejection_recovery',
        'repeat_execution',
        'post_edit_correction',
        'skill_contract_failure',
        'prefix_cache_regression'
      )
  `)
  const recurringSignals = Number(recurringSignalsRow?.n ?? 0)

  const freshSignalsRow = isGlobal
    ? db.get<{ n: number }>(sql`
        SELECT count(DISTINCT e.occurrence_id) AS n
        FROM rsi_friction_event e
        JOIN project p ON p.id = e.project_id AND p.replay_run_id IS NULL
        JOIN rsi_operation o
          ON o.idem = e.occurrence_id
         AND o.kind = 'observe'
         AND o.scope_key = 'project:' || e.project_id
        WHERE e.occurrence_id IS NOT NULL
          AND o.created_ms > ${sinceMs}
      `)
    : db.get<{ n: number }>(sql`
        SELECT count(DISTINCT e.occurrence_id) AS n
        FROM rsi_friction_event e
        JOIN rsi_operation o
          ON o.idem = e.occurrence_id
         AND o.kind = 'observe'
         AND o.scope_key = ${scopeKey}
        WHERE e.project_id = ${projectID}
          AND e.occurrence_id IS NOT NULL
          AND o.created_ms > ${sinceMs}
      `)
  const freshSignals = Number(freshSignalsRow?.n ?? 0)

  let qualifyingProjects = newOccurrences > 0 ? 1 : 0
  if (isGlobal) {
    const topFreshCluster = db.get<{ projectCount: number }>(sql`
      SELECT count(DISTINCT e.project_id) AS projectCount
      FROM rsi_friction_event e
      JOIN project p ON p.id = e.project_id AND p.replay_run_id IS NULL
      JOIN rsi_operation o
        ON o.idem = e.occurrence_id
       AND o.kind = 'observe'
       AND o.scope_key = 'project:' || e.project_id
      WHERE e.occurrence_id IS NOT NULL
      GROUP BY e.fingerprint
      HAVING max(o.created_ms) > ${sinceMs}
      ORDER BY count(DISTINCT e.project_id) DESC, count(DISTINCT e.occurrence_id) DESC
      LIMIT 1
    `)
    qualifyingProjects = Number(topFreshCluster?.projectCount ?? 0)
  }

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
    minProjects?: number
    correlationID?: string
  },
) {
  const scopeKey = rsiScopeKey(input.scope, input.projectID)
  const now = input.now ?? Date.now()
  const readiness = assessAutoEvolutionTrigger(db, scopeKey, { now, minProjects: input.minProjects })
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

// The observation and the source authorization may arrive in either order.
// Automatic learning fires only after multi-occurrence volume, recurring signal
// confidence, and scope cooldown thresholds are all satisfied.
export function enqueueLearning(db: Database.TxOrDb, id: string, now?: number) {
  const obs = db.get<{ opID: string; scope: string; projectID: string }>(sql`
    SELECT o.id AS opID, o.scope_key AS scope, json_extract(o.request, '$.projectID') AS projectID
    FROM rsi_operation o
    WHERE o.kind = 'observe' AND o.idem = ${id}
    LIMIT 1
  `)
  if (!obs || !obs.projectID) return null
  return scheduleAutomaticEvolution(db, {
    scope: "project",
    projectID: obs.projectID,
    mode: "crystallize",
    correlationID: obs.opID,
    now,
  })
}
