// Built-in Azure OpenAI / Foundry authentication plugin (API key + Microsoft Entra ID via Azure CLI).
// Synchronized from anomalyco/opencode packages/core/src/plugin/provider/azure.ts.
import type { Hooks, PluginInput } from "@opencorvus-ai/plugin"
import { OAUTH_DUMMY_KEY } from "@/auth"
import { Installation } from "@/installation"

const COGNITIVE_SCOPE = "https://cognitiveservices.azure.com/.default"
const FOUNDRY_SCOPE = "https://ai.azure.com/.default"
const AZURE_CLI_METHOD_ID = "azure-cli"
const RESOURCE_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9-]*$/
const TOKEN_REFRESH_SKEW_MS = 5 * 60_000

interface AzureCliToken {
  access: string
  expires: number
}

export interface AzureAuthPluginOptions {
  azAvailable?: boolean
  acquireToken?: (scope: string) => Promise<AzureCliToken>
}

export function scopeForAzureUrl(url: string): string {
  const target = new URL(url)
  return target.hostname.endsWith(".services.ai.azure.com") && !target.pathname.startsWith("/models")
    ? FOUNDRY_SCOPE
    : COGNITIVE_SCOPE
}

async function runAzAccessToken(scope: string): Promise<AzureCliToken> {
  const proc = Bun.spawn(["az", "account", "get-access-token", "--scope", scope, "--output", "json"], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      try {
        proc.kill()
      } catch {
        // ignore kill failure
      }
      reject(new Error("Azure CLI token request timed out"))
    }, 10_000)
    timer.unref?.()
  })
  try {
    const exitCode = await Promise.race([proc.exited, timeout])
    const stdout = await new Response(proc.stdout).text()
    const stderr = await new Response(proc.stderr).text()
    if (exitCode !== 0) {
      throw new Error(`Azure CLI failed (${exitCode}): ${stderr.trim() || stdout.trim() || "Run `az login` first."}`)
    }
    const parsed = JSON.parse(stdout) as { accessToken?: unknown; expires_on?: unknown; expiresOn?: unknown }
    if (typeof parsed.accessToken !== "string" || !parsed.accessToken.trim()) {
      throw new Error("Azure CLI returned an empty access token")
    }
    const expires =
      typeof parsed.expires_on === "number"
        ? parsed.expires_on * 1000
        : typeof parsed.expiresOn === "string"
          ? Date.parse(parsed.expiresOn)
          : Number.NaN
    if (!Number.isFinite(expires)) {
      throw new Error("Azure CLI returned an invalid token expiration")
    }
    return { access: parsed.accessToken, expires }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

let cachedAzPathKey: string | undefined
let cachedAzAvailable: boolean | undefined

function detectAzCliAvailable(): boolean {
  const pathKey = process.env.PATH ?? process.env.Path ?? ""
  if (cachedAzPathKey === pathKey && cachedAzAvailable !== undefined) {
    return cachedAzAvailable
  }
  const available = Boolean(Bun.which("az"))
  cachedAzPathKey = pathKey
  cachedAzAvailable = available
  return available
}

export async function AzureAuthPlugin(
  _input: PluginInput,
  options: AzureAuthPluginOptions = {},
): Promise<Hooks> {
  const azAvailable = options.azAvailable ?? detectAzCliAvailable()
  const acquireToken = options.acquireToken ?? runAzAccessToken
  const envResource = process.env.AZURE_RESOURCE_NAME || process.env.AZURE_COGNITIVE_SERVICES_RESOURCE_NAME
  const tokenCache = new Map<string, AzureCliToken>()
  const inFlight = new Map<string, Promise<AzureCliToken>>()

  const getToken = async (scope: string): Promise<AzureCliToken> => {
    const cached = tokenCache.get(scope)
    if (cached && cached.expires - Date.now() > TOKEN_REFRESH_SKEW_MS) {
      return cached
    }
    const pending = inFlight.get(scope)
    if (pending) return pending
    const request = Promise.resolve()
      .then(() => acquireToken(scope))
      .then((token) => {
        tokenCache.set(scope, token)
        return token
      })
      .finally(() => {
        if (inFlight.get(scope) === request) inFlight.delete(scope)
      })
    inFlight.set(scope, request)
    return request
  }

  const apiPrompts = envResource
    ? []
    : [
        {
          type: "text" as const,
          key: "resourceName",
          message: "Enter Azure Resource Name",
          placeholder: "e.g. my-models",
        },
      ]

  const cliPrompts = envResource
    ? []
    : [
        {
          type: "text" as const,
          key: "resourceName",
          message: "Azure resource name (OpenAI or AI Services)",
          placeholder: "e.g. my-models",
          validate: (value: string) =>
            RESOURCE_PATTERN.test(value.trim())
              ? undefined
              : "Use letters, digits, and hyphens starting with a letter or digit",
        },
      ]

  return {
    auth: {
      provider: "azure",
      async loader(getAuth) {
        const auth = await getAuth()
        if (!auth) return {}
        const resourceName =
          ((auth.type === "api" || auth.type === "external") && auth.metadata?.resourceName?.trim()) ||
          process.env.AZURE_RESOURCE_NAME ||
          process.env.AZURE_COGNITIVE_SERVICES_RESOURCE_NAME ||
          undefined

        if (auth.type === "api") {
          return {
            apiKey: auth.key,
            ...(resourceName ? { resourceName } : {}),
          }
        }

        if (auth.type === "external" && auth.methodID === AZURE_CLI_METHOD_ID) {
          return {
            apiKey: OAUTH_DUMMY_KEY,
            ...(resourceName ? { resourceName } : {}),
            async fetch(requestInput: RequestInfo | URL, init?: RequestInit) {
              const url =
                requestInput instanceof URL
                  ? requestInput.href
                  : typeof requestInput === "string"
                    ? requestInput
                    : requestInput.url
              const scope = scopeForAzureUrl(url)
              const token = await getToken(scope)
              const headers = new Headers(requestInput instanceof Request ? requestInput.headers : undefined)
              if (init?.headers) {
                new Headers(init.headers).forEach((value, key) => headers.set(key, value))
              }
              headers.delete("api-key")
              headers.delete("x-api-key")
              headers.set("authorization", `Bearer ${token.access}`)
              headers.set("user-agent", `opencorvus/${Installation.VERSION}`)
              return fetch(requestInput, { ...init, headers })
            },
          }
        }

        return {}
      },
      methods: [
        {
          id: "api-key",
          type: "api",
          label: "API key",
          prompts: apiPrompts,
        },
        ...(azAvailable
          ? [
              {
                id: AZURE_CLI_METHOD_ID,
                type: "external" as const,
                label: "Microsoft Entra ID (Azure CLI)",
                prompts: cliPrompts,
              },
            ]
          : []),
      ],
    },
  }
}
