import { PANEL_MUTATION_TOOL_IDS, PANEL_QUERY_TOOL_IDS } from "@/panel/action-ids"
import { WORK_ARTIFACT_VALIDATE_TOOL_ID } from "@/work-artifact/profile-registry"
import { GLOBAL_TOOL_IDS } from "./tool-id-catalog"

export type GlobalToolID = (typeof GLOBAL_TOOL_IDS)[number]

export type ToolManifestEffectClass =
  | "read_local"
  | "write_local"
  | "process"
  | "network_read"
  | "external_effect"
  | "credential_release"
  | "destructive"

export type ToolPtcAccess = "none" | "readonly" | "mutation_only" | "dual"

/**
 * Single declarative source of truth for built-in tool metadata across
 * permission classification, workspace read-only/serialization semantics,
 * observation micro-compaction protection, and Programmatic Tool Calling (PTC)
 * exposure. Pure-data leaf module — zero runtime dependencies on session,
 * permission, storage, or agent layers.
 */
export type BuiltinToolManifestEntry = Readonly<{
  /** True when the tool requires no default permission prompt unless dynamic arguments elevate it. */
  observationOnly: boolean
  /** Specific `action` argument values that remain observation-only on multi-action tools. */
  observationOnlyActions?: readonly string[]
  /** Default permission effect class when the tool is not pure observation-only. */
  effectClass?: ToolManifestEffectClass
  /** True when invoking the tool cannot mutate the project workspace (skips Git snapshot/diff). */
  workspaceReadOnly: boolean
  /**
   * Optional explicit override for workspace serialization through
   * `ToolTurnExecutionCoordinator` (defaults to `effectClass === "write_local" || effectClass === "process"`).
   */
  workspaceSerialized?: boolean
  /** True when completed tool output holds durable state/SOP/control semantics and must never be micro-compacted. */
  microCompactionProtected: boolean
  /** Programmatic Tool Calling (`run_script`) bridge access level. */
  ptcAccess: ToolPtcAccess
}>

const PANEL_DESTRUCTIVE_TOOL_IDS = new Set<string>(["panel_cancel_task", "panel_delete_session"])
const PANEL_MICRO_COMPACTION_PROTECTED_TOOL_IDS = new Set<string>(["panel_complete_mission", "panel_block_mission"])

const panelManifestEntries = Object.fromEntries([
  ...PANEL_QUERY_TOOL_IDS.map((id) => [
    id,
    {
      observationOnly: true,
      workspaceReadOnly: true,
      microCompactionProtected: false,
      ptcAccess: "none",
    } satisfies BuiltinToolManifestEntry,
  ]),
  ...PANEL_MUTATION_TOOL_IDS.map((id) => [
    id,
    {
      observationOnly: false,
      effectClass: PANEL_DESTRUCTIVE_TOOL_IDS.has(id) ? "destructive" : "external_effect",
      workspaceReadOnly: false,
      microCompactionProtected: PANEL_MICRO_COMPACTION_PROTECTED_TOOL_IDS.has(id),
      ptcAccess: "none",
    } satisfies BuiltinToolManifestEntry,
  ]),
]) as Record<
  (typeof PANEL_QUERY_TOOL_IDS)[number] | (typeof PANEL_MUTATION_TOOL_IDS)[number],
  BuiltinToolManifestEntry & { readonly ptcAccess: "none" }
>

export const BUILTIN_TOOL_MANIFEST = Object.freeze({
  create_continuous_goal: {
    observationOnly: false,
    effectClass: "external_effect",
    workspaceReadOnly: false,
    microCompactionProtected: true,
    ptcAccess: "none",
  },
  get_continuous_goal: {
    observationOnly: true,
    workspaceReadOnly: true,
    microCompactionProtected: true,
    ptcAccess: "readonly",
  },
  update_continuous_goal: {
    observationOnly: false,
    effectClass: "external_effect",
    workspaceReadOnly: false,
    microCompactionProtected: true,
    ptcAccess: "none",
  },
  delegate_agent: {
    observationOnly: false,
    observationOnlyActions: ["list", "wait"],
    effectClass: "external_effect",
    workspaceReadOnly: false,
    microCompactionProtected: false,
    ptcAccess: "readonly",
  },
  question: {
    observationOnly: true,
    workspaceReadOnly: true,
    microCompactionProtected: true,
    ptcAccess: "none",
  },
  bash: {
    observationOnly: false,
    effectClass: "process",
    workspaceReadOnly: false,
    microCompactionProtected: false,
    ptcAccess: "none",
  },
  process: {
    observationOnly: false,
    observationOnlyActions: ["list", "output"],
    effectClass: "process",
    workspaceReadOnly: false,
    microCompactionProtected: false,
    ptcAccess: "readonly",
  },
  code_intel: {
    observationOnly: true,
    workspaceReadOnly: true,
    microCompactionProtected: false,
    ptcAccess: "readonly",
  },
  run_script: {
    observationOnly: true,
    workspaceReadOnly: true,
    workspaceSerialized: true,
    microCompactionProtected: false,
    ptcAccess: "none",
  },
  browser_preview: {
    observationOnly: false,
    effectClass: "process",
    workspaceReadOnly: false,
    microCompactionProtected: false,
    ptcAccess: "none",
  },
  browser_preview_capture: {
    observationOnly: false,
    effectClass: "network_read",
    workspaceReadOnly: true,
    microCompactionProtected: false,
    ptcAccess: "none",
  },
  browser_preview_capture_interaction_state: {
    observationOnly: false,
    effectClass: "network_read",
    workspaceReadOnly: true,
    microCompactionProtected: false,
    ptcAccess: "none",
  },
  browser_session: {
    observationOnly: false,
    observationOnlyActions: ["tabs", "status"],
    effectClass: "network_read",
    workspaceReadOnly: false,
    microCompactionProtected: false,
    ptcAccess: "none",
  },
  browser_observe: {
    observationOnly: false,
    effectClass: "network_read",
    workspaceReadOnly: true,
    microCompactionProtected: false,
    ptcAccess: "readonly",
  },
  browser_act: {
    observationOnly: false,
    effectClass: "external_effect",
    workspaceReadOnly: false,
    microCompactionProtected: false,
    ptcAccess: "none",
  },
  browser_eval: {
    observationOnly: false,
    effectClass: "network_read",
    workspaceReadOnly: false,
    microCompactionProtected: false,
    ptcAccess: "none",
  },
  computer_session: {
    observationOnly: false,
    observationOnlyActions: ["status", "health"],
    effectClass: "external_effect",
    workspaceReadOnly: false,
    microCompactionProtected: false,
    ptcAccess: "none",
  },
  computer_discover: {
    observationOnly: true,
    workspaceReadOnly: true,
    microCompactionProtected: false,
    ptcAccess: "readonly",
  },
  computer_observe: {
    observationOnly: false,
    effectClass: "read_local",
    workspaceReadOnly: true,
    microCompactionProtected: false,
    ptcAccess: "readonly",
  },
  computer_act: {
    observationOnly: false,
    effectClass: "external_effect",
    workspaceReadOnly: false,
    microCompactionProtected: false,
    ptcAccess: "none",
  },
  capability_search: {
    observationOnly: true,
    workspaceReadOnly: true,
    microCompactionProtected: true,
    ptcAccess: "none",
  },
  skill_market: {
    observationOnly: false,
    effectClass: "network_read",
    workspaceReadOnly: false,
    microCompactionProtected: false,
    ptcAccess: "none",
  },
  artifact_search: {
    observationOnly: true,
    workspaceReadOnly: true,
    microCompactionProtected: false,
    ptcAccess: "readonly",
  },
  artifact_read: {
    observationOnly: true,
    workspaceReadOnly: true,
    microCompactionProtected: false,
    ptcAccess: "readonly",
  },
  artifact_select: {
    observationOnly: true,
    workspaceReadOnly: true,
    microCompactionProtected: false,
    ptcAccess: "none",
  },
  artifact_snapshot: {
    observationOnly: false,
    effectClass: "write_local",
    workspaceReadOnly: false,
    microCompactionProtected: false,
    ptcAccess: "none",
  },
  artifact_publish: {
    observationOnly: false,
    effectClass: "external_effect",
    workspaceReadOnly: false,
    microCompactionProtected: false,
    ptcAccess: "none",
  },
  read_agent_message: {
    observationOnly: true,
    workspaceReadOnly: true,
    microCompactionProtected: false,
    ptcAccess: "none",
  },
  publish_interactive_artifact: {
    observationOnly: false,
    effectClass: "external_effect",
    workspaceReadOnly: false,
    microCompactionProtected: false,
    ptcAccess: "none",
  },
  work_artifact_inspect: {
    observationOnly: true,
    workspaceReadOnly: true,
    microCompactionProtected: false,
    ptcAccess: "readonly",
  },
  work_artifact_author: {
    observationOnly: false,
    effectClass: "write_local",
    workspaceReadOnly: false,
    microCompactionProtected: false,
    ptcAccess: "none",
  },
  [WORK_ARTIFACT_VALIDATE_TOOL_ID]: {
    observationOnly: false,
    effectClass: "write_local",
    workspaceReadOnly: false,
    workspaceSerialized: false,
    microCompactionProtected: false,
    ptcAccess: "none",
  },
  work_artifact_deliver: {
    observationOnly: false,
    effectClass: "external_effect",
    workspaceReadOnly: false,
    microCompactionProtected: false,
    ptcAccess: "none",
  },
  read: {
    observationOnly: true,
    workspaceReadOnly: true,
    microCompactionProtected: false,
    ptcAccess: "readonly",
  },
  glob: {
    observationOnly: true,
    workspaceReadOnly: true,
    microCompactionProtected: false,
    ptcAccess: "readonly",
  },
  search_code: {
    observationOnly: true,
    workspaceReadOnly: true,
    microCompactionProtected: false,
    ptcAccess: "readonly",
  },
  list: {
    observationOnly: true,
    workspaceReadOnly: true,
    microCompactionProtected: false,
    ptcAccess: "readonly",
  },
  edit: {
    observationOnly: false,
    effectClass: "write_local",
    workspaceReadOnly: false,
    microCompactionProtected: false,
    ptcAccess: "mutation_only",
  },
  write: {
    observationOnly: false,
    effectClass: "write_local",
    workspaceReadOnly: false,
    microCompactionProtected: false,
    ptcAccess: "mutation_only",
  },
  webfetch: {
    observationOnly: false,
    effectClass: "network_read",
    workspaceReadOnly: true,
    microCompactionProtected: false,
    ptcAccess: "readonly",
  },
  todo: {
    observationOnly: true,
    workspaceReadOnly: true,
    microCompactionProtected: true,
    ptcAccess: "dual",
  },
  websearch: {
    observationOnly: false,
    effectClass: "network_read",
    workspaceReadOnly: true,
    microCompactionProtected: false,
    ptcAccess: "readonly",
  },
  external_code_search: {
    observationOnly: false,
    effectClass: "network_read",
    workspaceReadOnly: true,
    microCompactionProtected: false,
    ptcAccess: "readonly",
  },
  skill: {
    observationOnly: true,
    workspaceReadOnly: true,
    microCompactionProtected: true,
    ptcAccess: "none",
  },
  mission_skill: {
    observationOnly: true,
    workspaceReadOnly: true,
    microCompactionProtected: true,
    ptcAccess: "none",
  },
  apply_patch: {
    observationOnly: false,
    effectClass: "write_local",
    workspaceReadOnly: false,
    microCompactionProtected: false,
    ptcAccess: "mutation_only",
  },
  memory: {
    observationOnly: false,
    observationOnlyActions: ["session_read", "project_read", "search", "get", "list", "history_search", "history_context"],
    effectClass: "write_local",
    workspaceReadOnly: false,
    microCompactionProtected: true,
    ptcAccess: "dual",
  },
  schedule: {
    observationOnly: false,
    observationOnlyActions: ["list", "history", "list_event"],
    effectClass: "external_effect",
    workspaceReadOnly: false,
    microCompactionProtected: false,
    ptcAccess: "none",
  },
  ...panelManifestEntries,
  expert_squad_author: {
    observationOnly: false,
    effectClass: "write_local",
    workspaceReadOnly: false,
    microCompactionProtected: false,
    ptcAccess: "none",
  },
  evolve_expert_squad_from_feedback: {
    observationOnly: false,
    effectClass: "write_local",
    workspaceReadOnly: false,
    microCompactionProtected: false,
    ptcAccess: "none",
  },
  mission_state: {
    observationOnly: true,
    workspaceReadOnly: true,
    microCompactionProtected: true,
    ptcAccess: "none",
  },
  scheduler_message: {
    observationOnly: false,
    effectClass: "external_effect",
    workspaceReadOnly: false,
    microCompactionProtected: false,
    ptcAccess: "none",
  },
  wait: {
    observationOnly: true,
    workspaceReadOnly: true,
    microCompactionProtected: true,
    ptcAccess: "none",
  },
  request_orchestrator_decision: {
    observationOnly: true,
    workspaceReadOnly: true,
    microCompactionProtected: true,
    ptcAccess: "none",
  },
  send_mailbox_message: {
    observationOnly: false,
    effectClass: "external_effect",
    workspaceReadOnly: false,
    microCompactionProtected: false,
    ptcAccess: "none",
  },
  analytics: {
    observationOnly: true,
    workspaceReadOnly: true,
    microCompactionProtected: false,
    ptcAccess: "none",
  },
} as const satisfies Record<GlobalToolID, BuiltinToolManifestEntry>)

const manifestKeys = Object.keys(BUILTIN_TOOL_MANIFEST)
const manifestKeySet = new Set<string>(manifestKeys)
const missingFromManifest = GLOBAL_TOOL_IDS.filter((id) => !manifestKeySet.has(id))
const extraInManifest = manifestKeys.filter((id) => !(GLOBAL_TOOL_IDS as readonly string[]).includes(id))
if (missingFromManifest.length > 0 || extraInManifest.length > 0) {
  throw new Error(
    `Builtin tool manifest drift: missing=${missingFromManifest.join(",") || "none"}; extra=${extraInManifest.join(",") || "none"}`,
  )
}

export type ManifestPtcToolName = {
  [K in GlobalToolID]: (typeof BUILTIN_TOOL_MANIFEST)[K]["ptcAccess"] extends "none" ? never : K
}[GlobalToolID]

export type ManifestPtcMutationOnlyToolName = {
  [K in GlobalToolID]: (typeof BUILTIN_TOOL_MANIFEST)[K]["ptcAccess"] extends "mutation_only" ? K : never
}[GlobalToolID]

export function getBuiltinToolManifest(toolName: string): BuiltinToolManifestEntry | undefined {
  return Object.hasOwn(BUILTIN_TOOL_MANIFEST, toolName)
    ? BUILTIN_TOOL_MANIFEST[toolName as GlobalToolID]
    : undefined
}

export const MANIFEST_OBSERVATION_ONLY_BUILTINS: ReadonlySet<string> = new Set(
  manifestKeys.filter((id) => (BUILTIN_TOOL_MANIFEST[id as GlobalToolID] as BuiltinToolManifestEntry).observationOnly),
)

export const MANIFEST_OBSERVATION_ONLY_BUILTIN_ACTIONS: ReadonlyMap<string, ReadonlySet<unknown>> = new Map(
  manifestKeys.flatMap((id) => {
    const entry: BuiltinToolManifestEntry = BUILTIN_TOOL_MANIFEST[id as GlobalToolID]
    return entry.observationOnlyActions?.length ? [[id, new Set<unknown>(entry.observationOnlyActions)] as const] : []
  }),
)

export const MANIFEST_WORKSPACE_READ_ONLY_BUILTINS: ReadonlySet<string> = new Set(
  manifestKeys.filter((id) => (BUILTIN_TOOL_MANIFEST[id as GlobalToolID] as BuiltinToolManifestEntry).workspaceReadOnly),
)

export const MANIFEST_BUILTIN_EFFECTS: ReadonlyMap<string, ToolManifestEffectClass> = new Map(
  manifestKeys.flatMap((id) => {
    const entry: BuiltinToolManifestEntry = BUILTIN_TOOL_MANIFEST[id as GlobalToolID]
    return entry.effectClass ? [[id, entry.effectClass] as const] : []
  }),
)

export const MANIFEST_MICRO_COMPACTION_PROTECTED_BUILTINS: ReadonlySet<string> = new Set(
  manifestKeys.filter(
    (id) => (BUILTIN_TOOL_MANIFEST[id as GlobalToolID] as BuiltinToolManifestEntry).microCompactionProtected,
  ),
)

export const MANIFEST_PTC_MUTATION_ONLY_TOOL_NAMES: readonly ManifestPtcMutationOnlyToolName[] = Object.freeze(
  manifestKeys.filter(
    (id): id is ManifestPtcMutationOnlyToolName =>
      (BUILTIN_TOOL_MANIFEST[id as GlobalToolID] as BuiltinToolManifestEntry).ptcAccess === "mutation_only",
  ),
)

export const MANIFEST_PTC_TOOL_NAMES: readonly ManifestPtcToolName[] = Object.freeze([
  ...manifestKeys.filter((id): id is ManifestPtcToolName => {
    const access = (BUILTIN_TOOL_MANIFEST[id as GlobalToolID] as BuiltinToolManifestEntry).ptcAccess
    return access === "readonly" || access === "dual"
  }),
  ...MANIFEST_PTC_MUTATION_ONLY_TOOL_NAMES,
])
