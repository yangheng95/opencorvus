import type { Plugin as PluginInstance, PluginInput, Hooks } from "@opencorvus-ai/plugin"
import { CodexAuthPlugin } from "../openai/codex"
import { GoogleAIPlanAuthPlugin, GoogleApiAuthPlugin } from "../google-ai-plan"
import { AmazonBedrockAuthPlugin } from "../amazon-bedrock"
import { GoogleVertexAuthPlugin, GoogleVertexAnthropicAuthPlugin } from "../google-vertex"
import { CopilotAuthPlugin } from "../github-copilot/copilot"
import { GitlabAuthPlugin } from "../gitlab"
import { PoeAuthPlugin } from "../poe"
import { LiteLLMAuthPlugin } from "../litellm"
import { KongAuthPlugin } from "../kong"
import { PortkeyAuthPlugin } from "../portkey"
import { CloudflareWorkersAuthPlugin, CloudflareAIGatewayAuthPlugin } from "../cloudflare"
import { AzureAuthPlugin } from "../azure"
import { DigitalOceanAuthPlugin } from "../digitalocean"
import { SnowflakeCortexAuthPlugin } from "../snowflake-cortex"
import { XaiAuthPlugin } from "../xai"
import { ProviderCredentialExchange } from "@/provider/credential-exchange"
import { Auth } from "@/auth"
import { MessageStore } from "@/session/message-store"
import { Session } from "@/session"
import { lazy } from "@opencorvus-ai/util/lazy"
import { IN_PROCESS_BASE_URL } from "@/server/in-process-client"
import { supervisedHostProcessFacade } from "@/util/process-facade"
import { emptyResources, pluginFailure } from "./resources"

// Built-in plugins that are directly imported (not installed from npm).
export const INTERNAL_PLUGINS: PluginInstance[] = [
  CodexAuthPlugin,
  GoogleAIPlanAuthPlugin,
  GoogleApiAuthPlugin,
  AmazonBedrockAuthPlugin,
  GoogleVertexAuthPlugin,
  GoogleVertexAnthropicAuthPlugin,
  CopilotAuthPlugin,
  GitlabAuthPlugin,
  PoeAuthPlugin,
  LiteLLMAuthPlugin,
  KongAuthPlugin,
  PortkeyAuthPlugin,
  CloudflareWorkersAuthPlugin,
  CloudflareAIGatewayAuthPlugin,
  AzureAuthPlugin,
  DigitalOceanAuthPlugin,
  SnowflakeCortexAuthPlugin,
  XaiAuthPlugin,
]

export const credentials: PluginInput["credentials"] = {
  refresh: ProviderCredentialExchange.refreshCredential,
  updateApiMetadata: (input) => Auth.updateApiMetadata(input.providerID, input.generation, input.patch),
}

export const sessions: PluginInput["sessions"] = {
  async message(input) {
    return MessageStore.get(input)
  },
  async get(input) {
    return Session.get(input.sessionID)
  },
}

const unavailableSessions: PluginInput["sessions"] = {
  async message() {
    throw new Error("Session facts are unavailable while loading global Provider auth hooks")
  },
  async get() {
    throw new Error("Session facts are unavailable while loading global Provider auth hooks")
  },
}

type GlobalProviderPluginInput = Pick<PluginInput, "credentials" | "sessions" | "serverUrl" | "process" | "resources">

export const globalProviderHooks = lazy(async () => {
  const hooks: Hooks[] = []
  for (const plugin of INTERNAL_PLUGINS) {
    const specifier = `internal:${plugin.name || "anonymous"}`
    try {
      const input: GlobalProviderPluginInput = {
        credentials,
        sessions: unavailableSessions,
        serverUrl: new URL(IN_PROCESS_BASE_URL),
        process: supervisedHostProcessFacade(`plugin:${specifier}`, false),
        resources: emptyResources(),
      }
      const hook = await (plugin as unknown as (input: GlobalProviderPluginInput) => Promise<Hooks>)(input)
      if (hook.auth) hooks.push(hook)
    } catch (cause) {
      throw pluginFailure("global Provider hook initialization", specifier, cause)
    }
  }
  return hooks
})
