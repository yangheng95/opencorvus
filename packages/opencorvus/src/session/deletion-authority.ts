import { assertSubagentWorktreePath } from "./subagent-worktree-cleanup"
import path from "node:path"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"
import { Identifier } from "@/id/id"
import { Global } from "@/global"
import {
  acquireControlLeaseInTransaction,
  assertControlLeaseInTransaction,
  currentControlLeasesInTransaction,
  releaseControlLeaseInTransaction,
  type ControlLease,
} from "@/engine/control-lease"
import { joinProcessLiveness, type ProcessLivenessReference } from "@/engine/process-liveness"
import {
  currentRuntimeOccurrenceID,
  currentRuntimeProcessOccurrence,
  observeRuntimeProcessOccurrence,
  type RuntimeProcessOccurrenceInfo,
  type RuntimeProcessOccurrenceObserver,
} from "@/runtime/process-occurrence"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { SessionPromptOwnerTable } from "@/session/session.sql"
import { sessionDeletionEventIDInTransaction } from "@/session/retention-read"
import { Database, inArray } from "@/storage/db"

export const SessionDeletionCleanupTarget = z.object({
  sessionID: Identifier.schema("session"),
  directory: z.string().min(1),
  source: z.string().min(1),
  quarantine: z.string().min(1),
  sourcePresent: z.boolean(),
  worktree: z.object({ base: z.string().min(1), directory: z.string().min(1) }).optional(),
})

export const SessionDeletionCleanupManifest = z.object({
  format: z.literal("opencorvus.session-deletion-cleanup.v1"),
  operationID: Identifier.schema("call"),
  databaseInstanceID: z.string().uuid(),
  projectID: z.string().min(1),
  rootSessionID: Identifier.schema("session"),
  rootIdentity: z
    .object({
      kind: z.string().min(1),
      conversationExperience: z.enum(["chat", "work"]).nullable(),
    })
    .strict(),
  sessionIDs: z.array(Identifier.schema("session")).min(1),
  targets: z.array(SessionDeletionCleanupTarget).min(1),
  timeCreated: z.number().int().nonnegative(),
})

export type SessionDeletionCleanupManifest = z.infer<typeof SessionDeletionCleanupManifest>
export type SessionDeletionCleanupPlan = {
  manifest: SessionDeletionCleanupManifest
  manifestPath: string
}
export type SessionDeletionCleanupResidue = { path: string; message: string }

export const QUERY_PAGE_SIZE = 64
const PERMANENT_FENCE_EXPIRY = Number.MAX_SAFE_INTEGER

export type SessionDeletionCleanupAuthority = {
  operationID: string
  ownerOccurrenceID: string
  runtimeOccurrenceID: string
  leases: ReadonlyArray<{ sessionID: string; leaseID: string }>
  liveness: ProcessLivenessReference
}

type SessionDeletionCleanupClaim =
  | { acquired: true; authority: SessionDeletionCleanupAuthority }
  | { acquired: false; ownerOccurrenceID: string }

export class SessionDeletionFenceError extends Error {
  override readonly name = "SessionDeletionFenceError"
  toObject() {
    return { name: this.name, data: { message: this.message } }
  }
}

export type SessionDeletionRuntimeNotSettledReason = "active" | "live_peer_standby"

export class SessionDeletionRuntimeNotSettledError extends Error {
  override readonly name = "SessionDeletionRuntimeNotSettledError"
  readonly reason: SessionDeletionRuntimeNotSettledReason
  readonly ownerPid?: number

  constructor(
    message: string,
    options?: {
      reason?: SessionDeletionRuntimeNotSettledReason
      ownerPid?: number
    },
  ) {
    super(message)
    this.reason = options?.reason ?? "active"
    this.ownerPid = options?.ownerPid
  }

  toObject() {
    return {
      name: this.name,
      data: {
        message: this.message,
        ...(this.reason !== "active" ? { reason: this.reason } : {}),
        ...(this.ownerPid !== undefined ? { ownerPid: this.ownerPid } : {}),
      },
    }
  }
}

export const ProjectConversationCreationUnavailableError = NamedError.create(
  "ProjectConversationCreationUnavailableError",
  z.object({ message: z.string(), sessionID: z.string() }),
)

export function assertSessionDeletionAdmissionInTransaction(
  db: Database.TxOrDb,
  sessionID: string,
  now = Date.now(),
): void {
  const fence = activeSessionDeletionFenceInTransaction(db, sessionID, now)
  if (fence) {
    throw new SessionDeletionFenceError(
      `Session ${sessionID} admission is fenced by deletion owner ${fence.ownerOccurrenceID}`,
    )
  }
  const tombstone = sessionDeletionEventIDInTransaction(db, sessionID)
  if (tombstone) {
    throw new SessionDeletionFenceError(`Session ${sessionID} admission is fenced by terminal deletion ${tombstone}`)
  }
}

const SessionDeletionFenceOwner = z.object({
  operationID: Identifier.schema("call"),
  pid: z.number().int().positive(),
  processInstanceID: z.string().min(1),
  occurrenceID: z.string().min(1),
})

function encodeFenceOwner(owner: RuntimeProcessOccurrenceInfo & { operationID: string }): string {
  return JSON.stringify(SessionDeletionFenceOwner.parse(owner))
}

function decodeFenceOwner(owner: string): z.infer<typeof SessionDeletionFenceOwner> {
  return SessionDeletionFenceOwner.parse(JSON.parse(owner))
}

export function activeRoot(): string {
  return path.join(Global.Path.data, "maintenance", "session-deletion-cleanup", "active")
}

export function completedRoot(databaseInstanceID = Database.Identity()): string {
  return path.join(Global.Path.data, "maintenance", "session-deletion-cleanup", "completed", databaseInstanceID)
}

function samePath(left: string, right: string): boolean {
  const normalize = (value: string) => {
    const resolved = path.resolve(value)
    return process.platform === "win32" ? resolved.toLowerCase() : resolved
  }
  return normalize(left) === normalize(right)
}

export function operationID(rootSessionID: string): string {
  return Identifier.deterministic("call", `session-deletion\0${Database.Identity()}\0${rootSessionID}`)
}

export function validateManifest(manifest: SessionDeletionCleanupManifest, manifestPath: string): void {
  const expectedOperationID = operationID(manifest.rootSessionID)
  if (manifest.operationID !== expectedOperationID) {
    throw new Error(`Session deletion cleanup operation identity drifted for ${manifest.rootSessionID}`)
  }
  const expectedPath = path.join(activeRoot(), `${manifest.operationID}.json`)
  const completedPath = path.join(completedRoot(manifest.databaseInstanceID), `${manifest.operationID}.json`)
  if (!samePath(manifestPath, expectedPath) && !samePath(manifestPath, completedPath)) {
    throw new Error(`Session deletion cleanup manifest path does not match ${manifest.operationID}`)
  }
  const uniqueSessionIDs = new Set(manifest.sessionIDs)
  if (uniqueSessionIDs.size !== manifest.sessionIDs.length || !uniqueSessionIDs.has(manifest.rootSessionID)) {
    throw new Error(`Session deletion cleanup ${manifest.operationID} has invalid Session membership`)
  }
  if (manifest.targets.length !== manifest.sessionIDs.length) {
    throw new Error(`Session deletion cleanup ${manifest.operationID} target membership is incomplete`)
  }
  const targetSessionIDs = new Set<string>()
  for (const [index, target] of manifest.targets.entries()) {
    if (!uniqueSessionIDs.has(target.sessionID) || targetSessionIDs.has(target.sessionID)) {
      throw new Error(`Session deletion cleanup ${manifest.operationID} has conflicting target ${target.sessionID}`)
    }
    targetSessionIDs.add(target.sessionID)
    const directory = path.resolve(target.directory)
    const source = path.resolve(target.source)
    if (!path.isAbsolute(target.directory) || !samePath(directory, target.directory)) {
      throw new Error(`Session deletion cleanup directory is not canonical: ${target.directory}`)
    }
    if (target.worktree) {
      assertSubagentWorktreePath(target.worktree.directory)
      if (!path.isAbsolute(target.worktree.base) ||
          (!samePath(target.worktree.directory, directory) && !samePath(target.worktree.base, directory))) {
        throw new Error(`Session deletion worktree identity mismatch: ${target.sessionID}`)
      }
    }
    const expectedSource = ProjectRuntimePaths.rootSessionRuntimeRoot(directory, target.sessionID)
    if (!path.isAbsolute(target.source) || !samePath(source, expectedSource)) {
      throw new Error(`Session deletion cleanup source is not the exact conversation root: ${target.source}`)
    }
    const expectedQuarantine = `${source}.deleting-${manifest.operationID}-${index}`
    if (!samePath(target.quarantine, expectedQuarantine)) {
      throw new Error(`Session deletion cleanup quarantine does not match ${target.source}`)
    }
  }
}

export function parseManifest(serialized: string, manifestPath: string): SessionDeletionCleanupManifest {
  const manifest = SessionDeletionCleanupManifest.parse(JSON.parse(serialized))
  validateManifest(manifest, manifestPath)
  return manifest
}

export function rowsForSessionIDs<Row>(
  sessionIDs: readonly string[],
  read: (sessionIDs: readonly string[]) => readonly Row[],
): Row[] {
  const rows: Row[] = []
  for (let offset = 0; offset < sessionIDs.length; offset += QUERY_PAGE_SIZE) {
    rows.push(...read(sessionIDs.slice(offset, offset + QUERY_PAGE_SIZE)))
  }
  return rows
}

export function activeSessionDeletionFenceInTransaction(
  db: Database.TxOrDb,
  sessionID: string,
  now = Date.now(),
): { ownerOccurrenceID: string; leaseID: string } | undefined {
  const current = currentControlLeasesInTransaction(db, "session_deletion", [sessionID]).get(sessionID)
  if (!current || current.expires_at <= now) return
  return {
    ownerOccurrenceID: decodeFenceOwner(current.owner_occurrence_id).occurrenceID,
    leaseID: current.id,
  }
}

function activeDeletionLeasesInTransaction(db: Database.TxOrDb, sessionIDs: readonly string[], now: number) {
  const current = new Map<string, ControlLease>()
  for (let offset = 0; offset < sessionIDs.length; offset += QUERY_PAGE_SIZE) {
    for (const [sessionID, lease] of currentControlLeasesInTransaction(
      db,
      "session_deletion",
      sessionIDs.slice(offset, offset + QUERY_PAGE_SIZE),
    )) {
      if (lease.expires_at > now) current.set(sessionID, lease)
    }
  }
  return current
}

export function claimSessionDeletionCleanup(
  plan: SessionDeletionCleanupPlan,
  now = Date.now(),
  observeProcessOccurrence: RuntimeProcessOccurrenceObserver = observeRuntimeProcessOccurrence,
): SessionDeletionCleanupClaim {
  validateManifest(plan.manifest, plan.manifestPath)
  const liveness = joinProcessLiveness(currentRuntimeOccurrenceID(), now)
  const process = currentRuntimeProcessOccurrence()
  const fenceOwner = {
    operationID: plan.manifest.operationID,
    pid: process.pid,
    processInstanceID: process.processInstanceID,
    occurrenceID: liveness.occurrenceID,
  }
  const ownerOccurrenceID = encodeFenceOwner(fenceOwner)
  try {
    const claimed = Database.immediateTransaction((db) => {
      const current = activeDeletionLeasesInTransaction(db, plan.manifest.sessionIDs, now)
      for (const lease of current.values()) {
        const priorOwner = decodeFenceOwner(lease.owner_occurrence_id)
        if (priorOwner.operationID !== plan.manifest.operationID) {
          throw new Error(
            `Session deletion cleanup ${plan.manifest.operationID} conflicts with active occurrence ${priorOwner.operationID}`,
          )
        }
        if (observeProcessOccurrence(priorOwner) !== "dead_or_reused") {
          return { acquired: false as const, ownerOccurrenceID: priorOwner.occurrenceID }
        }
      }
      const leases = plan.manifest.sessionIDs.map((sessionID) => {
        const prior = current.get(sessionID)
        const acquired = acquireControlLeaseInTransaction(db, {
          target: "session_deletion",
          targetID: sessionID,
          ownerOccurrenceID,
          now,
          leaseMilliseconds: PERMANENT_FENCE_EXPIRY - now,
          supersedeLeaseID: prior?.id,
        })
        if (!acquired.acquired) {
          throw new Error(`Session deletion cleanup ${plan.manifest.operationID} lost fence ${sessionID}`)
        }
        return { sessionID, leaseID: acquired.lease.id }
      })
      return { acquired: true as const, leases }
    })
    if (!claimed.acquired) {
      liveness.release()
      return claimed
    }
    return {
      acquired: true,
      authority: {
        operationID: plan.manifest.operationID,
        ownerOccurrenceID,
        runtimeOccurrenceID: liveness.occurrenceID,
        leases: claimed.leases,
        liveness,
      },
    }
  } catch (error) {
    liveness.release()
    throw error
  }
}

export function assertSessionDeletionPromptOwnersSettledInTransaction(
  db: Database.TxOrDb,
  sessionIDs: readonly string[],
  isIdleStandby?: (owner: typeof SessionPromptOwnerTable.$inferSelect) => boolean,
): void {
  const promptOwners = rowsForSessionIDs(sessionIDs, (page) =>
    db
      .select()
      .from(SessionPromptOwnerTable)
      .where(inArray(SessionPromptOwnerTable.session_id, page))
      .all(),
  )
  const blocking = promptOwners[0]
  if (blocking) {
    if (isIdleStandby?.(blocking)) {
      throw new SessionDeletionRuntimeNotSettledError(
        `Session deletion cannot settle while Session ${blocking.session_id} is held in idle standby by live OpenCorvus process (PID ${blocking.owner_pid})`,
        { reason: "live_peer_standby", ownerPid: blocking.owner_pid },
      )
    }
    throw new SessionDeletionRuntimeNotSettledError(
      `Session deletion cannot settle while Prompt owner ${blocking.session_id} is active`,
      { reason: "active", ownerPid: blocking.owner_pid },
    )
  }
}

export function assertSessionDeletionAuthorityInTransaction(
  db: Database.TxOrDb,
  authority: SessionDeletionCleanupAuthority,
  now = Date.now(),
): void {
  for (const lease of authority.leases) {
    assertControlLeaseInTransaction(db, {
      target: "session_deletion",
      targetID: lease.sessionID,
      leaseID: lease.leaseID,
      ownerOccurrenceID: authority.ownerOccurrenceID,
      now,
    })
  }
}

export function releaseSessionDeletionAuthorityInTransaction(
  db: Database.TxOrDb,
  authority: SessionDeletionCleanupAuthority,
  now = Date.now(),
): void {
  for (const lease of authority.leases) {
    if (
      !releaseControlLeaseInTransaction(db, {
        target: "session_deletion",
        targetID: lease.sessionID,
        leaseID: lease.leaseID,
        ownerOccurrenceID: authority.ownerOccurrenceID,
        now,
      })
    ) {
      throw new Error(`Session deletion cleanup ${authority.operationID} lost release fence ${lease.sessionID}`)
    }
  }
}

export function closeSessionDeletionAuthority(authority: SessionDeletionCleanupAuthority): void {
  authority.liveness.release()
}
