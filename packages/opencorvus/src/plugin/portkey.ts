// Built-in Portkey AI Gateway authentication plugin (`x-portkey-api-key` + optional self-hosted gateway URL).
// Synchronized from anomalyco/opencode packages/core/src/plugin/provider/portkey.ts.
import type { Hooks, PluginInput } from "@opencorvus-ai/plugin"

const PROVIDER_ID = "portkey"
const CLOUD_BASE_URL = "https://api.portkey.ai/v1"
const KEY_HEADER = "x-portkey-api-key"

export function normalizePortkeyBaseUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim().replace(/\/+$/, "")
  if (!trimmed) return undefined
  try {
    const url = new URL(trimmed)
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined
    return trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`
  } catch {
    return undefined
  }
}

export async function PortkeyAuthPlugin(_input: PluginInput): Promise<Hooks> {
  const presetUrl = normalizePortkeyBaseUrl(process.env.PORTKEY_BASE_URL)
  return {
    provider: {
      id: PROVIDER_ID,
      register: () => ({
        id: PROVIDER_ID,
        name: "Portkey",
        source: "custom",
        env: ["PORTKEY_API_KEY"],
        options: { baseURL: presetUrl ?? CLOUD_BASE_URL },
      }),
    },
    auth: {
      provider: PROVIDER_ID,
      async loader(getAuth) {
        const auth = await getAuth()
        if (!auth || auth.type !== "api") return {}
        const baseURL = normalizePortkeyBaseUrl(auth.metadata?.baseURL) ?? presetUrl ?? CLOUD_BASE_URL
        return {
          apiKey: auth.key,
          baseURL,
          async fetch(requestInput: RequestInfo | URL, init?: RequestInit) {
            const headers = new Headers(requestInput instanceof Request ? requestInput.headers : undefined)
            if (init?.headers) {
              new Headers(init.headers).forEach((value, key) => headers.set(key, value))
            }
            const bearer = headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1]
            if (bearer && !headers.has(KEY_HEADER)) {
              headers.set(KEY_HEADER, bearer)
            }
            return fetch(requestInput, { ...init, headers })
          },
        }
      },
      methods: [
        {
          id: "portkey-api-key",
          type: "api",
          label: "Portkey API key",
          prompts: presetUrl
            ? []
            : [
                {
                  type: "text",
                  key: "baseURL",
                  message: "Gateway URL (optional, for self-hosted Portkey)",
                  placeholder: CLOUD_BASE_URL,
                  validate: (value) =>
                    !value.trim() || normalizePortkeyBaseUrl(value)
                      ? undefined
                      : "Enter a valid HTTP(S) URL or leave empty for Portkey Cloud",
                },
              ],
        },
      ],
    },
  }
}
