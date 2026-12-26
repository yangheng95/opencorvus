import { Database, sql, inArray } from "@/storage/db"
import { ToolPartRequestTable } from "@/session/session.sql"
import { PersistedDispatchAgentsInputSchema, type DispatchJoinMode } from "./dispatch-collection-contract"
import { dispatchLineageRow, findDispatchLineageByDispatchIDInTransaction } from "./dispatch-lineage-facts"
import type z from "zod"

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

export function dispatchMembers(db: Database.TxOrDb, lineageRows: ReturnType<typeof dispatchLineageRow>[]) {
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

  const byDispatchID = new Map<string, DynamicDispatchMemberInfo>()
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
  }
  return byDispatchID
}

export function currentWorkerDispatch(db: Database.TxOrDb, sessionID: string) {
  return db.get<{ taskID: string; dispatchID: string | null }>(sql`
    SELECT task_id taskID, json_extract(payload, '$.dispatchTurn.current_dispatch_id') dispatchID
    FROM worker_turn_descriptor WHERE session_id=${sessionID} ORDER BY time_created DESC,id DESC LIMIT 1`)
}

/** Public metadata is a read projection of the accepted collection, never a persisted charter. */
export function currentSessionMember(db: Database.TxOrDb, sessionID: string) {
  const current = currentWorkerDispatch(db, sessionID)
  if (!current?.dispatchID) return
  const row = findDispatchLineageByDispatchIDInTransaction({ db, taskID: current.taskID, dispatchID: current.dispatchID })
  if (row?.payload.child_session_id !== sessionID) return
  const member = dispatchMembers(db, [row]).get(current.dispatchID)
  if (!member) return
  return {
    name: member.memberName, target: member.targetAgentID, responsibility: member.responsibility,
    boundary: member.boundary, expectedResult: member.expectedResult, dependsOn: member.dependsOn,
    ownedPaths: member.ownedPaths, model: member.model, maxSteps: member.maxSteps,
  }
}
