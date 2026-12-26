import { createServer } from "http"
import { OauthCallbackPage } from "@/auth/oauth-page"
import { parsePastedOAuthRedirect } from "@/auth/oauth-redirect"
import { ManagedOAuthCallbackOwner, ManagedOAuthListenerOwner, type OAuthCallbackLease } from "../oauth-lifecycle"

export const CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann"

export const ISSUER = "https://auth.openai.com"

const OAUTH_PORT = 1455
const OAUTH_FALLBACK_PORT = 1457
const OAUTH_BIND_ATTEMPTS = 10
const OAUTH_BIND_RETRY_DELAY_MS = 200

interface PkceCodes {
  verifier: string
  challenge: string
}

export async function generatePKCE(): Promise<PkceCodes> {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"
  const verifier = Array.from(crypto.getRandomValues(new Uint8Array(43)))
    .map((b) => chars[b % chars.length])
    .join("")
  const challenge = base64UrlEncode(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)))
  return { verifier, challenge }
}

export function base64UrlEncode(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  const binary = String.fromCharCode(...bytes)
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

export function buildAuthorizeUrl(redirectUri: string, pkce: PkceCodes, state: string): string {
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
    originator: "opencorvus",
  })
  return `${ISSUER}/oauth/authorize?${params.toString()}`
}

export interface TokenResponse {
  id_token?: string
  access_token: string
  refresh_token: string
  expires_in?: number
  scope?: string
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
  const tokens: TokenResponse = await response.json()
  signal.throwIfAborted()
  if (
    typeof tokens.access_token !== "string" ||
    !tokens.access_token ||
    typeof tokens.refresh_token !== "string" ||
    !tokens.refresh_token
  ) {
    throw new Error("Incomplete ChatGPT token response")
  }
  return tokens
}

export const renderOAuthError = (error: string) => OauthCallbackPage.error(error, { provider: "ChatGPT" })

const oauthServer = new ManagedOAuthListenerOwner<ReturnType<typeof createServer>>()
const pendingOAuth = new ManagedOAuthCallbackOwner<
  { pkce: PkceCodes; state: string; redirectUri: string },
  TokenResponse
>()
let activeOAuthPort = OAUTH_PORT

function isAddressInUse(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "EADDRINUSE"
  )
}

async function bindPortWithRetry(create: () => ReturnType<typeof createServer>, port: number, attempts: number) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const { server, lease } = await oauthServer.startAndLease(create, (server, ready) =>
        server.listen(port, "localhost", ready),
      )
      const address = server.address()
      if (!address || typeof address === "string") throw new Error("OpenAI OAuth callback listener has no TCP address")
      return { port: address.port, lease }
    } catch (error) {
      if (!isAddressInUse(error)) throw error
      if (attempt + 1 >= attempts) throw error
      await Bun.sleep(OAUTH_BIND_RETRY_DELAY_MS)
    }
  }
  throw new Error(`Port ${port} is unavailable`)
}

export async function startOAuthServer(): Promise<{ port: number; redirectUri: string; lease: object }> {
  const create = () =>
    createServer(async (req, res) => {
      const url = new URL(req.url || "/", `http://localhost:${activeOAuthPort}`)

      if (url.pathname === "/auth/callback") {
        const code = url.searchParams.get("code")
        const state = url.searchParams.get("state")
        const error = url.searchParams.get("error")
        const errorDescription = url.searchParams.get("error_description")

        const current = pendingOAuth.claim(state)
        if (!current) {
          res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" })
          res.end(renderOAuthError("Invalid or already processed OAuth state"))
          return
        }

        if (error) {
          const errorMsg = errorDescription || error
          current.reject(new Error(errorMsg))
          res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" })
          res.end(
            error === "access_denied"
              ? OauthCallbackPage.cancelled({ provider: "ChatGPT" })
              : renderOAuthError(errorMsg),
          )
          return
        }

        if (!code) {
          const errorMsg = "Missing authorization code"
          current.reject(new Error(errorMsg))
          res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" })
          res.end(renderOAuthError(errorMsg))
          return
        }

        try {
          const tokens = await exchangeCodeForTokens(
            code,
            current.context.redirectUri,
            current.context.pkce,
            current.signal,
          )
          current.signal.throwIfAborted()
          current.resolve(tokens)
          res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" })
          res.end("ChatGPT token exchange completed. Return to OpenCorvus to confirm sign-in.")
        } catch (error) {
          current.reject(error instanceof Error ? error : new Error(String(error)))
          res.writeHead(502, { "Content-Type": "text/html; charset=utf-8" })
          res.end(renderOAuthError("ChatGPT token exchange failed. Return to OpenCorvus to retry."))
        }
        return
      }

      if (url.pathname === "/cancel") {
        const current = pendingOAuth.claim(url.searchParams.get("state"))
        if (!current) {
          res.writeHead(400)
          res.end("Invalid or already processed OAuth state")
          return
        }
        current.reject(new Error("Login cancelled"))
        res.writeHead(200)
        res.end("Login cancelled")
        return
      }

      res.writeHead(404)
      res.end("Not found")
    })

  let binding: Awaited<ReturnType<typeof bindPortWithRetry>>
  try {
    binding = await bindPortWithRetry(create, OAUTH_PORT, OAUTH_BIND_ATTEMPTS)
  } catch (error) {
    if (!isAddressInUse(error)) throw error
    try {
      binding = await bindPortWithRetry(create, OAUTH_FALLBACK_PORT, OAUTH_BIND_ATTEMPTS)
    } catch (fallbackError) {
      if (isAddressInUse(fallbackError)) {
        throw new Error(
          `OpenAI browser login needs local port ${OAUTH_PORT} or ${OAUTH_FALLBACK_PORT}, but both are already in use. Stop the processes using those ports or choose Sign in with ChatGPT / ChatGPT Pro/Plus (headless), then try again.`,
        )
      }
      throw fallbackError
    }
  }

  activeOAuthPort = binding.port
  return {
    port: activeOAuthPort,
    redirectUri: `http://localhost:${activeOAuthPort}/auth/callback`,
    lease: binding.lease,
  }
}

export async function stopOAuthServer(lease?: object) {
  await oauthServer.stop(lease)
}

export function waitForOAuthCallback(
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

export function submitRedirect(pastedUrl: string, state: string, callbackPromise: OAuthCallbackLease<TokenResponse>) {
  const parsed = parsePastedOAuthRedirect(pastedUrl, state)
  const current = pendingOAuth.claim(state, callbackPromise)
  if (!current) return
  if ("error" in parsed) return current.reject(new Error(parsed.error))
  exchangeCodeForTokens(parsed.code, current.context.redirectUri, current.context.pkce, current.signal)
    .then((tokens) => current.resolve(tokens))
    .catch((err) => current.reject(err instanceof Error ? err : new Error(String(err))))
}
