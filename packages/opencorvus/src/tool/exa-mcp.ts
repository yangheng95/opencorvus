import { abortAfterAny } from "../util/abort"
import { readHttpResponseBody } from "../util/http-response-body"
import { EffectiveConfig } from "@/config/effective"
import { Instance } from "../project/instance"
import { Sandbox } from "../sandbox"
import { proxiedFetchInit, resolveNetworkProxy } from "../util/network-proxy"
import type { SessionExecutionAuthority } from "@/engine/task-session-lineage"
import { assertTaskNetworkCapability } from "@/engine/task-execution-capsule-binding"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"
import { createParser } from "eventsource-parser"
import {
  CallToolResultSchema,
  JSONRPCMessageSchema,
  JSONRPCErrorResponseSchema,
  JSONRPCResultResponseSchema,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js"

export const EXA_MCP_TOOLS = { webSearch: "web_search_exa", codeSearch: "get_code_context_exa" } as const
const endpoint = new URL("https://mcp.exa.ai/mcp")
endpoint.searchParams.set("tools", Object.values(EXA_MCP_TOOLS).join(","))
const EXA_MCP_URL = endpoint.toString()
const MAX_EXA_RESPONSE_BYTES = 5 * 1024 * 1024
const MAX_EXA_ERROR_BYTES = 256 * 1024

export interface ExaMcpResult {
  result: CallToolResult
  text: string
}

export const ExaMcpFailure = NamedError.create(
  "ExaMcpFailure",
  z.object({
    code: z.enum(["rate_limited", "tool_error", "protocol_error", "invalid_response"]),
    toolName: z.string(),
    message: z.string(),
    result: CallToolResultSchema.optional(),
    rpcError: JSONRPCErrorResponseSchema.shape.error.optional(),
  }),
)

export function decodeExaMcpResponse(
  responseText: string,
  contentType: string,
  toolName: string,
  label: string,
  requestID: number | string,
): ExaMcpResult {
  const messages: unknown[] = []
  const mediaType = contentType.split(";", 1)[0].trim().toLowerCase()
  const parseJsonPayload = (raw: string): unknown => {
    try {
      return JSON.parse(raw)
    } catch (error) {
      throw new ExaMcpFailure(
        {
          code: "invalid_response",
          toolName,
          message: `${label}: malformed JSON MCP response`,
        },
        { cause: error },
      )
    }
  }
  if (mediaType === "application/json") messages.push(parseJsonPayload(responseText))
  else if (mediaType === "text/event-stream") {
    const parser = createParser({
      onEvent: (event) => {
        if (!event.data.trim()) return
        messages.push(parseJsonPayload(event.data))
      },
    })
    parser.feed(responseText)
  } else {
    throw new ExaMcpFailure({
      code: "invalid_response",
      toolName,
      message: `${label}: unsupported MCP content type ${contentType}`,
    })
  }
  for (const input of messages) {
    const parsedMessage = JSONRPCMessageSchema.safeParse(input)
    if (!parsedMessage.success) {
      throw new ExaMcpFailure(
        {
          code: "invalid_response",
          toolName,
          message: `${label}: invalid JSON-RPC MCP message`,
        },
        { cause: parsedMessage.error },
      )
    }
    const message = parsedMessage.data
    if (!("id" in message) || message.id !== requestID) continue
    const failure = JSONRPCErrorResponseSchema.safeParse(message)
    if (failure.success)
      throw new ExaMcpFailure({
        code: "protocol_error",
        toolName,
        message: `${label}: ${failure.data.error.message}`,
        rpcError: failure.data.error,
      })
    const response = JSONRPCResultResponseSchema.safeParse(message)
    if (!response.success) continue
    const parsedResult = CallToolResultSchema.safeParse(response.data.result)
    if (!parsedResult.success) {
      throw new ExaMcpFailure(
        {
          code: "invalid_response",
          toolName,
          message: `${label}: invalid MCP tool result payload`,
        },
        { cause: parsedResult.error },
      )
    }
    const result = parsedResult.data
    const text = result.content.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("\n\n")
    const rateLimited = result._meta?.["ai.exa/rateLimited"] === true
    if (rateLimited || result.isError === true)
      throw new ExaMcpFailure({
        code: rateLimited ? "rate_limited" : "tool_error",
        toolName,
        message: `${label}: ${text || JSON.stringify(result)}`,
        result,
      })
    return { result, text }
  }
  throw new ExaMcpFailure({
    code: "invalid_response", toolName, message: `${label}: missing terminal JSON-RPC response for request ${requestID}`,
  })
}

/**
 * Single source for the Exa MCP transport.
 *
 * POSTs a JSON-RPC `tools/call` to mcp.exa.ai, parses the Server-Sent Events
 * (SSE) or standard JSON response and preserves the complete current MCP result.
 * Shared by `websearch` (`web_search_exa`) and `external_code_search`
 * (`get_code_context_exa`). Hypertext Transfer Protocol (HTTP) plumbing remains
 * one implementation; callers differ only by method name, arguments, and
 * timeout. EXA_API_KEY (when set) is sent as `x-api-key`.
 *
 * @returns complete result plus joined text blocks for the matching request.
 * @throws ExaMcpFailure for protocol, tool, or explicit provider rate-limit responses.
 * @throws Error on non-2xx HTTP, or `"<label> request timed out"` on abort
 *   (internal deadline or caller signal).
 */
export async function exaMcpCall(opts: {
  /** Exa MCP tool name, e.g. "web_search_exa" | "get_code_context_exa". */
  name: string
  arguments: Record<string, unknown>
  /** Internal deadline (ms). Combined with the optional caller signal. */
  timeoutMs: number
  /** Caller abort (task cancel / per-tool ctx.abort). */
  signal?: AbortSignal
  /** Human label for timeout / error messages, e.g. "Web search". */
  label: string
  executionAuthority: SessionExecutionAuthority
}): Promise<ExaMcpResult> {
  if (opts.executionAuthority.kind === "task") {
    assertTaskNetworkCapability({ taskID: opts.executionAuthority.taskID, capability: opts.label })
  }
  const config = await EffectiveConfig.effective({ sessionID: opts.executionAuthority.sessionID })
  let workspaceRoot = process.cwd()
  try {
    workspaceRoot = Instance.directory
  } catch {
    // Standalone tool invocation outside Instance context still enforces env/global sandbox policy.
  }
  const sandboxPolicy = Sandbox.resolvePolicy(workspaceRoot, {
    config: config.sandbox,
    securityPreset: config.security_preset,
  })
  const proxyUrl = resolveNetworkProxy(config, "webResearch")
  const { signal, clearTimeout } = abortAfterAny(opts.timeoutMs, ...(opts.signal ? [opts.signal] : []))
  try {
    const headers: Record<string, string> = {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    }
    const exaKey = process.env.EXA_API_KEY
    if (exaKey) headers["x-api-key"] = exaKey
    const requestID = crypto.randomUUID()
    const requestBody = JSON.stringify({
      jsonrpc: "2.0",
      id: requestID,
      method: "tools/call",
      params: { name: opts.name, arguments: opts.arguments },
    })

    const { owner } = await Sandbox.fetchWithRedirectGuard({
      policy: sandboxPolicy,
      url: EXA_MCP_URL,
      signal,
      skipDnsResolution: Boolean(proxyUrl),
      buildInit: (requestSignal) =>
        proxiedFetchInit(
          {
            method: "POST",
            credentials: "same-origin",
            headers,
            body: requestBody,
            signal: requestSignal,
            redirect: "manual",
          },
          proxyUrl,
          "webResearch",
        ),
    })
    const { response } = owner

    if (!response.ok) {
      const errorText = new TextDecoder().decode(
        await readHttpResponseBody(owner, {
          maxBytes: MAX_EXA_ERROR_BYTES,
          error: () => new Error(`${opts.label} error (${response.status}): response body exceeded 256KB limit`),
        }),
      )
      throw new Error(`${opts.label} error (${response.status}): ${errorText}`)
    }

    const responseText = new TextDecoder().decode(
      await readHttpResponseBody(owner, {
        maxBytes: MAX_EXA_RESPONSE_BYTES,
        error: () =>
          new ExaMcpFailure({
            code: "invalid_response",
            toolName: opts.name,
            message: `${opts.label}: response exceeded 5MB limit`,
          }),
      }),
    )
    return decodeExaMcpResponse(responseText, response.headers.get("content-type") ?? "", opts.name, opts.label, requestID)
  } catch (error) {
    if (opts.signal?.aborted) {
      throw error
    }
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(`${opts.label} request timed out`, { cause: error })
    }
    throw error
  } finally {
    clearTimeout()
  }
}
