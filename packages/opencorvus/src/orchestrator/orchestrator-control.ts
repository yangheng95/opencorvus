import z from "zod"
import type { Session } from "@/session"
import { SessionPrompt } from "@/session/prompt/execution"
import { SessionStatus } from "@/session/status"
import type { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { renderAcceptanceRepairEvidenceGuidance } from "@/mission/acceptance-gap"
import { type TaskRow } from "@/engine/store"
import { Database, NotFoundError, and, eq, sql } from "@/storage/db"
import { MessageTable, PartTable } from "@/session/session.sql"
import { describeProcessRecoveryFact } from "@/engine/describe"
import { ProtocolStore } from "@/protocol/store"
import { NamedError } from "@opencorvus-ai/util/error"
import { isDeepStrictEqual } from "node:util"
import { missionAcceptanceRepairForEvent, type OrchestratorEvent } from "@/engine/orchestrator-event"
import { orchestratorControlOccurrenceIdentity } from "@/engine/control-message-identity"
import { isHostRuntimeContextPart } from "@/session/runtime-context-part"

export const OrchestratorControlIdentityConflictError = NamedError.create(
  "OrchestratorControlIdentityConflictError",
  z.object({ message: z.string().min(1), wakeID: z.string().min(1) }),
)

export function hasSessionCreatorMessage(sessionID: string): boolean {
  return Database.use((db) =>
    db
      .select({ id: MessageTable.id })
      .from(MessageTable)
      .where(and(
        eq(MessageTable.session_id, sessionID),
        sql`json_extract(${MessageTable.data}, '$.role') = 'user'`,
        sql`coalesce(json_extract(${MessageTable.data}, '$.extra.task_root_message'), 0) IN (0, '')`,
        sql`coalesce(json_extract(${MessageTable.data}, '$.extra.orchestrator_control_ingress'), 0) IN (0, '')`,
      ))
      .limit(1)
      .get() !== undefined,
  )
}

export function assertSessionCreatorMessageAbsent(sessionID: string): void {
  if (hasSessionCreatorMessage(sessionID)) {
    throw new Error(`Orchestrator Session ${sessionID} already has a creator Message`)
  }
}

export function orchestratorUserText(task: Pick<TaskRow, "request"> & Partial<Pick<TaskRow, "id">>): string {
  return task.request
}

export function renderTaskRuntimeDirectory(projectDirectory: string): string {
  return [
    "## Task Runtime Directory",
    `- Exact current Task directory: ${projectDirectory}`,
    "- Resolve repository reads, writes, commands, and audit copies from this exact operating-system-native directory or from paths relative to it.",
  ].join("\n")
}

export function renderWakeProvenanceNotice(event?: OrchestratorEvent, taskID?: string, wakeID?: string): string {
  const lines = [
    "## Wake Provenance",
    "这是一条 wake 消息，不是用户发送的新消息。",
    "This is a wake message, not a user-authored message.",
  ]
  if (wakeID) lines.push(`Current durable wake occurrence=${wakeID}.`)
  let currentIngressCount = 0

  if (event?.taskWaitActivity) {
    currentIngressCount += 1
    lines.push(
      `Current taskWaitActivity: source=${event.taskWaitActivity.source}; ` +
        `detail=${event.taskWaitActivity.detail}; job_ids=${event.taskWaitActivity.jobIDs.join(",")}. ` +
        "This accepted activity occurrence ended the named scheduled Task wait and triggered the current wake. Decide only from the current Task snapshot; the occurrence itself is not a scheduler outcome or fresh operator authorization.",
    )
  }

  if (event?.taskWaitWake) {
    currentIngressCount += 1
    lines.push(
      `Current taskWaitWake: job_id=${event.taskWaitWake.jobID}; ` +
        `fire_id=${event.taskWaitWake.fireID}; due_at=${new Date(event.taskWaitWake.dueAt).toISOString()}. ` +
        "This exact one-shot wait occurrence triggered the current wake. Decide from the current durable Task snapshot; retry delivery of this occurrence is not a new scheduling occurrence or fresh operator authorization.",
    )
  }

  if (event?.rootMessage) {
    currentIngressCount += 1
    lines.push(
      `Current rootMessage=${event.rootMessage.messageID}; kind=${event.rootMessage.kind}. This exact real-participant message is the visible current input in the Orchestrator conversation; read its original body directly. Use read_task_message when you need to retrieve that exact authorized source again. Do not infer its contents from older conversation history.`,
    )
    if (event.rootMessage.schedulerDelivery) {
      lines.push(
        `Current scheduler delivery event_id=${event.rootMessage.schedulerDelivery.eventID}; inbox_id=${event.rootMessage.schedulerDelivery.inboxID}; thread_id=${event.rootMessage.schedulerDelivery.threadID}. Use that exact event_id as reply_to when the real Message is a scheduler request.`,
      )
    }
  }

  if (missionAcceptanceRepairForEvent(event)) {
    currentIngressCount += 1
    const resume = missionAcceptanceRepairForEvent(event)!
    lines.push(
      `Current Mission acceptance ${resume.mode}: mission_id=${resume.missionID}; mission_session_id=${resume.missionSessionID}; ` +
        `message_id=${resume.messageID}; reviewed_task_observation=${JSON.stringify(resume.reviewedTaskObservation)}; ` +
        `acceptance_ledger_revision_artifact_id=${resume.acceptanceLedgerRevisionArtifactID}; ` +
        `acceptance_gap=${JSON.stringify(resume.acceptanceGap)}. ` +
        `Use the real Message and canonical ledger identified above. ${renderAcceptanceRepairEvidenceGuidance()} Continue existing responsible or verifying nodes in their original lineage; a required node of the same selected virtual workflow that has never committed an occurrence uses its initial Turn. Every such Turn names the current gap and its scoped criteria. Address the gap through the corresponding worker Turn(s) or explain the evidence-backed result directly in your reply.`,
    )
  }

  if (event?.coordinationRequest) {
    currentIngressCount += 1
    lines.push(
      `Current coordinationRequest=${event.coordinationRequest.requestID}. This exact pending request is current ingress for this wake; decide it from the bound coordination and Task evidence rather than from historical requests.`,
    )
  }

  if (event?.processRecovery) {
    currentIngressCount += 1
    if (!taskID) throw new Error("Process recovery wake provenance requires Task identity")
    const recovery = describeProcessRecoveryFact(taskID, event.processRecovery.recoveryFactID)
    lines.push(
      `Current processRecovery=${event.processRecovery.recoveryFactID}; physical_evidence=${JSON.stringify(recovery.physical_evidence)}; ` +
        `affected_subjects=${JSON.stringify(recovery.affected_subjects)}. This exact infrastructure occurrence triggered the current wake. ` +
        `Continue or repair only the referenced input-message/descriptor/dispatch authorities; created-only subjects have no fabricated execution lifecycle.`,
    )
  }

  if (event?.dispatchInfrastructureFailure) {
    currentIngressCount += 1
    const failure = event.dispatchInfrastructureFailure
    lines.push(
      `Current dispatchInfrastructureFailure=${failure.infrastructureFactID}; typed_outcome=${JSON.stringify(failure.outcome)}. ` +
        "This exact accepted worker dispatch failed during physical settlement. Use its Artifact locator, Worker Turn descriptor, and recovery authority as the current infrastructure ingress; do not infer a terminal worker lifecycle or create a second failure fact.",
    )
  }

  if (event?.agentLifecycleDelivery) {
    currentIngressCount += 1
    const delivery = event.agentLifecycleDelivery
    const lifecycle = requireCurrentAgentLifecycleFact(delivery, taskID)
    lines.push(
      `CURRENT LIFECYCLE CONTROL FACT: event_id=${delivery.eventID}; session_id=${delivery.sessionID}; ` +
        `dispatch_id=${delivery.dispatchID}; input_message_id=${lifecycle.inputMessageID}; ` +
        `authoritative_status=${lifecycle.status.type}/${lifecycle.status.reason}; ` +
        `final_message_id=${JSON.stringify(lifecycle.status.final_message_id ?? null)}; ` +
        "physical_turn_state=settled; " +
        `emitted_at=${new Date(lifecycle.emittedAt).toISOString()}; ` +
        `summary=${JSON.stringify(lifecycle.summary)}; error=${JSON.stringify(lifecycle.status.error ?? null)}. ` +
        "This exact terminal lifecycle fact triggered the current wake. The referenced worker is not streaming, running, or awaiting completion. " +
        "Any earlier assistant text or wait reason that described this dispatch as nonterminal is expired historical context; this terminal fact satisfies that wait, so never repeat, extend, or reschedule it for this dispatch. " +
        "The current visible control Turn is authored by the orchestrator and does not quote or impersonate the worker. When final_message_id is non-null, read that exact participant Message rather than selecting another Message from Session history. Use this canonical fact with the current workflow, dispatch lineage, and Artifact snapshot without replacing those authorities, then record the next scheduling or lifecycle decision with its matching real tool call before this decision pass ends.",
    )
  }

  if (currentIngressCount === 0) {
    lines.push(
      "This wake contains no typed current ingress. Historical user messages, retry requests, Task intents, lifecycle occurrences, and coordination requests remain audit history only; do not describe them as what the user currently asks or reuse them as fresh authorization.",
    )
    lines.push(
      "On the initial Task wake, the creator's original request is already in its real participant Message in this Turn. It has no task-root message identity. Read that Message directly.",
    )
  } else {
    lines.push(
      "Only the current ingress facts listed above authorize this wake. Other historical messages, retry intents, and coordination requests remain audit evidence, not additional current requests.",
    )
  }

  return lines.join("\n")
}

export type CurrentOrchestratorControlMessage = {
  messageID: string
  partID: string
  text: string
  extra: {
    orchestrator_control_ingress: {
      ingress_id: string
      predecessor_id: string
    }
  }
}

/**
 * Exact terminal control occurrences have no participant-authored source
 * Message of their own. Persist one visible Orchestrator-authored input so
 * the provider's current conversation tail and the product transcript carry
 * the same ingress. The durable accepted ingress and referenced fact remain the
 * only scheduler authorities; this Message is their delivery projection.
 */
export function currentOrchestratorControlMessage(
  event?: OrchestratorEvent,
  taskID?: string,
  wakeID?: string,
  predecessorID?: string,
): CurrentOrchestratorControlMessage | undefined {
  if (!event) return undefined
  if (!wakeID) throw new Error("Orchestrator control occurrence requires exact durable ingress identity")
  const exactWakeID = wakeID
  const predecessor = predecessorID || exactWakeID
  if (event.rootMessage?.messageID === predecessor) return undefined
  const identity = {
    ingress_id: exactWakeID,
    predecessor_id: predecessor,
  }
  const occurrence = orchestratorControlOccurrenceIdentity(exactWakeID, predecessor)
  return {
    ...occurrence,
    text: [
      "## Orchestrator Control Occurrence",
      "Continue the same unresolved durable ingress from the exact preceding assistant Turn.",
      renderWakeProvenanceNotice(event, taskID, exactWakeID),
    ].join("\n\n"),
    extra: { orchestrator_control_ingress: identity },
  }
}

export function orchestratorControlPromptInput(input: {
  session: Session.Info
  model: { providerID: string; modelID: string }
  control: CurrentOrchestratorControlMessage
}): SessionPrompt.PromptInput {
  return {
    sessionID: input.session.id,
    messageID: input.control.messageID,
    author: "orchestrator",
    model: input.model,
    agent: "orchestrator",
    byteMaterializationProjectID: input.session.projectID,
    noReply: true,
    extra: input.control.extra,
    parts: [
      {
        id: input.control.partID,
        type: "text",
        text: input.control.text,
        kind: "control",
        source: "system",
      },
    ],
  }
}

export function assertOrchestratorControlIdentityUnoccupied(control: CurrentOrchestratorControlMessage): void {
  const messageRow = Database.use((db) =>
    db.select().from(MessageTable).where(eq(MessageTable.id, control.messageID)).get(),
  )
  const partRow = Database.use((db) => db.select().from(PartTable).where(eq(PartTable.id, control.partID)).get())
  if (!messageRow && !partRow) return
  throw new OrchestratorControlIdentityConflictError({
    message: `Orchestrator control occurrence for ingress ${control.extra.orchestrator_control_ingress.ingress_id} is already occupied.`,
    wakeID: control.extra.orchestrator_control_ingress.ingress_id,
  })
}

function assertExactOrchestratorControlMessage(
  existing: Message.WithParts,
  control: CurrentOrchestratorControlMessage,
): void {
  const controlPart = existing.parts.find((candidate) => candidate.id === control.partID)
  const extraParts = existing.parts.filter((candidate) => candidate.id !== control.partID)
  const valid =
    existing.info.role === "user" &&
    existing.info.author === "orchestrator" &&
    existing.info.agent === "orchestrator" &&
    isDeepStrictEqual(existing.info.extra, control.extra) &&
    controlPart?.type === "text" &&
    controlPart.text === control.text &&
    controlPart.kind === "control" &&
    controlPart.source === "system" &&
    controlPart.metadata === undefined &&
    extraParts.every(isHostRuntimeContextPart)
  if (valid) return
  throw new OrchestratorControlIdentityConflictError({
    message:
      `Orchestrator control Message ${control.messageID} does not match exact ingress ` +
      `${control.extra.orchestrator_control_ingress.ingress_id}`,
    wakeID: control.extra.orchestrator_control_ingress.ingress_id,
  })
}

export function controlPreflight(control: CurrentOrchestratorControlMessage, commitParticipantDelivery?: () => void) {
  return (info: Message.User, parts: Message.Part[]) => {
    assertExactOrchestratorControlMessage({ info, parts }, control)
    commitParticipantDelivery?.()
    assertOrchestratorControlIdentityUnoccupied(control)
  }
}

export async function materializeOrReuseCurrentOrchestratorControlMessage(input: {
  session: Session.Info
  model: { providerID: string; modelID: string }
  control: CurrentOrchestratorControlMessage
  commitParticipantDelivery?: () => void
  beforeVisibilityEffects?: () => void
}): Promise<"created" | "reused"> {
  let existing: Message.WithParts | undefined
  try {
    existing = await MessageStore.get({ sessionID: input.session.id, messageID: input.control.messageID })
  } catch (error) {
    if (!NotFoundError.isInstance(error as Error)) throw error
  }
  if (existing) {
    assertExactOrchestratorControlMessage(existing, input.control)
    return "reused"
  }
  // Reject existing occupants before preparation, then recheck under the writer.
  assertOrchestratorControlIdentityUnoccupied(input.control)
  await SessionPrompt.prompt(orchestratorControlPromptInput(input), {
    skipPendingDelivery: true,
    beforeVisibilityEffects: input.beforeVisibilityEffects,
    preflightBundle: controlPreflight(input.control, input.commitParticipantDelivery),
  })
  return "created"
}

export function isCurrentWakeIngress(event?: OrchestratorEvent): boolean {
  return Boolean(
    event?.taskCreation ||
      event?.rootMessage ||
      missionAcceptanceRepairForEvent(event) ||
      event?.coordinationRequest ||
      event?.taskWaitActivity ||
      event?.taskWaitWake ||
      event?.processRecovery ||
      event?.agentLifecycleDelivery ||
      event?.dispatchInfrastructureFailure ||
      event?.note,
  )
}

export function renderInitialDispatchContractInstruction(input?: { frontier?: boolean }): string {
  const callShape = input?.frontier
    ? "Call `dispatch_agents` once with `team` and `dispatches` describing the same complete current dependency-ready frontier in aligned order (optional `join_mode`: `\"all\"` barrier default or `\"any\"` incremental wake). Every team row supplies the visible Task-local `name`, `target`, `responsibility`, `boundary`, `expected_result`, `depends_on`, and optional `owned_paths`, `model` (`provider/model`), and `max_steps` (`1..200`); the Host projects each member's charter and active frontier roster into its Session. Include all mutually independent ready members and keep concurrent write `owned_paths` disjoint."
    : "Call `dispatch_agent` with one target-discriminated `dispatch` object."
  return `- ${callShape} For a new independent responsibility, set \`turn.kind=initial\` and put only the selected row's \`target_fields\` in \`turn.input\`. Omit \`turn.workflow_subject\` for direct work, or supply an exact optional package reference; a reference does not limit independent reuse. \`target\`, \`work_scope\`, and \`use_worktree\` remain dispatch-level fields. Supply every field required by that target schema. When \`instruction\` is listed, it carries the complete bounded work the worker must perform. When \`reason\` is listed, it separately explains why that work is needed now and never substitutes for \`instruction\`. Never copy fields from another target. For a successor Turn, set \`turn.kind=continuation\`, choose exactly one typed \`turn.authority\` (\`coordination_action\` or \`prior_dispatch\`), and provide only incremental \`turn.guidance\` plus exact \`turn.evidence_locators\`; never invent placeholder guidance or a lineage identity.`
}

function requireCurrentAgentLifecycleFact(
  delivery: NonNullable<OrchestratorEvent["agentLifecycleDelivery"]>,
  taskID?: string,
) {
  const exact = ProtocolStore.requireEvent(delivery.eventID)
  if (exact.type !== SessionStatus.Event.Status.type) {
    throw new Error(`Agent lifecycle delivery ${delivery.eventID} references ${exact.type}`)
  }
  if (taskID && exact.taskID !== taskID) {
    throw new Error(`Agent lifecycle delivery ${delivery.eventID} belongs to Task ${exact.taskID ?? "<none>"}`)
  }
  const payloadSessionID = typeof exact.payload?.sessionID === "string" ? exact.payload.sessionID : undefined
  if (exact.sessionID !== delivery.sessionID || payloadSessionID !== delivery.sessionID) {
    throw new Error(`Agent lifecycle delivery ${delivery.eventID} Session identity drifted`)
  }
  const inputMessageID = typeof exact.payload?.inputMessageID === "string" ? exact.payload.inputMessageID.trim() : ""
  if (!inputMessageID) throw new Error(`Agent lifecycle delivery ${delivery.eventID} has no input Message identity`)
  const status = SessionStatus.Info.parse(exact.payload?.status)
  if (status.type !== "terminal") {
    throw new Error(`Agent lifecycle delivery ${delivery.eventID} is not terminal`)
  }
  return {
    inputMessageID,
    status,
    emittedAt: exact.time.emitted,
    summary: exact.summary,
  }
}
