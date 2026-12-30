import { isLaterLease } from "./control-lease-order"

type TaskRootIngressPolicyFact = {
  id: string
  semanticTurnLimit: number
  activationLimit: number
  absoluteDeadline?: number
}

type TaskRootIngressAcceptedFact = {
  id: string
  taskID: string
  executionEpoch: number
  sequence: number
  policyID: string
  timeAccepted: number
}

export type TaskLifecycleFact =
  | {
      id: string
      kind: "stop_requested"
      stoppedThroughEpoch: number
      stoppedThroughSequence: number
      sequence: number
      time: number
    }
  | {
      id: string
      kind: "stop_settled"
      stoppedThroughEpoch: number
      stoppedThroughSequence: number
      causationID?: string
      sequence: number
      time: number
    }
  | {
      id: string
      kind: "deleted"
      sequence: number
      time: number
    }

export type ActivationLeaseFact = {
  id: string
  targetID: string
  ownerOccurrenceID: string
  timeActivated: number
  expiresAt: number
  released?: boolean
}

export type AssistantTurnFact = {
  id: string
  activationID: string
  predecessorID: string
  timeCompleted: number
  boundary: "tool_calls" | "final" | "provider_error" | "wait"
}

export type DecisionFact = {
  id: string
  assistantMessageID: string
  command: string
}

export type InteractionFact = {
  id: string
  ingressID: string
  assistantMessageID: string
  outcome?: "answered" | "rejected" | "expired"
  resumeAt?: number
  activityRequestID?: string
  questionToolPartID?: string
}

export type ActivityRequestFact = {
  id: string
  activationID: string
  assistantMessageID: string
  idempotency: "transactional" | "stable_key" | "query_required"
}

export type ActivityOutcomeFact = {
  id: string
  requestID: string
  outcome: "completed" | "failed" | "reconciled_unknown"
}

export type TaskRootIngressFacts = {
  /** Set when reading durable evidence observed a violation of the persisted
   * integrity contract. The reduction is total over persisted facts, so a
   * violation is a `host_fault` value here rather than an exception at the
   * reader; see `TaskRootIngressIntegrityError`. */
  integrityViolation?: { message: string }
  ingress: TaskRootIngressAcceptedFact
  policy: TaskRootIngressPolicyFact
  lifecycle: readonly TaskLifecycleFact[]
  leases: readonly ActivationLeaseFact[]
  turns: readonly AssistantTurnFact[]
  decisions: readonly DecisionFact[]
  interactions: readonly InteractionFact[]
  activityRequests: readonly ActivityRequestFact[]
  activityOutcomes: readonly ActivityOutcomeFact[]
  /** Immutable operator decision that this broken occurrence will never run.
   * Other disposition kinds are already derivable from their immutable facts. */
  operatorAbandoned?: { evidenceIDs: readonly string[] }
  /** Committed terminal exhaustion receipt (for example, an unrecoverable
   * runtime/startup failure that exhausted this ingress before consuming its
   * full physical activation budget). */
  exhaustedDisposition?: {
    evidenceIDs: readonly string[]
    reason?: TaskRootIngressExhaustedReason
  }
  inputRejected?: { evidenceIDs: readonly string[] }
}

export type TaskRootIngressExhaustedReason = "semantic_limit" | "activation_limit" | "deadline" | "runtime_error"

type TaskRootIngressHostFaultReason =
  /** An evidence reader raised `TaskRootIngressIntegrityError`. */
  | "evidence_violation"
  /** The policy row read back is not the one this ingress was accepted with. */
  | "policy_drift"
  /** Completed-Turn decisions that no single assistant Turn can own. */
  | "decision_ambiguous"
  /** One activity request carries more than one outcome. */
  | "outcome_ambiguous"
  /** A completed Turn references an activation with no lease fact. */
  | "turn_without_activation"
  /** One ingress holds more than one unresolved Interaction. */
  | "interaction_ambiguous"

export type TaskRootIngressProjection =
  | { state: "host_fault"; reason: TaskRootIngressHostFaultReason }
  | { state: "exhausted"; reason: TaskRootIngressExhaustedReason }
  | { state: "terminal_inapplicable"; boundary: "stopped" | "deleted" }
  | { state: "resolved"; decisionIDs: readonly string[] }
  | { state: "operator_abandoned"; evidenceIDs: readonly string[] }
  | { state: "input_rejected"; evidenceIDs: readonly string[] }
  | { state: "leased"; activationID: string; ownerOccurrenceID: string; expiresAt: number }
  | { state: "reconcile_required"; requestIDs: readonly string[] }
  | { state: "waiting"; interactionID: string; resumeAt?: number }
  | { state: "cancelling"; requestEventID: string }
  | { state: "ready" }

function exactlyOne<T>(values: readonly T[]): T | undefined {
  return values.length === 1 ? values[0] : undefined
}

function stopCoversIngress(
  stop: { stoppedThroughEpoch: number; stoppedThroughSequence: number },
  ingress: { executionEpoch: number; sequence: number },
): boolean {
  if (ingress.executionEpoch < stop.stoppedThroughEpoch) return true
  return ingress.executionEpoch === stop.stoppedThroughEpoch && ingress.sequence <= stop.stoppedThroughSequence
}

export function taskRootIngressReleasesHeadOfLine(projection: TaskRootIngressProjection): boolean {
  return (
    projection.state === "resolved" ||
    projection.state === "terminal_inapplicable" ||
    projection.state === "exhausted" ||
    projection.state === "operator_abandoned" ||
    projection.state === "input_rejected"
  )
}

export function latestTaskRootIngressLease(facts: TaskRootIngressFacts): ActivationLeaseFact | undefined {
  let latest: ActivationLeaseFact | undefined
  for (const lease of facts.leases) {
    if (lease.targetID !== facts.ingress.id) continue
    if (!latest || isLaterLease(lease.timeActivated, lease.id, latest.timeActivated, latest.id)) latest = lease
  }
  return latest
}

function activityOutcomeByRequest(facts: TaskRootIngressFacts): Map<string, readonly ActivityOutcomeFact[]> {
  const grouped = new Map<string, ActivityOutcomeFact[]>()
  for (const outcome of facts.activityOutcomes) {
    const current = grouped.get(outcome.requestID) ?? []
    current.push(outcome)
    grouped.set(outcome.requestID, current)
  }
  return grouped
}

function validDecisionSet(facts: TaskRootIngressFacts): readonly DecisionFact[] | undefined {
  const completedTurnIDs = new Set(facts.turns.map((turn) => turn.id))
  const decisions = facts.decisions.filter((decision) => completedTurnIDs.has(decision.assistantMessageID))
  if (decisions.length === 0) return undefined
  const assistantMessageIDs = new Set(decisions.map((decision) => decision.assistantMessageID))
  if (assistantMessageIDs.size !== 1) return undefined
  if (decisions.length > 1 && decisions.some((decision) => decision.command !== "dispatch_agent")) return undefined
  return decisions.toSorted((left, right) => left.id.localeCompare(right.id))
}

function validFinalReplyTurn(facts: TaskRootIngressFacts): AssistantTurnFact | undefined {
  const outcomes = activityOutcomeByRequest(facts)
  const candidates = facts.turns.filter((turn) => {
    if (turn.boundary !== "final") return false
    const hasUnsettledActivity = facts.activityRequests.some(
      (request) => request.assistantMessageID === turn.id && (outcomes.get(request.id)?.length ?? 0) === 0,
    )
    if (hasUnsettledActivity) return false
    const hasPendingInteraction = facts.interactions.some(
      (interaction) => interaction.assistantMessageID === turn.id && !interaction.outcome,
    )
    return !hasPendingInteraction
  })
  return candidates.at(-1)
}

export function taskRootIngressActivationConsumed(facts: TaskRootIngressFacts, activationID: string): boolean {
  const outcomes = activityOutcomeByRequest(facts)
  const outstanding = facts.activityRequests.some(
    (request) => request.activationID === activationID && (outcomes.get(request.id)?.length ?? 0) === 0,
  )
  if (outstanding) return false
  return facts.turns.some(
    (turn) =>
      turn.activationID === activationID &&
      (turn.boundary === "final" || turn.boundary === "provider_error" || turn.boundary === "wait"),
  )
}

function hostFault(facts: TaskRootIngressFacts): TaskRootIngressHostFaultReason | undefined {
  if (facts.policy.id !== facts.ingress.policyID) return "policy_drift"
  const completedTurnIDs = new Set(facts.turns.map((turn) => turn.id))
  const decisions = facts.decisions.filter((decision) => completedTurnIDs.has(decision.assistantMessageID))
  if (decisions.length > 0 && !validDecisionSet(facts)) return "decision_ambiguous"
  const outcomes = activityOutcomeByRequest(facts)
  if ([...outcomes.values()].some((rows) => rows.length > 1)) return "outcome_ambiguous"
  if (facts.turns.some((turn) => !facts.leases.some((lease) => lease.id === turn.activationID))) {
    return "turn_without_activation"
  }
}

export function taskRootIngressSemanticTurnIDs(facts: TaskRootIngressFacts): string[] {
  return facts.turns
    .filter(
      (turn) =>
        turn.boundary === "final" &&
        !facts.decisions.some((decision) => decision.assistantMessageID === turn.id) &&
        !facts.interactions.some((interaction) => interaction.assistantMessageID === turn.id),
    )
    .map((turn) => turn.id)
}

export function taskRootIngressSemanticAttemptIDs(facts: TaskRootIngressFacts): string[] {
  return taskRootIngressSemanticTurnIDs(facts)
}

export const CANCELLATION_RECONCILE_WAKE_MS = 15_000

export type TaskRootIngressWakeClassification =
  | { class: "absorbing" }
  | { class: "finite_wake"; wakeAt: number }
  | { class: "operator_gated"; surface: "infrastructure_fact" | "interaction" }
  | { class: "fifo_deferred" }

function minDefined(left: number | undefined, right: number | undefined): number | undefined {
  if (left === undefined) return right
  if (right === undefined) return left
  return Math.min(left, right)
}

function finiteWake(instant: number, absoluteDeadline: number | undefined): TaskRootIngressWakeClassification {
  return { class: "finite_wake", wakeAt: minDefined(instant, absoluteDeadline)! }
}

function deadlineOr(
  absoluteDeadline: number | undefined,
  fallback: TaskRootIngressWakeClassification,
): TaskRootIngressWakeClassification {
  return absoluteDeadline === undefined ? fallback : { class: "finite_wake", wakeAt: absoluteDeadline }
}

function assertNever(value: never): never {
  throw new Error(`Unhandled Task-root ingress projection: ${JSON.stringify(value)}`)
}

export function classifyTaskRootIngressWake(
  projection: TaskRootIngressProjection,
  absoluteDeadline: number | undefined,
  now: number,
): TaskRootIngressWakeClassification {
  switch (projection.state) {
    case "resolved":
    case "terminal_inapplicable":
    case "operator_abandoned":
    case "input_rejected":
      return { class: "absorbing" }
    case "leased":
      return finiteWake(projection.expiresAt, absoluteDeadline)
    case "waiting":
      return projection.resumeAt !== undefined
        ? finiteWake(projection.resumeAt, absoluteDeadline)
        : deadlineOr(absoluteDeadline, { class: "operator_gated", surface: "interaction" })
    case "cancelling":
      return finiteWake(now + CANCELLATION_RECONCILE_WAKE_MS, absoluteDeadline)
    case "reconcile_required":
      return deadlineOr(absoluteDeadline, { class: "operator_gated", surface: "interaction" })
    case "host_fault":
      return { class: "operator_gated", surface: "infrastructure_fact" }
    case "exhausted":
      return { class: "operator_gated", surface: "infrastructure_fact" }
    case "ready":
      return deadlineOr(absoluteDeadline, { class: "fifo_deferred" })
    default:
      return assertNever(projection)
  }
}

/** Total reduction over durable facts. Its order is part of the public
 * correctness contract: a Host fault wins before any apparent completion, so
 * no ambiguous evidence can be read as a decision and executed. */
export function reduceTaskRootIngressFacts(facts: TaskRootIngressFacts, now: number): TaskRootIngressProjection {
  if (facts.operatorAbandoned) {
    return { state: "operator_abandoned", evidenceIDs: facts.operatorAbandoned.evidenceIDs }
  }
  if (facts.integrityViolation) return { state: "host_fault", reason: "evidence_violation" }
  if (facts.inputRejected) return { state: "input_rejected", evidenceIDs: facts.inputRejected.evidenceIDs }
  const fault = hostFault(facts)
  if (fault) return { state: "host_fault", reason: fault }

  const deleted = exactlyOne(facts.lifecycle.filter((fact) => fact.kind === "deleted"))
  if (deleted) return { state: "terminal_inapplicable", boundary: "deleted" }

  const settledStop = facts.lifecycle.find(
    (fact) => fact.kind === "stop_settled" && stopCoversIngress(fact, facts.ingress),
  )
  if (settledStop) {
    return { state: "terminal_inapplicable", boundary: "stopped" }
  }

  const decisions = validDecisionSet(facts)
  if (decisions) return { state: "resolved", decisionIDs: decisions.map((decision) => decision.id) }

  const finalReply = validFinalReplyTurn(facts)
  if (finalReply) return { state: "resolved", decisionIDs: [finalReply.id] }

  if (facts.exhaustedDisposition) {
    const reason: TaskRootIngressExhaustedReason =
      facts.exhaustedDisposition.reason ??
      (facts.policy.absoluteDeadline !== undefined && now >= facts.policy.absoluteDeadline
        ? "deadline"
        : taskRootIngressSemanticTurnIDs(facts).length >= facts.policy.semanticTurnLimit
          ? "semantic_limit"
          : "activation_limit")
    return { state: "exhausted", reason }
  }

  const latest = latestTaskRootIngressLease(facts)
  const live = latest && !latest.released && latest.expiresAt > now
  if (live && !taskRootIngressActivationConsumed(facts, latest.id)) {
    return {
      state: "leased",
      activationID: latest.id,
      ownerOccurrenceID: latest.ownerOccurrenceID,
      expiresAt: latest.expiresAt,
    }
  }

  const outcomes = activityOutcomeByRequest(facts)
  const pendingReconciliationRequests = new Set(
    facts.interactions
      .filter((interaction) => !interaction.outcome && (interaction.activityRequestID || interaction.questionToolPartID))
      .map((interaction) => (interaction.activityRequestID ?? interaction.questionToolPartID)!),
  )
  const unknown = facts.activityRequests.filter(
    (request) =>
      (outcomes.get(request.id)?.length ?? 0) === 0 &&
      !pendingReconciliationRequests.has(request.id) &&
      (!live || taskRootIngressActivationConsumed(facts, request.activationID)),
  )
  if (unknown.length > 0)
    return { state: "reconcile_required", requestIDs: unknown.map((request) => request.id).toSorted() }

  // Any unsettled stop wave pauses execution until `task.stop.settled` commits:
  // ingresses covered by the stop wave then become `terminal_inapplicable`, while
  // newer follow-up ingresses past the stop wave's sequence immediately activate.
  const settledRequestIDs = new Set(
    facts.lifecycle
      .filter((fact): fact is Extract<TaskLifecycleFact, { kind: "stop_settled" }> => fact.kind === "stop_settled")
      .map((fact) => fact.causationID)
      .filter((id): id is string => Boolean(id)),
  )
  const pendingStopRequest = facts.lifecycle.find(
    (fact) => fact.kind === "stop_requested" && !settledRequestIDs.has(fact.id),
  )
  if (pendingStopRequest) return { state: "cancelling", requestEventID: pendingStopRequest.id }

  if (facts.policy.absoluteDeadline !== undefined && now >= facts.policy.absoluteDeadline) {
    return { state: "exhausted", reason: "deadline" }
  }

  const waiting = facts.interactions
    .filter(
      (interaction) =>
        interaction.ingressID === facts.ingress.id &&
        !interaction.outcome &&
        (interaction.questionToolPartID !== undefined ||
          interaction.resumeAt === undefined ||
          interaction.resumeAt > now),
    )
    .toSorted((left, right) => left.id.localeCompare(right.id))
  if (waiting.length > 1) return { state: "host_fault", reason: "interaction_ambiguous" }
  if (waiting[0])
    return {
      state: "waiting",
      interactionID: waiting[0].id,
      ...(waiting[0].resumeAt === undefined ? {} : { resumeAt: waiting[0].resumeAt }),
    }

  if (facts.leases.filter((lease) => lease.targetID === facts.ingress.id).length >= facts.policy.activationLimit) {
    return { state: "exhausted", reason: "activation_limit" }
  }
  return { state: "ready" }
}
