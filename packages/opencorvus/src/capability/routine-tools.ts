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
  readonly api?: { readonly id?: string; readonly npm?: string }
  readonly options?: Readonly<Record<string, unknown>>
}

// Model aliases are opaque. Use the configured preference or the native
// adapter's editing convention, always within the currently visible tools.
export function preferredPrimaryEditToolForModel(model: RoutineEditToolModelHint): "apply_patch" | "edit" {
  const preferred = model.options?.preferred_edit_tool
  if (preferred === "apply_patch" || preferred === "edit") return preferred
  return model.api?.npm === "@ai-sdk/openai" || model.api?.npm === "@ai-sdk/azure" ? "apply_patch" : "edit"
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
          "Additional authorized specialist and extension tools are deferred out of active definitions to keep this prompt lean. Use active definitions directly; call capability_search with exact names or keywords to mount missing definitions before invoking them.",
        ]
      : []),
    "# Capability and permission recovery",
    capabilityRecoveryGuidance(names),
  ].join("\n")
}
