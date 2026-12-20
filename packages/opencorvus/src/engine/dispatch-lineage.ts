import { ProjectedAgentWorkScopeSchema, type ProjectedAgentWorkScope } from "@/agent/projected-agent-work-scope"
import { ProjectedWorkerIdentitySchema, type ProjectedWorkerIdentity } from "@/agent/projected-worker-identity"
import { insertEngineArtifact } from "@/engine/artifact"
import {
  EngineArtifactTable,
  EngineControlActivationLeaseTable,
  EngineTaskRootIngressTable,
  EngineTaskTable,
} from "@/engine/engine.sql"
import { Identifier } from "@/id/id"
import { currentRuntimeOccurrenceID } from "@/runtime/process-occurrence"
import { MessageTable, ToolPartRequestTable, WorkerTurnDescriptorTable } from "@/session/session.sql"
import { and, asc, desc, eq, sql, Database } from "@/storage/db"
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
import {
  currentTaskIngressEpochInTransaction,
  coordinationStoppedInTransaction,
  dispatchCoveredByStop,
} from "./task-stop-fence"
import { assertProcessLivenessOwnerInTransaction, ProcessLivenessOwnerUnavailableError } from "./process-liveness"
import {
  acquireControlLeaseInTransaction,
  assertControlLeaseInTransaction,
  ControlLeaseFenceLostError,
  currentControlLeaseInTransaction,
  releaseControlLease,
  releaseControlLeaseInTransaction,
  releaseControlLeaseOnErrorPath,
  renewControlLease,
  type ControlLease,
} from "./control-lease"
import {
  dispatchLineageRow,
  findDispatchLineageByDispatchIDInTransaction,
  freezeDispatchAdapterInput,
  parseDispatchLineagePayload,
  type DispatchLineageRow,
} from "./dispatch-lineage-facts"

let dispatchAdmissionLeaseMilliseconds = 120_000
let dispatchAdmissionRenewalMilliseconds = 40_000

export interface DispatchAdmissionOwner {
  lineageArtifactID: string
  leaseID: string
  ownerOccurrenceID: string
  expiresAt: number
}

function dispatchAdmissionOwner(lineageArtifactID: string, lease: ControlLease): DispatchAdmissionOwner {
  return {
    lineageArtifactID,
    leaseID: lease.id,
    ownerOccurrenceID: lease.owner_occurrence_id,
    expiresAt: lease.expires_at,
  }
}

/** Renew one exact pre-effect owner until the descriptor transaction consumes it. */
export function holdDispatchAdmission(owner: DispatchAdmissionOwner): Disposable & { signal: AbortSignal } {
  let closed = false
  let expiresAt = owner.expiresAt
  const fence = new AbortController()
  const renewal = setInterval(() => {
    if (closed) return
    try {
      expiresAt = renewControlLease({
        target: "dispatch_admission",
        targetID: owner.lineageArtifactID,
        leaseID: owner.leaseID,
        ownerOccurrenceID: owner.ownerOccurrenceID,
        leaseMilliseconds: dispatchAdmissionLeaseMilliseconds,
      })
    } catch (error) {
      if (!(error instanceof ControlLeaseFenceLostError) && Date.now() < expiresAt) return
      closed = true
      clearInterval(renewal)
      fence.abort(error)
    }
  }, dispatchAdmissionRenewalMilliseconds)
  renewal.unref?.()
  return {
    signal: fence.signal,
    [Symbol.dispose]() {
      if (closed) return
      closed = true
      clearInterval(renewal)
    },
  }
}

export function releaseDispatchAdmission(owner: DispatchAdmissionOwner): boolean {
  return releaseControlLease({
    target: "dispatch_admission",
    targetID: owner.lineageArtifactID,
    leaseID: owner.leaseID,
    ownerOccurrenceID: owner.ownerOccurrenceID,
    now: Date.now(),
  })
}

export function releaseDispatchAdmissionOnError(owner: DispatchAdmissionOwner): void {
  releaseControlLeaseOnErrorPath({
    target: "dispatch_admission",
    targetID: owner.lineageArtifactID,
    leaseID: owner.leaseID,
    ownerOccurrenceID: owner.ownerOccurrenceID,
    now: Date.now(),
  })
}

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

export function findDispatchLineageBySession(input: {
  taskID: string
  sessionID: string
}): DispatchLineageRow | undefined {
  return Database.use((db) => {
    const row = db
      .select()
      .from(EngineArtifactTable)
      .where(
        and(
          eq(EngineArtifactTable.task_id, input.taskID),
          eq(EngineArtifactTable.kind, "dispatch_lineage"),
          sql`json_extract(${EngineArtifactTable.payload}, '$.child_session_id') = ${input.sessionID}`,
        ),
      )
      .orderBy(desc(EngineArtifactTable.time_created), desc(EngineArtifactTable.id))
      .get()
    return row ? dispatchLineageRow(row) : undefined
  })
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

function dispatchPreparationFinished(db: Database.TxOrDb, lineage: DispatchLineageRow) {
  const acceptedDescriptor = db
    .select({ id: WorkerTurnDescriptorTable.id })
    .from(WorkerTurnDescriptorTable)
    .where(
      and(
        eq(WorkerTurnDescriptorTable.session_id, lineage.payload.child_session_id),
        sql`json_extract(${WorkerTurnDescriptorTable.payload}, '$.dispatchTurn.current_dispatch_id') = ${lineage.dispatchID}`,
      ),
    )
    .get()
  const terminalSettlement = db
    .select({ id: EngineArtifactTable.id })
    .from(EngineArtifactTable)
    .where(
      and(
        eq(EngineArtifactTable.task_id, lineage.taskID),
        eq(EngineArtifactTable.kind, "dispatch_settlement"),
        sql`json_extract(${EngineArtifactTable.payload}, '$.dispatch_id') = ${lineage.dispatchID}`,
      ),
    )
    .get()
  return Boolean(acceptedDescriptor || terminalSettlement)
}

function acquireDispatchPreparation(
  db: Database.TxOrDb, lineage: DispatchLineageRow, ownerProcessOccurrenceID: string, now: number,
  supersedeLeaseID?: string,
) {
  const covered = dispatchCoveredByStop(sql`${lineage.taskID}`, sql`${lineage.payload.orchestrator_message_id}`)
  if (db.get<{ stopped: number }>(sql`SELECT ${covered} AS stopped`)?.stopped) {
    throw new ControlLeaseFenceLostError(`Dispatch ${lineage.dispatchID} creator ingress was stopped`)
  }
  return acquireControlLeaseInTransaction(db, {
    supersedeLeaseID,
    target: "dispatch_admission",
    targetID: lineage.artifactID,
    ownerOccurrenceID: ownerProcessOccurrenceID,
    now,
    leaseMilliseconds: dispatchAdmissionLeaseMilliseconds,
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

/**
 * Atomically claim one real parent Tool occurrence before any child Session or
 * Provider effect. A concurrent loser resolves the exact immutable winner and
 * never receives authority to create physical work.
 */
export function claimDispatchLineage(input: { origin: DispatchLineageOrigin; childSessionID: string; now?: number }): {
  lineage: DispatchLineageRow
  createdNow: boolean
  admission?: DispatchAdmissionOwner
  currentAdmission?: DispatchAdmissionOwner
} {
  const now = input.now ?? Date.now()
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
    let lineage: DispatchLineageRow
    let createdNow = false
    try {
      lineage = recordDispatchLineage({ ...input, now })
      createdNow = true
    } catch (error) {
      const winner =
        input.origin.toolName === "dispatch_agents"
          ? findDispatchLineageByCollectionMember({
              taskID: input.origin.taskID,
              toolPartID: input.origin.toolPartID,
              toolCallID: input.origin.toolCallID,
              memberIndex: input.origin.collectionMemberIndex!,
              memberCount: input.origin.collectionMemberCount!,
            })
          : findDispatchLineageByToolExecution({
              taskID: input.origin.taskID,
              toolPartID: input.origin.toolPartID,
              toolCallID: input.origin.toolCallID,
            })
      if (!winner) throw error
      if (
        !dispatchLineageMatchesClaim({ lineage: winner, origin: input.origin, childSessionID: input.childSessionID })
      ) {
        throw new Error(
          `Dispatch tool occurrence ${input.origin.toolPartID}/${input.origin.toolCallID} claim input drift`,
          { cause: error },
        )
      }
      lineage = winner
    }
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
    const acquisition = acquireDispatchPreparation(db, lineage, ownerProcessOccurrenceID, now)
    return {
      lineage,
      createdNow,
      ...(acquisition.acquired ? { admission: dispatchAdmissionOwner(lineage.artifactID, acquisition.lease) } : {}),
      currentAdmission: dispatchAdmissionOwner(lineage.artifactID, acquisition.lease),
    }
  })
}

export const DispatchLineageTestHooks = Object.freeze({
  replaceAdmissionTiming(input: { leaseMilliseconds: number; renewalMilliseconds: number }): Disposable {
    if (
      !Number.isSafeInteger(input.leaseMilliseconds) ||
      input.leaseMilliseconds <= 0 ||
      !Number.isSafeInteger(input.renewalMilliseconds) ||
      input.renewalMilliseconds <= 0 ||
      input.renewalMilliseconds >= input.leaseMilliseconds
    ) {
      throw new Error("Dispatch admission test timing requires positive renewal shorter than the lease")
    }
    const priorLease = dispatchAdmissionLeaseMilliseconds
    const priorRenewal = dispatchAdmissionRenewalMilliseconds
    dispatchAdmissionLeaseMilliseconds = input.leaseMilliseconds
    dispatchAdmissionRenewalMilliseconds = input.renewalMilliseconds
    return {
      [Symbol.dispose]() {
        dispatchAdmissionLeaseMilliseconds = priorLease
        dispatchAdmissionRenewalMilliseconds = priorRenewal
      },
    }
  },
})

/** Consume the pre-effect admission after the claimed child Session and exact Turn are durable. */
export function commitDispatchLineageSession(
  lineage: DispatchLineageRow,
  admission?: DispatchAdmissionOwner,
  onAccepted?: (db: Database.TxOrDb) => void,
): void {
  Database.transaction((db) => {
    if (admission) {
      assertControlLeaseInTransaction(db, {
        target: "dispatch_admission",
        targetID: lineage.artifactID,
        leaseID: admission.leaseID,
        ownerOccurrenceID: admission.ownerOccurrenceID,
        now: Date.now(),
      })
    }
    const descriptor = db
      .select({ id: WorkerTurnDescriptorTable.id })
      .from(WorkerTurnDescriptorTable)
      .where(
        and(
          eq(WorkerTurnDescriptorTable.session_id, lineage.payload.child_session_id),
          sql`json_extract(${WorkerTurnDescriptorTable.payload}, '$.dispatchTurn.current_dispatch_id') = ${lineage.dispatchID}`,
        ),
      )
      .get()
    if (!descriptor) {
      throw new Error(
        `Dispatch ${lineage.dispatchID} cannot materialize workflow occurrence without its exact durable Turn descriptor`,
      )
    }
    const preparationFailure = db
      .select({ id: EngineArtifactTable.id })
      .from(EngineArtifactTable)
      .where(
        and(
          eq(EngineArtifactTable.task_id, lineage.taskID),
          eq(EngineArtifactTable.kind, "dispatch_settlement"),
          sql`json_extract(${EngineArtifactTable.payload}, '$.dispatch_id') = ${lineage.dispatchID}`,
          sql`json_extract(${EngineArtifactTable.payload}, '$.outcome.kind') = 'infrastructure_failure'`,
          sql`json_type(${EngineArtifactTable.payload}, '$.outcome.session_id') IS NULL`,
        ),
      )
      .get()
    if (preparationFailure)
      throw new Error(`Dispatch ${lineage.dispatchID} preparation already settled before worker acceptance`)
    onAccepted?.(db)
    if (admission) {
      const released = releaseControlLeaseInTransaction(db, {
        target: "dispatch_admission",
        targetID: lineage.artifactID,
        leaseID: admission.leaseID,
        ownerOccurrenceID: admission.ownerOccurrenceID,
        now: Date.now(),
      })
      if (!released) throw new Error(`Dispatch admission ${admission.leaseID} could not be consumed`)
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
