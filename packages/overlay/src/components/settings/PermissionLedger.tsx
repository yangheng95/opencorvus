import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js"
import { displayMcpName } from "@opencorvus-ai/util/mcp-name"
import { localeTag, t } from "../../utils/i18n"
import { permissionEffectLabel } from "../../utils/permission-effect-label"
import { describePermissionGrantScope, permissionGrantScopeSummary } from "../../utils/permission-grant-scope"
import { apiJson, isApiAuthorityCurrent, type ApiAuthority } from "../../services/api"
import { formatErrorDetails } from "../../services/diagnostics"
import type { PermissionMode } from "../../services/permission-mode"
import { directoryScopedPath } from "../../services/task-path"
import type { BadgeTone } from "../ui/Badge"
import { Button } from "../ui/Button"
import { Feedback } from "../ui/Feedback"
import { Disclosure } from "../ui/Disclosure"
import type { SegmentedControlOption } from "../ui/SegmentedControl"

// The requested row owns identity; subsequent ledger rows are nullable deltas.
export type PermissionLedgerEvent = {
  id: string
  request_id: string
  event_type: string
  summary: string | null
  tool_name: string | null
  effect_class: string | null
  provider_id: string | null
  provider_kind: string | null
  session_id: string | null
  message_id: string | null
  tool_call_id: string | null
  task_id: string | null
  mode: PermissionMode | null
  scope: Record<string, unknown> | null
  decision_scope: string | null
  source_event_id: string | null
  actor_id: string | null
  reason: string | null
  metadata?: Record<string, unknown> | null
  time_created: number
}

export function permissionProviderLabel(owner: PermissionLedgerEvent | undefined): string | undefined {
  if (!owner || owner.provider_id === null) return
  return owner.provider_kind === "mcp" || owner.provider_kind === "mcp_app"
    ? displayMcpName(owner.provider_id)
    : owner.provider_id
}

export function modeOptions(): SegmentedControlOption<PermissionMode>[] {
  return [
    { value: "ask", label: t("permissions.mode_ask"), tone: "warn" },
    { value: "workspace_auto", label: t("permissions.mode_workspace_auto"), tone: "accent" },
    { value: "full_access", label: t("permissions.mode_full_access"), tone: "bad" },
  ]
}

const eventLabels: Record<string, string> = {
  requested: "permissions.event.requested",
  allowed_once: "permissions.event.allowed_once",
  grant_created: "permissions.event.grant_created",
  grant_used: "permissions.event.grant_used",
  grant_decision_indexed: "permissions.event.grant_decision_indexed",
  denied: "permissions.event.denied",
  expired: "permissions.event.expired",
  revoked: "permissions.event.revoked",
  cancelled: "permissions.event.cancelled",
  stale: "permissions.event.stale",
  execution_started: "permissions.event.execution_started",
  mcp_task_created: "permissions.event.mcp_task_created",
  mcp_task_status: "permissions.event.mcp_task_status",
  execution_succeeded: "permissions.event.execution_succeeded",
  execution_failed: "permissions.event.execution_failed",
  outcome_unknown: "permissions.event.outcome_unknown",
  execution_reconciled: "permissions.event.execution_reconciled",
}
export function eventLabel(event: PermissionLedgerEvent): string {
  if (event.event_type === "allowed_once" && event.actor_id === "full-access-policy")
    return t("permissions.auto_allowed")
  if (event.event_type === "allowed_once" && event.actor_id === "workspace-auto-policy")
    return t("permissions.workspace_auto_allowed")
  if (event.event_type === "allowed_once" && event.actor_id === "permission-rule-policy")
    return t("permissions.rule_allowed")
  return eventLabels[event.event_type] ? t(eventLabels[event.event_type]) : event.event_type
}
export function effectLabel(effect: string | null | undefined): string {
  return permissionEffectLabel(effect)
}
export function scopeLabel(scope: string | null): string {
  if (scope === "task") return t("permissions.scope.task")
  if (scope === "project") return t("permissions.scope.project")
  if (scope === "invocation") return t("permissions.scope.invocation")
  return scope ?? ""
}
export function formatTime(time: number): string {
  return new Date(time).toLocaleString(localeTag(), { dateStyle: "medium", timeStyle: "short" })
}


export function PermissionScope(props: { scope: Record<string, unknown> | null | undefined }) {
  const grantScope = () => describePermissionGrantScope(props.scope)
  const grantSummary = () => permissionGrantScopeSummary(props.scope)
  const resource = () => props.scope?.resource as Record<string, unknown> | undefined
  const paths = () =>
    Array.isArray(resource()?.paths)
      ? (resource()!.paths as unknown[]).filter((value): value is string => typeof value === "string")
      : []
  const endpoint = () => resource()?.endpoint as Record<string, unknown> | undefined
  const hasOriginatingTarget = () => paths().length > 0 || typeof endpoint()?.hostname === "string"
  return (
    <>
      <Show when={grantSummary()}>
        {(summary) => (
          <div data-ui="permission-grant-scope-detail">
            <p class="permission-record-hint">{t("permissions.reusable_scope_label")}</p>
            <p class="permission-scope">{summary()}</p>
          </div>
        )}
      </Show>
      <Show when={hasOriginatingTarget()}>
        <Show when={grantScope().broad}>
          <p class="permission-record-hint">{t("permissions.triggering_request_label")}</p>
        </Show>
        <For each={paths()}>{(path) => <p class="permission-scope">{path}</p>}</For>
        <Show when={typeof endpoint()?.hostname === "string"}>
          <p class="permission-scope">
            {String(endpoint()?.scheme)}://{String(endpoint()?.hostname)}:{String(endpoint()?.port)}
            {String(endpoint()?.pathname)}
          </p>
        </Show>
      </Show>
      <Disclosure.Root>
        <Disclosure.Trigger>{t("permissions.technical_details")}</Disclosure.Trigger>
        <Disclosure.Content>
          <pre class="permission-scope">{JSON.stringify(props.scope, null, 2)}</pre>
        </Disclosure.Content>
      </Disclosure.Root>
    </>
  )
}
export type PermissionRecordScope = { directory: string; authority: ApiAuthority }
type PermissionRecords = PermissionLedgerEvent[]
type PermissionRecordFailure = { error: unknown }
type PermissionRecordRead = { scope: PermissionRecordScope } & (
  | { kind: "loading"; accepted?: PermissionRecords; failure?: PermissionRecordFailure }
  | { kind: "failed"; accepted?: PermissionRecords; failure: PermissionRecordFailure }
  | { kind: "ready"; accepted: PermissionRecords }
)

export function createPermissionRecords(
  resource: "grants" | "history",
  scope: () => PermissionRecordScope | undefined,
  expanded: () => boolean,
) {
  const [read, setRead] = createSignal<PermissionRecordRead>()
  const current = () => read()?.scope === scope() ? read() : undefined
  const accepted = createMemo(() => current()?.accepted)
  const busy = () => current()?.kind === "loading"
  const failure = () => {
    const state = current()
    return state?.kind === "failed" || state?.kind === "loading" ? state.failure : undefined
  }
  let pending: AbortController | undefined
  let refreshButton: HTMLButtonElement | undefined
  let feedback: HTMLDivElement | undefined

  async function refresh(invalidate = false) {
    if (invalidate) {
      pending?.abort()
      setRead(undefined)
    }
    const owner = scope()
    if (!owner || !expanded() || busy()) return
    const controller = new AbortController()
    pending = controller
    const owns = () => !controller.signal.aborted && pending === controller && expanded() &&
      scope() === owner && isApiAuthorityCurrent(owner.authority)
    const previous = accepted()
    setRead({ kind: "loading", scope: owner, accepted: previous, failure: failure() })
    try {
      const records = await apiJson<PermissionRecords>(
        directoryScopedPath(`permission/${resource}`, owner.directory, `permission ${resource}`),
        { authority: owner.authority, signal: controller.signal },
      )
      if (!owns()) return
      if (refreshButton?.isConnected && feedback?.contains(document.activeElement)) {
        refreshButton.focus({ preventScroll: true })
      }
      setRead({ kind: "ready", scope: owner, accepted: records })
    } catch (error) {
      if (owns()) setRead({ kind: "failed", scope: owner, accepted: previous, failure: { error } })
    } finally {
      if (pending === controller) pending = undefined
    }
  }

  createEffect(on([scope, expanded], ([owner, open], previous) => {
    if (owner !== previous?.[0]) setRead(undefined)
    if (owner && open) void refresh()
    onCleanup(() => {
      pending?.abort()
      pending = undefined
      const state = current()
      if (state?.kind !== "loading") return
      if (state.failure) setRead({ ...state, kind: "failed", failure: state.failure })
      else if (state.accepted) setRead({ kind: "ready", scope: state.scope, accepted: state.accepted })
      else setRead(undefined)
    })
  }))

  function Toolbar(props: { description: string }) {
    return (
      <>
        <div class="permission-records-toolbar">
          <p class="permission-record-hint">{props.description}</p>
          <Button
            size="sm"
            variant="outline"
            tone="neutral"
            data-ui={`permissions-${resource}-refresh`}
            disabled={!scope()}
            aria-disabled={busy() || undefined}
            aria-busy={busy() || undefined}
            ref={refreshButton}
            onClick={() => void refresh()}
          >
            {t(busy()
              ? failure() ? "common.retrying" : "common.loading"
              : failure() ? "common.retry" : "common.refresh")}
          </Button>
        </div>
        <Show when={busy() && !failure()}>
          <Feedback>{t(accepted() ? "permissions.refreshing_records" : "permissions.loading")}</Feedback>
        </Show>
        <Show when={failure()}>
          {(issue) => (
            <Feedback ref={feedback} tone="error" details={formatErrorDetails(issue().error)}>
              {t(accepted() ? "permissions.refresh_records_failed" : "permissions.load_failed")}
            </Feedback>
          )}
        </Show>
      </>
    )
  }

  return { current, accepted, refresh, Toolbar }
}

export function operationStatus(events: PermissionLedgerEvent[]): { label: string; tone: BadgeTone } {
  // Each request has one execution attempt. Reconciliation settles an unknown outcome.
  const facts = new Map<string, PermissionLedgerEvent>()
  for (const event of events) {
    const prior = facts.get(event.event_type)
    if (!prior || event.time_created > prior.time_created ||
      (event.time_created === prior.time_created && event.id > prior.id)) facts.set(event.event_type, event)
  }
  const execution = facts.get("execution_reconciled") ?? facts.get("execution_failed") ??
    facts.get("execution_succeeded") ?? facts.get("outcome_unknown") ?? facts.get("execution_started")
  if (execution) {
    const outcome = execution.event_type === "execution_reconciled" ? execution.metadata?.outcome : execution.event_type
    if (outcome === "execution_succeeded") return { label: t("permissions.event.execution_succeeded"), tone: "ok" }
    if (outcome === "execution_failed") return { label: t("permissions.event.execution_failed"), tone: "bad" }
    return { label: eventLabel(execution), tone: outcome === "outcome_unknown" ? "warn" : "accent" }
  }
  const event = facts.get("denied") ?? facts.get("cancelled") ?? facts.get("revoked") ??
    facts.get("expired") ?? facts.get("stale") ?? facts.get("allowed_once") ??
    facts.get("grant_used") ?? facts.get("grant_created") ?? facts.get("requested")
  if (!event) throw new Error("Permission operation has no business or requested history")
  const admission = facts.get("allowed_once")
  if (admission && (event === admission || (event.event_type === "stale" && event.source_event_id === admission.id))) {
    return { label: eventLabel(admission), tone: "muted" }
  }
  return { label: eventLabel(event), tone: event.event_type === "denied" ? "bad" : "muted" }
}
