import type { CapabilityRef } from "@opencorvus-ai/util/capability-ref"
import { WORK_ARTIFACT_INSPECT_TOOL_ID } from "@/work-artifact/profile-registry"
import { harnessGrantedRefs, type HarnessGrantSet, type HarnessProjection } from "./harness-projection"
import { capabilityRecoveryGuidance } from "./recovery-guidance"

/**
 * Core universal tools kept permanently materialized on the default interactive
 * `coding` conversation surface (consistent with `session/prompt/system.txt`).
 * Specialist and extension tools remain authorized in `coding`'s harness grants
 * and reveal monotonically on demand via `capability_search`.
 */
export const CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS: ReadonlySet<string> = new Set([
  "apply_patch",
  "bash",
  "capability_search",
  "code_intel",
  "delegate_agent",
  "edit",
  "glob",
  "memory",
  "process",
  "question",
  "read",
  "run_script",
  "search_code",
  "skill",
  "todo",
  "webfetch",
  "websearch",
  "write",
])

export const CONVERSATION_CHAT_CORE_ROUTINE_TOOL_IDS: ReadonlySet<string> = new Set([
  ...CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS,
  "panel_wake_mission",
])

export const CONVERSATION_WORK_CORE_ROUTINE_TOOL_IDS: ReadonlySet<string> = new Set([
  ...CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS,
  "panel_wake_mission",
  WORK_ARTIFACT_INSPECT_TOOL_ID,
])

function conversationRoutineAllowlist(agentID: string | undefined): ReadonlySet<string> | undefined {
  if (agentID === "coding") return CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS
  if (agentID === "chat") return CONVERSATION_CHAT_CORE_ROUTINE_TOOL_IDS
  if (agentID === "work") return CONVERSATION_WORK_CORE_ROUTINE_TOOL_IDS
  return undefined
}

export function routineToolRefs(input: {
  harness: HarnessGrantSet | HarnessProjection
  visibleToolIDs: readonly string[]
}): CapabilityRef[] {
  const visible = new Set(input.visibleToolIDs)
  const allowlist =
    input.harness.context.kind === "conversation"
      ? conversationRoutineAllowlist(input.harness.context.agent_id)
      : undefined
  return harnessGrantedRefs(input.harness, "execute")
    .filter(
      (ref) =>
        ref.kind === "tool" &&
        ref.source === "platform" &&
        visible.has(ref.local_ref) &&
        (ref.owner_ref.startsWith("dispatch-stage:") ||
          (ref.owner_ref === "tool-registry" && (!allowlist || allowlist.has(ref.local_ref))) ||
          ref.owner_ref.startsWith("runtime-projection:")),
    )
    .sort((left, right) => left.local_ref.localeCompare(right.local_ref))
}

export function deferredRoutineToolNames(input: {
  harness: HarnessGrantSet | HarnessProjection
  visibleToolIDs: readonly string[]
  permanentRefs?: readonly CapabilityRef[]
}): string[] {
  const visible = new Set(input.visibleToolIDs)
  const permanent = new Set(
    (input.permanentRefs ?? routineToolRefs({ harness: input.harness, visibleToolIDs: input.visibleToolIDs })).map(
      (ref) => ref.local_ref,
    ),
  )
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
          `Deferred authorized tools (call capability_search with exact tool names or keywords to load schemas on demand): ${deferred.join(", ")}`,
        ]
      : []),
    "# Capability and permission recovery",
    capabilityRecoveryGuidance(names),
  ].join("\n")
}
