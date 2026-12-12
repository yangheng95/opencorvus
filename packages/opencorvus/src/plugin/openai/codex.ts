// Upstream source: anomalyco/opencode packages/opencode/src/plugin/openai/codex.ts @ 8e2d422ffe56f3b2eb52e3f7195a2f9722a9fc46.
// OpenCorvus adaptation: product headers, managed OAuth and model-family projection; HTTP transport only.
import type { Hooks, PluginInput } from "@opencorvus-ai/plugin"
import type { PhysicalProviderHooks } from "@/plugin"
import { Installation } from "../../installation"
import { Auth, OAUTH_DUMMY_KEY } from "../../auth"
import os from "os"

import { createServer } from "http"
import { OauthCallbackPage } from "@/auth/oauth-page"
import { OauthLoopback } from "@/auth/oauth-loopback"
import { parsePastedOAuthRedirect } from "@/auth/oauth-redirect"
import { verifyRs256IdToken } from "@/auth/jwks"
import {
  ManagedOAuthDeviceAuthorization,
  OAUTH_AUTHORIZATION_TIMEOUT_MS,
  OAUTH_HTTP_REQUEST_TIMEOUT_MS,
  ManagedOAuthCallbackOwner,
  ManagedOAuthListenerOwner,
  type OAuthCallbackLease,
} from "../oauth-lifecycle"
import { ProviderAuthRequiredError } from "@/provider/auth-required-error"

const CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann"
const CHATGPT_REGISTRATION_CLIENT_ID = "dynamic_agent_client"
const CHATGPT_TOKEN_SHARING_METHOD_ID = "chatgpt-token-sharing"
const CHATGPT_TOKEN_SHARING_SCOPE = "chatgpt.tokens.use.direct"
const CHATGPT_RESOURCE = "https://api.openai.com/v1"
const ISSUER = "https://auth.openai.com"
const CODEX_API_ENDPOINT = "https://chatgpt.com/backend-api/codex/responses"
const OAUTH_PORT = 1455
const OAUTH_FALLBACK_PORT = 1457
const OAUTH_BIND_ATTEMPTS = 10
const OAUTH_BIND_RETRY_DELAY_MS = 200
const OAUTH_POLLING_SAFETY_MARGIN_MS = 3000
const ALLOWED_MODELS = new Set(["gpt-5.5", "gpt-5.3-codex-spark", "gpt-5.4", "gpt-5.4-mini"])
const DISALLOWED_MODELS = new Set(["gpt-5.5-pro"])
const CHATGPT_HOST_ID = `urn:uuid:${crypto.randomUUID()}`

interface PkceCodes {
  verifier: string
  challenge: string
}

async function generatePKCE(): Promise<PkceCodes> {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"
  const verifier = Array.from(crypto.getRandomValues(new Uint8Array(43)))
    .map((b) => chars[b % chars.length])
    .join("")
  const challenge = base64UrlEncode(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)))
  return { verifier, challenge }
}

function base64UrlEncode(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  const binary = String.fromCharCode(...bytes)
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

export interface IdTokenClaims {
  chatgpt_account_id?: string
  organizations?: Array<{ id: string }>
  email?: string
  "https://api.openai.com/auth"?: {
    chatgpt_account_id?: string
  }
}

export function parseJwtClaims(token: string): IdTokenClaims | undefined {
  const parts = token.split(".")
  if (parts.length !== 3) return undefined
  try {
    return JSON.parse(Buffer.from(parts[1], "base64url").toString())
  } catch {
    return undefined
  }
}

export function extractAccountIdFromClaims(claims: IdTokenClaims): string | undefined {
  return (
    claims.chatgpt_account_id ||
    claims["https://api.openai.com/auth"]?.chatgpt_account_id ||
    claims.organizations?.[0]?.id
  )
}

export function extractAccountId(tokens: TokenResponse): string | undefined {
  if (tokens.id_token) {
    const claims = parseJwtClaims(tokens.id_token)
    const accountId = claims && extractAccountIdFromClaims(claims)
    if (accountId) return accountId
  }
  if (tokens.access_token) {
    const claims = parseJwtClaims(tokens.access_token)
    return claims ? extractAccountIdFromClaims(claims) : undefined
  }
  return undefined
}

function buildAuthorizeUrl(redirectUri: string, pkce: PkceCodes, state: string): string {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: redirectUri,
    scope: "openid profile email offline_access",
    code_challenge: pkce.challenge,
    code_challenge_method: "S256",
    id_token_add_organizations: "true",
    codex_cli_simplified_flow: "true",
    state,
    originator: "opencode",
  })
  return `${ISSUER}/oauth/authorize?${params.toString()}`
}

interface TokenResponse {
  id_token?: string
  access_token: string
  refresh_token: string
  expires_in?: number
  scope?: string
}

type OpenAICodexOAuthCredential = Extract<Auth.Info, { type: "oauth" }>

interface ResolveOpenAICodexOAuthCredentialInput {
  getAuth: () => Promise<Auth.Info | undefined>
  refresh: (input: {
    current: OpenAICodexOAuthCredential
    exchange(): Promise<OpenAICodexOAuthCredential>
  }) => Promise<OpenAICodexOAuthCredential>
  issuer?: string
}

const refreshPromises = new Map<string, Promise<OpenAICodexOAuthCredential>>()

interface CodexAuthPluginOptions {
  issuer?: string
  codexApiEndpoint?: string
  chatgptResource?: string
  jwksUrl?: string
}

export function isChatGptTokenSharingCredential(auth: Auth.Info | undefined): boolean {
  return auth?.type === "oauth" && auth.methodID === CHATGPT_TOKEN_SHARING_METHOD_ID
}

function chatGptHeaders() {
  return {
    "Content-Type": "application/x-www-form-urlencoded",
    "User-Agent": `opencorvus/${Installation.VERSION}`,
  }
}

async function exchangeChatGptCode(input: {
  issuer: string
  resource: string
  code: string
  clientID: string
  redirectUri: string
  verifier: string
  signal: AbortSignal
}): Promise<TokenResponse> {
  const response = await fetch(`${input.issuer}/api/accounts/oauth/token`, {
    signal: AbortSignal.any([input.signal, AbortSignal.timeout(OAUTH_HTTP_REQUEST_TIMEOUT_MS)]),
    method: "POST",
    headers: chatGptHeaders(),
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: input.clientID,
      code: input.code,
      code_verifier: input.verifier,
      redirect_uri: input.redirectUri,
      resource: input.resource,
    }).toString(),
  })
  if (!response.ok) {
    await response.body?.cancel?.().catch(() => undefined)
    throw new Error(`ChatGPT token exchange failed: ${response.status}`)
  }
  return response.json() as Promise<TokenResponse>
}

async function refreshChatGptToken(input: {
  issuer: string
  resource: string
  clientID: string
  refreshToken: string
}): Promise<TokenResponse> {
  const response = await fetch(`${input.issuer}/api/accounts/oauth/token`, {
    signal: AbortSignal.timeout(OAUTH_HTTP_REQUEST_TIMEOUT_MS),
    method: "POST",
    headers: chatGptHeaders(),
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: input.clientID,
      refresh_token: input.refreshToken,
      resource: input.resource,
    }).toString(),
  })
  if (!response.ok) {
    const text = await response.text().catch(() => "")
    try {
      const parsed = JSON.parse(text) as { error?: unknown }
      if (parsed?.error === "invalid_grant") {
        throw new Error("This ChatGPT sign-in has expired or was revoked. Connect again.")
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes("ChatGPT sign-in")) throw error
    }
    throw new Error(`ChatGPT token refresh failed: ${response.status}`)
  }
  return response.json() as Promise<TokenResponse>
}

async function revokeChatGptToken(input: { issuer: string; clientID: string; refreshToken: string }): Promise<void> {
  const response = await fetch(`${input.issuer}/api/accounts/oauth/revoke`, {
    signal: AbortSignal.timeout(5_000),
    method: "POST",
    headers: chatGptHeaders(),
    body: new URLSearchParams({
      token: input.refreshToken,
      token_type_hint: "refresh_token",
      client_id: input.clientID,
    }).toString(),
  })
  if (!response.ok) throw new Error(`ChatGPT token revocation failed: ${response.status}`)
}

async function exchangeCodeForTokens(
  code: string,
  redirectUri: string,
  pkce: PkceCodes,
  signal: AbortSignal,
): Promise<TokenResponse> {
  const response = await fetch(`${ISSUER}/oauth/token`, {
    signal,
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: CLIENT_ID,
      code_verifier: pkce.verifier,
    }).toString(),
  })
  if (!response.ok) {
    await response.body?.cancel?.().catch(() => undefined)
    throw new Error(`Token exchange failed: ${response.status}`)
  }
  return response.json()
}

async function refreshAccessToken(refreshToken: string, issuer = ISSUER): Promise<TokenResponse> {
  const response = await fetch(`${issuer}/oauth/token`, {
    signal: AbortSignal.timeout(OAUTH_HTTP_REQUEST_TIMEOUT_MS),
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: CLIENT_ID,
    }).toString(),
  })
  if (!response.ok) {
    await response.body?.cancel?.().catch(() => undefined)
    throw new Error(`Token refresh failed: ${response.status}`)
  }
  return response.json()
}

export async function resolveOpenAICodexOAuthCredential(
  input: ResolveOpenAICodexOAuthCredentialInput,
): Promise<OpenAICodexOAuthCredential> {
  const current = await input.getAuth()
  if (current?.type !== "oauth")
    throw new ProviderAuthRequiredError({
      providerID: "openai",
      message: "OpenAI Codex OAuth credential is required",
    })
  if (current.access && current.expires >= Date.now()) return current

  const issuer = input.issuer ?? ISSUER
  const refreshKey = `${issuer}:${current.methodID ?? "codex"}`
  const pending = refreshPromises.get(refreshKey)
  if (pending) return await pending

  const refresh = input
    .refresh({
      current,
      exchange: async () => {
        if (current.methodID === CHATGPT_TOKEN_SHARING_METHOD_ID) {
          const clientID =
            typeof current.metadata?.clientID === "string" && current.metadata.clientID.trim()
              ? current.metadata.clientID
              : undefined
          if (!clientID) {
            throw new Error("This ChatGPT connection has no registered client ID. Connect again.")
          }
          const tokens = await refreshChatGptToken({
            issuer,
            resource: CHATGPT_RESOURCE,
            clientID,
            refreshToken: current.refresh,
          })
          return {
            type: "oauth",
            methodID: CHATGPT_TOKEN_SHARING_METHOD_ID,
            refresh: tokens.refresh_token,
            access: tokens.access_token,
            expires: Date.now() + (tokens.expires_in ?? 3600) * 1000,
            metadata: {
              ...(current.metadata ?? {}),
              clientID,
              scopes: tokens.scope?.split(" ").filter(Boolean) ?? (current.metadata?.scopes as string[] | undefined) ?? [],
            },
          }
        }
        const tokens = await refreshAccessToken(current.refresh, issuer)
        const accountId = extractAccountId(tokens) || current.accountId
        return {
          type: "oauth",
          ...(current.methodID ? { methodID: current.methodID } : {}),
          refresh: tokens.refresh_token,
          access: tokens.access_token,
          expires: Date.now() + (tokens.expires_in ?? 3600) * 1000,
          ...(accountId ? { accountId } : {}),
          ...(current.enterpriseUrl ? { enterpriseUrl: current.enterpriseUrl } : {}),
          ...(current.metadata ? { metadata: current.metadata } : {}),
        }
      },
    })
    .finally(() => {
      if (refreshPromises.get(refreshKey) === refresh) refreshPromises.delete(refreshKey)
    })
  refreshPromises.set(refreshKey, refresh)
  return await refresh
}

const HTML_SUCCESS = OauthCallbackPage.success({ provider: "ChatGPT" })

export const renderOAuthError = (error: string) => OauthCallbackPage.error(error, { provider: "ChatGPT" })

const oauthServer = new ManagedOAuthListenerOwner<ReturnType<typeof createServer>>()
const pendingOAuth = new ManagedOAuthCallbackOwner<
  { pkce: PkceCodes; state: string; redirectUri: string },
  TokenResponse
>()
let activeOAuthPort = OAUTH_PORT

function isAddressInUse(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "EADDRINUSE"
}

async function bindPortWithRetry(
  create: () => ReturnType<typeof createServer>,
  port: number,
  attempts: number,
): Promise<number> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      await oauthServer.start(create, (server, ready) => server.listen(port, "localhost", ready))
      return port
    } catch (error) {
      if (!isAddressInUse(error)) throw error
      if (attempt === 0 && port === OAUTH_PORT) {
        await fetch(`http://localhost:${port}/cancel`, { signal: AbortSignal.timeout(2_000) }).catch(() => undefined)
      }
      if (attempt + 1 >= attempts) throw error
      await Bun.sleep(OAUTH_BIND_RETRY_DELAY_MS)
    }
  }
  throw new Error(`Port ${port} is unavailable`)
}

async function startOAuthServer(): Promise<{ port: number; redirectUri: string; lease: object }> {
  if (oauthServer.current) {
    return {
      port: activeOAuthPort,
      redirectUri: `http://localhost:${activeOAuthPort}/auth/callback`,
      lease: oauthServer.acquire(),
    }
  }

  const create = () =>
    createServer((req, res) => {
      const url = new URL(req.url || "/", `http://localhost:${activeOAuthPort}`)

      if (url.pathname === "/auth/callback") {
        const code = url.searchParams.get("code")
        const state = url.searchParams.get("state")
        const error = url.searchParams.get("error")
        const errorDescription = url.searchParams.get("error_description")

        if (error) {
          const errorMsg = errorDescription || error
          pendingOAuth.reject(new Error(errorMsg))
          res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" })
          res.end(
            state === pendingOAuth.current?.context.state && error === "access_denied"
              ? OauthCallbackPage.cancelled({ provider: "ChatGPT" })
              : renderOAuthError(errorMsg),
          )
          return
        }

        if (!code) {
          const errorMsg = "Missing authorization code"
          pendingOAuth.reject(new Error(errorMsg))
          res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" })
          res.end(renderOAuthError(errorMsg))
          return
        }

        if (!pendingOAuth.current || state !== pendingOAuth.current.context.state) {
          const errorMsg = "Invalid state - potential CSRF attack"
          pendingOAuth.reject(new Error(errorMsg))
          res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" })
          res.end(renderOAuthError(errorMsg))
          return
        }

        const current = pendingOAuth.claim()
        if (!current) {
          res.writeHead(409, { "Content-Type": "text/html; charset=utf-8" })
          res.end(renderOAuthError("OAuth callback is already being processed"))
          return
        }

        exchangeCodeForTokens(code, current.context.redirectUri, current.context.pkce, current.signal)
          .then((tokens) => current.resolve(tokens))
          .catch((err) => current.reject(err))

        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
        res.end(HTML_SUCCESS)
        return
      }

      if (url.pathname === "/cancel") {
        pendingOAuth.reject(new Error("Login cancelled"))
        res.writeHead(200)
        res.end("Login cancelled")
        return
      }

      res.writeHead(404)
      res.end("Not found")
    })

  try {
    activeOAuthPort = await bindPortWithRetry(create, OAUTH_PORT, OAUTH_BIND_ATTEMPTS)
  } catch (error) {
    if (!isAddressInUse(error)) throw error
    try {
      activeOAuthPort = await bindPortWithRetry(create, OAUTH_FALLBACK_PORT, OAUTH_BIND_ATTEMPTS)
    } catch (fallbackError) {
      if (isAddressInUse(fallbackError)) {
        throw new Error(
          `OpenAI browser login needs local port ${OAUTH_PORT} or ${OAUTH_FALLBACK_PORT}, but both are already in use. Stop the processes using those ports or choose Sign in with ChatGPT / ChatGPT Pro/Plus (headless), then try again.`,
        )
      }
      throw fallbackError
    }
  }

  return {
    port: activeOAuthPort,
    redirectUri: `http://localhost:${activeOAuthPort}/auth/callback`,
    lease: oauthServer.acquire(),
  }
}

async function stopOAuthServer(lease?: object) {
  await oauthServer.stop(lease)
}

function waitForOAuthCallback(
  pkce: PkceCodes,
  state: string,
  redirectUri: string,
  lease: object,
): OAuthCallbackLease<TokenResponse> {
  return pendingOAuth.begin(
    { pkce, state, redirectUri },
    {
      timeoutMs: 5 * 60 * 1000,
      supersededError: () => new Error("Superseded by a newer Codex authorize request"),
      timeoutError: () => new Error("OAuth callback timeout - authorization took too long"),
      onTimeout: () => stopOAuthServer(lease),
    },
  )
}

export async function CodexAuthPlugin(
  input: PluginInput,
  options: CodexAuthPluginOptions = {},
): Promise<Hooks & PhysicalProviderHooks> {
  const issuer = options.issuer ?? ISSUER
  const codexApiEndpoint = options.codexApiEndpoint ?? CODEX_API_ENDPOINT
  const chatgptResource = options.chatgptResource ?? CHATGPT_RESOURCE
  const jwksUrl = options.jwksUrl ?? `${issuer}/.well-known/jwks.json`
  return {
    provider: {
      id: "openai",
      async models(provider, ctx) {
        if (ctx.auth?.type !== "oauth") return provider.models

        return Object.fromEntries(
          Object.entries(provider.models)
            .filter(([, model]) => {
              if (ALLOWED_MODELS.has(model.api.id)) return true
              if (DISALLOWED_MODELS.has(model.api.id)) return false
              const match = model.api.id.match(/^gpt-(\d+)(?:\.(\d+))?(?:-|$)/)
              if (!match) return false
              const major = Number(match[1])
              const minor = Number(match[2] ?? 0)
              return major > 5 || (major === 5 && minor > 4)
            })
            .map(([modelID, model]) => [
              modelID,
              {
                ...model,
                cost: {
                  available: true,
                  input: 0,
                  output: 0,
                  cache: { read: 0, write: 0 },
                },
                limit: model.id.includes("gpt-5.5")
                  ? {
                      context: 400_000,
                      input: 272_000,
                      output: 128_000,
                    }
                  : model.limit,
              },
            ]),
        )
      },
    },
    auth: {
      provider: "openai",
      async revoke(auth) {
        if (auth.type !== "oauth" || !auth.refresh) return
        const typed = auth as typeof auth & { methodID?: string; metadata?: Record<string, unknown> }
        if (typed.methodID !== CHATGPT_TOKEN_SHARING_METHOD_ID) return
        const clientID =
          typeof typed.metadata?.clientID === "string" && typed.metadata.clientID.trim()
            ? typed.metadata.clientID
            : undefined
        if (!clientID) return
        await revokeChatGptToken({ issuer, clientID, refreshToken: auth.refresh })
      },
      async loader(getAuth) {
        const auth = await getAuth()
        if (auth.type !== "oauth") return {}

        // Bounded per-(account, model, session) sticky routing state returned by
        // the Codex Responses backend (`x-codex-turn-state`). Isolated strictly by
        // account + model + session so credentials or models never cross-contaminate.
        const MAX_TURN_STATE_BUCKETS = 256
        const turnStateByBucket = new Map<string, string>()

        const readRequestModel = (body: BodyInit | null | undefined): string => {
          if (typeof body !== "string" || body.length === 0) return ""
          try {
            const parsed = JSON.parse(body) as { model?: unknown }
            return typeof parsed.model === "string" ? parsed.model : ""
          } catch {
            return ""
          }
        }

        const rememberTurnState = (bucket: string, token: string) => {
          if (turnStateByBucket.has(bucket)) turnStateByBucket.delete(bucket)
          turnStateByBucket.set(bucket, token)
          if (turnStateByBucket.size > MAX_TURN_STATE_BUCKETS) {
            const oldest = turnStateByBucket.keys().next().value
            if (oldest !== undefined) turnStateByBucket.delete(oldest)
          }
        }

        return {
          apiKey: OAUTH_DUMMY_KEY,
          async fetch(requestInput: RequestInfo | URL, init?: RequestInit) {
            if (init?.headers) {
              if (init.headers instanceof Headers) {
                init.headers.delete("authorization")
                init.headers.delete("Authorization")
              } else if (Array.isArray(init.headers)) {
                init.headers = init.headers.filter(([key]) => key.toLowerCase() !== "authorization")
              } else {
                delete init.headers["authorization"]
                delete init.headers["Authorization"]
              }
            }

            const currentAuth = await resolveOpenAICodexOAuthCredential({
              getAuth,
              refresh: async ({ current, exchange }) =>
                input.credentials.refresh({ providerID: "openai", current, exchange }),
              issuer,
            })

            const headers = new Headers()
            if (init?.headers) {
              if (init.headers instanceof Headers) {
                init.headers.forEach((value, key) => headers.set(key, value))
              } else if (Array.isArray(init.headers)) {
                for (const [key, value] of init.headers) {
                  if (value !== undefined) headers.set(key, String(value))
                }
              } else {
                for (const [key, value] of Object.entries(init.headers)) {
                  if (value !== undefined) headers.set(key, String(value))
                }
              }
            }
            headers.set("authorization", `Bearer ${currentAuth.access}`)
            if (currentAuth.accountId) {
              headers.set("ChatGPT-Account-Id", currentAuth.accountId)
            }

            const parsed =
              requestInput instanceof URL
                ? requestInput
                : new URL(typeof requestInput === "string" ? requestInput : requestInput.url)
            const isTokenSharing = currentAuth.methodID === CHATGPT_TOKEN_SHARING_METHOD_ID
            const isCodexResponses =
              !isTokenSharing &&
              (parsed.pathname.includes("/v1/responses") || parsed.pathname.includes("/chat/completions"))
            const url = isCodexResponses ? new URL(codexApiEndpoint) : parsed

            const sessionId = headers.get("session_id") ?? headers.get("session-id") ?? ""
            const requestModel = isCodexResponses ? readRequestModel(init?.body) : ""
            const turnStateBucket =
              isCodexResponses && sessionId
                ? `${currentAuth.accountId ?? "default"}\0${requestModel}\0${sessionId}`
                : undefined
            if (turnStateBucket && !headers.has("x-codex-turn-state")) {
              const cachedTurnState = turnStateByBucket.get(turnStateBucket)
              if (cachedTurnState) {
                headers.set("x-codex-turn-state", cachedTurnState)
                rememberTurnState(turnStateBucket, cachedTurnState)
              }
            }

            const requestInit = {
              ...init,
              headers,
            }
            const response = await fetch(url, requestInit)
            if (turnStateBucket) {
              const nextTurnState = response.headers.get("x-codex-turn-state")?.trim()
              if (response.ok && nextTurnState) {
                rememberTurnState(turnStateBucket, nextTurnState)
              } else if (!response.ok && response.status >= 400 && response.status < 500) {
                turnStateByBucket.delete(turnStateBucket)
              }
            }
            return response
          },
        }
      },
      methods: [
        {
          id: "chatgpt-browser",
          label: "ChatGPT Pro/Plus (browser)",
          type: "oauth",
          authorize: async () => {
            const { redirectUri, lease } = await startOAuthServer()
            const pkce = await generatePKCE()
            const state = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)).buffer)
            const authUrl = buildAuthorizeUrl(redirectUri, pkce, state)

            const callbackPromise = waitForOAuthCallback(pkce, state, redirectUri, lease)

            return {
              url: authUrl,
              instructions: "Complete authorization in your browser. This window will close automatically.",
              method: "auto" as const,
              submit: (pastedUrl: string) => {
                const parsed = parsePastedOAuthRedirect(pastedUrl, state)
                if ("error" in parsed) {
                  pendingOAuth.reject(new Error(parsed.error))
                  return
                }
                const current = pendingOAuth.claim()
                if (!current) return
                exchangeCodeForTokens(parsed.code, current.context.redirectUri, current.context.pkce, current.signal)
                  .then((tokens) => current.resolve(tokens))
                  .catch((err) => current.reject(err instanceof Error ? err : new Error(String(err))))
              },
              async dispose() {
                callbackPromise.reject(new Error("OpenAI Codex OAuth authorization occurrence ended"))
                await callbackPromise.promise.catch(() => undefined)
                await stopOAuthServer(lease)
              },
              callback: async () => {
                try {
                  const tokens = await callbackPromise.promise
                  callbackPromise.signal.throwIfAborted()
                  const accountId = extractAccountId(tokens)
                  return {
                    type: "success" as const,
                    methodID: "chatgpt-browser",
                    refresh: tokens.refresh_token,
                    access: tokens.access_token,
                    expires: Date.now() + (tokens.expires_in ?? 3600) * 1000,
                    accountId,
                  }
                } finally {
                  callbackPromise.complete()
                  await stopOAuthServer(lease)
                }
              },
            }
          },
        },
        {
          id: "chatgpt-headless",
          label: "ChatGPT Pro/Plus (headless)",
          type: "oauth",
          authorize: async () => {
            const deviceResponse = await fetch(`${issuer}/api/accounts/deviceauth/usercode`, {
              signal: AbortSignal.timeout(OAUTH_AUTHORIZATION_TIMEOUT_MS),
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "User-Agent": `opencorvus/${Installation.VERSION}`,
              },
              body: JSON.stringify({ client_id: CLIENT_ID }),
            })

            if (!deviceResponse.ok) {
              await deviceResponse.body?.cancel?.().catch(() => undefined)
              throw new Error("Failed to initiate device authorization")
            }

            const deviceData = (await deviceResponse.json()) as {
              device_auth_id: string
              user_code: string
              interval: string
            }
            const interval = Math.max(Number.parseInt(deviceData.interval, 10) || 5, 1) * 1000

            const lifetime = new ManagedOAuthDeviceAuthorization()
            return {
              url: `${issuer}/codex/device`,
              instructions: `Enter code: ${deviceData.user_code}`,
              method: "auto" as const,
              dispose: () => lifetime.dispose(),
              callback: () =>
                lifetime.run(async () => {
                  while (true) {
                    const response = await fetch(`${issuer}/api/accounts/deviceauth/token`, {
                      method: "POST",
                      signal: lifetime.signal,
                      headers: {
                        "Content-Type": "application/json",
                        "User-Agent": `opencorvus/${Installation.VERSION}`,
                      },
                      body: JSON.stringify({
                        device_auth_id: deviceData.device_auth_id,
                        user_code: deviceData.user_code,
                      }),
                    })

                    if (response.ok) {
                      const data = (await response.json()) as {
                        authorization_code: string
                        code_verifier: string
                      }

                      const tokenResponse = await fetch(`${issuer}/oauth/token`, {
                        method: "POST",
                        signal: lifetime.signal,
                        headers: { "Content-Type": "application/x-www-form-urlencoded" },
                        body: new URLSearchParams({
                          grant_type: "authorization_code",
                          code: data.authorization_code,
                          redirect_uri: `${issuer}/deviceauth/callback`,
                          client_id: CLIENT_ID,
                          code_verifier: data.code_verifier,
                        }).toString(),
                      })

                      if (!tokenResponse.ok) {
                        throw new Error(`Token exchange failed: ${tokenResponse.status}`)
                      }

                      const tokens: TokenResponse = await tokenResponse.json()

                      return {
                        type: "success" as const,
                        methodID: "chatgpt-headless",
                        refresh: tokens.refresh_token,
                        access: tokens.access_token,
                        expires: Date.now() + (tokens.expires_in ?? 3600) * 1000,
                        accountId: extractAccountId(tokens),
                      }
                    }

                    if (response.status !== 403 && response.status !== 404) {
                      return { type: "failed" as const }
                    }

                    await lifetime.wait(interval + OAUTH_POLLING_SAFETY_MARGIN_MS)
                  }
                }),
            }
          },
        },
        {
          id: CHATGPT_TOKEN_SHARING_METHOD_ID,
          label: "Sign in with ChatGPT",
          type: "oauth",
          preferred: true,
          authorize: async () => {
            const nonce = OauthLoopback.random(32)
            const flow = await OauthLoopback.codeFlow({
              provider: "ChatGPT",
              path: "/auth/callback",
            })
            const url = `${issuer}/api/accounts/authorize?${new URLSearchParams({
              client_id: CHATGPT_REGISTRATION_CLIENT_ID,
              agent_name_hint: "OpenCorvus",
              ext_agent_host_id: CHATGPT_HOST_ID,
              response_type: "code",
              redirect_uri: flow.redirect,
              scope: `openid profile email offline_access resource.invoke ${CHATGPT_TOKEN_SHARING_SCOPE}`,
              resource: chatgptResource,
              state: flow.state,
              nonce,
              code_challenge_method: "S256",
              code_challenge: flow.challenge,
            }).toString()}`
            return {
              url,
              instructions: "Complete authorization in your browser. This window will close automatically.",
              method: "auto" as const,
              submit: (pastedUrl: string) => flow.submit(pastedUrl),
              dispose: () => flow.dispose(),
              callback: async () => {
                try {
                  return await flow.runExchange(async (received) => {
                    const clientID = received.params.get("client_id")?.trim()
                    if (!clientID) {
                      throw new Error("ChatGPT sign-in did not return a client ID. Connect again.")
                    }
                    const tokens = await exchangeChatGptCode({
                      issuer,
                      resource: chatgptResource,
                      code: received.code,
                      clientID,
                      redirectUri: flow.redirect,
                      verifier: flow.verifier,
                      signal: flow.signal,
                    })
                    if (!tokens.scope?.split(" ").includes(CHATGPT_TOKEN_SHARING_SCOPE)) {
                      throw new Error(
                        "ChatGPT sign-in finished without token sharing. Sign in again and allow token sharing, or connect OpenAI with an API key.",
                      )
                    }
                    if (!tokens.id_token) {
                      throw new Error("ChatGPT sign-in did not return an ID token.")
                    }
                    const payload = await verifyRs256IdToken({
                      token: tokens.id_token,
                      issuer,
                      audience: clientID,
                      nonce,
                      jwksURL: jwksUrl,
                      signal: flow.signal,
                    })
                    const email = typeof payload.email === "string" ? payload.email : undefined
                    return {
                      type: "success" as const,
                      methodID: CHATGPT_TOKEN_SHARING_METHOD_ID,
                      refresh: tokens.refresh_token,
                      access: tokens.access_token,
                      expires: Date.now() + (tokens.expires_in ?? 3600) * 1000,
                      metadata: {
                        clientID,
                        scopes: tokens.scope.split(" ").filter(Boolean),
                        ...(email ? { email } : {}),
                      },
                    }
                  })
                } finally {
                  await flow.dispose()
                }
              },
            }
          },
        },
        {
          id: "api-key",
          label: "Manually enter API Key",
          type: "api",
        },
      ],
    },
    "provider.chat.headers": async (input, output) => {
      if (input.model.providerID !== "openai") return
      output.headers.originator = "opencorvus"
      output.headers["User-Agent"] =
        `opencorvus/${Installation.VERSION} (${os.platform()} ${os.release()}; ${os.arch()})`
      output.headers["session_id"] = input.sessionID
      output.headers["session-id"] = input.sessionID
      output.headers["thread-id"] = input.sessionID
      output.headers["x-client-request-id"] = input.sessionID
    },
    "provider.chat.params": async (input, output) => {
      if (input.model.providerID !== "openai") return
      const auth = await Auth.get("openai").catch(() => undefined)
      if (isChatGptTokenSharingCredential(auth)) return
      // Match codex cli
      output.maxOutputTokens = undefined
    },
  }
}
