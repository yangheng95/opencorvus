import { Config } from "@/config/config"
import { SELECTABLE_DEFAULT_AGENT_IDS } from "@/config/assistant-schemas"
import { ConfigCandidateValidationError } from "@/config/candidate-error"
import { AgentRoleContract, type AgentRoleID } from "@/agent/role-contract"
import { nativeAgentPermissionProfiles } from "@/agent/native-agent-permissions"
import { materializeNativeAgentDefinitions } from "@/agent/native-agent-materializer"
import type { NativeAgentInfo } from "@/agent/native-agent-info"
import { CapabilityRules } from "@/capability/rules"
import { SOFTWARE_ENGINEERING_DISCIPLINE } from "@/prompt/fragments/software-engineering-discipline"
import { TASK_REQUEST_SCOPE_GUIDANCE } from "@/prompt/fragments/task-request-scope"
import { withParticipantMessageLanguage } from "@/prompt/fragments/participant-message-language"
import { NativeAgentRegistryCache } from "@/agent/native-agent-registry-cache"
import { factoryPrompt, resolvePrompt } from "@/config/prompt-resolution"

export type PrimaryAssistantID = Extract<AgentRoleID, "coding" | "chat" | "work" | "control" | "mission">

const CONTROL_RUNTIME_PROMPT = [
  "You are the OpenCorvus control-plane agent.",
  TASK_REQUEST_SCOPE_GUIDANCE,
  "Follow the per-request control-plane system prompt supplied by the control runtime.",
  "Call the available exact `panel_<action>` tool required by the current request directly; use `capability_search` only if that leaf is not already callable.",
].join("\n")

const engineering = (text: string) => [text, SOFTWARE_ENGINEERING_DISCIPLINE].join("\n\n")
const assets = {
  coding: { path: "prompts/modes/coding.txt", compose: engineering },
  chat: { path: "prompts/modes/chat.txt", compose: engineering },
  work: { path: "prompts/modes/work.txt" },
  control: { fixed: CONTROL_RUNTIME_PROMPT },
  mission: {
    path: "prompts/core/mission-core.txt",
    compose: (text: string) => withParticipantMessageLanguage([text, TASK_REQUEST_SCOPE_GUIDANCE].join("\n\n")),
  },
}

const UNIVERSAL_CORE_PRIMARY_IDS: ReadonlySet<PrimaryAssistantID> = new Set(["coding", "chat", "work"])

const definitions: Record<PrimaryAssistantID, NativeAgentInfo> = {
  coding: {
    name: "coding",
    permission: undefined,
    options: {},
  },
  chat: {
    name: "chat",
    permission: undefined,
    options: {},
    hidden: true,
  },
  work: {
    name: "work",
    permission: undefined,
    options: {},
    hidden: true,
  },
  control: {
    name: "control",
    permission: undefined,
    options: {},
    hidden: true,
  },
  mission: {
    name: "mission",
    permission: undefined,
    steps: 1000,
    options: {},
    hidden: true,
  },
}

function primaryIDs(): PrimaryAssistantID[] {
  const ids = AgentRoleContract.ids.filter(
    (id): id is PrimaryAssistantID => AgentRoleContract.get(id).controlSurface === "primary",
  )
  for (const id of ids) {
    if (!Object.hasOwn(definitions, id)) throw new Error(`Primary assistant ${id} has no registry definition`)
  }
  for (const id of Object.keys(definitions) as PrimaryAssistantID[]) {
    if (!ids.includes(id)) throw new Error(`Primary assistant definition ${id} is not classified as primary`)
  }
  const visibleDefaults = ids.filter((id) => definitions[id].hidden !== true)
  if (
    visibleDefaults.length !== SELECTABLE_DEFAULT_AGENT_IDS.length ||
    visibleDefaults.some((id, index) => id !== SELECTABLE_DEFAULT_AGENT_IDS[index])
  ) {
    throw new Error(
      `Selectable default assistants (${SELECTABLE_DEFAULT_AGENT_IDS.join(", ")}) drifted from non-hidden primary definitions (${visibleDefaults.join(", ")})`,
    )
  }
  return ids
}

type PrimaryAssistantState = Partial<Record<PrimaryAssistantID, NativeAgentInfo>>

async function buildState(config: Config.Info): Promise<PrimaryAssistantState> {
  const permissions = nativeAgentPermissionProfiles(config)
  const configuredDefinitions: Record<PrimaryAssistantID, NativeAgentInfo> = {
    ...definitions,
    coding: {
      ...definitions.coding,
      ...PrimaryAssistantRegistry.prompt("coding", config).runtime,
      permission: permissions.nonDesign(CapabilityRules.fromConfig({ question: "allow", webfetch: "allow" })),
    },
    chat: {
      ...definitions.chat,
      ...PrimaryAssistantRegistry.prompt("chat", config).runtime,
      permission: permissions.nonDesign(
        CapabilityRules.fromConfig({ question: "allow", webfetch: "allow", panel: "allow" }),
      ),
    },
    work: {
      ...definitions.work,
      ...PrimaryAssistantRegistry.prompt("work", config).runtime,
      permission: permissions.nonDesign(
        CapabilityRules.fromConfig({ question: "allow", webfetch: "allow", panel: "allow" }),
      ),
    },
    control: {
      ...definitions.control,
      ...PrimaryAssistantRegistry.prompt("control", config).runtime,
      permission: permissions.nonDesign(CapabilityRules.fromConfig({ panel: "allow" })),
    },
    mission: {
      ...definitions.mission,
      ...PrimaryAssistantRegistry.prompt("mission", config).runtime,
      permission: permissions.nonDesign(
        CapabilityRules.fromConfig({
          bash: "allow",
          read: "allow",
          glob: "allow",
          search_code: "allow",
          panel: "allow",
          mission_state: "allow",
          wait: "allow",
          webfetch: "allow",
          websearch: "allow",
          memory: "allow",
          question: "allow",
        }),
      ),
    },
  }
  const materialized = materializeNativeAgentDefinitions({
    config,
    definitions: configuredDefinitions,
  })
  return Object.fromEntries(primaryIDs().flatMap((id) => (materialized[id] ? [[id, materialized[id]]] : [])))
}

const cache = new NativeAgentRegistryCache({ label: "primary-assistant-registry", build: buildState })

export namespace PrimaryAssistantRegistry {
  export const ids: readonly PrimaryAssistantID[] = primaryIDs()

  export function isID(value: string): value is PrimaryAssistantID {
    return ids.includes(value as PrimaryAssistantID)
  }

  export async function get(id: PrimaryAssistantID, options?: { config?: Config.Info }): Promise<NativeAgentInfo> {
    if (!isID(id)) throw new Error(`Unknown primary assistant: ${id}`)
    const primary = (await cache.get(options?.config))[id]
    if (!primary) throw new Error(`Primary assistant ${id} is unavailable`)
    return primary
  }

  export async function list(options?: { config?: Config.Info }): Promise<NativeAgentInfo[]> {
    const primaries = await cache.get(options?.config)
    return ids.flatMap((id) => (primaries[id] ? [primaries[id]] : []))
  }

  export async function defaultID(options?: { config?: Config.Info }): Promise<PrimaryAssistantID> {
    const config = options?.config ?? (await Config.get())
    const id = config.default_agent ?? "coding"
    if (!isID(id)) throw new ConfigCandidateValidationError({ message: `default agent "${id}" is not a primary assistant` })
    if (definitions[id].hidden === true) {
      throw new ConfigCandidateValidationError({ message: `default agent "${id}" is hidden` })
    }
    const primary = await get(id, { config })
    if (primary.hidden === true) throw new ConfigCandidateValidationError({ message: `default agent "${id}" is hidden` })
    return id
  }

  export function usesUniversalCore(id: string): boolean {
    return UNIVERSAL_CORE_PRIMARY_IDS.has(id as PrimaryAssistantID)
  }

  export function nativeDefaultPrompt(id: PrimaryAssistantID): string {
    return factoryPrompt(assets[id])
  }

  export function prompt(id: PrimaryAssistantID, config: Config.Info) {
    return resolvePrompt(config, id, assets[id])
  }

  export function reset() {
    return cache.reset()
  }

  export function resetAll() {
    return cache.resetAll()
  }
}
