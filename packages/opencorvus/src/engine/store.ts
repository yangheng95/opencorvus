import { type InteractionRow, findInteraction, interactionRowsInTransaction, projectInteractionRowInTransaction } from "./interaction-reader"
import { ProjectTable, belongsToRegisteredProject } from "@/project/project.sql"
import { sessionDirectoryFilterCondition } from "@/session/directory-filter"
import { isDeepStrictEqual } from "node:util"
import { SessionTable } from "@/session/session.sql"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { timelineInteractionResponseOrderKey, timelineOrderKey } from "@/timeline/order"
import {
  Database,
  NotFoundError,
  and, desc,
  eq,
  gt, inArray, isNull, sql
} from "@/storage/db"
import { taskDeletionCondition, taskNotDeleted, missionTaskConditions, currentMissionTasks } from "./task-scope"
import {
  EngineArtifactTable,
  EngineGoalTable, EngineProgressSnapshotTable,
  EngineTaskRootIngressTable,
  EngineTaskTable,
  type EngineBudget
} from "./engine.sql"
import { pendingTaskCancellationProjection } from "./cancellation-projection"
import { taskActivityInTransaction, taskHasRecoverableWorkInTransaction } from "./task-observation"
import { listTaskSessionIDsInTransaction } from "./task-session-tree"
import { GoalWorkloadArtifactSchema, type GoalWorkloadArtifact } from "./goal-workload-types"
import { validateGoalWorkloadArtifactRelationalIntegrity } from "./goal-workload-relational-integrity"
import { RequirementSetArtifactPayloadSchema } from "@/requirements/types"
import {
  type EngineArtifactLocator
} from "@opencorvus-ai/plugin/artifact-catalog"
import { requireEngineArtifactByLocator } from "./engine-artifact-version-facts"
import {
  ArchitectContractGraphArtifactPayloadSchema,
  type ArchitectContractGraphArtifactPayload,
} from "./architect-contract-graph-artifact"
import {
  GoalGraphProjectionArtifactPayloadSchema,
  resolveGoalGraphProjectionTip,
  type GoalGraphProducer,
  type GoalGraphProjectionArtifactPayload,
} from "./goal-graph-projection"
import type { ArchitectFidelityState } from "@/architect/fidelity"
import { emptyArchitectFidelityState } from "@/architect/fidelity"
import { assertEngineArtifactPayloadIdentity } from "./artifact-catalog-metadata"
import { type ArchitectContractGraph } from "@/architect/contract-graph"
import { requireTaskPackageRevisionBinding } from "./task-package-revision-binding"
import { resolveDeliverySliceRevisionIdentity, type DeliverySliceRevisionIdentity } from "./delivery-slice"
export { type BuildHostObservationRow, viewBuildHostObservationArtifact } from "./build-observation-view"
export { type InteractionRow, findInteraction, findInteractionByExternal, interactionRowsInTransaction, projectInteractionRowInTransaction } from "./interaction-reader"

type PersistedTaskRow = typeof EngineTaskTable.$inferSelect
export type TaskRow = PersistedTaskRow & {
  /** Read-only runtime activity projections derived from live/persisted facts. */
  time_started: number
  time_updated: number
  activity_status: "running" | "inactive"
  stopping: boolean
}
export type GoalRow = typeof EngineGoalTable.$inferSelect
export type ArtifactRow = typeof EngineArtifactTable.$inferSelect
export type RequirementSetArtifactRow = Omit<ArtifactRow, "kind" | "payload"> & {
  kind: "requirement_set"
  payload: import("@/requirements/types").RequirementSetArtifactPayload
}
export type ContractGraphArtifactPayload = ArchitectContractGraphArtifactPayload
export type ContractGraphArtifactRow = Omit<ArtifactRow, "kind" | "payload"> & {
  kind: "architect_contract_graph"
  payload: ContractGraphArtifactPayload
}
export type GoalGraphProjectionArtifactRow = Omit<ArtifactRow, "kind" | "payload"> & {
  kind: "goal_graph_projection"
  payload: GoalGraphProjectionArtifactPayload
}
export type GoalWorkloadArtifactRow = Omit<ArtifactRow, "kind" | "payload"> & {
  kind: "goal_workload"
  payload: GoalWorkloadArtifact
}
export type ProgressRow = typeof EngineProgressSnapshotTable.$inferSelect

export class TaskDeletedError extends Error {
  readonly taskID: string
  constructor(taskID: string) {
    super(`Task ${taskID} was deleted and no longer admits commands or projections.`)
    this.name = "TaskDeletedError"
    this.taskID = taskID
  }
}

function exactGoalArtifactLocator(input: {
  goal: GoalRow
  id: string | null
  revision: number | null
  sha256: string | null
  field: "requirement_set" | "contract_graph"
}): EngineArtifactLocator | undefined {
  if (input.id === null && input.revision === null && input.sha256 === null) return undefined
  if (!input.id || !input.revision || !input.sha256) {
    throw new Error(`Goal ${input.goal.id} has an incomplete ${input.field} Artifact locator`)
  }
  return {
    source: "engine_artifact",
    artifact_id: input.id,
    catalog_revision: input.revision,
    expected_sha256: input.sha256,
  }
}

export function goalBirthRequirementSetArtifactLocator(goal: GoalRow): EngineArtifactLocator | undefined {
  return exactGoalArtifactLocator({
    goal,
    id: goal.requirement_set_artifact_id,
    revision: goal.requirement_set_artifact_revision,
    sha256: goal.requirement_set_artifact_sha256,
    field: "requirement_set",
  })
}

export function goalBirthContractGraphArtifactLocator(goal: GoalRow): EngineArtifactLocator | undefined {
  return exactGoalArtifactLocator({
    goal,
    id: goal.contract_graph_artifact_id,
    revision: goal.contract_graph_artifact_revision,
    sha256: goal.contract_graph_artifact_sha256,
    field: "contract_graph",
  })
}
export type TaskProjectRow = {
  id: string
  name?: string
  worktree: string
}
export type TaskListRow = {
  task: TaskRow
  directory: string
  project: TaskProjectRow | null
}

export function findArtifact(input: { taskID: string; artifactID: string }): ArtifactRow | undefined {
  return Database.use((db) =>
    db
      .select()
      .from(EngineArtifactTable)
      .where(and(eq(EngineArtifactTable.task_id, input.taskID), eq(EngineArtifactTable.id, input.artifactID)))
      .get(),
  )
}

export function requireTask(taskID: string) {
  const row = findTask(taskID)
  if (!row) throw new NotFoundError({ message: `Task not found: ${taskID}` })
  return row
}

export function requireInteraction(interactionID: string) {
  const row = findInteraction(interactionID)
  if (!row) throw new NotFoundError({ message: `Interaction not found: ${interactionID}` })
  return row
}

export function findTask(taskID: string) {
  return Database.use((db) => {
    const row = db.select().from(EngineTaskTable).where(eq(EngineTaskTable.id, taskID)).get()
    return row && !taskDeletedInTransaction(db, taskID) ? projectTaskRowInTransaction(db, row) : undefined
  })
}

function readTaskBinding(db: Database.TxOrDb, taskID: string, projectID?: string) {
  const t = EngineTaskTable
  return db.select({ id: t.id, project_id: t.project_id, session_id: t.session_id, time_archived: t.time_archived })
    .from(t).where(and(eq(t.id, taskID), projectID === undefined ? undefined : eq(t.project_id, projectID), taskNotDeleted)).get()
}

export function taskOwnerBindingInTransaction(db: Database.TxOrDb, projectID: string, taskID: string) {
  const row = readTaskBinding(db, taskID, projectID)
  return row && { session_id: row.session_id, time_archived: row.time_archived }
}

/** Filesystem authority depends on ownership and root lineage, independent of dispatch history. */
export function requireTaskOwnerBinding(taskID: string) {
  const binding = Database.use(db => readTaskBinding(db, taskID))
  if (!binding) throw new NotFoundError({ message: `Task not found: ${taskID}` })
  return binding
}

export function taskDeletedInTransaction(db: Database.TxOrDb, taskID: string): boolean {
  return Boolean(db.select({ id: ProtocolEventTable.id }).from(ProtocolEventTable).where(taskDeletionCondition(taskID)).get())
}

export function assertTaskNotDeletedInTransaction(db: Database.TxOrDb, taskID: string): void {
  if (taskDeletedInTransaction(db, taskID)) throw new TaskDeletedError(taskID)
}

export const taskUpdatedTimeSql = sql<number>`max(
  ${EngineTaskTable.time_created},
  coalesce((
    SELECT root.time_updated
    FROM ${SessionTable} AS root
    WHERE root.id = ${EngineTaskTable.session_id}
  ), 0),
  coalesce((
    SELECT max(ingress.time_accepted)
    FROM ${EngineTaskRootIngressTable} AS ingress
    WHERE ingress.task_id = ${EngineTaskTable.id}
  ), 0),
  coalesce((
    SELECT max(artifact.time_updated)
    FROM ${EngineArtifactTable} AS artifact
    WHERE artifact.task_id = ${EngineTaskTable.id}
  ), 0)
)`

export function projectTaskRowInTransaction(db: Database.TxOrDb, row: PersistedTaskRow): TaskRow {
  assertTaskNotDeletedInTransaction(db, row.id)
  const activity = db.get<{ updated: number }>(sql`
    SELECT ${taskUpdatedTimeSql} AS updated
    FROM ${EngineTaskTable}
    WHERE ${EngineTaskTable.id} = ${row.id}
  `)
  if (!activity) throw new Error(`Task activity requires a persisted row for ${row.id}`)
  return taskWithActivity(db, row, activity.updated)
}

function taskWithActivity(db: Database.TxOrDb, row: PersistedTaskRow, updated: number): TaskRow {
  return {
    ...row,
    time_started: row.time_created,
    time_updated: updated,
    ...taskActivityInTransaction(db, row.id),
  }
}

export function projectTaskRowsInTransaction(db: Database.TxOrDb, rows: readonly PersistedTaskRow[]): TaskRow[] {
  return rows.filter((row) => !taskDeletedInTransaction(db, row.id)).map((row) => projectTaskRowInTransaction(db, row))
}

export function sessionIDsForTask(taskID: string): string[] {
  return Database.use((db) => listTaskSessionIDsInTransaction(db, taskID))
}

export function missionTaskBinding(
  task: Pick<TaskRow, "source" | "metadata">,
): { missionID: string; missionSessionID: string } | undefined {
  if (task.source !== "mission") return undefined
  const metadata = task.metadata
  if (!metadata || typeof metadata !== "object") return undefined
  if ((metadata as Record<string, unknown>).actor !== "mission") return undefined
  const mission = (metadata as Record<string, unknown>).mission
  if (!mission || typeof mission !== "object") return undefined
  const missionID = (mission as Record<string, unknown>).id
  const missionSessionID = (mission as Record<string, unknown>).session_id
  if (typeof missionID !== "string" || typeof missionSessionID !== "string") return undefined
  return { missionID, missionSessionID }
}

export function listActiveMissionTaskIDsPageInTransaction(
  db: Database.TxOrDb,
  input: {
    projectID: string
    missionID: string
    sessionID: string
    afterTaskID?: string
    limit: number
  },
): { taskIDs: string[]; next?: string } {
  if (!Number.isSafeInteger(input.limit) || input.limit <= 0 || input.limit > 64) {
    throw new Error("Active Mission Task page limit must be between 1 and 64")
  }
  const rows = db
    .select({ id: EngineTaskTable.id })
    .from(EngineTaskTable)
    .where(
      and(
        currentMissionTasks(input),
        ...(input.afterTaskID ? [gt(EngineTaskTable.id, input.afterTaskID)] : []),
      ),
    )
    .orderBy(EngineTaskTable.id)
    .limit(input.limit)
    .all()
  const taskIDs = rows.filter(row => taskActivityInTransaction(db, row.id).activity_status === "running").map(row => row.id)
  return { taskIDs, next: rows.length === input.limit ? rows.at(-1)!.id : undefined }
}

export function findActiveMissionTaskIDInTransaction(
  db: Database.TxOrDb,
  input: { projectID: string; missionID: string; sessionID: string },
): string | undefined {
  let afterTaskID: string | undefined
  do {
    const page = listActiveMissionTaskIDsPageInTransaction(db, { ...input, afterTaskID, limit: 64 })
    if (page.taskIDs.length) return page.taskIDs[0]
    afterTaskID = page.next
  } while (afterTaskID)
}

/** Archived roots still belong to the Mission. Scope reads need no runtime projection. */
export function listMissionTaskRoots(
  input: { projectID: string; missionID: string; sessionID: string },
  taskIDs?: string[],
) {
  return Database.use((db) => db
    .select({
      id: EngineTaskTable.id,
      project_id: EngineTaskTable.project_id,
      session_id: EngineTaskTable.session_id,
      time_created: EngineTaskTable.time_created,
    })
    .from(EngineTaskTable)
    .where(and(
      ...missionTaskConditions(input),
      taskIDs ? inArray(EngineTaskTable.id, taskIDs) : undefined,
      taskNotDeleted,
    ))
    .orderBy(desc(EngineTaskTable.time_created), desc(EngineTaskTable.id))
    .all())
}

export function listMissionTaskPage(input: {
  projectID: string
  missionID: string
  sessionID: string
  cursor?: string
  limit?: number
}) {
  const limit = input.limit ?? 25
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50)
    throw new RangeError("Mission Task limit must be between 1 and 50")
  return Database.use((db) => {
    const t = EngineTaskTable
    const cursor = input.cursor
      ? db
          .select({ created: t.time_created, id: t.id })
          .from(t)
          .where(and(...missionTaskConditions(input), eq(t.id, input.cursor)))
          .get()
      : undefined
    if (input.cursor && !cursor) throw new RangeError("Unknown Mission Task cursor")
    const rows = db
      .select({ id: t.id, title: t.title })
      .from(t)
      .where(
        and(
          currentMissionTasks(input),
          cursor ? sql`(${t.time_created}, ${t.id}) < (${cursor.created}, ${cursor.id})` : undefined,
        ),
      )
      .orderBy(desc(t.time_created), desc(t.id))
      .limit(limit + 1)
      .all()
    const tasks = rows.slice(0, limit).map((row) => ({
      taskID: row.id,
      title: row.title,
      status: taskActivityInTransaction(db, row.id).activity_status,
    }))
    return { tasks, nextCursor: rows.length > limit ? tasks.at(-1)!.taskID : undefined }
  })
}

export function listMissionTasks(input: { projectID: string; missionID: string; sessionID: string }): TaskRow[] {
  return Database.use((db) => projectTaskRowsInTransaction(db, db
      .select()
      .from(EngineTaskTable)
      .where(currentMissionTasks(input))
      .orderBy(desc(EngineTaskTable.time_created), desc(EngineTaskTable.id))
      .all()))
}

export function parseContractGraphArtifact(row: ArtifactRow): ContractGraphArtifactRow {
  if (row.kind !== "architect_contract_graph") {
    throw new Error(`Artifact ${row.id} is ${row.kind}, not architect_contract_graph`)
  }
  assertEngineArtifactPayloadIdentity({
    id: row.id,
    kind: row.kind,
    payload: row.payload,
    payloadSHA256: row.payload_sha256,
    payloadBytes: row.payload_bytes,
  })
  return {
    ...row,
    kind: "architect_contract_graph",
    payload: ArchitectContractGraphArtifactPayloadSchema.parse(row.payload),
  }
}

export function parseGoalGraphProjectionArtifact(row: ArtifactRow): GoalGraphProjectionArtifactRow {
  if (row.kind !== "goal_graph_projection") {
    throw new Error(`Artifact ${row.id} is ${row.kind}, not goal_graph_projection`)
  }
  assertEngineArtifactPayloadIdentity({
    id: row.id,
    kind: row.kind,
    payload: row.payload,
    payloadSHA256: row.payload_sha256,
    payloadBytes: row.payload_bytes,
  })
  return {
    ...row,
    kind: "goal_graph_projection",
    payload: GoalGraphProjectionArtifactPayloadSchema.parse(row.payload),
  }
}

export function parseRequirementSetArtifact(row: ArtifactRow): RequirementSetArtifactRow {
  if (row.kind !== "requirement_set") {
    throw new Error(`Artifact ${row.id} is ${row.kind}, not requirement_set`)
  }
  return {
    ...row,
    kind: "requirement_set",
    payload: RequirementSetArtifactPayloadSchema.parse(row.payload),
  }
}

export function listRequirementSetArtifacts(taskID: string): RequirementSetArtifactRow[] {
  return Database.use((db) =>
    db
      .select()
      .from(EngineArtifactTable)
      .where(and(eq(EngineArtifactTable.task_id, taskID), eq(EngineArtifactTable.kind, "requirement_set")))
      .orderBy(desc(EngineArtifactTable.time_created), desc(EngineArtifactTable.id))
      .all(),
  ).map(parseRequirementSetArtifact)
}

export function listGoalGraphProjectionArtifacts(taskID: string): GoalGraphProjectionArtifactRow[] {
  return Database.use((db) =>
    db
      .select()
      .from(EngineArtifactTable)
      .where(and(eq(EngineArtifactTable.task_id, taskID), eq(EngineArtifactTable.kind, "goal_graph_projection")))
      .orderBy(EngineArtifactTable.time_created, EngineArtifactTable.id)
      .all(),
  ).map(parseGoalGraphProjectionArtifact)
}

export function listGoalWorkloadArtifacts(taskID: string): GoalWorkloadArtifactRow[] {
  return Database.use((db) =>
    db
      .select()
      .from(EngineArtifactTable)
      .where(and(eq(EngineArtifactTable.task_id, taskID), eq(EngineArtifactTable.kind, "goal_workload")))
      .orderBy(EngineArtifactTable.time_created, EngineArtifactTable.id)
      .all()
      .map((row) => ({
        ...row,
        kind: "goal_workload" as const,
        payload: validateGoalWorkloadArtifactRelationalIntegrity({
          db,
          row,
          payload: GoalWorkloadArtifactSchema.parse(row.payload),
        }),
      })),
  )
}

// ---------------------------------------------------------------------------

export function findGoal(goalID: string) {
  return Database.use((db) => db.select().from(EngineGoalTable).where(eq(EngineGoalTable.id, goalID)).get())
}

/**
 * Recent orchestrator-stream-error artifacts for a task, newest first.
 *
 * Each row marks a wake whose LLM stream aborted (provider onError, idle
 * watchdog, mid-stream protocol violation) before the orchestrator could
 * make any decision. `recordOrchestratorStreamError` (engine/persist.ts)
 * is the single writer; `describe.ts` is the single reader, surfacing
 * the rows into the orchestrator prompt after an explicit operator Retry
 * opens a fresh execution window. The Orchestrator can then dispatch, propose
 * follow-up work, or fail the Task from the exact persisted evidence.
 *
 * Filtered by `time_created >= sinceMs` so a long-running task's old
 * incidents don't follow it forever; the bench / orchestrator pass
 * `task.time_started` as the floor.
 */
export function listOrchestratorStreamErrorArtifacts(taskID: string, sinceMs: number, limit: number) {
  return Database.use((db) =>
    db
      .select()
      .from(EngineArtifactTable)
      .where(
        and(
          eq(EngineArtifactTable.task_id, taskID),
          eq(EngineArtifactTable.kind, "orchestrator-stream-error"),
          sql`${EngineArtifactTable.time_created} >= ${sinceMs}`,
        ),
      )
      .orderBy(desc(EngineArtifactTable.time_created))
      .limit(limit)
      .all(),
  )
}

export function listTaskInfrastructureErrorArtifacts(taskID: string, sinceMs: number, limit: number) {
  return Database.use((db) =>
    db
      .select()
      .from(EngineArtifactTable)
      .where(
        and(
          eq(EngineArtifactTable.task_id, taskID),
          eq(EngineArtifactTable.kind, "task-infrastructure-error"),
          sql`${EngineArtifactTable.time_created} >= ${sinceMs}`,
        ),
      )
      .orderBy(desc(EngineArtifactTable.time_created))
      .limit(limit)
      .all(),
  )
}

export function listToolExecuteErrorArtifacts(taskID: string, sinceMs: number, limit: number) {
  return Database.use((db) =>
    db
      .select()
      .from(EngineArtifactTable)
      .where(
        and(
          eq(EngineArtifactTable.task_id, taskID),
          eq(EngineArtifactTable.kind, "tool-execute-error"),
          sql`${EngineArtifactTable.time_created} >= ${sinceMs}`,
        ),
      )
      .orderBy(desc(EngineArtifactTable.time_created))
      .limit(limit)
      .all(),
  )
}

export function listGoals(taskID: string) {
  return Database.use((db) =>
    db
      .select()
      .from(EngineGoalTable)
      .where(eq(EngineGoalTable.task_id, taskID))
      .orderBy(EngineGoalTable.order_index)
      .all(),
  )
}

export interface CurrentGoalContext extends DeliverySliceRevisionIdentity {
  goal: GoalRow
  membershipIndex: number
  birthRequirementSetArtifactLocator?: EngineArtifactLocator
  birthContractGraphArtifactLocator?: EngineArtifactLocator
}

export interface CurrentGoalMembershipContext {
  taskID: string
  goalGraphProjectionArtifactLocator?: EngineArtifactLocator
  contractGraphArtifactLocator?: EngineArtifactLocator
  requirementSetArtifactLocator?: EngineArtifactLocator
  producer?: GoalGraphProducer
  fidelity: ArchitectFidelityState
  contractGraphArtifact?: ContractGraphArtifactRow
  effectiveContractGraph?: ArchitectContractGraph
  goalGraphFindings: GoalGraphProjectionArtifactPayload["findings"]
  goals: CurrentGoalContext[]
  historicalGoals: GoalRow[]
}

function resolveGoalMembershipContext(input: {
  taskID: string
  projectionArtifact?: GoalGraphProjectionArtifactRow
  resolveContractGraph?: boolean
}): CurrentGoalMembershipContext {
  const goals = listGoals(input.taskID)
  const projectionArtifact = input.projectionArtifact
  const projection = projectionArtifact?.payload.projection
  if (!projectionArtifact || projection === null || projection === undefined) {
    return {
      taskID: input.taskID,
      fidelity: emptyArchitectFidelityState(),
      goalGraphFindings: [],
      goals: [],
      historicalGoals: goals,
    }
  }
  const goalsByID = new Map(goals.map((goal) => [goal.id, goal]))
  const memberGoals = projection.goal_revision_ids.map((goalID) => {
    const goal = goalsByID.get(goalID)
    if (!goal) {
      throw new Error(`GoalGraph projection ${projectionArtifact.id} references missing Goal revision ${goalID}`)
    }
    return goal
  })
  for (const [index, goal] of memberGoals.entries()) {
    const canonical = projectionArtifact.payload.projected_goals[index]
    if (!canonical || canonical.id !== goal.id) {
      throw new Error(
        `GoalGraph projection ${projectionArtifact.id} has no canonical Goal contract for revision ${goal.id}`,
      )
    }
    const materialized = {
      id: goal.id,
      title: goal.title,
      objective: goal.objective,
      acceptance_specs: goal.acceptance_specs,
      owned_paths: goal.owned_paths,
      priority: goal.priority,
      kind: goal.kind,
      source: goal.source,
    }
    if (!isDeepStrictEqual(canonical, materialized)) {
      throw new Error(
        `Materialized Goal revision ${goal.id} differs from canonical GoalGraph Artifact ${projectionArtifact.id}`,
      )
    }
  }
  const currentByLineageRoot = new Map<string, GoalRow>()
  for (const goal of memberGoals) {
    const identity = resolveDeliverySliceRevisionIdentity(goal, goals)
    const duplicate = currentByLineageRoot.get(identity.deliverySliceID)
    if (duplicate) {
      throw new Error(
        `GoalGraph projection ${projectionArtifact.id} projects multiple current revisions for Delivery Slice ${identity.deliverySliceID}: ${duplicate.id}, ${goal.id}`,
      )
    }
    currentByLineageRoot.set(identity.deliverySliceID, goal)
  }
  const currentGoalIDs = new Set(memberGoals.map((goal) => goal.id))
  const contexts = memberGoals.map((goal, membershipIndex) => {
    return {
      ...resolveDeliverySliceRevisionIdentity(goal, goals),
      goal,
      membershipIndex,
      birthRequirementSetArtifactLocator: goalBirthRequirementSetArtifactLocator(goal),
      birthContractGraphArtifactLocator: goalBirthContractGraphArtifactLocator(goal),
    }
  })
  const graphLocator = projectionArtifact.payload.contract_graph_artifact_locator
  const graphArtifact =
    graphLocator && input.resolveContractGraph !== false
      ? parseContractGraphArtifact(
          requireEngineArtifactByLocator({
            taskID: input.taskID,
            locator: graphLocator,
          }),
        )
      : undefined
  const fidelity = graphArtifact ? graphArtifact.payload.fidelity : emptyArchitectFidelityState()
  return {
    taskID: input.taskID,
    goalGraphProjectionArtifactLocator: {
      source: "engine_artifact",
      artifact_id: projectionArtifact.id,
      catalog_revision: projectionArtifact.catalog_revision,
      expected_sha256: projectionArtifact.payload_sha256,
    },
    contractGraphArtifactLocator: graphLocator ?? undefined,
    requirementSetArtifactLocator: graphArtifact?.payload.requirement_set_artifact_locator ?? undefined,
    producer: projectionArtifact.payload.producer,
    fidelity,
    contractGraphArtifact: graphArtifact,
    effectiveContractGraph: graphArtifact?.payload.graph,
    goalGraphFindings: projectionArtifact.payload.findings,
    goals: contexts,
    historicalGoals: goals.filter((goal) => !currentGoalIDs.has(goal.id)),
  }
}

/**
 * Resolve the only current executable Goal view. A projected GoalGraph,
 * including an explicit empty membership, is authoritative. Raw
 * `projection:null` facts remain history and never create a second current
 * source.
 */
export function resolveCurrentGoalMembershipContext(taskID: string): CurrentGoalMembershipContext {
  return resolveGoalMembershipContext({
    taskID,
    projectionArtifact: resolveCurrentGoalGraphProjectionArtifact(taskID),
  })
}

export function resolveCurrentGoalGraphProjectionArtifact(taskID: string): GoalGraphProjectionArtifactRow | undefined {
  return resolveGoalGraphProjectionTip(taskID, listGoalGraphProjectionArtifacts(taskID))
}

export function resolveCurrentGoalGraphProjectionArtifactLocator(taskID: string): EngineArtifactLocator | undefined {
  const artifact = resolveCurrentGoalGraphProjectionArtifact(taskID)
  return artifact
    ? {
        source: "engine_artifact",
        artifact_id: artifact.id,
        catalog_revision: artifact.catalog_revision,
        expected_sha256: artifact.payload_sha256,
      }
    : undefined
}

export function resolveTaskGoalProjection(taskID: string) {
  const context = resolveCurrentGoalMembershipContext(taskID)
  return {
    currentContractGraphArtifactID: context.contractGraphArtifactLocator?.artifact_id,
    currentGoalGraphProjectionArtifactLocator: context.goalGraphProjectionArtifactLocator,
    currentContractGraphArtifactLocator: context.contractGraphArtifactLocator,
    currentGoals: context.goals.map(({ goal, membershipIndex }) => ({
      ...goal,
      order_index: membershipIndex,
    })),
    historicalGoals: context.historicalGoals,
  }
}

export function listCurrentGoals(taskID: string) {
  return resolveTaskGoalProjection(taskID).currentGoals
}

export function resolveGoalMembershipContextForProjectionArtifact(input: {
  taskID: string
  projectionArtifactLocator: EngineArtifactLocator
}): CurrentGoalMembershipContext {
  const artifact = parseGoalGraphProjectionArtifact(
    requireEngineArtifactByLocator({
      taskID: input.taskID,
      locator: input.projectionArtifactLocator,
    }),
  )
  return resolveGoalMembershipContext({
    taskID: input.taskID,
    projectionArtifact: artifact,
  })
}

/**
 * Resolve only immutable GoalGraph membership and current Goal identities.
 * Linked ContractGraph/fidelity bodies remain consumer-owned and are not read
 * through this boundary.
 */
export function resolveGoalMembershipForProjectionArtifact(input: {
  taskID: string
  projectionArtifactLocator: EngineArtifactLocator
}): CurrentGoalMembershipContext {
  const artifact = parseGoalGraphProjectionArtifact(
    requireEngineArtifactByLocator({
      taskID: input.taskID,
      locator: input.projectionArtifactLocator,
    }),
  )
  return resolveGoalMembershipContext({
    taskID: input.taskID,
    projectionArtifact: artifact,
    resolveContractGraph: false,
  })
}

export function requireCurrentGoalContext(input: { taskID: string; goalID: string }): {
  membership: CurrentGoalMembershipContext
  goal: CurrentGoalContext
} {
  const membership = resolveCurrentGoalMembershipContext(input.taskID)
  const goal = membership.goals.find((candidate) => candidate.goal.id === input.goalID)
  if (!goal) {
    throw new Error(`Goal ${input.goalID} is not a member of the current GoalGraph for Task ${input.taskID}`)
  }
  return { membership, goal }
}

/**
 * Validates immutable Delivery Slice revision subjects against the Task's
 * single current GoalGraph projection and returns their stable input order.
 */
export function assertCurrentDeliverySliceRevisionIDs(input: {
  taskID: string
  deliverySliceRevisionIDs: readonly string[]
  subject: string
}): string[] {
  const membership = resolveCurrentGoalMembershipContext(input.taskID)
  const currentRevisionIDs = new Set(membership.goals.map((candidate) => candidate.deliverySliceRevisionID))
  const missing = input.deliverySliceRevisionIDs.filter((revisionID) => !currentRevisionIDs.has(revisionID))
  if (missing.length > 0) {
    throw new Error(
      `${input.subject} Delivery Slice revisions are not current members of Task ${input.taskID}: ${[
        ...new Set(missing),
      ].join(", ")}`,
    )
  }
  return [...input.deliverySliceRevisionIDs]
}

export function listTaskRows(rows: TaskRow[]) {
  const sessionIDs = [...new Set(rows.map((row) => row.session_id).filter((item): item is string => !!item))]
  const projectIDs = [...new Set(rows.map((row) => row.project_id))]
  const sessions = new Map<string, string>()
  const projects = new Map<string, TaskProjectRow>()

  if (sessionIDs.length > 0) {
    const items = Database.use((db) =>
      db
        .select({ id: SessionTable.id, directory: SessionTable.directory })
        .from(SessionTable)
        .where(inArray(SessionTable.id, sessionIDs))
        .all(),
    )
    for (const item of items) {
      sessions.set(item.id, item.directory)
    }
  }

  if (projectIDs.length > 0) {
    const items = Database.use((db) =>
      db
        .select({ id: ProjectTable.id, name: ProjectTable.name, worktree: ProjectTable.worktree })
        .from(ProjectTable)
        .where(inArray(ProjectTable.id, projectIDs))
        .all(),
    )
    for (const item of items) {
      projects.set(item.id, {
        id: item.id,
        name: item.name ?? undefined,
        worktree: item.worktree,
      })
    }
  }

  return rows.map((task) => {
    const project = projects.get(task.project_id) ?? null
    return {
      task,
      directory: sessions.get(task.session_id ?? "") ?? project?.worktree ?? "",
      project,
    }
  })
}

type TaskListFilter = { query?: string; status?: string; limit?: number }
type GlobalTaskListFilter = TaskListFilter & {
  taskID?: string
  directory?: string
  cursor?: number
  cursorTaskID?: string
}

function readTaskPage(input: GlobalTaskListFilter, limit: number, projectID?: string): TaskRow[] {
  return Database.transaction((db) => {
    const query = input.query?.toLocaleLowerCase()
    const rows = db.select({ task: EngineTaskTable, updated: taskUpdatedTimeSql })
      .from(EngineTaskTable)
      .leftJoin(SessionTable, eq(EngineTaskTable.session_id, SessionTable.id))
      .where(and(
        projectID === undefined ? belongsToRegisteredProject(EngineTaskTable.project_id) : eq(EngineTaskTable.project_id, projectID),
        input.taskID ? eq(EngineTaskTable.id, input.taskID) : isNull(EngineTaskTable.time_archived),
        taskNotDeleted,
        sessionDirectoryFilterCondition(db, input.directory, projectID),
        input.cursor === undefined ? undefined : sql`(${taskUpdatedTimeSql}, ${EngineTaskTable.id}) < (${input.cursor}, ${input.cursorTaskID ?? ""})`,
      ))
      .orderBy(desc(taskUpdatedTimeSql), desc(EngineTaskTable.id))

    // Locale-aware title matching and live activity must precede the page limit.
    if (!query && !input.status) rows.limit(limit)
    const result: TaskRow[] = []
    for (const { task, updated } of rows.all()) {
      if (result.length === limit) break
      if (query && !task.title.toLocaleLowerCase().includes(query) && !task.request.toLocaleLowerCase().includes(query)) continue
      const row = taskWithActivity(db, task, updated)
      if (!input.status || row.activity_status === input.status) result.push(row)
    }
    return result
  })
}

export function listProjectTasks(projectID: string, filter: TaskListFilter = {}): TaskRow[] {
  return readTaskPage(filter, filter.limit ?? 50, projectID)
}

export function listGlobalTasks(filter: GlobalTaskListFilter = {}) {
  return listTaskRows(readTaskPage(filter, filter.limit ?? 100))
}

export function projectTaskActivityCounts(projectID: string) {
  return Database.transaction(db => {
    const tasks = db.select({ id: EngineTaskTable.id }).from(EngineTaskTable)
      .where(and(eq(EngineTaskTable.project_id, projectID), isNull(EngineTaskTable.time_archived), taskNotDeleted))
      .all()
    let running = 0
    for (const task of tasks) if (taskActivityInTransaction(db, task.id).activity_status === "running") running++
    return { total_tasks: tasks.length, running, inactive: tasks.length - running }
  })
}

export function projectGoalCounts(projectID: string) {
  return Database.transaction(db => {
    const tasks = db.selectDistinct({ id: EngineTaskTable.id }).from(EngineTaskTable)
      .innerJoin(EngineArtifactTable, eq(EngineArtifactTable.task_id, EngineTaskTable.id))
      .where(and(eq(EngineTaskTable.project_id, projectID), taskNotDeleted, eq(EngineArtifactTable.kind, "goal_graph_projection")))
      .all()
    const counts = { total_goals: 0, blocking: 0, advisory: 0 }
    for (const task of tasks) {
      for (const { goal } of resolveCurrentGoalMembershipContext(task.id).goals) {
        counts[goal.priority]++
        counts.total_goals++
      }
    }
    return counts
  })
}

export function listRecoverableTaskIDs(input?: { projectID?: string }): string[] {
  return Database.readSnapshot((db) => {
    const rows = db
      .select({ id: EngineTaskTable.id })
      .from(EngineTaskTable)
      .where(and(isNull(EngineTaskTable.time_archived), input?.projectID ? eq(EngineTaskTable.project_id, input.projectID) : belongsToRegisteredProject(EngineTaskTable.project_id)))
      .all()
    return rows
      .filter((row) => !taskDeletedInTransaction(db, row.id) && taskHasRecoverableWorkInTransaction(db, row.id))
      .map((row) => row.id)
  })
}

export function listInteractions(taskID: string) {
  return Database.use((db) => interactionRowsInTransaction(db, { taskIDs: [taskID] })
    .map((row) => projectInteractionRowInTransaction(db, row))
    .toSorted((left, right) => right.time_created - left.time_created || right.id.localeCompare(left.id)))
}

export function pendingInteractionCounts(taskIDs: readonly string[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>()
  Database.use((db) => {
    for (const entry of interactionRowsInTransaction(db, { taskIDs })) {
      const row = projectInteractionRowInTransaction(db, entry)
      if (row.status !== "pending") continue
      counts.set(row.task_id, (counts.get(row.task_id) ?? 0) + 1)
    }
  })
  return counts
}

export function listSnapshots(taskID: string) {
  return Database.use((db) =>
    db
      .select()
      .from(EngineProgressSnapshotTable)
      .where(eq(EngineProgressSnapshotTable.task_id, taskID))
      .orderBy(desc(EngineProgressSnapshotTable.time_created))
      .limit(20)
      .all(),
  )
}

export function viewTask(row: TaskRow, input?: { directory?: string }) {
  return {
    id: row.id,
    orderKey: timelineOrderKey({
      domain: "task",
      time: row.time_created,
      id: row.id,
    }),
    projectID: row.project_id,
    directory: input?.directory,
    sessionID: row.session_id ?? undefined,
    requestID: row.request_id ?? undefined,
    source: row.source,
    productPillar: row.product_pillar,
    title: row.title,
    request: row.request,
    status: row.activity_status,
    cancellation: pendingTaskCancellationProjection(row.id),
    priority: row.priority,
    packageRevisionBinding: requireTaskPackageRevisionBinding(row.id),
    budget: budgetModel(row.budget),
    metadata: row.metadata ?? undefined,
    attachments: row.attachments ?? undefined,
    time: {
      created: row.time_created,
      updated: row.time_updated,
      started: row.time_started,
      archived: row.time_archived ?? undefined,
    },
  }
}

export function viewTaskListTask(row: TaskRow, input?: { directory?: string }) {
  return {
    id: row.id,
    orderKey: timelineOrderKey({
      domain: "task",
      time: row.time_created,
      id: row.id,
    }),
    projectID: row.project_id,
    directory: input?.directory,
    sessionID: row.session_id ?? undefined,
    requestID: row.request_id ?? undefined,
    source: row.source,
    productPillar: row.product_pillar,
    title: row.title,
    status: row.activity_status,
    priority: row.priority,
    packageRevisionBinding: requireTaskPackageRevisionBinding(row.id),
    time: {
      created: row.time_created,
      updated: row.time_updated,
      started: row.time_started,
      archived: row.time_archived ?? undefined,
    },
  }
}

export function viewInteraction(row: InteractionRow) {
  return {
    id: row.id,
    taskID: row.task_id,
    orderKey: timelineOrderKey({
      domain: "interaction",
      time: row.time_created,
      id: row.id,
    }),
    ...(row.time_resolved
      ? {
          responseOrderKey: timelineInteractionResponseOrderKey({
            id: row.id,
            timeResolved: row.time_resolved,
          }),
        }
      : {}),
    sessionID: row.session_id ?? undefined,
    externalID: row.external_id,
    type: row.request_type,
    status: row.status,
    title: row.title,
    body: row.body,
    payload: row.payload ?? undefined,
    response: row.response ?? undefined,
    time: {
      created: row.time_created,
      updated: row.time_updated,
      resolved: row.time_resolved ?? undefined,
    },
  }
}

export function viewSnapshot(row: ProgressRow) {
  return {
    id: row.id,
    taskID: row.task_id,
    summary: row.summary,
    payload: row.payload ?? undefined,
    time: {
      created: row.time_created,
      updated: row.time_created,
    },
  }
}

function budgetModel(input?: EngineBudget | null) {
  if (!input) return undefined
  return {
    maxExecutorGroups: input.max_executor_groups,
  }
}
