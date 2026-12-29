import { Slug } from "@opencorvus-ai/util/slug"
import z from "zod"
import { Identifier } from "../id/id"
import { Database, NotFoundError, eq, and, sql } from "../storage/db"
import { SessionEventTable, type SessionKind } from "./session.sql"
import { Project } from "../project/project"
import { SessionEventLog } from "./event-log"
import { assertPublicSessionOperationAuthority } from "@/mission/public-session-authority"
import { Instance } from "../project/instance"
import { fn } from "@opencorvus-ai/util/fn"
import { Filesystem } from "@/util/filesystem"
import { CapabilityRules } from "@/capability/rules"
import { IncompleteSessionForkError, SessionForkReplayConflictError, TaskBoundSessionForkError } from "./fork-errors"
import path from "node:path"
import { Global } from "@/global"
import { CROSS_PROCESS_LOCK_RETRY, withProcessLock } from "@/util/process-lock"
import { rollbackCreatedWorktree } from "@/worktree/rollback"
import {
  assertSessionDeletionAdmissionInTransaction,
  ProjectConversationCreationUnavailableError,
} from "./deletion-cleanup"
import { sessionDeletionEventIDInTransaction } from "./retention-read"
import { sideChatIdentity, SideChatSourceError } from "@/chat/side-chat-identity"
import { rightSidebarConversationExperience, rightSidebarConversationSelectedTaskID } from "@/chat/identity"
import { EffectiveConfig } from "@/config/effective"
import { TodoStore } from "./todo-store"
import {
  ForkBoundaryMode,
  ForkIsolationMode,
  SESSION_FORKED_CONTROL_KIND,
  SessionForkLineage,
  SessionForkPurpose,
  buildSessionForkLineage,
  formatSideChatTitle,
  nextForkedTitleInProject,
  resolveSessionCacheAffinityKey,
} from "./fork-lineage"
import { selectSettledHistory, historyThrough } from "./session-history-selection"
import { Info } from "./session-model"
import { getInProject, readLiveInTransaction } from "./ownership-reader"
import { readForkHistory, prepareForkCopies, writeForkHistory, type ForkWriter } from "./fork-history"

export type PrepareNextInput = {
  /** Required. The session's role/purpose — see SessionKind in session.sql.ts.
   *  Authoritative for UI channel routing. There is NO default: every
   *  caller must state what the session is for. */
  kind: SessionKind
  id?: string
  title?: string
  parentID?: string
  directory: string
  permission?: CapabilityRules.Ruleset
  metadata?: Record<string, unknown>
}

function copyIntent(purpose: SessionForkPurpose, input: { messageID?: string; throughMessageID?: string; settledOnly?: boolean }) {
  const settledOnly = purpose === "side-chat" || input.settledOnly === true
  const boundaryMode: ForkBoundaryMode = input.throughMessageID ? "through_message"
    : input.messageID ? "before_message"
    : settledOnly ? "settled" : "full"
  return { boundaryMode, settledOnly, forkPoint: input.throughMessageID ?? input.messageID }
}

function recordedCopyIntent(event: Record<string, unknown>, purpose: SessionForkPurpose) {
  const mode = event.implicit_boundary === true ? "full" : event.boundary_mode
  const point = event.implicit_boundary === true ? undefined : event.fork_point_message_id
  const settledOnly = typeof event.settled_only === "boolean" ? event.settled_only : mode === "settled"
  if (mode === "through_message" || mode === "before_message") {
    if (typeof point !== "string" || !point) return
    return copyIntent(purpose, mode === "through_message" ? { throughMessageID: point, settledOnly } : { messageID: point, settledOnly })
  }
  if (point !== undefined || (mode !== "full" && mode !== "settled")) return
  // Older unbounded side chats recorded "full" even though only settled turns were copied.
  if (purpose !== "side-chat" && settledOnly !== (mode === "settled")) return
  return copyIntent(purpose, { settledOnly })
}

export function createSessionFork({
  prepareNext,
  persistPreparedNextInTransaction,
  writeMessageContent,
}: {
  prepareNext(input: PrepareNextInput): Promise<Info>
  persistPreparedNextInTransaction(db: Database.TxOrDb, result: Info, signal?: AbortSignal, inheritedPin?: Record<string, unknown> | null): Info
  writeMessageContent: ForkWriter["writeMessageContent"]
}) {
  return fn(
    z.object({
      sessionID: Identifier.schema("session"),
      requestID: z.string().trim().min(1).optional(),
      messageID: Identifier.canonicalSchema("message").optional(),
      throughMessageID: Identifier.canonicalSchema("message").optional(),
      purpose: SessionForkPurpose.optional(),
      signal: z.instanceof(AbortSignal).optional(),
      directory: z.string().min(1).optional(),
      isolation: ForkIsolationMode.optional(),
      settledOnly: z.boolean().optional(),
      permission: Info.shape.permission,
      title: z.string().trim().min(1).max(200).optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
    }),
    async (input) => {
      if (input.messageID && input.throughMessageID) {
        throw new Error("Session.fork accepts either messageID (exclusive) or throughMessageID (inclusive), not both")
      }
      const original = await getInProject({ sessionID: input.sessionID, projectID: Instance.project.id })
      const projectGeneration = Instance.projectGeneration
      const deterministicID = input.requestID
        ? Identifier.deterministic(
            "session",
            JSON.stringify(["fork", original.projectID, projectGeneration, original.id, input.requestID]),
          )
        : undefined
      const existingFork = (db: Database.TxOrDb) => {
        if (!deterministicID) return undefined
        try {
          return readLiveInTransaction(db, { sessionID: deterministicID, projectID: original.projectID })
        } catch (error) {
          if (!(error instanceof NotFoundError)) throw error
        }
      }
      const purpose = input.purpose ?? "fork"
      const side = purpose === "side-chat"
      const subagent = purpose === "subagent"
      const requestedIsolation = input.isolation ?? "shared"
      if (side && requestedIsolation === "worktree") {
        throw new SideChatSourceError({
          sessionID: original.id,
          reason: "worktree_unsupported",
          message: "Cannot open a side chat in an isolated worktree.",
        })
      }
      const intent = copyIntent(purpose, input)
      const runFork = async () => {
      if (deterministicID) {
        const prior = Database.use((db) => {
          const live = existingFork(db)
          if (live) {
            const events = db.select({ payload: SessionEventTable.payload }).from(SessionEventTable)
              .where(and(eq(SessionEventTable.session_id, live.id), eq(SessionEventTable.kind, "session_control"),
                eq(SessionEventTable.ref_id, `fork:${original.id}`),
                sql`json_extract(${SessionEventTable.payload}, '$.control_kind') = ${SESSION_FORKED_CONTROL_KIND}`))
              .limit(2).all()
            return { status: "live" as const, session: live, event: events.length === 1 ? events[0].payload : undefined }
          }
          if (sessionDeletionEventIDInTransaction(db, deterministicID)) return { status: "deleted" as const }
          return { status: "absent" as const }
        })
        if (prior.status === "live") {
          const event = prior.event
          const destination = input.directory ? Filesystem.resolve(input.directory) : original.directory
          const automatic = requestedIsolation === "worktree" && !input.directory
          const isolation = Project.samePath(destination, original.directory) ? requestedIsolation : "worktree"
          const priorTitle = (prior.session.metadata?.fork as { requestedTitle?: string } | undefined)?.requestedTitle
          const recorded = event?.purpose === purpose ? recordedCopyIntent(event, purpose) : undefined
          const intentChanged = !event || event.source_session_id !== original.id || event.purpose !== purpose ||
            recorded?.boundaryMode !== intent.boundaryMode || recorded.settledOnly !== intent.settledOnly ||
            recorded.forkPoint !== intent.forkPoint ||
            event.isolation !== isolation || (event.generated_worktree === true) !== automatic ||
            typeof event.directory !== "string" || (!automatic && !Project.samePath(event.directory, destination)) ||
            (purpose === "fork" && priorTitle !== input.title)
          if (intentChanged) {
            throw new SessionForkReplayConflictError({
              sessionID: original.id,
              existingSessionID: prior.session.id,
              requestID: input.requestID!,
              message: `Fork request ID ${JSON.stringify(input.requestID)} was already used with different fork intent.`,
            })
          }
          return prior.session
        }
        if (prior.status === "deleted") {
          throw new ProjectConversationCreationUnavailableError({
            message: "The forked session was deleted.",
            sessionID: deterministicID,
          })
        }
      }
      const { taskIDForSession } = await import("@/engine/task-session-lineage")
      input.signal?.throwIfAborted()
      const assertCopyOwnership = (source: Info) => {
        if (side) {
          const archived = source.time.archived !== undefined
          if (!archived && !sideChatIdentity(source.metadata)) return
          throw new SideChatSourceError({
            sessionID: source.id,
            reason: archived ? "archived" : "nested",
            message: `Cannot open a side chat from ${archived ? "an archived" : "a nested"} source.`,
          })
        }
        assertPublicSessionOperationAuthority(source, "session.fork")
        const taskID = taskIDForSession(source.id)
        if (taskID) {
          throw new TaskBoundSessionForkError({
            sessionID: source.id,
            taskID,
            message:
              "Task execution identity belongs to its dispatch. Use an independent side chat to copy this history.",
          })
        }
      }
      assertCopyOwnership(original)

      const snapshot = Database.transaction((db) =>
        readForkHistory(db, original, purpose, requestedIsolation, { ...input, settledOnly: intent.settledOnly }))
      let msgs = intent.settledOnly ? selectSettledHistory(snapshot.messages) : snapshot.messages
      let { boundaryMode, forkPoint: forkPointMessageID } = intent
      if (boundaryMode === "through_message") {
        const targetIndex = msgs.findIndex((msg) => msg.info.id === forkPointMessageID)
        if (targetIndex === -1) {
          throw new NotFoundError({
            message: `Message not found in session ${input.sessionID}: ${forkPointMessageID}`,
          })
        }
        const targetMsg = msgs[targetIndex]!
        if (
          targetMsg.info.role === "assistant" &&
          targetMsg.info.copySources === undefined &&
          targetMsg.info.time.completed === undefined
        ) {
          throw new IncompleteSessionForkError({
            sessionID: input.sessionID,
            messageID: targetMsg.info.id,
            message: `Assistant message ${targetMsg.info.id} is incomplete. Wait for completion, abort the turn, or fork before its user message.`,
          })
        }
        msgs = historyThrough(msgs, targetIndex)
      } else if (boundaryMode === "before_message") {
        const cutoff = msgs.findIndex((msg) => msg.info.id === forkPointMessageID)
        if (cutoff < 0) {
          throw new NotFoundError({
            message: `Message not found in session ${input.sessionID}: ${forkPointMessageID}`,
          })
        }
        msgs = msgs.slice(0, cutoff)
      } else if (subagent && !intent.settledOnly) {
        // Only the parent's own unfinished step is live. An earlier fork can
        // contain an unfinished snapshot followed by newer local work.
        const incompleteIndex = msgs.findIndex(
          (msg) =>
            msg.info.role === "assistant" &&
            msg.info.copySources === undefined &&
            msg.info.time.completed === undefined,
        )
        if (incompleteIndex >= 0) {
          forkPointMessageID = msgs[incompleteIndex]!.info.id
          msgs = msgs.slice(0, incompleteIndex)
          boundaryMode = "before_message"
        }
      }

      let createdWorktree: {
        name: string; branch: string; directory: string; occurrenceID: string; baseCommit: string
      } | undefined
      let worktreeSourceDirty: boolean | undefined
      if (requestedIsolation === "worktree" && !input.directory) {
        const { Worktree } = await import("@/worktree")
        const created = await Instance.provide({
          directory: original.directory,
          fn: async () => {
            input.signal?.throwIfAborted()
            const snapshotInfo = await Worktree.inspectSourceSnapshot(original.directory, input.signal)
            input.signal?.throwIfAborted()
            const worktree = await Worktree.create({
              name: `fork-${Slug.create()}`,
              signal: input.signal,
              includeBaseCommit: true,
            })
            if (!worktree.baseCommit) throw new Error("Fresh fork worktree has no creation commit")
            return { worktree: { ...worktree, baseCommit: worktree.baseCommit }, dirty: snapshotInfo.dirty }
          },
        })
        createdWorktree = created.worktree
        worktreeSourceDirty = created.dirty
      }

      try {
        const targetDirectory = createdWorktree
          ? Filesystem.resolve(createdWorktree.directory)
          : input.directory
            ? Filesystem.resolve(input.directory)
            : original.directory
        if (side && input.directory !== undefined && !Project.samePath(targetDirectory, original.directory)) {
          throw new Error(`Cannot open a side chat in a different directory than source session ${original.id}`)
        }
        if (!side && (input.directory !== undefined || createdWorktree !== undefined)) {
          const project = Project.get(original.projectID)
          const allowedDirectories = [
            original.directory,
            ...(project
              ? [project.worktree, ...project.sandboxes]
              : [Instance.project.worktree, ...Instance.project.sandboxes]),
          ]
          const rawDelegation =
            input.metadata && typeof input.metadata.delegation === "object" && input.metadata.delegation !== null
              ? (input.metadata.delegation as Record<string, unknown>)
              : undefined
          const isOwnedSubagentWorktree =
            rawDelegation?.worktreeIsolation === true &&
            typeof rawDelegation.worktreeDirectory === "string" &&
            Project.samePath(rawDelegation.worktreeDirectory, targetDirectory) &&
            typeof rawDelegation.baseWorktree === "string" &&
            allowedDirectories.some((candidate) => Project.samePath(candidate, rawDelegation.baseWorktree as string))
          if (
            !isOwnedSubagentWorktree &&
            !allowedDirectories.some((candidate) => Project.samePath(candidate, targetDirectory))
          ) {
            throw new Error(
              `Cannot fork session ${original.id} into directory ${targetDirectory} outside project ${original.projectID}`,
            )
          }
        }

        const overlay = !subagent ? await EffectiveConfig.overlay({ sessionID: original.id }) : undefined
        const directExperience = rightSidebarConversationExperience(original)
        const sourceExperience =
          directExperience ??
          (purpose === "fork"
            ? (() => {
                const rawSideChat =
                  original.metadata && typeof original.metadata.sideChat === "object" && original.metadata.sideChat !== null
                    ? (original.metadata.sideChat as { sourceSessionID?: unknown })
                    : undefined
                const sideChatSourceID =
                  typeof rawSideChat?.sourceSessionID === "string" && rawSideChat.sourceSessionID
                    ? rawSideChat.sourceSessionID
                    : undefined
                if (!sideChatSourceID) return undefined
                return Database.use((db) => {
                  const row = db.get<{ kind: string; metadata: string | Record<string, unknown> | null }>(sql`
                    SELECT kind, metadata
                    FROM session
                    WHERE id = ${sideChatSourceID}
                      AND project_id = ${original.projectID}
                    LIMIT 1
                  `)
                  if (!row?.metadata) return undefined
                  const parsedMetadata =
                    typeof row.metadata === "string"
                      ? (() => {
                          try {
                            return JSON.parse(row.metadata) as Record<string, unknown>
                          } catch {
                            return undefined
                          }
                        })()
                      : row.metadata
                  if (!parsedMetadata || typeof parsedMetadata !== "object") return undefined
                  return rightSidebarConversationExperience({
                    kind: row.kind as typeof original.kind,
                    metadata: parsedMetadata,
                  })
                })
              })()
            : undefined)
        const rawSelectedTaskID = rightSidebarConversationSelectedTaskID(original)
        const sourceSelectedTaskID =
          purpose === "fork" && sourceExperience && rawSelectedTaskID
            ? Database.use((db) => {
                const live = db.get<{ id: string }>(sql`
                  SELECT t.id
                  FROM engine_task t
                  WHERE t.id = ${rawSelectedTaskID}
                    AND t.project_id = ${original.projectID}
                    AND NOT EXISTS (
                      SELECT 1 FROM protocol_event pe
                      WHERE pe.aggregate_type = 'task'
                        AND pe.aggregate_id = t.id
                        AND pe.type = 'task.deleted'
                    )
                  LIMIT 1
                `)
                return live?.id
              })
            : undefined
        const inheritedConversation =
          purpose === "fork" && sourceExperience
            ? {
                conversation: {
                  experience: sourceExperience,
                  surface: "right-sidebar" as const,
                  ...(sourceSelectedTaskID ? { selectedTaskID: sourceSelectedTaskID } : {}),
                },
              }
            : {}

        // A standalone conversation fork (`purpose: "fork"`) and a side conversation
        // (`purpose: "side-chat"`) are independent root Sessions (`parentID: undefined`),
        // preventing parent/child transcript cross-talk, ChildSessionConfigError, and
        // cascade deletion; only delegated child subagent forks (`purpose: "subagent"`)
        // carry the execution `parentID` edge. All commit in ONE transaction.
        const prepared = await prepareNext({
          ...(deterministicID ? { id: deterministicID } : {}),
          directory: side ? original.directory : targetDirectory,
          parentID: subagent ? input.sessionID : undefined,
          kind: side ? "assistant" : original.kind,
          title: side ? formatSideChatTitle(original.title) : input.title,
          metadata: side
            ? { configOverlay: overlay ?? {} }
            : subagent
              ? {
                  ...input.metadata,
                  forkedCacheAffinityKey: resolveSessionCacheAffinityKey(original),
                }
              : {
                  ...inheritedConversation,
                  ...(overlay && Object.keys(overlay).length > 0 ? { configOverlay: overlay } : {}),
                  ...input.metadata,
                },
        })

        const copies = prepareForkCopies(snapshot, msgs, prepared, side)
        const { clones, historical, idMap } = copies

        const effectiveIsolation: z.output<typeof ForkIsolationMode> =
          createdWorktree || !Project.samePath(targetDirectory, original.directory) ? "worktree" : requestedIsolation

        const forkedSession = Database.immediateTransaction((db) => {
          assertSessionDeletionAdmissionInTransaction(db, original.id)
          const source = readLiveInTransaction(db, { sessionID: original.id, projectID: original.projectID })
          assertCopyOwnership(source)
          prepared.permission =
            side || (!subagent && input.permission === undefined) ? source.permission : input.permission
          if (snapshot.transcriptSession.id !== original.id) {
            assertSessionDeletionAdmissionInTransaction(db, snapshot.transcriptSession.id)
          }
          if (!side && input.title === undefined) {
            prepared.title = nextForkedTitleInProject(db, original.projectID, original.title)
          }
          let forkLineage: SessionForkLineage | undefined
          if (side) {
            prepared.metadata = {
              ...prepared.metadata,
              sideChat: {
                sourceSessionID: original.id,
                inheritedMessageIDs: clones.map((clone) => clone.info.id),
                boundaryMode,
                ...(forkPointMessageID ? { forkPointMessageID } : {}),
              },
            }
          } else if (purpose === "fork") {
            forkLineage = buildSessionForkLineage({
              sourceSessionID: original.id,
              sourceMetadata: original.metadata,
              forkedAt: prepared.time.created,
              forkPointMessageID,
              boundaryMode,
              inheritedMessageCount: clones.length,
              isolation: effectiveIsolation,
              ...(input.requestID ? { requestID: input.requestID } : {}),
              ...(input.title !== undefined ? { requestedTitle: input.title } : {}),
              ...(createdWorktree
                ? {
                    worktreeBaseDirectory: original.directory,
                    worktreeBranch: createdWorktree.branch,
                    worktreeName: createdWorktree.name,
                    worktreeBaseCommit: createdWorktree.baseCommit,
                    ...(worktreeSourceDirty !== undefined ? { worktreeSourceDirty } : {}),
                  }
                : !Project.samePath(targetDirectory, original.directory)
                  ? { worktreeBaseDirectory: original.directory }
                  : {}),
            })
            prepared.metadata = {
              ...(prepared.metadata ?? {}),
              fork: forkLineage,
            }
          }
          const session = persistPreparedNextInTransaction(db, prepared, input.signal, snapshot.inheritedPin)

          SessionEventLog.appendInTransaction(db, {
            sessionID: session.id,
            kind: "session_control",
            refID: `fork:${original.id}`,
            payload: {
              control_kind: SESSION_FORKED_CONTROL_KIND,
              purpose,
              source_session_id: original.id,
              root_session_id: forkLineage?.rootSessionID ?? original.id,
              boundary_mode: boundaryMode,
              settled_only: intent.settledOnly,
              ...(boundaryMode !== intent.boundaryMode && { implicit_boundary: true }),
              ...(createdWorktree && { generated_worktree: true }),
              ...(forkPointMessageID ? { fork_point_message_id: forkPointMessageID } : {}),
              inherited_message_count: clones.length,
              isolation: effectiveIsolation,
              directory: session.directory,
              ...(forkLineage?.worktreeBaseCommit ? { worktree_base_commit: forkLineage.worktreeBaseCommit } : {}),
              ...(forkLineage?.worktreeSourceDirty !== undefined
                ? { worktree_source_dirty: forkLineage.worktreeSourceDirty }
                : {}),
            },
            timeCreated: session.time.created,
          })

          writeForkHistory(db, session, snapshot, copies, writeMessageContent)

          if (!side) {
            const todosToPersist = historical.found ? historical.todos : boundaryMode === "full" ? snapshot.todos : []
            TodoStore.persistProjectionInTransaction(db, {
              sessionID: session.id,
              revision: session.time.created,
              todos: todosToPersist,
            })
          }

          return session
        })
        if (Project.samePath(forkedSession.directory, original.directory)) {
          snapshot.inheritFileObservations?.({
            sessionID: forkedSession.id,
            messageIDs: idMap,
            full: !side && boundaryMode === "full",
          })
        }
        return forkedSession
      } catch (error) {
        const committed = Database.use(existingFork)
        if (committed) return committed
        const deleted =
          deterministicID && Database.use((db) => Boolean(sessionDeletionEventIDInTransaction(db, deterministicID)))
        const mapped = deleted
          ? new ProjectConversationCreationUnavailableError({
              message: "The forked session was deleted.",
              sessionID: deterministicID,
            })
          : error
        if (!createdWorktree) throw mapped
        const { directory, occurrenceID } = createdWorktree
        return rollbackCreatedWorktree(directory, mapped, async () => {
          const { Worktree } = await import("@/worktree")
          await Instance.provide({
            directory: original.directory,
            fn: () => Worktree.remove({ directory, occurrenceID }),
          })
        })
      }
      }
      if (!deterministicID) return runFork()
      return withProcessLock(
        path.join(Global.Path.state, deterministicID),
        { realpath: false, retries: CROSS_PROCESS_LOCK_RETRY },
        runFork,
      )
    },
  )
}
