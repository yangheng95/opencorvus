import type { Client } from "@modelcontextprotocol/sdk/client/index.js"
import type { Tool as MCPToolDef } from "@modelcontextprotocol/sdk/types.js"

/**
 * Pure leaf storage for WeakMap-based MCP tool metadata bindings shared
 * between `mcp/index.ts`, `tool/provider-tool.ts`, and `tool/surface-resolver.ts`.
 * Keeping these WeakMaps in a zero-domain leaf avoids dragging the full MCP
 * client/server stack into business-domain-agnostic `runtime/*` modules.
 */

export type McpAppToolBinding = {
  serverID: string
  configDigest: string
  tool: MCPToolDef
  resourceURI: string
  withClient?: <T>(run: (client: Client, timeout: number) => Promise<T>) => Promise<T>
}

export type McpToolAuthorityBinding = {
  serverID: string
  configDigest: string
  toolDigest: string
  readOnlyHint?: boolean
}

const appToolBindings = new WeakMap<object, McpAppToolBinding>()
const toolAuthorityBindings = new WeakMap<object, McpToolAuthorityBinding>()
const exactToolAssertions = new WeakMap<object, () => Promise<void>>()

export function setMcpAppToolBinding(tool: object, binding: McpAppToolBinding): void {
  appToolBindings.set(tool, binding)
}

export function getMcpAppToolBinding(tool: object): McpAppToolBinding | undefined {
  return appToolBindings.get(tool)
}

export function setMcpToolAuthorityBinding(tool: object, binding: McpToolAuthorityBinding): void {
  toolAuthorityBindings.set(tool, binding)
}

export function getMcpToolAuthorityBinding(tool: object): McpToolAuthorityBinding | undefined {
  return toolAuthorityBindings.get(tool)
}

export function getMcpExactToolAssertion(tool: object): (() => Promise<void>) | undefined {
  return exactToolAssertions.get(tool)
}

export function setMcpExactToolAssertion(tool: object, assertCurrent: () => Promise<void>): void {
  exactToolAssertions.set(tool, assertCurrent)
}

export function copyMcpAppToolBinding(source: object, target: object): void {
  const binding = appToolBindings.get(source)
  if (binding) appToolBindings.set(target, binding)
  const authority = toolAuthorityBindings.get(source)
  if (authority) toolAuthorityBindings.set(target, authority)
  const assertCurrent = exactToolAssertions.get(source)
  if (assertCurrent) exactToolAssertions.set(target, assertCurrent)
}
