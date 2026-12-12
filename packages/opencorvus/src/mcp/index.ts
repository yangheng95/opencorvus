import { dynamicTool, type Tool, jsonSchema, type JSONSchema7 } from "ai"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js"
import { getDefaultEnvironment, type StdioServerParameters } from "@modelcontextprotocol/sdk/client/stdio.js"
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js"
import {
  type CallToolResult,
  CallToolResultSchema,
  ErrorCode,
  type JSONRPCMessage,
  type Tool as MCPToolDef,
  McpError,
  PromptListChangedNotificationSchema,
  ResourceListChangedNotificationSchema,
  ToolListChangedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js"
import { PermissionAuthority } from "@/permission/authority"
import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js"
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js"
import { AsyncLocalStorage } from "node:async_hooks"
import { PassThrough, type Stream } from "node:stream"
import { Config } from "../config/config"
import { Log } from "../util/log"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod/v4"
import { Database, NotFoundError } from "../storage/db"
import { Instance } from "../project/instance"
import {
  runWithIndependentProjectIdentity,
  runWithInitializedIndependentProject,
} from "../project/independent-project-owner"
import { Project } from "../project/project"
import { createInstanceState } from "../project/instance-state"
import { Installation } from "../installation"
import { McpOAuthProvider, McpOAuthTokenCommitUncertainError } from "./oauth-provider"
import { McpOAuthCallback, type CallbackResolution, type OAuthPageLocale } from "./oauth-callback"
import { oauthAuthorizationLogFields, oauthConnectionFailureLogFields } from "./oauth-log"
import { McpAuth } from "./auth"
import { BrowserMCPBuiltin } from "./browser/builtin"
import { ComputerMCPBuiltin } from "./computer/builtin"
import { BusEvent } from "../bus/bus-event"
import { Bus } from "@/bus"
import { GlobalBus } from "@/bus/global"
import { Global } from "@/global"
import open from "open"
import { entries, values as objectValues } from "@/util/object"
import { ServeRuntimeMemoryMetrics } from "@/runtime/memory-metrics"
import type { RequestOptions } from "@modelcontextprotocol/sdk/shared/protocol.js"
import { browserMcpBridgeEnvironment } from "./browser/proxy-env"
import { Env } from "@/runtime/env"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { createHash } from "node:crypto"
import { isToolVisibilityAppOnly } from "@modelcontextprotocol/ext-apps/app-bridge"
import { createLocalMcpProcessDiagnostics, type LocalMcpProcessDiagnostics } from "./local-process-diagnostics"
import {
  assertTaskNetworkCapability,
  readTaskProcessBinding,
  resolveTaskProcessExecution,
  TASK_EXECUTION_CAPSULE_BINDING_PROTOCOL,
} from "@/engine/task-execution-capsule-binding"
import { compareCanonicalStrings } from "@/util/canonical-digest"

export namespace MCP {
  const log = Log.create({ service: "mcp" })
  const DEFAULT_TIMEOUT = 30_000
  const STDIO_GRACEFUL_CLOSE_TIMEOUT_MS = 5_000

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

  function assertMcpCapability(label: string, type: Config.Mcp["type"], authority: ProcessAuthority) {
    if (authority.kind === "task" && type === "remote") {
      assertTaskNetworkCapability({ taskID: authority.taskID, capability: label })
    }
  }

  ServeRuntimeMemoryMetrics.register({
    id: "host-mcp",
    snapshot: () => connectionStats(),
  })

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

  export const ExecutionConnectionRequiredError = NamedError.create(
    "MCPExecutionConnectionRequiredError",
    z.object({ mcpName: z.string(), message: z.string() }),
  )

  export const AuthorizationRequiredError = NamedError.create(
    "MCPAuthorizationRequiredError",
    z.object({ mcpName: z.string(), message: z.string() }),
  )

  export const ConnectionConfigurationChangedError = NamedError.create(
    "MCPConnectionConfigurationChangedError",
    z.object({ mcpName: z.string(), message: z.string() }),
  )

  type MCPClient = Client
  export type AppToolBinding = {
    serverID: string
    configDigest: string
    tool: MCPToolDef
    resourceURI: string
    withClient?: <T>(run: (client: MCPClient, timeout: number) => Promise<T>) => Promise<T>
  }
  export type ToolAuthorityBinding = {
    serverID: string
    configDigest: string
    toolDigest: string
    readOnlyHint?: boolean
  }
  const appToolBindings = new WeakMap<object, AppToolBinding>()
  const toolAuthorityBindings = new WeakMap<object, ToolAuthorityBinding>()
  const exactToolAssertions = new WeakMap<object, () => Promise<void>>()
  const appToolResults = new WeakMap<object, CallToolResult>()

  function stableToolUiResourceUri(tool: MCPToolDef): string | undefined {
    const ui = (tool._meta as { ui?: unknown } | undefined)?.ui
    if (ui === undefined) return undefined
    if (!ui || typeof ui !== "object" || Array.isArray(ui)) {
      throw new Error(`MCP tool ${tool.name} _meta.ui must be an object`)
    }
    const resourceURI = (ui as { resourceUri?: unknown }).resourceUri
    if (resourceURI === undefined) return undefined
    if (typeof resourceURI !== "string" || !resourceURI.startsWith("ui://")) {
      throw new Error(`MCP tool ${tool.name} _meta.ui.resourceUri must use ui://`)
    }
    return resourceURI
  }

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
          scope: z.literal("execution").optional(),
        })
        .meta({
          ref: "MCPStatusDisabled",
        }),
      z
        .object({
          status: z.literal("disconnected"),
          scope: z.literal("execution").optional(),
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

  // Register notification handlers for MCP client
  function registerNotificationHandlers(
    client: MCPClient,
    serverName: string,
    directory: string,
    connection: McpConnection,
    timeout: number,
  ) {
    const publish = (event: typeof ToolsChanged | typeof ResourcesChanged | typeof PromptsChanged) => {
      GlobalBus.emit("event", {
        directory,
        payload: {
          type: event.type,
          properties: { server: serverName },
        },
      })
    }
    const invalidateCatalog = async () => {
      const { CapabilityCatalogCache } = await import("@/capability/catalog")
      await CapabilityCatalogCache.invalidate(connection.catalogOwnerRef ?? "mcp-config")
    }
    client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
      log.info("tools list changed notification received", { server: serverName })
      connection.listChangeGeneration++
      await refreshConnectionCapabilityInventory(connection, timeout, "tool")
      await invalidateCatalog()
      publish(ToolsChanged)
    })
    client.setNotificationHandler(ResourceListChangedNotificationSchema, async () => {
      log.info("resources list changed notification received", { server: serverName })
      connection.listChangeGeneration++
      await refreshConnectionCapabilityInventory(connection, timeout, "resource")
      await invalidateCatalog()
      publish(ResourcesChanged)
    })
    client.setNotificationHandler(PromptListChangedNotificationSchema, async () => {
      log.info("prompts list changed notification received", { server: serverName })
      connection.listChangeGeneration++
      await refreshConnectionCapabilityInventory(connection, timeout, "prompt")
      await invalidateCatalog()
      publish(PromptsChanged)
    })
  }

  // Convert MCP tool definition to AI SDK Tool type
  function inputSchemaForMcpTool(mcpTool: MCPToolDef): JSONSchema7 {
    const inputSchema = mcpTool.inputSchema

    return {
      ...(inputSchema as JSONSchema7),
      type: "object",
      properties: (inputSchema.properties ?? {}) as JSONSchema7["properties"],
      additionalProperties: false,
    }
  }

  async function convertMcpTool(
    mcpTool: MCPToolDef,
    client: MCPClient,
    timeout: number,
    source: {
      serverID: string
      configDigest: string
      type: Config.Mcp["type"]
      processAuthority: ProcessAuthority
    },
  ): Promise<Tool> {
    const schema = inputSchemaForMcpTool(mcpTool)

    const tool = dynamicTool({
      description: mcpTool.description ?? "",
      inputSchema: jsonSchema(schema),
      execute: async (args: unknown, options) => {
        assertMcpCapability(`MCP ${source.serverID}/${mcpTool.name}`, source.type, source.processAuthority)
        return callToolWithTaskRecovery({
          client,
          tool: mcpTool,
          args: (args || {}) as Record<string, unknown>,
          timeout,
          signal: options.abortSignal,
        })
      },
    })
    toolAuthorityBindings.set(tool, {
      serverID: source.serverID,
      configDigest: source.configDigest,
      toolDigest: toolDefinitionDigest(mcpTool),
      readOnlyHint: mcpTool.annotations?.readOnlyHint === true,
    })
    const resourceURI = stableToolUiResourceUri(mcpTool)
    if (resourceURI) {
      appToolBindings.set(tool, {
        ...source,
        tool: mcpTool,
        resourceURI,
      })
    }
    return tool
  }

  export function appToolBinding(tool: object): AppToolBinding | undefined {
    return appToolBindings.get(tool)
  }

  export function toolAuthorityBinding(tool: object): ToolAuthorityBinding | undefined {
    return toolAuthorityBindings.get(tool)
  }

  export function exactToolAssertion(tool: object): (() => Promise<void>) | undefined {
    return exactToolAssertions.get(tool)
  }

  export function bindExactToolAssertion(tool: object, assertCurrent: () => Promise<void>): void {
    exactToolAssertions.set(tool, assertCurrent)
  }

  export function toolDefinitionDigest(tool: MCPToolDef): string {
    return createHash("sha256")
      .update(JSON.stringify(canonicalConfigValue(tool)))
      .digest("hex")
  }

  function capabilityInventoryRevision(input: {
    toolDefinitions: readonly MCPToolDef[]
    promptDefinitions: readonly PromptInfo[]
    resourceDefinitions: readonly ResourceInfo[]
  }): string {
    return createHash("sha256")
      .update("mcp-capability-inventory-v1\0")
      .update(
        JSON.stringify(
          canonicalConfigValue({
            tools: [...input.toolDefinitions]
              .sort((left, right) => compareCanonicalStrings(left.name, right.name))
              .map((tool) => ({ name: tool.name, definition_digest: toolDefinitionDigest(tool) })),
            prompts: [...input.promptDefinitions].sort((left, right) => compareCanonicalStrings(left.name, right.name)),
            resources: [...input.resourceDefinitions].sort((left, right) =>
              compareCanonicalStrings(left.name, right.name),
            ),
          }),
        ),
      )
      .digest("hex")
  }

  function emptyCapabilityInventoryRevision(): string {
    return capabilityInventoryRevision({
      toolDefinitions: [],
      promptDefinitions: [],
      resourceDefinitions: [],
    })
  }

  export function copyAppToolBinding(source: object, target: object): void {
    const binding = appToolBindings.get(source)
    if (binding) appToolBindings.set(target, binding)
    const authority = toolAuthorityBindings.get(source)
    if (authority) toolAuthorityBindings.set(target, authority)
    const assertCurrent = exactToolAssertions.get(source)
    if (assertCurrent) exactToolAssertions.set(target, assertCurrent)
  }

  export function bindAppToolResult<T extends object>(output: T, result: CallToolResult): T {
    appToolResults.set(output, result)
    return output
  }

  export function appToolResult(output: object): CallToolResult | undefined {
    return appToolResults.get(output)
  }

  export async function withBoundAppClient<T>(
    binding: AppToolBinding,
    run: (client: MCPClient, timeout: number) => Promise<T>,
  ): Promise<T> {
    return binding.withClient ? binding.withClient(run) : withAppClient(binding, run)
  }

  export interface ScopedConnectionInput {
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
    })
    .strict()
  export type ScopedCapabilityInventory = z.infer<typeof ScopedCapabilityInventory>

  export interface ScopedCapabilitySnapshot {
    readonly tool_definitions: readonly MCPToolDef[]
    readonly prompt_definitions: readonly PromptInfo[]
    readonly resource_definitions: readonly ResourceInfo[]
    readonly inventory_revision: string
  }

  export interface ScopedCatalogEntry {
    readonly server_id: string
    readonly connection_identity: string
    readonly config_digest: string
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
  }

  function projectMcpRuntimeNames<T>(input: {
    ownerRef: string
    separator: "_" | ":"
    capabilities: readonly { serverID: string; capabilityName: string; value: T }[]
  }): readonly { runtimeName: string; value: T }[] {
    const sanitize = (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, "_")
    const projected = new Map<string, { rawRef: string; value: T }>()
    for (const capability of input.capabilities) {
      const runtimeName = `${sanitize(capability.serverID)}${input.separator}${sanitize(capability.capabilityName)}`
      const rawRef = JSON.stringify([capability.serverID, capability.capabilityName])
      const existing = projected.get(runtimeName)
      if (existing && existing.rawRef !== rawRef) {
        throw new McpRuntimeNameCollisionError(
          input.ownerRef,
          runtimeName,
          Object.freeze([existing.rawRef, rawRef].sort(compareCanonicalStrings)),
        )
      }
      projected.set(runtimeName, { rawRef, value: capability.value })
    }
    return Object.freeze(
      [...projected.entries()]
        .sort(([left], [right]) => compareCanonicalStrings(left, right))
        .map(([runtimeName, entry]) => Object.freeze({ runtimeName, value: entry.value })),
    )
  }

  export interface ScopedConnectionOwner {
    readonly id: string
    catalogSnapshot(): ScopedCatalogSnapshot
    close(): Promise<void>
  }

  export interface ScopedConnectionOwnerLifecycle {
    onClose(): Promise<void>
  }

  type OwnedScopedConnectionEntry = {
    identity: string
    key: string
    connecting: Promise<McpConnection>
    connection?: McpConnection
    active: number
    idleWaiters: Set<() => void>
  }

  type OwnedScopedCatalogEntry = ScopedCatalogEntry & {
    connection_key: string
  }

  type ScopedConnectionOwnerState = {
    id: string
    entries: Map<string, OwnedScopedConnectionEntry>
    catalogEntries: Map<string, OwnedScopedCatalogEntry>
    cleanupPending: Set<McpConnection>
    projectState?: McpState
    close?: () => Promise<void>
  }

  function scopedConnectionOwnerKey(input: ScopedConnectionInput, identity: string): string {
    return createHash("sha256")
      .update(
        JSON.stringify(
          canonicalConfigValue({
            identity,
            cwd: input.cwd,
            processAuthority: input.processAuthority,
            mcp: input.mcp,
            globalTimeout: input.globalTimeout ?? null,
          }),
        ),
      )
      .digest("hex")
  }

  type ScopedUseOptions = Pick<CreateOptions, "skipToolListVerification"> & {
    reconnectOnTransportFailure?: boolean
    signal?: AbortSignal
  }

  type InternalScopedConnectionOwner = ScopedConnectionOwner & {
    use<T>(
      input: ScopedConnectionInput,
      options: ScopedUseOptions,
      run: (client: MCPClient, timeout: number, connection: McpConnection) => Promise<T>,
    ): Promise<T>
  }

  function hasObservedTransportError(error: unknown, observed?: WeakSet<object>): boolean {
    if (!observed) return false
    let current: unknown = error
    const visited = new Set<unknown>()
    while (current && typeof current === "object" && !visited.has(current)) {
      if (observed.has(current)) return true
      visited.add(current)
      current = "cause" in current ? (current as { cause?: unknown }).cause : undefined
    }
    return false
  }

  function isScopedTransportFailure(error: unknown, observed?: WeakSet<object>, signal?: AbortSignal): boolean {
    if (signal?.aborted) return false
    if (hasObservedTransportError(error, observed)) return true
    if (error instanceof StreamableHTTPError || error instanceof UnauthorizedError) return true
    if (
      error instanceof McpError &&
      (error.code === ErrorCode.ConnectionClosed || error.code === ErrorCode.RequestTimeout)
    ) {
      return true
    }
    return false
  }

  export function createScopedConnectionOwner(
    id: string,
    lifecycle?: ScopedConnectionOwnerLifecycle,
  ): ScopedConnectionOwner {
    const normalizedID = id.trim()
    if (!normalizedID) throw new Error("Scoped MCP connection owner requires a non-empty id")
    const entries = new Map<string, OwnedScopedConnectionEntry>()
    const catalogEntries = new Map<string, OwnedScopedCatalogEntry>()
    const cleanupPending = new Set<McpConnection>()
    const connectionTransportErrors = new WeakMap<McpConnection, WeakSet<object>>()
    const ownerState: ScopedConnectionOwnerState = { id: normalizedID, entries, catalogEntries, cleanupPending }
    let closed = false
    let closePromise: Promise<void> | undefined
    let connectionSettlementComplete = false
    let lifecycleSettlementComplete = lifecycle === undefined

    const registerOwnerState = async () => {
      if (ownerState.projectState) return ownerState.projectState
      const projectState = await state()
      projectState.scopedOwners.add(ownerState)
      ownerState.projectState = projectState
      return projectState
    }

    const waitForIdle = async (entry: OwnedScopedConnectionEntry) => {
      if (entry.active === 0) return
      await new Promise<void>((resolve) => entry.idleWaiters.add(resolve))
    }

    const publishCatalogStatus = (connectionKey: string, status: Status) => {
      for (const [catalogKey, entry] of catalogEntries) {
        if (entry.connection_key !== connectionKey) continue
        catalogEntries.set(
          catalogKey,
          Object.freeze({
            ...entry,
            status: Object.freeze({ ...status }),
          }),
        )
      }
    }

    const retireConnectionEntry = (
      ownerKey: string,
      entry: OwnedScopedConnectionEntry,
      connection: McpConnection,
      status: Status,
      reason: string,
    ) => {
      if (entries.get(ownerKey) !== entry) return false
      entries.delete(ownerKey)
      publishCatalogStatus(ownerKey, status)
      const projectState = ownerState.projectState
      if (!projectState) {
        cleanupPending.add(connection)
        return true
      }
      queueConnectionCleanup(projectState, connection.key, connection)
      void settleConnectionCleanup(projectState, connection.key, connection).catch((cleanupError) => {
        log.warn(`Scoped MCP ${reason} cleanup failed`, {
          ownerID: normalizedID,
          key: connection.key,
          type: connection.type,
          error: errorMessage(cleanupError),
        })
      })
      return true
    }

    const owner: InternalScopedConnectionOwner = {
      id: normalizedID,
      catalogSnapshot() {
        if (closed) throw new ScopedConnectionOwnerClosedError(normalizedID)
        const catalog = [...catalogEntries.values()]
          .sort((left, right) =>
            compareCanonicalStrings(
              JSON.stringify([left.server_id, left.connection_identity, left.config_digest]),
              JSON.stringify([right.server_id, right.connection_identity, right.config_digest]),
            ),
          )
          .map(({ connection_key, ...entry }) => {
            const inventoryRevision = entries.get(connection_key)?.connection?.capabilitySnapshot.inventory_revision
            return Object.freeze({
              ...entry,
              inventory_revision: inventoryRevision ?? entry.inventory_revision,
              status: Object.freeze({ ...entry.status }),
            })
          })
        const ownerRevision = createHash("sha256")
          .update("scoped-mcp-catalog-v1\0")
          .update(JSON.stringify(canonicalConfigValue({ owner_id: normalizedID, entries: catalog })))
          .digest("hex")
        return Object.freeze({
          owner_id: normalizedID,
          owner_revision: ownerRevision,
          entries: Object.freeze(catalog),
        })
      },
      async use(input, options, run) {
        const execute = async (allowReconnect: boolean): Promise<Awaited<ReturnType<typeof run>>> => {
          if (closed) throw new Error(`Scoped MCP connection owner ${normalizedID} is closed`)
          const identity = input.connectionIdentity?.trim()
          if (!identity) {
            throw new Error(`Scoped MCP connection owner ${normalizedID} requires connectionIdentity`)
          }
          await registerOwnerState()
          const ownerKey = scopedConnectionOwnerKey(input, identity)
          let entry = entries.get(ownerKey)
          const reused = entry?.connection !== undefined
          const catalogKey = createHash("sha256")
            .update("scoped-mcp-catalog-entry-v1\0")
            .update(JSON.stringify([ownerKey, input.key]))
            .digest("hex")
          const currentStatus: Status = entry?.connection
            ? { status: "connected" }
            : entry
              ? ([...catalogEntries.values()].find((candidate) => candidate.connection_key === ownerKey)?.status ?? {
                  status: "connecting",
                })
              : { status: "connecting" }
          catalogEntries.set(
            catalogKey,
            Object.freeze({
              connection_key: ownerKey,
              server_id: input.key,
              connection_identity: identity,
              config_digest: mcpConfigDigest(input.key, input.mcp),
              inventory_revision:
                entry?.connection?.capabilitySnapshot.inventory_revision ?? emptyCapabilityInventoryRevision(),
              status: Object.freeze({ ...currentStatus }),
            }),
          )
          if (!entry) {
            let candidate!: OwnedScopedConnectionEntry
            const connecting = createSafely(identity, input.mcp, {
              processAuthority: input.processAuthority,
              cwd: input.cwd,
              authKey: false,
              globalTimeout: input.globalTimeout,
              onCleanupPending: (connection) => cleanupPending.add(connection),
              catalogOwnerRef: `scoped-mcp:${normalizedID}`,
              skipToolListVerification: options.skipToolListVerification,
            })
              .then((result) => {
                publishCatalogStatus(ownerKey, result.status)
                if (!result.mcpConnection) {
                  const status = result.status
                  const detail = "error" in status ? `: ${status.error}` : `: ${status.status}`
                  throw new Error(`Scoped MCP server ${input.key} did not connect${detail}`)
                }
                const connection = result.mcpConnection
                const observedTransportErrors = new WeakSet<object>()
                connectionTransportErrors.set(connection, observedTransportErrors)
                const previousOnError = connection.client.onerror
                connection.client.onerror = (transportError) => {
                  if (transportError && typeof transportError === "object") {
                    observedTransportErrors.add(transportError)
                  }
                  previousOnError?.(transportError)
                }
                connection.client.onclose = () => {
                  if (intentionalConnectionClosures.has(connection)) return
                  if (!retireConnectionEntry(ownerKey, candidate, connection, { status: "disconnected" }, "unexpected-close")) {
                    return
                  }
                  log.warn("Scoped MCP transport closed unexpectedly", {
                    ownerID: normalizedID,
                    key: connection.key,
                    type: connection.type,
                  })
                }
                return connection
              })
              .catch((error) => {
                if (entries.get(ownerKey) === candidate) entries.delete(ownerKey)
                if (
                  [...catalogEntries.values()].some(
                    (candidate) => candidate.connection_key === ownerKey && candidate.status.status === "connecting",
                  )
                ) {
                  publishCatalogStatus(ownerKey, {
                    status: "failed",
                    error: error instanceof Error ? error.message : String(error),
                  })
                }
                throw error
              })
            candidate = {
              identity,
              key: identity,
              connecting,
              active: 0,
              idleWaiters: new Set(),
            }
            entry = candidate
            entries.set(ownerKey, candidate)
          }
          let shouldReconnect = false
          entry.active++
          let activeConnection: McpConnection | undefined
          try {
            const connection = entry.connection ?? (await entry.connecting)
            activeConnection = connection
            entry.connection = connection
            connection.lastUsedAt = Date.now()
            return await run(connection.client, effectiveTimeout(input.mcp, input.globalTimeout), connection)
          } catch (error) {
            if (
              activeConnection &&
              isScopedTransportFailure(error, connectionTransportErrors.get(activeConnection), options.signal)
            ) {
              const message = credentialSafeErrorMessage(error)
              const canReconnect =
                allowReconnect &&
                reused &&
                !(error instanceof McpError && error.code === ErrorCode.RequestTimeout)
              retireConnectionEntry(
                ownerKey,
                entry,
                activeConnection,
                canReconnect ? { status: "disconnected" } : { status: "failed", error: message },
                "transport-failure",
              )
              if (canReconnect) {
                log.warn("Scoped MCP transport failed on retained connection; reconnecting once", {
                  ownerID: normalizedID,
                  key: input.key,
                  type: activeConnection.type,
                  error: message,
                })
                shouldReconnect = true
              } else {
                throw error
              }
            } else {
              throw error
            }
          } finally {
            entry.active--
            if (entry.connection) entry.connection.lastUsedAt = Date.now()
            if (entry.active === 0) {
              for (const resolve of entry.idleWaiters) resolve()
              entry.idleWaiters.clear()
            }
          }
          if (shouldReconnect) return execute(false)
          throw new Error(`Scoped MCP server ${input.key} exited without result`)
        }
        return execute(Boolean(options.reconnectOnTransportFailure))
      },
      async close() {
        closePromise ??= (async () => {
          closed = true
          const connectionErrors: unknown[] = []
          if (!connectionSettlementComplete) {
            const owned = [...entries.values()]
            await Promise.all(owned.map(waitForIdle))
            const connections = await Promise.allSettled(
              owned.map(async (entry) => entry.connection ?? (await entry.connecting)),
            )
            for (const result of connections) {
              if (result.status === "fulfilled") cleanupPending.add(result.value)
            }
            const closeResults = await Promise.allSettled(
              [...cleanupPending].map(async (connection) => {
                await closeConnection(connection.key, connection)
                cleanupPending.delete(connection)
              }),
            )
            connectionErrors.push(
              ...[...connections, ...closeResults].flatMap((result) =>
                result.status === "rejected" ? [result.reason] : [],
              ),
            )
            let cleanupTransferred = true
            if (connectionErrors.length > 0) {
              try {
                await transferScopedCleanupToInstance(cleanupPending, ownerState.projectState)
              } catch (error) {
                cleanupTransferred = false
                connectionErrors.push(error)
              }
            }
            if (cleanupTransferred) {
              connectionSettlementComplete = true
              entries.clear()
              catalogEntries.clear()
              ownerState.projectState?.scopedOwners.delete(ownerState)
              ownerState.projectState = undefined
            }
          }

          const lifecycleErrors: unknown[] = []
          if (!lifecycleSettlementComplete) {
            try {
              await lifecycle?.onClose()
              lifecycleSettlementComplete = true
            } catch (error) {
              lifecycleErrors.push(error)
            }
          }
          const errors = [...connectionErrors, ...lifecycleErrors]
          if (connectionErrors.length > 0) {
            throw new AggregateError(errors, `Failed to close scoped MCP connection owner ${normalizedID}`)
          }
          if (lifecycleErrors.length > 0) throw lifecycleErrors[0]
        })()
        try {
          await closePromise
        } catch (error) {
          closePromise = undefined
          throw error
        }
      },
    }
    ownerState.close = () => owner.close()
    return owner
  }

  const SCOPED_CAPABILITY_LIMIT = 2_048
  const SCOPED_INVENTORY_STABILITY_ATTEMPTS = 8

  async function collectScopedCapabilityPages<T>(input: {
    kind: "tool" | "prompt" | "resource"
    list: (cursor: string | undefined) => Promise<{ items: T[]; nextCursor?: string }>
  }): Promise<T[]> {
    const result: T[] = []
    const cursors = new Set<string>()
    let cursor: string | undefined
    do {
      const page = await input.list(cursor)
      result.push(...page.items)
      if (result.length > SCOPED_CAPABILITY_LIMIT) {
        throw new Error(`Scoped MCP server exceeds the ${SCOPED_CAPABILITY_LIMIT} ${input.kind} capability limit`)
      }
      cursor = page.nextCursor
      if (!cursor) break
      if (cursors.has(cursor)) throw new Error(`Scoped MCP server repeated ${input.kind} pagination cursor ${cursor}`)
      cursors.add(cursor)
    } while (cursor)
    return result
  }

  function exactScopedCapabilityNames(kind: "tool" | "prompt" | "resource", values: Array<{ name: string }>) {
    const names = values.map((value) => value.name).sort(compareCanonicalStrings)
    for (let index = 1; index < names.length; index++) {
      if (names[index - 1] === names[index]) {
        throw new Error(`Scoped MCP server repeats ${kind} capability ${JSON.stringify(names[index])}`)
      }
    }
    return names
  }

  async function collectMcpToolDefinitionPages(
    list: (cursor: string | undefined) => Promise<{ tools: MCPToolDef[]; nextCursor?: string }>,
  ): Promise<MCPToolDef[]> {
    const tools = await collectScopedCapabilityPages({
      kind: "tool",
      async list(cursor) {
        const page = await list(cursor)
        return { items: page.tools, nextCursor: page.nextCursor }
      },
    })
    exactScopedCapabilityNames("tool", tools)
    return tools.sort((left, right) => compareCanonicalStrings(left.name, right.name))
  }

  async function collectMcpToolPages(client: MCPClient, timeout: number): Promise<MCPToolDef[]> {
    return collectMcpToolDefinitionPages((cursor) =>
      client.listTools(cursor ? { cursor } : undefined, mcpRequestOptions(timeout)),
    )
  }

  async function collectMcpPromptPages(client: MCPClient, timeout: number): Promise<PromptInfo[]> {
    const prompts = await collectScopedCapabilityPages({
      kind: "prompt",
      async list(cursor) {
        const page = await client.listPrompts(cursor ? { cursor } : undefined, mcpRequestOptions(timeout))
        return { items: page.prompts, nextCursor: page.nextCursor }
      },
    })
    exactScopedCapabilityNames("prompt", prompts)
    return prompts.sort((left, right) => compareCanonicalStrings(left.name, right.name))
  }

  async function collectMcpResourcePages(client: MCPClient, timeout: number): Promise<ResourceInfo[]> {
    const resources = await collectScopedCapabilityPages({
      kind: "resource",
      async list(cursor) {
        const page = await client.listResources(cursor ? { cursor } : undefined, mcpRequestOptions(timeout))
        return { items: page.resources, nextCursor: page.nextCursor }
      },
    })
    exactScopedCapabilityNames("resource", resources)
    return resources.sort((left, right) => compareCanonicalStrings(left.name, right.name))
  }

  function deepFreezeCapabilityValue<T>(value: T): T {
    if (!value || typeof value !== "object") return value
    const pending: object[] = [value]
    const visited = new WeakSet<object>()
    while (pending.length > 0) {
      const current = pending.pop()!
      if (visited.has(current)) continue
      visited.add(current)
      for (const key of Reflect.ownKeys(current)) {
        const child = (current as Record<PropertyKey, unknown>)[key]
        if (child && typeof child === "object") pending.push(child)
      }
      Object.freeze(current)
    }
    return value
  }

  function immutableCapabilitySnapshot(input: {
    toolDefinitions: readonly MCPToolDef[]
    promptDefinitions: readonly PromptInfo[]
    resourceDefinitions: readonly ResourceInfo[]
  }): ScopedCapabilitySnapshot {
    const toolDefinitions = [...structuredClone(input.toolDefinitions)].sort((left, right) =>
      compareCanonicalStrings(left.name, right.name),
    )
    const promptDefinitions = [...structuredClone(input.promptDefinitions)].sort((left, right) =>
      compareCanonicalStrings(left.name, right.name),
    )
    const resourceDefinitions = [...structuredClone(input.resourceDefinitions)].sort((left, right) =>
      compareCanonicalStrings(left.name, right.name),
    )
    return deepFreezeCapabilityValue({
      tool_definitions: toolDefinitions,
      prompt_definitions: promptDefinitions,
      resource_definitions: resourceDefinitions,
      inventory_revision: capabilityInventoryRevision({
        toolDefinitions,
        promptDefinitions,
        resourceDefinitions,
      }),
    })
  }

  function commitConnectionCapabilityInventory(
    connection: McpConnection,
    expected: { snapshot: ScopedCapabilitySnapshot; generation: number },
    input: {
      toolDefinitions: readonly MCPToolDef[]
      promptDefinitions: readonly PromptInfo[]
      resourceDefinitions: readonly ResourceInfo[]
    },
  ): ScopedCapabilitySnapshot | undefined {
    const snapshot = immutableCapabilitySnapshot(input)
    if (connection.listChangeGeneration !== expected.generation) return undefined
    if (connection.capabilitySnapshot !== expected.snapshot) {
      return connection.capabilitySnapshot.inventory_revision === snapshot.inventory_revision
        ? connection.capabilitySnapshot
        : undefined
    }
    connection.capabilitySnapshot = snapshot
    return snapshot
  }

  async function refreshConnectionCapabilityInventory(
    connection: McpConnection,
    timeout: number,
    kind: "tool" | "prompt" | "resource",
  ): Promise<void> {
    const client = connection.client
    const capabilities = client.getServerCapabilities()
    for (let attempt = 0; attempt < SCOPED_INVENTORY_STABILITY_ATTEMPTS; attempt++) {
      const current = connection.capabilitySnapshot
      const generation = connection.listChangeGeneration
      const toolDefinitions =
        kind === "tool"
          ? capabilities?.tools
            ? await collectMcpToolPages(client, timeout)
            : []
          : current.tool_definitions
      const promptDefinitions =
        kind === "prompt"
          ? capabilities?.prompts
            ? await collectMcpPromptPages(client, timeout)
            : []
          : current.prompt_definitions
      const resourceDefinitions =
        kind === "resource"
          ? capabilities?.resources
            ? await collectMcpResourcePages(client, timeout)
            : []
          : current.resource_definitions
      if (
        commitConnectionCapabilityInventory(
          connection,
          { snapshot: current, generation },
          { toolDefinitions, promptDefinitions, resourceDefinitions },
        )
      ) {
        return
      }
    }
    throw new Error(
      `MCP server ${connection.key} ${kind} inventory did not stabilize after ${SCOPED_INVENTORY_STABILITY_ATTEMPTS} reads`,
    )
  }

  export async function inspectScopedCapabilitySnapshot(
    input: ScopedConnectionInput,
  ): Promise<ScopedCapabilitySnapshot> {
    return withScopedClient(
      input,
      async (client, timeout, connection) => {
        const capabilities = client.getServerCapabilities()
        for (let attempt = 0; attempt < SCOPED_INVENTORY_STABILITY_ATTEMPTS; attempt++) {
          const current = connection.capabilitySnapshot
          const generation = connection.listChangeGeneration
          const snapshot = {
            toolDefinitions: capabilities?.tools ? await collectMcpToolPages(client, timeout) : [],
            promptDefinitions: capabilities?.prompts ? await collectMcpPromptPages(client, timeout) : [],
            resourceDefinitions: capabilities?.resources ? await collectMcpResourcePages(client, timeout) : [],
          }
          const committed = commitConnectionCapabilityInventory(connection, { snapshot: current, generation }, snapshot)
          if (committed) return committed
        }
        throw new Error(
          `Scoped MCP server ${input.key} inventory did not stabilize after ${SCOPED_INVENTORY_STABILITY_ATTEMPTS} reads`,
        )
      },
      { skipToolListVerification: true, reconnectOnTransportFailure: true },
    )
  }

  export async function inspectScopedCapabilities(input: ScopedConnectionInput): Promise<ScopedCapabilityInventory> {
    const snapshot = await inspectScopedCapabilitySnapshot(input)
    return ScopedCapabilityInventory.parse({
      tools: snapshot.tool_definitions.map((tool) => tool.name),
      prompts: snapshot.prompt_definitions.map((prompt) => prompt.name),
      resources: snapshot.resource_definitions.map((resource) => resource.name),
    })
  }

  function scopedToolFromDefinition(input: Omit<ScopedToolInput, "toolName">, mcpTool: MCPToolDef): Tool {
    if (isToolVisibilityAppOnly(mcpTool)) {
      throw new Error(`Scoped MCP tool ${input.key}/${mcpTool.name} is app-only and cannot be projected to the model`)
    }
    const schema = inputSchemaForMcpTool(mcpTool)
    const tool = dynamicTool({
      description: mcpTool.description ?? "",
      inputSchema: jsonSchema(schema),
      execute: async (args: unknown, options) =>
        callScopedToolDefinition(input, mcpTool, (args || {}) as Record<string, unknown>, options.abortSignal),
    })
    toolAuthorityBindings.set(tool, {
      serverID: input.key,
      configDigest: mcpConfigDigest(input.key, input.mcp),
      toolDigest: toolDefinitionDigest(mcpTool),
      readOnlyHint: mcpTool.annotations?.readOnlyHint === true,
    })
    const resourceURI = stableToolUiResourceUri(mcpTool)
    if (resourceURI) {
      appToolBindings.set(tool, {
        serverID: input.key,
        configDigest: mcpConfigDigest(input.key, input.mcp),
        tool: mcpTool,
        resourceURI,
        withClient: (run) => withScopedClient(input, run),
      })
    }
    return tool
  }

  export async function scopedTool(input: ScopedToolInput): Promise<Tool> {
    const mcpTool = await scopedToolInfo(input)
    return scopedToolFromDefinition(input, mcpTool)
  }

  /** Re-read one scoped inventory and materialize only the immutable bound leaf. */
  export async function exactScopedCatalogTool(
    input: ScopedConnectionInput & { binding: CatalogToolBinding },
  ): Promise<Tool> {
    const binding = input.binding
    if (runtimeToolName(binding.server_id, binding.tool_name) !== binding.runtime_name) {
      throw new Error(`MCP Catalog Tool binding ${binding.runtime_name} has a noncanonical runtime name.`)
    }
    if (input.key !== binding.server_id || mcpConfigDigest(input.key, input.mcp) !== binding.config_digest) {
      throw new CatalogBindingStaleError([`tool_binding.${binding.runtime_name}.config_digest`])
    }
    const exactDefinition = async () => {
      const snapshot = await inspectScopedCapabilitySnapshot(input)
      const definition = snapshot.tool_definitions.find((candidate) => candidate.name === binding.tool_name)
      if (!definition || toolDefinitionDigest(definition) !== binding.tool_digest) {
        throw new CatalogBindingStaleError([`tool_binding.${binding.runtime_name}.tool_digest`])
      }
      return definition
    }
    const tool = scopedToolFromDefinition(input, await exactDefinition())
    bindExactToolAssertion(tool, async () => {
      await exactDefinition()
    })
    return tool
  }

  /** Freeze the currently observed scoped leaf into an exact call-time binding. */
  export async function exactScopedTool(input: ScopedToolInput): Promise<Tool> {
    const snapshot = await inspectScopedCapabilitySnapshot(input)
    const binding = catalogToolBindings(input.key, input.mcp, snapshot).find(
      (candidate) => candidate.tool_name === input.toolName,
    )
    if (!binding) {
      throw new CatalogBindingStaleError([`tool_binding.${runtimeToolName(input.key, input.toolName)}.tool_digest`])
    }
    return exactScopedCatalogTool({
      key: input.key,
      mcp: input.mcp,
      cwd: input.cwd,
      globalTimeout: input.globalTimeout,
      connectionOwner: input.connectionOwner,
      connectionIdentity: input.connectionIdentity,
      processAuthority: input.processAuthority,
      binding,
    })
  }

  export async function scopedToolInfo(input: ScopedToolInput): Promise<MCPToolDef> {
    return withScopedClient(input, async (_client, _timeout, connection) => {
      const mcpTool = connection.capabilitySnapshot.tool_definitions.find((item) => item.name === input.toolName)
      if (!mcpTool) throw new Error(`Scoped MCP server ${input.key} does not expose tool ${input.toolName}`)
      return mcpTool
    })
  }

  async function callScopedToolDefinition(
    input: Omit<ScopedToolInput, "toolName">,
    tool: MCPToolDef,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<CallToolResult> {
    assertMcpCapability(`MCP ${input.key}/${tool.name}`, input.mcp.type, input.processAuthority)
    return withScopedClient(
      input,
      async (client, timeout) => callToolWithTaskRecovery({ client, tool, args, timeout, signal }),
      { skipToolListVerification: true, signal },
    )
  }

  export async function callScopedTool(
    input: ScopedToolInput & { args: Record<string, unknown>; signal?: AbortSignal },
  ): Promise<CallToolResult> {
    return withScopedClient(
      input,
      async (client, timeout, connection) => {
        const tool = connection.capabilitySnapshot.tool_definitions.find((item) => item.name === input.toolName)
        if (!tool) throw new Error(`Scoped MCP server ${input.key} does not expose tool ${input.toolName}`)
        assertMcpCapability(`MCP ${input.key}/${tool.name}`, input.mcp.type, input.processAuthority)
        return callToolWithTaskRecovery({ client, tool, args: input.args, timeout, signal: input.signal })
      },
      { skipToolListVerification: true, signal: input.signal },
    )
  }

  async function settleScopedCleanup(pending: Set<McpConnection>, label: string) {
    const results = await Promise.allSettled(
      [...pending].map(async (connection) => {
        await closeConnection(connection.key, connection)
        pending.delete(connection)
      }),
    )
    const errors = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []))
    if (errors.length > 0) throw new AggregateError(errors, label)
  }

  async function transferScopedCleanupToInstance(pending: Set<McpConnection>, target?: McpState) {
    const s = target ?? (await state())
    for (const connection of pending) queueConnectionCleanup(s, connection.key, connection)
    pending.clear()
  }

  async function withScopedClient<T>(
    input: ScopedConnectionInput,
    run: (client: MCPClient, timeout: number, connection: McpConnection) => Promise<T>,
    options: ScopedUseOptions = {},
  ): Promise<T> {
    if (input.cwd !== input.processAuthority.cwd) {
      throw new Error(
        `Scoped MCP ${input.key} cwd ${input.cwd} does not match explicit ${input.processAuthority.kind} process authority ${input.processAuthority.cwd}`,
      )
    }
    if (input.processAuthority.kind === "task") {
      await resolveTaskProcessExecution({
        taskID: input.processAuthority.taskID,
        cwd: input.processAuthority.cwd,
      })
    }
    assertMcpCapability(`MCP ${input.key}`, input.mcp.type, input.processAuthority)
    if (input.connectionOwner) {
      return (input.connectionOwner as InternalScopedConnectionOwner).use(input, options, run)
    }
    const poolKey = scopedLocalPoolKey(input, options)
    const pool = scopedLocalConnectionPoolStorage.getStore()
    if (poolKey && pool) {
      const pooled = await acquireScopedLocalConnection(pool, poolKey, input, options)
      try {
        const timeout = effectiveTimeout(input.mcp, input.globalTimeout)
        return await run(pooled.connection.client, timeout, pooled.connection)
      } finally {
        releaseScopedLocalConnection(pooled.entry)
      }
    }
    const cleanupPending = new Set<McpConnection>()
    const result = await createSafely(input.key, input.mcp, {
      processAuthority: input.processAuthority,
      cwd: input.cwd,
      authKey: false,
      globalTimeout: input.globalTimeout,
      onCleanupPending: (connection) => cleanupPending.add(connection),
      ...options,
    })
    if (!result.mcpConnection) {
      const status = result.status
      const detail = "error" in status ? `: ${status.error}` : `: ${status.status}`
      const connectionError = new Error(`Scoped MCP server ${input.key} did not connect${detail}`)
      try {
        await settleScopedCleanup(cleanupPending, `Failed to close scoped MCP server ${input.key}`)
      } catch (cleanupError) {
        await transferScopedCleanupToInstance(cleanupPending)
        throw new AggregateError(
          [connectionError, cleanupError],
          `Scoped MCP server ${input.key} failed and leaked cleanup`,
        )
      }
      throw connectionError
    }
    cleanupPending.add(result.mcpConnection)
    let runResult: T | undefined
    let runError: unknown
    try {
      const timeout = effectiveTimeout(input.mcp, input.globalTimeout)
      runResult = await run(result.mcpConnection.client, timeout, result.mcpConnection)
    } catch (error) {
      runError = error
    }
    let cleanupError: unknown
    try {
      await settleScopedCleanup(cleanupPending, `Failed to close scoped MCP server ${input.key}`)
    } catch (error) {
      cleanupError = error
      await transferScopedCleanupToInstance(cleanupPending)
    }
    if (runError && cleanupError) {
      throw new AggregateError([runError, cleanupError], `Scoped MCP server ${input.key} request and cleanup failed`)
    }
    if (runError) throw runError
    if (cleanupError) throw cleanupError
    return runResult as T
  }

  type ScopedLocalPoolEntry = {
    connecting: Promise<McpConnection>
    connection?: McpConnection
    active: number
  }

  type ScopedLocalPoolLease = {
    entry: ScopedLocalPoolEntry
    connection: McpConnection
  }

  type ScopedLocalConnectionPool = {
    entries: Map<string, ScopedLocalPoolEntry>
    cleanupPending: Set<McpConnection>
  }

  const scopedLocalConnectionPoolStorage = new AsyncLocalStorage<ScopedLocalConnectionPool>()

  export async function withScopedConnectionPool<T>(run: () => Promise<T>): Promise<T> {
    if (scopedLocalConnectionPoolStorage.getStore()) return run()
    const pool: ScopedLocalConnectionPool = {
      entries: new Map<string, ScopedLocalPoolEntry>(),
      cleanupPending: new Set<McpConnection>(),
    }
    let runResult: T | undefined
    let runError: unknown
    try {
      runResult = await scopedLocalConnectionPoolStorage.run(pool, run)
    } catch (error) {
      runError = error
    }
    let closeError: unknown
    try {
      await closeScopedLocalConnectionPool(pool)
    } catch (error) {
      await transferScopedCleanupToInstance(pool.cleanupPending)
      closeError = error
    }
    if (runError && closeError) {
      throw new AggregateError([runError, closeError], "Scoped MCP projection failed and connection cleanup failed.")
    }
    if (runError) throw runError
    if (closeError) throw closeError
    return runResult as T
  }

  async function closeScopedLocalConnectionPool(pool: ScopedLocalConnectionPool): Promise<void> {
    const entries = [...pool.entries.values()]
    pool.entries.clear()
    const connectionResults = await Promise.allSettled(
      entries.map(async (entry) => entry.connection ?? (await entry.connecting)),
    )
    for (const result of connectionResults) {
      if (result.status === "fulfilled") pool.cleanupPending.add(result.value)
    }
    const closeResults = await Promise.allSettled(
      [...pool.cleanupPending].map(async (connection) => {
        await closeConnection(connection.key, connection)
        pool.cleanupPending.delete(connection)
      }),
    )
    const errors = [...connectionResults, ...closeResults].flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    )
    if (errors.length > 0) throw new AggregateError(errors, "Failed to close scoped MCP projection connections.")
  }

  function scopedLocalPoolKey(
    input: ScopedConnectionInput,
    options: Pick<CreateOptions, "skipToolListVerification">,
  ): string | undefined {
    if (input.mcp.type !== "local" || options.skipToolListVerification !== true) return undefined
    return JSON.stringify({
      processAuthority: input.processAuthority,
      command: input.mcp.command,
      cwd: input.cwd,
      environment: input.mcp.environment ?? {},
      globalTimeout: input.globalTimeout,
      timeout: input.mcp.timeout,
    })
  }

  async function acquireScopedLocalConnection(
    pool: ScopedLocalConnectionPool,
    poolKey: string,
    input: ScopedConnectionInput,
    options: Pick<CreateOptions, "skipToolListVerification">,
  ): Promise<ScopedLocalPoolLease> {
    const existing = pool.entries.get(poolKey)
    if (existing) {
      existing.active++
      const connection = existing.connection ?? (await existing.connecting)
      existing.connection = connection
      connection.lastUsedAt = Date.now()
      return { entry: existing, connection }
    }
    const connecting = createSafely(input.key, input.mcp, {
      processAuthority: input.processAuthority,
      cwd: input.cwd,
      authKey: false,
      globalTimeout: input.globalTimeout,
      onCleanupPending: (connection) => pool.cleanupPending.add(connection),
      ...options,
    }).then((result) => {
      if (!result.mcpConnection) {
        const status = result.status
        const detail = "error" in status ? `: ${status.error}` : `: ${status.status}`
        throw new Error(`Scoped MCP server ${input.key} did not connect${detail}`)
      }
      return result.mcpConnection
    })
    const entry: ScopedLocalPoolEntry = {
      connecting,
      active: 1,
    }
    pool.entries.set(poolKey, entry)
    try {
      const connection = await connecting
      entry.connection = connection
      connection.lastUsedAt = Date.now()
      return { entry, connection }
    } catch (error) {
      if (pool.entries.get(poolKey) === entry) pool.entries.delete(poolKey)
      throw error
    }
  }

  function releaseScopedLocalConnection(entry: ScopedLocalPoolEntry) {
    entry.active--
    if (entry.connection) entry.connection.lastUsedAt = Date.now()
  }

  type PendingOAuthFlow = {
    root: string
    authKey: string
    state: string
    revision: McpAuth.Revision
    correlationID: string
    serverUrl: string
    credentialIdentity: string
    callbackBinding: Readonly<{ redirectUrl: string; generation: string }>
  }
  type FinishingOAuthFlow = PendingOAuthFlow & { finishingOwnerID: string }
  let oauthFinishingLeaseDurationMs = 60_000
  let oauthFinishingRenewIntervalMs = 10_000
  let afterOAuthCallbackScopeResolutionForTest: (() => Promise<void>) | undefined
  let afterStaticConfigureRuntimeAdmissionForTest: (() => Promise<void>) | undefined
  const pendingOAuthFlows = new Map<string, PendingOAuthFlow>()
  type PendingOAuthFinish = {
    root: string
    authKey: string
    oauthState: string
    operation: Promise<Status>
    joiners: number
  }
  const pendingOAuthFinishes = new Map<string, PendingOAuthFinish>()
  type OAuthTerminalClaim = {
    key: string
    finish?: { mcpName: string; operation: Promise<Status> }
  }
  const oauthTerminalClaims = new Map<string, Set<OAuthTerminalClaim>>()

  function oauthFlowKey(authKey: string, root = Global.Path.root): string {
    return JSON.stringify([root, authKey])
  }

  function oauthFinishKey(authKey: string, oauthState: string, root = Global.Path.root): string {
    return JSON.stringify([root, authKey, oauthState])
  }

  function pendingOAuthFinishForProject(
    projectID: string,
    oauthState: string,
  ): { mcpName: string; finish: PendingOAuthFinish } | undefined {
    const prefix = McpAuth.projectScopePrefix(projectID)
    for (const finish of pendingOAuthFinishes.values()) {
      if (finish.root === Global.Path.root && finish.oauthState === oauthState && finish.authKey.startsWith(prefix)) {
        return { mcpName: finish.authKey.slice(prefix.length), finish }
      }
    }
    return undefined
  }

  function oauthTerminalClaimKey(projectID: string, oauthState: string): string {
    return JSON.stringify([Global.Path.root, projectID, oauthState])
  }

  function registerOAuthTerminalClaim(projectID: string, oauthState: string): OAuthTerminalClaim {
    const key = oauthTerminalClaimKey(projectID, oauthState)
    const inFlight = pendingOAuthFinishForProject(projectID, oauthState)
    const claim: OAuthTerminalClaim = {
      key,
      ...(inFlight ? { finish: { mcpName: inFlight.mcpName, operation: inFlight.finish.operation } } : {}),
    }
    const claims = oauthTerminalClaims.get(key) ?? new Set<OAuthTerminalClaim>()
    claims.add(claim)
    oauthTerminalClaims.set(key, claims)
    return claim
  }

  function publishOAuthFinish(
    projectID: string,
    oauthState: string,
    mcpName: string,
    operation: Promise<Status>,
  ): void {
    for (const claim of oauthTerminalClaims.get(oauthTerminalClaimKey(projectID, oauthState)) ?? []) {
      claim.finish ??= { mcpName, operation }
    }
  }

  function releaseOAuthTerminalClaim(claim: OAuthTerminalClaim): void {
    const claims = oauthTerminalClaims.get(claim.key)
    if (!claims) return
    claims.delete(claim)
    if (claims.size === 0) oauthTerminalClaims.delete(claim.key)
  }

  function capturedOAuthFinish(claim: OAuthTerminalClaim): OAuthTerminalClaim["finish"] {
    return claim.finish
  }

  // Prompt cache types
  export type PromptInfo = Awaited<ReturnType<MCPClient["listPrompts"]>>["prompts"][number]
  export type GetPromptResult = Awaited<ReturnType<MCPClient["getPrompt"]>>

  export type ResourceInfo = Awaited<ReturnType<MCPClient["listResources"]>>["resources"][number]
  export type ReadResourceResult = Awaited<ReturnType<MCPClient["readResource"]>>
  type McpEntry = NonNullable<Config.Info["mcp"]>[string]
  export type RemoteMcpConfig = Extract<Config.Mcp, { type: "remote" }>
  function isMcpConfigured(entry: McpEntry | undefined): entry is Config.Mcp {
    return typeof entry === "object" && entry !== null && "type" in entry
  }
  function isMcpDisabledOverride(entry: McpEntry) {
    return (
      typeof entry === "object" &&
      entry !== null &&
      !("type" in entry) &&
      (entry as { enabled?: unknown }).enabled === false
    )
  }
  function isExecutionOwnedServer(name: string) {
    return name === BrowserMCPBuiltin.ServerName || name === ComputerMCPBuiltin.ServerName
  }

  function requireProjectConnectionOwner(name: string) {
    if (isExecutionOwnedServer(name)) {
      throw new ExecutionConnectionRequiredError({
        mcpName: name,
        message: `MCP server ${name} is managed by its session or task runtime.`,
      })
    }
  }

  function errorMessage(error: unknown) {
    return error instanceof Error ? error.message : String(error)
  }

  function credentialSafeErrorMessage(error: unknown, credentialSecret?: string) {
    const message = errorMessage(error)
    if (!credentialSecret) return message
    const formEncoded = new URLSearchParams({ credential: credentialSecret }).toString().slice("credential=".length)
    return [...new Set([credentialSecret, encodeURIComponent(credentialSecret), formEncoded])]
      .filter(Boolean)
      .reduce((safe, sensitive) => safe.replaceAll(sensitive, "[redacted]"), message)
  }

  function mcpNotFound(name: string) {
    return new NotFoundError({ message: `MCP server not found: ${name}` })
  }

  function mcpAuthKey(mcpName: string): string {
    return McpAuth.scopedKey({ projectID: Instance.project.id, mcpName })
  }

  function requireMcpEntry(config: NonNullable<Config.Info["mcp"]>, name: string): McpEntry {
    const entry = config[name]
    if (!entry) throw mcpNotFound(name)
    return entry
  }

  export function effectiveTimeout(mcp?: Config.Mcp, globalTimeout?: number): number {
    return mcp?.timeout ?? globalTimeout ?? DEFAULT_TIMEOUT
  }

  export function mcpRequestOptions(timeout: number): RequestOptions {
    return {
      resetTimeoutOnProgress: true,
      timeout,
    }
  }

  function terminalTaskStatus(status: PermissionAuthority.McpTask["status"]): boolean {
    return status === "completed" || status === "failed" || status === "cancelled"
  }

  async function recoverMcpTask(
    client: MCPClient,
    task: PermissionAuthority.McpTask,
    timeout: number,
    signal?: AbortSignal,
  ): Promise<CallToolResult> {
    let current = task
    while (!terminalTaskStatus(current.status)) {
      if (current.status === "input_required") {
        return CallToolResultSchema.parse(
          await client.experimental.tasks.getTaskResult(current.taskId, CallToolResultSchema, {
            ...mcpRequestOptions(timeout),
            signal,
          }),
        )
      }
      const pollInterval = current.pollInterval ?? 1_000
      await new Promise<void>((resolve, reject) => {
        const finish = () => {
          if (signal) signal.removeEventListener("abort", aborted)
          resolve()
        }
        const timer = setTimeout(finish, pollInterval)
        const aborted = () => {
          clearTimeout(timer)
          reject(signal?.reason ?? new Error("MCP task recovery was aborted"))
        }
        if (signal?.aborted) aborted()
        else signal?.addEventListener("abort", aborted, { once: true })
      })
      current = PermissionAuthority.recordMcpTask(
        await client.experimental.tasks.getTask(current.taskId, { ...mcpRequestOptions(timeout), signal }),
      )
    }
    if (current.status === "completed") {
      return CallToolResultSchema.parse(
        await client.experimental.tasks.getTaskResult(current.taskId, CallToolResultSchema, {
          ...mcpRequestOptions(timeout),
          signal,
        }),
      )
    }
    throw new Error(
      `MCP task ${current.taskId} ended as ${current.status}: ${current.statusMessage ?? "no status message"}`,
    )
  }

  /** Execute one MCP Tool only from inside PermissionAuthority, resuming its protocol Task when present. */
  export async function callToolWithTaskRecovery(input: {
    client: MCPClient
    tool: MCPToolDef
    args: Record<string, unknown>
    timeout: number
    signal?: AbortSignal
  }): Promise<CallToolResult> {
    const execution = PermissionAuthority.requireMcpExecutionContext()
    if (execution.task) return recoverMcpTask(input.client, execution.task, input.timeout, input.signal)
    const params = { name: input.tool.name, arguments: input.args }
    const taskSupport = input.tool.execution?.taskSupport
    if (taskSupport !== "optional" && taskSupport !== "required") {
      return CallToolResultSchema.parse(
        await input.client.callTool(params, CallToolResultSchema, {
          ...mcpRequestOptions(input.timeout),
          signal: input.signal,
        }),
      )
    }
    const stream = input.client.experimental.tasks.callToolStream(params, CallToolResultSchema, {
      ...mcpRequestOptions(input.timeout),
      signal: input.signal,
      task: {},
    })
    for await (const message of stream) {
      if (message.type === "taskCreated" || message.type === "taskStatus") {
        PermissionAuthority.recordMcpTask(message.task)
        continue
      }
      if (message.type === "result") return CallToolResultSchema.parse(message.result)
      throw message.error
    }
    throw new Error(`MCP task Tool ${input.tool.name} ended without a result`)
  }

  export function mcpFetchRequestInit(timeout: number): RequestInit {
    return { signal: AbortSignal.timeout(timeout) }
  }

  function unsupportedRemoteTransport(transport: never): never {
    throw new Error(`Unsupported remote MCP transport: ${String(transport)}`)
  }

  export function materializeRemoteRequest(mcp: RemoteMcpConfig, requestInit?: RequestInit, credentialSecret?: string) {
    const headers = new Headers(requestInit?.headers)
    let hasHeaders = requestInit?.headers !== undefined
    for (const [name, value] of Object.entries(mcp.headers ?? {})) {
      headers.set(name, value)
      hasHeaders = true
    }
    const url = new URL(mcp.url)
    if (mcp.credential) {
      if (!credentialSecret) throw new Error("MCP static credential is not configured")
      switch (mcp.credential.type) {
        case "query":
          url.searchParams.set(mcp.credential.name, credentialSecret)
          break
        case "bearer":
          headers.set("Authorization", `Bearer ${credentialSecret}`)
          hasHeaders = true
          break
        case "header":
          headers.set(mcp.credential.name, credentialSecret)
          hasHeaders = true
          break
      }
    }
    const materializedRequestInit =
      requestInit || hasHeaders ? { ...requestInit, ...(hasHeaders ? { headers } : {}) } : undefined
    return { url, requestInit: materializedRequestInit }
  }

  export function createRemoteTransport(
    mcp: RemoteMcpConfig,
    authProvider?: McpOAuthProvider,
    requestInit?: RequestInit,
    credentialSecret?: string,
  ) {
    const materialized = materializeRemoteRequest(mcp, requestInit, credentialSecret)
    const options = {
      authProvider,
      requestInit: materialized.requestInit,
    }
    switch (mcp.transport) {
      case "sse":
        return {
          name: "SSE",
          transport: new SSEClientTransport(materialized.url, options),
        }
      case "streamable-http":
        return {
          name: "StreamableHTTP",
          transport: new StreamableHTTPClientTransport(materialized.url, options),
        }
    }
    return unsupportedRemoteTransport(mcp.transport)
  }

  function supervisorStreamClosed(stream: NodeJS.ReadableStream | NodeJS.WritableStream | null): boolean {
    if (!stream) return true
    const state = stream as {
      closed?: boolean
      destroyed?: boolean
    }
    return Boolean(state.closed || state.destroyed)
  }

  async function waitForSupervisorStreamClose(
    stream: NodeJS.ReadableStream | NodeJS.WritableStream | null,
    label: string,
  ) {
    if (supervisorStreamClosed(stream)) return
    await ProcessSupervisor.awaitWithTimeout(
      new Promise<void>((resolve) => {
        stream?.once("close", () => resolve())
      }),
      ProcessSupervisor.TERMINATION_EXIT_TIMEOUT_MS,
      `${label} did not close after process exit`,
    )
  }

  class SupervisedStdioClientTransport implements Transport {
    private readBuffer = new ReadBuffer()
    private handle?: ProcessSupervisor.Handle
    private lastHandle?: ProcessSupervisor.Handle
    private closePromise?: Promise<void>
    private exitObserved?: Promise<void>
    private stderrStream: PassThrough | Stream | null = null

    onclose?: () => void
    onerror?: (error: Error) => void
    onmessage?: (message: JSONRPCMessage) => void

    constructor(
      private readonly server: StdioServerParameters,
      private readonly processAuthority: ProcessAuthority,
    ) {
      if (server.stderr === "pipe" || server.stderr === "overlapped") {
        this.stderrStream = new PassThrough()
      } else if (server.stderr && typeof server.stderr === "object") {
        this.stderrStream = server.stderr
      }
    }

    get stderr(): Stream | null {
      return this.stderrStream
    }

    get pid(): number | null {
      return this.handle?.pid ?? null
    }

    async start(): Promise<void> {
      if (this.handle) throw new Error("SupervisedStdioClientTransport already started.")
      const command = {
        executable: this.server.command,
        args: this.server.args ?? [],
        cwd: this.server.cwd,
        env: {
          ...getDefaultEnvironment(),
          ...this.server.env,
        },
        stdin: "pipe" as const,
        owner: "mcp-stdio",
      }
      const handle =
        this.processAuthority.kind === "task"
          ? await ProcessSupervisor.spawnTaskCommand(
              { taskID: this.processAuthority.taskID, cwd: this.processAuthority.cwd },
              command,
            )
          : await ProcessSupervisor.spawnHostCommand({ ...command, cwd: this.processAuthority.cwd })
      this.handle = handle
      this.lastHandle = handle
      handle.stdout?.on("data", (chunk: Buffer) => {
        this.readBuffer.append(chunk)
        this.processReadBuffer()
      })
      handle.stdout?.on("error", (error) => {
        this.onerror?.(error)
      })
      handle.stderr?.on("data", (chunk: Buffer) => {
        if (writableSupervisorStream(this.stderrStream)) {
          this.stderrStream.write(chunk)
        } else if (this.server.stderr === undefined || this.server.stderr === "inherit") {
          process.stderr.write(chunk)
        }
      })
      handle.stderr?.on("error", (error) => {
        this.onerror?.(error)
      })
      this.exitObserved = handle.exited
        .then(
          () => undefined,
          (error) => {
            this.onerror?.(error instanceof Error ? error : new Error(String(error)))
          },
        )
        .finally(() => {
          if (this.handle === handle) this.handle = undefined
          if (this.stderrStream instanceof PassThrough) this.stderrStream.end()
          this.onclose?.()
        })
    }

    private processReadBuffer() {
      while (true) {
        try {
          const message = this.readBuffer.readMessage()
          if (message === null) break
          this.onmessage?.(message)
        } catch (error) {
          this.onerror?.(error instanceof Error ? error : new Error(String(error)))
        }
      }
    }

    async close(): Promise<void> {
      this.closePromise ??= this.closeOnce()
      await this.closePromise
    }

    private async closeOnce(): Promise<void> {
      const handle = this.handle ?? this.lastHandle
      this.handle = undefined
      this.readBuffer.clear()
      if (!handle) return
      try {
        handle.stdin?.end()
      } catch {
        // The MCP process may have already exited after a startup failure.
      }
      const exitedGracefully = await ProcessSupervisor.awaitWithTimeout(
        handle.exited.then(() => true),
        STDIO_GRACEFUL_CLOSE_TIMEOUT_MS,
        `MCP stdio process ${handle.pid} did not exit after stdin close`,
      ).catch(() => false)
      let disposed = false
      if (!exitedGracefully) {
        await ProcessSupervisor.disposeAndWaitForExit(handle, `MCP stdio process ${handle.pid}`)
        disposed = true
      }
      await this.exitObserved
      if (!disposed) {
        await ProcessSupervisor.disposeAndWaitForExit(handle, `MCP stdio process ${handle.pid}`)
      }
      await Promise.all([
        waitForSupervisorStreamClose(handle.stdin, `MCP stdio process ${handle.pid} stdin`),
        waitForSupervisorStreamClose(handle.stdout, `MCP stdio process ${handle.pid} stdout`),
        waitForSupervisorStreamClose(handle.stderr, `MCP stdio process ${handle.pid} stderr`),
      ])
      await settleClosedProcessHandle()
    }

    send(message: JSONRPCMessage): Promise<void> {
      return new Promise((resolve) => {
        const stdin = this.handle?.stdin
        if (!stdin) throw new Error("Not connected")
        const payload = serializeMessage(message)
        if (stdin.write(payload)) {
          resolve()
        } else {
          stdin.once("drain", resolve)
        }
      })
    }
  }

  type McpState = {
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

  type ClosableTransport = { close: () => Promise<void> | void }
  type StdioStream = {
    closed?: boolean
    destroyed?: boolean
    once(event: "close", listener: () => void): unknown
  }
  type WritableSupervisorStream = Stream & {
    write(chunk: Buffer): boolean
  }
  function writableSupervisorStream(stream: PassThrough | Stream | null): stream is WritableSupervisorStream {
    return !!stream && typeof (stream as WritableSupervisorStream).write === "function"
  }
  type StdioChildProcess = {
    pid?: number
    exitCode: number | null
    signalCode?: NodeJS.Signals | null
    stdin?: StdioStream | null
    stdout?: StdioStream | null
    stderr?: StdioStream | null
    once(event: "close", listener: () => void): unknown
  }
  type ClosableTransportWithStdioProcess = ClosableTransport & {
    _process?: StdioChildProcess
    __opencorvusProcessToClose?: StdioChildProcess
    start?: () => Promise<void>
  }
  const closedStdioProcesses = new WeakSet<StdioChildProcess>()

  type McpConnection = {
    key: string
    type: Config.Mcp["type"]
    client: MCPClient
    capabilitySnapshot: ScopedCapabilitySnapshot
    listChangeGeneration: number
    catalogOwnerRef?: string
    transport?: ClosableTransport
    command?: string[]
    cwd?: string
    createdAt: number
    lastUsedAt: number
    sharedProjectScoped: boolean
    configIdentity: string
    ownerGeneration?: number
  }
  const connectionCleanupAttempts = new WeakMap<McpConnection, Promise<void>>()
  const intentionalConnectionClosures = new WeakSet<McpConnection>()

  function publishRuntimeConnection(
    state: McpState,
    name: string,
    connection: McpConnection,
    status: Status,
    statusIdentity: string,
  ) {
    state.connections[name] = connection
    state.clients[name] = connection.client
    state.status[name] = status
    state.statusIdentity[name] = statusIdentity
    connection.client.onclose = () => {
      if (intentionalConnectionClosures.has(connection)) return
      if (state.connections[name] !== connection || state.durableGeneration[name] !== connection.ownerGeneration) {
        return
      }
      delete state.connections[name]
      if (state.clients[name] === connection.client) delete state.clients[name]
      state.status[name] = { status: "disconnected" }
      state.statusIdentity[name] = connection.configIdentity
      queueConnectionCleanup(state, name, connection)
      void settleConnectionCleanup(state, name, connection).catch((error) => {
        log.warn("MCP unexpected-close cleanup failed", {
          name,
          type: connection.type,
          error: errorMessage(error),
        })
      })
      log.warn("MCP transport closed unexpectedly", {
        name,
        type: connection.type,
      })
    }
  }

  class McpCreateCleanupError extends Error {
    constructor(
      readonly connection: McpConnection,
      readonly status: Status,
      readonly cleanupError: unknown,
    ) {
      super(`MCP connection startup failed and cleanup did not settle: ${errorMessage(cleanupError)}`, {
        cause: cleanupError,
      })
      this.name = "McpCreateCleanupError"
    }
  }

  function cleanupConnection(
    key: string,
    mcp: Config.Mcp,
    client: MCPClient | undefined,
    transport: ClosableTransport | undefined,
    cwd?: string,
  ): McpConnection {
    const cleanupClient =
      client ??
      ({
        close: async () => {},
      } as MCPClient)
    return {
      key,
      type: mcp.type,
      client: cleanupClient,
      capabilitySnapshot: immutableCapabilitySnapshot({
        toolDefinitions: [],
        promptDefinitions: [],
        resourceDefinitions: [],
      }),
      listChangeGeneration: 0,
      transport,
      command: mcp.type === "local" ? mcp.command : undefined,
      cwd,
      createdAt: Date.now(),
      lastUsedAt: Date.now(),
      sharedProjectScoped: false,
      configIdentity: mcpConfigIdentity(mcp),
    }
  }

  function canonicalConfigValue(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(canonicalConfigValue)
    if (!value || typeof value !== "object") return value
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => compareCanonicalStrings(left, right))
        .map(([key, item]) => [key, canonicalConfigValue(item)]),
    )
  }

  function mcpConfigIdentity(mcp: McpEntry) {
    if (!isMcpConfigured(mcp)) return JSON.stringify(canonicalConfigValue(mcp))
    return JSON.stringify(canonicalConfigValue({ ...mcp, enabled: mcp.enabled !== false }))
  }

  function mcpConfigDigest(serverID: string, mcp: McpEntry) {
    const identity =
      serverID === ComputerMCPBuiltin.ServerName && isMcpConfigured(mcp) && mcp.type === "local"
        ? ComputerMCPBuiltin.catalogIdentityConfig(mcp)
        : mcp
    const value = isMcpConfigured(identity) ? { ...identity, enabled: identity.enabled !== false } : identity
    return createHash("sha256")
      .update(JSON.stringify(canonicalConfigValue(value)))
      .digest("hex")
  }

  interface CreateOptions {
    processAuthority: ProcessAuthority
    cwd?: string
    authKey?: string | false
    credentialOwnerIdentity?: string
    globalTimeout?: number
    skipToolListVerification?: boolean
    onCleanupPending?: (connection: McpConnection) => void
    catalogOwnerRef?: string
  }

  function stdioProcessForTransport(transport: ClosableTransport): StdioChildProcess | undefined {
    const tracked = transport as ClosableTransportWithStdioProcess
    return tracked.__opencorvusProcessToClose ?? tracked._process
  }

  function stdioProcessHasExited(processToClose: StdioChildProcess | undefined) {
    return !processToClose || processToClose.exitCode !== null || processToClose.signalCode !== null
  }

  function stdioProcessHasClosed(processToClose: StdioChildProcess | undefined) {
    return !processToClose || closedStdioProcesses.has(processToClose)
  }

  function trackStdioProcessClose(processToClose: StdioChildProcess | undefined) {
    if (!processToClose || stdioProcessHasClosed(processToClose)) return
    processToClose.once("close", () => {
      closedStdioProcesses.add(processToClose)
    })
  }

  function trackStdioTransportProcess<T extends ClosableTransport>(transport: T): T {
    const tracked = transport as ClosableTransportWithStdioProcess
    const originalStart = tracked.start?.bind(transport)
    if (originalStart) {
      tracked.start = async () => {
        try {
          await originalStart()
        } finally {
          if (tracked._process) {
            tracked.__opencorvusProcessToClose = tracked._process
            trackStdioProcessClose(tracked._process)
          }
        }
      }
    }
    const originalClose = tracked.close.bind(transport)
    let closePromise: Promise<void> | undefined
    tracked.close = async () => {
      if (tracked._process) tracked.__opencorvusProcessToClose = tracked._process
      closePromise ??= Promise.resolve(originalClose())
      await closePromise
    }
    return transport
  }

  async function terminateStdioProcessTree(processToClose: StdioChildProcess | undefined, label: string) {
    if (!processToClose?.pid || stdioProcessHasExited(processToClose)) return
    await ProcessSupervisor.terminateProcessTree(processToClose.pid, `${label} process tree ${processToClose.pid}`)
  }

  async function waitForStdioProcessClose(processToClose: StdioChildProcess | undefined): Promise<boolean> {
    if (stdioProcessHasClosed(processToClose)) return true
    try {
      await ProcessSupervisor.awaitWithTimeout(
        new Promise<void>((resolve) => {
          processToClose?.once("close", () => resolve())
        }),
        ProcessSupervisor.TERMINATION_EXIT_TIMEOUT_MS,
        `MCP stdio process ${processToClose?.pid ?? "unknown"} did not close after transport cleanup`,
      )
      return true
    } catch {
      return stdioProcessHasClosed(processToClose)
    }
  }

  async function waitForStdioStreamClose(stream: StdioStream | null | undefined) {
    if (stream && !stream.closed && !stream.destroyed) {
      await ProcessSupervisor.awaitWithTimeout(
        new Promise<void>((resolve) => {
          stream.once("close", () => resolve())
        }),
        ProcessSupervisor.TERMINATION_EXIT_TIMEOUT_MS,
        "MCP stdio stream did not close after transport cleanup",
      )
    }
  }

  async function waitForStdioStreamsClosed(processToClose: StdioChildProcess | undefined) {
    if (!processToClose) return
    await Promise.all([
      waitForStdioStreamClose(processToClose.stdin),
      waitForStdioStreamClose(processToClose.stdout),
      waitForStdioStreamClose(processToClose.stderr),
    ])
  }

  async function settleClosedProcessHandle() {
    await new Promise<void>((resolve) => setImmediate(resolve))
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  }

  async function closeTransport(
    name: string,
    transport: ClosableTransport,
    processToClose: StdioChildProcess | undefined = stdioProcessForTransport(transport),
  ) {
    let closeError: unknown
    try {
      await Promise.resolve(transport.close())
    } catch (error) {
      closeError = error
    }
    const processAfterClose = processToClose ?? stdioProcessForTransport(transport)
    if (!processAfterClose && closeError) throw closeError
    const processClosedAfterClose = await waitForStdioProcessClose(processAfterClose)
    if (!processClosedAfterClose && !stdioProcessHasExited(processAfterClose)) {
      await terminateStdioProcessTree(processAfterClose, "MCP stdio transport")
    }
    const processClosedAfterTerminate = await waitForStdioProcessClose(processAfterClose)
    if (!processClosedAfterTerminate) {
      throw new Error(`MCP stdio process ${processAfterClose?.pid ?? "unknown"} did not close after transport cleanup`)
    }
    await waitForStdioStreamsClosed(processAfterClose)
    await settleClosedProcessHandle()
    if (closeError) {
      log.warn("MCP transport close reported an error after the stdio process was proven closed", {
        name,
        error: closeError,
      })
    }
  }

  async function closeConnection(name: string, connection: McpConnection | undefined) {
    if (!connection) return
    intentionalConnectionClosures.add(connection)
    const processToClose = connection.transport ? stdioProcessForTransport(connection.transport) : undefined
    let clientCloseError: unknown
    try {
      await connection.client.close()
    } catch (error) {
      clientCloseError = error
    }
    if (connection.transport) {
      await closeTransport(name, connection.transport, processToClose)
      if (clientCloseError) {
        log.warn("MCP client close reported an error after its transport was proven closed", {
          name,
          error: clientCloseError,
        })
      }
      return
    }
    if (clientCloseError) throw clientCloseError
  }

  async function rejectReplacementAfterCloseFailure(
    state: McpState,
    name: string,
    replacement: McpConnection | undefined,
    closeError: unknown,
  ): Promise<never> {
    try {
      await closeOrQueueUnpublished(state, name, replacement)
    } catch (replacementError) {
      throw new AggregateError(
        [closeError, replacementError],
        `MCP server ${name} failed to close both the prior and unpublished replacement connections`,
      )
    }
    throw closeError
  }

  async function closeOrQueueUnpublished(state: McpState, name: string, connection: McpConnection | undefined) {
    try {
      await closeConnection(name, connection)
    } catch (error) {
      queueConnectionCleanup(state, name, connection)
      throw error
    }
  }

  async function closeClientAndTransport(
    name: string,
    client: Client | undefined,
    transport: ClosableTransport | undefined,
  ) {
    const processToClose = transport ? stdioProcessForTransport(transport) : undefined
    let clientCloseError: unknown
    try {
      await client?.close()
    } catch (error) {
      clientCloseError = error
    }
    if (transport) {
      await closeTransport(name, transport, processToClose)
      if (clientCloseError) {
        log.warn("MCP client close reported an error after its transport was proven closed", {
          name,
          error: clientCloseError,
        })
      }
      return
    }
    if (clientCloseError) throw clientCloseError
  }

  async function createSafely(key: string, mcp: Config.Mcp, options: CreateOptions) {
    try {
      return await create(key, mcp, options)
    } catch (error) {
      if (error instanceof McpCreateCleanupError) {
        options.onCleanupPending?.(error.connection)
        log.error("mcp startup failed and cleanup remains pending", {
          key,
          type: mcp.type,
          error: errorMessage(error.cleanupError),
        })
        return {
          mcpClient: undefined,
          mcpConnection: undefined,
          status: error.status,
        }
      }
      const message = errorMessage(error)
      log.error("mcp startup failed before status was available", {
        key,
        type: mcp.type,
        error: message,
      })
      return {
        mcpClient: undefined,
        mcpConnection: undefined,
        status: {
          status: "failed" as const,
          error: message,
        },
      }
    }
  }

  const stateSource = createInstanceState(
    async () => {
      const cfg = await Config.get()
      const config = (cfg.mcp ?? {}) as NonNullable<Config.Info["mcp"]>
      await McpAuth.migrateProjectNames(
        Instance.project.id,
        Object.entries(config).flatMap(([mcpName, definition]) => {
          const credentialIdentity = configuredCredentialIdentity(definition)
          if (!credentialIdentity || !("url" in definition)) return []
          return [{ mcpName, serverUrl: definition.url, credentialIdentity }]
        }),
        () => assertProjectOccurrenceCurrent("migrating MCP credential names"),
      )
      // A configure that died between its definition commit and its promotion
      // left a staged secret; settling it here is what makes startup — not an
      // arbitrary later config commit — the crash owner, and it runs before
      // any status or connection is projected from the configuration below.
      await settleStagedCredentials({
        projectAuthPrefix: McpAuth.projectScopePrefix(Instance.project.id),
        definitions: ((await Config.getProject()).mcp ?? {}) as NonNullable<Config.Info["mcp"]>,
      })
      const clients: Record<string, MCPClient> = {}
      const connections: Record<string, McpConnection> = {}
      const status: Record<string, Status> = {}
      const statusIdentity: Record<string, string | undefined> = {}
      const connecting: Record<string, Promise<void> | undefined> = {}
      const connectingIdentity: Record<string, string | undefined> = {}
      const durableIdentity: Record<string, string | undefined> = {}
      const durableGeneration: Record<string, number | undefined> = {}
      const connectionAttempts = new Set<Promise<void>>()
      const cleanupPending = new Set<string>()
      const connectionCleanupPending = new Map<string, Set<McpConnection>>()
      const scopedOwners = new Set<ScopedConnectionOwnerState>()
      const reconcilePending = new Set<string>()
      const runtimeConnectionOverrides: McpState["runtimeConnectionOverrides"] = {}
      const runtimeControlTails = new Map<string, Promise<void>>()

      for (const [key, mcp] of entries(config)) {
        durableIdentity[key] = mcpConfigIdentity(mcp)
        durableGeneration[key] = 1
        if (isMcpDisabledOverride(mcp)) {
          status[key] = { status: "disabled" }
          statusIdentity[key] = mcpConfigIdentity(mcp)
          continue
        }
        if (!isMcpConfigured(mcp)) {
          log.error("Ignoring MCP config entry without type", { key })
          continue
        }

        status[key] = mcp.enabled === false ? { status: "disabled" } : { status: "disconnected" }
        statusIdentity[key] = mcpConfigIdentity(mcp)
      }
      const snapshot: McpState = {
        projectID: Instance.project.id,
        status,
        statusIdentity,
        clients,
        connections,
        connecting,
        connectingIdentity,
        durableIdentity,
        durableGeneration,
        connectionAttempts,
        cleanupPending,
        connectionCleanupPending,
        scopedOwners,
        reconcilePending,
        runtimeConnectionOverrides,
        runtimeControlTails,
      }
      return snapshot
    },
    async (state) => {
      const connecting = [...state.connectionAttempts]
      const settledConnections = await Promise.allSettled(connecting)
      await Promise.all([...state.scopedOwners].map((owner) => owner.close?.()))
      for (const key of Object.keys(state.connecting)) delete state.connecting[key]
      for (const key of Object.keys(state.connectingIdentity)) delete state.connectingIdentity[key]
      const connections = new Set([
        ...objectValues(state.connections),
        ...[...state.connectionCleanupPending.values()].flatMap((pending) => [...pending]),
      ])
      await Promise.all([...connections].map((connection) => closeConnection(connection.key, connection)))
      for (const key of Object.keys(state.connections)) delete state.connections[key]
      for (const key of Object.keys(state.clients)) delete state.clients[key]
      const projectAuthPrefix = McpAuth.projectScopePrefix(state.projectID)
      for (const [key, flow] of pendingOAuthFlows) {
        if (flow.root === Global.Path.root && flow.authKey.startsWith(projectAuthPrefix)) pendingOAuthFlows.delete(key)
      }
      const connectionError = settledConnections.find(
        (result): result is PromiseRejectedResult => result.status === "rejected",
      )
      if (connectionError) throw connectionError.reason
    },
    "mcp",
  )

  async function withConfigAdmission<T>(run: () => Promise<T>): Promise<T> {
    // A reader waiting behind a Config writer must not publish initialization
    // that the same writer will then join during runtime reconciliation.
    const { SkillManager } = await import("@/skill/manager")
    return SkillManager.withCatalogMutationOwner(() => Config.withConfigGenerationRead(run))
  }

  async function state() {
    return withConfigAdmission(() => stateSource())
  }

  function startConnection(
    state: McpState,
    key: string,
    mcp: Config.Mcp,
    independent = false,
    ownerIdentity = mcpConfigIdentity(mcp),
    ownerGeneration = state.durableGeneration[key],
  ) {
    const identity = mcpConfigIdentity(mcp)
    if (state.connecting[key]) return state.connecting[key]
    state.status[key] = { status: "connecting" }
    state.statusIdentity[key] = identity
    state.connectingIdentity[key] = identity
    const directory = Instance.directory

    let connection!: Promise<void>
    const run = async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      const result = await createSafely(key, mcp, {
        processAuthority: { kind: "host", cwd: directory },
        credentialOwnerIdentity: ownerIdentity,
        onCleanupPending: (cleanup) => {
          cleanup.ownerGeneration = ownerGeneration
          queueConnectionCleanup(state, key, cleanup)
        },
      })
      if (
        state.connecting[key] !== connection ||
        state.connectingIdentity[key] !== identity ||
        state.durableIdentity[key] !== ownerIdentity ||
        state.durableGeneration[key] !== ownerGeneration
      ) {
        await closeOrQueueUnpublished(state, key, result.mcpConnection)
        return
      }
      const existingConnection = state.connections[key]
      if (existingConnection && existingConnection !== result.mcpConnection) {
        try {
          await closeConnection(key, existingConnection)
        } catch (error) {
          await rejectReplacementAfterCloseFailure(state, key, result.mcpConnection, error)
        }
      }
      if (
        state.connecting[key] !== connection ||
        state.connectingIdentity[key] !== identity ||
        state.durableIdentity[key] !== ownerIdentity ||
        state.durableGeneration[key] !== ownerGeneration ||
        state.connections[key] !== existingConnection
      ) {
        await closeOrQueueUnpublished(state, key, result.mcpConnection)
        return
      }
      state.status[key] = result.status
      state.statusIdentity[key] = identity
      if (result.mcpConnection) {
        result.mcpConnection.ownerGeneration = ownerGeneration
        publishRuntimeConnection(state, key, result.mcpConnection, result.status, identity)
      } else {
        delete state.connections[key]
        delete state.clients[key]
      }
    }
    const started = independent ? runWithIndependentProjectIdentity({ directory, fn: run }) : run()
    connection = started.finally(() => {
      state.connectionAttempts.delete(connection)
      if (state.connecting[key] === connection) {
        delete state.connecting[key]
        delete state.connectingIdentity[key]
      }
    })
    state.connecting[key] = connection
    state.connectionAttempts.add(connection)
    return connection
  }

  function effectiveRuntimeMcp(state: McpState, key: string, configured: McpEntry): McpEntry
  function effectiveRuntimeMcp(state: McpState, key: string, configured: undefined): undefined
  function effectiveRuntimeMcp(state: McpState, key: string, configured: McpEntry | undefined): McpEntry | undefined
  function effectiveRuntimeMcp(state: McpState, key: string, configured: McpEntry | undefined): McpEntry | undefined {
    if (!configured) return
    const configuredIdentity = mcpConfigIdentity(configured)
    const override = state.runtimeConnectionOverrides[key]
    if (
      override &&
      (override.ownerIdentity !== configuredIdentity || override.ownerGeneration !== state.durableGeneration[key])
    )
      return configured
    return override?.config ?? configured
  }

  function exactConnectedRuntime(state: McpState, key: string, configured: McpEntry | undefined) {
    const mcp = effectiveRuntimeMcp(state, key, configured)
    if (!isMcpConfigured(mcp) || mcp.enabled === false) return
    const identity = mcpConfigIdentity(mcp)
    const connection = state.connections[key]
    const client = state.clients[key]
    if (
      state.status[key]?.status !== "connected" ||
      state.statusIdentity[key] !== identity ||
      connection?.configIdentity !== identity ||
      connection.ownerGeneration !== state.durableGeneration[key] ||
      client !== connection.client
    )
      return
    return { client, connection, mcp }
  }

  async function withRuntimeControl<T>(state: McpState, name: string, run: () => Promise<T>): Promise<T> {
    const previous = state.runtimeControlTails.get(name) ?? Promise.resolve()
    let finish!: () => void
    const turn = new Promise<void>((resolve) => {
      finish = resolve
    })
    const tail = previous.then(() => turn)
    state.runtimeControlTails.set(name, tail)
    await previous
    try {
      return await run()
    } finally {
      finish()
      if (state.runtimeControlTails.get(name) === tail) state.runtimeControlTails.delete(name)
    }
  }

  async function ensureConfiguredConnections(
    state: McpState,
    config: NonNullable<Config.Info["mcp"]>,
    assertSucceeded = true,
    waitForStarted = true,
    independent = false,
  ) {
    const projectEntries = entries(config).filter(([key]) => !isExecutionOwnedServer(key))
    const tasks: Promise<void>[] = []
    for (const [key, configuredMcp] of projectEntries) {
      const configuredIdentity = mcpConfigIdentity(configuredMcp)
      if (state.durableIdentity[key] !== configuredIdentity) continue
      const mcp = effectiveRuntimeMcp(state, key, configuredMcp)
      const activeOverride = state.runtimeConnectionOverrides[key]
      const runtimeOwnerIdentity =
        activeOverride?.ownerIdentity === configuredIdentity ? activeOverride.ownerIdentity : undefined
      const runtimeOwnerGeneration =
        activeOverride?.ownerIdentity === configuredIdentity &&
        activeOverride.ownerGeneration === state.durableGeneration[key]
          ? activeOverride.ownerGeneration
          : state.durableGeneration[key]
      if (!isMcpConfigured(mcp)) continue
      const identity = mcpConfigIdentity(mcp)
      const pending = state.connecting[key]
      if (pending && state.connectingIdentity[key] !== identity) {
        delete state.connecting[key]
        delete state.connectingIdentity[key]
      }
      const existing = state.connections[key]
      if (
        existing &&
        (existing.configIdentity !== identity || existing.ownerGeneration !== state.durableGeneration[key])
      ) {
        await closeConnection(key, existing)
        if (state.connections[key] === existing) {
          delete state.connections[key]
          delete state.clients[key]
        } else {
          continue
        }
        if (state.durableIdentity[key] !== configuredIdentity) continue
      }
      if (mcp.enabled === false) {
        if (state.connecting[key]) {
          delete state.connecting[key]
          delete state.connectingIdentity[key]
        }
        const disabledConnection = state.connections[key]
        await closeConnection(key, disabledConnection)
        if (state.connections[key] === disabledConnection) {
          delete state.connections[key]
          delete state.clients[key]
        } else {
          continue
        }
        if (state.durableIdentity[key] !== configuredIdentity) continue
        state.status[key] = { status: "disabled" }
        state.statusIdentity[key] = identity
        continue
      }
      if (
        state.statusIdentity[key] !== identity ||
        (state.status[key]?.status === "connected" &&
          (state.connections[key]?.configIdentity !== identity ||
            state.connections[key]?.ownerGeneration !== state.durableGeneration[key])) ||
        (state.status[key]?.status === "connecting" &&
          (!state.connecting[key] || state.connectingIdentity[key] !== identity))
      ) {
        state.status[key] = { status: "disconnected" }
        state.statusIdentity[key] = identity
      }
      if (state.status[key]?.status === "connected") continue
      if (
        state.status[key]?.status === "connecting" &&
        state.connecting[key] &&
        state.connectingIdentity[key] === identity
      ) {
        tasks.push(state.connecting[key])
        continue
      }
      if (state.status[key]?.status !== "disconnected") continue
      tasks.push(
        startConnection(
          state,
          key,
          mcp,
          independent,
          runtimeOwnerIdentity ?? configuredIdentity,
          runtimeOwnerGeneration,
        ),
      )
    }
    if (waitForStarted) await Promise.all(tasks)
    if (assertSucceeded && waitForStarted) assertConfiguredConnectionsSucceeded(state, projectEntries)
  }

  function assertConfiguredConnectionsSucceeded(state: McpState, projectEntries: [string, McpEntry][]) {
    for (const [key, configuredMcp] of projectEntries) {
      if (state.durableIdentity[key] !== mcpConfigIdentity(configuredMcp)) continue
      const mcp = effectiveRuntimeMcp(state, key, configuredMcp)
      if (!isMcpConfigured(mcp) || mcp.enabled === false) continue
      if (state.statusIdentity[key] !== mcpConfigIdentity(mcp)) continue
      const status = state.status[key]
      if (status?.status !== "failed") continue
      throw new Error(`MCP server ${key} failed to connect: ${status.error}`)
    }
  }

  async function markClientListFailure(
    state: McpState,
    clientName: string,
    label: "tools" | "prompts" | "resources",
    error: unknown,
    expectedConnection?: McpConnection,
  ): Promise<Status> {
    const message = errorMessage(error)
    log.error(`failed to get ${label}`, { clientName, error: message })
    const connection = state.connections[clientName]
    if (expectedConnection && connection !== expectedConnection) {
      return state.status[clientName] ?? { status: "disconnected" }
    }
    const status = {
      status: "failed" as const,
      error: message,
    }
    state.status[clientName] = status
    queueConnectionCleanup(state, clientName, connection)
    try {
      if (connection) await settleConnectionCleanup(state, clientName, connection)
    } catch (cleanupError) {
      log.warn(`failed to close ${clientName} after its ${label} projection failed; queued exact cleanup`, {
        clientName,
        error: errorMessage(cleanupError),
      })
      return status
    }
    return status
  }

  async function failClientList(
    state: McpState,
    clientName: string,
    label: "tools" | "prompts" | "resources",
    error: unknown,
    expectedConnection?: McpConnection,
  ): Promise<never> {
    await markClientListFailure(state, clientName, label, error, expectedConnection)
    throw error
  }

  // Helper function to fetch prompts for a specific client
  async function fetchPromptsForClient(
    state: McpState,
    clientName: string,
    client: Client,
    timeout: number,
    connection?: McpConnection,
  ) {
    if (!client.getServerCapabilities()?.prompts) return []
    try {
      if (connection) {
        await refreshConnectionCapabilityInventory(connection, timeout, "prompt")
        return [...connection.capabilitySnapshot.prompt_definitions]
      }
      return await collectMcpPromptPages(client, timeout)
    } catch (error) {
      await failClientList(state, clientName, "prompts", error, connection)
      return []
    }
  }

  async function fetchResourcesForClient(
    state: McpState,
    clientName: string,
    client: Client,
    timeout: number,
    connection?: McpConnection,
  ) {
    if (!client.getServerCapabilities()?.resources) return []
    try {
      if (connection) {
        await refreshConnectionCapabilityInventory(connection, timeout, "resource")
        return [...connection.capabilitySnapshot.resource_definitions]
      }
      return await collectMcpResourcePages(client, timeout)
    } catch (error) {
      await failClientList(state, clientName, "resources", error, connection)
      return []
    }
  }

  export async function add(name: string, mcp: Config.Mcp) {
    requireProjectConnectionOwner(name)
    const s = await state()
    const durableIdentity = s.durableIdentity[name]
    const durableGeneration = s.durableGeneration[name]
    const inputIdentity = mcpConfigIdentity(mcp)
    if (durableIdentity && durableIdentity !== inputIdentity) {
      throw new Error(`MCP server ${name} does not match its durable configuration`)
    }
    const ownerStillCurrent = () =>
      s.durableIdentity[name] === durableIdentity && s.durableGeneration[name] === durableGeneration
    const existing = s.connections[name]
    const result = await createSafely(name, mcp, {
      processAuthority: { kind: "host", cwd: Instance.directory },
      credentialOwnerIdentity: durableIdentity,
      onCleanupPending: (cleanup) => {
        cleanup.ownerGeneration = durableGeneration
        queueConnectionCleanup(s, name, cleanup)
      },
    })
    if (!ownerStillCurrent()) {
      await closeOrQueueUnpublished(s, name, result.mcpConnection)
      return { status: s.status }
    }
    if (!result.mcpConnection) {
      if (s.connections[name] === existing && !existing) {
        s.status[name] = result.status
        s.statusIdentity[name] = mcpConfigIdentity(mcp)
        delete s.connections[name]
        delete s.clients[name]
      }
      return {
        status: s.status,
      }
    }
    try {
      await closeConnection(name, existing)
    } catch (error) {
      await rejectReplacementAfterCloseFailure(s, name, result.mcpConnection, error)
    }
    if (!ownerStillCurrent() || s.connections[name] !== existing) {
      await closeOrQueueUnpublished(s, name, result.mcpConnection)
      return { status: s.status }
    }
    result.mcpConnection.ownerGeneration = durableIdentity === inputIdentity ? durableGeneration : undefined
    publishRuntimeConnection(s, name, result.mcpConnection, result.status, mcpConfigIdentity(mcp))

    return {
      status: s.status,
    }
  }

  export const RemoveConfiguredInput = z
    .object({
      names: z.array(z.string().describe("Exact server names as stored in the project configuration.")).min(1),
    })
    .strict()
    .meta({ ref: "MCPRemoveConfiguredInput" })

  const nonblankConfigureName = /\S/

  export const ConfigureRequest = z
    .object({
      name: z
        .string()
        .superRefine((name, context) => {
          if (nonblankConfigureName.test(name)) return
          context.addIssue({ code: "too_small", origin: "string", minimum: 1, inclusive: true })
        })
        .describe("Exact MCP server name, including any leading or trailing whitespace. Requires a non-whitespace character.")
        .meta({ minLength: 1, pattern: nonblankConfigureName.source }),
      config: Config.Mcp,
      credentialSecret: z.string().min(1).optional(),
    })
    .strict()

  export const ConfigureInput = ConfigureRequest.superRefine((input, context) => {
    const hasStaticCredential = input.config.type === "remote" && !!input.config.credential
    if (hasStaticCredential === !!input.credentialSecret) return
    context.addIssue({
      code: "custom",
      path: ["credentialSecret"],
      message: hasStaticCredential
        ? "Static MCP credential secret is required"
        : "MCP credential secret requires a static credential descriptor",
    })
  })

  export async function configure(name: string, mcp: Config.Mcp, credentialSecret?: string) {
    const parsed = ConfigureInput.parse({ name, config: mcp, credentialSecret })
    const s = await state()
    return Config.withMutationOwner(() =>
      withRuntimeControl(s, parsed.name, async () => {
        const staticCredential = parsed.credentialSecret
          ? McpAuth.StaticCredential.parse({ secret: parsed.credentialSecret })
          : undefined
        const authKey = mcpAuthKey(parsed.name)

        // The secret is STAGED before the definition commits and promoted to the
        // active credential after it — the active credential the previous
        // definition serves is never destroyed ahead of the commit that retires
        // it. Every interruption converges: a crash before the definition
        // commit leaves a staged secret matching no committed definition, which
        // reconciliation drops; a crash between commit and promotion leaves a
        // staged secret matching the committed definition, which reconciliation
        // promotes. No window leaves an enabled definition whose secret is
        // durably absent.
        const stagedIdentity =
          parsed.config.type === "remote" && parsed.config.credential && staticCredential
            ? { serverUrl: parsed.config.url, credentialIdentity: configuredCredentialIdentity(parsed.config)! }
            : undefined
        await afterStaticConfigureRuntimeAdmissionForTest?.()
        if (stagedIdentity && staticCredential) {
          await McpAuth.stageStaticCredential(
            authKey,
            staticCredential.secret,
            stagedIdentity.serverUrl,
            stagedIdentity.credentialIdentity,
            async () => {
              await assertProjectOccurrenceCurrent(`staging ${parsed.name} credentials`)
            },
          )
        }
        try {
          await Config.updateProjectPatchAtomic(
            () => ({ mcp: { [parsed.name]: parsed.config } }),
            { literalField: "mcp" },
          )
        } catch (error) {
          if (error instanceof Config.ProjectConfigCommittedReconcileError) {
            const committed = error.config.mcp?.[parsed.name]
            if (stagedIdentity && committed && mcpConfigIdentity(committed) === mcpConfigIdentity(parsed.config)) {
              try {
                await McpAuth.promoteStagedStaticCredential(authKey, stagedIdentity, async () => {
                  await assertProjectOccurrenceCurrent(`recovering committed ${parsed.name} credentials`)
                })
              } catch (credentialError) {
                throw new AggregateError(
                  [error, credentialError],
                  `MCP server ${parsed.name} committed configuration and credential settlement failed`,
                )
              }
            }
            throw error
          }
          // The definition never committed; the staged secret is dropped and
          // the previously active credential was never touched.
          try {
            if (stagedIdentity) {
              await McpAuth.clearStagedStaticCredential(authKey, async () => {
                await assertProjectOccurrenceCurrent(`rolling back ${parsed.name} credentials`)
              })
            }
          } catch (rollbackError) {
            throw new AggregateError(
              [error, rollbackError],
              `MCP server ${parsed.name} definition commit and staged credential drop failed`,
            )
          }
          throw error
        }
        if (stagedIdentity) {
          await McpAuth.promoteStagedStaticCredential(authKey, stagedIdentity, async () => {
            await assertProjectOccurrenceCurrent(`promoting ${parsed.name} credentials`)
          })
        }

        if (staticCredential) {
          const existing = s.connections[parsed.name]
          if (existing?.configIdentity === mcpConfigIdentity(parsed.config)) {
            queueConnectionCleanup(s, parsed.name, existing)
            await settleConnectionCleanup(s, parsed.name, existing)
            s.status[parsed.name] = { status: "disconnected" }
            s.statusIdentity[parsed.name] = mcpConfigIdentity(parsed.config)
          }
        }
        await ensureConfiguredConnections(s, { [parsed.name]: parsed.config }, false)
        return {
          status: catalogStatusProjection(s, (await Config.get()).mcp),
        }
      }),
    )
  }

  async function removeStoredAuth(mcpName: string): Promise<void> {
    const authKey = mcpAuthKey(mcpName)
    try {
      await McpAuth.remove(authKey, async () => {
        await assertProjectOccurrenceCurrent(`removing ${mcpName} credentials`)
      })
      log.info("removed oauth credentials", { mcpName })
    } finally {
      McpOAuthCallback.cancelPending(authKey)
      pendingOAuthFlows.delete(oauthFlowKey(authKey))
    }
  }

  export async function removeConfigured(raw: z.input<typeof RemoveConfiguredInput>) {
    const { names: rawNames } = RemoveConfiguredInput.parse(raw)
    const names = [...new Set(rawNames)]
    const s = await state()
    const effectiveMcp = ((await Config.get()).mcp ?? {}) as NonNullable<Config.Info["mcp"]>
    const committedDefinitions = new Set<string>()
    const retryNames = new Set<string>()
    const updated = await Config.updateProjectPatchAtomic(async (currentProject) => {
      const projectMcp = (currentProject.mcp ?? {}) as NonNullable<Config.Info["mcp"]>
      for (const name of names) {
        if (Object.hasOwn(projectMcp, name)) {
          committedDefinitions.add(name)
          continue
        }
        if (s.cleanupPending.has(name)) {
          retryNames.add(name)
          continue
        }
        if (!Object.hasOwn(effectiveMcp, name) && (await McpAuth.get(mcpAuthKey(name)))) {
          retryNames.add(name)
          continue
        }
        throw mcpNotFound(name)
      }

      return {
        mcp: Object.fromEntries([...committedDefinitions].map((name) => [name, null])),
      }
    })
    return updated
  }

  function authIdentity(entry: McpEntry | undefined) {
    if (!entry || !isMcpConfigured(entry) || entry.type !== "remote") return
    if (entry.credential) {
      return JSON.stringify(canonicalConfigValue({ url: entry.url, credential: entry.credential }))
    }
    if (entry.oauth === false) return
    return JSON.stringify(canonicalConfigValue({ url: entry.url, oauth: entry.oauth }))
  }

  function configuredCredentialIdentity(entry: McpEntry | undefined) {
    if (!entry || !isMcpConfigured(entry) || entry.type !== "remote") return
    if (entry.credential) {
      return createHash("sha256")
        .update(JSON.stringify(canonicalConfigValue({ url: entry.url, credential: entry.credential })))
        .digest("hex")
    }
    if (entry.oauth === false) return
    const oauth = typeof entry.oauth === "object" ? entry.oauth : undefined
    return McpOAuthProvider.credentialIdentity(entry.url, {
      clientId: oauth?.clientId,
      clientSecret: oauth?.clientSecret,
      scope: oauth?.scope,
      issuer: oauth?.issuer,
    })
  }

  async function assertProjectOccurrenceCurrent(operation: string): Promise<void> {
    const instanceProject = Instance.project
    const durableOccurrence = Database.runOutsideContext(() => Project.occurrence(instanceProject.id))
    if (
      !durableOccurrence ||
      durableOccurrence.project.worktree !== instanceProject.worktree ||
      durableOccurrence.generation !== Instance.projectGeneration
    ) {
      throw new Error(`MCP Project owner changed while ${operation}`)
    }
  }

  export async function assertCredentialIdentity(name: string, expected: McpEntry) {
    await assertProjectOccurrenceCurrent(`${name} was connecting`)
    const current = (await Config.get()).mcp?.[name]
    if (!current || authIdentity(current) !== authIdentity(expected)) {
      throw new Error(`MCP credential identity changed while ${name} was connecting`)
    }
    return current
  }

  function credentialRuntimeDefinition(name: string, config: McpEntry): McpAuth.RuntimeDefinition {
    return { version: 1, digest: mcpConfigDigest(name, config) }
  }

  async function admitCredentialRuntimeDefinition(name: string, expected: McpEntry, ownerIdentity?: string) {
    const current = await assertCredentialIdentity(name, expected)
    if (mcpConfigIdentity(current) !== (ownerIdentity ?? mcpConfigIdentity(expected))) {
      throw new Error(`MCP configuration changed while ${name} was connecting`)
    }
    return credentialRuntimeDefinition(name, current)
  }

  function invalidatePendingConnection(state: McpState, name: string) {
    delete state.connecting[name]
    delete state.connectingIdentity[name]
  }

  function queueConnectionCleanup(state: McpState, name: string, connection: McpConnection | undefined) {
    if (!connection) return
    const pending = state.connectionCleanupPending.get(name) ?? new Set<McpConnection>()
    pending.add(connection)
    state.connectionCleanupPending.set(name, pending)
    if (state.connections[name] === connection) {
      delete state.connections[name]
      if (state.clients[name] === connection.client) delete state.clients[name]
    }
  }

  async function settleConnectionCleanup(state: McpState, name: string, connection: McpConnection) {
    let attempt = connectionCleanupAttempts.get(connection)
    if (!attempt) {
      attempt = closeConnection(name, connection)
      connectionCleanupAttempts.set(connection, attempt)
    }
    try {
      await attempt
    } finally {
      if (connectionCleanupAttempts.get(connection) === attempt) {
        connectionCleanupAttempts.delete(connection)
      }
    }
    const pending = state.connectionCleanupPending.get(name)
    pending?.delete(connection)
    if (pending?.size === 0) state.connectionCleanupPending.delete(name)
  }

  async function cleanupRemovedProjectNames(s: McpState, names: readonly string[]) {
    for (const name of names) s.cleanupPending.add(name)
    for (const name of names) {
      invalidatePendingConnection(s, name)
      delete s.clients[name]
      delete s.status[name]
      delete s.statusIdentity[name]
      delete s.runtimeConnectionOverrides[name]
      queueConnectionCleanup(s, name, s.connections[name])
    }
    const tasks = names.flatMap((name) =>
      [...(s.connectionCleanupPending.get(name) ?? [])].map((connection) =>
        settleConnectionCleanup(s, name, connection),
      ),
    )
    const results = await Promise.allSettled(tasks)
    const failures = results.filter((result): result is PromiseRejectedResult => result.status === "rejected")
    if (failures.length > 0) {
      throw new AggregateError(
        failures.map((failure) => failure.reason),
        "MCP definition is absent, but runtime cleanup did not fully settle",
      )
    }
    for (const name of names) s.cleanupPending.delete(name)
  }

  /**
   * Settle staged configure secrets against the committed project
   * configuration. This is the crash owner: a configure that died between its
   * definition commit and its promotion leaves a staged secret whose identity
   * matches the committed definition, and nothing else would promote it until
   * an unrelated config commit happened to arrive.
   */
  async function settleStagedCredentials(input: {
    projectAuthPrefix: string
    definitions: NonNullable<Config.Info["mcp"]>
  }) {
    const entries = await McpAuth.all()
    for (const [authKey, entry] of Object.entries(entries)) {
      if (!authKey.startsWith(input.projectAuthPrefix) || !entry.stagedStaticCredential) continue
      const stagedName = authKey.slice(input.projectAuthPrefix.length)
      const definition = input.definitions[stagedName]
      const nextIdentity = configuredCredentialIdentity(definition)
      const nextUrl = definition && "type" in definition && definition.type === "remote" ? definition.url : undefined
      if (
        nextIdentity &&
        nextUrl &&
        entry.stagedStaticCredential.serverUrl === nextUrl &&
        entry.stagedStaticCredential.credentialIdentity === nextIdentity
      ) {
        await McpAuth.promoteStagedStaticCredential(
          authKey,
          {
            serverUrl: nextUrl,
            credentialIdentity: nextIdentity,
          },
          async () => {
            await assertProjectOccurrenceCurrent(`reconciling ${stagedName} staged credentials`)
          },
        )
      } else {
        await McpAuth.clearStagedStaticCredential(authKey, async () => {
          await assertProjectOccurrenceCurrent(`dropping ${stagedName} staged credentials`)
        })
      }
    }
  }

  export class McpConfigReconciliationScopeError extends Error {
    override readonly name = "McpConfigReconciliationScopeError"

    constructor() {
      super("Prepared MCP configuration reconciliation no longer owns the current Project runtime")
    }
  }

  type ProjectConfigReconciliation = { before: Config.Info; after: Config.Info; ownsTransition?: () => boolean }

  export async function prepareProjectConfigReconciliation(input: ProjectConfigReconciliation) {
    const s = await withConfigAdmission(async () => {
      const s = await stateSource()
      try {
        await reconcileProjectCredentials(s, input)
      } catch (error) {
        throw new AggregateError([error], "MCP configuration committed, but runtime cleanup did not fully settle")
      }
      return s
    })
    const directory = Instance.directory
    const generation = Instance.projectGeneration
    const source = stateSource.inspectAll().find((entry) => entry.key === directory)?.state
    return async () => {
      const current = stateSource.inspectAll().find((entry) => entry.key === directory)
      if (
        Instance.directory !== directory ||
        Instance.project.id !== s.projectID ||
        Instance.projectGeneration !== generation ||
        !current ||
        current.state !== source
      ) {
        throw new McpConfigReconciliationScopeError()
      }
      await reconcileProjectConfig(s, input)
    }
  }

  async function reconcileProjectCredentials(s: McpState, input: ProjectConfigReconciliation) {
    // Admission retains the catalog and Config generation owners. A live
    // configure has therefore committed its definition before we can settle
    // its stage. The pending runtime transition can be older than that file;
    // only the current canonical definitions may retire credential facts.
    const definitions = (await Config.get()).mcp ?? {}
    if (input.ownsTransition?.() === false) return
    const projectAuthPrefix = McpAuth.projectScopePrefix(s.projectID)
    for (const [key, flow] of pendingOAuthFlows) {
      if (flow.root !== Global.Path.root || !flow.authKey.startsWith(projectAuthPrefix)) continue
      const name = flow.authKey.slice(projectAuthPrefix.length)
      const definition = definitions[name]
      if (
        configuredCredentialIdentity(definition) === flow.credentialIdentity &&
        definition &&
        "url" in definition &&
        definition.url === flow.serverUrl
      )
        continue
      McpOAuthCallback.cancelPending(flow.authKey, flow.state)
      pendingOAuthFlows.delete(key)
    }
    for (const [name, previous] of Object.entries(input.before.mcp ?? {})) {
      const next = input.after.mcp?.[name]
      const current = definitions[name]
      if (
        !next ||
        !current ||
        mcpConfigIdentity(previous) === mcpConfigIdentity(next) ||
        mcpConfigIdentity(next) !== mcpConfigIdentity(current) ||
        !authIdentity(previous) ||
        authIdentity(previous) !== authIdentity(next)
      )
        continue
      const authKey = mcpAuthKey(name)
      const revision = await McpAuth.invalidate(
        authKey,
        () => assertProjectOccurrenceCurrent(`reconciling ${name} credentials`),
        {
          definition: credentialRuntimeDefinition(name, next),
          async isCurrent() {
            const canonical = (await Config.get()).mcp?.[name]
            return (
              input.ownsTransition?.() !== false &&
              !!canonical &&
              mcpConfigIdentity(canonical) === mcpConfigIdentity(next)
            )
          },
        },
      )
      const flowKey = oauthFlowKey(authKey)
      const flow = pendingOAuthFlows.get(flowKey)
      if (revision !== undefined && flow && flow.revision !== revision) {
        McpOAuthCallback.cancelPending(authKey, flow.state)
        pendingOAuthFlows.delete(flowKey)
      }
    }
    await settleStagedCredentials({ projectAuthPrefix, definitions })
    const authEntries = await McpAuth.all()
    const staleKeys = Object.entries(authEntries).flatMap(([authKey, entry]) => {
      if (!authKey.startsWith(projectAuthPrefix) || !McpAuth.hasCredentialOrFlowMaterial(entry)) return []
      const definition = definitions[authKey.slice(projectAuthPrefix.length)]
      const identity = configuredCredentialIdentity(definition)
      return identity &&
        definition &&
        "url" in definition &&
        entry.serverUrl === definition.url &&
        entry.credentialIdentity === identity
        ? []
        : [authKey]
    })
    if (staleKeys.length > 0) {
      await McpAuth.removeMany(staleKeys, async () => {
        await assertProjectOccurrenceCurrent("stale MCP credentials were retiring")
      })
    }
  }

  async function reconcileProjectConfig(s: McpState, input: { before: Config.Info; after: Config.Info }) {
    const before = (input.before.mcp ?? {}) as NonNullable<Config.Info["mcp"]>
    const after = (input.after.mcp ?? {}) as NonNullable<Config.Info["mcp"]>
    const initialNames = [
      ...new Set([
        ...Object.keys(before),
        ...Object.keys(after),
        ...s.cleanupPending,
        ...s.connectionCleanupPending.keys(),
        ...s.reconcilePending,
      ]),
    ]
    const changed = initialNames.filter((name) => {
      const previous = before[name]
      const next = after[name]
      if (!previous || !next) return previous !== next
      return mcpConfigIdentity(previous) !== mcpConfigIdentity(next)
    })
    const removedNames: string[] = []
    for (const name of changed) {
      s.reconcilePending.add(name)
      const next = after[name]
      s.durableGeneration[name] = (s.durableGeneration[name] ?? 0) + 1
      if (next) {
        s.durableIdentity[name] = mcpConfigIdentity(next)
      } else {
        delete s.durableIdentity[name]
      }
      delete s.runtimeConnectionOverrides[name]
      invalidatePendingConnection(s, name)
      const connection = s.connections[name]
      delete s.clients[name]
      queueConnectionCleanup(s, name, connection)
      if (!next) {
        s.cleanupPending.add(name)
        removedNames.push(name)
        delete s.status[name]
        delete s.statusIdentity[name]
        continue
      }
      if (!isMcpConfigured(next) || next.enabled === false) {
        s.status[name] = { status: "disabled" }
        s.statusIdentity[name] = mcpConfigIdentity(next)
        continue
      }
      s.status[name] = { status: "disconnected" }
      s.statusIdentity[name] = mcpConfigIdentity(next)
    }
    const names = initialNames
    const changedNames = new Set(changed)
    const retryNames = names.filter((name) => !changedNames.has(name) && s.cleanupPending.has(name) && !after[name])
    if (
      changed.length === 0 &&
      retryNames.length === 0 &&
      s.connectionCleanupPending.size === 0 &&
      s.reconcilePending.size === 0
    )
      return
    const cleanupTasks: Promise<void>[] = []
    for (const [name, pending] of s.connectionCleanupPending) {
      for (const connection of pending) cleanupTasks.push(settleConnectionCleanup(s, name, connection))
    }

    const cleanup = await Promise.allSettled(cleanupTasks)
    const failures = cleanup.filter((result): result is PromiseRejectedResult => result.status === "rejected")
    if (failures.length > 0) {
      throw new AggregateError(
        failures.map((failure) => failure.reason),
        "MCP configuration committed, but runtime cleanup did not fully settle",
      )
    }
    for (const name of removedNames) s.cleanupPending.delete(name)
    for (const name of names) s.reconcilePending.delete(name)
    if (retryNames.length > 0) await cleanupRemovedProjectNames(s, retryNames)
  }

  export async function projectStatus() {
    const project = await Config.getProject()
    return catalogStatusProjection(await state(), project.mcp as Config.Info["mcp"])
  }

  async function create(key: string, mcp: Config.Mcp, options: CreateOptions) {
    if (mcp.enabled === false) {
      log.info("mcp server disabled", { key })
      return {
        mcpClient: undefined,
        mcpConnection: undefined,
        status: { status: "disabled" as const },
      }
    }

    const cfg = options.cwd ? undefined : await Config.get()
    const globalTimeout = options.globalTimeout ?? cfg?.experimental?.mcp_timeout
    const requestTimeout = effectiveTimeout(mcp, globalTimeout)
    const directory = options.cwd ?? Instance.directory
    const builtinBrowser = mcp.type === "local" && BrowserMCPBuiltin.isBuiltinLocalConfig(mcp)

    log.info("found", { key, type: mcp.type })
    let mcpClient: MCPClient | undefined
    let mcpTransport: ClosableTransport | undefined
    let connectionCwd: string | undefined
    let status: Status | undefined = undefined
    let localDiagnostics: LocalMcpProcessDiagnostics | undefined
    let localFailure: ((error: unknown) => Extract<Status, { status: "failed" }>) | undefined

    if (mcp.type === "remote") {
      // OAuth is enabled by default for remote servers unless explicitly disabled with oauth: false
      const oauthDisabled = mcp.oauth === false
      const oauthConfig = typeof mcp.oauth === "object" ? mcp.oauth : undefined
      const authKey = oauthDisabled
        ? undefined
        : options.authKey === false
          ? undefined
          : (options.authKey ?? mcpAuthKey(key))
      let authProvider: McpOAuthProvider | undefined
      let staticCredentialSecret: string | undefined

      if (mcp.credential) {
        const { credentials } = await McpAuth.readForUrl(mcpAuthKey(key), mcp.url, configuredCredentialIdentity(mcp))
        staticCredentialSecret = credentials?.staticCredential?.secret
        if (!staticCredentialSecret) throw new Error(`MCP server ${key} static credential is not configured`)
      }

      if (authKey) {
        const correlationID = crypto.randomUUID()
        const admit = () => admitCredentialRuntimeDefinition(key, mcp, options.credentialOwnerIdentity)
        void McpOAuthCallback.ensureRunning().catch(() => {
          log.warn("mcp oauth callback broker maintenance is temporarily unavailable", { key })
        })
        authProvider = new McpOAuthProvider(
          key,
          authKey,
          mcp.url,
          {
            clientId: oauthConfig?.clientId,
            clientSecret: oauthConfig?.clientSecret,
            scope: oauthConfig?.scope,
            issuer: oauthConfig?.issuer,
          },
          "connection",
          undefined,
          {
            onRedirect: async (url) => {
              log.info(
                "oauth redirect requested",
                oauthAuthorizationLogFields({
                  mcpName: key,
                  authorizationUrl: url,
                  correlationID,
                }),
              )
              // Store the URL - actual browser opening is handled by startAuth
            },
          },
          // A connection and its refresh writes share the revision admitted
          // for the current project definition.
          await withConfigAdmission(() => McpAuth.ensureRevision(authKey, admit)),
          async () => {
            await admit()
          },
          undefined,
          correlationID,
        )
      }

      let transportName: string
      let transport: ReturnType<typeof createRemoteTransport>["transport"]
      try {
        const remote = createRemoteTransport(
          mcp,
          authProvider,
          mcpFetchRequestInit(requestTimeout),
          staticCredentialSecret,
        )
        transportName = remote.name
        transport = remote.transport
      } catch (error) {
        throw new Error(credentialSafeErrorMessage(error, staticCredentialSecret))
      }

      let client: Client | undefined
      try {
        client = new Client({
          name: "opencorvus",
          version: Installation.VERSION,
        })
        await client.connect(transport, mcpRequestOptions(requestTimeout))
        mcpClient = client
        mcpTransport = transport
        log.info("connected", { key, transport: transportName })
        status = { status: "connected" }
      } catch (error) {
        const oauthFailure =
          authProvider !== undefined && (!(error instanceof UnauthorizedError) || authProvider.usedStoredTokens())
        const lastError = new Error(
          oauthFailure ? "MCP OAuth connection failed" : credentialSafeErrorMessage(error, staticCredentialSecret),
        )

        // Handle OAuth-specific errors
        if (!oauthFailure && error instanceof UnauthorizedError && authKey) {
          log.info("mcp server requires authentication", { key, transport: transportName })

          // Check if this is a "needs registration" error
          if (lastError.message.includes("registration") || lastError.message.includes("client_id")) {
            status = {
              status: "needs_client_registration" as const,
              error: "Server does not support dynamic client registration. Please provide clientId in config.",
            }
            Bus.publishOwned(AuthRequired, {
              name: key,
              message: `Server "${key}" requires a pre-registered client ID. Add clientId to your config.`,
              reason: "needs_client_registration",
            })
          } else {
            status = { status: "needs_auth" as const }
            Bus.publishOwned(AuthRequired, {
              name: key,
              message: `Server "${key}" requires authentication. Run: opencorvus mcp auth ${key}`,
              reason: "needs_auth",
            })
          }
          try {
            await closeClientAndTransport(key, client, transport)
          } catch (cleanupError) {
            throw new McpCreateCleanupError(
              cleanupConnection(key, mcp, client, transport, connectionCwd),
              status,
              new Error(
                oauthFailure
                  ? "MCP OAuth connection cleanup failed"
                  : credentialSafeErrorMessage(cleanupError, staticCredentialSecret),
              ),
            )
          }
        } else {
          log.debug(
            "transport connection failed",
            oauthFailure
              ? oauthConnectionFailureLogFields({ mcpName: key, transport: transportName, serverUrl: mcp.url })
              : {
                  key,
                  transport: transportName,
                  url: mcp.url,
                  error: lastError.message,
                },
          )
          status = {
            status: "failed" as const,
            error: lastError.message,
          }
          try {
            await closeClientAndTransport(key, client, transport)
          } catch (cleanupError) {
            throw new McpCreateCleanupError(
              cleanupConnection(key, mcp, client, transport, connectionCwd),
              status,
              new Error(
                oauthFailure
                  ? "MCP OAuth connection cleanup failed"
                  : credentialSafeErrorMessage(cleanupError, staticCredentialSecret),
              ),
            )
          }
        }
      }
    }

    if (mcp.type === "local") {
      const [configuredCommand, ...configuredArgs] = mcp.command
      const baseEnvironment = localMcpBaseEnvironment(configuredCommand, mcp)
      const diagnosticID = crypto.randomUUID()
      const initializeLocalDiagnostics = (environment: Readonly<Record<string, string>>) => {
        const diagnostics = createLocalMcpProcessDiagnostics({
          environment,
          onDiagnostic: (diagnostic) => log.info("local mcp stderr", { key, diagnostic }),
        })
        const failure = (error: unknown): Extract<Status, { status: "failed" }> => {
          diagnostics.finish()
          const safeError = diagnostics.sanitize(errorMessage(error))
          log.error("local mcp startup failed", {
            key,
            diagnosticID,
            cwd: directory,
            error: safeError,
            stderr: diagnostics.tail(),
          })
          return {
            status: "failed",
            error: `Local MCP startup failed (diagnostic ID: ${diagnosticID})`,
          }
        }
        return { diagnostics, failure }
      }
      let transport: SupervisedStdioClientTransport | undefined
      let client: Client | undefined
      try {
        const processPlan = builtinBrowser
          ? await BrowserMCPBuiltin.resolveStdioProcess({
              env: await browserMcpBridgeEnvironment(baseEnvironment),
            })
          : {
              executable: configuredCommand,
              args: configuredArgs,
              env: baseEnvironment,
            }
        const cwd = directory
        connectionCwd = cwd
        const env = Object.fromEntries(
          Object.entries(processPlan.env).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
        )
        const initialized = initializeLocalDiagnostics(env)
        localDiagnostics = initialized.diagnostics
        localFailure = initialized.failure
        const diagnostics = initialized.diagnostics
        transport = new SupervisedStdioClientTransport(
          {
            stderr: "pipe",
            command: processPlan.executable,
            args: processPlan.args,
            cwd,
            env,
          },
          options.processAuthority,
        )
        transport.stderr?.on("data", (chunk: Buffer) => diagnostics.write(chunk))
        transport.stderr?.once("end", () => diagnostics.finish())
        client = new Client({
          name: "opencorvus",
          version: Installation.VERSION,
        })
        await client.connect(transport, mcpRequestOptions(requestTimeout))
        mcpClient = client
        mcpTransport = transport
        status = {
          status: "connected",
        }
      } catch (error) {
        let diagnostics = localDiagnostics
        let failure = localFailure
        if (!diagnostics || !failure) {
          const initialized = initializeLocalDiagnostics(
            Object.fromEntries(
              Object.entries(baseEnvironment).filter(
                (entry): entry is [string, string] => typeof entry[1] === "string",
              ),
            ),
          )
          diagnostics = initialized.diagnostics
          failure = initialized.failure
          localDiagnostics = diagnostics
          localFailure = failure
        }
        let cleanupError: unknown
        try {
          await closeClientAndTransport(key, client, transport)
        } catch (error) {
          cleanupError = error
        }
        status = failure(error)
        if (cleanupError) {
          throw new McpCreateCleanupError(
            cleanupConnection(key, mcp, client, transport, connectionCwd),
            status,
            new Error(diagnostics.sanitize(errorMessage(cleanupError))),
          )
        }
      }
    }

    if (!status) {
      status = {
        status: "failed" as const,
        error: "Unknown error",
      }
    }

    if (!mcpClient) {
      return {
        mcpClient: undefined,
        mcpConnection: undefined,
        status,
      }
    }

    const mcpConnection: McpConnection = {
      key,
      type: mcp.type,
      client: mcpClient,
      capabilitySnapshot: immutableCapabilitySnapshot({
        toolDefinitions: [],
        promptDefinitions: [],
        resourceDefinitions: [],
      }),
      listChangeGeneration: 0,
      catalogOwnerRef: options.catalogOwnerRef,
      transport: mcpTransport,
      command: mcp.type === "local" ? mcp.command : undefined,
      cwd: connectionCwd,
      createdAt: Date.now(),
      lastUsedAt: Date.now(),
      sharedProjectScoped: builtinBrowser,
      configIdentity: mcpConfigIdentity(mcp),
    }
    registerNotificationHandlers(mcpClient, key, directory, mcpConnection, requestTimeout)
    let result: { tools: MCPToolDef[] } | undefined
    let listToolsError = ""
    if (!options.skipToolListVerification) {
      try {
        await refreshConnectionCapabilityInventory(mcpConnection, requestTimeout, "tool")
        result = { tools: [...mcpConnection.capabilitySnapshot.tool_definitions] }
      } catch (err) {
        listToolsError = localDiagnostics?.sanitize(errorMessage(err)) ?? errorMessage(err)
        log.error("failed to get tools from client", { key, error: listToolsError })
      }
    }
    if (!result && !options.skipToolListVerification) {
      const failureMessage = listToolsError || "MCP listTools returned no result"
      let cleanupError: unknown
      try {
        await closeClientAndTransport(key, mcpClient, mcpTransport)
      } catch (error) {
        cleanupError = error
      }
      status = localFailure ? localFailure(failureMessage) : { status: "failed", error: failureMessage }
      if (cleanupError) {
        throw new McpCreateCleanupError(
          cleanupConnection(key, mcp, mcpClient, mcpTransport, connectionCwd),
          status,
          localDiagnostics ? new Error(localDiagnostics.sanitize(errorMessage(cleanupError))) : cleanupError,
        )
      }
      return {
        mcpClient: undefined,
        mcpConnection: undefined,
        status: {
          ...status,
        },
      }
    }

    const tools = result?.tools ?? []
    log.info("create() successfully created client", { key, toolCount: tools.length })
    return {
      mcpClient,
      mcpConnection,
      status,
    }
  }

  function localMcpBaseEnvironment(cmd: string, mcp: Extract<Config.Mcp, { type: "local" }>) {
    return {
      ...Env.snapshot(),
      ...(cmd === "opencorvus" ? { BUN_BE_BUN: "1" } : {}),
      ...mcp.environment,
    }
  }

  function catalogStatusProjection(s: McpState | undefined, config: Record<string, McpEntry> = {}) {
    const result: Record<string, Status> = {}

    // Include all configured MCPs from config, not just connected ones
    for (const [key, configuredMcp] of entries(config)) {
      const mcp = s ? effectiveRuntimeMcp(s, key, configuredMcp) : configuredMcp
      if (isExecutionOwnedServer(key)) {
        result[key] =
          mcp.enabled === false ? { status: "disabled", scope: "execution" } : { status: "disconnected", scope: "execution" }
        continue
      }
      if (mcp.enabled === false) {
        result[key] = { status: "disabled" }
        continue
      }
      if (!isMcpConfigured(mcp)) continue
      result[key] =
        s && s.statusIdentity[key] === mcpConfigIdentity(mcp)
          ? (s.status[key] ?? { status: "disconnected" })
          : { status: "disconnected" }
    }

    return result
  }

  export async function status() {
    return catalogStatusProjection(await state(), (await Config.get()).mcp)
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
    readonly description?: string
  }

  function catalogMetadataBindings(
    kind: "prompt" | "resource",
    serverID: string,
    definitions: readonly { name: string; description?: string }[],
  ): readonly CatalogMetadataBinding[] {
    return Object.freeze(
      projectMcpRuntimeNames({
        ownerRef: `mcp-server:${serverID}:${kind}`,
        separator: "_",
        capabilities: definitions.map((definition) => ({
          serverID,
          capabilityName: definition.name,
          value: definition,
        })),
      }).map(({ runtimeName, value }) =>
        Object.freeze({
          runtime_name: runtimeName,
          server_id: serverID,
          capability_name: value.name,
          ...(typeof value.description === "string" ? { description: value.description } : {}),
        }),
      ),
    )
  }

  export function catalogPromptBindings(
    serverID: string,
    snapshot: ScopedCapabilitySnapshot,
  ): readonly CatalogMetadataBinding[] {
    return catalogMetadataBindings("prompt", serverID, snapshot.prompt_definitions)
  }

  export function catalogResourceBindings(
    serverID: string,
    snapshot: ScopedCapabilitySnapshot,
  ): readonly CatalogMetadataBinding[] {
    return catalogMetadataBindings("resource", serverID, snapshot.resource_definitions)
  }

  export function catalogToolBindings(
    serverID: string,
    mcp: Config.Mcp,
    snapshot: ScopedCapabilitySnapshot,
  ): readonly CatalogToolBinding[] {
    return Object.freeze(
      projectMcpRuntimeNames({
        ownerRef: `mcp-server:${serverID}`,
        separator: "_",
        capabilities: snapshot.tool_definitions
          .filter((tool) => !isToolVisibilityAppOnly(tool))
          .map((tool) => ({ serverID, capabilityName: tool.name, value: tool })),
      })
        .map(({ runtimeName, value: tool }) => {
          return Object.freeze({
            runtime_name: runtimeName,
            server_id: serverID,
            tool_name: tool.name,
            config_digest: mcpConfigDigest(serverID, mcp),
            tool_digest: toolDefinitionDigest(tool),
          })
        })
        .sort((left, right) => compareCanonicalStrings(left.runtime_name, right.runtime_name)),
    )
  }

  export function runtimeToolName(serverID: string, toolName: string): string {
    return projectMcpRuntimeNames({
      ownerRef: "mcp-runtime-name",
      separator: "_",
      capabilities: [{ serverID, capabilityName: toolName, value: null }],
    })[0]!.runtimeName
  }

  /** Publish a complete config/status identity without initializing MCP state.
   * The full config participates only through an irreversible digest; discovery
   * never exposes credentials or owns staged credential settlement. */
  export async function observedCatalogSnapshot(configInput?: Config.Info): Promise<CatalogSnapshot> {
    const existing = stateSource.inspectAll().find((entry) => entry.key === Instance.directory)
    const cfg = configInput ?? (await Config.get())
    const config = (cfg.mcp ?? {}) as NonNullable<Config.Info["mcp"]>
    const observedState = existing ? await existing.state : undefined
    const statuses = catalogStatusProjection(observedState, config)
    const orderedStatuses = Object.fromEntries(
      Object.entries(statuses)
        .sort(([left], [right]) => compareCanonicalStrings(left, right))
        .map(([key, value]) => [key, Object.freeze({ ...value })]),
    )
    const toolCapabilities: Array<{
      serverID: string
      capabilityName: string
      value: { tool: MCPToolDef; configDigest: string }
    }> = []
    const inventoryRevisions: Record<string, string> = {}
    if (observedState) {
      for (const [serverID, configuredMcp] of entries(config)) {
        const mcp = effectiveRuntimeMcp(observedState, serverID, configuredMcp)
        if (!isMcpConfigured(mcp)) continue
        const connection = observedState.connections[serverID]
        if (!connection || connection.configIdentity !== mcpConfigIdentity(mcp)) continue
        const inventory = connection.capabilitySnapshot
        inventoryRevisions[serverID] = inventory.inventory_revision
        for (const tool of inventory.tool_definitions) {
          toolCapabilities.push({
            serverID,
            capabilityName: tool.name,
            value: { tool, configDigest: mcpConfigDigest(serverID, mcp) },
          })
        }
      }
    }
    const projectedTools = projectMcpRuntimeNames({
      ownerRef: "mcp-config",
      separator: "_",
      capabilities: toolCapabilities,
    })
    const orderedToolIDs = Object.freeze(projectedTools.map((entry) => entry.runtimeName))
    const toolBindings = Object.freeze(
      Object.fromEntries(
        projectedTools.map(({ runtimeName, value }) => [
          runtimeName,
          Object.freeze({
            runtime_name: runtimeName,
            server_id: toolCapabilities.find(
              (candidate) => candidate.capabilityName === value.tool.name && candidate.value.tool === value.tool,
            )!.serverID,
            tool_name: value.tool.name,
            config_digest: value.configDigest,
            tool_digest: toolDefinitionDigest(value.tool),
          }),
        ]),
      ),
    )
    const orderedInventoryRevisions = Object.freeze(
      Object.fromEntries(
        Object.entries(inventoryRevisions).sort(([left], [right]) => compareCanonicalStrings(left, right)),
      ),
    )
    const configDigest = createHash("sha256")
      .update("mcp-catalog-config-v1\0")
      .update(JSON.stringify(canonicalConfigValue(config)))
      .digest("hex")
    const provenance = existing ? "runtime_observed" : "config_only"
    const ownerRevision = createHash("sha256")
      .update("mcp-catalog-owner-v1\0")
      .update(
        JSON.stringify(
          canonicalConfigValue({
            config_digest: configDigest,
            statuses: orderedStatuses,
            tool_ids: orderedToolIDs,
            tool_bindings: toolBindings,
            inventory_revision_vector: orderedInventoryRevisions,
          }),
        ),
      )
      .digest("hex")
    return Object.freeze({
      owner_revision: ownerRevision,
      config_digest: configDigest,
      provenance,
      statuses: Object.freeze(orderedStatuses),
      tool_ids: orderedToolIDs,
      tool_bindings: toolBindings,
      inventory_revision_vector: orderedInventoryRevisions,
    })
  }

  /** Materialize one exact Tool from an immutable observed catalog binding. */
  export async function exactCatalogTool(input: {
    config: Config.Info
    binding: CatalogToolBinding
    processAuthority: ProcessAuthority
    expectedOwnerRevision?: string
  }): Promise<Tool> {
    const binding = input.binding
    if (runtimeToolName(binding.server_id, binding.tool_name) !== binding.runtime_name) {
      throw new Error(`MCP Catalog Tool binding ${binding.runtime_name} has a noncanonical runtime name.`)
    }
    const config = (input.config.mcp ?? {}) as NonNullable<Config.Info["mcp"]>
    const configured = requireMcpEntry(config, binding.server_id)
    if (!isMcpConfigured(configured) || configured.enabled === false) {
      throw new CatalogBindingStaleError([`tool_binding.${binding.runtime_name}.server_enabled`])
    }
    if (mcpConfigDigest(binding.server_id, configured) !== binding.config_digest) {
      throw new CatalogBindingStaleError([`tool_binding.${binding.runtime_name}.config_digest`])
    }
    const assertOwnerRevision = async () => {
      if (input.expectedOwnerRevision === undefined) return
      const current = await observedCatalogSnapshot(input.config)
      if (current.owner_revision !== input.expectedOwnerRevision) {
        throw new CatalogBindingStaleError(["owner_revision_vector.mcp-config"])
      }
    }
    await assertOwnerRevision()
    if (input.processAuthority.kind === "task") {
      const tool = await exactScopedCatalogTool({
        key: binding.server_id,
        mcp: configured,
        binding,
        cwd: input.processAuthority.cwd,
        globalTimeout: input.config.experimental?.mcp_timeout,
        processAuthority: input.processAuthority,
      })
      await assertOwnerRevision()
      const scopedAssertion = exactToolAssertion(tool)
      bindExactToolAssertion(tool, async () => {
        await scopedAssertion?.()
        await assertOwnerRevision()
      })
      return tool
    }
    const s = await state()
    await ensureConfiguredConnections(s, { [binding.server_id]: configured })
    const runtime = exactConnectedRuntime(s, binding.server_id, configured)
    if (!runtime) throw new Error(`MCP Catalog Tool ${binding.runtime_name} server is not connected.`)
    await refreshConnectionCapabilityInventory(
      runtime.connection,
      effectiveTimeout(runtime.mcp, input.config.experimental?.mcp_timeout),
      "tool",
    )
    const definition = runtime.connection.capabilitySnapshot.tool_definitions.find(
      (candidate) => candidate.name === binding.tool_name,
    )
    if (!definition || toolDefinitionDigest(definition) !== binding.tool_digest) {
      throw new CatalogBindingStaleError([`tool_binding.${binding.runtime_name}.tool_digest`])
    }
    const tool = convertMcpTool(
      definition,
      runtime.client,
      effectiveTimeout(runtime.mcp, input.config.experimental?.mcp_timeout),
      {
        serverID: binding.server_id,
        configDigest: binding.config_digest,
        type: configured.type,
        processAuthority: input.processAuthority,
      },
    )
    await assertOwnerRevision()
    bindExactToolAssertion(tool, async () => {
      const currentConfig = (input.config.mcp ?? {}) as NonNullable<Config.Info["mcp"]>
      const currentConfigured = requireMcpEntry(currentConfig, binding.server_id)
      if (
        !isMcpConfigured(currentConfigured) ||
        currentConfigured.enabled === false ||
        mcpConfigDigest(binding.server_id, currentConfigured) !== binding.config_digest
      ) {
        throw new CatalogBindingStaleError([`tool_binding.${binding.runtime_name}.config_digest`])
      }
      const currentState = await state()
      await ensureConfiguredConnections(currentState, { [binding.server_id]: currentConfigured })
      const currentRuntime = exactConnectedRuntime(currentState, binding.server_id, currentConfigured)
      if (!currentRuntime) {
        throw new CatalogBindingStaleError([`tool_binding.${binding.runtime_name}.server_enabled`])
      }
      await refreshConnectionCapabilityInventory(
        currentRuntime.connection,
        effectiveTimeout(currentRuntime.mcp, input.config.experimental?.mcp_timeout),
        "tool",
      )
      const currentDefinition = currentRuntime.connection.capabilitySnapshot.tool_definitions.find(
        (candidate) => candidate.name === binding.tool_name,
      )
      if (!currentDefinition || toolDefinitionDigest(currentDefinition) !== binding.tool_digest) {
        throw new CatalogBindingStaleError([`tool_binding.${binding.runtime_name}.tool_digest`])
      }
      await assertOwnerRevision()
    })
    return tool
  }

  function exactConfiguredServers(
    config: NonNullable<Config.Info["mcp"]>,
    serverIDs: readonly string[],
  ): NonNullable<Config.Info["mcp"]> {
    const selected: NonNullable<Config.Info["mcp"]> = {}
    for (const serverID of serverIDs) {
      const entry = requireMcpEntry(config, serverID)
      selected[serverID] = entry
    }
    return selected
  }

  export async function clients() {
    return state().then((state) => state.clients)
  }

  export async function connectionStats() {
    const states = await Promise.all(stateSource.inspectAll().map((entry) => entry.state))
    const connections = new Set<McpConnection>()
    let scopedConnecting = 0
    for (const project of states) {
      for (const connection of objectValues(project.connections)) connections.add(connection)
      for (const pending of project.connectionCleanupPending.values()) {
        for (const connection of pending) connections.add(connection)
      }
      for (const owner of project.scopedOwners) {
        for (const entry of owner.entries.values()) {
          if (entry.connection) connections.add(entry.connection)
          else scopedConnecting++
        }
        for (const connection of owner.cleanupPending) connections.add(connection)
      }
    }
    const connected = [...connections]
    return {
      projects: states.length,
      connected: connected.length,
      local: connected.filter((connection) => connection.type === "local").length,
      remote: connected.filter((connection) => connection.type === "remote").length,
      localStdioTransports: connected.filter((connection) => connection.type === "local" && connection.transport)
        .length,
      connecting: states.reduce(
        (total, project) => total + objectValues(project.connecting).filter(Boolean).length,
        scopedConnecting,
      ),
      failedAwaitingReconnect: states.reduce(
        (total, project) => total + objectValues(project.status).filter((status) => status.status === "failed").length,
        0,
      ),
    }
  }

  async function settledProjectConnection(name: string) {
    const cfg = await Config.getForProjectRuntime()
    const s = await state()
    const config = (cfg.mcp ?? {}) as NonNullable<Config.Info["mcp"]>
    const mcp = requireMcpEntry(config, name)
    const ownerIdentity = mcpConfigIdentity(mcp)
    const ownerGeneration = s.durableGeneration[name]
    const changed = (stage: string) =>
      new ConnectionConfigurationChangedError({
        mcpName: name,
        message: `MCP server ${JSON.stringify(name)} configuration changed ${stage}.`,
      })
    if (ownerGeneration === undefined || s.durableIdentity[name] !== ownerIdentity) {
      throw changed("before the operation started")
    }
    const assertCurrent = async (stage: string) => {
      const current = (await Config.get()).mcp?.[name]
      if (
        !current ||
        mcpConfigIdentity(current) !== ownerIdentity ||
        s.durableGeneration[name] !== ownerGeneration ||
        s.durableIdentity[name] !== ownerIdentity
      ) {
        throw changed(stage)
      }
    }
    return { cfg, s, mcp, ownerIdentity, ownerGeneration, assertCurrent }
  }

  export async function connect(name: string) {
    requireProjectConnectionOwner(name)
    const { s, mcp, ownerGeneration, ownerIdentity, assertCurrent } = await settledProjectConnection(name)
    return withRuntimeControl(s, name, async () => {
      await assertCurrent("before connection started")
      if (!isMcpConfigured(mcp)) throw mcpNotFound(name)

      const enabledMcp = { ...mcp, enabled: true } as Config.Mcp
      const identity = mcpConfigIdentity(enabledMcp)
      const ownedCleanup = [...(s.connectionCleanupPending.get(name) ?? [])].filter(
        (connection) => connection.configIdentity === identity && connection.ownerGeneration === ownerGeneration,
      )
      await Promise.all(ownedCleanup.map((connection) => settleConnectionCleanup(s, name, connection)))
      await assertCurrent("while prior cleanup was settling")
      s.runtimeConnectionOverrides[name] = {
        ownerIdentity,
        ownerGeneration,
        config: enabledMcp,
      }
      if (!s.connections[name] && !s.connecting[name] && s.statusIdentity[name] === identity) {
        s.status[name] = { status: "disconnected" }
      }
      await ensureConfiguredConnections(s, { [name]: mcp })
      await assertCurrent("while the connection was starting")
      const status = s.status[name]
      const ownsStatus = s.statusIdentity[name] === identity
      if (ownsStatus && status?.status === "needs_auth") {
        throw new AuthorizationRequiredError({ mcpName: name, message: `MCP server ${name} requires authorization` })
      }
      const connected =
        ownsStatus &&
        status?.status === "connected" &&
        s.connections[name]?.configIdentity === identity &&
        s.connections[name]?.ownerGeneration === ownerGeneration
      if (!connected) {
        const reason =
          status && "error" in status && status.error ? `: ${status.error}` : `: ${status?.status ?? "unknown"}`
        throw new Error(`MCP server ${name} did not connect${reason}`)
      }
    })
  }

  export async function disconnect(name: string) {
    requireProjectConnectionOwner(name)
    const { s, mcp, ownerGeneration, ownerIdentity, assertCurrent } = await settledProjectConnection(name)
    return withRuntimeControl(s, name, async () => {
      await assertCurrent("before disconnect started")
      const runtimeEntry = effectiveRuntimeMcp(s, name, mcp)
      const runtimeIdentity = mcpConfigIdentity(runtimeEntry)
      const pending = s.connecting[name]
      if (pending) await pending
      await assertCurrent("while the active connection was settling")
      const completed = s.connections[name]
      if (completed?.configIdentity === runtimeIdentity && completed.ownerGeneration === ownerGeneration)
        queueConnectionCleanup(s, name, completed)
      const disconnected: Status = { status: "disabled", reason: "manual_disconnect" }
      s.status[name] = disconnected
      s.statusIdentity[name] = runtimeIdentity
      const ownedConnections = [...(s.connectionCleanupPending.get(name) ?? [])].filter(
        (connection) => connection.configIdentity === runtimeIdentity && connection.ownerGeneration === ownerGeneration,
      )
      await Promise.all(ownedConnections.map((connection) => settleConnectionCleanup(s, name, connection)))
      const override = s.runtimeConnectionOverrides[name]
      if (override?.ownerIdentity === ownerIdentity && override.ownerGeneration === ownerGeneration)
        delete s.runtimeConnectionOverrides[name]
      await assertCurrent("while disconnect was settling")
      s.status[name] = disconnected
      s.statusIdentity[name] = ownerIdentity
    })
  }

  function bindProjectPrompt(s: McpState, connection: McpConnection, prompt: PromptInfo, timeout: number) {
    const clientName = connection.key
    const definition = JSON.stringify(canonicalConfigValue(prompt))
    const generation = connection.listChangeGeneration

    async function assertCurrent() {
      const currentConnection = async () =>
        exactConnectedRuntime(s, clientName, (await Config.get()).mcp?.[clientName])?.connection
      const stale = () => new CatalogBindingStaleError([`prompt_binding.${clientName}.${prompt.name}`])
      if ((await currentConnection()) !== connection) throw stale()
      if (connection.listChangeGeneration !== generation) {
        await refreshConnectionCapabilityInventory(connection, timeout, "prompt")
        if ((await currentConnection()) !== connection) throw stale()
      }
      const currentPrompt = connection.capabilitySnapshot.prompt_definitions.find((entry) => entry.name === prompt.name)
      if (JSON.stringify(canonicalConfigValue(currentPrompt)) !== definition) throw stale()
    }

    return {
      ...prompt,
      client: clientName,
      async read(args?: Record<string, string>) {
        await assertCurrent()
        try {
          return await connection.client.getPrompt({ name: prompt.name, arguments: args }, mcpRequestOptions(timeout))
        } catch (error) {
          log.error("failed to get prompt from MCP server", {
            clientName,
            promptName: prompt.name,
            error: errorMessage(error),
          })
          throw error
        } finally {
          await assertCurrent()
        }
      },
    }
  }

  async function promptsForConfig(config: NonNullable<Config.Info["mcp"]>, defaultTimeout: number | undefined) {
    const s = await state()
    await ensureConfiguredConnections(s, config)
    const clientsSnapshot = await clients()

    const inventories = (
      await Promise.all(
        entries(clientsSnapshot).map(async ([clientName, client]) => {
          const runtime = exactConnectedRuntime(s, clientName, config[clientName])
          if (!runtime || runtime.client !== client) return []
          const timeout = effectiveTimeout(runtime.mcp, defaultTimeout)
          const values = await fetchPromptsForClient(s, clientName, client, timeout, runtime.connection)
          if (exactConnectedRuntime(s, clientName, config[clientName])?.connection !== runtime.connection) return []
          return values.map((prompt) => ({
            serverID: clientName,
            capabilityName: prompt.name,
            value: bindProjectPrompt(s, runtime.connection, prompt, timeout),
          }))
        }),
      )
    ).flat()
    return Object.fromEntries(
      projectMcpRuntimeNames({ ownerRef: "mcp-config", separator: ":", capabilities: inventories }).map(
        ({ runtimeName, value }) => [runtimeName, value],
      ),
    )
  }

  export async function prompts(configSnapshot?: Config.Info) {
    const cfg = configSnapshot ?? (await Config.getForProjectRuntime())
    return promptsForConfig((cfg.mcp ?? {}) as NonNullable<Config.Info["mcp"]>, cfg.experimental?.mcp_timeout)
  }

  export async function promptsForServers(configSnapshot: Config.Info, serverIDs: readonly string[]) {
    return promptsForConfig(
      exactConfiguredServers((configSnapshot.mcp ?? {}) as NonNullable<Config.Info["mcp"]>, serverIDs),
      configSnapshot.experimental?.mcp_timeout,
    )
  }

  async function resourcesForConfig(config: NonNullable<Config.Info["mcp"]>, defaultTimeout: number | undefined) {
    const s = await state()
    await ensureConfiguredConnections(s, config)
    const clientsSnapshot = await clients()

    const result = Object.fromEntries(
      (
        await Promise.all(
          entries(clientsSnapshot).map(async ([clientName, client]) => {
            const runtime = exactConnectedRuntime(s, clientName, config[clientName])
            if (!runtime || runtime.client !== client) return []
            const timeout = effectiveTimeout(runtime.mcp, defaultTimeout)
            const values = await fetchResourcesForClient(s, clientName, client, timeout, runtime.connection)
            if (exactConnectedRuntime(s, clientName, config[clientName])?.connection !== runtime.connection) return []
            return values.map((resource) => {
              const encodedClientName = Buffer.from(clientName, "utf8").toString("base64url")
              const encodedResourceURI = Buffer.from(resource.uri, "utf8").toString("base64url")
              return [
                `client:${encodedClientName}:uri:${encodedResourceURI}`,
                { ...resource, client: clientName },
              ] as const
            })
          }),
        )
      ).flat(),
    ) as Record<string, ResourceInfo & { client: string }>

    return result
  }

  export async function resources() {
    const cfg = await Config.getForProjectRuntime()
    return resourcesForConfig((cfg.mcp ?? {}) as NonNullable<Config.Info["mcp"]>, cfg.experimental?.mcp_timeout)
  }

  export async function resourcesForServers(configSnapshot: Config.Info, serverIDs: readonly string[]) {
    return resourcesForConfig(
      exactConfiguredServers((configSnapshot.mcp ?? {}) as NonNullable<Config.Info["mcp"]>, serverIDs),
      configSnapshot.experimental?.mcp_timeout,
    )
  }

  export async function readResource(clientName: string, resourceUri: string) {
    const cfg = await Config.getForProjectRuntime()
    const s = await state()
    const runtime = exactConnectedRuntime(s, clientName, cfg.mcp?.[clientName])

    if (!runtime) {
      log.warn("client not found for resource", {
        clientName: clientName,
      })
      throw mcpNotFound(clientName)
    }

    try {
      return await runtime.client.readResource(
        {
          uri: resourceUri,
        },
        mcpRequestOptions(effectiveTimeout(runtime.mcp, cfg.experimental?.mcp_timeout)),
      )
    } catch (error) {
      log.error("failed to read resource from MCP server", {
        clientName: clientName,
        resourceUri: resourceUri,
        error: errorMessage(error),
      })
      throw error
    }
  }

  export async function withAppClient<T>(
    input: { serverID: string; configDigest: string },
    run: (client: MCPClient, timeout: number) => Promise<T>,
  ): Promise<T> {
    const cfg = await Config.get()
    const config = (cfg.mcp ?? {}) as NonNullable<Config.Info["mcp"]>
    const entry = requireMcpEntry(config, input.serverID)
    const s = await state()
    const runtimeEntry = effectiveRuntimeMcp(s, input.serverID, entry)
    if (!isMcpConfigured(runtimeEntry) || runtimeEntry.enabled === false) {
      throw new Error(`MCP App server ${input.serverID} is not enabled`)
    }
    const currentDigest = mcpConfigDigest(input.serverID, runtimeEntry)
    if (currentDigest !== input.configDigest) {
      throw new Error(`MCP App server ${input.serverID} configuration changed after the artifact was created`)
    }
    await ensureConfiguredConnections(s, { [input.serverID]: entry })
    const currentConfig = await Config.get()
    const currentEntry = requireMcpEntry((currentConfig.mcp ?? {}) as NonNullable<Config.Info["mcp"]>, input.serverID)
    const runtime = exactConnectedRuntime(s, input.serverID, currentEntry)
    if (!runtime) {
      throw new Error(`MCP App server ${input.serverID} is not connected`)
    }
    if (mcpConfigDigest(input.serverID, runtime.mcp) !== input.configDigest) {
      throw new Error(`MCP App server ${input.serverID} configuration changed after the artifact was created`)
    }
    return run(runtime.client, effectiveTimeout(runtime.mcp, currentConfig.experimental?.mcp_timeout))
  }

  /**
   * Start OAuth authentication flow for an MCP server.
   * Returns the authorization URL that should be opened in a browser.
   */
  export namespace TestHooks {
    export function runtimeConfigIdentity(mcp: Config.Mcp): string {
      return mcpConfigIdentity(mcp)
    }

    export function catalogConfigDigest(serverID: string, mcp: Config.Mcp): string {
      return mcpConfigDigest(serverID, mcp)
    }

    export async function collectToolDefinitionPages(
      list: (cursor: string | undefined) => Promise<{ tools: MCPToolDef[]; nextCursor?: string }>,
    ): Promise<MCPToolDef[]> {
      return collectMcpToolDefinitionPages(list)
    }

    export async function rethrowRejectedOAuthCallback(input: {
      authKey: string
      revision: McpAuth.Revision
      callbackError: Error
    }): Promise<never> {
      return throwRejectedOAuthCallback(input.authKey, input.revision, input.callbackError)
    }

    export function oauthFinishJoinCount(mcpName: string, oauthState: string): number {
      return pendingOAuthFinishes.get(oauthFinishKey(mcpAuthKey(mcpName), oauthState))?.joiners ?? 0
    }

    export function oauthFinishInFlight(mcpName: string, oauthState: string): boolean {
      return pendingOAuthFinishes.has(oauthFinishKey(mcpAuthKey(mcpName), oauthState))
    }

    export function setOAuthFinishingLeaseTiming(input: { durationMs: number; renewIntervalMs: number }): () => void {
      if (input.durationMs <= 0 || input.renewIntervalMs <= 0 || input.renewIntervalMs >= input.durationMs) {
        throw new Error("OAuth finishing lease timing requires 0 < renewIntervalMs < durationMs")
      }
      const previous = {
        durationMs: oauthFinishingLeaseDurationMs,
        renewIntervalMs: oauthFinishingRenewIntervalMs,
      }
      oauthFinishingLeaseDurationMs = input.durationMs
      oauthFinishingRenewIntervalMs = input.renewIntervalMs
      return () => {
        oauthFinishingLeaseDurationMs = previous.durationMs
        oauthFinishingRenewIntervalMs = previous.renewIntervalMs
      }
    }

    export function setAfterOAuthCallbackScopeResolution(hook: (() => Promise<void>) | undefined): void {
      afterOAuthCallbackScopeResolutionForTest = hook
    }

    export function setAfterStaticConfigureRuntimeAdmission(hook: (() => Promise<void>) | undefined): void {
      afterStaticConfigureRuntimeAdmissionForTest = hook
    }
  }

  async function startAuthFlow(
    mcpName: string,
    pendingPolicy: "supersede" | "reject" = "supersede",
    pageLocale?: OAuthPageLocale,
  ): Promise<{ authorizationUrl: string; flow?: PendingOAuthFlow }> {
    const { cfg, s, mcp: mcpConfig, ownerGeneration, ownerIdentity, assertCurrent: assertCurrentOAuthOwner } =
      await settledProjectConnection(mcpName)

    if (!isMcpConfigured(mcpConfig)) {
      throw new Error(`MCP server ${mcpName} is disabled or missing configuration`)
    }

    if (mcpConfig.type !== "remote") {
      throw new Error(`MCP server ${mcpName} is not a remote server`)
    }

    if (mcpConfig.oauth === false) {
      throw new Error(`MCP server ${mcpName} has OAuth explicitly disabled`)
    }
    await Promise.all(
      [...(s.connectionCleanupPending.get(mcpName) ?? [])].map((connection) =>
        settleConnectionCleanup(s, mcpName, connection),
      ),
    )
    await assertCurrentOAuthOwner("while OAuth cleanup was settling")
    const authTimeout = effectiveTimeout(mcpConfig, cfg.experimental?.mcp_timeout)

    // Connection preflight is read/refresh-only. A currently usable token may
    // satisfy the explicit auth request without opening a browser; once it
    // reports auth is needed, the separately constructed authorization
    // provider below cannot expose that old token/client pair to the new flow.
    const preflight = await add(mcpName, mcpConfig)
    await assertCurrentOAuthOwner("after OAuth connection preflight")
    if (preflight.status[mcpName]?.status === "connected") return { authorizationUrl: "" }

    // Join or own the one authenticated callback broker for this data root.
    // Flow ownership remains exclusively in the durable credential store.
    const callbackBinding = await McpOAuthCallback.ensureRunning()
    await assertCurrentOAuthOwner("while the OAuth callback server was starting")

    // Generate and store a cryptographically secure state parameter BEFORE creating the provider
    // The SDK will call provider.state() to read this value
    const stateNonce = Array.from(crypto.getRandomValues(new Uint8Array(32)))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("")
    const oauthState = pageLocale ? `${pageLocale}.${stateNonce}` : stateNonce
    const correlationID = crypto.randomUUID()
    const authKey = mcpAuthKey(mcpName)
    const flowKey = oauthFlowKey(authKey)
    const previousFlow = pendingOAuthFlows.get(flowKey)
    if (pendingPolicy === "supersede") {
      if (previousFlow) McpOAuthCallback.cancelPending(authKey)
      pendingOAuthFlows.delete(flowKey)
    }
    await assertCredentialIdentity(mcpName, mcpConfig)
    const oauthConfig = typeof mcpConfig.oauth === "object" ? mcpConfig.oauth : undefined
    const oauthProviderConfig = {
      clientId: oauthConfig?.clientId,
      clientSecret: oauthConfig?.clientSecret,
      scope: oauthConfig?.scope,
      issuer: oauthConfig?.issuer,
    }
    const credentialIdentity = McpOAuthProvider.credentialIdentity(mcpConfig.url, oauthProviderConfig)
    // Revoking the previous flow and establishing this one's lease is one
    // store write, so no competitor can read the superseded generation as
    // current in between. The lease carries the server identity from the
    // start: a bare entry with no serverUrl sits in credential
    // reconciliation's stale class, and any concurrent project-config commit
    // would collect it out from under the flow.
    const authRevision = await withConfigAdmission(() =>
      McpAuth.beginCredentialLease(
        authKey,
        mcpConfig.url,
        credentialIdentity,
        () => admitCredentialRuntimeDefinition(mcpName, mcpConfig, ownerIdentity),
        pendingPolicy,
      ),
    )
    await McpAuth.updateOAuthState(
      authKey,
      oauthState,
      authRevision,
      mcpConfig.url,
      credentialIdentity,
      callbackBinding.generation,
      callbackBinding.redirectUrl,
    )
    try {
      await assertCurrentOAuthOwner("while OAuth state was being prepared")
      await McpOAuthCallback.assertCurrent(callbackBinding)
    } catch (ownerError) {
      try {
        await McpAuth.clearOAuthStateIfOwned(authKey, authRevision)
      } catch (cleanupError) {
        throw new AggregateError(
          [ownerError, cleanupError],
          `MCP server ${mcpName} OAuth ownership and state cleanup failed`,
        )
      }
      throw ownerError
    }

    // Create a new auth provider for this flow
    // OAuth config is optional - if not provided, we'll use auto-discovery
    let capturedUrl: URL | undefined
    const authProvider = new McpOAuthProvider(
      mcpName,
      authKey,
      mcpConfig.url,
      oauthProviderConfig,
      "authorization",
      callbackBinding,
      {
        onRedirect: async (url) => {
          capturedUrl = url
        },
      },
      authRevision,
      async () => {
        await admitCredentialRuntimeDefinition(mcpName, mcpConfig, ownerIdentity)
        await McpOAuthCallback.assertCurrent(callbackBinding)
      },
      oauthState,
      correlationID,
    )

    const { transport } = createRemoteTransport(mcpConfig, authProvider, mcpFetchRequestInit(authTimeout))
    let client: Client | undefined
    let retainOAuthState = false
    let businessResult: { authorizationUrl: string; flow?: PendingOAuthFlow } | undefined
    let businessError: unknown

    // Try to connect - this will trigger the OAuth flow
    try {
      client = new Client({
        name: "opencorvus",
        version: Installation.VERSION,
      })
      await client.connect(transport, mcpRequestOptions(authTimeout))
      await assertCurrentOAuthOwner("before the OAuth probe result was published")
      // If we get here, we're already authenticated
      businessResult = { authorizationUrl: "" }
    } catch (error) {
      if (error instanceof UnauthorizedError && capturedUrl) {
        try {
          await assertCurrentOAuthOwner("before the OAuth authorization flow was published")
          if ((await McpAuth.revision(authKey)) !== authRevision) {
            throw new Error(`MCP auth lease was revoked: ${authKey}`)
          }
          pendingOAuthFlows.set(flowKey, {
            root: Global.Path.root,
            authKey,
            state: oauthState,
            revision: authRevision,
            correlationID,
            serverUrl: mcpConfig.url,
            credentialIdentity,
            callbackBinding,
          })
          retainOAuthState = true
          businessResult = {
            authorizationUrl: capturedUrl.toString(),
            flow: {
              root: Global.Path.root,
              authKey,
              state: oauthState,
              revision: authRevision,
              correlationID,
              serverUrl: mcpConfig.url,
              credentialIdentity,
              callbackBinding,
            },
          }
        } catch (ownerError) {
          businessError = ownerError
        }
      } else {
        businessError = error
      }
    }

    let authStateCleanupError: unknown
    if (!retainOAuthState) {
      try {
        if (pendingOAuthFlows.get(flowKey)?.revision === authRevision) pendingOAuthFlows.delete(flowKey)
        await McpAuth.clearOAuthStateIfOwned(authKey, authRevision)
      } catch (error) {
        authStateCleanupError = error
      }
    }
    try {
      await closeClientAndTransport(mcpName, client, transport)
    } catch (cleanupError) {
      const cleanup = cleanupConnection(mcpName, mcpConfig, client, transport)
      cleanup.ownerGeneration = ownerGeneration
      queueConnectionCleanup(s, mcpName, cleanup)
      log.warn("OAuth probe cleanup remains pending", {
        mcpName,
        error: errorMessage(cleanupError),
      })
    }
    if (businessResult && !businessError) {
      try {
        await assertCurrentOAuthOwner("before the OAuth result returned")
        if (retainOAuthState) {
          const pending = pendingOAuthFlows.get(flowKey)
          if (
            (await McpAuth.revision(authKey)) !== authRevision ||
            pending?.revision !== authRevision ||
            pending.state !== oauthState
          ) {
            throw new Error(`MCP auth lease was revoked: ${authKey}`)
          }
        }
      } catch (ownerError) {
        businessError = ownerError
        if (retainOAuthState) {
          const pending = pendingOAuthFlows.get(flowKey)
          if (pending?.revision === authRevision && pending.state === oauthState) {
            pendingOAuthFlows.delete(flowKey)
            McpOAuthCallback.cancelPending(authKey)
          }
          try {
            await McpAuth.clearOAuthStateIfOwned(authKey, authRevision)
          } catch (cleanupError) {
            authStateCleanupError = cleanupError
          }
          retainOAuthState = false
        }
      }
    }
    if (businessError && authStateCleanupError) {
      throw new AggregateError(
        [businessError, authStateCleanupError],
        `MCP server ${mcpName} OAuth startup and state cleanup failed`,
      )
    }
    if (businessError) throw businessError
    if (authStateCleanupError) throw authStateCleanupError
    return businessResult!
  }

  export async function startAuth(mcpName: string, pageLocale?: OAuthPageLocale): Promise<{ authorizationUrl: string }> {
    const result = await startAuthFlow(mcpName, "supersede", pageLocale)
    return { authorizationUrl: result.authorizationUrl }
  }

  export async function debugAuthProbe(mcpName: string): Promise<{
    status: "already_authenticated" | "authorization_required"
    clientInformation?: { client_id: string }
  }> {
    const result = await startAuthFlow(mcpName, "reject")
    if (!result.flow) return { status: "already_authenticated" }
    const flow = result.flow
    try {
      const entry = await McpAuth.get(flow.authKey)
      const configuredClientID = McpOAuthProvider.parseCredentialIdentity(flow.credentialIdentity).config.clientId
      const clientID = configuredClientID ?? entry?.clientInfo?.clientId
      return {
        status: "authorization_required",
        ...(clientID ? { clientInformation: { client_id: clientID } } : {}),
      }
    } finally {
      const local = pendingOAuthFlows.get(oauthFlowKey(flow.authKey, flow.root))
      if (local?.state === flow.state && local.revision === flow.revision) {
        pendingOAuthFlows.delete(oauthFlowKey(flow.authKey, flow.root))
      }
      await McpAuth.retireCredentialLeaseIfOwned(flow.authKey, flow.revision)
    }
  }

  /**
   * Complete OAuth authentication after user authorizes in browser.
   * Opens the browser and waits for callback.
   */
  export async function authenticate(mcpName: string): Promise<Status> {
    const { authorizationUrl, flow } = await startAuthFlow(mcpName)

    if (!authorizationUrl) {
      // Already authenticated
      const s = await state()
      return s.status[mcpName] ?? { status: "connected" }
    }

    // Get the state that was already generated and stored in startAuth()
    const authKey = mcpAuthKey(mcpName)
    if (!flow) {
      throw new Error("OAuth state not found - this should not happen")
    }
    const oauthState = flow.state

    // The SDK has already added the state parameter to the authorization URL
    // We just need to open the browser
    log.info(
      "opening browser for oauth",
      oauthAuthorizationLogFields({
        mcpName,
        authorizationUrl,
        correlationID: flow.correlationID,
      }),
    )

    // Register the callback BEFORE opening the browser to avoid race condition
    // when the IdP has an active SSO session and redirects immediately
    // Register under the project-scoped auth key so same-name MCP servers
    // in different active projects keep independent callback ownership.
    const callbackSettlement = McpOAuthCallback.waitForCallbackSettlement(oauthState, authKey, flow.correlationID)

    try {
      const subprocess = await open(authorizationUrl)
      // The open package spawns a detached process and returns immediately.
      // We need to listen for errors which fire asynchronously:
      // - "error" event: command not found (ENOENT)
      // - "exit" with non-zero code: command exists but failed (e.g., no display)
      await new Promise<void>((resolve, reject) => {
        // Give the process a moment to fail if it's going to
        const timeout = setTimeout(() => resolve(), 500)
        subprocess.on("error", (error) => {
          clearTimeout(timeout)
          reject(error)
        })
        subprocess.on("exit", (code) => {
          if (code !== null && code !== 0) {
            clearTimeout(timeout)
            reject(new Error(`Browser open failed with exit code ${code}`))
          }
        })
      })
    } catch (error) {
      // Browser opening failed (e.g., in remote/headless sessions like SSH, devcontainers)
      // Emit event so CLI can display the URL for manual opening
      log.warn("failed to open browser, user must open URL manually", { mcpName, error })
      Bus.publishOwned(BrowserOpenFailed, { mcpName, url: authorizationUrl })
    }

    // Wait for callback using the already-registered promise
    const callback = await callbackSettlement
    if (callback.status === "rejected") {
      // A flow this caller abandoned must not leave a spendable state behind.
      // Every other exit from this function clears it; the settlement failure
      // path did not, which left a live acceptance window with no waiter.
      return throwRejectedOAuthCallback(authKey, flow.revision, callback.error)
    }

    return callback.result
  }

  async function throwRejectedOAuthCallback(
    authKey: string,
    revision: McpAuth.Revision,
    callbackError: Error,
  ): Promise<never> {
    try {
      await McpAuth.clearOAuthStateIfOwned(authKey, revision)
    } catch (cleanupError) {
      throw new AggregateError(
        [callbackError, cleanupError],
        `MCP OAuth callback failed and state cleanup also failed for ${authKey}`,
        { cause: callbackError },
      )
    }
    throw callbackError
  }

  function statusFromOAuthTerminal(terminal: McpAuth.OAuthCallbackTerminal): Status {
    if (terminal.outcome === "connected") return { status: "connected" }
    throw new Error(McpAuth.oauthCallbackTerminalMessage(terminal.outcome))
  }

  async function waitForDurableOAuthTerminal(
    authKey: string,
    oauthState: string,
    expectedRevision: McpAuth.Revision,
  ): Promise<Status> {
    for (;;) {
      const terminal = await McpAuth.getOAuthCallbackTerminal(authKey, oauthState)
      if (terminal) return statusFromOAuthTerminal(terminal)
      const entry = await McpAuth.get(authKey)
      const finishing = entry?.oauthFinishing
      if (!entry || entry.revision !== expectedRevision || finishing?.oauthState !== oauthState) {
        const settled = await McpAuth.getOAuthCallbackTerminal(authKey, oauthState)
        if (settled) return statusFromOAuthTerminal(settled)
        throw new OAuthStateError({
          mcpName: McpAuth.parseScopedKey(authKey)?.mcpName ?? authKey,
          message: "OAuth finish is no longer durably owned",
        })
      }
      if (finishing.leaseExpiresAt <= Date.now()) {
        const settled = await McpAuth.settleExpiredOAuthFinishing(authKey, oauthState, expectedRevision)
        if (settled) return statusFromOAuthTerminal(settled)
      }
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(100, Math.max(1, finishing.leaseExpiresAt - Date.now()))),
      )
    }
  }

  /**
   * One project's durable owner of OAuth flows.
   *
   * A callback can arrive with no caller waiting for it in this process: the
   * waiter timed out, its flow was cancelled and re-minted, or the listener
   * outlived the `authenticate` call that started it. None of that makes the
   * callback forged, and every fact the completion needs is durable. Admission
   * is single-use inside the credential store, so a duplicate callback cannot
   * redeem the same authorization code twice.
   */
  function durableFlowAuthority(directory: string, projectID: string): McpOAuthCallback.CallbackAuthority {
    const resolutions = new WeakMap<CallbackResolution, OAuthTerminalClaim>()

    async function inProject<R>(label: string, fn: () => Promise<R>): Promise<R> {
      try {
        return await runWithInitializedIndependentProject({ directory, fn })
      } catch (error) {
        throw new Error(`Cannot ${label} for project ${directory}`, { cause: error })
      }
    }

    return {
      async resolveState(oauthState) {
        // Register before the first durable read. A finish that starts and
        // completes while resolution is suspended publishes its exact Promise
        // into this callback-owned receipt, so later map cleanup cannot erase
        // the answer from a contender that was already in flight.
        const claim = registerOAuthTerminalClaim(projectID, oauthState)
        try {
          const resolution = await inProject("resolve the OAuth callback's flow", async () => {
            await state()
            const existingFinish = capturedOAuthFinish(claim)
            if (existingFinish) {
              const entry = await McpAuth.get(McpAuth.scopedKey({ projectID, mcpName: existingFinish.mcpName }))
              if (!entry?.revision) return undefined
              return { mcpName: existingFinish.mcpName, phase: "finishing" as const, revision: entry.revision }
            }
            const prefix = McpAuth.projectScopePrefix(projectID)
            const entries = Object.entries(await McpAuth.all())
            const concurrentFinish = capturedOAuthFinish(claim)
            if (concurrentFinish) {
              const entry = await McpAuth.get(McpAuth.scopedKey({ projectID, mcpName: concurrentFinish.mcpName }))
              if (!entry?.revision) return undefined
              return { mcpName: concurrentFinish.mcpName, phase: "finishing" as const, revision: entry.revision }
            }
            for (const [authKey, entry] of entries) {
              if (!authKey.startsWith(prefix)) continue
              if (entry.oauthState === oauthState) {
                if (!entry.revision) continue
                return { mcpName: authKey.slice(prefix.length), phase: "pending" as const, revision: entry.revision }
              }
              if (entry.oauthFinishing?.oauthState === oauthState) {
                if (!entry.revision) continue
                return { mcpName: authKey.slice(prefix.length), phase: "finishing" as const, revision: entry.revision }
              }
            }
            const finishAfterRead = capturedOAuthFinish(claim)
            if (!finishAfterRead) return undefined
            const entry = await McpAuth.get(McpAuth.scopedKey({ projectID, mcpName: finishAfterRead.mcpName }))
            return entry?.revision
              ? { mcpName: finishAfterRead.mcpName, phase: "finishing" as const, revision: entry.revision }
              : undefined
          })
          if (!resolution) {
            releaseOAuthTerminalClaim(claim)
            return undefined
          }
          resolutions.set(resolution, claim)
          return resolution
        } catch (error) {
          releaseOAuthTerminalClaim(claim)
          throw error
        }
      },
      async finish(input) {
        const claim = resolutions.get(input.resolution)
        if (!claim) throw new Error("OAuth callback resolution is no longer owned")
        try {
          if (claim.finish) {
            const current = pendingOAuthFinishes.get(
              oauthFinishKey(McpAuth.scopedKey({ projectID, mcpName: claim.finish.mcpName }), input.oauthState),
            )
            if (current?.operation === claim.finish.operation) current.joiners++
            return await claim.finish.operation
          }
          try {
            return await inProject("finish the OAuth flow", () =>
              finishAuthCallbackWithClaim(input.resolution.mcpName, input.authorizationCode, input.oauthState, claim),
            )
          } catch (error) {
            const terminal = await McpAuth.getOAuthCallbackTerminal(
              McpAuth.scopedKey({ projectID, mcpName: input.resolution.mcpName }),
              input.oauthState,
            )
            if (terminal) return statusFromOAuthTerminal(terminal)
            throw error
          }
        } finally {
          releaseOAuthTerminalClaim(claim)
        }
      },
      async joinFinish(input) {
        const claim = resolutions.get(input.resolution)
        if (!claim) throw new Error("OAuth callback resolution is no longer owned")
        try {
          if (claim.finish) {
            const current = pendingOAuthFinishes.get(
              oauthFinishKey(McpAuth.scopedKey({ projectID, mcpName: claim.finish.mcpName }), input.oauthState),
            )
            if (current?.operation === claim.finish.operation) current.joiners++
            return await claim.finish.operation
          }
          try {
            return await inProject("join the durable OAuth finish", () =>
              waitForDurableOAuthTerminal(
                McpAuth.scopedKey({ projectID, mcpName: input.resolution.mcpName }),
                input.oauthState,
                input.resolution.revision,
              ),
            )
          } catch (error) {
            const terminal = await McpAuth.getOAuthCallbackTerminal(
              McpAuth.scopedKey({ projectID, mcpName: input.resolution.mcpName }),
              input.oauthState,
            )
            if (terminal) return statusFromOAuthTerminal(terminal)
            throw error
          }
        } finally {
          releaseOAuthTerminalClaim(claim)
        }
      },
      async abandon(input) {
        const claim = resolutions.get(input.resolution)
        if (!claim) throw new Error("OAuth callback resolution is no longer owned")
        try {
          if (claim.finish) {
            const current = pendingOAuthFinishes.get(
              oauthFinishKey(McpAuth.scopedKey({ projectID, mcpName: claim.finish.mcpName }), input.oauthState),
            )
            if (current?.operation === claim.finish.operation) current.joiners++
            return { outcome: "joined", status: await claim.finish.operation }
          }
          return await inProject("terminalize the rejected OAuth flow", () =>
            abandonAuthCallback(input.resolution.mcpName, input.oauthState, input.outcome, claim),
          )
        } finally {
          releaseOAuthTerminalClaim(claim)
        }
      },
    }
  }

  export async function resolveOAuthCallbackOwner(oauthState: string, callbackGeneration: string) {
    let scope = await McpAuth.findOAuthState(oauthState, callbackGeneration)
    if (!scope) {
      for (const finish of pendingOAuthFinishes.values()) {
        if (finish.root !== Global.Path.root || finish.oauthState !== oauthState) continue
        const parsed = McpAuth.parseScopedKey(finish.authKey)
        const entry = await McpAuth.get(finish.authKey)
        if (!parsed || entry?.callbackGeneration !== callbackGeneration) continue
        scope = { authKey: finish.authKey, ...parsed, phase: "finishing", entry }
        break
      }
    }
    if (!scope) {
      const terminal = await McpAuth.findOAuthCallbackTerminal(oauthState, callbackGeneration)
      return terminal ? { terminal } : undefined
    }
    const capturedRevision = scope.entry.revision
    if (!capturedRevision) return undefined
    const capturedFinishingOwnerID =
      scope.entry.oauthFinishing?.oauthState === oauthState ? scope.entry.oauthFinishing.ownerID : undefined
    await afterOAuthCallbackScopeResolutionForTest?.()
    const project = Database.runOutsideContext(() => Project.get(scope.projectID))
    if (!project) {
      const terminal = await McpAuth.revokeOAuthOccurrenceIfOwned(
        scope.authKey,
        oauthState,
        capturedRevision,
        capturedFinishingOwnerID,
      )
      return terminal ? { terminal } : undefined
    }
    const authority = durableFlowAuthority(project.worktree, project.id)
    const resolution = await authority.resolveState(oauthState)
    if (!resolution) {
      const terminal = await McpAuth.findOAuthCallbackTerminal(oauthState, callbackGeneration)
      return terminal ? { terminal } : undefined
    }
    return {
      authority,
      resolution,
      mcpName: resolution.mcpName,
      phase: resolution.phase,
    }
  }

  async function abandonAuthCallback(
    mcpName: string,
    oauthState: string,
    outcome: "provider_rejected" | "missing_code",
    claim: OAuthTerminalClaim,
  ): Promise<
    | { outcome: "abandoned" }
    | { outcome: "joined"; status: Status }
    | { outcome: "terminal"; terminal: McpAuth.OAuthCallbackTerminal }
  > {
    const authKey = mcpAuthKey(mcpName)
    const joinWinner = () => {
      const finish = claim.finish
      if (!finish) return undefined
      const current = pendingOAuthFinishes.get(oauthFinishKey(authKey, oauthState))
      if (current?.operation === finish.operation) current.joiners++
      return finish.operation.then((status) => ({ outcome: "joined" as const, status }))
    }
    const existingWinner = joinWinner()
    if (existingWinner) return existingWinner

    const localOwner = pendingOAuthFlows.get(oauthFlowKey(authKey))
    const durable = await McpAuth.get(authKey)
    const settled = durable?.oauthCallbackTerminals?.[oauthState]
    if (settled) return { outcome: "terminal", terminal: settled }
    if (!durable?.revision || durable.oauthState !== oauthState) {
      const concurrentWinner = joinWinner()
      if (concurrentWinner) return concurrentWinner
      const finishingRevision = durable?.revision
      if (finishingRevision && durable.oauthFinishing?.oauthState === oauthState) {
        try {
          return {
            outcome: "joined",
            status: await waitForDurableOAuthTerminal(authKey, oauthState, finishingRevision),
          }
        } catch (error) {
          const terminal = await McpAuth.getOAuthCallbackTerminal(authKey, oauthState)
          if (terminal) return { outcome: "terminal", terminal }
          throw error
        }
      }
      throw new OAuthStateError({
        mcpName,
        message: "OAuth state is not current - it was already used, superseded, or never issued",
      })
    }
    const abandoned = await McpAuth.abandonOAuthState(authKey, oauthState, durable.revision, outcome)
    if (!abandoned) {
      // resolveState and durable abandon are necessarily separated by awaits.
      // A code callback can create and spend the canonical finish between
      // them. Losing that terminal admission is not a rejection: join the
      // exact in-process winner and publish its one outcome.
      const concurrentWinner = joinWinner()
      if (concurrentWinner) return concurrentWinner
      const current = await McpAuth.get(authKey)
      const terminal = current?.oauthCallbackTerminals?.[oauthState]
      if (terminal) return { outcome: "terminal", terminal }
      if (current?.revision && current.oauthFinishing?.oauthState === oauthState) {
        try {
          return {
            outcome: "joined",
            status: await waitForDurableOAuthTerminal(authKey, oauthState, current.revision),
          }
        } catch (error) {
          const settledTerminal = await McpAuth.getOAuthCallbackTerminal(authKey, oauthState)
          if (settledTerminal) return { outcome: "terminal", terminal: settledTerminal }
          throw error
        }
      }
      if (pendingOAuthFlows.get(oauthFlowKey(authKey)) === localOwner) pendingOAuthFlows.delete(oauthFlowKey(authKey))
      throw new OAuthStateError({
        mcpName,
        message: "OAuth state is not current - it was already used, superseded, or never issued",
      })
    }
    if (pendingOAuthFlows.get(oauthFlowKey(authKey)) === localOwner) pendingOAuthFlows.delete(oauthFlowKey(authKey))
    return { outcome: "abandoned" }
  }

  /**
   * Rebuild a flow owner from the durable credential entry.
   *
   * The flow's facts — its OAuth state, its PKCE verifier and its lease
   * generation — are all durable; only the in-process owner record is not. A
   * process restart between authorize and callback therefore used to reject a
   * completion whose every durable fact matched. The rebuilt owner carries the
   * durable lease generation, so all of its writes stay exactly as fenced as
   * the original flow's.
   */
  async function rebuildPendingOAuthFlowFromDurableFacts(authKey: string): Promise<PendingOAuthFlow | undefined> {
    const entry = await McpAuth.get(authKey)
    if (
      !entry?.oauthState ||
      !entry.codeVerifier ||
      !entry.revision ||
      !entry.serverUrl ||
      !entry.credentialIdentity ||
      !entry.callbackGeneration ||
      !entry.callbackRedirectUrl
    )
      return undefined
    return {
      root: Global.Path.root,
      authKey,
      state: entry.oauthState,
      revision: entry.revision,
      correlationID: crypto.randomUUID(),
      serverUrl: entry.serverUrl,
      credentialIdentity: entry.credentialIdentity,
      callbackBinding: {
        generation: entry.callbackGeneration,
        redirectUrl: entry.callbackRedirectUrl,
      },
    }
  }

  async function resolveOAuthStateOwner(
    mcpName: string,
    authKey: string,
    oauthState: string,
  ): Promise<PendingOAuthFlow> {
    let owner = pendingOAuthFlows.get(oauthFlowKey(authKey))
    if (owner && owner.state !== oauthState) {
      // A stale in-memory owner must not veto the durable fact another
      // process minted since: if the durable state matches the callback, the
      // durable flow is the current one and the local record is dropped.
      const rebuilt = await rebuildPendingOAuthFlowFromDurableFacts(authKey)
      if (rebuilt?.state === oauthState) {
        if (pendingOAuthFlows.get(oauthFlowKey(authKey)) === owner) pendingOAuthFlows.delete(oauthFlowKey(authKey))
        owner = rebuilt
      }
    }
    owner ??= await rebuildPendingOAuthFlowFromDurableFacts(authKey)
    if (!owner) {
      throw new OAuthStateError({ mcpName, message: "OAuth flow is no longer current" })
    }
    if (owner.state !== oauthState) {
      throw new OAuthStateError({ mcpName, message: "OAuth state mismatch - potential CSRF attack" })
    }
    return owner
  }

  async function assertCurrentOAuthFlowIdentity(
    mcpName: string,
    authKey: string,
    owner: PendingOAuthFlow,
  ): Promise<RemoteMcpConfig> {
    const current = (await Config.get()).mcp?.[mcpName]
    if (
      isMcpConfigured(current) &&
      current.type === "remote" &&
      current.url === owner.serverUrl &&
      configuredCredentialIdentity(current) === owner.credentialIdentity
    ) {
      return current
    }

    const terminal = await McpAuth.revokeOAuthOccurrenceIfOwned(
      authKey,
      owner.state,
      owner.revision,
      "finishingOwnerID" in owner && typeof owner.finishingOwnerID === "string" ? owner.finishingOwnerID : undefined,
    )
    const local = pendingOAuthFlows.get(oauthFlowKey(authKey))
    if (local?.state === owner.state && local.revision === owner.revision) {
      pendingOAuthFlows.delete(oauthFlowKey(authKey))
    }
    const outcome = terminal?.outcome === "connected" || !terminal ? "superseded" : terminal.outcome
    throw new Error(McpAuth.oauthCallbackTerminalMessage(outcome))
  }

  async function assertOAuthState(mcpName: string, authKey: string, oauthState: string): Promise<FinishingOAuthFlow> {
    const owner = await resolveOAuthStateOwner(mcpName, authKey, oauthState)
    await assertCurrentOAuthFlowIdentity(mcpName, authKey, owner)
    // Spending the state IS the admission: the comparison and the clear happen
    // together inside the credential store's lock, so exactly one caller can
    // proceed to redeem this authorization code. Reading the state and
    // clearing it afterwards let two concurrent finishes both pass.
    const finishingOwnerID = crypto.randomUUID()
    const spent = await McpAuth.spendOAuthState(
      authKey,
      oauthState,
      owner.revision,
      finishingOwnerID,
      Date.now() + oauthFinishingLeaseDurationMs,
    )
    if (!spent) {
      if (pendingOAuthFlows.get(oauthFlowKey(authKey)) === owner) pendingOAuthFlows.delete(oauthFlowKey(authKey))
      throw new OAuthStateError({
        mcpName,
        message: "OAuth state is not current - it was already used, superseded, or never issued",
      })
    }
    return { ...owner, finishingOwnerID }
  }

  export function finishAuthCallback(mcpName: string, authorizationCode: string, oauthState: string): Promise<Status> {
    return finishAuthCallbackWithClaim(mcpName, authorizationCode, oauthState)
  }

  function finishAuthCallbackWithClaim(
    mcpName: string,
    authorizationCode: string,
    oauthState: string,
    claim?: OAuthTerminalClaim,
  ): Promise<Status> {
    const authKey = mcpAuthKey(mcpName)
    const key = oauthFinishKey(authKey, oauthState)
    if (claim?.finish) {
      const captured = claim.finish.operation
      const current = pendingOAuthFinishes.get(key)
      if (current?.operation === captured) current.joiners++
      return captured
    }
    const current = pendingOAuthFinishes.get(key)
    if (current) {
      current.joiners++
      return current.operation
    }

    const owned = finishAuthCallbackOccurrence(mcpName, authorizationCode, oauthState, authKey)
    const operation = owned
      .then(
        (status) => {
          McpOAuthCallback.resolvePendingFinish(oauthState, status)
          return status
        },
        (cause) => {
          const error = cause instanceof Error ? cause : new Error(String(cause))
          McpOAuthCallback.rejectPendingFinish(oauthState, error)
          throw error
        },
      )
      .finally(() => {
        if (pendingOAuthFinishes.get(key)?.operation === operation) pendingOAuthFinishes.delete(key)
      })
    pendingOAuthFinishes.set(key, { root: Global.Path.root, authKey, oauthState, operation, joiners: 0 })
    publishOAuthFinish(Instance.project.id, oauthState, mcpName, operation)
    return operation
  }

  async function finishAuthCallbackOccurrence(
    mcpName: string,
    authorizationCode: string,
    oauthState: string,
    authKey: string,
  ): Promise<Status> {
    await state()
    const completed = await McpAuth.getOAuthCallbackTerminal(authKey, oauthState)
    if (completed) return statusFromOAuthTerminal(completed)
    const finishingRevision = await McpAuth.get(authKey).then((entry) =>
      entry?.oauthFinishing?.oauthState === oauthState ? entry.revision : undefined,
    )
    if (finishingRevision) return waitForDurableOAuthTerminal(authKey, oauthState, finishingRevision)
    try {
      return await finishAuthCallbackOwned(mcpName, authorizationCode, oauthState, authKey)
    } catch (error) {
      // A concurrent config reconciliation, broker rotation or peer finisher
      // may settle the exact occurrence between the first terminal read and
      // durable-owner admission. Its terminal is the answer; the process-local
      // state error is only evidence that this caller lost that race.
      const settled = await McpAuth.getOAuthCallbackTerminal(authKey, oauthState)
      if (settled) return statusFromOAuthTerminal(settled)
      const racedFinishingRevision = await McpAuth.get(authKey).then((entry) =>
        entry?.oauthFinishing?.oauthState === oauthState ? entry.revision : undefined,
      )
      if (racedFinishingRevision) {
        return waitForDurableOAuthTerminal(authKey, oauthState, racedFinishingRevision)
      }
      throw error
    }
  }

  async function finishAuthCallbackOwned(
    mcpName: string,
    authorizationCode: string,
    oauthState: string,
    authKey: string,
  ): Promise<Status> {
    const owner = await assertOAuthState(mcpName, authKey, oauthState)
    let renewal: Promise<boolean> | undefined
    const renew = async () => {
      renewal ??= McpAuth.renewOAuthFinishing(
        authKey,
        oauthState,
        owner.revision,
        owner.finishingOwnerID,
        Date.now() + oauthFinishingLeaseDurationMs,
      ).finally(() => {
        renewal = undefined
      })
      if (!(await renewal)) throw new Error(`MCP OAuth finishing lease was lost: ${authKey}`)
    }
    const renewalTimer = setInterval(() => {
      void renew().catch((error) => {
        log.warn("MCP OAuth finishing lease renewal did not settle", {
          authKey,
          error: error instanceof Error ? error.message : String(error),
        })
      })
    }, oauthFinishingRenewIntervalMs)
    ;(renewalTimer as ReturnType<typeof setInterval> & { unref?: () => void }).unref?.()
    const convergeTerminalPublicationFailure = async (terminalError: unknown): Promise<Status> => {
      clearInterval(renewalTimer)
      await renewal?.catch(() => undefined)
      try {
        return await waitForDurableOAuthTerminal(authKey, oauthState, owner.revision)
      } catch (settlementError) {
        const terminal = await McpAuth.getOAuthCallbackTerminal(authKey, oauthState).catch(() => undefined)
        if (terminal) return statusFromOAuthTerminal(terminal)
        throw new AggregateError(
          [terminalError, settlementError],
          `MCP OAuth callback terminal publication could not converge for ${authKey}`,
          { cause: terminalError },
        )
      }
    }
    try {
      let status: Status
      try {
        status = await finishAuth(mcpName, authorizationCode, owner, renew)
      } catch (error) {
        const terminalOutcome = error instanceof McpOAuthTokenCommitUncertainError ? "exchange_uncertain" : "failed"
        try {
          await McpAuth.publishOAuthCallbackTerminal(
            authKey,
            oauthState,
            terminalOutcome,
            owner.revision,
            owner.finishingOwnerID,
          )
        } catch (terminalError) {
          return await convergeTerminalPublicationFailure(terminalError)
        }
        throw new Error(McpAuth.oauthCallbackTerminalMessage(terminalOutcome), { cause: error })
      }
      await renew()
      try {
        await McpAuth.publishOAuthCallbackTerminal(
          authKey,
          oauthState,
          "connected",
          owner.revision,
          owner.finishingOwnerID,
        )
      } catch (terminalError) {
        return await convergeTerminalPublicationFailure(terminalError)
      }
      return status
    } finally {
      clearInterval(renewalTimer)
      // The state was already spent by the admission above; clearing it again
      // here would be a second owner of the same fact.
      if (pendingOAuthFlows.get(oauthFlowKey(authKey)) === owner) pendingOAuthFlows.delete(oauthFlowKey(authKey))
    }
  }

  /**
   * Complete OAuth authentication with the authorization code. Private and
   * flow-required: the ONLY finish path is finishAuthCallback, whose
   * assertOAuthState resolves the owner — live or rebuilt from the durable
   * facts — under the state fence. There is no second, weaker finish.
   */
  async function finishAuth(
    mcpName: string,
    authorizationCode: string,
    flow: FinishingOAuthFlow,
    renewFinishing: () => Promise<void>,
  ): Promise<Status> {
    const cfg = await Config.get()
    const authKey = mcpAuthKey(mcpName)

    const owner = flow
    const mcpConfig = await assertCurrentOAuthFlowIdentity(mcpName, authKey, owner)
    const authorizeIdentity = McpOAuthProvider.parseCredentialIdentity(owner.credentialIdentity)
    if (
      authorizeIdentity.serverUrl !== owner.serverUrl ||
      McpOAuthProvider.credentialIdentity(authorizeIdentity.serverUrl, authorizeIdentity.config) !==
        owner.credentialIdentity
    ) {
      throw new Error(`MCP OAuth authorize-time credential identity is invalid: ${authKey}`)
    }
    const exchangeConfig: RemoteMcpConfig = { ...mcpConfig, url: owner.serverUrl }
    const authRevision = owner.revision
    const callbackBinding = owner.callbackBinding
    const authProvider = new McpOAuthProvider(
      mcpName,
      authKey,
      owner.serverUrl,
      authorizeIdentity.config,
      "authorization",
      callbackBinding,
      {
        onRedirect: async () => {},
      },
      authRevision,
      async () => {
        await assertCurrentOAuthFlowIdentity(mcpName, authKey, owner)
        await renewFinishing()
      },
      owner.state,
      owner.correlationID,
      owner.finishingOwnerID,
    )
    const authTimeout = effectiveTimeout(mcpConfig, cfg.experimental?.mcp_timeout)
    const { transport } = createRemoteTransport(exchangeConfig, authProvider, mcpFetchRequestInit(authTimeout))

    try {
      // Call finishAuth on the transport
      await renewFinishing()
      await transport.finishAuth(authorizationCode)
      await renewFinishing()

      // Re-add the MCP server to establish connection
      if (pendingOAuthFlows.get(oauthFlowKey(authKey)) === owner) pendingOAuthFlows.delete(oauthFlowKey(authKey))
      const currentConfig = await assertCurrentOAuthFlowIdentity(mcpName, authKey, owner)
      const result = await add(mcpName, currentConfig)

      const statusRecord = result.status as Record<string, Status>
      const status = statusRecord[mcpName]
      if (!status) throw new Error("Unknown error after auth")
      if (status.status !== "connected") {
        throw new Error(McpAuth.oauthCallbackTerminalMessage("failed"))
      }
      return status
    } catch (error) {
      log.error("failed to finish oauth", { mcpName, correlationID: owner.correlationID })
      throw error
    } finally {
      if (pendingOAuthFlows.get(oauthFlowKey(authKey)) === owner) pendingOAuthFlows.delete(oauthFlowKey(authKey))
      await closeTransport(mcpName, transport)
    }
  }

  /**
   * Remove OAuth credentials for an MCP server.
   */
  export async function removeAuth(mcpName: string): Promise<void> {
    const cfg = await Config.get()
    const config = (cfg.mcp ?? {}) as NonNullable<Config.Info["mcp"]>
    requireMcpEntry(config, mcpName)
    await state()
    await removeStoredAuth(mcpName)
  }

  /**
   * Check if an MCP server supports OAuth (remote servers support OAuth by default unless explicitly disabled).
   */
  export async function supportsOAuth(mcpName: string): Promise<boolean> {
    const cfg = await Config.get()
    const config = (cfg.mcp ?? {}) as NonNullable<Config.Info["mcp"]>
    const mcpConfig = requireMcpEntry(config, mcpName)
    if (!isMcpConfigured(mcpConfig)) return false
    return mcpConfig.type === "remote" && mcpConfig.oauth !== false
  }

  /**
   * Check if an MCP server has stored OAuth tokens.
   */
  export async function hasStoredTokens(mcpName: string): Promise<boolean> {
    await state()
    const entry = await McpAuth.get(mcpAuthKey(mcpName))
    return !!entry?.tokens
  }

  export async function projectAuthEntries(): Promise<Map<string, McpAuth.Entry>> {
    await state()
    const prefix = McpAuth.projectScopePrefix(Instance.project.id)
    return new Map(
      Object.entries(await McpAuth.all()).flatMap(([key, entry]) =>
        key.startsWith(prefix) ? [[key.slice(prefix.length), entry]] as const : [],
      ),
    )
  }

  export type AuthStatus = "authenticated" | "expired" | "not_authenticated"

  /**
   * Get the authentication status for an MCP server.
   */
  export async function getAuthStatus(mcpName: string): Promise<AuthStatus> {
    const hasTokens = await hasStoredTokens(mcpName)
    if (!hasTokens) return "not_authenticated"
    const expired = await McpAuth.isTokenExpired(mcpAuthKey(mcpName))
    return expired ? "expired" : "authenticated"
  }

  // ---------------------------------------------------------------------------
  // Scoped MCP capability projections consumed by package and host tool surfaces.
  // ---------------------------------------------------------------------------

  export async function serverPrompts() {
    const promptsMap = await prompts()
    return Object.entries(promptsMap).map(([key, prompt]) => ({
      key,
      name: ((prompt as Record<string, unknown>).name as string) ?? key,
      title: (prompt as Record<string, unknown>).description as string | undefined,
      description: (prompt as Record<string, unknown>).description as string | undefined,
      arguments: (prompt as Record<string, unknown>).arguments,
      client: (prompt as { client?: string }).client ?? key.split("_")[0] ?? key,
    }))
  }

  export async function serverResources() {
    const resourcesMap = await resources()
    return Object.entries(resourcesMap).map(([key, resource]) => ({
      key,
      name: ((resource as Record<string, unknown>).name as string) ?? key,
      title: (resource as Record<string, unknown>).description as string | undefined,
      description: (resource as Record<string, unknown>).description as string | undefined,
      mimeType: (resource as Record<string, unknown>).mimeType as string | undefined,
      uri: ((resource as Record<string, unknown>).uri as string) ?? key,
      client: (resource as { client?: string }).client ?? key.split("_")[0] ?? key,
    }))
  }
}
