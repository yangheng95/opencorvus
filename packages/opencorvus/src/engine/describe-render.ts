import type { EvidenceLocator } from "@opencorvus-ai/plugin/artifact-catalog"
import { sliceUtf16 } from "@/util/utf8"
import { renderUserRequestSection } from "@/intent/request-prompt"
import type { SessionStatus } from "@/session/status"
import { type MailboxSchedulerMessage } from "./mailbox"
import { type TeamBoardSnapshot, type TeamMessageItem } from "./team-collaboration"
import { type SelectedWorkflowBinding } from "./workflow-binding"
import { type TaskWaitProjection } from "./task-wait"

// ---------------------------------------------------------------------------
// Structured description types (exported for tests / UI)
// ---------------------------------------------------------------------------

export interface CurrentProcessPromptOwnerDesc {
  session_id: string
  session_kind: string
  /** Current process-local lifecycle observation. An idle owner is retained
   * for coordination continuation and is not an executing worker. */
  lifecycle_status: SessionStatus.Info["type"]
}

export interface GoalDesc {
  id: string
  delivery_slice_id: string
  delivery_slice_revision_id: string
  delivery_slice_revision: number
  prior_delivery_slice_revision_id?: string
  title: string
  kind: string
  priority: "blocking" | "advisory"
  objective: string
  acceptance_summary: string
  owned_paths: string[]
  supersede_of?: string
  requirement_set_artifact_id?: string
  requirement_set_artifact_revision?: number
  requirement_set_artifact_sha256?: string
  contract_graph_artifact_id?: string
  contract_graph_artifact_revision?: number
  contract_graph_artifact_sha256?: string
}

export interface StreamFailureDesc {
  artifact_id: string
  time_created: number
  /** Free-text reason recorded by `recordOrchestratorStreamError` —
   *  e.g. "APIError: Provider alibaba-coding-plan returned HTTP 401 …". */
  reason: string
  /** Class name from the AI SDK error (`APIError`, `AbortError`, …) when
   *  the writer captured one. */
  error_name?: string
  /** Orchestrator session id active at the moment of the failure, when
   *  available. */
  session_id?: string
}

export interface InfrastructureFailureDesc {
  artifact_id: string
  time_created: number
  component: string
  operation: string
  reason: string
  error_name?: string
  session_id?: string
  recovery?: import("./process-recovery-fact").ProcessRecoveryFactContext
}

export interface ToolExecuteFailureDesc {
  artifact_id: string
  time_created: number
  session_id?: string
  message_id?: string
  part_id?: string
  tool_name: string
  call_id: string
  reason: string
}

export interface AgentFailureDesc {
  decision_id: string
  time_created: number
  key: string
  reason: string
  goal_id?: string
}

export interface AgentCoordinationRequestDesc {
  request_id: string
  time_created: number
  session_id: string
  agent: string
  origin: "worker_handoff" | "operator_steer"
  message_id?: string
  operator_steer_id?: string
  operator_message?: string
  delivery_slice_subject?: string
  blocking: boolean
  severity: "info" | "blocked" | "failure"
  summary: string
  details: string
  requested_decision: string
  evidence_locators: EvidenceLocator[]
  last_failed_response_id?: string
  last_failed_action_id?: string
  last_action_error?: string
  last_action_failed_at?: number
}

export interface OpenToolCallDesc {
  time_created: number
  session_id: string
  session_kind: string
  message_id: string
  part_id: string
  tool_name: string
  call_id: string
  status: string
}

export interface CompletedToolCallRefDesc {
  time_created: number
  session_id: string
  session_kind: string
  message_id: string
  part_id: string
  tool_name: string
  call_id: string
}

export interface AgentMessageRefDesc {
  time_completed: number
  finish: string | null
  session_id: string
  session_kind: string
  message_id: string
  parent_message_id: string
  agent_id: string
  worker_turn_descriptor_id?: string
  worker_turn_descriptor_error?: string
}

interface TaskWorkflowDispatchDesc {
  artifact_id: string
  dispatch_id: string
  workflow_occurrence_id: string
  session_id: string
  target_agent_id: string
  member_name?: string
  responsibility?: string
  boundary?: string
  owned_paths?: string[]
  depends_on?: string[]
  join_mode?: "all" | "any"
  model?: string
  max_steps?: number
  delivery_slice_revision_ids: string[]
  session_status: {
    type: string
    reason?: string
    error?: string
    summary?: string
    emitted_at: number
  } | null
  settlement: { artifact_id: string; outcome_kind: string; final_message_id: string | null } | null
  terminal_success: boolean
}

export interface TaskDispatchExecutionDesc {
  /** Optional provenance snapshots, never an execution plan or readiness projection. */
  references: SelectedWorkflowBinding[]
  dispatches: (TaskWorkflowDispatchDesc & { reference: SelectedWorkflowBinding; reference_node_id: string | null })[]
}

export interface TaskDesc {
  id: string
  title: string
  status: "running" | "inactive"
  source: string
  request: string
  clarifications?: string
  goals: GoalDesc[]
  /** Actual immutable dispatch/Session observations and optional references reconstructed
   * for every natural Orchestrator wake. This is evidence, not persisted step
   * state or a Host scheduling gate. */
  dispatch_execution?: TaskDispatchExecutionDesc
  /** Complete current-process prompt-controller inventory for this Task.
   * Includes the root Orchestrator and subject-scoped workers. */
  current_process_prompt_owners?: CurrentProcessPromptOwnerDesc[]
  budget: {
    max_executor_groups: number
  }
  /** Host/runtime/tooling failures remain independent of expert and Task
   * business outcomes. */
  recent_infrastructure_failures?: InfrastructureFailureDesc[]
  /** Recent orchestrator-stream-error artifacts (newest first, capped at
   *  STREAM_FAILURE_PROMPT_CAP). Most entries are wakes whose LLM stream
   *  aborted before any decision was made. The orchestrator LLM reads this
   *  list on its next wake and decides from the current task context — there
   *  is no engine state machine that auto-handles them (rule 13). Empty /
   *  undefined when the task has had no such artifacts since
   *  `task.time_started`. */
  recent_stream_failures?: StreamFailureDesc[]
  recent_tool_execute_failures?: ToolExecuteFailureDesc[]
  /** Persisted unfinished tool calls in the task Session tree without an
   *  actual process-owned prompt controller. This is diagnostic evidence,
   *  never a lifecycle or admission predicate. */
  open_tool_calls_without_current_owner?: OpenToolCallDesc[]
  /** Complete stable-ref inventory for completed specialist/control messages
   *  whose physical stream reached a recorded completion. Payloads remain in
   *  the exact Message Parts and are not copied into this ephemeral prompt
   *  projection. */
  agent_message_refs?: AgentMessageRefDesc[]
  /** Complete stable-ref inventory for completed specialist tool calls. This
   *  is independent of assistant-message completion because a process may
   *  stop after a tool result is durable but before the enclosing message
   *  receives a completion timestamp. */
  completed_tool_call_refs?: CompletedToolCallRefDesc[]
  /** Earliest unsettled waits for the current execution epoch. */
  task_scheduled_waits?: Pick<TaskWaitProjection, "id" | "status" | "dueAt" | "reason">[]
  task_scheduled_waits_truncated?: boolean
  /** Recent sub-agent session failures recorded in decision_log phase
   *  "agent_error". These are the model-visible counterpart to overlay red
   *  session cards: provider quota, network, schema, and terminal session
   *  errors that would otherwise live only in User Interface (UI) / log status. */
  recent_agent_failures?: AgentFailureDesc[]
  /** Pending worker/operator-to-orchestrator coordination requests. These are durable
   *  coordination facts: a worker or operator asked for an explicit scheduling decision.
   *  The orchestrator must answer through `respond_agent_coordination` or take
   *  another visible lifecycle action; do not inject private steering without
   *  a request id. */
  pending_agent_coordination?: AgentCoordinationRequestDesc[]
  /** Total durable pending requests before the bounded prompt projection. */
  pending_agent_coordination_total?: number
  /** True when pending_agent_coordination is only a prefix of the durable set. */
  pending_agent_coordination_truncated?: boolean
  /** Ordinary worker progress, status, and notification messages. They are
   *  durable task evidence for the next natural scheduler wake, not a wake
   *  trigger, lifecycle transition, or pending decision request. */
  recent_mailbox_messages?: MailboxSchedulerMessage[]
  /** Event-sourced shared team board state for dynamic multi-agent collaboration. */
  team_board?: TeamBoardSnapshot
  /** Recent peer-to-peer, broadcast, and orchestrator-directed team messages. */
  recent_team_messages?: TeamMessageItem[]
}

// ---------------------------------------------------------------------------
// Markdown rendering — the orchestrator prompt consumes this directly.
// ---------------------------------------------------------------------------

function renderGoal(g: GoalDesc): string[] {
  const lines: string[] = []
  lines.push(`### Goal ${g.id}: ${g.title} [${g.priority}, ${g.kind}]`)
  lines.push(`Objective: ${g.objective}`)
  if (g.owned_paths.length > 0) lines.push(`Responsibility paths: ${g.owned_paths.join(", ")}`)
  if (g.acceptance_summary) lines.push(`Acceptance (first 300): ${g.acceptance_summary}`)
  lines.push("State: current_contract_revision")
  lines.push(
    `Delivery Slice identity: stable=${g.delivery_slice_id} | revision_id=${g.delivery_slice_revision_id} | revision=${g.delivery_slice_revision} | prior_revision=${g.prior_delivery_slice_revision_id ?? "none"}`,
  )
  const revisionParts = [
    g.supersede_of ? `supersedes=${g.supersede_of}` : "root_revision",
    g.requirement_set_artifact_id
      ? `requirement_set=${g.requirement_set_artifact_id}@${g.requirement_set_artifact_revision}`
      : undefined,
    g.contract_graph_artifact_id
      ? `contract_graph=${g.contract_graph_artifact_id}@${g.contract_graph_artifact_revision}`
      : undefined,
  ].filter((part): part is string => Boolean(part))
  lines.push(`Delivery Slice revision: ${revisionParts.join(" | ")}`)

  return lines
}

function renderTaskDispatchExecution(execution: TaskDispatchExecutionDesc | undefined): string[] {
  if (!execution) return []
  const lines = ["## Actual dispatch execution evidence"]
  for (const dispatch of execution.dispatches) {
    const status = dispatch.session_status
      ? `${dispatch.session_status.type}${dispatch.session_status.reason ? `/${dispatch.session_status.reason}` : ""}`
      : "unreported"
    const memberTag = dispatch.member_name ? `member=${dispatch.member_name}; ` : ""
    const joinTag = dispatch.join_mode ? `; join_mode=${dispatch.join_mode}` : ""
    lines.push(
      `- ${memberTag}dispatch_artifact=${dispatch.artifact_id}; dispatch=${dispatch.dispatch_id}; occurrence=${dispatch.workflow_occurrence_id}; session=${dispatch.session_id}; ` +
        `target=${dispatch.target_agent_id}${joinTag}; session_status=${status}; settlement=${dispatch.settlement?.outcome_kind ?? "unsettled"}; terminal_success=${dispatch.terminal_success}; ` +
        `final_message_id=${dispatch.settlement?.final_message_id ?? "(unavailable)"}; delivery_slice_subjects=${dispatch.delivery_slice_revision_ids.join(",") || "(none)"}`,
    )
    if (dispatch.responsibility || dispatch.owned_paths?.length || dispatch.depends_on?.length) {
      const charterParts = [
        dispatch.responsibility ? `responsibility=${truncate(dispatch.responsibility, 160)}` : undefined,
        dispatch.owned_paths?.length ? `owned_paths=${dispatch.owned_paths.join(",")}` : undefined,
        dispatch.depends_on?.length ? `depends_on=${dispatch.depends_on.join(",")}` : undefined,
        dispatch.model ? `model=${dispatch.model}` : undefined,
        dispatch.max_steps !== undefined ? `max_steps=${dispatch.max_steps}` : undefined,
      ].filter((part): part is string => Boolean(part))
      if (charterParts.length > 0) lines.push(`  charter: ${charterParts.join(" | ")}`)
    }
    if (dispatch.reference.kind === "virtual_workflow") {
      lines.push(`  optional_reference=${dispatch.reference.workflow_id}/${dispatch.reference_node_id}`)
    }
  }
  lines.push(
    "These real Tool/Session/dispatch observations establish execution and exact continuation authority. Package workflow references do not define readiness, require a node, restrict future dispatches, or create Host workflow state. Choose actual dependencies, branches and useful local continuations from current evidence.",
  )
  return lines
}

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text
  return sliceUtf16(text, 0, max - 1) + "…"
}

function renderCompletedSpecialistMessageRefs(refs: AgentMessageRefDesc[] | undefined): string[] {
  if (!refs || refs.length === 0) return []

  const groups = new Map<
    string,
    {
      session_id: string
      session_kind: string
      agent_id: string
      messages: AgentMessageRefDesc[]
    }
  >()
  for (const ref of refs) {
    const key = `${ref.session_id}\u0000${ref.session_kind}\u0000${ref.agent_id}`
    const group = groups.get(key)
    if (group) {
      group.messages.push(ref)
      continue
    }
    groups.set(key, {
      session_id: ref.session_id,
      session_kind: ref.session_kind,
      agent_id: ref.agent_id,
      messages: [ref],
    })
  }

  const lines = [`## Completed specialist message refs (${refs.length} across ${groups.size} session/agent groups)`]
  for (const group of groups.values()) {
    lines.push(
      `- agent=${group.agent_id} session=${group.session_id} kind=${group.session_kind} ` +
        `messages_oldest_to_newest=${group.messages.map((message) => `${message.message_id}(finish=${message.finish ?? "unreported"})`).join(",")}`,
    )
    for (const message of group.messages) {
      if (!message.worker_turn_descriptor_error) continue
      lines.push(
        `  - message=${message.message_id} descriptor_error=${truncate(message.worker_turn_descriptor_error, 240)}`,
      )
    }
  }
  lines.push(
    `These are stable references to real completed assistant messages, grouped only to avoid repeating shared ` +
      `Session identity. Every exact message ref remains listed in durable order. Use read_agent_message with the ` +
      `ordered exact message refs that matter in one bounded call; the Tool resolves and verifies every persisted Session owner. ` +
      `A completed assistant step is not necessarily a terminal worker report. Use each exact dispatch settlement's ` +
      `final_message_id for that report; neither a finish string nor the newest inventory entry replaces settlement authority.`,
  )
  return lines
}

function renderOrphanedCompletedToolCallRefs(input: {
  messageRefs: AgentMessageRefDesc[] | undefined
  toolRefs: CompletedToolCallRefDesc[] | undefined
}): string[] {
  if (!input.toolRefs || input.toolRefs.length === 0) return []
  const completedMessages = new Set(
    (input.messageRefs ?? []).map((message) => `${message.session_id}\u0000${message.message_id}`),
  )
  const orphaned = input.toolRefs.filter((ref) => !completedMessages.has(`${ref.session_id}\u0000${ref.message_id}`))
  if (orphaned.length === 0) return []

  const groups = new Map<
    string,
    {
      session_id: string
      session_kind: string
      message_id: string
      refs: CompletedToolCallRefDesc[]
    }
  >()
  for (const ref of orphaned) {
    const key = `${ref.session_id}\u0000${ref.session_kind}\u0000${ref.message_id}`
    const group = groups.get(key)
    if (group) {
      group.refs.push(ref)
      continue
    }
    groups.set(key, {
      session_id: ref.session_id,
      session_kind: ref.session_kind,
      message_id: ref.message_id,
      refs: [ref],
    })
  }

  const lines = [
    `## Completed specialist tool-call refs without a projected completed assistant-message ref ` +
      `(${orphaned.length} of ${input.toolRefs.length} completed tool refs)`,
  ]
  for (const group of groups.values()) {
    lines.push(
      `- session=${group.session_id} kind=${group.session_kind} message=${group.message_id} tools=` +
        group.refs.map((ref) => `${ref.tool_name}:call=${ref.call_id}:part=${ref.part_id}`).join(","),
    )
  }
  lines.push(
    `These tool results have no matching entry in the completed assistant-message projection above. The enclosing ` +
      `message may be incomplete, or it may be completed but lack the parent/agent identity required for that ` +
      `projection. Use read_agent_message with the ordered exact message refs that matter; the Tool resolves and ` +
      `verifies every persisted Session owner. The remaining ` +
      `${input.toolRefs.length - orphaned.length} completed tool refs belong to completed messages listed above and ` +
      `are returned by that same exact-message reader. Missing, partial, or conflicting registrations remain evidence ` +
      `for natural Orchestrator judgment; they do not imply business success.`,
  )
  return lines
}

/** Render canonical Task identity alongside the current ingress, independently of worker lifecycle facts. */
export function renderTaskExecutionFact(input: { taskID: string; activityStatus: "running" | "inactive" }): string {
  return (
    `CURRENT TASK CONTEXT: task_id=${input.taskID}; activity_status=${input.activityStatus}. ` +
    "This Task is an interactive multi-turn workspace without terminal lifecycle states; respond naturally when done, " +
    "or dispatch workers / wait when independent work remains."
  )
}

/** Render a TaskDesc as markdown for the Orchestrator system context. */
export function renderTaskDescription(desc: TaskDesc): string {
  const lines: string[] = []
  lines.push(`## Task: ${desc.title} (${desc.status})`)
  lines.push(`Task source: ${desc.source}`)
  lines.push(renderTaskExecutionFact({ taskID: desc.id, activityStatus: desc.status }))
  lines.push(renderUserRequestSection({ heading: "## Request", request: desc.request }))
  if (desc.current_process_prompt_owners && desc.current_process_prompt_owners.length > 0) {
    lines.push("## Current-process prompt owners")
    for (const owner of desc.current_process_prompt_owners) {
      // Keep raw activity milliseconds out of this prefix: they advance every Provider step,
      // while lifecycle is the execution signal the Orchestrator is instructed to use.
      lines.push(`- session=${owner.session_id}; kind=${owner.session_kind}; lifecycle=${owner.lifecycle_status}`)
    }
    lines.push(
      "These are current-now ephemeral prompt-controller facts from this exact Host process, including when the durable view is rewound. Ownership alone does not mean a worker is executing: use the lifecycle field. These observations do not mutate Delivery Slice contracts.",
    )
  }
  lines.push("## Durable evidence")
  lines.push(
    "The Task Artifact Catalog is the only durable evidence inventory. Use artifact_search to enumerate it, pass artifact_locator_ref to artifact_read until complete, and pass artifact_read_ref to artifact_select for each semantic source of a typed output. Complete but unselected reads remain observations; zero selections are valid. This Task description does not copy Artifact IDs, payload summaries, paths, or domain inventories.",
  )
  lines.push(`Runtime facts: agent_parallelism=${desc.budget.max_executor_groups}.`)

  const workflowExecutionLines = renderTaskDispatchExecution(desc.dispatch_execution)
  if (workflowExecutionLines.length > 0) {
    lines.push("")
    lines.push(...workflowExecutionLines)
  }

  const waits = desc.task_scheduled_waits
  if (waits?.length) {
    const count = desc.task_scheduled_waits_truncated ? `earliest ${waits.length} shown, more registered` : waits.length
    lines.push("", `## Active task waits (${count})`)
    for (const wait of waits) {
      lines.push(
        `- wait=${wait.id} status=${wait.status} due=${new Date(wait.dueAt).toISOString()} reason=${truncate(wait.reason, 240)}`,
      )
    }
    lines.push("Scheduled waits have a future deadline. Due waits are awaiting wake acceptance.")
  }

  if (desc.clarifications) {
    lines.push("")
    lines.push(desc.clarifications)
  }

  if (desc.recent_infrastructure_failures && desc.recent_infrastructure_failures.length > 0) {
    lines.push("")
    lines.push(`## Recent infrastructure failures (${desc.recent_infrastructure_failures.length})`)
    for (const failure of desc.recent_infrastructure_failures) {
      const ts = new Date(failure.time_created).toISOString()
      const tag = failure.error_name ? `[${failure.error_name}] ` : ""
      lines.push(
        `- ${ts} component=${failure.component} operation=${failure.operation} ${tag}${truncate(failure.reason, 240)}`,
      )
      if (failure.recovery) {
        lines.push(
          `  physical_evidence=${JSON.stringify(failure.recovery.physical_evidence)}; affected_subjects=${failure.recovery.affected_subjects
            .map((subject) =>
              subject.kind !== "affected_created_session"
                ? `${subject.session_id}/${subject.input_message_id}`
                : `${subject.session_id}/created`,
            )
            .join(", ")}`,
        )
      }
    }
    lines.push(
      `These are Host/runtime/tooling facts. They do not retroactively change any expert report, Session terminal fact, ` +
        `Delivery Slice review, or Task business conclusion. Continue from existing facts. Resolve command-side infrastructure directly, then inspect immutable dispatch lineage. ` +
        `A created-only Session has occurrence_not_committed and does not block the dependency-ready node's one initial dispatch; an occurrence_committed failure must continue through its exact listed dispatch ID. Build cannot replace ` +
        `another responsibility's actual acceptance evidence. Keep the fixed Squad and Phase; do not create a correction Task.`,
    )
  }

  lines.push("")
  if (desc.goals.length === 0) {
    lines.push("## Goals (none authored yet)")
  } else {
    lines.push(`## Goals (${desc.goals.length})`)
    for (const g of desc.goals) {
      lines.push("")
      lines.push(...renderGoal(g))
    }
  }

  if (desc.recent_stream_failures && desc.recent_stream_failures.length > 0) {
    lines.push("")
    lines.push(`## Recent orchestrator stream failures (${desc.recent_stream_failures.length})`)
    for (const f of desc.recent_stream_failures) {
      const ts = new Date(f.time_created).toISOString()
      const tag = f.error_name ? `[${f.error_name}] ` : ""
      lines.push(`- ${ts} ${tag}${truncate(f.reason, 240)}`)
    }
    lines.push(
      `These entries are upstream LLM-call failures that aborted a wake before any decision ` +
        `was made. They are physical interruption evidence, not a Task business rejection. On this wake, continue from the exact durable facts, ` +
        `resolve a recoverable runtime or provider choice autonomously when current configuration permits, and use \`question\` only for an ` +
        `operator-owned key, provider installation, or external-authority choice. Keep the current Phase open or blocked on the named external event.`,
    )
  }

  if (desc.pending_agent_coordination && desc.pending_agent_coordination.length > 0) {
    lines.push("")
    const total = desc.pending_agent_coordination_total ?? desc.pending_agent_coordination.length
    lines.push(
      `## Pending agent coordination requests (${desc.pending_agent_coordination.length} displayed of ${total})`,
    )
    if (desc.pending_agent_coordination_truncated) {
      lines.push(
        `This projection is truncated. Use artifact_search with kind=agent_coordination_request, then ` +
          `artifact_read every matching exact locator to enumerate the complete durable set before concluding ` +
          `that no additional request needs a decision.`,
      )
    }
    for (const request of desc.pending_agent_coordination) {
      const ts = new Date(request.time_created).toISOString()
      const slice = request.delivery_slice_subject ? ` delivery_slice=${request.delivery_slice_subject}` : ""
      const refs =
        request.evidence_locators.length > 0
          ? ` locators=${request.evidence_locators.map((locator) => JSON.stringify(locator)).join(",")}`
          : ""
      const origin = request.origin
      const messageID = request.message_id ? ` message=${request.message_id}` : ""
      lines.push(
        `- ${ts} request=${request.request_id} origin=${origin} agent=${request.agent} session=${request.session_id}${messageID}${slice} ` +
          `blocking=${request.blocking} severity=${request.severity}: ${truncate(request.summary, 220)}`,
      )
      if (request.operator_message) {
        lines.push(`  operator_message: ${truncate(request.operator_message, 420)}`)
      }
      lines.push(`  requested_decision: ${truncate(request.requested_decision, 240)}`)
      lines.push(`  details: ${truncate(request.details, 420)}${refs}`)
      if (request.last_failed_action_id || request.last_action_error) {
        const failedAt = request.last_action_failed_at
          ? ` at=${new Date(request.last_action_failed_at).toISOString()}`
          : ""
        lines.push(
          `  last_failed_action: response=${request.last_failed_response_id ?? "(unknown)"} action=${request.last_failed_action_id ?? "(unknown)"}${failedAt} error=${truncate(request.last_action_error ?? "(missing error)", 240)}`,
        )
      }
    }
    lines.push(
      `These requests are durable worker/operator-to-orchestrator coordination messages. Answer a request with ` +
        `respond_agent_coordination(request_id=...) or choose another visible lifecycle action. ` +
        `Do not use private steering without a request id.`,
    )
  }

  if (desc.recent_mailbox_messages && desc.recent_mailbox_messages.length > 0) {
    lines.push("")
    lines.push(`## Recent squad mailbox messages (${desc.recent_mailbox_messages.length})`)
    for (const message of desc.recent_mailbox_messages) {
      const ts = new Date(message.createdAt).toISOString()
      const progress = message.progress === undefined ? "" : ` progress=${Math.round(message.progress * 100)}%`
      const refs =
        message.evidenceLocators.length > 0
          ? ` locators=${message.evidenceLocators.map((locator) => JSON.stringify(locator)).join(",")}`
          : ""
      lines.push(
        `- ${ts} message=${message.id} category=${message.category} attention=${message.attention} ` +
          `squad=${message.expertSquadID} agent=${message.sourceAgentID} session=${message.sessionID}${progress}: ` +
          `${truncate(message.subject, 220)}`,
      )
      lines.push(`  body: ${truncate(message.body, 420)}${refs}`)
    }
    lines.push(
      `These are ordinary visible squad updates. Read them as execution evidence on this natural wake. ` +
        `They do not require a response unless their content warrants a visible scheduler action; explicit pending decisions remain under agent coordination requests.`,
    )
  }

  if (desc.team_board && desc.team_board.items.length > 0) {
    lines.push("")
    lines.push(
      `## Shared team board (${desc.team_board.counts.completed}/${desc.team_board.counts.total} completed, ${desc.team_board.counts.ready} ready, ${desc.team_board.counts.in_progress} in_progress, ${desc.team_board.counts.blocked} blocked)`,
    )
    for (const item of desc.team_board.items) {
      const owner = item.ownerMemberName
        ? `owner=${item.ownerMemberName}`
        : item.assigneeMemberName
          ? `assignee=${item.assigneeMemberName}`
          : "unclaimed"
      const deps = item.dependsOn.length > 0 ? ` depends_on=${item.dependsOn.join(",")}` : ""
      const unmet = item.unmetDependsOn.length > 0 ? ` unmet=${item.unmetDependsOn.join(",")}` : ""
      const paths = item.ownedPaths.length > 0 ? ` owned_paths=${item.ownedPaths.join(",")}` : ""
      const readyTag = item.ready ? " [READY]" : ""
      lines.push(
        `- ${item.itemID} [${item.status}${readyTag}, ${item.priority}] (${owner}${deps}${unmet}${paths}): ${truncate(item.title, 180)}`,
      )
      const latestNote = item.notes.at(-1)
      if (latestNote?.note) {
        lines.push(`  latest_note (${latestNote.actorMemberName}): ${truncate(latestNote.note, 240)}`)
      }
    }
  }

  if (desc.recent_team_messages && desc.recent_team_messages.length > 0) {
    lines.push("")
    lines.push(`## Recent team collaboration messages (${desc.recent_team_messages.length})`)
    for (const msg of desc.recent_team_messages) {
      const ts = new Date(msg.createdAt).toISOString()
      const target =
        msg.recipientType === "member"
          ? (msg.recipientMemberName ?? msg.recipientSessionID ?? "member")
          : msg.recipientType
      lines.push(
        `- ${ts} id=${msg.id} [${msg.kind}] ${msg.senderMemberName} -> ${target}: ${truncate(msg.subject, 180)} — ${truncate(msg.body, 320)}`,
      )
    }
  }

  if (desc.open_tool_calls_without_current_owner && desc.open_tool_calls_without_current_owner.length > 0) {
    lines.push("")
    lines.push(
      `## Open tool calls without current process owner (${desc.open_tool_calls_without_current_owner.length})`,
    )
    for (const f of desc.open_tool_calls_without_current_owner) {
      const ts = new Date(f.time_created).toISOString()
      lines.push(
        `- ${ts} ${f.tool_name} status=${f.status} call=${f.call_id} session=${f.session_id} kind=${f.session_kind} message=${f.message_id} part=${f.part_id}`,
      )
    }
    lines.push(
      `Each entry is a persisted assistant tool call in this task's session tree with no completion/error result ` +
        `and no current-process session owner. Treat it as execution evidence from a previous interrupted wake; ` +
        `inspect the immutable workflow execution evidence before acting. Settle the physical interruption, then use initial for a dependency-ready occurrence_not_committed node or the exact dispatch ID for an occurrence_committed continuation. Preserve the fixed Squad and Phase; ` +
        `ask the operator only for external authority, destructive approval, or an irreducible product decision.`,
    )
  }

  const completedMessageRefLines = renderCompletedSpecialistMessageRefs(desc.agent_message_refs)
  if (completedMessageRefLines.length > 0) {
    lines.push("")
    lines.push(...completedMessageRefLines)
  }

  const orphanedToolRefLines = renderOrphanedCompletedToolCallRefs({
    messageRefs: desc.agent_message_refs,
    toolRefs: desc.completed_tool_call_refs,
  })
  if (orphanedToolRefLines.length > 0) {
    lines.push("")
    lines.push(...orphanedToolRefLines)
  }

  if (desc.recent_agent_failures && desc.recent_agent_failures.length > 0) {
    lines.push("")
    lines.push(`## Recent agent session failures (${desc.recent_agent_failures.length})`)
    for (const f of desc.recent_agent_failures) {
      const ts = new Date(f.time_created).toISOString()
      const goal = f.goal_id ? ` goal=${f.goal_id}` : ""
      lines.push(`- ${ts} ${f.key}${goal}: ${truncate(f.reason, 360)}`)
    }
    lines.push(
      `These entries are failed agent/tool sessions made visible to this prompt. ` +
        `Treat quota/network/provider failures as failed physical child Sessions of the current Task; an attached Delivery Slice revision is only an evidence subject. ` +
        `Inspect immutable dispatch lineage: use initial when the affected dependency-ready node is occurrence_not_committed, and continue only an occurrence_committed node through its exact dispatch ID. A mandatory non-Build node's terminal-success evidence and Artifact cannot be transferred to Build. ` +
        `Do not create a new Task or infer a fresh Task start merely because the latest wake repeats the original request.`,
    )
  }

  if (desc.recent_tool_execute_failures && desc.recent_tool_execute_failures.length > 0) {
    lines.push("")
    lines.push(`## Recent tool execution failures (${desc.recent_tool_execute_failures.length})`)
    for (const f of desc.recent_tool_execute_failures) {
      const ts = new Date(f.time_created).toISOString()
      const session = f.session_id ? ` session=${f.session_id}` : ""
      lines.push(`- ${ts} ${f.tool_name} call=${f.call_id}${session}: ${truncate(f.reason, 360)}`)
    }
    lines.push(
      `These entries are persisted tool-call failures with the original ToolFailureCause. ` +
        `Use them as audit evidence. Repair command-side failures directly, then use initial for an affected dependency-ready occurrence_not_committed node or the exact dispatch ID for an occurrence_committed continuation. Build cannot replace another mandatory node's evidence contract. ` +
        `Use a terminal lifecycle decision only for a proven external, destructive, fixed-Squad-authority, or irreducible product-decision blocker.`,
    )
  }

  return lines.join("\n")
}
