import { Config } from "@/config/config"
import { Skill } from "@/skill/skill"
import {
  defaultMcpPromptProviderName as defaultMcpPromptProviderNameFromRef,
  defaultMcpResourceProviderName as defaultMcpResourceProviderNameFromRef,
  defaultMcpToolProviderName as defaultMcpToolProviderNameFromRef,
  defaultToolNameFromRef as defaultToolNameFromCapabilityRef,
  defaultToolProviderName as defaultToolProviderNameFromRef,
  packageMcpPromptProviderName as packageMcpPromptProviderNameFromRef,
  packageMcpResourceProviderName as packageMcpResourceProviderNameFromRef,
  packageMcpToolProviderName as packageMcpToolProviderNameFromRef,
  packageToolProviderName as packageToolProviderNameFromRef,
} from "../provider-names"
import { canonicalStringSet, compareCanonicalStrings, textSHA256 } from "../projection-hash"
import { ExpertSquadRegistry } from "../registry"
import {
  type ProductionSkillGrant,
  type ResolvedProviderRef,
  type ResolvedPackageTool,
  type ResolvedPackageMcpRef,
} from "./contract"

export const packageToolProviderName = packageToolProviderNameFromRef

export const packageMcpToolProviderName = packageMcpToolProviderNameFromRef

export const packageMcpPromptProviderName = packageMcpPromptProviderNameFromRef

export const packageMcpResourceProviderName = packageMcpResourceProviderNameFromRef

export const defaultToolProviderName = defaultToolProviderNameFromRef

export const defaultMcpToolProviderName = defaultMcpToolProviderNameFromRef

export const defaultMcpPromptProviderName = defaultMcpPromptProviderNameFromRef

export const defaultMcpResourceProviderName = defaultMcpResourceProviderNameFromRef

export const defaultToolRuntimeName = defaultToolNameFromCapabilityRef

export const defaultToolNameFromRef = defaultToolRuntimeName

function contentDigest(content: string | undefined): string | null {
  return content === undefined ? null : textSHA256(content)
}

function canonicalAutoDetect(autoDetect: Skill.Info["auto_detect"]): unknown {
  if (!autoDetect) return null
  const signals = autoDetect.task_signals
  return {
    files: autoDetect.files ? canonicalStringSet(autoDetect.files, "skill.auto_detect.files") : [],
    deps: autoDetect.deps ? canonicalStringSet(autoDetect.deps, "skill.auto_detect.deps") : [],
    task_signals: signals
      ? {
          has_attachment_image: signals.has_attachment_image ?? null,
          request_contains_url: signals.request_contains_url ?? null,
          package_has_script: signals.package_has_script
            ? canonicalStringSet(signals.package_has_script, "skill.auto_detect.task_signals.package_has_script")
            : [],
          request_text_any: signals.request_text_any
            ? canonicalStringSet(signals.request_text_any, "skill.auto_detect.task_signals.request_text_any")
            : [],
        }
      : null,
  }
}

function canonicalSkillDefinition(skill: Skill.Info) {
  return {
    name: skill.name,
    description: skill.description,
    content_sha256: textSHA256(skill.content),
    platforms: canonicalStringSet(skill.platforms, `skill ${skill.name}.platforms`),
    builtin: skill.builtin,
    auto_detect: canonicalAutoDetect(skill.auto_detect),
    priority: skill.priority,
    required_tools: canonicalStringSet(skill.required_tools, `skill ${skill.name}.required_tools`),
    expires_at: skill.expires_at ?? null,
  }
}

export function canonicalProductionSkillGrant(grant: ProductionSkillGrant) {
  return {
    source: grant.source,
    ref: grant.ref,
    agent_ids: canonicalStringSet(grant.agentIDs, `production skill ${grant.ref}.agentIDs`),
    definition: canonicalSkillDefinition(grant.skill),
    package_snapshot: grant.source === "package" ? grant.snapshot : null,
  }
}

function canonicalProviderRefs(entries: readonly ResolvedProviderRef[], context: string) {
  return [...entries]
    .map((entry) => ({ ref: entry.ref, provider_name: entry.providerName }))
    .sort(
      (left, right) =>
        compareCanonicalStrings(left.ref, right.ref) ||
        compareCanonicalStrings(left.provider_name, right.provider_name),
    )
    .map((entry, index, all) => {
      if (index > 0 && all[index - 1]!.ref === entry.ref) throw new Error(`${context} repeats ref ${entry.ref}`)
      return entry
    })
}

function canonicalPackageTools(entries: readonly ResolvedPackageTool[]) {
  return [...entries]
    .map((entry) => ({ ref: entry.ref, provider_name: entry.providerName, snapshot: entry.prepared.snapshot }))
    .sort((left, right) => compareCanonicalStrings(left.ref, right.ref))
}

function canonicalPackageMcpRefs(entries: readonly ResolvedPackageMcpRef[]) {
  return [...entries]
    .map((entry) => ({
      ref: entry.ref,
      provider_name: entry.providerName,
      declaration_snapshot: entry.prepared.declaration.snapshot,
    }))
    .sort((left, right) => compareCanonicalStrings(left.ref, right.ref))
}

export function capabilityProjectionPayload(input: {
  expertSquadID: string
  agentID: string
  baseRole: string
  sessionKind: string
  dispatchAdapterID: string | null
  runtimeTemplateABIVersion: number | null
  dispatchAdapterABIVersion: number | null
  corePromptSeed: string | undefined
  templateRuntimeOverride?: unknown
  projectedAgentRuntimeOverride?: unknown
  label: string | null
  description: string | null
  promptOverlay: string | undefined
  readmeContent: string | undefined
  builtInToolIDs: string[]
  defaultTools: ResolvedProviderRef[]
  packageTools: ResolvedPackageTool[]
  defaultMcpTools: ResolvedProviderRef[]
  defaultMcpPrompts: ResolvedProviderRef[]
  defaultMcpResources: ResolvedProviderRef[]
  defaultMcpServers: Record<string, Config.Mcp>
  packageMcpTools: ResolvedPackageMcpRef[]
  packageMcpPrompts: ResolvedPackageMcpRef[]
  packageMcpResources: ResolvedPackageMcpRef[]
  productionSkills: ProductionSkillGrant[]
  globalMcpTimeout: number | undefined
  virtualWorkflows: ExpertSquadRegistry.VirtualWorkflows | null
}) {
  return {
    expert_squad_id: input.expertSquadID,
    agent_id: input.agentID,
    base_role: input.baseRole,
    session_kind: input.sessionKind,
    dispatch_adapter_id: input.dispatchAdapterID,
    runtime_template_abi_version: input.runtimeTemplateABIVersion,
    dispatch_adapter_abi_version: input.dispatchAdapterABIVersion,
    core_prompt_sha256: contentDigest(input.corePromptSeed),
    template_runtime_override: input.templateRuntimeOverride ?? null,
    projected_agent_runtime_override: input.projectedAgentRuntimeOverride ?? null,
    label: input.label,
    description: input.description,
    prompt_sha256: contentDigest(input.promptOverlay),
    readme_sha256: contentDigest(input.readmeContent),
    projected_tool_ids: canonicalStringSet(input.builtInToolIDs, `${input.agentID}.builtInToolIDs`),
    default_tools: canonicalProviderRefs(input.defaultTools, `${input.agentID}.defaultTools`),
    package_tools: canonicalPackageTools(input.packageTools),
    default_mcp_tools: canonicalProviderRefs(input.defaultMcpTools, `${input.agentID}.defaultMcpTools`),
    default_mcp_prompts: canonicalProviderRefs(input.defaultMcpPrompts, `${input.agentID}.defaultMcpPrompts`),
    default_mcp_resources: canonicalProviderRefs(input.defaultMcpResources, `${input.agentID}.defaultMcpResources`),
    default_mcp_servers: input.defaultMcpServers,
    package_mcp_tools: canonicalPackageMcpRefs(input.packageMcpTools),
    package_mcp_prompts: canonicalPackageMcpRefs(input.packageMcpPrompts),
    package_mcp_resources: canonicalPackageMcpRefs(input.packageMcpResources),
    production_skills: [...input.productionSkills]
      .map(canonicalProductionSkillGrant)
      .sort((left, right) => compareCanonicalStrings(left.ref, right.ref)),
    global_mcp_timeout: input.globalMcpTimeout ?? null,
    virtual_workflows: input.virtualWorkflows,
  }
}
