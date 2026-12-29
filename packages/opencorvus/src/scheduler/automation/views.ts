import {
  type AutomationView,
  type PendingDelayedWakeView,
  type AutomationRunView,
  type AutomationFireHistoryView,
  type AutomationTarget,
  type AutomationDefinitionReceipt,
} from "./contracts"
import { Database, NotFoundError, and, desc, eq, exists, inArray, ne, or, sql } from "@/storage/db"
import { historicalAutomationDefinitionInTransaction } from "../automation-projection-core"
import {
  automationFrontierEntriesForDefinitionsInTransaction,
  currentAutomationDefinitionsInTransaction,
  currentSessionDelayDefinitionsForSessionsInTransaction,
  latestAutomationDefinitionInTransaction,
  projectAutomationFiresInTransaction,
  projectAutomationFrontierInTransaction,
  projectAutomationInTransaction,
  projectAutomationRunsInTransaction,
  type AutomationFireProjection,
  type AutomationRow,
} from "../automation-projection"
import {
  AutomationFireAttemptTable,
  AutomationFireTable,
  AutomationProjectTargetTable,
  AutomationRunTable,
  AutomationTable,
} from "../automation.sql"
import { SessionTable } from "@/session/session.sql"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { ProjectTable } from "@/project/project.sql"
import { rightSidebarConversationExperience } from "@/chat/identity"
import { missionProductPillar } from "@/mission/session"
import { Session } from "@/session"

export function list(): AutomationView[] {
  return Database.use((db) =>
    currentAutomationDefinitionsInTransaction(db)
      .filter((row) => row.kind !== "delay")
      .map((row) => view(db, projectAutomationFrontierInTransaction(db, row))),
  ).sort(
    (left, right) =>
      Number(right.pendingState === "running") - Number(left.pendingState === "running") ||
      (left.nextRun ?? Infinity) - (right.nextRun ?? Infinity) ||
      left.id.localeCompare(right.id),
  )
}

/** Read the exact active one-shot wake facts for known runtime owners.
 * This is a physical scheduling projection only: it never claims, fires,
 * consumes, or otherwise changes an Automation. */
export function pendingDelayedWakeSchedule(input: {
  projectID: string
  sessionIDs: readonly string[]
  now?: number
}): PendingDelayedWakeView[] {
  const sessionIDs = new Set(input.sessionIDs)
  if (sessionIDs.size === 0) return []
  const now = input.now ?? Date.now()
  return Database.use((db) => {
    const definitions = currentSessionDelayDefinitionsForSessionsInTransaction(db, input.sessionIDs).filter(
      (row) => row.project_id === input.projectID,
    )
    return automationFrontierEntriesForDefinitionsInTransaction(db, definitions)
  })
    .flatMap(({ row, lease }): PendingDelayedWakeView[] => {
      const target =
        row.session_id && sessionIDs.has(row.session_id)
          ? ({ scope: "session", sessionID: row.session_id } as const)
          : undefined
      if (!target || !row.project_id) return []
      const activeLease = lease && lease.expires_at > now ? lease : undefined
      return [
        {
          id: row.id,
          projectID: row.project_id,
          target,
          nextRun: row.next_run!,
          leaseUntil: lease?.expires_at ?? 0,
          state: activeLease ? "leased" : "scheduled",
          claim: activeLease
            ? {
                leaseID: activeLease.id,
                ownerOccurrenceID: activeLease.owner_occurrence_id,
                activatedAt: activeLease.time_activated,
              }
            : null,
        },
      ]
    })
    .sort((left, right) => (left.nextRun ?? Infinity) - (right.nextRun ?? Infinity) || left.id.localeCompare(right.id))
}

type HistoryPage = { cursor?: string; limit?: number }

/** The existing array routes deliver complete histories. Traverse those in the
 * same bounded keyset pages used by the scheduler tool. */
export function completeHistory<T>(id: string, read: (id: string, page: HistoryPage) => T[], key: (row: T) => string) {
  const rows: T[] = []
  const limit = 100
  let cursor: string | undefined
  for (;;) {
    const batch = read(id, { cursor, limit })
    rows.push(...batch)
    if (batch.length < limit) return rows
    cursor = key(batch[batch.length - 1]!)
  }
}

function pageSize(page: HistoryPage) {
  const size = page.limit ?? 50
  if (!Number.isSafeInteger(size) || size < 1 || size > 200)
    throw new RangeError("History page limit must be between 1 and 200")
  return size
}

export function listRuns(id: string, page: HistoryPage = {}): AutomationRunView[] {
  assertPublicHistory(id)
  return listRunsForAutomation(id, undefined, page)
}

export function listFireHistory(id: string, page: HistoryPage = {}): AutomationFireHistoryView[] {
  assertPublicHistory(id)
  return Database.use((db) => {
    const f = AutomationFireTable
    const latest = latestAutomationDefinitionInTransaction(db, id)
    const query = () =>
      db.select({ fire: f }).from(f).innerJoin(AutomationTable, eq(AutomationTable.id, f.automation_revision_id))
    // Deletion retires the unattempted scheduled frontier, not execution evidence.
    const activeOrExecutedFire = or(
      latest && eq(f.automation_revision_id, latest.id),
      ne(f.origin, "scheduled"),
      exists(db.select({ id: AutomationRunTable.id }).from(AutomationRunTable).where(eq(AutomationRunTable.fire_id, f.id))),
      exists(
        db
          .select({ id: AutomationFireAttemptTable.id })
          .from(AutomationFireAttemptTable)
          .where(eq(AutomationFireAttemptTable.fire_id, f.id)),
      ),
    )
    const scope = and(eq(AutomationTable.definition_id, id), activeOrExecutedFire)
    const cursor = page.cursor
      ? query()
          .where(and(eq(AutomationTable.definition_id, id), eq(f.id, page.cursor)))
          .get()?.fire
      : undefined
    if (page.cursor && !cursor) throw new RangeError("Unknown Automation Fire cursor")
    const rows = query()
      .where(
        and(
          scope,
          cursor
            ? sql`(${f.scheduled_due_at}, ${f.time_created}, ${f.id}) < (${cursor.scheduled_due_at}, ${cursor.time_created}, ${cursor.id})`
            : undefined,
        ),
      )
      .orderBy(desc(f.scheduled_due_at), desc(f.time_created), desc(f.id))
      .limit(pageSize(page))
      .all()
    return projectAutomationFiresInTransaction(
      db,
      rows.map((row) => row.fire),
    ).map(fireHistoryView)
  })
}

export function fireHistoryView(fire: AutomationFireProjection): AutomationFireHistoryView {
  return {
    fireId: fire.id,
    automationId: fire.automationID,
    automationRevisionId: fire.automationRevisionID,
    origin: fire.origin,
    scheduledDueAt: fire.scheduledDueAt,
    createdAt: fire.createdAt,
    startedAt: fire.startedAt,
    completedAt: fire.completedAt,
    state: fire.state,
    attemptCount: fire.attemptCount,
    retryAt: fire.retryAt,
    error: fire.error,
    runs: fire.runs.map((run) => ({
      id: run.id,
      targetScope: run.target_scope,
      targetProjectId: run.project_id,
      sessionId: run.session_id,
      outcome: run.outcome,
      disposition: run.disposition,
      closureEventID: run.closure_event_id,
      startedAt: run.started_at,
      completedAt: run.completed_at,
      error: run.error,
    })),
  }
}

export function listRunsForAutomation(id: string, fireID?: string, page: HistoryPage = {}): AutomationRunView[] {
  return Database.use((db) => {
    const r = AutomationRunTable
    const query = () =>
      db.select({ run: r }).from(r).innerJoin(AutomationTable, eq(AutomationTable.id, r.automation_revision_id))
    const scope = and(eq(AutomationTable.definition_id, id), fireID ? eq(r.fire_id, fireID) : undefined)
    const cursor = page.cursor
      ? query()
          .where(and(scope, eq(r.id, page.cursor)))
          .get()?.run
      : undefined
    if (page.cursor && !cursor) throw new RangeError("Unknown Automation run cursor")
    const selected = query()
      .where(and(scope, cursor ? sql`(${r.started_at},${r.id}) < (${cursor.started_at},${cursor.id})` : undefined))
      .orderBy(desc(r.started_at), desc(r.id))
    // Exact manual replay must return every member of the accepted Fire.
    const rows = fireID && !page.limit ? selected.all() : selected.limit(pageSize(page)).all()
    const runs = projectAutomationRunsInTransaction(
      db,
      rows.map((row) => row.run),
    )
    const fireIds = [...new Set(runs.map((run) => run.fire_id))]
    const fireRows = fireIds.length
      ? db.select().from(AutomationFireTable).where(inArray(AutomationFireTable.id, fireIds)).all()
      : []
    const fireProjections = new Map(
      projectAutomationFiresInTransaction(db, fireRows).map((fire) => [fire.id, fire] as const),
    )
    const fires = new Map(fireRows.map((row) => [row.id, row.origin] as const))
    const runSessionIds = runs.flatMap((run) => (run.session_id ? [run.session_id] : []))
    const sessions = new Map(
      runSessionIds.length
        ? db
            .select({
              id: SessionTable.id,
              projectID: SessionTable.project_id,
              projectGeneration: ProjectTable.generation,
              title: SessionTable.title,
              directory: SessionTable.directory,
              kind: SessionTable.kind,
              metadata: SessionTable.metadata,
            })
            .from(SessionTable)
            .leftJoin(ProjectTable, eq(ProjectTable.id, SessionTable.project_id))
            .where(and(inArray(SessionTable.id, runSessionIds), sessionNotDeletedSql(SessionTable.id)))
            .all()
            .map((row) => [row.id, row])
        : [],
    )
    return runs.map((run) => {
      const candidate = run.session_id ? sessions.get(run.session_id) : undefined
      const session =
        candidate &&
        (!run.target_project_generation ||
          (candidate.projectID === run.project_id &&
            candidate.projectGeneration === run.target_project_generation))
          ? candidate
          : undefined
      return {
        id: run.id,
        automationId: run.automation_id,
        fireId: run.fire_id,
        origin: fires.get(run.fire_id) ?? "scheduled",
        targetScope: run.target_scope,
        targetProjectId: run.project_id ?? null,
        session: session
          ? {
              id: session.id,
              title: session.title,
              directory: session.directory,
              kind: session.kind,
              experience:
                rightSidebarConversationExperience({
                  kind: session.kind,
                  metadata: session.metadata,
                }) ?? null,
              productPillar:
                session.kind === "mission" ? missionProductPillar({ metadata: session.metadata ?? undefined }) : null,
            }
          : null,
        outcome: run.outcome,
        disposition: run.disposition,
        closureEventID: run.closure_event_id,
        fireStartedAt: fireProjections.get(run.fire_id)?.startedAt ?? run.started_at,
        startedAt: run.started_at,
        completedAt: run.completed_at,
        error: run.error,
      }
    })
  })
}

function sessionTargetView(db: Database.TxOrDb, target: AutomationTarget): AutomationView["targetSession"] {
  if (target.scope !== "session") return null
  try {
    const { id, title, directory } = Session.readLiveInTransaction(db, { sessionID: target.sessionId })
    return { id, title, directory }
  } catch (error) {
    if (error instanceof NotFoundError) return null
    throw error
  }
}

function targetPermanentlyMissing(
  db: Database.TxOrDb,
  target: AutomationTarget,
  targetSession: AutomationView["targetSession"],
): boolean {
  if (target.scope === "session") return targetSession === null
  if (target.scope === "project") {
    return (
      target.projectIds.length > 0 &&
      target.projectIds.every(
        (projectID) => !db.select({ id: ProjectTable.id }).from(ProjectTable).where(eq(ProjectTable.id, projectID)).get(),
      )
    )
  }
  return false
}

export function view(db: Database.TxOrDb, row: AutomationRow): AutomationView {
  if (row.kind === "delay" || !row.recurrence) {
    throw new Error(`Automation ${row.id} is not a public recurring automation`)
  }
  const target = targetForRevision(db, { revisionID: row.revision_id, scope: row.scope, sessionID: row.session_id })
  const targetSession = sessionTargetView(db, target)
  const targetMissing = targetPermanentlyMissing(db, target, targetSession)
  return {
    id: row.id,
    revisionId: row.revision_id,
    name: row.name,
    target,
    targetSession,
    recurrence: row.recurrence,
    executionMode: row.execution_mode,
    model: row.model_provider_id && row.model_id ? { providerID: row.model_provider_id, modelID: row.model_id } : null,
    reasoningEffort: row.reasoning_effort ?? null,
    prompt: row.prompt,
    status: row.status,
    lastRun: row.last_run,
    pendingState: row.pending_state,
    // The scheduler retains the current due instant until settlement for recovery.
    nextRun: row.pending_state === "running" || targetMissing ? null : row.next_run,
    failureCount: row.failure_count,
    lastError: row.last_error ?? null,
  }
}

export function targetForRevision(
  db: Database.TxOrDb,
  input: {
    revisionID: string
    scope: typeof AutomationTable.$inferSelect.scope
    sessionID: string | null
  },
): AutomationTarget {
  if (input.scope === "session" && input.sessionID) return { scope: "session", sessionId: input.sessionID }
  if (input.scope === "global") return { scope: "global" }
  if (input.scope === "project") {
    const projectIds = db
      .select({ projectID: AutomationProjectTargetTable.project_id })
      .from(AutomationProjectTargetTable)
      .where(eq(AutomationProjectTargetTable.automation_revision_id, input.revisionID))
      .orderBy(AutomationProjectTargetTable.position, AutomationProjectTargetTable.project_id)
      .all()
      .map((target) => target.projectID)
    return { scope: "project", projectIds }
  }
  throw new Error(`Automation revision ${input.revisionID} has invalid public target`)
}

export function definitionReceiptInTransaction(
  db: Database.TxOrDb,
  row: typeof AutomationTable.$inferSelect,
): AutomationDefinitionReceipt {
  if (row.kind !== "recurring" || !row.recurrence) {
    throw new Error(`Automation revision ${row.id} is not a public recurring definition`)
  }
  const target = targetForRevision(db, { revisionID: row.id, scope: row.scope, sessionID: row.session_id })
  return {
    id: row.definition_id,
    revisionId: row.id,
    revision: row.revision,
    name: row.name,
    target,
    recurrence: row.recurrence,
    executionMode: row.execution_mode,
    model: row.model_provider_id && row.model_id ? { providerID: row.model_provider_id, modelID: row.model_id } : null,
    reasoningEffort: row.reasoning_effort ?? null,
    prompt: row.prompt,
    status: row.status,
    firstEligibleAt: projectAutomationInTransaction(db, row, "accepted").next_run,
  }
}

function assertPublicHistory(id: string) {
  const row = Database.use((db) => historicalAutomationDefinitionInTransaction(db, id))
  if (!row || row.kind === "delay") throw new NotFoundError({ message: `Automation not found: ${id}` })
}

export function assertPublicAutomation(id: string) {
  return Database.use((db) => {
    const row = latestAutomationDefinitionInTransaction(db, id)
    if (!row || row.kind === "delay") throw new NotFoundError({ message: `Automation not found: ${id}` })
    return projectAutomationFrontierInTransaction(db, row)
  })
}
