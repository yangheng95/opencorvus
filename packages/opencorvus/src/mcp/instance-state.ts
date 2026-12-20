import { createInstanceState } from "../project/instance-state"
import { Config } from "../config/config"
import { settleStagedCredentials, withConfigAdmission } from "./config-admission"
import { McpAuth } from "./auth"
import { Instance } from "../project/instance"
import {
  type MCPClient,
  type McpConnection,
  Status,
  type ScopedConnectionOwnerState,
  type McpState,
  log,
} from "./contracts"
import { entries, values as objectValues } from "@/util/object"
import { mcpConfigIdentity, isMcpDisabledOverride, isMcpConfigured } from "./identity"
import { queueConnectionCleanup, settleConnectionCleanup } from "./connection-cleanup"
import { pendingOAuthFlows } from "./oauth-flow-state"
import { Global } from "@/global"

export const stateSource = createInstanceState(
  async () => {
    const cfg = await Config.get()
    const config = (cfg.mcp ?? {}) as NonNullable<Config.Info["mcp"]>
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
  disposeMcpState,
  "mcp",
)

export async function state() {
  return withConfigAdmission(() => stateSource())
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
    localStdioTransports: connected.filter((connection) => connection.type === "local" && connection.transport).length,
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

export async function disposeMcpState(state: McpState) {
  const attempts = await Promise.allSettled([...state.connectionAttempts])
  for (const key of Object.keys(state.connecting)) delete state.connecting[key]
  for (const key of Object.keys(state.connectingIdentity)) delete state.connectingIdentity[key]

  const projectAuthPrefix = McpAuth.projectScopePrefix(state.projectID)
  const flows = [...pendingOAuthFlows].filter(([, flow]) =>
    flow.root === Global.Path.root && flow.authKey.startsWith(projectAuthPrefix))
  for (const connection of objectValues(state.connections)) queueConnectionCleanup(state, connection.key, connection)
  const settlements = await Promise.allSettled([
    ...[...state.scopedOwners].map(async (owner) => {
      await owner.close?.()
      state.scopedOwners.delete(owner)
    }),
    ...[...state.connectionCleanupPending].flatMap(([name, pending]) =>
      [...pending].map(connection => settleConnectionCleanup(state, name, connection))),
    ...flows.map(async ([key, flow]) => {
      if (pendingOAuthFlows.get(key) === flow) pendingOAuthFlows.delete(key)
    }),
  ])
  const errors = [...attempts, ...settlements].flatMap(outcome => outcome.status === "rejected" ? [outcome.reason] : [])
  if (errors.length) throw new AggregateError(errors, "MCP instance disposal failed")
}
