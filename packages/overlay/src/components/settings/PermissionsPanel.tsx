import { formatErrorSummary } from "../../utils/error-details"
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js"
import { formatNumber, localeTag, t, tc } from "../../utils/i18n"
import { permissionGrantScopeSummary } from "../../utils/permission-grant-scope"
import { activeProjectDirectory } from "../../services/project-directory"
import { apiJson, captureApiAuthority, isApiAuthorityCurrent } from "../../services/api"
import { formatErrorDetails, reportError } from "../../services/diagnostics"
import { appStore } from "../../store/app"
import { boardStore } from "../../store/board"
import { dialogStore, setDialogStore } from "../../store/dialog"
import {
  clearPermissionModeWriteIssue,
  currentPermissionMode,
  displayedPermissionMode,
  pendingPermissionMode,
  permissionOwnerDirectory,
  setPermissionMode,
  refreshPermissionMode,
  permissionModeIssue,
  permissionModeWriteIssue,
  retryPermissionModeWrite,
} from "../../services/permission-mode"
import { directoryScopedPath } from "../../services/task-path"
import { workLedgerProject } from "../../services/work-ledger"
import { Badge } from "../ui/Badge"
import { Button } from "../ui/Button"
import { Disclosure } from "../ui/Disclosure"
import { Feedback } from "../ui/Feedback"
import { PermissionOperation } from "../PermissionOperation"
import { SegmentedControl } from "../ui/SegmentedControl"
import { SettingsEmpty, SettingsGroup, SettingsRow } from "./layout"
import { SettingsProjectScope } from "./SettingsProjectScope"
import { createSettingsProjectFolderPicker, SettingsProjectFolderButton } from "./SettingsProjectFolderButton"
import {
  type PermissionLedgerEvent, type PermissionRecordScope, type PermissionRecordRead, permissionRecords, operationStatus,
  permissionProviderLabel, eventLabel, effectLabel, scopeLabel, formatTime, modeOptions, PermissionScope,
} from "./PermissionLedger"

export function PermissionsSettingsGroup() {
  const mode = createMemo(currentPermissionMode)
  const displayedMode = createMemo(displayedPermissionMode)
  const pendingMode = createMemo(pendingPermissionMode)
  const modeWriteIssue = createMemo(permissionModeWriteIssue)
  const directory = () => permissionOwnerDirectory() || activeProjectDirectory().trim()
  const modeScope = createMemo(() => appStore.connected
    ? { directory: activeProjectDirectory(), authority: captureApiAuthority(), epoch: boardStore.selectEpoch }
    : undefined)
  const modeIssue = permissionModeIssue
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
  let projectRow: HTMLDivElement | undefined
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
      await refreshPermissionMode({ reload: true })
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
  createEffect(() => {
    if (!dialogStore.config.open || dialogStore.config.pendingSection !== "permission-history") return
    setRecordsOpen(true)
    const frame = requestAnimationFrame(() => {
      const target = directory() ? recordsTrigger : projectRow?.querySelector("button")
      if (!target?.isConnected) return
      target.scrollIntoView({ block: "start" })
      target.focus({ preventScroll: true })
      setDialogStore("config", "pendingSection", undefined)
    })
    onCleanup(() => cancelAnimationFrame(frame))
  })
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

  createEffect(on([recordsScope, recordsOpen], ([scope, open], previous) => {
    if (scope !== previous?.[0]) {
      revokeGeneration++
      setVisibleCount(6)
      setRevoking("")
      setRevokeError("")
      setRecordRead(undefined)
    }
    if (scope && open) {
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
          displayedMode() === undefined
            ? t("permissions.mode_unavailable_desc")
            : displayedMode() === "full_access"
              ? t("permissions.full_access_warning")
              : displayedMode() === "workspace_auto"
                ? t("permissions.workspace_auto_desc")
                : t("permissions.ask_desc")
        }
        meta={t("permissions.intro")}
        actions={
          <Show
            when={displayedMode() !== undefined}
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
            <div ref={modeControl} aria-busy={Boolean(pendingMode()) || undefined} data-pending-mode={pendingMode()}>
              <SegmentedControl
                ariaLabel={t("permissions.mode")}
                size="md"
                options={modeOptions()}
                value={displayedMode()!}
                onChange={(next) => {
                  if (next !== displayedMode()) setPermissionMode(next)
                }}
              />
            </div>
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
      <Show when={modeWriteIssue()}>
        {(issue) => (
          <Feedback
            tone="error"
            data-ui="permissions-mode-write-error"
            details={formatErrorDetails(issue().cause)}
            actions={
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  data-ui="permissions-mode-write-retry"
                  onClick={() => retryPermissionModeWrite()}
                >
                  {t("common.retry")}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  tone="neutral"
                  data-ui="permissions-mode-write-dismiss"
                  onClick={() => clearPermissionModeWriteIssue()}
                >
                  {t("common.dismiss")}
                </Button>
              </>
            }
          >
            {t("permissions.mode_configuration_failed")}
          </Feedback>
        )}
      </Show>
      <Show
        when={directory()}
        fallback={
          <SettingsRow
            ref={projectRow}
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
