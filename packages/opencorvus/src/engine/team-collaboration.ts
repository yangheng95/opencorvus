import { type EvidenceLocator } from "@opencorvus-ai/plugin/artifact-catalog"
import { Database, and, asc, eq, inArray } from "@/storage/db"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { ProtocolStore } from "@/protocol/store"
import { SessionTable, ToolPartRequestTable } from "@/session/session.sql"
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
  TaskTeamSnapshotSchema,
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
  projectTeamBoardEventPayload,
  projectTeamMessagePayload,
  type TaskTeamSnapshot,
  type TeamBoardEventPayload,
  type TeamBoardItem,
  type TeamBoardItemNote,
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
  const readMetadata = (tx: Database.TxOrDb) =>
    tx.select({ metadata: SessionTable.metadata }).from(SessionTable).where(eq(SessionTable.id, input.sessionID)).get()
      ?.metadata
  const metadata = input.db ? readMetadata(input.db) : Database.use(readMetadata)
  const dynamicMember =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>).dynamicMember
      : undefined
  const memberName =
    dynamicMember &&
    typeof dynamicMember === "object" &&
    !Array.isArray(dynamicMember) &&
    typeof (dynamicMember as Record<string, unknown>).name === "string" &&
    (dynamicMember as Record<string, unknown>).name
      ? String((dynamicMember as Record<string, unknown>).name)
      : input.agentID
  return { memberName, agentID: input.agentID, isOrchestrator: false }
}

function listTaskTeamMessageRowsInTx(db: Database.TxOrDb, taskID: string) {
  return db
    .select()
    .from(ProtocolEventTable)
    .where(
      and(
        eq(ProtocolEventTable.aggregate_type, "task"),
        eq(ProtocolEventTable.aggregate_id, taskID),
        eq(ProtocolEventTable.type, TEAM_MESSAGE_EVENT_TYPE),
      ),
    )
    .orderBy(asc(ProtocolEventTable.seq), asc(ProtocolEventTable.id))
    .all()
}

function listTaskTeamBoardRowsInTx(db: Database.TxOrDb, taskID: string) {
  return db
    .select()
    .from(ProtocolEventTable)
    .where(
      and(
        eq(ProtocolEventTable.aggregate_type, "task"),
        eq(ProtocolEventTable.aggregate_id, taskID),
        eq(ProtocolEventTable.type, TEAM_BOARD_EVENT_TYPE),
      ),
    )
    .orderBy(asc(ProtocolEventTable.seq), asc(ProtocolEventTable.id))
    .all()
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
  const rows = options?.db
    ? listTaskTeamMessageRowsInTx(options.db, taskID)
    : Database.use((db) => listTaskTeamMessageRowsInTx(db, taskID))
  let items = rows.map(toTeamMessageItem)

  if (options?.afterID !== undefined) {
    const idx = items.findIndex((item) => item.id === options.afterID)
    if (idx < 0) throw new TeamMessageCursorError(taskID, options.afterID)
    items = items.slice(idx + 1)
  }
  if (options?.kind) {
    items = items.filter((item) => item.kind === options.kind)
  }
  if (options?.scope === "mine") {
    const viewerSessionID = options.viewerSessionID
    const viewerMemberName = options.viewerMemberName
    const isOrchestrator = options.viewerIsOrchestrator === true
    items = items.filter((item) => {
      if (viewerSessionID && item.sessionID === viewerSessionID) return false
      if (item.recipientType === "all") return true
      if (item.recipientType === "orchestrator") return isOrchestrator
      if (item.recipientSessionID) return item.recipientSessionID === viewerSessionID
      if (item.recipientMemberName && viewerMemberName && item.recipientMemberName === viewerMemberName) return true
      return false
    })
  }
  if (options?.limit !== undefined && options.limit > 0 && items.length > options.limit) {
    items = options.afterID !== undefined ? items.slice(0, options.limit) : items.slice(-options.limit)
  }
  return items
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
      if (JSON.stringify(existingPayload) !== JSON.stringify(parsed)) {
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

interface MutableBoardItem {
  itemID: string
  title: string
  description?: string
  priority: TeamBoardItemPriority
  status: TeamBoardItemStatus
  dependsOn: string[]
  ownedPaths: string[]
  assigneeMemberName?: string
  ownerSessionID?: string
  ownerAgentID?: string
  ownerMemberName?: string
  createdByMemberName: string
  evidenceLocators: EvidenceLocator[]
  notes: TeamBoardItemNote[]
  createdAt: number
  updatedAt: number
}

function reduceBoardEvents(rows: readonly (typeof ProtocolEventTable.$inferSelect)[]): TeamBoardSnapshot {
  const byID = new Map<string, MutableBoardItem>()
  const order: string[] = []

  for (const row of rows) {
    const payload = projectTeamBoardEventPayload(row)
    if (payload.op === "create_items") {
      for (const spec of payload.items) {
        if (byID.has(spec.itemID)) continue
        order.push(spec.itemID)
        byID.set(spec.itemID, {
          itemID: spec.itemID,
          title: spec.title,
          ...(spec.description ? { description: spec.description } : {}),
          priority: spec.priority,
          status: "open",
          dependsOn: [...spec.dependsOn],
          ownedPaths: [...spec.ownedPaths],
          ...(spec.assigneeMemberName ? { assigneeMemberName: spec.assigneeMemberName } : {}),
          createdByMemberName: payload.actorMemberName,
          evidenceLocators: [],
          notes: [],
          createdAt: row.emitted_at,
          updatedAt: row.emitted_at,
        })
      }
      continue
    }

    const current = byID.get(payload.itemID)
    if (!current) continue

    if (payload.op === "claim_item") {
      current.status = "in_progress"
      current.ownerSessionID = payload.ownerSessionID
      current.ownerAgentID = payload.ownerAgentID
      current.ownerMemberName = payload.ownerMemberName
      current.updatedAt = row.emitted_at
      continue
    }

    if (payload.op === "update_item") {
      current.status = payload.status
      current.updatedAt = row.emitted_at
      if (payload.status === "open") {
        // Reopening releases the active claim so another member can claim it.
        current.ownerSessionID = undefined
        current.ownerAgentID = undefined
        current.ownerMemberName = undefined
      }
      if (payload.evidenceLocators.length > 0) {
        const seen = new Set(current.evidenceLocators.map((entry) => JSON.stringify(entry)))
        for (const locator of payload.evidenceLocators) {
          const key = JSON.stringify(locator)
          if (!seen.has(key)) {
            seen.add(key)
            current.evidenceLocators.push(locator)
          }
        }
      }
      current.notes.push({
        eventID: row.id,
        at: row.emitted_at,
        actorMemberName: payload.actorMemberName,
        actorAgentID: payload.actorAgentID,
        status: payload.status,
        ...(payload.note ? { note: payload.note } : {}),
        evidenceLocators: payload.evidenceLocators,
      })
    }
  }

  const items: TeamBoardItem[] = []
  const counts = {
    total: 0,
    open: 0,
    ready: 0,
    in_progress: 0,
    blocked: 0,
    completed: 0,
    cancelled: 0,
  }
  const readyItemIDs: string[] = []
  const blockedItemIDs: string[] = []
  const fileOwnershipMap: Record<string, string[]> = {}

  for (const itemID of order) {
    const item = byID.get(itemID)!
    const unmetDependsOn = item.dependsOn.filter((depID) => byID.get(depID)?.status !== "completed")
    const ready = item.status === "open" && unmetDependsOn.length === 0
    const projected: TeamBoardItem = {
      ...item,
      unmetDependsOn,
      ready,
    }
    items.push(projected)
    counts.total += 1
    counts[item.status] += 1
    if (ready) {
      counts.ready += 1
      readyItemIDs.push(item.itemID)
    }
    if (item.status === "blocked" || (item.status === "open" && unmetDependsOn.length > 0)) {
      blockedItemIDs.push(item.itemID)
    }
    if (item.status === "open" || item.status === "in_progress" || item.status === "blocked") {
      for (const path of item.ownedPaths) {
        fileOwnershipMap[path] ??= []
        fileOwnershipMap[path].push(item.itemID)
      }
    }
  }

  return {
    items,
    counts,
    readyItemIDs,
    blockedItemIDs,
    fileOwnershipMap,
  }
}

export function reduceTaskTeamBoard(taskID: string, db?: Database.TxOrDb): TeamBoardSnapshot {
  const rows = db
    ? listTaskTeamBoardRowsInTx(db, taskID)
    : Database.use((tx) => listTaskTeamBoardRowsInTx(tx, taskID))
  return reduceBoardEvents(rows)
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

export function createTeamBoardItems(input: {
  taskID: string
  sessionID: string
  actorAgentID: string
  actorMemberName?: string
  items: readonly CreateTeamBoardItemInput[]
  correlationID: string
}): { eventID: string; createdNow: boolean; createdItemIDs: string[]; board: TeamBoardSnapshot } {
  if (input.items.length === 0) {
    throw new Error("createTeamBoardItems requires at least one item")
  }
  let result: { eventID: string; createdNow: boolean; createdItemIDs: string[]; board: TeamBoardSnapshot } | undefined
  Database.immediateTransaction((db) => {
    const existing = ProtocolStore.findTaskScopedEventRowInTransaction(db, {
      taskID: input.taskID,
      type: TEAM_BOARD_EVENT_TYPE,
      sessionID: input.sessionID,
      correlationID: input.correlationID,
    })
    if (existing) {
      const existingPayload = projectTeamBoardEventPayload(existing)
      if (existingPayload.op !== "create_items") {
        throw new Error(`Team board invocation ${input.correlationID} replay op drift`)
      }
      result = {
        eventID: existing.id,
        createdNow: false,
        createdItemIDs: existingPayload.items.map((item) => item.itemID),
        board: reduceTaskTeamBoard(input.taskID, db),
      }
      return
    }

    const actor = resolveSessionTeamActor({
      taskID: input.taskID,
      sessionID: input.sessionID,
      agentID: input.actorAgentID,
      db,
    })
    const actorMemberName = input.actorMemberName?.trim() || actor.memberName
    const currentBoard = reduceTaskTeamBoard(input.taskID, db)
    const existingIDs = new Set(currentBoard.items.map((item) => item.itemID))
    let nextNumber = currentBoard.items.length + 1
    const tempToAssigned = new Map<string, string>()

    const assignedIDs = input.items.map((item) => {
      while (existingIDs.has(`item-${nextNumber}`)) nextNumber += 1
      const itemID = `item-${nextNumber}`
      nextNumber += 1
      existingIDs.add(itemID)
      if (item.tempID?.trim()) {
        const key = item.tempID.trim()
        if (tempToAssigned.has(key)) {
          throw new TeamBoardDependencyError(`Duplicate temp_id ${JSON.stringify(key)} in create_item batch`)
        }
        tempToAssigned.set(key, itemID)
      }
      return itemID
    })

    const definitions: TeamBoardItemDefinition[] = input.items.map((item, idx) => {
      const itemID = assignedIDs[idx]!
      const resolvedDeps = [...new Set((item.dependsOn ?? []).map((dep) => tempToAssigned.get(dep.trim()) ?? dep.trim()))]
      for (const dep of resolvedDeps) {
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
      return TeamBoardItemDefinition.parse({
        itemID,
        title: item.title.trim(),
        ...(item.description?.trim() ? { description: item.description.trim() } : {}),
        priority: item.priority ?? "normal",
        dependsOn: resolvedDeps,
        ownedPaths: [...new Set((item.ownedPaths ?? []).map((p) => p.trim()).filter(Boolean))],
        ...(item.assigneeMemberName?.trim() ? { assigneeMemberName: item.assigneeMemberName.trim() } : {}),
      })
    })

    const graph = new Map<string, readonly string[]>()
    for (const existingItem of currentBoard.items) graph.set(existingItem.itemID, existingItem.dependsOn)
    for (const created of definitions) graph.set(created.itemID, created.dependsOn)
    assertAcyclicDependencies(graph)

    const payload: TeamBoardEventPayload = {
      op: "create_items",
      taskID: input.taskID,
      sessionID: input.sessionID,
      actorAgentID: input.actorAgentID,
      actorMemberName,
      items: definitions,
      summary: `${actorMemberName} created ${definitions.length} board item(s): ${definitions.map((item) => item.itemID).join(", ")}`,
    }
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
    const existing = ProtocolStore.findTaskScopedEventRowInTransaction(db, {
      taskID: input.taskID,
      type: TEAM_BOARD_EVENT_TYPE,
      sessionID: input.sessionID,
      correlationID: input.correlationID,
    })
    if (existing) {
      const existingPayload = projectTeamBoardEventPayload(existing)
      if (existingPayload.op !== "claim_item" || existingPayload.itemID !== input.itemID) {
        throw new Error(`Team board claim invocation ${input.correlationID} replay drift`)
      }
      const board = reduceTaskTeamBoard(input.taskID, db)
      const item = board.items.find((entry) => entry.itemID === input.itemID)
      if (!item) throw new TeamBoardItemNotFoundError(input.taskID, input.itemID)
      result = { eventID: existing.id, claimedNow: false, item, board }
      return
    }

    const actor = resolveSessionTeamActor({
      taskID: input.taskID,
      sessionID: input.sessionID,
      agentID: input.actorAgentID,
      db,
    })
    const actorMemberName = input.actorMemberName?.trim() || actor.memberName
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
    const existing = ProtocolStore.findTaskScopedEventRowInTransaction(db, {
      taskID: input.taskID,
      type: TEAM_BOARD_EVENT_TYPE,
      sessionID: input.sessionID,
      correlationID: input.correlationID,
    })
    if (existing) {
      const existingPayload = projectTeamBoardEventPayload(existing)
      if (existingPayload.op !== "update_item" || existingPayload.itemID !== input.itemID) {
        throw new Error(`Team board update invocation ${input.correlationID} replay drift`)
      }
      const board = reduceTaskTeamBoard(input.taskID, db)
      const item = board.items.find((entry) => entry.itemID === input.itemID)
      if (!item) throw new TeamBoardItemNotFoundError(input.taskID, input.itemID)
      result = { eventID: existing.id, createdNow: false, item, newlyReadyItemIDs: [], board }
      return
    }

    const actor = resolveSessionTeamActor({
      taskID: input.taskID,
      sessionID: input.sessionID,
      agentID: input.actorAgentID,
      db,
    })
    const actorMemberName = input.actorMemberName?.trim() || actor.memberName
    const beforeBoard = reduceTaskTeamBoard(input.taskID, db)
    const beforeReady = new Set(beforeBoard.readyItemIDs)
    const item = beforeBoard.items.find((entry) => entry.itemID === input.itemID)
    if (!item) throw new TeamBoardItemNotFoundError(input.taskID, input.itemID)

    if (!actor.isOrchestrator && item.ownerSessionID !== input.sessionID) {
      throw new TeamBoardOwnershipError(
        item.itemID,
        item.ownerMemberName
          ? `Team board item ${item.itemID} is owned by ${item.ownerMemberName}; only the owner or orchestrator may update it`
          : `Team board item ${item.itemID} must be claimed before a team member can update it`,
      )
    }

    const payload: TeamBoardEventPayload = {
      op: "update_item",
      taskID: input.taskID,
      sessionID: input.sessionID,
      actorAgentID: input.actorAgentID,
      actorMemberName,
      itemID: item.itemID,
      status: input.status,
      ...(input.note?.trim() ? { note: input.note.trim() } : {}),
      evidenceLocators: input.evidenceLocators ?? [],
      summary: `${actorMemberName} marked ${item.itemID} as ${input.status}${input.note?.trim() ? `: ${input.note.trim()}` : ""}`,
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
