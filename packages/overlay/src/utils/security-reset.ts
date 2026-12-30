import { t } from "./i18n"

export interface SecurityOverrideItem {
  readonly field: "security_preset" | "permission_mode" | "sandbox_mode" | "allow_network"
  readonly label: string
  readonly value: string
}

export interface SecurityResetSnapshot {
  readonly scope: "global" | "project" | "session"
  readonly securityPreset?: "read-only" | "auto" | "full-access"
  readonly permissionMode?: "ask" | "workspace_auto" | "full_access"
  readonly sandboxMode?: "read-only" | "workspace-write" | "full-access"
  readonly allowNetwork?: boolean
  readonly origin?: {
    readonly security_preset?: string
    readonly permission_mode?: string
    readonly sandbox?: {
      readonly mode?: string
      readonly allow_network?: string
    }
  }
}

function originMatchesScope(
  scope: SecurityResetSnapshot["scope"],
  originValue: string | undefined,
  hasValue: boolean,
): boolean {
  if (!hasValue) return false
  if (scope === "global") return !originValue || originValue === "global"
  if (originValue !== undefined) return originValue === scope
  return true
}

function presetLabel(preset: NonNullable<SecurityResetSnapshot["securityPreset"]>): string {
  if (preset === "read-only") return t("permissions.security.read_only")
  if (preset === "auto") return t("permissions.security.auto")
  return t("permissions.security.full_access")
}

function modeLabel(mode: NonNullable<SecurityResetSnapshot["permissionMode"]>): string {
  if (mode === "ask") return t("permissions.mode_ask")
  if (mode === "workspace_auto") return t("permissions.mode_workspace_auto")
  return t("permissions.mode_full_access")
}

function sandboxModeLabel(mode: NonNullable<SecurityResetSnapshot["sandboxMode"]>): string {
  if (mode === "read-only") return t("permissions.security.read_only")
  if (mode === "workspace-write") return t("permissions.security.workspace_write")
  return t("permissions.security.full_access")
}

/**
 * Single-source description of the exact overrides that `setSecurityPreset(null, "settings")`
 * will clear for the active security scope.
 */
export function describeSecurityOverridesToReset(
  security: SecurityResetSnapshot | undefined,
): SecurityOverrideItem[] {
  if (!security) return []
  const items: SecurityOverrideItem[] = []
  const { scope, origin } = security
  if (security.securityPreset && originMatchesScope(scope, origin?.security_preset, true)) {
    items.push({
      field: "security_preset",
      label: t("permissions.security.preset"),
      value: presetLabel(security.securityPreset),
    })
  }
  if (security.permissionMode && originMatchesScope(scope, origin?.permission_mode, true)) {
    items.push({
      field: "permission_mode",
      label: t("permissions.mode"),
      value: modeLabel(security.permissionMode),
    })
  }
  if (security.sandboxMode && originMatchesScope(scope, origin?.sandbox?.mode, true)) {
    items.push({
      field: "sandbox_mode",
      label: t("permissions.security.sandbox"),
      value: sandboxModeLabel(security.sandboxMode),
    })
  }
  if (
    scope !== "session" &&
    security.allowNetwork !== undefined &&
    originMatchesScope(scope, origin?.sandbox?.allow_network, true)
  ) {
    items.push({
      field: "allow_network",
      label: t("permissions.security.network"),
      value: t(security.allowNetwork ? "permissions.security.allowed" : "permissions.security.restricted"),
    })
  }
  return items
}

export function securityScopeLabel(scope: SecurityResetSnapshot["scope"]): string {
  if (scope === "project") return t("permissions.security.project")
  if (scope === "session") return t("permissions.security.session")
  return t("permissions.security.global")
}

export function formatSecurityResetConfirmationMessage(
  security: SecurityResetSnapshot | undefined,
): string {
  const scope = security?.scope ?? "global"
  const scopeName = securityScopeLabel(scope)
  const overrides = describeSecurityOverridesToReset(security)
  if (overrides.length === 0) {
    return t("permissions.security.reset_confirm_empty", { scope: scopeName })
  }
  const list = overrides.map((item) => `• ${item.label}: ${item.value}`).join("\n")
  return t("permissions.security.reset_confirm_message", { scope: scopeName, overrides: list })
}
