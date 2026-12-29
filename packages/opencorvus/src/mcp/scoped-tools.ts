import {
  type McpConnection,
  type ScopedConnectionInput,
  type ScopedCapabilitySnapshot,
  ScopedCapabilityInventory,
  type ScopedToolInput,
  type CatalogToolBinding,
  CatalogBindingStaleError,
  assertMcpCapability,
} from "./contracts"
import { withScopedClient } from "./scoped-connections"
import {
  SCOPED_INVENTORY_STABILITY_ATTEMPTS,
  commitConnectionCapabilityInventory,
  refreshConnectionCapabilityInventory,
} from "./inventory"
import {
  collectMcpToolPages,
  collectMcpPromptPages,
  collectMcpResourcePages,
  collectMcpResourceTemplatePages,
} from "./pagination"
import { type Tool as MCPToolDef, type CallToolResult } from "@modelcontextprotocol/sdk/types.js"
import { type Tool, dynamicTool } from "ai"
import { isToolVisibilityAppOnly } from "@modelcontextprotocol/ext-apps/app-bridge"
import {
  validatedMcpInputSchema,
  toolDefinitionDigest,
  stableToolUiResourceUri,
  bindExactToolAssertion,
  callToolWithTaskRecovery,
} from "./tool-binding"
import { setMcpToolAuthorityBinding, setMcpAppToolBinding } from "./app-binding"
import { mcpConfigDigest } from "./identity"
import { runtimeToolName, catalogToolBindings } from "./catalog-bindings"

export async function inspectScopedCapabilitySnapshot(input: ScopedConnectionInput): Promise<ScopedCapabilitySnapshot> {
  return withScopedClient(
    input,
    async (client, timeout, connection) => {
      const capabilities = client.getServerCapabilities()
      for (let attempt = 0; attempt < SCOPED_INVENTORY_STABILITY_ATTEMPTS; attempt++) {
        const current = connection.capabilitySnapshot
        const generation = connection.listChangeGeneration
        const snapshot = {
          toolDefinitions: capabilities?.tools ? await collectMcpToolPages(client, timeout, input.signal) : [],
          promptDefinitions: capabilities?.prompts ? await collectMcpPromptPages(client, timeout, input.signal) : [],
          resourceDefinitions: capabilities?.resources
            ? await collectMcpResourcePages(client, timeout, input.signal)
            : [],
          resourceTemplateDefinitions: capabilities?.resources
            ? await collectMcpResourceTemplatePages(client, timeout, input.signal)
            : [],
        }
        const committed = commitConnectionCapabilityInventory(connection, { snapshot: current, generation }, snapshot)
        if (committed) return committed
      }
      throw new Error(
        `Scoped MCP server ${input.key} inventory did not stabilize after ${SCOPED_INVENTORY_STABILITY_ATTEMPTS} reads`,
      )
    },
    {
      skipToolListVerification: true,
      reconnectOnTransportFailure: true,
      retireInvalidInventory: true,
      signal: input.signal,
    },
  )
}

export async function inspectScopedCapabilities(input: ScopedConnectionInput): Promise<ScopedCapabilityInventory> {
  const snapshot = await inspectScopedCapabilitySnapshot(input)
  return ScopedCapabilityInventory.parse({
    tools: snapshot.tool_definitions.map((tool) => tool.name),
    prompts: snapshot.prompt_definitions.map((prompt) => prompt.name),
    resources: snapshot.resource_definitions.map((resource) => resource.uri),
    ...(snapshot.resource_template_definitions?.length
      ? { resourceTemplates: snapshot.resource_template_definitions.map((template) => template.uriTemplate) }
      : {}),
  })
}

function scopedToolFromDefinition(input: Omit<ScopedToolInput, "toolName">, mcpTool: MCPToolDef): Tool {
  if (isToolVisibilityAppOnly(mcpTool)) {
    throw new Error(`Scoped MCP tool ${input.key}/${mcpTool.name} is app-only and cannot be projected to the model`)
  }
  const tool = dynamicTool({
    description: mcpTool.description ?? "",
    inputSchema: validatedMcpInputSchema(mcpTool),
    execute: async (args: unknown, options) =>
      callScopedToolDefinition(input, mcpTool, (args || {}) as Record<string, unknown>, options.abortSignal),
  })
  setMcpToolAuthorityBinding(tool, {
    serverID: input.key,
    configDigest: mcpConfigDigest(input.key, input.mcp),
    toolDigest: toolDefinitionDigest(mcpTool),
    readOnlyHint: mcpTool.annotations?.readOnlyHint === true,
  })
  const resourceURI = stableToolUiResourceUri(mcpTool)
  if (resourceURI) {
    setMcpAppToolBinding(tool, {
      serverID: input.key,
      configDigest: mcpConfigDigest(input.key, input.mcp),
      tool: mcpTool,
      resourceURI,
      withClient: (run) => withScopedClient(input, run),
    })
  }
  return tool
}

export async function scopedTool(input: ScopedToolInput): Promise<Tool> {
  const mcpTool = await scopedToolInfo(input)
  return scopedToolFromDefinition(input, mcpTool)
}

/** Re-read one scoped inventory and materialize only the immutable bound leaf. */
export async function exactScopedCatalogTool(
  input: ScopedConnectionInput & { binding: CatalogToolBinding },
): Promise<Tool> {
  const binding = input.binding
  if (runtimeToolName(binding.server_id, binding.tool_name) !== binding.runtime_name) {
    throw new Error(`MCP Catalog Tool binding ${binding.runtime_name} has a noncanonical runtime name.`)
  }
  if (input.key !== binding.server_id || mcpConfigDigest(input.key, input.mcp) !== binding.config_digest) {
    throw new CatalogBindingStaleError([`tool_binding.${binding.runtime_name}.config_digest`])
  }
  const exactDefinition = async () => {
    const snapshot = await inspectScopedCapabilitySnapshot(input)
    const definition = snapshot.tool_definitions.find((candidate) => candidate.name === binding.tool_name)
    if (!definition || toolDefinitionDigest(definition) !== binding.tool_digest) {
      throw new CatalogBindingStaleError([`tool_binding.${binding.runtime_name}.tool_digest`])
    }
    return definition
  }
  const tool = scopedToolFromDefinition(input, await exactDefinition())
  bindExactToolAssertion(tool, async () => {
    await exactDefinition()
  })
  return tool
}

/** Freeze the currently observed scoped leaf into an exact call-time binding. */
export async function exactScopedTool(input: ScopedToolInput): Promise<Tool> {
  const snapshot = await inspectScopedCapabilitySnapshot(input)
  const binding = catalogToolBindings(input.key, mcpConfigDigest(input.key, input.mcp), snapshot).find(
    (candidate) => candidate.tool_name === input.toolName,
  )
  if (!binding) {
    throw new CatalogBindingStaleError([`tool_binding.${runtimeToolName(input.key, input.toolName)}.tool_digest`])
  }
  return exactScopedCatalogTool({ ...input, binding })
}

async function ensureVerifiedToolInventory(
  connection: McpConnection,
  timeout: number,
  signal?: AbortSignal,
): Promise<void> {
  if (connection.toolInventoryVerified) return
  await refreshConnectionCapabilityInventory(connection, timeout, "tool", signal)
}

export async function scopedToolInfo(input: ScopedToolInput): Promise<MCPToolDef> {
  return withScopedClient(
    input,
    async (_client, timeout, connection) => {
      await ensureVerifiedToolInventory(connection, timeout, input.signal)
      const mcpTool = connection.capabilitySnapshot.tool_definitions.find((item) => item.name === input.toolName)
      if (!mcpTool) throw new Error(`Scoped MCP server ${input.key} does not expose tool ${input.toolName}`)
      return mcpTool
    },
    { signal: input.signal },
  )
}

async function callScopedToolDefinition(
  input: Omit<ScopedToolInput, "toolName">,
  tool: MCPToolDef,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<CallToolResult> {
  assertMcpCapability(`MCP ${input.key}/${tool.name}`, input.mcp.type, input.processAuthority)
  return withScopedClient(
    input,
    async (client, timeout) => callToolWithTaskRecovery({ client, tool, args, timeout, signal }),
    { skipToolListVerification: true, signal },
  )
}

export async function callScopedTool(
  input: ScopedToolInput & { args: Record<string, unknown> },
): Promise<CallToolResult> {
  return withScopedClient(
    input,
    async (client, timeout, connection) => {
      await ensureVerifiedToolInventory(connection, timeout, input.signal)
      const tool = connection.capabilitySnapshot.tool_definitions.find((item) => item.name === input.toolName)
      if (!tool) throw new Error(`Scoped MCP server ${input.key} does not expose tool ${input.toolName}`)
      assertMcpCapability(`MCP ${input.key}/${tool.name}`, input.mcp.type, input.processAuthority)
      return callToolWithTaskRecovery({ client, tool, args: input.args, timeout, signal: input.signal })
    },
    { signal: input.signal },
  )
}
