import { type McpConnection, ToolsChanged, ResourcesChanged, PromptsChanged, log } from "./contracts"
import { GlobalBus } from "@/bus/global"
import {
  ToolListChangedNotificationSchema,
  ResourceListChangedNotificationSchema,
  PromptListChangedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js"
import { refreshConnectionCapabilityInventory } from "./inventory"

export function registerNotificationHandlers(directory: string, connection: McpConnection, timeout: number) {
  const { client, serverID } = connection
  async function changed(
    kind: "tool" | "prompt" | "resource",
    event: typeof ToolsChanged | typeof ResourcesChanged | typeof PromptsChanged,
  ) {
    log.info("MCP list changed", { server: serverID, kind })
    connection.listChangeGeneration++
    await refreshConnectionCapabilityInventory(connection, timeout, kind)
    const { CapabilityCatalogCache } = await import("@/capability/catalog")
    await CapabilityCatalogCache.invalidate(connection.catalogOwnerRef ?? "mcp-config")
    await GlobalBus.emit("event", {
      directory,
      payload: { type: event.type, properties: { server: serverID } },
    })
  }
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => changed("tool", ToolsChanged))
  client.setNotificationHandler(ResourceListChangedNotificationSchema, () => changed("resource", ResourcesChanged))
  client.setNotificationHandler(PromptListChangedNotificationSchema, () => changed("prompt", PromptsChanged))
}
