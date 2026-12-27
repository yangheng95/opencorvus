import { directoryOwnedPath } from "./task-path"
// ── MCP Service ──
// configure, connect, disconnect, auth cleanup, and atomic project removal.
// DOM-rendering is handled by declarative Solid.js components.

import { createSignal } from "solid-js"
import type { ConfigGetResponse, McpLocalConfig, McpRemoteConfig, McpStatus } from "@opencorvus-ai/sdk"
import { externalUrl, isHttpUrl } from "../utils/external-url"
import { localeTag } from "../utils/i18n"
import { isMcpConnectionStatus } from "../utils/settings-status-labels"
import { apiJson, ApiError, type ApiAuthority } from "./api"

export type RemoteMcpTransport = "streamable-http" | "sse"
export type RemoteMcpCredentialType = "none" | "query" | "bearer" | "header"

export type AddMcpInput = {
  name: string
} & (
  | {
      type: "remote"
      transport: RemoteMcpTransport
      url?: string
      credentialType?: RemoteMcpCredentialType
      credentialName?: string
      credentialSecret?: string
    }
  | {
      type: "local"
      command?: string
      args?: string
    }
)

const remoteMcpTransports = new Set<RemoteMcpTransport>(["streamable-http", "sse"])

export function isValidRemoteMcpUrl(raw: string): boolean {
  return isHttpUrl(raw)
}

function requireRemoteMcpTransport(transport: unknown): RemoteMcpTransport {
  if (remoteMcpTransports.has(transport as RemoteMcpTransport)) return transport as RemoteMcpTransport
  throw new Error("MCP remote transport is required")
}

export type McpDefinition = McpLocalConfig | McpRemoteConfig
export type McpAddRequest = { name: string; config: McpDefinition; credentialSecret?: string }

export async function readMcpConfiguration(options: { directory: string; authority: ApiAuthority }) {
  const { mcp, primary_assistant_capabilities } = await apiJson<ConfigGetResponse>(
    directoryOwnedPath("config", options), { authority: options.authority },
  )
  return { mcp, primary_assistant_capabilities }
}

type McpRequestOptions = { authority?: ApiAuthority; directory?: string }

function mcpNamedRequest(
  path: "mcp/connect" | "mcp/disconnect" | "mcp/auth",
  method: "POST" | "DELETE",
  name: string,
  options: McpRequestOptions,
  headers?: Record<string, string>,
): Promise<unknown> {
  return apiJson(directoryOwnedPath(path, options), {
    authority: options.authority,
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ name }),
  })
}

export class McpArgumentQuoteError extends Error {
  override readonly name = "McpArgumentQuoteError"

  constructor(readonly quote: "'" | '"') {
    super("MCP arguments contain an unterminated quote")
  }
}

/** Adjacent quoted pieces form one argument, including empty strings and literal quotes. */
export function formatMcpArguments(args: readonly string[]) {
  return args.map(arg => {
    if (arg && !/[\s'"]/.test(arg)) return arg
    return arg.split('"').map(part => `"${part}"`).join(`'"'`)
  }).join(" ")
}

export function parseMcpArguments(input: string): string[] {
  const args: string[] = []
  let current = ""
  let started = false
  let quote: "'" | '"' | "" = ""

  for (const char of input) {
    if (quote) {
      if (char === quote) {
        quote = ""
      } else {
        current += char
      }
      continue
    }
    if (char === "'" || char === '"') {
      started = true
      quote = char
      continue
    }
    if (/\s/.test(char)) {
      if (started) {
        args.push(current)
        current = ""
        started = false
      }
      continue
    }
    current += char
    started = true
  }

  if (quote) throw new McpArgumentQuoteError(quote)
  if (started) args.push(current)
  return args
}

export function buildMcpAddRequest(input: AddMcpInput): McpAddRequest {
  const { name } = input
  if (!name.trim()) throw new Error("MCP name is required")

  if (input.type === "remote") {
    const url = (input.url ?? "").trim()
    if (!url) throw new Error("MCP remote URL is required")
    const transport = requireRemoteMcpTransport(input.transport)
    const credentialType = input.credentialType ?? "none"
    if (credentialType === "none") return { name, config: { type: "remote", transport, url } }
    const credentialSecret = input.credentialSecret ?? ""
    if (!credentialSecret.trim()) throw new Error("MCP credential secret is required")
    if (credentialType === "bearer") {
      return {
        name,
        config: { type: "remote", transport, url, oauth: false, credential: { type: "bearer" } },
        credentialSecret,
      }
    }
    const credentialName = (input.credentialName ?? "").trim()
    if (!credentialName) throw new Error("MCP credential name is required")
    return {
      name,
      config: {
        type: "remote",
        transport,
        url,
        oauth: false,
        credential: { type: credentialType, name: credentialName },
      },
      credentialSecret,
    }
  }

  const command = (input.command ?? "").trim()
  if (!command) throw new Error("MCP command is required")
  return {
    name,
    config: {
      type: "local",
      command: [command, ...parseMcpArguments(input.args ?? "")],
    },
  }
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

export function isMcpConfigurationProjectionError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 400 &&
    isObjectRecord(error.body) &&
    Array.isArray(error.body.error) &&
    error.body.error.some((issue: unknown) => isObjectRecord(issue) && issue.code === "mcp_configuration_projection_changed")
  )
}

export function isMcpConnectionConfigurationChanged(error: unknown, name: string): boolean {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    isObjectRecord(error.body) &&
    error.body.name === "MCPConnectionConfigurationChangedError" &&
    isObjectRecord(error.body.data) &&
    error.body.data.mcpName === name
  )
}

export function isMcpServerStatus(value: unknown): value is McpStatus {
  if (!isObjectRecord(value)) return false
  const status = value.status
  if (typeof status !== "string" || !isMcpConnectionStatus(status)) return false
  if ("scope" in value) return false
  if (status === "disabled") return !("reason" in value) || value.reason === "manual_disconnect"
  return status !== "failed" && status !== "needs_client_registration" ||
    ("error" in value && typeof value.error === "string")
}

export class InvalidMcpAddReceiptError extends Error {
  override readonly name = "InvalidMcpAddReceiptError"

  constructor(readonly serverName: string, readonly reason: "missing_target" | "invalid_status") {
    const detail = reason === "missing_target" ? "did not include" : "included an invalid status for"
    super(`The MCP add response ${detail} ${JSON.stringify(serverName)}.`)
  }
}

const [mcpCatalogRevision, setMcpCatalogRevision] = createSignal(0)

export { mcpCatalogRevision }

export function bumpMcpCatalogRevision(): void {
  setMcpCatalogRevision((revision) => revision + 1)
}

export const MCP_ADD_TIMEOUT_MS = 45_000

export async function addMcpServer(request: McpAddRequest, options: { directory: string; authority: ApiAuthority }): Promise<void> {
  const response = await apiJson<unknown>(directoryOwnedPath("mcp", options), {
    authority: options.authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
    timeoutMilliseconds: MCP_ADD_TIMEOUT_MS,
  })
  if (!isObjectRecord(response) || !Object.hasOwn(response, request.name)) {
    throw new InvalidMcpAddReceiptError(request.name, "missing_target")
  }
  if (!isMcpServerStatus(response[request.name])) {
    throw new InvalidMcpAddReceiptError(request.name, "invalid_status")
  }
  bumpMcpCatalogRevision()
}

export class InvalidMcpConnectionReceiptError extends Error {
  override readonly name = "InvalidMcpConnectionReceiptError"

  constructor(readonly action: "connect" | "disconnect", readonly serverName: string) {
    super(`MCP ${action} returned an invalid acknowledgment for ${serverName}.`)
  }
}

async function changeMcpConnection(name: string, action: "connect" | "disconnect", options: McpRequestOptions): Promise<void> {
  const result = await mcpNamedRequest(`mcp/${action}`, "POST", name, options)
  if (result !== true) throw new InvalidMcpConnectionReceiptError(action, name)
  bumpMcpCatalogRevision()
}

export type McpDiscoveredTool = {
  name: string
  description?: string
}

export async function loadMcpDiscoveredTools(
  options: McpRequestOptions,
): Promise<Record<string, McpDiscoveredTool[]>> {
  const response = await apiJson<unknown>(directoryOwnedPath("mcp/tools", options), {
    authority: options.authority,
  })
  if (!isObjectRecord(response)) return {}
  const result: Record<string, McpDiscoveredTool[]> = {}
  for (const [server, rawTools] of Object.entries(response)) {
    if (!Array.isArray(rawTools)) continue
    result[server] = rawTools
      .filter((entry): entry is Record<string, unknown> => isObjectRecord(entry) && typeof entry.name === "string")
      .map((entry) => ({
        name: entry.name as string,
        ...(typeof entry.description === "string" && entry.description.trim()
          ? { description: entry.description.trim() }
          : {}),
      }))
  }
  return result
}

/** Connects a configured MCP server by name. */
export async function connectMcp(name: string, options: McpRequestOptions = {}): Promise<"connected" | "needs_auth"> {
  try {
    await changeMcpConnection(name, "connect", options)
    return "connected"
  } catch (error) {
    if (error instanceof ApiError && error.status === 409 && isObjectRecord(error.body) &&
      error.body.name === "MCPAuthorizationRequiredError" && isObjectRecord(error.body.data) &&
      error.body.data.mcpName === name && typeof error.body.data.message === "string") {
      return "needs_auth"
    }
    throw error
  }
}

/** Disconnects an active MCP connection by name. */
export function disconnectMcp(name: string, options: McpRequestOptions = {}): Promise<void> {
  return changeMcpConnection(name, "disconnect", options)
}

export async function startMcpAuthorization(
  name: string,
  options: { directory: string; authority: ApiAuthority },
): Promise<{ kind: "connected" } | { kind: "authorize"; url: string }> {
  const response = await mcpNamedRequest("mcp/auth", "POST", name, options, { "Accept-Language": localeTag() })
  if (isObjectRecord(response) && typeof response.authorizationUrl === "string") {
    if (response.authorizationUrl === "") {
      bumpMcpCatalogRevision()
      return { kind: "connected" }
    }
    try {
      return { kind: "authorize", url: externalUrl(response.authorizationUrl).href }
    } catch {
      throw new Error("The MCP authorization response contained an unusable external address.")
    }
  }
  throw new Error("The MCP authorization response did not contain a valid address.")
}

/** Removes stored OAuth/auth credentials for an MCP server by name. */
export async function removeMcpAuth(name: string, options: McpRequestOptions = {}): Promise<void> {
  await mcpNamedRequest("mcp/auth", "DELETE", name, options)
}

export class InvalidMcpRemovalReceiptError extends Error {
  override readonly name = "InvalidMcpRemovalReceiptError"

  constructor(
    readonly reason: "invalid_config" | "invalid_mcp" | "targets_still_configured",
    readonly remainingNames: readonly string[] = [],
  ) {
    super({
      invalid_config: "The MCP removal response did not contain a project configuration object.",
      invalid_mcp: "The MCP removal response contained an invalid MCP definitions map.",
      targets_still_configured: `The MCP removal response still listed these selected names: ${JSON.stringify(remainingNames)}.`,
    }[reason])
  }
}

/**
 * Atomically removes project-owned MCP definitions after backend reference,
 * connection, and credential cleanup.
 */
export async function deleteAllMcp(options: { directory: string; authority: ApiAuthority; names: readonly string[] }): Promise<void> {
  const response = await apiJson<unknown>(directoryOwnedPath("mcp", options), {
    authority: options.authority,
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ names: options.names }),
  })
  if (!isObjectRecord(response)) throw new InvalidMcpRemovalReceiptError("invalid_config")
  const definitions = response.mcp
  if (definitions === undefined) {
    bumpMcpCatalogRevision()
    return
  }
  if (!isObjectRecord(definitions)) throw new InvalidMcpRemovalReceiptError("invalid_mcp")
  const remainingNames = options.names.filter((name) => Object.hasOwn(definitions, name))
  if (remainingNames.length) throw new InvalidMcpRemovalReceiptError("targets_still_configured", remainingNames)
  bumpMcpCatalogRevision()
}
