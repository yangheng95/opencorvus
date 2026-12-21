import { Config } from "../config/config"
import { Auth } from "../auth"
import { Env } from "../env"
import { Installation } from "../installation"
import os from "os"
import { GoogleAuth } from "google-auth-library"
import type { AmazonBedrockProviderSettings } from "@ai-sdk/amazon-bedrock"
import { createGitLab, VERSION as GITLAB_PROVIDER_VERSION } from "gitlab-ai-provider"
import type { ProviderInfo } from "./model-schema"

// Provider loader semantics synchronized from anomalyco/opencode
// packages/opencode/src/provider/provider.ts @ 8e2d422ffe56f3b2eb52e3f7195a2f9722a9fc46.

import type { LanguageModel } from "ai"
import type { LanguageModelProvider } from "./provider-declarations"
export type CustomModelLoader = (sdk: LanguageModelProvider, modelID: string, options?: Record<string, unknown>) => Promise<LanguageModel>
function callableProvider(value: LanguageModelProvider): value is LanguageModelProvider & ((modelID: string) => LanguageModel) {
  return typeof value === "function"
}

function gitLabProvider(value: LanguageModelProvider): value is LanguageModelProvider & Pick<ReturnType<typeof createGitLab>, "agenticChat"> {
  return "agenticChat" in value && typeof value.agenticChat === "function"
}

function endpoint(sdk: LanguageModelProvider, method: "chat" | "responses", modelID: string) {
  const provider: LanguageModelProvider & Partial<Record<typeof method, (id: string) => LanguageModel>> = sdk
  const load = provider[method]
  if (!load) throw new TypeError(`Provider is missing ${method}`)
  return load.call(sdk, modelID)
}
export type CredentialSource =
  | { kind: "process_env"; envVar: string }
  | { kind: "saved_auth" | "provider_config" | "provider_loader" | "embedded" }

function environmentCredential(...names: string[]) {
  for (const envVar of names) {
    const value = Env.get(envVar)
    if (value) return { value, source: { kind: "process_env" as const, envVar } }
  }
}

export type CustomLoader = (
  provider: ProviderInfo,
  context?: { config: Config.Info },
) => Promise<{
  autoload: boolean
  credentialSource?: CredentialSource
  getModel?: CustomModelLoader
  options?: Record<string, unknown>
}>

export function resolveGoogleVertex(
  options: Record<string, unknown>,
  defaultLocation: "global" | "us-central1",
  metadata?: Record<string, string>,
) {
  const project = (typeof options.project === "string" ? options.project : undefined) ?? metadata?.project ??
    Env.get("GOOGLE_VERTEX_PROJECT") ?? Env.get("GOOGLE_CLOUD_PROJECT") ?? Env.get("GCP_PROJECT") ?? Env.get("GCLOUD_PROJECT")
  const location = (typeof options.location === "string" ? options.location : undefined) ?? metadata?.location ??
    Env.get("GOOGLE_VERTEX_LOCATION") ?? Env.get("GOOGLE_CLOUD_LOCATION") ?? Env.get("VERTEX_LOCATION") ?? defaultLocation
  return { project, location }
}

function googleVertexAnthropicBaseURL(project: string | undefined, location: string | undefined) {
  if (!project || (location !== "eu" && location !== "us")) return
  return `https://aiplatform.${location}.rep.googleapis.com/v1/projects/${project}/locations/${location}/publishers/anthropic/models`
}

export const CUSTOM_LOADERS: Record<string, CustomLoader> = {
  async anthropic() {
    return {
      autoload: false,
      options: {
        headers: {
          "anthropic-beta":
            "claude-code-20250219,interleaved-thinking-2025-05-14,fine-grained-tool-streaming-2025-05-14",
        },
      },
    }
  },
  openai: async () => {
    return {
      autoload: false,
      async getModel(sdk, modelID: string, _options?: Record<string, unknown>) {
        return endpoint(sdk, "responses", modelID)
      },
      options: {},
    }
  },
  azure: async (provider) => {
    const auth = await Auth.get(provider.id)
    const resourceName = [
      provider.options?.resourceName,
      auth?.type === "api" || auth?.type === "external" ? auth.metadata?.resourceName : undefined,
      Env.get("AZURE_RESOURCE_NAME"),
      Env.get("AZURE_COGNITIVE_SERVICES_RESOURCE_NAME"),
    ].find((value) => typeof value === "string" && value.trim() !== "")
    const fallbackEnvKey = !auth && !provider.key ? Env.get("AZURE_COGNITIVE_SERVICES_API_KEY") : undefined
    if (!resourceName && !provider.options?.baseURL) {
      return {
        autoload: false,
        async getModel() {
          throw new Error(
            "AZURE_RESOURCE_NAME is missing; set it with the environment or reconnect Azure with a resource name",
          )
        },
      }
    }
    return {
      autoload: Boolean(fallbackEnvKey),
      credentialSource: fallbackEnvKey ? { kind: "process_env", envVar: "AZURE_COGNITIVE_SERVICES_API_KEY" } : undefined,
      async getModel(sdk, modelID: string, options?: Record<string, unknown>) {
        if (options?.["useCompletionUrls"]) {
          return endpoint(sdk, "chat", modelID)
        } else {
          return endpoint(sdk, "responses", modelID)
        }
      },
      options: {
        resourceName,
        ...(fallbackEnvKey ? { apiKey: fallbackEnvKey } : {}),
      },
    }
  },
  "azure-cognitive-services": async () => {
    const resourceName = Env.get("AZURE_COGNITIVE_SERVICES_RESOURCE_NAME")
    return {
      autoload: false,
      async getModel(sdk, modelID: string, options?: Record<string, unknown>) {
        if (options?.["useCompletionUrls"]) {
          return endpoint(sdk, "chat", modelID)
        } else {
          return endpoint(sdk, "responses", modelID)
        }
      },
      options: {
        baseURL: resourceName ? `https://${resourceName}.cognitiveservices.azure.com/openai` : undefined,
      },
    }
  },
  "amazon-bedrock": async (_input, context) => {
    const config = context?.config ?? (await Config.get())
    const providerConfig = config.provider?.["amazon-bedrock"]

    const auth = await Auth.get("amazon-bedrock")

    const configRegion = providerConfig?.options?.region
    const authRegion = auth?.type === "external" || auth?.type === "api" ? auth.metadata?.region : undefined
    const envRegion = Env.get("AWS_REGION") ?? Env.get("AWS_DEFAULT_REGION")
    const defaultRegion = configRegion ?? authRegion ?? envRegion ?? "us-east-1"

    const configProfile = providerConfig?.options?.profile
    const authProfile = auth?.type === "external" ? auth.metadata?.profile : undefined
    const envProfile = Env.get("AWS_PROFILE")
    const profile = configProfile ?? authProfile ?? envProfile

    const awsAccessKeyId = Env.get("AWS_ACCESS_KEY_ID")

    const envToken = process.env.AWS_BEARER_TOKEN_BEDROCK
    const awsBearerToken = envToken || (auth?.type === "api" ? auth.key : undefined)

    const awsWebIdentityTokenFile = Env.get("AWS_WEB_IDENTITY_TOKEN_FILE")

    const containerCreds = Boolean(
      process.env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI || process.env.AWS_CONTAINER_CREDENTIALS_FULL_URI,
    )

    if (!profile && !awsAccessKeyId && !awsBearerToken && !awsWebIdentityTokenFile && !containerCreds)
      return { autoload: false }

    const providerOptions: AmazonBedrockProviderSettings = {
      region: defaultRegion,
    }

    if (awsBearerToken) {
      providerOptions.apiKey = awsBearerToken
    } else {
      const credentialProviderOptions = profile ? { profile } : {}
      const { fromNodeProviderChain } = await import("@aws-sdk/credential-providers")

      providerOptions.credentialProvider = fromNodeProviderChain(credentialProviderOptions)
    }

    const endpoint = providerConfig?.options?.endpoint ?? providerConfig?.options?.baseURL
    if (endpoint) {
      providerOptions.baseURL = endpoint
    }

    return {
      autoload: true,
      credentialSource: envToken
        ? { kind: "process_env", envVar: "AWS_BEARER_TOKEN_BEDROCK" }
        : awsBearerToken || (!configProfile && authProfile) ? { kind: "saved_auth" }
        : configProfile ? { kind: "provider_config" } : { kind: "provider_loader" },
      options: { ...providerOptions },
      async getModel(sdk, modelID: string, options?: Record<string, unknown>) {
        const crossRegionPrefixes = ["global.", "us.", "eu.", "jp.", "apac.", "au."]
        if (crossRegionPrefixes.some((prefix) => modelID.startsWith(prefix))) {
          return sdk.languageModel(modelID)
        }

        const region = typeof options?.region === "string" ? options.region : defaultRegion

        let regionPrefix = region.split("-")[0]

        switch (regionPrefix) {
          case "us": {
            const modelRequiresPrefix = [
              "nova-micro",
              "nova-lite",
              "nova-pro",
              "nova-premier",
              "nova-2",
              "claude",
              "deepseek",
            ].some((m) => modelID.includes(m))
            const isGovCloud = region.startsWith("us-gov")
            if (modelRequiresPrefix && !isGovCloud) {
              modelID = `${regionPrefix}.${modelID}`
            }
            break
          }
          case "eu": {
            const regionRequiresPrefix = [
              "eu-west-1",
              "eu-west-2",
              "eu-west-3",
              "eu-north-1",
              "eu-central-1",
              "eu-south-1",
              "eu-south-2",
            ].some((r) => region.includes(r))
            const modelRequiresPrefix = ["claude", "nova-lite", "nova-micro", "llama3", "pixtral"].some((m) =>
              modelID.includes(m),
            )
            if (regionRequiresPrefix && modelRequiresPrefix) {
              modelID = `${regionPrefix}.${modelID}`
            }
            break
          }
          case "ap": {
            const isAustraliaRegion = ["ap-southeast-2", "ap-southeast-4"].includes(region)
            const isTokyoRegion = region === "ap-northeast-1"
            if (
              isAustraliaRegion &&
              ["anthropic.claude-sonnet-4-5", "anthropic.claude-haiku"].some((m) => modelID.includes(m))
            ) {
              regionPrefix = "au"
              modelID = `${regionPrefix}.${modelID}`
            } else if (isTokyoRegion) {
              const modelRequiresPrefix = ["claude", "nova-lite", "nova-micro", "nova-pro"].some((m) =>
                modelID.includes(m),
              )
              if (modelRequiresPrefix) {
                regionPrefix = "jp"
                modelID = `${regionPrefix}.${modelID}`
              }
            } else {
              const modelRequiresPrefix = ["claude", "nova-lite", "nova-micro", "nova-pro"].some((m) =>
                modelID.includes(m),
              )
              if (modelRequiresPrefix) {
                regionPrefix = "apac"
                modelID = `${regionPrefix}.${modelID}`
              }
            }
            break
          }
        }

        return sdk.languageModel(modelID)
      },
    }
  },
  openrouter: async () => {
    return {
      autoload: false,
      options: {
        headers: {
          "HTTP-Referer": "https://opencorvus.ai/",
          "X-Title": "opencorvus",
        },
      },
    }
  },
  llmgateway: async () => {
    return {
      autoload: false,
      options: {
        headers: {
          "HTTP-Referer": "https://opencorvus.ai/",
          "X-Title": "opencorvus",
          "X-Source": "opencorvus",
        },
      },
    }
  },
  nvidia: async (_provider, context) => {
    const config = context?.config ?? (await Config.get())
    return {
      autoload: Boolean(config.provider?.nvidia),
      options: {
        headers: {
          "HTTP-Referer": "https://opencorvus.ai/",
          "X-Title": "opencorvus",
          "X-BILLING-INVOKE-ORIGIN": "OpenCorvus",
        },
      },
    }
  },
  vercel: async () => {
    return {
      autoload: false,
      options: {
        headers: {
          "http-referer": "https://opencorvus.ai/",
          "x-title": "opencorvus",
        },
      },
    }
  },
  "google-vertex": async (provider) => {
    const auth = await Auth.get(provider.id)
    const authMeta = auth?.type === "external" ? auth.metadata : undefined
    const expressApiKey =
      (auth?.type === "api" ? auth.key : undefined) ?? Env.get("GOOGLE_VERTEX_API_KEY")

    const { project, location } = resolveGoogleVertex(provider.options, "global", authMeta)

    if (expressApiKey) {
      return {
        autoload: true,
        credentialSource: auth?.type === "api" ? { kind: "saved_auth" } : { kind: "process_env", envVar: "GOOGLE_VERTEX_API_KEY" },
        options: {
          apiKey: expressApiKey,
          ...(project ? { project } : {}),
          location,
        },
        async getModel(sdk, modelID: string) {
          const id = String(modelID).trim()
          return sdk.languageModel(id)
        },
      }
    }

    const autoload = Boolean(project)
    if (!autoload) return { autoload: false }
    return {
      autoload: true,
      options: {
        project,
        location,
        fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
          const auth = new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/cloud-platform"] })
          const client = await auth.getClient()
          const token = await client.getAccessToken()

          const headers = new Headers(init?.headers)
          headers.set("Authorization", `Bearer ${token.token}`)

          return fetch(input, { ...init, headers })
        },
      },
      async getModel(sdk, modelID: string) {
        const id = String(modelID).trim()
        return sdk.languageModel(id)
      },
    }
  },
  "google-vertex-anthropic": async (provider) => {
    const auth = (await Auth.get(provider.id)) ?? (await Auth.get("google-vertex"))
    const authMeta = auth?.type === "external" ? auth.metadata : undefined
    const { project, location } = resolveGoogleVertex(provider.options, "global", authMeta)
    const autoload = Boolean(project)
    if (!autoload) return { autoload: false }
    return {
      autoload: true,
      options: {
        project,
        location,
        baseURL: googleVertexAnthropicBaseURL(project, location),
      },
      async getModel(sdk, modelID) {
        const id = String(modelID).trim()
        return sdk.languageModel(id)
      },
    }
  },
  "sap-ai-core": async () => {
    const auth = await Auth.get("sap-ai-core")
    const envKey = process.env.AICORE_SERVICE_KEY
    const envServiceKey = envKey || (auth?.type === "api" ? auth.key : undefined)
    const deploymentId = process.env.AICORE_DEPLOYMENT_ID
    const resourceGroup = process.env.AICORE_RESOURCE_GROUP

    return {
      autoload: !!envServiceKey,
      credentialSource: envKey ? { kind: "process_env", envVar: "AICORE_SERVICE_KEY" } : envServiceKey ? { kind: "saved_auth" } : undefined,
      options: envServiceKey ? { apiKey: envServiceKey, deploymentId, resourceGroup } : {},
      async getModel(sdk, modelID: string) {
        if (!callableProvider(sdk)) throw new TypeError("SAP AI Core requires a callable provider")
        return sdk(modelID)
      },
    }
  },
  zenmux: async () => {
    return {
      autoload: false,
      options: {
        headers: {
          "HTTP-Referer": "https://opencorvus.ai/",
          "X-Title": "opencorvus",
        },
      },
    }
  },
  gitlab: async (input, context) => {
    const auth = await Auth.get(input.id)
    const instanceUrl =
      (auth?.type === "oauth" ? auth.enterpriseUrl : auth?.type === "api" ? auth.metadata?.instanceUrl : undefined) ||
      Env.get("GITLAB_INSTANCE_URL") ||
      "https://gitlab.com"
    const savedKey = auth?.type === "oauth" ? auth.access : auth?.type === "api" ? auth.key : undefined
    const apiKey = savedKey ?? Env.get("GITLAB_TOKEN")

    const config = context?.config ?? (await Config.get())
    const providerConfig = config.provider?.["gitlab"]

    const aiGatewayHeaders = {
      "User-Agent": `opencorvus/${Installation.VERSION} gitlab-ai-provider/${GITLAB_PROVIDER_VERSION} (${os.platform()} ${os.release()}; ${os.arch()})`,
      ...(providerConfig?.options?.aiGatewayHeaders || {}),
    }

    return {
      autoload: !!apiKey,
      credentialSource: savedKey !== undefined ? { kind: "saved_auth" } : apiKey ? { kind: "process_env", envVar: "GITLAB_TOKEN" } : undefined,
      options: {
        instanceUrl,
        apiKey,
        aiGatewayHeaders,
        featureFlags: {
          duo_agent_platform_agentic_chat: true,
          duo_agent_platform: true,
          ...(providerConfig?.options?.featureFlags || {}),
        },
      },
      async getModel(sdk, modelID: string) {
        if (!gitLabProvider(sdk)) throw new TypeError("GitLab agenticChat is required")
        return sdk.agenticChat(modelID, {
          aiGatewayHeaders,
          featureFlags: {
            duo_agent_platform_agentic_chat: true,
            duo_agent_platform: true,
            ...(providerConfig?.options?.featureFlags || {}),
          },
        })
      },
    }
  },
  "cloudflare-workers-ai": async (input) => {
    if (input.options?.baseURL) return { autoload: false }

    const auth = await Auth.get(input.id)
    const accountId = Env.get("CLOUDFLARE_ACCOUNT_ID") || (auth?.type === "api" ? auth.metadata?.accountId : undefined)
    if (!accountId) {
      return {
        autoload: false,
        async getModel() {
          throw new Error(
            "CLOUDFLARE_ACCOUNT_ID is missing. Set it in the environment or reconnect Cloudflare Workers AI.",
          )
        },
      }
    }

    const environment = environmentCredential("CLOUDFLARE_API_KEY", "CLOUDFLARE_WORKERS_AI_TOKEN", "CLOUDFLARE_API_TOKEN")
    const apiKey = environment?.value ?? (auth?.type === "api" ? auth.key : undefined)
    return {
      autoload: !!apiKey,
      credentialSource: environment?.source ?? (apiKey ? { kind: "saved_auth" } : undefined),
      options: {
        apiKey,
        headers: {
          "User-Agent": `opencorvus/${Installation.VERSION} cloudflare-workers-ai (${os.platform()} ${os.release()}; ${os.arch()})`,
        },
      },
      async getModel(sdk, modelID: string) {
        return sdk.languageModel(modelID)
      },
    }
  },
  "cloudflare-ai-gateway": async (input) => {
    if (input.options?.baseURL) return { autoload: false }

    const auth = await Auth.get(input.id)
    const accountId = Env.get("CLOUDFLARE_ACCOUNT_ID") || (auth?.type === "api" ? auth.metadata?.accountId : undefined)
    const gateway = Env.get("CLOUDFLARE_GATEWAY_ID") || (auth?.type === "api" ? auth.metadata?.gatewayId : undefined)

    if (!accountId || !gateway) {
      const missing = [!accountId ? "CLOUDFLARE_ACCOUNT_ID" : undefined, !gateway ? "CLOUDFLARE_GATEWAY_ID" : undefined]
        .filter((value): value is string => Boolean(value))
        .join(" and ")
      return {
        autoload: false,
        async getModel() {
          throw new Error(`${missing} missing. Set them in the environment or reconnect Cloudflare AI Gateway.`)
        },
      }
    }

    const environment = environmentCredential("CLOUDFLARE_API_TOKEN", "CF_AIG_TOKEN")
    const apiToken = environment?.value ?? (auth?.type === "api" ? auth.key : undefined)
    if (!apiToken) {
      throw new Error(
        "CLOUDFLARE_API_TOKEN (or CF_AIG_TOKEN) is required for Cloudflare AI Gateway. " +
          "Set it via environment variable or run `opencorvus auth cloudflare-ai-gateway`.",
      )
    }

    const { createAiGateway } = await import("ai-gateway-provider")
    const { createUnified } = await import("ai-gateway-provider/providers/unified")

    const metadata = input.options?.metadata
    const options = {
      metadata,
      cacheTtl: input.options?.cacheTtl,
      cacheKey: input.options?.cacheKey,
      skipCache: input.options?.skipCache,
      collectLog: input.options?.collectLog,
      headers: {
        "User-Agent": `opencorvus/${Installation.VERSION} cloudflare-ai-gateway (${os.platform()} ${os.release()}; ${os.arch()})`,
      },
    }
    const aigateway = createAiGateway({
      accountId,
      gateway,
      apiKey: apiToken,
      ...(Object.values(options).some((value) => value !== undefined) ? { options } : {}),
    })
    const unified = createUnified({ apiKey: apiToken })

    return {
      autoload: true,
      credentialSource: environment?.source ?? { kind: "saved_auth" },
      async getModel(_sdk: unknown, modelID: string, _options?: Record<string, unknown>) {
        return aigateway(unified(modelID))
      },
      options: {},
    }
  },
  "snowflake-cortex": async (input, context) => {
    const auth = await Auth.get(input.id)
    const account =
      Env.get("SNOWFLAKE_ACCOUNT") ??
      (auth?.type === "api" ? auth.metadata?.account : undefined) ??
      (auth?.type === "oauth" ? auth.accountId : undefined) ??
      input.options?.account
    const environment = environmentCredential("SNOWFLAKE_CORTEX_TOKEN", "SNOWFLAKE_CORTEX_PAT")
    const environmentToken = environment?.value
    const apiKeyToken = auth?.type === "api" ? auth.key : undefined
    const oauthToken = auth?.type === "oauth" ? auth.access : undefined
    const configToken = input.options?.token ?? input.options?.apiKey
    const token = environmentToken ?? apiKeyToken ?? oauthToken ?? configToken

    if (!account || !token) {
      const missing = [!account ? "SNOWFLAKE_ACCOUNT" : undefined, !token ? "SNOWFLAKE_CORTEX_TOKEN" : undefined]
        .filter((value): value is string => Boolean(value))
        .join(", ")
      return {
        autoload: false,
        async getModel() {
          throw new Error(`Snowflake Cortex is missing credentials: ${missing}`)
        },
      }
    }

    const options: Record<string, unknown> = {
      baseURL: `https://${account}.snowflakecomputing.com/api/v2/cortex/v1`,
      apiKey: token,
    }
    const useOAuthHandler =
      oauthToken !== undefined &&
      environmentToken === undefined &&
      apiKeyToken === undefined &&
      configToken === undefined

    if (!useOAuthHandler) {
      options.fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
        let request = init
        if (init?.body && typeof init.body === "string") {
          const body = JSON.parse(init.body)
          if ("max_tokens" in body) {
            body.max_completion_tokens = body.max_tokens
            delete body.max_tokens
            request = { ...init, body: JSON.stringify(body) }
          }
        }

        const response = await fetch(url, request)
        if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream")) return response

        const reader = response.body.getReader()
        const encoder = new TextEncoder()
        const decoder = new TextDecoder()
        const stream = new ReadableStream({
          async pull(controller) {
            const { done, value } = await reader.read()
            if (done) {
              controller.close()
              return
            }
            const text = decoder.decode(value, { stream: true })
            controller.enqueue(encoder.encode(text.replace(/"role"\s*:\s*""/g, '"role":"assistant"')))
          },
          cancel(reason) {
            return reader.cancel(reason)
          },
        })
        return new Response(stream, {
          headers: response.headers,
          status: response.status,
          statusText: response.statusText,
        })
      }
    }

    const config = context?.config ?? (await Config.get())
    return {
      autoload: Boolean(config.provider?.["snowflake-cortex"]),
      credentialSource: environment?.source ?? (apiKeyToken !== undefined || oauthToken !== undefined
        ? { kind: "saved_auth" } : { kind: "provider_config" }),
      options,
    }
  },
  cerebras: async () => {
    return {
      autoload: false,
      options: {
        headers: {
          "X-Cerebras-3rd-Party-Integration": "opencorvus",
        },
      },
    }
  },
  kilo: async () => {
    return {
      autoload: false,
      options: {
        headers: {
          "HTTP-Referer": "https://opencorvus.ai/",
          "X-Title": "opencorvus",
        },
      },
    }
  },
}
