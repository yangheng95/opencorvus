import { formatErrorSummary } from "../../utils/error-details"
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js"
import { formatNumber, localeTag, t, tc } from "../../utils/i18n"
import { permissionGrantScopeSummary } from "../../utils/permission-grant-scope"
import { activeProjectDirectory } from "../../services/project-directory"
import { apiJson, captureApiAuthority, isApiAuthorityCurrent } from "../../services/api"
import { showAppDialog } from "../../services/app-dialog"
import { formatSecurityResetConfirmationMessage } from "../../utils/security-reset"
import { formatErrorDetails, reportError } from "../../services/diagnostics"
import { appStore } from "../../store/app"
import { boardStore } from "../../store/board"
import { dialogStore, setDialogStore } from "../../store/dialog"
import {
  canRetrySecurityWrite, clearPermissionModeWriteIssue, settingsConfirmedSecurity, settingsPermissionMode,
  modeOptions, networkDescription, networkLabel, settingsPendingSecurity, settingsPendingSecurityChange,
  permissionOwnerDirectory, settingsPermissionModeIssue, settingsPermissionModeWriteIssue, presetOptions,
  refreshPermissionMode, retryPermissionModeWrite, sandboxDescription, sandboxOptions, securityOrigin,
  settingsSecurityForReset, settingsSecurityScope, securitySummary, selectSecurityScope, syncSettingsSecurityScopeToActive,
  sessionSecurityEligible, setNetworkAccess, setPermissionMode, setSandboxMode,
  setSecurityPreset, type SecurityScope,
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
  type PermissionLedgerEvent, type PermissionRecordScope, createPermissionRecords, operationStatus,
  permissionProviderLabel, eventLabel, effectLabel, scopeLabel, formatTime, PermissionScope,
} from "./PermissionLedger"

export function PermissionsSettingsGroup() {
  onCleanup(() => { syncSettingsSecurityScopeToActive() })
  const mode = createMemo(settingsPermissionMode)
  const security = createMemo(settingsConfirmedSecurity)
  const sessionScope = () => settingsSecurityScope() === "session"
  const scopes = createMemo(() => {
    const options: { value: SecurityScope; label: string }[] = [
      { value: "global", label: t("permissions.security.global") },
    ]
    if (activeProjectDirectory().trim()) options.push({ value: "project", label: t("permissions.security.project") })
    if (sessionSecurityEligible()) options.push({ value: "session", label: t("permissions.security.session") })
    return options
  })
  const source = (key: "security_preset" | "permission_mode" | "mode" | "allow_network") => {
    const field = securityOrigin(security()?.origin, key)
    if (field === "project") return t("expert_squad.project_active")
    if (field === "session") return t("permissions.security.session")
  }
  const domains = () => security()?.allowedDomains
  const networkValue = () => {
    const allowed = security()?.allowNetwork
    return allowed === undefined ? "" : allowed ? "allowed" : "restricted"
  }
  const modeWriteIssue = createMemo(settingsPermissionModeWriteIssue)
  const directory = permissionOwnerDirectory
  type ModeScopeSnapshot = {
    directory: string
    authority: ReturnType<typeof captureApiAuthority>
    epoch: number
    scope: ReturnType<typeof settingsSecurityScope>
  }
  const sameModeScope = (left: ModeScopeSnapshot | undefined, right: ModeScopeSnapshot | undefined): boolean =>
    left === right ||
    Boolean(
      left &&
      right &&
      left.directory === right.directory &&
      left.authority.revision === right.authority.revision &&
      left.epoch === right.epoch &&
      left.scope === right.scope,
    )
  const modeScope = createMemo<ModeScopeSnapshot | undefined>(
    () =>
      appStore.connected
        ? {
            directory: activeProjectDirectory(),
            authority: captureApiAuthority(),
            epoch: boardStore.selectEpoch,
            scope: settingsSecurityScope(),
          }
        : undefined,
    undefined,
    { equals: sameModeScope },
  )
  const modeIssue = settingsPermissionModeIssue
  const [modeReload, setModeReload] = createSignal<{
    scope: ModeScopeSnapshot
    button: HTMLButtonElement
  }>()
  const [pendingModeFocus, setPendingModeFocus] = createSignal<{
    scope: ModeScopeSnapshot
    button: HTMLButtonElement
  }>()
  const refreshingMode = () => {
    const reload = modeReload()
    return reload !== undefined && sameModeScope(reload.scope, modeScope())
  }
  let modeControl: HTMLDivElement | undefined
  let scopeControl: HTMLDivElement | undefined
  let resetButton: HTMLButtonElement | undefined
  let resetConfirmOpen = false
  const confirmResetOverrides = async () => {
    if (settingsPendingSecurity("preset") || resetConfirmOpen) return
    const snapshot = settingsSecurityForReset() ?? security()
    const authority = captureApiAuthority()
    resetConfirmOpen = true
    try {
      const result = await showAppDialog({
        kind: "warning",
        title: t("permissions.security.reset_confirm_title"),
        message: formatSecurityResetConfirmationMessage(snapshot),
        cancel: true,
        cancelLabel: t("common.cancel"),
        okLabel: t("permissions.security.reset_confirm_ok"),
        okTone: "danger",
        openingGuard: () => isApiAuthorityCurrent(authority) && dialogStore.config.open,
        returnFocusTarget: () => (resetButton?.isConnected ? resetButton : null),
      })
      if (!result.confirmed || !isApiAuthorityCurrent(authority)) return
      setSecurityPreset(null, "settings")
      queueMicrotask(() => {
        if (resetButton?.isConnected) resetButton.focus({ preventScroll: true })
      })
    } finally {
      resetConfirmOpen = false
    }
  }
  let recordsTrigger: HTMLElement | undefined
  let projectRow: HTMLDivElement | undefined
  let modeMounted = true
  onCleanup(() => { modeMounted = false })
  createEffect(() => {
    const pending = pendingModeFocus()
    if (!pending) return
    const handleFocusIn = (event: FocusEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (target === pending.button || modeControl?.contains(target)) return
      if (pendingModeFocus() === pending) setPendingModeFocus(undefined)
    }
    document.addEventListener("focusin", handleFocusIn, true)
    onCleanup(() => document.removeEventListener("focusin", handleFocusIn, true))
  })
  createEffect(() => {
    const pending = pendingModeFocus()
    const currentMode = mode()
    const currentScope = modeScope()
    if (!pending) return
    if (!sameModeScope(pending.scope, currentScope) || !isApiAuthorityCurrent(pending.scope.authority)) {
      setPendingModeFocus(undefined)
      return
    }
    if (!currentMode) return
    queueMicrotask(() => {
      if (!modeMounted || pendingModeFocus() !== pending) return
      if (!sameModeScope(pending.scope, modeScope()) || !isApiAuthorityCurrent(pending.scope.authority)) {
        setPendingModeFocus(undefined)
        return
      }
      const active = document.activeElement
      const ownsFocus =
        !active ||
        active === document.body ||
        active === document.documentElement ||
        active === pending.button ||
        !active.isConnected
      if (!ownsFocus) {
        setPendingModeFocus(undefined)
        return
      }
      const radio =
        modeControl?.querySelector<HTMLInputElement>('input[type="radio"]:checked') ??
        modeControl?.querySelector<HTMLInputElement>('input[type="radio"]')
      if (radio?.isConnected) {
        radio.focus({ preventScroll: true })
        setPendingModeFocus(undefined)
      }
    })
  })
  const projectPicker = createSettingsProjectFolderPicker({
    directory,
    projectScopeTrigger: () => recordsTrigger,
  })

  async function refreshMode(button: HTMLButtonElement): Promise<void> {
    const scope = modeScope()
    if (!scope || mode() || refreshingMode()) return
    const reload = { scope, button }
    const owns = () =>
      modeMounted && modeReload() === reload && sameModeScope(modeScope(), scope) && isApiAuthorityCurrent(scope.authority)
    setModeReload(reload)
    if (document.activeElement === button) {
      setPendingModeFocus(reload)
    }
    try {
      await refreshPermissionMode({ reload: true, surface: "settings" })
    } catch (error) {
      if (pendingModeFocus() === reload) setPendingModeFocus(undefined)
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
  const [grantsOpen, setGrantsOpen] = createSignal(false)
  const [historyOpen, setHistoryOpen] = createSignal(false)
  let historyTrigger: HTMLElement | undefined
  createEffect(() => {
    if (!dialogStore.config.open || dialogStore.config.pendingSection !== "permission-history") return
    setRecordsOpen(true)
    setHistoryOpen(true)
    const frame = requestAnimationFrame(() => {
      const target = directory() ? historyTrigger : projectRow?.querySelector("button")
      if (!target?.isConnected) return
      target.scrollIntoView({ block: "start" })
      target.focus({ preventScroll: true })
      setDialogStore("config", "pendingSection", undefined)
    })
    onCleanup(() => cancelAnimationFrame(frame))
  })
  const historyPageSize = 6
  const [visibleCount, setVisibleCount] = createSignal(historyPageSize)
  const [revoking, setRevoking] = createSignal("")
  const [revokeError, setRevokeError] = createSignal("")
  const recordsScope = createMemo<PermissionRecordScope | undefined>(() => {
    const path = directory()
    return path && appStore.connected ? { directory: path, authority: captureApiAuthority() } : undefined
  })
  const grants = createPermissionRecords("grants", recordsScope, () => recordsOpen() && grantsOpen())
  const history = createPermissionRecords("history", recordsScope, () => recordsOpen() && historyOpen())
  let grantsSection: HTMLDetailsElement | undefined
  let grantsTrigger: HTMLElement | undefined
  let revokeGeneration = 0
  createEffect(on(recordsScope, () => {
    revokeGeneration++
    setVisibleCount(historyPageSize)
    setRevoking("")
    setRevokeError("")
  }))

  const operations = createMemo(() => {
    const grouped = new Map<string, PermissionLedgerEvent[]>()
    for (const event of history.accepted() ?? []) {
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
  const title = (owner: PermissionLedgerEvent | undefined) =>
    owner?.tool_name || owner?.summary || t("permissions.unknown_operation")
  const revoke = async (grantID: string, origin?: HTMLButtonElement) => {
    const scope = recordsScope()
    if (!scope || revoking() || grants.current()?.kind !== "ready") return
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
        void history.refresh(true)
        await grants.refresh(true)
        if (ownsRevoke() && recordsOpen() && grantsOpen() && hadFocus && document.activeElement === document.body) {
          const nextRevoke = grantsSection?.querySelector<HTMLButtonElement>('button[data-ui="permissions-grant-revoke"]:enabled')
          const target = nextRevoke?.isConnected ? nextRevoke : grantsTrigger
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
        title={t("permissions.security.scope")}
        desc={settingsSecurityScope() === "project" ? directory() : undefined}
        actions={
          <div ref={scopeControl}>
            <SegmentedControl
              ariaLabel={t("permissions.security.scope")}
              options={scopes()}
              value={settingsSecurityScope()}
              readOnly={!appStore.connected}
              onChange={selectSecurityScope}
            />
          </div>
        }
      />
      <Show when={mode()}>
        <SettingsRow
          align="center"
          title={t("permissions.security.preset")}
          desc={t("permissions.security.preset_hint")}
          meta={security()?.securityPreset ? source("security_preset") : t("permissions.security.none")}
          actions={
            <>
              <SegmentedControl
                ariaLabel={t("permissions.security.preset")}
                ariaBusy={!!settingsPendingSecurity("preset")}
                options={presetOptions()}
                value={security()?.securityPreset ?? ""}
                onActivate={value => {
                  if (value && value === security()?.securityPreset && settingsPendingSecurity("preset")) setSecurityPreset(value, "settings")
                }}
                onChange={value => { if (value) setSecurityPreset(value, "settings") }}
              />
              <Show when={security()?.securityPreset}>
                {preset => (
                  <Button size="sm" variant="outline" tone="neutral" disabled={!!settingsPendingSecurity("preset")}
                    onClick={() => setSecurityPreset(preset(), "settings")}>
                    {t("permissions.security.apply")}
                  </Button>
                )}
              </Show>
            </>
          }
        />
      </Show>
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
        meta={[source("permission_mode"), t("permissions.intro")].filter(Boolean).join(" · ")}
        actions={
          <Show
            when={mode() !== undefined}
            fallback={
              <Button
                size="sm"
                variant="outline"
                tone="neutral"
                disabled={!modeScope()}
                aria-disabled={refreshingMode() || undefined}
                aria-busy={refreshingMode() || undefined}
                onClick={(event) => void refreshMode(event.currentTarget)}
              >
                {t(refreshingMode() ? modeIssue() ? "common.retrying" : "common.loading" : "permissions.mode_reload")}
              </Button>
            }
          >
            <div ref={modeControl} data-pending-mode={settingsPendingSecurity("authorization")?.patch.permission_mode}>
              <SegmentedControl
                ariaLabel={t("permissions.mode")}
                size="md"
                options={modeOptions()}
                value={mode()!}
                ariaBusy={settingsPendingSecurityChange("authorization")}
                onActivate={value => {
                  if (value === mode() && settingsPendingSecurityChange("authorization")) setPermissionMode(value, "settings")
                }}
                onChange={value => setPermissionMode(value, "settings")}
              />
            </div>
          </Show>
        }
      />
      <Show when={mode()}>
        <SettingsRow
          align="center"
          title={t("permissions.security.sandbox")}
          meta={security()?.sandboxMode ? source("mode") : security() && sandboxDescription(security())}
          actions={
            <SegmentedControl
              ariaLabel={t("permissions.security.sandbox")}
              ariaBusy={settingsPendingSecurityChange("sandbox")}
              options={sandboxOptions()}
              value={security()?.sandboxMode ?? ""}
              onActivate={value => {
                if (value && value === security()?.sandboxMode && settingsPendingSecurityChange("sandbox")) setSandboxMode(value, "settings")
              }}
              onChange={value => { if (value) setSandboxMode(value, "settings") }}
            />
          }
        />
        <SettingsRow
          align="center"
          title={t("permissions.security.network")}
          desc={t("permissions.security.network_hint")}
          meta={
            <>
              {networkValue() ? source("allow_network") : security() && networkDescription(security())}
              <Show when={domains()?.length}>
                <span>{t("permissions.security.domains", { domains: new Intl.ListFormat(localeTag()).format(domains()) })}</span>
              </Show>
            </>
          }
          actions={
            <SegmentedControl
              ariaLabel={t("permissions.security.network")}
              ariaBusy={!sessionScope() && settingsPendingSecurityChange("network")}
              options={[
                { value: "restricted", label: networkLabel(false), disabled: sessionScope() },
                { value: "allowed", label: networkLabel(true), disabled: sessionScope() },
              ]}
              value={networkValue()}
              readOnly={sessionScope()}
              onActivate={value => {
                if (value === networkValue() && settingsPendingSecurityChange("network")) setNetworkAccess(value === "allowed", "settings")
              }}
              onChange={next => setNetworkAccess(next === "allowed", "settings")}
            />
          }
        />
        <SettingsRow
          align="center"
          desc={securitySummary(security())}
          meta={settingsPendingSecurity() && t("common.saving")}
          actions={
            <Button
              ref={(el: HTMLButtonElement) => {
                resetButton = el
              }}
              variant="outline"
              tone="neutral"
              size="sm"
              data-ui="permissions-security-reset"
              aria-disabled={!!settingsPendingSecurity("preset") || undefined}
              aria-busy={!!settingsPendingSecurity("preset") || undefined}
              onClick={() => void confirmResetOverrides()}
            >
              {t("permissions.security.reset")}
            </Button>
          }
        />
      </Show>
      <Show when={modeIssue()}>
        {(issue) => (
          <Feedback tone="error" details={formatErrorDetails(issue().cause)}>
            {t("permissions.mode_configuration_failed")}
          </Feedback>
        )}
      </Show>
      <Show when={modeWriteIssue()}>
        {(issue) => {
          const restoreFocus = () => {
            queueMicrotask(() => {
              const target =
                modeControl?.querySelector<HTMLInputElement>('input[type="radio"]:checked') ??
                scopeControl?.querySelector<HTMLInputElement>('input[type="radio"]:checked')
              if (target?.isConnected) target.focus({ preventScroll: true })
            })
          }
          return (
            <Feedback
              tone={issue().message === "permissions.security.save_failed" ? "error" : "warning"}
              data-ui="permissions-mode-write-error"
              details={formatErrorDetails(issue().cause)}
              actions={
                <>
                  <Show when={canRetrySecurityWrite(issue(), "settings")}>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      data-ui="permissions-mode-write-retry"
                      onClick={(event) => {
                        const hadFocus = document.activeElement === event.currentTarget
                        retryPermissionModeWrite(issue(), "settings")
                        if (hadFocus) restoreFocus()
                      }}
                    >
                      {t("common.retry")}
                    </Button>
                  </Show>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    tone="neutral"
                    data-ui="permissions-mode-write-dismiss"
                    onClick={(event) => {
                      const hadFocus = document.activeElement === event.currentTarget
                      clearPermissionModeWriteIssue(issue())
                      if (hadFocus) restoreFocus()
                    }}
                  >
                    {t("common.dismiss")}
                  </Button>
                </>
              }
            >
              {t(issue().message)}
            </Feedback>
          )
        }}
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
            </div>
            <Show when={!recordsScope()}>
              <Feedback tone="info">{t("permissions.records_disconnected")}</Feedback>
            </Show>
            <Disclosure.Root class="permission-grants" ref={grantsSection} open={grantsOpen()} onOpenChange={setGrantsOpen}>
              <Disclosure.Trigger indicatorPosition="end" ref={(element) => (grantsTrigger = element)}>
                <span>{t("permissions.active_grants")}</span>
                <Show when={grants.accepted()}>{(rows) => <Badge size="sm">{formatNumber(rows().length)}</Badge>}</Show>
              </Disclosure.Trigger>
              <Disclosure.Content>
                <grants.Toolbar description={t("permissions.active_grants_desc")} />
                <Show when={grants.accepted()}>
                  <For
                    each={grants.accepted()}
                    fallback={<p class="permission-record-hint">{t("permissions.no_active_grants")}</p>}
                  >
                    {(grant) => (
                      <SettingsRow
                        title={title(grant)}
                        desc={[
                          effectLabel(grant.effect_class),
                          scopeLabel(grant.decision_scope),
                          permissionGrantScopeSummary(grant.scope),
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
                            aria-disabled={(!!revoking() || grants.current()?.kind !== "ready") || undefined}
                            aria-busy={revoking() === grant.id || undefined}
                            onClick={(event) => {
                              if (!revoking() && grants.current()?.kind === "ready") {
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
                            <PermissionScope scope={grant.scope} />
                          </Disclosure.Content>
                        </Disclosure.Root>
                      </SettingsRow>
                    )}
                  </For>
                </Show>
                <Show when={revokeError()}>
                  <Feedback tone="error">{revokeError()}</Feedback>
                </Show>
              </Disclosure.Content>
            </Disclosure.Root>
            <Disclosure.Root open={historyOpen()} onOpenChange={setHistoryOpen}>
              <Disclosure.Trigger indicatorPosition="end" ref={(element) => (historyTrigger = element)}>
                <span>{t("permissions.recent_history")}</span>
                <Show when={history.accepted()}>
                  <span>{tc("permissions.operation_count", operations().length, { count: formatNumber(operations().length) })}</span>
                </Show>
              </Disclosure.Trigger>
              <Disclosure.Content>
                <history.Toolbar description={t("permissions.recent_history_desc")} />
                <Show when={history.accepted()}>
                  <Show when={operations().length} fallback={<SettingsEmpty>{t("permissions.no_history")}</SettingsEmpty>}>
                    <For each={operations().slice(0, visibleCount())}>
                      {(operation) => {
                        const [operationOpen, setOperationOpen] = createSignal(false)
                        const originalScope = history.current()!.scope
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
                              <Show when={recordsOpen() && historyOpen() && operationOpen()}>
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
                        onClick={(event) => {
                          const first = visibleCount()
                          const focused = document.activeElement === event.currentTarget
                          setVisibleCount(Math.min(first + historyPageSize, operations().length))
                          if (focused) {
                            const section = historyTrigger?.closest("details")
                            section?.querySelectorAll<HTMLElement>(".permission-operation-trigger")[first]?.focus()
                          }
                        }}
                      >
                        {t("permissions.show_more", { count: formatNumber(operations().length - visibleCount()) })}
                      </Button>
                    </Show>
                  </Show>
                </Show>
              </Disclosure.Content>
            </Disclosure.Root>
          </Disclosure.Content>
        </Disclosure.Root>
      </Show>
    </SettingsGroup>
  )
}
