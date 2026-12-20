import { type McpConnection, Status, type MCPClient, type ClosableTransport, type McpState, log } from "./contracts"
import { errorMessage, mcpConfigIdentity } from "./identity"
import type { Config } from "../config/config"
import { emptyInventory } from "./inventory"
import type { Client } from "@modelcontextprotocol/sdk/client/index.js"

const connectionCleanupAttempts = new WeakMap<McpConnection, Promise<void>>()

export const intentionalConnectionClosures = new WeakSet<McpConnection>()

export class McpCreateCleanupError extends Error {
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

export function cleanupConnection(
  key: string,
  mcp: Config.Mcp,
  client: MCPClient | undefined,
  transport: ClosableTransport | undefined,
  cwd: string | undefined,
  serverID: string,
): McpConnection {
  const cleanupClient =
    client ??
    ({
      close: async () => {},
    } as MCPClient)
  return {
    key,
    serverID,
    type: mcp.type,
    client: cleanupClient,
    capabilitySnapshot: emptyInventory,
    listChangeGeneration: 0,
    transport,
    command: mcp.type === "local" ? mcp.command : undefined,
    cwd,
    createdAt: Date.now(),
    lastUsedAt: Date.now(),
    configIdentity: mcpConfigIdentity(mcp),
  }
}

export async function closeConnection(name: string, connection: McpConnection | undefined) {
  if (!connection) return
  intentionalConnectionClosures.add(connection)
  await closeClientAndTransport(name, connection.client, connection.transport)
}

export async function rejectReplacementAfterCloseFailure(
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

export async function closeOrQueueUnpublished(state: McpState, name: string, connection: McpConnection | undefined) {
  try {
    await closeConnection(name, connection)
  } catch (error) {
    queueConnectionCleanup(state, name, connection)
    throw error
  }
}

export async function closeClientAndTransport(
  name: string,
  client: Client | undefined,
  transport: ClosableTransport | undefined,
) {
  let clientCloseError: unknown
  try {
    await client?.close()
  } catch (error) {
    clientCloseError = error
  }
  if (transport) {
    await transport.close()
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

export function invalidatePendingConnection(state: McpState, name: string) {
  delete state.connecting[name]
  delete state.connectingIdentity[name]
}

export function queueConnectionCleanup(state: McpState, name: string, connection: McpConnection | undefined) {
  if (!connection) return
  const pending = state.connectionCleanupPending.get(name) ?? new Set<McpConnection>()
  pending.add(connection)
  state.connectionCleanupPending.set(name, pending)
  if (state.connections[name] === connection) {
    delete state.connections[name]
    if (state.clients[name] === connection.client) delete state.clients[name]
  }
}

export async function settleConnectionCleanup(state: McpState, name: string, connection: McpConnection) {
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
