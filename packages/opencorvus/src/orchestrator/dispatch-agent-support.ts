import { type detachDispatchExecution } from "./dispatch-execution"
import z from "zod"
import {
  isExecutionCancellationError,
  isTargetedChildCancellation,
  isTaskWideCancellationReason,
} from "@/session/prompt/cancellation"
import {
  DispatchOutcome,
  type DispatchOutcome as DispatchOutcomeResult,
} from "@/agent/dispatch-outcome"
import path from "node:path"
import { statSync } from "node:fs"
import { Log } from "@/util/log"

export const log = Log.create({ service: "dispatch-agent-tool" })

export type RunDispatchAgentInWorktree = <T>(input: {
  taskID: string
  sessionID: string
  existingSessionID?: string
  targetAgentID: string
  dispatchID: string
  run: () => Promise<T>
}) => Promise<T>

export class DispatchRepositoryInspectionError extends Error {
  override readonly name = "DispatchRepositoryInspectionError"
  constructor(readonly taskID: string, cause: unknown) {
    super(`Cannot inspect dispatch repository for Task ${taskID}: ${String(cause)}`, { cause })
  }
}

export type DispatchAgentExecutionContract = {
  inputSchema: z.ZodType
  ownsWorktreeUsage(target: string): boolean
}

export interface DispatchSupportTypes {}

export function dispatchSupport(ops: DispatchSupportTypes["operations"]) {
  const {
    Database, DispatchAdapterContractRegistry, dispatchRecoveryCandidatesInTransaction, WorkerTurnSettlementError,
    taskHasUnsettledDispatchInTransaction, settleDispatchOrReturnExisting, resolveDispatchOccurrenceAuthority,
    exactEngineArtifactLocator, taskPrimaryProjectRoot, Project, Session,
  } = ops
  function isAuthorizedTaskStopCancellation(input: {
    taskID: string
    sessionID: string
    dispatchID: string
    error: unknown
  }): boolean {
    if (!isExecutionCancellationError(input.error)) return false
    const matchesTask = !input.error.origin.taskID || input.error.origin.taskID === input.taskID
    if (matchesTask && isTaskWideCancellationReason(input.error)) return true
    return Database.use((db) =>
      dispatchRecoveryCandidatesInTransaction(db, { descriptors: [input] }).length === 0,
    )
  }

  async function reconcileTargetedChildCancellation(input: {
    taskID: string
    dispatchID: string
    sessionID: string
    error: unknown
  }): Promise<boolean> {
    if (
      !isTargetedChildCancellation(input.error, {
        taskID: input.taskID,
        sessionID: input.sessionID,
      })
    ) {
      return false
    }
    const { origin } = input.error
    settleDispatchOrReturnExisting({
      taskID: input.taskID,
      dispatchID: input.dispatchID,
      outcome: DispatchOutcome.cancelled({
        sessionID: input.sessionID,
        actor: origin.actor,
        source: origin.source,
        reason: origin.reason,
        requestID: origin.requestID,
      }),
    })
    const { reconcileTerminalAgentLifecycleDelivery, reconcileSettledDispatchDelivery } = await ops.ingress()
    let result = await reconcileTerminalAgentLifecycleDelivery({
      taskID: input.taskID,
      sessionID: input.sessionID,
      dispatchID: input.dispatchID,
    })
    if (result === "missing_descriptor" || result === "nonterminal") {
      result = await reconcileSettledDispatchDelivery({
        taskID: input.taskID,
        sessionID: input.sessionID,
        dispatchID: input.dispatchID,
      })
    }
    if (
      result === "delivered" ||
      result === "already_delivered" ||
      result === "collection_pending" ||
      result === "suppressed_budget_exhausted"
    ) {
      return true
    }
    throw new Error(`Targeted child cancellation delivery is ${result} for Session ${input.sessionID}`)
  }

  /** Reconcile one detached member. The collection owns delivery readiness
   * only after this member's failure has been settled durably. */
  async function reconcileDetachedDispatchFailure(
    input: { taskID: string; dispatchID: string; target: string },
    { sessionID: completedSessionID, outcome, executionError, error }: Parameters<Parameters<typeof detachDispatchExecution>[0]["onDeliveryFailure"]>[0],
  ) {
    const { target } = input
    if (
      isAuthorizedTaskStopCancellation({
        taskID: input.taskID,
        sessionID: completedSessionID,
        dispatchID: input.dispatchID,
        error: executionError ?? error,
      })
    ) {
      return
    }
    if (
      await reconcileTargetedChildCancellation({
        taskID: input.taskID,
        dispatchID: input.dispatchID,
        sessionID: completedSessionID,
        error: executionError ?? error,
      })
    ) {
      return
    }
    log.error("detached dispatch completion delivery failed", {
      taskID: input.taskID,
      target,
      dispatchID: input.dispatchID,
      sessionID: completedSessionID,
      error: error instanceof Error ? error.message : String(error),
      errorName: error instanceof Error ? error.name : undefined,
    })
    let infrastructureOutcome: Extract<DispatchOutcomeResult, { kind: "infrastructure_failure" }> | undefined
    if (outcome?.kind === "infrastructure_failure") infrastructureOutcome = outcome
    if (!infrastructureOutcome && executionError instanceof WorkerTurnSettlementError) {
      infrastructureOutcome = workerTurnSettlementFailureOutcome({
        taskID: input.taskID,
        dispatchID: input.dispatchID,
        error: executionError,
      })
    }
    if (executionError && !infrastructureOutcome) {
      const { recordTaskInfrastructureError } = await ops.persistence()
      const infrastructureArtifactID = recordTaskInfrastructureError({
        taskID: input.taskID,
        component: "dispatch-agent",
        operation: "execute-detached-worker",
        reason:
          executionError instanceof Error
            ? `${executionError.name}: ${executionError.message}`
            : String(executionError),
        errorName: executionError instanceof Error ? executionError.name : undefined,
        sessionID: completedSessionID,
        context: { target, dispatchID: input.dispatchID },
      })
      const failedOutcome = DispatchOutcome.infrastructureFailure({
        operation: "execute-detached-worker",
        message: executionError instanceof Error ? executionError.message : String(executionError),
        errorName: executionError instanceof Error ? executionError.name : undefined,
        sessionID: completedSessionID,
        recoveryAuthority: resolveDispatchOccurrenceAuthority({
          taskID: input.taskID,
          dispatchID: input.dispatchID,
        }),
        infrastructureError: exactEngineArtifactLocator({
          taskID: input.taskID,
          artifactID: infrastructureArtifactID,
        }),
      })
      if (failedOutcome.kind !== "infrastructure_failure") {
        throw new Error("Detached worker failure constructor returned a non-infrastructure outcome")
      }
      infrastructureOutcome = failedOutcome
    }
    if (infrastructureOutcome) {
      const infrastructureFactID = infrastructureOutcome.infrastructure_error?.artifact_id
      if (!infrastructureFactID) {
        throw new Error(
          `Detached dispatch infrastructure recovery has no durable fact for ${completedSessionID}`,
        )
      }
      settleDispatchOrReturnExisting({
        taskID: input.taskID,
        dispatchID: input.dispatchID,
        outcome: infrastructureOutcome,
      })
      const { reconcileSettledDispatchDelivery } = await ops.ingress()
      const result = await reconcileSettledDispatchDelivery({
        taskID: input.taskID,
        sessionID: completedSessionID,
        dispatchID: input.dispatchID,
      })
      if (
        result === "delivered" ||
        result === "already_delivered" ||
        result === "collection_pending" ||
        result === "suppressed_budget_exhausted"
      )
        return result
      throw new Error(`Detached dispatch infrastructure recovery is ${result} for ${completedSessionID}`)
    }
    const { reconcileTerminalAgentLifecycleDelivery } = await ops.ingress()
    const result = await reconcileTerminalAgentLifecycleDelivery({
      taskID: input.taskID,
      sessionID: completedSessionID,
      dispatchID: input.dispatchID,
    })
    if (
      result === "delivered" ||
      result === "already_delivered" ||
      result === "collection_pending" ||
      result === "suppressed_budget_exhausted"
    )
      return result
    throw new Error(`Detached worker lifecycle recovery is ${result} for Session ${completedSessionID}`)
  }

  const writeAdapters = DispatchAdapterContractRegistry.ids.filter(DispatchAdapterContractRegistry.ownsWorktreeUsage)

  function resolveConcurrentWriteWorktreeUsage(input: {
    taskID: string
    dispatchID: string
    adapterID: string
    requestedUseWorktree: boolean
    isGitVcs: boolean
    frontierWriteMemberCount?: number
  }): { useWorktree: boolean; upgradedReason?: "concurrent_frontier_writes" | "active_task_write_dispatch" } {
    if (input.requestedUseWorktree) return { useWorktree: true }
    if (!input.isGitVcs) return { useWorktree: false }
    if (!DispatchAdapterContractRegistry.ownsWorktreeUsage(input.adapterID)) return { useWorktree: false }
    if ((input.frontierWriteMemberCount ?? 0) > 1) {
      return { useWorktree: true, upgradedReason: "concurrent_frontier_writes" }
    }
    const hasOtherActiveWrite = Database.use(db =>
      taskHasUnsettledDispatchInTransaction(db, input.taskID, {
        excludeDispatchID: input.dispatchID,
        adapterIDs: writeAdapters,
      }),
    )
    if (hasOtherActiveWrite) {
      return { useWorktree: true, upgradedReason: "active_task_write_dispatch" }
    }
    return { useWorktree: false }
  }

  function workerTurnSettlementFailureOutcome(input: {
    taskID: string
    dispatchID: string
    error: InstanceType<typeof WorkerTurnSettlementError>
  }): Extract<DispatchOutcomeResult, { kind: "infrastructure_failure" }> {
    const outcome = DispatchOutcome.infrastructureFailure({
      operation: input.error.operation,
      message: input.error.message,
      errorName: input.error.name,
      sessionID: input.error.sessionID,
      finalMessageID: input.error.finalMessageID,
      workerTurn: input.error.evidence,
      recoveryAuthority: resolveDispatchOccurrenceAuthority({ taskID: input.taskID, dispatchID: input.dispatchID }),
      failureIssues: [
        {
          code: input.error.causeErrorName,
          path: ["worker_turn", input.error.operation],
          message: input.error.causeMessage,
        },
      ],
      ...(input.error.infrastructureArtifactID
        ? {
            infrastructureError: exactEngineArtifactLocator({
              taskID: input.taskID,
              artifactID: input.error.infrastructureArtifactID,
            }),
          }
        : {}),
    })
    if (outcome.kind !== "infrastructure_failure") {
      throw new Error("Worker Turn settlement failure constructor returned a non-infrastructure outcome")
    }
    return outcome
  }

  function inspectDispatchRepository(taskID: string) {
    try {
      const root = taskPrimaryProjectRoot(taskID)
      if (!statSync(root).isDirectory()) throw new Error(`Task root is not a directory: ${root}`)
      return { root, isGitVcs: Project.isGitRepo(root) }
    } catch (error) {
      throw new DispatchRepositoryInspectionError(taskID, error)
    }
  }

  const dispatchAgentBindings = new WeakMap<object, DispatchAgentExecutionContract & { openLineage: DispatchSupportTypes["openLineage"] }>()

  /** Collection validation and placement use the very same projected targets as single dispatch. */
  function dispatchAgentExecutionContract(tool: object) {
    const binding = dispatchAgentBindings.get(tool)
    if (!binding) throw new Error("Dispatch Agent Tool execution contract is unavailable")
    return binding
  }

  async function preparePlacement(
    taskID: string, target: string, adapterID: DispatchSupportTypes["adapterID"],
    dispatch: DispatchSupportTypes["dispatch"], requested: boolean | undefined,
  ) {
    // A continuation inherits the original worker Session's placement.
    const requestedUseWorktree = dispatch.existingSessionID
      ? path.resolve((await Session.get(dispatch.existingSessionID)).directory) !==
        path.resolve(inspectDispatchRepository(taskID).root)
      : (dispatch.preparedUseWorktree ?? requested ?? false)
    let useWorktree = requestedUseWorktree
    if (
      !dispatch.existingSessionID &&
      !requestedUseWorktree &&
      DispatchAdapterContractRegistry.ownsWorktreeUsage(adapterID)
    ) {
      const { isGitVcs } = inspectDispatchRepository(taskID)
      if (isGitVcs) {
        const { frontierWriteMemberCount } = dispatch
        const guarded = resolveConcurrentWriteWorktreeUsage({
          taskID,
          dispatchID: dispatch.dispatchID,
          adapterID: adapterID,
          requestedUseWorktree,
          isGitVcs,
          frontierWriteMemberCount,
        })
        useWorktree = guarded.useWorktree
        if (guarded.upgradedReason) {
          log.info("upgrading concurrent write dispatch to managed_worktree", {
            taskID,
            dispatchID: dispatch.dispatchID,
            target,
            reason: guarded.upgradedReason,
            frontierWriteMemberCount,
          })
        }
      }
    }
    const executorTargetInput = structuredClone(dispatch.adapterInput)
    const frozenTargetInput = DispatchAdapterContractRegistry.withDeliverySliceRevisionIDs(
      adapterID,
      executorTargetInput,
      dispatch.deliverySliceRevisionIDs,
    )
    const adapterInput = DispatchAdapterContractRegistry.ownsWorktreeUsage(
      adapterID,
    )
      ? {
          ...frozenTargetInput,
          worktreeUsage: useWorktree ? "managed_worktree" : "current_project",
        }
      : frozenTargetInput
    const preparedSessionID = dispatch.newSessionID
    if (!dispatch.existingSessionID && !preparedSessionID) {
      throw new Error(`dispatch_agent ${target} has no preclaimed worker Session identity`)
    }
    return { adapterInput, preparedSessionID, useWorktree }
  }

  return { preparePlacement, dispatchAgentBindings, dispatchAgentExecutionContract, inspectDispatchRepository,
    workerTurnSettlementFailureOutcome, resolveConcurrentWriteWorktreeUsage, isAuthorizedTaskStopCancellation,
    reconcileTargetedChildCancellation, reconcileDetachedDispatchFailure }
}
