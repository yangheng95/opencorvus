import { Database, and, desc, eq, gt, inArray, sql } from "@/storage/db"
import { AutomationFireTable, AutomationRunTable, AutomationTable } from "./automation.sql"
import {
  type AutomationRunRow,
  memberProgress,
  type AutomationFireReducedState,
  reduceAutomationFireState,
  reduceAutomationFireFailureCount,
  type AutomationRow,
  pendingFireCondition,
  reduceAutomationDefinition,
  type AutomationFrontierAttemptFact,
  type AutomationLeaseFrontier,
  type AutomationFrontierQueryObserver,
  currentAutomationLeaseFrontiersInTransaction,
} from "./automation-projection-core"

export {
  latestAutomationDefinitionInTransaction,
  currentAutomationDefinitionsInTransaction,
  currentSessionDelayDefinitionsForSessionsInTransaction,
  type AutomationRunRow,
  projectAutomationRunInTransaction,
  projectAutomationRunsInTransaction,
  type AutomationFireProjection,
  projectAutomationFireInTransaction,
  projectAutomationFiresInTransaction,
  type AutomationRow,
  projectAutomationInTransaction,
  projectAutomationFrontierInTransaction,
  type AutomationLeaseFrontier,
} from "./automation-projection-core"

const AUTOMATION_FRONTIER_PAGE_SIZE = 64

type AutomationFrontierFireFact = typeof AutomationFireTable.$inferSelect & {
  definition_id: string
  role: "latest" | "pending" | "boundary"
}

type BatchedAutomationFireState = {
  fire: typeof AutomationFireTable.$inferSelect
  reduced: AutomationFireReducedState
  latestAttempt: { id: string; ordinal: number } | undefined
  reservedTargetFailures: number
}

type AutomationFrontierRunFact = typeof AutomationRunTable.$inferSelect & {
  outcome: AutomationRunRow["outcome"] | null
  retry_at: number | null
  error: string | null
  receipt_time_created: number | null
  failure_count: number
}


/** Load the two scheduler-relevant Fire rows for a page of definition IDs.
 * Each correlated selector is an indexed LIMIT 1 lookup; terminal Fire
 * history never enters the result set. */
function automationFrontierFireFactsInTransaction(
  db: Database.TxOrDb,
  definitions: readonly (typeof AutomationTable.$inferSelect)[],
  observe?: AutomationFrontierQueryObserver,
): AutomationFrontierFireFact[] {
  if (definitions.length === 0) return []
  observe?.("fires")
  const requested = sql.join(
    definitions.map((definition) => sql`(${definition.definition_id},${definition.id})`),
    sql`, `,
  )
  return db.all<AutomationFrontierFireFact>(sql`
    WITH requested(definition_id,revision_id) AS (VALUES ${requested})
    SELECT
      requested.definition_id,
      'latest' AS role,
      fire.id,
      fire.automation_revision_id,
      fire.scheduled_due_at,
      fire.origin,
      fire.tool_part_id,
      fire.input_digest,
      fire.time_created
    FROM requested
    JOIN automation_fire AS fire ON fire.id=(
      SELECT candidate.id
      FROM automation_fire AS candidate
      JOIN automation AS revision ON revision.id=candidate.automation_revision_id
      WHERE revision.definition_id=requested.definition_id
        AND (
          EXISTS (SELECT 1 FROM automation_fire_attempt AS attempt WHERE attempt.fire_id=candidate.id)
          OR EXISTS (SELECT 1 FROM automation_run AS run WHERE run.fire_id=candidate.id)
        )
      ORDER BY candidate.scheduled_due_at DESC, candidate.time_created DESC, candidate.id DESC
      LIMIT 1
    )
    UNION ALL
    SELECT
      requested.definition_id,
      'pending' AS role,
      fire.id,
      fire.automation_revision_id,
      fire.scheduled_due_at,
      fire.origin,
      fire.tool_part_id,
      fire.input_digest,
      fire.time_created
    FROM requested
    JOIN automation_fire AS fire ON fire.id=(
      SELECT candidate.id
      FROM automation_fire AS candidate
      WHERE candidate.automation_revision_id=requested.revision_id
        AND ${pendingFireCondition(sql`candidate.id`, sql`candidate.origin`)}
      ORDER BY candidate.scheduled_due_at DESC,candidate.time_created DESC,candidate.id DESC
      LIMIT 1
    )
    UNION ALL
    SELECT
      requested.definition_id,
      'boundary' AS role,
      fire.id,
      fire.automation_revision_id,
      fire.scheduled_due_at,
      fire.origin,
      fire.tool_part_id,
      fire.input_digest,
      fire.time_created
    FROM requested
    JOIN automation_fire AS fire ON fire.id=(
      SELECT candidate.id
      FROM automation_fire AS candidate
      WHERE candidate.automation_revision_id=requested.revision_id
        AND candidate.origin='scheduled'
        AND NOT EXISTS (SELECT 1 FROM automation_fire_attempt AS attempt WHERE attempt.fire_id=candidate.id)
        AND NOT EXISTS (SELECT 1 FROM automation_run AS run WHERE run.fire_id=candidate.id)
      ORDER BY candidate.scheduled_due_at DESC, candidate.time_created DESC, candidate.id DESC
      LIMIT 1
    )
  `)
}

function automationFrontierRunFactsInTransaction(
  db: Database.TxOrDb,
  fireIDs: readonly string[],
  observe?: AutomationFrontierQueryObserver,
): AutomationFrontierRunFact[] {
  if (fireIDs.length === 0) return []
  observe?.("runs")
  const requested = sql.join(
    fireIDs.map((fireID) => sql`(${fireID})`),
    sql`, `,
  )
  return db.all<AutomationFrontierRunFact>(sql`
    WITH requested(fire_id) AS (VALUES ${requested})
    SELECT
      run.id,
      run.automation_revision_id,
      run.fire_id,
      run.target_project_id,
      run.mission_opened_event_id,
      run.mission_disposition,
      run.mission_closure_event_id,
      run.started_at,
      receipt.outcome,
      receipt.retry_at,
      receipt.error,
      receipt.time_created AS receipt_time_created,
      (
        SELECT count(*) FROM automation_run_receipt AS failure
        WHERE failure.run_id=run.id AND failure.outcome IN ('retry_wait','failed')
      ) AS failure_count
    FROM requested
    JOIN automation_run AS run ON run.fire_id=requested.fire_id
    LEFT JOIN automation_run_receipt AS receipt ON receipt.id=(
      SELECT candidate.id FROM automation_run_receipt AS candidate
      WHERE candidate.run_id=run.id
      ORDER BY candidate.time_created DESC,candidate.id DESC
      LIMIT 1
    )
    ORDER BY run.fire_id,run.started_at,run.id
  `)
}

function automationFrontierAttemptFactsInTransaction(
  db: Database.TxOrDb,
  fireIDs: readonly string[],
  observe?: AutomationFrontierQueryObserver,
): AutomationFrontierAttemptFact[] {
  if (fireIDs.length === 0) return []
  observe?.("attempts")
  const requested = sql.join(
    fireIDs.map((fireID) => sql`(${fireID})`),
    sql`, `,
  )
  return db.all<AutomationFrontierAttemptFact>(sql`
    WITH requested(fire_id) AS (VALUES ${requested})
    SELECT
      requested.fire_id,
      latest.id AS attempt_id,
      latest.time_created AS started_at,
      latest.ordinal,
      receipt.outcome,
      receipt.retry_at,
      receipt.error,
      receipt.time_created,
      (
        SELECT count(*) FROM automation_fire_attempt AS candidate
        WHERE candidate.fire_id=requested.fire_id
      ) AS attempt_count,
      (
        SELECT min(candidate.time_created) FROM automation_fire_attempt AS candidate
        WHERE candidate.fire_id=requested.fire_id
      ) AS first_started_at,
      (
        SELECT count(*)
        FROM automation_fire_attempt AS candidate
        JOIN automation_fire_attempt_receipt AS candidate_receipt
          ON candidate_receipt.attempt_id=candidate.id
        WHERE candidate.fire_id=requested.fire_id
          AND candidate_receipt.outcome IN ('retry_wait','failed')
      ) AS failure_count
    FROM requested
    LEFT JOIN automation_fire_attempt AS latest ON latest.id=(
      SELECT candidate.id FROM automation_fire_attempt AS candidate
      WHERE candidate.fire_id=requested.fire_id
      ORDER BY candidate.ordinal DESC,candidate.id DESC
      LIMIT 1
    )
    LEFT JOIN automation_fire_attempt_receipt AS receipt ON receipt.attempt_id=latest.id
  `)
}


/** Batch one page with a constant statement budget: frontier Fires, their
 * current runs and receipts, their physical attempts and receipts, and the
 * current Automation leases. No statement is issued per definition, target,
 * run, or attempt. */
function batchedAutomationFireStatesInTransaction(
  db: Database.TxOrDb,
  definitions: readonly (typeof AutomationTable.$inferSelect)[],
  observe?: AutomationFrontierQueryObserver,
): {
  states: Map<string, BatchedAutomationFireState>
  roles: Map<string, { latest?: string; pending?: string; boundary?: string }>
} {
  const facts = automationFrontierFireFactsInTransaction(db, definitions, observe)
  const fires = new Map<string, typeof AutomationFireTable.$inferSelect>()
  const roles = new Map<string, { latest?: string; pending?: string; boundary?: string }>()
  for (const fact of facts) {
    const { definition_id: definitionID, role, ...fire } = fact
    fires.set(fire.id, fire)
    const current = roles.get(definitionID) ?? {}
    current[role] = fire.id
    roles.set(definitionID, current)
  }
  const fireIDs = [...fires.keys()]
  const runs = automationFrontierRunFactsInTransaction(db, fireIDs, observe)
  const attemptFacts = automationFrontierAttemptFactsInTransaction(db, fireIDs, observe)
  const attemptByFire = new Map(attemptFacts.map((attempt) => [attempt.fire_id, attempt]))
  const runsByFire = new Map<string, typeof runs>()
  for (const run of runs) {
    const current = runsByFire.get(run.fire_id) ?? []
    current.push(run)
    runsByFire.set(run.fire_id, current)
  }
  const states = new Map<string, BatchedAutomationFireState>()
  for (const fire of fires.values()) {
    const fireRuns = runsByFire.get(fire.id) ?? []
    const attempt = attemptByFire.get(fire.id)
    const reduced = reduceAutomationFireState({
      runs: fireRuns.map((run) => {
        const progress = memberProgress({
          outcome: run.outcome ?? "running",
          completed_at: run.receipt_time_created,
          error: run.error,
          retry_at: run.retry_at,
        }, attempt)
        return {
          id: run.id,
          startedAt: run.started_at,
          outcome: progress.outcome,
          completedAt: progress.completed_at,
          error: progress.error,
          retryAt: progress.retry_at,
        }
      }),
      attempts: {
        count: attempt?.attempt_count ?? 0,
        firstStartedAt: attempt?.first_started_at ?? null,
        failureCount: attempt?.failure_count ?? 0,
        latest: attempt?.attempt_id
          ? {
              outcome: attempt.outcome,
              retryAt: attempt.retry_at,
              error: attempt.error,
              completedAt: attempt.time_created,
            }
          : null,
      },
    })
    states.set(fire.id, {
      fire,
      reduced,
      latestAttempt:
        attempt?.attempt_id && attempt.ordinal !== null
          ? { id: attempt.attempt_id, ordinal: attempt.ordinal }
          : undefined,
      reservedTargetFailures: Math.max(
        0,
        ...fireRuns.map((run) => run.failure_count),
      ),
    })
  }
  return { states, roles }
}

type AutomationFrontierFilter = {
  status?: "active" | "paused"
  kind?: "recurring" | "delay"
}

function currentAutomationDefinitionPageInTransaction(
  db: Database.TxOrDb,
  input: AutomationFrontierFilter & { afterDefinitionID?: string; observe?: AutomationFrontierQueryObserver },
): { rows: Array<typeof AutomationTable.$inferSelect>; hasMore: boolean } {
  input.observe?.("definitions")
  const page = db
    .select()
    .from(AutomationTable)
    .where(
      and(
        input.afterDefinitionID ? gt(AutomationTable.definition_id, input.afterDefinitionID) : undefined,
        input.status ? eq(AutomationTable.status, input.status) : undefined,
        input.kind ? eq(AutomationTable.kind, input.kind) : undefined,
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
    .limit(AUTOMATION_FRONTIER_PAGE_SIZE + 1)
    .all()
  return { rows: page.slice(0, AUTOMATION_FRONTIER_PAGE_SIZE), hasMore: page.length > AUTOMATION_FRONTIER_PAGE_SIZE }
}

export function automationFrontierEntriesForDefinitionsInTransaction(
  db: Database.TxOrDb,
  definitions: readonly (typeof AutomationTable.$inferSelect)[],
  observe?: AutomationFrontierQueryObserver,
): Array<{ row: AutomationRow; lease: AutomationLeaseFrontier | undefined }> {
  const result: Array<{ row: AutomationRow; lease: AutomationLeaseFrontier | undefined }> = []
  for (let offset = 0; offset < definitions.length; offset += AUTOMATION_FRONTIER_PAGE_SIZE) {
    const page = definitions.slice(offset, offset + AUTOMATION_FRONTIER_PAGE_SIZE)
    const { states, roles } = batchedAutomationFireStatesInTransaction(db, page, observe)
    const leases = currentAutomationLeaseFrontiersInTransaction(
      db,
      page.map((definition) => definition.definition_id),
      observe,
    )
    for (const row of page) {
      const role = roles.get(row.definition_id)
      const latest = role?.latest ? states.get(role.latest) : undefined
      const boundary = role?.boundary ? states.get(role.boundary) : undefined
      const pending = role?.pending ? states.get(role.pending) : undefined
      const project = (value: typeof pending) => value && ({
        ...value.reduced,
        id: value.fire.id,
        automationRevisionID: value.fire.automation_revision_id,
        scheduledDueAt: value.fire.scheduled_due_at,
      })
      const projected = reduceAutomationDefinition(
        row, project(latest), project(pending), boundary?.fire.scheduled_due_at, leases.get(row.definition_id),
        pending?.latestAttempt?.id,
        (fire) => reduceAutomationFireFailureCount({
          state: fire.state,
          attemptFailureCount: fire.attemptFailureCount,
          memberFailureCounts: [states.get(fire.id)!.reservedTargetFailures],
        }),
      )
      result.push({ row: projected, lease: leases.get(row.definition_id) })
    }
  }
  return result
}

/** Current scheduling frontier for every matching live definition. The
 * definition cursor itself is an indexed SQL LIMIT page; Fire, run/receipt,
 * attempt and lease facts never receive IDs outside that same page. Exact
 * claim revalidates only selected due definitions under its writer lock. */
export function currentAutomationFrontiersInTransaction(
  db: Database.TxOrDb,
  input: AutomationFrontierFilter & { observe?: AutomationFrontierQueryObserver } = {},
): AutomationRow[] {
  const result: AutomationRow[] = []
  let afterDefinitionID: string | undefined
  while (true) {
    const page = currentAutomationDefinitionPageInTransaction(db, { ...input, afterDefinitionID })
    result.push(
      ...automationFrontierEntriesForDefinitionsInTransaction(db, page.rows, input.observe).map((entry) => entry.row),
    )
    if (!page.hasMore) return result
    afterDefinitionID = page.rows.at(-1)!.definition_id
  }
}

type DueAutomationFireFact = {
  fire_id: string
  automation_revision_id: string
  definition_id: string
  available_at: number
}

export type DueAutomationFrontier = {
  fireID: string
  effectiveDueAt: number
  row: AutomationRow
}

export function currentDueAutomationFrontiersInTransaction(
  db: Database.TxOrDb,
  now: number,
  observe?: AutomationFrontierQueryObserver,
  cursor?: { effectiveDueAt: number; definitionID: string; fireID: string },
): DueAutomationFrontier[] {
  observe?.("due")
  const due = db.all<DueAutomationFireFact>(sql`
    SELECT fire_id,automation_revision_id,definition_id,available_at
    FROM automation_fire_frontier INDEXED BY automation_fire_frontier_due_idx
    WHERE available_at<=${now}
      ${cursor ? sql`AND (available_at,definition_id,fire_id)>(${cursor.effectiveDueAt},${cursor.definitionID},${cursor.fireID})` : sql``}
    ORDER BY available_at,definition_id,fire_id
    LIMIT ${AUTOMATION_FRONTIER_PAGE_SIZE}
  `)
  if (due.length === 0) return []
  observe?.("definitions")
  const definitions = db
    .select()
    .from(AutomationTable)
    .where(
      inArray(
        AutomationTable.id,
        due.map((entry) => entry.automation_revision_id),
      ),
    )
    .all()
  const definitionByID = new Map(definitions.map((definition) => [definition.id, definition]))
  const entries = automationFrontierEntriesForDefinitionsInTransaction(
    db,
    due.map((entry) => {
      const definition = definitionByID.get(entry.automation_revision_id)
      if (!definition || definition.definition_id !== entry.definition_id) {
        throw new Error(`Automation due Fire ${entry.fire_id} lost its immutable definition revision`)
      }
      return definition
    }),
    observe,
  )
  const rowByRevision = new Map(entries.map((entry) => [entry.row.revision_id, entry.row]))
  return due.map((entry) => {
    const row = rowByRevision.get(entry.automation_revision_id)
    if (!row || row.scheduled_due_at === null) {
      throw new Error(`Automation due Fire ${entry.fire_id} has no current scheduled frontier`)
    }
    return { fireID: entry.fire_id, effectiveDueAt: entry.available_at, row }
  })
}
