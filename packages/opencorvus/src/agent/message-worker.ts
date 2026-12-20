import { agentCoordinationHandoffResult, runAgentSession, type AgentCoordinationHandoffResult } from "@/agent/runner"
import { renderPromptSections } from "@/agent/prompt-projection"
import type { SessionPrompt } from "@/session/prompt"

export interface MessageWorkerInput {
  /** Exact dynamic identity declared by capability_projection.agents. */
  agentID: string
  packageRevision: import("@/expert-squad/prompt-profile-resolver").PromptProfileResolver.ResolvedPackageRevision
  /** Upstream task evidence supplied through the shared worker context protocol. */
  contextSections?: string[]
  buildUserParts?: () => Promise<SessionPrompt.PromptInput["parts"]>
  taskID: string
  workScope: import("@/agent/projected-agent-work-scope").ProjectedAgentWorkScope
  newSessionID?: string
  existingSessionID?: string
  continuationPrompt?: string
  dispatchTurn?: import("@/orchestrator/dispatch-turn-projection").DispatchTurn
  teamCharter?: import("@/engine/dispatch-collection-contract").DynamicTeamMemberCharter
  maxSteps?: number
  parentSessionID?: string
  model?: { providerID: string; modelID: string }
  signal?: AbortSignal
  onStatus?: (summary: string) => void | Promise<void>
  onSessionCreated?: (sessionID: string) => void | Promise<void>
  onDispatchAuthorityCommit?: import("@/agent/runner").AgentDispatchAuthorityCommit
  onRuntimeReady?: (sessionID: string) => void | Promise<void>
  toolSwitches?: Record<string, boolean>
}

export interface MessageWorkerResult {
  sessionID: string
  finalMessageID: string
}

export async function runMessageWorker(
  input: MessageWorkerInput & { sessionSubject: string; prompt: string },
): Promise<MessageWorkerResult | AgentCoordinationHandoffResult> {
  const context = renderPromptSections(input.contextSections)
  const { buildUserParts } = input
  const out = await runAgentSession<Record<string, never>>({
    agentID: input.agentID,
    packageRevision: input.packageRevision,
    sessionSubject: input.sessionSubject,
    newSessionID: input.newSessionID,
    existingSessionID: input.existingSessionID,
    continuationPrompt: input.continuationPrompt,
    dispatchTurn: input.dispatchTurn,
    teamCharter: input.teamCharter,
    maxSteps: input.maxSteps,
    parentSessionID: input.parentSessionID,
    taskID: input.taskID,
    workScope: input.workScope,
    model: input.model,
    signal: input.signal,
    onStatus: input.onStatus,
    onSessionCreated: input.onSessionCreated ? (session) => input.onSessionCreated!(session.id) : undefined,
    onDispatchAuthorityCommit: input.onDispatchAuthorityCommit
      ? (session, descriptor) => input.onDispatchAuthorityCommit!(session.id, descriptor)
      : undefined,
    onRuntimeReady: input.onRuntimeReady ? (session) => input.onRuntimeReady!(session.id) : undefined,
    toolSwitches: input.toolSwitches,
    toolKit: {
      stageOwnedToolIDs: [],
      materializeExact: () => undefined,
      getCollector: () => ({}),
    },
    buildUserPrompt: () => (context ? [input.prompt, context].join("\n\n") : input.prompt),
    buildUserParts:
      buildUserParts &&
      (async () => {
        const parts = await buildUserParts()
        return context ? [...parts, { type: "text" as const, text: context }] : parts
      }),
  })

  const coordinationHandoff = agentCoordinationHandoffResult(out)
  if (coordinationHandoff) return coordinationHandoff

  return {
    sessionID: out.session.id,
    finalMessageID: out.finalMessage.info.id,
  }
}
