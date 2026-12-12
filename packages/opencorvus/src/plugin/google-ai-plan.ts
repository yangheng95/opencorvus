// Built-in Google AI Ultra Plan OAuth PKCE + DPoP (RFC 9449) & Gemini API key plugin.
// Synchronized from anomalyco/opencode packages/core/src/plugin/provider/google-ai-plan.ts.
import type { Hooks, PluginInput } from "@opencorvus-ai/plugin"
import type { Auth as SdkAuth } from "@opencorvus-ai/sdk"
import z from "zod"
import { OAUTH_DUMMY_KEY } from "@/auth"
import { OauthDPoP } from "@/auth/oauth-dpop"
import { OauthLoopback } from "@/auth/oauth-loopback"
import { OAUTH_HTTP_REQUEST_TIMEOUT_MS } from "./oauth-lifecycle"

const PROVIDER_ID = "google"
const METHOD_ID = "google-ai-plan"
const PLAN_NAME = "Google AI Ultra plan"
const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth"
const TOKEN_URL = "https://oauth2.googleapis.com/token"
const REVOKE_URL = "https://oauth2.googleapis.com/revoke"
const QUOTA_SCOPE = "https://www.googleapis.com/auth/generative-language.peruserquota"
const ACCESS_TOKEN_REFRESH_SKEW_MS = 120_000

function resolveGoogleOAuthClient(options?: { clientId?: string; clientSecret?: string }): {
  clientId: string
  clientSecret: string
} {
  const clientId = (options?.clientId ?? process.env.OPENCORVUS_GOOGLE_OAUTH_CLIENT_ID ?? "").trim()
  const clientSecret = (options?.clientSecret ?? process.env.OPENCORVUS_GOOGLE_OAUTH_CLIENT_SECRET ?? "").trim()
  if (!clientId || !clientSecret) {
    throw new Error(
      `Google AI Ultra OAuth requires OPENCORVUS_GOOGLE_OAUTH_CLIENT_ID and OPENCORVUS_GOOGLE_OAUTH_CLIENT_SECRET to be configured. Alternatively, connect Google with a Gemini API key.`,
    )
  }
  return { clientId, clientSecret }
}

const TokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().optional(),
  expires_in: z.number(),
  id_token: z.string().optional(),
  scope: z.string().optional(),
})

const IdTokenClaimsSchema = z.object({
  iss: z.string(),
  aud: z.string(),
  exp: z.number(),
  sub: z.string(),
  email: z.string().optional(),
  nonce: z.string().optional(),
})

const GoogleOAuthMetadataSchema = z.object({
  email: z.string().optional(),
  sub: z.string(),
  dpopKey: OauthDPoP.Key,
  dpopNonce: z.string().optional(),
})

type GoogleOAuthMetadata = z.infer<typeof GoogleOAuthMetadataSchema>

export interface GoogleAIPlanPluginOptions {
  authorizeUrl?: string
  tokenUrl?: string
  revokeUrl?: string
  clientId?: string
  clientSecret?: string
}

async function sha256Base64Url(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
  return Buffer.from(digest).toString("base64url")
}

function callbackError(params: URLSearchParams): string | undefined {
  if (params.get("error") === "access_denied") return "Google sign-in was cancelled."
  if (params.has("error")) return "Google sign-in didn't finish. Try again."
  return params.get("code")?.trim() ? undefined : "Missing authorization code"
}

async function postGoogleToken(input: {
  tokenUrl: string
  clientId: string
  clientSecret: string
  form: Record<string, string>
  proof: { key: OauthDPoP.Key; jti: string; nonce?: string; iat?: number }
  signal?: AbortSignal
}) {
  const iat = input.proof.iat ?? Math.floor(Date.now() / 1000)
  const dpop = await OauthDPoP.proof({
    key: input.proof.key,
    url: input.tokenUrl,
    jti: input.proof.jti,
    iat,
    nonce: input.proof.nonce,
  })
  const response = await fetch(input.tokenUrl, {
    method: "POST",
    signal: input.signal
      ? AbortSignal.any([input.signal, AbortSignal.timeout(OAUTH_HTTP_REQUEST_TIMEOUT_MS)])
      : AbortSignal.timeout(OAUTH_HTTP_REQUEST_TIMEOUT_MS),
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
      DPoP: dpop,
    },
    body: new URLSearchParams({
      ...input.form,
      client_id: input.clientId,
      client_secret: input.clientSecret,
    }).toString(),
  })
  const text = await response.text().catch(() => "")
  let parsedError: string | undefined
  let parsedTokens: z.infer<typeof TokenResponseSchema> | undefined
  try {
    const json = JSON.parse(text) as { error?: unknown }
    if (typeof json?.error === "string") parsedError = json.error
    if (response.status === 200) {
      const checked = TokenResponseSchema.safeParse(json)
      if (checked.success) parsedTokens = checked.data
    }
  } catch {
    // non-JSON response
  }
  const serverDate = Date.parse(response.headers.get("date") ?? "")
  return {
    status: response.status,
    tokens: parsedTokens,
    error: parsedError,
    nonce: response.headers.get("dpop-nonce") ?? undefined,
    serverTime: Number.isNaN(serverDate) ? undefined : Math.floor(serverDate / 1000),
  }
}

async function postGoogleTokenWithDPoPRetry(input: {
  tokenUrl: string
  clientId: string
  clientSecret: string
  form: Record<string, string>
  proof: { key: OauthDPoP.Key; nonce?: string; iat?: number }
  jti: () => Promise<string> | string
  signal?: AbortSignal
}) {
  const proof = { ...input.proof }
  let result = await postGoogleToken({
    tokenUrl: input.tokenUrl,
    clientId: input.clientId,
    clientSecret: input.clientSecret,
    form: input.form,
    proof: { ...proof, jti: await input.jti() },
    signal: input.signal,
  })
  // Retry up to twice for DPoP nonce rotation and/or clock-skew correction.
  for (let attempt = 0; attempt < 2; attempt++) {
    if (result.error === "use_dpop_nonce" && result.nonce && proof.nonce !== result.nonce) {
      proof.nonce = result.nonce
    } else if (result.error === "invalid_dpop_proof" && proof.iat === undefined && result.serverTime) {
      proof.iat = result.serverTime
    } else {
      break
    }
    result = await postGoogleToken({
      tokenUrl: input.tokenUrl,
      clientId: input.clientId,
      clientSecret: input.clientSecret,
      form: input.form,
      proof: { ...proof, jti: await input.jti() },
      signal: input.signal,
    })
  }
  return { result, nonce: result.nonce ?? proof.nonce }
}

export async function refreshGoogleAIPlanToken(input: {
  refresh: string
  metadata: unknown
  tokenUrl?: string
  clientId?: string
  clientSecret?: string
  signal?: AbortSignal
}): Promise<{
  type: "oauth"
  methodID: string
  access: string
  refresh: string
  expires: number
  metadata: GoogleOAuthMetadata
}> {
  const parsed = GoogleOAuthMetadataSchema.safeParse(input.metadata)
  if (!parsed.success) {
    throw new Error(`Sign in again to keep using your ${PLAN_NAME}.`)
  }
  const metadata = parsed.data
  const tokenUrl = input.tokenUrl ?? TOKEN_URL
  const { clientId, clientSecret } = resolveGoogleOAuthClient({
    clientId: input.clientId,
    clientSecret: input.clientSecret,
  })
  const { result, nonce } = await postGoogleTokenWithDPoPRetry({
    tokenUrl,
    clientId,
    clientSecret,
    form: { grant_type: "refresh_token", refresh_token: input.refresh },
    proof: { key: metadata.dpopKey, nonce: metadata.dpopNonce },
    jti: () => OauthLoopback.random(24),
    signal: input.signal,
  })

  if (result.error === "invalid_grant" || result.error === "unauthorized_client") {
    throw new Error(`Your ${PLAN_NAME} sign-in expired. Sign in with Google again.`)
  }
  if (!result.tokens) {
    throw new Error(`Google sign-in failed: ${result.error ?? `HTTP ${result.status}`}`)
  }

  return {
    type: "oauth",
    methodID: METHOD_ID,
    access: result.tokens.access_token,
    refresh: result.tokens.refresh_token ?? input.refresh,
    expires: Date.now() + result.tokens.expires_in * 1000,
    metadata: {
      ...metadata,
      ...(nonce ? { dpopNonce: nonce } : {}),
    },
  }
}

export async function GoogleAIPlanAuthPlugin(
  input: PluginInput,
  options: GoogleAIPlanPluginOptions = {},
): Promise<Hooks> {
  const authorizeUrl = options.authorizeUrl ?? AUTHORIZE_URL
  const tokenUrl = options.tokenUrl ?? TOKEN_URL
  const revokeUrl = options.revokeUrl ?? REVOKE_URL
  let needsReconsent = false

  return {
    auth: {
      provider: PROVIDER_ID,
      async revoke(auth: SdkAuth) {
        if (auth.type !== "oauth" || !auth.refresh) return
        const response = await fetch(revokeUrl, {
          method: "POST",
          signal: AbortSignal.timeout(5_000),
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: auth.refresh }).toString(),
        })
        if (!response.ok) {
          throw new Error(`Google revoke failed: HTTP ${response.status}`)
        }
      },
      async loader(getAuth) {
        const auth = await getAuth()
        if (!auth || auth.type !== "oauth") return {}

        type OAuthCred = Extract<SdkAuth, { type: "oauth" }> & { methodID?: string; metadata?: Record<string, unknown> }
        let refreshPromise: Promise<OAuthCred> | undefined

        const ensureFresh = async (current: OAuthCred, force = false): Promise<OAuthCred> => {
          if (!force && current.access && current.expires - Date.now() > ACCESS_TOKEN_REFRESH_SKEW_MS) {
            return current
          }
          if (!refreshPromise) {
            refreshPromise = input.credentials
              .refresh({
                providerID: PROVIDER_ID,
                current,
                exchange: async () =>
                  (await refreshGoogleAIPlanToken({
                    refresh: current.refresh,
                    metadata: current.metadata,
                    tokenUrl,
                    clientId: options.clientId,
                    clientSecret: options.clientSecret,
                  })) as unknown as Extract<SdkAuth, { type: "oauth" }>,
              })
              .then((updated) => updated as OAuthCred)
              .finally(() => {
                refreshPromise = undefined
              })
          }
          return refreshPromise
        }

        return {
          apiKey: OAUTH_DUMMY_KEY,
          async fetch(requestInput: RequestInfo | URL, init?: RequestInit) {
            const current = (await getAuth()) as OAuthCred
            if (current.type !== "oauth") {
              throw new Error("Google OAuth credential was removed during a request")
            }
            const send = async (cred: OAuthCred) => {
              const headers = new Headers(requestInput instanceof Request ? requestInput.headers : undefined)
              if (init?.headers) {
                new Headers(init.headers).forEach((value, key) => headers.set(key, value))
              }
              headers.delete("x-goog-api-key")
              headers.set("authorization", `Bearer ${cred.access}`)
              return fetch(requestInput, { ...init, headers })
            }

            const fresh = await ensureFresh(current)
            const response = await send(fresh)
            if (response.status === 401) {
              await response.body?.cancel?.().catch(() => undefined)
              const retried = await ensureFresh(fresh, true)
              return send(retried)
            }
            return response
          },
        }
      },
      methods: [
        {
          id: METHOD_ID,
          type: "oauth",
          label: "Sign in with Google (AI Ultra)",
          preferred: true,
          async authorize() {
            const { clientId, clientSecret } = resolveGoogleOAuthClient(options)
            const nonce = OauthLoopback.random(32)
            const dpopKey = await OauthDPoP.key()
            const flow = await OauthLoopback.codeFlow({
              provider: PLAN_NAME,
              path: "/oauth2callback",
              ignoreStateMismatch: true,
              error: (params) => callbackError(params),
            })
            const url = `${authorizeUrl}?${new URLSearchParams({
              client_id: clientId,
              redirect_uri: flow.redirect,
              response_type: "code",
              scope: `openid email profile ${QUOTA_SCOPE}`,
              access_type: "offline",
              code_challenge: flow.challenge,
              code_challenge_method: "S256",
              state: flow.state,
              nonce,
              ...(needsReconsent ? { prompt: "consent" } : {}),
            }).toString()}`

            return {
              method: "auto" as const,
              url,
              instructions: "Complete Google sign-in in your browser.",
              notice:
                "Requests on your Google AI Ultra plan follow Google's Unpaid Services Terms: Google logs prompts, code and responses to improve its models, including through human review. https://ai.google.dev/gemini-api/terms#unpaid-services",
              submit: (pasted) => flow.submit(pasted),
              dispose: () => flow.dispose(),
              async callback() {
                try {
                  const credential = await flow.runExchange(async (received) => {
                    const codeJti = await sha256Base64Url(received.code)
                    const { result, nonce: exchangedNonce } = await postGoogleTokenWithDPoPRetry({
                      tokenUrl,
                      clientId,
                      clientSecret,
                      form: {
                        grant_type: "authorization_code",
                        code: received.code,
                        code_verifier: flow.verifier,
                        redirect_uri: flow.redirect,
                      },
                      proof: { key: dpopKey },
                      jti: () => codeJti,
                      signal: flow.signal,
                    })
                    if (!result.tokens) {
                      throw new Error(`Google sign-in failed: ${result.error ?? `HTTP ${result.status}`}`)
                    }
                    if (!result.tokens.refresh_token) {
                      needsReconsent = true
                      throw new Error("Google didn't return a refresh token. Sign in again to approve access.")
                    }
                    if (!result.tokens.id_token) {
                      throw new Error("Google didn't return the expected tokens. Sign in again.")
                    }
                    if (!result.tokens.scope?.split(" ").includes(QUOTA_SCOPE)) {
                      throw new Error("Google didn't grant access to your plan. Sign in again and approve access.")
                    }
                    const payloadPart = result.tokens.id_token.split(".")[1] ?? ""
                    const claims = IdTokenClaimsSchema.safeParse(
                      JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8")),
                    )
                    if (
                      !claims.success ||
                      !["https://accounts.google.com", "accounts.google.com"].includes(claims.data.iss) ||
                      claims.data.aud !== clientId ||
                      claims.data.nonce !== nonce ||
                      claims.data.exp * 1000 < Date.now() - 60_000
                    ) {
                      throw new Error("Google returned an unexpected identity. Sign in again.")
                    }
                    // Verify device-bound DPoP refresh immediately so a bad proof fails at sign-in.
                    const verified = await refreshGoogleAIPlanToken({
                      refresh: result.tokens.refresh_token,
                      metadata: {
                        email: claims.data.email,
                        sub: claims.data.sub,
                        dpopKey,
                        ...(exchangedNonce ? { dpopNonce: exchangedNonce } : {}),
                      },
                      tokenUrl,
                      clientId,
                      clientSecret,
                      signal: flow.signal,
                    })
                    needsReconsent = false
                    return verified
                  })
                  return {
                    type: "success" as const,
                    methodID: METHOD_ID,
                    access: credential.access,
                    refresh: credential.refresh,
                    expires: credential.expires,
                    metadata: credential.metadata,
                  }
                } finally {
                  await flow.dispose()
                }
              },
            }
          },
        },
        {
          id: "gemini-api-key",
          type: "api",
          label: "Gemini API key",
        },
      ],
    },
  }
}
