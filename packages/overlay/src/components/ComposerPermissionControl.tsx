// The toolbar controls label visibility as its available width changes.
// The glyph and accessible name preserve the confirmed mode or its availability.

import { createEffect, createMemo, createSignal, For, Show } from "solid-js"
import type { JSX } from "solid-js"
import type { Disclosure } from "../solid/disclosure"
import { DropdownMenu } from "./ui/DropdownMenu"
import { Icon, type IconName } from "./ui/Icon"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { appStore } from "../store/app"
import { boardStore } from "../store/board"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { t } from "../utils/i18n"
import { openConfigDialog } from "../services/config-dialog-control"
import { formatErrorDetails, reportError } from "../services/diagnostics"
import { formatErrorSummary } from "../utils/error-details"
import {
  confirmedSecurity, modeOptions, pendingSecurity, permissionModeLoading, permissionModeWriteIssue, presetOptions,
  permissionModeIssue, refreshPermissionMode,
  scopeLabel, securityScope, securitySummary, setPermissionMode, setSecurityPreset, type PermissionMode,
} from "../services/permission-mode"

const MODE_ICON: Record<PermissionMode, IconName> = {
  ask: "interaction-permission",
  workspace_auto: "permission-workspace-auto",
  full_access: "permission-full-access",
}

function SecurityChoices<T extends string>(props: {
  label: string
  prefix: string
  options: { value: T; label: string; title: string; icon: IconName }[]
  value?: T
  disabled: boolean
  select: (value: T) => void
}) {
  return (
    <>
      <div class="oc-section-heading">{props.label}</div>
      <DropdownMenu.RadioGroup value={props.value ?? ""} aria-label={props.label}>
        <For each={props.options}>
          {option => (
            <DropdownMenu.RadioItem
              as="button"
              type="button"
              class="composer-attachment-menu-item composer-permission-menu-item"
              data-ui={`${props.prefix}-${option.value}`}
              value={option.value}
              disabled={props.disabled}
              textValue={option.label}
              title={option.title}
              onSelect={() => { if (!props.disabled) props.select(option.value) }}
            >
              <Icon class="composer-runtime-menu-icon" name={option.icon} size="medium" />
              <span>{option.label}</span>
              <Show when={props.value === option.value}>
                <Icon class="composer-permission-check" name="check" size="compact" aria-hidden="true" />
              </Show>
            </DropdownMenu.RadioItem>
          )}
        </For>
      </DropdownMenu.RadioGroup>
    </>
  )
}

export interface ComposerPermissionControlProps {
  disclosure: Disclosure
  disabled: boolean
}

export function ComposerPermissionControl(props: ComposerPermissionControlProps): JSX.Element {
  let trigger: HTMLButtonElement | undefined
  const [read, setRead] = createSignal<{ authority: ReturnType<typeof captureApiAuthority>; epoch: number }>()
  const refreshing = () => {
    const active = read()
    return !!active && isApiAuthorityCurrent(active.authority) && active.epoch === boardStore.selectEpoch
  }
  const security = createMemo(confirmedSecurity)
  const mode = () => security()?.permissionMode
  const loading = () => refreshing() || (!mode() && permissionModeLoading())
  const preset = () => security()?.securityPreset
  const readOnly = () => preset() === "read-only" || security()?.sandboxMode === "read-only"
  const disabled = () => props.disabled || refreshing() || !mode()
  const modes = createMemo(() => modeOptions().map(option => ({ ...option, icon: MODE_ICON[option.value] })))
  const presets = createMemo(() => presetOptions().map(option => ({
    ...option, icon: MODE_ICON[option.permissionMode], title: t("permissions.security.preset_hint"),
  })))
  const activeLabel = createMemo(
    () => modes().find(option => option.value === mode())?.label ?? (loading() ? t("common.loading") : t("permissions.mode_unavailable")),
  )
  const description = createMemo(() => {
    const confirmed = security()
    if (confirmed) return securitySummary(confirmed)
    return loading() ? t("common.loading") : t("permissions.mode_unavailable_desc")
  })
  const activeIcon = createMemo<IconName>(() => {
    const confirmed = mode()
    if (readOnly()) return "interaction-permission"
    if (confirmed) return MODE_ICON[confirmed]
    return loading() ? "loading" : "interaction-question"
  })

  createEffect(() => {
    if (props.disabled && props.disclosure.open()) props.disclosure.close()
  })

  function openPermissionSettings(): void {
    void openConfigDialog("permission-history", { returnFocus: trigger }).catch((error) => {
      reportError({
        id: "composer-permission-control:open-settings",
        title: t("permissions.title"),
        message: formatErrorSummary(error),
        details: formatErrorDetails(error),
      })
    })
  }

  async function reloadPermissions() {
    if (props.disabled || !appStore.connected || refreshing()) return
    const request = { authority: captureApiAuthority(), epoch: boardStore.selectEpoch }
    setRead(request)
    try {
      await refreshPermissionMode({ surface: "composer", reload: true })
    } catch (error) {
      if (read() === request && refreshing() && trigger?.isConnected) {
        reportError({
          id: "composer-permission-control:reload",
          title: t("permissions.title"),
          message: formatErrorSummary(error),
          details: formatErrorDetails(error),
        })
      }
    } finally {
      if (read() === request) setRead(undefined)
    }
  }

  return (
    <DropdownMenu.Root
      modal={false}
      open={!props.disabled && props.disclosure.open()}
      onOpenChange={(next) => {
        if (props.disabled) props.disclosure.close()
        else props.disclosure.set(next)
      }}
      placement="top-start"
      gutter={6}
      fitViewport
    >
      <DropdownMenu.Trigger
        ref={trigger}
        as={Button}
        variant="outline"
        size="sm"
        tone="neutral"
        type="button"
        class="composer-permission-trigger"
        data-ui="composer-permission-control"
        data-mode={mode()}
        data-confirmed-mode={mode()}
        data-preset={preset()}
        data-pending-mode={pendingSecurity("authorization")?.patch.permission_mode}
        data-error={permissionModeWriteIssue() ? "true" : undefined}
        aria-busy={Boolean(pendingSecurity()) || loading() || undefined}
        disabled={props.disabled}
        title={description()}
        aria-label={readOnly() ? t("permissions.security.read_only") : t("chat.permission_mode_aria", { mode: activeLabel() })}
        aria-description={description()}
      >
        <Icon name={activeIcon()} size="compact" />
        <span class="composer-permission-label">
          <Show when={readOnly()} fallback={activeLabel()}>
            <strong>{t("permissions.security.read_only")}</strong>
          </Show>
        </span>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class="composer-attachment-menu">
          <Show when={permissionModeIssue()}>
            {(issue) => (
              <Feedback tone="error" details={formatErrorDetails(issue().cause)}>
                {t("permissions.mode_configuration_failed")}
              </Feedback>
            )}
          </Show>
          <SecurityChoices
            label={`${t("permissions.security.preset")} · ${scopeLabel(securityScope())}`}
            prefix="composer-security-preset"
            options={presets()}
            value={preset()}
            disabled={disabled()}
            select={setSecurityPreset}
          />
          <DropdownMenu.Separator />
          <SecurityChoices
            label={t("permissions.mode")}
            prefix="composer-permission-mode"
            options={modes()}
            value={mode()}
            disabled={disabled()}
            select={setPermissionMode}
          />
          <DropdownMenu.Separator />
          <DropdownMenu.Item
            as="button"
            type="button"
            class="composer-attachment-menu-item"
            disabled={!appStore.connected || refreshing()}
            onSelect={() => void reloadPermissions()}
          >
            <Icon name={refreshing() ? "loading" : "refresh"} size="medium" />
            <span>{t(refreshing() ? "common.loading" : "permissions.mode_reload")}</span>
          </DropdownMenu.Item>
          <DropdownMenu.Item
            as="button"
            type="button"
            class="composer-attachment-menu-item"
            data-ui="composer-security-reset"
            disabled={disabled()}
            onSelect={() => { if (!disabled()) setSecurityPreset(null) }}
          >
            <Icon name="rewind" size="medium" />
            <span>{t("permissions.security.reset")}</span>
          </DropdownMenu.Item>
          <DropdownMenu.Item
            as="button"
            type="button"
            class="composer-attachment-menu-item"
            data-ui="composer-permission-open-settings"
            onSelect={openPermissionSettings}
          >
            <Icon name="config-general" size="medium" />
            <span>{t("chat.permission_settings_open")}</span>
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
