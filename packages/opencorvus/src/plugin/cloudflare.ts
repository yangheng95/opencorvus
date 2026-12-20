// Upstream source: anomalyco/opencode packages/opencode/src/plugin/cloudflare.ts @ 8e2d422ffe56f3b2eb52e3f7195a2f9722a9fc46.
import type { Hooks, PluginInput } from "@opencorvus-ai/plugin"
import type { PhysicalProviderHooks } from "@/plugin/physical-provider-hooks"

export async function CloudflareWorkersAuthPlugin(_input: PluginInput): Promise<Hooks> {
  const prompts = !process.env.CLOUDFLARE_ACCOUNT_ID
      ? [
          {
            type: "text" as const,
            key: "accountId",
            message: "Enter your Cloudflare Account ID",
            placeholder: "e.g. 1234567890abcdef1234567890abcdef",
          },
        ]
      : []

  return {
    auth: {
      provider: "cloudflare-workers-ai",
      async loader(getAuth) {
        const auth = await getAuth()
        if (!auth || auth.type !== "api") return {}
        const accountId = process.env.CLOUDFLARE_ACCOUNT_ID || auth.metadata?.accountId
        return {
          apiKey: auth.key,
          ...(accountId ? { accountId } : {}),
        }
      },
      methods: [
        {
          type: "api",
          label: "API key",
          prompts,
        },
      ],
    },
  }
}

export async function CloudflareAIGatewayAuthPlugin(_input: PluginInput): Promise<Hooks & PhysicalProviderHooks> {
  const prompts = [
    ...(!process.env.CLOUDFLARE_ACCOUNT_ID
      ? [
          {
            type: "text" as const,
            key: "accountId",
            message: "Enter your Cloudflare Account ID",
            placeholder: "e.g. 1234567890abcdef1234567890abcdef",
          },
        ]
      : []),
    ...(!process.env.CLOUDFLARE_GATEWAY_ID
      ? [
          {
            type: "text" as const,
            key: "gatewayId",
            message: "Enter your Cloudflare AI Gateway ID",
            placeholder: "e.g. my-gateway",
          },
        ]
      : []),
  ]

  return {
    auth: {
      provider: "cloudflare-ai-gateway",
      async loader(getAuth) {
        const auth = await getAuth()
        if (!auth || auth.type !== "api") return {}
        const accountId = process.env.CLOUDFLARE_ACCOUNT_ID || auth.metadata?.accountId
        const gatewayId = process.env.CLOUDFLARE_GATEWAY_ID || auth.metadata?.gatewayId
        return {
          apiKey: auth.key,
          ...(accountId && gatewayId
            ? { baseURL: `https://gateway.ai.cloudflare.com/v1/${accountId}/${gatewayId}/compat` }
            : {}),
        }
      },
      methods: [
        {
          type: "api",
          label: "Gateway API token",
          prompts,
        },
      ],
    },
    "provider.chat.params": async (input, output) => {
      if (input.model.providerID !== "cloudflare-ai-gateway") return
      if (!input.model.api.id.toLowerCase().startsWith("openai/")) return
      if (!input.model.capabilities.reasoning) return
      output.maxOutputTokens = undefined
    },
  }
}
