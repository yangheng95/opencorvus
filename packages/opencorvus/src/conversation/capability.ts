import z from "zod"
import { AgentToolPool } from "@/agent/tool-pool-contract"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import type { SessionAgentRuntime } from "@/agent/session-agent-runtime"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { MCP } from "@/mcp"
import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"
import { skillDisabledReason, skillLoaderAvailable } from "@/skill/eligibility"
import { SkillManager } from "@/skill/manager"
import { withSkillCatalogReferenceRead } from "@/skill/reference-lock"
import type { ResolvedSkillSurface } from "@/skill/surface"
import { NamedError } from "@opencorvus-ai/util/error"
import { createHarnessGrantSet, harnessLeafAccess } from "@/capability/harness-projection"
import { capabilityRef, CapabilityRefCodec, type CapabilityRef } from "@opencorvus-ai/util/capability-ref"
import { canonicalDigestSource, compareCanonicalStrings } from "@/util/canonical-digest"
import { joinAll } from "@/util/queue"

const CONVERSATION_AGENT_IDS = ["chat", "work"] as const
export type ConversationAgentID = (typeof CONVERSATION_AGENT_IDS)[number]

export namespace ConversationCapability {
  export function isAgentID(value: string): value is ConversationAgentID {
    return CONVERSATION_AGENT_IDS.includes(value as ConversationAgentID)
  }

  export const OverrideState = z.enum(["enabled", "disabled", "inherit"])
  export type OverrideState = z.output<typeof OverrideState>

  export const SkillCapabilitySource = z.enum([
    "default_inherited",
    "explicit_enabled",
    "explicit_disabled",
    "unassigned",
    "policy_denied",
    "incompatible",
  ])
  export type SkillCapabilitySource = z.output<typeof SkillCapabilitySource>

  export const McpCapabilitySource = z.enum([
    "default_inherited",
    "explicit_enabled",
    "explicit_disabled",
    "unassigned",
    "needs_auth",
    "disabled_in_mcp_config",
    "failed",
  ])
  export type McpCapabilitySource = z.output<typeof McpCapabilitySource>

  export const SkillCapabilityItem = z
    .object({
      ref: z.string(),
      effective: z.boolean(),
      override: OverrideState,
      source: SkillCapabilitySource,
    })
    .strict()
  export type SkillCapabilityItem = z.output<typeof SkillCapabilityItem>

  export const McpCapabilityItem = z
    .object({
      ref: z.string(),
      effective: z.boolean(),
      override: OverrideState,
      source: McpCapabilitySource,
    })
    .strict()
  export type McpCapabilityItem = z.output<typeof McpCapabilityItem>

  export const Update = z
    .discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("skill"),
          ref: z.string().trim().min(1),
          state: OverrideState,
        })
        .strict(),
      z
        .object({
          kind: z.literal("mcp_server"),
          ref: Config.ConversationMcpRef.describe("Exact connection name without leading or trailing whitespace."),
          state: OverrideState,
        })
        .strict(),
      z
        .object({
          kind: z.literal("policy"),
          domain: z.enum(["skills", "mcp_servers"]),
          policy: Config.ConversationCapabilityDomainPolicy,
        })
        .strict(),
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
          policy: Config.ConversationCapabilityDomainPolicy,
          effective_refs: z.array(z.string()),
          items: z.array(SkillCapabilityItem),
          installed: z.array(SkillManager.Installed),
        })
        .strict(),
      mcp: z
        .object({
          policy: Config.ConversationCapabilityDomainPolicy,
          effective_server_refs: z.array(z.string()),
          items: z.array(McpCapabilityItem),
          configured_server_refs: z.array(z.string()),
        })
        .strict(),
    })
    .strict()
    .meta({ ref: "ConversationCapabilitySettings" })
  export type Settings = z.output<typeof Settings>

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

  function assertDisjoint(enabled: readonly string[], disabled: readonly string[], label: string) {
    const disabledSet = new Set(disabled)
    for (const ref of enabled) {
      if (disabledSet.has(ref)) {
        throw new InvalidAssignmentError({
          message: `${label} cannot both enable and disable reference: ${ref}`,
        })
      }
    }
  }

  export interface DeclaredDomainPolicy {
    readonly policy: Config.ConversationCapabilityDomainPolicy
    readonly enabled: readonly string[]
    readonly disabled: readonly string[]
  }

  export interface DeclaredAgentCapabilities {
    readonly skills: DeclaredDomainPolicy
    readonly mcp_servers: DeclaredDomainPolicy
  }

  export function declared(
    config: Pick<Config.Source, "primary_assistant_capabilities">,
    agentID: ConversationAgentID,
  ): DeclaredAgentCapabilities {
    const configured = config.primary_assistant_capabilities?.[agentID]
    return {
      skills: {
        policy: configured?.skills?.policy ?? "auto",
        enabled: configured?.skills?.enabled ?? [],
        disabled: configured?.skills?.disabled ?? [],
      },
      mcp_servers: {
        policy: configured?.mcp_servers?.policy ?? "auto",
        enabled: configured?.mcp_servers?.enabled ?? [],
        disabled: configured?.mcp_servers?.disabled ?? [],
      },
    }
  }

  function skillExclusion(skill: SkillManager.Installed, disabled: ReadonlySet<string>) {
    if (skill.policy === "deny") return "policy_denied"
    if (disabled.has(skill.name)) return "explicit_disabled"
  }

  function resolveEffectiveSkills(input: {
    config: Pick<Config.Info, "primary_assistant_capabilities">
    agentID: ConversationAgentID
    runtime: SessionAgentRuntime
    allowedToolIDs: ReadonlySet<string>
    availableToolNames?: ReadonlySet<string>
    installed: readonly SkillManager.Installed[]
  }): {
    policy: Config.ConversationCapabilityDomainPolicy
    effective_refs: string[]
    items: SkillCapabilityItem[]
  } {
    const domain = declared(input.config, input.agentID).skills
    const enabledSet = new Set(domain.enabled)
    const disabledSet = new Set(domain.disabled)
    const sorted = [...input.installed].sort((a, b) => compareCanonicalStrings(a.name, b.name))
    const items: SkillCapabilityItem[] = []
    const effectiveRefs: string[] = []

    for (const skill of sorted) {
      const override: OverrideState = enabledSet.has(skill.name)
        ? "enabled"
        : disabledSet.has(skill.name)
          ? "disabled"
          : "inherit"
      const exclusion = skillExclusion(skill, disabledSet)
      let source: SkillCapabilitySource
      if (exclusion === "policy_denied") {
        source = "policy_denied"
      } else if (
        skillDisabledReason({
          skill,
          runtime: input.runtime,
          allowedToolIDs: input.allowedToolIDs,
          toolAvailable: true,
          availableToolNames: input.availableToolNames,
        }) !== undefined
      ) {
        source = "incompatible"
      } else if (exclusion) {
        source = exclusion
      } else if (override === "enabled") {
        source = "explicit_enabled"
      } else if (domain.policy === "auto") {
        source = "default_inherited"
      } else {
        source = "unassigned"
      }
      const effective = source === "explicit_enabled" || source === "default_inherited"
      if (effective) effectiveRefs.push(skill.name)
      items.push({ ref: skill.name, effective, override, source })
    }

    return {
      policy: domain.policy,
      effective_refs: effectiveRefs,
      items,
    }
  }

  async function resolveEffectiveMcpServers(input: {
    config: Config.Info
    agentID: ConversationAgentID
  }): Promise<{
    policy: Config.ConversationCapabilityDomainPolicy
    effective_server_refs: string[]
    items: McpCapabilityItem[]
    configured_server_refs: string[]
  }> {
    const domain = declared(input.config, input.agentID).mcp_servers
    const enabledSet = new Set(domain.enabled)
    const disabledSet = new Set(domain.disabled)
    const configuredMcp = input.config.mcp ?? {}
    const serverIDs = Object.keys(configuredMcp).sort(compareCanonicalStrings)
    const observed = serverIDs.length > 0 ? await MCP.observedCatalogSnapshot(input.config) : undefined

    const items: McpCapabilityItem[] = []
    const effectiveRefs: string[] = []

    for (const serverID of serverIDs) {
      const entry = configuredMcp[serverID]
      const override: OverrideState = enabledSet.has(serverID)
        ? "enabled"
        : disabledSet.has(serverID)
          ? "disabled"
          : "inherit"
      const observedEntry = observed?.statuses[serverID]
      const status = observedEntry?.status
      const manuallyDisconnected =
        status === "disabled" &&
        "reason" in (observedEntry ?? {}) &&
        (observedEntry as { reason?: string }).reason === "manual_disconnect"
      let effective = false
      let source: McpCapabilitySource

      if (override === "disabled") {
        effective = false
        source = "explicit_disabled"
      } else if (manuallyDisconnected) {
        effective = false
        source = "disabled_in_mcp_config"
      } else if (!entry || (entry.enabled === false && status !== "connected")) {
        effective = false
        source = "disabled_in_mcp_config"
      } else if (override === "enabled") {
        effective = true
        source = "explicit_enabled"
      } else if (domain.policy === "explicit") {
        effective = false
        source = "unassigned"
      } else if (status === "needs_auth" || status === "needs_client_registration") {
        effective = false
        source = "needs_auth"
      } else if (status === "disabled") {
        effective = false
        source = "disabled_in_mcp_config"
      } else if (status === "failed") {
        effective = false
        source = "failed"
      } else {
        effective = true
        source = "default_inherited"
      }

      if (effective) effectiveRefs.push(serverID)
      items.push({ ref: serverID, effective, override, source })
    }

    return {
      policy: domain.policy,
      effective_server_refs: effectiveRefs,
      items,
      configured_server_refs: serverIDs,
    }
  }

  export async function effectiveMcpServerRefs(
    config: Config.Info,
    agentID: ConversationAgentID,
  ): Promise<string[]> {
    const resolved = await resolveEffectiveMcpServers({ config, agentID })
    return resolved.effective_server_refs
  }

  function missingReference(agentID: ConversationAgentID, domain: keyof DeclaredAgentCapabilities, ref: string) {
    const reason = domain === "skills" ? "an uninstalled Skill" : "an unknown MCP server"
    return new InvalidAssignmentError({ message: `${agentID} ${domain} references ${reason}: ${ref}` })
  }

  export async function assertConfig(
    config: Config.Info,
    loadSkills: () => Promise<readonly { name: string }[]>,
    options?: { previousConfig?: Config.Info; allowExternallyRemovedSkills?: boolean },
  ) {
    const skillRefsToCheck: Array<{ agentID: ConversationAgentID; ref: string }> = []
    for (const agentID of CONVERSATION_AGENT_IDS) {
      const caps = declared(config, agentID)
      const prior = options?.previousConfig && declared(options.previousConfig, agentID)
      for (const domain of ["skills", "mcp_servers"] as const) {
        const label = `${agentID} ${domain}`
        const { enabled, disabled } = caps[domain]
        assertDisjoint(unique(enabled, `${label}.enabled`), unique(disabled, `${label}.disabled`), label)
        for (const state of ["enabled", "disabled"] as const) {
          const previous = new Set(prior?.[domain][state])
          for (const ref of caps[domain][state]) {
            if (domain === "skills") {
              if (!options?.allowExternallyRemovedSkills && !previous.has(ref)) skillRefsToCheck.push({ agentID, ref })
            } else if (!Object.hasOwn(config.mcp ?? {}, ref)) {
              // A change that removes a referenced server creates a new invalid assignment.
              if (previous.has(ref) && !Object.hasOwn(options?.previousConfig?.mcp ?? {}, ref)) continue
              throw missingReference(agentID, domain, ref)
            }
          }
        }
      }
    }
    if (skillRefsToCheck.length > 0) {
      await withSkillCatalogReferenceRead(async () => {
        const installed = new Set((await loadSkills()).map((skill) => skill.name))
        for (const { agentID, ref } of skillRefsToCheck) {
          if (!installed.has(ref)) throw missingReference(agentID, "skills", ref)
        }
      })
    }
  }

  export async function resolveSkillSurface(input: {
    agentID: ConversationAgentID
    config: Config.Info
    runtime: SessionAgentRuntime
    availableToolNames?: Iterable<string>
    explicitSkillNames?: Iterable<string>
    activeSkillNames?: Iterable<string>
    installedSkills?: readonly SkillManager.Installed[]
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
      const installed = input.installedSkills ?? (await SkillManager.installed())
      const installedByName = new Map(installed.map((skill) => [skill.name, skill]))
      // Mentions are turn-local. A skill can leave the live inventory while
      // other tools are still settling. Persisted grants must still resolve.
      const explicit = unique([...(input.explicitSkillNames ?? [])], `${input.agentID} explicit Skill names`)
      const disabled = new Set(declared(input.config, input.agentID).skills.disabled)
      const mentioned = explicit.filter(name => {
        const skill = installedByName.get(name)
        return skill && !skillExclusion(skill, disabled)
      })
      const granted = input.activeSkillNames
        ? unique([...input.activeSkillNames], `${input.agentID} active Skill names`)
        : resolveEffectiveSkills({
            config: input.config,
            agentID: input.agentID,
            runtime: input.runtime,
            allowedToolIDs,
            availableToolNames,
            installed,
          }).effective_refs
      const effectiveSkillNames = [...new Set([...granted, ...mentioned])]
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
          skillPolicy: input.config.skill_policy,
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

  export async function settings(agentID: ConversationAgentID, inputConfig?: Config.Info): Promise<Settings> {
    return withSkillCatalogReferenceRead(async () => {
      const config = inputConfig ?? (await Config.get())
      const agent = await PrimaryAssistantRegistry.get(agentID, { config })
      const allowedToolIDs = AgentToolPool.visibleToolIDs(agent.tools)
      const [installed, effectiveMcp] = await joinAll([
        SkillManager.installed(),
        resolveEffectiveMcpServers({ config, agentID }),
      ])
      const effectiveSkills = resolveEffectiveSkills({
        config,
        agentID,
        runtime: agent,
        allowedToolIDs,
        installed,
      })
      const declaredTools = [...allowedToolIDs].sort()
      return Settings.parse({
        scope: { kind: "project", directory: Instance.project.worktree },
        agent_id: agentID,
        tools: { declared: declaredTools },
        skills: {
          policy: effectiveSkills.policy,
          effective_refs: effectiveSkills.effective_refs,
          items: effectiveSkills.items,
          installed,
        },
        mcp: {
          policy: effectiveMcp.policy,
          effective_server_refs: effectiveMcp.effective_server_refs,
          items: effectiveMcp.items,
          configured_server_refs: effectiveMcp.configured_server_refs,
        },
      })
    })
  }

  export async function harnessGrants(
    agentID: ConversationAgentID,
    input?: {
      config?: Config.Info
      sessionID?: string
      executionToolIDs?: Iterable<string>
      executionMcpToolRefs?: Iterable<CapabilityRef>
      skillRefs?: Iterable<string>
      includeMcpTools?: boolean
    },
  ) {
    const config = input?.config ?? (await Config.get())
    const agent = await PrimaryAssistantRegistry.get(agentID, { config })
    const selectedMcpServerRefs =
      input?.includeMcpTools === false ? [] : (await resolveEffectiveMcpServers({ config, agentID })).effective_server_refs
    const disabledMcpSet = new Set(declared(config, agentID).mcp_servers.disabled)
    const attachedMcpServerRefs =
      input?.includeMcpTools === false || !input?.sessionID
        ? []
        : HostSessionMcpRuntime.attachedServerGrants(input.sessionID).filter(
            (ref) => !disabledMcpSet.has(ref.local_ref),
          )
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
          resolveEffectiveSkills({
            config,
            agentID,
            runtime: agent,
            allowedToolIDs: AgentToolPool.visibleToolIDs(agent.tools),
            availableToolNames: new Set(toolIDs),
            installed: installedSkills.skills,
          }).effective_refs,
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
      owner_revision: canonicalDigestSource("conversation-harness-grants-v3", {
        agent_id: agentID,
        tool_ids: [...toolIDs].sort(compareCanonicalStrings),
        skill_refs: skillCapabilityRefs.map(CapabilityRefCodec.encode).sort(compareCanonicalStrings),
        mcp_server_refs: [...selectedMcpServerRefs].sort(compareCanonicalStrings),
        attached_mcp_server_refs: attachedMcpServerRefs.map(CapabilityRefCodec.encode).sort(compareCanonicalStrings),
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
        ...attachedMcpServerRefs.map((ref) => ({
          ref,
          access: "discover_execute" as const,
          descendant_scope: ["mcp_tool" as const, "mcp_prompt" as const, "mcp_resource" as const],
        })),
        ...mcpToolRefs.map((ref) => ({ ref, access: "discover_execute" as const })),
      ],
    })
  }

  function buildDomainItemPatch(
    existing: Config.ConversationCapabilityDomainConfig | undefined,
    ref: string,
    state: OverrideState,
  ): Record<string, unknown> | null {
    const enabled = new Set(existing?.enabled ?? [])
    const disabled = new Set(existing?.disabled ?? [])
    enabled.delete(ref)
    disabled.delete(ref)
    if (state === "enabled") enabled.add(ref)
    if (state === "disabled") disabled.add(ref)
    const nextEnabled = [...enabled].sort(compareCanonicalStrings)
    const nextDisabled = [...disabled].sort(compareCanonicalStrings)
    if (existing?.policy === undefined && nextEnabled.length === 0 && nextDisabled.length === 0) {
      return null
    }
    const patch: Record<string, unknown> = {}
    if (nextEnabled.length > 0) patch.enabled = nextEnabled
    else if (existing?.enabled !== undefined) patch.enabled = null
    if (nextDisabled.length > 0) patch.disabled = nextDisabled
    else if (existing?.disabled !== undefined) patch.disabled = null
    return patch
  }

  export async function update(agentID: ConversationAgentID, raw: z.input<typeof Update>) {
    const mutation = Update.parse(raw)
    const { effective } = await Config.updateProjectPatchAtomic(async (currentProject) => {
      const existingAgent = currentProject.primary_assistant_capabilities?.[agentID]
      if (mutation.kind === "policy") {
        return { primary_assistant_capabilities: { [agentID]: { [mutation.domain]: { policy: mutation.policy } } } }
      }
      const targetDomain = mutation.kind === "skill" ? "skills" : "mcp_servers"
      const otherDomain = mutation.kind === "skill" ? "mcp_servers" : "skills"
      // An explicit repeat is indistinguishable from an untouched reference in the merged candidate.
      if (mutation.state !== "inherit" && existingAgent?.[targetDomain]?.[mutation.state]?.includes(mutation.ref)) {
        const available = mutation.kind === "skill"
          ? (await SkillManager.installed()).some(skill => skill.name === mutation.ref)
          : Object.hasOwn((await Config.get()).mcp ?? {}, mutation.ref)
        if (!available) throw missingReference(agentID, targetDomain, mutation.ref)
      }
      const domainPatch = buildDomainItemPatch(existingAgent?.[targetDomain], mutation.ref, mutation.state)
      if (domainPatch === null && existingAgent?.[otherDomain] === undefined) {
        return {
          primary_assistant_capabilities: {
            [agentID]: null,
          },
        }
      }
      return {
        primary_assistant_capabilities: {
          [agentID]: {
            [targetDomain]: domainPatch,
          },
        },
      }
    })
    return settings(agentID, effective)
  }
}
