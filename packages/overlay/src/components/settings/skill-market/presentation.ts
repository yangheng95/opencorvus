import { t } from "../../../utils/i18n"
import { ApiError } from "../../../services/api"
import { formatErrorDetails, reportError } from "../../../services/diagnostics"
import { formatErrorSummary } from "../../../utils/error-details"
import { type ExternalMcpDiscoveryStatus } from "../../../services/external-mcp-discovery"
import { type SkillItem, type ProjectMcpConnection } from "./model"

const LOCAL_MCP_STARTUP_DIAGNOSTIC_RE = /^Local MCP startup failed \(diagnostic ID:\s*([^)]+)\)\.?$/i
const LOCAL_MCP_STARTUP_RE = /^Local MCP startup failed\.?$/i
const REMOTE_MCP_CONNECT_DIAGNOSTIC_RE = /^Remote MCP connection failed \(diagnostic ID:\s*([^)]+)\)\.?$/i
const REMOTE_MCP_HTTP_STATUS_RE =
  /(?:SSE error:\s*Non-200 status code\s*\((\d{3})\)|Non-200 status code\s*\((\d{3})\)|Error POSTing to endpoint\s*\(HTTP\s*(\d{3})\)|\bHTTP\s+(\d{3})\b)/i
const REMOTE_MCP_CONNECTION_REFUSED_RE = /\bECONNREFUSED\b|unable to connect|connection refused/i
const REMOTE_MCP_TIMEOUT_RE = /\bETIMEDOUT\b|timed?\s*out|\bTimeoutError\b/i
const REMOTE_MCP_DNS_RE = /\bENOTFOUND\b|\bEAI_AGAIN\b|getaddrinfo/i
const REMOTE_MCP_TRANSPORT_RE =
  /Streamable HTTP error:|Error POSTing to endpoint|SSE error:|fetch failed|failed to fetch|socket hang up|\bECONNRESET\b/i
const MCP_DELETE_REFERENCE_CONFLICT_RE = /^(chat|work)\s+mcp_servers references an unknown MCP server:\s*(.+)$/i
const SKILL_MALFORMED_ZIP_RE =
  /end of central directory not found|file format is not recognized|invalid signature|unexpected eof|invalid zip|corrupt(?:ed)? zip|not a valid zip|unsupported zip/i

export function formatMcpConnectionError(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const localDiag = LOCAL_MCP_STARTUP_DIAGNOSTIC_RE.exec(trimmed)
  if (localDiag) return t("mcp.error.local_startup_failed_diagnostic", { id: localDiag[1]!.trim() })
  if (LOCAL_MCP_STARTUP_RE.test(trimmed)) return t("mcp.error.local_startup_failed")
  const remoteDiag = REMOTE_MCP_CONNECT_DIAGNOSTIC_RE.exec(trimmed)
  if (remoteDiag) return t("mcp.error.remote_connect_failed_diagnostic", { id: remoteDiag[1]!.trim() })
  const httpStatus = REMOTE_MCP_HTTP_STATUS_RE.exec(trimmed)
  const statusCode = httpStatus?.[1] ?? httpStatus?.[2] ?? httpStatus?.[3] ?? httpStatus?.[4]
  if (statusCode) return t("mcp.error.remote_http_status", { status: statusCode })
  if (REMOTE_MCP_CONNECTION_REFUSED_RE.test(trimmed)) return t("mcp.error.connection_refused")
  if (REMOTE_MCP_TIMEOUT_RE.test(trimmed)) return t("mcp.error.connection_timeout")
  if (REMOTE_MCP_DNS_RE.test(trimmed)) return t("mcp.error.host_unreachable")
  if (REMOTE_MCP_TRANSPORT_RE.test(trimmed)) return t("mcp.error.remote_transport_failed")
  return raw
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

export function parseMcpDeleteReferenceConflict(
  error: unknown,
): { experience: "chat" | "work"; serverName: string } | undefined {
  if (!(error instanceof ApiError) || error.status !== 400 || !isObjectRecord(error.body)) return undefined
  const data = isObjectRecord(error.body.data) ? error.body.data : undefined
  const candidates: string[] = []
  if (typeof data?.message === "string") candidates.push(data.message.trim())
  if (Array.isArray(error.body.error)) {
    for (const issue of error.body.error) {
      if (isObjectRecord(issue) && typeof issue.message === "string") candidates.push(issue.message.trim())
    }
  }
  for (const message of candidates) {
    const match = MCP_DELETE_REFERENCE_CONFLICT_RE.exec(message)
    if (!match) continue
    const experience = match[1]!.toLowerCase() === "work" ? "work" : "chat"
    const serverName = match[2]!.trim()
    if (serverName) return { experience, serverName }
  }
  return undefined
}

export type SkillNoticeResolution = {
  key: string
  vars?: () => Record<string, string>
}

export function skillSourceErrorNotice(error: unknown): SkillNoticeResolution | undefined {
  if (error instanceof ApiError && isObjectRecord(error.body) && error.body.name === "SkillLocalSourceError") {
    const data = isObjectRecord(error.body.data) ? error.body.data : undefined
    const path = typeof data?.path === "string" ? data.path : ""
    switch (data?.reason) {
      case "missing_directory":
        return { key: "cwd.path_missing" }
      case "not_directory":
        return { key: "skill.issue_message.explicit_skill_not_directory", vars: () => ({ path }) }
      case "empty_directory":
        return { key: "skill.error.missing_skill_md" }
    }
  }
  if (error instanceof ApiError && isObjectRecord(error.body) && error.body.name === "SkillImportError") {
    const data = isObjectRecord(error.body.data) ? error.body.data : undefined
    const name = typeof data?.name === "string" ? data.name.trim() : ""
    const existingSource = typeof data?.existingSource === "string" ? data.existingSource.trim() : ""
    if (data?.reason === "duplicate_identity" && name && existingSource) {
      return {
        key: "skill.error.duplicate_existing",
        vars: () => ({ name, path: existingSource }),
      }
    }
  }
  if (error instanceof ApiError && isObjectRecord(error.body) && error.body.name === "SkillInvalidError") {
    const data = isObjectRecord(error.body.data) ? error.body.data : undefined
    const path = typeof data?.path === "string" ? data.path.trim() : ""
    if (path) return { key: "skill.issue_incomplete", vars: () => ({ path }) }
  }
  return undefined
}

export function skillImportErrorKey(error: unknown): string | undefined {
  if (error instanceof ApiError && isObjectRecord(error.body) && error.body.name === "SkillImportError") {
    const data = isObjectRecord(error.body.data) ? error.body.data : undefined
    switch (data?.reason) {
      case "invalid_zip":
        return "skill.error.invalid_zip"
      case "missing_skill_md":
        return "skill.error.missing_skill_md"
      case "duplicate_identity":
        return "skill.error.duplicate_identity"
      case "invalid_name":
        return "skill.error.invalid_name"
      case "invalid_archive":
        return "skill.error.invalid_archive"
    }
  }
  const summary = formatErrorSummary(error)
  const details = formatErrorDetails(error)
  if (SKILL_MALFORMED_ZIP_RE.test(summary) || (details && SKILL_MALFORMED_ZIP_RE.test(details))) {
    return "skill.error.invalid_zip"
  }
  return undefined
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
