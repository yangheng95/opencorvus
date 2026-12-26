import { type EvidenceLocator } from "@opencorvus-ai/plugin/artifact-catalog"
import type { ProtocolEventTable } from "@/protocol/protocol.sql"
import {
  type TeamBoardItemPriority,
  type TeamBoardItemStatus,
  projectTeamBoardEventPayload,
  type TeamBoardItem,
  type TeamBoardItemNote,
  type TeamBoardSnapshot,
} from "./team-collaboration-event"

export class TeamBoardReplayConflictError extends Error {
  override readonly name = "TeamBoardReplayConflictError"
  constructor(readonly correlationID: string) {
    super("Team board invocation " + correlationID + " replay payload drift")
  }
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

export function reduceBoardEvents(rows: Iterable<typeof ProtocolEventTable.$inferSelect>): TeamBoardSnapshot {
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
  const fileOwnershipMap: Record<string, string[]> = Object.create(null)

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
