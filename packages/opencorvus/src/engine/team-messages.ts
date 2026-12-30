import { dispatchMembers, currentWorkerDispatch, type DynamicDispatchMemberInfo } from "./dispatch-members"
import { isDeepStrictEqual } from "node:util"
import { type EvidenceLocator } from "@opencorvus-ai/plugin/artifact-catalog"
import { Database, and, asc, desc, eq, gt, lt, lte, sql } from "@/storage/db"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { ProtocolStore } from "@/protocol/store"
import { EngineArtifactTable } from "./engine.sql"
import { dispatchLineageRow } from "./dispatch-lineage-facts"
import { parseDispatchSettlementPayload } from "./dispatch-settlement"
import { dispatchCoveredByStop } from "./task-stop-fence"
import { Event } from "./model"
import { EngineProtocol } from "./protocol"
import {
  TEAM_BOARD_EVENT_TYPE, TEAM_MESSAGE_EVENT_TYPE, TeamBoardItemStatus, TeamMessageKind, TeamMessagePayload,
  TeamMessageRecipientType, projectTeamMessagePayload, type TeamMemberStatus, type TeamMessageItem,
  type TeamRosterMember,
} from "./team-collaboration-event"

export class TeamBoardItemNotFoundError extends Error {
  override readonly name = "TeamBoardItemNotFoundError"
  readonly code = "TEAM_BOARD_ITEM_NOT_FOUND"
  constructor(readonly taskID: string, readonly itemID: string) {
    super(`Team board item ${itemID} does not exist in Task ${taskID}`)
  }
}

export class TeamBoardDependencyError extends Error {
  override readonly name = "TeamBoardDependencyError"
  readonly code = "TEAM_BOARD_DEPENDENCY_ERROR"
  constructor(message: string, readonly unmetItemIDs: readonly string[] = []) {
    super(message)
  }
}

export class TeamBoardClaimConflictError extends Error {
  override readonly name = "TeamBoardClaimConflictError"
  readonly code = "TEAM_BOARD_CLAIM_CONFLICT"
  constructor(
    readonly itemID: string,
    readonly currentOwnerMemberName: string,
    readonly currentOwnerSessionID?: string,
  ) {
    super(
      currentOwnerSessionID
        ? `Team board item ${itemID} is already owned by ${currentOwnerMemberName} (${currentOwnerSessionID})`
        : `Team board item ${itemID} is assigned to ${currentOwnerMemberName} and cannot be claimed by another member`,
    )
  }
}

export class TeamBoardOwnershipError extends Error {
  override readonly name = "TeamBoardOwnershipError"
  readonly code = "TEAM_BOARD_OWNERSHIP_ERROR"
  constructor(readonly itemID: string, message: string) {
    super(message)
  }
}

export class TeamBoardInvalidTransitionError extends Error {
  override readonly name = "TeamBoardInvalidTransitionError"
  readonly code = "TEAM_BOARD_INVALID_TRANSITION"
  constructor(readonly itemID: string, readonly status: TeamBoardItemStatus) {
    super(`Team board item ${itemID} is already ${status} and cannot be claimed`)
  }
}

export class TeamMessageCursorError extends Error {
  override readonly name = "TeamMessageCursorError"
  constructor(readonly taskID: string, readonly afterID: string) {
    super(`Team message cursor ${afterID} is unresolved for Task ${taskID}`)
  }
}

export class TeamMessageTargetError extends Error {
  override readonly name = "TeamMessageTargetError"
  readonly code = "TEAM_MESSAGE_TARGET_ERROR"
  constructor(message: string) {
    super(message)
  }
}


function settlementMemberStatus(
  outcome: ReturnType<typeof parseDispatchSettlementPayload>["outcome"] | undefined,
): { status: TeamMemberStatus; finalMessageID?: string } {
  if (!outcome) return { status: "running" }
  switch (outcome.kind) {
    case "terminal_success":
      return { status: "completed", finalMessageID: outcome.final_message_id }
    case "domain_blocked":
    case "coordination":
      return {
        status: "blocked",
        finalMessageID: "final_message_id" in outcome ? outcome.final_message_id : undefined,
      }
    case "domain_incomplete":
    case "partial":
      return { status: "partial", finalMessageID: outcome.final_message_id }
    case "cancelled":
      return { status: "cancelled", finalMessageID: outcome.final_message_id }
    case "infrastructure_failure":
      return { status: "failed", finalMessageID: outcome.final_message_id }
  }
}

function resolveTaskDispatchMembersInTx(db: Database.TxOrDb, taskID: string) {
  const lineageRows = db
    .select()
    .from(EngineArtifactTable)
    .where(and(eq(EngineArtifactTable.task_id, taskID), eq(EngineArtifactTable.kind, "dispatch_lineage")))
    .orderBy(asc(EngineArtifactTable.time_created), asc(EngineArtifactTable.id))
    .all()
    .map(dispatchLineageRow)

  const settlementRows = db
    .select()
    .from(EngineArtifactTable)
    .where(and(eq(EngineArtifactTable.task_id, taskID), eq(EngineArtifactTable.kind, "dispatch_settlement")))
    .orderBy(asc(EngineArtifactTable.time_created), asc(EngineArtifactTable.id))
    .all()
  const settlementByDispatchID = new Map<
    string,
    { outcome: ReturnType<typeof parseDispatchSettlementPayload>["outcome"]; timeCreated: number }
  >()
  for (const row of settlementRows) {
    const payload = parseDispatchSettlementPayload(row.payload, row.id)
    settlementByDispatchID.set(payload.dispatch_id, { outcome: payload.outcome, timeCreated: row.time_created })
  }

  const byDispatchID = dispatchMembers(db, lineageRows)
  const bySessionID = new Map<string, DynamicDispatchMemberInfo>()
  const rosterBySessionID = new Map<string, TeamRosterMember>()

  for (const row of lineageRows) {
    const payload = row.payload
    const info = byDispatchID.get(row.dispatchID)
    if (!info) continue
    const turn = currentWorkerDispatch(db, info.sessionID)
    if (turn && (turn.taskID !== taskID || turn.dispatchID !== row.dispatchID)) continue
    bySessionID.set(payload.child_session_id, info)

    const settlement = settlementByDispatchID.get(row.dispatchID)
    let status: TeamMemberStatus
    let finalMessageID: string | undefined
    let updatedAt = settlement?.timeCreated ?? row.timeCreated
    if (settlement) {
      const projected = settlementMemberStatus(settlement.outcome)
      status = projected.status
      finalMessageID = projected.finalMessageID
    } else {
      const covered = db.get<{ stopped: number; stopTime: number | null }>(sql`
        SELECT
          ${dispatchCoveredByStop(sql`${taskID}`, sql`${payload.orchestrator_message_id}`)} AS stopped,
          (
            SELECT MIN(stopped.time_created)
            FROM message creator
            JOIN engine_control_activation_lease activation
              ON activation.id = json_extract(creator.data, '$.activationID')
             AND activation.target = 'task_root_ingress'
            JOIN engine_task_root_ingress ingress
              ON ingress.id = activation.target_id
             AND ingress.task_id = ${taskID}
            JOIN protocol_event stopped
              ON stopped.aggregate_type = 'task'
             AND stopped.aggregate_id = ${taskID}
             AND stopped.type = 'task.stop.settled'
            WHERE creator.id = ${payload.orchestrator_message_id}
              AND (ingress.execution_epoch, ingress.sequence) <= (
                json_extract(stopped.payload, '$.stopped_through_epoch'),
                json_extract(stopped.payload, '$.stopped_through_sequence')
              )
          ) AS stopTime
      `)
      if (covered?.stopped === 1) {
        status = "cancelled"
        if (typeof covered.stopTime === "number") updatedAt = covered.stopTime
      } else {
        status = "running"
      }
    }
    rosterBySessionID.set(payload.child_session_id, {
      memberName: info.memberName,
      targetAgentID: info.targetAgentID,
      sessionID: info.sessionID,
      dispatchID: info.dispatchID,
      dispatchArtifactID: info.dispatchArtifactID,
      responsibility: info.responsibility,
      boundary: info.boundary,
      expectedResult: info.expectedResult,
      dependsOn: info.dependsOn,
      ownedPaths: info.ownedPaths,
      ...(info.model ? { model: info.model } : {}),
      ...(info.maxSteps ? { maxSteps: info.maxSteps } : {}),
      joinMode: info.joinMode,
      status,
      ...(finalMessageID ? { finalMessageID } : {}),
      updatedAt,
    })
  }

  return {
    byDispatchID,
    bySessionID,
    roster: [...rosterBySessionID.values()],
  }
}

export function resolveTaskDispatchMembers(taskID: string, db?: Database.TxOrDb) {
  if (db) return resolveTaskDispatchMembersInTx(db, taskID)
  return Database.use((tx) => resolveTaskDispatchMembersInTx(tx, taskID))
}

export function resolveTaskTeamRoster(taskID: string, db?: Database.TxOrDb): TeamRosterMember[] {
  return resolveTaskDispatchMembers(taskID, db).roster
}

export function resolveSessionTeamActor(input: {
  taskID: string
  sessionID: string
  agentID: string
  db?: Database.TxOrDb
}): { memberName: string; agentID: string; isOrchestrator: boolean } {
  if (input.agentID === "orchestrator") {
    return { memberName: "orchestrator", agentID: "orchestrator", isOrchestrator: true }
  }
  const resolved = resolveTaskDispatchMembers(input.taskID, input.db)
  const fromLineage = resolved.bySessionID.get(input.sessionID)
  if (fromLineage) {
    return { memberName: fromLineage.memberName, agentID: input.agentID, isOrchestrator: false }
  }
  // Collection identities belong to the accepted charter. Ordinary workers
  // participate under their own agent identity.
  return { memberName: input.agentID, agentID: input.agentID, isOrchestrator: false }
}

const teamPageSize = 128

function teamEvents(taskID: string, type: string) {
  return and(eq(ProtocolEventTable.aggregate_type, "task"), eq(ProtocolEventTable.aggregate_id, taskID),
    eq(ProtocolEventTable.type, type))
}

export function* boardRows(db: Database.TxOrDb, taskID: string, through?: number) {
  const table = ProtocolEventTable
  let cursor: number | undefined
  for (;;) {
    const rows = db.select().from(table).where(and(
      teamEvents(taskID, TEAM_BOARD_EVENT_TYPE),
      cursor === undefined ? undefined : gt(table.seq, cursor),
      through === undefined ? undefined : lte(table.seq, through),
    )).orderBy(asc(table.seq)).limit(teamPageSize).all()
    yield* rows
    if (rows.length < teamPageSize) return
    cursor = rows.at(-1)!.seq
  }
}

function toTeamMessageItem(row: typeof ProtocolEventTable.$inferSelect): TeamMessageItem {
  const payload = projectTeamMessagePayload(row)
  return {
    id: row.id,
    taskID: payload.taskID,
    sessionID: payload.sessionID,
    senderAgentID: payload.senderAgentID,
    senderMemberName: payload.senderMemberName,
    recipientType: payload.recipientType,
    ...(payload.recipientMemberName ? { recipientMemberName: payload.recipientMemberName } : {}),
    ...(payload.recipientSessionID ? { recipientSessionID: payload.recipientSessionID } : {}),
    kind: payload.kind,
    subject: payload.subject,
    body: payload.body,
    ...(payload.replyToMessageID ? { replyToMessageID: payload.replyToMessageID } : {}),
    evidenceLocators: payload.evidenceLocators,
    createdAt: row.emitted_at,
  }
}

export function listTaskTeamMessages(
  taskID: string,
  options?: {
    scope?: "mine" | "all"
    viewerSessionID?: string
    viewerMemberName?: string
    viewerIsOrchestrator?: boolean
    afterID?: string
    kind?: TeamMessageKind
    limit?: number
    db?: Database.TxOrDb
  },
): TeamMessageItem[] {
  const read = (db: Database.TxOrDb) => {
    const table = ProtocolEventTable
    const scope = teamEvents(taskID, TEAM_MESSAGE_EVENT_TYPE)
    let cursor: number | undefined
    if (options?.afterID !== undefined) {
      cursor = db.select({ seq: table.seq }).from(table).where(and(scope, eq(table.id, options.afterID))).get()?.seq
      if (cursor === undefined) throw new TeamMessageCursorError(taskID, options.afterID)
    }
    const reverse = cursor === undefined
    const limit = options?.limit && options.limit > 0 ? options.limit : Infinity
    const mine = options?.scope === "mine"
    const visible = mine ? sql`case json_extract(${table.payload}, '$.recipientType')
      when 'all' then 1
      when 'orchestrator' then ${options.viewerIsOrchestrator ? 1 : 0}
      when 'member' then case when json_extract(${table.payload}, '$.recipientSessionID') is not null
        then json_extract(${table.payload}, '$.recipientSessionID') = ${options.viewerSessionID ?? null}
        else json_extract(${table.payload}, '$.recipientMemberName') = ${options.viewerMemberName ?? null} end
      else 0 end` : undefined
    const items: TeamMessageItem[] = []
    while (items.length < limit) {
      const size = Math.min(teamPageSize, limit - items.length)
      const rows = db.select().from(table).where(and(scope, visible,
        mine && options.viewerSessionID ? sql`${table.session_id} <> ${options.viewerSessionID}` : undefined,
        options?.kind ? sql`json_extract(${table.payload}, '$.kind') = ${options.kind}` : undefined,
        cursor === undefined ? undefined : (reverse ? lt : gt)(table.seq, cursor),
      )).orderBy(reverse ? desc(table.seq) : asc(table.seq)).limit(size).all()
      items.push(...rows.map(toTeamMessageItem))
      if (rows.length < size) break
      cursor = rows.at(-1)!.seq
    }
    return reverse ? items.reverse() : items
  }
  return options?.db ? read(options.db) : Database.readSnapshot(read)
}

export function recordTeamMessage(input: {
  taskID: string
  sessionID: string
  senderAgentID: string
  senderMemberName?: string
  recipientType: TeamMessageRecipientType
  recipientMemberName?: string
  recipientSessionID?: string
  kind: TeamMessageKind
  subject: string
  body: string
  replyToMessageID?: string
  evidenceLocators?: EvidenceLocator[]
  correlationID: string
}): { id: string; createdNow: boolean; item: TeamMessageItem } {
  let result: { id: string; createdNow: boolean; item: TeamMessageItem } | undefined
  Database.immediateTransaction((db) => {
    const existing = ProtocolStore.findTaskScopedEventRowInTransaction(db, {
      taskID: input.taskID,
      type: TEAM_MESSAGE_EVENT_TYPE,
      sessionID: input.sessionID,
      correlationID: input.correlationID,
    })
    // Implicit identities belong to the original dispatch. A later roster
    // cannot change the meaning of an already committed invocation.
    const receipt = existing && projectTeamMessagePayload(existing)
    const senderMemberName = input.senderMemberName?.trim() ?? receipt?.senderMemberName ??
      resolveSessionTeamActor({
        taskID: input.taskID,
        sessionID: input.sessionID,
        agentID: input.senderAgentID,
        db,
      }).memberName
    let resolvedRecipientMemberName = input.recipientMemberName?.trim() ?? receipt?.recipientMemberName
    let resolvedRecipientSessionID = input.recipientSessionID?.trim() ?? receipt?.recipientSessionID

    if (!receipt && input.recipientType === "member") {
      const roster = resolveTaskTeamRoster(input.taskID, db)
      if (resolvedRecipientSessionID) {
        const match = roster.find((member) => member.sessionID === resolvedRecipientSessionID)
        if (!match) {
          throw new TeamMessageTargetError(
            `Recipient session ${resolvedRecipientSessionID} is not a dispatched member of Task ${input.taskID}`,
          )
        }
        if (resolvedRecipientMemberName && resolvedRecipientMemberName !== match.memberName) {
          throw new TeamMessageTargetError(`Recipient Session ${match.sessionID} belongs to ${match.memberName}`)
        }
        resolvedRecipientMemberName = match.memberName
      } else if (resolvedRecipientMemberName) {
        const matches = roster.filter((member) => member.memberName === resolvedRecipientMemberName)
        if (matches.length !== 1) {
          throw new TeamMessageTargetError(`Expected one dispatched Session for member ${resolvedRecipientMemberName}, found ${matches.length}`)
        }
        resolvedRecipientSessionID = matches[0]!.sessionID
      } else {
        throw new TeamMessageTargetError("Member-addressed message requires recipientMemberName or recipientSessionID")
      }
    }

    if (!receipt && input.replyToMessageID) {
      const parent = db
        .select({ id: ProtocolEventTable.id })
        .from(ProtocolEventTable)
        .where(
          and(
            eq(ProtocolEventTable.id, input.replyToMessageID),
            eq(ProtocolEventTable.aggregate_type, "task"),
            eq(ProtocolEventTable.aggregate_id, input.taskID),
            eq(ProtocolEventTable.type, TEAM_MESSAGE_EVENT_TYPE),
          ),
        )
        .get()
      if (!parent) {
        throw new TeamMessageTargetError(
          `reply_to message ${input.replyToMessageID} was not found in Task ${input.taskID}`,
        )
      }
    }

    const candidate = TeamMessagePayload.safeParse({
      taskID: input.taskID,
      sessionID: input.sessionID,
      senderAgentID: input.senderAgentID,
      senderMemberName,
      recipientType: input.recipientType,
      ...(resolvedRecipientMemberName !== undefined ? { recipientMemberName: resolvedRecipientMemberName } : {}),
      ...(resolvedRecipientSessionID !== undefined ? { recipientSessionID: resolvedRecipientSessionID } : {}),
      kind: input.kind,
      subject: input.subject.trim(),
      body: input.body.trim(),
      ...(input.replyToMessageID ? { replyToMessageID: input.replyToMessageID } : {}),
      evidenceLocators: input.evidenceLocators ?? [],
      summary: `[${input.kind}] ${senderMemberName} -> ${
        input.recipientType === "member" ? (resolvedRecipientMemberName ?? resolvedRecipientSessionID) : input.recipientType
      }: ${input.subject.trim()}`,
    })

    if (existing) {
      if (!candidate.success || !isDeepStrictEqual(receipt, candidate.data)) {
        throw new Error(`Team message invocation ${input.correlationID} replay payload drift`)
      }
      result = { id: existing.id, createdNow: false, item: toTeamMessageItem(existing) }
      return
    }
    if (!candidate.success) throw candidate.error
    const parsed = candidate.data

    const event = EngineProtocol.emitInTransaction(Event.TeamMessage, parsed, {
      source: parsed.senderMemberName,
      target:
        parsed.recipientType === "all"
          ? "team:all"
          : parsed.recipientType === "orchestrator"
            ? "orchestrator"
            : (parsed.recipientMemberName ?? parsed.recipientSessionID ?? "member"),
      correlationID: input.correlationID,
      ...(parsed.replyToMessageID ? { causationID: parsed.replyToMessageID } : {}),
    })
    result = {
      id: event.id,
      createdNow: true,
      item: {
        id: event.id,
        taskID: parsed.taskID,
        sessionID: parsed.sessionID,
        senderAgentID: parsed.senderAgentID,
        senderMemberName: parsed.senderMemberName,
        recipientType: parsed.recipientType,
        ...(parsed.recipientMemberName ? { recipientMemberName: parsed.recipientMemberName } : {}),
        ...(parsed.recipientSessionID ? { recipientSessionID: parsed.recipientSessionID } : {}),
        kind: parsed.kind,
        subject: parsed.subject,
        body: parsed.body,
        ...(parsed.replyToMessageID ? { replyToMessageID: parsed.replyToMessageID } : {}),
        evidenceLocators: parsed.evidenceLocators,
        createdAt: event.time.emitted,
      },
    }
  })
  if (!result) throw new Error("Team message transaction produced no event")
  return result
}
