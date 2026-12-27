import { displayMcpName } from "@opencorvus-ai/util/mcp-name"
import { t } from "./i18n"

type PermissionGrantPatternKind =
  | "exact"
  | "filesystem_workspace"
  | "filesystem_path"
  | "shell_prefix"
  | "network_origin"
  | "tool_operation"
  | "tool_action"
  | "browser_session_interact"
  | "computer_window_session"
  | "provider_tool"
  | "unknown"

interface GrantPresentation {
  broad: boolean
  allowProjectKey: string
  hintKey?: string
  summaryKey?: string
}

export type PermissionGrantScopeDescription = GrantPresentation & (
  | { kind: Exclude<PermissionGrantPatternKind, "shell_prefix">; vars: Record<string, string> }
  | {
      kind: "shell_prefix"
      vars: {
        workingDirectory: string
        prefixes: string[]
        redirects: boolean
        sandboxEscalated: boolean
      }
    }
)

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function nonEmptyStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
}

function providerDisplayName(providerKind: string | undefined, providerID: string | undefined): string {
  if (!providerID) return providerKind ?? ""
  return providerKind === "mcp" || providerKind === "mcp_app" ? displayMcpName(providerID) : providerID
}

/**
 * Single source of truth translating backend `scope.grant_pattern` into honest
 * consent UI copy (approval button labels, pre-approval scope notices, and
 * Saved Approvals scope summaries).
 */
export function describePermissionGrantScope(
  scope: Record<string, unknown> | null | undefined,
): PermissionGrantScopeDescription {
  const pattern = asRecord(scope?.grant_pattern)
  const kind = nonEmptyString(pattern?.kind)
  if (!pattern || !kind) {
    return {
      kind: "exact",
      broad: false,
      allowProjectKey: "interaction.allow_project",
      vars: {},
    }
  }

  switch (kind) {
    case "filesystem_workspace": {
      const operation = nonEmptyString(pattern.operation) ?? "edit"
      const workspaceRoot = nonEmptyString(pattern.workspace_root) ?? ""
      return {
        kind: "filesystem_workspace",
        broad: true,
        allowProjectKey: "interaction.allow_project_workspace",
        hintKey: "permission.grant_scope_hint.filesystem_workspace",
        summaryKey: "permissions.grant_pattern.filesystem_workspace",
        vars: { operation, workspaceRoot },
      }
    }
    case "filesystem_path": {
      const operation = nonEmptyString(pattern.operation) ?? "access"
      const paths = nonEmptyStringList(pattern.paths)
      return {
        kind: "filesystem_path",
        broad: false,
        allowProjectKey: "interaction.allow_project",
        summaryKey: paths.length > 0 ? "permissions.grant_pattern.filesystem_path" : undefined,
        vars: { operation, paths: paths.join(", ") },
      }
    }
    case "shell_prefix": {
      const prefixes = Array.isArray(pattern.prefixes)
        ? pattern.prefixes.filter((prefix): prefix is string => typeof prefix === "string" && !!prefix.trim())
        : []
      if (prefixes.length === 0) {
        return {
          kind: "exact",
          broad: false,
          allowProjectKey: "interaction.allow_project",
          vars: {},
        }
      }
      const workingDirectory = typeof pattern.working_directory === "string" ? pattern.working_directory : ""
      return {
        kind: "shell_prefix",
        broad: true,
        allowProjectKey: "interaction.allow_project_prefix",
        hintKey: "permission.shell_prefix_scope_hint",
        summaryKey: workingDirectory
          ? "permissions.grant_pattern.shell_prefix_in_dir"
          : "permissions.grant_pattern.shell_prefix",
        vars: {
          workingDirectory,
          prefixes,
          redirects: pattern.has_redirects === true,
          sandboxEscalated: pattern.sandbox_escalated === true,
        },
      }
    }
    case "network_origin": {
      const operation = nonEmptyString(pattern.operation) ?? "webfetch"
      const origin = nonEmptyString(pattern.origin) ?? ""
      return {
        kind: "network_origin",
        broad: true,
        allowProjectKey: "interaction.allow_project_matching",
        hintKey: "permission.grant_scope_hint.network_origin",
        summaryKey: "permissions.grant_pattern.network_origin",
        vars: { operation, origin },
      }
    }
    case "tool_operation": {
      const tool = nonEmptyString(pattern.tool_name) ?? ""
      return {
        kind: "tool_operation",
        broad: true,
        allowProjectKey: "interaction.allow_project_matching",
        hintKey: "permission.grant_scope_hint.tool_operation",
        summaryKey: "permissions.grant_pattern.tool_operation",
        vars: { tool },
      }
    }
    case "tool_action": {
      const tool = nonEmptyString(pattern.tool_name) ?? ""
      const action = nonEmptyString(pattern.action) ?? ""
      return {
        kind: "tool_action",
        broad: true,
        allowProjectKey: "interaction.allow_project_matching",
        hintKey: "permission.grant_scope_hint.tool_action",
        summaryKey: "permissions.grant_pattern.tool_action",
        vars: { tool, action },
      }
    }
    case "browser_session_interact": {
      const sessionId = nonEmptyString(pattern.session_id) ?? ""
      return {
        kind: "browser_session_interact",
        broad: true,
        allowProjectKey: "interaction.allow_project_matching",
        hintKey: "permission.grant_scope_hint.browser_session_interact",
        summaryKey: "permissions.grant_pattern.browser_session_interact",
        vars: { sessionId },
      }
    }
    case "computer_window_session": {
      const sessionId = nonEmptyString(pattern.session_id) ?? ""
      return {
        kind: "computer_window_session",
        broad: true,
        allowProjectKey: "interaction.allow_project_matching",
        hintKey: "permission.grant_scope_hint.computer_window_session",
        summaryKey: "permissions.grant_pattern.computer_window_session",
        vars: { sessionId },
      }
    }
    case "provider_tool": {
      const tool = nonEmptyString(pattern.tool_name) ?? ""
      const provider = providerDisplayName(nonEmptyString(pattern.provider_kind), nonEmptyString(pattern.provider_id))
      const redundantProvider = !provider || (Boolean(tool) && provider.toLowerCase() === tool.toLowerCase())
      return {
        kind: "provider_tool",
        broad: true,
        allowProjectKey: "interaction.allow_project_matching",
        hintKey: redundantProvider
          ? "permission.grant_scope_hint.provider_tool_builtin"
          : "permission.grant_scope_hint.provider_tool",
        summaryKey: redundantProvider
          ? "permissions.grant_pattern.provider_tool_builtin"
          : "permissions.grant_pattern.provider_tool",
        vars: { tool, provider },
      }
    }
    default:
      return {
        kind: "unknown",
        broad: true,
        allowProjectKey: "interaction.allow_project_matching",
        hintKey: "permission.grant_scope_hint.generic",
        summaryKey: "permissions.grant_pattern.generic",
        vars: { kind },
      }
  }
}

export function reusableGrantChoices(choices?: readonly string[] | null) {
  const reusable = ["allow_task", "allow_project"] as const
  return reusable.filter((choice) => choices == null || choices.includes(choice))
}

// Format the human-readable shell scope once with localized labels and values.
// Raw protocol keys remain available in the technical details disclosure.
function scopeText(
  description: PermissionGrantScopeDescription,
  key: string,
  choices?: Record<string, string>,
): string {
  if (description.kind !== "shell_prefix") return t(key, { ...description.vars, ...choices })
  const { workingDirectory, prefixes, redirects, sandboxEscalated } = description.vars
  const yesNo = (value: boolean) => t(value ? "artifact.table.yes" : "artifact.table.no")
  return [
    t(key, { workingDirectory, prefixes: prefixes.join(", "), ...choices }),
    ...(choices && workingDirectory ? [t("permission.scope.working_directory", { path: workingDirectory })] : []),
    t("permission.scope.redirects", { value: yesNo(redirects) }),
    t("permission.scope.sandbox_escalated", { value: yesNo(sandboxEscalated) }),
  ].join(" · ")
}

function formatChoiceList(labels: readonly string[]): string {
  if (labels.length === 0) return ""
  const quoted = labels.map((label) => t("permission.choice_quote", { label }))
  if (quoted.length === 1) return quoted[0]!
  return t("permission.choice_or_pair", { first: quoted[0]!, second: quoted[1]! })
}

export function permissionGrantScopeHint(
  scope: Record<string, unknown> | null | undefined,
  choices?: readonly string[] | null,
): string | undefined {
  const description = describePermissionGrantScope(scope)
  if (!description.hintKey) return undefined
  const reusableLabels = reusableGrantChoices(choices).map((choice) =>
    choice === "allow_task" ? t("interaction.allow_task") : t(description.allowProjectKey, description.vars),
  )
  if (reusableLabels.length === 0) return undefined
  return scopeText(description, description.hintKey, {
    reusableChoices: formatChoiceList(reusableLabels),
    allowOnce: t("permission.choice_quote", { label: t("interaction.allow_once") }),
  })
}

export function permissionGrantScopeSummary(scope: Record<string, unknown> | null | undefined): string | undefined {
  const description = describePermissionGrantScope(scope)
  return description.summaryKey ? scopeText(description, description.summaryKey) : undefined
}

export function permissionAllowProjectLabel(scope: Record<string, unknown> | null | undefined): string {
  const description = describePermissionGrantScope(scope)
  return t(description.allowProjectKey, description.vars)
}
