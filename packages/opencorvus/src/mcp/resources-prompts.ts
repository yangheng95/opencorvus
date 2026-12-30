import {
  type AppToolBinding,
  type MCPClient,
  type McpState,
  type McpConnection,
  Status,
  log,
  type PromptInfo,
  CatalogBindingStaleError,
  McpRuntimeNameCollisionError,
  mcpRequestOptions,
  effectiveTimeout,
  type ResourceInfo,
} from "./contracts"
import {
  errorMessage,
  requireMcpEntry,
  canonicalConfigValue,
  MCP_PROMPT_NAME_SEPARATOR,
  projectMcpRuntimeNames,
  mcpNotFound,
  isMcpConfigured,
  mcpConfigDigest,
} from "./identity"
import { queueConnectionCleanup, settleConnectionCleanup } from "./connection-cleanup"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { refreshConnectionCapabilityInventory } from "./inventory"
import { collectMcpPromptPages } from "./pagination"
import { Config } from "../config/config"
import { exactConnectedRuntime, ensureConfiguredConnections, effectiveRuntimeMcp } from "./project-connections"
import { runInOwningProject, owningProjectDirectory, state, clients } from "./instance-state"
import { entries } from "@/util/object"
import { resourceIdentity } from "./catalog-bindings"
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js"

export async function withBoundAppClient<T>(
  binding: AppToolBinding,
  run: (client: MCPClient, timeout: number) => Promise<T>,
): Promise<T> {
  return binding.withClient ? binding.withClient(run) : withAppClient(binding, run)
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
    if (
      error instanceof McpRuntimeNameCollisionError ||
      (error instanceof McpError && error.code === ErrorCode.ConnectionClosed)
    ) {
      await markClientListFailure(state, clientName, "prompts", error, connection)
      return []
    }
    log.warn("MCP prompt refresh rejected, retaining the last valid inventory", {
      clientName,
      error: errorMessage(error),
    })
    return connection ? [...connection.capabilitySnapshot.prompt_definitions] : []
  }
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

function bindProjectPrompt(s: McpState, connection: McpConnection, prompt: PromptInfo, timeout: number) {
  const clientName = connection.key
  const definition = JSON.stringify(canonicalConfigValue(prompt))
  const directory = owningProjectDirectory()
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
      return runInOwningProject(async () => {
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
      }, directory)
    },
  }
}

async function promptsForConfig(config: NonNullable<Config.Info["mcp"]>, defaultTimeout: number | undefined, cwd: string) {
  const s = await state()
  await ensureConfiguredConnections(s, config, false, true, false, cwd)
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
    projectMcpRuntimeNames({ ownerRef: "mcp-config", separator: MCP_PROMPT_NAME_SEPARATOR, capabilities: inventories }).map(
      ({ runtimeName, value }) => [runtimeName, value],
    ),
  )
}

export async function prompts(configSnapshot?: Config.Info) {
  return runInOwningProject(async (cwd) => {
    const cfg = configSnapshot ?? (await Config.getForProjectRuntime())
    return promptsForConfig((cfg.mcp ?? {}) as NonNullable<Config.Info["mcp"]>, cfg.experimental?.mcp_timeout, cwd)
  })
}

async function resourcesForConfig(config: NonNullable<Config.Info["mcp"]>, defaultTimeout: number | undefined, cwd: string) {
  const s = await state()
  await ensureConfiguredConnections(s, config, false, true, false, cwd)
  const clientsSnapshot = await clients()

  const servers = entries(clientsSnapshot).flatMap(([clientName, client]) => {
    const runtime = exactConnectedRuntime(s, clientName, config[clientName])
    return runtime?.client === client ? [{ clientName, ...runtime }] : []
  })
  const refreshes = await Promise.allSettled(
    servers.map(async ({ client, connection, mcp }) => {
      if (client.getServerCapabilities()?.resources) {
        await refreshConnectionCapabilityInventory(connection, effectiveTimeout(mcp, defaultTimeout), "resource")
      }
    }),
  )
  for (const [index, refresh] of refreshes.entries()) {
    if (refresh.status === "fulfilled") continue
    const { clientName, connection } = servers[index]
    if (exactConnectedRuntime(s, clientName, config[clientName])?.connection !== connection) continue
    const error = refresh.reason
    if (error instanceof McpError && error.code === ErrorCode.ConnectionClosed) {
      await markClientListFailure(s, clientName, "resources", error, connection)
      continue
    }
    log.warn("MCP resource refresh rejected, retaining the last valid inventory", {
      clientName,
      error: errorMessage(error),
    })
  }
  // Cleanup can yield. Project only the inventory still owned by each exact generation.
  const result: Record<string, ResourceInfo & { client: string }> = {}
  for (const { clientName, connection } of servers) {
    if (exactConnectedRuntime(s, clientName, config[clientName])?.connection !== connection) continue
    for (const resource of connection.capabilitySnapshot.resource_definitions) {
      result[resourceIdentity(clientName, resource.uri)] = { ...resource, client: clientName }
    }
  }
  return result
}

export async function resources() {
  return runInOwningProject(async (cwd) => {
    const cfg = await Config.getForProjectRuntime()
    return resourcesForConfig((cfg.mcp ?? {}) as NonNullable<Config.Info["mcp"]>, cfg.experimental?.mcp_timeout, cwd)
  })
}

export async function resourcesForServers(configSnapshot: Config.Info, serverIDs: readonly string[]) {
  return runInOwningProject(async (cwd) => {
    return resourcesForConfig(
      exactConfiguredServers((configSnapshot.mcp ?? {}) as NonNullable<Config.Info["mcp"]>, serverIDs),
      configSnapshot.experimental?.mcp_timeout,
      cwd,
    )
  })
}

export async function readResource(clientName: string, resourceUri: string, signal?: AbortSignal) {
  return runInOwningProject(async () => {
    signal?.throwIfAborted()
    const cfg = await Config.getForProjectRuntime()
    const s = await state()
    signal?.throwIfAborted()
    const runtime = exactConnectedRuntime(s, clientName, cfg.mcp?.[clientName])

    if (!runtime) {
      log.warn("client not found for resource", {
        clientName: clientName,
      })
      throw mcpNotFound(clientName)
    }

    // The SDK converts ordinary cancellation reasons to request timeouts,
    // but preserves McpError identity. Only unwrap our own cancellation.
    const request = new AbortController()
    const cancel = () => request.abort(new McpError(ErrorCode.RequestTimeout, "Resource read cancelled"))
    signal?.addEventListener("abort", cancel, { once: true })
    try {
      return await runtime.client.readResource(
        {
          uri: resourceUri,
        },
        { ...mcpRequestOptions(effectiveTimeout(runtime.mcp, cfg.experimental?.mcp_timeout)), signal: request.signal },
      )
    } catch (error) {
      if (signal?.aborted && request.signal.aborted && error === request.signal.reason) throw signal.reason
      log.error("failed to read resource from MCP server", {
        clientName: clientName,
        resourceUri: resourceUri,
        error: errorMessage(error),
      })
      throw error
    } finally {
      signal?.removeEventListener("abort", cancel)
    }
  })
}

export async function withAppClient<T>(
  input: { serverID: string; configDigest: string },
  run: (client: MCPClient, timeout: number) => Promise<T>,
): Promise<T> {
  return runInOwningProject(async (cwd) => {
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
    await ensureConfiguredConnections(s, { [input.serverID]: entry }, true, true, false, cwd)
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
  })
}
