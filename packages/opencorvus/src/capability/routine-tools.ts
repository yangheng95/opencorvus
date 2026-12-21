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
  return candidates.sort((left, right) => left.local_ref.localeCompare(right.local_ref))
}

export function deferredRoutineToolNames(input: {
  harness: HarnessGrantSet | HarnessProjection
  visibleToolIDs: readonly string[]
  permanentRefs?: readonly CapabilityRef[]
  runtimeProfile?: RuntimeProfile
}): string[] {
  const visible = new Set(input.visibleToolIDs)
  const permanent = new Set(
    (
      input.permanentRefs ??
      routineToolRefs({
        harness: input.harness,
        visibleToolIDs: input.visibleToolIDs,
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

export function routineToolPrompt(refs: readonly CapabilityRef[]): string {
  if (refs.length === 0) return ""
  const names = refs.map((ref) => ref.local_ref)
  return [
    "# Available routine capabilities",
    names.includes("capability_search")
      ? "Use active tools directly with their declared inputs. Use capability_search for missing specialists and extensions."
      : "The tools declared in your active tool definitions are the complete callable surface for this role. Use them directly according to their input contracts.",
    "# Capability and permission recovery",
    capabilityRecoveryGuidance(names),
  ].join("\n")
}
