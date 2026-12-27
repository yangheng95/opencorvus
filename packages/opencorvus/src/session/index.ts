import { InteractiveArtifactRecord } from "@/interactive-artifact/schema"
import { insertInteractiveArtifactInTransaction } from "@/interactive-artifact/persist"
import * as bundle from "./message-bundle"
import * as partOps from "./message-part-operations"
import * as commits from "./assistant-commits"
import { taskRootMessageIsImmutable } from "./message-row-writers"
import * as writers from "./message-row-writers"
import { createSessionFork, type PrepareNextInput } from "./fork-session"
import { getUsage as getUsageImpl } from "./usage-cost"
import { sessionExecution } from "@/application/execution"
import { Global } from "@/global"
import { CROSS_PROCESS_LOCK_RETRY, withProcessLock } from "@/util/process-lock"
import { bindReplaySession, persistGenomePin } from "@/rsi/session-pin"
import { Slug } from "@opencorvus-ai/util/slug"
import { Bus } from "@/bus"
import z from "zod"
import { Identifier } from "../id/id"
import { Installation } from "../installation"
import { Database, NotFoundError, eq, and, desc, inArray, sql } from "../storage/db"
import { SessionTable, SessionEventTable } from "./session.sql"
import { Project } from "../project/project"
import { Log } from "../util/log"
import { Message } from "./message"
import { SessionEventLog } from "./event-log"
import { SessionObservationMicroCompactor } from "./observation-micro-compaction"
import { MessageStore } from "./message-store"
import { TodoStore } from "./todo-store"
import { SystemPrompt } from "./system"
import { FileTime } from "@/file/time"
import { dispatchLifecycleHook } from "@/hooks/runtime"
import { Instance } from "../project/instance"
import path from "path"
import { realpathSync } from "node:fs"
import { Filesystem } from "@/util/filesystem"
import { fn } from "@opencorvus-ai/util/fn"
import { CapabilityRules } from "@/capability/rules"
import { SessionStatus as SessionStatusLifecycle } from "./status"
import { SessionPromptState } from "./prompt/state"
// Part-write invariant violations are deterministic Host faults: they are
// raised while the processor persists a streamed chunk, so the LLM activity
// runner must not treat them as an unknown-but-transient provider condition
// and retry an attempt whose tools have already executed.
import { HostProcessingFaultError } from "@/llm/host-fault"
import { ArtifactSpace } from "@/artifact-space"
import { EngineTaskTable } from "@/engine/engine.sql"
import { rollbackCreatedWorktree } from "@/worktree/rollback"
import {
  assertSessionDeletionAdmissionInTransaction,
  ProjectConversationCreationUnavailableError,
} from "./deletion-cleanup"
import { sessionDeletionEventIDInTransaction } from "./retention-read"
import { TREE_QUERY_PAGE_SIZE } from "./tree-sql"
import { SessionForkLineage, resolveSessionCacheAffinityKey, sessionForkLineage } from "./fork-lineage"
import * as model from "./session-model"
import * as relocation from "./session-relocation"
import * as queries from "./session-queries"
import * as SessionOwnership from "./ownership-reader"
import {
  SESSION_SNAPSHOT_SCHEMA_VERSION,
  SessionSnapshotAttachment,
  SessionSnapshotAttachmentError,
  SessionSnapshotVersionError,
  assertSupportedSnapshotSchemaVersion,
  materializeSnapshotAttachments,
} from "./snapshot-transfer"
import * as tree from "./session-tree"
import * as mutations from "./message-mutations"
import * as config from "./session-config"

const { normalizeMetadataOverlay } = config

export namespace Session {
  export import nextMessageCreatedInTransaction = writers.nextMessageCreatedInTransaction
  export import MessageOccurrenceClaimConflictError = writers.MessageOccurrenceClaimConflictError
  const log = Log.create({ service: "session" })

  const parentTitlePrefix = "New session - "
  const childTitlePrefix = "Child session - "

  function createDefaultTitle(isChild = false) {
    return (isChild ? childTitlePrefix : parentTitlePrefix) + new Date().toISOString()
  }

  export function isDefaultTitle(title: string) {
    return new RegExp(
      `^(${parentTitlePrefix}|${childTitlePrefix})\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$`,
    ).test(title)
  }

  export const deletedInTransaction = tree.deletedInTransaction
  export const fromRow = tree.fromRow

  export const relocateProject = relocation.relocateProject
  export type ProjectRelocationSnapshot = relocation.ProjectRelocationSnapshot
  export const restoreProjectRelocation = relocation.restoreProjectRelocation

  export const toRow = model.toRow

  export const ForkLineage = SessionForkLineage
  export type ForkLineage = SessionForkLineage
  export const forkLineage = sessionForkLineage
  export const cacheAffinityKey = resolveSessionCacheAffinityKey

  export const Info = tree.Info
  export type Info = tree.Info
  export const ProjectInfo = model.ProjectInfo
  export type ProjectInfo = model.ProjectInfo
  export const GlobalInfo = model.GlobalInfo
  export type GlobalInfo = model.GlobalInfo

  export const Event = config.Event

  export const TitleSchema = z.string().trim().min(1).max(200)

  export async function provisionWorktree({ requestID, title }: { requestID: string; title?: string }) {
    const normalizedTitle = title === undefined ? undefined : TitleSchema.parse(title)
    const projectID = Instance.project.id
    const id = Identifier.deterministic("session", JSON.stringify(["worktree", projectID, requestID]))
    const existing = (db: Database.TxOrDb) => {
      try {
        return readLiveInTransaction(db, { sessionID: id, projectID })
      } catch (error) {
        if (!(error instanceof NotFoundError)) throw error
      }
    }
    // Own both steps across processes. An interrupted first step is resumed
    // through worktree readiness. The Session itself is the durable receipt.
    return withProcessLock(path.join(Global.Path.state, id), {
      realpath: false, retries: CROSS_PROCESS_LOCK_RETRY,
    }, async () => {
      const prior = Database.use((db) => {
        const live = existing(db)
        if (live) return { status: "live" as const, session: live }
        if (sessionDeletionEventIDInTransaction(db, id)) return { status: "deleted" as const }
        return { status: "absent" as const }
      })
      if (prior.status === "live") return prior.session
      if (prior.status === "deleted") {
        throw new ProjectConversationCreationUnavailableError({
          message: "The provisioned session was deleted.",
          sessionID: id,
        })
      }
      const { Worktree } = await import("@/worktree")
      const tree = await Worktree.create({ name: id, reuseIfValid: true })
      Worktree.assertReady(tree)
      const { directory, occurrenceID } = tree
      try {
        return await createNext({
          id, directory, title: normalizedTitle, kind: "assistant",
          metadata: { provision: { requestID, occurrenceID } },
        }, existing)
      } catch (error) {
        const committed = Database.use(existing)
        if (committed) return committed
        const deleted = Database.use((db) => Boolean(sessionDeletionEventIDInTransaction(db, id)))
        const mapped = deleted
          ? new ProjectConversationCreationUnavailableError({
              message: "The provisioned session was deleted.",
              sessionID: id,
            })
          : error
        return rollbackCreatedWorktree(directory, mapped, () => Worktree.remove({ directory, occurrenceID }))
      }
    })
  }

  export const create = fn(
    z.object({
      kind: Info.shape.kind,
      parentID: Identifier.schema("session").optional(),
      title: TitleSchema.optional(),
      permission: Info.shape.permission,
      metadata: Info.shape.metadata,
    }),
    async (input) => {
      return createNext({
        kind: input.kind,
        parentID: input.parentID,
        directory: Instance.directory,
        title: input.title,
        permission: input.permission,
        metadata: input.metadata,
      })
    },
  )

  export const fork = createSessionFork({ prepareNext, persistPreparedNextInTransaction, writeMessageContent: bundle.writeMessageContent })

  export const touchInTransaction = bundle.touchInTransaction

  export const touch = fn(Identifier.schema("session"), async (sessionID) =>
    Database.immediateTransaction(db => touchInTransaction(db, sessionID)),
  )

  function preparedNextInfo(input: PrepareNextInput): Info {
    return {
      id: Identifier.descending("session", input.id),
      slug: Slug.create(),
      version: Installation.VERSION,
      projectID: Instance.project.id,
      directory: input.directory,
      parentID: input.parentID,
      title: input.title ?? createDefaultTitle(!!input.parentID),
      kind: input.kind,
      metadata: normalizeMetadataOverlay(input.metadata),
      permission: input.permission,
      time: {
        created: Date.now(),
        updated: Date.now(),
      },
    }
  }

  /** Prepare a root Session synchronously for an enclosing domain identity
   * transaction. Child creation must use `prepareNext` so lineage admission
   * is checked before persistence. */
  export function prepareRootNext(input: Omit<PrepareNextInput, "parentID"> & { parentID?: never }): Info {
    return preparedNextInfo(input)
  }

  export async function prepareNext(input: PrepareNextInput) {
    const prepared = preparedNextInfo(input)
    if (input.parentID) {
      const sessionID = input.parentID
      const lineage = Database.use(db => lineageInProjectInTransaction(db, { sessionID, projectID: Instance.project.id }))
      SessionOwnership.assertParentHops(prepared.id, lineage.length)
      const { SessionPromptState } = await import("./prompt/state")
      SessionPromptState.assertSessionCreationAllowed(lineage.map((session) => session.id))
    }
    return prepared
  }

  /** Persist one exact prepared Session in the caller's active transaction.
   * This is the sole physical insert/event authority; domain find-or-create
   * operations may reserve a writer and call it without opening a second
   * transaction around their identity read. */
  export function persistPreparedNextInTransaction(db: Database.TxOrDb, result: Info, signal?: AbortSignal): Info {
    // Preparation can yield during lineage checks or while creating an isolated worktree.
    signal?.throwIfAborted()
    Project.assertDirectoryOwnerAdmissionOpen(db, result.projectID, result.directory)
    assertSessionDeletionAdmissionInTransaction(db, result.id)
    if (result.parentID) assertSessionDeletionAdmissionInTransaction(db, result.parentID)
    const replayPin=bindReplaySession(db,result)
    db.insert(SessionTable).values(toRow(result)).run()
    if(replayPin) persistGenomePin(db,result.id,replayPin)
    else if (result.parentID) {
      const inherited = db.select({ payload: SessionEventTable.payload }).from(SessionEventTable)
        .where(and(
          eq(SessionEventTable.session_id, result.parentID),
          eq(SessionEventTable.kind, "session_control"),
          sql`json_extract(${SessionEventTable.payload},'$.control_kind')='genome_pin'`,
        ))
        .orderBy(desc(SessionEventTable.seq)).limit(1).get()
      if (inherited) SessionEventLog.appendInTransaction(db, {
        sessionID: result.id, kind: "session_control", refID: "genome-pin:" + result.id, payload: inherited.payload,
      })
    }
    Database.effect(() => {
      log.info("created", result)
    })
    Bus.publishOwnedInTransaction(Event.Created, { info: result })
    Bus.publishOwnedInTransaction(Event.Updated, { info: result })
    return result
  }

  /** Persist one exact prepared Session in its own transaction. */
  export function persistPreparedNext(result: Info): Info {
    return Database.immediateTransaction((db) => persistPreparedNextInTransaction(db, result))
  }

  export async function createNext(
    input: PrepareNextInput & { signal?: AbortSignal },
    existing?: (db: Database.TxOrDb) => Info | undefined,
  ) {
    input.signal?.throwIfAborted()
    const prepared = await prepareNext(input)
    const created = Database.immediateTransaction(db =>
      existing?.(db) ?? persistPreparedNextInTransaction(db, prepared, input.signal),
    )
    if (created !== prepared) return created
    void dispatchLifecycleHook({
      name: "session.start",
      projectDir: created.directory,
      input: { sessionID: created.id },
      output: {},
    }).catch(() => undefined)
    return created
  }
  export const lineageInProjectInTransaction = SessionOwnership.lineageInProjectInTransaction
  export const getRoot = SessionOwnership.getRoot
  export const readLiveInTransaction = config.readLiveInTransaction
  export const getInProject = tree.getInProject
  export const assertLineageInProject = SessionOwnership.assertLineageInProject
  export const get = SessionOwnership.get

  export function setTitleInTransaction(input: { sessionID: string; title: string; expectedTitle?: string }) {
    Database.requireActiveTransaction("Session.setTitleInTransaction")
    return Database.use((db) => {
      assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
      const current = db.select().from(SessionTable).where(eq(SessionTable.id, input.sessionID)).get()
      if (!current) throw new NotFoundError({ message: `Session not found: ${input.sessionID}` })
      if (input.expectedTitle !== undefined && current.title !== input.expectedTitle) return fromRow(current)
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

  export const SecurityTransitionConflict = config.SecurityTransitionConflict
  export const ChildSessionConfigError = config.ChildSessionConfigError
  export const assertConfigurableRoot = config.assertConfigurableRoot
  export const mergeMetadataInTransaction = config.mergeMetadataInTransaction
  export const mergeMetadata = config.mergeMetadata
  export const prepareConfigOverlayMergeInProject = config.prepareConfigOverlayMergeInProject
  export const mergeConfigOverlayInProject = config.mergeConfigOverlayInProject
  export const replaceRootPromptProfile = config.replaceRootPromptProfile
  export const mergeConfigOverlay = config.mergeConfigOverlay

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
        const effectiveTimeArchived = wasArchived && nextArchived ? existing.time_archived : input.time
        const row = db
          .update(SessionTable)
          .set({
            ...(input.title !== undefined ? { title: input.title } : {}),
            time_archived: effectiveTimeArchived,
            time_updated: Date.now(),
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

  export const statusInProject = queries.statusInProject
  export const rootSessionsByID = queries.rootSessionsByID
  export const list = queries.list
  export const listGlobal = queries.listGlobal
  export const latestOrchestrator = queries.latestOrchestrator
  export const children = queries.children

  export const forks = tree.forks
  export const treeInProjectInTransaction = tree.treeInProjectInTransaction
  export const treeInProject = tree.treeInProject
  export const promptSessionsInTransaction = tree.promptSessionsInTransaction
  export const promptTreeInProject = tree.promptTreeInProject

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
          void dispatchLifecycleHook({
            name: "session.end",
            projectDir: directory,
            input: { sessionID },
            output: {},
          }).catch(() => undefined)
          SessionStatusLifecycle.release(sessionID)
        } finally {
          await SessionPromptState.release(sessionID, directory)
        }
      }
    })
    return deletedCount
  }

  export const updateMessage = commits.updateMessage
  export const completeRecoveredToolMessage = commits.completeRecoveredToolMessage
  export const completeInterruptedAssistant = commits.completeInterruptedAssistant
  export const beginAssistantReplyWithCommit = commits.beginAssistantReplyWithCommit
  export const beginAssistantReply = commits.beginAssistantReply
  export type CompactionControlAttempt = commits.CompactionControlAttempt
  export const publishCompactionCheckpoint = commits.publishCompactionCheckpoint
  export const saveMessage = commits.saveMessage

  export type PersistMessageInput = bundle.PersistMessageInput
  export const persistMessage = bundle.persistMessage
  export const messageOccurrenceSessionID = bundle.messageOccurrenceSessionID
  export const assertMessageOccurrenceUnclaimed = bundle.assertMessageOccurrenceUnclaimed
  export const persistClaimedMessagePair = bundle.persistClaimedMessagePair
  export const persistMessageWithCommit = bundle.persistMessageWithCommit
  export const persistMessageWithCommitInTransaction = bundle.persistMessageWithCommitInTransaction

  export const ImmutableContentError = mutations.ImmutableContentError
  export type ImmutableContentError = mutations.ImmutableContentError
  export const processorWrites = mutations.processorWrites
  export const withoutProcessorWrites = mutations.withoutProcessorWrites
  export const assertExternalMutationAllowed = mutations.assertExternalMutationAllowed

  export const removeMessage = partOps.removeMessage
  export const removePart = partOps.removePart
  export const InlineBase64InPartError = partOps.InlineBase64InPartError
  export type InlineBase64InPartError = partOps.InlineBase64InPartError
  export const appendToolProgress = partOps.appendToolProgress
  export const appendToolProgressWithCommit = partOps.appendToolProgressWithCommit
  export const writePartInTransaction = partOps.writePartInTransaction
  export const persistMessageSources = partOps.persistMessageSources
  export const persistCompletedToolResult = partOps.persistCompletedToolResult
  export const updateMessageAndPartWithCommit = partOps.updateMessageAndPartWithCommit
  export const editPart = partOps.editPart
  export const updatePart = partOps.updatePart
  export const updatePartWithSignal = partOps.updatePartWithSignal
  export const updatePartDelta = partOps.updatePartDelta
  export const updatePartDeltaWithSignal = partOps.updatePartDeltaWithSignal

  export const SNAPSHOT_SCHEMA_VERSION = SESSION_SNAPSHOT_SCHEMA_VERSION
  export const SnapshotVersionError = SessionSnapshotVersionError
  export const SnapshotAttachmentError = SessionSnapshotAttachmentError

  export const importSnapshot = fn(
    z.object({
      schemaVersion: z.unknown().optional(),
      info: Info,
      messages: z.array(Message.WithParts).superRefine((messages, ctx) => {
        const seen = new Set<string>()
        const sessionIDSchema = Identifier.schema("session")
        const messageIDSchema = Identifier.schema("message")
        const partIDSchema = Identifier.schema("part")
        for (const [index, { info, parts }] of messages.entries()) {
          if (seen.has(info.id)) {
            ctx.addIssue({ code: "custom", path: [index, "info", "id"], message: "Duplicate message ID in session snapshot" })
          }
          seen.add(info.id)
          const parsedMsgID = messageIDSchema.safeParse(info.id)
          if (!parsedMsgID.success) {
            ctx.addIssue({
              code: "custom",
              path: [index, "info", "id"],
              message: parsedMsgID.error.issues[0]?.message ?? "Invalid canonical message identifier",
            })
          }
          const parsedMsgSession = sessionIDSchema.safeParse(info.sessionID)
          if (!parsedMsgSession.success) {
            ctx.addIssue({
              code: "custom",
              path: [index, "info", "sessionID"],
              message: parsedMsgSession.error.issues[0]?.message ?? "Invalid canonical session identifier",
            })
          }
          if (info.role === "assistant") {
            const parsedParent = messageIDSchema.safeParse(info.parentID)
            if (!parsedParent.success) {
              ctx.addIssue({
                code: "custom",
                path: [index, "info", "parentID"],
                message: parsedParent.error.issues[0]?.message ?? "Invalid canonical message identifier",
              })
            }
          }
          for (const [partIndex, part] of parts.entries()) {
            const parsedPartID = partIDSchema.safeParse(part.id)
            if (!parsedPartID.success) {
              ctx.addIssue({
                code: "custom",
                path: [index, "parts", partIndex, "id"],
                message: parsedPartID.error.issues[0]?.message ?? "Invalid canonical part identifier",
              })
            }
            const parsedPartMsg = messageIDSchema.safeParse(part.messageID)
            if (!parsedPartMsg.success || part.messageID !== info.id) {
              ctx.addIssue({
                code: "custom",
                path: [index, "parts", partIndex, "messageID"],
                message: parsedPartMsg.success
                  ? `Part ${part.id} does not belong to message ${info.id}`
                  : (parsedPartMsg.error.issues[0]?.message ?? "Invalid canonical message identifier"),
              })
            }
            const parsedPartSession = sessionIDSchema.safeParse(part.sessionID)
            if (!parsedPartSession.success || part.sessionID !== info.sessionID) {
              ctx.addIssue({
                code: "custom",
                path: [index, "parts", partIndex, "sessionID"],
                message: parsedPartSession.success
                  ? `Part ${part.id} does not belong to session ${info.sessionID}`
                  : (parsedPartSession.error.issues[0]?.message ?? "Invalid canonical session identifier"),
              })
            }
          }
        }
      }),
      attachments: z.array(SessionSnapshotAttachment).optional(),
      artifacts: z.array(InteractiveArtifactRecord).optional(),
    }),
    async (input) => {
      assertSupportedSnapshotSchemaVersion(input.schemaVersion)
      const generation = Instance.projectGeneration
      if (input.info.projectID !== Instance.project.id) {
        throw new HostProcessingFaultError(`Session snapshot ${input.info.id} conflicts with Project directory or replay ownership`)
      }
      await materializeSnapshotAttachments({ ...input, projectID: input.info.projectID }, publish => mutations.withExternalMutationTransaction(input.info.id, (db) => {
        if (Project.occurrence(input.info.projectID)?.generation !== generation) {
          throw new HostProcessingFaultError("Snapshot Project generation changed during import")
        }
        Project.assertDurableAdmissionOpen(db, input.info.projectID)
        assertSessionDeletionAdmissionInTransaction(db, input.info.id)
        const { id, projectID, parentID } = input.info
        if (parentID) {
          assertSessionDeletionAdmissionInTransaction(db, parentID)
          readLiveInTransaction(db, { sessionID: parentID, projectID })
        }
        const owner = db.select().from(SessionTable).where(eq(SessionTable.id, id)).get()
        if (owner && (owner.project_id !== projectID || owner.parent_id !== (parentID ?? null))) {
          throw new HostProcessingFaultError(`Session snapshot ${id} cannot change its project or parent`)
        }
        // Existing imports may complete an open assistant through the normal
        // immutable content writer. Session metadata remains locally authoritative.
        if (owner && (owner.kind !== input.info.kind || owner.time_created !== input.info.time.created ||
          owner.slug !== input.info.slug || owner.directory !== input.info.directory)) {
          throw new HostProcessingFaultError(`Session snapshot ${id} conflicts with the persisted identity`)
        }
        if (!owner) {
          const occurrence = Project.occurrence(projectID)
          const directory = input.info.directory
          const replay = Project.replayOwner(projectID)
          const authorizedRoot = (root: string) => {
            if (!Filesystem.contains(root, directory)) return false
            try {
              return Filesystem.contains(realpathSync.native(root), realpathSync.native(directory))
            } catch {
              return false
            }
          }
          const metadata = input.info.metadata
          if (Instance.project.id !== projectID || occurrence?.generation !== Instance.projectGeneration ||
              !path.isAbsolute(directory) || ![occurrence.project.worktree, ...occurrence.project.sandboxes].some(authorizedRoot) ||
              (metadata?.rsiRunID !== undefined && metadata.rsiRunID !== replay) ||
              (!replay && metadata?.rsiPlanID !== undefined)) {
            throw new HostProcessingFaultError(`Session snapshot ${id} conflicts with Project directory or replay ownership`)
          }
          if (parentID) {
            const lineage = lineageInProjectInTransaction(db, { sessionID: parentID, projectID })
            SessionOwnership.assertParentHops(id, lineage.length)
            SessionPromptState.assertSessionCreationAllowed(lineage.map(session => session.id))
          }
          persistPreparedNextInTransaction(db, input.info)
        }

        for (const msg of input.messages) {
          if (msg.info.sessionID !== id) {
            throw new HostProcessingFaultError(`Message ${msg.info.id} does not belong to snapshot Session ${id}`)
          }
          bundle.writeMessageContent(db, msg, { publish: false, snapshot: true })
        }
        if (!owner) {
          const historical = TodoStore.extractHistoricalTodos(input.messages)
          if (historical.found && historical.todos.length > 0) {
            TodoStore.persistProjectionInTransaction(db, {
              sessionID: id,
              revision: Math.max(input.info.time.updated, input.info.time.created),
              todos: historical.todos,
            })
          }
        }
        for (const artifact of input.artifacts ?? []) insertInteractiveArtifactInTransaction(db, artifact)
        publish()
      }))
    },
  )

  export const getUsage = getUsageImpl

  /**
   * Whether this Message is already a causal fact — activated, accepted as
   * task-root ingress, referenced by a protocol event, or continued by a
   * successor turn. Its persisted Parts are then frozen: continuation appends
   * new occurrences and never removes or rewrites what other facts cite.
   */
  export function isTaskRootCausalMessage(messageID: string, operation?: "appendContext"): boolean {
    return Database.use((db) => taskRootMessageIsImmutable(db, messageID, operation))
  }

  export const BusyError = mutations.BusyError
  export type BusyError = mutations.BusyError
}

export { Message } from "./message"
export { Todo } from "./todo"
export { SessionStatus } from "./status"
