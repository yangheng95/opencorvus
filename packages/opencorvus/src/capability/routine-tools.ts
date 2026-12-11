import type { CapabilityRef } from "@opencorvus-ai/util/capability-ref"
import { harnessGrantedRefs, type HarnessGrantSet, type HarnessProjection } from "./harness-projection"
import { capabilityRecoveryGuidance } from "./recovery-guidance"

export function routineToolRefs(input: {
  harness: HarnessGrantSet | HarnessProjection
  visibleToolIDs: readonly string[]
}): CapabilityRef[] {
  const visible = new Set(input.visibleToolIDs)
  return harnessGrantedRefs(input.harness, "execute")
    .filter(
      (ref) =>
        ref.kind === "tool" &&
        ref.source === "platform" &&
        visible.has(ref.local_ref) &&
        (ref.owner_ref.startsWith("dispatch-stage:") ||
          ref.owner_ref === "tool-registry" ||
          ref.owner_ref.startsWith("runtime-projection:")),
    )
    .sort((left, right) => left.local_ref.localeCompare(right.local_ref))
}

export function routineToolPrompt(refs: readonly CapabilityRef[]): string {
  if (refs.length === 0) return ""
  return [
    "# Available routine capabilities",
    "The tools declared in your active tool definitions are already callable for this role. Use them directly; do not search for or reveal them first. Their tool definitions provide the exact input contracts. Use capability_search only when a needed specialist or extension capability is not already callable.",
    "# Capability and permission recovery",
    capabilityRecoveryGuidance(refs.map((ref) => ref.local_ref)),
  ].join("\n")
}
