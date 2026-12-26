import { Database, and, desc, eq, sql } from "@/storage/db"
import { EngineArtifactTable } from "./engine.sql"
import { GoalWorkloadArtifactSchema, type GoalWorkloadArtifact } from "./goal-workload-types"
import { validateGoalWorkloadArtifactRelationalIntegrity } from "./goal-workload-relational-integrity"
import { RequirementSetArtifactPayloadSchema } from "@/requirements/types"
import {
  ArchitectContractGraphArtifactPayloadSchema,
  type ArchitectContractGraphArtifactPayload,
} from "./architect-contract-graph-artifact"
import { GoalGraphProjectionArtifactPayloadSchema, type GoalGraphProjectionArtifactPayload } from "./goal-graph-projection"
import { assertEngineArtifactPayloadIdentity } from "./artifact-catalog-metadata"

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
