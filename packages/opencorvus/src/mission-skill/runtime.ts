import type { SessionAgentRuntime } from "@/agent/session-agent-runtime"
import { AgentToolPool } from "@/agent/tool-pool-contract"
import { skillDisabledReason, skillLoaderAvailable } from "@/skill/eligibility"
import type { ResolvedSkillSurface } from "@/skill/surface"
import { MissionSkillCatalog } from "./catalog"
import {
  createHarnessGrantSet,
  harnessGrantedRefs,
  harnessLeafAccess,
  type HarnessGrantSet,
} from "@/capability/harness-projection"
import { capabilityRef, CapabilityRefCodec } from "@opencorvus-ai/util/capability-ref"
import { canonicalDigestSource, compareCanonicalStrings } from "@/util/canonical-digest"
import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"
import type { Config } from "@/config/config"

export namespace MissionSkillRuntime {
  export type Surface = Extract<ResolvedSkillSurface, { family: "mission" }>

  export function skillRef(skill: Surface["skills"][number]["skill"]) {
    return capabilityRef({
      kind: "mission_skill",
      source: skill.builtin ? "platform" : "project",
      owner_ref: "mission-skill-registry",
      local_ref: skill.name,
    })
  }

  export async function resolve(input: {
    agentID: string
    sessionKind: string
    runtime: SessionAgentRuntime
    scope: "project" | "session"
    availableToolNames?: Iterable<string>
    activeSkillNames?: Iterable<string>
    grants?: HarnessGrantSet
    skillPolicy?: Config.Info["skill_policy"]
    config?: Pick<Config.Info, "skill_policy">
    catalog?: Awaited<ReturnType<typeof MissionSkillCatalog.catalogSnapshot>>
  }): Promise<Surface> {
    if (input.agentID !== "mission") {
      throw new Error(`Mission Skill surface requires agent "mission", received ${JSON.stringify(input.agentID)}.`)
    }
    if (input.sessionKind !== "mission") {
      throw new Error(
        `Mission Skill surface requires a mission session, received ${JSON.stringify(input.sessionKind)}.`,
      )
    }
    const allowedToolIDs = AgentToolPool.visibleToolIDs(input.runtime.tools)
    if (!allowedToolIDs.has("mission_skill")) {
      throw new Error("Mission agent role does not own the mission_skill tool.")
    }
    const availableToolNames = input.availableToolNames ? new Set(input.availableToolNames) : undefined
    const toolAvailable = skillLoaderAvailable({
      runtime: input.runtime,
      toolID: "mission_skill",
      allowedToolIDs,
      availableToolNames,
    })
    const activeSkillNames = input.activeSkillNames ? new Set(input.activeSkillNames) : undefined
    const catalog = input.catalog ?? (await MissionSkillCatalog.catalogSnapshot({ refresh: true }))
    const executable =
      input.grants &&
      new Set(
        harnessGrantedRefs(input.grants, "execute")
          .filter((ref) => ref.kind === "mission_skill")
          .map((ref) => CapabilityRefCodec.encode(ref)),
      )
    const skillPolicy = input.skillPolicy ?? input.config?.skill_policy
    const skills = catalog.skills
      .filter((skill) => !activeSkillNames || activeSkillNames.has(skill.name))
      .map((skill) => {
        const reason =
          skillDisabledReason({
            skill,
            runtime: input.runtime,
            allowedToolIDs,
            toolAvailable,
            availableToolNames,
            skillPolicy,
          }) ??
          (executable && !executable.has(CapabilityRefCodec.encode(skillRef(skill)))
            ? "execution_not_granted"
            : undefined)
        return {
          name: skill.name,
          description: skill.description,
          location: skill.location,
          enabled: reason === undefined,
          ...(reason ? { reason } : {}),
          skill,
        }
      })
    return {
      family: "mission",
      tool_id: "mission_skill",
      agent: "mission",
      base_role: "mission",
      scope: input.scope,
      tool_available: toolAvailable,
      unmounted_pool_count: 0,
      skills,
    }
  }

  export function bindEligibility(grants: HarnessGrantSet, surface: Surface): HarnessGrantSet {
    const enabled = new Set(
      surface.skills.filter((row) => row.enabled).map((row) => CapabilityRefCodec.encode(skillRef(row.skill))),
    )
    return createHarnessGrantSet({
      ...grants,
      grants: grants.grants.map((grant) =>
        grant.ref.kind === "mission_skill" && !enabled.has(CapabilityRefCodec.encode(grant.ref))
          ? { ...grant, access: "discover" as const }
          : grant,
      ),
    })
  }

  export async function harnessGrants(input: {
    agentID: string
    sessionID?: string
    sessionKind: string
    runtime: SessionAgentRuntime
    config: Config.Info
    includeMcpTools?: boolean
    availableToolNames?: Iterable<string>
    executionToolIDs?: Iterable<string>
  }) {
    const toolIDs = [...(input.executionToolIDs ?? AgentToolPool.visibleToolIDs(input.runtime.tools))]
    const surface = await resolve({
      ...input,
      scope: "session",
      availableToolNames: input.availableToolNames ?? toolIDs,
    })
    const mcpServerRefs = input.includeMcpTools === false ? [] : Object.keys(input.config.mcp ?? {}).sort()
    const attachedMcpServerRefs =
      input.includeMcpTools === false || !input.sessionID
        ? []
        : HostSessionMcpRuntime.attachedServerGrants(input.sessionID)
    return createHarnessGrantSet({
      context: { kind: "mission" },
      owner_revision: canonicalDigestSource("mission-harness-grants-v2", {
        tool_ids: [...toolIDs].sort(),
        mcp_server_refs: mcpServerRefs,
        attached_mcp_server_refs: attachedMcpServerRefs.map(CapabilityRefCodec.encode).sort(compareCanonicalStrings),
        skills: surface.skills.map((skill) => [skill.name, skill.description, skill.enabled, skill.reason ?? null]),
      }).sha256,
      grants: [
        ...toolIDs.map((toolID) => {
          const ref = capabilityRef({ kind: "tool", source: "platform", owner_ref: "tool-registry", local_ref: toolID })
          return { ref, access: harnessLeafAccess(ref) }
        }),
        ...surface.skills.map((skill) => ({
          ref: skillRef(skill.skill),
          access: skill.enabled ? ("discover_execute" as const) : ("discover" as const),
        })),
        ...mcpServerRefs.map((serverID) => ({
          ref: capabilityRef({
            kind: "mcp_server" as const,
            source: "project" as const,
            owner_ref: "mcp-config",
            local_ref: serverID,
          }),
          access: "discover_execute" as const,
          descendant_scope: ["mcp_tool" as const, "mcp_prompt" as const, "mcp_resource" as const],
        })),
        ...attachedMcpServerRefs.map((ref) => ({
          ref,
          access: "discover_execute" as const,
          descendant_scope: ["mcp_tool" as const, "mcp_prompt" as const, "mcp_resource" as const],
        })),
      ],
    })
  }
}
