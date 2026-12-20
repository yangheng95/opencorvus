import { AgentRoleContract, type AgentRoleID } from "@/agent/role-contract"
import type { Config } from "./config"
import { EffectiveGenome } from "@/rsi/effective-genome"
import { FactoryGenomeAssets } from "@/rsi/factory-assets"

type PromptAsset = { path: string; compose?: (content: string) => string } | { fixed: string }

export function factoryPrompt(asset: PromptAsset) {
  if ("fixed" in asset) return asset.fixed
  const text = FactoryGenomeAssets.get(asset.path)
  if (text === undefined) throw new Error("Unknown factory prompt " + asset.path)
  return asset.compose?.(text) ?? text
}

export function resolvePrompt(
  config: Config.Info,
  key: AgentRoleID | "core_header",
  asset: PromptAsset,
  options?: Parameters<typeof EffectiveGenome.resolvePrompt>[1],
) {
  const factory = factoryPrompt(asset)
  // resolveText is the source-bearing primitive behind EffectiveGenome.resolvePrompt.
  const resolved =
    "fixed" in asset
      ? { content: factory, source: "factory" as const }
      : EffectiveGenome.resolveText(asset.path, options)
  const genome = "fixed" in asset ? factory : (asset.compose?.(resolved.content) ?? resolved.content)
  const mode = key === "core_header" ? "override" : AgentRoleContract.promptMode(key)
  const value = key === "core_header" ? config.prompt?.core_header : config.agent?.[key]?.prompt
  if (mode === "append" && value !== undefined)
    throw new Error(`config.agent.${key}.prompt is invalid for append-mode agents; use prompt_append`)
  const append =
    mode === "append" && key !== "core_header" ? (config.agent?.[key]?.prompt_append ?? undefined) : undefined
  const configured = mode === "override" ? (value ?? null) : (append ?? null)
  const prompt = mode === "override" ? (configured ?? genome) : genome
  return {
    runtime: { prompt, ...(append !== undefined && { promptAppend: append }) },
    default_prompt: factory,
    genome_prompt: genome,
    genome_source: resolved.source,
    configured_prompt: configured,
    editable_prompt: mode === "append" ? (append ?? "") : prompt,
    effective_prompt: append ? [prompt, append].join("\n") : prompt,
    source: configured === null ? resolved.source : ("config" as const),
  }
}

export function resolveCoreHeader(config: Config.Info, options?: Parameters<typeof EffectiveGenome.resolvePrompt>[1]) {
  return resolvePrompt(config, "core_header", { path: "prompts/system.txt" }, options)
}
