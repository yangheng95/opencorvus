import type { SessionAgentRuntime } from "@/agent/session-agent-runtime"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { HelperAgentRegistry } from "@/agent/helper-agent-registry"
import { sideChatSystem } from "@/chat/side-chat"
import { captureContinuousGoalUsage, continuousGoalPromptContext } from "@/continuous-goal/store"
import { renderCapabilityBoundGuidance } from "@/prompt/capability-guidance"
import { withObservableWorkNarrative } from "@/prompt/fragments/observable-work-narrative"
import { INTERACTIVE_VERIFICATION, VERIFICATION_DISCIPLINE } from "@/prompt/fragments/verification-discipline"
import type { Provider } from "@/provider/provider"
import type { Message } from "./message"
import { SystemPrompt } from "./system"

const VOLATILE_SYSTEM_LABELS = new Set([
  "session-state",
  "max-steps",
  "runtime:orchestrator-live-task-render",
  "runtime:orchestrator-live-task-delta",
  "runtime:orchestrator-current-ingress",
  "runtime:orchestrator-attachment-inventory",
  "runtime:orchestrator-current-task-execution",
])

function isVolatileSystemBlock(text: string, label?: string): boolean {
  if (label && VOLATILE_SYSTEM_LABELS.has(label)) return true
  const trimmed = text.trimStart()
  return trimmed.startsWith("<session-state>")
}

export type ComposeSystemPromptInput = {
  agentID: string
  agent: SessionAgentRuntime
  model: Provider.Model
  system: string[]
  systemLabels?: string[]
  user?: Message.User
  sessionID?: string
  runtimeSystemMode?: "complete"
  /** Revision-0 resolved capability surface driving Layer 3 tool guidance (KV-cache stable). */
  capabilitySurface?: {
    readonly permanentToolIDs: readonly string[]
    readonly deferredToolIDs?: readonly string[]
  }
}

/**
 * Single authoritative prompt assembly pipeline.
 *
 * Consolidates provider/agent system prompts, session-scoped side-chat and
 * continuous-goal contracts, verification discipline, observable work
 * narrative, and KV-cache stable/volatile partitioning (`system[0]` vs
 * `system[1]`) outside the low-level LLM transport layer.
 */
export async function composeSystemPrompt(input: ComposeSystemPromptInput): Promise<string[]> {
  const agent = input.agent
  const completeSystemMode = input.runtimeSystemMode === "complete"
  // Evidence-only helpers use the session for accounting, not for execution instructions.
  const executionSessionID = input.agentID === "memory" || input.agentID === "prediction" ? undefined : input.sessionID
  const goalContext = continuousGoalPromptContext(executionSessionID, input.capabilitySurface?.permanentToolIDs)
  let providerPrompt: string[]
  if (completeSystemMode) {
    providerPrompt = []
  } else if (PrimaryAssistantRegistry.usesUniversalCore(input.agentID)) {
    const coreBlocks = await SystemPrompt.provider(input.model, { sessionID: input.sessionID })
    const roleBlock = [agent.prompt, agent.promptAppend].filter(Boolean).join("\n")
    const capabilityGuidance = input.capabilitySurface
      ? renderCapabilityBoundGuidance({
          agentID: input.agentID,
          permanentToolIDs: input.capabilitySurface.permanentToolIDs,
          deferredToolIDs: input.capabilitySurface.deferredToolIDs,
          hasConversationContinuousGoal: goalContext.hasConversationContinuousGoal,
        })
      : ""
    providerPrompt = [[...coreBlocks, roleBlock, capabilityGuidance].filter(Boolean).join("\n\n")].filter(Boolean)
  } else {
    providerPrompt = agent.prompt
      ? [[agent.prompt, agent.promptAppend].filter(Boolean).join("\n")]
      : await SystemPrompt.provider(input.model, { sessionID: input.sessionID })
  }

  const stableCallerSystem: string[] = []
  const volatileCallerSystem: string[] = []
  input.system.forEach((text, index) => {
    if (!text) return
    const label = input.systemLabels?.[index]
    if (isVolatileSystemBlock(text, label)) {
      volatileCallerSystem.push(text)
    } else {
      stableCallerSystem.push(text)
    }
  })

  const budget = SystemPrompt.replayBudget(executionSessionID)
  if (budget) volatileCallerSystem.push(budget)

  const sideChatBlocks = await sideChatSystem(executionSessionID)
  const continuousGoalBlocks = goalContext.blocks

  const composedStable = [
    // use agent prompt otherwise provider prompt, unless caller supplied
    // a complete system prompt for this turn
    ...providerPrompt,
    // side-chat identity is immutable for the lifetime of the session
    ...sideChatBlocks,
    // continuous-goal contract omits per-turn counters and stays
    // byte-stable across turns inside the leading cached system[0] prefix
    ...continuousGoalBlocks,
    // session-stable custom prompt blocks
    ...stableCallerSystem,
  ]
    .filter(Boolean)
    .join("\n")

  const verification = !completeSystemMode && (input.agentID === "coding" || input.agentID === "chat")
    ? INTERACTIVE_VERIFICATION
    : VERIFICATION_DISCIPLINE
  const executionPrompt =
    !completeSystemMode && HelperAgentRegistry.isID(input.agentID)
      ? composedStable
      : [composedStable, verification].filter(Boolean).join("\n\n")
  const primaryHeader =
    !completeSystemMode && PrimaryAssistantRegistry.isID(input.agentID)
      ? withObservableWorkNarrative(executionPrompt)
      : executionPrompt

  if (volatileCallerSystem.length === 0) {
    return [primaryHeader]
  }
  return [primaryHeader, volatileCallerSystem.join("\n\n")]
}

/**
 * Assemble the complete provider-ready system blocks (including request
 * language directive) so `LLM.prepare` remains a pure transport layer.
 */
export async function assembleRequestSystemPrompt(input: ComposeSystemPromptInput): Promise<string[]> {
  const system = await composeSystemPrompt(input)
  system[0] = [system[0], SystemPrompt.requestLanguage()].filter(Boolean).join("\n\n")
  return system
}

export function captureSessionUsageHook(sessionID: string): Parameters<typeof import("@/usage").UsageLedger.record>[0]["onRecorded"] {
  return captureContinuousGoalUsage(sessionID)
}
