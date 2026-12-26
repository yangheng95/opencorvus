import z from "zod"
import { CapabilityRules } from "@/capability/rules"
import { CONTINUOUS_GOAL_TOOL_IDS } from "@/continuous-goal/schema"
import { PANEL_LEAF_TOOL_IDS } from "@/panel/action-ids"
import { getBuiltinToolManifest } from "@/tool/tool-manifest"
import { GLOBAL_TOOL_IDS } from "@/tool/tool-id-catalog"
import { WORK_ARTIFACT_PARENT_ONLY_TOOL_IDS } from "@/work-artifact/profile-registry"
import { AgentRoleContract, type AgentRoleID } from "./role-contract"
import { RuntimeTemplateID, type RuntimeTemplateID as RuntimeTemplateIDValue } from "./runtime-template-id"
import { RuntimeTemplateRegistry } from "./runtime-template-registry"
import { AgentToolPool } from "./tool-pool-contract"

export const AgentProfileKind = z.enum([
  "primary",
  "host",
  "helper",
  "runtime-template",
  "session-local-subagent",
])
export type AgentProfileKind = z.infer<typeof AgentProfileKind>

export const AgentWorktreePolicy = z.enum(["inherit", "isolated-task-worktree", "explicit"])
export type AgentWorktreePolicy = z.infer<typeof AgentWorktreePolicy>

export const AgentProfileSchema = z
  .object({
    id: z.string().min(1),
    kind: AgentProfileKind,
    description: z.string().min(1),
    prompt: z
      .object({
        mode: z.enum(["override", "append", "complete", "none"]),
        seed: z.string().optional(),
      })
      .strict(),
    toolSet: z
      .object({
        global: z.array(z.string()).readonly(),
        private: z.array(z.string()).readonly(),
        routineCore: z.array(z.string()).readonly().optional(),
        defaultSwitches: z.record(z.string(), z.boolean()).readonly(),
        disabled: z.array(z.string()).readonly(),
      })
      .strict(),
    permission: z
      .object({
        readOnly: z.boolean(),
        deniedTools: z.array(z.string()).readonly(),
      })
      .strict(),
    worktreePolicy: AgentWorktreePolicy,
    runtime: z
      .object({
        dispatchAdapterID: z.string().min(1).optional(),
        skillMountable: z.boolean(),
        exactRuntimeContract: z.boolean(),
        broadProjectSourceWork: z.boolean(),
      })
      .strict(),
  })
  .strict()

export type AgentProfile = Readonly<z.infer<typeof AgentProfileSchema>>

export const DELEGATED_SUBAGENT_PROFILE_IDS = Object.freeze(["delegated-default", "delegated-read-only"] as const)
export type DelegatedSubagentProfileID = (typeof DELEGATED_SUBAGENT_PROFILE_IDS)[number]

const DELEGATED_BASE_DISABLED_TOOLS: readonly string[] = Object.freeze([
  "delegate_agent",
  ...CONTINUOUS_GOAL_TOOL_IDS,
  ...PANEL_LEAF_TOOL_IDS,
  "schedule",
  "mission_state",
  "question",
  "memory",
  ...WORK_ARTIFACT_PARENT_ONLY_TOOL_IDS,
])

const DELEGATED_READ_ONLY_DISABLED_TOOLS: readonly string[] = Object.freeze([
  ...new Set([
    ...DELEGATED_BASE_DISABLED_TOOLS,
    // An absent action cannot prove a mixed-effect tool safe for the whole delegation.
    ...GLOBAL_TOOL_IDS.filter((toolID) => getBuiltinToolManifest(toolID)?.workspaceReadOnly !== true),
  ]),
])

function deepFreeze<T>(value: T): T {
  if (!value || typeof value !== "object") return value
  for (const child of Object.values(value as Record<string, unknown>)) {
    deepFreeze(child)
  }
  return Object.freeze(value)
}

function worktreePolicyForTemplate(id: RuntimeTemplateIDValue): AgentWorktreePolicy {
  if (id === "build") return "isolated-task-worktree"
  return "inherit"
}

function isReadOnlyTemplate(id: RuntimeTemplateIDValue): boolean {
  const pool = AgentToolPool.runtimeTemplateAssignment(id)
  const switches = pool.defaultRuntimeToolSwitches ?? {}
  const enabledTools = [...pool.global, ...pool.private].filter((toolID) => switches[toolID] !== false)
  return !enabledTools.some((toolID) => toolID === "edit" || toolID === "write" || toolID === "bash")
}

function buildRoleProfile(roleID: AgentRoleID): AgentProfile {
  const role = AgentRoleContract.get(roleID)
  const pool = AgentToolPool.assignment(roleID)
  return deepFreeze(
    AgentProfileSchema.parse({
      id: role.id,
      kind: role.controlSurface,
      description: role.description,
      prompt: {
        mode: role.promptConfigMode,
      },
      toolSet: {
        global: [...pool.global],
        private: [...pool.private],
        ...(role.routineCoreTools ? { routineCore: [...role.routineCoreTools] } : {}),
        defaultSwitches: { ...(pool.defaultRuntimeToolSwitches ?? {}) },
        disabled: [],
      },
      permission: {
        readOnly: false,
        deniedTools: [],
      },
      worktreePolicy: role.controlSurface === "host" ? "explicit" : "inherit",
      runtime: {
        skillMountable: role.controlSurface !== "helper",
        exactRuntimeContract: role.runtimeContractRequired,
        broadProjectSourceWork: role.id === "coding" || role.id === "chat" || role.id === "work",
      },
    }),
  )
}

function buildRuntimeTemplateProfile(templateID: RuntimeTemplateIDValue): AgentProfile {
  const contract = RuntimeTemplateRegistry.get(templateID)
  const defaultSwitches = AgentToolPool.defaultRuntimeToolSwitchesForRuntimeTemplate(templateID)
  const disabled = Object.entries(defaultSwitches)
    .filter(([, enabled]) => enabled === false)
    .map(([toolID]) => toolID)
  return deepFreeze(
    AgentProfileSchema.parse({
      id: contract.id,
      kind: "runtime-template",
      description: contract.description,
      prompt: {
        mode: "complete",
        seed: contract.corePromptSeed,
      },
      toolSet: {
        global: [...contract.baseToolPool.global],
        private: [...contract.baseToolPool.private],
        defaultSwitches,
        disabled,
      },
      permission: {
        readOnly: isReadOnlyTemplate(templateID),
        deniedTools: [],
      },
      worktreePolicy: worktreePolicyForTemplate(templateID),
      runtime: {
        dispatchAdapterID: contract.dispatchAdapterID,
        skillMountable: contract.skillMountable,
        exactRuntimeContract: contract.exactRuntimeContract,
        broadProjectSourceWork: contract.broadProjectSourceWork,
      },
    }),
  )
}

function buildDelegatedProfiles(): Record<DelegatedSubagentProfileID, AgentProfile> {
  return {
    "delegated-default": deepFreeze(
      AgentProfileSchema.parse({
        id: "delegated-default",
        kind: "session-local-subagent",
        description: "Session-local delegated child agent sharing parent workspace with bounded tool isolation.",
        prompt: { mode: "append" },
        toolSet: {
          global: [],
          private: [],
          defaultSwitches: Object.fromEntries(DELEGATED_BASE_DISABLED_TOOLS.map((toolID) => [toolID, false])),
          disabled: [...DELEGATED_BASE_DISABLED_TOOLS],
        },
        permission: {
          readOnly: false,
          deniedTools: [...DELEGATED_BASE_DISABLED_TOOLS],
        },
        worktreePolicy: "inherit",
        runtime: {
          skillMountable: true,
          exactRuntimeContract: false,
          broadProjectSourceWork: true,
        },
      }),
    ),
    "delegated-read-only": deepFreeze(
      AgentProfileSchema.parse({
        id: "delegated-read-only",
        kind: "session-local-subagent",
        description: "Read-only session-local delegated child agent restricted to workspace observation and research.",
        prompt: { mode: "append" },
        toolSet: {
          global: [],
          private: [],
          defaultSwitches: Object.fromEntries(DELEGATED_READ_ONLY_DISABLED_TOOLS.map((toolID) => [toolID, false])),
          disabled: [...DELEGATED_READ_ONLY_DISABLED_TOOLS],
        },
        permission: {
          readOnly: true,
          deniedTools: [...DELEGATED_READ_ONLY_DISABLED_TOOLS],
        },
        worktreePolicy: "inherit",
        runtime: {
          skillMountable: true,
          exactRuntimeContract: false,
          broadProjectSourceWork: false,
        },
      }),
    ),
  }
}

let cachedProfiles: ReadonlyMap<string, AgentProfile> | undefined

function profileMap(): ReadonlyMap<string, AgentProfile> {
  if (cachedProfiles) return cachedProfiles
  const map = new Map<string, AgentProfile>()
  for (const roleID of AgentRoleContract.ids) {
    map.set(roleID, buildRoleProfile(roleID))
  }
  for (const templateID of RuntimeTemplateID.ids) {
    map.set(templateID, buildRuntimeTemplateProfile(templateID))
  }
  for (const [id, profile] of Object.entries(buildDelegatedProfiles())) {
    map.set(id, profile)
  }
  cachedProfiles = map
  return map
}

/**
 * Unified declarative Agent Profile registry converging fixed roles,
 * runtime templates, and session-local delegated subagents behind one
 * strongly-typed, deeply-frozen contract.
 */
export const AgentProfileRegistry = Object.freeze({
  ids(): string[] {
    return [...profileMap().keys()]
  },
  tryGet(id: string): AgentProfile | undefined {
    return profileMap().get(id)
  },
  get(id: string): AgentProfile {
    const profile = profileMap().get(id)
    if (!profile) throw new Error(`Unknown AgentProfile: ${JSON.stringify(id)}`)
    return profile
  },
  list(kind?: AgentProfileKind): readonly AgentProfile[] {
    const all = [...profileMap().values()]
    return kind ? all.filter((profile) => profile.kind === kind) : all
  },
  resolveDelegatedProfile(input?: { readOnly?: boolean }): AgentProfile {
    return profileMap().get(input?.readOnly ? "delegated-read-only" : "delegated-default")!
  },
  mergeDelegatedPermissions(
    profile: AgentProfile,
    parentPermission?: CapabilityRules.Ruleset,
  ): CapabilityRules.Ruleset {
    const denied: CapabilityRules.Ruleset = profile.permission.deniedTools.map((permission) => ({
      permission,
      pattern: "*",
      action: "deny" as const,
    }))
    return CapabilityRules.merge(parentPermission ?? [], denied)
  },
})
