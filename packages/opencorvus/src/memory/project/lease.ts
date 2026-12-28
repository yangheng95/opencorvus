import { Database } from "@/storage/db"
import { pendingRows } from "./inbox"
import { storedEnvelope, envelopeInTransaction, writeEnvelope } from "./document-store"
import * as SessionRolloutMemory from "../rollout-summary-facts"
import { Bus } from "@/bus"
import {
  OrganizationRequested,
  currentOrganizerLease,
  type OrganizerStatus,
  ownsOrganizerLease,
  DocumentEnvelope,
  NoticeChanged,
  ORGANIZER_LEASE_TTL_MS,
} from "./contracts"
import { safeMetadata } from "../project-memory-entry"

export function requestOrganizationInTransaction(db: Database.TxOrDb, input: { projectID: string }) {
  if (pendingRows(db, input.projectID).length === 0) {
    // A synchronous wake cannot decide a configuration-dependent diff.
    // The Organizer compares the active ranking once under its project lock.
    const { projectID } = input
    if (
      !storedEnvelope(db, projectID)?.consolidatedRollouts.length &&
      !SessionRolloutMemory.hasVisibleInProject(db, projectID)
    )
      return false
  }
  Bus.publishOwnedInTransaction(OrganizationRequested, input)
  return true
}

export function organizerLeaseInTransaction(db: Database.TxOrDb, projectID: string) {
  const envelope = storedEnvelope(db, projectID)
  if (!envelope?.organizerLease || envelope.status !== "organizing") return
  return currentOrganizerLease(envelope, {
    leaseID: envelope.organizerLease.id,
    expectedRevision: envelope.revision,
  })
}

export function setStatusInTransaction(
  db: Database.TxOrDb,
  input: {
    projectID: string
    status: OrganizerStatus
    generation: string
    message?: string
    expectedRevision?: number
    leaseID?: string
    timeUpdated?: number
  },
) {
  const envelope = envelopeInTransaction(db, input.projectID)
  if (input.expectedRevision !== undefined && envelope.revision !== input.expectedRevision) return false
  const timeUpdated = input.timeUpdated ?? Date.now()
  if (input.leaseID) {
    if (
      !ownsOrganizerLease(envelope, {
        leaseID: input.leaseID,
        expectedRevision: input.expectedRevision ?? envelope.revision,
        time: timeUpdated,
      })
    )
      return false
  } else if (envelope.organizerLease) {
    return false
  }
  if (input.status === "unavailable") {
    const legacyUnavailableNotice = envelope.notice?.status === "unavailable" ? envelope.notice : undefined
    writeEnvelope(
      db,
      input.projectID,
      DocumentEnvelope.parse({
        ...envelope,
        status: "unavailable",
        unavailableGeneration: input.generation,
        organizerLease: undefined,
        notice: legacyUnavailableNotice ? undefined : envelope.notice,
        timeUpdated,
      }),
    )
    if (legacyUnavailableNotice && !legacyUnavailableNotice.acknowledged) {
      Bus.publishOwnedInTransaction(NoticeChanged, {
        projectID: input.projectID,
        ...legacyUnavailableNotice,
        acknowledged: true,
      })
    }
    return true
  }
  const nextNotice = input.message
    ? {
        status: input.status,
        message: safeMetadata(input.message, "Project MEMORY.MD requires attention"),
        generation: input.generation,
        acknowledged: false,
      }
    : undefined
  const noticeChanged = JSON.stringify(envelope.notice) !== JSON.stringify(nextNotice)
  writeEnvelope(
    db,
    input.projectID,
    DocumentEnvelope.parse({
      ...envelope,
      status: input.status,
      unavailableGeneration: undefined,
      organizerLease: undefined,
      notice: nextNotice,
      timeUpdated,
    }),
  )
  if (nextNotice && noticeChanged) {
    Bus.publishOwnedInTransaction(NoticeChanged, {
      projectID: input.projectID,
      ...nextNotice,
    })
  }
  return true
}

export function beginOrganizerAttemptInTransaction(
  db: Database.TxOrDb,
  input: {
    projectID: string
    leaseID: string
    expectedRevision: number
    leaseTtlMs?: number
    timeUpdated?: number
  },
) {
  const envelope = envelopeInTransaction(db, input.projectID)
  if (envelope.revision !== input.expectedRevision) return undefined
  const timeUpdated = input.timeUpdated ?? Date.now()
  const current = currentOrganizerLease(envelope, { leaseID: input.leaseID, expectedRevision: envelope.revision })
  if (current) return current
  if (envelope.organizerLease && envelope.organizerLease.expiresAt > timeUpdated) return undefined
  const lease = {
    id: input.leaseID,
    availabilityGeneration: envelope.availabilityGeneration,
    revision: envelope.revision,
    expiresAt: timeUpdated + (input.leaseTtlMs ?? ORGANIZER_LEASE_TTL_MS),
  }
  writeEnvelope(
    db,
    input.projectID,
    DocumentEnvelope.parse({
      ...envelope,
      status: "organizing",
      organizerLease: lease,
      timeUpdated,
    }),
  )
  return lease
}

export function releaseOrganizerAttemptInTransaction(
  db: Database.TxOrDb,
  input: { projectID: string; leaseID: string; timeUpdated?: number },
) {
  const envelope = envelopeInTransaction(db, input.projectID)
  const timeUpdated = input.timeUpdated ?? Date.now()
  if (
    !currentOrganizerLease(envelope, {
      leaseID: input.leaseID,
      expectedRevision: envelope.revision,
    })
  )
    return false
  // Expiry fences semantic writes. A known failure still ends its exact
  // current attempt, so the persisted document accurately waits for retry.
  writeEnvelope(
    db,
    input.projectID,
    DocumentEnvelope.parse({
      ...envelope,
      organizerLease: undefined,
      status: "retry_wait",
      timeUpdated,
    }),
  )
  return true
}

export function invalidateOrganizerAvailabilityInTransaction(
  db: Database.TxOrDb,
  input: { projectID: string; timeUpdated?: number },
) {
  const envelope = envelopeInTransaction(db, input.projectID)
  const legacyUnavailableNotice = envelope.notice?.status === "unavailable" ? envelope.notice : undefined
  const next = DocumentEnvelope.parse({
    ...envelope,
    availabilityGeneration: envelope.availabilityGeneration + 1,
    unavailableGeneration: undefined,
    organizerLease: undefined,
    status: envelope.organizerLease || envelope.status === "unavailable" ? "retry_wait" : envelope.status,
    notice: legacyUnavailableNotice ? undefined : envelope.notice,
    timeUpdated: input.timeUpdated ?? Date.now(),
  })
  writeEnvelope(db, input.projectID, next)
  if (legacyUnavailableNotice && !legacyUnavailableNotice.acknowledged) {
    Bus.publishOwnedInTransaction(NoticeChanged, {
      projectID: input.projectID,
      ...legacyUnavailableNotice,
      acknowledged: true,
    })
  }
  return next.availabilityGeneration
}

export function acknowledgeNotice(input: { projectID: string; generation: string }) {
  return Database.immediateTransaction((db) => acknowledgeNoticeInTransaction(db, input))
}

export function acknowledgeNoticeInTransaction(
  db: Database.TxOrDb,
  input: { projectID: string; generation: string; timeUpdated?: number },
) {
  const envelope = envelopeInTransaction(db, input.projectID)
  if (!envelope.notice || envelope.notice.generation !== input.generation) return false
  if (envelope.notice.acknowledged) return true
  const notice = { ...envelope.notice, acknowledged: true }
  writeEnvelope(
    db,
    input.projectID,
    DocumentEnvelope.parse({ ...envelope, notice, timeUpdated: input.timeUpdated ?? Date.now() }),
  )
  Bus.publishOwnedInTransaction(NoticeChanged, { projectID: input.projectID, ...notice })
  return true
}
