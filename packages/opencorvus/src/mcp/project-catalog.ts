import z from "zod"
import { Config } from "../config/config"
import {
  hostSessionConnectionOwners,
  owningProjectDirectory,
  sameMcpDirectory,
  state,
  stateSource,
} from "./instance-state"
import { type McpState, type McpEntry, Status, type CatalogSnapshot, type ScopedCatalogEntry } from "./contracts"
import { entries } from "@/util/object"
import { effectiveRuntimeMcp } from "./project-connections"
import {
  isMcpConfigured,
  mcpConfigIdentity,
  mcpConfigDigest,
  projectMcpRuntimeNames,
  canonicalConfigValue,
} from "./identity"
import { Instance } from "../project/instance"
import { compareCanonicalStrings } from "@/util/canonical-digest"
import { type Tool as MCPToolDef } from "@modelcontextprotocol/sdk/types.js"
import { toolDefinitionDigest } from "./tool-binding"
import { createHash } from "node:crypto"

function liveHostSessionCatalogEntry(
  serverName: string,
  expectedDigest: string,
  projectID?: string,
): ScopedCatalogEntry | undefined {
  let directory: string
  let activeProjectID = projectID
  try {
    directory = Instance.directory
    activeProjectID ??= Instance.project.id
  } catch {
    return undefined
  }
  for (const active of hostSessionConnectionOwners.inspectAll()) {
    const sameDirectory = sameMcpDirectory(active.key, directory)
    for (const connection of active.state.values()) {
      if (connection.attachment || connection.serverName !== serverName) continue
      if (!sameDirectory && (!activeProjectID || connection.projectID !== activeProjectID)) continue
      try {
        const match = connection.owner
          .catalogSnapshot()
          .entries.find(
            (entry) =>
              entry.server_id === serverName &&
              entry.config_digest === expectedDigest &&
              entry.status.status === "connected",
          )
        if (match) return match
      } catch {
        // Skip owners closing concurrently with inspection.
      }
    }
  }
  return undefined
}

async function runInOwningProject<R>(fn: () => Promise<R>, explicitDirectory?: string): Promise<R> {
  const target = owningProjectDirectory(explicitDirectory)
  if (sameMcpDirectory(target, Instance.directory)) return fn()
  return Instance.provideProjectIdentity({ directory: target, fn })
}

export async function projectStatus() {
  return runInOwningProject(async () => {
    const project = await Config.getProject()
    return catalogStatusProjection(await state(), project.mcp as Config.Info["mcp"])
  })
}

export function catalogStatusProjection(s: McpState | undefined, config: Record<string, McpEntry> = {}) {
  const result: Record<string, Status> = {}

  // Include all configured MCPs from config, not just connected ones
  for (const [key, configuredMcp] of entries(config)) {
    const mcp = s ? effectiveRuntimeMcp(s, key, configuredMcp) : configuredMcp

    if (mcp.enabled === false) {
      result[key] = { status: "disabled" }
      continue
    }
    if (!isMcpConfigured(mcp)) continue
    const projected =
      s && s.statusIdentity[key] === mcpConfigIdentity(mcp)
        ? (s.status[key] ?? { status: "disconnected" })
        : { status: "disconnected" as const }
    if (projected.status === "disconnected" && liveHostSessionCatalogEntry(key, mcpConfigDigest(key, mcp), s?.projectID)) {
      result[key] = { status: "connected" }
      continue
    }
    result[key] = projected
  }

  return result
}

export async function status() {
  return runInOwningProject(async () => catalogStatusProjection(await state(), (await Config.get()).mcp))
}

export const DiscoveredToolSummary = z.object({
  name: z.string(),
  description: z.string().optional(),
})
export type DiscoveredToolSummary = z.infer<typeof DiscoveredToolSummary>

export async function discoveredTools(): Promise<Record<string, DiscoveredToolSummary[]>> {
  return runInOwningProject(async () => {
    const s = await state()
    const config = (await Config.get()).mcp ?? {}
    const result: Record<string, DiscoveredToolSummary[]> = {}
    for (const [key, configuredMcp] of entries(config)) {
      const mcp = effectiveRuntimeMcp(s, key, configuredMcp)
      if (!isMcpConfigured(mcp) || mcp.enabled === false) continue
      const connection = s.connections[key]
      if (connection && connection.configIdentity === mcpConfigIdentity(mcp)) {
        result[key] = connection.capabilitySnapshot.tool_definitions.map((tool) => ({
          name: tool.name,
          ...(tool.description ? { description: tool.description } : {}),
        }))
        continue
      }
      const statusEntry = s.statusIdentity[key] === mcpConfigIdentity(mcp) ? s.status[key] : undefined
      if (statusEntry?.status === "disabled") continue
      const live = liveHostSessionCatalogEntry(key, mcpConfigDigest(key, mcp), s.projectID)
      if (!live) continue
      result[key] = live.inventory.tool_definitions.map((tool) => ({
        name: tool.name,
        ...(tool.description ? { description: tool.description } : {}),
      }))
    }
    return result
  })
}

/** Publish a complete config/status identity without initializing MCP state.
 * The full config participates only through an irreversible digest; discovery
 * never exposes credentials or owns staged credential settlement. */
export async function observedCatalogSnapshot(
  configInput?: Config.Info,
  ownerDirectory?: string,
): Promise<CatalogSnapshot> {
  const targetDirectory = owningProjectDirectory(ownerDirectory)
  const existing = stateSource.inspectAll().find((entry) => sameMcpDirectory(entry.key, targetDirectory))
  const cfg = configInput ?? (await runInOwningProject(() => Config.get(), targetDirectory))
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
