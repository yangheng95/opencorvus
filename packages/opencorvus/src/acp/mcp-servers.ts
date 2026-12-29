import { RequestError, type AnyMessage, type McpServer, type Stream } from "@agentclientprotocol/sdk"
import { McpConfigSchema } from "@/config/mcp-schema"
import type { Config } from "@/config/config"

const SESSION_MCP_SERVER_METHODS = new Set([
  "session/new",
  "session/load",
  "session/fork",
  "session/resume",
])

export type AcpMcpValidationFailure = {
  path: string
  message: string
  name?: string
  indices?: [number, number]
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function validateNameValueList(
  raw: unknown,
  path: string,
  options?: { validateEnvName?: boolean; validateHeaderName?: boolean },
): AcpMcpValidationFailure | undefined {
  if (!Array.isArray(raw)) {
    return { path, message: `${path} must be an array of { name, value } entries` }
  }
  const seenNames = new Map<string, number>()
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i]
    if (!isPlainRecord(entry)) {
      return { path: `${path}[${i}]`, message: `${path}[${i}] must be an object with string name and value` }
    }
    if (typeof entry.name !== "string" || entry.name.length === 0) {
      return { path: `${path}[${i}].name`, message: `${path}[${i}].name must be a non-empty string` }
    }
    if (options?.validateEnvName) {
      const parsedName = McpConfigSchema.McpEnvName.safeParse(entry.name)
      if (!parsedName.success) {
        return {
          path: `${path}[${i}].name`,
          message: parsedName.error.issues[0]?.message ?? `${path}[${i}].name is not a valid environment variable name`,
        }
      }
      const existing = seenNames.get(entry.name)
      if (existing !== undefined) {
        return {
          path: `${path}[${i}].name`,
          name: entry.name,
          indices: [existing, i],
          message: `Duplicate environment variable "${entry.name}" at ${path}[${existing}] and ${path}[${i}]`,
        }
      }
      seenNames.set(entry.name, i)
    }
    if (options?.validateHeaderName) {
      const parsedHeaderName = McpConfigSchema.McpHeaderName.safeParse(entry.name)
      if (!parsedHeaderName.success) {
        return {
          path: `${path}[${i}].name`,
          message: parsedHeaderName.error.issues[0]?.message ?? `${path}[${i}].name is not a valid HTTP header name`,
        }
      }
      const normalized = entry.name.toLowerCase()
      const existing = seenNames.get(normalized)
      if (existing !== undefined) {
        return {
          path: `${path}[${i}].name`,
          name: entry.name,
          indices: [existing, i],
          message: `Duplicate HTTP header "${entry.name}" at ${path}[${existing}] and ${path}[${i}]`,
        }
      }
      seenNames.set(normalized, i)
    }
    if (typeof entry.value !== "string") {
      return { path: `${path}[${i}].value`, message: `${path}[${i}].value must be a string` }
    }
    if (options?.validateHeaderName) {
      const parsedHeaderValue = McpConfigSchema.McpHeaderValue.safeParse(entry.value)
      if (!parsedHeaderValue.success) {
        return {
          path: `${path}[${i}].value`,
          message: parsedHeaderValue.error.issues[0]?.message ?? `${path}[${i}].value is not a valid HTTP header value`,
        }
      }
    }
  }
  return undefined
}

/**
 * Lossless validation for raw ACP `mcpServers` declarations prior to SDK
 * schema coercion (which otherwise silently replaces invalid values with `[]`
 * or filters malformed members) and prior to session persistence.
 */
export function validateRawAcpMcpServers(rawServers: unknown): AcpMcpValidationFailure | undefined {
  if (!Array.isArray(rawServers)) {
    return {
      path: "mcpServers",
      message: "mcpServers must be an array of valid MCP server definitions",
    }
  }
  const seenNames = new Map<string, number>()
  for (let i = 0; i < rawServers.length; i += 1) {
    const entry = rawServers[i]
    const base = `mcpServers[${i}]`
    if (!isPlainRecord(entry)) {
      return { path: base, message: `${base} must be an MCP server object` }
    }
    if (typeof entry.name !== "string" || entry.name.trim().length === 0) {
      return { path: `${base}.name`, message: `${base}.name must be a non-empty string` }
    }
    const name = entry.name
    const existingIndex = seenNames.get(name)
    if (existingIndex !== undefined) {
      return {
        path: `${base}.name`,
        name,
        indices: [existingIndex, i],
        message: `Duplicate MCP server name "${name}" at mcpServers[${existingIndex}] and mcpServers[${i}]`,
      }
    }
    seenNames.set(name, i)

    if ("type" in entry && entry.type !== undefined) {
      if (entry.type === "acp") {
        return {
          path: `${base}.type`,
          name,
          message: "MCP-over-ACP transport is not supported",
        }
      }
      if (entry.type !== "http" && entry.type !== "sse") {
        return {
          path: `${base}.type`,
          name,
          message: `${base}.type must be "http" or "sse"`,
        }
      }
      if (typeof entry.url !== "string" || entry.url.trim().length === 0) {
        return { path: `${base}.url`, name, message: `${base}.url must be a non-empty string` }
      }
      let parsedUrl: URL
      try {
        parsedUrl = new URL(entry.url)
      } catch {
        return { path: `${base}.url`, name, message: `${base}.url must be a valid http(s) URL` }
      }
      if ((parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") || !parsedUrl.hostname) {
        return { path: `${base}.url`, name, message: `${base}.url must use http or https with a valid host` }
      }
      const headersError = validateNameValueList(entry.headers, `${base}.headers`, { validateHeaderName: true })
      if (headersError) return headersError
      continue
    }

    if (typeof entry.command !== "string" || entry.command.trim().length === 0) {
      return { path: `${base}.command`, name, message: `${base}.command must be a non-empty string` }
    }
    if (!Array.isArray(entry.args) || entry.args.some((arg) => typeof arg !== "string")) {
      return { path: `${base}.args`, name, message: `${base}.args must be an array of strings` }
    }
    const envError = validateNameValueList(entry.env, `${base}.env`, { validateEnvName: true })
    if (envError) return envError
  }
  return undefined
}

/**
 * Validate and convert decoded ACP `McpServer[]` into OpenCorvus's canonical
 * name-indexed `Config.Mcp` map, rejecting duplicates and unsupported transports
 * with JSON-RPC `-32602 Invalid params`.
 */
export function parseAcpMcpServersRecord(servers: readonly McpServer[]): Record<string, Config.Mcp> {
  const validationError = validateRawAcpMcpServers(servers)
  if (validationError) {
    throw RequestError.invalidParams(validationError)
  }
  const result: Record<string, Config.Mcp> = Object.create(null)
  for (const server of servers) {
    if ("type" in server) {
      if (server.type === "acp") {
        throw RequestError.invalidParams({
          name: server.name,
          type: server.type,
          message: "MCP-over-ACP transport is not supported",
        })
      }
      result[server.name] = {
        url: server.url,
        transport: server.type === "http" ? "streamable-http" : "sse",
        headers: server.headers.reduce<Record<string, string>>((acc, { name, value }) => {
          acc[name] = value
          return acc
        }, {}),
        type: "remote",
      }
    } else {
      result[server.name] = {
        type: "local",
        command: [server.command, ...server.args],
        environment: server.env.reduce<Record<string, string>>((acc, { name, value }) => {
          acc[name] = value
          return acc
        }, {}),
      }
    }
  }
  return result
}

/**
 * Intercept raw JSON-RPC requests on the ACP stdio transport before
 * `@agentclientprotocol/sdk`'s permissive deserializer coerces or drops
 * malformed `mcpServers` entries. Invalid declarations receive an immediate
 * `-32602 Invalid params` error response without persisting a session.
 */
export function wrapStrictAcpStream(inner: Stream): Stream {
  const writer = inner.writable.getWriter()
  let writeTail = Promise.resolve()
  const writeMessage = (message: AnyMessage) => {
    const next = writeTail.then(() => writer.write(message))
    writeTail = next.catch(() => {})
    return next
  }

  const writable = new WritableStream<AnyMessage>({
    write(message) {
      return writeMessage(message)
    },
    async close() {
      await writeTail
      await writer.close()
    },
    async abort(reason) {
      await writer.abort(reason)
    },
  })

  const reader = inner.readable.getReader()
  const readable = new ReadableStream<AnyMessage>({
    async pull(controller) {
      while (true) {
        const next = await reader.read()
        if (next.done) {
          controller.close()
          return
        }
        const message = next.value
        const raw = isPlainRecord(message) ? (message as Record<string, unknown>) : undefined
        if (
          raw &&
          typeof raw.method === "string" &&
          SESSION_MCP_SERVER_METHODS.has(raw.method) &&
          "id" in raw &&
          raw.id !== undefined &&
          isPlainRecord(raw.params) &&
          Object.hasOwn(raw.params, "mcpServers")
        ) {
          const failure = validateRawAcpMcpServers(raw.params.mcpServers)
          if (failure) {
            await writeMessage({
              jsonrpc: "2.0",
              id: raw.id as string | number | null,
              error: {
                code: -32602,
                message: "Invalid params",
                data: failure,
              },
            })
            continue
          }
        }
        controller.enqueue(message)
        return
      }
    },
    async cancel(reason) {
      await reader.cancel(reason)
    },
  })

  return { readable, writable }
}
