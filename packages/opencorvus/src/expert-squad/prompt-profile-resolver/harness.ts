import { createHarnessGrantSet, harnessLeafAccess } from "@/capability/harness-projection"
import { capabilityRef, type CapabilityKind, type CapabilityRef } from "@opencorvus-ai/util/capability-ref"
import { type ResolvedSchedulerCapability, type ResolvedWorkerCapability } from "./contract"

export function harnessRefs(
  kind: CapabilityKind,
  source: CapabilityRef["source"],
  ownerRef: string,
  refs: readonly string[],
): CapabilityRef[] {
  return refs.map((localRef) =>
    capabilityRef({
      kind,
      source,
      owner_ref: ownerRef,
      local_ref: localRef,
    }),
  )
}

function capabilityHarnessRefs(
  capability: ResolvedSchedulerCapability | ResolvedWorkerCapability,
  projectedToolIDs: readonly string[],
) {
  const projectedToolIDSet = new Set(projectedToolIDs)
  return {
    tool_refs: [
      ...capability.builtInToolIDs.map((toolID) =>
        capabilityRef({
          kind: "tool",
          source: "platform",
          owner_ref: projectedToolIDSet.has(toolID)
            ? `runtime-projection:${capability.identity.agentID}`
            : "tool-registry",
          local_ref: toolID,
        }),
      ),
      ...harnessRefs(
        "tool",
        "platform",
        "default-tool-registry",
        capability.defaultTools.map((entry) => entry.providerName),
      ),
      ...harnessRefs(
        "tool",
        "package",
        capability.expertSquadID,
        capability.packageTools.map((entry) => entry.providerName),
      ),
    ],
    skill_refs: capability.productionSkills.map((grant) =>
      capabilityRef({
        kind: "skill",
        source: grant.source === "package" ? "package" : "platform",
        owner_ref: grant.source === "package" ? capability.expertSquadID : "skill-manager",
        local_ref: grant.ref,
      }),
    ),
    mcp_server_refs: [
      ...harnessRefs("mcp_server", "project", "mcp-config", capability.grants.defaultMcpServerRefs),
      ...harnessRefs("mcp_server", "package", capability.expertSquadID, capability.grants.packageMcpServerRefs),
    ],
    mcp_tool_refs: [
      ...harnessRefs(
        "mcp_tool",
        "project",
        "default-mcp-registry",
        capability.defaultMcpTools.map((entry) => entry.providerName),
      ),
      ...harnessRefs(
        "mcp_tool",
        "package",
        capability.expertSquadID,
        capability.packageMcpTools.map((entry) => entry.providerName),
      ),
    ],
    mcp_prompt_refs: [
      ...harnessRefs(
        "mcp_prompt",
        "project",
        "default-mcp-registry",
        capability.defaultMcpPrompts.map((entry) => entry.ref),
      ),
      ...harnessRefs(
        "mcp_prompt",
        "package",
        capability.expertSquadID,
        capability.packageMcpPrompts.map((entry) => entry.ref),
      ),
    ],
    mcp_resource_refs: [
      ...harnessRefs(
        "mcp_resource",
        "project",
        "default-mcp-registry",
        capability.defaultMcpResources.map((entry) => entry.ref),
      ),
      ...harnessRefs(
        "mcp_resource",
        "package",
        capability.expertSquadID,
        capability.packageMcpResources.map((entry) => entry.ref),
      ),
    ],
  }
}

export function schedulerHarnessGrants(input: {
  taskID: string
  capability: ResolvedSchedulerCapability
  projectedToolIDs: readonly string[]
}) {
  const refs = capabilityHarnessRefs(input.capability, input.projectedToolIDs)
  return createHarnessGrantSet({
    context: {
      kind: "task_scheduler",
      task_id: input.taskID,
      profile_id: input.capability.expertSquadID,
    },
    owner_revision: input.capability.projectionHash,
    grants: Object.values(refs)
      .flat()
      .map((ref) => ({ ref, access: harnessLeafAccess(ref) })),
  })
}

export function workerHarnessGrants(input: {
  taskID: string
  capability: ResolvedWorkerCapability
  projectedToolIDs: readonly string[]
  stageToolIDs: readonly string[]
}) {
  const refs = capabilityHarnessRefs(input.capability, input.projectedToolIDs)
  return createHarnessGrantSet({
    context: {
      kind: "task_agent",
      task_id: input.taskID,
      profile_id: input.capability.expertSquadID,
      agent_id: input.capability.identity.agentID,
    },
    owner_revision: input.capability.identity.projectionHash,
    grants: [
      ...Object.values(refs)
        .flat()
        .map((ref) => ({ ref, access: harnessLeafAccess(ref) })),
      ...input.stageToolIDs.map((toolID) => {
        const ref = capabilityRef({
          kind: "tool" as const,
          source: "platform" as const,
          owner_ref: `dispatch-stage:${input.capability.identity.dispatchAdapterID}`,
          local_ref: toolID,
        })
        return { ref, access: harnessLeafAccess(ref) }
      }),
    ],
  })
}
