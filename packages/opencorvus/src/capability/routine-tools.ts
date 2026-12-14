import type { CapabilityRef } from "@opencorvus-ai/util/capability-ref"
import {
  AgentRoleContract,
  CLI_MINIMAL_CORE_ROUTINE_TOOL_IDS,
  CONVERSATION_CHAT_CORE_ROUTINE_TOOL_IDS,
  CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS,
  CONVERSATION_WORK_CORE_ROUTINE_TOOL_IDS,
} from "@/agent/role-contract"
import { resolveRuntimeProfile, type RuntimeProfile, type RuntimeProfileToolSurface } from "@/runtime/extension-host"
import { harnessGrantedRefs, type HarnessGrantSet, type HarnessProjection } from "./harness-projection"
import { capabilityRecoveryGuidance } from "./recovery-guidance"

export {
  CLI_MINIMAL_CORE_ROUTINE_TOOL_IDS,
  CONVERSATION_CHAT_CORE_ROUTINE_TOOL_IDS,
  CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS,
  CONVERSATION_WORK_CORE_ROUTINE_TOOL_IDS,
}

export type RoutineEditToolModelHint = {
  readonly id: string
  readonly providerID?: string
  readonly family?: string
  readonly api?: { readonly id?: string }
  readonly options?: Readonly<Record<string, unknown>>
}

/**
 * Select the single primary file-editing primitive for Revision 0 based on
 * explicit model metadata override (`options.preferred_edit_tool`) or model
 * family:
 * - Explicit `model.options.preferred_edit_tool` (`"apply_patch"` | `"edit"`) wins.
 * - OpenAI GPT-4.1 / GPT-5+ / Codex / o1 / o3+ (excluding gpt-4o / gpt-4-turbo / oss) -> `apply_patch`
 * - Claude / DeepSeek / Gemini / Qwen / all other models -> `edit`
 *
 * The secondary edit tool remains authorized in the role's harness grants and is
 * indexed in zero-schema `deferredRoutineToolNames` for 1-step on-demand reveal.
 */
export function preferredPrimaryEditToolForModel(model: RoutineEditToolModelHint): "apply_patch" | "edit" {
  const explicit = model.options?.preferred_edit_tool
  if (explicit === "apply_patch" || explicit === "edit") {
    return explicit
  }
  const raw = `${model.api?.id || model.id}`.toLowerCase()
  const stripped = raw.includes("/") ? raw.slice(raw.lastIndexOf("/") + 1) : raw
  const family = (model.family ?? "").toLowerCase()
  if (stripped.includes("oss") || stripped.startsWith("gpt-4o") || stripped.startsWith("gpt-4-turbo")) {
    return "edit"
  }
  const matchesApplyPatchFamily = (name: string) =>
    name.includes("codex") ||
    /^gpt-(?:4\.1|[5-9]|\d{2,})(?:$|[.\-_])/.test(name) ||
    /^o(?:1|[3-9]|\d{2,})(?:$|[.\-_])/.test(name)
  if (matchesApplyPatchFamily(stripped) || (family.length > 0 && matchesApplyPatchFamily(family))) {
    return "apply_patch"
  }
  return "edit"
}

function conversationRoutineAllowlist(
  agentID: string | undefined,
  toolSurface: Readonly<RuntimeProfileToolSurface>,
): ReadonlySet<string> | undefined {
  if (!agentID) return undefined
  const declared = AgentRoleContract.tryGet(agentID)?.routineCoreTools
  if (!declared) return undefined
  let result: Set<string>
  if (toolSurface.mode === "core-minimal") {
    result = new Set([...declared].filter((toolID) => CLI_MINIMAL_CORE_ROUTINE_TOOL_IDS.has(toolID)))
  } else if (toolSurface.mode === "allowlist") {
    const allowed = new Set(toolSurface.allowlist ?? [])
    result = new Set([...declared].filter((toolID) => allowed.has(toolID)))
  } else {
    result = new Set(declared)
  }
  for (const toolID of toolSurface.includeTools ?? []) {
    result.add(toolID)
  }
  for (const toolID of toolSurface.excludeTools ?? []) {
    result.delete(toolID)
  }
  return result
}

export function routineToolRefs(input: {
  harness: HarnessGrantSet | HarnessProjection
  visibleToolIDs: readonly string[]
  model?: RoutineEditToolModelHint
  runtimeProfile?: RuntimeProfile
}): CapabilityRef[] {
  const visible = new Set(input.visibleToolIDs)
  const effectiveProfile = input.runtimeProfile ?? resolveRuntimeProfile()
  const allowlist =
    input.harness.context.kind === "conversation"
      ? conversationRoutineAllowlist(input.harness.context.agent_id, effectiveProfile.toolSurface)
      : undefined
  const candidates = harnessGrantedRefs(input.harness, "execute").filter(
    (ref) =>
      ref.kind === "tool" &&
      ref.source === "platform" &&
      visible.has(ref.local_ref) &&
      (ref.owner_ref.startsWith("dispatch-stage:") ||
        (ref.owner_ref === "tool-registry" && (!allowlist || allowlist.has(ref.local_ref))) ||
        ref.owner_ref.startsWith("runtime-projection:")),
  )
  let filtered = candidates
  if (input.model && input.harness.context.kind === "conversation") {
    const hasApplyPatch = candidates.some(
      (ref) => ref.owner_ref === "tool-registry" && ref.local_ref === "apply_patch",
    )
    const hasEdit = candidates.some((ref) => ref.owner_ref === "tool-registry" && ref.local_ref === "edit")
    if (hasApplyPatch && hasEdit) {
      const preferred = preferredPrimaryEditToolForModel(input.model)
      const secondary = preferred === "apply_patch" ? "edit" : "apply_patch"
      filtered = candidates.filter((ref) => !(ref.owner_ref === "tool-registry" && ref.local_ref === secondary))
    }
  }
  return filtered.sort((left, right) => left.local_ref.localeCompare(right.local_ref))
}

export function deferredRoutineToolNames(input: {
  harness: HarnessGrantSet | HarnessProjection
  visibleToolIDs: readonly string[]
  permanentRefs?: readonly CapabilityRef[]
  model?: RoutineEditToolModelHint
  runtimeProfile?: RuntimeProfile
}): string[] {
  const visible = new Set(input.visibleToolIDs)
  const permanent = new Set(
    (
      input.permanentRefs ??
      routineToolRefs({
        harness: input.harness,
        visibleToolIDs: input.visibleToolIDs,
        model: input.model,
        runtimeProfile: input.runtimeProfile,
      })
    ).map((ref) => ref.local_ref),
  )
  if (!permanent.has("capability_search")) return []
  const deferred = new Set<string>()
  for (const ref of harnessGrantedRefs(input.harness, "execute")) {
    if (ref.local_ref === "skill" || ref.local_ref === "mission_skill") continue
    if (!visible.has(ref.local_ref) || permanent.has(ref.local_ref)) continue
    if (
      (ref.kind === "tool" && ref.source === "platform" && ref.owner_ref === "tool-registry") ||
      ref.kind === "mcp_tool"
    ) {
      deferred.add(ref.local_ref)
    }
  }
  return [...deferred].sort((left, right) => left.localeCompare(right))
}

export function routineToolPrompt(
  refs: readonly CapabilityRef[],
  options?: { deferredToolNames?: readonly string[] },
): string {
  if (refs.length === 0) return ""
  const names = refs.map((ref) => ref.local_ref)
  const hasCapabilitySearch = names.includes("capability_search")
  const deferred = hasCapabilitySearch
    ? [...new Set(options?.deferredToolNames ?? [])].filter((name) => !names.includes(name)).sort()
    : []
  return [
    "# Available routine capabilities",
    hasCapabilitySearch
      ? "The tools declared in your active tool definitions are already callable for this role. Use them directly; do not search for or reveal them first. Their tool definitions provide the exact input contracts. Use capability_search only when a needed specialist or extension capability is not already callable."
      : "The tools declared in your active tool definitions are the complete callable surface for this role. Use them directly according to their input contracts.",
    ...(deferred.length > 0
      ? [
          `Deferred authorized tools include ${deferred.join(", ")}. Use active definitions directly. Call capability_search only for missing definitions.`,
        ]
      : []),
    "# Capability and permission recovery",
    capabilityRecoveryGuidance(names),
  ].join("\n")
}
