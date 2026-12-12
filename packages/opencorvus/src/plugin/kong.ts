// Built-in Kong AI Gateway authentication plugin (route URL + `apikey` header translation).
// Synchronized from anomalyco/opencode packages/core/src/plugin/provider/kong.ts.
import type { Hooks, PluginInput } from "@opencorvus-ai/plugin"

const PROVIDER_ID = "kong"
const KEY_HEADER = "apikey"
const CHAT_PATH = "/chat/completions"
const UNREAD_BODY = "request body doesn't contain valid prompts"

export function normalizeKongRouteUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim().replace(/\/+$/, "")
  if (!trimmed) return undefined
  try {
    const url = new URL(trimmed)
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined
    const stripped = trimmed.endsWith(CHAT_PATH) ? trimmed.slice(0, -CHAT_PATH.length) : trimmed
    return stripped.replace(/\/+$/, "")
  } catch {
    return undefined
  }
}

export async function KongAuthPlugin(_input: PluginInput): Promise<Hooks> {
  const presetUrl = normalizeKongRouteUrl(process.env.KONG_BASE_URL)
  return {
    provider: {
      id: PROVIDER_ID,
      register: () => ({
        id: PROVIDER_ID,
        name: "Kong AI Gateway",
        source: "custom",
        env: ["KONG_API_KEY"],
        options: presetUrl ? { baseURL: presetUrl } : {},
      }),
    },
    auth: {
      provider: PROVIDER_ID,
      async loader(getAuth) {
        const auth = await getAuth()
        if (!auth || auth.type !== "api") return {}
        const baseURL = normalizeKongRouteUrl(auth.metadata?.baseURL) ?? presetUrl
        const savedKey = auth.key
        return {
          apiKey: savedKey,
          ...(baseURL ? { baseURL } : {}),
          async fetch(requestInput: RequestInfo | URL, init?: RequestInit) {
            const headers = new Headers(requestInput instanceof Request ? requestInput.headers : undefined)
            if (init?.headers) {
              new Headers(init.headers).forEach((value, key) => headers.set(key, value))
            }
            const authorization = headers.get("authorization")
            if (authorization === `Bearer ${savedKey}`) {
              headers.delete("authorization")
              headers.set(KEY_HEADER, savedKey)
            }
            const response = await fetch(requestInput, { ...init, headers })
            if (response.status === 400 || response.status === 401 || response.status === 403) {
              const text = await response.clone().text().catch(() => "")
              let message: string | undefined
              try {
                const parsed = JSON.parse(text) as { message?: string; error?: { message?: string } }
                if (response.status === 400 && parsed?.error?.message === UNREAD_BODY) {
                  message = `Kong AI Gateway couldn't read the request (${UNREAD_BODY}). Raise max_request_body_size on the Kong AI Proxy route.`
                } else if (response.status === 403 && parsed?.message) {
                  message = `Kong AI Gateway denied access to this model: ${parsed.message}.`
                } else if (response.status === 401 && parsed?.message) {
                  message = `Kong AI Gateway refused the request: ${parsed.message}. Check your Kong API key.`
                }
              } catch {
                message = undefined
              }
              if (message) {
                const nextHeaders = new Headers(response.headers)
                nextHeaders.delete("content-length")
                nextHeaders.delete("content-encoding")
                return Response.json({ error: { message } }, { status: response.status, headers: nextHeaders })
              }
            }
            return response
          },
        }
      },
      methods: [
        {
          id: "kong-api-key",
          type: "api",
          label: "Kong API key",
          prompts: presetUrl
            ? []
            : [
                {
                  type: "text",
                  key: "baseURL",
                  message: "Kong route URL (without /chat/completions)",
                  placeholder: "e.g. https://kong.example.com/openai",
                  validate: (value) => (normalizeKongRouteUrl(value) ? undefined : "Enter a valid HTTP(S) route URL"),
                },
              ],
        },
      ],
    },
  }
}
