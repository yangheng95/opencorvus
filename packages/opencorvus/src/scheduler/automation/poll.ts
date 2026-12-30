import {
  runtimeState,
  log,
  POLL_INTERVAL_MS,
  executionPermits,
  executionCapacity,
  acquireExecutionPermit,
} from "./runtime-state"
import { Database, and, eq, gt } from "@/storage/db"
import { EngineControlActivationLeaseTable } from "@/engine/engine.sql"
import { dueAutomationFireIDsInTransaction } from "../automation-projection"
import {
  currentAutomationFireFrontierInTransaction,
  deferAutomationFireFrontierInTransaction,
} from "../automation-fire-frontier"
import { createProcessBoundLeaseOwnerOccurrenceID, isProcessBoundLeaseOwnerDead } from "@/engine/process-liveness"
import { settledWork } from "@/util/queue"
import { claim } from "./claim"
import { executeWithRuntimeSettlement } from "./settlement"
import { execute } from "./execute"

function reclaimDeadAutomationLeaseFrontiers(now: number): void {
  const activeLeases = Database.use((db) =>
    db
      .select({
        id: EngineControlActivationLeaseTable.id,
        targetID: EngineControlActivationLeaseTable.target_id,
        owner_occurrence_id: EngineControlActivationLeaseTable.owner_occurrence_id,
      })
      .from(EngineControlActivationLeaseTable)
      .where(
        and(
          eq(EngineControlActivationLeaseTable.target, "automation"),
          gt(EngineControlActivationLeaseTable.expires_at, now),
        ),
      )
      .all(),
  )
  const deadTargets = activeLeases.filter((lease) => isProcessBoundLeaseOwnerDead(lease))
  if (deadTargets.length === 0) return
  Database.immediateTransaction((db) => {
    for (const dead of deadTargets) {
      const frontier = currentAutomationFireFrontierInTransaction(db, dead.targetID)
      if (!frontier || frontier.available_at <= now) continue
      deferAutomationFireFrontierInTransaction(db, {
        definitionID: dead.targetID,
        fireID: frontier.fire_id,
        availableAt: now,
      })
    }
  })
}

export async function poll(signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  if (runtimeState.globalRunning) {
    runtimeState.wakeActivePoll?.()
    return
  }
  runtimeState.globalRunning = true
  await run(Date.now(), signal).finally(() => {
    runtimeState.globalRunning = false
    runtimeState.wakeActivePoll = undefined
  })
}

async function run(now: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  reclaimDeadAutomationLeaseFrontiers(now)
  const failed = new Set<string>()
  let active = 0
  let wakeRequested = false
  let wakeWaiter: (() => void) | undefined
  const wake = () => {
    wakeRequested = true
    wakeWaiter?.()
  }
  runtimeState.wakeActivePoll = wake
  async function waitForWake() {
    if (!wakeRequested) {
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer)
          signal?.removeEventListener("abort", finish)
          wakeWaiter = undefined
          resolve()
        }
        const timer = setTimeout(finish, POLL_INTERVAL_MS)
        wakeWaiter = finish
        signal?.addEventListener("abort", finish, { once: true })
        if (signal?.aborted) finish()
      })
    }
    wakeRequested = false
    signal?.throwIfAborted()
  }
  async function* dueFrontiers() {
    let cursor: { effectiveDueAt: number; definitionID: string; fireID: string } | undefined
    while (true) {
      const page = Database.readSnapshot((db) => dueAutomationFireIDsInTransaction(db, now, undefined, cursor))
      if (page.length === 0) {
        if (active === 0) return
        await waitForWake()
        now = Date.now()
        cursor = undefined
        continue
      }
      for (const candidate of page) {
        cursor = {
          effectiveDueAt: candidate.available_at,
          definitionID: candidate.definition_id,
          fireID: candidate.fire_id,
        }
        if (failed.has(candidate.fire_id)) continue
        active++
        yield candidate
      }
    }
  }

  executionPermits.resize(await executionCapacity())
  let firstFailure: PromiseRejectedResult | undefined
  await settledWork({
    concurrency: executionPermits.limit,
    items: dueFrontiers(),
    signal,
    onSettled: (result) => {
      if (result.status === "rejected") firstFailure ??= result
    },
    run: async (candidate) => {
      try {
        await executeDueFire(candidate.definition_id, candidate.fire_id, signal)
      } catch (error) {
        failed.add(candidate.fire_id)
        log.error("automation frontier failed", {
          definitionID: candidate.definition_id,
          fireID: candidate.fire_id,
          error,
        })
        throw error
      } finally {
        active--
        wake()
      }
    },
  })
  if (firstFailure) throw firstFailure.reason
}

export async function executeDueFire(id: string, fireID: string, signal?: AbortSignal) {
  const release = await acquireExecutionPermit(signal)
  let handedOff = false
  try {
    await runtimeState.afterExecutionPermitForTest?.()
    signal?.throwIfAborted()
    const owner = createProcessBoundLeaseOwnerOccurrenceID()
    const job = claim(id, owner, false, fireID)
    if (!job) return
    const execution = executeWithRuntimeSettlement(job, owner, job.claimedAt, execute, signal, release, () => {
      signal?.throwIfAborted()
      return fireID
    })
    handedOff = true
    await execution
  } finally {
    if (!handedOff) release()
  }
}
