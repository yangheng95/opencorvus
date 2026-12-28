import { ProjectedAgentWorkScopeSchema, type ProjectedAgentWorkScope } from "@/agent/projected-agent-work-scope"
import { ProjectedWorkerIdentitySchema, type ProjectedWorkerIdentity } from "@/agent/projected-worker-identity"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import { insertEngineArtifact } from "@/engine/artifact"
import {
  EngineArtifactTable,
  EngineControlActivationLeaseTable,
  EngineTaskRootIngressTable,
  EngineTaskTable,
} from "@/engine/engine.sql"
import { Identifier } from "@/id/id"
import { currentRuntimeOccurrenceID } from "@/runtime/process-occurrence"
import { MessageTable, ToolPartRequestTable } from "@/session/session.sql"
import { and, asc, eq, sql, Database } from "@/storage/db"
import { isDeepStrictEqual } from "node:util"
import {
  SelectedWorkflowBindingSchema,
  sameSelectedWorkflowBinding,
  type SelectedWorkflowBinding,
} from "./workflow-binding"
import { assertCurrentDeliverySliceRevisionIDs, projectTaskRowInTransaction } from "./store"
import { assertTaskWorkflowPackageInTransaction } from "./workflow-binding-facts"
import { assertCurrentDeliverySliceRevisionIDsInTransaction } from "./delivery-slice-membership-facts"
import type { DispatchOccurrenceAuthority } from "./dispatch-occurrence-authority"
import { taskCancellationAuthorityExecutionErrorInTransaction } from "./cancellation-projection"
import { EngineConfig } from "./config"
import { taskAgentParallelism } from "./helpers"
import { taskDispatchOwnershipInTransaction } from "./task-observation"
import { requireExecutableTask } from "./task"
import {
  currentTaskIngressEpochInTransaction,
  coordinationStoppedInTransaction,
  dispatchCoveredByStop,
} from "./task-stop-fence"
import { assertProcessLivenessOwnerInTransaction, ProcessLivenessOwnerUnavailableError } from "./process-liveness"
import { acquireControlLeaseInTransaction, ControlLeaseFenceLostError, currentControlLeaseInTransaction } from "./control-lease"
import {
  dispatchAdmissionTiming,
  dispatchAdmissionOwner,
  dispatchPreparationFinished,
  type DispatchAdmissionOwner,
} from "./dispatch-admission"
import {
  dispatchLineageRow,
  findDispatchLineageByDispatchIDInTransaction,
  freezeDispatchAdapterInput,
  parseDispatchLineagePayload,
  type DispatchLineageRow,
} from "./dispatch-lineage-facts"
export { findDispatchLineageBySession } from "./dispatch-lineage-reader"

export {
  type DispatchAdmissionOwner,
  holdDispatchAdmission,
  releaseDispatchAdmission,
  releaseDispatchAdmissionOnError,
  commitDispatchLineageSession,
} from "./dispatch-admission"

export const DispatchLineageTestHooks = Object.freeze({
  replaceAdmissionTiming: dispatchAdmissionTiming.replaceAdmissionTiming,
})

export interface DispatchLineageOrigin {
  dispatchID: string
  taskID: string
  orchestratorSessionID: string
  orchestratorMessageID: string
  toolPartID: string
  toolCallID: string
  toolName?: "dispatch_agent" | "dispatch_agents"
  collectionMemberIndex?: number
  collectionMemberCount?: number
  targetAgentID: string
  projectedWorkerIdentity: ProjectedWorkerIdentity
  workScope: ProjectedAgentWorkScope
  deliverySliceRevisionIDs?: string[]
  workflowBinding: SelectedWorkflowBinding
  workflowNodeID: string | null
  workflowOccurrenceID?: string
  coordinationActionID?: string
  continuationOfDispatchID?: string
  adapterInput: Record<string, unknown>
}

function dispatchCreatorExecutionEpochInTransaction(db: Database.TxOrDb, origin: DispatchLineageOrigin): number {
  const creator = db
    .select({ executionEpoch: EngineTaskRootIngressTable.execution_epoch })
    .from(ToolPartRequestTable)
    .innerJoin(
      MessageTable,
      and(
        eq(MessageTable.id, ToolPartRequestTable.message_id),
        eq(MessageTable.id, origin.orchestratorMessageID),
        eq(MessageTable.session_id, origin.orchestratorSessionID),
        sql`json_extract(${MessageTable.data}, '$.role') = 'assistant'`,
        sql`json_extract(${MessageTable.data}, '$.author') = 'orchestrator'`,
      ),
    )
    .innerJoin(
      EngineControlActivationLeaseTable,
      and(
        eq(EngineControlActivationLeaseTable.target, "task_root_ingress"),
        sql`${EngineControlActivationLeaseTable.id} = json_extract(${MessageTable.data}, '$.activationID')`,
      ),
    )
    .innerJoin(
      EngineTaskRootIngressTable,
      and(
        eq(EngineTaskRootIngressTable.id, EngineControlActivationLeaseTable.target_id),
        eq(EngineTaskRootIngressTable.task_id, origin.taskID),
      ),
    )
    .where(
      and(
        eq(ToolPartRequestTable.id, origin.toolPartID),
        sql`json_extract(${ToolPartRequestTable.data}, '$.callID') = ${origin.toolCallID}`,
        sql`json_extract(${ToolPartRequestTable.data}, '$.tool') = ${origin.toolName ?? "dispatch_agent"}`,
      ),
    )
    .get()
  if (!creator) {
    throw new Error(
      `Dispatch ${origin.dispatchID} has no exact Task-root creator occurrence for Tool ${origin.toolPartID}/${origin.toolCallID}`,
    )
  }
  return creator.executionEpoch
}

function assertCoordinationDispatchAdmissionInTransaction(
  db: Database.TxOrDb,
  input: { taskID: string; actionID?: string; childSessionID: string; targetAgentID: string },
): void {
  if (!input.actionID) return
  const actionRow = db
    .select({ payload: EngineArtifactTable.payload })
    .from(EngineArtifactTable)
    .where(
      and(
        eq(EngineArtifactTable.task_id, input.taskID),
        eq(EngineArtifactTable.id, input.actionID),
        eq(EngineArtifactTable.kind, "agent_coordination_action"),
      ),
    )
    .get()
  const action = actionRow?.payload as
    | {
        action?: unknown
        execution_epoch?: unknown
        target_session_id?: unknown
        target_agent?: unknown
        request_id?: unknown
      }
    | undefined
  const terminalOutcome = db
    .select({ id: EngineArtifactTable.id })
    .from(EngineArtifactTable)
    .where(
      and(
        eq(EngineArtifactTable.task_id, input.taskID),
        eq(EngineArtifactTable.kind, "agent_coordination_action_outcome"),
        sql`json_extract(${EngineArtifactTable.payload}, '$.action_id') = ${input.actionID}`,
        sql`json_extract(${EngineArtifactTable.payload}, '$.status') IN ('completed','failed')`,
      ),
    )
    .get()
  if (
    !actionRow ||
    action?.action !== "redispatch_worker" ||
    action.execution_epoch !== currentTaskIngressEpochInTransaction(db, input.taskID) ||
    typeof action.request_id !== "string" ||
    coordinationStoppedInTransaction(db, input.taskID, action.request_id) ||
    terminalOutcome ||
    action.target_session_id !== input.childSessionID ||
    action.target_agent !== input.targetAgentID
  ) {
    throw new Error(`Dispatch coordination action ${input.actionID} is not the exact pending redispatch authority`)
  }
  const requestID = action?.request_id
  const requestRow =
    typeof requestID === "string"
      ? db
          .select({ payload: EngineArtifactTable.payload })
          .from(EngineArtifactTable)
          .where(
            and(
              eq(EngineArtifactTable.task_id, input.taskID),
              eq(EngineArtifactTable.id, requestID),
              eq(EngineArtifactTable.kind, "agent_coordination_request"),
            ),
          )
          .get()
      : undefined
  const request = requestRow?.payload as { dispatch_lineage_id?: unknown; session_id?: unknown } | undefined
  if (typeof request?.dispatch_lineage_id !== "string" || request.session_id !== input.childSessionID) {
    throw new Error(`Dispatch coordination action ${input.actionID} is not bound to one exact source lineage Session`)
  }
}

function assertDispatchContinuationInTransaction(input: {
  db: Database.TxOrDb
  taskID: string
  dispatchID: string
  continuationOfDispatchID?: string
  coordinationActionID?: string
  workflowBinding: SelectedWorkflowBinding
  workflowNodeID: string | null
  workflowOccurrenceID: string
  childSessionID: string
  targetAgentID: string
}): void {
  if (!input.continuationOfDispatchID) {
    if (input.coordinationActionID) {
      throw new Error(`Dispatch coordination action ${input.coordinationActionID} has no exact source dispatch`)
    }
    if (input.workflowOccurrenceID !== input.dispatchID) {
      throw new Error(`Initial dispatch ${input.dispatchID} must own its workflow occurrence identity`)
    }
    return
  }
  const source = findDispatchLineageByDispatchIDInTransaction({
    db: input.db,
    taskID: input.taskID,
    dispatchID: input.continuationOfDispatchID,
  })
  if (
    !source ||
    source.payload.child_session_id !== input.childSessionID ||
    source.payload.workflow_occurrence_id !== input.workflowOccurrenceID ||
    source.payload.workflow_node_id !== input.workflowNodeID ||
    source.payload.target_agent_id !== input.targetAgentID ||
    !sameSelectedWorkflowBinding(source.payload.workflow_binding, input.workflowBinding)
  ) {
    throw new Error(
      `Dispatch ${input.dispatchID} does not exactly continue source ${input.continuationOfDispatchID} and its Session`,
    )
  }
  if (input.coordinationActionID) {
    const action = input.db
      .select({ payload: EngineArtifactTable.payload })
      .from(EngineArtifactTable)
      .where(
        and(
          eq(EngineArtifactTable.task_id, input.taskID),
          eq(EngineArtifactTable.id, input.coordinationActionID),
          eq(EngineArtifactTable.kind, "agent_coordination_action"),
        ),
      )
      .get()?.payload as { request_id?: unknown } | undefined
    const request =
      typeof action?.request_id === "string"
        ? input.db
            .select({ payload: EngineArtifactTable.payload })
            .from(EngineArtifactTable)
            .where(
              and(
                eq(EngineArtifactTable.task_id, input.taskID),
                eq(EngineArtifactTable.id, action.request_id),
                eq(EngineArtifactTable.kind, "agent_coordination_request"),
              ),
            )
            .get()?.payload
        : undefined
    if (
      !request ||
      typeof request !== "object" ||
      (request as { dispatch_lineage_id?: unknown }).dispatch_lineage_id !== source.artifactID
    ) {
      throw new Error(
        `Dispatch coordination action ${input.coordinationActionID} does not own source lineage ${source.artifactID}`,
      )
    }
  }
}

export function resolveDispatchContinuationSourceID(input: {
  continuationDispatchID?: string
  coordinationSourceDispatchID?: string
}): string | undefined {
  if (
    input.continuationDispatchID &&
    input.coordinationSourceDispatchID &&
    input.continuationDispatchID !== input.coordinationSourceDispatchID
  ) {
    throw new Error(
      `Dispatch continuation source ${input.continuationDispatchID} conflicts with coordination source ${input.coordinationSourceDispatchID}`,
    )
  }
  return input.continuationDispatchID ?? input.coordinationSourceDispatchID
}

export function createDispatchLineageOrigin(
  input: Omit<DispatchLineageOrigin, "dispatchID"> & { dispatchID?: string },
): DispatchLineageOrigin {
  const dispatchID =
    input.dispatchID ??
    Identifier.deterministic(
      "artifact",
      `dispatch-tool-occurrence\0${input.taskID}\0${input.toolPartID}\0${input.toolCallID}\0${input.toolName ?? "dispatch_agent"}\0${input.collectionMemberIndex ?? "direct"}`,
    )
  const adapterInput = freezeDispatchAdapterInput(input.adapterInput)
  const identity = ProjectedWorkerIdentitySchema.parse(input.projectedWorkerIdentity)
  if (identity.agentID !== input.targetAgentID) {
    throw new Error(
      `Dispatch target ${input.targetAgentID} does not match projected worker identity ${identity.agentID}`,
    )
  }
  const workflowBinding = SelectedWorkflowBindingSchema.parse(input.workflowBinding)
  const toolName = input.toolName ?? "dispatch_agent"
  if (toolName === "dispatch_agent") {
    if (input.collectionMemberIndex !== undefined || input.collectionMemberCount !== undefined) {
      throw new Error("Direct dispatch_agent origin cannot carry collection member identity")
    }
  } else if (
    input.collectionMemberIndex === undefined ||
    input.collectionMemberCount === undefined ||
    input.collectionMemberIndex < 0 ||
    input.collectionMemberIndex >= input.collectionMemberCount
  ) {
    throw new Error("dispatch_agents origin requires an exact collection member index and count")
  }
  if (workflowBinding.kind === "direct" && input.workflowNodeID !== null) {
    throw new Error("Direct dispatch lineage cannot claim a workflow node")
  }
  if (workflowBinding.kind === "virtual_workflow") {
    const node = workflowBinding.nodes.find((candidate) => candidate.node_id === input.workflowNodeID)
    if (!node) {
      throw new Error(
        `Dispatch lineage workflow ${workflowBinding.workflow_id} does not declare node ${input.workflowNodeID}`,
      )
    }
    if (node.agent_id !== input.targetAgentID) {
      throw new Error(
        `Dispatch lineage workflow node ${node.node_id} targets ${node.agent_id}, not ${input.targetAgentID}`,
      )
    }
  }
  if (input.coordinationActionID && !input.continuationOfDispatchID) {
    throw new Error(`Dispatch coordination action ${input.coordinationActionID} requires its exact source dispatch`)
  }
  if (!input.continuationOfDispatchID && (input.workflowOccurrenceID ?? dispatchID) !== dispatchID) {
    throw new Error(`Initial dispatch ${dispatchID} must own its workflow occurrence identity`)
  }
  return Object.freeze({
    ...input,
    toolName,
    dispatchID,
    workflowOccurrenceID: input.workflowOccurrenceID ?? dispatchID,
    projectedWorkerIdentity: identity,
    workScope: ProjectedAgentWorkScopeSchema.parse(input.workScope),
    deliverySliceRevisionIDs: [...new Set(input.deliverySliceRevisionIDs ?? [])],
    adapterInput,
    workflowBinding,
  })
}

/** Persist an immutable lineage fact. Only claimDispatchLineage grants execution. */
export function recordDispatchLineage(input: {
  origin: DispatchLineageOrigin
  childSessionID: string
  now?: number
}): DispatchLineageRow {
  const now = input.now ?? Date.now()
  let ownerProcessOccurrenceID: string
  try {
    ownerProcessOccurrenceID = currentRuntimeOccurrenceID()
  } catch (error) {
    throw new ProcessLivenessOwnerUnavailableError(
      `Dispatch ${input.origin.dispatchID} cannot establish its runtime process occurrence`,
      error,
    )
  }
  const artifactID = Identifier.ascending("artifact")
  const deliverySliceRevisionIDs = assertCurrentDeliverySliceRevisionIDs({
    taskID: input.origin.taskID,
    deliverySliceRevisionIDs: input.origin.deliverySliceRevisionIDs ?? [],
    subject: "Dispatch lineage",
  })
  let payload!: DispatchLineageRow["payload"]
  Database.immediateTransaction((db) => {
    const executionEpoch = dispatchCreatorExecutionEpochInTransaction(db, input.origin)
    payload = parseDispatchLineagePayload(
      {
        dispatch_id: input.origin.dispatchID,
        task_id: input.origin.taskID,
        execution_epoch: executionEpoch,
        orchestrator_session_id: input.origin.orchestratorSessionID,
        orchestrator_message_id: input.origin.orchestratorMessageID,
        tool_part_id: input.origin.toolPartID,
        tool_call_id: input.origin.toolCallID,
        tool_name: input.origin.toolName ?? "dispatch_agent",
        ...(input.origin.toolName === "dispatch_agents"
          ? {
              collection_member_index: input.origin.collectionMemberIndex,
              collection_member_count: input.origin.collectionMemberCount,
            }
          : {}),
        child_session_id: input.childSessionID,
        target_agent_id: input.origin.targetAgentID,
        projected_worker_identity: input.origin.projectedWorkerIdentity,
        work_scope: input.origin.workScope,
        delivery_slice_revision_ids: deliverySliceRevisionIDs,
        workflow_binding: input.origin.workflowBinding,
        workflow_node_id: input.origin.workflowNodeID,
        workflow_occurrence_id: input.origin.workflowOccurrenceID ?? input.origin.dispatchID,
        ...(input.origin.coordinationActionID ? { coordination_action_id: input.origin.coordinationActionID } : {}),
        ...(input.origin.continuationOfDispatchID
          ? { continuation_of_dispatch_id: input.origin.continuationOfDispatchID }
          : {}),
        delivery_owner: {
          kind: "runtime_process",
          process_occurrence_id: ownerProcessOccurrenceID,
        },
        adapter_input: input.origin.adapterInput,
        time_created: now,
      },
      artifactID,
    )
    assertProcessLivenessOwnerInTransaction(db, ownerProcessOccurrenceID)
    const cancellation = taskCancellationAuthorityExecutionErrorInTransaction(
      db,
      input.origin.taskID,
      `dispatch_agent ${input.origin.targetAgentID} lineage commit`,
    )
    if (cancellation) throw cancellation
    const persistedTask = db.select().from(EngineTaskTable).where(eq(EngineTaskTable.id, input.origin.taskID)).get()
    if (!persistedTask) throw new Error(`Dispatch Task ${input.origin.taskID} does not exist`)
    projectTaskRowInTransaction(db, persistedTask)
    assertTaskWorkflowPackageInTransaction({
      db,
      taskID: input.origin.taskID,
      workflowBinding: input.origin.workflowBinding,
    })
    assertCurrentDeliverySliceRevisionIDsInTransaction({
      db,
      taskID: input.origin.taskID,
      deliverySliceRevisionIDs: payload.delivery_slice_revision_ids,
      subject: "Dispatch lineage",
    })
    assertCoordinationDispatchAdmissionInTransaction(db, {
      taskID: input.origin.taskID,
      actionID: input.origin.coordinationActionID,
      childSessionID: input.childSessionID,
      targetAgentID: input.origin.targetAgentID,
    })
    assertDispatchContinuationInTransaction({
      db,
      taskID: input.origin.taskID,
      dispatchID: input.origin.dispatchID,
      continuationOfDispatchID: input.origin.continuationOfDispatchID,
      coordinationActionID: input.origin.coordinationActionID,
      workflowBinding: input.origin.workflowBinding,
      workflowNodeID: input.origin.workflowNodeID,
      workflowOccurrenceID: input.origin.workflowOccurrenceID ?? input.origin.dispatchID,
      childSessionID: input.childSessionID,
      targetAgentID: input.origin.targetAgentID,
    })

    insertEngineArtifact(db, {
      id: artifactID,
      taskID: input.origin.taskID,
      kind: "dispatch_lineage",
      label: "dispatch-lineage",
      payload,
      timeCreated: now,
    })
  })
  return {
    artifactID,
    taskID: input.origin.taskID,
    dispatchID: input.origin.dispatchID,
    payload,
    timeCreated: now,
  }
}

export function findDispatchLineageByDispatchID(input: {
  taskID: string
  dispatchID: string
}): DispatchLineageRow | undefined {
  return Database.use((db) => findDispatchLineageByDispatchIDInTransaction({ db, ...input }))
}

export function resolveDispatchOccurrenceAuthority(input: {
  taskID: string
  dispatchID: string
}): DispatchOccurrenceAuthority {
  const lineage = findDispatchLineageByDispatchID(input)
  return lineage
    ? {
        occurrence_status: "occurrence_committed",
        dispatch_lineage_id: lineage.artifactID,
        dispatch_id: lineage.dispatchID,
      }
    : { occurrence_status: "occurrence_not_committed" }
}

/** Resolve the immutable child created by one exact parent tool execution. */
export function findDispatchLineageByToolExecution(input: {
  taskID: string
  toolPartID: string
  toolCallID: string
}): DispatchLineageRow | undefined {
  return Database.use((db) => {
    const rows = db
      .select()
      .from(EngineArtifactTable)
      .where(
        and(
          eq(EngineArtifactTable.task_id, input.taskID),
          eq(EngineArtifactTable.kind, "dispatch_lineage"),
          sql`json_extract(${EngineArtifactTable.payload}, '$.tool_name') = 'dispatch_agent'`,
          sql`json_extract(${EngineArtifactTable.payload}, '$.tool_part_id') = ${input.toolPartID}`,
          sql`json_extract(${EngineArtifactTable.payload}, '$.tool_call_id') = ${input.toolCallID}`,
        ),
      )
      .orderBy(asc(EngineArtifactTable.time_created), asc(EngineArtifactTable.id))
      .all()
    if (rows.length > 1) {
      throw new Error(
        `Dispatch tool execution ${input.toolPartID}/${input.toolCallID} has ${rows.length} immutable lineages`,
      )
    }
    return rows[0] ? dispatchLineageRow(rows[0]) : undefined
  })
}

/** Check whether at least one immutable dispatch lineage row exists for one exact tool execution. */
export function hasDispatchLineageForToolExecution(input: {
  taskID: string
  toolPartID: string
  toolCallID: string
  toolName: "dispatch_agent" | "dispatch_agents"
}): boolean {
  return Boolean(
    Database.use((db) =>
      db
        .select({ id: EngineArtifactTable.id })
        .from(EngineArtifactTable)
        .where(
          and(
            eq(EngineArtifactTable.task_id, input.taskID),
            eq(EngineArtifactTable.kind, "dispatch_lineage"),
            sql`json_extract(${EngineArtifactTable.payload}, '$.tool_name') = ${input.toolName}`,
            sql`json_extract(${EngineArtifactTable.payload}, '$.tool_part_id') = ${input.toolPartID}`,
            sql`json_extract(${EngineArtifactTable.payload}, '$.tool_call_id') = ${input.toolCallID}`,
          ),
        )
        .limit(1)
        .get(),
    ),
  )
}

/** Resolve one exact member of a real persisted dispatch_agents Tool occurrence. */
export function findDispatchLineageByCollectionMember(input: {
  taskID: string
  toolPartID: string
  toolCallID: string
  memberIndex: number
  memberCount: number
}): DispatchLineageRow | undefined {
  return Database.use((db) => {
    const rows = db
      .select()
      .from(EngineArtifactTable)
      .where(
        and(
          eq(EngineArtifactTable.task_id, input.taskID),
          eq(EngineArtifactTable.kind, "dispatch_lineage"),
          sql`json_extract(${EngineArtifactTable.payload}, '$.tool_name') = 'dispatch_agents'`,
          sql`json_extract(${EngineArtifactTable.payload}, '$.tool_part_id') = ${input.toolPartID}`,
          sql`json_extract(${EngineArtifactTable.payload}, '$.tool_call_id') = ${input.toolCallID}`,
          sql`json_extract(${EngineArtifactTable.payload}, '$.collection_member_index') = ${input.memberIndex}`,
        ),
      )
      .orderBy(asc(EngineArtifactTable.time_created), asc(EngineArtifactTable.id))
      .all()
    if (rows.length > 1) {
      throw new Error(
        `Dispatch collection member ${input.toolPartID}/${input.toolCallID}/${input.memberIndex} has ${rows.length} immutable lineages`,
      )
    }
    const lineage = rows[0] ? dispatchLineageRow(rows[0]) : undefined
    if (lineage && lineage.payload.collection_member_count !== input.memberCount) {
      throw new Error(
        `Dispatch collection member ${input.toolPartID}/${input.toolCallID}/${input.memberIndex} count drift: ` +
          `${lineage?.payload.collection_member_count ?? "missing"} != ${input.memberCount}`,
      )
    }
    return lineage
  })
}

function assertCurrentDispatchCreator(
  db: Database.TxOrDb, taskID: string, dispatchID: string, messageID: string, executionEpoch: number,
) {
  const cancellation = taskCancellationAuthorityExecutionErrorInTransaction(db, taskID, "dispatch admission")
  if (cancellation) throw cancellation
  const covered = dispatchCoveredByStop(sql`${taskID}`, sql`${messageID}`)
  if (
    executionEpoch !== currentTaskIngressEpochInTransaction(db, taskID) ||
    db.get<{ stopped: number }>(sql`SELECT ${covered} AS stopped`)?.stopped
  ) {
    throw new ControlLeaseFenceLostError(`Dispatch ${dispatchID} creator ingress is no longer active`)
  }
}

function acquireDispatchPreparation(
  db: Database.TxOrDb, lineage: DispatchLineageRow, ownerProcessOccurrenceID: string, now: number,
  supersedeLeaseID?: string,
) {
  assertCurrentDispatchCreator(
    db, lineage.taskID, lineage.dispatchID, lineage.payload.orchestrator_message_id, lineage.payload.execution_epoch,
  )
  return acquireControlLeaseInTransaction(db, {
    supersedeLeaseID,
    target: "dispatch_admission",
    targetID: lineage.artifactID,
    ownerOccurrenceID: ownerProcessOccurrenceID,
    now,
    leaseMilliseconds: dispatchAdmissionTiming.leaseMilliseconds,
  })
}

/** Called under the same writer as the recovery settlement. An accepted
 * descriptor or live preparation lease always wins over recovery. */
export function reclaimDispatchPreparationInTransaction(
  db: Database.TxOrDb, lineage: DispatchLineageRow, deadLeaseID?: string,
) {
  if (dispatchPreparationFinished(db, lineage)) return
  const claim = acquireDispatchPreparation(db, lineage, currentRuntimeOccurrenceID(), Date.now(), deadLeaseID)
  if (claim.acquired) return dispatchAdmissionOwner(lineage.artifactID, claim.lease)
}

function dispatchLineageMatchesClaim(input: {
  lineage: DispatchLineageRow
  origin: DispatchLineageOrigin
  childSessionID: string
}): boolean {
  const payload = input.lineage.payload
  return (
    input.lineage.dispatchID === input.origin.dispatchID &&
    payload.child_session_id === input.childSessionID &&
    payload.orchestrator_session_id === input.origin.orchestratorSessionID &&
    payload.orchestrator_message_id === input.origin.orchestratorMessageID &&
    payload.tool_part_id === input.origin.toolPartID &&
    payload.tool_call_id === input.origin.toolCallID &&
    payload.tool_name === (input.origin.toolName ?? "dispatch_agent") &&
    payload.collection_member_index === input.origin.collectionMemberIndex &&
    payload.collection_member_count === input.origin.collectionMemberCount &&
    payload.target_agent_id === input.origin.targetAgentID &&
    isDeepStrictEqual(payload.projected_worker_identity, input.origin.projectedWorkerIdentity) &&
    isDeepStrictEqual(payload.work_scope, input.origin.workScope) &&
    isDeepStrictEqual(payload.delivery_slice_revision_ids, input.origin.deliverySliceRevisionIDs ?? []) &&
    isDeepStrictEqual(payload.workflow_binding, input.origin.workflowBinding) &&
    payload.workflow_node_id === input.origin.workflowNodeID &&
    payload.workflow_occurrence_id === (input.origin.workflowOccurrenceID ?? input.origin.dispatchID) &&
    payload.coordination_action_id === input.origin.coordinationActionID &&
    payload.continuation_of_dispatch_id === input.origin.continuationOfDispatchID &&
    isDeepStrictEqual(payload.adapter_input, input.origin.adapterInput)
  )
}

export class TaskDispatchCapacityError extends Error {
  override readonly name = "TaskDispatchCapacityError"
  constructor(readonly taskID: string, readonly active: number, readonly limit: number) {
    super(`Task ${taskID} has ${active} active worker Sessions (limit ${limit})`)
  }
}

/** The immediate writer serializes competing processes as well as sibling
 * Tools. A continuation shares only a still-owned Session. A settled source
 * must compete for a new slot, including after a budget reduction. */
function assertDispatchCapacityInTransaction(
  db: Database.TxOrDb,
  origin: DispatchLineageOrigin,
  childSessionID: string,
  project: Pick<typeof EngineConfig.defaults, "max_executor_groups">,
) {
  const { taskID } = origin
  const task = requireExecutableTask(db, taskID)
  const executionEpoch = dispatchCreatorExecutionEpochInTransaction(db, origin)
  assertCurrentDispatchCreator(db, taskID, origin.dispatchID, origin.orchestratorMessageID, executionEpoch)
  if (origin.continuationOfDispatchID && !origin.coordinationActionID) {
    // A different Turn may have been accepted while this caller waited.
    const latest = WorkerTurnDescriptor.latestForSessionInDatabase(db, childSessionID)?.payload.dispatchTurn
    if (latest && latest.current_dispatch_id !== origin.continuationOfDispatchID) {
      throw new Error(
        `dispatch_agent continuation source ${origin.continuationOfDispatchID} is stale for Session ${childSessionID}; exact current dispatch is ${latest.current_dispatch_id}. Use that current dispatch identity explicitly for the successor Turn.`,
      )
    }
  }
  const { active, owned } = taskDispatchOwnershipInTransaction(db, { taskID, executionEpoch, childSessionID })
  const limit = taskAgentParallelism(task, project)
  if (active >= limit && !(origin.continuationOfDispatchID && owned)) {
    throw new TaskDispatchCapacityError(taskID, active, limit)
  }
}

/**
 * Atomically claim one real parent Tool occurrence before any child Session or
 * Provider effect. A concurrent loser resolves the exact immutable winner and
 * never receives authority to create physical work.
 */
export function claimDispatchLineage(
  input: { origin: DispatchLineageOrigin; childSessionID: string; now?: number },
  project: Pick<typeof EngineConfig.defaults, "max_executor_groups"> = EngineConfig.defaults,
): {
  lineage: DispatchLineageRow
  createdNow: boolean
  admission?: DispatchAdmissionOwner
  currentAdmission?: DispatchAdmissionOwner
} {
  let ownerProcessOccurrenceID: string
  try {
    ownerProcessOccurrenceID = currentRuntimeOccurrenceID()
  } catch (error) {
    throw new ProcessLivenessOwnerUnavailableError(
      `Dispatch ${input.origin.dispatchID} cannot establish its admission owner`,
      error,
    )
  }
  return Database.immediateTransaction((db) => {
    const { origin, childSessionID } = input
    const winner = origin.toolName === "dispatch_agents"
      ? findDispatchLineageByCollectionMember({
          ...origin, memberIndex: origin.collectionMemberIndex!, memberCount: origin.collectionMemberCount!,
        })
      : findDispatchLineageByToolExecution(origin)
    if (winner && !dispatchLineageMatchesClaim({ lineage: winner, origin, childSessionID })) {
      throw new Error(`Dispatch tool occurrence ${origin.toolPartID}/${origin.toolCallID} claim input drift`)
    }
    if (!winner) assertDispatchCapacityInTransaction(db, origin, childSessionID, project)
    const lineage = winner ?? recordDispatchLineage(input)
    const createdNow = !winner
    if (dispatchPreparationFinished(db, lineage)) {
      const current = currentControlLeaseInTransaction(db, "dispatch_admission", lineage.artifactID)
      return {
        lineage,
        createdNow,
        ...(current ? { currentAdmission: dispatchAdmissionOwner(lineage.artifactID, current) } : {}),
      }
    }
    assertCoordinationDispatchAdmissionInTransaction(db, {
      taskID: input.origin.taskID,
      actionID: input.origin.coordinationActionID,
      childSessionID: input.childSessionID,
      targetAgentID: input.origin.targetAgentID,
    })
    const acquisition = acquireDispatchPreparation(db, lineage, ownerProcessOccurrenceID, Date.now())
    return {
      lineage,
      createdNow,
      ...(acquisition.acquired ? { admission: dispatchAdmissionOwner(lineage.artifactID, acquisition.lease) } : {}),
      currentAdmission: dispatchAdmissionOwner(lineage.artifactID, acquisition.lease),
    }
  })
}

export function findDispatchLineageByArtifactID(input: {
  taskID: string
  artifactID: string
}): DispatchLineageRow | undefined {
  return Database.use((db) => {
    const row = db
      .select()
      .from(EngineArtifactTable)
      .where(
        and(
          eq(EngineArtifactTable.task_id, input.taskID),
          eq(EngineArtifactTable.id, input.artifactID),
          eq(EngineArtifactTable.kind, "dispatch_lineage"),
        ),
      )
      .get()
    return row ? dispatchLineageRow(row) : undefined
  })
}

export function listDispatchLineage(taskID: string): DispatchLineageRow[] {
  return Database.use((db) =>
    db
      .select()
      .from(EngineArtifactTable)
      .where(and(eq(EngineArtifactTable.task_id, taskID), eq(EngineArtifactTable.kind, "dispatch_lineage")))
      .orderBy(asc(EngineArtifactTable.time_created), asc(EngineArtifactTable.id))
      .all()
      .map(dispatchLineageRow),
  )
}
