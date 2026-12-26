import { CONTINUOUS_GOAL_TOOL_IDS } from "@/continuous-goal/schema"
import type { SessionKind } from "@/session/session.sql"
import { WORK_ARTIFACT_INSPECT_TOOL_ID } from "@/work-artifact/profile-registry"

/**
 * Core universal tools declared as the default Revision-0 routine surface for
 * interactive `coding` conversations (projected onto `AgentProfile.toolSet.routineCore`).
 * Specialist and extension tools remain authorized in the role's harness grants
 * and reveal monotonically on demand via `capability_search`.
 */
export const CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS: ReadonlySet<string> = new Set([
  "apply_patch",
  "bash",
  "capability_search",
  "code_intel",
  ...CONTINUOUS_GOAL_TOOL_IDS,
  "delegate_agent",
  "edit",
  "glob",
  "list",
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

/**
 * Lean Revision-0 routine surface for `--profile cli-minimal` (aligned with
 * DeepSeek Harness Minimal Mode): core file/shell/search primitives only
 * (8 active tools after model-aware primary edit selection).
 */
export const CLI_MINIMAL_CORE_ROUTINE_TOOL_IDS: ReadonlySet<string> = new Set([
  "apply_patch",
  "bash",
  "edit",
  "glob",
  "list",
  "process",
  "read",
  "search_code",
  "write",
])

const CODING_ROUTINE_CORE_TOOLS = Object.freeze([...CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS].sort())
const CHAT_ROUTINE_CORE_TOOLS = Object.freeze([...CONVERSATION_CHAT_CORE_ROUTINE_TOOL_IDS].sort())
const WORK_ROUTINE_CORE_TOOLS = Object.freeze([...CONVERSATION_WORK_CORE_ROUTINE_TOOL_IDS].sort())

const FIXED_AGENT_ROLE_IDS = Object.freeze([
  "coding",
  "chat",
  "work",
  "compaction",
  "title",
  "summary",
  "prediction",
  "memory",
  "control",
  "orchestrator",
  "mission",
] as const)

export type AgentRoleID = (typeof FIXED_AGENT_ROLE_IDS)[number]
type AgentArchetype = "host" | "worker"
type AgentControlSurface = "host" | "primary" | "helper"

export interface AgentRoleContract {
  readonly id: AgentRoleID
  readonly archetype: AgentArchetype
  readonly controlSurface: AgentControlSurface
  readonly description: string
  readonly promptEditable: boolean
  readonly defaultPromptRequired: boolean
  readonly promptConfigMode: "override" | "append" | "none"
  readonly sessionKind: SessionKind | null
  readonly runtimeContractRequired: boolean
  readonly routineCoreTools?: readonly string[]
}

interface FixedRoleDefinition {
  archetype: AgentArchetype
  controlSurface: AgentControlSurface
  description: string
  promptEditable: boolean
  defaultPromptRequired: boolean
  promptConfigMode: AgentRoleContract["promptConfigMode"]
  sessionKind: SessionKind | null
  runtimeContractRequired: boolean
  routineCoreTools?: readonly string[]
}

const definitions = {
  coding: {
    archetype: "worker",
    controlSurface: "primary",
    description: "Direct coding assistant for ad hoc workspace edits outside the task workflow.",
    promptEditable: true,
    defaultPromptRequired: true,
    promptConfigMode: "override",
    sessionKind: null,
    runtimeContractRequired: false,
    routineCoreTools: CODING_ROUTINE_CORE_TOOLS,
  },
  chat: {
    archetype: "worker",
    controlSurface: "primary",
    description:
      "Right-sidebar Chat session. Uses the project conversation panel and executes tools based on configured permissions.",
    promptEditable: true,
    defaultPromptRequired: true,
    promptConfigMode: "override",
    sessionKind: null,
    runtimeContractRequired: false,
    routineCoreTools: CHAT_ROUTINE_CORE_TOOLS,
  },
  work: {
    archetype: "worker",
    controlSurface: "primary",
    description: "Right-sidebar Work session for longer multi-step research, analysis, and review-ready deliverables.",
    promptEditable: false,
    defaultPromptRequired: true,
    promptConfigMode: "none",
    sessionKind: null,
    runtimeContractRequired: false,
    routineCoreTools: WORK_ROUTINE_CORE_TOOLS,
  },
  compaction: {
    archetype: "worker",
    controlSurface: "helper",
    description: "Internal summary agent for transcript checkpoint compaction.",
    promptEditable: false,
    defaultPromptRequired: false,
    promptConfigMode: "none",
    sessionKind: null,
    runtimeContractRequired: false,
  },
  title: {
    archetype: "worker",
    controlSurface: "helper",
    description: "Internal title agent for generating concise session titles.",
    promptEditable: true,
    defaultPromptRequired: true,
    promptConfigMode: "override",
    sessionKind: null,
    runtimeContractRequired: false,
  },
  summary: {
    archetype: "worker",
    controlSurface: "helper",
    description: "Internal follow-up summary model-routing slot; its prompt is built by the caller.",
    promptEditable: false,
    defaultPromptRequired: false,
    promptConfigMode: "none",
    sessionKind: null,
    runtimeContractRequired: false,
  },
  prediction: {
    archetype: "worker",
    controlSurface: "helper",
    description: "Predict an optional next user message from a completed conversation.",
    promptEditable: false,
    defaultPromptRequired: true,
    promptConfigMode: "none",
    sessionKind: null,
    runtimeContractRequired: false,
  },
  memory: {
    archetype: "worker",
    controlSurface: "helper",
    description: "Internal Project MEMORY.MD organizer; independently maintains bounded Project context.",
    promptEditable: false,
    defaultPromptRequired: true,
    promptConfigMode: "none",
    sessionKind: null,
    runtimeContractRequired: false,
  },
  control: {
    archetype: "worker",
    controlSurface: "primary",
    description: "Control-plane agent. Routes panel and gateway natural-language requests through directly callable panel_<action> tools.",
    promptEditable: true,
    defaultPromptRequired: true,
    promptConfigMode: "override",
    sessionKind: null,
    runtimeContractRequired: false,
  },
  orchestrator: {
    archetype: "host",
    controlSurface: "host",
    description: "Task owner. Owns delivery and lifecycle decisions with explicitly granted tools and scoped projected delegation.",
    promptEditable: false,
    defaultPromptRequired: false,
    promptConfigMode: "none",
    sessionKind: "orchestrator",
    runtimeContractRequired: true,
  },
  mission: {
    archetype: "host",
    controlSurface: "primary",
    description:
      "Full-function Mission primary agent. Executes direct work and owns long-running objectives, roadmap, Task coordination, and delivery reconciliation.",
    promptEditable: true,
    defaultPromptRequired: true,
    promptConfigMode: "append",
    sessionKind: "mission",
    runtimeContractRequired: false,
  },
} as const satisfies Record<AgentRoleID, FixedRoleDefinition>

function createContract(id: AgentRoleID): AgentRoleContract {
  const definition = definitions[id]
  return Object.freeze({
    id,
    ...definition,
  })
}

const contracts = Object.freeze(
  Object.fromEntries(FIXED_AGENT_ROLE_IDS.map((id) => [id, createContract(id)])) as Record<
    AgentRoleID,
    AgentRoleContract
  >,
)

export namespace AgentRoleContract {
  export const ids = FIXED_AGENT_ROLE_IDS
  export const all = contracts

  export function isRoleID(id: string): id is AgentRoleID {
    return Object.hasOwn(contracts, id)
  }

  export function tryGet(id: string): AgentRoleContract | undefined {
    return isRoleID(id) ? contracts[id] : undefined
  }

  export function get(id: string): AgentRoleContract {
    if (!isRoleID(id)) throw new Error(`Unknown fixed agent role: ${JSON.stringify(id)}`)
    return contracts[id]
  }

  export function promptMode(id: AgentRoleID): AgentRoleContract["promptConfigMode"] {
    return get(id).promptConfigMode
  }

  export function description(id: AgentRoleID): string {
    return get(id).description
  }

  export function archetype(id: AgentRoleID): AgentArchetype {
    return get(id).archetype
  }

  export function controlSurface(id: AgentRoleID): AgentControlSurface {
    return get(id).controlSurface
  }

  export function sessionKind(id: AgentRoleID): SessionKind | null {
    return get(id).sessionKind
  }
}
