import { For, Show } from "solid-js"
import { displayMcpName } from "@opencorvus-ai/util/mcp-name"
import { localeTag, t } from "../../utils/i18n"
import { describePermissionGrantScope, permissionGrantScopeSummary } from "../../utils/permission-grant-scope"
import { apiJson, type ApiAuthority } from "../../services/api"
import type { PermissionMode } from "../../services/permission-mode"
import { directoryScopedPath } from "../../services/task-path"
import type { BadgeTone } from "../ui/Badge"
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
const effectLabels: Record<string, string> = {
  read_local: "permissions.effect.read_local",
  write_local: "permissions.effect.write_local",
  process: "permissions.effect.process",
  network_read: "permissions.effect.network_read",
  external_effect: "permissions.effect.external_effect",
  credential_release: "permissions.effect.credential_release",
  destructive: "permissions.effect.destructive",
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
  return effect && effectLabels[effect] ? t(effectLabels[effect]) : (effect ?? "")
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
type PermissionRecords = { grants: PermissionLedgerEvent[]; history: PermissionLedgerEvent[] }
type PermissionRecordFailure = { error: unknown }
export type PermissionRecordRead = { scope: PermissionRecordScope } & (
  | { kind: "loading"; accepted?: PermissionRecords; failure?: PermissionRecordFailure }
  | { kind: "failed"; accepted?: PermissionRecords; failure: PermissionRecordFailure }
  | { kind: "ready"; accepted: PermissionRecords }
)

export async function permissionRecords(
  { directory, authority }: PermissionRecordScope,
  signal?: AbortSignal,
): Promise<PermissionRecords> {
  const [grants, history] = await Promise.all([
    apiJson<PermissionLedgerEvent[]>(directoryScopedPath("permission/grants", directory, "permission grants"), {
      authority,
      signal,
    }),
    apiJson<PermissionLedgerEvent[]>(directoryScopedPath("permission/history", directory, "permission history"), {
      authority,
      signal,
    }),
  ])
  return { grants, history }
}
export function operationStatus(events: PermissionLedgerEvent[]): { label: string; tone: BadgeTone } {
  // History is newest first. Retirement closes the request, not its execution outcome.
  const execution = events.find((event) =>
    [
      "execution_started",
      "execution_succeeded",
      "execution_failed",
      "outcome_unknown",
      "execution_reconciled",
    ].includes(event.event_type),
  )
  if (execution) {
    const outcome = execution.event_type === "execution_reconciled" ? execution.metadata?.outcome : execution.event_type
    if (outcome === "execution_succeeded") return { label: t("permissions.event.execution_succeeded"), tone: "ok" }
    if (outcome === "execution_failed") return { label: t("permissions.event.execution_failed"), tone: "bad" }
    return { label: eventLabel(execution), tone: outcome === "outcome_unknown" ? "warn" : "accent" }
  }
  const event =
    events.find((entry) => entry.event_type !== "requested" && entry.event_type !== "grant_decision_indexed") ??
    events.find((entry) => entry.event_type === "requested")
  if (!event) throw new Error("Permission operation has no business or requested history")
  // Inline admission retires the continuation in the same transaction. Its
  // source is the exact decision, not a Tool completion or an operator close.
  if (event.event_type === "stale" && event.source_event_id) {
    const admission = events.find((row) => row.id === event.source_event_id && row.event_type === "allowed_once")
    if (admission) return { label: eventLabel(admission), tone: "ok" }
  }
  return { label: eventLabel(event), tone: event.event_type === "denied" ? "bad" : "muted" }
}
