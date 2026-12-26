import { WorkerTurnDescriptorTable } from "@/session/session.sql"
import { and, eq, sql, Database } from "@/storage/db"
import { EngineArtifactTable } from "./engine.sql"
import type { DispatchLineageRow } from "./dispatch-lineage-facts"
import {
  assertControlLeaseInTransaction,
  ControlLeaseFenceLostError,
  releaseControlLease,
  releaseControlLeaseInTransaction,
  releaseControlLeaseOnErrorPath,
  renewControlLease,
  type ControlLease,
} from "./control-lease"

let dispatchAdmissionLeaseMilliseconds = 120_000
let dispatchAdmissionRenewalMilliseconds = 40_000

export interface DispatchAdmissionOwner {
  lineageArtifactID: string
  leaseID: string
  ownerOccurrenceID: string
  expiresAt: number
}

export function dispatchAdmissionOwner(lineageArtifactID: string, lease: ControlLease): DispatchAdmissionOwner {
  return {
    lineageArtifactID,
    leaseID: lease.id,
    ownerOccurrenceID: lease.owner_occurrence_id,
    expiresAt: lease.expires_at,
  }
}

/** Renew one exact pre-effect owner until the descriptor transaction consumes it. */
export function holdDispatchAdmission(owner: DispatchAdmissionOwner): Disposable & { signal: AbortSignal } {
  let closed = false
  let expiresAt = owner.expiresAt
  const fence = new AbortController()
  const renewal = setInterval(() => {
    if (closed) return
    try {
      expiresAt = renewControlLease({
        target: "dispatch_admission",
        targetID: owner.lineageArtifactID,
        leaseID: owner.leaseID,
        ownerOccurrenceID: owner.ownerOccurrenceID,
        leaseMilliseconds: dispatchAdmissionLeaseMilliseconds,
      })
    } catch (error) {
      if (!(error instanceof ControlLeaseFenceLostError) && Date.now() < expiresAt) return
      closed = true
      clearInterval(renewal)
      fence.abort(error)
    }
  }, dispatchAdmissionRenewalMilliseconds)
  renewal.unref?.()
  return {
    signal: fence.signal,
    [Symbol.dispose]() {
      if (closed) return
      closed = true
      clearInterval(renewal)
    },
  }
}

export function releaseDispatchAdmission(owner: DispatchAdmissionOwner): boolean {
  return releaseControlLease({
    target: "dispatch_admission",
    targetID: owner.lineageArtifactID,
    leaseID: owner.leaseID,
    ownerOccurrenceID: owner.ownerOccurrenceID,
    now: Date.now(),
  })
}

export function releaseDispatchAdmissionOnError(owner: DispatchAdmissionOwner): void {
  releaseControlLeaseOnErrorPath({
    target: "dispatch_admission",
    targetID: owner.lineageArtifactID,
    leaseID: owner.leaseID,
    ownerOccurrenceID: owner.ownerOccurrenceID,
    now: Date.now(),
  })
}

function dispatchDescriptor(db: Database.TxOrDb, lineage: DispatchLineageRow) {
  return db
    .select({ id: WorkerTurnDescriptorTable.id })
    .from(WorkerTurnDescriptorTable)
    .where(
      and(
        eq(WorkerTurnDescriptorTable.session_id, lineage.payload.child_session_id),
        sql`json_extract(${WorkerTurnDescriptorTable.payload}, '$.dispatchTurn.current_dispatch_id') = ${lineage.dispatchID}`,
      ),
    )
    .get()
}

export function dispatchPreparationFinished(db: Database.TxOrDb, lineage: DispatchLineageRow) {
  if (dispatchDescriptor(db, lineage)) return true
  const terminalSettlement = db
    .select({ id: EngineArtifactTable.id })
    .from(EngineArtifactTable)
    .where(
      and(
        eq(EngineArtifactTable.task_id, lineage.taskID),
        eq(EngineArtifactTable.kind, "dispatch_settlement"),
        sql`json_extract(${EngineArtifactTable.payload}, '$.dispatch_id') = ${lineage.dispatchID}`,
      ),
    )
    .get()
  return Boolean(terminalSettlement)
}

export const dispatchAdmissionTiming = Object.freeze({
  get leaseMilliseconds() {
    return dispatchAdmissionLeaseMilliseconds
  },
  replaceAdmissionTiming(input: { leaseMilliseconds: number; renewalMilliseconds: number }): Disposable {
    if (
      !Number.isSafeInteger(input.leaseMilliseconds) ||
      input.leaseMilliseconds <= 0 ||
      !Number.isSafeInteger(input.renewalMilliseconds) ||
      input.renewalMilliseconds <= 0 ||
      input.renewalMilliseconds >= input.leaseMilliseconds
    ) {
      throw new Error("Dispatch admission test timing requires positive renewal shorter than the lease")
    }
    const priorLease = dispatchAdmissionLeaseMilliseconds
    const priorRenewal = dispatchAdmissionRenewalMilliseconds
    dispatchAdmissionLeaseMilliseconds = input.leaseMilliseconds
    dispatchAdmissionRenewalMilliseconds = input.renewalMilliseconds
    return {
      [Symbol.dispose]() {
        dispatchAdmissionLeaseMilliseconds = priorLease
        dispatchAdmissionRenewalMilliseconds = priorRenewal
      },
    }
  },
})

/** Consume the pre-effect admission after the claimed child Session and exact Turn are durable. */
export function commitDispatchLineageSession(
  lineage: DispatchLineageRow,
  admission?: DispatchAdmissionOwner,
  onAccepted?: (db: Database.TxOrDb) => void,
): void {
  Database.transaction((db) => {
    if (admission) {
      assertControlLeaseInTransaction(db, {
        target: "dispatch_admission",
        targetID: lineage.artifactID,
        leaseID: admission.leaseID,
        ownerOccurrenceID: admission.ownerOccurrenceID,
        now: Date.now(),
      })
    }
    const descriptor = dispatchDescriptor(db, lineage)
    if (!descriptor) {
      throw new Error(
        `Dispatch ${lineage.dispatchID} cannot materialize workflow occurrence without its exact durable Turn descriptor`,
      )
    }
    const preparationFailure = db
      .select({ id: EngineArtifactTable.id })
      .from(EngineArtifactTable)
      .where(
        and(
          eq(EngineArtifactTable.task_id, lineage.taskID),
          eq(EngineArtifactTable.kind, "dispatch_settlement"),
          sql`json_extract(${EngineArtifactTable.payload}, '$.dispatch_id') = ${lineage.dispatchID}`,
          sql`json_extract(${EngineArtifactTable.payload}, '$.outcome.kind') = 'infrastructure_failure'`,
          sql`json_type(${EngineArtifactTable.payload}, '$.outcome.session_id') IS NULL`,
        ),
      )
      .get()
    if (preparationFailure)
      throw new Error(`Dispatch ${lineage.dispatchID} preparation already settled before worker acceptance`)
    onAccepted?.(db)
    if (admission) {
      const released = releaseControlLeaseInTransaction(db, {
        target: "dispatch_admission",
        targetID: lineage.artifactID,
        leaseID: admission.leaseID,
        ownerOccurrenceID: admission.ownerOccurrenceID,
        now: Date.now(),
      })
      if (!released) throw new Error(`Dispatch admission ${admission.leaseID} could not be consumed`)
    }
  })
}
