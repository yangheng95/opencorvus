import { registerUnconditionalSessionAbortHandler } from "@/engine/cancellation-scope"
import { Database, and, desc, eq, inArray, sql } from "@/storage/db"
import { Instance } from "@/project/instance"
import { setSessionTitleFromGoalInTransaction } from "@/session/first-message-title"
import { MessageTable, SessionTable, ToolPartRequestTable } from "@/session/session.sql"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { continuationInputs } from "@/session/completed-reply"
import { EngineTaskTable } from "@/engine/engine.sql"
import { sessionLineageIdentity } from "@/engine/task-session-lineage"
import { missionTaskBinding } from "@/engine/store"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { ProtocolStore } from "@/protocol/store"
import { Identifier } from "@/id/id"
import {
  ContinuousGoalCreate, ContinuousGoalUpdate, ContinuousGoalOwner, ContinuousGoalView,
  ContinuousGoalWakeReason, goalError,
} from "./schema"
import type z from "zod"
import {
  type GoalOwner, type GoalOwnerInput, CREATED, UPDATED, GOAL_CONTINUATION, resolveGoalOwner,
  taskGoalAuthority, goalOwnerForAgent, missionRoots, replayedDecision, append, goalOwnerBoundary,
  project, readGoalExecutionState, readContinuousGoal, goalOwnersWhere, availableOwner, resolveAbortableChatGoalOwner,
  assertExclusiveGoalScope, recordReplyBoundary, type GoalContinuation,
} from "./projection"
export {
  type GoalOwner, resolveGoalOwner, goalOwnerForAgent, latestGoalInput, goalScope, type GoalScope,
  goalScopeSessionIDs, goalScopeCandidates, goalOwnerBoundary, type GoalExecutionState,
  readGoalExecutionState, readContinuousGoal, nextGoalDirectory, goalRecoveryHints, projectGoalOwners,
  goalReplyBoundary, goalDecisionBoundary, userGoalActivation, type GoalContinuation,
} from "./projection"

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

function originatingTurnAuthorInTransaction(db: Database.TxOrDb, sessionID: string, toolPartID?: string): string | undefined {
  const assistantID = toolPartID
    ? db
        .select({ messageID: ToolPartRequestTable.message_id })
        .from(ToolPartRequestTable)
        .where(eq(ToolPartRequestTable.id, toolPartID))
        .get()?.messageID
    : undefined
  if (assistantID) {
    const parentID = db
      .select({ parentID: sql<string | null>`json_extract(${MessageTable.data}, '$.parentID')` })
      .from(MessageTable)
      .where(eq(MessageTable.id, assistantID))
      .get()?.parentID
    if (parentID) {
      const parentAuthor = db
        .select({ author: sql<string | null>`json_extract(${MessageTable.data}, '$.author')` })
        .from(MessageTable)
        .where(eq(MessageTable.id, parentID))
        .get()?.author
      if (typeof parentAuthor === "string") return parentAuthor
    }
  }
  const latestUserAuthor = db
    .select({ author: sql<string | null>`json_extract(${MessageTable.data}, '$.author')` })
    .from(MessageTable)
    .where(and(eq(MessageTable.session_id, sessionID), sql`json_extract(${MessageTable.data}, '$.role') = 'user'`))
    .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
    .limit(1)
    .get()?.author
  return typeof latestUserAuthor === "string" ? latestUserAuthor : undefined
}

export function updateContinuousGoal(
  candidate: GoalOwnerInput,
  raw: z.input<typeof ContinuousGoalUpdate>,
  author: string,
  options?: { originatingToolPartID?: string },
) {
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
    if (author !== "user" && author !== "owner-control") {
      const hasBudgetMutation = input.tokenBudget !== undefined || input.turnBudget !== undefined
      if ((input.status === "blocked" || input.status === "complete") && hasBudgetMutation) {
        return goalError(
          "owner_forbidden",
          "Continuous-goal blocked/complete evidence reports cannot set or modify tokenBudget or turnBudget.",
        )
      }
      const turnAuthor = originatingTurnAuthorInTransaction(db, author, options?.originatingToolPartID)
      if (turnAuthor === "goal-controller") {
        if (hasBudgetMutation) {
          return goalError(
            "owner_forbidden",
            "Automatic continuous-goal turns cannot set or modify tokenBudget or turnBudget; only explicit user instructions may change budgets.",
          )
        }
        if (input.status !== "blocked" && input.status !== "complete") {
          return goalError(
            "owner_forbidden",
            "Automatic continuous-goal turns may only report blocked or complete evidence; only explicit user instructions may pause or resume a goal.",
          )
        }
      }
    }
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
      .select({ id: MessageTable.id, sessionID: MessageTable.session_id, timeCreated: MessageTable.time_created, data: MessageTable.data })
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
      const userLineage = resolveUserTurnLineageInTransaction(db, latestUserRow, entry.goalID)
      const isControllerTurnForGoal = userLineage.isGoalTurn
      const isAgentTurnCompletingGoal =
        entry.author !== "user" &&
        entry.author !== "owner-control" &&
        userLineage.rootUserTimeCreated <= entry.emittedAt
      if (!isControllerTurnForGoal && !isAgentTurnCompletingGoal) continue

      const settledFinalAssistant = db
        .select({ id: MessageTable.id })
        .from(MessageTable)
        .where(
          and(
            eq(MessageTable.session_id, sessionID),
            sql`json_extract(${MessageTable.data}, '$.role') = 'assistant'`,
            sql`json_extract(${MessageTable.data}, '$.parentID') = ${latestUserRow.id}`,
            sql`json_extract(${MessageTable.data}, '$.time.completed') IS NOT NULL`,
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

/** An unconditional operator abort on a standalone chat session stops ongoing continuous-goal automation even between turns. */
export function pauseChatContinuousGoalOnAbort(sessionID: string): boolean | undefined {
  return Database.immediateTransaction(() => {
    const owner = resolveAbortableChatGoalOwner(sessionID)
    if (!owner) return
    const goal = readContinuousGoal(owner)
    if (!goal || goal.status !== "active") return false
    updateContinuousGoal(
      owner,
      {
        requestID: "abort:" + goal.revision,
        goalID: goal.id,
        expectedRevision: goal.revision,
        status: "paused",
        reason: "owner_cancelled",
      },
      "owner-control",
    )
    return true
  })
}

registerUnconditionalSessionAbortHandler(pauseChatContinuousGoalOnAbort)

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

type PersistedMessageRow = {
  id: string
  sessionID: string
  timeCreated: number
  data: (typeof MessageTable.$inferSelect)["data"]
}

function governingGoalInputSessionIDsInTransaction(
  db: Database.TxOrDb,
  goal: Pick<ContinuousGoalView, "owner" | "sessionID" | "projectID">,
): string[] {
  if (goal.owner.kind !== "task") return [goal.sessionID]
  const orchestratorSessionIDs = db
    .select({ id: SessionTable.id })
    .from(SessionTable)
    .where(
      and(
        eq(SessionTable.project_id, goal.projectID),
        eq(SessionTable.parent_id, goal.sessionID),
        eq(SessionTable.kind, "orchestrator"),
      ),
    )
    .all()
    .map((row) => row.id)
  return orchestratorSessionIDs.length > 0 ? [goal.sessionID, ...orchestratorSessionIDs] : [goal.sessionID]
}

function readMessageRowInTransaction(
  db: Database.TxOrDb,
  sessionID: string,
  messageID: string,
): PersistedMessageRow | undefined {
  return db
    .select({
      id: MessageTable.id,
      sessionID: MessageTable.session_id,
      timeCreated: MessageTable.time_created,
      data: MessageTable.data,
    })
    .from(MessageTable)
    .where(and(eq(MessageTable.session_id, sessionID), eq(MessageTable.id, messageID)))
    .get()
}

function isMissionProcessRecoveryWake(user: Message.User): string[] | undefined {
  const wakeReason = user.extra?.wake_reason
  if (!wakeReason || typeof wakeReason !== "object" || Array.isArray(wakeReason)) return undefined
  const record = wakeReason as Record<string, unknown>
  if (record.source !== "mission.process_recovery") return undefined
  const ids = Array.isArray(record.interruptedAssistantMessageIDs)
    ? record.interruptedAssistantMessageIDs.filter((id): id is string => typeof id === "string" && id.length > 0)
    : []
  return ids
}

/**
 * Trace a governing user-role turn back through chained continuations, mid-turn
 * `next_step` steers, and `mission.process_recovery` wakes to determine whether
 * it belongs to an admitted continuous-goal turn and what original user turn
 * timestamp started it.
 */
function resolveUserTurnLineageInTransaction(
  db: Database.TxOrDb,
  rootRow: PersistedMessageRow,
  goalID: string,
  previousMessageID?: string,
): { isGoalTurn: boolean; rootUserTimeCreated: number } {
  const visited = new Set<string>()
  const queue: PersistedMessageRow[] = [rootRow]
  let earliestNonRecoveryTimeCreated: number | undefined
  let steps = 0
  const MAX_STEPS = 32

  const enqueueUserByID = (sessionID: string, userMessageID: string) => {
    if (!userMessageID || visited.has(userMessageID)) return
    const row = readMessageRowInTransaction(db, sessionID, userMessageID)
    if (row && row.data.role === "user") queue.push(row)
  }

  const enqueueAssistantInputs = (sessionID: string, assistantRow: PersistedMessageRow) => {
    const parsedAssistant = Message.Assistant.safeParse({
      ...assistantRow.data,
      id: assistantRow.id,
      sessionID,
    })
    if (!parsedAssistant.success) return
    for (const inputID of Message.acceptedInputMessageIDs(parsedAssistant.data)) {
      enqueueUserByID(sessionID, inputID)
    }
  }

  while (queue.length > 0 && steps < MAX_STEPS) {
    const current = queue.shift()!
    if (visited.has(current.id)) continue
    visited.add(current.id)
    steps += 1
    const parsed = Message.User.safeParse({ ...current.data, id: current.id, sessionID: current.sessionID })
    if (!parsed.success || parsed.data.copySources) continue
    const user = parsed.data
    if (controllerInputReason(user)?.goalID === goalID) {
      return { isGoalTurn: true, rootUserTimeCreated: current.timeCreated }
    }
    if (previousMessageID && user.id === previousMessageID) {
      return { isGoalTurn: true, rootUserTimeCreated: current.timeCreated }
    }

    const recoveryAssistantIDs = isMissionProcessRecoveryWake(user)
    if (recoveryAssistantIDs !== undefined) {
      if (recoveryAssistantIDs.length > 0) {
        const assistantRows = db
          .select({
            id: MessageTable.id,
            sessionID: MessageTable.session_id,
            timeCreated: MessageTable.time_created,
            data: MessageTable.data,
          })
          .from(MessageTable)
          .where(and(eq(MessageTable.session_id, current.sessionID), inArray(MessageTable.id, recoveryAssistantIDs)))
          .all()
        for (const assistantRow of assistantRows) {
          enqueueAssistantInputs(current.sessionID, assistantRow)
        }
      }
    } else {
      earliestNonRecoveryTimeCreated =
        earliestNonRecoveryTimeCreated === undefined
          ? current.timeCreated
          : Math.min(earliestNonRecoveryTimeCreated, current.timeCreated)
    }

    try {
      const chain = continuationInputs(user)
      for (const refID of chain ?? []) {
        if (refID !== current.id) enqueueUserByID(current.sessionID, refID)
      }
    } catch {
      // Malformed continuation metadata stops traversal cleanly without throwing during usage capture.
    }

    if (user.deliveryLane === "next_step") {
      const priorAssistant = db
        .select({
          id: MessageTable.id,
          sessionID: MessageTable.session_id,
          timeCreated: MessageTable.time_created,
          data: MessageTable.data,
        })
        .from(MessageTable)
        .where(
          and(
            eq(MessageTable.session_id, current.sessionID),
            sql`(${MessageTable.time_created}, ${MessageTable.id}) < (${current.timeCreated}, ${current.id})`,
            sql`json_extract(${MessageTable.data}, '$.role') = 'assistant'`,
            sql`coalesce(json_extract(${MessageTable.data}, '$.summary'), 0) <> 1`,
          ),
        )
        .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
        .limit(1)
        .get()
      if (priorAssistant) enqueueAssistantInputs(current.sessionID, priorAssistant)
    }
  }

  return {
    isGoalTurn: false,
    rootUserTimeCreated: earliestNonRecoveryTimeCreated ?? rootRow.timeCreated,
  }
}

function shouldAttributeUsageToInactiveGoal(sessionID: string, goal: ContinuousGoalView): boolean {
  return Database.readSnapshot((db) => {
    const ownerSessionID = goal.sessionID
    const governingSessionIDs = governingGoalInputSessionIDsInTransaction(db, goal)
    const latestUserRow = db
      .select({
        id: MessageTable.id,
        sessionID: MessageTable.session_id,
        timeCreated: MessageTable.time_created,
        data: MessageTable.data,
      })
      .from(MessageTable)
      .where(
        and(
          inArray(MessageTable.session_id, governingSessionIDs),
          sql`json_extract(${MessageTable.data}, '$.role') = 'user'`,
          sql`json_type(${MessageTable.data}, '$.copySources') IS NULL`,
        ),
      )
      .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
      .limit(1)
      .get()
    const e = ProtocolEventTable
    if (!latestUserRow) {
      if (goal.status !== "budget_limited") return false
      const latestUsage = db
        .select({ emittedAt: e.emitted_at })
        .from(e)
        .where(
          and(
            eq(e.aggregate_type, "stream"),
            eq(e.aggregate_id, goal.id),
            eq(e.type, "continuous_goal.usage"),
          ),
        )
        .orderBy(desc(e.seq))
        .limit(1)
        .get()
      return latestUsage !== undefined
    }

    const latestContinuation = db
      .select({ id: e.id })
      .from(e)
      .where(
        and(
          eq(e.aggregate_type, goal.owner.kind === "task" ? "task" : "session"),
          eq(e.aggregate_id, goal.owner.id),
          eq(e.type, GOAL_CONTINUATION),
          eq(sql`json_extract(${e.payload}, '$.goal_id')`, goal.id),
        ),
      )
      .orderBy(desc(e.seq))
      .limit(1)
      .get()
    const previousMessageID = latestContinuation
      ? goalContinuationIdentity({ id: latestContinuation.id }).messageID
      : undefined
    const userLineage = resolveUserTurnLineageInTransaction(db, latestUserRow, goal.id, previousMessageID)
    if (userLineage.isGoalTurn) return true

    if (goal.status === "budget_limited") {
      const latestUsage = db
        .select({ emittedAt: e.emitted_at })
        .from(e)
        .where(
          and(
            eq(e.aggregate_type, "stream"),
            eq(e.aggregate_id, goal.id),
            eq(e.type, "continuous_goal.usage"),
          ),
        )
        .orderBy(desc(e.seq))
        .limit(1)
        .get()
      return latestUsage !== undefined && userLineage.rootUserTimeCreated <= latestUsage.emittedAt
    }

    const boundaryCondition =
      goal.owner.kind === "chat"
        ? sql`${e.aggregate_type} = 'session' AND ${e.aggregate_id} = ${ownerSessionID}
            AND ${e.type} = 'agent.execution.lifecycle'
            AND json_extract(${e.payload}, '$.status.type') = 'terminal'
            AND json_extract(${e.payload}, '$.status.reason') = 'aborted'`
        : goal.owner.kind === "task"
          ? sql`${e.aggregate_type} = 'task' AND ${e.aggregate_id} = ${goal.owner.id}
              AND ${e.type} IN ('task.stop.requested', 'task.stop.settled')`
          : sql`${e.aggregate_type} = 'session' AND ${e.aggregate_id} = ${ownerSessionID}
              AND ${e.type} IN ('mission.execution.closing', 'mission.execution.closed')`
    const latestBoundary = db
      .select({ emittedAt: e.emitted_at })
      .from(e)
      .where(and(boundaryCondition, sql`${e.emitted_at} >= ${goal.createdAt}`))
      .orderBy(desc(e.seq))
      .limit(1)
      .get()
    const effectiveStoppedAt = Math.max(goal.updatedAt, latestBoundary?.emittedAt ?? 0)
    // Only turns already created strictly before the pause/block boundary finish billing;
    // newly submitted manual user turns after pause/block never drain the goal's tokenBudget.
    if (userLineage.rootUserTimeCreated >= effectiveStoppedAt) return false
    if (!governingSessionIDs.includes(sessionID)) {
      const childSession = db
        .select({ created: SessionTable.time_created })
        .from(SessionTable)
        .where(eq(SessionTable.id, sessionID))
        .get()
      if (childSession && childSession.created >= effectiveStoppedAt) return false
    }
    return true
  })
}

/** Capture before streaming. The callback links the exact usage row inside its insertion transaction. */
export function captureContinuousGoalUsage(sessionID: string, agentID?: string): ((usageID: string) => void) | undefined {
  if (agentID === "memory") return undefined
  const inherited = inheritedContinuousGoal(sessionID)
  const goalID =
    inherited && (inherited.status === "active" || shouldAttributeUsageToInactiveGoal(sessionID, inherited))
      ? inherited.id
      : completedTurnContinuousGoalID(sessionID)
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

/**
 * Resolve the exact persisted user-role input message that owns recovery for
 * an admitted continuous-goal turn: either the original controller input or an
 * authored continuation (Stop/Habit Guard hook, structured-output enforcement,
 * or mid-turn `next_step` steer) chained directly onto that admitted turn.
 */
export function resolveGoalTurnRecoveryMessageID(
  db: Database.TxOrDb,
  owner: GoalOwner,
  previous: GoalContinuation,
  latestInput: { id: string; timeCreated: number } | undefined,
): string | undefined {
  if (!latestInput) return undefined
  const { messageID } = goalContinuationIdentity(previous)
  if (latestInput.id === messageID) return messageID
  if (owner.kind === "task") return undefined
  const readUserRow = (id: string) =>
    db
      .select({ id: MessageTable.id, timeCreated: MessageTable.time_created, data: MessageTable.data })
      .from(MessageTable)
      .where(and(eq(MessageTable.id, id), eq(MessageTable.session_id, owner.sessionID)))
      .get()
  const row = readUserRow(latestInput.id)
  if (!row || row.data.role !== "user") return undefined
  const parsedLatest = Message.User.safeParse({ ...row.data, id: row.id, sessionID: owner.sessionID })
  if (!parsedLatest.success || parsedLatest.data.copySources) return undefined
  let rootCandidateRow = row
  let rootCandidate = parsedLatest.data
  try {
    const chain = continuationInputs(parsedLatest.data)
    if (chain?.includes(messageID)) return latestInput.id
    const firstID = chain?.[0]
    if (firstID && firstID !== latestInput.id) {
      const firstRow = readUserRow(firstID)
      if (firstRow && firstRow.data.role === "user") {
        const parsedFirst = Message.User.safeParse({ ...firstRow.data, id: firstRow.id, sessionID: owner.sessionID })
        if (parsedFirst.success && !parsedFirst.data.copySources) {
          rootCandidateRow = firstRow
          rootCandidate = parsedFirst.data
        }
      }
    }
  } catch {
    return undefined
  }
  if (rootCandidate.deliveryLane === "next_step") {
    const priorAssistant = db
      .select({ id: MessageTable.id, data: MessageTable.data })
      .from(MessageTable)
      .where(
        and(
          eq(MessageTable.session_id, owner.sessionID),
          sql`(${MessageTable.time_created}, ${MessageTable.id}) < (${rootCandidateRow.timeCreated}, ${rootCandidateRow.id})`,
          sql`json_extract(${MessageTable.data}, '$.role') = 'assistant'`,
          sql`coalesce(json_extract(${MessageTable.data}, '$.summary'), 0) <> 1`,
        ),
      )
      .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
      .limit(1)
      .get()
    if (priorAssistant) {
      const parsedAssistant = Message.Assistant.safeParse({
        ...priorAssistant.data,
        id: priorAssistant.id,
        sessionID: owner.sessionID,
      })
      if (parsedAssistant.success && Message.acceptsInputMessage(parsedAssistant.data, messageID)) {
        return latestInput.id
      }
    }
  }
  return undefined
}

/** Bind a controller turn to its own receipt, even after a successor goal is created. */
export function controllerInputGoal(input: Message.Info) {
  if (input.copySources) return
  const reason = controllerInputReason(input)
  if (!reason) return
  return Database.readSnapshot(db => {
    const owner = goalOwnerForAgent(input.sessionID)
    const prior = project(db, owner, reason.goalID)
    if (prior?.previous && matchesGoalInput(reason, prior.previous))
      return { goal: prior.goal, revision: prior.previous.revision }
  })
}

/** Only an exact controller input can be retired by an explicit completion in its original Session. */
export function completedControllerFrontier(input: Message.Info): string | undefined {
  const goal = controllerInputGoal(input)?.goal
  return goal?.status === "complete" ? goal.revision : undefined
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
