import { createInstanceState } from "../project/instance-state"
import { Config } from "../config/config"
import { settleStagedCredentials, withConfigAdmission } from "./config-admission"
import { McpAuth } from "./auth"
import { Instance } from "../project/instance"
import { ProjectInstanceContext } from "../project/instance-context"
import { GlobalBus, type GlobalEvent } from "@/bus/global"
import { subscribeExternalDatabaseWake } from "@/session/external-database-wake"
import { sessionDeletedInTransaction, sessionNotDeletedSql } from "@/session/retention-read"
import { SessionTable } from "@/session/session.sql"
import { and, Database, eq, inArray, isNull, sql } from "@/storage/db"
import {
  type MCPClient,
  type McpConnection,
  Status,
  type ScopedConnectionInput,
  type ScopedConnectionOwner,
  type ScopedConnectionOwnerState,
  type McpState,
  log,
} from "./contracts"
import { entries, values as objectValues } from "@/util/object"
import { mcpConfigIdentity, isMcpDisabledOverride, isMcpConfigured } from "./identity"
import { queueConnectionCleanup, settleConnectionCleanup } from "./connection-cleanup"
import { pendingOAuthFlows } from "./oauth-flow-state"
import { Global } from "@/global"
import { Filesystem } from "@/util/filesystem"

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
    const clients: Record<string, MCPClient> = Object.create(null)
    const connections: Record<string, McpConnection> = Object.create(null)
    const status: Record<string, Status> = Object.create(null)
    const statusIdentity: Record<string, string | undefined> = Object.create(null)
    const connecting: Record<string, Promise<void> | undefined> = Object.create(null)
    const connectingIdentity: Record<string, string | undefined> = Object.create(null)
    const durableIdentity: Record<string, string | undefined> = Object.create(null)
    const durableGeneration: Record<string, number | undefined> = Object.create(null)
    const connectionAttempts = new Set<Promise<void>>()
    const cleanupPending = new Set<string>()
    const connectionCleanupPending = new Map<string, Set<McpConnection>>()
    const scopedOwners = new Set<ScopedConnectionOwnerState>()
    const reconcilePending = new Set<string>()
    const runtimeConnectionOverrides: McpState["runtimeConnectionOverrides"] = Object.create(null)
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

export type HostSessionRuntimeKind = `mcp:${string}`

export type SessionConnection = {
  owner: ScopedConnectionOwner
  generation: string
  sessionID: string
  serverName?: string
  projectID: string
  ownerDirectory?: string
  attachment?: ScopedConnectionInput
}

export async function retireSessionConnections(
  owners: Map<string, SessionConnection>,
  selected: readonly [string, SessionConnection][],
) {
  // Revoke the exact generation synchronously. A restore can publish another
  // owner under the same key while the old owner's active calls drain.
  const closing = selected.flatMap(([key, entry]) => {
    if (entry.attachment || owners.get(key) !== entry) return []
    owners.delete(key)
    return [entry.owner.close()]
  })
  const results = await Promise.allSettled(closing)
  const failures = results.flatMap(result => result.status === "rejected" ? [result.reason] : [])
  if (failures.length === 1) throw failures[0]
  if (failures.length > 1) throw new AggregateError(failures, "Host Session MCP disconnect failed")
}

function liveProjectSession(projectID: string) {
  return and(
    eq(SessionTable.project_id, projectID),
    isNull(SessionTable.time_archived),
    sessionNotDeletedSql(SessionTable.id),
  )
}

export function sessionMayOwnConnections(projectID: string, sessionID: string) {
  return Database.use(db => {
    const row = db.select({ live: sql<number>`${liveProjectSession(projectID)}` })
      .from(SessionTable).where(eq(SessionTable.id, sessionID)).get()
    if (row) return Boolean(row.live)
    // A worker may prepare before its first row commits. Physical and logical
    // deletion both leave the authoritative session.deleted boundary.
    return !sessionDeletedInTransaction(db, sessionID)
  })
}

function createSessionConnections() {
  const projectID = Instance.project.id
  const owners = new Map<string, SessionConnection>()
  const reconcile = async (sessionID?: string) => {
    const candidates = [...owners].filter(([, entry]) =>
      !entry.attachment && entry.projectID === projectID && (sessionID === undefined || entry.sessionID === sessionID))
    if (!candidates.length) return
    const ids = [...new Set(candidates.map(([, entry]) => entry.sessionID))]
    // Notifications are wakeups only. Re-read the committed state even for
    // local archive events, which can arrive after a subsequent restore.
    const rows = Database.use(db => db.select({ id: SessionTable.id }).from(SessionTable)
      .where(and(inArray(SessionTable.id, ids), liveProjectSession(projectID))).all())
    const live = new Set(rows.map(row => row.id))
    await retireSessionConnections(owners, candidates.filter(([, entry]) => !live.has(entry.sessionID)))
  }
  const onRetention = ({ payload }: GlobalEvent) => {
    const info = payload.properties.info
    if (!info || typeof info !== "object" || !("projectID" in info) || info.projectID !== projectID) return
    if ("id" in info && typeof info.id === "string") return reconcile(info.id)
  }
  const stopPeer = subscribeExternalDatabaseWake(() => {
    void reconcile().catch(error => log.error("Host Session MCP reconciliation failed", { projectID, error }))
  })
  GlobalBus.on("event", onRetention, {
    matches: ({ payload }) => payload.type === "session.deleted" ||
      (payload.type === "session.updated" && payload.properties.archiveUpdated === true),
  })
  return Object.assign(owners, {
    unsubscribe() {
      stopPeer()
      GlobalBus.off("event", onRetention)
    },
  })
}

export const hostSessionConnectionOwners = createInstanceState(
  createSessionConnections,
  async (owners) => {
    owners.unsubscribe()
    const results = await Promise.allSettled([...owners.values()].map(({ owner }) => owner.close()))
    const failures = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []))
    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) throw new AggregateError(failures, "Host Session MCP cleanup failed")
  },
  "host-session-runtime-mcp",
)

export function advanceServerGeneration(s: McpState, name: string, next: string | undefined) {
  // Keep the counter through deletion. Reinstalling identical bytes is a new owner.
  s.durableGeneration[name] = (s.durableGeneration[name] ?? 0) + 1
  if (next === undefined) delete s.durableIdentity[name]
  else s.durableIdentity[name] = next
}

export function isManuallyDisconnected(s: McpState, name: string): boolean {
  const current = s.status[name]
  return current?.status === "disabled" && current.reason === "manual_disconnect"
}

export function sameMcpDirectory(left: string, right: string): boolean {
  return Filesystem.normalizeForCompare(Filesystem.resolve(left)) === Filesystem.normalizeForCompare(Filesystem.resolve(right))
}

export function owningProjectDirectory(explicitDirectory?: string): string {
  const candidate = explicitDirectory?.trim()
  if (candidate && candidate !== "/") return candidate
  if (Instance.project.id !== "global" && Instance.project.worktree && Instance.project.worktree !== "/") {
    return Instance.project.worktree
  }
  return Instance.directory
}

/** Configuration and generations belong to the primary project. A local
 * server still launches in the directory that requested the operation. */
export async function runInOwningProject<R>(
  fn: (executionDirectory: string) => Promise<R>, explicitDirectory?: string,
): Promise<R> {
  const target = owningProjectDirectory(explicitDirectory)
  const directory = Instance.directory
  if (sameMcpDirectory(target, directory)) return fn(directory)
  const projectID = Instance.project.id
  const persistRegistration = ProjectInstanceContext.use().persisted
  return Instance.provideProjectIdentity({ directory: target, persistRegistration, fn: () => {
    if (Instance.project.id !== projectID) throw new Error("MCP project owner changed during admission")
    return fn(directory)
  } })
}

export async function owningProjectState(explicitDirectory?: string): Promise<McpState> {
  return runInOwningProject(() => state(), explicitDirectory)
}

export async function closeHostSessionServer(serverName: string): Promise<void> {
  const currentDirectory = Instance.directory
  const currentProjectID = Instance.project.id
  const matched: ScopedConnectionOwner[] = []
  for (const entry of hostSessionConnectionOwners.inspectAll()) {
    const sameDirectory = sameMcpDirectory(entry.key, currentDirectory)
    const owners = entry.state
    for (const [key, sessionConnection] of owners.entries()) {
      if (sessionConnection.attachment) continue
      if (sessionConnection.serverName !== serverName) continue
      if (!sameDirectory && sessionConnection.projectID !== currentProjectID) continue
      owners.delete(key)
      matched.push(sessionConnection.owner)
    }
  }
  if (matched.length === 0) return
  const results = await Promise.allSettled(matched.map((owner) => owner.close()))
  const failures = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []))
  if (failures.length === 1) throw failures[0]
  if (failures.length > 1) throw new AggregateError(failures, `Host Session MCP close failed for ${serverName}`)
}

export async function state() {
  return withConfigAdmission(() => stateSource())
}

export async function clients() {
  return owningProjectState().then((state) => state.clients)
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
