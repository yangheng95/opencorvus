import { isDeepStrictEqual } from "node:util"
import z from "zod"
import { insertEngineArtifact } from "./artifact"
import {
  PersistedDispatchAgentsInputSchema,
  readDispatchCollectionProgress,
} from "./dispatch-collection-contract"
import { dispatchLineageRow, type DispatchLineageRow } from "./dispatch-lineage-facts"
import {
  DispatchDeliveryDispositionTestHooks,
  MAX_DISPATCH_RECOVERY_PAGE_SIZE,
  dispatchRecoveryCandidatesInTransaction,
  preparationPageInTransaction,
  taskHasDispatchObligationInTransaction,
  type DispatchRecoveryDescriptor,
  type DispatchRecoveryExecutionOccurrenceFact,
  type DispatchRecoveryQueryObserver,
  type DispatchRecoveryQueryStage,
} from "./dispatch-recovery-candidates"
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

export {
  DispatchDeliveryDispositionTestHooks,
  dispatchRecoveryCandidatesInTransaction,
  preparationPageInTransaction,
  taskHasDispatchObligationInTransaction,
  type DispatchRecoveryDescriptor,
  type DispatchRecoveryExecutionOccurrenceFact,
  type DispatchRecoveryQueryObserver,
  type DispatchRecoveryQueryStage,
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
