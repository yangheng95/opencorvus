import { ProviderCredentialExchange } from "@/provider/credential-exchange"
// Built-in LiteLLM proxy PKCE OAuth (/.well-known/litellm-cli-auth) & API key plugin.
// Synchronized from anomalyco/opencode packages/core/src/plugin/provider/litellm.ts.
import type { Hooks, PluginInput } from "@opencorvus-ai/plugin"
import type { Auth as SdkAuth } from "@opencorvus-ai/sdk"
import z from "zod"
import { Installation } from "@/installation"
import { OAUTH_DUMMY_KEY } from "@/auth"
import { OauthLoopback } from "@/auth/oauth-loopback"
import { OAUTH_HTTP_REQUEST_TIMEOUT_MS } from "./oauth-lifecycle"

const PROVIDER_ID = "litellm"
const METHOD_ID = "browser"

const ContractSchema = z.object({
  contract_version: z.literal(1),
  issuer: z.string(),
  authorization_endpoint: z.string(),
  token_endpoint: z.string(),
  registration_endpoint: z.string(),
  revocation_endpoint: z.string(),
  resource: z.string(),
  code_challenge_methods_supported: z.array(z.string()),
})

const TokensSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
  refresh_token: z.string().min(1),
  user_id: z.string().nullable().optional(),
  team_id: z.string().nullable().optional(),
})

const SignInMetadataSchema = z.object({
  baseURL: z.string(),
  clientID: z.string(),
  tokenEndpoint: z.string(),
  revocationEndpoint: z.string(),
  resource: z.string(),
  userID: z.string().optional(),
  teamID: z.string().optional(),
})

type SignInMetadata = z.infer<typeof SignInMetadataSchema>

export function normalizeLiteLLMRoot(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim().replace(/\/+$/, "")
  if (!trimmed) return undefined
  try {
    const url = new URL(trimmed)
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined
    const stripped = trimmed.endsWith("/v1") ? trimmed.slice(0, -3) : trimmed
    return stripped.replace(/\/+$/, "")
  } catch {
    return undefined
  }
}

function userAgent() {
  return `opencorvus/${Installation.VERSION}`
}

async function discoverLiteLLMContract(root: string, signal?: AbortSignal) {
  const response = await fetch(`${root}/.well-known/litellm-cli-auth`, {
    headers: { Accept: "application/json", "User-Agent": userAgent() },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
  })
  if (!response.ok) {
    throw new Error(
      "This LiteLLM proxy doesn't offer browser sign-in, which needs LiteLLM v1.99.0 or later. Connect with a LiteLLM API key instead.",
    )
  }
  const contract = ContractSchema.parse(await response.json())
  if (!contract.code_challenge_methods_supported.includes("S256")) {
    throw new Error("This LiteLLM proxy doesn't support PKCE S256 sign-in")
  }
  if (normalizeLiteLLMRoot(contract.issuer) !== root) {
    throw new Error(`This LiteLLM proxy signs in at ${contract.issuer}. Set that as its URL, then sign in again.`)
  }
  const origin = new URL(root).origin
  const endpoints = [
    contract.authorization_endpoint,
    contract.token_endpoint,
    contract.registration_endpoint,
    contract.revocation_endpoint,
    contract.resource,
  ]
  const foreign = endpoints.filter((endpoint) => {
    try {
      return new URL(endpoint).origin !== origin
    } catch {
      return true
    }
  })
  if (foreign.length > 0) {
    throw new Error(`LiteLLM's sign-in names endpoints outside ${origin}: ${foreign.join(", ")}`)
  }
  return contract
}

async function postManualRedirect(
  url: string,
  body: { json: unknown } | { form: Record<string, string> },
  signal?: AbortSignal,
) {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": userAgent(),
    "Content-Type": "json" in body ? "application/json" : "application/x-www-form-urlencoded",
  }
  const response = await fetch(url, {
    method: "POST",
    redirect: "manual",
    headers,
    body: "json" in body ? JSON.stringify(body.json) : new URLSearchParams(body.form).toString(),
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(OAUTH_HTTP_REQUEST_TIMEOUT_MS)])
      : AbortSignal.timeout(OAUTH_HTTP_REQUEST_TIMEOUT_MS),
  })
  if (response.status < 200 || response.status >= 300) {
    return ProviderCredentialExchange.rejectRefresh(response)
  }
  return response.json()
}

function requestMatchesLiteLLMRoot(requestInput: RequestInfo | URL, root: string): boolean {
  const rawUrl =
    typeof requestInput === "string"
      ? requestInput
      : requestInput instanceof URL
        ? requestInput.href
        : requestInput.url
  try {
    const requestUrl = new URL(rawUrl)
    const rootUrl = new URL(root)
    if (requestUrl.origin !== rootUrl.origin) return false
    const rootPath = rootUrl.pathname.replace(/\/+$/, "") || "/"
    if (rootPath === "/") return true
    return requestUrl.pathname === rootPath || requestUrl.pathname.startsWith(`${rootPath}/`)
  } catch {
    return false
  }
}

export async function LiteLLMAuthPlugin(input: PluginInput): Promise<Hooks> {
  const presetRoot = normalizeLiteLLMRoot(process.env.LITELLM_BASE_URL ?? process.env.LITELLM_PROXY_URL)
  const baseUrlPrompts = presetRoot
    ? []
    : [
        {
          type: "text" as const,
          key: "baseURL",
          message: "LiteLLM proxy URL",
          placeholder: "e.g. http://localhost:4000",
          validate: (value: string) =>
            normalizeLiteLLMRoot(value) ? undefined : "Enter a valid HTTP(S) LiteLLM proxy URL",
        },
      ]

  return {
    provider: {
      id: PROVIDER_ID,
      register: () => ({
        id: PROVIDER_ID,
        name: "LiteLLM",
        source: "custom",
        env: ["LITELLM_API_KEY", "LITELLM_PROXY_API_KEY"],
        options: presetRoot ? { baseURL: `${presetRoot}/v1` } : {},
      }),
    },
    auth: {
      provider: PROVIDER_ID,
      async revoke(auth: SdkAuth) {
        if (auth.type !== "oauth") return
        const meta = SignInMetadataSchema.safeParse((auth as SdkAuth & { metadata?: unknown }).metadata)
        if (!meta.success) return
        await postManualRedirect(meta.data.revocationEndpoint, {
          form: { token: auth.refresh, token_type_hint: "refresh_token", client_id: meta.data.clientID },
        })
      },
      async loader(getAuth) {
        const auth = await getAuth()
        if (!auth) return {}
        if (auth.type === "api") {
          const root = normalizeLiteLLMRoot(auth.metadata?.baseURL) ?? presetRoot
          return {
            apiKey: auth.key,
            ...(root ? { baseURL: `${root}/v1` } : {}),
          }
        }
        if (auth.type !== "oauth") return {}
        type OAuthCred = Extract<SdkAuth, { type: "oauth" }> & { methodID?: string; metadata?: Record<string, unknown> }
        const initialMeta = SignInMetadataSchema.safeParse((auth as OAuthCred).metadata)
        const baseRoot = normalizeLiteLLMRoot(initialMeta.success ? initialMeta.data.baseURL : undefined) ?? presetRoot
        const boundResource = initialMeta.success ? initialMeta.data.resource : undefined

        const assertSameOAuthBinding = (cred: OAuthCred) => {
          const parsed = SignInMetadataSchema.safeParse(cred.metadata)
          if (!parsed.success) return undefined
          const currentRoot = normalizeLiteLLMRoot(parsed.data.baseURL)
          if (baseRoot && currentRoot !== baseRoot) {
            throw new Error("LiteLLM OAuth endpoint changed during a request")
          }
          if (boundResource && parsed.data.resource !== boundResource) {
            throw new Error("LiteLLM OAuth endpoint changed during a request")
          }
          return currentRoot
        }

        return {
          apiKey: OAUTH_DUMMY_KEY,
          ...(baseRoot ? { baseURL: `${baseRoot}/v1` } : {}),
          async fetch(requestInput: RequestInfo | URL, init?: RequestInit) {
            const loaded = (await getAuth()) as OAuthCred | undefined
            if (!loaded || loaded.type !== "oauth")
              throw new Error("LiteLLM OAuth credential was removed during a request")
            let current: OAuthCred = loaded
            let authorizedRoot = assertSameOAuthBinding(current) ?? baseRoot
            if (ProviderCredentialExchange.needsRefresh(current)) {
              const meta = SignInMetadataSchema.safeParse(current.metadata)
              if (!meta.success) throw new Error("LiteLLM sign-in metadata is missing; sign in again.")
              current = await input.credentials.refresh({
                providerID: PROVIDER_ID,
                current,
                exchange: async () => {
                  const tokens = TokensSchema.parse(
                    await postManualRedirect(meta.data.tokenEndpoint, {
                      form: {
                        grant_type: "refresh_token",
                        refresh_token: current.refresh,
                        client_id: meta.data.clientID,
                        resource: meta.data.resource,
                      },
                    }),
                  )
                  return {
                    type: "oauth" as const,
                    methodID: METHOD_ID,
                    access: tokens.access_token,
                    refresh: tokens.refresh_token,
                    expires: Date.now() + tokens.expires_in * 1000,
                    metadata: {
                      ...meta.data,
                      ...(tokens.user_id ? { userID: tokens.user_id } : {}),
                      ...(tokens.team_id ? { teamID: tokens.team_id } : {}),
                    } satisfies SignInMetadata,
                  } as unknown as Extract<SdkAuth, { type: "oauth" }>
                },
              })
              authorizedRoot = assertSameOAuthBinding(current) ?? authorizedRoot
            }
            if (authorizedRoot && !requestMatchesLiteLLMRoot(requestInput, authorizedRoot)) {
              throw new Error("LiteLLM request endpoint does not match the authorized account")
            }
            const headers = new Headers(requestInput instanceof Request ? requestInput.headers : undefined)
            if (init?.headers) {
              new Headers(init.headers).forEach((value, key) => headers.set(key, value))
            }
            headers.set("authorization", `Bearer ${current.access}`)
            headers.set("User-Agent", userAgent())
            return fetch(requestInput, { ...init, headers })
          },
        }
      },
      methods: [
        {
          id: METHOD_ID,
          type: "oauth",
          label: "Sign in with LiteLLM",
          preferred: true,
          prompts: baseUrlPrompts,
          async authorize(inputs = {}) {
            const root = normalizeLiteLLMRoot(inputs.baseURL) ?? presetRoot
            if (!root) throw new Error("Enter your LiteLLM proxy URL")
            const contract = await discoverLiteLLMContract(root)
            const flow = await OauthLoopback.codeFlow({
              provider: "LiteLLM",
              path: "/callback",
            })
            let clientID: string
            try {
              const registered = (await postManualRedirect(
                contract.registration_endpoint,
                {
                  json: {
                    client_name: "opencorvus",
                    redirect_uris: [flow.redirect],
                    grant_types: ["authorization_code", "refresh_token"],
                    response_types: ["code"],
                    token_endpoint_auth_method: "none",
                  },
                },
                flow.signal,
              )) as { client_id?: unknown }
              if (typeof registered.client_id !== "string" || !registered.client_id.trim()) {
                throw new Error("LiteLLM client registration did not return a client_id")
              }
              clientID = registered.client_id
            } catch (error) {
              await flow.dispose()
              throw error
            }
            const url = `${contract.authorization_endpoint}?${new URLSearchParams({
              response_type: "code",
              client_id: clientID,
              redirect_uri: flow.redirect,
              state: flow.state,
              code_challenge: flow.challenge,
              code_challenge_method: "S256",
              resource: contract.resource,
            }).toString()}`
            return {
              method: "auto" as const,
              url,
              instructions:
                "Sign in to LiteLLM in your browser and approve OpenCorvus. This window will close automatically.",
              submit: (pasted) => flow.submit(pasted),
              dispose: () => flow.dispose(),
              async callback() {
                try {
                  const credential = await flow.runExchange(async (received) => {
                    const tokens = TokensSchema.parse(
                      await postManualRedirect(
                        contract.token_endpoint,
                        {
                          form: {
                            grant_type: "authorization_code",
                            code: received.code,
                            redirect_uri: flow.redirect,
                            client_id: clientID,
                            code_verifier: flow.verifier,
                            resource: contract.resource,
                          },
                        },
                        flow.signal,
                      ),
                    )
                    const metadata: SignInMetadata = {
                      baseURL: root,
                      clientID,
                      tokenEndpoint: contract.token_endpoint,
                      revocationEndpoint: contract.revocation_endpoint,
                      resource: contract.resource,
                      ...(tokens.user_id ? { userID: tokens.user_id } : {}),
                      ...(tokens.team_id ? { teamID: tokens.team_id } : {}),
                    }
                    return {
                      type: "success" as const,
                      methodID: METHOD_ID,
                      access: tokens.access_token,
                      refresh: tokens.refresh_token,
                      expires: Date.now() + tokens.expires_in * 1000,
                      metadata,
                    }
                  })
                  return credential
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
          label: "LiteLLM API key",
          prompts: baseUrlPrompts,
        },
      ],
    },
  }
}
