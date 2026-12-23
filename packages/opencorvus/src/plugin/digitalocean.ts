// Upstream source: anomalyco/opencode packages/opencode/src/plugin/digitalocean.ts @ 8e2d422ffe56f3b2eb52e3f7195a2f9722a9fc46.
import type { Hooks, PluginInput } from "@opencorvus-ai/plugin"
import type { Model } from "@opencorvus-ai/sdk"
import { Installation } from "../installation"
import { createServer } from "http"
import open from "open"
import { ManagedOAuthCallbackOwner, ManagedOAuthListenerOwner, type OAuthCallbackLease } from "./oauth-lifecycle"
import { OauthCallbackPage } from "@/auth/oauth-page"

const DO_OAUTH_CLIENT_ID = "b1a6c5158156caac821fd1b30253ca8acb52454a48fa744420e41889cb589f82"
const DO_AUTHORIZE_URL = "https://cloud.digitalocean.com/v1/oauth/authorize"
const DO_API_BASE = "https://api.digitalocean.com"
const DO_GENAI_API = `${DO_API_BASE}/v2/gen-ai`
const DO_INFERENCE_BASE = "https://inference.do-ai.run/v1"
const OAUTH_PORT = 1456
const OAUTH_REDIRECT_PATH = "/auth/callback"
const OAUTH_TOKEN_PATH = "/auth/token"
const ROUTER_REFRESH_INTERVAL_MS = 5 * 60 * 1000
const OAUTH_SCOPES = "genai:read inference:query"

interface ImplicitTokenPayload {
  access_token: string
  expires_in: number
  state: string
}

interface RouterEntry {
  name: string
  uuid?: string
  description?: string
}

const oauthServer = new ManagedOAuthListenerOwner<ReturnType<typeof createServer>>()
const pendingOAuth = new ManagedOAuthCallbackOwner<{ state: string }, ImplicitTokenPayload>()

function generateState(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
}

function redirectUri(): string {
  return `http://localhost:${OAUTH_PORT}${OAUTH_REDIRECT_PATH}`
}

function buildAuthorizeUrl(state: string): string {
  const params = new URLSearchParams({
    response_type: "token",
    client_id: DO_OAUTH_CLIENT_ID,
    redirect_uri: redirectUri(),
    scope: OAUTH_SCOPES,
    state,
  })
  return `${DO_AUTHORIZE_URL}?${params.toString()}`
}

const HTML_CALLBACK = OauthCallbackPage.bootstrap({
  tokenPath: OAUTH_TOKEN_PATH,
  provider: "DigitalOcean",
})

async function startOAuthServer(): Promise<object> {
  if (!oauthServer.current) {
    await oauthServer.start(
      () =>
        createServer((req, res) => {
          const url = new URL(req.url || "/", `http://localhost:${OAUTH_PORT}`)

          if (req.method === "GET" && url.pathname === OAUTH_REDIRECT_PATH) {
            res.writeHead(200, { "Content-Type": "text/html" })
            res.end(HTML_CALLBACK)
            return
          }

          if (req.method === "POST" && url.pathname === OAUTH_TOKEN_PATH) {
            const chunks: Buffer[] = []
            req.on("data", (chunk: Buffer) => chunks.push(chunk))
            req.on("end", () => {
              const raw = Buffer.concat(chunks).toString("utf8")
              let body: Record<string, string>
              try {
                body = JSON.parse(raw)
              } catch (error) {
                pendingOAuth.reject(error instanceof Error ? error : new Error(String(error)))
                res.writeHead(400, { "Content-Type": "application/json" })
                res.end(JSON.stringify({ error: "invalid_callback_json" }))
                return
              }
              if (!pendingOAuth.current) {
                res.writeHead(409, { "Content-Type": "application/json" })
                res.end(JSON.stringify({ error: "no_pending_oauth" }))
                return
              }
              if (body.error) {
                const message = body.error_description || body.error || "OAuth error"
                pendingOAuth.reject(new Error(String(message)))
                res.writeHead(200, { "Content-Type": "application/json" })
                res.end(JSON.stringify({ ok: true }))
                return
              }
              if (!body.access_token) {
                pendingOAuth.reject(new Error("Missing access_token in callback"))
                res.writeHead(400, { "Content-Type": "application/json" })
                res.end(JSON.stringify({ error: "missing_access_token" }))
                return
              }
              if (body.state !== pendingOAuth.current.context.state) {
                pendingOAuth.reject(new Error("Invalid state - potential CSRF attack"))
                res.writeHead(400, { "Content-Type": "application/json" })
                res.end(JSON.stringify({ error: "invalid_state" }))
                return
              }
              const expires = parseInt(body.expires_in || "0", 10)
              const current = pendingOAuth.claim()
              if (!current) {
                res.writeHead(409, { "Content-Type": "application/json" })
                res.end(JSON.stringify({ error: "oauth_callback_already_processing" }))
                return
              }
              current.resolve({
                access_token: body.access_token,
                expires_in: Number.isFinite(expires) && expires > 0 ? expires : 60 * 60 * 24 * 30,
                state: body.state,
              })
              res.writeHead(200, { "Content-Type": "application/json" })
              res.end(JSON.stringify({ ok: true }))
            })
            return
          }

          res.writeHead(404)
          res.end("Not found")
        }),
      (server, ready) => server.listen(OAUTH_PORT, ready),
    )
  }
  return oauthServer.acquire()
}

async function stopOAuthServer(lease?: object) {
  await oauthServer.stop(lease)
}

function waitForOAuthCallback(state: string, lease: object): OAuthCallbackLease<ImplicitTokenPayload> {
  return pendingOAuth.begin(
    { state },
    {
      timeoutMs: 5 * 60 * 1000,
      supersededError: () => new Error("Superseded by a newer DigitalOcean authorize request"),
      timeoutError: () => new Error("OAuth callback timeout - authorization took too long"),
      onTimeout: () => stopOAuthServer(lease),
    },
  )
}

async function listRouters(bearer: string, signal?: AbortSignal): Promise<RouterEntry[]> {
  const res = await fetch(`${DO_GENAI_API}/models/routers`, {
    headers: {
      Authorization: `Bearer ${bearer}`,
      Accept: "application/json",
      "User-Agent": `opencorvus/${Installation.VERSION}`,
    },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000),
  })
  if (!res.ok) throw new Error(`DigitalOcean router discovery failed: ${res.status} ${await res.text()}`)
  const body = (await res.json()) as { model_routers: RouterEntry[] }
  if (!Array.isArray(body.model_routers)) throw new Error("DigitalOcean router response is missing model_routers")
  return body.model_routers
}

function routerModel(router: RouterEntry, providerID: string): Model {
  const id = `router:${router.name}`
  return {
    id,
    providerID,
    name: router.name,
    family: "digitalocean-inference-routers",
    api: { id, url: DO_INFERENCE_BASE, npm: "@ai-sdk/openai-compatible", protocol: "openai-chat" },
    status: "active",
    headers: {},
    options: {},
    cost: { available: false, input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 128_000, output: 8_192 },
    capabilities: {
      temperature: true,
      reasoning: false,
      attachment: false,
      toolcall: true,
      input: { text: true, audio: false, image: false, video: false, pdf: false },
      output: { text: true, audio: false, image: false, video: false, pdf: false },
      interleaved: false,
    },
    release_date: "",
    variants: {},
  }
}

function parseRoutersJSON(raw: string | undefined): RouterEntry[] {
  if (!raw) return []
  const parsed = JSON.parse(raw)
  if (!Array.isArray(parsed)) throw new Error("DigitalOcean cached routers must be an array")
  return parsed.map((router) => {
    if (!router || typeof router.name !== "string") throw new Error("DigitalOcean cached router is missing name")
    return { name: router.name, uuid: router.uuid, description: router.description }
  })
}

export async function DigitalOceanAuthPlugin(input: PluginInput): Promise<Hooks> {
  return {
    provider: {
      id: "digitalocean",
      remoteModels: true,
      register: () => ({
        id: "digitalocean",
        name: "DigitalOcean",
        source: "custom",
        env: ["DIGITALOCEAN_API_KEY"],
        options: { baseURL: DO_INFERENCE_BASE },
      }),
      async models(provider, ctx) {
        const baseModels = provider.models
        if (ctx.auth?.type !== "api" && ctx.auth?.type !== "oauth") return baseModels

        const metadata = (ctx.auth as typeof ctx.auth & { metadata?: Record<string, string> }).metadata ?? {}
        const oauthAccess = ctx.auth.type === "oauth" ? ctx.auth.access : metadata["oauth_access"]
        const oauthExpires =
          ctx.auth.type === "oauth" ? ctx.auth.expires : parseInt(metadata["oauth_expires"] || "0", 10)
        const fetchedAt = parseInt(metadata["routers_fetched_at"] || "0", 10)
        const cached = parseRoutersJSON(metadata["routers"])

        let routers = cached
        const stale = Date.now() - fetchedAt > ROUTER_REFRESH_INTERVAL_MS
        const bearerValid = oauthAccess && oauthExpires > Date.now()

        if (bearerValid && stale && ctx.credentialGeneration) {
          routers = await listRouters(oauthAccess)
          const updated: Record<string, string> = {
            routers: JSON.stringify(routers.map((r) => ({ name: r.name, uuid: r.uuid, description: r.description }))),
            routers_fetched_at: String(Date.now()),
          }
          const result = await input.credentials.updateApiMetadata({
            providerID: "digitalocean",
            generation: ctx.credentialGeneration,
            patch: updated,
          })
          if (result === "generation_conflict") return baseModels
        }

        const merged: Record<string, Model> = { ...baseModels }
        for (const router of routers) {
          const id = `router:${router.name}`
          if (merged[id]) continue
          merged[id] = routerModel(router, "digitalocean")
        }
        return merged
      },
    },
    auth: {
      provider: "digitalocean",
      async loader(getAuth) {
        const auth = await getAuth()
        if (!auth || auth.type !== "oauth") return {}
        if (auth.expires <= Date.now()) throw new Error("DigitalOcean authorization expired. Sign in again.")
        return { apiKey: auth.access }
      },
      async revoke(auth) {
        const token =
          auth.type === "oauth" ? auth.access : auth.type === "api" ? auth.metadata?.oauth_access : undefined
        if (!token) return
        const response = await fetch("https://cloud.digitalocean.com/v1/oauth/revoke", {
          method: "POST",
          signal: AbortSignal.timeout(5_000),
          headers: { Authorization: `Bearer ${token}` },
          body: new URLSearchParams({ token }),
        })
        if (!response.ok) throw new Error(`DigitalOcean revocation failed (HTTP ${response.status})`)
      },
      methods: [
        {
          type: "oauth",
          label: "Login with DigitalOcean",
          async authorize() {
            const lease = await startOAuthServer()
            const state = generateState()
            const callback = waitForOAuthCallback(state, lease)
            const url = buildAuthorizeUrl(state)
            try {
              await open(url)
            } catch (error) {
              const failure = error instanceof Error ? error : new Error(String(error))
              callback.reject(failure)
              await callback.promise.catch(() => undefined)
              await stopOAuthServer(lease)
              throw failure
            }
            return {
              url,
              instructions:
                "Sign in to DigitalOcean in your browser. OpenCorvus will use your DigitalOcean API token directly for inference and load your Inference Routers.",
              method: "auto" as const,
              async dispose() {
                callback.reject(new Error("DigitalOcean OAuth authorization occurrence ended"))
                await callback.promise.catch(() => undefined)
                await stopOAuthServer(lease)
              },
              async callback() {
                try {
                  const tokens = await callback.promise
                  const routers = await listRouters(tokens.access_token, callback.signal)
                  callback.signal.throwIfAborted()
                  return {
                    type: "success" as const,
                    access: tokens.access_token,
                    refresh: "",
                    expires: Date.now() + tokens.expires_in * 1000,
                    metadata: {
                      oauth_scopes: OAUTH_SCOPES,
                      routers: JSON.stringify(
                        routers.map((r) => ({ name: r.name, uuid: r.uuid, description: r.description })),
                      ),
                      routers_fetched_at: String(Date.now()),
                    },
                  }
                } finally {
                  callback.complete()
                  await stopOAuthServer(lease)
                }
              },
            }
          },
        },
        {
          type: "api",
          label: "Paste Model Access Key",
        },
      ],
    },
  }
}
