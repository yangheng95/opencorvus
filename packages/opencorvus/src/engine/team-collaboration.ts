import { reduceBoardEvents, TeamBoardReplayConflictError } from "./team-board-reducer"
import { isDeepStrictEqual } from "node:util"
import { type EvidenceLocator } from "@opencorvus-ai/plugin/artifact-catalog"
import { Database, and, asc, desc, eq, gt, inArray, lt, lte, sql } from "@/storage/db"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { ProtocolStore } from "@/protocol/store"
import { ToolPartRequestTable } from "@/session/session.sql"
import { EngineArtifactTable } from "./engine.sql"
import {
  PersistedDispatchAgentsInputSchema,
  type DispatchJoinMode,
} from "./dispatch-collection-contract"
import { dispatchLineageRow } from "./dispatch-lineage-facts"
import { parseDispatchSettlementPayload } from "./dispatch-settlement"
import { Event } from "./model"
import { EngineProtocol } from "./protocol"
import {
  TEAM_BOARD_EVENT_TYPE,
  TEAM_MESSAGE_EVENT_TYPE,
  TeamBoardItemDefinition,
  TeamBoardItemPriority,
  TeamBoardItemStatus,
  TeamMessageKind,
  TeamMessagePayload,
  TeamMessageRecipientType,
  projectTeamBoardEventPayload,
  projectTeamMessagePayload,
  type TaskTeamSnapshot,
  type TeamBoardEventPayload,
  type TeamBoardItem,
  type TeamBoardSnapshot,
  type TeamMemberStatus,
  type TeamMessageItem,
  type TeamRosterMember,
} from "./team-collaboration-event"
import z from "zod"

export {
  TEAM_BOARD_EVENT_TYPE,
  TEAM_MESSAGE_EVENT_TYPE,
  TaskTeamSnapshotSchema,
  TeamBoardEventPayload,
  TeamBoardItemDefinition,
  TeamBoardItemNoteSchema,
  TeamBoardItemPriority,
  TeamBoardItemSchema,
  TeamBoardItemStatus,
  TeamBoardSnapshotSchema,
  TeamMemberStatusSchema,
  TeamMessageItemSchema,
  TeamMessageKind,
  TeamMessagePayload,
  TeamMessageRecipientType,
  TeamRosterMemberSchema,
  type TaskTeamSnapshot,
  type TeamBoardItem,
  type TeamBoardItemNote,
  type TeamBoardSnapshot,
  type TeamMemberStatus,
  type TeamMessageItem,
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

export interface DynamicDispatchMemberInfo {
  dispatchID: string
  dispatchArtifactID: string
  sessionID: string
  memberName: string
  targetAgentID: string
  responsibility: string
  boundary: string
  expectedResult: string
  dependsOn: string[]
  ownedPaths: string[]
  model?: string
  maxSteps?: number
  joinMode: DispatchJoinMode
  memberIndex: number
  memberCount: number
  timeCreated: number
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

  const collectionPartIDs = [
    ...new Set(
      lineageRows
        .filter((row) => row.payload.tool_name === "dispatch_agents")
        .map((row) => row.payload.tool_part_id),
    ),
  ]

  const parsedInputByPartID = new Map<string, z.output<typeof PersistedDispatchAgentsInputSchema>>()
  if (collectionPartIDs.length > 0) {
    const requestRows = db
      .select({ id: ToolPartRequestTable.id, data: ToolPartRequestTable.data })
      .from(ToolPartRequestTable)
      .where(inArray(ToolPartRequestTable.id, collectionPartIDs))
      .all()
    for (const row of requestRows) {
      const data = row.data as { input?: unknown } | null
      const parsed = PersistedDispatchAgentsInputSchema.safeParse(data?.input)
      if (parsed.success) parsedInputByPartID.set(row.id, parsed.data)
    }
  }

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

  const byDispatchID = new Map<string, DynamicDispatchMemberInfo>()
  const bySessionID = new Map<string, DynamicDispatchMemberInfo>()
  const rosterBySessionID = new Map<string, TeamRosterMember>()

  for (const row of lineageRows) {
    const payload = row.payload
    if (payload.tool_name !== "dispatch_agents" || payload.collection_member_index === undefined) continue
    const collectionInput = parsedInputByPartID.get(payload.tool_part_id)
    const teamMember = collectionInput?.team[payload.collection_member_index]
    if (!teamMember) continue
    const joinMode: DispatchJoinMode = collectionInput?.join_mode ?? "all"
    const info: DynamicDispatchMemberInfo = {
      dispatchID: row.dispatchID,
      dispatchArtifactID: row.artifactID,
      sessionID: payload.child_session_id,
      memberName: teamMember.name,
      targetAgentID: payload.target_agent_id,
      responsibility: teamMember.responsibility,
      boundary: teamMember.boundary,
      expectedResult: teamMember.expected_result,
      dependsOn: [...teamMember.depends_on],
      ownedPaths: [...(teamMember.owned_paths ?? [])],
      model: teamMember.model,
      maxSteps: teamMember.max_steps,
      joinMode,
      memberIndex: payload.collection_member_index,
      memberCount: payload.collection_member_count ?? collectionInput.team.length,
      timeCreated: row.timeCreated,
    }
    byDispatchID.set(row.dispatchID, info)
    bySessionID.set(payload.child_session_id, info)

    const settlement = settlementByDispatchID.get(row.dispatchID)
    const { status, finalMessageID } = settlementMemberStatus(settlement?.outcome)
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
      updatedAt: settlement?.timeCreated ?? row.timeCreated,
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

function* boardRows(db: Database.TxOrDb, taskID: string, through?: number) {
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
    const actor = resolveSessionTeamActor({
      taskID: input.taskID,
      sessionID: input.sessionID,
      agentID: input.senderAgentID,
      db,
    })
    const senderMemberName = input.senderMemberName?.trim() || actor.memberName
    let resolvedRecipientMemberName = input.recipientMemberName?.trim() || undefined
    let resolvedRecipientSessionID = input.recipientSessionID?.trim() || undefined

    if (input.recipientType === "member") {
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

    if (input.replyToMessageID) {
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

    const parsed = TeamMessagePayload.parse({
      taskID: input.taskID,
      sessionID: input.sessionID,
      senderAgentID: input.senderAgentID,
      senderMemberName,
      recipientType: input.recipientType,
      ...(resolvedRecipientMemberName ? { recipientMemberName: resolvedRecipientMemberName } : {}),
      ...(resolvedRecipientSessionID ? { recipientSessionID: resolvedRecipientSessionID } : {}),
      kind: input.kind,
      subject: input.subject.trim(),
      body: input.body.trim(),
      ...(input.replyToMessageID ? { replyToMessageID: input.replyToMessageID } : {}),
      evidenceLocators: input.evidenceLocators ?? [],
      summary: `[${input.kind}] ${senderMemberName} -> ${
        input.recipientType === "member" ? (resolvedRecipientMemberName ?? resolvedRecipientSessionID) : input.recipientType
      }: ${input.subject.trim()}`,
    })

    const existing = ProtocolStore.findTaskScopedEventRowInTransaction(db, {
      taskID: parsed.taskID,
      type: TEAM_MESSAGE_EVENT_TYPE,
      sessionID: parsed.sessionID,
      correlationID: input.correlationID,
    })
    if (existing) {
      const existingPayload = projectTeamMessagePayload(existing)
      if (!isDeepStrictEqual(existingPayload, parsed)) {
        throw new Error(`Team message invocation ${input.correlationID} replay payload drift`)
      }
      result = { id: existing.id, createdNow: false, item: toTeamMessageItem(existing) }
      return
    }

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


export function reduceTaskTeamBoard(taskID: string, db?: Database.TxOrDb): TeamBoardSnapshot {
  const read = (tx: Database.TxOrDb) => reduceBoardEvents(boardRows(tx, taskID))
  return db ? read(db) : Database.readSnapshot(read)
}

function assertAcyclicDependencies(dependencyGraph: ReadonlyMap<string, readonly string[]>) {
  const state = new Map<string, "visiting" | "visited">()
  const visit = (node: string, stack: string[]) => {
    const current = state.get(node)
    if (current === "visited") return
    if (current === "visiting") {
      const cycleStart = stack.indexOf(node)
      const cycle = [...stack.slice(Math.max(0, cycleStart)), node].join(" -> ")
      throw new TeamBoardDependencyError(`Cyclic team board dependency detected: ${cycle}`)
    }
    state.set(node, "visiting")
    for (const dep of dependencyGraph.get(node) ?? []) {
      visit(dep, [...stack, node])
    }
    state.set(node, "visited")
  }
  for (const node of dependencyGraph.keys()) visit(node, [])
}

export interface CreateTeamBoardItemInput {
  tempID?: string
  title: string
  description?: string
  priority?: TeamBoardItemPriority
  dependsOn?: string[]
  ownedPaths?: string[]
  assigneeMemberName?: string
}

function boardInvocation(db: Database.TxOrDb, input: {
  taskID: string
  sessionID: string
  actorAgentID: string
  actorMemberName?: string
  correlationID: string
}) {
  const existing = ProtocolStore.findTaskScopedEventRowInTransaction(db, {
    taskID: input.taskID, type: TEAM_BOARD_EVENT_TYPE, sessionID: input.sessionID, correlationID: input.correlationID,
  })
  const actor = resolveSessionTeamActor({ ...input, agentID: input.actorAgentID, db })
  const actorMemberName = input.actorMemberName?.trim() || actor.memberName
  const prior = existing && projectTeamBoardEventPayload(existing)
  function verify(payload: TeamBoardEventPayload) {
    if (prior && !isDeepStrictEqual(prior, payload)) throw new TeamBoardReplayConflictError(input.correlationID)
  }
  return { existing, prior, actor, actorMemberName, verify }
}

export function createTeamBoardItems(input: {
  taskID: string
  sessionID: string
  actorAgentID: string
  actorMemberName?: string
  items: readonly CreateTeamBoardItemInput[]
  correlationID: string
}): { eventID: string; createdNow: boolean; createdItemIDs: string[]; board: TeamBoardSnapshot } {
  let result: { eventID: string; createdNow: boolean; createdItemIDs: string[]; board: TeamBoardSnapshot } | undefined
  Database.immediateTransaction((db) => {
    const { existing, prior, actorMemberName, verify } = boardInvocation(db, input)
    if (prior && (prior.op !== "create_items" || prior.items.length !== input.items.length)) {
      throw new TeamBoardReplayConflictError(input.correlationID)
    }
    if (!input.items.length) throw new Error("createTeamBoardItems requires at least one item")
    const currentBoard = reduceBoardEvents(boardRows(db, input.taskID, existing && existing.seq - 1))
    const existingIDs = new Set(currentBoard.items.map((item) => item.itemID))
    let nextNumber = currentBoard.items.length + 1
    const tempToAssigned = new Map<string, string>()

    const assignedIDs = input.items.map((item) => {
      while (existingIDs.has(`item-${nextNumber}`)) nextNumber += 1
      const itemID = "item-" + nextNumber
      nextNumber += 1
      existingIDs.add(itemID)
      if (item.tempID?.trim()) {
        const key = item.tempID.trim()
        if (tempToAssigned.has(key)) {
          if (prior) throw new TeamBoardReplayConflictError(input.correlationID)
          throw new TeamBoardDependencyError(`Duplicate temp_id ${JSON.stringify(key)} in create_item batch`)
        }
        tempToAssigned.set(key, itemID)
      }
      return itemID
    })

    const definitions: TeamBoardItemDefinition[] = input.items.map((item, idx) => {
      const itemID = assignedIDs[idx]!
      const resolvedDeps = [...new Set((item.dependsOn ?? []).map((dep) => tempToAssigned.get(dep.trim()) ?? dep.trim()))]
      for (const dep of prior ? [] : resolvedDeps) {
        if (dep === itemID) {
          throw new TeamBoardDependencyError(`Team board item ${itemID} cannot depend on itself`)
        }
        if (!existingIDs.has(dep)) {
          throw new TeamBoardDependencyError(
            `Team board item ${itemID} references unknown dependency ${JSON.stringify(dep)}`,
            [dep],
          )
        }
      }
      const definition = TeamBoardItemDefinition.safeParse({
        itemID,
        title: item.title.trim(),
        ...(item.description?.trim() ? { description: item.description.trim() } : {}),
        priority: item.priority ?? "normal",
        dependsOn: resolvedDeps,
        ownedPaths: [...new Set((item.ownedPaths ?? []).map((p) => p.trim()).filter(Boolean))],
        ...(item.assigneeMemberName?.trim() ? { assigneeMemberName: item.assigneeMemberName.trim() } : {}),
      })
      if (definition.success) return definition.data
      if (prior) throw new TeamBoardReplayConflictError(input.correlationID)
      throw definition.error
    })

    const payload: TeamBoardEventPayload = {
      op: "create_items",
      taskID: input.taskID,
      sessionID: input.sessionID,
      actorAgentID: input.actorAgentID,
      actorMemberName,
      items: definitions,
      summary: `${actorMemberName} created ${definitions.length} board item(s): ${definitions.map((item) => item.itemID).join(", ")}`,
    }
    verify(payload)
    if (existing) {
      result = { eventID: existing.id, createdNow: false, createdItemIDs: assignedIDs,
        board: reduceBoardEvents(boardRows(db, input.taskID, existing.seq)) }
      return
    }
    const graph = new Map<string, readonly string[]>()
    for (const existingItem of currentBoard.items) graph.set(existingItem.itemID, existingItem.dependsOn)
    for (const created of definitions) graph.set(created.itemID, created.dependsOn)
    assertAcyclicDependencies(graph)
    const event = EngineProtocol.emitInTransaction(Event.TeamBoardEvent, payload, {
      source: actorMemberName,
      target: "team:board",
      correlationID: input.correlationID,
    })
    result = {
      eventID: event.id,
      createdNow: true,
      createdItemIDs: definitions.map((item) => item.itemID),
      board: reduceTaskTeamBoard(input.taskID, db),
    }
  })
  if (!result) throw new Error("Team board create_items transaction produced no event")
  return result
}

export function claimTeamBoardItem(input: {
  taskID: string
  sessionID: string
  actorAgentID: string
  actorMemberName?: string
  itemID: string
  correlationID: string
}): { eventID?: string; claimedNow: boolean; item: TeamBoardItem; board: TeamBoardSnapshot } {
  let result: { eventID?: string; claimedNow: boolean; item: TeamBoardItem; board: TeamBoardSnapshot } | undefined
  Database.immediateTransaction((db) => {
    const { existing, prior, actor, actorMemberName, verify } = boardInvocation(db, input)
    if (existing && prior) {
      if (prior.op !== "claim_item") throw new TeamBoardReplayConflictError(input.correlationID)
      verify({ ...prior, itemID: input.itemID, actorAgentID: input.actorAgentID, actorMemberName,
        ownerAgentID: input.actorAgentID, ownerMemberName: actorMemberName, ownerSessionID: input.sessionID })
      const board = reduceBoardEvents(boardRows(db, input.taskID, existing.seq))
      const item = board.items.find((entry) => entry.itemID === input.itemID)
      if (!item) throw new TeamBoardItemNotFoundError(input.taskID, input.itemID)
      result = { eventID: existing.id, claimedNow: false, item, board }
      return
    }
    const currentBoard = reduceTaskTeamBoard(input.taskID, db)
    const item = currentBoard.items.find((entry) => entry.itemID === input.itemID)
    if (!item) throw new TeamBoardItemNotFoundError(input.taskID, input.itemID)

    if (item.status === "completed" || item.status === "cancelled") {
      throw new TeamBoardInvalidTransitionError(item.itemID, item.status)
    }
    if (item.unmetDependsOn.length > 0) {
      throw new TeamBoardDependencyError(
        `Team board item ${item.itemID} cannot be claimed while dependencies are incomplete: ${item.unmetDependsOn.join(", ")}`,
        item.unmetDependsOn,
      )
    }
    if (item.ownerSessionID === input.sessionID && item.status === "in_progress") {
      result = { claimedNow: false, item, board: currentBoard }
      return
    }
    if (item.ownerSessionID && item.ownerSessionID !== input.sessionID && item.status !== "open") {
      throw new TeamBoardClaimConflictError(
        item.itemID,
        item.ownerMemberName ?? item.ownerAgentID ?? "unknown",
        item.ownerSessionID,
      )
    }
    if (
      item.assigneeMemberName &&
      item.assigneeMemberName !== actorMemberName &&
      !actor.isOrchestrator
    ) {
      throw new TeamBoardClaimConflictError(item.itemID, item.assigneeMemberName)
    }

    const payload: TeamBoardEventPayload = {
      op: "claim_item",
      taskID: input.taskID,
      sessionID: input.sessionID,
      actorAgentID: input.actorAgentID,
      actorMemberName,
      itemID: item.itemID,
      ownerSessionID: input.sessionID,
      ownerAgentID: input.actorAgentID,
      ownerMemberName: actorMemberName,
      summary: `${actorMemberName} claimed ${item.itemID} (${item.title})`,
    }
    const event = EngineProtocol.emitInTransaction(Event.TeamBoardEvent, payload, {
      source: actorMemberName,
      target: "team:board",
      correlationID: input.correlationID,
    })
    const updatedBoard = reduceTaskTeamBoard(input.taskID, db)
    const updatedItem = updatedBoard.items.find((entry) => entry.itemID === item.itemID)!
    result = { eventID: event.id, claimedNow: true, item: updatedItem, board: updatedBoard }
  })
  if (!result) throw new Error("Team board claim_item transaction produced no result")
  return result
}

export function updateTeamBoardItem(input: {
  taskID: string
  sessionID: string
  actorAgentID: string
  actorMemberName?: string
  itemID: string
  status: TeamBoardItemStatus
  note?: string
  evidenceLocators?: EvidenceLocator[]
  correlationID: string
}): { eventID: string; createdNow: boolean; item: TeamBoardItem; newlyReadyItemIDs: string[]; board: TeamBoardSnapshot } {
  let result:
    | { eventID: string; createdNow: boolean; item: TeamBoardItem; newlyReadyItemIDs: string[]; board: TeamBoardSnapshot }
    | undefined
  Database.immediateTransaction((db) => {
    const { existing, actor, actorMemberName, verify } = boardInvocation(db, input)
    const payload: TeamBoardEventPayload = {
      op: "update_item",
      taskID: input.taskID,
      sessionID: input.sessionID,
      actorAgentID: input.actorAgentID,
      actorMemberName,
      itemID: input.itemID,
      status: input.status,
      ...(input.note?.trim() ? { note: input.note.trim() } : {}),
      evidenceLocators: input.evidenceLocators ?? [],
      summary: `${actorMemberName} marked ${input.itemID} as ${input.status}${input.note?.trim() ? `: ${input.note.trim()}` : ""}`,
    }
    verify(payload)
    const beforeBoard = reduceBoardEvents(boardRows(db, input.taskID, existing && existing.seq - 1))
    const beforeReady = new Set(beforeBoard.readyItemIDs)
    const item = beforeBoard.items.find((entry) => entry.itemID === input.itemID)
    if (!item) throw new TeamBoardItemNotFoundError(input.taskID, input.itemID)
    if (existing) {
      const board = reduceBoardEvents(boardRows(db, input.taskID, existing.seq))
      const newlyReadyItemIDs = board.readyItemIDs.filter(id => !beforeReady.has(id))
      result = { eventID: existing.id, createdNow: false, item: board.items.find(entry => entry.itemID === input.itemID)!, newlyReadyItemIDs, board }
      return
    }
    if (!actor.isOrchestrator && item.ownerSessionID !== input.sessionID) {
      throw new TeamBoardOwnershipError(
        item.itemID,
        item.ownerMemberName
          ? `Team board item ${item.itemID} is owned by ${item.ownerMemberName}; only the owner or orchestrator may update it`
          : `Team board item ${item.itemID} must be claimed before a team member can update it`,
      )
    }

    const event = EngineProtocol.emitInTransaction(Event.TeamBoardEvent, payload, {
      source: actorMemberName,
      target: "team:board",
      correlationID: input.correlationID,
    })
    const afterBoard = reduceTaskTeamBoard(input.taskID, db)
    const updatedItem = afterBoard.items.find((entry) => entry.itemID === item.itemID)!
    const newlyReadyItemIDs = afterBoard.readyItemIDs.filter((id) => !beforeReady.has(id))
    result = { eventID: event.id, createdNow: true, item: updatedItem, newlyReadyItemIDs, board: afterBoard }
  })
  if (!result) throw new Error("Team board update_item transaction produced no result")
  return result
}

export function projectTaskTeamSnapshot(
  taskID: string,
  options?: { messageLimit?: number; db?: Database.TxOrDb },
): TaskTeamSnapshot {
  const read = (db: Database.TxOrDb): TaskTeamSnapshot => ({
    members: resolveTaskTeamRoster(taskID, db),
    board: reduceTaskTeamBoard(taskID, db),
    messages: listTaskTeamMessages(taskID, {
      scope: "all",
      limit: options?.messageLimit ?? 50,
      db,
    }),
  })
  return options?.db ? read(options.db) : Database.use(read)
}

export function renderTeamMessagesForContinuation(input: {
  taskID: string
  sessionID: string
  agentID: string
  limit?: number
}): string | undefined {
  const actor = resolveSessionTeamActor({
    taskID: input.taskID,
    sessionID: input.sessionID,
    agentID: input.agentID,
  })
  const messages = listTaskTeamMessages(input.taskID, {
    scope: "mine",
    viewerSessionID: input.sessionID,
    viewerMemberName: actor.memberName,
    viewerIsOrchestrator: actor.isOrchestrator,
    limit: input.limit ?? 10,
  })
  if (messages.length === 0) return undefined
  const lines = [
    `## Recent Team Messages for ${actor.memberName}`,
    ...messages.map((msg) => {
      const target = msg.recipientType === "member" ? (msg.recipientMemberName ?? "member") : msg.recipientType
      return `- [${msg.kind}] ${msg.senderMemberName} -> ${target} (${msg.id}) — ${msg.subject}: ${msg.body}`
    }),
  ]
  return lines.join("\n")
}
