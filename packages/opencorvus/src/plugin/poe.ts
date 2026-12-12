// Built-in Poe PKCE OAuth + API key authentication plugin.
// Synchronized from anomalyco/opencode packages/core/src/plugin/provider/poe.ts.
import type { Hooks, PluginInput } from "@opencorvus-ai/plugin"
import { OauthLoopback } from "@/auth/oauth-loopback"
import { OAUTH_HTTP_REQUEST_TIMEOUT_MS } from "./oauth-lifecycle"

const CLIENT_ID = "client_728290227fc048cc9262091a1ea197ea"
const ISSUER = "https://poe.com"
const TOKEN_URL = "https://api.poe.com/token"
const MAX_EXPIRY = 8_640_000_000_000_000
const METHOD_ID = "browser"

export interface PoeAuthPluginOptions {
  issuer?: string
  tokenUrl?: string
}

function callbackError(params: URLSearchParams, state: string, issuer: string): string | undefined {
  if (params.get("state") !== state) return "Invalid OAuth state"
  if (params.has("iss") && params.get("iss") !== issuer) return "Invalid OAuth issuer"
  if (params.has("error")) {
    const detail = params.get("error_description") || params.get("error") || "Authorization denied"
    return detail.includes(state) ? "Poe authorization failed" : detail
  }
  return params.get("code")?.trim() ? undefined : "Missing authorization code"
}

function isCancelled(params: URLSearchParams, state: string, issuer: string): boolean {
  return (
    params.get("state") === state &&
    (!params.has("iss") || params.get("iss") === issuer) &&
    params.get("error") === "access_denied"
  )
}

async function exchangePoeCode(input: {
  tokenUrl: string
  code: string
  redirect: string
  verifier: string
  signal: AbortSignal
}): Promise<{ access: string; expires: number }> {
  const response = await fetch(input.tokenUrl, {
    method: "POST",
    signal: AbortSignal.any([input.signal, AbortSignal.timeout(OAUTH_HTTP_REQUEST_TIMEOUT_MS)]),
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: CLIENT_ID,
      code: input.code,
      redirect_uri: input.redirect,
      code_verifier: input.verifier,
    }).toString(),
  })
  if (!response.ok) {
    const text = await response.text().catch(() => "")
    let detail: string | undefined
    try {
      const parsed = JSON.parse(text) as { error?: unknown; error_description?: unknown }
      detail =
        (typeof parsed.error_description === "string" && parsed.error_description) ||
        (typeof parsed.error === "string" && parsed.error) ||
        undefined
    } catch {
      detail = undefined
    }
    const safeDetail =
      detail && ![input.code, input.verifier].some((secret) => detail!.includes(secret)) ? detail : undefined
    throw new Error(safeDetail ? `Poe token exchange failed: ${safeDetail}` : `Poe token exchange failed (${response.status})`)
  }
  const json = (await response.json()) as { api_key?: unknown; api_key_expires_in?: unknown }
  const apiKey = typeof json.api_key === "string" ? json.api_key.trim() : ""
  if (!apiKey || /\s/.test(apiKey)) {
    throw new Error("Invalid Poe token response")
  }
  let expires = MAX_EXPIRY
  if (json.api_key_expires_in !== undefined && json.api_key_expires_in !== null) {
    if (typeof json.api_key_expires_in !== "number" || !Number.isInteger(json.api_key_expires_in) || json.api_key_expires_in < 0) {
      throw new Error("Invalid Poe API key expiry")
    }
    expires = Date.now() + json.api_key_expires_in * 1000
    if (!Number.isSafeInteger(expires) || expires > MAX_EXPIRY) {
      throw new Error("Invalid Poe API key expiry")
    }
  }
  return { access: apiKey, expires }
}

export async function PoeAuthPlugin(
  _input: PluginInput,
  options: PoeAuthPluginOptions = {},
): Promise<Hooks> {
  const issuer = options.issuer ?? ISSUER
  const tokenUrl = options.tokenUrl ?? TOKEN_URL

  return {
    auth: {
      provider: "poe",
      async loader(getAuth) {
        const auth = await getAuth()
        if (!auth) return {}
        if (auth.type === "oauth") {
          if (auth.expires > 0 && auth.expires <= Date.now()) {
            throw new Error("Poe API key expired. Log in with Poe again.")
          }
          return { apiKey: auth.access }
        }
        return {}
      },
      methods: [
        {
          id: METHOD_ID,
          type: "oauth",
          label: "Login with Poe (browser)",
          preferred: true,
          async authorize() {
            const flow = await OauthLoopback.codeFlow({
              provider: "Poe",
              error: (params, state) => callbackError(params, state, issuer),
              cancelled: (params, state) => isCancelled(params, state, issuer),
            })
            const url = `${issuer}/oauth/authorize?${new URLSearchParams({
              response_type: "code",
              client_id: CLIENT_ID,
              redirect_uri: flow.redirect,
              scope: "apikey:create",
              code_challenge: flow.challenge,
              code_challenge_method: "S256",
              state: flow.state,
            }).toString()}`
            return {
              method: "auto" as const,
              url,
              instructions: "Complete authorization in your browser. This window will close automatically.",
              submit: (pasted) => flow.submit(pasted),
              dispose: () => flow.dispose(),
              async callback() {
                try {
                  const tokens = await flow.runExchange((received) =>
                    exchangePoeCode({
                      tokenUrl,
                      code: received.code,
                      redirect: flow.redirect,
                      verifier: flow.verifier,
                      signal: flow.signal,
                    }),
                  )
                  return {
                    type: "success" as const,
                    methodID: METHOD_ID,
                    access: tokens.access,
                    refresh: "",
                    expires: tokens.expires,
                  }
                } finally {
                  await flow.dispose()
                }
              },
            }
          },
        },
        {
          id: "api-key",
          type: "api",
          label: "Poe API key",
        },
      ],
    },
  }
}
