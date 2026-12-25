/**
 * Describe layer — render a task's durable facts for Orchestrator judgment.
 *
 * This is the single read-path the orchestrator LLM uses to see "what's going
 * on." It composes an LLM-readable snapshot from durable facts:
 *   - engine_goal (immutable Delivery Slice contract revisions)
 *   - engine_artifact  (domain artifacts and Host observations)
 *   - decision_log     (operator + agent decisions)
 *   - answered clarifications
 *
 * The Orchestrator interprets this visible projection alongside the conversation
 * and tool results. The description contains facts, not an admission verdict.
 */

import { parseAcceptanceSpecs, renderSpecsAsText } from "@/acceptance/types"

import { DecisionLogTable } from "@/decision-log"
import { sliceUtf16 } from "@/util/utf8"

import { ToolFailureCause, renderToolFailureCause } from "@/session/tool-failure-cause"
import { SessionStatus } from "@/session/status"
import { Database, and, asc, desc, eq, gte, sql } from "@/storage/db"
import { countPendingAgentCoordinationRequests, listPendingAgentCoordinationRequests } from "./agent-coordination"
import { listRecentTaskMailboxMessages } from "./mailbox"
import { listTaskTeamMessages, reduceTaskTeamBoard, resolveTaskDispatchMembers } from "./team-collaboration"
import { EngineArtifactTable } from "./engine.sql"
import { findDispatchLineageByArtifactID } from "./dispatch-lineage"
import { parseDispatchLineagePayload } from "./dispatch-lineage-facts"
import { findDispatchSettlementByDispatchID } from "./dispatch-settlement"

import { readTaskWorkflowReferences } from "./workflow-binding-facts"
import { taskExecutionProjectionForTask } from "@/orchestrator/task-event"
import { parseProcessRecoveryFactContext } from "./process-recovery-fact"
import { validateProcessPhysicalEvidence } from "@/runtime/process-occurrence"

import { effectiveMaxAgentParallelism, clarificationTranscriptSection } from "./helpers"
import {
  findTask,
  resolveCurrentGoalMembershipContext,
  listOrchestratorStreamErrorArtifacts,
  listTaskInfrastructureErrorArtifacts,
  listToolExecuteErrorArtifacts,
  type GoalRow,
  type TaskRow,
} from "./store"
import { listOwnedPromptSessionsForTask } from "./runtime"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import { AgentRoleContract } from "@/agent/role-contract"
import { workerReplyBindings } from "@/agent/persisted-execution-identity"
import { MessageTable, SessionTable } from "@/session/session.sql"
import { taskSessionTreeSql } from "./task-session-tree"
import { ProtocolEventTable, protocolEventBelongsToTask } from "@/protocol/protocol.sql"

import { listCurrentTaskWaits } from "./task-wait"
import {
  type CurrentProcessPromptOwnerDesc,
  type GoalDesc,
  type StreamFailureDesc,
  type InfrastructureFailureDesc,
  type ToolExecuteFailureDesc,
  type AgentFailureDesc,
  type AgentCoordinationRequestDesc,
  type OpenToolCallDesc,
  type CompletedToolCallRefDesc,
  type AgentMessageRefDesc,
  type TaskDispatchExecutionDesc,
  type TaskDesc,
  truncate,
} from "./describe-render"
export { type TaskDesc, renderTaskExecutionFact, renderTaskDescription } from "./describe-render"

/** Cap recent stream-failure entries surfaced into the orchestrator prompt.
 *  A chronically failing provider can write an artifact every wake; older
 *  entries add no decision value once the LLM has seen the trend. */
const STREAM_FAILURE_PROMPT_CAP = 5
const INFRASTRUCTURE_FAILURE_PROMPT_CAP = 5
const AGENT_FAILURE_PROMPT_CAP = 5
const TOOL_EXECUTE_FAILURE_PROMPT_CAP = 5
const FAILURE_REASON_PROMPT_MAX_CHARS = 1_000
const FAILURE_REASON_PROMPT_HEAD_CHARS = 600
const FAILURE_REASON_PROMPT_TAIL_CHARS = 300

function boundFailureReason(text: string): string {
  if (text.length <= FAILURE_REASON_PROMPT_MAX_CHARS) return text
  const omitted = text.length - FAILURE_REASON_PROMPT_HEAD_CHARS - FAILURE_REASON_PROMPT_TAIL_CHARS
  const head = sliceUtf16(text, 0, FAILURE_REASON_PROMPT_HEAD_CHARS)
  const tail = text.slice(text.length - FAILURE_REASON_PROMPT_TAIL_CHARS)
  return `${head}\n...[truncated ${omitted} chars; inspect artifact for full text]...\n${tail}`
}
const OPEN_TOOL_CALL_PROMPT_CAP = 5
const AGENT_COORDINATION_PROMPT_CAP = 8
const TASK_SCHEDULED_WAIT_PROMPT_CAP = 5

export function describeProcessRecoveryFact(taskID: string, factID: string) {
  const row = Database.use((db) =>
    db
      .select()
      .from(EngineArtifactTable)
      .where(
        and(
          eq(EngineArtifactTable.id, factID),
          eq(EngineArtifactTable.task_id, taskID),
          eq(EngineArtifactTable.kind, "task-infrastructure-error"),
          eq(EngineArtifactTable.label, "process-recovery"),
        ),
      )
      .get(),
  )
  if (!row) throw new Error(`Task ${taskID} process recovery fact ${factID} is missing`)
  const payload = row.payload as { operation?: unknown; context?: unknown }
  if (
    payload.operation !== "handoff-process-owned-task-execution" &&
    payload.operation !== "recover-interrupted-task-execution"
  ) {
    throw new Error(`Task ${taskID} artifact ${factID} is not a process execution recovery occurrence`)
  }
  const context = parseProcessRecoveryFactContext(payload.context, factID)
  validateProcessPhysicalEvidence(context.physical_evidence)
  for (const subject of context.affected_subjects) {
    const session = Database.use((db) =>
      db
        .select({ id: SessionTable.id, timeCreated: SessionTable.time_created })
        .from(SessionTable)
        .where(eq(SessionTable.id, subject.session_id))
        .get(),
    )
    if (!session) throw new Error(`Process recovery fact ${factID} Session ${subject.session_id} is missing`)
    if (subject.kind === "affected_created_session") {
      if (session.timeCreated !== subject.session_created_at) {
        throw new Error(`Process recovery fact ${factID} created Session identity changed`)
      }
      continue
    }
    const message = Database.use((db) =>
      db
        .select({ id: MessageTable.id })
        .from(MessageTable)
        .where(and(eq(MessageTable.id, subject.input_message_id), eq(MessageTable.session_id, subject.session_id)))
        .get(),
    )
    if (!message) throw new Error(`Process recovery fact ${factID} input message identity changed`)
    const descriptor = subject.worker
      ? WorkerTurnDescriptor.get({ id: subject.worker.worker_turn_descriptor.id, sessionID: subject.session_id })
      : undefined
    if (
      subject.worker &&
      (!descriptor ||
        descriptor.hash !== subject.worker.worker_turn_descriptor.hash ||
        descriptor.payload.messageAuthority.user_message_id !== subject.input_message_id)
    ) {
      throw new Error(`Process recovery fact ${factID} Worker Turn descriptor authority changed`)
    }
    if (subject.kind === "affected_execution") {
      const lifecycleEventID = subject.lifecycle_event_id
      const lifecycle = Database.use((db) =>
        db
          .select({ payload: ProtocolEventTable.payload })
          .from(ProtocolEventTable)
          .where(
            and(
              eq(ProtocolEventTable.id, lifecycleEventID),
              protocolEventBelongsToTask(taskID),
              eq(ProtocolEventTable.session_id, subject.session_id),
              eq(ProtocolEventTable.type, SessionStatus.Event.Status.type),
            ),
          )
          .get(),
      )
      if (lifecycle?.payload?.inputMessageID !== subject.input_message_id) {
        throw new Error(`Process recovery fact ${factID} lifecycle occurrence identity changed`)
      }
    }
    if (subject.worker) {
      const lineage = findDispatchLineageByArtifactID({
        taskID,
        artifactID: subject.worker.dispatch_lineage_artifact_id,
      })
      if (
        !lineage ||
        lineage.payload.child_session_id !== subject.session_id ||
        (descriptor?.payload.dispatchTurn && descriptor.payload.dispatchTurn.current_dispatch_id !== lineage.dispatchID)
      ) {
        throw new Error(`Process recovery fact ${factID} dispatch lineage authority changed`)
      }
    }
  }
  return context
}

function currentProcessPromptOwnersForTask(taskID: string): CurrentProcessPromptOwnerDesc[] {
  return listOwnedPromptSessionsForTask(taskID).map((owner) => ({
    session_id: owner.sessionID,
    session_kind: owner.kind,
    lifecycle_status: SessionStatus.get(owner.sessionID).type,
  }))
}

function listOpenToolCallsWithoutCurrentOwner(task: TaskRow): OpenToolCallDesc[] {
  if (!task.session_id) return []
  const rows = Database.use((db) =>
    db.all<{
      time_created: number
      session_id: string
      session_kind: string
      message_id: string
      part_id: string
      tool_name: string | null
      call_id: string | null
      status: string | null
    }>(sql`
      ${taskSessionTreeSql(task.id)}
      SELECT
        p.time_created AS time_created,
        m.session_id AS session_id,
        st.kind AS session_kind,
        p.message_id AS message_id,
        p.id AS part_id,
        json_extract(p.data, '$.tool') AS tool_name,
        json_extract(p.data, '$.callID') AS call_id,
        'running' AS status
      FROM tool_part_request p
      JOIN message m ON m.id = p.message_id
      JOIN session_tree tree ON tree.id = m.session_id
      JOIN session st ON st.id = tree.id
      LEFT JOIN tool_part_outcome o ON o.request_part_id = p.id
      WHERE o.id IS NULL
      ORDER BY p.time_created DESC, p.id DESC
    `),
  )

  return rows
    .flatMap((row) => {
      const currentStatus = SessionStatus.get(row.session_id)
      if (currentStatus.type === "streaming" || currentStatus.type === "retry") return []
      if (!row.tool_name || !row.call_id || !row.status) return []
      return [
        {
          time_created: row.time_created,
          session_id: row.session_id,
          session_kind: row.session_kind,
          message_id: row.message_id,
          part_id: row.part_id,
          tool_name: row.tool_name,
          call_id: row.call_id,
          status: row.status,
        },
      ]
    })
    .slice(0, OPEN_TOOL_CALL_PROMPT_CAP)
}

function listCompletedToolCallRefs(task: TaskRow): CompletedToolCallRefDesc[] {
  if (!task.session_id) return []
  return Database.use((db) =>
    db.all<CompletedToolCallRefDesc>(sql`
      ${taskSessionTreeSql(task.id)}
      SELECT
        p.time_created AS time_created,
        m.session_id AS session_id,
        st.kind AS session_kind,
        p.message_id AS message_id,
        p.id AS part_id,
        json_extract(p.data, '$.tool') AS tool_name,
        json_extract(p.data, '$.callID') AS call_id
      FROM tool_part_request p
      JOIN message m ON m.id = p.message_id
      JOIN session_tree tree ON tree.id = m.session_id
      JOIN session st ON st.id = tree.id
      JOIN tool_part_outcome o ON o.request_part_id = p.id
      WHERE st.kind NOT IN ('root', 'orchestrator', 'mission', 'system')
        AND json_extract(o.data, '$.outcome') = 'completed'
        AND (
          json_extract(m.data, '$.role') != 'assistant'
          OR json_extract(m.data, '$.time.completed') IS NULL
          OR json_extract(m.data, '$.parentID') IS NULL
          OR json_extract(m.data, '$.agent') IS NULL
        )
      ORDER BY p.time_created, p.id
    `),
  )
    .filter((row) => Boolean(row.tool_name && row.call_id))
    .slice(-OPEN_TOOL_CALL_PROMPT_CAP)
}

function listAgentMessageRefs(task: TaskRow): AgentMessageRefDesc[] {
  if (!task.session_id) return []
  const messages = Database.use((db) =>
    db.all<AgentMessageRefDesc & { accepted_inputs: string | null }>(sql`
      ${taskSessionTreeSql(task.id)}
      SELECT
        CAST(json_extract(m.data, '$.time.completed') AS INTEGER) AS time_completed,
        json_extract(m.data, '$.finish') AS finish,
        m.session_id AS session_id,
        st.kind AS session_kind,
        m.id AS message_id,
        json_extract(m.data, '$.parentID') AS parent_message_id,
        json_extract(m.data, '$.agent') AS agent_id,
        json_extract(m.data, '$.acceptedInputMessageIDs') AS accepted_inputs
      FROM message m
      JOIN session_tree tree ON tree.id = m.session_id
      JOIN session st ON st.id = tree.id
      WHERE st.kind NOT IN ('root', 'orchestrator', 'mission', 'system')
        AND json_extract(m.data, '$.role') = 'assistant'
        AND json_extract(m.data, '$.time.completed') IS NOT NULL
        AND json_extract(m.data, '$.parentID') <> ''
        AND json_extract(m.data, '$.agent') <> ''
      ORDER BY CAST(json_extract(m.data, '$.time.completed') AS INTEGER), m.id
    `),
  )
  const bindings = workerReplyBindings(messages.map(message => ({
    sessionID: message.session_id,
    parentID: message.parent_message_id,
    acceptedInputMessageIDs: message.accepted_inputs === null ? undefined : JSON.parse(message.accepted_inputs),
  })))
  return messages.flatMap(({ accepted_inputs, ...message }, index) => {
    const binding = bindings[index]!
    let descriptorError = "error" in binding ? binding.error : undefined
    let descriptorID = "descriptorID" in binding ? binding.descriptorID : undefined
    if ("descriptor" in binding) {
      const { descriptor } = binding
      descriptorID = descriptor.id
      const fixedRole = AgentRoleContract.isRoleID(message.agent_id) ? AgentRoleContract.get(message.agent_id) : undefined
      if (descriptor.payload.lifecycle.taskID !== task.id) {
        descriptorError = `descriptor ${descriptor.id} does not belong to task ${task.id}`
      } else if (fixedRole?.controlSurface !== "helper" && descriptor.payload.identity.agentID !== message.agent_id) {
        descriptorError = `descriptor ${descriptor.id} agent ${descriptor.payload.identity.agentID} does not match assistant ${message.agent_id}`
      }
    }
    // Intermediate `finish === "tool-calls"` assistant steps can number in the
    // hundreds across a long-horizon Task and remain readable on demand via
    // `read_agent_message` (`inventory_before`). Keep the always-on system
    // projection bounded to terminal/non-intermediate completions and any
    // message carrying a worker-turn descriptor integrity error.
    if (message.finish === "tool-calls" && !descriptorError) return []
    return [
      {
        ...message,
        ...(descriptorID ? { worker_turn_descriptor_id: descriptorID } : {}),
        ...(descriptorError ? { worker_turn_descriptor_error: descriptorError } : {}),
      },
    ]
  })
}

function describeTaskDispatchExecution(task: TaskRow): TaskDispatchExecutionDesc | undefined {
  const references = readTaskWorkflowReferences(task.id)
  const rows = Database.use((db) =>
    db
      .select({ id: EngineArtifactTable.id, payload: EngineArtifactTable.payload })
      .from(EngineArtifactTable)
      .where(and(eq(EngineArtifactTable.task_id, task.id), eq(EngineArtifactTable.kind, "dispatch_lineage")))
      .orderBy(asc(EngineArtifactTable.time_created), asc(EngineArtifactTable.id))
      .all(),
  )
  if (rows.length === 0) return undefined
  const executionByInputMessageID = new Map(
    taskExecutionProjectionForTask(task.id).occurrences.map((occurrence) => [occurrence.inputMessageID, occurrence]),
  )
  const dispatchMembers = resolveTaskDispatchMembers(task.id).byDispatchID
  const dispatches = rows.map((row) => {
    const payload = parseDispatchLineagePayload(row.payload, row.id)
    const member = dispatchMembers.get(payload.dispatch_id)
    const descriptor = WorkerTurnDescriptor.findForDispatch({
      sessionID: payload.child_session_id,
      dispatchID: payload.dispatch_id,
    })
    const execution = descriptor
      ? executionByInputMessageID.get(descriptor.payload.messageAuthority.user_message_id)
      : undefined
    const status = execution?.latest
    const settlement = findDispatchSettlementByDispatchID({ taskID: task.id, dispatchID: payload.dispatch_id })
    return {
      artifact_id: row.id,
      dispatch_id: payload.dispatch_id,
      workflow_occurrence_id: payload.workflow_occurrence_id,
      session_id: payload.child_session_id,
      target_agent_id: payload.target_agent_id,
      ...(member
        ? {
            member_name: member.memberName,
            responsibility: member.responsibility,
            boundary: member.boundary,
            ...(member.ownedPaths.length > 0 ? { owned_paths: member.ownedPaths } : {}),
            ...(member.dependsOn.length > 0 ? { depends_on: member.dependsOn } : {}),
            join_mode: member.joinMode,
            ...(member.model ? { model: member.model } : {}),
            ...(member.maxSteps !== undefined ? { max_steps: member.maxSteps } : {}),
          }
        : {}),
      delivery_slice_revision_ids: payload.delivery_slice_revision_ids,
      reference: payload.workflow_binding,
      reference_node_id: payload.workflow_node_id,
      session_status: status
        ? {
            type: status.status.type,
            ...(status.status.reason ? { reason: status.status.reason } : {}),
            ...(status.status.error ? { error: status.status.error } : {}),
            ...(status.status.summary ? { summary: status.status.summary } : {}),
            emitted_at: status.emittedAt,
          }
        : null,
      settlement: settlement
        ? {
            artifact_id: settlement.artifactID,
            outcome_kind: settlement.payload.outcome.kind,
            final_message_id:
              "final_message_id" in settlement.payload.outcome
                ? (settlement.payload.outcome.final_message_id ?? null)
                : null,
          }
        : null,
      terminal_success: settlement?.payload.outcome.kind === "terminal_success",
    }
  })
  return { references, dispatches }
}

// ---------------------------------------------------------------------------
// Goal description
// ---------------------------------------------------------------------------

function describeGoal(
  goal: GoalRow,
  identity: Pick<
    import("./delivery-slice").DeliverySliceRevisionIdentity,
    "deliverySliceID" | "deliverySliceRevisionID" | "revision" | "priorRevisionID"
  >,
): GoalDesc {
  return {
    id: goal.id,
    delivery_slice_id: identity.deliverySliceID,
    delivery_slice_revision_id: identity.deliverySliceRevisionID,
    delivery_slice_revision: identity.revision,
    prior_delivery_slice_revision_id: identity.priorRevisionID ?? undefined,
    title: goal.title,
    kind: goal.kind ?? "feature",
    priority: goal.priority as "blocking" | "advisory",
    objective: goal.objective,
    acceptance_summary: truncate(
      renderSpecsAsText(parseAcceptanceSpecs(goal.acceptance_specs, `engine_goal ${goal.id}.acceptance_specs`)),
      300,
    ),
    owned_paths: (goal.owned_paths ?? []) as string[],
    supersede_of: goal.supersede_of ?? undefined,
    requirement_set_artifact_id: goal.requirement_set_artifact_id ?? undefined,
    requirement_set_artifact_revision: goal.requirement_set_artifact_revision ?? undefined,
    requirement_set_artifact_sha256: goal.requirement_set_artifact_sha256 ?? undefined,
    contract_graph_artifact_id: goal.contract_graph_artifact_id ?? undefined,
    contract_graph_artifact_revision: goal.contract_graph_artifact_revision ?? undefined,
    contract_graph_artifact_sha256: goal.contract_graph_artifact_sha256 ?? undefined,
  }
}

// ---------------------------------------------------------------------------
// Task description
// ---------------------------------------------------------------------------

export async function describeTask(taskID: string): Promise<TaskDesc> {
  const task = findTask(taskID)
  if (!task) {
    throw new Error(`describeTask: task ${taskID} not found`)
  }
  return describeTaskFromRow(task)
}

async function describeTaskFromRow(task: TaskRow): Promise<TaskDesc> {
  // Rewind is conversation visibility only. Current Delivery Slice contracts
  // and immutable Task workflow facts remain authoritative on every wake.

  const goalContexts = resolveCurrentGoalMembershipContext(task.id).goals
  const currentProcessPromptOwners = currentProcessPromptOwnersForTask(task.id)
  const goals = goalContexts.map((context) => describeGoal(context.goal, context))
  const workflowExecution = describeTaskDispatchExecution(task)

  const maxExecutorGroups = await effectiveMaxAgentParallelism(task)

  // Surface recent orchestrator stream errors so the LLM can read them on
  // the next user-driven wake and decide retry / restart / fail. Runtime
  // restart must not auto-wake active tasks: the overlay restores the task
  // view and waits for a real operator message.
  const streamErrorFloor = task.time_started
  const infrastructureErrorRows = listTaskInfrastructureErrorArtifacts(
    task.id,
    streamErrorFloor,
    INFRASTRUCTURE_FAILURE_PROMPT_CAP,
  )
  const recentInfrastructureFailures: InfrastructureFailureDesc[] = infrastructureErrorRows.map((row) => {
    const payload = (row.payload ?? {}) as {
      component?: string
      operation?: string
      reason?: string
      errorName?: string
      sessionID?: string
      context?: unknown
    }
    const isRecoveryOccurrence =
      payload.operation === "handoff-process-owned-task-execution" ||
      payload.operation === "recover-interrupted-task-execution"
    const recovery = isRecoveryOccurrence ? describeProcessRecoveryFact(task.id, row.id) : undefined
    return {
      artifact_id: row.id,
      time_created: row.time_created,
      component: typeof payload.component === "string" ? payload.component : row.label,
      operation: typeof payload.operation === "string" ? payload.operation : "",
      reason: typeof payload.reason === "string" ? boundFailureReason(payload.reason) : "",
      error_name: typeof payload.errorName === "string" ? payload.errorName : undefined,
      session_id: typeof payload.sessionID === "string" ? payload.sessionID : undefined,
      ...(recovery ? { recovery } : {}),
    }
  })
  const streamErrorRows = listOrchestratorStreamErrorArtifacts(task.id, streamErrorFloor, STREAM_FAILURE_PROMPT_CAP)
  const recentStreamFailures: StreamFailureDesc[] = streamErrorRows.map((row) => {
    const payload = (row.payload ?? {}) as {
      reason?: string
      errorName?: string
      sessionID?: string
    }
    return {
      artifact_id: row.id,
      time_created: row.time_created,
      reason: typeof payload.reason === "string" ? boundFailureReason(payload.reason) : "",
      error_name: typeof payload.errorName === "string" ? payload.errorName : undefined,
      session_id: typeof payload.sessionID === "string" ? payload.sessionID : undefined,
    }
  })
  const toolExecuteRows = listToolExecuteErrorArtifacts(task.id, streamErrorFloor, TOOL_EXECUTE_FAILURE_PROMPT_CAP)
  const recentToolExecuteFailures: ToolExecuteFailureDesc[] = toolExecuteRows.map((row) => {
    const payload = (row.payload ?? {}) as {
      sessionID?: string
      messageID?: string
      partID?: string
      toolName?: string
      callID?: string
      failure?: unknown
    }
    const parsedFailure = ToolFailureCause.safeParse(payload.failure)
    return {
      artifact_id: row.id,
      time_created: row.time_created,
      session_id: typeof payload.sessionID === "string" ? payload.sessionID : undefined,
      message_id: typeof payload.messageID === "string" ? payload.messageID : undefined,
      part_id: typeof payload.partID === "string" ? payload.partID : undefined,
      tool_name: typeof payload.toolName === "string" ? payload.toolName : "",
      call_id: typeof payload.callID === "string" ? payload.callID : "",
      reason: parsedFailure.success ? boundFailureReason(renderToolFailureCause(parsedFailure.data)) : "",
    }
  })

  const recentAgentFailures: AgentFailureDesc[] = Database.use(db =>
    db.select({
      decision_id: DecisionLogTable.id,
      time_created: DecisionLogTable.time_created,
      key: DecisionLogTable.key,
      reason: DecisionLogTable.value,
      goal_id: DecisionLogTable.goal_id,
    })
      .from(DecisionLogTable)
      .where(and(
        eq(DecisionLogTable.task_id, task.id),
        eq(DecisionLogTable.phase, "agent_error"),
        gte(DecisionLogTable.time_created, task.time_started),
      ))
      .orderBy(desc(DecisionLogTable.time_created), desc(DecisionLogTable.id))
      .limit(AGENT_FAILURE_PROMPT_CAP)
      .all()
      .map(row => ({ ...row, reason: boundFailureReason(row.reason), goal_id: row.goal_id ?? undefined })),
  )
  const pendingAgentCoordinationTotal = countPendingAgentCoordinationRequests(task.id)
  const allPendingAgentCoordination = listPendingAgentCoordinationRequests(task.id, undefined, {
    limit: AGENT_COORDINATION_PROMPT_CAP,
  })
  const pendingAgentCoordination: AgentCoordinationRequestDesc[] = allPendingAgentCoordination.map((row) => ({
    request_id: row.payload.request_id,
    time_created: row.timeCreated,
    session_id: row.payload.session_id,
    agent: row.payload.agent,
    origin: row.payload.origin,
    message_id: row.payload.message_id,
    operator_steer_id: row.payload.operator_steer_id,
    operator_message: row.payload.operator_message,
    delivery_slice_subject: row.payload.delivery_slice_subject,
    blocking: row.payload.blocking,
    severity: row.payload.severity,
    summary: row.payload.summary,
    details: row.payload.details,
    requested_decision: row.payload.requested_decision,
    evidence_locators: row.payload.evidence_locators ?? [],
    last_failed_response_id: row.payload.last_failed_response_id,
    last_failed_action_id: row.payload.last_failed_action_id,
    last_action_error: row.payload.last_action_error,
    last_action_failed_at: row.payload.last_action_failed_at,
  }))
  const recentMailboxMessages = listRecentTaskMailboxMessages(task.id)
  const teamBoard = reduceTaskTeamBoard(task.id)
  const recentTeamMessages = listTaskTeamMessages(task.id, { scope: "all", limit: 12 })
  const openToolCallsWithoutCurrentOwner = listOpenToolCallsWithoutCurrentOwner(task)
  const completedToolCallRefs = listCompletedToolCallRefs(task)
  const agentMessageRefs = listAgentMessageRefs(task)
  const waits = listCurrentTaskWaits({ taskID: task.id, limit: TASK_SCHEDULED_WAIT_PROMPT_CAP + 1 })

  return {
    id: task.id,
    title: task.title,
    status: task.activity_status,
    source: task.source,
    request: task.request,
    clarifications: clarificationTranscriptSection(task.id) || undefined,
    goals,
    ...(workflowExecution ? { dispatch_execution: workflowExecution } : {}),
    current_process_prompt_owners: currentProcessPromptOwners.length > 0 ? currentProcessPromptOwners : undefined,
    budget: {
      max_executor_groups: maxExecutorGroups,
    },
    recent_infrastructure_failures: recentInfrastructureFailures.length > 0 ? recentInfrastructureFailures : undefined,
    recent_stream_failures: recentStreamFailures.length > 0 ? recentStreamFailures : undefined,
    recent_tool_execute_failures: recentToolExecuteFailures.length > 0 ? recentToolExecuteFailures : undefined,
    open_tool_calls_without_current_owner:
      openToolCallsWithoutCurrentOwner.length > 0 ? openToolCallsWithoutCurrentOwner : undefined,
    agent_message_refs: agentMessageRefs.length > 0 ? agentMessageRefs : undefined,
    completed_tool_call_refs: completedToolCallRefs.length > 0 ? completedToolCallRefs : undefined,
    task_scheduled_waits: waits.length
      ? waits.slice(0, TASK_SCHEDULED_WAIT_PROMPT_CAP).map(({ id, status, dueAt, reason }) => ({ id, status, dueAt, reason }))
      : undefined,
    task_scheduled_waits_truncated: waits.length > TASK_SCHEDULED_WAIT_PROMPT_CAP ? true : undefined,
    recent_agent_failures: recentAgentFailures.length > 0 ? recentAgentFailures : undefined,
    pending_agent_coordination: pendingAgentCoordination.length > 0 ? pendingAgentCoordination : undefined,
    pending_agent_coordination_total: pendingAgentCoordinationTotal > 0 ? pendingAgentCoordinationTotal : undefined,
    pending_agent_coordination_truncated:
      pendingAgentCoordinationTotal > pendingAgentCoordination.length ? true : undefined,
    recent_mailbox_messages: recentMailboxMessages.length > 0 ? recentMailboxMessages : undefined,
    team_board: teamBoard.items.length > 0 ? teamBoard : undefined,
    recent_team_messages: recentTeamMessages.length > 0 ? recentTeamMessages : undefined,
  }
}
