// Upstream source: anomalyco/opencode packages/opencode/src/plugin/github-copilot/copilot.ts @ 8e2d422ffe56f3b2eb52e3f7195a2f9722a9fc46.
// OpenCorvus adaptation: package/client names and explicit fail-fast behavior replace upstream discovery/request fallbacks.
import type { Hooks, PluginInput } from "@opencorvus-ai/plugin"
import type { PhysicalProviderHooks } from "@/plugin/physical-provider-hooks"
import { gunzipSync } from "node:zlib"
import { OAUTH_DUMMY_KEY } from "../../auth"
import { Installation } from "../../installation"
import { providerRequestContext, providerRequestOrigin } from "@/util/provider-response-observation"
import { ManagedOAuthDeviceAuthorization, OAUTH_AUTHORIZATION_TIMEOUT_MS } from "../oauth-lifecycle"
import { CopilotModels } from "./models"

const CLIENT_ID = "Ov23li8tweQw6odWQebz"
const API_VERSION = "2026-08-01"
const USER_API_VERSION = "2025-04-01"
// Add a small safety buffer when polling to avoid hitting the server
// slightly too early due to clock skew / timer drift.
const OAUTH_POLLING_SAFETY_MARGIN_MS = 3000 // 3 seconds
function decodeCopilotRequestBody(raw: RequestInit["body"], headers: Headers): unknown {
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw)
    } catch {
      return raw
    }
  }
  const bytes =
    raw instanceof Uint8Array
      ? raw
      : ArrayBuffer.isView(raw)
        ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
        : raw instanceof ArrayBuffer
          ? new Uint8Array(raw)
          : undefined
  if (!bytes) return raw
  const encoding = headers.get("content-encoding")?.trim().toLowerCase()
  try {
    const decoded =
      encoding === "gzip"
        ? gunzipSync(bytes)
        : encoding === "zstd" && typeof Bun.zstdDecompressSync === "function"
          ? Bun.zstdDecompressSync(bytes)
          : bytes
    return JSON.parse(new TextDecoder().decode(decoded))
  } catch {
    return raw
  }
}

export function isCopilotVisionRequest(url: string, body: unknown): boolean {
  function record(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
  }
  function some(value: unknown, match: (item: Record<string, unknown>) => boolean) {
    return Array.isArray(value) && value.some((item: unknown) => record(item) && match(item))
  }
  if (!record(body)) return false
  if (url.includes("completions")) {
    return some(body.messages, (message) => some(message.content, (part) => part.type === "image_url"))
  }
  if ("input" in body) {
    return some(
      body.input,
      (item) =>
        item.type === "input_image" ||
        some(item.content, (part) => part.type === "input_image") ||
        some(item.output, (part) => part.type === "input_image"),
    )
  }
  return some(body.messages, (message) =>
    some(
      message.content,
      (part) =>
        part.type === "image" ||
        (part.type === "tool_result" && some(part.content, (nested) => nested.type === "image")),
    ),
  )
}

function normalizeDomain(url: string) {
  return url.replace(/^https?:\/\//, "").replace(/\/$/, "")
}

function getUrls(domain: string) {
  return {
    DEVICE_CODE_URL: `https://${domain}/login/device/code`,
    ACCESS_TOKEN_URL: `https://${domain}/login/oauth/access_token`,
  }
}

function userUrl(enterpriseUrl?: string) {
  return `${enterpriseUrl ? `https://api.${normalizeDomain(enterpriseUrl)}` : "https://api.github.com"}/copilot_internal/user`
}

function copilotEntitlementError(user: {
  chat_enabled?: boolean
  can_signup_for_limited?: boolean
}): string | undefined {
  if (user.chat_enabled !== false) return undefined
  if (user.can_signup_for_limited) {
    return "This GitHub account is not signed up for GitHub Copilot. Sign up for Copilot Free at https://github.com/features/copilot/plans and connect again."
  }
  return "This GitHub account does not have GitHub Copilot access. It needs an active Copilot subscription or a seat assigned by an organization."
}

function base(enterpriseUrl?: string, metadata?: Record<string, unknown>) {
  const endpoint = metadata?.apiEndpoint
  if (typeof endpoint === "string" && endpoint.trim()) return endpoint.replace(/\/+$/, "")
  return enterpriseUrl ? `https://copilot-api.${normalizeDomain(enterpriseUrl)}` : "https://api.githubcopilot.com"
}

export async function CopilotAuthPlugin(_input: PluginInput): Promise<Hooks & PhysicalProviderHooks> {
  return {
    provider: {
      id: "github-copilot",
      remoteModels: true,
      async models(provider, ctx) {
        if (ctx.auth?.type !== "oauth") {
          return provider.models
        }

        const auth = ctx.auth as typeof ctx.auth & { enterpriseUrl?: string; metadata?: Record<string, unknown> }
        const enterpriseUrl = auth.enterpriseUrl

        return CopilotModels.get(
          base(enterpriseUrl, auth.metadata),
          {
            ...(provider.options?.headers as Record<string, string> | undefined),
            Authorization: `Bearer ${auth.refresh}`,
            "User-Agent": `opencorvus/${Installation.VERSION}`,
            "X-GitHub-Api-Version": API_VERSION,
          },
          provider.models,
        ).then((result) => {
          return Object.fromEntries(
            Object.entries(result.models).filter(([, model]) => result.pickerEnabled.has(model.api.id)),
          )
        })
      },
    },
    auth: {
      provider: "github-copilot",
      async loader(getAuth) {
        const info = await getAuth()
        if (!info || (info.type !== "oauth" && info.type !== "api"))
          throw new Error("Copilot requires an API key or OAuth grant")
        const endpoint = info.type === "oauth" ? base(info.enterpriseUrl, info.metadata) : undefined
        return {
          apiKey: OAUTH_DUMMY_KEY,
          async fetch(request: RequestInfo | URL, init?: RequestInit) {
            const latest = await getAuth()
            const activeToken =
              latest?.type === "oauth" ? latest.refresh : latest?.type === "api" ? latest.key : undefined
            if (!activeToken) throw new Error("GitHub Copilot OAuth credential was removed during a request")
            const latestEndpoint = latest?.type === "oauth" ? base(latest.enterpriseUrl, latest.metadata) : undefined
            if (endpoint && latestEndpoint !== endpoint) {
              throw new Error("GitHub Copilot account endpoint changed during a request")
            }
            const authorizedEndpoint = latestEndpoint ?? endpoint

            const url = request instanceof URL ? request.href : typeof request === "string" ? request : request.url
            if (
              authorizedEndpoint &&
              !["/responses", "/chat/completions", "/v1/messages", "/models"].some(
                (path) => url === authorizedEndpoint + path,
              )
            ) {
              throw new Error("Copilot request endpoint does not match the authorized account")
            }
            const origin = providerRequestOrigin(init)
            if (!origin) throw new Error("Copilot request requires a physical request origin")
            const headers = new Headers(init?.headers)
            const body = decodeCopilotRequestBody(init?.body, headers)
            const isVision = isCopilotVisionRequest(url, body)

            headers.delete("x-api-key")
            headers.set("X-Initiator", origin)
            const caller = providerRequestContext(init)
            headers.set(
              "X-Interaction-Type",
              caller?.interaction ?? (caller ? "conversation-agent" : "conversation-background"),
            )
            if (caller) headers.set("X-Interaction-Id", caller.affinity ?? caller.sessionID)
            headers.set("User-Agent", `opencorvus/${Installation.VERSION}`)
            headers.set("Authorization", `Bearer ${activeToken}`)
            headers.set("Openai-Intent", "conversation-edits")
            headers.set("X-GitHub-Api-Version", API_VERSION)
            if (isVision) headers.set("Copilot-Vision-Request", "true")

            return fetch(request, {
              ...init,
              headers,
            })
          },
        }
      },
      methods: [
        {
          type: "oauth",
          label: "Login with GitHub Copilot",
          prompts: [
            {
              type: "select",
              key: "deploymentType",
              message: "Select GitHub deployment type",
              selectValue: "github.com",
              options: [
                {
                  label: "GitHub.com",
                  value: "github.com",
                  hint: "Public",
                },
                {
                  label: "GitHub Enterprise",
                  value: "enterprise",
                  hint: "Data residency or self-hosted",
                },
              ],
            },
            {
              type: "text",
              key: "enterpriseUrl",
              message: "Enter your GitHub Enterprise URL or domain",
              placeholder: "company.ghe.com or https://company.ghe.com",
              when: { key: "deploymentType", op: "eq", value: "enterprise" },
              validate: (value) => {
                if (!value) return "URL or domain is required"
                try {
                  const url = value.includes("://") ? new URL(value) : new URL(`https://${value}`)
                  if (!url.hostname) return "Please enter a valid URL or domain"
                  return undefined
                } catch {
                  return "Please enter a valid URL (e.g., company.ghe.com or https://company.ghe.com)"
                }
              },
            },
          ],
          async authorize(inputs = {}) {
            const deploymentType = inputs.deploymentType
            if (deploymentType !== "github.com" && deploymentType !== "enterprise") {
              throw new Error("GitHub deployment type is required")
            }

            let domain = "github.com"

            if (deploymentType === "enterprise") {
              const enterpriseUrl = inputs.enterpriseUrl
              domain = normalizeDomain(enterpriseUrl!)
            }

            const urls = getUrls(domain)

            const deviceResponse = await fetch(urls.DEVICE_CODE_URL, {
              signal: AbortSignal.timeout(OAUTH_AUTHORIZATION_TIMEOUT_MS),
              method: "POST",
              headers: {
                Accept: "application/json",
                "Content-Type": "application/json",
                "User-Agent": `opencorvus/${Installation.VERSION}`,
              },
              body: JSON.stringify({
                client_id: CLIENT_ID,
                scope: "read:user",
              }),
            })

            if (!deviceResponse.ok) {
              throw new Error("Failed to initiate device authorization")
            }

            const deviceData = (await deviceResponse.json()) as {
              verification_uri: string
              user_code: string
              expires_in?: number
              device_code: string
              interval: number
            }

            const lifetime = new ManagedOAuthDeviceAuthorization({ expiresIn: deviceData.expires_in })
            return {
              url: deviceData.verification_uri,
              instructions: `Enter code: ${deviceData.user_code}`,
              method: "auto" as const,
              dispose: () => lifetime.dispose(),
              callback: () =>
                lifetime.run(async () => {
                  while (true) {
                    const response = await fetch(urls.ACCESS_TOKEN_URL, {
                      method: "POST",
                      signal: lifetime.signal,
                      headers: {
                        Accept: "application/json",
                        "Content-Type": "application/json",
                        "User-Agent": `opencorvus/${Installation.VERSION}`,
                      },
                      body: JSON.stringify({
                        client_id: CLIENT_ID,
                        device_code: deviceData.device_code,
                        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
                      }),
                    })

                    if (!response.ok) return { type: "failed" as const }

                    const data = (await response.json()) as {
                      access_token?: string
                      error?: string
                      interval?: number
                    }

                    if (data.access_token) {
                      let apiEndpoint: string | undefined
                      try {
                        const userResponse = await fetch(
                          userUrl(deploymentType === "enterprise" ? domain : undefined),
                          {
                            signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(10_000)]),
                            headers: {
                              Accept: "application/json",
                              Authorization: `Bearer ${data.access_token}`,
                              "User-Agent": `opencorvus/${Installation.VERSION}`,
                              "X-GitHub-Api-Version": USER_API_VERSION,
                            },
                          },
                        )
                        if (userResponse.ok) {
                          const user = (await userResponse.json()) as {
                            chat_enabled?: boolean
                            can_signup_for_limited?: boolean
                            endpoints?: { api?: string }
                          }
                          const denied = copilotEntitlementError(user)
                          if (denied) throw new Error(denied)
                          apiEndpoint = user.endpoints?.api?.replace(/\/+$/, "") || undefined
                        }
                      } catch (error) {
                        if (error instanceof Error && error.message.includes("GitHub Copilot")) throw error
                      }
                      return {
                        type: "success" as const,
                        methodID: "device",
                        refresh: data.access_token,
                        access: data.access_token,
                        expires: 0,
                        ...(deploymentType === "enterprise" ? { enterpriseUrl: domain } : {}),
                        ...(deploymentType === "enterprise" || apiEndpoint
                          ? {
                              metadata: {
                                ...(deploymentType === "enterprise" ? { enterpriseUrl: domain } : {}),
                                ...(apiEndpoint ? { apiEndpoint } : {}),
                              },
                            }
                          : {}),
                      }
                    }

                    if (data.error === "authorization_pending") {
                      await lifetime.wait(deviceData.interval * 1000 + OAUTH_POLLING_SAFETY_MARGIN_MS)
                      continue
                    }

                    if (data.error === "slow_down") {
                      // Based on the RFC spec, we must add 5 seconds to our current polling interval.
                      // (See https://www.rfc-editor.org/rfc/rfc8628#section-3.5)
                      let newInterval = (deviceData.interval + 5) * 1000

                      // GitHub OAuth API may return the new interval in seconds in the response.
                      // We should try to use that if provided with safety margin.
                      const serverInterval = data.interval
                      if (serverInterval && typeof serverInterval === "number" && serverInterval > 0) {
                        newInterval = serverInterval * 1000
                      }

                      await lifetime.wait(newInterval + OAUTH_POLLING_SAFETY_MARGIN_MS)
                      continue
                    }

                    if (data.error) return { type: "failed" as const }

                    await lifetime.wait(deviceData.interval * 1000 + OAUTH_POLLING_SAFETY_MARGIN_MS)
                    continue
                  }
                }),
            }
          },
        },
      ],
    },
    "provider.chat.params": async (incoming, output) => {
      if (incoming.model.providerID !== "github-copilot") return

      // Match github copilot cli, omit maxOutputTokens for gpt models
      if (incoming.model.api.id.includes("gpt")) {
        output.maxOutputTokens = undefined
      }
    },
    "provider.chat.headers": async (incoming, output) => {
      if (incoming.model.providerID !== "github-copilot") return

      output.headers["X-GitHub-Api-Version"] = API_VERSION
      if (
        "protocol" in incoming.model.api &&
        incoming.model.api.protocol === "anthropic-messages" &&
        incoming.model.capabilities.reasoning
      ) {
        output.headers["anthropic-beta"] = "interleaved-thinking-2025-05-14"
      }
    },
  }
}
