import { createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../../services/api"
import { formatErrorDetails } from "../../services/diagnostics"
import { rsiGatewayInstance, rsiRevision } from "../../services/rsi-event-inbox"
import {
  fetchRsiOperation,
  fetchRsiOverview,
  triggerRsiEvolution,
  updateRsiPolicy,
  type RsiAssetKind,
  type RsiEvolveOutcome,
  type RsiEvolveResponse,
  type RsiOverviewResponse,
  type RsiScope,
  type RsiTier,
} from "../../services/rsi-genome"
import { localeTag, t } from "../../utils/i18n"
import { pending } from "./rsi-presentation"

export { pending }

type OverviewLoadState =
  | { status: "loading" }
  | { status: "error"; error: unknown }
  | { status: "ready"; data: RsiOverviewResponse; scope: RsiScope; directory: string; authorityRevision: number }

export function formatTimestamp(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "-"
  return new Date(ms).toLocaleString(localeTag(), {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
}

export function restoredVersionTitle(commit: string) {
  return commit === "factory"
    ? t("rsi.event.restoredFactory")
    : t("rsi.event.restoredVersion", { version: commit.slice(0, 8) })
}

export function outcomeTitle(state: RsiEvolveOutcome) {
  return t(`rsi.operation.${state}`)
}
function outcomeTone(res: RsiEvolveResponse): "info" | "warning" | "error" {
  return ["conflict", "failed", "rejected"].includes(res.state)
    ? "error"
    : res.state === "reconciling"
      ? "warning"
      : "info"
}
export function operationDetail(res: RsiEvolveResponse) {
  if (res.reasonCode === res.state) return ""
  const detail = reasonLabel(res.reasonCode) ?? t("rsi.reason.details")
  return detail === outcomeTitle(res.state) ? "" : detail
}
export function reasonLabel(reason: string) {
  switch (reason) {
    case "cancelled":
      return t("rsi.operation.cancelled")
    case "unsettled_usage":
      return t("rsi.operation.pending")
    case "replay_step_limit":
      return t("rsi.reason.stepLimit")
    case "operation_interrupted":
      return t("rsi.reason.interrupted")
    case "task_execution_failed":
      return t("rsi.reason.taskFailed")
    case "rubric_invalid_response":
    case "rubric_inconclusive":
      return t("rsi.reason.review")
    case "activated":
    case "promoted":
      return t("rsi.operation.activated")
    case "approval_rejected":
      return t("rsi.reason.declined")
    case "budget_ledger_inconsistent":
      return t("rsi.reason.ledger")
    case "approval_required":
      return t("rsi.operation.staged")
    case "policy_updated":
      return t("rsi.policy.saved")
    case "no_changes":
      return t("rsi.reason.noChanges")
    case "no_proposal":
      return t("rsi.reason.noProposal")
    case "recovered_from_corruption":
      return t("rsi.reason.recovered")
    case "rolled_back":
    case "circuit_breaker_rollback":
      return t("rsi.reason.rollback")
    case "micro_tool_intervention_unproven":
      return t("rsi.reason.toolEvidence")
    case "skill_intervention_unproven":
      return t("rsi.reason.skillEvidence")
    case "skill_promotion_evidence_required":
      return t("rsi.reason.promotion")
    case "stable_failure_sample":
      return t("rsi.reason.stableFailure")
    case "replay_input_unavailable":
      return t("rsi.reason.inputUnavailable")
    case "passed":
      return t("rsi.reason.calibrated")
    case "insufficient_evidence":
    case "insufficient":
      return t("rsi.reason.missing")
    case "critic_rejected":
    case "critic_inconclusive":
      return t("rsi.reason.review")
    case "meta_regressed":
      return t("rsi.reason.metaRegressed")
    case "meta_insufficient":
      return t("rsi.reason.metaInsufficient")
    case "workspace_unreproducible":
      return t("rsi.reason.source")
    case "invalid_oracle":
    case "rubric_unbound_evidence":
      return t("rsi.reason.proof")
    case "timeout":
      return t("rsi.reason.timeout")
    case "model_not_configured":
      return t("rsi.reason.config")
    case "preparing":
      return t("rsi.reason.preparing")
    case "evaluating":
      return t("rsi.reason.evaluating")
    case "cancel_requested":
      return t("rsi.reason.cancelRequested")
    case "queued":
      return t("rsi.reason.waiting")
    case "genome_budget_exhausted":
      return t("rsi.outcome.budget_exhausted")
    case "evaluation_incomplete":
      return t("rsi.operation.draft")
    case "genome_conflict":
    case "staged_superseded":
      return t("rsi.operation.refresh")
    case "operation_cost_cap_exceeded":
      return t("rsi.operation.cap")
    case "pricing_unavailable":
      return t("rsi.operation.pricing")
    case "provider_unavailable":
      return t("rsi.operation.provider")
    case "quote_overrun":
      return t("rsi.operation.overrun")
    case "builtin_tool_evolution_disabled":
      return t("rsi.reason.builtinToolDisabled")
    case "operator_policy_denied":
      return t("rsi.reason.policyDenied")
    case "curating":
      return t("rsi.reason.curating")
    case "curated_noop":
      return t("rsi.reason.curatedNoop")
    case "curated_no_qualified_evidence":
      return t("rsi.reason.curatedNoEvidence")
    case "evolution_requested":
      return t("rsi.reason.evolutionRequested")
    default:
      return undefined
  }
}

export function createRsiControl(projectDirectory: () => string, enabled: () => boolean = () => true) {
  const [scope, setScope] = createSignal<RsiScope>("global")
  let overviewSequence = 0
  let actionSequence = 0
  const [refreshToken, setRefreshToken] = createSignal(0)
  const [overviewState, setOverviewState] = createSignal<OverviewLoadState>({ status: "loading" })
  const [busyAction, setBusyAction] = createSignal<string | null>(null)
  const [lastAction, setActionBanner] = createSignal<{
    tone: "info" | "warning" | "error"
    titleKey?: string
    operation?: RsiEvolveResponse
    detail?: string
    operationID?: string
    reasonCode?: string
    state?: RsiEvolveOutcome
    activationID?: string | null
  } | null>(null)

  let trackedOperation: RsiEvolveResponse | undefined
  function showOperation(op: RsiEvolveResponse) {
    trackedOperation = pending(op) ? op : undefined
    setActionBanner({
      tone: outcomeTone(op),
      operation: op,
      operationID: op.operationID,
      reasonCode: op.reasonCode,
      state: op.state,
      activationID: op.activationID,
    })
  }
  const effectiveScope = createMemo<RsiScope>(() => {
    if (scope() === "project" && !projectDirectory()) return "global"
    return scope()
  })

  function refresh() {
    setRefreshToken((n) => n + 1)
  }

  onCleanup(() => {
    ++overviewSequence
    ++actionSequence
  })
  createEffect(() => {
    enabled()
    rsiGatewayInstance()
    projectDirectory()
    effectiveScope()
    captureApiAuthority()
    ++actionSequence
    trackedOperation = undefined
    setBusyAction(null)
    setActionBanner(null)
    setOverviewState({ status: "loading" })
  })
  createEffect(() => {
    if (!enabled()) return
    const activeScope = effectiveScope()
    const directory = projectDirectory()
    const sequence = ++overviewSequence
    rsiGatewayInstance()
    rsiRevision()
    refreshToken()
    const authority = captureApiAuthority()
    const controller = new AbortController()
    let poll: ReturnType<typeof setTimeout> | undefined
    onCleanup(() => {
      controller.abort()
      clearTimeout(poll)
    })

    setOverviewState((prev) => (prev.status === "ready" ? prev : { status: "loading" }))
    void fetchRsiOverview({
      scope: activeScope,
      directory: directory || undefined,
      authority,
      signal: controller.signal,
    })
      .then(async (data) => {
        if (sequence !== overviewSequence || controller.signal.aborted || !isApiAuthorityCurrent(authority)) return
        const watched = trackedOperation
        if (watched) {
          const progress =
            data.operations.find((op) => op.operationID === watched.operationID) ??
            (await fetchRsiOperation(watched.operationID, authority))
          if (sequence !== overviewSequence || controller.signal.aborted || !isApiAuthorityCurrent(authority)) return
          if (trackedOperation?.operationID === progress.operationID) showOperation(progress)
        }
        if (trackedOperation || data.operations.some(pending)) poll = setTimeout(refresh, 3000)
        const pointer = activeScope === "project" ? data.project : data.global
        if (!pointer) throw new Error(t("rsi.operation.refresh"))
        if (rsiGatewayInstance() && rsiGatewayInstance() !== data.gatewayInstanceID) {
          throw new Error(t("rsi.operation.refresh"))
        }
        setOverviewState({ status: "ready", data, scope: activeScope, directory, authorityRevision: authority.revision })
      })
      .catch((error) => {
        if (sequence !== overviewSequence || controller.signal.aborted || !isApiAuthorityCurrent(authority)) return
        setOverviewState({ status: "error", error })
      })
  })

  const readyData = createMemo(() => {
    const current = overviewState()
    return current.status === "ready" && enabled() && current.scope === effectiveScope() &&
      current.directory === projectDirectory() && current.authorityRevision === captureApiAuthority().revision &&
      (!rsiGatewayInstance() || current.data.gatewayInstanceID === rsiGatewayInstance()) ? current.data : null
  })

  const activePointer = createMemo(() => {
    const data = readyData()
    if (!data) return null
    return effectiveScope() === "project" ? data.project : data.global
  })

  const actionBanner = createMemo(() => {
    const result = lastAction()
    if (result?.activationID && result.activationID !== activePointer()?.deployment.activationID) return null
    if (result?.state === "staged" && result.operationID !== activePointer()?.stagedOperationID) return null
    if (!result) return null
    const op = result.operation
    return {
      ...result,
      title: op ? op.reasonCode === "rolled_back" && op.candidateCommit
        ? restoredVersionTitle(op.candidateCommit) : outcomeTitle(op.state) : t(result.titleKey!),
      message: op && operationDetail(op),
    }
  })

  function identity(requested: RsiScope = effectiveScope()) {
    const data = readyData()
    const ptr = requested === "global" ? data?.global : data?.project
    if (!ptr) throw new Error(t("rsi.operation.refresh"))
    return { scope: requested, projectID: ptr.projectID, expected: ptr.deployment }
  }

  async function runAction(
    label: string,
    task: () => Promise<RsiEvolveResponse | void>,
  ): Promise<RsiEvolveResponse | undefined> {
    if (busyAction()) return
    const action = ++actionSequence
    trackedOperation = undefined
    setBusyAction(label)
    setActionBanner(null)
    try {
      const outcome = await task()
      if (action !== actionSequence) return
      if (outcome) showOperation(outcome)
      refresh()
      return outcome || undefined
    } catch (error) {
      if (action !== actionSequence) return
      if (error instanceof ApiError && error.status === 409) refresh()
      setActionBanner({
        tone: "error",
        titleKey: error instanceof ApiError && error.status === 409 ? "rsi.operation.refresh" : "rsi.action_failed",
        detail: formatErrorDetails(error),
      })
    } finally {
      if (action === actionSequence) setBusyAction(null)
    }
  }

  const setLearning = (checked: boolean) =>
    runAction("toggle-auto", () => updateRsiPolicy({ ...identity(), autoEvolveEnabled: checked }))

  const curate = (maxTier: RsiTier = 2, targetModules?: RsiAssetKind[]): Promise<RsiEvolveResponse | undefined> =>
    runAction("curate", () =>
      triggerRsiEvolution({
        ...identity(),
        mode: "curate",
        maxTier,
        ...(targetModules?.length ? { targetModules } : {}),
      }),
    )

  return {
    overviewState, readyData, activePointer, effectiveScope, setScope, refresh,
    busyAction, actionBanner, setActionBanner, runAction, identity, setLearning, curate,
  }
}
