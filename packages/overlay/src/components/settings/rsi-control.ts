import { batch, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../../services/api"
import { formatErrorDetails } from "../../services/diagnostics"
import { rsiDockScope, setRsiDockScope, refreshRsiOverview, rsiOverviewState } from "../../store/rsi-dock"
import { overviewOwner, syncLiveProactiveOverview } from "../../services/rsi-proactive-bubbles"
import { rsiGatewayInstance, rsiRevision } from "../../services/rsi-event-inbox"
import {
  fetchRsiOperation,
  fetchRsiOverview,
  triggerRsiEvolution,
  updateRsiPolicy,
  type RsiAssetKind,
  type RsiEvolveOutcome,
  type RsiEvolveResponse,
  type RsiScope,
  type RsiTier,
} from "../../services/rsi-genome"
import { localeTag, t } from "../../utils/i18n"
import { pending } from "./rsi-presentation"

export { pending }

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
    case "skill_memory_unproven":
      return t("rsi.reason.skillMemory")
    case "skill_benefit_unproven":
      return t("rsi.reason.skillBenefit")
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
    case "curated_evidence_truncated":
      return t("rsi.reason.curatedEvidenceTruncated")
    case "evolution_requested":
      return t("rsi.reason.evolutionRequested")
    default:
      return undefined
  }
}

export function createRsiControl(projectDirectory: () => string, enabled: () => boolean = () => true) {
  const scope = rsiDockScope
  const setScope = setRsiDockScope
  let actionSequence = 0
  const overviewState = rsiOverviewState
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

  const [trackedID, setTrackedID] = createSignal<string>()
  function showOperation(op: RsiEvolveResponse) {
    setTrackedID(pending(op) ? op.operationID : undefined)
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

  const refresh = refreshRsiOverview

  onCleanup(() => {
    ++actionSequence
  })
  createEffect(() => {
    enabled()
    rsiGatewayInstance()
    projectDirectory()
    effectiveScope()
    captureApiAuthority()
    ++actionSequence
    setTrackedID(undefined)
    setBusyAction(null)
    setActionBanner(null)
  })
  const readyData = createMemo(() => {
    const state = overviewState()
    if (!enabled() || state.status === "retired" ||
        state.owner !== overviewOwner(effectiveScope(), projectDirectory(), captureApiAuthority().revision)) return null
    if (state.status === "ready") return state.projection.data
    return state.status === "refreshing" ? state.stale?.data ?? null : null
  })

  // The overview is recent history. Authored operations settle by exact identity.
  function watchOperation(assetID: () => string | undefined, accept: (op: RsiEvolveResponse) => void) {
    createEffect(() => {
      const ids = new Set([trackedID(), assetID()])
      const scopeKey = activePointer()?.scopeKey
      if (!enabled() || !scopeKey) return
      rsiRevision()
      const authority = captureApiAuthority()
      const controller = new AbortController()
      const timers = new Set<ReturnType<typeof setTimeout>>()
      onCleanup(() => {
        controller.abort()
        for (const timer of timers) clearTimeout(timer)
      })
      for (const id of ids) {
        if (!id) continue
        const operationID = id
        const owns = () => !controller.signal.aborted && isApiAuthorityCurrent(authority) &&
          (assetID() === operationID || trackedID() === operationID) && activePointer()?.scopeKey === scopeKey
        async function read() {
          try {
            const operation = await fetchRsiOperation(operationID, authority, controller.signal)
            if (!owns()) return
            if (operation.operationID !== operationID || operation.scopeKey !== scopeKey)
              throw new Error("RSI operation identity mismatch")
            batch(() => {
              if (trackedID() === operationID) showOperation(operation)
              if (assetID() === operationID) accept(operation)
            })
            if (!pending(operation)) {
              refresh()
              return
            }
          } catch (cause) {
            if (!owns()) return
            setActionBanner({ tone: "error", titleKey: "rsi.action_failed", detail: formatErrorDetails(cause) })
          }
          if (owns()) {
            const timer = setTimeout(() => { timers.delete(timer); void read() }, 3000)
            timers.add(timer)
          }
        }
        void read()
      }
    })
  }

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
    const authority = captureApiAuthority()
    const requestedScope = effectiveScope()
    const requestedDir = projectDirectory().trim()
    const requestedProjectID = activePointer()?.projectID
    const owns = () => action === actionSequence && isApiAuthorityCurrent(authority)
    setTrackedID(undefined)
    setBusyAction(label)
    setActionBanner(null)
    try {
      const outcome = await task()
      if (!owns()) return
      if (outcome) showOperation(outcome)
      try {
        const fresh = await fetchRsiOverview({
          scope: requestedScope,
          directory: requestedDir || undefined,
          projectID: requestedScope === "project" ? requestedProjectID : undefined,
          authority,
        })
        if (!owns()) return outcome || undefined
        if (requestedScope === "project" ? fresh.project : fresh.global) {
          syncLiveProactiveOverview(fresh, requestedScope, requestedDir, authority.revision)
        } else {
          refresh()
        }
      } catch {
        if (owns()) refresh()
      }
      return outcome || undefined
    } catch (error) {
      if (!owns()) return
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
    overviewState, readyData, activePointer, watchOperation, effectiveScope, setScope, refresh,
    busyAction, actionBanner, setActionBanner, runAction, identity, setLearning, curate,
  }
}
