import { Database } from "@/storage/db"
import { currentControlLeaseInTransaction, renewControlLeaseInTransaction } from "@/engine/control-lease"
import {
  currentAutomationFireFrontierInTransaction,
  deferAutomationFireFrontierInTransaction,
} from "../automation-fire-frontier"
import { LEASE_MS, log, runtimeState, LEASE_RENEW_MS } from "./runtime-state"
import { AutomationRunningConflictError } from "./contracts"

function renew(id: string, owner: string): boolean {
  return Database.immediateTransaction((db) => {
    const lease = currentControlLeaseInTransaction(db, "automation", id)
    if (!lease || lease.owner_occurrence_id !== owner || lease.expires_at <= Date.now()) return false
    const frontier = currentAutomationFireFrontierInTransaction(db, id)
    if (!frontier) return false
    const expiresAt = renewControlLeaseInTransaction(db, {
      target: "automation",
      targetID: id,
      leaseID: lease.id,
      ownerOccurrenceID: owner,
      leaseMilliseconds: LEASE_MS,
    })
    deferAutomationFireFrontierInTransaction(db, {
      definitionID: id,
      fireID: frontier.fire_id,
      availableAt: expiresAt,
    })
    return true
  })
}

export function createAutomationLeaseFence(automationID: string, owner: string, fireID: string) {
  const controller = new AbortController()
  const lose = (cause: unknown) => {
    if (controller.signal.aborted) return
    const reason =
      cause instanceof AutomationRunningConflictError || cause instanceof Error ? cause : new Error(String(cause))
    controller.abort(reason)
    log.warn("automation lease fence lost", {
      automationID,
      fireID,
      owner,
      error: reason.message,
    })
  }
  return {
    signal: controller.signal,
    renewOrAbort(): boolean {
      try {
        if (renew(automationID, owner)) return true
        lose(
          new AutomationRunningConflictError({
            message: `Automation ${automationID} lost its execution lease during fire ${fireID}`,
            automationID,
          }),
        )
      } catch (error) {
        lose(error)
      }
      return false
    },
  }
}

export function startLeaseRenewTimer(renew: () => boolean): Disposable {
  if (runtimeState.leaseRenewTimerFactoryForTest) return runtimeState.leaseRenewTimerFactoryForTest(renew)
  const timer = setInterval(() => {
    if (!renew()) clearInterval(timer)
  }, LEASE_RENEW_MS)
  timer.unref()
  return {
    [Symbol.dispose]() {
      clearInterval(timer)
    },
  }
}
