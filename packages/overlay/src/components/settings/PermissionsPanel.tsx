import { formatErrorSummary } from "../../utils/error-details"
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js"
import { displayMcpName } from "@opencorvus-ai/util/mcp-name"
import { formatNumber, localeTag, t, tc } from "../../utils/i18n"
import { describePermissionGrantScope, permissionGrantScopeSummary } from "../../utils/permission-grant-scope"
import { activeProjectDirectory } from "../../services/project-directory"
import { apiJson, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../../services/api"
import { loadConfigInfo } from "../../services/config-load"
import { formatErrorDetails, reportError } from "../../services/diagnostics"
import { appStore } from "../../store/app"
import { boardStore } from "../../store/board"
import { currentPermissionMode, permissionOwnerDirectory, setPermissionMode, type PermissionMode } from "../../services/permission-mode"
import { directoryScopedPath } from "../../services/task-path"
import { workLedgerProject } from "../../services/work-ledger"
import { Badge, type BadgeTone } from "../ui/Badge"
import { Button } from "../ui/Button"
import { Disclosure } from "../ui/Disclosure"
import { Feedback } from "../ui/Feedback"
import { PermissionOperation } from "../PermissionOperation"
import { SegmentedControl, type SegmentedControlOption } from "../ui/SegmentedControl"
import { SettingsEmpty, SettingsGroup, SettingsRow } from "./layout"
import { SettingsProjectScope } from "./SettingsProjectScope"
import { createSettingsProjectFolderPicker, SettingsProjectFolderButton } from "./SettingsProjectFolderButton"

// The requested row owns identity; subsequent ledger rows are nullable deltas.
type PermissionLedgerEvent = {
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

function permissionProviderLabel(owner: PermissionLedgerEvent | undefined): string | undefined {
  if (!owner || owner.provider_id === null) return
  return owner.provider_kind === "mcp" || owner.provider_kind === "mcp_app"
    ? displayMcpName(owner.provider_id)
    : owner.provider_id
}

function modeOptions(): SegmentedControlOption<PermissionMode>[] {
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
function eventLabel(event: PermissionLedgerEvent): string {
  if (event.event_type === "allowed_once" && event.actor_id === "full-access-policy")
    return t("permissions.auto_allowed")
  if (event.event_type === "allowed_once" && event.actor_id === "workspace-auto-policy")
    return t("permissions.workspace_auto_allowed")
  if (event.event_type === "allowed_once" && event.actor_id === "permission-rule-policy")
    return t("permissions.rule_allowed")
  return eventLabels[event.event_type] ? t(eventLabels[event.event_type]) : event.event_type
}
function effectLabel(effect: string | null | undefined): string {
  return effect && effectLabels[effect] ? t(effectLabels[effect]) : (effect ?? "")
}
function scopeLabel(scope: string | null): string {
  if (scope === "task") return t("permissions.scope.task")
  if (scope === "project") return t("permissions.scope.project")
  if (scope === "invocation") return t("permissions.scope.invocation")
  return scope ?? ""
}
function formatTime(time: number): string {
  return new Date(time).toLocaleString(localeTag(), { dateStyle: "medium", timeStyle: "short" })
}


function PermissionScope(props: { scope: Record<string, unknown> | null | undefined }) {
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
type PermissionRecordScope = { directory: string; authority: ApiAuthority }
type PermissionRecords = { grants: PermissionLedgerEvent[]; history: PermissionLedgerEvent[] }
type PermissionRecordFailure = { error: unknown }
type PermissionRecordRead = { scope: PermissionRecordScope } & (
  | { kind: "loading"; accepted?: PermissionRecords; failure?: PermissionRecordFailure }
  | { kind: "failed"; accepted?: PermissionRecords; failure: PermissionRecordFailure }
  | { kind: "ready"; accepted: PermissionRecords }
)

async function permissionRecords(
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
function operationStatus(events: PermissionLedgerEvent[]): { label: string; tone: BadgeTone } {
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

export function PermissionsSettingsGroup() {
  const mode = createMemo(currentPermissionMode)
  const directory = () => permissionOwnerDirectory() || activeProjectDirectory().trim()
  const modeScope = createMemo(() => appStore.connected
    ? { directory: directory(), authority: captureApiAuthority(), epoch: boardStore.selectEpoch }
    : undefined)
  const modeIssue = () => appStore.configLoadIssues.find((issue) => issue.resource === "config")
  const [modeReload, setModeReload] = createSignal<{
    scope: NonNullable<ReturnType<typeof modeScope>>
    button: HTMLButtonElement
    focused: boolean
  }>()
  const refreshingMode = () => {
    const reload = modeReload()
    return reload !== undefined && reload.scope === modeScope()
  }
  let modeControl: HTMLDivElement | undefined
  let recordsTrigger: HTMLElement | undefined
  let modeMounted = true
  onCleanup(() => { modeMounted = false })
  const projectPicker = createSettingsProjectFolderPicker({
    directory,
    projectScopeTrigger: () => recordsTrigger,
  })

  async function refreshMode(button: HTMLButtonElement): Promise<void> {
    const scope = modeScope()
    if (!scope || mode() || refreshingMode()) return
    const reload = { scope, button, focused: document.activeElement === button }
    const owns = () =>
      modeMounted && modeReload() === reload && modeScope() === scope && isApiAuthorityCurrent(scope.authority)
    setModeReload(reload)
    try {
      await loadConfigInfo(undefined, { directory: scope.directory, authority: scope.authority })
      if (!owns() || !reload.focused || !mode() || !modeControl?.isConnected) return
      if (document.activeElement !== button && document.activeElement !== document.body) return
      modeControl.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.focus()
    } catch (error) {
      if (owns()) {
        reportError({
          id: "permissions:reload",
          title: t("permissions.title"),
          message: formatErrorSummary(error),
          details: formatErrorDetails(error),
        })
      }
    } finally {
      if (modeMounted && modeReload() === reload) setModeReload(undefined)
    }
  }

  const [recordsOpen, setRecordsOpen] = createSignal(false)
  const [visibleCount, setVisibleCount] = createSignal(6)
  const [revoking, setRevoking] = createSignal("")
  const [revokeError, setRevokeError] = createSignal("")
  const recordsScope = createMemo<PermissionRecordScope | undefined>(() => {
    const path = directory()
    return path && appStore.connected ? { directory: path, authority: captureApiAuthority() } : undefined
  })
  const [recordRead, setRecordRead] = createSignal<PermissionRecordRead>()
  let recordsRefreshButton: HTMLButtonElement | undefined
  let grantsSection: HTMLDetailsElement | undefined
  let grantsTrigger: HTMLElement | undefined
  let recordFeedback: HTMLDivElement | undefined
  let recordsController: AbortController | undefined
  let readSequence = 0
  let revokeGeneration = 0
  const abortRecordsRead = () => {
    recordsController?.abort()
    recordsController = undefined
  }
  onCleanup(() => {
    readSequence++
    revokeGeneration++
    abortRecordsRead()
  })

  const currentRecordRead = () => {
    const read = recordRead()
    return read?.scope === recordsScope() ? read : undefined
  }
  const currentRecords = () => currentRecordRead()?.accepted
  const recordsBusy = () => currentRecordRead()?.kind === "loading"
  const recordFailure = () => {
    const read = currentRecordRead()
    return read?.kind === "failed" || read?.kind === "loading" ? read.failure : undefined
  }

  async function refreshRecords(scope = recordsScope(), retireAccepted = false): Promise<void> {
    if (!scope || scope !== recordsScope() || (recordsBusy() && !retireAccepted)) return
    abortRecordsRead()
    const controller = new AbortController()
    recordsController = controller
    const sequence = ++readSequence
    const owns = () =>
      modeMounted &&
      sequence === readSequence &&
      !controller.signal.aborted &&
      recordsScope() === scope &&
      isApiAuthorityCurrent(scope.authority)
    const accepted = retireAccepted ? undefined : currentRecords()
    const failure = retireAccepted ? undefined : recordFailure()
    setRecordRead({ kind: "loading", scope, accepted, failure })
    try {
      const records = await permissionRecords(scope, controller.signal)
      if (!owns()) return
      if (recordsOpen() && recordsRefreshButton?.isConnected && recordFeedback?.contains(document.activeElement)) {
        recordsRefreshButton.focus({ preventScroll: true })
      }
      setRecordRead({ kind: "ready", scope, accepted: records })
    } catch (error) {
      if (owns()) setRecordRead({ kind: "failed", scope, accepted, failure: { error } })
    } finally {
      if (recordsController === controller) recordsController = undefined
    }
  }

  createEffect(on(() => recordsOpen() ? recordsScope() : undefined, (scope) => {
    if (scope) {
      void refreshRecords(scope)
      return
    }
    readSequence++
    abortRecordsRead()
    setRecordRead((current) => {
      if (!current || current.kind !== "loading") return current
      if (current.failure) {
        return { kind: "failed", scope: current.scope, accepted: current.accepted, failure: current.failure }
      }
      if (current.accepted) return { kind: "ready", scope: current.scope, accepted: current.accepted }
      return undefined
    })
  }))
  createEffect(() => {
    recordsScope()
    readSequence++
    revokeGeneration++
    abortRecordsRead()
    setVisibleCount(6)
    setRevoking("")
    setRevokeError("")
  })
  const operations = createMemo(() => {
    const grouped = new Map<string, PermissionLedgerEvent[]>()
    for (const event of currentRecords()?.history ?? []) {
      const events = grouped.get(event.request_id)
      if (events) events.push(event)
      else grouped.set(event.request_id, [event])
    }
    return [...grouped.entries()].map(([id, events]) => ({
      id,
      events,
      owner: events.find((event) => event.event_type === "requested"),
    }))
  })
  const owners = createMemo(() => new Map(operations().map((operation) => [operation.id, operation.owner])))
  const title = (owner: PermissionLedgerEvent | undefined) =>
    owner?.tool_name || owner?.summary || t("permissions.unknown_operation")
  const revoke = async (grantID: string, origin?: HTMLButtonElement) => {
    const scope = recordsScope()
    if (!scope || revoking() || currentRecordRead()?.kind !== "ready") return
    const hadFocus = origin !== undefined && document.activeElement === origin
    const generation = ++revokeGeneration
    const ownsRevoke = () =>
      modeMounted &&
      generation === revokeGeneration &&
      recordsScope() === scope &&
      isApiAuthorityCurrent(scope.authority)
    setRevoking(grantID)
    setRevokeError("")
    try {
      await apiJson(directoryScopedPath(`permission/grants/${encodeURIComponent(grantID)}/revoke`, scope.directory), {
        method: "POST",
        authority: scope.authority,
      })
      if (ownsRevoke()) {
        await refreshRecords(scope, true)
        if (ownsRevoke() && hadFocus && (!origin?.isConnected || document.activeElement === document.body)) {
          const nextRevoke = grantsSection?.querySelector<HTMLButtonElement>('button[data-ui="permissions-grant-revoke"]:enabled')
          const target = nextRevoke?.isConnected
            ? nextRevoke
            : grantsTrigger?.isConnected
              ? grantsTrigger
              : recordsRefreshButton?.isConnected
                ? recordsRefreshButton
                : undefined
          target?.focus({ preventScroll: true })
        }
      }
    } catch (error) {
      if (ownsRevoke()) setRevokeError(formatErrorSummary(error))
    } finally {
      if (ownsRevoke()) setRevoking("")
    }
  }

  return (
    <SettingsGroup class="permissions-settings-group" title={t("permissions.title")}>
      <SettingsRow
        align="center"
        interactive
        title={t("permissions.mode")}
        desc={
          mode() === undefined
            ? t("permissions.mode_unavailable_desc")
            : mode() === "full_access"
              ? t("permissions.full_access_warning")
              : mode() === "workspace_auto"
                ? t("permissions.workspace_auto_desc")
                : t("permissions.ask_desc")
        }
        meta={t("permissions.intro")}
        actions={
          <Show
            when={mode()}
            keyed
            fallback={
              <Button
                size="sm"
                variant="outline"
                tone="neutral"
                disabled={!modeScope()}
                aria-disabled={refreshingMode() || undefined}
                aria-busy={refreshingMode() || undefined}
                onBlur={(event) => {
                  const reload = modeReload()
                  if (!mode() && reload?.button === event.currentTarget) reload.focused = false
                }}
                onClick={(event) => void refreshMode(event.currentTarget)}
              >
                {t(refreshingMode() ? modeIssue() ? "common.retrying" : "common.loading" : "permissions.mode_reload")}
              </Button>
            }
          >
            {(confirmedMode) => (
              <div ref={modeControl}>
                <SegmentedControl
                  ariaLabel={t("permissions.mode")}
                  size="md"
                  options={modeOptions()}
                  value={confirmedMode}
                  onChange={setPermissionMode}
                />
              </div>
            )}
          </Show>
        }
      />
      <Show when={modeIssue()}>
        {(issue) => (
          <Feedback tone="error" details={formatErrorDetails(issue().cause)}>
            {t("permissions.mode_configuration_failed")}
          </Feedback>
        )}
      </Show>
      <Show
        when={directory()}
        fallback={
          <SettingsRow
            align="center"
            desc={t("permissions.select_project")}
            actions={<SettingsProjectFolderButton picker={projectPicker} />}
          />
        }
      >
        <Disclosure.Root class="permission-records" open={recordsOpen()} onOpenChange={setRecordsOpen}>
          <Disclosure.Trigger
            indicatorPosition="end"
            class="permission-records-trigger"
            ref={(element) => (recordsTrigger = element)}
          >
            <span class="permission-record-copy">
              <strong>{t("permissions.records")}</strong>
              <span>{t("permissions.records_hint")}</span>
            </span>
          </Disclosure.Trigger>
          <Disclosure.Content class="permission-records-body">
            <div class="permission-records-toolbar">
              <SettingsProjectScope
                class="permission-project"
                directory={directory()}
                customName={workLedgerProject(directory())?.title}
              />
              <Button
                size="sm"
                variant="outline"
                tone="neutral"
                data-ui="permissions-records-refresh"
                disabled={!recordsScope()}
                aria-disabled={recordsBusy() || undefined}
                aria-busy={recordsBusy() || undefined}
                ref={recordsRefreshButton}
                onClick={() => {
                  if (!recordsBusy()) void refreshRecords()
                }}
              >
                {t(recordsBusy()
                  ? recordFailure() ? "common.retrying" : "common.loading"
                  : recordFailure() ? "common.retry" : "common.refresh")}
              </Button>
            </div>
            <Show when={!recordsScope()}>
              <Feedback tone="info">{t("permissions.records_disconnected")}</Feedback>
            </Show>
            <Show when={recordsBusy() && !recordFailure()}>
              <Feedback>{t(currentRecords() ? "permissions.refreshing_records" : "permissions.loading")}</Feedback>
            </Show>
            <Show when={recordFailure()}>
              {(failure) => (
                <Feedback ref={recordFeedback} tone="error" details={formatErrorDetails(failure().error)}>
                  {t(currentRecords() ? "permissions.refresh_records_failed" : "permissions.load_failed")}
                </Feedback>
              )}
            </Show>
            <Show when={currentRecords()}>
              <Disclosure.Root class="permission-grants" ref={grantsSection}>
                <Disclosure.Trigger indicatorPosition="end" ref={(element) => (grantsTrigger = element)}>
                  <span>{t("permissions.active_grants")}</span>
                  <Badge size="sm">{formatNumber(currentRecords()?.grants.length ?? 0)}</Badge>
                </Disclosure.Trigger>
                <Disclosure.Content>
                  <p class="permission-record-hint">{t("permissions.active_grants_desc")}</p>
                  <Show
                    when={currentRecords()?.grants.length}
                    fallback={<p class="permission-record-hint">{t("permissions.no_active_grants")}</p>}
                  >
                    <For each={currentRecords()?.grants}>
                      {(grant) => {
                        const grantScopeObject = () => grant.scope ?? owners().get(grant.request_id)?.scope
                        const grantScopeSummary = () => permissionGrantScopeSummary(grantScopeObject())
                        return (
                        <SettingsRow
                          title={title(owners().get(grant.request_id) ?? grant)}
                          desc={[
                            effectLabel(owners().get(grant.request_id)?.effect_class ?? grant.effect_class),
                            scopeLabel(grant.decision_scope),
                            grantScopeSummary(),
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                          meta={formatTime(grant.time_created)}
                          actions={
                            <Button
                              variant="outline"
                              size="sm"
                              tone="danger"
                              data-ui="permissions-grant-revoke"
                              aria-disabled={(!!revoking() || currentRecordRead()?.kind !== "ready") || undefined}
                              aria-busy={revoking() === grant.id || undefined}
                              onClick={(event) => {
                                if (!revoking() && currentRecordRead()?.kind === "ready") {
                                  void revoke(grant.id, event.currentTarget)
                                }
                              }}
                            >
                              {revoking() === grant.id ? t("permissions.revoking") : t("permissions.revoke")}
                            </Button>
                          }
                        >
                          <Disclosure.Root>
                            <Disclosure.Trigger>{t("permissions.exact_scope")}</Disclosure.Trigger>
                            <Disclosure.Content>
                              <PermissionScope scope={grantScopeObject()} />
                            </Disclosure.Content>
                          </Disclosure.Root>
                        </SettingsRow>
                        )
                      }}
                    </For>
                  </Show>
                  <Show when={revokeError()}>
                    <Feedback tone="error">{revokeError()}</Feedback>
                  </Show>
                </Disclosure.Content>
              </Disclosure.Root>
              <div class="permission-history-heading">
                <strong>{t("permissions.recent_history")}</strong>
                <span>{tc("permissions.operation_count", operations().length, { count: operations().length.toLocaleString(localeTag()) })}</span>
              </div>
              <p class="permission-record-hint">{t("permissions.recent_history_desc")}</p>
              <Show when={operations().length} fallback={<SettingsEmpty>{t("permissions.no_history")}</SettingsEmpty>}>
                <For each={operations().slice(0, visibleCount())}>
                  {(operation) => {
                    const [operationOpen, setOperationOpen] = createSignal(false)
                    const originalScope = currentRecordRead()!.scope
                    const status = () => operationStatus(operation.events)
                    const approval = () => {
                      const retiredGrant = operation.events.find(
                        (event) => event.event_type === "revoked" || event.event_type === "expired",
                      )
                      if (retiredGrant) return eventLabel(retiredGrant)
                      const decidedByWorkspaceAuto = operation.events.some(
                        (event) => event.event_type === "allowed_once" && event.actor_id === "workspace-auto-policy",
                      )
                      if (decidedByWorkspaceAuto) return t("permissions.mode_workspace_auto")
                      return operation.owner?.mode === "full_access"
                        ? t("permissions.mode_full_access")
                        : scopeLabel(
                            operation.events.find((event) =>
                              ["allowed_once", "grant_created", "grant_used", "denied"].includes(event.event_type),
                            )?.decision_scope ?? null,
                          )
                    }
                    return (
                      <Disclosure.Root class="permission-operation" onOpenChange={setOperationOpen}>
                        <Disclosure.Trigger indicatorPosition="end" class="permission-operation-trigger">
                          <span class="permission-record-copy">
                            <strong>{title(operation.owner)}</strong>
                            <span>
                              {[effectLabel(operation.owner?.effect_class), approval()].filter(Boolean).join(" · ")}
                            </span>
                          </span>
                          <span class="permission-record-result">
                            <Badge size="sm" tone={status().tone}>
                              {status().label}
                            </Badge>
                            <time
                              dateTime={new Date(
                                operation.owner?.time_created ?? operation.events[0].time_created,
                              ).toISOString()}
                            >
                              {formatTime(operation.owner?.time_created ?? operation.events[0].time_created)}
                            </time>
                          </span>
                        </Disclosure.Trigger>
                        <Disclosure.Content class="permission-operation-details">
                          <Show when={operationOpen()}>
                            <div class="permission-request">
                              <PermissionOperation source={{
                                authority: originalScope.authority,
                                directory: originalScope.directory,
                                sessionID: operation.owner?.session_id,
                                messageID: operation.owner?.message_id,
                                callID: operation.owner?.tool_call_id,
                                toolName: operation.owner?.tool_name,
                                scope: operation.owner?.scope,
                              }} />
                            </div>
                          </Show>
                          <ol class="permission-timeline">
                            <For each={[...operation.events].reverse()}>
                              {(event) => (
                                <li>
                                  <div>
                                    <span>{eventLabel(event)}</span>
                                    <time title={new Date(event.time_created).toLocaleString(localeTag())} dateTime={new Date(event.time_created).toISOString()}>
                                      {new Date(event.time_created).toLocaleTimeString(localeTag())}
                                    </time>
                                  </div>
                                  <Show when={event.decision_scope}>
                                    <small>{scopeLabel(event.decision_scope)}</small>
                                  </Show>
                                </li>
                              )}
                            </For>
                          </ol>
                          <Disclosure.Root>
                            <Disclosure.Trigger>{t("permissions.technical_details")}</Disclosure.Trigger>
                            <Disclosure.Content>
                              <dl class="permission-facts">
                                <dt>{t("permissions.request_id")}</dt>
                                <dd>{operation.id}</dd>
                                <dt>{t("permissions.provider")}</dt>
                                <dd class="mcp-connection-name">{permissionProviderLabel(operation.owner)}</dd>
                                <dt>{t("permissions.session")}</dt>
                                <dd>{operation.owner?.task_id || operation.owner?.session_id}</dd>
                                <For each={[...operation.events].reverse()}>
                                  {(event) => (
                                    <Show when={event.reason}>
                                      <dt>
                                        {t("permissions.recorded_reason")} · {eventLabel(event)}
                                      </dt>
                                      <dd title={event.id}>{event.reason}</dd>
                                    </Show>
                                  )}
                                </For>
                              </dl>
                              <pre class="permission-scope">{JSON.stringify(operation.owner?.scope, null, 2)}</pre>
                            </Disclosure.Content>
                          </Disclosure.Root>
                        </Disclosure.Content>
                      </Disclosure.Root>
                    )
                  }}
                </For>
                <Show when={operations().length > visibleCount()}>
                  <Button
                    size="sm"
                    variant="outline"
                    tone="neutral"
                    onClick={() => setVisibleCount((count) => count + 6)}
                  >
                    {t("permissions.show_more", { count: formatNumber(operations().length - visibleCount()) })}
                  </Button>
                </Show>
              </Show>
            </Show>
          </Disclosure.Content>
        </Disclosure.Root>
      </Show>
    </SettingsGroup>
  )
}
