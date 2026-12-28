import z from "zod"
import { Config } from "./config"
import { HelperAgentRegistry } from "@/agent/helper-agent-registry"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { AgentRoleContract } from "@/agent/role-contract"
import { PromptProfile } from "@/agent/prompt-profile"
import { RsiAssetFileEntrySchema } from "@/rsi/contracts/inventory"
import { resolveCoreHeader } from "./prompt-resolution"

export namespace PromptCatalog {
  const genomeSource = RsiAssetFileEntrySchema.shape.effectiveSource
  export const EntrySchema = z
    .object({
      scope: z.enum(["system", "agent"]),
      key: z.string(),
      label: z.string(),
      group: z.string(),
      prompt: z.string(),
      editable_prompt: z.string(),
      effective_prompt: z.string(),
      active_profile: z.string(),
      profile_prompt: z.string().nullable(),
      configured_prompt: z.string().nullable(),
      default_prompt: z.string(),
      genome_prompt: z.string(),
      genome_source: genomeSource,
      source: z.enum([...genomeSource.options, "config"]),
      inherits_core: z.boolean(),
      prompt_mode: z.enum(["override", "append"]),
      description: z.string().optional(),
    })
    .meta({ ref: "PromptCatalogEntry" })
  export type Entry = z.infer<typeof EntrySchema>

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
