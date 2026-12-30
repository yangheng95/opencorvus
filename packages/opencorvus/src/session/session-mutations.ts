import { sessionExecution } from "@/application/execution"
import { Bus } from "@/bus"
import { deleteSessionPeerChangesInTransaction } from "@/bus/peer-change"
import z from "zod"
import { Identifier } from "../id/id"
import { Database, NotFoundError, eq, and, inArray, sql } from "../storage/db"
import { SessionTable } from "./session.sql"
import { SessionObservationMicroCompactor } from "./observation-micro-compaction"
import { MessageStore } from "./message-store"
import { SystemPrompt } from "./system"
import { FileTime } from "@/file/time"
import { dispatchLifecycleHook } from "@/hooks/runtime"
import { Instance, runInActiveInstanceActivityIfPresent } from "../project/instance"
import { Log } from "../util/log"
import { fn } from "@opencorvus-ai/util/fn"
import { CapabilityRules } from "@/capability/rules"
import { SessionStatus as SessionStatusLifecycle } from "./status"
import { SessionPromptState } from "./prompt/state"
import { ArtifactSpace } from "@/artifact-space"
import { EngineTaskTable } from "@/engine/engine.sql"
import { assertSessionDeletionAdmissionInTransaction } from "./deletion-cleanup"
import { TREE_QUERY_PAGE_SIZE } from "./tree-sql"
import { readLiveInTransaction, Event } from "./session-config"
import { fromRow, Info, treeInProjectInTransaction } from "./session-tree"

export function setTitleInTransaction(input: { sessionID: string; title: string; expectedTitle?: string }) {
  Database.requireActiveTransaction("Session.setTitleInTransaction")
  return Database.use((db) => {
    assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
    const current = db.select().from(SessionTable).where(eq(SessionTable.id, input.sessionID)).get()
    if (!current) throw new NotFoundError({ message: `Session not found: ${input.sessionID}` })
    if (input.expectedTitle !== undefined && current.title !== input.expectedTitle) return fromRow(current)
    if (current.title === input.title) return fromRow(current)
    const row = db
      .update(SessionTable)
      .set({ title: input.title, time_updated: Date.now() })
      .where(eq(SessionTable.id, input.sessionID))
      .returning()
      .get()!
    if (current.title !== row.title) ArtifactSpace.refreshSpaceOwner(db, row.id, "session", row.title)
    const info = fromRow(row)
    Bus.publishOwnedInTransaction(Event.Updated, {
      info,
      ...(current.title !== row.title ? { titleChanged: true } : {}),
    })
    return info
  })
}

export const setTitle = fn(
  z.object({
    sessionID: Identifier.schema("session"),
    title: z.string(),
    expectedTitle: z.string().optional(),
  }),
  async (input) => {
    return Database.immediateTransaction(() => setTitleInTransaction(input))
  },
)

export const setArchived = fn(
  z.object({
    sessionID: Identifier.schema("session"),
    time: z.number().int().nonnegative().nullable(),
    title: z.string().optional(),
  }),
  async (input) => {
    const pauseGoal = input.time !== null
      ? await sessionExecution.get().archiveGoal()
      : undefined
    return Database.immediateTransaction((db) => {
      assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
      const existing = db
        .select()
        .from(SessionTable)
        .where(eq(SessionTable.id, input.sessionID))
        .get()
      if (!existing) throw new NotFoundError({ message: `Session not found: ${input.sessionID}` })
      const wasArchived = existing.time_archived !== null
      const nextArchived = input.time !== null
      const archiveChanged = wasArchived !== nextArchived
      const titleChanged = input.title !== undefined && input.title !== existing.title
      if (nextArchived) pauseGoal?.({ sessionID: input.sessionID })
      // Duplicate archive calls preserve the original archive timestamp so
      // in-flight delete confirmations targeting that occurrence stay valid.
      if (!archiveChanged && !titleChanged) {
        return fromRow(existing)
      }
      const now = Date.now()
      const effectiveTimeArchived =
        wasArchived && nextArchived
          ? existing.time_archived
          : nextArchived
            ? Math.max(now, existing.time_updated + 1)
            : null
      const row = db
        .update(SessionTable)
        .set({
          ...(input.title !== undefined ? { title: input.title } : {}),
          time_archived: effectiveTimeArchived,
          time_updated: Math.max(now, existing.time_updated + 1, effectiveTimeArchived ?? 0),
        })
        .where(eq(SessionTable.id, input.sessionID))
        .returning()
        .get()
      if (!row) throw new NotFoundError({ message: `Session not found: ${input.sessionID}` })
      if (titleChanged) ArtifactSpace.refreshSpaceOwner(db, row.id, "session", row.title)
      if (archiveChanged) {
        ArtifactSpace.notifySessionArchiveChangedInTransaction(db, {
          sessionID: row.id,
          projectID: row.project_id,
          directory: row.directory,
        })
      }
      const info = fromRow(row)
      Bus.publishOwnedInTransaction(Event.Updated, {
        info,
        ...(archiveChanged ? { archiveUpdated: true } : {}),
        ...(titleChanged ? { titleChanged: true } : {}),
      })
      return info
    })
  },
)

export const setPinned = fn(
  z.object({
    sessionID: Identifier.schema("session"),
    time: z.number().nullable(),
  }),
  async (input) => {
    return Database.immediateTransaction((db) => {
      assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
      const existing = db.select().from(SessionTable).where(eq(SessionTable.id, input.sessionID)).get()
      if (!existing) throw new NotFoundError({ message: `Session not found: ${input.sessionID}` })
      const currentlyPinned = existing.time_pinned !== null
      const targetPinned = input.time !== null
      if (currentlyPinned === targetPinned) {
        return fromRow(existing)
      }
      const row = db
        .update(SessionTable)
        .set({
          time_pinned: input.time,
          time_updated: sql`${SessionTable.time_updated}`,
        })
        .where(eq(SessionTable.id, input.sessionID))
        .returning()
        .get()
      if (!row) throw new NotFoundError({ message: `Session not found: ${input.sessionID}` })
      const info = fromRow(row)
      Bus.publishOwnedInTransaction(Event.Updated, { info })
      return info
    })
  },
)

export const setPermission = fn(
  z.object({
    sessionID: Identifier.schema("session"),
    permission: CapabilityRules.Ruleset,
    delegation: z.object({
      parentID: Identifier.schema("session"),
      profileID: z.string().min(1),
      readOnly: z.boolean(),
    }).optional(),
  }),
  async (input) => {
    return Database.immediateTransaction((db) => {
      assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
      let metadata: Info["metadata"]
      if (input.delegation) {
        const { parentID, profileID, readOnly } = input.delegation
        const current = readLiveInTransaction(db, { sessionID: input.sessionID, projectID: Instance.project.id })
        const delegation = current.metadata?.delegation
        if (current.parentID !== parentID || delegation?.kind !== "session-local" || delegation.worktreeState === "discarded") {
          throw new Error(`Session ${current.id} is not a resumable child of ${parentID}`)
        }
        if (delegation.readOnly === true && !readOnly) {
          throw new Error(`Session ${current.id} is already restricted to read-only delegation`)
        }
        if (readOnly && delegation.readOnly !== true) {
          metadata = { ...current.metadata, delegation: { ...delegation, profileID, readOnly } }
        }
      }
      const row = db
        .update(SessionTable)
        .set({ permission: input.permission, metadata, time_updated: Date.now() })
        .where(eq(SessionTable.id, input.sessionID))
        .returning()
        .get()
      if (!row) throw new NotFoundError({ message: `Session not found: ${input.sessionID}` })
      const info = fromRow(row)
      Bus.publishOwnedInTransaction(Event.Updated, { info })
      return info
    })
  },
)

export const setSummary = fn(
  z.object({
    sessionID: Identifier.schema("session"),
    summary: Info.shape.summary,
  }),
  async (input) => {
    return Database.immediateTransaction((db) => {
      assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
      const row = db
        .update(SessionTable)
        .set({
          summary_additions: input.summary?.additions,
          summary_deletions: input.summary?.deletions,
          summary_files: input.summary?.files,
          time_updated: Date.now(),
        })
        .where(eq(SessionTable.id, input.sessionID))
        .returning()
        .get()
      if (!row) throw new NotFoundError({ message: `Session not found: ${input.sessionID}` })
      const info = fromRow(row)
      Bus.publishOwnedInTransaction(Event.Updated, { info })
      return info
    })
  },
)

export const messages = fn(
  z.object({
    sessionID: Identifier.schema("session"),
    limit: z.number().int().positive().optional(),
    beforeOrAt: z.number().int().nonnegative().nullish(),
  }),
  async ({ sessionID, limit, beforeOrAt }) => {
    const messages = limit === undefined
      ? (await Array.fromAsync(MessageStore.stream(sessionID, beforeOrAt))).reverse()
      : (await MessageStore.pageAcrossSessions({ sessionIDs: [sessionID], limit, beforeOrAt })).messages
    return SessionObservationMicroCompactor.projectLatchedReceipts(sessionID, messages)
  },
)

/**
 * Observe one exact assistant-message fact for fact-check binding.
 *
 * Completion belongs to the addressed Message. The snapshot digest binds
 * its stored text and reasoning. Review prompts quote the visible text.
 * The accepted dispatch input supplies the verified worker descriptor.
 */
export const snapshotAssistantMessage = fn(
  z.object({
    sessionID: Identifier.schema("session"),
    messageID: Identifier.schema("message"),
  }),
  async input => {
    const message = await MessageStore.get(input).catch((error) => {
      if (NotFoundError.isInstance(error as Error)) return undefined
      throw error
    })
    if (!message) return { finished: false as const, reason: "message_missing" }
    const assistant = message.info
    if (assistant.role !== "assistant") return { finished: false as const, reason: "message_not_assistant" }
    if (assistant.time.completed === undefined) return { finished: false as const, reason: "assistant_incomplete" }
    const { workerReplyBindings } = await import("@/agent/persisted-execution-identity")
    const binding = workerReplyBindings([assistant])[0]!
    if ("reason" in binding) return { finished: false as const, ...binding }
    const { assistantMessageContentHash } = await import("./assistant-message-content")
    return {
      finished: true as const,
      messageID: assistant.id,
      contentHash: assistantMessageContentHash(message.parts),
      agentID: assistant.agent,
      workerTurnDescriptor: binding.descriptor,
    }
  },
)

export function deleteExactTreeInProject(
  tx: Database.TxOrDb,
  input: {
    sessionID: string
    projectID: string
    expectedSessionIDs: string[]
    observePage?: (page: { stage: "children" | "task_owner" | "delete"; inputCount: number; rowCount: number }) => void
  },
): number {
  const currentSessionIDs = treeInProjectInTransaction(tx, input)
  for (let offset = 0; offset < currentSessionIDs.length; offset += TREE_QUERY_PAGE_SIZE) {
    const sessionIDs = currentSessionIDs.slice(offset, offset + TREE_QUERY_PAGE_SIZE)
    const taskOwner = tx
      .select({ id: EngineTaskTable.id })
      .from(EngineTaskTable)
      .where(inArray(EngineTaskTable.session_id, sessionIDs))
      .limit(1)
      .get()
    input.observePage?.({ stage: "task_owner", inputCount: sessionIDs.length, rowCount: taskOwner ? 1 : 0 })
    if (taskOwner) {
      throw new Error(`Session tree ${input.sessionID} is immutable while owned by Task ${taskOwner.id}`)
    }
  }
  const expectedSessionIDs = [...new Set(input.expectedSessionIDs)]
  if (expectedSessionIDs.length !== input.expectedSessionIDs.length) {
    throw new Error(`Session deletion settlement contains duplicate session identifiers for ${input.sessionID}`)
  }
  const expected = new Set(expectedSessionIDs)
  if (
    currentSessionIDs.length !== expectedSessionIDs.length ||
    currentSessionIDs.some((sessionID) => !expected.has(sessionID))
  ) {
    throw new Error(
      `Session tree ${input.sessionID} changed after settlement: expected ${expectedSessionIDs.join(", ")}; current ${currentSessionIDs.join(", ")}`,
    )
  }
  let deletedCount = 0
  const deletedDirs = new Map<string, string>()
  for (let offset = 0; offset < currentSessionIDs.length; offset += TREE_QUERY_PAGE_SIZE) {
    const sessionIDs = currentSessionIDs.slice(offset, offset + TREE_QUERY_PAGE_SIZE)
    const deleted = tx
      .delete(SessionTable)
      .where(and(eq(SessionTable.project_id, input.projectID), inArray(SessionTable.id, sessionIDs)))
      .returning({ id: SessionTable.id, directory: SessionTable.directory })
      .all()
    deleteSessionPeerChangesInTransaction(tx, { projectID: input.projectID, sessionIDs })
    for (const row of deleted) deletedDirs.set(row.id, row.directory)
    input.observePage?.({ stage: "delete", inputCount: sessionIDs.length, rowCount: deleted.length })
    deletedCount += deleted.length
  }
  if (deletedCount !== currentSessionIDs.length) {
    throw new Error(
      `Session tree ${input.sessionID} deletion removed ${deletedCount} rows, expected ${currentSessionIDs.length}`,
    )
  }
  Database.effect(async () => {
    for (const sessionID of currentSessionIDs) {
      // The deleting caller's lease can close before these effects finish.
      const directory = deletedDirs.get(sessionID)!
      try {
        SystemPrompt.clearSession(sessionID)
        FileTime.clearSession(sessionID)
        void Database.runOutsideContext(() =>
          runInActiveInstanceActivityIfPresent(() =>
            dispatchLifecycleHook({
              name: "session.end",
              projectDir: directory,
              input: { sessionID },
              output: {},
            }),
          ),
        ).catch((error) => {
          Log.Default.warn("session.end lifecycle hook failed", {
            sessionID,
            directory,
            error: error instanceof Error ? error.message : String(error),
          })
        })
        SessionStatusLifecycle.release(sessionID)
      } finally {
        await SessionPromptState.release(sessionID, directory)
      }
    }
  })
  return deletedCount
}
