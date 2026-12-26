import {
  AppBridge, type McpUiDisplayMode, type McpUiDownloadFileRequest, type McpUiHostContext,
  type McpUiResourceCsp, type McpUiStyles,
} from "@modelcontextprotocol/ext-apps/app-bridge"
import { ReadResourceResultSchema } from "@modelcontextprotocol/sdk/types.js"
import type { InteractiveArtifactPayload } from "../../services/interactive-artifact"
import { requestMcpApp } from "../../services/interactive-artifact"
import { ApiError, type ApiAuthority } from "../../services/api"
import { AppLog } from "../../utils/log"
import { formatNumber, t } from "../../utils/i18n"
import { downloadBlob } from "../../services/file-download"
import {
  resolveMcpDownloadManifest, McpDownloadLimitError, MCP_APP_MAX_DOWNLOAD_FILES, MCP_APP_MAX_DOWNLOAD_BYTES,
  mcpAppContentSecurityPolicy,
} from "../../services/mcp-app-payload"

export type McpAppPayload = Extract<InteractiveArtifactPayload, { renderer: "mcp-app@1" }>

export const MCP_APP_MIN_HEIGHT = 180
export const MCP_APP_DEFAULT_MAX_HEIGHT = 720
const MCP_APP_TEARDOWN_TIMEOUT_MS = 1_000
export const DISPLAY_MODES: McpUiDisplayMode[] = ["inline", "fullscreen", "pip"]

export function secureMcpAppHtml(html: string, csp?: McpUiResourceCsp): string {
  const documentNode = new DOMParser().parseFromString(html, "text/html")
  documentNode.head
    .querySelectorAll('meta[http-equiv="Content-Security-Policy" i]')
    .forEach((element) => element.remove())
  const policy = documentNode.createElement("meta")
  policy.httpEquiv = "Content-Security-Policy"
  policy.content = mcpAppContentSecurityPolicy(csp)
  documentNode.head.prepend(policy)
  return `<!doctype html>${documentNode.documentElement.outerHTML}`
}

export function hostErrorDetail(error: unknown): string {
  if (error instanceof McpDownloadLimitError) return error.limit === "files"
    ? t("artifact.mcp_app.download_count", { limit: MCP_APP_MAX_DOWNLOAD_FILES })
    : t("artifact.mcp_app.download_limit", { limit: formatNumber(MCP_APP_MAX_DOWNLOAD_BYTES) })
  if (error instanceof UnsupportedLinksError) return t("artifact.mcp_app.links_unsupported")
  if (!(error instanceof ApiError)) return error instanceof Error ? error.message : String(error)
  const body = error.body
  if (body && typeof body === "object" && !Array.isArray(body)) {
    const value = body as Record<string, unknown>
    if (typeof value.message === "string" && value.message.trim()) return value.message.trim()
    const data = value.data
    if (data && typeof data === "object" && !Array.isArray(data)) {
      const message = (data as Record<string, unknown>).message
      if (typeof message === "string" && message.trim()) return message.trim()
    }
  }
  return t("artifact.mcp_app.http_failed", { status: String(error.status) })
}

export function hostStyleContext(): McpUiHostContext["styles"] {
  const styles = getComputedStyle(document.documentElement)
  const token = (name: string) => styles.getPropertyValue(name).trim()
  const variables: Partial<McpUiStyles> = {
    "--color-background-primary": token("--surface"),
    "--color-background-secondary": token("--surface-inset"),
    "--color-text-primary": token("--text"),
    "--color-text-secondary": token("--text-soft"),
    "--color-border-primary": token("--border"),
    "--color-ring-primary": token("--accent"),
    "--font-sans": token("--font"),
    "--font-mono": token("--mono"),
    "--border-radius-md": token("--oc-radius-soft"),
  }
  return {
    // ext-apps models the finite key record as required keys whose values may
    // be undefined; a Host intentionally supplies only the tokens it owns.
    variables: variables as McpUiStyles,
  }
}

export class UnsupportedLinksError extends Error {}

export type ConfirmationInput = { kind: "link"; href: string } | { kind: "download"; count: number }
export type Confirmation = ConfirmationInput & { resolve: (approved: boolean) => void }

export function confirmationTitle(input: ConfirmationInput) {
  return input.kind === "link" ? t("artifact.mcp_app.confirm_link_title") : t("artifact.mcp_app.confirm_download_title")
}

export function confirmationDetail(input: ConfirmationInput) {
  return input.kind === "link" ? input.href : t("artifact.mcp_app.confirm_download_detail", { count: formatNumber(input.count) })
}

export interface McpAppArtifactProps {
  payload: McpAppPayload
  sessionID: string
  artifactID: string
  directory: string
}

export function createMcpHost(
  props: McpAppArtifactProps & { authority: ApiAuthority },
  assertCurrent: () => void,
  owns: () => boolean,
  setHostError: (error?: { cause: unknown }) => void,
  askConfirmation: (input: ConfirmationInput) => Promise<boolean>,
  lifetime: AbortSignal,
) {
  const { authority } = props
  const hostRequest = async <T,>(
    method:
      | "tools/list"
      | "tools/call"
      | "resources/list"
      | "resources/templates/list"
      | "resources/read"
      | "prompts/list"
      | "ui/update-model-context",
    params: Record<string, unknown> | undefined,
    signal?: AbortSignal,
  ) => {
    assertCurrent()
    try {
      const result = await requestMcpApp<T>({
        sessionID: props.sessionID,
        artifactID: props.artifactID,
        directory: props.directory,
        request: { method, ...(params ? { params } : {}) },
        signal: signal ? AbortSignal.any([signal, lifetime]) : lifetime,
        authority,
      })
      if (owns()) setHostError()
      return result
    } catch (error) {
      if (owns()) setHostError({ cause: error })
      throw error
    }
  }

  const download = async (contents: McpUiDownloadFileRequest["params"]["contents"]) => {
    assertCurrent()
    const manifest = await resolveMcpDownloadManifest(contents, async (uri) => {
      const result = await hostRequest("resources/read", { uri })
      assertCurrent()
      return ReadResourceResultSchema.parse(result).contents
    })
    assertCurrent()
    if (!await askConfirmation({ kind: "download", count: manifest.length }))
      throw new DOMException(t("artifact.mcp_app.download_rejected"), "AbortError")
    for (const file of manifest) {
      assertCurrent()
      await downloadBlob(file.blob, file.name)
    }
  }
  return { hostRequest, download }
}

export async function closeBridge(bridge: AppBridge | undefined, initialized: boolean, artifactID: string) {
  if (!bridge) return
  try {
    if (initialized) await bridge.teardownResource({}, { timeout: MCP_APP_TEARDOWN_TIMEOUT_MS })
  } catch (error) {
    AppLog.warn("mcp-app", "View teardown request failed", { artifactID, error: String(error) })
  } finally {
    try {
      await bridge.close()
    } catch (error) {
      AppLog.debug("mcp-app", "Bridge disconnected", { artifactID, error: String(error) })
    }
  }
}
