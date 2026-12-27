import { reduceBoardEvents, TeamBoardReplayConflictError } from "./team-board-reducer"
import { isDeepStrictEqual } from "node:util"
import { type EvidenceLocator } from "@opencorvus-ai/plugin/artifact-catalog"
import { Database } from "@/storage/db"
import { ProtocolStore } from "@/protocol/store"
import { Event } from "./model"
import { EngineProtocol } from "./protocol"
import {
  TEAM_BOARD_EVENT_TYPE, TeamBoardItemDefinition, TeamBoardItemPriority, TeamBoardItemStatus,
  projectTeamBoardEventPayload, type TaskTeamSnapshot, type TeamBoardEventPayload, type TeamBoardItem,
  type TeamBoardSnapshot,
} from "./team-collaboration-event"
export {
  TeamBoardItemPriority,
  TeamBoardItemStatus,
  TeamMessageKind,
  TeamMessageRecipientType,
  type TaskTeamSnapshot,
  type TeamBoardItem,
  type TeamBoardSnapshot,
  type TeamMessageItem,
} from "./team-collaboration-event"
import {
  TeamBoardItemNotFoundError, TeamBoardDependencyError, TeamBoardClaimConflictError, TeamBoardOwnershipError,
  TeamBoardInvalidTransitionError, resolveTaskTeamRoster, resolveSessionTeamActor, boardRows, listTaskTeamMessages,
} from "./team-messages"
export {
  TeamBoardDependencyError, TeamBoardClaimConflictError, TeamBoardOwnershipError, TeamMessageCursorError,
  TeamMessageTargetError, resolveTaskDispatchMembers, resolveSessionTeamActor, listTaskTeamMessages, recordTeamMessage,
} from "./team-messages"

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
