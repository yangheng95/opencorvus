import { Database, and, eq, sql } from "@/storage/db"
import { EngineArtifactTable, EngineTaskRootIngressTable } from "./engine.sql"
import { latestTaskIngressInTransaction } from "./task-stop-fence"

/** Automatic continuations, recovery and retry never grant another budget. */
export const TASK_INFRASTRUCTURE_INGRESS_BUDGET = 5

export function infrastructureRoundInTransaction(db: Database.TxOrDb, taskID: string) {
  const ingress = EngineTaskRootIngressTable
  return latestTaskIngressInTransaction(
    db,
    taskID,
    sql`(
    ${ingress.source} = 'task' OR (
      ${ingress.source} = 'message' AND EXISTS (
        SELECT 1 FROM message m WHERE m.id=${ingress.source_id}
          AND json_extract(m.data, '$.extra.task_root_message.kind') IN ('operator','mission')
      )
    ) OR (
      ${ingress.source} = 'engine_artifact' AND EXISTS (
        SELECT 1 FROM engine_artifact a WHERE a.id=${ingress.source_id}
          AND a.task_id=${taskID} AND a.kind='agent_coordination_request'
          AND json_extract(a.payload, '$.origin')='operator_steer'
      )
    )
  )`,
  )
}

export function countInfrastructureFailureIngressesInTransaction(
  db: Database.TxOrDb,
  taskID: string,
  round: ReturnType<typeof infrastructureRoundInTransaction>,
): number {
  return db
    .select({ count: sql<number>`count(*)` })
    .from(EngineTaskRootIngressTable)
    .innerJoin(
      EngineArtifactTable,
      and(
        eq(EngineArtifactTable.id, EngineTaskRootIngressTable.source_id),
        eq(EngineArtifactTable.kind, "task-infrastructure-error"),
      ),
    )
    .where(
      and(
        eq(EngineTaskRootIngressTable.task_id, taskID),
        round &&
          sql`(${EngineTaskRootIngressTable.execution_epoch}, ${EngineTaskRootIngressTable.sequence}) >
          (${round.epoch}, ${round.sequence})`,
        eq(EngineTaskRootIngressTable.source, "engine_artifact"),
        sql`json_extract(${EngineArtifactTable.payload}, '$.context.dispatchID') IS NOT NULL`,
        sql`json_extract(${EngineArtifactTable.payload}, '$.operation') IS NOT NULL`,
        sql`json_extract(${EngineArtifactTable.payload}, '$.reason') IS NOT NULL`,
      ),
    )
    .get()!.count
}
