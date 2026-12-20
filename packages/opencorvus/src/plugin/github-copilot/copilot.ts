// Upstream source: anomalyco/opencode packages/opencode/src/plugin/github-copilot/copilot.ts @ 8e2d422ffe56f3b2eb52e3f7195a2f9722a9fc46.
// OpenCorvus adaptation: package/client names and explicit fail-fast behavior replace upstream discovery/request fallbacks.
import type { Hooks, PluginInput } from "@opencorvus-ai/plugin"
import type { PhysicalProviderHooks } from "@/plugin/physical-provider-hooks"
import type { Model } from "@opencorvus-ai/sdk"
import { Installation } from "../../installation"
import { iife } from "@/util/iife"
import { ManagedOAuthDeviceAuthorization, OAUTH_AUTHORIZATION_TIMEOUT_MS } from "../oauth-lifecycle"
import { CopilotModels } from "./models"

const CLIENT_ID = "Ov23li8tweQw6odWQebz"
const API_VERSION = "2026-08-01"
const USER_API_VERSION = "2025-04-01"
// Add a small safety buffer when polling to avoid hitting the server
// slightly too early due to clock skew / timer drift.
const OAUTH_POLLING_SAFETY_MARGIN_MS = 3000 // 3 seconds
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

const SYNTHETIC_ATTACHMENT_PROMPT = "Attached media from tool result:"

// Check if a message is a synthetic user msg used to attach an image from a tool call
function imgMsg(msg: any): boolean {
  if (msg?.role !== "user") return false

  // Handle the 3 api formats

  const content = msg.content
  if (typeof content === "string") return content === SYNTHETIC_ATTACHMENT_PROMPT
  if (!Array.isArray(content)) return false
  return content.some(
    (part: any) => (part?.type === "text" || part?.type === "input_text") && part.text === SYNTHETIC_ATTACHMENT_PROMPT,
  )
}

function fix(model: Model, url: string): Model {
  return {
    ...model,
    api: {
      ...model.api,
      url,
      npm: "@ai-sdk/github-copilot",
    },
  }
}

export async function CopilotAuthPlugin(input: PluginInput): Promise<Hooks & PhysicalProviderHooks> {
  return {
    provider: {
      id: "github-copilot",
      async models(provider, ctx) {
        if (ctx.auth?.type !== "oauth") {
          return Object.fromEntries(Object.entries(provider.models).map(([id, model]) => [id, fix(model, base())]))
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
        const token =
          info?.type === "oauth"
            ? info.refresh
            : info?.type === "api"
              ? info.key
              : process.env.COPILOT_GITHUB_TOKEN?.trim()
        if (!token) return {}

        const meta =
          info?.type === "oauth"
            ? (info as typeof info & { enterpriseUrl?: string; metadata?: Record<string, unknown> })
            : undefined
        const resolvedBaseURL = base(meta?.enterpriseUrl, meta?.metadata)

        return {
          apiKey: "",
          baseURL: resolvedBaseURL,
          async fetch(request: RequestInfo | URL, init?: RequestInit) {
            const latest = await getAuth()
            const activeToken =
              latest?.type === "oauth"
                ? latest.refresh
                : latest?.type === "api"
                  ? latest.key
                  : process.env.COPILOT_GITHUB_TOKEN?.trim()
            if (!activeToken) throw new Error("GitHub Copilot OAuth credential was removed during a request")

            const url = request instanceof URL ? request.href : typeof request === "string" ? request : request.url
            const { isVision, isAgent } = iife(() => {
              const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body

              // Completions API
              if (body?.messages && url.includes("completions")) {
                const last = body.messages[body.messages.length - 1]
                return {
                  isVision: body.messages.some(
                    (msg: any) =>
                      Array.isArray(msg.content) && msg.content.some((part: any) => part.type === "image_url"),
                  ),
                  isAgent: last?.role !== "user" || imgMsg(last),
                }
              }

              // Responses API
              if (body?.input) {
                const last = body.input[body.input.length - 1]
                return {
                  isVision: body.input.some(
                    (item: any) =>
                      Array.isArray(item?.content) && item.content.some((part: any) => part.type === "input_image"),
                  ),
                  isAgent: last?.role !== "user" || imgMsg(last),
                }
              }

              // Messages API
              if (body?.messages) {
                const last = body.messages[body.messages.length - 1]
                const hasNonToolCalls =
                  Array.isArray(last?.content) && last.content.some((part: any) => part?.type !== "tool_result")
                return {
                  isVision: body.messages.some(
                    (item: any) =>
                      Array.isArray(item?.content) &&
                      item.content.some(
                        (part: any) =>
                          part?.type === "image" ||
                          // images can be nested inside tool_result content
                          (part?.type === "tool_result" &&
                            Array.isArray(part?.content) &&
                            part.content.some((nested: any) => nested?.type === "image")),
                      ),
                  ),
                  isAgent: !(last?.role === "user" && hasNonToolCalls) || imgMsg(last),
                }
              }
              return { isVision: false, isAgent: false }
            })

            const headers: Record<string, string> = {
              "x-initiator": isAgent ? "agent" : "user",
              ...(init?.headers as Record<string, string>),
              "User-Agent": `opencorvus/${Installation.VERSION}`,
              Authorization: `Bearer ${activeToken}`,
              "Openai-Intent": "conversation-edits",
              "X-GitHub-Api-Version": API_VERSION,
            }

            if (isVision) {
              headers["Copilot-Vision-Request"] = "true"
            }

            delete headers["x-api-key"]
            delete headers["authorization"]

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
      if (!incoming.model.providerID.includes("github-copilot")) return

      // Match github copilot cli, omit maxOutputTokens for gpt models
      if (incoming.model.api.id.includes("gpt")) {
        output.maxOutputTokens = undefined
      }

      // GitHub Copilot's /v1/messages shim rejects the GA `eager_input_streaming`
      // field on tool definitions ("Extra inputs are not permitted"). Opt out of
      // the @ai-sdk/anthropic default so it stops injecting the field.
      if (incoming.model.api.npm === "@ai-sdk/anthropic") {
        output.options.toolStreaming = false
      }
    },
    "provider.chat.headers": async (incoming, output) => {
      if (!incoming.model.providerID.includes("github-copilot")) return

      output.headers["X-GitHub-Api-Version"] = API_VERSION
      if (incoming.agent === "title") {
        output.headers["X-Interaction-Type"] = "agent-session-name-generation"
      }

      if (incoming.model.api.npm === "@ai-sdk/anthropic") {
        output.headers["anthropic-beta"] = "interleaved-thinking-2025-05-14"
      }

      if (incoming.message) {
        const message = await input.sessions.message({
          sessionID: incoming.message.sessionID,
          messageID: incoming.message.id,
        })

        if (
          message.parts.some(
            (part) =>
              part.type === "compaction" ||
              // Auto-compaction resumes via a synthetic user text part. Treat only
              // that marked followup as agent-initiated so manual prompts stay user-initiated.
              (part.type === "text" && part.metadata?.compaction_continue === true),
          )
        ) {
          output.headers["x-initiator"] = "agent"
          return
        }
      }

      const session = await input.sessions.get({ sessionID: incoming.sessionID })
      if (!session.parentID) return
      // mark subagent sessions as agent initiated matching standard that other copilot tools have
      output.headers["x-initiator"] = "agent"
    },
  }
}
