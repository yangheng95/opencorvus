import z from "zod"
import { AgentToolPool } from "@/agent/tool-pool-contract"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import type { SessionAgentRuntime } from "@/agent/session-agent-runtime"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { MCP } from "@/mcp"
import { skillDisabledReason, skillLoaderAvailable } from "@/skill/eligibility"
import { SkillManager } from "@/skill/manager"
import { withSkillCatalogReferenceRead } from "@/skill/reference-lock"
import type { ResolvedSkillSurface } from "@/skill/surface"
import { WORK_DEFAULT_CAPABILITY_ASSIGNMENT } from "@/work/harness"
import { NamedError } from "@opencorvus-ai/util/error"
import { createHarnessGrantSet, harnessLeafAccess } from "@/capability/harness-projection"
import { capabilityRef, CapabilityRefCodec, type CapabilityRef } from "@opencorvus-ai/util/capability-ref"
import { isConversationMcpRef } from "@opencorvus-ai/util/conversation-mcp-ref"
import { canonicalDigestSource, compareCanonicalStrings } from "@/util/canonical-digest"

const CHAT_AGENT_ID = "chat" as const
const CONVERSATION_AGENT_IDS = ["chat", "work"] as const
export type ConversationAgentID = (typeof CONVERSATION_AGENT_IDS)[number]
const DEFAULT_ASSIGNMENTS: Readonly<Record<ConversationAgentID, Readonly<AssignmentSeed>>> = Object.freeze({
  chat: Object.freeze({
    skill_refs: ["design-taste-frontend", "web-artifacts-builder", "research-report"] as readonly string[],
    mcp_server_refs: [],
  }),
  work: WORK_DEFAULT_CAPABILITY_ASSIGNMENT,
})

type AssignmentSeed = {
  skill_refs: readonly string[]
  mcp_server_refs: readonly string[]
}

export namespace ConversationCapability {
  export function isAgentID(value: string): value is ConversationAgentID {
    return CONVERSATION_AGENT_IDS.includes(value as ConversationAgentID)
  }
  export const Assignment = z
    .object({
      skill_refs: z.array(z.string().trim().min(1)),
      mcp_server_refs: z.array(z.string().trim().min(1)),
    })
    .strict()
  export type Assignment = z.output<typeof Assignment>
  export const Update = z
    .discriminatedUnion("kind", [
      z.object({ kind: z.literal("skill"), ref: z.string().trim().min(1), assigned: z.boolean() }).strict(),
      z.object({
        kind: z.literal("mcp_server"),
        ref: z.string()
          .min(1, { abort: true })
          .refine(isConversationMcpRef, {
            message: "An MCP assignment requires a connection name without leading or trailing whitespace.",
          })
          .describe("Exact connection name without leading or trailing whitespace."),
        assigned: z.boolean(),
      }).strict(),
    ])
    .meta({ ref: "ConversationCapabilityUpdate" })
  export type Update = z.output<typeof Update>
  export const InvalidAssignmentError = NamedError.create(
    "ConversationCapabilityInvalidAssignmentError",
    z.object({ message: z.string() }),
  )

  export const Settings = z
    .object({
      scope: z.object({ kind: z.literal("project"), directory: z.string() }).strict(),
      agent_id: z.enum(CONVERSATION_AGENT_IDS),
      tools: z
        .object({
          declared: z.array(z.string()),
        })
        .strict(),
      skills: z
        .object({
          assigned_refs: z.array(z.string()),
          installed: z.array(SkillManager.Installed),
        })
        .strict(),
      mcp: z
        .object({
          assigned_server_refs: z.array(z.string()),
          configured_server_refs: z.array(z.string()),
        })
        .strict(),
    })
    .strict()
    .meta({ ref: "ConversationCapabilitySettings" })

  export function settingsSchema(agentID: ConversationAgentID) {
    const label = agentID === "chat" ? "Chat" : "Work"
    return Settings.extend({ agent_id: z.literal(agentID) }).meta({ ref: `${label}CapabilitySettings` })
  }

  function unique(values: readonly string[], label: string) {
    const result = [...new Set(values)]
    if (result.length !== values.length) {
      throw new InvalidAssignmentError({ message: `${label} must not contain duplicate references.` })
    }
    return result
  }

  export function assignment(
    config: Pick<Config.Source, "primary_assistant_capabilities">,
    agentID: ConversationAgentID = CHAT_AGENT_ID,
  ): Assignment {
    const configured = config.primary_assistant_capabilities?.[agentID]
    const defaults = DEFAULT_ASSIGNMENTS[agentID]
    return Assignment.parse({
      skill_refs: configured?.skill_refs ?? defaults.skill_refs,
      mcp_server_refs: configured?.mcp_server_refs ?? defaults.mcp_server_refs,
    })
  }

  function isFullAccessAutoGrantEnabled(config: Pick<Config.Info, "permission_mode">): boolean {
    return config.permission_mode === "full_access"
  }

  function autoAuthorizedSkillRefs(input: {
    config: Config.Info
    agentID: ConversationAgentID
    runtime: SessionAgentRuntime
    allowedToolIDs: ReadonlySet<string>
    availableToolNames?: ReadonlySet<string>
    installed: readonly SkillManager.Installed[]
    selectedSkillRefs: readonly string[]
  }): string[] {
    const explicitOverride = input.config.primary_assistant_capabilities?.[input.agentID]?.skill_refs !== undefined
    if (explicitOverride || !isFullAccessAutoGrantEnabled(input.config)) {
      return [...input.selectedSkillRefs]
    }
    const granted = new Set(input.selectedSkillRefs)
    const extras = input.installed
      .filter((skill) => {
        if (granted.has(skill.name) || skill.policy === "deny") return false
        return (
          skillDisabledReason({
            skill,
            runtime: input.runtime,
            allowedToolIDs: input.allowedToolIDs,
            toolAvailable: true,
            availableToolNames: input.availableToolNames,
          }) === undefined
        )
      })
      .map((skill) => skill.name)
      .sort(compareCanonicalStrings)
    return [...input.selectedSkillRefs, ...extras]
  }

  async function autoAuthorizedMcpServerRefs(input: {
    config: Config.Info
    agentID: ConversationAgentID
    selectedMcpServerRefs: readonly string[]
  }): Promise<string[]> {
    const explicitOverride = input.config.primary_assistant_capabilities?.[input.agentID]?.mcp_server_refs !== undefined
    if (explicitOverride || !isFullAccessAutoGrantEnabled(input.config)) {
      return [...input.selectedMcpServerRefs]
    }
    const configuredMcp = input.config.mcp ?? {}
    const serverIDs = Object.keys(configuredMcp).sort(compareCanonicalStrings)
    if (serverIDs.length === 0) return [...input.selectedMcpServerRefs]
    const observed = await MCP.observedCatalogSnapshot(input.config)
    const granted = new Set(input.selectedMcpServerRefs)
    const extras = serverIDs.filter((serverID) => {
      if (granted.has(serverID)) return false
      const entry = configuredMcp[serverID]
      if (!entry || entry.enabled === false) return false
      const status = observed.statuses[serverID]?.status
      if (
        status === "needs_auth" ||
        status === "needs_client_registration" ||
        status === "disabled" ||
        status === "failed"
      ) {
        return false
      }
      return true
    })
    return [...input.selectedMcpServerRefs, ...extras]
  }

  export async function assertConfig(config: Config.Info, loadSkills: () => Promise<readonly { name: string }[]>) {
    const assignments = CONVERSATION_AGENT_IDS.map((agentID) => ({
      agentID,
      selected: assignment(config, agentID),
    }))
    const skillAssignments = assignments.flatMap(({ agentID, selected }) =>
      unique(selected.skill_refs, `${agentID} skill_refs`).map((ref) => ({ agentID, ref })),
    )
    if (skillAssignments.length) {
      await withSkillCatalogReferenceRead(async () => {
        const installed = new Set((await loadSkills()).map((skill) => skill.name))
        for (const { agentID, ref } of skillAssignments) {
          if (!installed.has(ref)) {
            throw new InvalidAssignmentError({
              message: `${agentID} skill_refs references an uninstalled Skill: ${ref}`,
            })
          }
        }
      })
    }
    for (const { agentID, selected } of assignments) {
      const mcpRefs = unique(selected.mcp_server_refs, `${agentID} mcp_server_refs`)
      for (const ref of mcpRefs) {
        if (!Object.hasOwn(config.mcp ?? {}, ref)) {
          throw new InvalidAssignmentError({
            message: `${agentID} mcp_server_refs references an unknown MCP server: ${ref}`,
          })
        }
      }
    }
  }

  export async function resolveSkillSurface(input: {
    agentID: ConversationAgentID
    config: Config.Info
    runtime: SessionAgentRuntime
    availableToolNames?: Iterable<string>
    explicitSkillNames?: Iterable<string>
    activeSkillNames?: Iterable<string>
    scope: "project" | "session"
  }): Promise<Extract<ResolvedSkillSurface, { family: "production" }>> {
    return withSkillCatalogReferenceRead(async () => {
      const allowedToolIDs = AgentToolPool.visibleToolIDs(input.runtime.tools)
      if (!allowedToolIDs.has("skill")) {
        throw new Error(`Native ${input.agentID} harness does not own the "skill" tool.`)
      }
      const availableToolNames = input.availableToolNames ? new Set(input.availableToolNames) : undefined
      const toolAvailable = skillLoaderAvailable({
        runtime: input.runtime,
        toolID: "skill",
        allowedToolIDs,
        availableToolNames,
      })
      const installed = await SkillManager.installed()
      const installedByName = new Map(installed.map((skill) => [skill.name, skill]))
      const selected = assignment(input.config, input.agentID)
      const explicitSkillNames = unique([...(input.explicitSkillNames ?? [])], `${input.agentID} explicit Skill names`)
      const activeSkillNames = input.activeSkillNames
        ? unique([...input.activeSkillNames], `${input.agentID} active Skill names`)
        : undefined
      const effectiveBaseSkills = autoAuthorizedSkillRefs({
        config: input.config,
        agentID: input.agentID,
        runtime: input.runtime,
        allowedToolIDs,
        availableToolNames,
        installed,
        selectedSkillRefs: selected.skill_refs,
      })
      const effectiveSkillNames = activeSkillNames
        ? [...new Set([...activeSkillNames, ...explicitSkillNames])]
        : [...new Set([...effectiveBaseSkills, ...explicitSkillNames])]
      const skills = effectiveSkillNames.map((ref) => {
        const skill = installedByName.get(ref)
        if (!skill) {
          throw new InvalidAssignmentError({
            message: `${input.agentID} turn references an uninstalled Skill: ${ref}`,
          })
        }
        const reason = skillDisabledReason({
          skill,
          runtime: input.runtime,
          allowedToolIDs,
          toolAvailable,
          availableToolNames,
        })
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
        family: "production",
        tool_id: "skill",
        agent: input.agentID,
        base_role: input.agentID,
        scope: input.scope,
        tool_available: toolAvailable,
        unmounted_pool_count: installed.length - skills.length,
        skills,
      }
    })
  }

  export async function settings(agentID: ConversationAgentID, inputConfig?: Config.Info) {
    return withSkillCatalogReferenceRead(async () => {
      const config = inputConfig ?? (await Config.get())
      await assertConfig(config, () => SkillManager.installed())
      const agent = await PrimaryAssistantRegistry.get(agentID, { config })
      const selected = assignment(config, agentID)
      const installed = await SkillManager.installed()
      const declared = [...AgentToolPool.visibleToolIDs(agent.tools)].sort()
      return Settings.parse({
        scope: { kind: "project", directory: Instance.project.worktree },
        agent_id: agentID,
        tools: { declared },
        skills: {
          assigned_refs: selected.skill_refs,
          installed,
        },
        mcp: {
          assigned_server_refs: selected.mcp_server_refs,
          configured_server_refs: Object.keys(config.mcp ?? {}).sort(),
        },
      })
    })
  }

  export async function harnessGrants(
    agentID: ConversationAgentID,
    input?: {
      config?: Config.Info
      executionToolIDs?: Iterable<string>
      executionMcpToolRefs?: Iterable<CapabilityRef>
      skillRefs?: Iterable<string>
      includeMcpTools?: boolean
    },
  ) {
    const config = input?.config ?? (await Config.get())
    const agent = await PrimaryAssistantRegistry.get(agentID, { config })
    const selected = assignment(config, agentID)
    const selectedMcpServerRefs =
      input?.includeMcpTools === false
        ? []
        : await autoAuthorizedMcpServerRefs({
            config,
            agentID,
            selectedMcpServerRefs: selected.mcp_server_refs,
          })
    const mcpToolRefs = [...(input?.executionMcpToolRefs ?? [])]
    for (const ref of mcpToolRefs) {
      if (ref.kind !== "mcp_tool") throw new Error(`Conversation MCP Tool Harness received ${ref.kind} reference.`)
    }
    const mcpToolIDs = new Set(mcpToolRefs.map((ref) => ref.local_ref))
    const toolIDs = [...(input?.executionToolIDs ?? AgentToolPool.visibleToolIDs(agent.tools))].filter(
      (toolID) => !mcpToolIDs.has(toolID),
    )
    const installedSkills = await SkillManager.installedCatalogSnapshot()
    const installedSkillByName = new Map(installedSkills.skills.map((skill) => [skill.name, skill]))
    const skillRefs = [
      ...new Set(
        input?.skillRefs ??
          autoAuthorizedSkillRefs({
            config,
            agentID,
            runtime: agent,
            allowedToolIDs: AgentToolPool.visibleToolIDs(agent.tools),
            availableToolNames: new Set(toolIDs),
            installed: installedSkills.skills,
            selectedSkillRefs: selected.skill_refs,
          }),
      ),
    ]
    const skillCapabilityRefs = skillRefs.map((name) => {
      const skill = installedSkillByName.get(name)
      if (!skill) throw new Error(`Conversation ${agentID} projects unknown Skill ${name}.`)
      return capabilityRef({
        kind: "skill",
        source: skill.builtin ? "platform" : "project",
        owner_ref: "skill-manager",
        local_ref: name,
      })
    })
    return createHarnessGrantSet({
      context: { kind: "conversation", agent_id: agentID },
      owner_revision: canonicalDigestSource("conversation-harness-grants-v2", {
        agent_id: agentID,
        tool_ids: [...toolIDs].sort(compareCanonicalStrings),
        skill_refs: skillCapabilityRefs.map(CapabilityRefCodec.encode).sort(compareCanonicalStrings),
        mcp_server_refs: [...selectedMcpServerRefs].sort(compareCanonicalStrings),
        mcp_tool_refs: mcpToolRefs.map(CapabilityRefCodec.encode).sort(compareCanonicalStrings),
      }).sha256,
      grants: [
        ...toolIDs.map((toolID) => {
          const ref = capabilityRef({ kind: "tool", source: "platform", owner_ref: "tool-registry", local_ref: toolID })
          return { ref, access: harnessLeafAccess(ref) }
        }),
        ...skillCapabilityRefs.map((ref) => ({ ref, access: "discover_execute" as const })),
        ...selectedMcpServerRefs.map((ref) => ({
          ref: capabilityRef({ kind: "mcp_server", source: "project", owner_ref: "mcp-config", local_ref: ref }),
          access: "discover_execute" as const,
          descendant_scope: ["mcp_tool" as const, "mcp_prompt" as const, "mcp_resource" as const],
        })),
        ...mcpToolRefs.map((ref) => ({ ref, access: "discover_execute" as const })),
      ],
    })
  }

  export async function update(agentID: ConversationAgentID, raw: z.input<typeof Update>) {
    const mutation = Update.parse(raw)
    const apply = () =>
      Config.updateProjectPatchAtomic((currentProject) => {
        const selected = assignment(currentProject, agentID)
        const skillRefs = new Set(selected.skill_refs)
        const mcpRefs = new Set(selected.mcp_server_refs)
        if (mutation.kind === "skill") {
          mutation.assigned ? skillRefs.add(mutation.ref) : skillRefs.delete(mutation.ref)
        } else {
          mutation.assigned ? mcpRefs.add(mutation.ref) : mcpRefs.delete(mutation.ref)
        }
        return {
          primary_assistant_capabilities: {
            [agentID]: {
              skill_refs: [...skillRefs],
              mcp_server_refs: [...mcpRefs],
            },
          },
        }
      })
    await apply()
    return settings(agentID)
  }
}
