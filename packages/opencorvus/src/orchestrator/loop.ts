/**
 * Task Control Loop — the single entry point for one Orchestrator decision pass.
 *
 * One wake = one orchestrator pass. The Orchestrator LLM owns every decision:
 * replying directly to the user settles the ingress naturally, while dispatching
 * workers (`dispatch_agent`/`dispatch_agents`), waiting (`wait`), or cancelling
 * a worker (`respond_agent_coordination(cancel_worker)`) parks the pass until
 * the next durable event arrives.
 */

import { Log } from "@/util/log"
import { Orchestrator } from "@/orchestrator/agent"
import type { OrchestratorEvent } from "@/engine/orchestrator-event"
import { findTask } from "@/engine"
import { recordTaskInfrastructureError } from "@/engine/persist"

const log = Log.create({ service: "orchestrator-loop" })

export async function runTaskLoop(input: {
  taskID: string
  event?: OrchestratorEvent
  signal?: AbortSignal
  wakeID?: string
  activationID?: string
  predecessorID?: string
}) {
  if (input.signal?.aborted) return
  return runTaskLoopInner(input)
}

async function runTaskLoopInner(input: {
  taskID: string
  event?: OrchestratorEvent
  signal?: AbortSignal
  wakeID?: string
  activationID?: string
  predecessorID?: string
}) {
  const { taskID, signal, event, wakeID, activationID, predecessorID } = input
  if (signal?.aborted) return

  log.info("task loop started", { taskID, note: event?.note })

  if (signal?.aborted) return

  const task = findTask(taskID)
  if (!task) {
    log.error("task not found, exiting loop", { taskID })
    return
  }

  // Attempt to capture the git baseline before the decision. Failure is a
  // visible infrastructure fact, never a terminal lock on the Task.
  {
    const { EngineGit } = await import("@/engine/git")
    const result = await EngineGit.prepare(task, undefined, { signal, ingressID: wakeID })
    if (signal?.aborted || result.cancelled) return
    if (result.error) {
      log.error("EngineGit.prepare failed", { taskID, error: result.error })
      recordTaskInfrastructureError({
        taskID,
        component: "engine-git",
        operation: "prepare-baseline",
        reason: result.error,
        ...(result.terminalFailure
          ? {
              context: {
                code: result.terminalFailure.code,
                initial_tree_sha256: result.terminalFailure.initialTreeSHA256,
                execution_tree_sha256: result.terminalFailure.executionTreeSHA256,
              },
            }
          : {}),
        now: Date.now(),
      })
    }
  }

  if (signal?.aborted) return

  log.info("decision point", { taskID, note: event?.note })

  try {
    const finalMessageID = await Orchestrator.processTask(
      taskID,
      event,
      signal,
      wakeID,
      activationID,
      predecessorID,
    )
    if (finalMessageID && !signal?.aborted) {
      const { EngineGit } = await import("@/engine/git")
      if (EngineGit.hasBaseline(taskID)) {
        const dispatchesSettled = await taskDispatchesSettled(taskID)
        const settledTask = dispatchesSettled ? findTask(taskID) : undefined
        if (settledTask) {
          const checkpoint = await EngineGit.captureCheckpoint(settledTask, {
            finalMessageID,
          })
          if (checkpoint.error) {
            log.error("EngineGit.captureCheckpoint failed", { taskID, finalMessageID, error: checkpoint.error })
          }
        }
      }
    }
    return finalMessageID ? { finalMessageID } : {}
  } catch (err) {
    if (signal?.aborted) return
    log.error("orchestrator error at decision point", { taskID, error: err })
    const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err)
    recordTaskInfrastructureError({
      taskID,
      component: "orchestrator-loop",
      operation: "decision-pass",
      reason: message,
      errorName: err instanceof Error ? err.name : undefined,
      now: Date.now(),
    })
    throw err
  }
}

export async function taskDispatchesSettled(taskID: string) {
  const { Database } = await import("@/storage/db")
  const { assertTaskDispatchesSettledInTransaction, TaskDispatchSettlementPendingError } =
    await import("@/engine/dispatch-settlement")
  try {
    Database.use(db => assertTaskDispatchesSettledInTransaction(db, taskID))
    return true
  } catch (error) {
    if (error instanceof TaskDispatchSettlementPendingError) return false
    throw error
  }
}
