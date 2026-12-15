import { ProjectTable } from "@/project/project.sql"
import { sessionDirectoryFilterCondition } from "@/session/directory-filter"
import { BusPublicationOutboxTable } from "@/bus/bus.sql"
import { PermissionLedgerTable } from "@/permission/permission.sql"
import { readPermissionRequestFacts, type PermissionRequestFacts } from "@/permission/ledger-facts"
import { permissionInteractionRequest } from "@/permission/interaction-projection"
import { isDeepStrictEqual } from "node:util"
import { SessionTable } from "@/session/session.sql"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { timelineInteractionResponseOrderKey, timelineOrderKey } from "@/timeline/order"
import {
  Database,
  NotFoundError,
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  sql,
} from "@/storage/db"
import type { SQL } from "@/storage/db"
import {
  EngineArtifactTable,
  EngineGoalTable,
  EngineInteractionRequestTable,
  EngineInteractionOutcomeTable,
  EngineProgressSnapshotTable,
  EngineTaskRootIngressTable,
  EngineTaskTable,
  type EngineBudget,
  type EngineArtifactKind,
  type EngineMetadata,
} from "./engine.sql"
import { pendingTaskCancellationProjection } from "./cancellation-projection"
import { isTaskStoppingInTransaction } from "./task-stop-fence"
import { taskActivityStatusInTransaction, taskHasRecoverableWorkInTransaction } from "./task-observation"
import { GoalWorkloadArtifactSchema, type GoalWorkloadArtifact } from "./goal-workload-types"
import { validateGoalWorkloadArtifactRelationalIntegrity } from "./goal-workload-relational-integrity"
import { RequirementSetArtifactPayloadSchema, type RequirementSet } from "@/requirements/types"
import {
  BuildFileObservation as SnapshotBuildFileObservation,
  type BuildFileObservation as SnapshotBuildFileObservationData,
} from "@/snapshot/types"
import {
  ArtifactReadLocatorSchema,
  type ArtifactReadLocator,
  type EngineArtifactLocator,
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

type PersistedTaskRow = typeof EngineTaskTable.$inferSelect
export type TaskRow = PersistedTaskRow & {
  /** Read-only runtime activity projections derived from live/persisted facts. */
  time_started: number
  time_updated: number
  activity_status: "running" | "inactive"
  stopping: boolean
}
export type GoalRow = typeof EngineGoalTable.$inferSelect
type PersistedInteractionRow = typeof EngineInteractionRequestTable.$inferSelect
export type InteractionRow = Omit<PersistedInteractionRow, "task_id" | "session_id" | "external_id" | "request_type" | "title" | "body" | "payload" | "time_created"> & {
  task_id: string
  session_id: string
  external_id: string
  request_type: import("./engine.sql").EngineInteractionType
  title: string
  body: string
  payload: EngineMetadata
  time_created: number
  status: import("./engine.sql").EngineInteractionStatus
  response: EngineMetadata | null
  time_resolved: number | null
  time_updated: number
}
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
export type BuildHostObservationRow = {
  id: string
  locator: EngineArtifactLocator
  task_id: string
  session_id: string | null
  final_message_id: string | null
  execution_mode: "current_project" | "managed_worktree"
  commit_ref: string | null
  published_commit_ref: string | null
  primary_base_commit_ref: string | null
  primary_terminal_commit_ref: string | null
  diff_base_ref: string | null
  diff_head_ref: string | null
  diffs: SnapshotBuildFileObservationData[]
  changed_files: string[]
  observed_artifact_locators: ArtifactReadLocator[]
  source_artifact_locators: ArtifactReadLocator[]
  time_created: number
  time_updated: number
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

function taskDeletionCondition(taskID: string | SQL) {
  return and(
    eq(ProtocolEventTable.aggregate_type, "task"),
    eq(ProtocolEventTable.aggregate_id, taskID),
    eq(ProtocolEventTable.type, "task.deleted"),
  )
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
  return {
    ...row,
    time_started: row.time_created,
    time_updated: activity.updated,
    activity_status: taskActivityStatusInTransaction(db, row.id),
    stopping: isTaskStoppingInTransaction(db, row.id),
  }
}

export function projectTaskRowsInTransaction(db: Database.TxOrDb, rows: readonly PersistedTaskRow[]): TaskRow[] {
  return rows.filter((row) => !taskDeletedInTransaction(db, row.id)).map((row) => projectTaskRowInTransaction(db, row))
}

// Resolve a task into the set of session IDs that belong to it (root +
// orchestrator + every nested executor / sub-agent session). Memory rows are
// keyed by session_id, so to surface "task context" the panel must collect
// every session under the task tree. Returns an empty array when the task
// has no root session (deleted task / dangling FK), which collapses any
// downstream filter to "this task contributed nothing yet".
export function sessionIDsForTask(taskID: string): string[] {
  return Database.use((db) =>
    db
      .all<{ id: string }>(
        sql`
        WITH RECURSIVE session_tree(id) AS (
          SELECT session_id FROM engine_task WHERE id = ${taskID}
          UNION ALL
          SELECT s.id FROM session s JOIN session_tree st ON s.parent_id = st.id
        )
        SELECT id FROM session_tree WHERE id IS NOT NULL
      `,
      )
      .map((row) => row.id),
  )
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

function missionTaskConditions(input: { projectID: string; missionID: string; sessionID: string }) {
  return [
    eq(EngineTaskTable.project_id, input.projectID),
    eq(EngineTaskTable.source, "mission"),
    sql`json_extract(${EngineTaskTable.metadata}, '$.actor') = 'mission'`,
    sql`json_extract(${EngineTaskTable.metadata}, '$.mission.id') = ${input.missionID}`,
    sql`json_extract(${EngineTaskTable.metadata}, '$.mission.session_id') = ${input.sessionID}`,
  ] as const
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
): string[] {
  if (!Number.isSafeInteger(input.limit) || input.limit <= 0 || input.limit > 64) {
    throw new Error("Active Mission Task page limit must be between 1 and 64")
  }
  const rows = db
    .select({ id: EngineTaskTable.id })
    .from(EngineTaskTable)
    .where(
      and(
        ...missionTaskConditions(input),
        isNull(EngineTaskTable.time_archived),
        ...(input.afterTaskID ? [gt(EngineTaskTable.id, input.afterTaskID)] : []),
      ),
    )
    .orderBy(EngineTaskTable.id)
    .all()
  const active: string[] = []
  for (const row of rows) {
    if (taskDeletedInTransaction(db, row.id)) continue
    if (taskActivityStatusInTransaction(db, row.id) !== "running") continue
    active.push(row.id)
    if (active.length >= input.limit) break
  }
  return active
}

export function findActiveMissionTaskIDInTransaction(
  db: Database.TxOrDb,
  input: { projectID: string; missionID: string; sessionID: string },
): string | undefined {
  return listActiveMissionTaskIDsPageInTransaction(db, { ...input, limit: 1 })[0]
}

/** Archived roots still belong to the Mission. Scope reads need no runtime projection. */
export function listMissionTaskRoots(input: { projectID: string; missionID: string; sessionID: string }) {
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
      sql`NOT EXISTS (SELECT 1 FROM ${ProtocolEventTable} WHERE ${taskDeletionCondition(sql`${EngineTaskTable.id}`)})`,
    ))
    .orderBy(desc(EngineTaskTable.time_created), desc(EngineTaskTable.id))
    .all())
}

export function listMissionTasks(input: { projectID: string; missionID: string; sessionID: string }): TaskRow[] {
  return Database.use((db) => projectTaskRowsInTransaction(db, db
      .select()
      .from(EngineTaskTable)
      .where(and(...missionTaskConditions(input), isNull(EngineTaskTable.time_archived)))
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

export function findInteraction(interactionID: string) {
  return Database.use((db) => {
    const row = db.select().from(EngineInteractionRequestTable).where(eq(EngineInteractionRequestTable.id, interactionID)).get()
    return row ? projectInteractionRowInTransaction(db, row) : undefined
  })
}

export function findInteractionByExternal(externalID: string) {
  return Database.use((db) => {
    const row = db
      .select({ interaction: EngineInteractionRequestTable })
      .from(EngineInteractionRequestTable)
      .leftJoin(BusPublicationOutboxTable, and(eq(EngineInteractionRequestTable.source_kind, "bus_question"), eq(BusPublicationOutboxTable.occurrence_id, EngineInteractionRequestTable.source_id)))
      .leftJoin(PermissionLedgerTable, and(eq(EngineInteractionRequestTable.source_kind, "permission_request"), eq(PermissionLedgerTable.id, EngineInteractionRequestTable.source_id)))
      .where(sql`COALESCE(${EngineInteractionRequestTable.external_id}, json_extract(${BusPublicationOutboxTable.properties}, '$.id'), ${PermissionLedgerTable.request_id}) = ${externalID}`)
      .get()
    return row ? projectInteractionRowInTransaction(db, row.interaction) : undefined
  })
}

/** The request event owns both direct and source-backed interactions.
 * Only a live Project scan needs mutable Task membership. */
export function interactionRowsInTransaction(
  db: Database.TxOrDb,
  scope: { taskIDs: readonly string[] } | { projectID: string; after?: string; limit?: number },
): PersistedInteractionRow[] {
  if ("taskIDs" in scope && scope.taskIDs.length === 0) return []
  const owners = "taskIDs" in scope
    ? inArray(ProtocolEventTable.aggregate_id, [...new Set(scope.taskIDs)])
    : inArray(ProtocolEventTable.aggregate_id, db.select({ id: EngineTaskTable.id })
        .from(EngineTaskTable).where(eq(EngineTaskTable.project_id, scope.projectID)))
  const query = db.select({ interaction: EngineInteractionRequestTable })
    .from(EngineInteractionRequestTable)
    .innerJoin(ProtocolEventTable, and(
      eq(ProtocolEventTable.type, "interaction.requested"),
      eq(ProtocolEventTable.aggregate_type, "task"),
      eq(ProtocolEventTable.interaction_id, EngineInteractionRequestTable.id),
      owners,
    ))
    .where("after" in scope && scope.after ? gt(EngineInteractionRequestTable.id, scope.after) : undefined)
    .orderBy(asc(EngineInteractionRequestTable.id))
  const rows = "limit" in scope && scope.limit !== undefined ? query.limit(scope.limit).all() : query.all()
  return rows.map(({ interaction }) => interaction)
}

function automaticPermissionReply(db: Database.TxOrDb, facts: PermissionRequestFacts) {
  const { request, authority } = facts
  if (!authority || authority.event_type === "cancelled" || authority.event_type === "stale") return false
  // A saved-grant capture is intrinsically automatic, including historical
  // captures without a reply publication. Other decisions require the receipt.
  if (facts.autoReply) return true
  const reply = BusPublicationOutboxTable
  return Boolean(db.select({ id: reply.occurrence_id }).from(reply).where(and(
    eq(reply.project_id, request.projectID),
    sql`${reply.event_type} = 'permission.replied'`,
    sql`json_type(${reply.properties}, '$.autoReply') = 'true'`,
    sql`json_extract(${reply.properties}, '$.requestID') = ${request.id}`,
    sql`json_extract(${reply.properties}, '$.sessionID') = ${request.sessionID}`,
    sql`json_extract(${reply.properties}, '$.decision') = ${facts.decision}`,
    sql`json_extract(${reply.properties}, '$.actorID') = ${authority.actor_id}`,
    sql`json_type(${reply.properties}, '$.userInput') IS NULL`,
  )).get())
}

export function projectInteractionRowInTransaction(db: Database.TxOrDb, row: PersistedInteractionRow): InteractionRow {
  const ownerEvents = db
    .select({ aggregateType: ProtocolEventTable.aggregate_type, aggregateID: ProtocolEventTable.aggregate_id })
    .from(ProtocolEventTable)
    .where(and(eq(ProtocolEventTable.type, "interaction.requested"), eq(ProtocolEventTable.interaction_id, row.id)))
    .limit(2)
    .all()
  if (ownerEvents.length !== 1 || ownerEvents[0]?.aggregateType !== "task") {
    throw new Error(`Interaction ${row.id} has no exact immutable Task owner event`)
  }
  const taskID = ownerEvents[0].aggregateID
  if (row.task_id !== null && row.task_id !== taskID) {
    throw new Error(`Interaction ${row.id} Task correlation changed from its immutable owner event`)
  }
  const source = row.source_kind === "bus_question" && row.source_id
    ? db.select().from(BusPublicationOutboxTable).where(eq(BusPublicationOutboxTable.occurrence_id, row.source_id)).get()
    : undefined
  const properties = source?.properties && typeof source.properties === "object" && !Array.isArray(source.properties)
    ? source.properties as Record<string, unknown>
    : undefined
  let request = row.source_id ? undefined : {
    sessionID: row.session_id,
    externalID: row.external_id,
    requestType: row.request_type,
    title: row.title,
    body: row.body,
    payload: row.payload,
    timeCreated: row.time_created,
  }
  if (source?.event_type === "question.asked" && properties) {
    const questions = Array.isArray(properties.questions) ? properties.questions as Array<Record<string, unknown>> : []
    const title = questions.map((item) => typeof item.header === "string" ? item.header : "").filter(Boolean).join(" / ") || "Question"
    request = {
      sessionID: typeof properties.sessionID === "string" ? properties.sessionID : null,
      externalID: typeof properties.id === "string" ? properties.id : null,
      requestType: "question",
      title,
      body: questions.map((item) => typeof item.question === "string" ? item.question : "").join("\n\n"),
      payload: {
        questions: properties.questions,
        tool: properties.tool,
        ...(properties.automatic ? { automatic: properties.automatic } : {}),
        ...(properties.expiry ? { expiry: properties.expiry } : {}),
      },
      timeCreated: typeof properties.timeCreated === "number" ? properties.timeCreated : null,
    }
  }
  const permission = row.source_kind === "permission_request" && row.source_id
    ? db.select().from(PermissionLedgerTable).where(and(
        eq(PermissionLedgerTable.id, row.source_id),
        eq(PermissionLedgerTable.event_type, "requested"),
      )).get()
    : undefined
  const permissionFacts = permission ? readPermissionRequestFacts(db, permission.request_id) : undefined
  if (permission && !permissionFacts) throw new Error(`Interaction ${row.id} has no canonical Permission request`)
  if (permissionFacts) {
    request = permissionInteractionRequest(permissionFacts.request)
  }
  if (!request?.sessionID || !request.externalID || !request.requestType || !request.title || request.body === null || !request.payload || !request.timeCreated) {
    throw new Error(`Interaction ${row.id} has incomplete immutable request authority`)
  }
  const exactTaskID = taskID
  const outcome = db.select().from(EngineInteractionOutcomeTable)
    .where(eq(EngineInteractionOutcomeTable.interaction_id, row.id)).get()
  const outcomeSource = outcome?.source_occurrence_id
    ? db.select().from(BusPublicationOutboxTable)
        .where(eq(BusPublicationOutboxTable.occurrence_id, outcome.source_occurrence_id)).get()
    : undefined
  if (outcome?.source_occurrence_id && !outcomeSource) {
    throw new Error(`Interaction ${row.id} references missing terminal Question occurrence ${outcome.source_occurrence_id}`)
  }
  const outcomeProperties = outcomeSource?.properties && typeof outcomeSource.properties === "object" && !Array.isArray(outcomeSource.properties)
    ? outcomeSource.properties as Record<string, unknown>
    : undefined
  if (outcomeSource && (
    !outcomeProperties ||
    outcomeProperties.requestID !== request.externalID ||
    outcomeProperties.sessionID !== request.sessionID
  )) {
    throw new Error(`Interaction ${row.id} terminal Question occurrence changed causal identity`)
  }
  const sourcedOutcome = outcomeSource ? (() => {
    const timeResolved = outcomeProperties!.timeResolved
    if (!Number.isSafeInteger(timeResolved) || Number(timeResolved) <= 0) {
      throw new Error(`Interaction ${row.id} terminal Question occurrence has no exact resolution time`)
    }
    if (outcomeSource.event_type === "question.replied") {
      return {
        status: "answered" as const,
        response: {
          answers: outcomeProperties!.answers,
          ...(outcomeProperties!.automatic === true ? { auto_reply: true } : {}),
        },
        timeResolved: Number(timeResolved),
      }
    }
    if (outcomeSource.event_type === "question.rejected") {
      return { status: "rejected" as const, response: { origin: outcomeProperties!.origin }, timeResolved: Number(timeResolved) }
    }
    if (outcomeSource.event_type === "question.expired") {
      return {
        status: "expired" as const,
        response: { origin: outcomeProperties!.origin, time_expires: outcomeProperties!.timeExpires },
        timeResolved: Number(timeResolved),
      }
    }
    if (outcomeSource.event_type === "question.abandoned") {
      return { status: "expired" as const, response: { origin: "infrastructure" }, timeResolved: Number(timeResolved) }
    }
    throw new Error(`Interaction ${row.id} references non-terminal Question occurrence ${outcomeSource.event_type}`)
  })() : undefined
  const permissionDecision = permissionFacts?.authority
  if (permissionDecision && outcome) throw new Error(`Permission Interaction ${row.id} has duplicate terminal authorities`)
  const permissionRejected = permissionDecision && ["denied", "cancelled", "stale"].includes(permissionDecision.event_type)
  return {
    ...row,
    task_id: exactTaskID,
    session_id: request.sessionID,
    external_id: request.externalID,
    request_type: request.requestType,
    title: request.title,
    body: request.body,
    payload: request.payload,
    time_created: request.timeCreated,
    status: permissionDecision ? (permissionRejected ? "rejected" : "answered") : (sourcedOutcome?.status ?? outcome?.outcome ?? "pending"),
    response: permissionDecision ? { decision: permissionFacts!.decision,
      ...(automaticPermissionReply(db, permissionFacts!) ? { auto_reply: true } : {}),
      ...(permissionDecision.event_type === "cancelled" || permissionDecision.event_type === "stale"
        ? { termination: {
            status: permissionDecision.event_type,
            ledgerEventID: permissionDecision.id,
            reason: permissionDecision.reason,
          } }
        : {}),
    } : (sourcedOutcome?.response ?? outcome?.response ?? null),
    time_resolved: permissionDecision?.time_created ?? sourcedOutcome?.timeResolved ?? outcome?.time_created ?? null,
    time_updated: permissionDecision?.time_created ?? sourcedOutcome?.timeResolved ?? outcome?.time_created ?? request.timeCreated,
  }
}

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

function taskRows(rows: TaskRow[]) {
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

export function listTaskRows(rows: TaskRow[]) {
  return taskRows(rows)
}

export function listProjectTasks(projectID: string, limit = 50): TaskRow[] {
  return Database.use((db) =>
    projectTaskRowsInTransaction(
      db,
      db.select().from(EngineTaskTable)
        .where(and(eq(EngineTaskTable.project_id, projectID), isNull(EngineTaskTable.time_archived)))
        .orderBy(desc(EngineTaskTable.time_created), desc(EngineTaskTable.id))
        .all(),
    ).toSorted((a, b) => b.time_updated - a.time_updated || b.id.localeCompare(a.id)).slice(0, limit),
  )
}

export function listRecoverableTaskIDs(input?: { projectID?: string }): string[] {
  return Database.use((db) => {
    const rows = db
      .select({ id: EngineTaskTable.id })
      .from(EngineTaskTable)
      .where(and(isNull(EngineTaskTable.time_archived), ...(input?.projectID ? [eq(EngineTaskTable.project_id, input.projectID)] : [])))
      .all()
    return rows
      .filter((row) => !taskDeletedInTransaction(db, row.id) && taskHasRecoverableWorkInTransaction(db, row.id))
      .map((row) => row.id)
  })
}

function matchesTaskStatus(task: TaskRow, status: string): boolean {
  return task.activity_status === status
}

/** 按关键词和/或状态搜索 project 内的 task. */
export function searchProjectTasks(projectID: string, opts: { query?: string; status?: string; limit?: number }): TaskRow[] {
  const query = opts.query?.toLocaleLowerCase()
  return listProjectTasks(projectID, Number.MAX_SAFE_INTEGER)
    .filter((task) => !opts.status || matchesTaskStatus(task, opts.status))
    .filter((task) => !query || task.title.toLocaleLowerCase().includes(query))
    .slice(0, opts.limit ?? 50)
}

export function listGlobalTasks(input?: {
  taskID?: string
  directory?: string
  cursor?: number
  cursorTaskID?: string
  query?: string
  status?: string
  limit?: number
}) {
  const rows = Database.transaction((db) => {
    const persisted = db.select({ task: EngineTaskTable, directory: SessionTable.directory })
      .from(EngineTaskTable)
      .leftJoin(SessionTable, eq(EngineTaskTable.session_id, SessionTable.id))
      .where(and(
        input?.taskID ? eq(EngineTaskTable.id, input.taskID) : isNull(EngineTaskTable.time_archived),
        sessionDirectoryFilterCondition(db, input?.directory),
      ))
      .all()
      .filter((item) => !taskDeletedInTransaction(db, item.task.id))
      .map((item) => projectTaskRowInTransaction(db, item.task))
    const query = input?.query?.toLocaleLowerCase()
    return persisted
      .filter((task) => !input?.status || matchesTaskStatus(task, input.status))
      .filter((task) => !query || task.title.toLocaleLowerCase().includes(query))
      .filter((task) => {
        if (input?.cursor === undefined) return true
        if (task.time_updated < input.cursor) return true
        return task.time_updated === input.cursor && Boolean(input.cursorTaskID && task.id < input.cursorTaskID)
      })
      .toSorted((a, b) => b.time_updated - a.time_updated || b.id.localeCompare(a.id))
      .slice(0, input?.limit ?? 100)
  })
  return taskRows(rows)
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

export function viewBuildHostObservationArtifact(
  row: typeof EngineArtifactTable.$inferSelect,
): BuildHostObservationRow {
  const payload = (row.payload ?? {}) as {
    task_id?: string
    session_id?: string | null
    final_message_id?: string | null
    execution_mode?: unknown
    contribution_commit_ref?: unknown
    published_commit_ref?: unknown
    primary_base_commit_ref?: unknown
    primary_terminal_commit_ref?: unknown
    diff_base_ref?: unknown
    diff_head_ref?: unknown
    diffs?: unknown
    observed_artifact_locators?: unknown
    source_artifact_locators?: unknown
  }
  const diffs = SnapshotBuildFileObservation.array().parse(payload.diffs ?? [])
  const changedFiles = diffs.map((diff) => diff.file)
  return {
    id: row.id,
    locator: {
      source: "engine_artifact",
      artifact_id: row.id,
      catalog_revision: row.catalog_revision,
      expected_sha256: row.payload_sha256,
    },
    task_id: payload.task_id ?? row.task_id,
    session_id: payload.session_id ?? null,
    final_message_id: payload.final_message_id ?? null,
    execution_mode: payload.execution_mode === "managed_worktree" ? "managed_worktree" : "current_project",
    commit_ref:
      typeof payload.contribution_commit_ref === "string" && payload.contribution_commit_ref.trim()
        ? payload.contribution_commit_ref
        : null,
    published_commit_ref: typeof payload.published_commit_ref === "string" ? payload.published_commit_ref : null,
    primary_base_commit_ref:
      typeof payload.primary_base_commit_ref === "string" ? payload.primary_base_commit_ref : null,
    primary_terminal_commit_ref:
      typeof payload.primary_terminal_commit_ref === "string" ? payload.primary_terminal_commit_ref : null,
    diff_base_ref: typeof payload.diff_base_ref === "string" ? payload.diff_base_ref : null,
    diff_head_ref: typeof payload.diff_head_ref === "string" ? payload.diff_head_ref : null,
    diffs,
    changed_files: changedFiles,
    observed_artifact_locators: ArtifactReadLocatorSchema.array().parse(payload.observed_artifact_locators ?? []),
    source_artifact_locators: ArtifactReadLocatorSchema.array().parse(payload.source_artifact_locators ?? []),
    time_created: row.time_created,
    time_updated: row.time_updated,
  }
}

function stringArrayFromUnknown(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
}

function changedFilePathsFromObservation(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (typeof item === "string" && item.trim()) return [item.trim()]
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const path = (item as Record<string, unknown>).path
      if (typeof path === "string" && path.trim()) return [path.trim()]
    }
    return []
  })
}
