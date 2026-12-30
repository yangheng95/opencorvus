import { awaitWithAbort } from "@/util/abort"
import { compareCanonicalStrings } from "@/util/canonical-digest"
import { ErrorCode, McpError, type Tool as MCPToolDef } from "@modelcontextprotocol/sdk/types.js"
import {
  type MCPClient,
  mcpRequestOptions,
  type PromptInfo,
  type ResourceInfo,
  type ResourceTemplateInfo,
} from "./contracts"

const SCOPED_CAPABILITY_LIMIT = 2_048

const SCOPED_CAPABILITY_PAGE_LIMIT = 128

async function collectScopedCapabilityPages<T>(input: {
  kind: "tool" | "prompt" | "resource" | "resource template"
  signal?: AbortSignal
  list: (cursor: string | undefined) => Promise<{ items: T[]; nextCursor?: string }>
}): Promise<T[]> {
  const result: T[] = []
  const cursors = new Set<string>()
  let cursor: string | undefined
  for (let count = 0; count < SCOPED_CAPABILITY_PAGE_LIMIT; count++) {
    input.signal?.throwIfAborted()
    const page = await awaitWithAbort(input.list(cursor), input.signal)
    input.signal?.throwIfAborted()
    if (result.length + page.items.length > SCOPED_CAPABILITY_LIMIT) {
      throw new Error(`Scoped MCP server exceeds the ${SCOPED_CAPABILITY_LIMIT} ${input.kind} capability limit`)
    }
    result.push(...page.items)
    cursor = page.nextCursor
    if (cursor === undefined) return result
    if (cursors.has(cursor)) throw new Error(`Scoped MCP server repeated ${input.kind} pagination cursor ${cursor}`)
    cursors.add(cursor)
  }
  throw new Error(`Scoped MCP ${input.kind} inventory exceeds the ${SCOPED_CAPABILITY_PAGE_LIMIT} page limit`)
}

function checkCapabilityIDs(kind: "tool" | "prompt" | "resource" | "resource template", names: string[]) {
  const seen = new Set<string>()
  for (const name of names) {
    if (seen.has(name)) {
      throw new Error(`Scoped MCP server repeats ${kind} capability ${JSON.stringify(name)}`)
    }
    seen.add(name)
  }
}

export async function collectMcpToolDefinitionPages(
  list: (cursor: string | undefined) => Promise<{ tools: MCPToolDef[]; nextCursor?: string }>,
  signal?: AbortSignal,
): Promise<MCPToolDef[]> {
  const tools = await collectScopedCapabilityPages({
    kind: "tool",
    signal,
    async list(cursor) {
      const page = await list(cursor)
      return { items: page.tools, nextCursor: page.nextCursor }
    },
  })
  checkCapabilityIDs(
    "tool",
    tools.map((tool) => tool.name),
  )
  return tools.sort((left, right) => compareCanonicalStrings(left.name, right.name))
}

export async function collectMcpToolPages(
  client: Pick<MCPClient, "listTools">,
  timeout: number,
  signal?: AbortSignal,
): Promise<MCPToolDef[]> {
  return collectMcpToolDefinitionPages(
    (cursor) => client.listTools(cursor !== undefined ? { cursor } : undefined, mcpRequestOptions(timeout, signal)),
    signal,
  )
}

export async function collectMcpPromptPages(
  client: MCPClient,
  timeout: number,
  signal?: AbortSignal,
): Promise<PromptInfo[]> {
  const prompts = await collectScopedCapabilityPages({
    kind: "prompt",
    signal,
    async list(cursor) {
      const page = await client.listPrompts(
        cursor !== undefined ? { cursor } : undefined,
        mcpRequestOptions(timeout, signal),
      )
      return { items: page.prompts, nextCursor: page.nextCursor }
    },
  })
  checkCapabilityIDs(
    "prompt",
    prompts.map((prompt) => prompt.name),
  )
  return prompts.sort((left, right) => compareCanonicalStrings(left.name, right.name))
}

export async function collectMcpResourcePages(
  client: Pick<MCPClient, "listResources">,
  timeout: number,
  signal?: AbortSignal,
): Promise<ResourceInfo[]> {
  const resources = await collectScopedCapabilityPages({
    kind: "resource",
    signal,
    async list(cursor) {
      const page = await client.listResources(
        cursor !== undefined ? { cursor } : undefined,
        mcpRequestOptions(timeout, signal),
      )
      return { items: page.resources, nextCursor: page.nextCursor }
    },
  })
  checkCapabilityIDs(
    "resource",
    resources.map((resource) => resource.uri),
  )
  return resources.sort((left, right) => compareCanonicalStrings(left.uri, right.uri))
}

export async function collectMcpResourceTemplatePages(
  client: Pick<MCPClient, "listResourceTemplates">,
  timeout: number,
  signal?: AbortSignal,
): Promise<ResourceTemplateInfo[]> {
  try {
    const templates = await collectScopedCapabilityPages({
      kind: "resource template",
      signal,
      async list(cursor) {
        const page = await client.listResourceTemplates(
          cursor !== undefined ? { cursor } : undefined,
          mcpRequestOptions(timeout, signal),
        )
        return { items: page.resourceTemplates, nextCursor: page.nextCursor }
      },
    })
    checkCapabilityIDs(
      "resource template",
      templates.map((template) => template.uriTemplate),
    )
    return templates.sort((left, right) => compareCanonicalStrings(left.uriTemplate, right.uriTemplate))
  } catch (error) {
    if (error instanceof McpError && error.code === ErrorCode.MethodNotFound) {
      return []
    }
    throw error
  }
}
