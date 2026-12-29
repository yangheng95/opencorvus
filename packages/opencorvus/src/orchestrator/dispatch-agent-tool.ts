import { buildDispatchSchema } from "./dispatch-agent-schema"
import { detachDispatchExecution, type RunDetachedDispatch } from "./dispatch-execution"
import { DispatchAdapterContractRegistry, type AgentDispatchAdapterID } from "@/agent/dispatch-adapter-contract"
import type { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { ControlLeaseFenceLostError } from "@/engine/control-lease"
import { tool } from "ai"
import { ProjectedAgentWorkScopeSchema } from "@/agent/projected-agent-work-scope"
import { createDispatchAdapterExecutionContext } from "./dispatch-adapter-execution-context"
import {
  ExecutionCancellationError,
  cancellationReasonText,
  createExecutionCancellationOrigin,
  isExecutionCancellationError,
  isTaskWideCancellationReason,
} from "@/session/prompt/cancellation"
import {
  DispatchOutcome,
  DispatchOutcomeSchema,
  type DispatchOutcome as DispatchOutcomeResult,
} from "@/agent/dispatch-outcome"
import { DispatchWorkflowSubjectSchema, dispatchWorkflowBinding, type SelectedWorkflowBinding } from "@/engine/workflow-binding"
import type { DispatchTurn } from "./dispatch-turn-projection"
import type { ActiveTaskAcceptanceRepair } from "@/mission/acceptance-ledger"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import path from "node:path"
import { resolveTaskEvidenceLocators } from "@/engine/evidence-locator"
import { taskPrimaryProjectRoot } from "@/project/task-runtime-root"
import { Session } from "@/session"
import type { EvidenceLocator } from "@opencorvus-ai/plugin/artifact-catalog"
import { WorkerTurnSettlementError } from "@/agent/runner"
import { taskCancellationAuthorityExecutionError } from "@/engine/cancellation-projection"
import { exactEngineArtifactLocator } from "@/artifact-catalog"
import { resolveDispatchOccurrenceAuthority } from "@/engine/dispatch-lineage"
import { taskHasUnsettledDispatchInTransaction } from "@/engine/task-observation"
import { settleDispatchOrReturnExisting } from "@/engine/dispatch-settlement"
import { dispatchRecoveryCandidatesInTransaction } from "@/engine/dispatch-delivery-disposition"
import { Project } from "@/project/project"
import { Database } from "@/storage/db"
import { notifySubagentStop } from "@/hooks/runtime"
import {
  dispatchSupport, DispatchRepositoryInspectionError, log, type RunDispatchAgentInWorktree,
} from "./dispatch-agent-support"

const supportOperations = {
  Database, DispatchAdapterContractRegistry, dispatchRecoveryCandidatesInTransaction, WorkerTurnSettlementError,
  taskHasUnsettledDispatchInTransaction, settleDispatchOrReturnExisting, resolveDispatchOccurrenceAuthority,
  exactEngineArtifactLocator, taskPrimaryProjectRoot, Project, Session,
  persistence: () => import("@/engine/persist"),
  ingress: () => import("@/engine/task-root-ingress-delivery"),
}
declare module "./dispatch-agent-support" {
  interface DispatchSupportTypes {
    operations: typeof supportOperations
    dispatch: LiveDispatchAgentLineageHandle
    openLineage: OpenDispatchAgentLineage
    adapterID: AgentDispatchAdapterID
  }
}
const { preparePlacement, dispatchAgentBindings, dispatchAgentExecutionContract, inspectDispatchRepository,
  workerTurnSettlementFailureOutcome, resolveConcurrentWriteWorktreeUsage, isAuthorizedTaskStopCancellation,
  reconcileTargetedChildCancellation, reconcileDetachedDispatchFailure } = dispatchSupport(supportOperations)
export { dispatchAgentExecutionContract, inspectDispatchRepository, resolveConcurrentWriteWorktreeUsage,
  reconcileDetachedDispatchFailure, DispatchRepositoryInspectionError }
export type { RunDispatchAgentInWorktree, DispatchAgentExecutionContract } from "./dispatch-agent-support"

type AcceptanceRepairSelection = Readonly<{
  gap_id: string
  ledger_revision_artifact_id: string
  ledger_revision: number
  criterion_ids: string[]
}>

export type LiveDispatchAgentLineageHandle = {
  readonly dispatchID: string
  readonly deliverySliceRevisionIDs: readonly string[]
  /** Exact existing worker Session reused by continuation or coordination redispatch. */
  readonly existingSessionID?: string
  /** Preallocated identity for a new worker Session, claimed before any physical effect. */
  readonly newSessionID?: string
  /** Placement retained from the initial invocation when resuming failed preparation. */
  readonly preparedUseWorktree?: boolean
  readonly frontierWriteMemberCount?: number
  readonly teamCharter?: import("@/engine/dispatch-collection-contract").DynamicTeamMemberCharter
  readonly adapterInput: Readonly<Record<string, unknown>>
  /** Combined caller and fenced admission cancellation for the physical effect. */
  readonly signal: AbortSignal
  readonly continuationGuidance?: string
  /** Observe the physical Session identity without publishing logical dispatch lineage. */
  observeSession(sessionID: string): void
  /** Commit logical dispatch authority only after the exact Turn descriptor is durable. */
  commitSession(sessionID: string, descriptor: WorkerTurnDescriptor.Info): { artifactID: string }
  /** Release pre-effect physical ownership after preparation fails. */
  releaseAdmission(): void
  readonly replayOutcome?: never
  /** Exact visible user-Turn authority and immutable workflow occurrence for this dispatch. */
  readonly turn: DispatchTurn
  settlePreparationFailure(outcome: DispatchOutcomeResult): DispatchOutcomeResult
}

type DispatchAgentLineageHandle =
  | LiveDispatchAgentLineageHandle
  | {
      readonly adapterInput: Readonly<Record<string, unknown>>
      /** Durable result for an exact replay of an already committed parent tool occurrence. */
      readonly replayOutcome: DispatchOutcomeResult
    }

export type OpenDispatchAgentLineage = (input: {
  taskID: string
  targetAgentID: string
  projectedAgent: PromptProfileResolver.ResolvedProjectedAgent
  workScope: import("@/agent/projected-agent-work-scope").ProjectedAgentWorkScope
  deliverySliceRevisionIDs: string[]
  workflowBinding?: SelectedWorkflowBinding
  workflowNodeID?: string | null
  coordinationActionID?: string
  continuationDispatchID?: string
  signal?: AbortSignal
  toolOptions: unknown
  adapterInput?: Record<string, unknown>
  continuationGuidance?: string
  evidenceLocators?: EvidenceLocator[]
  acceptanceRepair?: AcceptanceRepairSelection
}) => DispatchAgentLineageHandle | Promise<DispatchAgentLineageHandle>

export {
  acquireDetachedDispatchSettlementGate,
  waitForDetachedDispatchPipelinesForTest,
} from "./detached-dispatch"

export { detachDispatchExecution, type RunDetachedDispatch } from "./dispatch-execution"

export function createDispatchAgentTool(input: {
  taskID: string
  projectedAgents: readonly PromptProfileResolver.ResolvedProjectedAgent[]
  adapterTool: (id: AgentDispatchAdapterID) => { execute?: unknown }
  signal?: AbortSignal
  openLineage: OpenDispatchAgentLineage
  runInWorktree: RunDispatchAgentInWorktree
  runDetached: RunDetachedDispatch
  runDetachedRecovery: RunDetachedDispatch
  acceptanceRepair?: ActiveTaskAcceptanceRepair
}) {
  const { workflowProjection, agentsByID, inputSchema, providerInputSchema, acceptanceRepairGuidance } = buildDispatchSchema(input)

  const dispatchTool = tool({
    description:
      "Single scheduler agent dispatch tool. In dispatch, use target to select an exact projected worker identity. Use turn.kind=initial with target-specific turn.input for an independent responsibility; workflow_subject is optional reference metadata. Use turn.kind=continuation with one explicit lineage authority, guidance, and evidence_locators only for a successor Turn. " +
      "Choose Task decomposition, ordering, parallel branches and local repair loops from actual evidence. Package workflows are suggestions; capability identity, granted authority and actual inputs govern dispatch. " +
      "Every initial Turn must declare turn.use_worktree. Concurrent write-capable Task dispatches use managed worktrees when repository ownership requires isolation; read-only or proven-disjoint dispatches may use false. " +
      "A newly started worker returns accepted as soon as its durable lineage and Session exist; continue the root control Turn without waiting for that worker. A fast worker may instead return terminal_success, domain_incomplete, domain_blocked, partial, infrastructure_failure, or a coordination request. domain_incomplete carries the exact durable but incomplete domain Artifact. domain_blocked carries the exact domain Artifact and unanswered blocker Question occurrence. Reconcile these facts against each proposed responsibility's actual input requirements. terminal_success is already terminal: never call wait for it; discover persisted domain facts through artifact_search, read each artifact_locator_ref completely, and select semantic sources with artifact_read_ref. " +
      "This replaces separate visible worker-stage tools such as requirements, architect, build, visual_qa, integrity, fact_check, research, workload, intent analysis, and explore." +
      acceptanceRepairGuidance,
    inputSchema: providerInputSchema,
    outputSchema: DispatchOutcomeSchema,
    execute: async (toolInput, options) => {
      const parsed = inputSchema.parse(toolInput) as {
        dispatch: {
          target: string
          work_scope: unknown
          turn:
            | {
                kind: "initial"
                workflow_subject?: unknown
                use_worktree: boolean
                acceptance_gap_id?: string
                criterion_ids?: string[]
                input: Record<string, unknown>
              }
            | {
                kind: "continuation"
                authority:
                  | { kind: "coordination_action"; coordination_action_id: string }
                  | { kind: "prior_dispatch"; continuation_dispatch_id: string }
                guidance: string
                input?: Record<string, unknown>
                evidence_locators: unknown
                acceptance_gap_id?: string
                criterion_ids?: string[]
              }
        }
      }
      const { target, work_scope: workScope, turn } = parsed.dispatch
      const initialTurn = turn.kind === "initial" ? turn : undefined
      const continuationTurn = turn.kind === "continuation" ? turn : undefined
      const coordinationActionID =
        continuationTurn?.authority.kind === "coordination_action"
          ? continuationTurn.authority.coordination_action_id
          : undefined
      const continuationDispatchID =
        continuationTurn?.authority.kind === "prior_dispatch"
          ? continuationTurn.authority.continuation_dispatch_id
          : undefined
      const continuationGuidance = continuationTurn?.guidance
      const continuationEvidenceLocators = continuationTurn?.evidence_locators
      const acceptanceRepair = input.acceptanceRepair
        ? turn.acceptance_gap_id && turn.criterion_ids
          ? {
              gap_id: turn.acceptance_gap_id,
              ledger_revision_artifact_id: input.acceptanceRepair.artifactID,
              ledger_revision: input.acceptanceRepair.ledgerRevision,
              criterion_ids: turn.criterion_ids,
            }
          : undefined
        : undefined
      if (input.acceptanceRepair && !acceptanceRepair) {
        throw new Error(`dispatch_agent acceptance-repair Turn is missing its current gap or criteria.`)
      }
      const workflowSubject = initialTurn?.workflow_subject
      const targetInput = initialTurn?.input ?? continuationTurn?.input
      const binding = agentsByID.get(target)
      if (!binding) throw new Error(`dispatch_agent target ${target} lost its construction-validated runtime binding`)
      const { projectedAgent, execute } = binding
      const cancellation = taskCancellationAuthorityExecutionError(input.taskID, `dispatch_agent ${target} preparation`)
      if (cancellation) throw cancellation
      const exactWorkScope = ProjectedAgentWorkScopeSchema.parse(workScope)
      const exactWorkflow =
        coordinationActionID || continuationDispatchID
          ? undefined
          : dispatchWorkflowBinding({
              projection: workflowProjection,
              subject: DispatchWorkflowSubjectSchema.parse(workflowSubject ?? { kind: "direct" }),
              targetAgentID: target,
            })
      const deliverySliceRevisionIDs = DispatchAdapterContractRegistry.deliverySliceRevisionIDs(
        projectedAgent.identity.dispatchAdapterID,
        targetInput,
      )
      let childSessionID: string | undefined
      let dispatchID: string | undefined
      let openedDispatch: LiveDispatchAgentLineageHandle | undefined
      let cleanupSignalForwarding: (() => void) | undefined
      let detachedExecutionStarted = false
      const callerSignal = options?.abortSignal
      const preparationSignal = callerSignal && input.signal
        ? AbortSignal.any([input.signal, callerSignal])
        : callerSignal ?? input.signal
      try {
        preparationSignal?.throwIfAborted()
        const dispatch = await input.openLineage({
          taskID: input.taskID,
          targetAgentID: target,
          projectedAgent,
          workScope: exactWorkScope,
          deliverySliceRevisionIDs,
          ...(exactWorkflow
            ? { workflowBinding: exactWorkflow.binding, workflowNodeID: exactWorkflow.workflowNodeID }
            : {}),
          coordinationActionID,
          continuationDispatchID,
          signal: preparationSignal,
          toolOptions: options,
          adapterInput: targetInput,
          continuationGuidance,
          ...(acceptanceRepair ? { acceptanceRepair } : {}),
          evidenceLocators: await resolveTaskEvidenceLocators({
            taskID: input.taskID,
            evidenceLocators: continuationEvidenceLocators ?? [],
          }),
        })
        if (dispatch.replayOutcome) return dispatch.replayOutcome
        openedDispatch = dispatch
        if (!dispatch.turn) throw new Error(`dispatch_agent ${target} live dispatch has no exact Turn authority`)
        const dispatchTurn = dispatch.turn
        const workerAbortController = new AbortController()
        let sessionCommitted = false
        const forwardDispatchAbort = () => {
          if (!workerAbortController.signal.aborted) workerAbortController.abort(dispatch.signal.reason)
        }
        const forwardToolAbort = () => {
          if (!sessionCommitted) workerAbortController.abort(callerSignal?.reason)
        }
        const forwardCallerAbort = () => {
          if (!input.signal || workerAbortController.signal.aborted) return
          // Once the detached worker Session commits onto the Task, a single
          // Orchestrator wake abort must not kill the background worker; only
          // Task/Mission/Project/Process-wide cancellation propagates.
          if (sessionCommitted && !isTaskWideCancellationReason(input.signal.reason)) return
          workerAbortController.abort(input.signal.reason)
        }
        cleanupSignalForwarding = () => {
          cleanupSignalForwarding = undefined
          dispatch.signal.removeEventListener("abort", forwardDispatchAbort)
          callerSignal?.removeEventListener("abort", forwardToolAbort)
          input.signal?.removeEventListener("abort", forwardCallerAbort)
        }
        if (dispatch.signal.aborted) forwardDispatchAbort()
        else dispatch.signal.addEventListener("abort", forwardDispatchAbort, { once: true })
        if (input.signal?.aborted) forwardCallerAbort()
        else input.signal?.addEventListener("abort", forwardCallerAbort, { once: true })
        if (callerSignal?.aborted) forwardToolAbort()
        else callerSignal?.addEventListener("abort", forwardToolAbort, { once: true })
        const executionSignal = workerAbortController.signal
        executionSignal.throwIfAborted()
        dispatchID = dispatch.dispatchID
        const { adapterInput, preparedSessionID, useWorktree } = await preparePlacement(
          input.taskID, target, projectedAgent.identity.dispatchAdapterID, dispatch, initialTurn?.use_worktree,
        )
        let resolveCommittedLineage!: (lineage: { sessionID: string; artifactID: string }) => void
        const committedLineage = new Promise<{ sessionID: string; artifactID: string }>((resolve) => {
          resolveCommittedLineage = resolve
        })
        const trackedDispatch: LiveDispatchAgentLineageHandle = {
          dispatchID: dispatch.dispatchID,
          deliverySliceRevisionIDs: dispatch.deliverySliceRevisionIDs,
          existingSessionID: dispatch.existingSessionID,
          newSessionID: dispatch.newSessionID,
          ...(dispatch.teamCharter ? { teamCharter: dispatch.teamCharter } : {}),
          turn: dispatchTurn,
          adapterInput: dispatch.adapterInput,
          signal: executionSignal,
          continuationGuidance: dispatch.continuationGuidance,
          observeSession: (sessionID) => {
            if (preparedSessionID && !dispatch.existingSessionID && sessionID !== preparedSessionID) {
              throw new Error(
                `dispatch_agent ${target} created session ${sessionID}; expected preallocated session ${preparedSessionID}`,
              )
            }
            childSessionID = sessionID
            dispatch.observeSession(sessionID)
          },
          commitSession: (sessionID, descriptor) => {
            trackedDispatch.observeSession(sessionID)
            const committed = dispatch.commitSession(sessionID, descriptor)
            sessionCommitted = true
            resolveCommittedLineage({ sessionID, artifactID: committed.artifactID })
            return committed
          },
          releaseAdmission: () => dispatch.releaseAdmission(),
          settlePreparationFailure: (outcome) => dispatch.settlePreparationFailure(outcome),
        }
        if (dispatch.existingSessionID) {
          childSessionID = dispatch.existingSessionID
          trackedDispatch.observeSession(dispatch.existingSessionID)
        }
        const run = async () => {
          const outcome = await execute(
            adapterInput,
            createDispatchAdapterExecutionContext({
              projectedAgent,
              workScope: exactWorkScope,
              newSessionID: dispatch.existingSessionID ? undefined : preparedSessionID,
              existingSessionID: dispatch.existingSessionID,
              dispatch: trackedDispatch,
              toolOptions: options,
            }),
          )
          const parsed = DispatchAdapterContractRegistry.outputSchema(projectedAgent.identity.dispatchAdapterID).parse(
            outcome,
          )
          if (parsed.kind !== "accepted") {
            if (parsed.kind === "infrastructure_failure" && !parsed.session_id)
              return dispatch.settlePreparationFailure(parsed)
            const settled = settleDispatchOrReturnExisting({
              taskID: input.taskID,
              dispatchID: dispatch.dispatchID,
              outcome: parsed,
            }).payload.outcome
            const stopFeedback = await notifySubagentStop(taskPrimaryProjectRoot(input.taskID), {
              sessionID: childSessionID ?? dispatch.existingSessionID ?? preparedSessionID,
              taskID: input.taskID,
              dispatchID: dispatch.dispatchID,
              target,
              outcomeKind: settled.kind,
            }, JSON.stringify(settled).slice(0, 4_000))
            if (stopFeedback.length > 0) {
              log.info("subagent stop hook feedback recorded for settled dispatch", {
                taskID: input.taskID,
                dispatchID: dispatch.dispatchID,
                target,
                feedback: stopFeedback,
              })
            }
            return settled
          }
          return parsed
        }
        return await detachDispatchExecution({
          disposeForwarding: () => cleanupSignalForwarding?.(),
          execute: async () => {
            detachedExecutionStarted = true
            if (
              useWorktree &&
              !DispatchAdapterContractRegistry.ownsWorktreeUsage(projectedAgent.identity.dispatchAdapterID)
            ) {
              const worktreeSessionID = dispatch.existingSessionID ?? preparedSessionID
              if (!worktreeSessionID) {
                throw new Error(`dispatch_agent ${target} did not allocate its managed-worktree Session identity`)
              }
              return await input.runInWorktree({
                taskID: input.taskID,
                sessionID: worktreeSessionID,
                existingSessionID: dispatch.existingSessionID,
                targetAgentID: target,
                dispatchID: dispatch.dispatchID,
                run,
              })
            }
            return await run()
          },
          runDetached: input.runDetached,
          runDetachedRecovery: input.runDetachedRecovery,
          committedLineage,
          deliver: async ({ sessionID: completedSessionID, outcome, executionError }) => {
            const { reconcileSettledDispatchDelivery, reconcileTerminalAgentLifecycleDelivery } = await import(
              "@/engine/task-root-ingress-delivery"
            )
            const completedOutcome =
              outcome ??
              (executionError instanceof WorkerTurnSettlementError
                ? workerTurnSettlementFailureOutcome({
                    taskID: input.taskID,
                    dispatchID: dispatch.dispatchID,
                    error: executionError,
                  })
                : undefined)
            if (completedOutcome?.kind === "infrastructure_failure") {
              const result = await reconcileSettledDispatchDelivery({
                taskID: input.taskID,
                sessionID: completedSessionID,
                dispatchID: dispatch.dispatchID,
              })
              if (
                result !== "delivered" &&
                result !== "already_delivered" &&
                result !== "collection_pending" &&
                result !== "suppressed_budget_exhausted"
              ) {
                throw new Error(
                  `dispatch_agent ${target} infrastructure delivery is ${result} for Session ${completedSessionID}`,
                )
              }
              return
            }
            if (executionError) {
              if (
                isAuthorizedTaskStopCancellation({
                  taskID: input.taskID,
                  sessionID: completedSessionID,
                  dispatchID: dispatch.dispatchID,
                  error: executionError,
                })
              ) {
                return
              }
              if (
                await reconcileTargetedChildCancellation({
                  taskID: input.taskID,
                  dispatchID: dispatch.dispatchID,
                  sessionID: completedSessionID,
                  error: executionError,
                })
              ) {
                return
              }
              throw executionError
            }
            const result = await reconcileTerminalAgentLifecycleDelivery({
              taskID: input.taskID,
              sessionID: completedSessionID,
              dispatchID: dispatch.dispatchID,
            })
            if (
              result !== "delivered" &&
              result !== "already_delivered" &&
              result !== "collection_pending" &&
              result !== "suppressed_budget_exhausted"
            ) {
              throw new Error(
                `dispatch_agent ${target} completion delivery is ${result} for Session ${completedSessionID}`,
              )
            }
          },
          onDeliveryFailure: async failure => {
            await reconcileDetachedDispatchFailure({ taskID: input.taskID, dispatchID: dispatch.dispatchID, target }, failure)
          },
          onPipelineOwnerCleanupFailure: async ({ sessionID: completedSessionID, error }) => {
            const { recordTaskInfrastructureError } = await import("@/engine/persist")
            const infrastructureArtifactID = recordTaskInfrastructureError({
              taskID: input.taskID,
              component: "dispatch-agent",
              operation: "settle-detached-pipeline-owner",
              reason: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
              errorName: error instanceof Error ? error.name : undefined,
              sessionID: completedSessionID,
              context: { target, dispatchID: dispatch.dispatchID },
            })
            const outcome = DispatchOutcome.infrastructureFailure({
              operation: "settle-detached-pipeline-owner",
              message: error instanceof Error ? error.message : String(error),
              errorName: error instanceof Error ? error.name : undefined,
              sessionID: completedSessionID,
              recoveryAuthority: resolveDispatchOccurrenceAuthority({
                taskID: input.taskID,
                dispatchID: dispatch.dispatchID,
              }),
              infrastructureError: exactEngineArtifactLocator({
                taskID: input.taskID,
                artifactID: infrastructureArtifactID,
              }),
              failureIssues: [
                {
                  code: error instanceof Error ? error.name : "PipelineOwnerCleanupError",
                  path: ["detached_pipeline", "owner_cleanup"],
                  message: error instanceof Error ? error.message : String(error),
                },
              ],
            })
            if (outcome.kind !== "infrastructure_failure") {
              throw new Error("Detached pipeline owner failure constructor returned a non-infrastructure outcome")
            }
            const { dispatchTaskLoop } = await import("@/engine/task-root-ingress-delivery")
            await dispatchTaskLoop({
              taskID: input.taskID,
              event: {
                note: `Accepted worker Session ${completedSessionID} pipeline owner cleanup failed`,
                dispatchInfrastructureFailure: {
                  infrastructureFactID: infrastructureArtifactID,
                  outcome,
                },
              },
            })
          },
        })
      } catch (error) {
        if (!detachedExecutionStarted) cleanupSignalForwarding?.()
        try {
          if (error instanceof ControlLeaseFenceLostError) throw error
          if (error instanceof WorkerTurnSettlementError) {
            if (!dispatchID) throw error
            return workerTurnSettlementFailureOutcome({ taskID: input.taskID, dispatchID, error })
          }
          if (isExecutionCancellationError(error)) {
            if (childSessionID && error.sessionID !== childSessionID) {
              throw new ExecutionCancellationError({
                source: error.source,
                message: error.message,
                sessionID: childSessionID,
                origin: { ...error.origin, targetSessionID: childSessionID },
                cause: error,
              })
            }
            throw error
          }
          if (preparationSignal?.aborted) {
            if (childSessionID) {
              const origin = isExecutionCancellationError(preparationSignal.reason)
                ? { ...preparationSignal.reason.origin, targetSessionID: childSessionID }
                : createExecutionCancellationOrigin({
                    actor: "orchestrator",
                    source: "dispatch.preparation",
                    surface: "orchestrator",
                    ...(dispatchID ? { requestID: dispatchID } : {}),
                    reason: cancellationReasonText(preparationSignal.reason),
                    targetSessionID: childSessionID,
                    taskID: input.taskID,
                  })
              throw new ExecutionCancellationError({
                source: "session_prompt",
                message: origin.reason,
                sessionID: childSessionID,
                origin,
                cause: error,
              })
            }
            throw error
          }
          if (!dispatchID) throw error
          const acceptedTurn = childSessionID && WorkerTurnDescriptor.latestForSession(childSessionID)
          const currentTurnAccepted =
            acceptedTurn && acceptedTurn.payload.dispatchTurn?.current_dispatch_id === dispatchID
          const failure = DispatchOutcome.infrastructureFailure({
            operation: error instanceof DispatchRepositoryInspectionError ? "inspect-dispatch-repository" : `${projectedAgent.identity.dispatchAdapterID}_adapter`,
            message: error instanceof Error ? error.message : String(error),
            sessionID: currentTurnAccepted ? childSessionID : undefined,
            recoveryAuthority: resolveDispatchOccurrenceAuthority({ taskID: input.taskID, dispatchID }),
          })
          if (!currentTurnAccepted && openedDispatch)
            return openedDispatch.settlePreparationFailure(failure)
          return settleDispatchOrReturnExisting({ taskID: input.taskID, dispatchID, outcome: failure }).payload.outcome
        } finally {
          openedDispatch?.releaseAdmission()
        }
      }
    },
  })
  dispatchAgentBindings.set(dispatchTool, {
    inputSchema,
    openLineage: input.openLineage,
    ownsWorktreeUsage(target) {
      const binding = agentsByID.get(target)
      if (!binding) throw new Error(`Dispatch target ${target} is outside the projected agent set`)
      return DispatchAdapterContractRegistry.ownsWorktreeUsage(binding.projectedAgent.identity.dispatchAdapterID)
    },
  })
  return dispatchTool
}
