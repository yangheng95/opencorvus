import { type Tool as MCPToolDef } from "@modelcontextprotocol/sdk/types.js"
import {
  log,
  type PromptInfo,
  type ResourceInfo,
  type ResourceTemplateInfo,
  type ScopedCapabilitySnapshot,
  type McpConnection,
} from "./contracts"
import { createHash } from "node:crypto"
import { canonicalConfigValue, MCP_PROMPT_NAME_SEPARATOR, MCP_TOOL_NAME_SEPARATOR, projectMcpRuntimeNames } from "./identity"
import { compareCanonicalStrings } from "@/util/canonical-digest"
import { toolDefinitionDigest } from "./tool-binding"
import {
  collectMcpToolPages,
  collectMcpPromptPages,
  collectMcpResourcePages,
  collectMcpResourceTemplatePages,
} from "./pagination"

function capabilityInventoryRevision(input: {
  toolDefinitions: readonly MCPToolDef[]
  promptDefinitions: readonly PromptInfo[]
  resourceDefinitions: readonly ResourceInfo[]
  resourceTemplateDefinitions?: readonly ResourceTemplateInfo[]
}): string {
  const templates = [...(input.resourceTemplateDefinitions ?? [])].sort((left, right) =>
    compareCanonicalStrings(left.uriTemplate, right.uriTemplate),
  )
  return createHash("sha256")
    .update("mcp-capability-inventory-v1\0")
    .update(
      JSON.stringify(
        canonicalConfigValue({
          tools: [...input.toolDefinitions]
            .sort((left, right) => compareCanonicalStrings(left.name, right.name))
            .map((tool) => ({ name: tool.name, definition_digest: toolDefinitionDigest(tool) })),
          prompts: [...input.promptDefinitions].sort((left, right) => compareCanonicalStrings(left.name, right.name)),
          resources: [...input.resourceDefinitions].sort((left, right) => compareCanonicalStrings(left.uri, right.uri)),
          ...(templates.length > 0 ? { resourceTemplates: templates } : {}),
        }),
      ),
    )
    .digest("hex")
}

export const emptyInventory = immutableCapabilitySnapshot({
  toolDefinitions: [],
  promptDefinitions: [],
  resourceDefinitions: [],
  resourceTemplateDefinitions: [],
})

export const SCOPED_INVENTORY_STABILITY_ATTEMPTS = 8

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
  resourceTemplateDefinitions?: readonly ResourceTemplateInfo[]
}): ScopedCapabilitySnapshot {
  const toolDefinitions = [...structuredClone(input.toolDefinitions)].sort((left, right) =>
    compareCanonicalStrings(left.name, right.name),
  )
  const promptDefinitions = [...structuredClone(input.promptDefinitions)].sort((left, right) =>
    compareCanonicalStrings(left.name, right.name),
  )
  const resourceDefinitions = [...structuredClone(input.resourceDefinitions)].sort((left, right) =>
    compareCanonicalStrings(left.uri, right.uri),
  )
  const resourceTemplateDefinitions = [...structuredClone(input.resourceTemplateDefinitions ?? [])].sort((left, right) =>
    compareCanonicalStrings(left.uriTemplate, right.uriTemplate),
  )
  return deepFreezeCapabilityValue({
    tool_definitions: toolDefinitions,
    prompt_definitions: promptDefinitions,
    resource_definitions: resourceDefinitions,
    resource_template_definitions: resourceTemplateDefinitions,
    inventory_revision: capabilityInventoryRevision({
      toolDefinitions,
      promptDefinitions,
      resourceDefinitions,
      resourceTemplateDefinitions,
    }),
  })
}

function assertValidServerCapabilityInventory(
  connection: Pick<McpConnection, "key" | "catalogOwnerRef">,
  snapshot: Pick<ScopedCapabilitySnapshot, "tool_definitions" | "prompt_definitions">,
): void {
  const ownerRef = connection.catalogOwnerRef ?? `mcp-server:${connection.key}`
  projectMcpRuntimeNames({
    ownerRef,
    separator: MCP_TOOL_NAME_SEPARATOR,
    capabilities: snapshot.tool_definitions.map((tool) => ({
      serverID: connection.key,
      capabilityName: tool.name,
      value: tool,
    })),
  })
  projectMcpRuntimeNames({
    ownerRef: `${ownerRef}:prompt`,
    separator: MCP_PROMPT_NAME_SEPARATOR,
    capabilities: snapshot.prompt_definitions.map((prompt) => ({
      serverID: connection.key,
      capabilityName: prompt.name,
      value: prompt,
    })),
  })
}

export function commitConnectionCapabilityInventory(
  connection: McpConnection,
  expected: { snapshot: ScopedCapabilitySnapshot; generation: number },
  input: {
    toolDefinitions: readonly MCPToolDef[]
    promptDefinitions: readonly PromptInfo[]
    resourceDefinitions: readonly ResourceInfo[]
    resourceTemplateDefinitions?: readonly ResourceTemplateInfo[]
  },
  options?: { verifiedTools?: boolean },
): ScopedCapabilitySnapshot | undefined {
  const snapshot = immutableCapabilitySnapshot(input)
  if (connection.listChangeGeneration !== expected.generation) return undefined
  if (connection.capabilitySnapshot !== expected.snapshot) {
    if (connection.capabilitySnapshot.inventory_revision === snapshot.inventory_revision) {
      if (options?.verifiedTools !== false) connection.toolInventoryVerified = true
      return connection.capabilitySnapshot
    }
    return undefined
  }
  assertValidServerCapabilityInventory(connection, snapshot)
  connection.validatePublication?.(snapshot)
  connection.capabilitySnapshot = snapshot
  if (options?.verifiedTools !== false) connection.toolInventoryVerified = true
  log.info("MCP inventory committed", {
    key: connection.key,
    serverID: connection.serverID,
    catalogOwnerRef: connection.catalogOwnerRef,
    inventoryRevision: snapshot.inventory_revision,
    toolCount: snapshot.tool_definitions.length,
    promptCount: snapshot.prompt_definitions.length,
    resourceCount: snapshot.resource_definitions.length,
  })
  return snapshot
}

export async function refreshConnectionCapabilityInventory(
  connection: McpConnection,
  timeout: number,
  kind: "tool" | "prompt" | "resource" | "tool_and_prompt",
  signal?: AbortSignal,
): Promise<void> {
  const client = connection.client
  const capabilities = client.getServerCapabilities()
  for (let attempt = 0; attempt < SCOPED_INVENTORY_STABILITY_ATTEMPTS; attempt++) {
    const current = connection.capabilitySnapshot
    const generation = connection.listChangeGeneration
    const toolDefinitions =
      kind === "tool" || kind === "tool_and_prompt"
        ? capabilities?.tools
          ? await collectMcpToolPages(client, timeout, signal)
          : []
        : current.tool_definitions
    const promptDefinitions =
      kind === "prompt" || kind === "tool_and_prompt"
        ? capabilities?.prompts
          ? await collectMcpPromptPages(client, timeout, signal)
          : []
        : current.prompt_definitions
    const resourceDefinitions =
      kind === "resource"
        ? capabilities?.resources
          ? await collectMcpResourcePages(client, timeout, signal)
          : []
        : current.resource_definitions
    const resourceTemplateDefinitions =
      kind === "resource"
        ? capabilities?.resources
          ? await collectMcpResourceTemplatePages(client, timeout, signal)
          : []
        : (current.resource_template_definitions ?? [])
    if (
      commitConnectionCapabilityInventory(
        connection,
        { snapshot: current, generation },
        { toolDefinitions, promptDefinitions, resourceDefinitions, resourceTemplateDefinitions },
        { verifiedTools: kind === "tool" || kind === "tool_and_prompt" },
      )
    ) {
      return
    }
  }
  throw new Error(
    `MCP server ${connection.key} ${kind} inventory did not stabilize after ${SCOPED_INVENTORY_STABILITY_ATTEMPTS} reads`,
  )
}
