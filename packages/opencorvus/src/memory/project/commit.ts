import { Database, and, eq, inArray } from "@/storage/db"
import { envelopeInTransaction, writeEnvelope } from "./document-store"
import { pendingRows } from "./inbox"
import {
  ownsOrganizerLease,
  DocumentEnvelope,
  NoticeChanged,
  type ConsolidatedRolloutRef,
  documentFileID,
  OrganizationRequested,
  DEFAULT_DOCUMENT_TOKEN_LIMIT,
  RECENT_COVERAGE_LIMIT,
} from "./contracts"
import { ProjectMemoryInvariantError, sanitizeText } from "../project-memory-entry"
import { Bus } from "@/bus"
import { MemoryChunkTable, MemoryFileTable } from "../memory.sql"
import type { RolloutSelection } from "./read"
import * as SessionRolloutMemory from "../rollout-summary-facts"
import { computeRolloutDiff } from "./rollout-diff"
import { pruneUnreadableRolloutRefsInTransaction } from "./rollout-refs"
import { Token } from "@/util/token"
import { requestOrganizationInTransaction } from "./lease"

export function markUnavailableAndTrimInTransaction(
  db: Database.TxOrDb,
  input: {
    projectID: string
    leaseID: string
    generation: string
    expectedRevision: number
    expectedOccurrenceIDs: string[]
    pendingAvailabilityLimit: number
    allowTrim: boolean
    message: string
    timeUpdated?: number
  },
) {
  const envelope = envelopeInTransaction(db, input.projectID)
  const pending = pendingRows(db, input.projectID)
  const pendingIDs = pending.map((item) => item.entry.occurrenceID)
  if (
    envelope.revision !== input.expectedRevision ||
    !ownsOrganizerLease(envelope, {
      leaseID: input.leaseID,
      expectedRevision: input.expectedRevision,
      time: input.timeUpdated ?? Date.now(),
    }) ||
    pendingIDs.join("\0") !== input.expectedOccurrenceIDs.join("\0")
  ) {
    return { applied: false as const, droppedOccurrenceIDs: [] as string[] }
  }
  // One unavailable generation proves only the current FIFO head's owner and
  // configuration. Never use that proof to discard a later owner's evidence.
  // Missing-model deferral is internal state and never emits a user-facing banner.
  const excess = input.allowTrim && pending.length > input.pendingAvailabilityLimit ? 1 : 0
  const dropped = pending.slice(0, excess)
  const droppedOccurrenceIDs = dropped.map((item) => item.entry.occurrenceID)
  const legacyUnavailableNotice = envelope.notice?.status === "unavailable" ? envelope.notice : undefined
  writeEnvelope(
    db,
    input.projectID,
    DocumentEnvelope.parse({
      ...envelope,
      status: "unavailable",
      unavailableGeneration: input.generation,
      organizerLease: undefined,
      retryBackoff: undefined,
      droppedPendingCount: envelope.droppedPendingCount + excess,
      notice: legacyUnavailableNotice ? undefined : envelope.notice,
    }),
  )
  if (legacyUnavailableNotice && !legacyUnavailableNotice.acknowledged) {
    Bus.publishOwnedInTransaction(NoticeChanged, {
      projectID: input.projectID,
      ...legacyUnavailableNotice,
      acknowledged: true,
    })
  }
  if (dropped.length > 0) {
    const ids = dropped.map((item) => item.fileID)
    db.delete(MemoryChunkTable)
      .where(and(eq(MemoryChunkTable.project_id, input.projectID), inArray(MemoryChunkTable.file_id, ids)))
      .run()
    db.delete(MemoryFileTable)
      .where(and(eq(MemoryFileTable.project_id, input.projectID), inArray(MemoryFileTable.id, ids)))
      .run()
  }
  return { applied: true as const, droppedOccurrenceIDs }
}

export function commitOrganizationInTransaction(
  db: Database.TxOrDb,
  input: {
    projectID: string
    leaseID: string
    baseRevision: number
    coveredOccurrenceIDs: string[]
    /** A null decision retains the committed document, including its initial empty state. */
    markdown: string | null
    rollouts?: { refs: ConsolidatedRolloutRef[]; selection: RolloutSelection }
    allowEmptyMarkdown?: boolean
    documentTokenLimit?: number
    timeUpdated?: number
  },
) {
  const envelope = envelopeInTransaction(db, input.projectID)
  const trimmedInput = input.markdown === null ? null : input.markdown.trim()
  const normalizedMarkdown =
    trimmedInput === null ? envelope.markdown : trimmedInput.length > 0 ? `${trimmedInput}\n` : ""
  const markdown = pruneUnreadableRolloutRefsInTransaction(db, input.projectID, normalizedMarkdown)
  const replayedCoverage =
    input.coveredOccurrenceIDs.length > 0 &&
    input.coveredOccurrenceIDs.every(
      (id, index) =>
        envelope.recentCoveredOccurrenceIDs[
          envelope.recentCoveredOccurrenceIDs.length - input.coveredOccurrenceIDs.length + index
        ] === id,
    )
  if (envelope.revision === input.baseRevision + 1 && replayedCoverage && envelope.markdown === markdown) {
    return {
      status: envelope.status,
      revision: envelope.revision,
      tokenCount: envelope.tokenCount,
      coveredOccurrenceIDs: input.coveredOccurrenceIDs,
    }
  }
  if (
    !ownsOrganizerLease(envelope, {
      leaseID: input.leaseID,
      expectedRevision: input.baseRevision,
      time: input.timeUpdated ?? Date.now(),
    })
  ) {
    throw new ProjectMemoryInvariantError({
      message: `Project MEMORY.MD organization lease is stale for revision ${input.baseRevision}`,
      occurrenceID: input.coveredOccurrenceIDs[0] ?? "<empty-prefix>",
      fileID: documentFileID(input.projectID),
    })
  }
  const pending = pendingRows(db, input.projectID)
  const expected = pending.slice(0, input.coveredOccurrenceIDs.length)
  const expectedIDs = expected.map((item) => item.entry.occurrenceID)
  if (envelope.revision !== input.baseRevision || expectedIDs.join("\0") !== input.coveredOccurrenceIDs.join("\0")) {
    throw new ProjectMemoryInvariantError({
      message: `Project MEMORY.MD organization candidate is stale for revision ${input.baseRevision}`,
      occurrenceID: input.coveredOccurrenceIDs[0] ?? "<empty-prefix>",
      fileID: documentFileID(input.projectID),
    })
  }
  if (expected.length === 0 && !input.rollouts) {
    throw new ProjectMemoryInvariantError({
      message: "Project MEMORY.MD organization must cover a nonempty pending prefix",
      occurrenceID: "<empty-prefix>",
      fileID: documentFileID(input.projectID),
    })
  }
  // The document lease protects the writer, not the handoffs used by
  // the model. Retire stale evidence before consuming any pending input.
  let addedDuringRun = false
  if (input.rollouts) {
    const projectID = input.projectID
    const current = SessionRolloutMemory.selectForConsolidationInTransaction(db, {
      ...input.rollouts.selection,
      projectID,
    })
    const drift = computeRolloutDiff(input.rollouts.refs, current)
    const baseline = new Set(envelope.consolidatedRollouts.map((ref) => ref.sessionID))
    if (drift.removed.length || drift.updated.length || drift.added.some((item) => baseline.has(item.sessionID))) {
      const retry = pending.length > 0 || computeRolloutDiff(envelope.consolidatedRollouts, current).hasChanges
      const status = retry ? "retry_wait" : "idle"
      writeEnvelope(db, projectID, {
        ...envelope,
        status,
        organizerLease: undefined,
      })
      if (retry) Bus.publishOwnedInTransaction(OrganizationRequested, { projectID })
      return { status, revision: envelope.revision, tokenCount: envelope.tokenCount, coveredOccurrenceIDs: [] } as const
    }
    addedDuringRun = drift.added.length > 0
  }
  const tokenCount = markdown ? Token.estimate(markdown) : 0
  const limit = input.documentTokenLimit ?? DEFAULT_DOCUMENT_TOKEN_LIMIT
  const emptyForbidden = input.markdown !== null && !markdown.trim() && !input.allowEmptyMarkdown
  if (emptyForbidden || tokenCount > limit || sanitizeText(markdown) !== markdown) {
    throw new ProjectMemoryInvariantError({
      message: `Project MEMORY.MD candidate failed structural or safety validation`,
      occurrenceID: input.coveredOccurrenceIDs[0] ?? "<rollout-consolidation>",
      fileID: documentFileID(input.projectID),
    })
  }
  const timeUpdated = input.timeUpdated ?? Date.now()
  const next = DocumentEnvelope.parse({
    ...envelope,
    revision: envelope.revision + 1,
    markdown,
    tokenCount,
    status: "idle",
    unavailableGeneration: undefined,
    organizerLease: undefined,
    retryBackoff: undefined,
    recentCoveredOccurrenceIDs: [...envelope.recentCoveredOccurrenceIDs, ...input.coveredOccurrenceIDs].slice(
      -RECENT_COVERAGE_LIMIT,
    ),
    consolidatedRollouts: input.rollouts?.refs ?? envelope.consolidatedRollouts,
    notice: undefined,
    timeUpdated,
  })
  writeEnvelope(db, input.projectID, next)
  if (envelope.notice) {
    Bus.publishOwnedInTransaction(NoticeChanged, {
      projectID: input.projectID,
      ...envelope.notice,
      acknowledged: true,
    })
  }
  const coveredFileIDs = expected.map((item) => item.fileID)
  if (coveredFileIDs.length > 0) {
    db.delete(MemoryChunkTable)
      .where(and(eq(MemoryChunkTable.project_id, input.projectID), inArray(MemoryChunkTable.file_id, coveredFileIDs)))
      .run()
    db.delete(MemoryFileTable)
      .where(and(eq(MemoryFileTable.project_id, input.projectID), inArray(MemoryFileTable.id, coveredFileIDs)))
      .run()
  }
  // Startup and coalesced requests can represent more than one model window.
  // Commit the next wake with the consumed prefix, including for unchanged documents
  // or when rollout diff consolidation was deferred behind a full user-input window.
  if (expected.length < pending.length || addedDuringRun) {
    Bus.publishOwnedInTransaction(OrganizationRequested, { projectID: input.projectID })
  } else if (!input.rollouts) {
    requestOrganizationInTransaction(db, { projectID: input.projectID })
  }
  return { status: next.status, revision: next.revision, tokenCount, coveredOccurrenceIDs: input.coveredOccurrenceIDs }
}
