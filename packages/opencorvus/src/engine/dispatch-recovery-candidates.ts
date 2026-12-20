import { isDeepStrictEqual } from "node:util"
import { projectToolPartInTransaction } from "@/session/tool-part-facts"
import { rawToolResultOutput } from "@/session/tool-result-normalization"
import { ToolPartRequestTable } from "@/session/session.sql"
import { Database, and, asc, eq, gt, or, sql } from "@/storage/db"
import { dispatchLineageRow, type DispatchLineageRow } from "./dispatch-lineage-facts"
import { EngineArtifactTable } from "./engine.sql"
import { dispatchCoveredByStop } from "./task-stop-fence"

export const MAX_DISPATCH_RECOVERY_PAGE_SIZE = 64

export type DispatchRecoveryQueryStage =
  | "lineages"
  | "dispositions"
  | "settlement-deliveries"
  | "lifecycle-deliveries"
  | "collection-deliveries"
  | "execution-occurrences"

export type DispatchRecoveryQueryObserver = (stage: DispatchRecoveryQueryStage, rowCount: number) => void

export type DispatchRecoveryExecutionOccurrenceFact = {
  taskID: string
  executionEpoch: number
  currentEpoch: number | null
  boundaryRequested: number
  deleted: number
}

export type DispatchRecoveryDescriptor = { taskID: string; sessionID: string; dispatchID: string }

const dispatchPairKey = (taskID: string, dispatchID: string) => `${taskID}\0${dispatchID}`
const dispatchDescriptorKey = (input: DispatchRecoveryDescriptor) =>
  `${input.taskID}\0${input.sessionID}\0${input.dispatchID}`

function dispatchRecoveryRequestedValues(descriptors: readonly DispatchRecoveryDescriptor[]) {
  return sql.join(
    descriptors.map((descriptor) => sql`(${descriptor.taskID}, ${descriptor.sessionID}, ${descriptor.dispatchID})`),
    sql`, `,
  )
}

function dispatchRecoveryDispositionQuery(descriptors: readonly DispatchRecoveryDescriptor[]) {
  const requested = dispatchRecoveryRequestedValues(descriptors)
  return sql`
    WITH requested(task_id, session_id, dispatch_id) AS (VALUES ${requested})
    SELECT requested.task_id AS taskID, requested.dispatch_id AS dispatchID
    FROM requested
    WHERE EXISTS (
      SELECT 1
      FROM engine_artifact AS disposition
      WHERE disposition.task_id=requested.task_id
        AND disposition.kind='dispatch_delivery_disposition'
        AND json_extract(disposition.payload, '$.dispatch_id')=requested.dispatch_id
    )
  `
}

function dispatchRecoverySettlementDeliveryQuery(descriptors: readonly DispatchRecoveryDescriptor[]) {
  const requested = dispatchRecoveryRequestedValues(descriptors)
  return sql`
    WITH requested(task_id, session_id, dispatch_id) AS (VALUES ${requested})
    SELECT requested.task_id AS taskID, requested.dispatch_id AS dispatchID
    FROM requested
    WHERE EXISTS (
      SELECT 1
      FROM engine_artifact AS settlement
      WHERE settlement.task_id=requested.task_id
        AND settlement.kind='dispatch_settlement'
        AND json_extract(settlement.payload, '$.dispatch_id')=requested.dispatch_id
        AND (
          EXISTS (
            SELECT 1
            FROM engine_task_root_ingress AS ingress
            WHERE ingress.task_id=settlement.task_id
              AND ingress.source='engine_artifact'
              AND ingress.source_id=settlement.id
          )
          OR EXISTS (
            SELECT 1
            FROM engine_task_root_ingress AS ingress
            WHERE ingress.task_id=settlement.task_id
              AND ingress.source='engine_artifact'
              AND ingress.source_id=json_extract(
                settlement.payload,
                '$.outcome.infrastructure_error.artifact_id'
              )
          )
        )
    )
  `
}

function dispatchRecoveryLifecycleDeliveryQuery(descriptors: readonly DispatchRecoveryDescriptor[]) {
  const requested = dispatchRecoveryRequestedValues(descriptors)
  return sql`
    WITH requested(task_id, session_id, dispatch_id) AS (VALUES ${requested})
    SELECT requested.task_id AS taskID, requested.dispatch_id AS dispatchID
    FROM requested
    WHERE EXISTS (
      SELECT 1
      FROM worker_turn_descriptor AS descriptor
      WHERE descriptor.task_id=requested.task_id
        AND descriptor.session_id=requested.session_id
        AND json_extract(descriptor.payload, '$.dispatchTurn.current_dispatch_id')=requested.dispatch_id
        AND EXISTS (
          SELECT 1
          FROM protocol_event AS lifecycle
          WHERE lifecycle.type='agent.execution.lifecycle'
            AND lifecycle.aggregate_type='task'
            AND lifecycle.aggregate_id=descriptor.task_id
            AND lifecycle.session_id=descriptor.session_id
            AND json_extract(lifecycle.payload, '$.inputMessageID')
              = json_extract(descriptor.payload, '$.messageAuthority.user_message_id')
            AND json_extract(lifecycle.payload, '$.status.type')='terminal'
            AND EXISTS (
              SELECT 1
              FROM engine_task_root_ingress AS ingress
              WHERE ingress.task_id=descriptor.task_id
                AND ingress.source='protocol_event'
                AND ingress.source_id=lifecycle.id
            )
        )
    )
  `
}

function dispatchRecoveryCollectionDeliveryQuery(descriptors: readonly DispatchRecoveryDescriptor[]) {
  const requested = dispatchRecoveryRequestedValues(descriptors)
  return sql`
    WITH requested(task_id, session_id, dispatch_id) AS (VALUES ${requested})
    SELECT requested.task_id AS taskID, requested.dispatch_id AS dispatchID
    FROM requested
    JOIN engine_artifact AS current_lineage
      ON current_lineage.task_id=requested.task_id
      AND current_lineage.kind='dispatch_lineage'
      AND json_extract(current_lineage.payload, '$.dispatch_id')=requested.dispatch_id
      AND json_extract(current_lineage.payload, '$.child_session_id')=requested.session_id
      AND json_extract(current_lineage.payload, '$.tool_name')='dispatch_agents'
    JOIN tool_part_request AS outer_request
      ON outer_request.id=json_extract(current_lineage.payload, '$.tool_part_id')
      AND COALESCE(json_extract(outer_request.data, '$.input.join_mode'), 'all')='all'
    WHERE EXISTS (
      SELECT 1
      FROM engine_artifact AS sibling_lineage
      WHERE sibling_lineage.task_id=current_lineage.task_id
        AND sibling_lineage.kind='dispatch_lineage'
        AND json_extract(sibling_lineage.payload, '$.tool_name')='dispatch_agents'
        AND json_extract(sibling_lineage.payload, '$.execution_epoch')
          = json_extract(current_lineage.payload, '$.execution_epoch')
        AND json_extract(sibling_lineage.payload, '$.orchestrator_session_id')
          = json_extract(current_lineage.payload, '$.orchestrator_session_id')
        AND json_extract(sibling_lineage.payload, '$.orchestrator_message_id')
          = json_extract(current_lineage.payload, '$.orchestrator_message_id')
        AND json_extract(sibling_lineage.payload, '$.tool_part_id')
          = json_extract(current_lineage.payload, '$.tool_part_id')
        AND json_extract(sibling_lineage.payload, '$.tool_call_id')
          = json_extract(current_lineage.payload, '$.tool_call_id')
        AND (
          EXISTS (
            SELECT 1
            FROM worker_turn_descriptor AS descriptor
            JOIN protocol_event AS lifecycle
              ON lifecycle.type='agent.execution.lifecycle'
              AND lifecycle.aggregate_type='task'
              AND lifecycle.aggregate_id=sibling_lineage.task_id
              AND lifecycle.session_id=json_extract(sibling_lineage.payload, '$.child_session_id')
              AND json_extract(lifecycle.payload, '$.inputMessageID')
                = json_extract(descriptor.payload, '$.messageAuthority.user_message_id')
              AND json_extract(lifecycle.payload, '$.status.type')='terminal'
            JOIN engine_task_root_ingress AS ingress
              ON ingress.task_id=sibling_lineage.task_id
              AND ingress.source='protocol_event'
              AND ingress.source_id=lifecycle.id
            WHERE descriptor.task_id=sibling_lineage.task_id
              AND descriptor.session_id=json_extract(sibling_lineage.payload, '$.child_session_id')
              AND json_extract(descriptor.payload, '$.dispatchTurn.current_dispatch_id')
                = json_extract(sibling_lineage.payload, '$.dispatch_id')
          )
          OR EXISTS (
            SELECT 1
            FROM engine_artifact AS settlement
            JOIN engine_task_root_ingress AS ingress
              ON ingress.task_id=settlement.task_id
              AND ingress.source='engine_artifact'
              AND ingress.source_id IN (
                settlement.id,
                json_extract(settlement.payload, '$.outcome.infrastructure_error.artifact_id')
              )
            WHERE settlement.task_id=sibling_lineage.task_id
              AND settlement.kind='dispatch_settlement'
              AND json_extract(settlement.payload, '$.dispatch_id')
                = json_extract(sibling_lineage.payload, '$.dispatch_id')
          )
          OR EXISTS (
            SELECT 1
            FROM engine_artifact AS disposition
            WHERE disposition.task_id=sibling_lineage.task_id
              AND disposition.kind='dispatch_delivery_disposition'
              AND json_extract(disposition.payload, '$.dispatch_id')
                = json_extract(sibling_lineage.payload, '$.dispatch_id')
          )
        )
    )
  `
}

function dispatchRecoveryExecutionOccurrenceQuery(lineages: readonly DispatchLineageRow[]) {
  const occurrences = [
    ...new Map(
      lineages.map((lineage) => [
        `${lineage.taskID}\0${lineage.payload.execution_epoch}`,
        { taskID: lineage.taskID, executionEpoch: lineage.payload.execution_epoch },
      ]),
    ).values(),
  ]
  if (occurrences.length === 0) return undefined
  const requested = sql.join(
    occurrences.map((occurrence) => sql`(${occurrence.taskID}, ${occurrence.executionEpoch})`),
    sql`, `,
  )
  return sql`
    WITH requested(task_id, execution_epoch) AS (VALUES ${requested})
    SELECT
      requested.task_id AS taskID,
      requested.execution_epoch AS executionEpoch,
      COALESCE(
        (
          SELECT MAX(ingress.execution_epoch)
          FROM engine_task_root_ingress AS ingress
          WHERE ingress.task_id=requested.task_id
        ),
        1
      ) AS currentEpoch,
      EXISTS (
        SELECT 1
        FROM protocol_event AS pending_stop
        WHERE pending_stop.aggregate_type='task'
          AND pending_stop.aggregate_id=requested.task_id
          AND pending_stop.type='task.stop.requested'
          AND NOT EXISTS (
            SELECT 1
            FROM protocol_event AS settled_stop
            WHERE settled_stop.aggregate_type='task'
              AND settled_stop.aggregate_id=requested.task_id
              AND settled_stop.type='task.stop.settled'
              AND settled_stop.causation_id=pending_stop.id
          )
      ) AS boundaryRequested,
      EXISTS (
        SELECT 1
        FROM protocol_event AS deleted
        WHERE deleted.aggregate_type='task'
          AND deleted.aggregate_id=requested.task_id
          AND deleted.type='task.deleted'
      ) AS deleted
    FROM requested
  `
}

function dispatchRecoveryExecutionOccurrencesInTransaction(
  db: Database.TxOrDb,
  lineages: readonly DispatchLineageRow[],
): DispatchRecoveryExecutionOccurrenceFact[] {
  const query = dispatchRecoveryExecutionOccurrenceQuery(lineages)
  return query ? db.all<DispatchRecoveryExecutionOccurrenceFact>(query) : []
}

// Before Worker acceptance the original Tool can return the final failure
// directly. Only its exact immutable outcome discharges that obligation.
function preparationDeliveredInTool(db: Database.TxOrDb, lineage: DispatchLineageRow) {
  const payload = lineage.payload
  const row = db
    .select({ payload: EngineArtifactTable.payload })
    .from(EngineArtifactTable)
    .where(
      and(
        eq(EngineArtifactTable.task_id, lineage.taskID),
        eq(EngineArtifactTable.kind, "dispatch_settlement"),
        sql`json_extract(${EngineArtifactTable.payload}, '$.dispatch_id')=${lineage.dispatchID}`,
        sql`json_extract(${EngineArtifactTable.payload}, '$.outcome.kind')='infrastructure_failure'`,
        sql`json_extract(${EngineArtifactTable.payload}, '$.outcome.session_id') IS NULL`,
      ),
    )
    .get()
  if (!row) return false
  const request = db.select().from(ToolPartRequestTable).where(eq(ToolPartRequestTable.id, payload.tool_part_id)).get()
  if (!request || request.message_id !== payload.orchestrator_message_id) return false
  const part = projectToolPartInTransaction(db, request)
  if (part?.state.status !== "completed" || part.callID !== payload.tool_call_id) return false
  let result
  try {
    result = JSON.parse(rawToolResultOutput(part.state.output, part.state.metadata))
  } catch {
    return false
  }
  const outcome =
    payload.tool_name === "dispatch_agents" ? result?.members?.[payload.collection_member_index!]?.outcome : result
  return isDeepStrictEqual(outcome, row.payload?.outcome)
}

/**
 * Classify both write-ahead preparation and accepted worker delivery.
 *
 * A candidate must have one exact lineage in its creator Task execution epoch,
 * that epoch must still be the current active occurrence, and no terminal
 * delivery or budget disposition may already exist. The result is reduced
 * only from immutable facts; no delivery-status table or cursor is created.
 */
export function dispatchRecoveryCandidatesInTransaction(
  db: Database.TxOrDb,
  input: {
    descriptors: readonly DispatchRecoveryDescriptor[]
    observe?: DispatchRecoveryQueryObserver
  },
): DispatchLineageRow[] {
  const descriptors = [...new Map(input.descriptors.map((item) => [dispatchDescriptorKey(item), item])).values()]
  if (descriptors.length === 0) return []
  if (descriptors.length > MAX_DISPATCH_RECOVERY_PAGE_SIZE) {
    throw new Error(`Dispatch recovery classifier accepts at most ${MAX_DISPATCH_RECOVERY_PAGE_SIZE} descriptors`)
  }
  const descriptorKeys = new Set(descriptors.map(dispatchDescriptorKey))
  const lineageRows = db
    .select()
    .from(EngineArtifactTable)
    .where(
      and(
        eq(EngineArtifactTable.kind, "dispatch_lineage"),
        or(
          ...descriptors.map((descriptor) =>
            and(
              eq(EngineArtifactTable.task_id, descriptor.taskID),
              sql`json_extract(${EngineArtifactTable.payload}, '$.dispatch_id') = ${descriptor.dispatchID}`,
              sql`json_extract(${EngineArtifactTable.payload}, '$.child_session_id') = ${descriptor.sessionID}`,
            ),
          ),
        ),
      ),
    )
    .all()
  input.observe?.("lineages", lineageRows.length)
  const lineages = lineageRows
    .map(dispatchLineageRow)
    .filter((lineage) =>
      descriptorKeys.has(
        dispatchDescriptorKey({
          taskID: lineage.taskID,
          sessionID: lineage.payload.child_session_id,
          dispatchID: lineage.dispatchID,
        }),
      ),
    )
  const matchedDescriptors = lineages.map((lineage) => ({
    taskID: lineage.taskID,
    sessionID: lineage.payload.child_session_id,
    dispatchID: lineage.dispatchID,
  }))
  const lineagePairs = new Set(lineages.map((lineage) => dispatchPairKey(lineage.taskID, lineage.dispatchID)))
  const excluded = new Set<string>()

  const dispositionRows =
    matchedDescriptors.length === 0
      ? []
      : db.all<{ taskID: string; dispatchID: string }>(dispatchRecoveryDispositionQuery(matchedDescriptors))
  input.observe?.("dispositions", dispositionRows.length)
  for (const row of dispositionRows) {
    const key = dispatchPairKey(row.taskID, row.dispatchID)
    if (lineagePairs.has(key)) excluded.add(key)
  }

  const settlementDeliveryRows =
    matchedDescriptors.length === 0
      ? []
      : db.all<{ taskID: string; dispatchID: string }>(dispatchRecoverySettlementDeliveryQuery(matchedDescriptors))
  input.observe?.("settlement-deliveries", settlementDeliveryRows.length)
  for (const row of settlementDeliveryRows) {
    const key = dispatchPairKey(row.taskID, row.dispatchID)
    if (lineagePairs.has(key)) excluded.add(key)
  }

  const lifecycleDeliveryRows =
    matchedDescriptors.length === 0
      ? []
      : db.all<{ taskID: string; dispatchID: string }>(dispatchRecoveryLifecycleDeliveryQuery(matchedDescriptors))
  input.observe?.("lifecycle-deliveries", lifecycleDeliveryRows.length)
  for (const row of lifecycleDeliveryRows) {
    const key = dispatchPairKey(row.taskID, row.dispatchID)
    if (lineagePairs.has(key)) excluded.add(key)
  }

  const collectionDeliveryRows =
    matchedDescriptors.length === 0
      ? []
      : db.all<{ taskID: string; dispatchID: string }>(dispatchRecoveryCollectionDeliveryQuery(matchedDescriptors))
  input.observe?.("collection-deliveries", collectionDeliveryRows.length)
  for (const row of collectionDeliveryRows) {
    const key = dispatchPairKey(row.taskID, row.dispatchID)
    if (lineagePairs.has(key)) excluded.add(key)
  }

  const executionOccurrences = dispatchRecoveryExecutionOccurrencesInTransaction(db, lineages)
  input.observe?.("execution-occurrences", executionOccurrences.length)
  const executionOccurrenceByKey = new Map(
    executionOccurrences.map((occurrence) => [`${occurrence.taskID}\0${occurrence.executionEpoch}`, occurrence]),
  )
  for (const lineage of lineages) {
    const key = dispatchPairKey(lineage.taskID, lineage.dispatchID)
    const occurrence = executionOccurrenceByKey.get(`${lineage.taskID}\0${lineage.payload.execution_epoch}`)
    if (
      !occurrence ||
      occurrence.deleted === 1 ||
      occurrence.currentEpoch !== lineage.payload.execution_epoch ||
      occurrence.boundaryRequested === 1
    ) {
      excluded.add(key)
    }
  }
  const stoppedLineageRows =
    lineages.length === 0
      ? []
      : db.all<{ taskID: string; dispatchID: string }>(sql`
          WITH requested(task_id, dispatch_id, orchestrator_message_id) AS (VALUES ${sql.join(
            lineages.map(
              (lineage) => sql`(${lineage.taskID}, ${lineage.dispatchID}, ${lineage.payload.orchestrator_message_id})`,
            ),
            sql`, `,
          )})
          SELECT requested.task_id AS taskID, requested.dispatch_id AS dispatchID
          FROM requested
          WHERE ${dispatchCoveredByStop(sql`requested.task_id`, sql`requested.orchestrator_message_id`)}
        `)
  for (const row of stoppedLineageRows) {
    excluded.add(dispatchPairKey(row.taskID, row.dispatchID))
  }
  return lineages.filter(
    (lineage) =>
      !excluded.has(dispatchPairKey(lineage.taskID, lineage.dispatchID)) && !preparationDeliveredInTool(db, lineage),
  )
}

export const DispatchDeliveryDispositionTestHooks = {
  executionOccurrencesInTransaction(
    db: Database.TxOrDb,
    lineages: readonly DispatchLineageRow[],
  ): DispatchRecoveryExecutionOccurrenceFact[] {
    return dispatchRecoveryExecutionOccurrencesInTransaction(db, lineages)
  },
  executionOccurrenceQueryPlan(db: Database.TxOrDb, lineages: readonly DispatchLineageRow[]): string[] {
    const query = dispatchRecoveryExecutionOccurrenceQuery(lineages)
    if (!query) return []
    return db.all<{ detail: string }>(sql`EXPLAIN QUERY PLAN ${query}`).map((row) => row.detail)
  },
  deliveryQueryPlans(
    db: Database.TxOrDb,
    descriptors: readonly DispatchRecoveryDescriptor[],
  ): Record<"dispositions" | "settlementDeliveries" | "lifecycleDeliveries" | "collectionDeliveries", string[]> {
    if (descriptors.length === 0 || descriptors.length > MAX_DISPATCH_RECOVERY_PAGE_SIZE) {
      throw new Error(`Dispatch recovery query plan requires 1-${MAX_DISPATCH_RECOVERY_PAGE_SIZE} descriptors`)
    }
    const explain = (query: ReturnType<typeof dispatchRecoveryDispositionQuery>) =>
      db.all<{ detail: string }>(sql`EXPLAIN QUERY PLAN ${query}`).map((row) => row.detail)
    return {
      dispositions: explain(dispatchRecoveryDispositionQuery(descriptors)),
      settlementDeliveries: explain(dispatchRecoverySettlementDeliveryQuery(descriptors)),
      lifecycleDeliveries: explain(dispatchRecoveryLifecycleDeliveryQuery(descriptors)),
      collectionDeliveries: explain(dispatchRecoveryCollectionDeliveryQuery(descriptors)),
    }
  },
}

/** Lineage is the first durable dispatch fact, including preparation
 * crashes. Both project discovery and Task recovery page that same source. */
function lineageSourcePageInTransaction(
  db: Database.TxOrDb,
  input: ({ taskID: string } | { projectID: string }) & { after?: number; limit: number },
  preparingOnly: boolean,
) {
  const a = EngineArtifactTable
  return db
    .select({
      id: a.id,
      rowid: sql<number>`rowid`,
      taskID: a.task_id,
      sessionID: sql<string>`json_extract(${a.payload}, '$.child_session_id')`,
      dispatchID: sql<string>`json_extract(${a.payload}, '$.dispatch_id')`,
    })
    .from(a)
    .where(
      and(
        eq(a.kind, "dispatch_lineage"),
        preparingOnly
          ? sql`NOT EXISTS (
      SELECT 1 FROM worker_turn_descriptor worker
      WHERE worker.session_id=json_extract(${a.payload}, '$.child_session_id')
        AND json_extract(worker.payload, '$.dispatchTurn.current_dispatch_id')=json_extract(${a.payload}, '$.dispatch_id')
    )`
          : undefined,
        "taskID" in input
          ? eq(a.task_id, input.taskID)
          : sql`${a.task_id} IN (SELECT id FROM engine_task WHERE project_id=${input.projectID})`,
        input.after === undefined ? undefined : gt(sql<number>`rowid`, input.after),
      ),
    )
    .orderBy(asc(sql`rowid`))
    .limit(input.limit)
    .all()
}

export function preparationPageInTransaction(
  db: Database.TxOrDb,
  input: Parameters<typeof lineageSourcePageInTransaction>[1],
) {
  return lineageSourcePageInTransaction(db, input, true)
}

export function taskHasDispatchObligationInTransaction(db: Database.TxOrDb, taskID: string) {
  // A single cold snapshot can scan the union directly. The running driver
  // separately follows descriptor commits after its lineage cursor has moved.
  let after: number | undefined
  while (true) {
    const descriptors = lineageSourcePageInTransaction(
      db,
      { taskID, after, limit: MAX_DISPATCH_RECOVERY_PAGE_SIZE },
      false,
    )
    if (dispatchRecoveryCandidatesInTransaction(db, { descriptors }).length) return true
    if (descriptors.length < MAX_DISPATCH_RECOVERY_PAGE_SIZE) return false
    after = descriptors.at(-1)!.rowid
  }
}
