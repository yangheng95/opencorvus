import z from "zod/v4"
import { Log } from "../util/log"
import {
  readTaskProcessBinding,
  TASK_EXECUTION_CAPSULE_BINDING_PROTOCOL,
  assertTaskNetworkCapability,
} from "@/engine/task-execution-capsule-binding"
import type { Config } from "../config/config"
import { BusEvent } from "../bus/bus-event"
import { NamedError } from "@opencorvus-ai/util/error"
import type { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { type McpAppToolBinding, type McpToolAuthorityBinding } from "./app-binding"
import { type Tool as MCPToolDef } from "@modelcontextprotocol/sdk/types.js"
import { type RequestOptions } from "@modelcontextprotocol/sdk/shared/protocol.js"

export const log = Log.create({ service: "mcp" })

const DEFAULT_TIMEOUT = 30_000

export type ProcessAuthority =
  | Readonly<{ kind: "host"; cwd: string }>
  | Readonly<{ kind: "task"; taskID: string; cwd: string; runtimeIdentity: string }>

export function hostProcessAuthority(cwd: string): ProcessAuthority {
  return Object.freeze({ kind: "host", cwd })
}

export function taskProcessAuthority(taskID: string, cwd: string): ProcessAuthority {
  const binding = readTaskProcessBinding(taskID)
  return Object.freeze({
    kind: "task",
    taskID,
    cwd,
    runtimeIdentity:
      binding.protocol === TASK_EXECUTION_CAPSULE_BINDING_PROTOCOL
        ? binding.runtime_identity_sha256
        : `native:${binding.project_id}:${binding.workspace_root}`,
  })
}

export function assertMcpCapability(label: string, type: Config.Mcp["type"], authority: ProcessAuthority) {
  if (authority.kind === "task" && type === "remote") {
    assertTaskNetworkCapability({ taskID: authority.taskID, capability: label })
  }
}

export const Resource = z
  .object({
    name: z.string(),
    uri: z.string(),
    description: z.string().optional(),
    mimeType: z.string().optional(),
    client: z.string(),
  })
  .meta({ ref: "McpResource" })

export type Resource = z.infer<typeof Resource>

export const ToolsChanged = BusEvent.define(
  "mcp.tools.changed",
  z.object({
    server: z.string(),
  }),
)

export const ResourcesChanged = BusEvent.define(
  "mcp.resources.changed",
  z.object({
    server: z.string(),
  }),
)

export const PromptsChanged = BusEvent.define(
  "mcp.prompts.changed",
  z.object({
    server: z.string(),
  }),
)

export const BrowserOpenFailed = BusEvent.define(
  "mcp.browser.open.failed",
  z.object({
    mcpName: z.string(),
    url: z.string(),
  }),
)

export const AuthRequired = BusEvent.define(
  "mcp.auth.required",
  z.object({
    name: z.string(),
    message: z.string(),
    reason: z.enum(["needs_auth", "needs_client_registration"]),
  }),
  { tier: 2, badge: true },
)

export const Failed = NamedError.create(
  "MCPFailed",
  z.object({
    name: z.string(),
  }),
)

export const OAuthStateError = NamedError.create(
  "MCPOAuthStateError",
  z.object({
    mcpName: z.string(),
    message: z.string(),
  }),
)

export const AuthorizationRequiredError = NamedError.create(
  "MCPAuthorizationRequiredError",
  z.object({ mcpName: z.string(), message: z.string() }),
)

export const ConfigInvalidError = NamedError.create(
  "McpConfigInvalidError",
  z.object({ mcpName: z.string(), message: z.string() }),
)

export const ConnectionConfigurationChangedError = NamedError.create(
  "MCPConnectionConfigurationChangedError",
  z.object({ mcpName: z.string(), message: z.string() }),
)

export const McpFailureCategory = z
  .enum(["auth", "client", "server", "timeout", "transport"])
  .meta({ ref: "MCPFailureCategory" })

export type McpFailureCategory = z.infer<typeof McpFailureCategory>

export const ConnectionFailedError = NamedError.create(
  "MCPConnectionFailedError",
  z.object({
    mcpName: z.string(),
    message: z.string(),
    status: z.enum(["failed", "disabled", "disconnected", "connecting", "needs_client_registration", "unknown"]),
    diagnosticID: z.string().optional(),
    httpStatus: z.number().int().min(100).max(599).optional(),
    failureCategory: McpFailureCategory.optional(),
  }),
)

export type MCPClient = Client

export type AppToolBinding = McpAppToolBinding

export type ToolAuthorityBinding = McpToolAuthorityBinding

export const Status = z
  .discriminatedUnion("status", [
    z
      .object({
        status: z.literal("connected"),
      })
      .meta({
        ref: "MCPStatusConnected",
      }),
    z
      .object({
        status: z.literal("disabled"),
        reason: z.literal("manual_disconnect").optional(),
      })
      .meta({
        ref: "MCPStatusDisabled",
      }),
    z
      .object({
        status: z.literal("disconnected"),
      })
      .meta({
        ref: "MCPStatusDisconnected",
      }),
    z
      .object({
        status: z.literal("connecting"),
      })
      .meta({
        ref: "MCPStatusConnecting",
      }),
    z
      .object({
        status: z.literal("failed"),
        error: z.string(),
        httpStatus: z.number().int().min(100).max(599).optional(),
        failureCategory: McpFailureCategory.optional(),
      })
      .meta({
        ref: "MCPStatusFailed",
      }),
    z
      .object({
        status: z.literal("needs_auth"),
      })
      .meta({
        ref: "MCPStatusNeedsAuth",
      }),
    z
      .object({
        status: z.literal("needs_client_registration"),
        error: z.string(),
      })
      .meta({
        ref: "MCPStatusNeedsClientRegistration",
      }),
  ])
  .meta({
    ref: "MCPStatus",
  })

export type Status = z.infer<typeof Status>

type CredentialAuthority = { kind: "project"; serverID: string } | { kind: "independent" }

export interface ScopedConnectionInput {
  credentialAuthority?: CredentialAuthority
  signal?: AbortSignal
  key: string
  mcp: Config.Mcp
  cwd: string
  globalTimeout?: number
  connectionOwner?: ScopedConnectionOwner
  connectionIdentity?: string
  processAuthority: ProcessAuthority
}

export interface ScopedToolInput extends ScopedConnectionInput {
  toolName: string
}

export const ScopedCapabilityInventory = z
  .object({
    tools: z.array(z.string()),
    prompts: z.array(z.string()),
    resources: z.array(z.string()),
    resourceTemplates: z.array(z.string()).optional(),
  })
  .strict()

export type ScopedCapabilityInventory = z.infer<typeof ScopedCapabilityInventory>

export interface ScopedCapabilitySnapshot {
  readonly tool_definitions: readonly MCPToolDef[]
  readonly prompt_definitions: readonly PromptInfo[]
  readonly resource_definitions: readonly ResourceInfo[]
  readonly resource_template_definitions?: readonly ResourceTemplateInfo[]
  readonly inventory_revision: string
}

export interface ScopedCatalogEntry {
  readonly server_id: string
  readonly connection_identity: string
  readonly config_digest: string
  readonly inventory: ScopedCapabilitySnapshot
  readonly inventory_revision: string
  readonly status: Status
}

export interface ScopedCatalogSnapshot {
  readonly owner_id: string
  readonly owner_revision: string
  readonly entries: readonly ScopedCatalogEntry[]
}

export class ScopedConnectionOwnerClosedError extends Error {
  override readonly name = "ScopedConnectionOwnerClosedError"

  constructor(public readonly owner_id: string) {
    super(`Scoped MCP connection owner ${owner_id} is closed`)
  }
}

export class McpRuntimeNameCollisionError extends Error {
  override readonly name = "McpRuntimeNameCollisionError"

  constructor(
    public readonly owner_ref: string,
    public readonly runtime_name: string,
    public readonly capability_refs: readonly string[],
  ) {
    super(
      `MCP owner ${owner_ref} maps distinct capabilities ${capability_refs.join(", ")} to runtime name ${runtime_name}`,
    )
  }
}

export class CatalogBindingStaleError extends Error {
  override readonly name = "McpCatalogBindingStaleError"

  constructor(public readonly mismatches: readonly string[]) {
    super(`MCP Catalog binding is stale: ${mismatches.join(", ")}.`)
  }

  toObject() {
    return {
      name: this.name,
      data: {
        mismatches: [...this.mismatches],
        message: this.message,
      },
    }
  }
}

export class HostSessionMcpCatalogPreparationError extends Error {
  override readonly name = "HostSessionMcpCatalogPreparationError"

  constructor(
    public readonly serverID: string,
    public readonly code: "inventory_inspection_failed",
    options?: ErrorOptions,
  ) {
    super(`Host Session MCP Catalog could not inspect ${serverID}.`, options)
  }
}

export interface ScopedConnectionOwner {
  readonly id: string
  catalogSnapshot(): ScopedCatalogSnapshot
  close(): Promise<void>
}

export interface ScopedConnectionOwnerLifecycle {
  onClose(): Promise<void>
}

export type OwnedScopedConnectionEntry = {
  identity: string
  key: string
  connecting: Promise<McpConnection>
  connection?: McpConnection
  active: number
  idleWaiters: Set<() => void>
}

export type OwnedScopedCatalogEntry = Omit<ScopedCatalogEntry, "inventory_revision" | "inventory"> & {
  connection_key: string
}

export type ScopedConnectionOwnerState = {
  id: string
  entries: Map<string, OwnedScopedConnectionEntry>
  catalogEntries: Map<string, OwnedScopedCatalogEntry>
  cleanupPending: Set<McpConnection>
  projectState?: McpState
  close?: () => Promise<void>
}

export type ScopedUseOptions = Pick<CreateOptions, "skipToolListVerification"> & {
  reconnectOnTransportFailure?: boolean
  retireInvalidInventory?: boolean
  signal?: AbortSignal
}

export type InternalScopedConnectionOwner = ScopedConnectionOwner & {
  use<T>(
    input: ScopedConnectionInput,
    options: ScopedUseOptions,
    run: (client: MCPClient, timeout: number, connection: McpConnection) => Promise<T>,
  ): Promise<T>
}

export type PromptInfo = Awaited<ReturnType<MCPClient["listPrompts"]>>["prompts"][number]

export type ResourceInfo = Awaited<ReturnType<MCPClient["listResources"]>>["resources"][number]

export type ResourceTemplateInfo = Awaited<ReturnType<MCPClient["listResourceTemplates"]>>["resourceTemplates"][number]

export type McpEntry = NonNullable<Config.Info["mcp"]>[string]

export type RemoteMcpConfig = Extract<Config.Mcp, { type: "remote" }>

export function effectiveTimeout(mcp?: Config.Mcp, globalTimeout?: number): number {
  return mcp?.timeout ?? globalTimeout ?? DEFAULT_TIMEOUT
}

/** One budget for the complete remote task, including progress resets and result delivery. */
export function mcpTaskDeadline(timeout: number) {
  return Date.now() + Math.min(timeout, 2_147_483_647)
}

export function mcpRequestOptions(timeout: number, signal?: AbortSignal): RequestOptions {
  return {
    signal,

    resetTimeoutOnProgress: true,
    timeout,
  }
}

export type McpState = {
  projectID: string
  status: Record<string, Status>
  statusIdentity: Record<string, string | undefined>
  clients: Record<string, MCPClient>
  connections: Record<string, McpConnection>
  connecting: Record<string, Promise<void> | undefined>
  connectingIdentity: Record<string, string | undefined>
  durableIdentity: Record<string, string | undefined>
  durableGeneration: Record<string, number | undefined>
  connectionAttempts: Set<Promise<void>>
  cleanupPending: Set<string>
  connectionCleanupPending: Map<string, Set<McpConnection>>
  scopedOwners: Set<ScopedConnectionOwnerState>
  reconcilePending: Set<string>
  runtimeConnectionOverrides: Record<string, { ownerIdentity: string; ownerGeneration: number; config: Config.Mcp }>
  runtimeControlTails: Map<string, Promise<void>>
}

export type ClosableTransport = { close: () => Promise<void> | void }

export type McpConnection = {
  readonly key: string
  readonly serverID: string
  type: Config.Mcp["type"]
  client: MCPClient
  capabilitySnapshot: ScopedCapabilitySnapshot
  toolInventoryVerified?: boolean
  listChangeGeneration: number
  catalogOwnerRef?: string
  validatePublication?: (snapshot: ScopedCapabilitySnapshot) => void
  transport?: ClosableTransport
  command?: string[]
  cwd?: string
  createdAt: number
  lastUsedAt: number
  configIdentity: string
  ownerGeneration?: number
}

export interface CreateOptions {
  serverID: string
  signal?: AbortSignal
  processAuthority: ProcessAuthority
  cwd?: string
  credentialAuthority: CredentialAuthority
  credentialOwnerIdentity?: string
  globalTimeout?: number
  skipToolListVerification?: boolean
  onCleanupPending?: (connection: McpConnection) => void
  catalogOwnerRef?: string
}

export interface CatalogSnapshot {
  readonly owner_revision: string
  readonly config_digest: string
  readonly provenance: "config_only" | "runtime_observed"
  readonly statuses: Readonly<Record<string, Status>>
  readonly tool_ids: readonly string[]
  readonly tool_bindings: Readonly<Record<string, CatalogToolBinding>>
  readonly inventory_revision_vector: Readonly<Record<string, string>>
}

export interface CatalogToolBinding {
  readonly runtime_name: string
  readonly server_id: string
  readonly tool_name: string
  readonly config_digest: string
  readonly tool_digest: string
}

export interface CatalogMetadataBinding {
  readonly runtime_name: string
  readonly server_id: string
  readonly capability_name: string
  readonly uri?: string
  readonly uriTemplate?: string
  readonly description?: string
}
