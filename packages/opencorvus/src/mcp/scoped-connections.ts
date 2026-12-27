import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js"
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js"
import {
  type ScopedConnectionOwnerLifecycle,
  type ScopedConnectionOwner,
  type OwnedScopedConnectionEntry,
  type OwnedScopedCatalogEntry,
  type McpConnection,
  type ScopedConnectionOwnerState,
  ScopedConnectionOwnerClosedError,
  CatalogBindingStaleError,
  McpRuntimeNameCollisionError,
  Status,
  log,
  type InternalScopedConnectionOwner,
  effectiveTimeout,
  type McpState,
  type ScopedConnectionInput,
  type MCPClient,
  type ScopedUseOptions,
  assertMcpCapability,
} from "./contracts"
import { state } from "./instance-state"
import {
  queueConnectionCleanup,
  settleConnectionCleanup,
  intentionalConnectionClosures,
  closeConnection,
} from "./connection-cleanup"
import {
  errorMessage,
  canonicalConfigValue,
  scopedConnectionGeneration,
  mcpConfigDigest,
  credentialSafeErrorMessage,
} from "./identity"
import { compareCanonicalStrings } from "@/util/canonical-digest"
import { createHash } from "node:crypto"
import { emptyInventory } from "./inventory"
import { createSafely } from "./connection-factory"
import { resolveTaskProcessExecution } from "@/engine/task-execution-capsule-binding"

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
  projectBinding?: { identity: string; assertCurrent(): void },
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
    if (closed) throw new ScopedConnectionOwnerClosedError(normalizedID)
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
          const inventory = entries.get(connection_key)?.connection?.capabilitySnapshot ?? emptyInventory
          return Object.freeze({
            ...entry,
            inventory,
            inventory_revision: inventory.inventory_revision,
            status: Object.freeze({ ...entry.status }),
          })
        })
      const ownerRevision = createHash("sha256")
        .update("scoped-mcp-catalog-v1\0")
        .update(
          JSON.stringify(
            canonicalConfigValue({ owner_id: normalizedID, entries: catalog.map(({ inventory, ...entry }) => entry) }),
          ),
        )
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
        if (closed) throw new ScopedConnectionOwnerClosedError(normalizedID)
        projectBinding?.assertCurrent()
        const ownerKey = scopedConnectionGeneration(input)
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
            status: Object.freeze({ ...currentStatus }),
          }),
        )
        if (!entry) {
          let candidate!: OwnedScopedConnectionEntry
          const connecting = createSafely(identity, input.mcp, {
            serverID: input.key,
            credentialOwnerIdentity: projectBinding?.identity,
            signal: options.signal ?? input.signal,
            processAuthority: input.processAuthority,
            cwd: input.cwd,
            credentialAuthority: input.credentialAuthority ?? { kind: "independent" },
            globalTimeout: input.globalTimeout,
            onCleanupPending: (connection) => cleanupPending.add(connection),
            catalogOwnerRef: `scoped-mcp:${normalizedID}`,
            skipToolListVerification: options.skipToolListVerification,
          })
            .then((result) => {
              try {
                projectBinding?.assertCurrent()
              } catch (error) {
                if (result.mcpConnection) cleanupPending.add(result.mcpConnection)
                throw error
              }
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
                if (
                  !retireConnectionEntry(
                    ownerKey,
                    candidate,
                    connection,
                    { status: "disconnected" },
                    "unexpected-close",
                  )
                ) {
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
          projectBinding?.assertCurrent()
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
              allowReconnect && reused && !(error instanceof McpError && error.code === ErrorCode.RequestTimeout)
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
            if (activeConnection && error instanceof McpRuntimeNameCollisionError) {
              retireConnectionEntry(
                ownerKey,
                entry,
                activeConnection,
                { status: "failed", error: credentialSafeErrorMessage(error) },
                "inventory-collision",
              )
            } else if (
              activeConnection &&
              options.retireInvalidInventory &&
              !options.signal?.aborted &&
              !(error instanceof CatalogBindingStaleError) &&
              !(error instanceof ScopedConnectionOwnerClosedError)
            ) {
              retireConnectionEntry(
                ownerKey,
                entry,
                activeConnection,
                { status: "failed", error: credentialSafeErrorMessage(error) },
                "inventory-invalid",
              )
            }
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
              const projectState = ownerState.projectState
              if (projectState) await settleConnectionCleanup(projectState, connection.key, connection)
              else await closeConnection(connection.key, connection)
              cleanupPending.delete(connection)
            }),
          )
          // Revocation rejects the pending catalog reader. The writer owns
          // physical cleanup, including a client returned after revocation.
          for (const result of connections) {
            if (result.status === "rejected" && !(result.reason instanceof CatalogBindingStaleError))
              connectionErrors.push(result.reason)
          }
          for (const result of closeResults) {
            if (result.status === "rejected") connectionErrors.push(result.reason)
          }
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

export async function withScopedClient<T>(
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

  const cleanupPending = new Set<McpConnection>()
  const result = await createSafely(input.key, input.mcp, {
    serverID: input.key,
    processAuthority: input.processAuthority,
    cwd: input.cwd,
    credentialAuthority: input.credentialAuthority ?? { kind: "independent" },
    globalTimeout: input.globalTimeout,
    onCleanupPending: (connection) => cleanupPending.add(connection),
    ...options,
    signal: options.signal ?? input.signal,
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
