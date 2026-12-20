import { reviewIntegrity } from "@/integrity/team-agent"
import { Log } from "@/util/log"
import { DispatchOutcome, type DispatchOutcome as DispatchOutcomeResult } from "@/agent/dispatch-outcome"
import type { OrchestratorToolExecutionContext } from "./tool-execution-context"
import type { LiveDispatchAgentLineageHandle } from "./dispatch-agent-tool"
import { recordTaskInfrastructureErrorBestEffort } from "./infrastructure-observation"
import { isAgentCoordinationHandoffResult } from "@/agent/runner"
import type { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"

const log = Log.create({ service: "integrity-review-stage" })

type IntegrityToolInput = {
  reason?: string
  goal_ids: string[]
  attachment_refs: string[]
}

type IntegrityReviewStageDependencies = {
  taskID: string
  parentSessionID: string
  signal?: AbortSignal
}

export function createIntegrityReviewStage(dependencies: IntegrityReviewStageDependencies) {
  const taskID = dependencies.taskID
  const input = { agentSessionID: dependencies.parentSessionID, signal: dependencies.signal }

  async function runIntegrityReviewOnce(ctx: {
    toolExecution: OrchestratorToolExecutionContext & {
      agentID: string
      packageRevision: PromptProfileResolver.ResolvedPackageRevision
      workScope: import("@/agent/projected-agent-work-scope").ProjectedAgentWorkScope
      newSessionID?: string
      existingSessionID?: string
      continuationPrompt?: string
      dispatchTurn?: import("./dispatch-turn-projection").DispatchTurn
      teamCharter?: import("@/engine/dispatch-collection-contract").DynamicTeamMemberCharter
      dispatch: LiveDispatchAgentLineageHandle
      signal: AbortSignal
    }
    toolInput: IntegrityToolInput
  }): Promise<DispatchOutcomeResult> {
    const { toolExecution, toolInput } = ctx
    const integrityAgentID = toolExecution.agentID
    const verdict = await reviewIntegrity({
      agentID: integrityAgentID,
      packageRevision: toolExecution.packageRevision,
      workScope: toolExecution.workScope,
      newSessionID: toolExecution.newSessionID,
      existingSessionID: toolExecution.existingSessionID,
      continuationPrompt: toolExecution.continuationPrompt,
      dispatchTurn: toolExecution.dispatchTurn,
      teamCharter: toolExecution.teamCharter,
      instruction: toolInput.reason ?? "Review the selected Integrity facts.",
      goalIDs: toolInput.goal_ids,
      attachmentRefs: toolInput.attachment_refs,
      signal: toolExecution.signal,
      taskID,
      parentSessionID: input.agentSessionID,
      onSessionCreated: async (sessionID) => {
        toolExecution.dispatch.observeSession(sessionID)
      },
      onDispatchAuthorityCommit: (sessionID, descriptor) => toolExecution.dispatch.commitSession(sessionID, descriptor),
    })
    if (isAgentCoordinationHandoffResult(verdict)) {
      return DispatchOutcome.coordination(verdict)
    }

    const { recordIntegrityReview } = await import("@/engine/persist")
    try {
      recordIntegrityReview({
        taskID,
        sessionID: verdict.sessionID,
        finalMessageID: verdict.finalMessageID,
        goalIDs: toolInput.goal_ids,
        review: verdict.review,
        completenessFindings: verdict.completenessFindings,
      })
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      log.error("integrity: recordIntegrityReview failed", {
        taskID,
        error,
      })
      const infrastructureError = recordTaskInfrastructureErrorBestEffort(
        {
          taskID,
          component: "integrity-review",
          operation: "persist-domain-artifact",
          reason: error,
          errorName: err instanceof Error ? err.name : undefined,
          sessionID: verdict.sessionID,
          now: Date.now(),
        },
        {
          onFailure: (observationError) =>
            log.error("integrity persistence observation also failed", {
              taskID,
              sessionID: verdict.sessionID,
              error: observationError instanceof Error ? observationError.message : String(observationError),
            }),
        },
      )
      return DispatchOutcome.partial({
        sessionID: verdict.sessionID,
        finalMessageID: verdict.finalMessageID,
        failedOperation: "persist-domain-artifact",
        infrastructureError,
      })
    }
    return DispatchOutcome.terminal({
      sessionID: verdict.sessionID,
      finalMessageID: verdict.finalMessageID,
    })
  }

  return runIntegrityReviewOnce
}
