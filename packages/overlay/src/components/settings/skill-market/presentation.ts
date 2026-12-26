import { t } from "../../../utils/i18n"
import { ApiError } from "../../../services/api"
import { formatErrorDetails, reportError } from "../../../services/diagnostics"
import { formatErrorSummary } from "../../../utils/error-details"
import { type ExternalMcpDiscoveryStatus } from "../../../services/external-mcp-discovery"
import { type SkillItem, type ProjectMcpConnection } from "./model"

const LOCAL_MCP_STARTUP_DIAGNOSTIC_RE = /^Local MCP startup failed \(diagnostic ID:\s*([^)]+)\)\.?$/i
const LOCAL_MCP_STARTUP_RE = /^Local MCP startup failed\.?$/i
const REMOTE_MCP_CONNECT_DIAGNOSTIC_RE = /^Remote MCP connection failed \(diagnostic ID:\s*([^)]+)\)\.?$/i

export function formatMcpConnectionError(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const localDiag = LOCAL_MCP_STARTUP_DIAGNOSTIC_RE.exec(trimmed)
  if (localDiag) return t("mcp.error.local_startup_failed_diagnostic", { id: localDiag[1]!.trim() })
  if (LOCAL_MCP_STARTUP_RE.test(trimmed)) return t("mcp.error.local_startup_failed")
  const remoteDiag = REMOTE_MCP_CONNECT_DIAGNOSTIC_RE.exec(trimmed)
  if (remoteDiag) return t("mcp.error.remote_connect_failed_diagnostic", { id: remoteDiag[1]!.trim() })
  return raw
}

export function mcpConnectionAction(
  connection: ProjectMcpConnection | undefined,
): "mcp.connect" | "mcp.disconnect" | "mcp.authorize" | undefined {
  if (!connection) return
  switch (connection.status) {
    case "disabled":
    case "disconnected":
    case "failed":
      return "mcp.connect"
    case "connected":
      return "mcp.disconnect"
    case "needs_auth":
      return "mcp.authorize"
  }
}

type ConnectionAction = NonNullable<ReturnType<typeof mcpConnectionAction>>

export const mcpActionLabels = {
  "mcp.connect": "mcp.connect_server",
  "mcp.disconnect": "mcp.disconnect_server",
  "mcp.authorize": "mcp.authorize_server",
} as const satisfies { [K in ConnectionAction]: `${K}_server` }

export function skillSourceBadge(item: SkillItem): { label: string; tone: "muted" | "neutral" | "accent" } {
  if (item.builtin) return { label: t("skill.builtin"), tone: "muted" }
  const eco = (item as SkillItem & { external_ecosystem?: string }).external_ecosystem
  if (eco === "claude") return { label: t("skill.source_badge.claude"), tone: "accent" }
  if (eco === "codex") return { label: t("skill.source_badge.codex"), tone: "accent" }
  if (eco === "dsh") return { label: t("skill.source_badge.dsh"), tone: "accent" }
  if (eco === "agents") return { label: t("skill.source_badge.agents"), tone: "accent" }
  if (String(item.source_type) === "genome") return { label: t("skill.source_badge.genome"), tone: "accent" }
  if (String(item.source_type) === "managed_market") return { label: t("skill.source_badge.market"), tone: "neutral" }
  if (item.source_type === "managed_git") return { label: t("skill.source_badge.git"), tone: "neutral" }
  if (item.source_type === "config_url") return { label: t("skill.source_badge.url"), tone: "neutral" }
  if (item.source_type === "config_path" || item.source_type === "external") {
    return { label: t("skill.source_badge.local"), tone: "muted" }
  }
  return { label: t("common.loaded"), tone: "muted" }
}

export function externalMcpStatusBadgeTone(status: ExternalMcpDiscoveryStatus): "accent" | "warn" | "ok" | "muted" {
  switch (status) {
    case "importable":
      return "accent"
    case "name_conflict":
      return "warn"
    case "native_equivalent":
    case "already_configured":
      return "ok"
    case "unsupported":
      return "muted"
  }
}

export function skillRemoveKind(item: SkillItem): string {
  if (String(item.source_type) === "managed_market") return "market"
  if (item.source_type === "managed_git") return "git"
  if (item.source_type === "config_url") return "url"
  if (item.source_type === "config_path") return "path"
  return ""
}

export function skillRemovable(item: SkillItem): boolean {
  return !item.builtin && !!item.source && !!skillRemoveKind(item)
}

export function isRemoteUrl(value: string): boolean {
  return /^https?:\/\//i.test(value)
}

export function mcpReplySummary(cause: unknown): string {
  if (cause instanceof ApiError) return t("mcp.reply_http_error", { status: cause.status })
  return t("mcp.reply_unconfirmed")
}

export function runPanelAction(label: string, action: () => void | Promise<void>): void {
  try {
    void Promise.resolve(action()).catch((error) => {
      reportError({
        id: `skill-panel-action:${label}`,
        title: t("common.error"),
        message: formatErrorSummary(error),
        details: formatErrorDetails(error),
      })
    })
  } catch (error) {
    reportError({
      id: `skill-panel-action:${label}`,
      title: t("common.error"),
      message: formatErrorSummary(error),
      details: formatErrorDetails(error),
    })
  }
}
