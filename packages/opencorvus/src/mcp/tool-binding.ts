import z from "zod/v4"
import {
  type CallToolResult,
  type Tool as MCPToolDef,
  CallToolResultSchema,
  CreateTaskResultSchema,
  McpError,
  ErrorCode,
  ResultSchema,
} from "@modelcontextprotocol/sdk/types.js"
import { type JSONSchema7, type Tool, dynamicTool, jsonSchema } from "ai"
import {
  type MCPClient,
  type ProcessAuthority,
  assertMcpCapability,
  type AppToolBinding,
  type ToolAuthorityBinding,
  mcpRequestOptions,
} from "./contracts"
import { Config } from "../config/config"
import {
  setMcpToolAuthorityBinding,
  setMcpAppToolBinding,
  getMcpAppToolBinding,
  getMcpToolAuthorityBinding,
  getMcpExactToolAssertion,
  setMcpExactToolAssertion,
  copyMcpAppToolBinding,
} from "./app-binding"
import { createHash } from "node:crypto"
import { canonicalConfigValue } from "./identity"
import * as PermissionEffects from "@/permission/authority-effects"
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv"
import type { JsonSchemaType } from "@modelcontextprotocol/sdk/validation/types.js"

const appToolResults = new WeakMap<object, CallToolResult>()

export function stableToolUiResourceUri(tool: MCPToolDef): string | undefined {
  const ui = (tool._meta as { ui?: unknown } | undefined)?.ui
  if (ui === undefined) return undefined
  if (!ui || typeof ui !== "object" || Array.isArray(ui)) {
    throw new Error(`MCP tool ${tool.name} _meta.ui must be an object`)
  }
  const resourceURI = (ui as { resourceUri?: unknown }).resourceUri
  if (resourceURI === undefined) return undefined
  if (typeof resourceURI !== "string" || !resourceURI.startsWith("ui://")) {
    throw new Error(`MCP tool ${tool.name} _meta.ui.resourceUri must use ui://`)
  }
  return resourceURI
}

const mcpInputValidator = new AjvJsonSchemaValidator()

// Convert MCP tool definition to AI SDK Tool type
export function inputSchemaForMcpTool(mcpTool: MCPToolDef): JSONSchema7 {
  const inputSchema = mcpTool.inputSchema

  return {
    ...(inputSchema as JSONSchema7),
    type: "object",
    properties: (inputSchema.properties ?? {}) as JSONSchema7["properties"],
    ...(inputSchema.additionalProperties === undefined ? { additionalProperties: false } : {}),
  }
}

export function validatedMcpInputSchema(mcpTool: MCPToolDef) {
  const schema = inputSchemaForMcpTool(mcpTool)
  const validate = mcpInputValidator.getValidator(schema as JsonSchemaType)
  return jsonSchema(schema, {
    validate(value) {
      const check = validate(value)
      if (check.valid) return { success: true, value }
      return {
        success: false,
        error: new Error(
          `Invalid input for MCP tool ${mcpTool.name}: ${check.errorMessage ?? "schema validation failed"}`,
        ),
      }
    },
  })
}

export function convertMcpTool(
  mcpTool: MCPToolDef,
  currentClient: () => MCPClient,
  timeout: number,
  source: {
    serverID: string
    configDigest: string
    type: Config.Mcp["type"]
    processAuthority: ProcessAuthority
  },
): Tool {
  const tool = dynamicTool({
    description: mcpTool.description ?? "",
    inputSchema: validatedMcpInputSchema(mcpTool),
    execute: async (args: unknown, options) => {
      assertMcpCapability(`MCP ${source.serverID}/${mcpTool.name}`, source.type, source.processAuthority)
      return callToolWithTaskRecovery({
        client: currentClient(),
        tool: mcpTool,
        args: (args || {}) as Record<string, unknown>,
        timeout,
        signal: options.abortSignal,
      })
    },
  })
  setMcpToolAuthorityBinding(tool, {
    serverID: source.serverID,
    configDigest: source.configDigest,
    toolDigest: toolDefinitionDigest(mcpTool),
    readOnlyHint: mcpTool.annotations?.readOnlyHint === true,
  })
  const resourceURI = stableToolUiResourceUri(mcpTool)
  if (resourceURI) {
    setMcpAppToolBinding(tool, {
      ...source,
      tool: mcpTool,
      resourceURI,
    })
  }
  return tool
}

export function appToolBinding(tool: object): AppToolBinding | undefined {
  return getMcpAppToolBinding(tool)
}

export function toolAuthorityBinding(tool: object): ToolAuthorityBinding | undefined {
  return getMcpToolAuthorityBinding(tool)
}

export function exactToolAssertion(tool: object): (() => Promise<void>) | undefined {
  return getMcpExactToolAssertion(tool)
}

export function bindExactToolAssertion(tool: object, assertCurrent: () => Promise<void>): void {
  setMcpExactToolAssertion(tool, assertCurrent)
}

export function toolDefinitionDigest(tool: MCPToolDef): string {
  return createHash("sha256")
    .update(JSON.stringify(canonicalConfigValue(tool)))
    .digest("hex")
}

export function copyAppToolBinding(source: object, target: object): void {
  copyMcpAppToolBinding(source, target)
}

export function bindAppToolResult<T extends object>(output: T, result: CallToolResult): T {
  appToolResults.set(output, result)
  return output
}

export function appToolResult(output: object): CallToolResult | undefined {
  return appToolResults.get(output)
}

/** Start a task once. A resumed invocation joins the same status and result path. */
export async function callToolWithTaskRecovery(input: {
  client: MCPClient
  tool: MCPToolDef
  args: Record<string, unknown>
  timeout: number
  signal?: AbortSignal
}): Promise<CallToolResult> {
  const { client, tool, signal } = input
  const options = { ...mcpRequestOptions(input.timeout), signal }
  let { task } = PermissionEffects.requireMcpExecutionContext()
  if (!task) {
    const params = { name: tool.name, arguments: input.args }
    const support = tool.execution?.taskSupport
    if (support !== "optional" && support !== "required") {
      return CallToolResultSchema.parse(await client.callTool(params, CallToolResultSchema, options))
    }
    const created = await client.request({ method: "tools/call", params }, CreateTaskResultSchema, {
      ...options,
      task: {},
    })
    task = PermissionEffects.recordMcpTask(created.task)
  }

  while (task.status === "working") {
    const pollInterval = task.pollInterval ?? 1_000
    await new Promise<void>((resolve, reject) => {
      const finish = () => {
        if (signal) signal.removeEventListener("abort", aborted)
        resolve()
      }
      const timer = setTimeout(finish, pollInterval)
      const aborted = () => {
        clearTimeout(timer)
        reject(signal?.reason ?? new Error("MCP task recovery was aborted"))
      }
      if (signal?.aborted) aborted()
      else signal?.addEventListener("abort", aborted, { once: true })
    })
    task = PermissionEffects.recordMcpTask(await client.experimental.tasks.getTask(task.taskId, options))
  }
  if (task.status === "failed" || task.status === "cancelled") {
    throw new McpError(
      ErrorCode.InternalError,
      `MCP task ${task.taskId} ended as ${task.status}: ${task.statusMessage ?? "no status message"}`,
    )
  }

  // Both completed and input_required use the result channel. The latter
  // also carries requests for input until the operation reaches a terminal state.
  const response = await client.experimental.tasks.getTaskResult(task.taskId, ResultSchema, options)
  PermissionEffects.markMcpTaskResultReceived()
  const parsed = CallToolResultSchema.safeParse(response)
  if (!parsed.success)
    throw new McpError(ErrorCode.InvalidParams, `Invalid result for ${tool.name}: ${z.prettifyError(parsed.error)}`)
  const result = parsed.data
  if (tool.outputSchema) {
    if (!result.structuredContent && !result.isError)
      throw new McpError(ErrorCode.InvalidRequest, `Tool ${tool.name} did not return the required structured content`)
    if (result.structuredContent) {
      const validate = new AjvJsonSchemaValidator().getValidator(tool.outputSchema)
      const check = validate(result.structuredContent)
      if (!check.valid)
        throw new McpError(ErrorCode.InvalidParams, `Invalid structured result for ${tool.name}: ${check.errorMessage}`)
    }
  }
  return result
}
