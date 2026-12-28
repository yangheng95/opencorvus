import z from "zod"
import { parseHttpDestinationUrl } from "@opencorvus-ai/util/http-url"

const MCP_ENV_NAME_RE = /^[^\u0000=]+$/
const HTTP_HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const HEADER_VALUE_FORBIDDEN_RE = /[\r\n\u0000]/
const HEADER_VALUE_ALLOWED_RE = /^[^\r\n\u0000]*$/
const MCP_REMOTE_URL_RE = /^https?:\/\/\S+/i

export namespace McpConfigSchema {
  export const McpEnvName = z
    .string()
    .min(1)
    .regex(MCP_ENV_NAME_RE, "MCP environment variable name must not be empty or contain '=' or NUL bytes.")
    .describe("Environment variable name (non-empty, without '=' or NUL bytes)")

  export const McpHeaderName = z
    .string()
    .min(1)
    .regex(HTTP_HEADER_NAME_RE, "Invalid HTTP header name.")
    .describe("HTTP header name (RFC 7230 token)")

  export const McpHeaderValue = z
    .string()
    .regex(HEADER_VALUE_ALLOWED_RE, "Header value must not contain line breaks or NUL bytes.")

  export const McpLocalExecutable = z
    .string()
    .regex(/\S/, "Local MCP server requires a non-empty command executable.")
    .describe("Executable name or path to run the MCP server")

  export const McpLocal = z
    .object({
      type: z.literal("local").describe("Type of MCP server connection"),
      command: z
        .tuple([McpLocalExecutable], z.string())
        .describe("Command executable and arguments to run the MCP server"),
      environment: z
        .record(McpEnvName, z.string())
        .optional()
        .describe("Environment variables to set when running the MCP server"),
      enabled: z.boolean().optional().describe("Enable or disable the MCP server on startup"),
      timeout: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Timeout in ms for MCP server requests. Defaults to 30000 (30 seconds) if not specified."),
    })
    .strict()
    .meta({
      ref: "McpLocalConfig",
    })

  export const McpOAuth = z
    .object({
      clientId: z
        .string()
        .optional()
        .describe("OAuth client ID. If not provided, dynamic client registration (RFC 7591) will be attempted."),
      clientSecret: z.string().optional().describe("OAuth client secret (if required by the authorization server)"),
      issuer: z.string().url().optional().describe("Authorization server issuer for a pre-registered OAuth client"),
      scope: z.string().optional().describe("OAuth scopes to request during authorization"),
    })
    .strict()
    .superRefine((value, context) => {
      if (value.clientId && !value.issuer)
        context.addIssue({
          code: "custom",
          path: ["issuer"],
          message: "A pre-registered MCP OAuth client requires its authorization server issuer",
        })
    })
    .meta({
      ref: "McpOAuthConfig",
    })
  export type McpOAuth = z.infer<typeof McpOAuth>

  export const McpStaticCredential = z.discriminatedUnion("type", [
    z
      .object({
        type: z.literal("query").describe("Place the stored credential in a URL query parameter"),
        name: z.string().trim().min(1).describe("Query parameter name"),
      })
      .strict(),
    z
      .object({
        type: z.literal("bearer").describe("Send the stored credential as an HTTP Bearer token"),
      })
      .strict(),
    z
      .object({
        type: z.literal("header").describe("Place the stored credential in a custom HTTP header"),
        name: z.string().trim().min(1).regex(HTTP_HEADER_NAME_RE, "Invalid HTTP header name.").describe("HTTP header name"),
      })
      .strict(),
  ])
  export type McpStaticCredential = z.infer<typeof McpStaticCredential>

  export const McpRemote = z
    .object({
      type: z.literal("remote").describe("Type of MCP server connection"),
      url: z
        .string()
        .regex(
          MCP_REMOTE_URL_RE,
          "Remote MCP server URL must be an absolute http:// or https:// URL with a valid non-zero service port.",
        )
        .describe("URL of the remote MCP server"),
      transport: z
        .enum(["streamable-http", "sse"])
        .describe(
          "Remote MCP transport. Use streamable-http for standard remote MCP endpoints or sse for SSE-only servers.",
        ),
      enabled: z.boolean().optional().describe("Enable or disable the MCP server on startup"),
      headers: z.record(McpHeaderName, McpHeaderValue).optional().describe("Headers to send with the request"),
      oauth: z
        .union([McpOAuth, z.literal(false)])
        .optional()
        .describe(
          "OAuth authentication configuration for the MCP server. Set to false to disable OAuth auto-detection.",
        ),
      credential: McpStaticCredential.optional().describe(
        "Static credential placement. The secret is stored in the user-owned MCP auth store, never in project config.",
      ),
      timeout: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Timeout in ms for MCP server requests. Defaults to 30000 (30 seconds) if not specified."),
    })
    .strict()
    .meta({
      ref: "McpRemoteConfig",
    })

  export const Mcp = z.discriminatedUnion("type", [McpLocal, McpRemote]).superRefine((mcp, context) => {
    if (mcp.type === "remote" && mcp.credential && mcp.oauth !== false) {
      context.addIssue({
        code: "custom",
        path: ["oauth"],
        message: "Static MCP credentials require oauth: false",
      })
    }
  })
  export type Mcp = z.infer<typeof Mcp>

  export interface McpDefinitionIssue {
    path: string[]
    message: string
  }

  /** Single-source structural invariant check shared by POST /mcp and PATCH /config. */
  export function validateMcpDefinitionIssues(name: string, config: Mcp): McpDefinitionIssue[] {
    const issues: McpDefinitionIssue[] = []
    if (!/\S/.test(name)) {
      issues.push({
        path: ["name"],
        message: "MCP server name must contain a non-whitespace character.",
      })
    } else if (name.trim() !== name) {
      issues.push({
        path: ["name"],
        message: "MCP server name must not contain leading or trailing whitespace.",
      })
    }

    if (config.type === "local") {
      const executable = config.command[0]
      if (!executable || executable.trim().length === 0) {
        issues.push({
          path: ["command"],
          message: "Local MCP server requires a non-empty command executable.",
        })
      }
      for (const envName of Object.keys(config.environment ?? {})) {
        if (!envName || !MCP_ENV_NAME_RE.test(envName)) {
          issues.push({
            path: ["environment", envName],
            message: `Invalid environment variable name: ${JSON.stringify(envName)}. Environment variable names must be non-empty and must not contain '=' or NUL bytes.`,
          })
        }
      }
      return issues
    }

    const rawUrl = config.url.trim()
    const parsed = parseHttpDestinationUrl(rawUrl)
    if (!parsed) {
      issues.push({
        path: ["url"],
        message: "Remote MCP server URL must be an absolute http:// or https:// URL with a valid non-zero service port.",
      })
    }
    for (const [headerName, headerValue] of Object.entries(config.headers ?? {})) {
      if (!HTTP_HEADER_NAME_RE.test(headerName)) {
        issues.push({
          path: ["headers", headerName],
          message: `Invalid header name: ${JSON.stringify(headerName)}.`,
        })
      }
      if (HEADER_VALUE_FORBIDDEN_RE.test(headerValue)) {
        issues.push({
          path: ["headers", headerName],
          message: `Header value for ${JSON.stringify(headerName)} must not contain line breaks or NUL bytes.`,
        })
      }
    }
    if (config.credential?.type === "header" && !HTTP_HEADER_NAME_RE.test(config.credential.name)) {
      issues.push({
        path: ["credential", "name"],
        message: `Invalid header name: ${JSON.stringify(config.credential.name)}.`,
      })
    }
    return issues
  }
}
