import {
  type PublicationDraft,
  CapabilityOwnerUnavailableError,
  addPublication,
  addPublicationsByOwner,
  materializePublications,
} from "./catalog-publications"
import { EffectiveConfig } from "@/config/effective"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { missionVisibleExpertSquadIDs, requireMissionSession } from "@/mission/session"
import { AgentToolPool } from "@/agent/tool-pool-contract"
import { MissionSkillRuntime } from "@/mission-skill/runtime"
import { MissionSkillCatalog } from "@/mission-skill/catalog"
import { isProjectedWorkerRuntimeContract, sessionRuntimeToolOwner, SessionRuntimeContractStore } from "@/session/runtime-contract"
import { runtimeToolOwnerIDs } from "@/session/runtime-tool-owner"
import { SkillManager } from "@/skill/manager"
import { ConversationCapability } from "@/conversation/capability"
import { skillAdmission } from "@/skill/eligibility"
import { CapabilityRules } from "@/capability/rules"
import { ToolCapabilityInventory } from "@/tool/capability-inventory"
import { canonicalDigestSource, compareCanonicalStrings } from "@/util/canonical-digest"
import { CapabilityCatalogCache, type CapabilityCatalogSnapshot } from "@/capability/catalog"
import { type CapabilityCaller, type CapabilityCatalogViewEntry, type CapabilityDescriptor } from "@/capability/descriptor"
import { capabilityRef, CapabilityRefCodec } from "@opencorvus-ai/util/capability-ref"
import { harnessGrantedRefs, type HarnessGrantSet } from "@/capability/harness-projection"
import { resolveCapabilityCaller } from "@/capability/caller-authority"
import { Session } from "@/session"
import type { McpToolParentBindingV2 } from "@/capability/catalog-binding"
import { visibleExecutionToolIDs } from "@/tool/execution-surface"
import {
  type RuntimeInput,
  titleFromID,
  readOwner,
  descriptor,
  view,
  platformToolRef,
  toolDescriptor,
  descriptorForProjectedRef,
  scopedMcpAvailability,
  publishMcpCapabilities,
} from "./catalog-mcp-publications"

function publishExpertSquads(input: {
  publications: Map<string, PublicationDraft>
  caller: CapabilityCaller
  squads: Awaited<ReturnType<typeof PromptProfileResolver.catalogIndexSnapshot>>
  visibleIDs: ReadonlySet<string>
}) {
  const squadDescriptors = input.squads.entries.map((squad) =>
    descriptor({
      ref: capabilityRef({
        kind: "expert_squad",
        source: squad.built_in ? "platform" : "project",
        owner_ref: "expert-squad-registry",
        local_ref: squad.id,
      }),
      name: squad.display_label,
      description: squad.description ?? squad.name,
      aliases: [squad.name, squad.id],
      search_terms: squad.product_pillars,
      product_pillars: squad.product_pillars,
      behavior: { kind: "create_task", action_tool_ref: platformToolRef("panel_create_task"), profile_id: squad.id },
    }),
  )
  addPublication(input.publications, {
    ownerRef: "expert-squad-registry",
    ownerRevision: input.squads.revision,
    descriptors: squadDescriptors,
    views: squadDescriptors
      .filter((entry) => input.visibleIDs.has(entry.ref.local_ref))
      .map((entry) => view({ descriptor: entry, caller: input.caller, availability: "installed_unbound" })),
  })
}

async function buildRuntimeSnapshot(input: RuntimeInput): Promise<{
  caller: CapabilityCaller
  missionSurface?: MissionSkillRuntime.Surface
  missionGrants?: HarnessGrantSet
  installedSkills?: readonly SkillManager.Installed[]
  snapshot: CapabilityCatalogSnapshot
  mcpToolParentBindings: McpToolParentBindingV2[]
}> {
  let missionSurface: MissionSkillRuntime.Surface | undefined
  let installedSkills: readonly SkillManager.Installed[] | undefined
  const contract = SessionRuntimeContractStore.get(input.sessionID)
  const session = await Session.get(input.sessionID)
  const caller = resolveCapabilityCaller({
    sessionKind: session.kind,
    agentID: input.agentID,
    runtimeIdentityKind: contract?.identity.identityKind,
  })
  let harnessGrants = input.harnessGrants ?? contract?.harnessGrants
  const discoverableGrantRefs = harnessGrants ? harnessGrantedRefs(harnessGrants, "discover") : []
  const publications = new Map<string, PublicationDraft>()
  const mcpToolParentBindings: McpToolParentBindingV2[] = []
  const toolInventory = await readOwner("tool-registry", () => ToolCapabilityInventory.snapshot())
  const platformDescriptors = toolInventory.toolIDs.map((toolID) =>
    toolDescriptor({ toolID, ownerRef: "tool-registry", description: toolInventory.descriptions[toolID] }),
  )
  const platformByID = new Map(platformDescriptors.map((entry) => [entry.ref.local_ref, entry]))
  const platformToolIDs = harnessGrants
    ? new Set(
        discoverableGrantRefs
          .filter((ref) => ref.kind === "tool" && ref.owner_ref === "tool-registry")
          .map((ref) => ref.local_ref),
      )
    : new Set(input.executionToolIDs)
  const visiblePlatformDescriptors = [...new Set(input.executionToolIDs)]
    .filter((toolID) => platformToolIDs.has(toolID) && platformByID.has(toolID))
    .sort(compareCanonicalStrings)
    .map((toolID) => platformByID.get(toolID)!)
  addPublication(publications, {
    ownerRef: "tool-registry",
    ownerRevision: toolInventory.revision,
    descriptors: platformDescriptors,
    views: visiblePlatformDescriptors.map((entry) => view({ descriptor: entry, caller, availability: "visible" })),
    sets: toolInventory.sets,
  })

  if (contract) {
    const identity = contract.identity
    const owner =
      identity.identityKind === "projected-scheduler"
        ? contract.skillProjection.projectedScheduler
        : [...contract.skillProjection.schedulerOnlyAgents, ...contract.skillProjection.projectedAgents].find(
            (candidate) => candidate.identity.agentID === identity.agentID,
          )
    if (!owner) {
      throw new CapabilityOwnerUnavailableError(
        `runtime-projection:${identity.agentID}`,
        `Agent ${identity.agentID} is absent from its Skill projection.`,
      )
    }
    const skillByRef = new Map(
      contract.skillProjection.productionSkills
        .filter((grant) => grant.agentIDs.includes(identity.agentID))
        .map((grant) => [grant.ref, grant.skill]),
    )
    const projected = contract.harnessGrants
    const projectedRefs = harnessGrantedRefs(projected, "execute")
    const projectedDiscoverableRefs = harnessGrantedRefs(projected, "discover")
    const projectedDiscoverableRefKeys = new Set(projectedDiscoverableRefs.map(CapabilityRefCodec.encode))
    const visibleToolIDs = new Set(input.executionToolIDs)
    const scopedRefs = [...projectedRefs.filter((ref) => ref.kind.startsWith("mcp_"))]
    const scopedCatalog =
      scopedRefs.length > 0
        ? await readOwner(`scoped-mcp:${identity.agentID}`, () => {
            if (!contract.resources?.mcp) {
              throw new Error(`Projected runtime ${identity.agentID} has MCP refs without a scoped connection owner.`)
            }
            return contract.resources.mcp.catalogSnapshot()
          })
        : undefined
    if (scopedCatalog) {
      addPublication(publications, {
        ownerRef: `scoped-mcp:${scopedCatalog.owner_id}`,
        ownerRevision: scopedCatalog.owner_revision,
        descriptors: [],
        views: [],
      })
    }
    const scopedStatusByServer = new Map(scopedCatalog?.entries.map((entry) => [entry.server_id, entry.status]) ?? [])

    const taskDescriptors: CapabilityDescriptor[] = [
      ...projectedRefs
        .filter((ref) => ref.kind === "tool")
        .filter((ref) => ref.owner_ref !== "tool-registry" && !ref.owner_ref.startsWith("dispatch-stage:"))
        .map((ref) => {
          if (ref.source === "package") {
            const description = owner.packageToolDescriptions[ref.local_ref]
            if (typeof description !== "string") {
              throw new CapabilityOwnerUnavailableError(
                ref.owner_ref,
                `Projected package Tool ${ref.local_ref} has no admitted executable description.`,
              )
            }
            return descriptorForProjectedRef(ref, { description: description.slice(0, 2_000) })
          }
          return descriptorForProjectedRef(ref, {
            description: `${titleFromID(ref.local_ref)} is published by ${identity.expertSquadID}.`,
          })
        }),
      ...projectedRefs
        .filter((ref) => ref.kind === "skill")
        .map((ref) => {
          const skill = skillByRef.get(ref.local_ref)
          return descriptor({
            ref,
            name: skill?.name ?? ref.local_ref,
            description: skill?.description ?? `Projected Skill ${ref.local_ref}.`,
            aliases: skill?.aliases ?? [],
            search_terms: skill?.required_tools ?? [],
            behavior: {
              kind: "open_skill",
              loader_tool_ref: platformToolRef("skill"),
              name: skill?.name ?? ref.local_ref,
            },
          })
        }),
      ...projectedRefs.filter((ref) => ref.kind.startsWith("mcp_")).map((ref) => descriptorForProjectedRef(ref)),
    ]
    const skillRules = CapabilityRules.fromConfig({ skill: input.config.skill_policy ?? {} })
    const taskViews = taskDescriptors
      .filter((entry) => projectedDiscoverableRefKeys.has(CapabilityRefCodec.encode(entry.ref)))
      .map((entry) => {
        if ((entry.ref.kind === "tool" || entry.ref.kind === "mcp_tool") && !visibleToolIDs.has(entry.ref.local_ref)) {
          return undefined
        }
        const skill = entry.ref.kind === "skill" && skillByRef.get(entry.ref.local_ref)
        if (skill && skillAdmission(skill, skillRules) === "deny") {
          return view({
            descriptor: entry, caller, availability: "denied",
            nextOwner: { kind: "unavailable", reason: "permission_denied" },
          })
        }
        if (!entry.ref.kind.startsWith("mcp_")) {
          return view({ descriptor: entry, caller, availability: "visible" })
        }
        const availability =
          entry.ref.kind === "mcp_tool"
            ? "visible"
            : scopedMcpAvailability(scopedStatusByServer.get(entry.ref.local_ref))
        return view({
          descriptor: entry,
          caller,
          availability,
          nextOwner:
            availability === "visible"
              ? undefined
              : {
                  kind: "unavailable",
                  reason:
                    availability === "requires_auth"
                      ? `Scoped MCP capability ${entry.ref.local_ref} requires authentication.`
                      : `Scoped MCP capability ${entry.ref.local_ref} is unavailable.`,
                },
        })
      })
      .filter((entry): entry is CapabilityCatalogViewEntry => entry !== undefined)
    addPublicationsByOwner(publications, {
      ownerRevision: projected.owner_revision,
      descriptors: taskDescriptors,
      views: taskViews,
    })

    if (isProjectedWorkerRuntimeContract(contract)) {
      const runtimeOwner = sessionRuntimeToolOwner(contract)
      const stageToolIDs = (runtimeOwner ? runtimeToolOwnerIDs(runtimeOwner, "stage") : []).sort(
        compareCanonicalStrings,
      )
      if (stageToolIDs.length > 0) {
        const ownerRef = `dispatch-stage:${contract.identity.dispatchAdapterID}`
        const stageDescriptors = stageToolIDs.map((toolID) =>
          toolDescriptor({
            toolID,
            ownerRef,
            description: `${titleFromID(toolID)} is owned by dispatch adapter ${contract.identity.dispatchAdapterID}.`,
          }),
        )
        addPublication(publications, {
          ownerRef,
          ownerRevision: canonicalDigestSource("dispatch-stage-capability-source-v1", {
            worker_turn_descriptor_hash: contract.identity.workerTurnDescriptorHash,
            projection_hash: contract.identity.projectionHash,
            dispatch_adapter_id: contract.identity.dispatchAdapterID,
            dispatch_adapter_abi_version: contract.identity.dispatchAdapterABIVersion,
            stage_tool_ids: stageToolIDs,
          }).sha256,
          descriptors: stageDescriptors,
          views: stageDescriptors
            .filter(
              (entry) =>
                input.executionToolIDs.includes(entry.ref.local_ref) &&
                projectedDiscoverableRefKeys.has(CapabilityRefCodec.encode(entry.ref)),
            )
            .map((entry) => view({ descriptor: entry, caller, availability: "visible" })),
        })
      }
    }
  } else if (caller === "mission") {
    const mission = await readOwner("mission-session", () => requireMissionSession(input.sessionID))
    const projectDirectory = await readOwner("project-config", () =>
      EffectiveConfig.capabilityProjectDirectory({ sessionID: input.sessionID }),
    )
    const [missionSkills, squads, visibleSquads] = await Promise.all([
      readOwner("mission-skill-registry", () => MissionSkillCatalog.catalogSnapshot()),
      readOwner("expert-squad-registry", () => PromptProfileResolver.catalogIndexSnapshot(projectDirectory)),
      readOwner("expert-squad-registry", () =>
        PromptProfileResolver.recommendationCatalogSnapshot({
          projectDirectory,
          productPillar: mission.productPillar,
          restrictToExpertSquadIDs: missionVisibleExpertSquadIDs(mission),
        }),
      ),
    ])
    const surface = await MissionSkillRuntime.resolve({
      agentID: input.agentID,
      sessionKind: session.kind,
      runtime: {
        ...(input.missionAgent ?? { options: {}, tools: AgentToolPool.assignment("mission") }),
        permission: input.permission,
      },
      scope: "session",
      catalog: missionSkills,
      grants: harnessGrants,
      skillPolicy: input.config.skill_policy,
      availableToolNames: visibleExecutionToolIDs({
        toolIDs: input.executionToolIDs,
        permission: input.permission,
        switches: input.toolSwitches,
      }),
    })
    missionSurface = surface
    if (harnessGrants) harnessGrants = MissionSkillRuntime.bindEligibility(harnessGrants, surface)
    const missionSkillDescriptors = surface.skills.map(({ skill }) =>
      descriptor({
        ref: MissionSkillRuntime.skillRef(skill),
        name: skill.name,
        description: skill.description,
        aliases: skill.aliases,
        search_terms: skill.required_tools,
        behavior: {
          kind: "open_mission_skill",
          loader_tool_ref: platformToolRef("mission_skill"),
          name: skill.name,
        },
      }),
    )
    addPublication(publications, {
      ownerRef: "mission-skill-registry",
      ownerRevision: missionSkills.revision,
      descriptors: missionSkillDescriptors,
      views: missionSkillDescriptors.map((entry, index) => {
        const { reason } = surface.skills[index]!
        return view({
          descriptor: entry,
          caller,
          availability: !reason ? "visible" : reason === "permission_denied" ? "denied" : "unavailable",
          nextOwner: reason ? { kind: "unavailable", reason } : undefined,
        })
      }),
    })
    publishExpertSquads({
      publications,
      caller,
      squads,
      visibleIDs: new Set(visibleSquads.entries.map((entry) => entry.id)),
    })
  } else if (caller === "conversation") {
    if (input.executionToolIDs.includes("panel_create_task")) {
      const projectDirectory = await readOwner("project-config", () =>
        EffectiveConfig.capabilityProjectDirectory({ sessionID: input.sessionID }),
      )
      const squads = await readOwner("expert-squad-registry", () =>
        PromptProfileResolver.catalogIndexSnapshot(projectDirectory),
      )
      publishExpertSquads({
        publications,
        caller,
        squads,
        visibleIDs: new Set(squads.entries.map((entry) => entry.id)),
      })
    }

    const projectedSkillNames = new Set(
      discoverableGrantRefs.filter((ref) => ref.kind === "skill").map((ref) => ref.local_ref),
    )
    const installed = await readOwner("skill-manager", () => SkillManager.installedCatalogSnapshot())
    installedSkills = installed.skills
    const skillDescriptors = installed.skills.map((skill) =>
      descriptor({
        ref: capabilityRef({
          kind: "skill",
          source: skill.builtin ? "platform" : "project",
          owner_ref: "skill-manager",
          local_ref: skill.name,
        }),
        name: skill.name,
        description: skill.description,
        aliases: skill.aliases,
        search_terms: skill.required_tools,
        behavior: { kind: "open_skill", loader_tool_ref: platformToolRef("skill"), name: skill.name },
      }),
    )
    const installedByName = new Map(installed.skills.map((skill) => [skill.name, skill]))
    const hasSkillOwner = ConversationCapability.isAgentID(input.agentID)
    addPublication(publications, {
      ownerRef: "skill-manager",
      // Expiry and project discovery can change the inventory between durable publications.
      ownerRevision: canonicalDigestSource("skill-manager-capability-source-v1", {
        publication: installed.revision,
        descriptors: skillDescriptors.map(item => item.metadata_digest).sort(compareCanonicalStrings),
      }).sha256,
      descriptors: skillDescriptors,
      views: skillDescriptors.map((entry) => {
        const policy = installedByName.get(entry.ref.local_ref)!.policy
        if (!hasSkillOwner) {
          return view({
            descriptor: entry, caller, availability: "unavailable",
            nextOwner: { kind: "unavailable", reason: `Native ${input.agentID} has no Skill assignment owner.` },
          })
        }
        const projected = projectedSkillNames.has(entry.ref.local_ref)
        return view({
          descriptor: entry,
          caller,
          availability: policy === "deny" ? "denied" : projected ? "visible" : "installed_unbound",
          nextOwner:
            policy === "deny"
              ? { kind: "unavailable", reason: `Skill policy denies ${entry.ref.local_ref}.` }
              : projected
                ? undefined
                : { kind: "open_settings", target: `${input.agentID}.capability.skills` },
        })
      }),
    })
  }

  if (!contract) {
    await publishMcpCapabilities(input, caller, harnessGrants, discoverableGrantRefs, publications, mcpToolParentBindings)
  }
  const contextRef = harnessGrants
    ? CapabilityRefCodec.encode(
        capabilityRef({
          kind: "capability_set",
          source: contract ? "package" : "project",
          owner_ref: "runtime-harness",
          local_ref: harnessGrants.grant_hash,
        }),
      )
    : `${caller}:${input.agentID}`
  const contextRevision = canonicalDigestSource("runtime-capability-catalog-context-v2", {
    caller,
    agent_id: input.agentID,
    harness_grant_hash: harnessGrants?.grant_hash ?? null,
    execution_tool_ids: [...new Set(input.executionToolIDs)].sort(compareCanonicalStrings),
    runtime_identity: contract
      ? {
          identity_kind: contract.identity.identityKind,
          agent_id: contract.identity.agentID,
          package_digest: contract.identity.packageRevision.packageDigest,
          projection_hash: contract.identity.projectionHash,
          worker_turn_descriptor_hash: contract.identity.workerTurnDescriptorHash ?? null,
        }
      : null,
  }).sha256
  const snapshot = await CapabilityCatalogCache.publishSnapshot({
    context: { caller, context_ref: contextRef, context_revision: contextRevision },
    ...materializePublications(publications),
  })
  return {
    caller,
    ...(missionSurface && { missionSurface, missionGrants: harnessGrants }),
    ...(installedSkills && { installedSkills }),
    snapshot,
    mcpToolParentBindings: mcpToolParentBindings.sort((left, right) =>
      compareCanonicalStrings(CapabilityRefCodec.encode(left.tool_ref), CapabilityRefCodec.encode(right.tool_ref)),
    ),
  }
}

export namespace RuntimeCapabilityCatalog {
  export async function snapshot(input: RuntimeInput) {
    return buildRuntimeSnapshot(input)
  }
}
