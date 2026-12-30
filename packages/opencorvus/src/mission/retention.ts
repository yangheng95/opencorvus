import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { ProtocolStore } from "@/protocol/store"
import { SessionDeleteResult } from "@/task-api/contracts"
import { missionExecution, sessionExecution } from "@/application/execution"
import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { Bus } from "@/bus"
import type { TaskCancellationOrigin } from "@/engine/cancellation-origin"
import {
  acquireControlLease,
  assertControlLeaseInTransaction,
  releaseControlLeaseInTransaction,
  releaseControlLeaseOnErrorPath,
  renewControlLease,
} from "@/engine/control-lease"
import {
  createProcessBoundLeaseOwnerOccurrenceID,
  isProcessBoundLeaseOwnerDead,
} from "@/engine/process-liveness"
import { Identifier } from "@/id/id"
import { Session } from "@/session"
import { ArchiveTargetChangedError, ArchivedSessionMutationError, assertSessionArchiveTarget } from "@/session/archive-target"
import { SessionTable } from "@/session/session.sql"
import { sessionDeletedInTransaction } from "@/session/retention-read"
import { Database, and, eq, sql } from "@/storage/db"
import { abortAfterAny } from "@/util/abort"
import {
  currentMissionExecutionClosureInTransaction,
  MissionExecutionClosingError,
  type MissionExecutionClosure,
} from "./execution-closure"
import { MissionID } from "./schema"
import { MissionSessionAuthorityError } from "./public-session-authority"
import {
  currentMissionDeleteRetentionIntent,
  currentMissionDeleteRetentionIntentInTransaction,
  ensureMissionDeleteRetentionIntentInTransaction,
  isMissionDeleteInProgressInTransaction,
  type MissionDeleteRetentionIntent,
} from "./retention-facts"
import type { MissionExecutionCloseProvenance } from "./execution-closure-schema"

const leaseMilliseconds = 120_000
const renewalMilliseconds = 40_000

let afterDeleteIntentCommittedForTest: ((intent: MissionDeleteRetentionIntent) => void | Promise<void>) | undefined
let afterDeleteCompletionObservedPendingForTest:
  | ((intent: MissionDeleteRetentionIntent) => void | Promise<void>)
  | undefined

const MissionDeleteRetentionRequestedError = NamedError.create(
  "MissionDeleteRetentionRequestedError",
  z
    .object({
      message: z.string(),
      missionID: MissionID,
      sessionID: Identifier.schema("session"),
      deleteRequestEventID: Identifier.schema("protocol_event"),
    })
    .strict(),
)

const MissionDeleteRetentionOwnedError = NamedError.create(
  "MissionDeleteRetentionOwnedError",
  z
    .object({
      message: z.string(),
      missionID: MissionID,
      sessionID: Identifier.schema("session"),
      deleteRequestEventID: Identifier.schema("protocol_event"),
      leaseExpiresAt: z.number().int().nonnegative(),
    })
    .strict(),
)

function assertMissionIdentity(
  closure: MissionExecutionClosure | undefined,
  input: { missionID: string; sessionID: string },
): asserts closure is MissionExecutionClosure {
  if (!closure) throw new Error(`Mission ${input.missionID} has no execution closure fact`)
  if (closure.missionID !== input.missionID || closure.sessionID !== input.sessionID) {
    throw new Error(`Mission execution closure for Session ${input.sessionID} has conflicting Mission identity`)
  }
}

function deleteRequestedError(intent: MissionDeleteRetentionIntent) {
  return new MissionDeleteRetentionRequestedError({
    message: `Mission ${intent.missionID} has accepted delete request ${intent.requestID}.`,
    missionID: intent.missionID,
    sessionID: intent.sessionID,
    deleteRequestEventID: intent.eventID,
  })
}

export type MissionRetentionCommitResult<T> = { status: "committed"; value: T } | { status: "occurrence_changed" }

/**
 * Archive and restore share the Session projection writer. The exact closed
 * occurrence and absence of a delete intent are proved under the same write
 * lock as the projection update, so a wake or delete request linearizes first.
 */
export async function commitMissionArchiveRetention(input: {
  missionID: string
  sessionID: string
  expectedClosureEventID?: string
  archived: boolean
  requestID?: string
}): Promise<MissionRetentionCommitResult<Session.Info>> {
  const pauseGoal = input.archived ? await sessionExecution.get().archiveGoal() : undefined
  return Database.immediateTransaction((db) => {
    const intent = currentMissionDeleteRetentionIntentInTransaction(db, input.sessionID)
    if (intent) throw deleteRequestedError(intent)
    if (sessionDeletedInTransaction(db, input.sessionID)) {
      throw new MissionSessionAuthorityError({
        message: `Mission ${input.missionID} Session ${input.sessionID} is already deleted.`,
        operation: "session.archive",
        canonicalOperation: "mission.setArchived",
        missionID: input.missionID,
        sessionID: input.sessionID,
      })
    }
    if (!input.archived) {
      const currentRow = db
        .select()
        .from(SessionTable)
        .where(
          and(
            eq(SessionTable.id, input.sessionID),
            eq(SessionTable.kind, "mission"),
            sql`json_extract(${SessionTable.metadata}, '$.mission.id') = ${input.missionID}`,
          ),
        )
        .get()
      if (!currentRow) {
        throw new MissionSessionAuthorityError({
          message: `Mission ${input.missionID} Session disappeared during retention update.`,
          operation: "session.archive",
          canonicalOperation: "mission.setArchived",
          missionID: input.missionID,
          sessionID: input.sessionID,
        })
      }
      if (currentRow.time_archived === null) {
        return { status: "committed" as const, value: Session.fromRow(currentRow) }
      }
      if (input.requestID) {
        const priorRestoreRows = db
          .select()
          .from(ProtocolEventTable)
          .where(
            and(
              eq(ProtocolEventTable.aggregate_type, "session"),
              eq(ProtocolEventTable.aggregate_id, input.sessionID),
              eq(ProtocolEventTable.source, "mission.restore"),
              eq(ProtocolEventTable.type, "mission.restore.applied"),
            ),
          )
          .all()
        for (const priorRow of priorRestoreRows) {
          const priorEvent = ProtocolStore.projectEvent(priorRow)
          const priorPayload = priorEvent.payload as { missionID?: unknown; requestID?: unknown } | undefined
          if (priorPayload?.missionID === input.missionID && priorPayload?.requestID === input.requestID) {
            throw new ArchiveTargetChangedError({
              message: `Mission ${input.missionID} was archived again after restore request ${input.requestID}.`,
              expectedArchivedAt: 0,
              actualArchivedAt: currentRow.time_archived,
            })
          }
        }
      }
    }
    const closure = currentMissionExecutionClosureInTransaction(db, input.sessionID)
    if (!closure || closure.state !== "closed") {
      throw new MissionSessionAuthorityError({
        message: `Mission ${input.missionID} must be closed before its archive projection can be updated.`,
        operation: "session.archive",
        canonicalOperation: "mission.setArchived",
        missionID: input.missionID,
        sessionID: input.sessionID,
      })
    }
    assertMissionIdentity(closure, input)
    if (!input.expectedClosureEventID || closure.eventID !== input.expectedClosureEventID) {
      return { status: "occurrence_changed" as const }
    }
    if (input.archived) {
      const currentRow = db
        .select()
        .from(SessionTable)
        .where(
          and(
            eq(SessionTable.id, input.sessionID),
            eq(SessionTable.kind, "mission"),
            sql`json_extract(${SessionTable.metadata}, '$.mission.id') = ${input.missionID}`,
          ),
        )
        .get()
      if (!currentRow) {
        throw new MissionSessionAuthorityError({
          message: `Mission ${input.missionID} Session disappeared during retention update.`,
          operation: "session.archive",
          canonicalOperation: "mission.setArchived",
          missionID: input.missionID,
          sessionID: input.sessionID,
        })
      }
      if (currentRow.time_archived !== null) {
        return { status: "committed" as const, value: Session.fromRow(currentRow) }
      }
      if (input.requestID) {
        if (closure.source === "mission.archive" && closure.requestID === input.requestID) {
          throw new ArchiveTargetChangedError({
            message: `Mission ${input.missionID} was restored after archive request ${input.requestID}.`,
            expectedArchivedAt: 0,
            actualArchivedAt: null,
          })
        }
        const priorArchiveRows = db
          .select()
          .from(ProtocolEventTable)
          .where(
            and(
              eq(ProtocolEventTable.aggregate_type, "session"),
              eq(ProtocolEventTable.aggregate_id, input.sessionID),
              eq(ProtocolEventTable.source, "mission.archive"),
              eq(ProtocolEventTable.type, "mission.archive.applied"),
            ),
          )
          .all()
        for (const priorRow of priorArchiveRows) {
          const priorEvent = ProtocolStore.projectEvent(priorRow)
          const priorPayload = priorEvent.payload as { missionID?: unknown; requestID?: unknown } | undefined
          if (priorPayload?.missionID === input.missionID && priorPayload?.requestID === input.requestID) {
            throw new ArchiveTargetChangedError({
              message: `Mission ${input.missionID} was restored after archive request ${input.requestID}.`,
              expectedArchivedAt: 0,
              actualArchivedAt: null,
            })
          }
        }
      }
    }
    pauseGoal?.({ sessionID: input.sessionID })
    const now = Date.now()
    const row = db
      .update(SessionTable)
      .set({ time_archived: input.archived ? now : null, time_updated: now })
      .where(
        and(
          eq(SessionTable.id, input.sessionID),
          eq(SessionTable.kind, "mission"),
          sql`json_extract(${SessionTable.metadata}, '$.mission.id') = ${input.missionID}`,
        ),
      )
      .returning()
      .get()
    if (!row) throw new Error(`Mission ${input.missionID} Session disappeared during retention update`)
    if (input.archived && input.requestID) {
      ProtocolStore.appendEventInTransaction({
        kind: "event",
        type: "mission.archive.applied",
        aggregate: "session",
        aggregate_id: input.sessionID,
        session_id: input.sessionID,
        source: "mission.archive",
        correlation_id: closure.operationID,
        causation_id: closure.eventID,
        payload: {
          missionID: input.missionID,
          requestID: input.requestID,
          closureEventID: closure.eventID,
        },
      })
    } else if (!input.archived && input.requestID) {
      ProtocolStore.appendEventInTransaction({
        kind: "event",
        type: "mission.restore.applied",
        aggregate: "session",
        aggregate_id: input.sessionID,
        session_id: input.sessionID,
        source: "mission.restore",
        correlation_id: closure.operationID,
        causation_id: closure.eventID,
        payload: {
          missionID: input.missionID,
          requestID: input.requestID,
          closureEventID: closure.eventID,
        },
      })
    }
    const info = Session.fromRow(row)
    Bus.publishOwnedInTransaction(Session.Event.Updated, { info, archiveUpdated: true })
    return { status: "committed" as const, value: info }
  })
}

/** Append or replay the one immutable delete admission against an exact closed occurrence. */
export async function requestMissionDeleteRetention(input: {
  expectedArchivedAt?: number
  missionID: string
  sessionID: string
  expectedClosureEventID: string
  requestID: string
  provenance: z.input<typeof MissionExecutionCloseProvenance>
}): Promise<MissionRetentionCommitResult<MissionDeleteRetentionIntent>> {
  const result = Database.immediateTransaction((db) => {
    const existing = currentMissionDeleteRetentionIntentInTransaction(db, input.sessionID)
    if (existing) {
      if (existing.missionID !== input.missionID) {
        throw new Error(
          `Mission delete retention ${existing.eventID} belongs to Mission ${existing.missionID}, not ${input.missionID}`,
        )
      }
      return { status: "committed" as const, value: existing }
    }
    assertSessionArchiveTarget(db, input.sessionID, input.expectedArchivedAt)
    const closure = currentMissionExecutionClosureInTransaction(db, input.sessionID)
    assertMissionIdentity(closure, input)
    if (closure.state !== "closed" || closure.eventID !== input.expectedClosureEventID) {
      return { status: "occurrence_changed" as const }
    }
    const value = ensureMissionDeleteRetentionIntentInTransaction(db, input)
    return { status: "committed" as const, value }
  })
  if (result.status === "committed") {
    await afterDeleteIntentCommittedForTest?.(result.value)
  }
  return result
}

export function findMissionDeleteRetention(input: {
  missionID: string
  projectID: string
  directory: string
}): MissionDeleteRetentionIntent | undefined {
  return Database.use((db) => {
    const row = db
      .select({ sessionID: SessionTable.id })
      .from(SessionTable)
      .where(
        and(
          eq(SessionTable.project_id, input.projectID),
          eq(SessionTable.directory, input.directory),
          eq(SessionTable.kind, "mission"),
          sql`json_extract(${SessionTable.metadata}, '$.mission.id') = ${input.missionID}`,
        ),
      )
      .get()
    if (!row) return undefined
    const intent = currentMissionDeleteRetentionIntentInTransaction(db, row.sessionID)
    if (intent && intent.missionID !== input.missionID) {
      throw new Error(
        `Mission delete retention ${intent.eventID} belongs to Mission ${intent.missionID}, not ${input.missionID}`,
      )
    }
    return intent
  })
}

function cancellationOrigin(intent: MissionDeleteRetentionIntent): TaskCancellationOrigin {
  return {
    actor: "user",
    source: "mission.delete",
    surface: intent.provenance.surface,
    requestID: intent.requestID,
    reason: intent.provenance.reason,
    sessionID: intent.sessionID,
    missionID: intent.missionID,
  }
}

export type MissionDeleteRetentionResumeResult =
  | { status: "completed"; intent: MissionDeleteRetentionIntent; cleanup: SessionDeleteResult }
  | { status: "residue"; intent: MissionDeleteRetentionIntent; cleanup: SessionDeleteResult }
  | { status: "owned"; intent: MissionDeleteRetentionIntent; leaseExpiresAt: number }

/**
 * Direct HTTP, startup and heartbeat all enter this physical owner. The
 * immutable intent remains the recovery input until EngineService appends the
 * logical boundary and cleanup has produced a durable completion receipt.
 */
export async function resumeMissionDeleteRetention(input: {
  sessionID: string
  projectID: string
  signal?: AbortSignal
}): Promise<MissionDeleteRetentionResumeResult> {
  const intent = currentMissionDeleteRetentionIntent(input.sessionID)
  if (!intent) throw new Error(`Mission Session ${input.sessionID} has no delete retention intent`)
  const completedCleanup = () => {
    const event = Database.use(db => db.get<{ payload: string }>(sql`
      SELECT payload FROM protocol_event WHERE aggregate_type='stream' AND aggregate_id=${intent.operationID}
      AND type='mission.retention.cleanup_completed' AND causation_id=${intent.eventID}`))
    if (event) return SessionDeleteResult.parse(JSON.parse(event.payload).cleanup)
  }
  const previous = completedCleanup()
  if (previous) return { status: "completed", intent, cleanup: previous }
  await afterDeleteCompletionObservedPendingForTest?.(intent)
  const ownerOccurrenceID = createProcessBoundLeaseOwnerOccurrenceID()
  const targetID = `mission:${input.sessionID}`
  const acquired = acquireControlLease({
    target: "lifecycle",
    targetID,
    ownerOccurrenceID,
    now: Date.now(),
    leaseMilliseconds,
    shouldSupersedeActive: isProcessBoundLeaseOwnerDead,
  })
  if (!acquired.acquired) {
    return { status: "owned", intent, leaseExpiresAt: acquired.lease.expires_at }
  }
  const owner = new AbortController()
  const deadline = abortAfterAny(120_000, owner.signal, ...(input.signal ? [input.signal] : []))
  let renewalFailure: unknown
  const renewal = setInterval(() => {
    if (renewalFailure || deadline.signal.aborted) {
      clearInterval(renewal)
      return
    }
    try {
      renewControlLease({
        target: "lifecycle",
        targetID,
        leaseID: acquired.lease.id,
        ownerOccurrenceID,
        leaseMilliseconds,
      })
    } catch (error) {
      renewalFailure = error
      clearInterval(renewal)
      owner.abort(error)
    }
  }, renewalMilliseconds)
  renewal.unref()
  let completed = false
  try {
    deadline.signal.throwIfAborted()
    const preEffect = Database.immediateTransaction((db) => {
      assertControlLeaseInTransaction(db, {
        target: "lifecycle",
        targetID,
        leaseID: acquired.lease.id,
        ownerOccurrenceID,
        now: Date.now(),
      })
      const current = currentMissionDeleteRetentionIntentInTransaction(db, input.sessionID)
      if (!current || current.eventID !== intent.eventID) {
        throw new Error(`Mission delete retention ${intent.eventID} changed before cleanup`)
      }
      const prior = completedCleanup()
      if (!prior) return
      releaseControlLeaseInTransaction(db, {
        target: "lifecycle",
        targetID,
        leaseID: acquired.lease.id,
        ownerOccurrenceID,
        now: Date.now(),
      })
      return prior
    })
    if (preEffect) {
      completed = true
      return { status: "completed", intent, cleanup: preEffect }
    }
    const cleanup = await missionExecution.get().deleteSession(intent.sessionID, {
      deleteTasks: true,
      projectID: input.projectID,
      signal: deadline.signal,
      assertDeletionOwner: db => assertControlLeaseInTransaction(db, {
        target: "lifecycle",
        targetID,
        leaseID: acquired.lease.id,
        ownerOccurrenceID,
        now: Date.now(),
      }),
      cancellationOrigin: cancellationOrigin(intent),
    })
    if (renewalFailure) throw renewalFailure
    deadline.signal.throwIfAborted()
    Database.immediateTransaction((db) => {
      const exact = currentMissionDeleteRetentionIntentInTransaction(db, input.sessionID)
      if (!exact || exact.eventID !== intent.eventID || !sessionDeletedInTransaction(db, input.sessionID)) {
        throw new Error(`Mission delete retention ${intent.eventID} cleanup did not commit session.deleted`)
      }
      const lease = { target: "lifecycle" as const, targetID, leaseID: acquired.lease.id, ownerOccurrenceID, now: Date.now() }
      assertControlLeaseInTransaction(db, lease)
      if (!cleanup.residue.length) ProtocolStore.appendEventInTransaction({
        kind: "event", type: "mission.retention.cleanup_completed", aggregate: "stream", aggregate_id: intent.operationID,
        session_id: input.sessionID,
        source: "mission.delete", correlation_id: intent.operationID, causation_id: intent.eventID, payload: { cleanup },
      })
      releaseControlLeaseInTransaction(db, lease)
    })
    completed = true
    return { status: cleanup.residue.length ? "residue" : "completed", intent, cleanup }
  } finally {
    clearInterval(renewal)
    deadline.clearTimeout()
    if (!completed) {
      releaseControlLeaseOnErrorPath({
        target: "lifecycle",
        targetID,
        leaseID: acquired.lease.id,
        ownerOccurrenceID,
        now: Date.now(),
      })
    }
  }
}

export function requireCompletedMissionDeleteRetention(
  result: MissionDeleteRetentionResumeResult,
): MissionDeleteRetentionIntent {
  if (result.status === "completed") return result.intent
  if (result.status === "residue") {
    throw new AggregateError(result.cleanup.residue, `Mission ${result.intent.missionID} deletion cleanup remains pending`)
  }
  throw new MissionDeleteRetentionOwnedError({
    message: `Mission ${result.intent.missionID} delete request is owned until ${result.leaseExpiresAt}.`,
    missionID: result.intent.missionID,
    sessionID: result.intent.sessionID,
    deleteRequestEventID: result.intent.eventID,
    leaseExpiresAt: result.leaseExpiresAt,
  })
}

export function renameMissionTitle(input: {
  missionID: string
  sessionID: string
  projectID: string
  title: string
}): Session.Info {
  return Database.immediateTransaction((db) => {
    const live = Session.readLiveInTransaction(db, { sessionID: input.sessionID, projectID: input.projectID })
    if (live.time.archived !== undefined) {
      throw new ArchivedSessionMutationError({
        sessionID: live.id,
        archivedAt: live.time.archived,
        message: `Mission ${input.missionID} is archived and cannot be renamed; restore it first.`,
      })
    }
    if (isMissionDeleteInProgressInTransaction(db, live.id)) {
      const closure = currentMissionExecutionClosureInTransaction(db, live.id)
      throw new MissionExecutionClosingError({
        missionID: input.missionID,
        sessionID: live.id,
        operationID: closure?.operationID ?? live.id,
        closureEventID: closure?.eventID ?? live.id,
        message: `Mission ${input.missionID} deletion is in progress and cannot be renamed.`,
      })
    }
    return Session.setTitleInTransaction({ sessionID: live.id, title: input.title })
  })
}

export const MissionRetentionTestHooks = {
  installAfterDeleteIntentCommitted(hook: (intent: MissionDeleteRetentionIntent) => void | Promise<void>): Disposable {
    if (afterDeleteIntentCommittedForTest) throw new Error("Mission delete-intent hook is already installed")
    afterDeleteIntentCommittedForTest = hook
    return {
      [Symbol.dispose]() {
        if (afterDeleteIntentCommittedForTest === hook) afterDeleteIntentCommittedForTest = undefined
      },
    }
  },
  installAfterDeleteCompletionObservedPending(
    hook: (intent: MissionDeleteRetentionIntent) => void | Promise<void>,
  ): Disposable {
    if (afterDeleteCompletionObservedPendingForTest) {
      throw new Error("Mission delete pending-completion hook is already installed")
    }
    afterDeleteCompletionObservedPendingForTest = hook
    return {
      [Symbol.dispose]() {
        if (afterDeleteCompletionObservedPendingForTest === hook) {
          afterDeleteCompletionObservedPendingForTest = undefined
        }
      },
    }
  },
}
