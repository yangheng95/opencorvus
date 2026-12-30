import {
  type McpState,
  type McpConnection,
  type ScopedCapabilitySnapshot,
  Status,
  log,
  type McpEntry,
  ConnectionConfigurationChangedError,
  ConnectionFailedError,
  CatalogBindingStaleError,
  AuthorizationRequiredError,
  ConfigInvalidError,
  effectiveTimeout,
  mcpRequestOptions,
} from "./contracts"
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js"
import { findMcpServerRuntimeNameCollision } from "./identity"
import {
  intentionalConnectionClosures,
  queueConnectionCleanup,
  settleConnectionCleanup,
  closeOrQueueUnpublished,
  closeConnection,
  rejectReplacementAfterCloseFailure,
} from "./connection-cleanup"
import {
  errorMessage,
  mcpConfigIdentity,
  isMcpConfigured,
  MCP_PROMPT_NAME_SEPARATOR,
  MCP_TOOL_NAME_SEPARATOR,
  projectMcpRuntimeNames,
  requireMcpEntry,
  mcpNotFound,
} from "./identity"
import { Config } from "../config/config"
import { Instance } from "../project/instance"
import { createSafely } from "./connection-factory"
import { runWithIndependentProjectIdentity } from "../project/independent-project-identity"
import { entries } from "@/util/object"
import { closeHostSessionServer, runInOwningProject, state } from "./instance-state"

function validateProjectInventory(state: McpState, name: string, candidate: ScopedCapabilitySnapshot) {
  const inventories = Object.entries(state.connections)
    .filter(([key, connection]) => key !== name && connection.ownerGeneration === state.durableGeneration[key])
    .map(([serverID, connection]) => ({ serverID, snapshot: connection.capabilitySnapshot }))
  inventories.push({ serverID: name, snapshot: candidate })
  for (const kind of ["tool_definitions", "prompt_definitions"] as const) {
    projectMcpRuntimeNames({
      ownerRef: kind === "tool_definitions" ? "mcp-config" : "mcp-config:prompt",
      separator: kind === "tool_definitions" ? MCP_TOOL_NAME_SEPARATOR : MCP_PROMPT_NAME_SEPARATOR,
      capabilities: inventories.flatMap(({ serverID, snapshot }) =>
        snapshot[kind].map(({ name: capabilityName }) => ({ serverID, capabilityName, value: null })),
      ),
    })
  }
}

function publishRuntimeConnection(
  state: McpState,
  name: string,
  connection: McpConnection,
  status: Status,
  statusIdentity: string,
) {
  validateProjectInventory(state, name, connection.capabilitySnapshot)
  const generation = connection.ownerGeneration
  connection.validatePublication = (snapshot) => {
    if (state.connections[name] !== connection || state.durableGeneration[name] !== generation)
      throw new CatalogBindingStaleError([`mcp.${name}.generation`])
    validateProjectInventory(state, name, snapshot)
  }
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

function startConnection(
  state: McpState,
  key: string,
  mcp: Config.Mcp,
  independent = false,
  ownerIdentity = mcpConfigIdentity(mcp),
  ownerGeneration = state.durableGeneration[key],
  cwd = Instance.directory,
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
      serverID: key,
      processAuthority: { kind: "host", cwd },
      credentialAuthority: { kind: "project", serverID: key },
      credentialOwnerIdentity: ownerIdentity,
      onCleanupPending: (cleanup) => {
        cleanup.ownerGeneration = ownerGeneration
        queueConnectionCleanup(state, key, cleanup)
      },
    })
    const ownsAttempt = () =>
      state.connecting[key] === connection &&
      state.connectingIdentity[key] === identity &&
      state.durableIdentity[key] === ownerIdentity &&
      state.durableGeneration[key] === ownerGeneration
    if (!ownsAttempt()) {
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
    if (!ownsAttempt() || state.connections[key] !== existingConnection) {
      await closeOrQueueUnpublished(state, key, result.mcpConnection)
      return
    }
    if (result.mcpConnection) {
      try {
        result.mcpConnection.ownerGeneration = ownerGeneration
        publishRuntimeConnection(state, key, result.mcpConnection, result.status, identity)
      } catch (collisionError) {
        await closeOrQueueUnpublished(state, key, result.mcpConnection)
        if (!ownsAttempt() || state.connections[key] !== existingConnection) return
        state.status[key] = { status: "failed", error: errorMessage(collisionError) }
        state.statusIdentity[key] = identity
        delete state.connections[key]
        delete state.clients[key]
        return
      }
    } else {
      state.status[key] = result.status
      state.statusIdentity[key] = identity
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

export function effectiveRuntimeMcp(state: McpState, key: string, configured: McpEntry): McpEntry

export function effectiveRuntimeMcp(state: McpState, key: string, configured: undefined): undefined

export function effectiveRuntimeMcp(
  state: McpState,
  key: string,
  configured: McpEntry | undefined,
): McpEntry | undefined

export function effectiveRuntimeMcp(
  state: McpState,
  key: string,
  configured: McpEntry | undefined,
): McpEntry | undefined {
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

export function exactConnectedRuntime(state: McpState, key: string, configured: McpEntry | undefined) {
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

export async function withRuntimeControl<T>(state: McpState, name: string, run: () => Promise<T>): Promise<T> {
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

export async function ensureConfiguredConnections(
  state: McpState,
  config: NonNullable<Config.Info["mcp"]>,
  assertSucceeded = true,
  waitForStarted = true,
  independent = false,
  cwd = Instance.directory,
) {
  const projectEntries = entries(config)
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
      startConnection(state, key, mcp, independent, runtimeOwnerIdentity ?? configuredIdentity, runtimeOwnerGeneration, cwd),
    )
  }
  if (waitForStarted) await Promise.all(tasks)
  if (assertSucceeded && waitForStarted) assertConfiguredConnectionsSucceeded(state, projectEntries)
}

function connectionFailedError(name: string, status: Status | undefined) {
  const statusKind =
    status?.status && status.status !== "connected" && status.status !== "needs_auth" ? status.status : "unknown"
  const statusError = status && "error" in status && status.error ? status.error : undefined
  const httpStatus = status?.status === "failed" ? status.httpStatus : undefined
  const failureCategory = status?.status === "failed" ? status.failureCategory : undefined
  const diagnosticMatch = statusError?.match(/\(diagnostic ID:\s*([0-9a-f-]{36})\)/i)
  const reason = statusError ? `: ${statusError}` : `: ${status?.status ?? "unknown"}`
  return new ConnectionFailedError({
    mcpName: name,
    status: statusKind,
    ...(diagnosticMatch?.[1] ? { diagnosticID: diagnosticMatch[1] } : {}),
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    ...(failureCategory !== undefined ? { failureCategory } : {}),
    message: `MCP server ${name} did not connect${reason}`,
  })
}

function assertConfiguredConnectionsSucceeded(state: McpState, projectEntries: [string, McpEntry][]) {
  for (const [key, configuredMcp] of projectEntries) {
    if (state.durableIdentity[key] !== mcpConfigIdentity(configuredMcp)) continue
    const mcp = effectiveRuntimeMcp(state, key, configuredMcp)
    if (!isMcpConfigured(mcp) || mcp.enabled === false) continue
    if (state.statusIdentity[key] !== mcpConfigIdentity(mcp)) continue
    const status = state.status[key]
    if (status?.status !== "failed") continue
    throw connectionFailedError(key, status)
  }
}

export async function add(name: string, mcp: Config.Mcp) {
  return runInOwningProject(async (cwd) => {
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
      serverID: name,
      processAuthority: { kind: "host", cwd },
      credentialAuthority: { kind: "project", serverID: name },
      credentialOwnerIdentity: durableIdentity,
      onCleanupPending: (cleanup) => {
        cleanup.ownerGeneration = durableGeneration
        queueConnectionCleanup(s, name, cleanup)
      },
    })
    if (!ownerStillCurrent() || s.connections[name] !== existing) {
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
    if (existing) {
      try {
        validateProjectInventory(s, name, result.mcpConnection.capabilitySnapshot)
      } catch (error) {
        await closeOrQueueUnpublished(s, name, result.mcpConnection)
        throw error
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
    result.mcpConnection.ownerGeneration = durableGeneration
    try {
      publishRuntimeConnection(s, name, result.mcpConnection, result.status, inputIdentity)
    } catch (error) {
      await closeOrQueueUnpublished(s, name, result.mcpConnection)
      if (ownerStillCurrent() && s.connections[name] === existing) {
        delete s.connections[name]
        delete s.clients[name]
        s.status[name] = { status: "failed", error: errorMessage(error) }
        s.statusIdentity[name] = inputIdentity
      }
      throw error
    }

    return {
      status: s.status,
    }
  })
}

function ownsConfiguration(s: McpState, name: string, identity: string, generation: number | undefined): generation is number {
  return generation !== undefined && s.durableGeneration[name] === generation && s.durableIdentity[name] === identity
}

export function projectCatalogBinding(
  s: McpState,
  name: string,
  definition: McpEntry,
  expectedProjectID = Instance.project.id,
) {
  const identity = mcpConfigIdentity(definition)
  const generation = s.durableGeneration[name]
  const assertCurrent = () => {
    if (!ownsConfiguration(s, name, identity, generation) || s.projectID !== expectedProjectID)
      throw new CatalogBindingStaleError([`mcp.${name}.generation`])
  }
  assertCurrent()
  return { identity, generation, assertCurrent }
}

export async function settledProjectConnection(name: string) {
  return runInOwningProject(async () => {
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
    if (!ownsConfiguration(s, name, ownerIdentity, ownerGeneration)) {
      throw changed("before the operation started")
    }
    const directory = Instance.directory
    const assertCurrent = (stage: string) => runInOwningProject(async () => {
      const current = (await Config.get()).mcp?.[name]
      if (
        !current ||
        mcpConfigIdentity(current) !== ownerIdentity ||
        !ownsConfiguration(s, name, ownerIdentity, ownerGeneration)
      ) {
        throw changed(stage)
      }
    }, directory)
    return { cfg, s, mcp, ownerIdentity, ownerGeneration, assertCurrent }
  })
}

export async function connect(name: string) {
  return runInOwningProject(async (cwd) => {
    const { cfg, s, mcp, ownerGeneration, ownerIdentity, assertCurrent } = await settledProjectConnection(name)
    return withRuntimeControl(s, name, async () => {
      await assertCurrent("before connection started")
      if (!isMcpConfigured(mcp)) throw mcpNotFound(name)
      if (mcp.type === "local") {
        if (!mcp.command[0] || mcp.command[0].trim().length === 0) {
          throw new ConfigInvalidError({
            mcpName: name,
            message: `Local MCP server ${name} requires a non-empty command executable.`,
          })
        }
      } else {
        let parsed: URL
        try {
          parsed = new URL(mcp.url.trim())
        } catch {
          throw new ConfigInvalidError({
            mcpName: name,
            message: `Remote MCP server ${name} has an invalid URL: ${mcp.url}`,
          })
        }
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          throw new ConfigInvalidError({
            mcpName: name,
            message: `Remote MCP server ${name} URL must use http:// or https://.`,
          })
        }
      }

      const enabledMcp = { ...mcp, enabled: true } as Config.Mcp
      const effectiveMcpMap: Record<string, Config.Mcp> = {}
      for (const [serverName, serverCfg] of Object.entries(cfg.mcp ?? {})) {
        if (!serverCfg || typeof serverCfg !== "object" || !("type" in serverCfg)) continue
        const override = s.runtimeConnectionOverrides[serverName]
        const candidate = override ? override.config : serverCfg
        if (candidate.enabled === false) continue
        effectiveMcpMap[serverName] = candidate
      }
      effectiveMcpMap[name] = enabledMcp
      const collision = findMcpServerRuntimeNameCollision(effectiveMcpMap)
      if (collision) {
        throw new ConfigInvalidError({
          mcpName: name,
          message: `MCP server "${collision.right}" collides with "${collision.left}" after runtime name sanitization ("${collision.projected}"). Use distinct alphanumeric server names.`,
        })
      }
      const identity = mcpConfigIdentity(enabledMcp)
      const ownedCleanup = [...(s.connectionCleanupPending.get(name) ?? [])].filter(
        (connection) => connection.configIdentity === identity && connection.ownerGeneration === ownerGeneration,
      )
      await Promise.all(ownedCleanup.map((connection) => settleConnectionCleanup(s, name, connection)))
      await assertCurrent("while prior cleanup was settling")
      const existing = s.connections[name]
      if (
        existing &&
        existing.configIdentity === identity &&
        existing.ownerGeneration === ownerGeneration &&
        s.status[name]?.status === "connected" &&
        s.statusIdentity[name] === identity
      ) {
        // Explicit connect must verify live transport reachability before confirming success.
        const livenessTimeout = effectiveTimeout(enabledMcp, cfg.experimental?.mcp_timeout)
        let alive = true
        try {
          await existing.client.ping(mcpRequestOptions(livenessTimeout))
        } catch (probeError) {
          // JSON-RPC MethodNotFound proves the remote server responded over the live transport.
          alive = probeError instanceof McpError && probeError.code === ErrorCode.MethodNotFound
          if (!alive) {
            log.warn("MCP explicit connect liveness check failed; retiring connection before reconnect", {
              name,
              type: existing.type,
              error: errorMessage(probeError),
            })
          }
        }
        await assertCurrent("while verifying the active connection")
        if (!alive && s.connections[name] === existing && s.durableGeneration[name] === ownerGeneration) {
          delete s.connections[name]
          if (s.clients[name] === existing.client) delete s.clients[name]
          s.status[name] = { status: "disconnected" }
          s.statusIdentity[name] = identity
          queueConnectionCleanup(s, name, existing)
          await settleConnectionCleanup(s, name, existing)
          await assertCurrent("while retiring an unreachable connection")
        }
      }
      s.runtimeConnectionOverrides[name] = {
        ownerIdentity,
        ownerGeneration,
        config: enabledMcp,
      }
      if (!s.connections[name] && !s.connecting[name] && s.statusIdentity[name] === identity) {
        s.status[name] = { status: "disconnected" }
      }
      await ensureConfiguredConnections(s, { [name]: mcp }, true, true, false, cwd)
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
        throw connectionFailedError(name, status)
      }
    })
  })
}

export async function disconnect(name: string) {
  return runInOwningProject(async () => {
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
      await Promise.all([
        ...ownedConnections.map((connection) => settleConnectionCleanup(s, name, connection)),
        closeHostSessionServer(name),
      ])
      const override = s.runtimeConnectionOverrides[name]
      if (override?.ownerIdentity === ownerIdentity && override.ownerGeneration === ownerGeneration)
        delete s.runtimeConnectionOverrides[name]
      await assertCurrent("while disconnect was settling")
      s.status[name] = disconnected
      s.statusIdentity[name] = ownerIdentity
    })
  })
}
