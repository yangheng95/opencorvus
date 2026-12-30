import z from "zod"

export const TerminalProfile = z
  .object({
    label: z.string().min(1).describe("Human-readable terminal profile label"),
    command: z.string().min(1).describe("Executable path or command resolved by the configured environment"),
    args: z.array(z.string()).optional().default([]).describe("Executable arguments, not shell-split from a string"),
    env: z
      .record(z.string(), z.string())
      .optional()
      .default({})
      .describe("Profile-owned terminal environment variables"),
    icon: z
      .enum(["terminal", "powershell", "command-prompt", "bash"])
      .optional()
      .describe("Terminal profile icon hint surfaced by Overlay launch controls"),
  })
  .strict()
  .meta({
    ref: "TerminalProfileConfig",
  })

export type TerminalProfile = z.infer<typeof TerminalProfile>

const TerminalProfileID = z.string().min(1).regex(/\S/, "Terminal profile id must not be empty or whitespace")

export const Terminal = z
  .object({
    default_profile_id: TerminalProfileID.optional().describe("Default terminal profile id used by Overlay"),
    profiles: z.record(TerminalProfileID, TerminalProfile).optional().describe("Server-owned terminal profiles"),
  })
  .strict()
  .meta({
    ref: "TerminalConfig",
  })

export type Terminal = z.infer<typeof Terminal>

export const NETWORK_PROXY_CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/

function validateNetworkProxyUrl(rawUrl: string): string | undefined {
  if (NETWORK_PROXY_CONTROL_CHAR_RE.test(rawUrl)) {
    return "Network proxy URL cannot contain control characters."
  }
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return "network.proxy.url must be a valid URL."
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "network.proxy.url must use http:// or https://."
  }
  if (parsed.port === "0") {
    return "network.proxy.url port must be between 1 and 65535."
  }
  if (parsed.username || parsed.password) {
    return "network.proxy.url must not include credentials; use network.proxy.username and network.proxy.password."
  }
  return undefined
}

export const NetworkProxy = z
  .object({
    llmProvider: z
      .boolean()
      .optional()
      .describe("Route LLM provider HTTP requests through the configured HTTP(S) proxy"),
    webResearch: z
      .boolean()
      .optional()
      .describe("Route websearch and webfetch HTTP requests through the configured HTTP(S) proxy"),
    url: z.string().trim().min(1).optional().describe("HTTP(S) proxy URL, e.g. http://127.0.0.1:7890"),
    username: z.string().min(1).optional().describe("Proxy authentication username"),
    password: z.string().min(1).optional().describe("Proxy authentication password"),
  })
  .strict()
  .superRefine((proxy, ctx) => {
    const proxyEnabled = proxy.llmProvider === true || proxy.webResearch === true
    if (proxyEnabled && !proxy.url) {
      ctx.addIssue({
        code: "custom",
        path: ["url"],
        message: "network.proxy.url is required when network.proxy.llmProvider or network.proxy.webResearch is true.",
      })
      return
    }
    if (proxy.password && !proxy.username) {
      ctx.addIssue({
        code: "custom",
        path: ["password"],
        message: "network.proxy.username is required when network.proxy.password is set.",
      })
    }
    if (!proxy.url) return
    const urlError = validateNetworkProxyUrl(proxy.url)
    if (urlError) {
      ctx.addIssue({
        code: "custom",
        path: ["url"],
        message: urlError,
      })
    }
  })
  .meta({
    ref: "NetworkProxyConfig",
  })

export type NetworkProxy = z.infer<typeof NetworkProxy>

export const Network = z
  .object({
    proxy: NetworkProxy.optional().describe("HTTP proxy configuration for provider and web research traffic"),
  })
  .strict()
  .meta({
    ref: "NetworkConfig",
  })

export type Network = z.infer<typeof Network>

export const ExecutionCapacity = z
  .object({
    scheduler_message: z.number().int().min(1).max(64).optional(),
    automation: z.number().int().min(1).max(64).optional(),
    event: z.number().int().min(1).max(64).optional(),
    provider: z.number().int().min(1).max(64).optional(),
  })
  .strict()
  .meta({ ref: "ExecutionCapacityConfig" })

export type ExecutionCapacity = z.infer<typeof ExecutionCapacity>

const ENV_VAR_NAME_RE = /^[^\u0000=]+$/
const ENV_VAR_VALUE_RE = /^[^\u0000]*$/

const LocalEnvironmentVariableName = z
  .string()
  .min(1)
  .regex(ENV_VAR_NAME_RE, "Environment variable name must not be empty or contain '=' or NUL bytes.")

const LocalEnvironmentVariableValue = z
  .string()
  .regex(ENV_VAR_VALUE_RE, "Environment variable value must not contain NUL bytes.")

export const LocalEnvironment = z
  .object({
    name: z.string().trim().min(1).describe("Display name for this project-local environment"),
    variables: z
      .record(LocalEnvironmentVariableName, LocalEnvironmentVariableValue)
      .optional()
      .describe("Environment variables for Bash and session shell commands"),
    setup_script: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe("Shell source executed before each Bash and session shell command"),
  })
  .strict()
  .meta({ ref: "LocalEnvironmentConfig" })

export type LocalEnvironment = z.infer<typeof LocalEnvironment>
