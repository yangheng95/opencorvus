import { currentControlLeaseInTransaction } from "@/engine/control-lease"
import { Database, and, asc, desc, eq, inArray, sql } from "@/storage/db"
import {
  AutomationDefinitionTombstoneTable,
  AutomationProjectTargetTable,
  AutomationFireAttemptReceiptTable,
  AutomationFireAttemptTable,
  AutomationFireTable,
  AutomationRunReceiptTable,
  AutomationRunTable,
  AutomationTable,
} from "./automation.sql"
import { ProjectTable } from "@/project/project.sql"
import { SessionTable } from "@/session/session.sql"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { deterministicAutomationID } from "./automation-identity"
import { schedulerMissionReservationReader } from "./mission-reservation"

/** Immutable target membership is retained for replay. Only future occurrences
 * require a surviving target. Temporary Mission closure never removes one. */
export function eligibleRecurringRevisions(db: Database.TxOrDb, rows: readonly (typeof AutomationTable.$inferSelect)[]) {
  const ids = rows.filter(row => row.kind === "recurring" && row.scope !== "global").map(row => row.id)
  const eligible = new Set(rows.filter(row => row.kind !== "recurring" || row.scope === "global").map(row => row.id))
  if (ids.length) {
    const target = AutomationProjectTargetTable
    const live = db.select({ id: AutomationTable.id }).from(AutomationTable).where(and(
      inArray(AutomationTable.id, ids),
      sql`CASE WHEN ${AutomationTable.scope} = 'session' THEN EXISTS (
        SELECT 1 FROM ${SessionTable} WHERE ${SessionTable.id} = ${AutomationTable.session_id}
          AND ${sessionNotDeletedSql(SessionTable.id)}
      ) ELSE EXISTS (
        SELECT 1 FROM ${target} JOIN ${ProjectTable} ON ${ProjectTable.id} = ${target.project_id}
        WHERE ${target.automation_revision_id} = ${AutomationTable.id}
      ) END`,
    )).all()
    for (const row of live) eligible.add(row.id)
  }
  return eligible
}

/** Immutable revisions remain addressable after deletion for Fire and Run history. */
export function historicalAutomationDefinitionInTransaction(db: Database.TxOrDb, definitionID: string) {
  return db
    .select()
    .from(AutomationTable)
    .where(eq(AutomationTable.definition_id, definitionID))
    .orderBy(desc(AutomationTable.revision), desc(AutomationTable.id))
    .get()
}

export function latestAutomationDefinitionInTransaction(db: Database.TxOrDb, definitionID: string) {
  const row = historicalAutomationDefinitionInTransaction(db, definitionID)
  const tombstone = db
    .select()
    .from(AutomationDefinitionTombstoneTable)
    .where(eq(AutomationDefinitionTombstoneTable.definition_id, definitionID))
    .orderBy(desc(AutomationDefinitionTombstoneTable.revision), desc(AutomationDefinitionTombstoneTable.id))
    .get()
  return row && (!tombstone || row.revision > tombstone.revision) ? row : undefined
}

export function currentAutomationDefinitionsInTransaction(db: Database.TxOrDb) {
  return db
    .select()
    .from(AutomationTable)
    .where(
      and(
        sql`NOT EXISTS (
          SELECT 1 FROM automation AS candidate
          WHERE candidate.definition_id=${AutomationTable.definition_id}
            AND (
              candidate.revision>${AutomationTable.revision}
              OR (candidate.revision=${AutomationTable.revision} AND candidate.id>${AutomationTable.id})
            )
        )`,
        sql`NOT EXISTS (
          SELECT 1 FROM automation_definition_tombstone AS tombstone
          WHERE tombstone.definition_id=${AutomationTable.definition_id}
            AND tombstone.revision>=${AutomationTable.revision}
        )`,
      ),
    )
    .orderBy(AutomationTable.definition_id, desc(AutomationTable.revision), desc(AutomationTable.id))
    .all()
}

/** Assistant admission and pending wake views use the same session-scoped delay frontier. */
export function currentSessionDelayDefinitionsForSessionsInTransaction(
  db: Database.TxOrDb,
  sessionIDs: readonly string[],
) {
  const ids = [...new Set(sessionIDs)]
  if (ids.length === 0) return []
  return db
    .select()
    .from(AutomationTable)
    .where(
      and(
        inArray(AutomationTable.session_id, ids),
        eq(AutomationTable.kind, "delay"),
        eq(AutomationTable.status, "active"),
        sql`NOT EXISTS (
          SELECT 1 FROM automation AS candidate
          WHERE candidate.definition_id=${AutomationTable.definition_id}
            AND (
              candidate.revision>${AutomationTable.revision}
              OR (candidate.revision=${AutomationTable.revision} AND candidate.id>${AutomationTable.id})
            )
        )`,
        sql`NOT EXISTS (
          SELECT 1 FROM automation_definition_tombstone AS tombstone
          WHERE tombstone.definition_id=${AutomationTable.definition_id}
            AND tombstone.revision>=${AutomationTable.revision}
        )`,
      ),
    )
    .orderBy(
      AutomationTable.session_id,
      AutomationTable.definition_id,
      desc(AutomationTable.revision),
      desc(AutomationTable.id),
    )
    .all()
}

export type AutomationRunRow = typeof AutomationRunTable.$inferSelect & {
  scheduled_due_at: number
  automation_id: string
  target_scope: "session" | "project" | "global"
  project_id: string | null
  session_id: string | null
  owner: string | null
  outcome: "running" | "retry_wait" | "succeeded" | "failed" | "disposition"
  disposition: "mission_closed" | "target_deleted" | "target_archived" | "superseded" | "owner_unresolved" | null
  closure_event_id: string | null
  completed_at: number | null
  error: string | null
  retry_at: number | null
}

type RunProgress = Pick<AutomationRunRow, "outcome" | "completed_at" | "error" | "retry_at">
type AttemptProgress = Pick<AutomationFrontierAttemptFact, "started_at" | "outcome" | "error" | "retry_at" | "time_created">

/** A new physical admission applies to every outstanding member of this Fire.
 * An admission failure before reservation has only an attempt receipt. */
export function memberProgress(run: RunProgress, attempt: AttemptProgress | undefined): RunProgress {
  if (!attempt || (run.outcome !== "running" && run.outcome !== "retry_wait")) return run
  if (attempt.outcome === "failed" || attempt.outcome === "retry_wait") {
    return {
      outcome: attempt.outcome,
      completed_at: attempt.time_created,
      error: attempt.error,
      retry_at: attempt.retry_at,
    }
  }
  if (run.retry_at !== null && attempt.started_at !== null && attempt.started_at >= run.retry_at) {
    return { outcome: "running", completed_at: null, error: null, retry_at: null }
  }
  return run
}

type FireFact = typeof AutomationFireTable.$inferSelect
type RunFact = typeof AutomationRunTable.$inferSelect

export function projectAutomationRunInTransaction(db: Database.TxOrDb, row: RunFact): AutomationRunRow {
  return projectAutomationRunsInTransaction(db, [row])[0]!
}

export function projectAutomationRunsInTransaction(db: Database.TxOrDb, rows: RunFact[]) {
  if (!rows.length) return []
  const fires = db
    .select()
    .from(AutomationFireTable)
    .where(inArray(AutomationFireTable.id, [...new Set(rows.map((row) => row.fire_id))]))
    .all()
  return automationOccurrenceFacts(db, fires, rows).runs
}

function automationOccurrenceFacts(db: Database.TxOrDb, fires: FireFact[], rows: RunFact[]) {
  const fireIDs = fires.map((fire) => fire.id)
  const byID = new Map(fires.map((fire) => [fire.id, fire]))
  const definitions = db
    .select({
      id: AutomationTable.id,
      definitionID: AutomationTable.definition_id,
      kind: AutomationTable.kind,
      scope: AutomationTable.scope,
      projectID: AutomationTable.project_id,
      sessionID: AutomationTable.session_id,
    })
    .from(AutomationTable)
    .where(inArray(AutomationTable.id, [...new Set(fires.map((fire) => fire.automation_revision_id))]))
    .all()
  const revisions = new Map(definitions.map((row) => [row.id, row]))
  const leases = currentAutomationLeaseFrontiersInTransaction(db, [
    ...new Set(definitions.map((row) => row.definitionID)),
  ])
  const attempts = db
    .select()
    .from(AutomationFireAttemptTable)
    .where(inArray(AutomationFireAttemptTable.fire_id, fireIDs))
    .orderBy(asc(AutomationFireAttemptTable.ordinal), asc(AutomationFireAttemptTable.id))
    .all()
  const byFire = Map.groupBy(attempts, (attempt) => attempt.fire_id)
  const receiptByAttempt = new Map(
    db
      .select()
      .from(AutomationFireAttemptReceiptTable)
      .where(
        inArray(
          AutomationFireAttemptReceiptTable.attempt_id,
          attempts.map((a) => a.id),
        ),
      )
      .all()
      .map((r) => [r.attempt_id, r]),
  )
  const receiptByRun = new Map(
    db
      .select()
      .from(AutomationRunReceiptTable)
      .where(
        and(
          inArray(
            AutomationRunReceiptTable.run_id,
            rows.map((row) => row.id),
          ),
          sql`${AutomationRunReceiptTable.id} = (select latest.id from automation_run_receipt as latest
         where latest.run_id = ${AutomationRunReceiptTable.run_id} order by latest.time_created desc, latest.id desc limit 1)`,
        ),
      )
      .all()
      .map((r) => [r.run_id, r]),
  )
  const reservationFor = schedulerMissionReservationReader(
    db,
    definitions.flatMap((d) => (d.sessionID ? [d.sessionID] : [])),
    rows,
  )
  const runs = rows.map((row): AutomationRunRow => {
    const definition = revisions.get(row.automation_revision_id)
    const fire = byID.get(row.fire_id)
    if (!definition || !fire || fire.automation_revision_id !== definition.id)
      throw new Error(`Automation run ${row.id} has inconsistent occurrence facts`)
    const lease = leases.get(definition.definitionID)
    const receipt = receiptByRun.get(row.id)
    const attempt = byFire.get(fire.id)?.at(-1)
    const fact = attempt && receiptByAttempt.get(attempt.id)
    const progress = attempt && {
      started_at: attempt.time_created,
      outcome: fact?.outcome ?? null,
      time_created: fact?.time_created ?? null,
      error: fact?.error ?? null,
      retry_at: fact?.retry_at ?? null,
    }
    const targetScope = definition.scope ?? (definition.sessionID ? "session" : "project")
    const projectID = row.target_project_id ?? definition.projectID
    const sessionID =
      definition.sessionID ??
      (definition.kind === "recurring" && targetScope !== "session" ? deterministicAutomationID("ses", row.id) : null)
    if (definition.sessionID) {
      const reservation = reservationFor(definition.sessionID, row)
      if (
        reservation.kind === "mission_closed" &&
        (receipt?.outcome !== "disposition" ||
          receipt.disposition !== "mission_closed" ||
          receipt.closure_event_id !== reservation.closureEventID)
      ) {
        throw new Error(`Automation run ${row.id} terminal Mission reservation has no exact atomic receipt`)
      }
    }
    return {
      ...row,
      scheduled_due_at: fire.scheduled_due_at,
      automation_id: definition.definitionID,
      target_scope: targetScope,
      project_id: projectID,
      session_id: sessionID,
      owner: lease?.owner_occurrence_id ?? null,
      disposition: receipt?.disposition ?? null,
      closure_event_id: receipt?.closure_event_id ?? null,
      ...memberProgress(
        {
          outcome: receipt?.outcome ?? "running",
          completed_at: receipt?.time_created ?? null,
          error: receipt?.error ?? null,
          retry_at: receipt?.retry_at ?? null,
        },
        progress,
      ),
    }
  })
  return { revisions, byFire, receiptByAttempt, runs }
}

export type AutomationFireProjection = {
  id: string
  automationRevisionID: string
  automationID: string
  origin: "scheduled" | "manual_api" | "manual_tool"
  scheduledDueAt: number
  createdAt: number
  startedAt: number | null
  completedAt: number | null
  state: "scheduled" | "running" | "retry_wait" | "succeeded" | "failed" | "partial" | "disposition"
  attemptCount: number
  attemptFailureCount: number
  retryAt: number | null
  error: string | null
  runs: AutomationRunRow[]
}

type AutomationFireRunState = {
  id: string
  startedAt: number
  outcome: AutomationRunRow["outcome"]
  completedAt: number | null
  error: string | null
  retryAt: number | null
}

type AutomationFireAttemptSummary = {
  count: number
  firstStartedAt: number | null
  failureCount: number
  latest: {
    outcome: "reserved" | "retry_wait" | "failed" | null
    retryAt: number | null
    error: string | null
    completedAt: number | null
  } | null
}

export type AutomationFireReducedState = Pick<
  AutomationFireProjection,
  "startedAt" | "completedAt" | "state" | "attemptCount" | "attemptFailureCount" | "retryAt" | "error"
>

/** One reducer for public history and the batched scheduler frontier. The
 * callers differ only in how they load facts; neither owns a second state
 * interpretation. */
export function reduceAutomationFireState(input: {
  runs: readonly AutomationFireRunState[]
  attempts: AutomationFireAttemptSummary
}): AutomationFireReducedState {
  const latestAttempt = input.attempts.latest
  const memberRetryAt = input.runs
    .flatMap((run) => (run.outcome === "retry_wait" && run.retryAt !== null ? [run.retryAt] : []))
    .sort((left, right) => left - right)[0]
  const retryAt = latestAttempt?.outcome === "retry_wait" ? latestAttempt.retryAt! : (memberRetryAt ?? null)
  const hasRunning = input.runs.some((run) => run.outcome === "running")
  const hasRetry = input.runs.some((run) => run.outcome === "retry_wait")
  const succeeded = input.runs.filter((run) => run.outcome === "succeeded").length
  const disposed = input.runs.filter((run) => run.outcome === "disposition").length
  const failed = input.runs.filter((run) => run.outcome === "failed").length
  const state: AutomationFireProjection["state"] =
    input.runs.length === 0
      ? input.attempts.count === 0
        ? "scheduled"
        : latestAttempt?.outcome === "failed"
          ? "failed"
          : latestAttempt?.outcome === "retry_wait"
            ? "retry_wait"
            : "running"
      : hasRunning
        ? "running"
        : hasRetry
          ? "retry_wait"
          : failed === input.runs.length
            ? "failed"
            : failed > 0
              ? "partial"
              : disposed === input.runs.length
                ? "disposition"
                : succeeded + disposed === input.runs.length
                  ? "succeeded"
                  : "running"
  const terminal = ["succeeded", "failed", "partial", "disposition"].includes(state)
  const completedAt = terminal
    ? input.runs.length > 0
      ? Math.max(...input.runs.map((run) => run.completedAt ?? 0))
      : (latestAttempt?.completedAt ?? null)
    : null
  const runErrors = input.runs.flatMap((run) => (run.error ? [run.error] : []))
  const executionStarts = input.runs.map((run) => run.startedAt)
  if (input.attempts.firstStartedAt !== null) executionStarts.push(input.attempts.firstStartedAt)
  return {
    startedAt: executionStarts.length > 0 ? Math.min(...executionStarts) : null,
    completedAt,
    state,
    attemptCount: input.attempts.count,
    attemptFailureCount: input.attempts.failureCount,
    retryAt,
    error: latestAttempt?.error ?? (runErrors.length > 0 ? runErrors.join("; ") : null),
  }
}

export function reduceAutomationFireFailureCount(input: {
  state: AutomationFireProjection["state"]
  attemptFailureCount: number
  memberFailureCounts: readonly number[]
}): number {
  if (input.state === "scheduled" || input.state === "succeeded" || input.state === "disposition") return 0
  return input.attemptFailureCount + Math.max(0, ...input.memberFailureCounts)
}

function projectedFailureCount(db: Database.TxOrDb, fire: DefinitionFire) {
  // Count stored member failures only. A projected admission failure already
  // contributes once through the physical attempt, regardless of project count.
  const failures = db
    .select({ count: sql<number>`count(*)` })
    .from(AutomationRunTable)
    .innerJoin(AutomationRunReceiptTable, eq(AutomationRunReceiptTable.run_id, AutomationRunTable.id))
    .where(and(
      eq(AutomationRunTable.fire_id, fire.id),
      inArray(AutomationRunReceiptTable.outcome, ["retry_wait", "failed"]),
    ))
    .groupBy(AutomationRunTable.id)
    .all()
  return reduceAutomationFireFailureCount({
    state: fire.state,
    attemptFailureCount: fire.attemptFailureCount,
    memberFailureCounts: failures.map((member) => member.count),
  })
}

/** Canonical projection for one logical Fire occurrence. Public history,
 * current Automation projection and exact Tool replay all reduce from this
 * function so a Fire with zero target runs remains visible and terminal. */
export function projectAutomationFireInTransaction(
  db: Database.TxOrDb,
  fire: typeof AutomationFireTable.$inferSelect,
): AutomationFireProjection {
  return projectAutomationFiresInTransaction(db, [fire])[0]!
}

export function projectAutomationFiresInTransaction(
  db: Database.TxOrDb,
  fires: FireFact[],
): AutomationFireProjection[] {
  if (!fires.length) return []
  const rows = db
    .select()
    .from(AutomationRunTable)
    .where(
      inArray(
        AutomationRunTable.fire_id,
        fires.map((fire) => fire.id),
      ),
    )
    .orderBy(asc(AutomationRunTable.started_at), asc(AutomationRunTable.id))
    .all()
  const facts = automationOccurrenceFacts(db, fires, rows)
  const grouped = Map.groupBy(facts.runs, (row) => row.fire_id)
  return fires.map((fire) => {
    const definition = facts.revisions.get(fire.automation_revision_id)
    if (!definition)
      throw new Error(`Automation fire ${fire.id} references missing revision ${fire.automation_revision_id}`)
    const runs = grouped.get(fire.id) ?? []
    const attempts = facts.byFire.get(fire.id) ?? []
    const receiptByAttempt = facts.receiptByAttempt
    const reduced = reduceAutomationFireState({
      runs: runs.map((run) => ({
        id: run.id,
        startedAt: run.started_at,
        outcome: run.outcome,
        completedAt: run.completed_at,
        error: run.error,
        retryAt: run.retry_at,
      })),
      attempts: {
        count: attempts.length,
        firstStartedAt: attempts.length > 0 ? Math.min(...attempts.map((attempt) => attempt.time_created)) : null,
        failureCount: attempts.filter((attempt) => {
          const receipt = receiptByAttempt.get(attempt.id)
          return receipt?.outcome === "retry_wait" || receipt?.outcome === "failed"
        }).length,
        latest: (() => {
          const latest = attempts.at(-1)
          if (!latest) return null
          const receipt = receiptByAttempt.get(latest.id)
          return {
            outcome: receipt?.outcome ?? null,
            retryAt: receipt?.retry_at ?? null,
            error: receipt?.error ?? null,
            completedAt: receipt?.time_created ?? null,
          }
        })(),
      },
    })
    return {
      id: fire.id,
      automationRevisionID: fire.automation_revision_id,
      automationID: definition.definitionID,
      origin: fire.origin,
      scheduledDueAt: fire.scheduled_due_at,
      createdAt: fire.time_created,
      ...reduced,
      runs,
    }
  })
}

export type AutomationRow = typeof AutomationTable.$inferSelect & {
  revision_id: string
  last_run: number | null
  failure_count: number
  last_error: string | null
  lease_until: number
  lease_owner: string | null
  next_run: number | null
  pending_fire_id: string | null
  pending_state: "running" | "retry_wait" | null
  scheduled_due_at: number | null
  attempt_id: string | null
  attempt_ordinal: number
}

function pendingState(fire?: AutomationFireReducedState): AutomationRow["pending_state"] {
  return fire?.state === "running" || fire?.state === "retry_wait" ? fire.state : null
}

// The latest physical attempt can exhaust admission before it reserves
// targets again. Earlier Run retry receipts cannot reopen such a Fire.
export function pendingFireCondition(fireID: ReturnType<typeof sql>, origin: ReturnType<typeof sql>) {
  return sql`(
    (
      SELECT receipt.outcome
      FROM automation_fire_attempt AS attempt
      LEFT JOIN automation_fire_attempt_receipt AS receipt ON receipt.attempt_id=attempt.id
      WHERE attempt.fire_id=${fireID}
      ORDER BY attempt.ordinal DESC LIMIT 1
    ) IS NOT 'failed'
    AND (
      (
        NOT EXISTS (SELECT 1 FROM automation_run AS run WHERE run.fire_id=${fireID})
        AND (${origin}='manual_tool' OR EXISTS (SELECT 1 FROM automation_fire_attempt AS attempt WHERE attempt.fire_id=${fireID}))
      )
      OR EXISTS (
        SELECT 1
        FROM automation_run AS run
        LEFT JOIN automation_run_receipt AS receipt ON receipt.id=(
          SELECT latest.id FROM automation_run_receipt AS latest
          WHERE latest.run_id=run.id
          ORDER BY latest.time_created DESC,latest.id DESC LIMIT 1
        )
        WHERE run.fire_id=${fireID}
          AND (receipt.id IS NULL OR receipt.outcome='retry_wait')
      )
    )
  )`
}

type DefinitionFire = AutomationFireReducedState & {
  id: string
  automationRevisionID: string
  scheduledDueAt: number
}

export function reduceAutomationDefinition(
  row: typeof AutomationTable.$inferSelect,
  latest: DefinitionFire | undefined,
  pending: DefinitionFire | undefined,
  scheduledDueAt: number | undefined,
  lease: Pick<AutomationLeaseFrontier, "expires_at" | "owner_occurrence_id"> | undefined,
  attemptID: string | undefined,
  failureCount: (fire: DefinitionFire) => number,
  eligible: boolean,
): AutomationRow {
  if (pending && pending.automationRevisionID !== row.id) {
    throw new Error(`Automation ${row.definition_id} pending fire ${pending.id} belongs to another definition revision`)
  }
  const budget = pending ?? latest
  return {
    ...row,
    id: row.definition_id,
    revision_id: row.id,
    last_run: latest?.startedAt ?? null,
    failure_count: budget ? failureCount(budget) : 0,
    last_error: latest?.error ?? null,
    lease_until: lease?.expires_at ?? 0,
    lease_owner: lease?.owner_occurrence_id ?? null,
    next_run: row.status === "paused" ? null
      : pending ? (pending.retryAt ?? pending.scheduledDueAt)
      : eligible ? (scheduledDueAt ?? null) : null,
    pending_fire_id: pending?.id ?? null,
    pending_state: pendingState(pending),
    scheduled_due_at: pending?.scheduledDueAt ?? (eligible ? scheduledDueAt : null) ?? null,
    attempt_id: attemptID ?? null,
    attempt_ordinal: pending?.attemptCount ?? 0,
  }
}

function projectDefinition(
  db: Database.TxOrDb,
  row: typeof AutomationTable.$inferSelect,
  latest: AutomationFireProjection | undefined,
  pending: AutomationFireProjection | undefined,
  scheduledDueAt: number | undefined,
) {
  const attempt = pending && db.select({ id: AutomationFireAttemptTable.id })
    .from(AutomationFireAttemptTable)
    .where(eq(AutomationFireAttemptTable.fire_id, pending.id))
    .orderBy(desc(AutomationFireAttemptTable.ordinal))
    .limit(1).get()
  return reduceAutomationDefinition(
    row, latest, pending, scheduledDueAt,
    latestAutomationDefinitionInTransaction(db, row.definition_id)?.id === row.id
      ? currentControlLeaseInTransaction(db, "automation", row.definition_id) : undefined,
    attempt?.id, (fire) => projectedFailureCount(db, fire), eligibleRecurringRevisions(db, [row]).has(row.id),
  )
}

/** Earliest actual execution start timestamp across physical attempts and runs. */
export function fireExecutionStartedAtSql(fireID: ReturnType<typeof sql>, fallbackCreatedAt: ReturnType<typeof sql>) {
  return sql`COALESCE(
    CASE
      WHEN (SELECT MIN(attempt.time_created) FROM automation_fire_attempt AS attempt WHERE attempt.fire_id=${fireID}) IS NOT NULL
        AND (SELECT MIN(run.started_at) FROM automation_run AS run WHERE run.fire_id=${fireID}) IS NOT NULL
      THEN MIN(
        (SELECT MIN(attempt.time_created) FROM automation_fire_attempt AS attempt WHERE attempt.fire_id=${fireID}),
        (SELECT MIN(run.started_at) FROM automation_run AS run WHERE run.fire_id=${fireID})
      )
      ELSE COALESCE(
        (SELECT MIN(attempt.time_created) FROM automation_fire_attempt AS attempt WHERE attempt.fire_id=${fireID}),
        (SELECT MIN(run.started_at) FROM automation_run AS run WHERE run.fire_id=${fireID})
      )
    END,
    ${fallbackCreatedAt}
  )`
}

export function projectAutomationInTransaction(
  db: Database.TxOrDb,
  row: typeof AutomationTable.$inferSelect,
  projection: "history" | "accepted" = "history",
): AutomationRow {
  if (projection === "accepted") {
    // The immutable revision receipt precedes all attempts. Its only due
    // instant is the first scheduled Fire actually admitted for this revision.
    const first = db.select({ due: AutomationFireTable.scheduled_due_at }).from(AutomationFireTable)
      .where(and(eq(AutomationFireTable.automation_revision_id, row.id), eq(AutomationFireTable.origin, "scheduled")))
      .orderBy(AutomationFireTable.scheduled_due_at, AutomationFireTable.id)
      .limit(1).get()
    return reduceAutomationDefinition(row, undefined, undefined, first?.due, undefined, undefined, () => 0, !!first)
  }
  const revisionIDs = db
    .select({ id: AutomationTable.id })
    .from(AutomationTable)
    .where(and(eq(AutomationTable.definition_id, row.definition_id), sql`${AutomationTable.revision} <= ${row.revision}`))
    .all()
    .map((entry) => entry.id)
  const fireRows =
    revisionIDs.length === 0
      ? []
      : db
          .select()
          .from(AutomationFireTable)
          .where(inArray(AutomationFireTable.automation_revision_id, revisionIDs))
          .orderBy(
            asc(AutomationFireTable.scheduled_due_at),
            asc(AutomationFireTable.time_created),
            asc(AutomationFireTable.id),
          )
          .all()
  const fires = projectAutomationFiresInTransaction(db, fireRows)
    .sort(
      (left, right) =>
        left.scheduledDueAt - right.scheduledDueAt ||
        left.createdAt - right.createdAt ||
        left.id.localeCompare(right.id),
    )
  const latestFire = fires
    .filter((fire) => fire.state !== "scheduled")
    .sort(
      (left, right) =>
        (left.startedAt ?? left.createdAt) - (right.startedAt ?? right.createdAt) ||
        left.scheduledDueAt - right.scheduledDueAt ||
        left.createdAt - right.createdAt ||
        left.id.localeCompare(right.id),
    )
    .at(-1)
  const currentScheduledFire = fires
    .filter((fire) => fire.origin === "scheduled" && fire.automationRevisionID === row.id && fire.state === "scheduled")
    .at(-1)
  const pendingFires = fires.filter((fire) => fire.automationRevisionID === row.id && (
    fire.state === "running" || fire.state === "retry_wait" || (fire.origin === "manual_tool" && fire.state === "scheduled")
  ))
  if (pendingFires.length > 1) {
    throw new Error(`Automation ${row.definition_id} has multiple unsettled logical fires`)
  }
  return projectDefinition(db, row, latestFire, pendingFires[0], currentScheduledFire?.scheduledDueAt)
}

/**
 * Scheduling-only current frontier. Unlike the history projector above, this
 * reducer never walks terminal Fire history: it selects at most one unsettled
 * Fire, one scheduled recurrence boundary, and one latest run.
 */
export function projectAutomationFrontierInTransaction(
  db: Database.TxOrDb,
  row: typeof AutomationTable.$inferSelect,
): AutomationRow {
  const latestFire = db
    .select({ fire: AutomationFireTable })
    .from(AutomationFireTable)
    .innerJoin(AutomationTable, eq(AutomationTable.id, AutomationFireTable.automation_revision_id))
    .where(
      and(
        eq(AutomationTable.definition_id, row.definition_id),
        sql`${AutomationTable.revision} <= ${row.revision}`,
        sql`(
        EXISTS (SELECT 1 FROM automation_fire_attempt AS attempt WHERE attempt.fire_id=${AutomationFireTable.id})
        OR EXISTS (SELECT 1 FROM automation_run AS run WHERE run.fire_id=${AutomationFireTable.id})
      )`,
      ),
    )
    .orderBy(
      desc(fireExecutionStartedAtSql(sql`${AutomationFireTable.id}`, sql`${AutomationFireTable.time_created}`)),
      desc(AutomationFireTable.scheduled_due_at),
      desc(AutomationFireTable.time_created),
      desc(AutomationFireTable.id),
    )
    .limit(1)
    .get()?.fire
  const latest = latestFire ? projectAutomationFireInTransaction(db, latestFire) : undefined
  const pendingFire = db
    .select({ fire: AutomationFireTable })
    .from(AutomationFireTable)
    .where(
      and(
        eq(AutomationFireTable.automation_revision_id, row.id),
        pendingFireCondition(sql`${AutomationFireTable.id}`, sql`${AutomationFireTable.origin}`),
      ),
    )
    .orderBy(
      desc(AutomationFireTable.scheduled_due_at),
      desc(AutomationFireTable.time_created),
      desc(AutomationFireTable.id),
    )
    .limit(1)
    .get()?.fire
  const pending = pendingFire ? projectAutomationFireInTransaction(db, pendingFire) : undefined
  const scheduledFire = db
    .select({ fire: AutomationFireTable })
    .from(AutomationFireTable)
    .where(
      and(
        eq(AutomationFireTable.automation_revision_id, row.id),
        eq(AutomationFireTable.origin, "scheduled"),
        sql`NOT EXISTS (SELECT 1 FROM automation_fire_attempt AS attempt WHERE attempt.fire_id=${AutomationFireTable.id})`,
        sql`NOT EXISTS (SELECT 1 FROM automation_run AS run WHERE run.fire_id=${AutomationFireTable.id})`,
      ),
    )
    .orderBy(
      desc(AutomationFireTable.scheduled_due_at),
      desc(AutomationFireTable.time_created),
      desc(AutomationFireTable.id),
    )
    .limit(1)
    .get()?.fire
  return projectDefinition(db, row, latest, pending, scheduledFire?.scheduled_due_at)
}
export type AutomationFrontierAttemptFact = {
  fire_id: string
  started_at: number | null
  attempt_id: string | null
  ordinal: number | null
  outcome: "reserved" | "retry_wait" | "failed" | null
  retry_at: number | null
  error: string | null
  time_created: number | null
  attempt_count: number
  first_started_at: number | null
  failure_count: number
}

export type AutomationLeaseFrontier = {
  id: string
  target: "automation"
  target_id: string
  owner_occurrence_id: string
  time_activated: number
  expires_at: number
}

type AutomationFrontierQueryStage = "due" | "definitions" | "fires" | "runs" | "attempts" | "leases"

export type AutomationFrontierQueryObserver = (stage: AutomationFrontierQueryStage) => void
/** One indexed latest-lease lookup per requested definition, returned by one
 * set statement. Historical renewals never enter the scheduler frontier. */
export function currentAutomationLeaseFrontiersInTransaction(
  db: Database.TxOrDb,
  definitionIDs: readonly string[],
  observe?: AutomationFrontierQueryObserver,
): Map<string, AutomationLeaseFrontier> {
  if (definitionIDs.length === 0) return new Map()
  observe?.("leases")
  const requested = sql.join(
    definitionIDs.map((definitionID) => sql`(${definitionID})`),
    sql`, `,
  )
  const rows = db.all<AutomationLeaseFrontier>(sql`
    WITH requested(definition_id) AS (VALUES ${requested})
    SELECT lease.*
    FROM requested
    JOIN engine_control_activation_lease AS lease ON lease.id=(
      SELECT candidate.id
      FROM engine_control_activation_lease AS candidate
      WHERE candidate.target='automation'
        AND candidate.target_id=requested.definition_id
      ORDER BY candidate.time_activated DESC,candidate.id DESC
      LIMIT 1
    )
  `)
  return new Map(rows.map((row) => [row.target_id, row]))
}
