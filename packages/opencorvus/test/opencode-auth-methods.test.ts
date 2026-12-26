import { supervisedHostProcessFacade } from "@/util/process-facade"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import crypto from "node:crypto"
import { createServer, type Server as HttpServer } from "node:http"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { PluginInput } from "@opencorvus-ai/plugin"
import { Auth } from "@/auth"
import { verifyRs256IdToken } from "@/auth/jwks"
import { OauthDPoP } from "@/auth/oauth-dpop"
import { OauthLoopback } from "@/auth/oauth-loopback"
import { OauthCallbackPage } from "@/auth/oauth-page"
import { OauthRedirect } from "@/auth/oauth-redirect"
import { fetchWellKnownManifest, normalizeWellKnownOrigin } from "@/auth/wellknown"
import { Global } from "@/global"
import { AmazonBedrockAuthPlugin, discoverAwsProfiles } from "@/plugin/amazon-bedrock"
import { AzureAuthPlugin, scopeForAzureUrl } from "@/plugin/azure"
import { GoogleAIPlanAuthPlugin } from "@/plugin/google-ai-plan"
import { GoogleVertexAuthPlugin, discoverGoogleCloudConfig } from "@/plugin/google-vertex"
import { KongAuthPlugin, normalizeKongRouteUrl } from "@/plugin/kong"
import { LiteLLMAuthPlugin, normalizeLiteLLMRoot } from "@/plugin/litellm"
import { CodexAuthPlugin, isChatGptTokenSharingCredential } from "@/plugin/openai/codex"
import { PoeAuthPlugin } from "@/plugin/poe"
import { PortkeyAuthPlugin, normalizePortkeyBaseUrl } from "@/plugin/portkey"
import { ProviderAuth } from "@/provider/auth"
import { Server } from "@/server/server"

const authPath = path.join(Global.Path.data, "auth.json")
let originalAuth: Buffer | undefined

async function listen(server: HttpServer): Promise<{ url: string; port: number }> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Server requires a bound TCP port")
  return { url: `http://127.0.0.1:${address.port}`, port: address.port }
}

async function close(server: HttpServer): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
}

function makePluginInput(overrides?: Partial<PluginInput>): PluginInput {
  const credentials = {
    async refresh<T extends { type: "oauth"; access: string; refresh: string; expires: number }>(input: {
      providerID: string
      current: T
      exchange: () => Promise<T>
    }) {
      return input.exchange()
    },
  }
  return {
    sessions: {
      async message() { throw new Error("Unexpected session message lookup during authentication") },
      async get() { throw new Error("Unexpected session lookup during authentication") },
    },
    project: {} as PluginInput["project"],
    directory: process.cwd(),
    worktree: process.cwd(),
    serverUrl: new URL("http://127.0.0.1:7878"),
    process: supervisedHostProcessFacade("plugin:auth-methods-test", false),
    resources: {
      all: () => [],
      get(id) { throw new Error(`Unknown plugin resource: ${id}`) },
    },
    credentials: credentials as unknown as PluginInput["credentials"],
    ...overrides,
  }
}

function signRs256Jwt(
  privateKey: crypto.KeyObject,
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
): string {
  const h = Buffer.from(JSON.stringify(header)).toString("base64url")
  const p = Buffer.from(JSON.stringify(payload)).toString("base64url")
  const sig = crypto.sign("RSA-SHA256", Buffer.from(`${h}.${p}`), privateKey).toString("base64url")
  return `${h}.${p}.${sig}`
}

beforeAll(async () => {
  originalAuth = await readFile(authPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined
    throw error
  })
})

afterAll(async () => {
  if (originalAuth === undefined) await rm(authPath, { force: true })
  else await writeFile(authPath, originalAuth, { mode: 0o600 })
})

describe("core OAuth and auth primitives", () => {
  test("OauthDPoP generates P-256 keys and verifiable ES256 dpop+jwt proofs", async () => {
    const deviceKey = await OauthDPoP.key()
    expect(deviceKey).toMatchObject({ kty: "EC", crv: "P-256" })

    const proof = await OauthDPoP.proof({
      key: deviceKey,
      url: "https://oauth2.googleapis.com/token?ignored=1#frag",
      jti: "jti-123",
      iat: 1700000000,
      nonce: "nonce-xyz",
    })
    const [headerPart, payloadPart, signaturePart] = proof.split(".")
    const header = JSON.parse(Buffer.from(headerPart!, "base64url").toString("utf8")) as Record<string, unknown>
    const payload = JSON.parse(Buffer.from(payloadPart!, "base64url").toString("utf8")) as Record<string, unknown>

    expect(header).toMatchObject({
      typ: "dpop+jwt",
      alg: "ES256",
      jwk: { kty: "EC", crv: "P-256", x: deviceKey.x, y: deviceKey.y },
    })
    expect(payload).toEqual({
      jti: "jti-123",
      htm: "POST",
      htu: "https://oauth2.googleapis.com/token",
      iat: 1700000000,
      nonce: "nonce-xyz",
    })

    const publicKey = await crypto.subtle.importKey(
      "jwk",
      { kty: "EC", crv: "P-256", x: deviceKey.x, y: deviceKey.y },
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    )
    const valid = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      publicKey,
      Buffer.from(signaturePart!, "base64url"),
      new TextEncoder().encode(`${headerPart}.${payloadPart}`),
    )
    expect(valid).toBe(true)
  })

  test("OauthRedirect parses pasted redirect URLs and provider errors", () => {
    const ok = OauthRedirect.parse("http://127.0.0.1:43210/callback?code=code-99&state=st-1", "st-1")
    expect("code" in ok && ok.code).toBe("code-99")

    const err = OauthRedirect.parse(
      "http://127.0.0.1:43210/callback?state=st-1&error=access_denied&error_description=User+denied",
      "st-1",
    )
    expect("error" in err && err.error).toBe("User denied")

    expect(() => OauthRedirect.parse("http://127.0.0.1:43210/callback?code=x&state=wrong", "st-1")).toThrow(
      "different sign-in",
    )
  })

  test("OauthCallbackPage renders OpenCorvus-branded HTML with escaped content", () => {
    const okHtml = OauthCallbackPage.success({ provider: "Google <Ultra>" })
    expect(okHtml).toContain("OpenCorvus")
    expect(okHtml).toContain("Google &lt;Ultra&gt;")
    expect(okHtml).toContain('data-status="success"')

    const errHtml = OauthCallbackPage.error("<script>alert(1)</script>", { provider: "Poe" })
    expect(errHtml).toContain("&lt;script&gt;alert(1)&lt;/script&gt;")
    expect(errHtml).toContain('data-status="error"')

    const cancelledHtml = OauthCallbackPage.cancelled({ provider: "xAI" })
    expect(cancelledHtml).toContain('data-status="cancelled"')

    const bootHtml = OauthCallbackPage.bootstrap({ tokenPath: "/token", provider: "DigitalOcean" })
    expect(bootHtml).toContain('"/token"')
    expect(bootHtml).toContain("DigitalOcean")
  })

  test("OauthLoopback supports both browser loopback callback and pasted redirect submit", async () => {
    const flowA = await OauthLoopback.codeFlow({ provider: "TestProvider" })
    try {
      const callbackUrl = `${flowA.redirect}?code=browser-code&state=${encodeURIComponent(flowA.state)}`
      const [browserRes, exchanged] = await Promise.all([
        fetch(callbackUrl),
        flowA.runExchange(async (received) => ({ receivedCode: received.code })),
      ])
      expect(browserRes.status).toBe(200)
      expect(await browserRes.text()).toContain("OpenCorvus is now connected to TestProvider")
      expect(exchanged).toEqual({ receivedCode: "browser-code" })
    } finally {
      await flowA.dispose()
    }

    const flowB = await OauthLoopback.codeFlow({ provider: "TestProvider" })
    try {
      const exchangePromise = flowB.runExchange(async (received) => ({ receivedCode: received.code }))
      flowB.submit(`${flowB.redirect}?code=pasted-code&state=${encodeURIComponent(flowB.state)}`)
      expect(await exchangePromise).toEqual({ receivedCode: "pasted-code" })
    } finally {
      await flowB.dispose()
    }
  })

  test("verifyRs256IdToken verifies RS256 ID tokens against a remote JWKS endpoint", async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 })
    const jwk = publicKey.export({ format: "jwk" })
    const server = createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ keys: [{ ...jwk, kid: "k1", alg: "RS256", use: "sig" }] }))
    })
    const { url } = await listen(server)
    try {
      const token = signRs256Jwt(
        privateKey,
        { alg: "RS256", kid: "k1", typ: "JWT" },
        {
          iss: "https://issuer.example",
          aud: "client-abc",
          sub: "user-42",
          email: "dev@example.test",
          nonce: "n-1",
          exp: Math.floor(Date.now() / 1000) + 3600,
        },
      )
      const verified = await verifyRs256IdToken({
        token,
        issuer: "https://issuer.example",
        audience: "client-abc",
        nonce: "n-1",
        jwksURL: `${url}/.well-known/jwks.json`,
      })
      expect(verified).toMatchObject({ sub: "user-42", email: "dev@example.test", iss: "https://issuer.example" })
    } finally {
      await close(server)
    }
  })

  test("fetchWellKnownManifest parses organization /.well-known/opencorvus manifest", async () => {
    expect(normalizeWellKnownOrigin("corp.example.com/")).toBe("https://corp.example.com")
    const server = createServer((req, res) => {
      if (req.url === "/.well-known/opencorvus") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(
          JSON.stringify({
            auth: { command: ["echo", "token-123"], env: "CORP_AI_TOKEN" },
            config: { model: "openai/gpt-5.4" },
          }),
        )
        return
      }
      res.writeHead(404).end()
    })
    const { url } = await listen(server)
    try {
      const result = await fetchWellKnownManifest(url)
      expect(result.url).toBe(`${url}/.well-known/opencorvus`)
      expect(result.manifest.auth).toEqual({ command: ["echo", "token-123"], env: "CORP_AI_TOKEN" })
    } finally {
      await close(server)
    }
  })
})

describe("Auth credential schemas and backward compatibility", () => {
  test("stores and reads external, extended oauth, and legacy oauth credentials losslessly", async () => {
    await Auth.set("test-external-provider", {
      type: "external",
      methodID: "aws-profile",
      metadata: { profile: "dev-sso", region: "us-west-2" },
    })
    await Auth.set("test-extended-oauth", {
      type: "oauth",
      methodID: "chatgpt-token-sharing",
      access: "acc-1",
      refresh: "ref-1",
      expires: Date.now() + 60_000,
      metadata: { clientId: "dyn-1", email: "user@example.test" },
    })

    const external = await Auth.get("test-external-provider")
    const oauth = await Auth.get("test-extended-oauth")
    expect(external).toEqual({
      type: "external",
      methodID: "aws-profile",
      metadata: { profile: "dev-sso", region: "us-west-2" },
    })
    expect(oauth).toMatchObject({
      type: "oauth",
      methodID: "chatgpt-token-sharing",
      access: "acc-1",
      metadata: { clientId: "dyn-1", email: "user@example.test" },
    })
    expect(isChatGptTokenSharingCredential(oauth)).toBe(true)

    const legacyParsed = Auth.Info.parse({
      type: "oauth",
      access: "legacy-access",
      refresh: "legacy-refresh",
      expires: 12345,
      accountId: "acct-legacy",
    })
    expect(legacyParsed).toEqual({
      type: "oauth",
      access: "legacy-access",
      refresh: "legacy-refresh",
      expires: 12345,
      accountId: "acct-legacy",
    })

    await Auth.remove("test-external-provider")
    await Auth.remove("test-extended-oauth")
  })
})

describe("built-in provider auth plugins", () => {
  test("ProviderAuth.methods exposes all built-in OpenCode/OpenCorvus providers and auth types", async () => {
    const all = await ProviderAuth.methods("global")
    const expectedProviders = [
      "openai",
      "google",
      "amazon-bedrock",
      "google-vertex",
      "google-vertex-anthropic",
      "azure",
      "github-copilot",
      "gitlab",
      "poe",
      "litellm",
      "kong",
      "portkey",
      "xai",
      "cloudflare-workers-ai",
      "cloudflare-ai-gateway",
      "digitalocean",
      "snowflake-cortex",
    ]
    for (const id of expectedProviders) {
      expect(all[id]?.length).toBeGreaterThan(0)
    }

    expect(all.openai!.map((m) => ({ id: m.id, type: m.type, preferred: m.preferred }))).toEqual([
      { id: "chatgpt-browser", type: "oauth", preferred: undefined },
      { id: "chatgpt-headless", type: "oauth", preferred: undefined },
      { id: "chatgpt-token-sharing", type: "oauth", preferred: true },
      { id: "api-key", type: "api", preferred: undefined },
    ])
    expect(all.google!.map((m) => ({ id: m.id, type: m.type, preferred: m.preferred }))).toEqual([
      { id: "gemini-api-key", type: "api", preferred: undefined },
    ])
    expect(all["google-ai-plan"]!.map((m) => ({ id: m.id, type: m.type, preferred: m.preferred }))).toEqual([
      { id: "google-ai-plan", type: "oauth", preferred: true },
    ])
    expect(all["amazon-bedrock"]!.map((m) => m.type)).toEqual(["external", "api"])
    expect(all["google-vertex"]!.map((m) => m.type)).toEqual(["external", "api"])
    expect(all["google-vertex-anthropic"]!.map((m) => m.type)).toEqual(["external"])
    expect(all.poe!.map((m) => m.type)).toEqual(["oauth", "api"])
    expect(all.litellm!.map((m) => m.type)).toEqual(["oauth", "api"])
  })

  test("Amazon Bedrock discovers AWS profiles and persists external auth via ProviderAuth.execute", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "oc-aws-"))
    try {
      const configPath = path.join(dir, "config")
      const credsPath = path.join(dir, "credentials")
      await writeFile(configPath, "[default]\nregion = us-east-1\n[profile dev-sso]\nsso_start_url = https://sso.example\n")
      await writeFile(credsPath, "[prod-readonly]\naws_access_key_id = fake\n")

      expect(discoverAwsProfiles({ AWS_CONFIG_FILE: configPath, AWS_SHARED_CREDENTIALS_FILE: credsPath })).toEqual([
        "default",
        "dev-sso",
        "prod-readonly",
      ])

      const hooks = await AmazonBedrockAuthPlugin(makePluginInput())
      using _override = ProviderAuth.TestHooks.installGlobalAuthHooksForTest([hooks] as never)
      await ProviderAuth.execute({
        providerID: "amazon-bedrock",
        method: 0,
        inputs: { profile: "dev-sso", region: "ap-northeast-1" },
        scope: "global",
      })
      const saved = await Auth.get("amazon-bedrock")
      expect(saved).toEqual({
        type: "external",
        methodID: "aws-profile",
        metadata: { profile: "dev-sso", region: "ap-northeast-1" },
      })
      const loaded = await hooks.auth!.loader!(async () => saved as never, {} as never)
      expect(loaded).toMatchObject({ region: "ap-northeast-1", profile: "dev-sso" })
      expect(typeof loaded.credentialProvider).toBe("function")
      await Auth.remove("amazon-bedrock")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("Google Vertex discovers gcloud config and persists external auth", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "oc-gcloud-"))
    try {
      await mkdir(path.join(dir, "configurations"), { recursive: true })
      await writeFile(path.join(dir, "active_config"), "work\n")
      await writeFile(path.join(dir, "configurations", "config_work"), "[core]\nproject = gcp-work-1\n[compute]\nregion = europe-west4\n")
      await writeFile(
        path.join(dir, "application_default_credentials.json"),
        JSON.stringify({ quota_project_id: "gcp-adc-2" }),
      )

      const discovered = discoverGoogleCloudConfig({ CLOUDSDK_CONFIG: dir })
      expect(discovered.projects).toEqual(["gcp-work-1", "gcp-adc-2"])
      expect(discovered.locations).toContain("global")
      expect(discovered.locations).toContain("europe-west4")

      const hooks = await GoogleVertexAuthPlugin(makePluginInput())
      using _override = ProviderAuth.TestHooks.installGlobalAuthHooksForTest([hooks] as never)
      await ProviderAuth.execute({
        providerID: "google-vertex",
        method: 0,
        inputs: { project: "gcp-work-1", location: "global" },
        scope: "global",
      })
      const saved = await Auth.get("google-vertex")
      expect(saved).toEqual({
        type: "external",
        methodID: "google-adc",
        metadata: { project: "gcp-work-1", location: "global" },
      })
      await Auth.remove("google-vertex")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("Azure Entra ID external auth injects cached Bearer tokens scoped by Azure host", async () => {
    expect(scopeForAzureUrl("https://myres.openai.azure.com/openai/deployments/gpt")).toBe(
      "https://cognitiveservices.azure.com/.default",
    )
    expect(scopeForAzureUrl("https://myres.services.ai.azure.com/api/projects/p1")).toBe(
      "https://ai.azure.com/.default",
    )

    const acquiredScopes: string[] = []
    const seenAuthHeaders: string[] = []
    const targetServer = createServer((req, res) => {
      seenAuthHeaders.push(String(req.headers.authorization ?? ""))
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ ok: true }))
    })
    const { url } = await listen(targetServer)
    try {
      const hooks = await AzureAuthPlugin(makePluginInput(), {
        azAvailable: true,
        acquireToken: async (scope) => {
          acquiredScopes.push(scope)
          return { access: `entra-${acquiredScopes.length}`, expires: Date.now() + 60 * 60_000 }
        },
      })
      const loaded = await hooks.auth!.loader!(
        async () => ({ type: "external", methodID: "azure-cli", metadata: { resourceName: "demo-res" } }) as never,
        {} as never,
      )
      expect(loaded.resourceName).toBe("demo-res")
      const customFetch = loaded.fetch as typeof fetch
      await customFetch(`${url}/openai/v1/responses`, { headers: { "api-key": "dummy" } })
      await customFetch(`${url}/openai/v1/responses`, { headers: { "api-key": "dummy" } })

      expect(acquiredScopes).toEqual(["https://cognitiveservices.azure.com/.default"])
      expect(seenAuthHeaders).toEqual(["Bearer entra-1", "Bearer entra-1"])
    } finally {
      await close(targetServer)
    }
  })

  test("Google AI Ultra DPoP OAuth handles nonce challenge, immediate refresh validation, Bearer rewrite, and revoke", async () => {
    let tokenCalls = 0
    const revokedTokens: string[] = []
    const apiAuthHeaders: string[] = []
    const server = createServer(async (req, res) => {
      let body = ""
      for await (const chunk of req) body += chunk.toString()
      if (req.url === "/token") {
        tokenCalls++
        const params = new URLSearchParams(body)
        const dpop = req.headers.dpop
        if (typeof dpop !== "string" || dpop.split(".").length !== 3) {
          res.writeHead(400, { "Content-Type": "application/json" })
          res.end(JSON.stringify({ error: "invalid_dpop_proof" }))
          return
        }
        const payload = JSON.parse(Buffer.from(dpop.split(".")[1]!, "base64url").toString("utf8")) as {
          nonce?: string
        }
        if (tokenCalls === 1 && !payload.nonce) {
          res.writeHead(400, { "Content-Type": "application/json", "dpop-nonce": "nonce-step-1" })
          res.end(JSON.stringify({ error: "use_dpop_nonce" }))
          return
        }
        const fakeIdPayload = Buffer.from(
          JSON.stringify({
            iss: "https://accounts.google.com",
            aud: "test-google-client",
            exp: Math.floor(Date.now() / 1000) + 3600,
            sub: "google-sub-1",
            email: "ultra@example.test",
            nonce: currentExpectedNonce,
          }),
        ).toString("base64url")
        const grant = params.get("grant_type")
        res.writeHead(200, { "Content-Type": "application/json", "dpop-nonce": "nonce-step-2" })
        res.end(
          JSON.stringify({
            access_token: grant === "refresh_token" ? "google-access-verified" : "google-access-initial",
            refresh_token: "google-refresh-1",
            expires_in: 3600,
            ...(grant === "authorization_code" ? { id_token: `eyJhbGciOiJSUzI1NiJ9.${fakeIdPayload}.sig` } : {}),
            scope: "openid email https://www.googleapis.com/auth/generative-language.peruserquota",
          }),
        )
        return
      }
      if (req.url === "/revoke") {
        const params = new URLSearchParams(body)
        revokedTokens.push(params.get("token") ?? "")
        res.writeHead(200).end()
        return
      }
      if (req.url === "/v1beta/interactions:createPerUserQuota") {
        apiAuthHeaders.push(String(req.headers.authorization ?? ""))
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ models: [] }))
        return
      }
      res.writeHead(404).end()
    })

    let currentExpectedNonce = ""
    const { url } = await listen(server)
    try {
      const hooks = await GoogleAIPlanAuthPlugin(makePluginInput(), {
        authorizeUrl: `${url}/authorize`,
        tokenUrl: `${url}/token`,
        revokeUrl: `${url}/revoke`,
        clientId: "test-google-client",
        clientSecret: "test-google-secret",
      })
      const oauthMethod = hooks.auth!.methods[0]!
      if (oauthMethod.type !== "oauth") throw new Error("Expected oauth method")
      const started = await oauthMethod.authorize()
      expect(started.notice).toContain("Google")
      const authUrl = new URL(started.url)
      currentExpectedNonce = authUrl.searchParams.get("nonce") ?? ""
      const state = authUrl.searchParams.get("state") ?? ""
      const redirectUri = authUrl.searchParams.get("redirect_uri") ?? ""

      if (started.method !== "auto" || !started.submit) throw new Error("Expected automatic redirect submission")
      const resultPromise = started.callback()
      await started.submit(`${redirectUri}?code=google-code-1&state=${encodeURIComponent(state)}`)
      const result = await resultPromise
      expect(result).toMatchObject({
        type: "success",
        methodID: "google-ai-plan",
        access: "google-access-verified",
        refresh: "google-refresh-1",
      })
      expect(tokenCalls).toBe(3)

      if (result.type !== "success" || !("access" in result)) throw new Error("Expected Google OAuth credentials")
      const loaded = await hooks.auth!.loader!(
        async () =>
          ({
            type: "oauth",
            methodID: "google-ai-plan",
            access: result.access,
            refresh: result.refresh,
            expires: result.expires,
            metadata: result.metadata,
          }) as never,
        {} as never,
      )
      const customFetch = loaded.fetch as typeof fetch
      await customFetch(`${url}/v1beta/interactions`, { headers: { "x-goog-api-key": "dummy" } })
      expect(apiAuthHeaders).toEqual(["Bearer google-access-verified"])

      await hooks.auth!.revoke?.({
        type: "oauth",
        access: "google-access-verified",
        refresh: "google-refresh-1",
        expires: Date.now() + 60_000,
      })
      expect(revokedTokens).toEqual(["google-refresh-1"])
    } finally {
      await close(server)
    }
  })

  test("Poe built-in PKCE OAuth completes via pasted redirect URL and exposes API key in loader", async () => {
    const server = createServer(async (req, res) => {
      let body = ""
      for await (const chunk of req) body += chunk.toString()
      const params = new URLSearchParams(body)
      expect(params.get("grant_type")).toBe("authorization_code")
      expect(params.get("code")).toBe("poe-code-1")
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ api_key: "poe-live-key", api_key_expires_in: 3600 }))
    })
    const { url } = await listen(server)
    try {
      const hooks = await PoeAuthPlugin(makePluginInput(), { issuer: url, tokenUrl: `${url}/token` })
      const method = hooks.auth!.methods[0]!
      if (method.type !== "oauth") throw new Error("Expected oauth method")
      const started = await method.authorize()
      const authUrl = new URL(started.url)
      const state = authUrl.searchParams.get("state")!
      const redirectUri = authUrl.searchParams.get("redirect_uri")!

      if (started.method !== "auto" || !started.submit) throw new Error("Expected automatic redirect submission")
      const pending = started.callback()
      await started.submit(`${redirectUri}?code=poe-code-1&state=${encodeURIComponent(state)}&iss=${encodeURIComponent(url)}`)
      const result = await pending
      expect(result).toMatchObject({ type: "success", methodID: "browser", access: "poe-live-key" })

      const loaded = await hooks.auth!.loader!(
        async () => ({ type: "oauth", access: "poe-live-key", refresh: "", expires: Date.now() + 60_000 }) as never,
        {} as never,
      )
      expect(loaded).toEqual({ apiKey: "poe-live-key" })
    } finally {
      await close(server)
    }
  })

  test("LiteLLM discovers /.well-known/litellm-cli-auth, registers dynamically, exchanges PKCE, and revokes", async () => {
    expect(normalizeLiteLLMRoot("http://localhost:4000/v1/")).toBe("http://localhost:4000")
    const revoked: string[] = []
    let baseUrl = ""
    const server = createServer(async (req, res) => {
      let body = ""
      for await (const chunk of req) body += chunk.toString()
      if (req.url === "/.well-known/litellm-cli-auth") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(
          JSON.stringify({
            contract_version: 1,
            issuer: baseUrl,
            authorization_endpoint: `${baseUrl}/oauth/authorize`,
            token_endpoint: `${baseUrl}/oauth/token`,
            registration_endpoint: `${baseUrl}/oauth/register`,
            revocation_endpoint: `${baseUrl}/oauth/revoke`,
            resource: `${baseUrl}/v1`,
            code_challenge_methods_supported: ["S256"],
          }),
        )
        return
      }
      if (req.url === "/oauth/register") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ client_id: "litellm-dyn-client" }))
        return
      }
      if (req.url === "/api/accounts/oauth/token" || req.url === "/oauth/token") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(
          JSON.stringify({
            access_token: "litellm-access-1",
            refresh_token: "litellm-refresh-1",
            expires_in: 3600,
            user_id: "u1",
            team_id: "t1",
          }),
        )
        return
      }
      if (req.url === "/oauth/revoke") {
        revoked.push(new URLSearchParams(body).get("token") ?? "")
        res.writeHead(200).end()
        return
      }
      res.writeHead(404).end()
    })
    const startedServer = await listen(server)
    baseUrl = startedServer.url
    try {
      const hooks = await LiteLLMAuthPlugin(makePluginInput())
      expect(hooks.provider?.register?.()).toMatchObject({ id: "litellm", name: "LiteLLM" })
      const oauthMethod = hooks.auth!.methods[0]!
      if (oauthMethod.type !== "oauth") throw new Error("Expected oauth method")
      const started = await oauthMethod.authorize({ baseURL: baseUrl })
      const authUrl = new URL(started.url)
      const state = authUrl.searchParams.get("state")!
      const redirectUri = authUrl.searchParams.get("redirect_uri")!

      if (started.method !== "auto" || !started.submit) throw new Error("Expected automatic redirect submission")
      const pending = started.callback()
      await started.submit(`${redirectUri}?code=litellm-code-1&state=${encodeURIComponent(state)}`)
      const result = await pending
      expect(result).toMatchObject({
        type: "success",
        methodID: "browser",
        access: "litellm-access-1",
        refresh: "litellm-refresh-1",
      })

      await hooks.auth!.revoke?.({
        type: "oauth",
        access: "litellm-access-1",
        refresh: "litellm-refresh-1",
        expires: Date.now() + 60_000,
        metadata: result.type === "success" ? result.metadata : undefined,
      } as never)
      expect(revoked).toEqual(["litellm-refresh-1"])
    } finally {
      await close(server)
    }
  })

  test("Kong and Portkey plugins register catalog entries and translate gateway auth headers", async () => {
    expect(normalizeKongRouteUrl("https://gw.example/ai/chat/completions/")).toBe("https://gw.example/ai")
    expect(normalizePortkeyBaseUrl("https://portkey.local")).toBe("https://portkey.local/v1")

    const received: Array<{ path: string; apikey?: string; portkey?: string; auth?: string }> = []
    const server = createServer((req, res) => {
      received.push({
        path: req.url ?? "",
        apikey: req.headers.apikey ? String(req.headers.apikey) : undefined,
        portkey: req.headers["x-portkey-api-key"] ? String(req.headers["x-portkey-api-key"]) : undefined,
        auth: req.headers.authorization ? String(req.headers.authorization) : undefined,
      })
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ ok: true }))
    })
    const { url } = await listen(server)
    try {
      const kong = await KongAuthPlugin(makePluginInput())
      expect(kong.provider?.register?.()).toMatchObject({ id: "kong", name: "Kong AI Gateway" })
      const kongLoaded = await kong.auth!.loader!(
        async () => ({ type: "api", key: "kong-secret", metadata: { baseURL: url } }) as never,
        {} as never,
      )
      await (kongLoaded.fetch as typeof fetch)(`${url}/kong`, {
        headers: { Authorization: "Bearer kong-secret" },
      })

      const portkey = await PortkeyAuthPlugin(makePluginInput())
      expect(portkey.provider?.register?.()).toMatchObject({ id: "portkey", name: "Portkey" })
      const portkeyLoaded = await portkey.auth!.loader!(
        async () => ({ type: "api", key: "portkey-secret", metadata: { baseURL: url } }) as never,
        {} as never,
      )
      await (portkeyLoaded.fetch as typeof fetch)(`${url}/portkey`, {
        headers: { Authorization: "Bearer portkey-secret" },
      })

      expect(received).toEqual([
        { path: "/kong", apikey: "kong-secret", portkey: undefined, auth: undefined },
        { path: "/portkey", apikey: undefined, portkey: "portkey-secret", auth: "Bearer portkey-secret" },
      ])
    } finally {
      await close(server)
    }
  })

  test("CodexAuthPlugin supports ChatGPT token-sharing dynamic registration, RS256 JWKS verification, and revoke", async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 })
    const jwk = publicKey.export({ format: "jwk" })
    const revokedTokens: string[] = []
    let expectedNonce = ""
    let issuerUrl = ""

    const server = createServer(async (req, res) => {
      let body = ""
      for await (const chunk of req) body += chunk.toString()
      if (req.url === "/.well-known/jwks.json") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ keys: [{ ...jwk, kid: "openai-k1", alg: "RS256", use: "sig" }] }))
        return
      }
      if (req.url === "/api/accounts/oauth/token" || req.url === "/oauth/token") {
        const params = new URLSearchParams(body)
        if (params.get("grant_type") === "urn:ietf:params:oauth:grant-type:token-exchange") {
          res.writeHead(200, { "Content-Type": "application/json" })
          res.end(
            JSON.stringify({
              access_token: "chatgpt-direct-access",
              refresh_token: "chatgpt-refresh-1",
              expires_in: 3600,
              token_type: "Bearer",
            }),
          )
          return
        }
        const idToken = signRs256Jwt(
          privateKey,
          { alg: "RS256", kid: "openai-k1", typ: "JWT" },
          {
            iss: issuerUrl,
            aud: "dyn-client-1",
            sub: "user-openai-1",
            email: "chatgpt@example.test",
            nonce: expectedNonce,
            exp: Math.floor(Date.now() / 1000) + 3600,
            chatgpt_account_id: "acct-cgpt-1",
          },
        )
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(
          JSON.stringify({
            access_token: "chatgpt-direct-access",
            refresh_token: "chatgpt-refresh-1",
            id_token: idToken,
            expires_in: 3600,
            scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
          }),
        )
        return
      }
      if (req.url === "/api/accounts/oauth/revoke") {
        revokedTokens.push(new URLSearchParams(body).get("token") ?? "")
        res.writeHead(200).end()
        return
      }
      res.writeHead(404).end()
    })
    const startedServer = await listen(server)
    issuerUrl = startedServer.url
    try {
      const hooks = await CodexAuthPlugin(makePluginInput(), {
        issuer: issuerUrl,
        jwksUrl: `${issuerUrl}/.well-known/jwks.json`,
      })
      const tokenSharingMethod = hooks.auth!.methods[2]!
      expect(tokenSharingMethod.id).toBe("chatgpt-token-sharing")
      if (tokenSharingMethod.type !== "oauth") throw new Error("Expected oauth method")
      const started = await tokenSharingMethod.authorize()
      const authUrl = new URL(started.url)
      expectedNonce = authUrl.searchParams.get("nonce") ?? ""
      const state = authUrl.searchParams.get("state")!
      const redirectUri = authUrl.searchParams.get("redirect_uri")!

      if (started.method !== "auto" || !started.submit) throw new Error("Expected automatic redirect submission")
      const pending = started.callback()
      await started.submit(`${redirectUri}?code=cgpt-code-1&state=${encodeURIComponent(state)}&client_id=dyn-client-1`)
      const result = await pending
      expect(result).toMatchObject({
        type: "success",
        methodID: "chatgpt-token-sharing",
        access: "chatgpt-direct-access",
        refresh: "chatgpt-refresh-1",
        metadata: { clientID: "dyn-client-1", email: "chatgpt@example.test" },
      })

      await hooks.auth!.revoke?.({
        type: "oauth",
        methodID: "chatgpt-token-sharing",
        access: "chatgpt-direct-access",
        refresh: "chatgpt-refresh-1",
        expires: Date.now() + 60_000,
        metadata: result.type === "success" ? result.metadata : undefined,
      } as never)
      expect(revokedTokens).toEqual(["chatgpt-refresh-1"])
    } finally {
      await close(server)
    }
  })

  test("DELETE /auth/:providerID invokes plugin revoke hook before deleting saved credentials", async () => {
    const revoked: string[] = []
    using _override = ProviderAuth.TestHooks.installGlobalAuthHooksForTest([
      {
        auth: {
          provider: "revoke-demo",
          methods: [{ id: "api", type: "api", label: "API" }],
          async revoke(auth) {
            if (auth.type === "oauth") revoked.push(auth.refresh)
          },
        },
      },
    ] as never)
    await Auth.set("revoke-demo", {
      type: "oauth",
      access: "acc-revoke",
      refresh: "ref-revoke",
      expires: Date.now() + 60_000,
    })

    const response = await Server.App().request("/auth/revoke-demo", { method: "DELETE" })
    expect(response.status).toBe(200)
    expect(revoked).toEqual(["ref-revoke"])
    expect(await Auth.get("revoke-demo")).toBeUndefined()
  })
})
