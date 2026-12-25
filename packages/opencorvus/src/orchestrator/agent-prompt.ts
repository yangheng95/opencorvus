import ORCHESTRATOR_CORE from "@/prompt/core/orchestrator-core.txt"
import { EffectiveGenome } from "@/rsi/effective-genome"
import { ensureSessionGenomePin } from "@/rsi/session-pin"
import { withObservableWorkNarrative } from "@/prompt/fragments/observable-work-narrative"
import { withParticipantMessageLanguage } from "@/prompt/fragments/participant-message-language"
import { DispatchAdapterContractRegistry } from "@/agent/dispatch-adapter-contract"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { appendSchedulerProjectSourceBoundary } from "@/prompt/scoped-project-source-boundary"
import type { Message } from "@/session/message"
import { attachmentPromptSection } from "@/agent/prompt-projection"
import { renderUserRequestSection } from "@/intent/request-prompt"
import { type TaskRow } from "@/engine/store"
import { describeTask, renderTaskDescription, type TaskDesc } from "@/engine/describe"
import { getTaskRootMessage } from "@/task-api/task-root-message"
import { TaskRootMessageProvenance } from "@/protocol/task-root-message-schema"
import { ProtocolStore } from "@/protocol/store"
import { SchedulerMessagePayload } from "@/protocol/schema"
import { missionAcceptanceRepairForEvent, type OrchestratorEvent } from "@/engine/orchestrator-event"
import { assertTaskRootSessionLineage } from "./task-session"
import { renderTaskRuntimeDirectory, renderInitialDispatchContractInstruction } from "./orchestrator-control"

type TaskAttachmentInventoryRef = {
  sha?: string
  url?: string
  mime?: string
  size?: number
  filename?: string
}

export function renderTaskAttachmentInventory(
  attachments: readonly TaskAttachmentInventoryRef[] | undefined,
  appendUserMessage: boolean,
  schedulerCanRead: boolean,
): string {
  const attachmentRefs = (attachments ?? []).flatMap((attachment) =>
    attachment.url && attachment.mime ? [{ ...attachment, url: attachment.url, mime: attachment.mime }] : [],
  )
  const attachmentList = attachmentPromptSection(attachmentRefs)
  if (!attachmentList) return ""
  const inlinedNote = !appendUserMessage
    ? "This is an internal engine wake, so no new user message is created. Use this inventory to cite task attachments; do not claim pixel-level inspection unless visible tool/evidence output proves it."
    : "Multimodal items are refs, not hidden prompt bytes. Do not claim pixel-level inspection unless a visible tool/evidence output proves it."
  const schedulerReadNote = schedulerCanRead
    ? "The active expert squad explicitly projects `read`; use it only for concrete project files required by the package contract."
    : "You do NOT have a `read` tool yourself — do not attempt to fetch reference content."
  return [
    "# Task Attachments",
    "",
    "The user attached the files below to this task. " +
      inlinedNote +
      " " +
      "Text/json refs can be read by sub-agents that expose attachment-reading tools. " +
      schedulerReadNote +
      " " +
      "Intent analysis, Requirements, Architect, Build and general delegated workers receive the complete Task-input attachment inventory automatically. Build stages the original bytes into its worktree references directory. Worker continuations receive the current inventory, including follow-up attachments. For adapters exposing typed attachment selection or role bindings, bind the relevant exact refs according to that contract. Cite relevant files by exact filename and explain their role; inventory presence alone does not prove that the worker read them. Durable Artifact evidence is discovered and completely read by each consumer through the same-Task Artifact catalog.",
    "",
    attachmentList,
  ].join("\n")
}

// ---------------------------------------------------------------------------
// System prompt — split into stable instructions (cacheable) and dynamic context
// ---------------------------------------------------------------------------

/** Static instructions that never change between invocations unless evolved via Harness Genome. */
export const ORCHESTRATOR_INSTRUCTIONS = withParticipantMessageLanguage(withObservableWorkNarrative(ORCHESTRATOR_CORE))

function resolveOrchestratorInstructions(
  sessionID?: string | null,
  options?: { projectID?: string | null; providerID?: string | null; modelID?: string | null },
): string {
  const pin = sessionID
    ? ensureSessionGenomePin({
        sessionID,
        projectID: options?.projectID,
        providerID: options?.providerID,
        modelID: options?.modelID,
      })
    : undefined
  const resolved = EffectiveGenome.resolveText("prompts/core/orchestrator-core.txt", {
    sessionID: sessionID ?? undefined,
    projectID: options?.projectID,
    providerID: options?.providerID,
    modelID: options?.modelID,
    pin,
  })
  return withParticipantMessageLanguage(withObservableWorkNarrative(resolved.content))
}

/**
 * Build the orchestrator system prompt as a two-part array:
 *   [0] = static instructions (stable, benefits from 1h cache TTL)
 *   [1] = dynamic context — Task, Delivery Slice, budget, metric, review,
 *         Session, and Artifact facts. All are derived from durable storage. A scheduler
 *         wake projects its exact source Message body directly from the canonical
 *         Message/Part rows; no second transport body is persisted.
 */
export async function buildSystemParts(
  task: TaskRow,
  event: OrchestratorEvent | undefined,
  schedulerCapability: PromptProfileResolver.ResolvedSchedulerCapability,
  projectedAgents: readonly PromptProfileResolver.ResolvedProjectedAgent[],
  projectDirectory: string,
  agentSessionID: string,
  model?: { providerID: string; modelID: string },
): Promise<{ parts: string[]; snapshot: TaskDesc; wakeIngressDetails: string }> {
  await assertTaskRootSessionLineage(task)
  const instructions = appendSchedulerProjectSourceBoundary(
    await PromptProfileResolver.composeResolvedAgentPrompt({
      taskID: task.id,
      projectDirectory,
      base: resolveOrchestratorInstructions(agentSessionID, {
        projectID: task.project_id,
        providerID: model?.providerID,
        modelID: model?.modelID,
      }),
      capability: schedulerCapability,
    }),
  )
  const ctx: string[] = []
  ctx.push(renderUserRequestSection({ heading: "## Task Request Provenance", request: task.request }))
  ctx.push("")
  ctx.push(renderTaskRuntimeDirectory(projectDirectory))
  ctx.push("")
  // Per-wake root message & acceptance-repair headers change across wakes.
  // Keep them out of `runtime:orchestrator-wake-and-capabilities` (system[1])
  // so system[0..2] stay byte-identical across wakes for KV prefix caching.
  const wakeIngress: string[] = []
  if (event?.rootMessage) {
    wakeIngress.push("## Current Wake Root Message")
    wakeIngress.push(`- message_id=${event.rootMessage.messageID}; kind=${event.rootMessage.kind}`)
    wakeIngress.push(
      "- This exact real-participant Message is the visible current input in the Orchestrator conversation. Its original role, author and body remain in this one Message/Part authority. Read it directly; read_task_message retrieves the same authorized source when needed.",
    )
    if (event.rootMessage.schedulerDelivery) {
      if (!task.session_id) throw new Error(`Task ${task.id} scheduler wake has no root Session.`)
      const currentMessage = await getTaskRootMessage(task, event.rootMessage.messageID)
      if (currentMessage.info.role !== "user") {
        throw new Error(`Task ${task.id} current scheduler Message is not a user-role participant ingress.`)
      }
      const expectedAuthor = event.rootMessage.kind === "mission" ? "mission" : "orchestrator"
      const provenance = TaskRootMessageProvenance.parse(currentMessage.info.extra?.task_root_message)
      const schedulerEvent = ProtocolStore.requireEvent(event.rootMessage.schedulerDelivery.eventID)
      const schedulerPayload = SchedulerMessagePayload.parse(schedulerEvent.payload)
      if (
        currentMessage.info.author !== expectedAuthor ||
        schedulerEvent.type !== "scheduler.message" ||
        provenance.taskID !== task.id ||
        provenance.kind !== event.rootMessage.kind ||
        provenance.schedulerDelivery?.eventID !== event.rootMessage.schedulerDelivery.eventID ||
        provenance.schedulerDelivery.inboxID !== event.rootMessage.schedulerDelivery.inboxID ||
        schedulerPayload.thread_id !== event.rootMessage.schedulerDelivery.threadID ||
        schedulerEvent.replyTo !== event.rootMessage.schedulerDelivery.replyTo
      ) {
        throw new Error(`Task ${task.id} current scheduler Message provenance does not match its wake occurrence.`)
      }
      const body = currentMessage.parts
        .filter((part): part is Message.TextPart => part.type === "text")
        .map((part) => part.text)
        .join("\n")
        .trim()
      if (!body) throw new Error(`Task ${task.id} current scheduler Message has no visible text body.`)
      wakeIngress.push(
        `- scheduler_event_id=${event.rootMessage.schedulerDelivery.eventID}; scheduler_inbox_id=${event.rootMessage.schedulerDelivery.inboxID}; thread_id=${event.rootMessage.schedulerDelivery.threadID}`,
      )
      wakeIngress.push(
        `- message_kind=${schedulerPayload.message_kind}; subject=${JSON.stringify(schedulerPayload.subject)}; source_endpoint=${schedulerEvent.source}; reply_to=${schedulerEvent.replyTo ?? "<none>"}`,
      )
      wakeIngress.push(
        `- The canonical Message is the visible current user input in the Orchestrator Session (body length ${body.length}). Act on this exact envelope and body now.${schedulerPayload.message_kind === "request" ? ` Reply through scheduler_message with kind=reply and reply_to=${event.rootMessage.schedulerDelivery.eventID}.` : ""}`,
      )
    }
    wakeIngress.push("")
  }
  if (missionAcceptanceRepairForEvent(event)) {
    wakeIngress.push("## Current Mission Acceptance Repair")
    wakeIngress.push(
      `- message_id=${missionAcceptanceRepairForEvent(event)!.messageID}; mission_id=${missionAcceptanceRepairForEvent(event)!.missionID}`,
    )
    wakeIngress.push(
      "- Read the exact visible Mission message before deciding. This is a current same-Task repair authority tied to the reviewed terminal occurrence and evidence locators shown in Wake Provenance.",
    )
    wakeIngress.push(
      "- The canonical repair ledger remains the Task obligation; an input receipt alone does not discharge it; dispatch the responsible existing lineage, or record the evidence-backed complete/fail lifecycle decision when no further physical progress authority remains.",
    )
    wakeIngress.push("")
  }
  ctx.push("## Active Projected Worker Identities")
  const usesDispatchFrontier = schedulerCapability.builtInToolIDs.includes("dispatch_agents")
  ctx.push(
    `${usesDispatchFrontier ? "`dispatch_agents.team[].target` and its aligned `dispatches[].dispatch.target`" : "`dispatch_agent.dispatch.target`"} accept only the exact agent IDs below. Choose responsibility from each projection's label, description, target schema, and the active package collaboration contract. \`base_role\` and \`dispatch_adapter_id\` are template metadata, never aliases or scheduler order. \`tools\` is the exact set each projection can call — read it to know what a worker is able to produce and to tell a capability this Squad lacks from one it holds and was never told to use; it is a capability fact, not a routing key, and never overrides the responsibility the contract assigns.`,
  )
  for (const projectedAgent of projectedAgents.toSorted((left, right) =>
    left.identity.agentID.localeCompare(right.identity.agentID),
  )) {
    const adapterFields = DispatchAdapterContractRegistry.inputFieldNames(projectedAgent.identity.dispatchAdapterID)
    ctx.push(
      `- target=${projectedAgent.identity.agentID}; label=${JSON.stringify(projectedAgent.label)}; description=${JSON.stringify(projectedAgent.description ?? "")}; base_role=${projectedAgent.identity.baseRole}; dispatch_adapter_id=${projectedAgent.identity.dispatchAdapterID}; target_fields=${adapterFields.join(",")}; tools=${projectedAgent.projectedToolIDs.toSorted().join(",")}`,
    )
  }
  ctx.push(renderInitialDispatchContractInstruction({ frontier: usesDispatchFrontier }))
  ctx.push("")
  // ── Recovery discipline ──
  // Rendered as one invariant instead of a configuration mode: the orchestrator
  // reads facts and routes one Build repair attempt without a Host retry gate.
  ctx.push("## Recovery Discipline")
  ctx.push(
    "- Inspect actual dispatch lineage and evidence after a failed or interrupted responsibility. Continue an accepted worker Turn through its exact authority; a new independent responsibility may use another initial dispatch of the same capability. Route repairable product or final-deliverable findings to a capable package-owned producer when its real inputs are available. A producer cannot replace another expert's independent judgment or Artifact.",
  )
  ctx.push(
    "- An Integrity concerns verdict whose findings are all advisory is acceptable improvement evidence. Preserve those findings as residual risk; do not dispatch Build or fail the current Task for them.",
  )
  ctx.push(
    "- Inspect immutable dispatch lineage before repair. Continue the exact existing responsibility when it owns the needed change; allocate a new independent responsibility when its boundary warrants it. Require implementation, repair and affected verification until the deliverable exists or the blocker is proven irreducible. Read and select existing canonical package evidence, and publish any genuinely changed result through its owning contract.",
  )
  ctx.push(
    "- Resolve dismissed or unanswered questions through reversible evidence-backed assumptions when possible. Inspect extra commits and moving HEAD against task-owned paths and current behavior, preserve unrelated changes, and route real overlap to Build; commit count or provenance uncertainty alone is not failure evidence.",
  )
  ctx.push(
    "- A local runtime, process, provider, projected-worker, repository, or Tool failure is infrastructure recovery evidence, not operator authority. Never turn it into a continue-or-stop Question and never fail the business Task merely because one repair attempt failed. Recover the exact admitted Tool/member occurrence. Continue worker_turn.current_dispatch_id when present; recovery_authority.dispatch_id identifies the failed dispatch and is a continuation source only when no physical Turn has been accepted. Otherwise expose the concrete active infrastructure blocker through the named recovery and lifecycle surfaces.",
  )
  ctx.push("")

  // ── Scheduler child task context ──
  // Scheduler-child metadata carries lineage and optional scope hints only.
  // It is not an evidence channel. Evidence-dependent stages are owned by a
  // Mission and consume exact Artifact imports on their target Task.
  const meta = (task.metadata as Record<string, unknown> | null) ?? {}
  const parentTask = typeof meta.parent_task === "string" ? meta.parent_task : undefined
  if (parentTask) {
    const scope = Array.isArray(meta.next_task_scope_files) ? (meta.next_task_scope_files as string[]) : []
    const depth = typeof meta.task_chain_depth === "number" ? meta.task_chain_depth : undefined
    ctx.push("## Scheduler Child Context")
    ctx.push(`- Parent task lineage: ${parentTask}`)
    if (depth !== undefined) ctx.push(`- Task chain depth: ${depth}`)
    if (scope.length > 0) ctx.push(`- Suggested scope (focus area): ${scope.join(", ")}`)
    ctx.push("")
  }

  // ── Durable Task fact projection ──
  // The describe layer composes the task snapshot from the append-only event
  // stream (Delivery Slice revisions, domain artifacts,
  // decision_log and answered clarifications). It does NOT read
  // persisted presentation progress — terminal facts come from Task/Session
  // evidence directly. This keeps the LLM's
  // world-view event-sourced: if the cache diverges, the description still
  // reflects reality.
  const snapshot = await describeTask(task.id)

  // The live Task render is its own part rather than the tail of `ctx`.
  //
  // Both are joined with "\n" downstream, so the bytes the Provider receives are
  // identical either way. What changes is what the Host can observe: as one
  // block, a prompt fingerprint can only report that `system[k]` moved, which
  // cannot separate a changed Task state from a changed wake header. That
  // distinction is the first question the context-economics work has to answer,
  // and a single block makes it unanswerable.
  return {
    parts: [instructions, ctx.join("\n"), renderTaskDescription(snapshot)],
    snapshot,
    wakeIngressDetails: wakeIngress.join("\n").trim(),
  }
}
