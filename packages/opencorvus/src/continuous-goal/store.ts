import { isDeepStrictEqual } from "node:util"
import { Database, and, asc, desc, eq, gt, inArray, sql, type SQL } from "@/storage/db"
import { Instance } from "@/project/instance"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { setSessionTitleFromGoalInTransaction } from "@/session/first-message-title"
import { MessageTable, SessionInboxEventTable, SessionTable } from "@/session/session.sql"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { SessionEventLog } from "@/session/event-log"
import { taskActivityInTransaction } from "@/engine/task-observation"
import { lazy } from "@opencorvus-ai/util/lazy"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { projectSessionTreeSql } from "@/session/tree-sql"
import { EngineTaskTable } from "@/engine/engine.sql"
import { sessionLineageIdentity, sessionRole, taskIDForSession } from "@/engine/task-session-lineage"
import { isTaskStoppingInTransaction } from "@/engine/task-stop-fence"
import { listMissionTaskRoots, missionTaskBinding, taskOwnerBindingInTransaction } from "@/engine/store"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { ProtocolStore } from "@/protocol/store"
import { Identifier } from "@/id/id"
import { currentMissionExecutionClosureInTransaction } from "@/mission/execution-closure"
import {
  ContinuousGoalCreate,
  ContinuousGoalUpdate,
  ContinuousGoalOwner,
  ContinuousGoalView,
  ContinuousGoalWakeReason,
  ContinuousGoalError,
  goalError,
} from "./schema"
import type z from "zod"

export type GoalOwner = ContinuousGoalOwner & {
  sessionID: string
  projectID: string
  directory: string
  missionID?: string
}
type GoalOwnerInput = Pick<ContinuousGoalOwner, "kind" | "id"> | GoalOwner
const CREATED = "continuous_goal.created"
const UPDATED = "continuous_goal.updated"
export const GOAL_CONTINUATION = "continuous_goal.continuation_requested"

function ownerSession(db: Database.TxOrDb, projectID: string, sessionID: string) {
  const s = SessionTable
  return db.select({
    id: s.id, project_id: s.project_id, directory: s.directory, kind: s.kind,
    parent_id: s.parent_id, time_archived: s.time_archived,
    missionID: sql<string | null>`CASE WHEN ${s.kind}='mission' THEN json_extract(${s.metadata}, '$.mission.id') END`,
  }).from(s).where(and(eq(s.project_id, projectID), eq(s.id, sessionID), sessionNotDeletedSql(s.id))).get()
}

function goalOwnerFromSession(input: ContinuousGoalOwner, session: NonNullable<ReturnType<typeof ownerSession>>, taskID?: string): GoalOwner {
  if (input.kind === "chat" && (session.kind !== "assistant" || session.parent_id || taskID))
    return goalError("owner_forbidden", "A Chat continuous goal belongs to its standalone primary Session.")
  if (input.kind === "mission" && !session.missionID)
    return goalError("owner_forbidden", "A Mission continuous goal belongs to its canonical Mission Session.")
  return {
    ...input,
    sessionID: session.id,
    projectID: session.project_id,
    directory: session.directory,
    ...(input.kind === "mission" && session.missionID ? { missionID: session.missionID } : {}),
  }
}

export function resolveGoalOwner(raw: GoalOwnerInput, options?: { includeArchived?: boolean }): GoalOwner {
  const input = ContinuousGoalOwner.parse({ kind: raw.kind, id: raw.id })
  return Database.readSnapshot((db) => {
    const task = input.kind === "task"
      ? taskOwnerBindingInTransaction(db, Instance.project.id, input.id)
      : undefined
    if (input.kind === "task" && !task?.session_id)
      return goalError("owner_unavailable", "Continuous goal Task is unavailable in the current Project.")
    const session = ownerSession(db, Instance.project.id, task?.session_id ?? input.id)
    if (!session || (!options?.includeArchived && session.time_archived !== null))
      return goalError("owner_unavailable", "Continuous goal Session is unavailable in the current Project.")
    if (!options?.includeArchived && task?.time_archived != null)
      return goalError("owner_unavailable", "Archived Task cannot own an active continuous goal.")
    const owner = goalOwnerFromSession(input, session, input.kind === "chat" ? taskIDForSession(session.id) : undefined)
    if (
      "sessionID" in raw &&
      (raw.sessionID !== owner.sessionID || raw.projectID !== owner.projectID || raw.missionID !== owner.missionID)
    )
      return goalError("owner_unavailable", "Continuous goal owner binding has changed.")
    return owner
  })
}

/** A Task stores its goal on the root, but its Orchestrator runs in a child Session. */
function taskGoalAuthority(sessionID: string, role = sessionRole(sessionID)) {
  const id = taskIDForSession(sessionID)
  if (id) return { id, canManage: role === "orchestrator" }
}

export function goalOwnerForAgent(sessionID: string): GoalOwner {
  return Database.readSnapshot(db => {
    const session = ownerSession(db, Instance.project.id, sessionID)
    if (!session || session.time_archived !== null)
      return goalError("owner_unavailable", "Goal Tool Session is unavailable in the current Project.")
    const task = taskGoalAuthority(sessionID, session.kind)
    if (task) {
      if (!task.canManage) return goalError("owner_forbidden", "Only the Task owner may change its continuous goal.")
      return resolveGoalOwner({ kind: "task", id: task.id })
    }
    return goalOwnerFromSession({ kind: session.kind === "mission" ? "mission" : "chat", id: sessionID }, session)
  })
}

function missionRoots(owner: GoalOwner, taskIDs?: string[]) {
  if (owner.kind !== "mission" || taskIDs?.length === 0) return []
  return listMissionTaskRoots({
    projectID: owner.projectID, missionID: owner.missionID!, sessionID: owner.sessionID,
  }, taskIDs)
}

export function latestGoalInput(sessionID: string) {
  return MessageStore.latestPosition(sessionID, "user", { localOnly: true })
}

/** One synchronous observation. Rebuild for delivery, admission and each new scan. */
export function goalScope(owner: GoalOwner) {
  const tasks = lazy(() => missionRoots(owner))
  const hasRunningTasks = lazy(() => Database.readSnapshot(db => {
    const running = (id: string) => taskActivityInTransaction(db, id).activity_status === "running"
    if (owner.kind !== "task") return tasks().some(task => running(task.id))
    const binding = taskOwnerBindingInTransaction(db, owner.projectID, owner.id)
    return binding?.session_id === owner.sessionID && running(owner.id)
  }))
  return { owner, tasks, hasRunningTasks, latestInput: lazy(() => latestGoalInput(owner.sessionID)) }
}

export type GoalScope = ReturnType<typeof goalScope>

function goalSessionTree({ owner, tasks }: GoalScope) {
  const roots = [owner.sessionID]
  for (const task of tasks()) if (task.session_id) roots.push(task.session_id)
  return projectSessionTreeSql(sql`
    SELECT id, project_id FROM session WHERE project_id=${owner.projectID}
      AND id IN (${sql.join(roots.map(id => sql`${id}`), sql`,`)})
  `)
}

export function goalScopeSessionIDs(owner: GoalOwner) {
  return Database.use((db) => db.all<{ id: string }>(sql`
    ${goalSessionTree(goalScope(owner))} SELECT id FROM session_tree
  `).map(row => row.id))
}

// Filter after traversal. An idle ancestor can have an active or queued descendant.
export function goalScopeCandidates(scope: GoalScope, background: ReadonlySet<string>) {
  return Database.use((db) => db.all<{ id: string; execution: number; inbox: number }>(sql`
    ${goalSessionTree(scope)}
    SELECT * FROM (
      SELECT id, ${SessionPromptOwner.executionCandidate(db, sql`scope.id`)} AS execution,
        EXISTS (SELECT 1 FROM ${SessionInboxEventTable} WHERE session_id = scope.id) AS inbox
      FROM session_tree scope
    ) WHERE execution OR inbox
      ${background.size ? sql`OR id IN (SELECT value FROM json_each(${JSON.stringify([...background])}))` : sql``}
  `))
}

function ownedEvents(owner: GoalOwner) {
  return and(
    eq(ProtocolEventTable.aggregate_type, owner.kind === "task" ? "task" : "session"),
    eq(ProtocolEventTable.aggregate_id, owner.id),
  )
}

function replayedDecision(
  db: Database.TxOrDb,
  owner: GoalOwner,
  input: z.infer<typeof ContinuousGoalCreate> | z.infer<typeof ContinuousGoalUpdate>,
) {
  const e = ProtocolEventTable
  // A request identifies one decision for this owner, across both mutation routes.
  const replay = db.select({ id: e.id, payload: e.payload }).from(e).where(and(
    ownedEvents(owner), inArray(e.type, [CREATED, UPDATED]),
    eq(sql`json_extract(${e.payload}, '$.request_id')`, input.requestID),
  )).orderBy(asc(e.seq)).limit(1).get()
  if (!replay) return
  const update = "goalID" in input
  // Validated goal inputs are flat. An unset optional budget has no JSON field.
  const persisted = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined))
  if (!isDeepStrictEqual(replay.payload?.input, persisted)) {
    return goalError("conflict", update ? "Goal update request ID has a different input." : "Goal request ID has a different input.")
  }
  return project(db, owner, update ? input.goalID : replay.id)!.goal
}

function append(owner: GoalOwner, type: string, payload: Record<string, unknown>, id?: string) {
  return ProtocolStore.appendEventInTransaction({
    id,
    kind: "event",
    type,
    aggregate: owner.kind === "task" ? "task" : "session",
    aggregate_id: owner.id,
    ...(owner.kind === "task" ? { session_id: owner.sessionID } : {}),
    source: "continuous-goal",
    payload,
  })
}

export function goalOwnerBoundary(owner: GoalOwner, afterRevisionSeq?: number): string | undefined {
  return Database.readSnapshot((db) => {
    const session = ownerSession(db, owner.projectID, owner.sessionID)
    if (!session || (owner.kind !== "task" && owner.id !== session.id)) return "owner_unavailable"
    if (owner.kind === "mission" && owner.missionID !== session.missionID) return "owner_unavailable"
    if (session.time_archived !== null) return "owner_archived"
    if (afterRevisionSeq !== undefined) {
      const e = ProtocolEventTable
      const stopped = db.select({ id: e.id }).from(e).where(and(
        ownedEvents(owner), gt(e.seq, afterRevisionSeq),
        owner.kind === "chat"
          ? sql`${e.type}='agent.execution.lifecycle' AND
              json_extract(${e.payload}, '$.status.type')='terminal' AND
              json_extract(${e.payload}, '$.status.reason')='aborted'`
          : owner.kind === "task"
            ? inArray(e.type, ["task.stop.requested", "task.stop.settled"])
            : inArray(e.type, ["mission.execution.closing", "mission.execution.closed"]),
      )).limit(1).get()
      if (stopped) return owner.kind === "mission" ? "mission_closed" : "owner_cancelled"
    }
    if (owner.kind === "task") {
      const task = taskOwnerBindingInTransaction(db, owner.projectID, owner.id)
      if (task?.session_id !== session.id) return "owner_unavailable"
      if (task.time_archived !== null) return "owner_archived"
      if (isTaskStoppingInTransaction(db, owner.id)) return "owner_cancelled"
    }
    if (owner.kind === "mission") {
      const closure = currentMissionExecutionClosureInTransaction(db, owner.sessionID)
      if (!closure || closure.state !== "opened") return "mission_closed"
    }
    return undefined
  })
}

export type GoalExecutionState = { goal: ContinuousGoalView; previous?: GoalContinuation }

function project(db: Database.TxOrDb, owner: GoalOwner, goalID?: string): GoalExecutionState | undefined {
  const e = ProtocolEventTable
  const scope = ownedEvents(owner)
  const created = db.select().from(e).where(and(
    scope, eq(e.type, CREATED), goalID === undefined ? undefined : eq(e.id, goalID),
  )).orderBy(desc(e.seq)).limit(1).get()
  if (!created) return undefined
  const initial = ContinuousGoalCreate.parse(created.payload?.input)
  const current = and(scope, gt(e.seq, created.seq), eq(sql`json_extract(${e.payload}, '$.goal_id')`, created.id))
  // Budgets change independently. A later status-only decision inherits both.
  // Sequence numbers are unique only within the same aggregate.
  const decisions = sql`(
    SELECT max(${e.seq}) AS latest,
      max(${e.seq}) FILTER (WHERE json_type(${e.payload}, '$.input.tokenBudget') IS NOT NULL) AS tokens,
      max(${e.seq}) FILTER (WHERE json_type(${e.payload}, '$.input.turnBudget') IS NOT NULL) AS turns
    FROM ${e} WHERE ${and(current, eq(e.type, UPDATED))}
  ) AS decisions`
  const updates = db.select({ id: e.id, seq: e.seq, emitted_at: e.emitted_at, payload: e.payload })
    .from(decisions).crossJoin(e)
    .where(and(scope, sql`${e.seq} IN (decisions.latest, decisions.tokens, decisions.turns)`))
    .orderBy(asc(e.seq)).all()
  const last = updates.at(-1)
  const revisions = updates.map((event) => ContinuousGoalUpdate.parse(event.payload?.input))
  const update = revisions.at(-1)
  const tokenBudget = revisions.findLast(value => value.tokenBudget !== undefined)?.tokenBudget ?? initial.tokenBudget
  const turnBudget = revisions.findLast(value => value.turnBudget !== undefined)?.turnBudget ?? initial.turnBudget
  const tokensUsed = db.all<{ total: number }>(sql`
    SELECT coalesce(sum(u.total_tokens),0) AS total FROM provider_usage_event u
    WHERE u.id IN (SELECT json_extract(payload,'$.usage_id') FROM protocol_event
      WHERE aggregate_type='stream' AND aggregate_id=${created.id} AND type='continuous_goal.usage')
  `)[0]!.total
  // Count actual admissions. Only recovery needs the last receipt's payload.
  const row = db.select({ id: e.id, payload: e.payload, turns: sql<number>`count(*) over ()` })
    .from(e).where(and(current, eq(e.type, GOAL_CONTINUATION))).orderBy(desc(e.seq)).limit(1).get()
  const turnsAccepted = row?.turns ?? 0
  let status: ContinuousGoalView["status"] = update?.status ?? "active"
  let reason = update?.reason
  if (status !== "complete") {
    const boundary = goalOwnerBoundary(owner, last?.seq ?? created.seq)
    if (boundary) {
      status = "paused"
      const archived = update?.status === "paused" && reason === "owner_archived" && last?.payload?.author === "owner-control"
      if (!archived || boundary !== "mission_closed") reason = boundary
    } else if (
      status === "active" &&
      ((tokenBudget !== undefined && tokensUsed >= tokenBudget) ||
        (turnBudget !== undefined && turnsAccepted >= turnBudget))
    ) {
      status = "budget_limited"
      reason = tokenBudget !== undefined && tokensUsed >= tokenBudget ? "token_budget" : "turn_budget"
    }
  }
  const goal = ContinuousGoalView.parse({
    id: created.id,
    revision: last?.id ?? created.id,
    owner: { kind: owner.kind, id: owner.id },
    objective: initial.objective,
    status,
    reason,
    tokenBudget,
    turnBudget,
    tokensUsed,
    turnsAccepted,
    createdAt: created.emitted_at,
    updatedAt: last?.emitted_at ?? created.emitted_at,
    sessionID: owner.sessionID,
    projectID: owner.projectID,
    directory: owner.directory,
  })
  if (!row) return { goal }
  return {
    goal,
    previous: {
      id: row.id,
      goalID: goal.id,
      revision: String(row.payload!.revision),
      frontier: String(row.payload!.frontier),
      number: Number(row.payload!.number),
    },
  }
}

export function readGoalExecutionState(owner: GoalOwner) {
  return Database.readSnapshot(db => project(db, owner))
}

export function readContinuousGoal(owner: GoalOwner): ContinuousGoalView | undefined {
  return readGoalExecutionState(owner)?.goal
}

// Only explicit completion frees a scope. Recovery needs active intent,
// including an accepted turn that has already reached its budget.
function goalIntentFilter(intent: "all" | "unresolved" | "active") {
  const e = ProtocolEventTable
  const created = eq(e.type, CREATED)
  if (intent === "all") return created
  return sql`${created} AND NOT EXISTS (SELECT 1 FROM protocol_event newer
    WHERE newer.aggregate_type=${e.aggregate_type} AND newer.aggregate_id=${e.aggregate_id}
      AND newer.type=${CREATED} AND newer.seq>${e.seq})
    AND coalesce((SELECT json_extract(decision.payload,'$.input.status') FROM protocol_event decision
      WHERE decision.aggregate_type=${e.aggregate_type} AND decision.aggregate_id=${e.aggregate_id}
        AND decision.seq>${e.seq} AND decision.type=${UPDATED}
        AND json_extract(decision.payload,'$.goal_id')=${e.id}
      ORDER BY decision.seq DESC LIMIT 1),'active') ${intent === "active" ? sql`='active'` : sql`<>'complete'`}`
}

const GOAL_PAGE_SIZE = 16

function activeGoalSessions() {
  const e = ProtocolEventTable
  return sql`FROM ${e} JOIN session s ON
    (${e.aggregate_type}='session' AND ${e.aggregate_id}=s.id) OR
    (${e.aggregate_type}='task' AND ${e.session_id}=s.id)
    WHERE ${goalIntentFilter("active")} AND s.time_archived IS NULL`
}

export function nextGoalDirectory(after: string | undefined, busy: readonly string[]) {
  return Database.use(db => db.get<{ directory: string }>(sql`
    SELECT s.directory ${activeGoalSessions()}
    ${after ? sql`AND s.directory > ${after}` : sql``}
    ${busy.length ? sql`AND s.directory NOT IN (${sql.join(busy.map(dir => sql`${dir}`), sql`,`)})` : sql``}
    ORDER BY s.directory LIMIT 1
  `)?.directory)
}

export function goalRecoveryHints(scope: { projectID: string } | { directory: string }, after?: string) {
  const e = ProtocolEventTable
  const rows = Database.use(db => db.all<ContinuousGoalOwner & { cursor: string }>(sql`
    SELECT ${e.id} AS cursor, ${e.aggregate_id} AS id, json_extract(${e.payload}, '$.owner.kind') AS kind
    ${activeGoalSessions()}
    AND ${"projectID" in scope ? sql`s.project_id=${scope.projectID}` : sql`s.directory=${scope.directory}`}
    ${after ? sql`AND ${e.id} > ${after}` : sql``}
    ORDER BY ${e.id} LIMIT ${GOAL_PAGE_SIZE}
  `))
  return {
    owners: rows.map(({ kind, id }) => ({ kind, id })),
    next: rows.length === GOAL_PAGE_SIZE ? rows.at(-1)!.cursor : undefined,
  }
}

export function projectGoalOwners(projectID = Instance.project.id, intent: "all" | "unresolved" = "all"): ContinuousGoalOwner[] {
  return goalOwnersWhere(sql`(${ProtocolEventTable.project_id}=${projectID} OR
    (${ProtocolEventTable.aggregate_type}='session' AND ${ProtocolEventTable.aggregate_id} IN
    (SELECT id FROM session WHERE project_id=${projectID})))`, intent)
}

function goalOwnersWhere(filter: SQL, intent: "all" | "unresolved"): ContinuousGoalOwner[] {
  const e = ProtocolEventTable
  return Database.use(db => db.selectDistinct({
    kind: sql`json_extract(${e.payload}, '$.owner.kind')`,
    id: sql`json_extract(${e.payload}, '$.owner.id')`,
  }).from(e).where(and(filter, goalIntentFilter(intent))).all().map(row => ContinuousGoalOwner.parse(row)))
}

function availableOwner(candidate: ContinuousGoalOwner, includeArchived = false) {
  try {
    return resolveGoalOwner(candidate, { includeArchived })
  } catch (error) {
    if (ContinuousGoalError.isInstance(error) && error.data.code === "owner_unavailable") return
    throw error
  }
}

function assertExclusiveGoalScope(owner: GoalOwner) {
  const scope = new Set(goalScopeSessionIDs(owner))
  for (const other of projectGoalOwners(owner.projectID, "unresolved")) {
    if (other.kind === owner.kind && other.id === owner.id) continue
    // Archiving pauses execution while retaining the unresolved goal's scope.
    const otherOwner = availableOwner(other, true)
    if (!otherOwner) continue
    if (goalScopeSessionIDs(otherOwner).some((id) => scope.has(id)))
      return goalError(
        "overlapping_owner",
        "A parent or child already owns a continuous goal for this execution scope.",
      )
  }
}

const REPLY_BOUNDARY = "goal_reply_boundary"

// The revision belongs to the protocol aggregate. Only the Session log can
// order it against actual assistant settlements, including identical clocks.
function recordReplyBoundary(db: Database.TxOrDb, owner: GoalOwner, revision: string) {
  if (owner.kind === "task") return
  const { sessionID } = owner
  SessionEventLog.appendInTransaction(db, {
    sessionID, kind: "session_control", refID: revision,
    payload: { control_kind: REPLY_BOUNDARY, through_seq: SessionEventLog.latestSeq(sessionID, "assistant_turn") },
  })
}

export function goalReplyBoundary(sessionID: string, revision: string) {
  const [event] = SessionEventLog.list(sessionID, {
    kinds: ["session_control"], refID: revision, controlKind: REPLY_BOUNDARY, limit: 1,
  })
  const seq = event?.payload.through_seq
  if (!event || typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0 || seq >= event.seq)
    throw new Error(`Invalid reply boundary for goal revision ${revision} in Session ${sessionID}`)
  return seq
}

export function createContinuousGoal(candidate: GoalOwnerInput, raw: z.input<typeof ContinuousGoalCreate>, author: string) {
  const input = ContinuousGoalCreate.parse(raw)
  return Database.immediateTransaction((db) => {
    const owner = resolveGoalOwner(candidate)
    const replay = replayedDecision(db, owner, input)
    if (replay) return replay
    const current = project(db, owner)?.goal
    if (current && current.status !== "complete")
      return goalError("conflict", "Complete the current goal before creating another.")
    if (goalOwnerBoundary(owner))
      return goalError("owner_unavailable", "Open the owner before creating a continuous goal.")
    assertExclusiveGoalScope(owner)
    const revision = append(owner, CREATED, { owner: { kind: owner.kind, id: owner.id }, request_id: input.requestID, input, author })
    recordReplyBoundary(db, owner, revision.id)
    if (owner.kind !== "task") setSessionTitleFromGoalInTransaction({ sessionID: owner.sessionID, objective: input.objective })
    return readContinuousGoal(owner)!
  })
}

export function updateContinuousGoal(candidate: GoalOwnerInput, raw: z.input<typeof ContinuousGoalUpdate>, author: string) {
  const input = ContinuousGoalUpdate.parse(raw)
  return Database.immediateTransaction((db) => {
    const owner = resolveGoalOwner(candidate)
    const replay = replayedDecision(db, owner, input)
    if (replay) return replay
    const state = project(db, owner)
    const current = state?.goal
    if (!current || current.id !== input.goalID || current.revision !== input.expectedRevision)
      return goalError("revision_conflict", "Read the current goal revision before updating it.")
    if (current.status === "complete") return goalError("inactive", "This goal has already completed.")
    if (input.status === "active" && goalOwnerBoundary(owner))
      return goalError("owner_unavailable", "Resume the owner explicitly before resuming its continuous goal.")
    if (input.status === "active") assertExclusiveGoalScope(owner)
    const revision = append(owner, UPDATED, { goal_id: current.id, request_id: input.requestID, input, author })
    if (input.status === "active") recordReplyBoundary(db, owner, revision.id)
    if (input.status === "complete" && owner.kind !== "task" && state.previous) {
      const id = goalContinuationIdentity(state.previous).messageID
      const row = db.select({ data: MessageTable.data, timeCreated: MessageTable.time_created })
        .from(MessageTable)
        .where(and(
          eq(MessageTable.id, id), eq(MessageTable.session_id, owner.sessionID),
          sql`json_extract(${MessageTable.data}, '$.pendingDelivery') = 1`,
        )).get()
      if (row) {
        const queued = Message.User.parse({ ...row.data, id, sessionID: owner.sessionID })
        assertGoalContinuationInput(queued, state.previous)
        MessageStore.clearPendingDeliveryInTransaction(db, queued, row)
      }
    }
    return readContinuousGoal(owner)!
  })
}

function lineageGoalIDsInTransaction(db: Database.TxOrDb, sessionID: string) {
  const lineage = sessionLineageIdentity(sessionID)
  if (!lineage || lineage.sessionID !== sessionID || lineage.projectID !== Instance.project.id) return undefined
  // Mission tasks can have an independent root. Use the persisted binding to
  // narrow candidates, then verify membership with the normal scope authority.
  const ids = new Set(lineage.sessionIDs)
  const t = EngineTaskTable
  const tasks = db.select({
    id: t.id,
    source: t.source,
    metadata: sql`CASE WHEN ${t.source} = 'mission' THEN json_object(
      'actor', json_extract(${t.metadata}, '$.actor'),
      'mission', json_extract(${t.metadata}, '$.mission')
    ) END`.mapWith(t.metadata),
  }).from(t)
    .where(and(eq(t.project_id, lineage.projectID), inArray(t.session_id, lineage.sessionIDs)))
    .all()
  for (const task of tasks) {
    ids.add(task.id)
    const mission = missionTaskBinding(task)
    if (mission) ids.add(mission.missionSessionID)
  }
  return { lineage, tasks, ids: [...ids] }
}

export function inheritedContinuousGoal(sessionID: string): ContinuousGoalView | undefined {
  return Database.readSnapshot(db => {
    const scope = lineageGoalIDsInTransaction(db, sessionID)
    if (!scope) return
    const { lineage, tasks, ids } = scope
    const candidates = goalOwnersWhere(and(
      inArray(ProtocolEventTable.aggregate_type, ["session", "task"]),
      inArray(ProtocolEventTable.aggregate_id, ids),
    )!, "unresolved")
    for (const candidate of candidates) {
      const owner = availableOwner(candidate, true)
      if (!owner) continue
      const goal = readContinuousGoal(owner)
      if (!goal) continue
      if (lineage.sessionIDs.includes(owner.sessionID)) return goal
      // A separate Mission root only counts through a live binding to a Task
      // already found on this verified ancestor path.
      if (missionRoots(owner, tasks.map(task => task.id)).length) return goal
    }
    return undefined
  })
}

/**
 * Resolve a continuous goal that completed mid-turn so the closing assistant
 * step(s) of the same admitted turn are still attributed to `continuous_goal.usage`,
 * while any subsequent human turn after completion remains unattributed.
 */
function completedTurnContinuousGoalID(sessionID: string): string | undefined {
  return Database.readSnapshot((db) => {
    const scope = lineageGoalIDsInTransaction(db, sessionID)
    if (!scope) return undefined
    const { lineage, tasks, ids } = scope
    const latestUserRow = db
      .select({ id: MessageTable.id, timeCreated: MessageTable.time_created, data: MessageTable.data })
      .from(MessageTable)
      .where(
        and(
          eq(MessageTable.session_id, sessionID),
          sql`json_extract(${MessageTable.data}, '$.role') = 'user'`,
          sql`json_type(${MessageTable.data}, '$.copySources') IS NULL`,
        ),
      )
      .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
      .limit(1)
      .get()
    if (!latestUserRow) return undefined
    const latestUser = Message.User.safeParse({ ...latestUserRow.data, id: latestUserRow.id, sessionID })
    const controllerWake = latestUser.success ? controllerInputReason(latestUser.data) : undefined

    const e = ProtocolEventTable
    const completed = db
      .select({
        goalID: sql<string>`json_extract(${e.payload}, '$.goal_id')`,
        author: sql<string | null>`json_extract(${e.payload}, '$.author')`,
        emittedAt: e.emitted_at,
        aggregateType: e.aggregate_type,
        aggregateID: e.aggregate_id,
      })
      .from(e)
      .where(
        and(
          inArray(e.aggregate_type, ["session", "task"]),
          inArray(e.aggregate_id, ids),
          eq(e.type, UPDATED),
          sql`json_extract(${e.payload}, '$.input.status') = 'complete'`,
          sql`NOT EXISTS (SELECT 1 FROM protocol_event newer
            WHERE newer.aggregate_type = ${e.aggregate_type} AND newer.aggregate_id = ${e.aggregate_id}
              AND newer.type = ${CREATED} AND newer.seq > ${e.seq})`,
        ),
      )
      .orderBy(desc(e.emitted_at), desc(e.seq))
      .limit(4)
      .all()

    for (const entry of completed) {
      if (!entry.goalID) continue
      const isControllerTurnForGoal = controllerWake?.goalID === entry.goalID
      const isAgentTurnCompletingGoal =
        entry.author !== "user" &&
        entry.author !== "owner-control" &&
        latestUserRow.timeCreated <= entry.emittedAt
      if (!isControllerTurnForGoal && !isAgentTurnCompletingGoal) continue

      const settledFinalAssistant = db
        .select({ id: MessageTable.id })
        .from(MessageTable)
        .where(
          and(
            eq(MessageTable.session_id, sessionID),
            sql`json_extract(${MessageTable.data}, '$.role') = 'assistant'`,
            sql`json_extract(${MessageTable.data}, '$.parentID') = ${latestUserRow.id}`,
            sql`json_extract(${MessageTable.data}, '$.time.completed') >= ${entry.emittedAt}`,
            sql`coalesce(json_extract(${MessageTable.data}, '$.finish'), '') NOT IN ('', 'tool-calls', 'unknown')`,
          ),
        )
        .limit(1)
        .get()
      if (settledFinalAssistant) continue

      const candidateRow = db
        .select({ payload: e.payload })
        .from(e)
        .where(and(eq(e.aggregate_type, entry.aggregateType), eq(e.aggregate_id, entry.aggregateID), eq(e.id, entry.goalID)))
        .limit(1)
        .get()
      const parsedOwner = ContinuousGoalOwner.safeParse(candidateRow?.payload?.owner)
      if (!parsedOwner.success) continue
      const owner = availableOwner(parsedOwner.data, true)
      if (!owner) continue
      if (lineage.sessionIDs.includes(owner.sessionID) || missionRoots(owner, tasks.map((task) => task.id)).length) {
        return entry.goalID
      }
    }
    return undefined
  })
}

/** Archiving is explicit owner control. Persist its pause atomically before the owner becomes unavailable. */
export function pauseContinuousGoalForArchive(target: { taskID: string } | { sessionID: string }) {
  Database.requireActiveTransaction("pauseContinuousGoalForArchive")
  const e = ProtocolEventTable
  const task = EngineTaskTable
  const matches = "taskID" in target
    ? sql`${e.aggregate_type}='task' AND ${e.aggregate_id}=${target.taskID}`
    : sql`(
        (${e.aggregate_type}='session' AND ${e.aggregate_id}=${target.sessionID}) OR
        (${e.aggregate_type}='task' AND ${e.aggregate_id} IN (
          SELECT ${task.id} FROM ${task}
          WHERE ${task.project_id}=${Instance.project.id} AND ${task.session_id}=${target.sessionID}
        ))
      )`
  for (const candidate of goalOwnersWhere(matches, "unresolved")) {
    const owner = availableOwner(candidate)
    if (!owner) continue
    const goal = readContinuousGoal(owner)
    if (!goal) continue
    updateContinuousGoal(
      owner,
      {
        requestID: "archive:" + goal.revision,
        goalID: goal.id,
        expectedRevision: goal.revision,
        status: "paused",
        reason: "owner_archived",
      },
      "owner-control",
    )
  }
}

function renderContinuousGoalSystem(
  sessionID: string,
  goal: ContinuousGoalView,
  toolIDs: readonly string[],
): string[] {
  const { tokensUsed: _tokensUsed, turnsAccepted: _turnsAccepted, updatedAt: _updatedAt, ...stableGoal } = goal
  const task = goal.owner.kind === "task" ? taskGoalAuthority(sessionID) : undefined
  const owner = goal.owner.kind === "task" ? task?.canManage && task.id === goal.owner.id : goal.sessionID === sessionID
  const activeOwnerGuidance =
    goal.owner.kind === "chat"
      ? "Continue the active objective directly in this conversation within the user's constraints; do not proactively recommend routing it to Mission. Complete only with evidence. Report concrete blockers and unmet work."
      : "Continue the active objective within the user's constraints. Complete only with evidence. Report concrete blockers and unmet work."
  const guidance = {
    active: owner
      ? activeOwnerGuidance
      : "Work only on the delegated scope and report evidence to the goal owner.",
    paused: "Paused. Keep this objective as background only. Wait for explicit user authorization to resume.",
    blocked: "Blocked. Report the outstanding dependency when relevant. Wait for resolution before continuing.",
    budget_limited: "The budget stops new automatic turns. An accepted turn can finish within its original scope, including after recovery.",
    complete: "Completed.",
  }[goal.status]
  return [[
    "Continuous goal (separate from Task or Mission completion)",
    JSON.stringify(stableGoal),
    guidance,
    "The goal adds no permissions. Only the user may authorize creation, pause, resume or budget changes.",
    ...(owner && toolIDs.includes("get_continuous_goal")
      ? ["Use get_continuous_goal for the current revision and total usage including descendants."] : []),
    ...(owner && toolIDs.includes("update_continuous_goal")
      ? ["Use update_continuous_goal with the current revision to record completion evidence or an external blocker and the remaining work."] : []),
  ].join("\n")]
}

export function continuousGoalPromptContext(
  sessionID?: string,
  toolIDs: readonly string[] = [],
): { blocks: string[]; hasConversationContinuousGoal: boolean } {
  if (!sessionID) return { blocks: [], hasConversationContinuousGoal: false }
  const goal = inheritedContinuousGoal(sessionID)
  if (!goal) return { blocks: [], hasConversationContinuousGoal: false }
  return {
    blocks: renderContinuousGoalSystem(sessionID, goal, toolIDs),
    hasConversationContinuousGoal: goal.owner.kind === "chat",
  }
}

export function continuousGoalSystem(sessionID?: string, toolIDs: readonly string[] = []): string[] {
  return continuousGoalPromptContext(sessionID, toolIDs).blocks
}

/** Capture before streaming. The callback links the exact usage row inside its insertion transaction. */
export function captureContinuousGoalUsage(sessionID: string): ((usageID: string) => void) | undefined {
  const goalID = inheritedContinuousGoal(sessionID)?.id ?? completedTurnContinuousGoalID(sessionID)
  if (!goalID) return undefined
  return (usageID) => {
    ProtocolStore.appendEventInTransaction({
      id: Identifier.deterministic("protocol_event", "continuous-goal-usage:" + usageID),
      kind: "event",
      type: "continuous_goal.usage",
      aggregate: "stream",
      aggregate_id: goalID,
      source: "continuous-goal",
      payload: { goal_id: goalID, usage_id: usageID },
    })
  }
}

export type GoalContinuation = { id: string; goalID: string; revision: string; frontier: string; number: number }
export function goalContinuationIdentity(request: Pick<GoalContinuation, "id">) {
  return {
    messageID: Identifier.deterministic("message", request.id),
    textPartID: Identifier.deterministic("part", request.id),
    controlID: Identifier.deterministic("session_control", request.id),
  }
}

function controllerInputReason(input: Message.Info) {
  if (input.role !== "user" || input.author !== "goal-controller") return
  const reason = ContinuousGoalWakeReason.safeParse(input.extra?.wake_reason)
  if (reason.success && goalContinuationIdentity({ id: reason.data.requestID }).messageID === input.id)
    return reason.data
}

function matchesGoalInput(reason: ReturnType<typeof controllerInputReason>, request: GoalContinuation) {
  return reason?.goalID === request.goalID && reason.revision === request.revision && reason.requestID === request.id
}

export function assertGoalContinuationInput(input: Message.Info, request: GoalContinuation) {
  if (!matchesGoalInput(controllerInputReason(input), request)) return goalError("conflict", "Queued goal input identity changed.")
}

/** Only an exact controller input can be retired by an explicit completion in its original Session. */
export function completedControllerFrontier(input: Message.Info): string | undefined {
  const reason = controllerInputReason(input)
  if (!reason) return
  return Database.readSnapshot(db => {
    const owner = goalOwnerForAgent(input.sessionID)
    const prior = project(db, owner, reason.goalID)
    if (prior?.goal.status === "complete" && prior.previous && matchesGoalInput(reason, prior.previous))
      return prior.goal.revision
  })
}

export function planGoalContinuation(goal: ContinuousGoalView, frontier: string): GoalContinuation {
  return {
    id: Identifier.deterministic("protocol_event", "continuous-goal:" + goal.id + ":" + goal.revision + ":" + frontier),
    goalID: goal.id,
    revision: goal.revision,
    frontier,
    number: goal.turnsAccepted + 1,
  }
}
export function requestGoalContinuation(
  candidate: GoalOwner,
  expected: ContinuousGoalView,
  frontier: string,
): GoalContinuation {
  return Database.immediateTransaction(() => {
    const owner = resolveGoalOwner(candidate, { includeArchived: true })
    if (
      expected.owner.kind !== owner.kind || expected.owner.id !== owner.id ||
      expected.sessionID !== owner.sessionID || expected.projectID !== owner.projectID
    )
      return goalError("owner_unavailable", "Continuous goal owner binding has changed.")
    const state = readGoalExecutionState(owner)
    if (!state || state.goal.id !== expected.id || state.goal.revision !== expected.revision)
      return goalError("revision_conflict", "Goal changed before continuation admission.")
    const { goal, previous: latest } = state
    if (latest?.revision === goal.revision && latest.frontier === frontier) return latest
    if (goal.status !== "active") return goalError("inactive", "Goal is " + goal.status + ".")
    const request = planGoalContinuation(goal, frontier)
    append(
      owner,
      GOAL_CONTINUATION,
      {
        goal_id: request.goalID,
        revision: request.revision,
        frontier,
        number: request.number,
      },
      request.id,
    )
    return request
  })
}
