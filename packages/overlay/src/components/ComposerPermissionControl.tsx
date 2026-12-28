// The toolbar controls label visibility as its available width changes.
// The glyph and accessible name preserve the confirmed mode or its availability.

import { createEffect, createMemo, For, Show } from "solid-js"
import type { JSX } from "solid-js"
import type { Disclosure } from "../solid/disclosure"
import { DropdownMenu } from "./ui/DropdownMenu"
import { Icon, type IconName } from "./ui/Icon"
import { Button } from "./ui/Button"
import { t } from "../utils/i18n"
import { openConfigDialog } from "../services/config-dialog-control"
import { formatErrorDetails, reportError } from "../services/diagnostics"
import { formatErrorSummary } from "../utils/error-details"
import {
  currentPermissionMode,
  displayedPermissionMode,
  pendingPermissionMode,
  permissionModeWriteIssue,
  setPermissionMode,
  type PermissionMode,
} from "../services/permission-mode"

interface PermissionModeOption {
  value: PermissionMode
  label: string
  hint: string
  icon: IconName
}

const MODE_ICON: Record<PermissionMode, IconName> = {
  ask: "interaction-permission",
  workspace_auto: "permission-workspace-auto",
  full_access: "permission-full-access",
}

export interface ComposerPermissionControlProps {
  disclosure: Disclosure
  disabled: boolean
}

export function ComposerPermissionControl(props: ComposerPermissionControlProps): JSX.Element {
  let trigger: HTMLButtonElement | undefined
  const confirmedMode = createMemo(currentPermissionMode)
  const pendingMode = createMemo(pendingPermissionMode)
  const mode = createMemo(displayedPermissionMode)
  const writeFailure = createMemo(permissionModeWriteIssue)
  const options = createMemo<PermissionModeOption[]>(() => [
    {
      value: "ask",
      label: t("permissions.mode_ask"),
      hint: t("chat.permission_ask_hint"),
      icon: MODE_ICON.ask,
    },
    {
      value: "workspace_auto",
      label: t("permissions.mode_workspace_auto"),
      hint: t("chat.permission_workspace_auto_hint"),
      icon: MODE_ICON.workspace_auto,
    },
    {
      value: "full_access",
      label: t("permissions.mode_full_access"),
      hint: t("chat.permission_full_access_hint"),
      icon: MODE_ICON.full_access,
    },
  ])
  const activeLabel = createMemo(
    () => options().find((option) => option.value === mode())?.label ?? t("permissions.mode_unavailable"),
  )
  const activeIcon = createMemo<IconName>(() => {
    const confirmedMode = mode()
    return confirmedMode ? MODE_ICON[confirmedMode] : "interaction-question"
  })

  createEffect(() => {
    if (props.disabled && props.disclosure.open()) props.disclosure.close()
  })

  function pickMode(value: string): void {
    if (props.disabled || !confirmedMode()) return
    if (value !== "ask" && value !== "workspace_auto" && value !== "full_access") return
    if (value === mode()) return
    setPermissionMode(value)
  }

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
        data-confirmed-mode={confirmedMode()}
        data-pending-mode={pendingMode()}
        data-error={writeFailure() ? "true" : undefined}
        aria-busy={Boolean(pendingMode()) || undefined}
        disabled={props.disabled}
        title={t("chat.permission_mode_title", { mode: activeLabel() })}
        aria-label={t("chat.permission_mode_aria", { mode: activeLabel() })}
      >
        <Icon name={activeIcon()} size="compact" />
        <span class="composer-permission-label">{activeLabel()}</span>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class="composer-attachment-menu">
          <DropdownMenu.RadioGroup value={mode()} onChange={pickMode} aria-label={t("permissions.mode")}>
            <For each={options()}>
              {(option) => (
                <DropdownMenu.RadioItem
                  as="button"
                  type="button"
                  class="composer-attachment-menu-item composer-runtime-menu-item composer-permission-menu-item"
                  data-ui={`composer-permission-mode-${option.value}`}
                  value={option.value}
                  disabled={!mode()}
                  textValue={option.label}
                  title={option.hint}
                >
                  <Icon class="composer-runtime-menu-icon" name={option.icon} size="medium" />
                  <span>{option.label}</span>
                  <Show when={mode() === option.value}>
                    <Icon class="composer-permission-check" name="check" size="compact" aria-hidden="true" />
                  </Show>
                </DropdownMenu.RadioItem>
              )}
            </For>
          </DropdownMenu.RadioGroup>
          <DropdownMenu.Separator />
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
