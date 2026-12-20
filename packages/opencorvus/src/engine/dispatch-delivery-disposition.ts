import { projectToolPartInTransaction } from "@/session/tool-part-facts"
import { rawToolResultOutput } from "@/session/tool-result-normalization"
import { dispatchCoveredByStop } from "./task-stop-fence"
import { isDeepStrictEqual } from "node:util"
import z from "zod"
import { insertEngineArtifact } from "./artifact"
import {
  PersistedDispatchAgentsInputSchema,
  readDispatchCollectionProgress,
} from "./dispatch-collection-contract"
import { dispatchLineageRow, type DispatchLineageRow } from "./dispatch-lineage-facts"
import { parseDispatchSettlementPayload, type DispatchSettlementRow } from "./dispatch-settlement"
import { EngineArtifactTable, EngineTaskRootIngressTable, type EngineMetadata } from "./engine.sql"
import { Identifier } from "@/id/id"
import { readSettledTaskWorkerLifecycleInTransaction } from "./task-worker-terminal-facts"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { Database, and, asc, desc, eq, gt, or, sql } from "@/storage/db"
import {
  MessageTable,
  ToolPartProgressTable,
  ToolPartRequestTable,
  WorkerTurnDescriptorTable,
} from "@/session/session.sql"

const MAX_DISPATCH_RECOVERY_PAGE_SIZE = 64

type DispatchRecoveryQueryStage =
  | "lineages"
  | "dispositions"
  | "settlement-deliveries"
  | "lifecycle-deliveries"
  | "collection-deliveries"
  | "execution-occurrences"

type DispatchRecoveryQueryObserver = (stage: DispatchRecoveryQueryStage, rowCount: number) => void

type DispatchRecoveryExecutionOccurrenceFact = {
  taskID: string
  executionEpoch: number
  currentEpoch: number | null
  boundaryRequested: number
  deleted: number
}

const DispatchDeliveryDispositionPayloadSchema = z
  .object({
    task_id: z.string().min(1),
    dispatch_lineage_id: z.string().min(1),
    dispatch_id: z.string().min(1),
    infrastructure_source_artifact_id: z.string().min(1),
    execution_epoch: z.number().int().positive(),
    budget_artifact_id: z.string().min(1),
    disposition: z.literal("budget_suppressed"),
    time_created: z.number().int().positive(),
  })
  .strict()

interface DispatchDeliveryDispositionPayload extends EngineMetadata {
  task_id: string
  dispatch_lineage_id: string
  dispatch_id: string
  infrastructure_source_artifact_id: string
  execution_epoch: number
  budget_artifact_id: string
  disposition: "budget_suppressed"
  time_created: number
}

function parsePayload(value: unknown, artifactID: string): DispatchDeliveryDispositionPayload {
  const parsed = DispatchDeliveryDispositionPayloadSchema.safeParse(value)
  if (!parsed.success) {
    throw new Error(`Invalid dispatch_delivery_disposition artifact ${artifactID}: ${parsed.error.message}`)
  }
  return parsed.data as DispatchDeliveryDispositionPayload
}

export function recordDispatchBudgetSuppressionInTransaction(
  db: Database.TxOrDb,
  input: {
    taskID: string
    dispatchLineageID: string
    dispatchID: string
    infrastructureSourceArtifactID: string
    executionEpoch: number
    budgetArtifactID: string
    now: number
  },
) {
  const stable = {
    task_id: input.taskID,
    dispatch_lineage_id: input.dispatchLineageID,
    dispatch_id: input.dispatchID,
    infrastructure_source_artifact_id: input.infrastructureSourceArtifactID,
    execution_epoch: input.executionEpoch,
    budget_artifact_id: input.budgetArtifactID,
    disposition: "budget_suppressed" as const,
  }
  const existing = db
    .select()
    .from(EngineArtifactTable)
    .where(
      and(
        eq(EngineArtifactTable.task_id, input.taskID),
        eq(EngineArtifactTable.kind, "dispatch_delivery_disposition"),
        sql`json_extract(${EngineArtifactTable.payload}, '$.dispatch_id') = ${input.dispatchID}`,
      ),
    )
    .get()
  if (existing) {
    const parsed = parsePayload(existing.payload, existing.id)
    const { time_created: _timeCreated, ...priorStable } = parsed
    if (!isDeepStrictEqual(priorStable, stable)) {
      throw new Error(`Dispatch ${input.dispatchID} delivery disposition drift`)
    }
    return { id: existing.id, created: false }
  }
  const artifactID = Identifier.deterministic(
    "artifact",
    `dispatch-delivery-disposition-v1\0${input.taskID}\0${input.dispatchID}`,
  )
  insertEngineArtifact(db, {
    id: artifactID,
    taskID: input.taskID,
    kind: "dispatch_delivery_disposition",
    label: "dispatch-delivery-disposition",
    payload: { ...stable, time_created: input.now },
    timeCreated: input.now,
  })
  return { id: artifactID, created: true }
}

export type DispatchRecoveryFrontierCursor = {
  rowid: number
  id: string
  source: "descriptor" | "preparation"
  connectionEpoch: number
}

export type DispatchRecoveryDescriptor = { taskID: string; sessionID: string; dispatchID: string }

/** The same bounded descriptor page also discovers missing failure lifecycle facts. */
export function settledDispatchLifecycleCandidatesInTransaction(
  db: Database.TxOrDb,
  descriptors: readonly DispatchRecoveryDescriptor[],
) {
  if (descriptors.length > MAX_DISPATCH_RECOVERY_PAGE_SIZE) {
    throw new Error(`Settled lifecycle page exceeds ${MAX_DISPATCH_RECOVERY_PAGE_SIZE} descriptors`)
  }
  return descriptors.filter((descriptor) => {
    try {
      return readSettledTaskWorkerLifecycleInTransaction(db, descriptor) !== undefined
    } catch {
      // Discovery admits the faulted Task to its own strict scan/backoff.
      // One broken descriptor cannot hide its Project's other source rows.
      return true
    }
  })
}

export type DispatchCollectionWakeSource =
  | {
      kind: "protocol_event"
      sourceID: string
      taskID: string
      sessionID: string
      dispatchID: string
      settlement: DispatchSettlementRow
    }
  | {
      kind: "engine_artifact"
      sourceID: string
      taskID: string
      sessionID: string
      dispatchID: string
      settlement: DispatchSettlementRow
    }

export type DispatchCollectionWakeDecision =
  | { kind: "direct" }
  | { kind: "pending" }
  | { kind: "ready"; source: DispatchCollectionWakeSource; delivered: boolean }

const dispatchPairKey = (taskID: string, dispatchID: string) => `${taskID}\0${dispatchID}`
const dispatchDescriptorKey = (input: DispatchRecoveryDescriptor) =>
  `${input.taskID}\0${input.sessionID}\0${input.dispatchID}`
function dispatchCollectionWakeDecisionForLineageInTransaction(
  db: Database.TxOrDb,
  lineage: DispatchLineageRow,
): DispatchCollectionWakeDecision {
  const memberCount = lineage.payload.collection_member_count
  if (lineage.payload.tool_name !== "dispatch_agents") return { kind: "direct" }
  if (lineage.payload.collection_member_index === undefined || memberCount === undefined) {
    throw new Error(`Dispatch collection lineage ${lineage.artifactID} has no exact member identity`)
  }
  const collectionIdentity = `${lineage.payload.tool_part_id}/${lineage.payload.tool_call_id}`
  const outerRequest = db
    .select({ id: ToolPartRequestTable.id, data: ToolPartRequestTable.data })
    .from(ToolPartRequestTable)
    .innerJoin(MessageTable, eq(MessageTable.id, ToolPartRequestTable.message_id))
    .where(
      and(
        eq(ToolPartRequestTable.id, lineage.payload.tool_part_id),
        eq(ToolPartRequestTable.message_id, lineage.payload.orchestrator_message_id),
        eq(MessageTable.session_id, lineage.payload.orchestrator_session_id),
        sql`json_extract(${ToolPartRequestTable.data}, '$.tool') = 'dispatch_agents'`,
        sql`json_extract(${ToolPartRequestTable.data}, '$.callID') = ${lineage.payload.tool_call_id}`,
      ),
    )
    .all()
  if (outerRequest.length !== 1) {
    throw new Error(`Dispatch collection ${collectionIdentity} has no exact outer Tool request`)
  }
  const outerInput = PersistedDispatchAgentsInputSchema.parse(
    (outerRequest[0]!.data as { input?: unknown }).input,
  )
  if (outerInput.team.length !== memberCount) {
    throw new Error(
      `Dispatch collection ${collectionIdentity} outer member count ${outerInput.team.length} does not match ${memberCount}`,
    )
  }
  if (outerInput.join_mode === "any") return { kind: "direct" }
  const progressByIndex = new Map<number, ReturnType<typeof readDispatchCollectionProgress>[number]>()
  const progressRows = db
    .select({ metadata: ToolPartProgressTable.metadata })
    .from(ToolPartProgressTable)
    .where(eq(ToolPartProgressTable.request_part_id, lineage.payload.tool_part_id))
    .orderBy(asc(ToolPartProgressTable.time_created), asc(ToolPartProgressTable.id))
    .all()
  for (const progressRow of progressRows) {
    for (const member of readDispatchCollectionProgress(progressRow.metadata)) {
      if (member.member_index >= memberCount) {
        throw new Error(`Dispatch collection ${collectionIdentity} progress member ${member.member_index} is out of range`)
      }
      const expected = outerInput.team[member.member_index]
      if (!expected || member.name !== expected.name || member.target !== expected.target) {
        throw new Error(`Dispatch collection ${collectionIdentity} progress member ${member.member_index} identity drift`)
      }
      const existing = progressByIndex.get(member.member_index)
      if (existing && !isDeepStrictEqual(existing, member)) {
        throw new Error(`Dispatch collection ${collectionIdentity} progress member ${member.member_index} conflicts`)
      }
      progressByIndex.set(member.member_index, member)
    }
  }
  const siblingRows = db
    .select()
    .from(EngineArtifactTable)
    .where(
      and(
        eq(EngineArtifactTable.task_id, lineage.taskID),
        eq(EngineArtifactTable.kind, "dispatch_lineage"),
        sql`json_extract(${EngineArtifactTable.payload}, '$.tool_name') = 'dispatch_agents'`,
        sql`json_extract(${EngineArtifactTable.payload}, '$.execution_epoch') = ${lineage.payload.execution_epoch}`,
        sql`json_extract(${EngineArtifactTable.payload}, '$.orchestrator_session_id') = ${lineage.payload.orchestrator_session_id}`,
        sql`json_extract(${EngineArtifactTable.payload}, '$.orchestrator_message_id') = ${lineage.payload.orchestrator_message_id}`,
        sql`json_extract(${EngineArtifactTable.payload}, '$.tool_part_id') = ${lineage.payload.tool_part_id}`,
        sql`json_extract(${EngineArtifactTable.payload}, '$.tool_call_id') = ${lineage.payload.tool_call_id}`,
      ),
    )
    .all()
  const siblings = siblingRows
    .map(dispatchLineageRow)
    .toSorted(
      (left, right) => (left.payload.collection_member_index ?? -1) - (right.payload.collection_member_index ?? -1),
    )
  if (siblings.length > memberCount) {
    throw new Error(
      `Dispatch collection ${collectionIdentity} has ${siblings.length} immutable members; expected ${memberCount}`,
    )
  }
  const siblingByIndex = new Map<number, DispatchLineageRow>()
  for (const sibling of siblings) {
    const memberIndex = sibling.payload.collection_member_index
    if (
      memberIndex === undefined ||
      sibling.payload.execution_epoch !== lineage.payload.execution_epoch ||
      sibling.payload.collection_member_count !== memberCount ||
      memberIndex >= memberCount ||
      siblingByIndex.has(memberIndex)
    ) {
      throw new Error(`Dispatch collection ${collectionIdentity} immutable identity drift`)
    }
    siblingByIndex.set(memberIndex, sibling)
  }

  const descriptors = db
    .select({
      id: WorkerTurnDescriptorTable.id,
      sessionID: WorkerTurnDescriptorTable.session_id,
      dispatchID: sql<string>`json_extract(${WorkerTurnDescriptorTable.payload}, '$.dispatchTurn.current_dispatch_id')`,
      inputMessageID: sql<string>`json_extract(${WorkerTurnDescriptorTable.payload}, '$.messageAuthority.user_message_id')`,
    })
    .from(WorkerTurnDescriptorTable)
    .where(
      and(
        eq(WorkerTurnDescriptorTable.task_id, lineage.taskID),
        or(
          ...siblings.map((sibling) =>
            and(
              eq(WorkerTurnDescriptorTable.session_id, sibling.payload.child_session_id),
              sql`json_extract(${WorkerTurnDescriptorTable.payload}, '$.dispatchTurn.current_dispatch_id') = ${sibling.dispatchID}`,
            ),
          ),
        ),
      ),
    )
    .all()
  const descriptorByDispatch = new Map(descriptors.map((descriptor) => [descriptor.dispatchID, descriptor]))
  if (descriptors.length !== descriptorByDispatch.size) {
    throw new Error(`Dispatch collection ${collectionIdentity} has ambiguous Worker Turn descriptors`)
  }

  const settlementRows = db
    .select()
    .from(EngineArtifactTable)
    .where(
      and(
        eq(EngineArtifactTable.task_id, lineage.taskID),
        eq(EngineArtifactTable.kind, "dispatch_settlement"),
        or(
          ...siblings.map(
            (sibling) => sql`json_extract(${EngineArtifactTable.payload}, '$.dispatch_id') = ${sibling.dispatchID}`,
          ),
        ),
      ),
    )
    .all()
  const settlementByDispatch = new Map(
    settlementRows.map((row) => {
      const payload = parseDispatchSettlementPayload(row.payload, row.id)
      return [payload.dispatch_id, { artifactID: row.id, payload } satisfies DispatchSettlementRow]
    }),
  )
  if (settlementRows.length !== settlementByDispatch.size) {
    throw new Error(`Dispatch collection ${collectionIdentity} has ambiguous settlements`)
  }

  const settledSiblings: DispatchLineageRow[] = []
  for (let memberIndex = 0; memberIndex < memberCount; memberIndex += 1) {
    const sibling = siblingByIndex.get(memberIndex)
    const progress = progressByIndex.get(memberIndex)
    if (!sibling) {
      if (progress?.status === "failed") continue
      if (
        progress?.status === "completed" &&
        progress.outcome.kind === "infrastructure_failure" &&
        progress.outcome.recovery_authority.occurrence_status === "occurrence_not_committed"
      )
        continue
      if (progress?.status === "completed") {
        throw new Error(`Dispatch collection ${collectionIdentity} committed member ${memberIndex} has no lineage`)
      }
      return { kind: "pending" }
    }
    const expected = outerInput.team[memberIndex]
    if (!expected || sibling.payload.target_agent_id !== expected.target) {
      throw new Error(`Dispatch collection ${collectionIdentity} lineage member ${memberIndex} identity drift`)
    }
    if (
      progress?.status === "completed" &&
      progress.outcome.kind === "infrastructure_failure" &&
      progress.outcome.recovery_authority.occurrence_status === "occurrence_not_committed"
    ) {
      throw new Error(`Dispatch collection ${collectionIdentity} member ${memberIndex} denies its existing lineage`)
    }
    const descriptor = descriptorByDispatch.get(sibling.dispatchID)
    const settlement = settlementByDispatch.get(sibling.dispatchID)
    if (!settlement) return { kind: "pending" }
    const settledBeforeDescriptor =
      !descriptor &&
      settlement.payload.outcome.kind === "infrastructure_failure" &&
      settlement.payload.outcome.recovery_authority.occurrence_status === "occurrence_committed"
    if (!descriptor && !settledBeforeDescriptor) return { kind: "pending" }
    if (
      (descriptor && descriptor.sessionID !== sibling.payload.child_session_id) ||
      settlement.payload.task_id !== sibling.taskID ||
      settlement.payload.dispatch_lineage_id !== sibling.artifactID ||
      settlement.payload.session_id !== sibling.payload.child_session_id
    ) {
      throw new Error(`Dispatch collection ${collectionIdentity} terminal authority drift`)
    }
    settledSiblings.push(sibling)
  }

  const representative =
    settledSiblings.find(
      (sibling) => settlementByDispatch.get(sibling.dispatchID)?.payload.outcome.kind === "infrastructure_failure",
    ) ?? settledSiblings[0]
  if (!representative) return { kind: "pending" }
  const settlement = settlementByDispatch.get(representative.dispatchID)
  const descriptor = descriptorByDispatch.get(representative.dispatchID)
  if (!settlement) return { kind: "pending" }

  let source: DispatchCollectionWakeSource
  if (settlement.payload.outcome.kind === "infrastructure_failure") {
    const sourceID = settlement.payload.outcome.infrastructure_error?.artifact_id
    if (!sourceID) {
      throw new Error(`Dispatch collection representative ${representative.dispatchID} has no infrastructure source`)
    }
    source = {
      kind: "engine_artifact",
      sourceID,
      taskID: representative.taskID,
      sessionID: representative.payload.child_session_id,
      dispatchID: representative.dispatchID,
      settlement,
    }
  } else {
    if (!descriptor) {
      throw new Error(`Dispatch collection representative ${representative.dispatchID} has no Worker Turn descriptor`)
    }
    const lifecycle = db
      .select({ id: ProtocolEventTable.id })
      .from(ProtocolEventTable)
      .where(
        and(
          eq(ProtocolEventTable.type, "agent.execution.lifecycle"),
          eq(ProtocolEventTable.aggregate_type, "task"),
          eq(ProtocolEventTable.aggregate_id, representative.taskID),
          eq(ProtocolEventTable.session_id, representative.payload.child_session_id),
          sql`json_extract(${ProtocolEventTable.payload}, '$.inputMessageID') = ${descriptor.inputMessageID}`,
          sql`json_extract(${ProtocolEventTable.payload}, '$.status.type') = 'terminal'`,
        ),
      )
      .orderBy(desc(ProtocolEventTable.seq))
      .get()
    source = lifecycle
      ? {
          kind: "protocol_event",
          sourceID: lifecycle.id,
          taskID: representative.taskID,
          sessionID: representative.payload.child_session_id,
          dispatchID: representative.dispatchID,
          settlement,
        }
      : {
          kind: "engine_artifact",
          sourceID: settlement.artifactID,
          taskID: representative.taskID,
          sessionID: representative.payload.child_session_id,
          dispatchID: representative.dispatchID,
          settlement,
        }
  }
  const delivered =
    db
      .select({ id: EngineTaskRootIngressTable.id })
      .from(EngineTaskRootIngressTable)
      .where(
        and(
          eq(EngineTaskRootIngressTable.task_id, source.taskID),
          eq(EngineTaskRootIngressTable.source, source.kind),
          eq(EngineTaskRootIngressTable.source_id, source.sourceID),
        ),
      )
      .get() !== undefined
  return { kind: "ready", source, delivered }
}

export function dispatchCollectionWakeDecisionInTransaction(
  db: Database.TxOrDb,
  input: DispatchRecoveryDescriptor,
): DispatchCollectionWakeDecision {
  const lineageRows = db
    .select()
    .from(EngineArtifactTable)
    .where(
      and(
        eq(EngineArtifactTable.task_id, input.taskID),
        eq(EngineArtifactTable.kind, "dispatch_lineage"),
        sql`json_extract(${EngineArtifactTable.payload}, '$.dispatch_id') = ${input.dispatchID}`,
        sql`json_extract(${EngineArtifactTable.payload}, '$.child_session_id') = ${input.sessionID}`,
      ),
    )
    .all()
  if (lineageRows.length === 0) return { kind: "pending" }
  if (lineageRows.length > 1) throw new Error(`Dispatch ${input.dispatchID} has ambiguous immutable lineages`)
  return dispatchCollectionWakeDecisionForLineageInTransaction(db, dispatchLineageRow(lineageRows[0]!))
}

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

function dispatchRecoveryExecutionOccurrenceQuery(
  lineages: readonly DispatchLineageRow[],
) {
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
      : db.all<{ taskID: string; dispatchID: string }>(
          dispatchRecoverySettlementDeliveryQuery(matchedDescriptors),
        )
  input.observe?.("settlement-deliveries", settlementDeliveryRows.length)
  for (const row of settlementDeliveryRows) {
    const key = dispatchPairKey(row.taskID, row.dispatchID)
    if (lineagePairs.has(key)) excluded.add(key)
  }

  const lifecycleDeliveryRows =
    matchedDescriptors.length === 0
      ? []
      : db.all<{ taskID: string; dispatchID: string }>(
          dispatchRecoveryLifecycleDeliveryQuery(matchedDescriptors),
        )
  input.observe?.("lifecycle-deliveries", lifecycleDeliveryRows.length)
  for (const row of lifecycleDeliveryRows) {
    const key = dispatchPairKey(row.taskID, row.dispatchID)
    if (lineagePairs.has(key)) excluded.add(key)
  }

  const collectionDeliveryRows =
    matchedDescriptors.length === 0
      ? []
      : db.all<{ taskID: string; dispatchID: string }>(
          dispatchRecoveryCollectionDeliveryQuery(matchedDescriptors),
        )
  input.observe?.("collection-deliveries", collectionDeliveryRows.length)
  for (const row of collectionDeliveryRows) {
    const key = dispatchPairKey(row.taskID, row.dispatchID)
    if (lineagePairs.has(key)) excluded.add(key)
  }

  const executionOccurrences = dispatchRecoveryExecutionOccurrencesInTransaction(db, lineages)
  input.observe?.("execution-occurrences", executionOccurrences.length)
  const executionOccurrenceByKey = new Map(
    executionOccurrences.map((occurrence) => [
      `${occurrence.taskID}\0${occurrence.executionEpoch}`,
      occurrence,
    ]),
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
  return lineages.filter((lineage) => !excluded.has(dispatchPairKey(lineage.taskID, lineage.dispatchID)) &&
    !preparationDeliveredInTool(db, lineage))
}

// Before Worker acceptance the original Tool can return the final failure
// directly. Only its exact immutable outcome discharges that obligation.
function preparationDeliveredInTool(db: Database.TxOrDb, lineage: DispatchLineageRow) {
  const payload = lineage.payload
  const row = db.select({ payload: EngineArtifactTable.payload })
    .from(EngineArtifactTable).where(and(
      eq(EngineArtifactTable.task_id, lineage.taskID),
      eq(EngineArtifactTable.kind, "dispatch_settlement"),
      sql`json_extract(${EngineArtifactTable.payload}, '$.dispatch_id')=${lineage.dispatchID}`,
      sql`json_extract(${EngineArtifactTable.payload}, '$.outcome.kind')='infrastructure_failure'`,
      sql`json_extract(${EngineArtifactTable.payload}, '$.outcome.session_id') IS NULL`,
    )).get()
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
  const outcome = payload.tool_name === "dispatch_agents"
    ? result?.members?.[payload.collection_member_index!]?.outcome
    : result
  return isDeepStrictEqual(outcome, row.payload?.outcome)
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

export function dispatchRecoveryCandidateExistsInTransaction(
  db: Database.TxOrDb,
  input: DispatchRecoveryDescriptor,
): boolean {
  if (dispatchRecoveryCandidatesInTransaction(db, { descriptors: [input] }).length !== 1) return false
  const collection = dispatchCollectionWakeDecisionInTransaction(db, input)
  return collection.kind === "direct" || (collection.kind === "ready" && !collection.delivered)
}

export function dispatchCollectionWakeCandidateMatchesInTransaction(
  db: Database.TxOrDb,
  input: DispatchRecoveryDescriptor & { source: Pick<DispatchCollectionWakeSource, "kind" | "sourceID"> },
): boolean {
  if (dispatchRecoveryCandidatesInTransaction(db, { descriptors: [input] }).length !== 1) return false
  const decision = dispatchCollectionWakeDecisionInTransaction(db, input)
  return (
    decision.kind === "ready" &&
    !decision.delivered &&
    decision.source.kind === input.source.kind &&
    decision.source.sourceID === input.source.sourceID
  )
}

/** Lineage is the first durable dispatch fact, including preparation
 * crashes. Both project discovery and Task recovery page that same source. */
function lineageSourcePageInTransaction(
  db: Database.TxOrDb,
  input: ({ taskID: string } | { projectID: string }) & { after?: number; limit: number },
  preparingOnly: boolean,
) {
  const a = EngineArtifactTable
  return db.select({
    id: a.id,
    rowid: sql<number>`rowid`,
    taskID: a.task_id,
    sessionID: sql<string>`json_extract(${a.payload}, '$.child_session_id')`,
    dispatchID: sql<string>`json_extract(${a.payload}, '$.dispatch_id')`,
  }).from(a).where(and(
    eq(a.kind, "dispatch_lineage"),
    preparingOnly ? sql`NOT EXISTS (
      SELECT 1 FROM worker_turn_descriptor worker
      WHERE worker.session_id=json_extract(${a.payload}, '$.child_session_id')
        AND json_extract(worker.payload, '$.dispatchTurn.current_dispatch_id')=json_extract(${a.payload}, '$.dispatch_id')
    )` : undefined,
    "taskID" in input ? eq(a.task_id, input.taskID)
      : sql`${a.task_id} IN (SELECT id FROM engine_task WHERE project_id=${input.projectID})`,
    input.after === undefined ? undefined : gt(sql<number>`rowid`, input.after),
  )).orderBy(asc(sql`rowid`)).limit(input.limit).all()
}

export function preparationPageInTransaction(db: Database.TxOrDb, input: Parameters<typeof lineageSourcePageInTransaction>[1]) {
  return lineageSourcePageInTransaction(db, input, true)
}

export function taskHasDispatchObligationInTransaction(db: Database.TxOrDb, taskID: string) {
  // A single cold snapshot can scan the union directly. The running driver
  // separately follows descriptor commits after its lineage cursor has moved.
  let after: number | undefined
  while (true) {
    const descriptors = lineageSourcePageInTransaction(db, { taskID, after, limit: MAX_DISPATCH_RECOVERY_PAGE_SIZE }, false)
    if (dispatchRecoveryCandidatesInTransaction(db, { descriptors }).length) return true
    if (descriptors.length < MAX_DISPATCH_RECOVERY_PAGE_SIZE) return false
    after = descriptors.at(-1)!.rowid
  }
}

export function unresolvedDispatchRecoveryPageInTransaction(
  db: Database.TxOrDb,
  input: {
    taskID: string
    after?: DispatchRecoveryFrontierCursor
    limit: number
  },
) {
  if (!Number.isSafeInteger(input.limit) || input.limit <= 0 || input.limit > MAX_DISPATCH_RECOVERY_PAGE_SIZE) {
    throw new Error(`Dispatch recovery frontier limit must be between 1 and ${MAX_DISPATCH_RECOVERY_PAGE_SIZE}`)
  }
  const connectionEpoch = Database.physicalConnectionEpoch()
  const cursor = input.after
  const source = cursor?.source === "preparation" ? EngineArtifactTable : WorkerTurnDescriptorTable
  const after = cursor?.connectionEpoch === connectionEpoch && db.select({ id: source.id }).from(source)
    .where(and(eq(source.task_id, input.taskID), eq(source.id, cursor.id), sql`rowid=${cursor.rowid}`)).get()
    ? cursor : undefined
  // A descriptor can commit after the lineage cursor passed its creator.
  // Always preserve the independent physical append order of accepted Turns.
  const worker = WorkerTurnDescriptorTable
  const accepted = after?.source === "preparation" ? [] : db.select({
    id: worker.id,
    rowid: sql<number>`rowid`,
    taskID: worker.task_id,
    sessionID: worker.session_id,
    dispatchID: sql<string>`json_extract(${worker.payload}, '$.dispatchTurn.current_dispatch_id')`,
  }).from(worker).where(and(
    eq(worker.task_id, input.taskID),
    after ? gt(sql<number>`rowid`, after.rowid) : undefined,
  )).orderBy(asc(sql`rowid`)).limit(input.limit).all()
  const preparing = accepted.length === input.limit ? [] : preparationPageInTransaction(db, {
    taskID: input.taskID,
    after: after?.source === "preparation" ? after.rowid : undefined,
    limit: input.limit - accepted.length,
  })
  const descriptors = [...accepted, ...preparing]
  const last = descriptors.at(-1)
  const next: DispatchRecoveryFrontierCursor | undefined = descriptors.length === input.limit && last
    ? { rowid: last.rowid, id: last.id, source: preparing.length ? "preparation" : "descriptor", connectionEpoch }
    : undefined
  return {
    lineages: dispatchRecoveryCandidatesInTransaction(db, { descriptors }),
    lifecycleSettlements: settledDispatchLifecycleCandidatesInTransaction(db, accepted),
    scannedCount: descriptors.length,
    next,
  }
}
