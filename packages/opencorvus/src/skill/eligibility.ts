import { missingSkillTools } from "./required-tools"
import type { SessionAgentRuntime } from "@/agent/session-agent-runtime"
import { CapabilityRules } from "@/capability/rules"
import type { Skill } from "./skill"
import { SkillPlatform } from "./platform"
import { parseStrictExpirationTimestamp } from "./definition"
import type { SkillManager } from "./manager"

export function recommendedPolicy(trust: SkillManager.Installed["trust"]): CapabilityRules.Action {
  return trust === "builtin" ? "allow" : "deny"
}

// Only automatic ecosystem discovery requires an opt-in. Explicit sources
// keep their normal assignment defaults. A resolved inventory entry carries
// the operator's decision even when a caller has no policy table of its own.
export function skillAdmission(
  skill: Pick<Skill.Info, "name" | "external_ecosystem"> & Partial<Pick<SkillManager.Installed, "policy" | "recommended_policy">>,
  rules: CapabilityRules.Ruleset,
): CapabilityRules.Action {
  const defaultAction = skill.policy ?? (skill.external_ecosystem !== undefined
    ? skill.recommended_policy ?? recommendedPolicy("external")
    : "allow")
  return CapabilityRules.evaluate("skill", skill.name, [{ permission: "skill", pattern: "*", action: defaultAction }], rules).action
}

export type SkillDisabledReason =
  | "skill_tool_unavailable"
  | "permission_denied"
  | "platform_incompatible"
  | "missing_required_tool"

/** An undeclared dependency list is advisory. Admission remains policy-owned. */
export function skillPrerequisiteWarnings(skill: Pick<Skill.Info, "name" | "external_ecosystem" | "required_tools">) {
  if (!skill.external_ecosystem || skill.required_tools.length > 0) return []
  return [{
    code: "undeclared_external_prerequisites" as const,
    skillName: skill.name,
    ecosystem: skill.external_ecosystem,
  }]
}

class SkillProjectionContractError extends Error {
  readonly code: "skill_loader_unprojected" | "skill_required_tool_unprojected"
  constructor(
    readonly capabilityRef: string,
    readonly toolID: string,
    context: string,
  ) {
    super(
      `${context}: Skill ${capabilityRef} requires projected Tool ${toolID}. Declare its exact capability within the runtime template's supported surface.`,
    )
    this.name = "SkillProjectionContractError"
    this.code = toolID === "skill" ? "skill_loader_unprojected" : "skill_required_tool_unprojected"
  }
}

export function assertSkillProjectionExecutable(input: {
  capabilityRef: string
  requiredTools: readonly string[]
  projectedToolIDs: ReadonlySet<string>
  context: string
}): void {
  for (const toolID of missingSkillTools(["skill", ...input.requiredTools], input.projectedToolIDs)) {
    throw new SkillProjectionContractError(input.capabilityRef, toolID, input.context)
  }
}

export function skillLoaderAvailable(input: {
  runtime: SessionAgentRuntime
  toolID: "skill" | "mission_skill"
  allowedToolIDs: ReadonlySet<string>
  availableToolNames?: ReadonlySet<string>
}): boolean {
  if (!input.allowedToolIDs.has(input.toolID)) return false
  if (input.availableToolNames && !input.availableToolNames.has(input.toolID)) return false
  return !CapabilityRules.disabled([input.toolID], input.runtime.permission).has(input.toolID)
}

export function skillDisabledReason(input: {
  skill: Skill.Info
  now?: number
  runtime: SessionAgentRuntime
  allowedToolIDs: ReadonlySet<string>
  toolAvailable: boolean
  availableToolNames?: ReadonlySet<string>
  skillPolicy?: Record<string, CapabilityRules.Action>
}): SkillDisabledReason | undefined {
  // The public mount contract reports time-limited grants as permission denials.
  if (input.skill.expires_at !== undefined) {
    const deadline = parseStrictExpirationTimestamp(input.skill.expires_at)
    if (Number.isNaN(deadline) || deadline <= (input.now ?? Date.now())) return "permission_denied"
  }
  if (!input.toolAvailable) return "skill_tool_unavailable"
  if (skillAdmission(input.skill, CapabilityRules.fromConfig({ skill: input.skillPolicy ?? {} })) === "deny") {
    return "permission_denied"
  }
  if (CapabilityRules.evaluate("skill", input.skill.name, input.runtime.permission).action === "deny") {
    return "permission_denied"
  }
  if (!SkillPlatform.supports(input.skill.platforms)) {
    return "platform_incompatible"
  }
  for (const toolID of input.skill.required_tools) {
    if (!input.allowedToolIDs.has(toolID)) return "missing_required_tool"
    if (input.availableToolNames && !input.availableToolNames.has(toolID)) return "missing_required_tool"
    if (CapabilityRules.disabled([toolID], input.runtime.permission).has(toolID)) {
      return "missing_required_tool"
    }
  }
  return undefined
}
