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
 * and Programmatic Tool Calling (PTC) exposure. Keep this module independent
 * of the session, permission, storage, and agent layers.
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
  /** Programmatic Tool Calling (`run_script`) bridge access level. */
  ptcAccess: ToolPtcAccess
}>

const PANEL_DESTRUCTIVE_TOOL_IDS = new Set<string>(["panel_cancel_task", "panel_delete_session"])

const panelManifestEntries = Object.fromEntries([
  ...PANEL_QUERY_TOOL_IDS.map((id) => [
    id,
    {
      observationOnly: true,
      workspaceReadOnly: true,
      ptcAccess: "none",
    } satisfies BuiltinToolManifestEntry,
  ]),
  ...PANEL_MUTATION_TOOL_IDS.map((id) => [
    id,
    {
      observationOnly: false,
      effectClass: PANEL_DESTRUCTIVE_TOOL_IDS.has(id) ? "destructive" : "external_effect",
      workspaceReadOnly: false,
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
    ptcAccess: "none",
  },
  get_continuous_goal: {
    observationOnly: true,
    workspaceReadOnly: true,
    ptcAccess: "readonly",
  },
  update_continuous_goal: {
    observationOnly: false,
    effectClass: "external_effect",
    workspaceReadOnly: false,
    ptcAccess: "none",
  },
  delegate_agent: {
    observationOnly: false,
    observationOnlyActions: ["list", "wait"],
    effectClass: "external_effect",
    workspaceReadOnly: false,
    ptcAccess: "readonly",
  },
  question: {
    observationOnly: true,
    workspaceReadOnly: true,
    ptcAccess: "none",
  },
  bash: {
    observationOnly: false,
    effectClass: "process",
    workspaceReadOnly: false,
    ptcAccess: "none",
  },
  process: {
    observationOnly: false,
    observationOnlyActions: ["list", "output"],
    effectClass: "process",
    workspaceReadOnly: false,
    ptcAccess: "readonly",
  },
  code_intel: {
    observationOnly: true,
    workspaceReadOnly: true,
    ptcAccess: "readonly",
  },
  run_script: {
    observationOnly: true,
    workspaceReadOnly: true,
    workspaceSerialized: true,
    ptcAccess: "none",
  },
  browser_preview: {
    observationOnly: false,
    effectClass: "process",
    workspaceReadOnly: false,
    ptcAccess: "none",
  },
  browser_preview_capture: {
    observationOnly: false,
    effectClass: "network_read",
    workspaceReadOnly: true,
    ptcAccess: "none",
  },
  browser_preview_capture_interaction_state: {
    observationOnly: false,
    effectClass: "network_read",
    workspaceReadOnly: true,
    ptcAccess: "none",
  },
  browser_session: {
    observationOnly: false,
    observationOnlyActions: ["tabs", "status"],
    effectClass: "network_read",
    workspaceReadOnly: false,
    ptcAccess: "dual",
  },
  browser_observe: {
    observationOnly: false,
    effectClass: "network_read",
    workspaceReadOnly: true,
    ptcAccess: "readonly",
  },
  browser_act: {
    observationOnly: false,
    effectClass: "external_effect",
    workspaceReadOnly: false,
    ptcAccess: "mutation_only",
  },
  browser_eval: {
    observationOnly: false,
    effectClass: "network_read",
    workspaceReadOnly: false,
    ptcAccess: "mutation_only",
  },
  computer_session: {
    observationOnly: false,
    observationOnlyActions: ["status", "health"],
    effectClass: "external_effect",
    workspaceReadOnly: false,
    ptcAccess: "dual",
  },
  computer_discover: {
    observationOnly: true,
    workspaceReadOnly: true,
    ptcAccess: "readonly",
  },
  computer_observe: {
    observationOnly: false,
    effectClass: "read_local",
    workspaceReadOnly: true,
    ptcAccess: "readonly",
  },
  computer_act: {
    observationOnly: false,
    effectClass: "external_effect",
    workspaceReadOnly: false,
    ptcAccess: "mutation_only",
  },
  capability_search: {
    observationOnly: true,
    workspaceReadOnly: true,
    ptcAccess: "none",
  },
  skill_market: {
    observationOnly: false,
    effectClass: "network_read",
    workspaceReadOnly: false,
    ptcAccess: "none",
  },
  // artifact_search and artifact_read emit turn-bound provenance references
  // (al_*, ar_*) verified against persisted top-level tool parts in
  // artifact-read-facts.ts and artifact-provenance-facts.ts; bridging them
  // inside run_script produces unselectable references that fail downstream.
  artifact_search: {
    observationOnly: true,
    workspaceReadOnly: true,
    ptcAccess: "none",
  },
  artifact_read: {
    observationOnly: true,
    workspaceReadOnly: true,
    ptcAccess: "none",
  },
  artifact_select: {
    observationOnly: true,
    workspaceReadOnly: true,
    ptcAccess: "none",
  },
  artifact_snapshot: {
    observationOnly: false,
    effectClass: "write_local",
    workspaceReadOnly: false,
    ptcAccess: "none",
  },
  artifact_publish: {
    observationOnly: false,
    effectClass: "external_effect",
    workspaceReadOnly: false,
    ptcAccess: "none",
  },
  read_agent_message: {
    observationOnly: true,
    workspaceReadOnly: true,
    ptcAccess: "none",
  },
  publish_interactive_artifact: {
    observationOnly: false,
    effectClass: "external_effect",
    workspaceReadOnly: false,
    ptcAccess: "none",
  },
  work_artifact_inspect: {
    observationOnly: true,
    workspaceReadOnly: true,
    ptcAccess: "readonly",
  },
  work_artifact_author: {
    observationOnly: false,
    effectClass: "write_local",
    workspaceReadOnly: false,
    ptcAccess: "mutation_only",
  },
  [WORK_ARTIFACT_VALIDATE_TOOL_ID]: {
    observationOnly: false,
    effectClass: "write_local",
    workspaceReadOnly: false,
    workspaceSerialized: false,
    ptcAccess: "mutation_only",
  },
  work_artifact_deliver: {
    observationOnly: false,
    effectClass: "external_effect",
    workspaceReadOnly: false,
    ptcAccess: "none",
  },
  read: {
    observationOnly: true,
    workspaceReadOnly: true,
    ptcAccess: "readonly",
  },
  glob: {
    observationOnly: true,
    workspaceReadOnly: true,
    ptcAccess: "readonly",
  },
  search_code: {
    observationOnly: true,
    workspaceReadOnly: true,
    ptcAccess: "readonly",
  },
  list: {
    observationOnly: true,
    workspaceReadOnly: true,
    ptcAccess: "readonly",
  },
  edit: {
    observationOnly: false,
    effectClass: "write_local",
    workspaceReadOnly: false,
    ptcAccess: "mutation_only",
  },
  write: {
    observationOnly: false,
    effectClass: "write_local",
    workspaceReadOnly: false,
    ptcAccess: "mutation_only",
  },
  webfetch: {
    observationOnly: false,
    effectClass: "network_read",
    workspaceReadOnly: true,
    ptcAccess: "readonly",
  },
  todo: {
    observationOnly: true,
    workspaceReadOnly: true,
    ptcAccess: "dual",
  },
  websearch: {
    observationOnly: false,
    effectClass: "network_read",
    workspaceReadOnly: true,
    ptcAccess: "readonly",
  },
  external_code_search: {
    observationOnly: false,
    effectClass: "network_read",
    workspaceReadOnly: true,
    ptcAccess: "readonly",
  },
  skill: {
    observationOnly: true,
    workspaceReadOnly: true,
    ptcAccess: "none",
  },
  mission_skill: {
    observationOnly: true,
    workspaceReadOnly: true,
    ptcAccess: "none",
  },
  apply_patch: {
    observationOnly: false,
    effectClass: "write_local",
    workspaceReadOnly: false,
    ptcAccess: "mutation_only",
  },
  memory: {
    observationOnly: false,
    observationOnlyActions: ["session_read", "project_read", "search", "get", "list", "history_search", "history_context"],
    effectClass: "write_local",
    workspaceReadOnly: false,
    ptcAccess: "dual",
  },
  schedule: {
    observationOnly: false,
    observationOnlyActions: ["list", "history", "list_event"],
    effectClass: "external_effect",
    workspaceReadOnly: false,
    ptcAccess: "none",
  },
  ...panelManifestEntries,
  expert_squad_author: {
    observationOnly: false,
    effectClass: "write_local",
    workspaceReadOnly: false,
    ptcAccess: "none",
  },
  evolve_expert_squad_from_feedback: {
    observationOnly: false,
    effectClass: "write_local",
    workspaceReadOnly: false,
    ptcAccess: "none",
  },
  mission_state: {
    observationOnly: true,
    workspaceReadOnly: true,
    ptcAccess: "none",
  },
  scheduler_message: {
    observationOnly: false,
    effectClass: "external_effect",
    workspaceReadOnly: false,
    ptcAccess: "none",
  },
  wait: {
    observationOnly: true,
    workspaceReadOnly: true,
    ptcAccess: "none",
  },
  request_orchestrator_decision: {
    observationOnly: true,
    workspaceReadOnly: true,
    ptcAccess: "none",
  },
  send_mailbox_message: {
    observationOnly: false,
    effectClass: "external_effect",
    workspaceReadOnly: false,
    ptcAccess: "none",
  },
  analytics: {
    observationOnly: true,
    workspaceReadOnly: true,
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

export function getBuiltinToolManifest(toolName: string): BuiltinToolManifestEntry | undefined {
  return Object.hasOwn(BUILTIN_TOOL_MANIFEST, toolName)
    ? BUILTIN_TOOL_MANIFEST[toolName as GlobalToolID]
    : undefined
}

export const MANIFEST_OBSERVATION_ONLY_BUILTINS: ReadonlySet<string> = new Set(
  manifestKeys.filter((id) => BUILTIN_TOOL_MANIFEST[id as GlobalToolID].observationOnly),
)

export const MANIFEST_OBSERVATION_ONLY_BUILTIN_ACTIONS: ReadonlyMap<string, ReadonlySet<unknown>> = new Map(
  manifestKeys.flatMap((id) => {
    const entry: BuiltinToolManifestEntry = BUILTIN_TOOL_MANIFEST[id as GlobalToolID]
    return entry.observationOnlyActions?.length ? [[id, new Set<unknown>(entry.observationOnlyActions)] as const] : []
  }),
)

export const MANIFEST_WORKSPACE_READ_ONLY_BUILTINS: ReadonlySet<string> = new Set(
  manifestKeys.filter((id) => BUILTIN_TOOL_MANIFEST[id as GlobalToolID].workspaceReadOnly),
)

export const MANIFEST_BUILTIN_EFFECTS: ReadonlyMap<string, ToolManifestEffectClass> = new Map(
  manifestKeys.flatMap((id) => {
    const entry: BuiltinToolManifestEntry = BUILTIN_TOOL_MANIFEST[id as GlobalToolID]
    return entry.effectClass ? [[id, entry.effectClass] as const] : []
  }),
)
