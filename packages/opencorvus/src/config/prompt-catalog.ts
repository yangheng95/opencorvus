import { Config } from "./config"
import { HelperAgentRegistry } from "@/agent/helper-agent-registry"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { AgentRoleContract } from "@/agent/role-contract"
import { PromptProfile } from "@/agent/prompt-profile"
import { resolveCoreHeader } from "./prompt-resolution"

export namespace PromptCatalog {
  export interface Entry {
    scope: "system" | "agent"
    key: string
    label: string
    group: string
    prompt: string
    editable_prompt: string
    effective_prompt: string
    active_profile: string
    profile_prompt: string | null
    configured_prompt: string | null
    default_prompt: string
    genome_prompt: string
    genome_source: ReturnType<typeof resolveCoreHeader>["genome_source"]
    source: ReturnType<typeof resolveCoreHeader>["source"]
    inherits_core: boolean
    prompt_mode: "override" | "append"
    description?: string
  }

  export interface ListInput {
    config?: Config.Info
  }

  export async function list(input: ListInput = {}): Promise<Entry[]> {
    const cfg = input.config ?? (await Config.get())
    const active_profile = PromptProfile.activeID(cfg)
    const { runtime: _, ...core } = resolveCoreHeader(cfg)
    const entries: Entry[] = [
      {
        scope: "system",
        key: "core_header",
        label: "System Prompt",
        group: "core",
        ...core,
        prompt: core.editable_prompt,
        active_profile,
        profile_prompt: null,
        inherits_core: false,
        prompt_mode: "override",
        description: "Unified system prompt applied to all models",
      },
    ]
    for (const key of [...PrimaryAssistantRegistry.ids, ...HelperAgentRegistry.ids]) {
      const contract = AgentRoleContract.get(key)
      const mode = contract.promptConfigMode
      if (!contract.promptEditable || mode === "none") continue
      const primary = PrimaryAssistantRegistry.isID(key)
      const resolution = primary ? PrimaryAssistantRegistry.prompt(key, cfg) : HelperAgentRegistry.prompt(key, cfg)
      if (!resolution) throw new Error(`Editable native prompt ${key} has no registry-owned default`)
      const { runtime, ...fields } = resolution
      entries.push({
        scope: "agent",
        key,
        label: key,
        group: primary ? "primary_agent" : "hidden_agent",
        ...fields,
        prompt: fields.editable_prompt,
        active_profile,
        profile_prompt: null,
        inherits_core: PrimaryAssistantRegistry.usesUniversalCore(key) || !runtime.prompt,
        prompt_mode: mode,
        description: cfg.agent?.[key]?.description ?? contract.description,
      })
    }
    return entries
  }
}
