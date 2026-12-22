import type { Config } from "../config/config"
import { Auth } from "../auth"
import { Env } from "../env"
import { Installation } from "../installation"
import os from "os"
import type { AmazonBedrockProviderSettings } from "@ai-sdk/amazon-bedrock"
import { VERSION as GITLAB_PROVIDER_VERSION } from "gitlab-ai-provider"
import type { ProviderInfo } from "./model-schema"

export type CustomModelID = (modelID: string, options: Record<string, unknown>) => string
type Environment = Record<string, string | undefined>
export type CredentialSource =
  | { kind: "process_env"; envVar: string }
  | { kind: "saved_auth" | "provider_config" | "provider_loader" | "embedded" }

function environmentCredential(env: Environment, ...names: string[]) {
  for (const envVar of names) {
    const value = env[envVar]
    if (value) return { value, source: { kind: "process_env" as const, envVar } }
  }
}

export type CustomLoader = (
  provider: ProviderInfo,
  context: { config: Config.Info; env: Environment },
) => Promise<{
  autoload: boolean
  credentialSource?: CredentialSource
  modelID?: CustomModelID
  options?: Record<string, unknown>
}>

export function resolveGoogleVertex(
  options: Record<string, unknown>,
  defaultLocation: "global" | "us-central1",
  metadata?: Record<string, string>,
  env: Environment = Env.all(),
) {
  const project =
    (typeof options.project === "string" ? options.project : undefined) ??
    metadata?.project ??
    env["GOOGLE_VERTEX_PROJECT"] ??
    env["GOOGLE_CLOUD_PROJECT"] ??
    env["GCP_PROJECT"] ??
    env["GCLOUD_PROJECT"]
  const location =
    (typeof options.location === "string" ? options.location : undefined) ??
    metadata?.location ??
    env["GOOGLE_VERTEX_LOCATION"] ??
    env["GOOGLE_CLOUD_LOCATION"] ??
    env["VERTEX_LOCATION"] ??
    defaultLocation
  return { project, location }
}

function googleVertexAnthropicBaseURL(project: string | undefined, location: string | undefined) {
  if (!project || (location !== "eu" && location !== "us")) return
  return `https://aiplatform.${location}.rep.googleapis.com/v1/projects/${project}/locations/${location}/publishers/anthropic/models`
}

export const CUSTOM_LOADERS: Record<string, CustomLoader> = {
  async anthropic(provider, { env }) {
    const auth = await Auth.get(provider.id)
    const authToken =
      auth?.type === "api"
        ? auth.metadata?.authMethod === "bearer"
          ? auth.key
          : undefined
        : !env.ANTHROPIC_API_KEY
          ? env.ANTHROPIC_AUTH_TOKEN
          : undefined
    return {
      autoload: Boolean(authToken),
      ...(authToken
        ? {
            credentialSource: auth
              ? { kind: "saved_auth" as const }
              : { kind: "process_env" as const, envVar: "ANTHROPIC_AUTH_TOKEN" },
            options: { authToken },
          }
        : {}),
    }
  },
  azure: async (provider, { env }) => {
    const auth = await Auth.get(provider.id)
    const resourceName = [
      provider.options?.resourceName,
      auth?.type === "api" || auth?.type === "external" ? auth.metadata?.resourceName : undefined,
      env["AZURE_RESOURCE_NAME"],
      env["AZURE_COGNITIVE_SERVICES_RESOURCE_NAME"],
    ].find((value) => typeof value === "string" && value.trim() !== "")
    const fallbackEnvKey = !auth && !provider.key ? env["AZURE_COGNITIVE_SERVICES_API_KEY"] : undefined
    if (!resourceName && !provider.options?.baseURL && (auth || provider.key)) {
      throw new Error("Azure requires a resource name or base URL")
    }
    return {
      autoload: Boolean(fallbackEnvKey),
      credentialSource: fallbackEnvKey
        ? { kind: "process_env", envVar: "AZURE_COGNITIVE_SERVICES_API_KEY" }
        : undefined,
      options: {
        resourceName,
        ...(fallbackEnvKey ? { apiKey: fallbackEnvKey } : {}),
      },
    }
  },
  "azure-cognitive-services": async (_, { env }) => {
    const resourceName = env["AZURE_COGNITIVE_SERVICES_RESOURCE_NAME"]
    return {
      autoload: false,
      options: {
        baseURL: resourceName ? `https://${resourceName}.cognitiveservices.azure.com/openai` : undefined,
      },
    }
  },
  "amazon-bedrock": async (_input, context) => {
    const { config, env } = context
    const providerConfig = config.provider?.["amazon-bedrock"]

    const auth = await Auth.get("amazon-bedrock")

    const configRegion = providerConfig?.options?.region
    const authRegion = auth?.type === "external" || auth?.type === "api" ? auth.metadata?.region : undefined
    const envRegion = env["AWS_REGION"] ?? env["AWS_DEFAULT_REGION"]
    const defaultRegion = configRegion ?? authRegion ?? envRegion ?? "us-east-1"

    const configProfile = providerConfig?.options?.profile
    const authProfile = auth?.type === "external" || auth?.type === "api" ? auth.metadata?.profile : undefined
    const envProfile = env["AWS_PROFILE"]
    const profile = configProfile ?? authProfile ?? envProfile

    const awsAccessKeyId = env["AWS_ACCESS_KEY_ID"]

    const envToken = env.AWS_BEARER_TOKEN_BEDROCK
    const awsBearerToken = envToken || (auth?.type === "api" ? auth.key : undefined)

    const awsWebIdentityTokenFile = env["AWS_WEB_IDENTITY_TOKEN_FILE"]

    const containerCreds = Boolean(env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI || env.AWS_CONTAINER_CREDENTIALS_FULL_URI)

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
        : awsBearerToken || (!configProfile && authProfile)
          ? { kind: "saved_auth" }
          : configProfile
            ? { kind: "provider_config" }
            : { kind: "provider_loader" },
      options: { ...providerOptions },
      modelID(modelID: string, options) {
        const crossRegionPrefixes = ["global.", "us.", "eu.", "jp.", "apac.", "au."]
        if (crossRegionPrefixes.some((prefix) => modelID.startsWith(prefix))) {
          return modelID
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

        return modelID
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
  nvidia: async (_provider, { config }) => {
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
  "google-vertex": async (provider, { env }) => {
    const auth = await Auth.get(provider.id)
    const authMeta = auth?.type === "external" || auth?.type === "api" ? auth.metadata : undefined
    const expressApiKey = (auth?.type === "api" ? auth.key : undefined) ?? env["GOOGLE_VERTEX_API_KEY"]

    const { project, location } = resolveGoogleVertex(provider.options, "global", authMeta, env)

    if (expressApiKey) {
      return {
        autoload: true,
        credentialSource:
          auth?.type === "api" ? { kind: "saved_auth" } : { kind: "process_env", envVar: "GOOGLE_VERTEX_API_KEY" },
        options: {
          apiKey: expressApiKey,
          ...(project ? { project } : {}),
          location,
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
      },
    }
  },
  "google-vertex-anthropic": async (provider, { env }) => {
    const auth = (await Auth.get(provider.id)) ?? (await Auth.get("google-vertex"))
    const authMeta = auth?.type === "external" || auth?.type === "api" ? auth.metadata : undefined
    const { project, location } = resolveGoogleVertex(provider.options, "global", authMeta, env)
    const autoload = Boolean(project)
    if (!autoload) return { autoload: false }
    return {
      autoload: true,
      options: {
        project,
        location,
        baseURL: googleVertexAnthropicBaseURL(project, location),
      },
    }
  },
  "sap-ai-core": async (_, { env }) => {
    const auth = await Auth.get("sap-ai-core")
    const envKey = env.AICORE_SERVICE_KEY
    const envServiceKey = envKey || (auth?.type === "api" ? auth.key : undefined)
    const deploymentId = env.AICORE_DEPLOYMENT_ID
    const resourceGroup = env.AICORE_RESOURCE_GROUP

    return {
      autoload: !!envServiceKey,
      credentialSource: envKey
        ? { kind: "process_env", envVar: "AICORE_SERVICE_KEY" }
        : envServiceKey
          ? { kind: "saved_auth" }
          : undefined,
      options: envServiceKey ? { apiKey: envServiceKey, deploymentId, resourceGroup } : {},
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
  gitlab: async (input, { config, env }) => {
    const auth = await Auth.get(input.id)
    const instanceUrl =
      (auth?.type === "oauth" ? auth.enterpriseUrl : auth?.type === "api" ? auth.metadata?.instanceUrl : undefined) ||
      env["GITLAB_INSTANCE_URL"] ||
      "https://gitlab.com"
    const savedKey = auth?.type === "api" ? auth.key : undefined
    const apiKey = auth?.type === "oauth" ? undefined : (savedKey ?? env["GITLAB_TOKEN"])

    const providerConfig = config.provider?.["gitlab"]

    const aiGatewayHeaders = {
      "User-Agent": `opencorvus/${Installation.VERSION} gitlab-ai-provider/${GITLAB_PROVIDER_VERSION} (${os.platform()} ${os.release()}; ${os.arch()})`,
      ...(providerConfig?.options?.aiGatewayHeaders || {}),
    }

    return {
      autoload: !!apiKey,
      credentialSource:
        savedKey !== undefined
          ? { kind: "saved_auth" }
          : apiKey
            ? { kind: "process_env", envVar: "GITLAB_TOKEN" }
            : undefined,
      options: {
        instanceUrl,
        ...(apiKey ? { apiKey } : {}),
        aiGatewayHeaders,
        featureFlags: {
          duo_agent_platform_agentic_chat: true,
          duo_agent_platform: true,
          ...(providerConfig?.options?.featureFlags || {}),
        },
      },
    }
  },
  "cloudflare-workers-ai": async (input, { env }) => {
    if (input.options?.baseURL) return { autoload: false }

    const auth = await Auth.get(input.id)
    const accountId = env["CLOUDFLARE_ACCOUNT_ID"] || (auth?.type === "api" ? auth.metadata?.accountId : undefined)
    if (!accountId) {
      if (auth) throw new Error("Cloudflare Workers AI requires an account ID")
      return { autoload: false }
    }

    const environment = environmentCredential(
      env,
      "CLOUDFLARE_API_KEY",
      "CLOUDFLARE_WORKERS_AI_TOKEN",
      "CLOUDFLARE_API_TOKEN",
    )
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
    }
  },
  "cloudflare-ai-gateway": async (input, { env }) => {
    const auth = await Auth.get(input.id)
    const accountId =
      input.options.accountId ??
      env["CLOUDFLARE_ACCOUNT_ID"] ??
      (auth?.type === "api" ? auth.metadata?.accountId : undefined)
    const gateway =
      input.options.gatewayId ??
      env["CLOUDFLARE_GATEWAY_ID"] ??
      (auth?.type === "api" ? auth.metadata?.gatewayId : undefined)

    const environment = environmentCredential(env, "CLOUDFLARE_API_TOKEN", "CF_AIG_TOKEN")
    const apiKey = input.options.apiKey ?? environment?.value ?? (auth?.type === "api" ? auth.key : undefined)
    if (!apiKey && accountId && gateway) {
      throw new Error(
        "CLOUDFLARE_API_TOKEN (or CF_AIG_TOKEN) is required for Cloudflare AI Gateway. " +
          "Set it via environment variable or run `opencorvus auth cloudflare-ai-gateway`.",
      )
    }
    if (!apiKey) return { autoload: false }
    if (!input.options.baseURL && (!accountId || !gateway))
      throw new Error("Cloudflare AI Gateway requires account and gateway IDs")
    const headers: Record<string, string> = gateway ? { "cf-aig-gateway-id": gateway } : {}
    for (const [name, value] of Object.entries({
      "cf-aig-metadata": input.options.metadata,
      "cf-aig-cache-ttl": input.options.cacheTtl,
      "cf-aig-cache-key": input.options.cacheKey,
      "cf-aig-skip-cache": input.options.skipCache,
      "cf-aig-collect-log": input.options.collectLog,
    })) {
      if (value !== undefined) headers[name] = typeof value === "string" ? value : JSON.stringify(value)
    }
    return {
      autoload: true,
      credentialSource: environment?.source ?? { kind: "saved_auth" },
      options: {
        apiKey,
        headers,
        baseURL:
          input.options.baseURL ??
          `https://gateway.ai.cloudflare.com/v1/${encodeURIComponent(accountId)}/${encodeURIComponent(gateway)}/compat`,
      },
    }
  },
  "snowflake-cortex": async (input, { config, env }) => {
    const auth = await Auth.get(input.id)
    const account =
      env["SNOWFLAKE_ACCOUNT"] ??
      (auth?.type === "api" ? auth.metadata?.account : undefined) ??
      (auth?.type === "oauth" ? auth.accountId : undefined) ??
      input.options?.account
    const environment = environmentCredential(env, "SNOWFLAKE_CORTEX_TOKEN", "SNOWFLAKE_CORTEX_PAT")
    const environmentToken = environment?.value
    const apiKeyToken = auth?.type === "api" ? auth.key : undefined
    const oauthToken = auth?.type === "oauth" ? auth.access : undefined
    const configToken = input.options?.token ?? input.options?.apiKey
    const token = environmentToken ?? apiKeyToken ?? oauthToken ?? configToken

    if (!account || !token) {
      if (auth || token) throw new Error("Snowflake Cortex requires an account and credential")
      return { autoload: false }
    }

    const options = {
      baseURL: `https://${account}.snowflakecomputing.com/api/v2/cortex/v1`,
      ...(oauthToken ? {} : { apiKey: token }),
    }

    return {
      autoload: Boolean(config.provider?.["snowflake-cortex"]),
      credentialSource:
        environment?.source ??
        (apiKeyToken !== undefined || oauthToken !== undefined ? { kind: "saved_auth" } : { kind: "provider_config" }),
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
