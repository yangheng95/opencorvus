import { eligibleRecurringRevisions } from "../automation-projection-core"
import { Recurrence } from "../recurrence"
import { Database, eq } from "@/storage/db"
import { AutomationFireTable, AutomationTable } from "../automation.sql"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { manualApiFireID } from "./manual-identity"
import { assertAutomationRevision } from "./contracts"
import {
  latestAutomationDefinitionInTransaction,
  projectAutomationFrontierInTransaction,
} from "../automation-projection"
import {
  currentAutomationFireFrontierInTransaction,
  deferAutomationFireFrontierInTransaction,
  publishAutomationFireFrontierInTransaction,
} from "../automation-fire-frontier"
import { Identifier } from "@/id/id"
import {
  acquireControlLeaseInTransaction,
  currentControlLease,
  currentControlLeaseInTransaction,
} from "@/engine/control-lease"
import { isProcessBoundLeaseOwnerDead } from "@/engine/process-liveness"
import { HEARTBEAT_BUSY_RETRY_MS, log, LEASE_MS, runtimeState } from "./runtime-state"
import { ensureAutomationFireInTransaction, reserveAutomationFireAttemptInTransaction } from "./attempts"

export function activeAutomationSessionExecutionInTransaction(
  db: Database.TxOrDb,
  definition: typeof AutomationTable.$inferSelect,
  observedOwner: SessionPromptOwner.ObservedAuthority | undefined,
) {
  if (definition.kind !== "recurring" || definition.scope !== "session" || !definition.session_id) {
    return { stable: true as const }
  }
  return SessionPromptOwner.activeExecutionForObservedOwnerInTransaction(db, definition.session_id, observedOwner)
}

/**
 * Take the fire owner for the exact revision that is being claimed.
 *
 * Reading the definition, deciding it is claimable and acquiring its lease
 * happen under one write transaction. Split across transactions, a revision
 * committed in between leaves an acquired lease that this claim then walks
 * away from: no fire owner runs, yet update, delete, manual rerun and due
 * selection all keep seeing the target as running until the lease expires.
 */
export function claim(
  id: string,
  owner: string,
  force = false,
  requestedFireID?: string,
  clock = runtimeState.claimClockForTest ?? Date.now,
  expectedRevisionId?: string,
) {
  const manualFireID = force ? (requestedFireID ?? manualApiFireID(id)) : undefined
  const retry = Symbol("automation-session-owner-observation-changed")
  while (true) {
    const observedDefinition = Database.use((db) => latestAutomationDefinitionInTransaction(db, id))
    const observedOwner =
      observedDefinition?.kind === "recurring" &&
      observedDefinition.scope === "session" &&
      observedDefinition.session_id
        ? SessionPromptOwner.observeCurrent(observedDefinition.session_id)
        : undefined
    const observedLease = currentControlLease("automation", id)
    const deadLeaseID =
      observedLease && isProcessBoundLeaseOwnerDead(observedLease) ? observedLease.id : undefined
    const result = Recurrence.withSuccessor(observedDefinition?.recurrence ?? null, clock(), read => Database.immediateTransaction((db) => {
      const now = clock()
      const persisted = latestAutomationDefinitionInTransaction(db, id)
      if (persisted?.id !== observedDefinition?.id) return retry
      const frontier = currentAutomationFireFrontierInTransaction(db, id)
      if (
        !force &&
        requestedFireID &&
        frontier?.fire_id === requestedFireID &&
        (!persisted || frontier.automation_revision_id !== persisted.id)
      ) {
        throw new Error(`Automation due Fire ${requestedFireID} lost its immutable definition revision`)
      }
      if (!persisted) return undefined
      if (
        manualFireID &&
        db
          .select({ id: AutomationFireTable.id })
          .from(AutomationFireTable)
          .where(eq(AutomationFireTable.id, manualFireID))
          .get()
      )
        return undefined
      if (manualFireID && expectedRevisionId !== undefined) {
        assertAutomationRevision(id, expectedRevisionId, persisted.id)
      }
      const projected = projectAutomationFrontierInTransaction(db, persisted)
      if (!force && (!frontier || frontier.automation_revision_id !== persisted.id)) return undefined
      if (force && projected.pending_fire_id) return undefined
      const activeLease = currentControlLeaseInTransaction(db, "automation", id)
      const supersedeDeadLeaseID =
        deadLeaseID !== undefined && activeLease?.id === deadLeaseID ? deadLeaseID : undefined
      if (
        !force &&
        ((frontier!.available_at > now && supersedeDeadLeaseID === undefined) ||
          (requestedFireID && frontier!.fire_id !== requestedFireID))
      ) {
        return undefined
      }
      const exactScheduledFire = frontier
        ? db.select().from(AutomationFireTable).where(eq(AutomationFireTable.id, frontier.fire_id)).get()
        : undefined
      if (
        !force &&
        (!exactScheduledFire ||
          exactScheduledFire.automation_revision_id !== persisted.id ||
          // A committed Fire still owes its final target_deleted receipt even
          // after the definition has lost eligibility for a successor.
          (projected.scheduled_due_at === null && eligibleRecurringRevisions(db, [persisted]).has(persisted.id)))
      ) {
        throw new Error(`Automation due Fire ${frontier!.fire_id} has no current scheduled frontier`)
      }
      if (!force && persisted.status !== "active" && exactScheduledFire!.origin === "scheduled") return undefined
      const activeExecutionResult = activeAutomationSessionExecutionInTransaction(db, persisted, observedOwner)
      if (!activeExecutionResult.stable) return retry
      const activeExecution = activeExecutionResult.active
      if (activeExecution) {
        if (force) return undefined
        const ownerOccurrenceID = Identifier.deterministic(
          "call",
          `automation-busy-session-delay-v1\0${id}\0${projected.next_run}`,
        )
        const delayed = acquireControlLeaseInTransaction(db, {
          target: "automation",
          targetID: id,
          ownerOccurrenceID,
          now,
          leaseMilliseconds: HEARTBEAT_BUSY_RETRY_MS,
        })
        if (delayed.acquired) {
          deferAutomationFireFrontierInTransaction(db, {
            definitionID: id,
            fireID: frontier!.fire_id,
            availableAt: delayed.lease.expires_at,
          })
          log.info("session automation delayed while its conversation is busy", {
            automationID: id,
            sessionID: persisted.session_id,
            assistantMessageID: activeExecution.assistantMessageID,
            promptOwnerGeneration: activeExecution.authority.generation,
            promptOwnerObservation: activeExecution.observation,
            ownerOccurrenceID,
            retryAt: new Date(delayed.lease.expires_at).toISOString(),
          })
        }
        return undefined
      }
      const acquired = acquireControlLeaseInTransaction(db, {
        target: "automation",
        targetID: id,
        ownerOccurrenceID: owner,
        now,
        leaseMilliseconds: LEASE_MS,
        ...(supersedeDeadLeaseID ? { supersedeLeaseID: supersedeDeadLeaseID } : {}),
      })
      if (!acquired.acquired) return undefined
      const scheduledDueAt = force ? now : exactScheduledFire!.scheduled_due_at
      const fireID = manualFireID ?? exactScheduledFire!.id
      ensureAutomationFireInTransaction(db, {
        job: projected,
        fireID,
        scheduledDueAt,
        now,
        origin: force ? "manual_api" : exactScheduledFire!.origin,
      })
      const claimedFire = db.select().from(AutomationFireTable).where(eq(AutomationFireTable.id, fireID)).get()!
      if (force) {
        publishAutomationFireFrontierInTransaction(db, {
          definition: persisted,
          fire: claimedFire,
          availableAt: acquired.lease.expires_at,
        })
      } else {
        deferAutomationFireFrontierInTransaction(db, {
          definitionID: id,
          fireID,
          availableAt: acquired.lease.expires_at,
        })
      }
      const attempt = reserveAutomationFireAttemptInTransaction(db, {
        job: projected,
        read,
        fireID,
        owner,
        now,
      })
      if (!attempt) return undefined
      const claimed = projectAutomationFrontierInTransaction(db, persisted)
      return {
        ...claimed,
        claimedAt: now,
        lease_owner: acquired.lease.owner_occurrence_id,
        lease_until: acquired.lease.expires_at,
      }
    }))
    if (result === retry) continue
    return result
  }
}
