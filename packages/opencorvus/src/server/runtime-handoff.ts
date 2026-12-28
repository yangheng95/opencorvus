import { Log } from "../util/log"
import { Instance } from "../project/instance"
import { Database } from "@/storage/db"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { Scheduler } from "@/scheduler"

const log = Log.create({ service: "server" })
const DEFAULT_RUNTIME_SETTLEMENT_INACTIVITY_TIMEOUT_MILLISECONDS = 60_000
/** Reserve time within the parent's stop budget for recording the outcome and reaping. */
export function managedShutdownBudgetMilliseconds(): number | undefined {
  const raw = process.env.OPENCORVUS_MANAGED_SHUTDOWN_TIMEOUT_MS
  if (raw === undefined) return
  const milliseconds = Number(raw)
  if (!Number.isSafeInteger(milliseconds) || milliseconds <= 1000 || milliseconds > 0x7fffffff)
    throw new Error("Invalid managed shutdown timeout")
  return milliseconds - 1000
}
let runtimeSettlementInactivityTimeoutMilliseconds = DEFAULT_RUNTIME_SETTLEMENT_INACTIVITY_TIMEOUT_MILLISECONDS
let runtimeHandoffCommitFailuresForTest = 0
let runtimeHandoffPostCommitFailuresForTest = 0
type PendingRuntimeRollbackReceipt = {
  label: string
  receipt: () => Promise<void>
  settled?: Promise<void>
  failure?: unknown
}
const pendingRuntimeRollbackReceipts = new Set<PendingRuntimeRollbackReceipt>()
let runtimeRollbackReceiptForTest: (() => Promise<void>) | undefined

export class RuntimeRollbackRecoveryInactivityError extends Error {
  override readonly name = "RuntimeRollbackRecoveryInactivityError"

  constructor(
    public readonly labels: readonly string[],
    public readonly inactivityTimeoutMilliseconds: number,
  ) {
    super(
      `Runtime rollback recovery made no progress for ${inactivityTimeoutMilliseconds}ms; ` +
        `${labels.length} receipt(s) remain: ${labels.join(", ")}`,
    )
  }
}

export async function settleCurrentProcessExecution(
  reason: string,
  options: {
    disposeInstances: () => Promise<void>
    runtimeInactivityTimeoutMilliseconds?: number
    onRuntimeCancellationRequested?: () => void
  },
) {
  const settlementInactivityTimeoutMilliseconds =
    options.runtimeInactivityTimeoutMilliseconds ?? runtimeSettlementInactivityTimeoutMilliseconds
  const { RuntimeExecutionSettlement, waitForRuntimeSettlementIdle } = await import("../runtime/execution-settlement")
  const startRollbackReceipt = (pending: PendingRuntimeRollbackReceipt): void => {
    if (pending.settled) return
    delete pending.failure
    pending.settled = Promise.resolve()
      .then(pending.receipt)
      .then(
        () => {
          pendingRuntimeRollbackReceipts.delete(pending)
        },
        (error) => {
          // A rejection can have any value, including undefined.
          pending.settled = undefined
          pending.failure = error
        },
      )
  }
  const awaitPendingRollbackReceipts = async (message: string, retryFailures: boolean): Promise<void> => {
    if (retryFailures) for (const receipt of pendingRuntimeRollbackReceipts) startRollbackReceipt(receipt)
    await waitForRuntimeSettlementIdle({
      snapshot: () =>
        [...pendingRuntimeRollbackReceipts].flatMap(({ label, settled }) => settled ? [{ label, settled }] : []),
      inactivityTimeoutMilliseconds: settlementInactivityTimeoutMilliseconds,
      inactivityError: (labels) =>
        new RuntimeRollbackRecoveryInactivityError(labels, settlementInactivityTimeoutMilliseconds),
    })
    const failures = [...pendingRuntimeRollbackReceipts].flatMap(({ settled, failure }) => settled ? [] : [failure])
    if (failures.length > 0) throw new AggregateError(failures, message)
  }
  await awaitPendingRollbackReceipts("Previous runtime rollback recovery failed", true)
  const runtimeExecutionGate = RuntimeExecutionSettlement.acquireSettlementGate()
  const settlementGates: Disposable[] = [runtimeExecutionGate]
  let gatesReleased = false
  const releaseSettlementGates = () => {
    if (gatesReleased) return
    gatesReleased = true
    const failures: unknown[] = []
    for (const gate of [...settlementGates].reverse()) {
      try {
        gate[Symbol.dispose]()
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, "Runtime settlement gate release failed")
    }
  }
  const awaitRollbackReceipts = async (
    receipts: Array<(() => Promise<void>) | undefined>,
    message: string,
  ): Promise<void> => {
    const selectedReceipts = runtimeRollbackReceiptForTest ? [...receipts, runtimeRollbackReceiptForTest] : receipts
    for (const [index, receipt] of selectedReceipts.entries()) {
      if (!receipt) continue
      const pending: PendingRuntimeRollbackReceipt = {
        label: `runtime-rollback-receipt:${index}`,
        receipt,
      }
      pendingRuntimeRollbackReceipts.add(pending)
      startRollbackReceipt(pending)
    }
    await awaitPendingRollbackReceipts(message, false)
  }
  let detachedDispatchGate: import("../orchestrator/detached-dispatch").DetachedDispatchSettlementGate | undefined
  let gitSettlementGate:
    | (Disposable & { waitForIdle(inactivityTimeoutMilliseconds?: number): Promise<void> })
    | undefined
  let instanceSettlementGate:
    | (Disposable & { waitForIdle(inactivityTimeoutMilliseconds: number): Promise<void> })
    | undefined
  let globalSchedulerSettlementGate: ReturnType<typeof Scheduler.acquireGlobalSettlementGate> | undefined
  let eventFireSettlementGate:
    | (Disposable & {
        commit(): void
        rollback(): () => Promise<void>
      })
    | undefined
  let busSettlementGate:
    | (Disposable & {
        commit(): void
        rollback(): () => Promise<void>
      })
    | undefined
  let reconcileTaskControl: (() => Promise<void>) | undefined
  try {
    runtimeExecutionGate.closeAdmission([
      "task_control_activation",
      "scheduler_event_fire",
      "scheduler_automation_fire",
      "session_wake_loop",
      "task_cancellation",
      "detached_dispatch_pipeline",
      "declarative_hook_async",
      "database_checkpoint",
    ])
    runtimeExecutionGate.requestCancellation(
      [
        "task_control_activation",
        "scheduler_event_fire",
        "scheduler_automation_fire",
        "session_wake_loop",
        "detached_dispatch_pipeline",
        "declarative_hook_async",
        "protocol_publication",
        "database_checkpoint",
      ],
      new Error(reason),
    )
    options.onRuntimeCancellationRequested?.()
    const { Bus } = await import("../bus")
    busSettlementGate = Bus.acquireProcessSettlementGate()
    settlementGates.push(busSettlementGate)
    const { acquireDetachedDispatchSettlementGate } = await import("../orchestrator/dispatch-agent-tool")
    detachedDispatchGate = acquireDetachedDispatchSettlementGate()
    settlementGates.push(detachedDispatchGate)
    const { SessionPromptState } = await import("../session/prompt/state")
    settlementGates.push(SessionPromptState.acquireProcessSettlementGate())
    globalSchedulerSettlementGate = Scheduler.acquireGlobalSettlementGate()
    settlementGates.push(globalSchedulerSettlementGate)
    const { EventService } = await import("../scheduler/event-service")
    eventFireSettlementGate = EventService.acquireProcessSettlementGate()
    settlementGates.push(eventFireSettlementGate)
  } catch (error) {
    const resumeEventFires = eventFireSettlementGate?.rollback()
    const resumeBusPublications = busSettlementGate?.rollback()
    const rollbackFailures: unknown[] = []
    try {
      releaseSettlementGates()
    } catch (rollbackError) {
      rollbackFailures.push(rollbackError)
    }
    try {
      await awaitRollbackReceipts(
        [resumeEventFires, resumeBusPublications],
        "Runtime settlement admission rollback failed",
      )
    } catch (rollbackError) {
      rollbackFailures.push(rollbackError)
    }
    if (rollbackFailures.length > 0) {
      throw new AggregateError(
        [error, ...rollbackFailures],
        "Runtime settlement gate acquisition and rollback failed",
      )
    }
    throw error
  }
  let terminated:
    | Awaited<ReturnType<(typeof import("../engine/writer"))["terminateCurrentProcessOwnedExecution"]>>
    | undefined
  try {
    const schedulerSettlement = Scheduler.disposeGlobal({
      inactivityTimeoutMilliseconds: settlementInactivityTimeoutMilliseconds,
    })
    void schedulerSettlement.catch((error) => {
      log.error("global scheduler settlement failed", { error })
    })
    const { terminateCurrentProcessOwnedExecution } = await import("../engine/writer")
    terminated = await terminateCurrentProcessOwnedExecution({ reason })
    const settledExecution = terminated
    // Session termination publishes its terminal lifecycle occurrence. Instance
    // disposal can also publish terminal Question and Bus facts, so keep
    // protocol admission open through that disposal before the final fence.
    await schedulerSettlement
    await runtimeExecutionGate.waitForIdle(
      [
        "scheduler_event_fire",
        "scheduler_automation_fire",
        "session_wake_loop",
        "task_cancellation",
        "detached_dispatch_pipeline",
        "declarative_hook_async",
        "database_checkpoint",
      ],
      settlementInactivityTimeoutMilliseconds,
    )
    const taskRootIngressDelivery = await import("../engine/task-root-ingress-delivery")
    const taskControlDirectories = taskRootIngressDelivery.snapshotTaskControlReconciliationDirectories()
    reconcileTaskControl =
      taskControlDirectories.length === 0
        ? undefined
        : () => taskRootIngressDelivery.reconcileTaskControlAfterRuntimeRollback(taskControlDirectories)
    const { detachedDispatchRecovered } = await import("../engine/abandoned-dispatch")
    await detachedDispatchGate!.waitForIdle(detachedDispatchRecovered)
    await runtimeExecutionGate.waitForIdle(["task_control_activation"], settlementInactivityTimeoutMilliseconds)
    const { awaitTaskMessageProtocolBridgeIdle } = await import("../orchestrator/protocol/message-bridge")
    await Database.awaitEffectIdle(settlementInactivityTimeoutMilliseconds)
    await awaitTaskMessageProtocolBridgeIdle()
    instanceSettlementGate = Instance.acquireProcessSettlementGate()
    await instanceSettlementGate.waitForIdle(settlementInactivityTimeoutMilliseconds)
    await options.disposeInstances()
    runtimeExecutionGate.closeAdmission(["protocol_publication"])
    runtimeExecutionGate.requestCancellation(["protocol_publication"], new Error(reason))
    await runtimeExecutionGate.waitForIdle(["protocol_publication"], settlementInactivityTimeoutMilliseconds)
    const databaseEffectGate = await Database.acquireEffectSettlementGate(settlementInactivityTimeoutMilliseconds)
    settlementGates.push(databaseEffectGate)
    await awaitTaskMessageProtocolBridgeIdle()
    const { ProjectGitLock } = await import("../worktree/git-lock")
    gitSettlementGate = ProjectGitLock.acquireSettlementGate()
    settlementGates.push(gitSettlementGate)
    await gitSettlementGate.waitForIdle(settlementInactivityTimeoutMilliseconds)
    const mandatorySpawnGate = await ProcessSupervisor.acquireRuntimeMandatorySettlementGate()
    let commitDecisionApplied = false
    let mandatorySpawnGateReleased = false
    let settlementGatesReleased = false
    let instanceGateReleased = false
    let executionHandoffReleased = false
    return {
      ...settledExecution,
      releaseHandoff(commit = true): void | Promise<void> {
        if (!commit && commitDecisionApplied) {
          throw new Error("Committed runtime handoff cleanup must resume through its exact commit receipt")
        }
        const resumeEventFires = commit ? undefined : eventFireSettlementGate!.rollback()
        const resumeBusPublications = commit ? undefined : busSettlementGate!.rollback()
        if (commit) {
          if (!commitDecisionApplied) {
            if (runtimeHandoffCommitFailuresForTest > 0) {
              runtimeHandoffCommitFailuresForTest -= 1
              throw new Error("injected runtime handoff commit cleanup failure")
            }
            eventFireSettlementGate!.commit()
            busSettlementGate!.commit()
            globalSchedulerSettlementGate!.commit()
            runtimeExecutionGate.commit()
            commitDecisionApplied = true
          }
          if (!mandatorySpawnGateReleased) {
            mandatorySpawnGate[Symbol.dispose]()
            mandatorySpawnGateReleased = true
          }
          if (runtimeHandoffPostCommitFailuresForTest > 0) {
            runtimeHandoffPostCommitFailuresForTest -= 1
            throw new Error("injected runtime handoff post-commit cleanup failure")
          }
          if (!settlementGatesReleased) {
            try {
              releaseSettlementGates()
            } finally {
              if (gatesReleased) settlementGatesReleased = true
            }
          }
          if (!instanceGateReleased) {
            instanceSettlementGate?.[Symbol.dispose]()
            instanceSettlementGate = undefined
            instanceGateReleased = true
          }
          if (!executionHandoffReleased) {
            settledExecution.releaseHandoff()
            executionHandoffReleased = true
          }
          return
        }
        return (async () => {
          const failures: unknown[] = []
          const attempt = (operation: () => void) => {
            try {
              operation()
            } catch (error) {
              failures.push(error)
            }
          }
          attempt(() => {
            mandatorySpawnGate[Symbol.dispose]()
          })
          attempt(releaseSettlementGates)
          attempt(() => {
            instanceSettlementGate?.[Symbol.dispose]()
            instanceSettlementGate = undefined
          })
          attempt(() => settledExecution.releaseHandoff())
          try {
            await awaitRollbackReceipts(
              [resumeEventFires, resumeBusPublications, reconcileTaskControl, globalSchedulerSettlementGate?.restored],
              "Runtime handoff rollback recovery failed",
            )
          } catch (error) {
            failures.push(error)
          }
          if (failures.length > 0) throw new AggregateError(failures, "Runtime handoff rollback failed")
        })()
      },
    }
  } catch (error) {
    const resumeEventFires = eventFireSettlementGate?.rollback()
    const resumeBusPublications = busSettlementGate?.rollback()
    const rollbackFailures: unknown[] = []
    const attempt = (operation: () => void) => {
      try {
        operation()
      } catch (rollbackError) {
        rollbackFailures.push(rollbackError)
      }
    }
    attempt(() => {
      instanceSettlementGate?.[Symbol.dispose]()
      instanceSettlementGate = undefined
    })
    attempt(releaseSettlementGates)
    attempt(() => terminated?.releaseHandoff())
    try {
      await awaitRollbackReceipts(
        [resumeEventFires, resumeBusPublications, reconcileTaskControl, globalSchedulerSettlementGate?.restored],
        "Runtime settlement admission rollback failed",
      )
    } catch (rollbackError) {
      rollbackFailures.push(rollbackError)
    }
    if (rollbackFailures.length > 0) {
      throw new AggregateError([error, ...rollbackFailures], "Runtime settlement and rollback failed")
    }
    throw error
  }
}

/** Complete the exact settlement receipt through cleanup failures.
 * Production callers retain and retry the same receipt until it converges;
 * no successor settlement or database owner can replace a partial commit. */
export async function releaseRuntimeHandoff(
  release: (commit?: boolean) => void | Promise<void>,
  commit = true,
  options: { attempts?: number; delayMilliseconds?: number } = {},
): Promise<void> {
  const attempts = options.attempts
  const delayMilliseconds = options.delayMilliseconds ?? 25
  let failure: unknown
  for (let attempt = 1; attempts === undefined || attempt <= attempts; attempt += 1) {
    try {
      await release(commit)
      return
    } catch (error) {
      failure = error
      if (attempts === undefined || attempt < attempts) await Bun.sleep(delayMilliseconds)
    }
  }
  throw failure
}

export const runtimeTestHooks = {
  installRuntimeRollbackReceipt(receipt: () => Promise<void>): Disposable {
    if (runtimeRollbackReceiptForTest) throw new Error("Runtime rollback receipt test hook is already installed")
    runtimeRollbackReceiptForTest = receipt
    return {
      [Symbol.dispose]() {
        if (runtimeRollbackReceiptForTest === receipt) runtimeRollbackReceiptForTest = undefined
      },
    }
  },
  failNextRuntimeHandoffCommit(attempts: number): Disposable {
    const previous = runtimeHandoffCommitFailuresForTest
    runtimeHandoffCommitFailuresForTest = attempts
    return {
      [Symbol.dispose]() {
        runtimeHandoffCommitFailuresForTest = previous
      },
    }
  },
  failNextRuntimeHandoffPostCommit(attempts: number): Disposable {
    const previous = runtimeHandoffPostCommitFailuresForTest
    runtimeHandoffPostCommitFailuresForTest = attempts
    return {
      [Symbol.dispose]() {
        runtimeHandoffPostCommitFailuresForTest = previous
      },
    }
  },
  installRuntimeSettlementInactivityTimeout(inactivityTimeoutMilliseconds: number): Disposable {
    if (!Number.isInteger(inactivityTimeoutMilliseconds) || inactivityTimeoutMilliseconds <= 0) {
      throw new Error(`Invalid runtime settlement inactivity timeout ${inactivityTimeoutMilliseconds}`)
    }
    const previous = runtimeSettlementInactivityTimeoutMilliseconds
    runtimeSettlementInactivityTimeoutMilliseconds = inactivityTimeoutMilliseconds
    return {
      [Symbol.dispose]() {
        runtimeSettlementInactivityTimeoutMilliseconds = previous
      },
    }
  },
}
