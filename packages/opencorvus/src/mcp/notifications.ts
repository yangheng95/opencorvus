import {
  type McpConnection,
  McpRuntimeNameCollisionError,
  ToolsChanged,
  ResourcesChanged,
  PromptsChanged,
  log,
} from "./contracts"
import { queueConnectionCleanup, settleConnectionCleanup } from "./connection-cleanup"
import { GlobalBus } from "@/bus/global"
import { stateSource as configState } from "@/config/project"
import {
  ToolListChangedNotificationSchema,
  ResourceListChangedNotificationSchema,
  PromptListChangedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js"
import { errorMessage, isMcpConfigured, mcpConfigDigest, mcpConfigIdentity } from "./identity"
import { hostSessionConnectionOwners, sameMcpDirectory, stateSource, type SessionConnection } from "./instance-state"
import { refreshConnectionCapabilityInventory } from "./inventory"

export function configuredSessionEntry(session: SessionConnection, serverID: string, digest: string) {
  if (session.attachment || session.serverName !== serverID) return
  try {
    return session.owner.catalogSnapshot().entries.find(
      entry => entry.server_id === serverID && entry.config_digest === digest && entry.status.status === "connected",
    )
  } catch {
    // A closing owner can no longer supply a live inventory.
    return undefined
  }
}

// Notifications can outlive their request context. Inspect only already-published
// owners, without opening a project or reconnecting a disabled server.
function matchingProjectConnection(directory: string, source: McpConnection) {
  const key = source.serverID
  const project = stateSource.peekResolved(directory)
  const target = project?.connections[key]
  if (!project || !target || target === source || project.status[key]?.status !== "connected") return
  const configured = configState.peekResolved(directory)?.config.mcp?.[key]
  if (!isMcpConfigured(configured) || configured.enabled === false) return
  if (
    target.serverID !== key ||
    target.ownerGeneration !== project.durableGeneration[key] ||
    target.configIdentity !== project.durableIdentity[key] ||
    target.configIdentity !== source.configIdentity ||
    target.configIdentity !== mcpConfigIdentity(configured)
  ) return
  const digest = mcpConfigDigest(key, configured)
  for (const session of hostSessionConnectionOwners.peek(directory)?.values() ?? []) {
    if (session.projectID !== project.projectID || session.owner.id !== source.key) continue
    if (session.ownerDirectory && !sameMcpDirectory(session.ownerDirectory, directory)) continue
    // The same session/server key can be reused after a transport replacement.
    if (configuredSessionEntry(session, key, digest)?.inventory === source.capabilitySnapshot) return target
  }
}

export function registerNotificationHandlers(directory: string, connection: McpConnection, timeout: number) {
  const { client, serverID } = connection
  async function changed(
    kind: "tool" | "prompt" | "resource",
    event: typeof ToolsChanged | typeof ResourcesChanged | typeof PromptsChanged,
  ) {
    log.info("MCP list changed", { server: serverID, kind })
    connection.listChangeGeneration++
    const project = matchingProjectConnection(directory, connection)
    try {
      await refreshConnectionCapabilityInventory(connection, timeout, kind)
      if (project) {
        if (matchingProjectConnection(directory, connection) !== project) return
        project.listChangeGeneration++
        await refreshConnectionCapabilityInventory(project, timeout, kind)
      }
    } catch (error) {
      if (error instanceof McpRuntimeNameCollisionError) {
        const message = errorMessage(error)
        const state = stateSource.peekResolved(directory)
        const collidingProject =
          state && (state.connections[serverID] === connection || (project && state.connections[serverID] === project))
            ? state.connections[serverID]
            : undefined
        if (state && collidingProject) {
          state.status[serverID] = { status: "failed", error: message }
          queueConnectionCleanup(state, serverID, collidingProject)
          await settleConnectionCleanup(state, serverID, collidingProject).catch((cleanupError) => {
            log.warn("failed to close colliding MCP connection after capability notification", {
              server: serverID,
              kind,
              error: errorMessage(cleanupError),
            })
          })
          const { CapabilityCatalogCache } = await import("@/capability/catalog")
          const owner = connection.catalogOwnerRef ?? "mcp-config"
          await CapabilityCatalogCache.invalidate(owner === "mcp-config" ? owner : [owner, "mcp-config"])
        }
        log.error("MCP capability refresh failed due to runtime name collision; retired connection", {
          server: serverID,
          kind,
          error: message,
        })
        return
      }
      log.warn("MCP capability refresh rejected; preserving previous valid inventory", {
        server: serverID,
        kind,
        error: errorMessage(error),
      })
      return
    }
    const { CapabilityCatalogCache } = await import("@/capability/catalog")
    const owner = connection.catalogOwnerRef ?? "mcp-config"
    await CapabilityCatalogCache.invalidate(project ? [owner, "mcp-config"] : owner)
    if (project && matchingProjectConnection(directory, connection) !== project) return
    await GlobalBus.emit("event", {
      directory,
      payload: { type: event.type, properties: { server: serverID } },
    })
  }
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => changed("tool", ToolsChanged))
  client.setNotificationHandler(ResourceListChangedNotificationSchema, () => changed("resource", ResourcesChanged))
  client.setNotificationHandler(PromptListChangedNotificationSchema, () => changed("prompt", PromptsChanged))
}
