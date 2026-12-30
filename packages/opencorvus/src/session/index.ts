import { ArtifactSpace } from "@/artifact-space"
import { InteractiveArtifactRecord } from "@/interactive-artifact/schema"
import { insertInteractiveArtifactInTransaction } from "@/interactive-artifact/persist"
import * as bundle from "./message-bundle"
import * as partOps from "./message-part-operations"
import * as commits from "./assistant-commits"
import { taskRootMessageIsImmutable } from "./message-row-writers"
import * as writers from "./message-row-writers"
import { createSessionFork, type PrepareNextInput } from "./fork-session"
import { getUsage as getUsageImpl } from "./usage-cost"
import { Global } from "@/global"
import { CROSS_PROCESS_LOCK_RETRY, withProcessLock } from "@/util/process-lock"
import { bindReplaySession, persistGenomePin } from "@/rsi/session-pin"
import { Slug } from "@opencorvus-ai/util/slug"
import { Bus } from "@/bus"
import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { Identifier } from "../id/id"
import { Installation } from "../installation"
import { Database, NotFoundError, eq } from "../storage/db"
import { MessageTable, SessionTable } from "./session.sql"
import { Project } from "../project/project"
import { Log } from "../util/log"
import { Message } from "./message"
import { readInheritedPin } from "./fork-history"
import { SessionEventLog, sessionGenomePinRefID } from "./event-log"
import { TodoStore } from "./todo-store"
import { dispatchLifecycleHook } from "@/hooks/runtime"
import { Instance, runInActiveInstanceActivityIfPresent } from "../project/instance"
import path from "path"
import { realpathSync } from "node:fs"
import { Filesystem } from "@/util/filesystem"
import { canonicalJSONValue } from "@/util/canonical-digest"
import { fn } from "@opencorvus-ai/util/fn"
import { SessionPromptState } from "./prompt/state"
import { parseStoredOverlay } from "@/config/overlay"
import { HostProcessingFaultError } from "@/llm/host-fault"
import { rollbackCreatedWorktree } from "@/worktree/rollback"
import {
  assertSessionDeletionAdmissionInTransaction,
  ProjectConversationCreationUnavailableError,
} from "./deletion-cleanup"
import { sessionDeletionEventIDInTransaction } from "./retention-read"
import { SessionForkLineage, resolveSessionCacheAffinityKey, sessionForkLineage } from "./fork-lineage"
import { nonBlankUnicodeString, nonBlankUntrimmedUnicodeString } from "@/util/unicode-schema"
import * as model from "./session-model"
import * as relocation from "./session-relocation"
import * as queries from "./session-queries"
import * as SessionOwnership from "./ownership-reader"
import {
  SESSION_SNAPSHOT_SCHEMA_VERSION,
  SessionSnapshotArtifactPin,
  SessionSnapshotAttachment,
  SessionSnapshotAttachmentError,
  SessionSnapshotIncompleteToolError,
  SessionSnapshotVersionError,
  assertSupportedSnapshotSchemaVersion,
  materializeSnapshotAttachments,
} from "./snapshot-transfer"
import * as tree from "./session-tree"
import * as mutations from "./message-mutations"
import * as config from "./session-config"
import * as sessionMutations from "./session-mutations"
import { validateSessionMessageRole } from "./message-role-invariant"
import { CAPABILITY_REVEAL_RECEIPT_METADATA_KEY, CapabilityRevealReceiptV3 } from "@/capability/reveal-receipt"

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

  const titleLimit = 200
  export const TitleSchema = nonBlankUnicodeString({
    maxLength: titleLimit,
    blankMessage: "Session title must not be empty or whitespace-only",
  })

  export const ProvisionReplayConflictError = NamedError.create(
    "SessionProvisionReplayConflictError",
    z
      .object({
        message: z.string(),
        sessionID: z.string(),
        requestID: z.string(),
      })
      .strict(),
  )

  export const CreateReplayConflictError = NamedError.create(
    "SessionCreateReplayConflictError",
    z
      .object({
        message: z.string(),
        sessionID: z.string(),
        requestID: z.string(),
      })
      .strict(),
  )

  function assertProvisionReplayIntent(
    session: Info,
    requestID: string,
    normalizedTitle: string | undefined,
  ): Info {
    const provision = session.metadata?.provision
    if (
      provision &&
      typeof provision === "object" &&
      !Array.isArray(provision) &&
      Object.prototype.hasOwnProperty.call(provision, "requestedTitle")
    ) {
      const recorded = (provision as Record<string, unknown>).requestedTitle
      const expected = normalizedTitle ?? null
      if (recorded !== expected) {
        throw new ProvisionReplayConflictError({
          message: `Provision requestID "${requestID}" was already used with different creation input.`,
          sessionID: session.id,
          requestID,
        })
      }
    }
    return session
  }

  export async function provisionWorktree({ requestID, title }: { requestID: string; title?: string }) {
    const normalizedTitle = title === undefined ? undefined : TitleSchema.parse(title)
    const projectID = Instance.project.id
    const projectGeneration = Instance.projectGeneration
    const id = Identifier.deterministic(
      "session",
      JSON.stringify(["worktree", projectID, projectGeneration, requestID]),
    )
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
      if (prior.status === "live") return assertProvisionReplayIntent(prior.session, requestID, normalizedTitle)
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
          metadata: { provision: { requestID, occurrenceID, requestedTitle: normalizedTitle ?? null } },
        }, existing)
      } catch (error) {
        const committed = Database.use(existing)
        if (committed) return assertProvisionReplayIntent(committed, requestID, normalizedTitle)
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
      parentID: Info.shape.parentID,
      // Retain the exact requested title until the keyed receipt is captured.
      title: nonBlankUntrimmedUnicodeString({
        maxLength: titleLimit,
        blankMessage: "Session title must not be empty or whitespace-only",
      }).optional(),
      permission: Info.shape.permission,
      metadata: model.CreateMetadata,
    }).superRefine(model.validateKindParent),
    async (input) => {
      return createNext({
        kind: input.kind,
        parentID: input.parentID,
        directory: Instance.directory,
        title: input.title?.trim(),
        permission: input.permission,
        metadata: input.metadata,
      })
    },
  )

  function createIntent(input: z.infer<typeof create.schema>, directory: string) {
    return {
      version: 1 as const,
      kind: input.kind,
      parentID: input.parentID ?? null,
      directory,
      ...(input.title !== undefined && { requestedTitle: input.title }),
      permission: input.permission ?? null,
      metadata: input.metadata ?? null,
    }
  }

  export async function createWithRequestID(input: z.infer<typeof create.schema> & { requestID: string }): Promise<Info> {
    const parsed = create.schema.parse(input)
    const requestID = input.requestID.trim()
    if (!requestID) return create(parsed)
    const projectID = Instance.project.id
    const projectGeneration = Instance.projectGeneration
    const directory = Instance.directory
    const id = Identifier.deterministic(
      "session",
      JSON.stringify(["session_create", projectID, projectGeneration, requestID]),
    )
    const intent = createIntent(parsed, directory)
    const existing = (db: Database.TxOrDb): Info | undefined => {
      if (sessionDeletionEventIDInTransaction(db, id)) {
        throw new ProjectConversationCreationUnavailableError({
          message: "The session created for this request ID was deleted.",
          sessionID: id,
        })
      }
      const row = db.select({ metadata: SessionTable.metadata }).from(SessionTable).where(eq(SessionTable.id, id)).get()
      if (row) {
        const recorded = row.metadata?.[model.CREATE_INTENT_KEY]
        if (recorded === undefined || canonicalJSONValue(recorded) !== canonicalJSONValue(intent)) {
          throw new CreateReplayConflictError({
            sessionID: id,
            requestID,
            message: `Session request ID ${requestID} cannot be matched to the original creation input.`,
          })
        }
        return readLiveInTransaction(db, { sessionID: id, projectID })
      }
      if (Identifier.isCanonical("message", requestID)) {
        const claimed = db
          .select({ session_id: MessageTable.session_id })
          .from(MessageTable)
          .where(eq(MessageTable.id, requestID))
          .get()
        if (claimed && claimed.session_id !== id) {
          throw new MessageOccurrenceClaimConflictError(id, requestID, claimed.session_id)
        }
      }
      return undefined
    }
    // Resolve replays before parent admission, then recheck under the writer
    // lock because another process can create or delete while preparation yields.
    const prior = Database.readSnapshot(existing)
    if (prior) return prior
    const prepared = await prepareNext({ ...parsed, title: parsed.title?.trim(), id, directory })
    return Database.immediateTransaction(db =>
      existing(db) ?? persistPreparedNextInTransaction(db, prepared, undefined, undefined, { createIntent: intent }),
    )
  }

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
      if (prepared.metadata?.configOverlay !== undefined) {
        assertConfigurableRoot(prepared)
      }
      const sessionID = input.parentID
      const lineage = Database.use(db => lineageInProjectInTransaction(db, { sessionID, projectID: Instance.project.id }))
      SessionOwnership.assertParentHops(prepared.id, lineage.length)
      const { SessionPromptState } = await import("./prompt/state")
      SessionPromptState.assertSessionCreationAllowed(lineage.map((session) => session.id))
    }
    return prepared
  }

  export type SessionCreationOrigin = "live" | "import" | "replay"

  /** Persist one exact prepared Session in the caller's active transaction.
   * This is the sole physical insert/event authority; domain find-or-create
   * operations may reserve a writer and call it without opening a second
   * transaction around their identity read. */
  export function persistPreparedNextInTransaction(
    db: Database.TxOrDb,
    result: Info,
    signal?: AbortSignal,
    inheritedPin?: Record<string, unknown> | null,
    options?: { origin?: SessionCreationOrigin; createIntent?: ReturnType<typeof createIntent> },
  ): Info {
    const origin = options?.origin ?? "live"
    // Preparation can yield during lineage checks or while creating an isolated worktree.
    signal?.throwIfAborted()
    model.SessionWrite.parse(result)
    const metadata = model.publicSessionMetadata(result.metadata)
    if (metadata !== result.metadata) result = { ...result, metadata }
    Project.assertDirectoryOwnerAdmissionOpen(db, result.projectID, result.directory)
    assertSessionDeletionAdmissionInTransaction(db, result.id)
    if (result.parentID) assertSessionDeletionAdmissionInTransaction(db, result.parentID)
    const replayPin = bindReplaySession(db, result)
    const row = toRow(result)
    if (options?.createIntent) row.metadata = { ...row.metadata, [model.CREATE_INTENT_KEY]: options.createIntent }
    db.insert(SessionTable).values(row).run()
    if (replayPin) persistGenomePin(db, result.id, replayPin)
    else {
      // A fork captures its source under the history read transaction. Null
      // means that exact snapshot was unpinned, including for a subagent.
      const pin = inheritedPin === undefined && result.parentID ? readInheritedPin(db, result.parentID) : inheritedPin
      if (pin) SessionEventLog.appendInTransaction(db, {
        sessionID: result.id, kind: "session_control", refID: sessionGenomePinRefID(result.id), payload: pin,
      })
    }
    Database.effect(() => {
      log.info("created", result)
      if (origin === "live") {
        const asRecord = (value: unknown): Record<string, unknown> | undefined =>
          value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
        const asString = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined)
        const fork = asRecord(result.metadata?.fork)
        const sideChat = asRecord(result.metadata?.sideChat)
        const forkSourceID = asString(fork?.sourceSessionID)
        const sideChatSourceID = asString(sideChat?.sourceSessionID)
        const startKind = forkSourceID ? "fork" : sideChatSourceID ? "side_chat" : result.parentID ? "subagent" : "fresh"
        void Database.runOutsideContext(() =>
          runInActiveInstanceActivityIfPresent(() =>
            dispatchLifecycleHook({
              name: "session.start",
              projectDir: result.directory,
              input: {
                sessionID: result.id,
                startKind,
                ...(result.parentID ? { parentSessionID: result.parentID } : {}),
                ...(forkSourceID
                  ? {
                      fork: {
                        sourceSessionID: forkSourceID,
                        ...(asString(fork?.boundaryMode) ? { boundaryMode: asString(fork?.boundaryMode) } : {}),
                        ...(asString(fork?.forkPointMessageID)
                          ? { forkPointMessageID: asString(fork?.forkPointMessageID) }
                          : {}),
                        ...(asString(fork?.isolation) ? { isolation: asString(fork?.isolation) } : {}),
                      },
                    }
                  : {}),
                ...(sideChatSourceID
                  ? {
                      sideChat: {
                        sourceSessionID: sideChatSourceID,
                        ...(asString(sideChat?.boundaryMode) ? { boundaryMode: asString(sideChat?.boundaryMode) } : {}),
                        ...(asString(sideChat?.forkPointMessageID)
                          ? { forkPointMessageID: asString(sideChat?.forkPointMessageID) }
                          : {}),
                      },
                    }
                  : {}),
              },
              output: {},
            }),
          ),
        ).catch((error) => {
          log.warn("session.start lifecycle hook failed", {
            sessionID: result.id,
            directory: result.directory,
            error: error instanceof Error ? error.message : String(error),
          })
        })
      }
    })
    Bus.publishOwnedInTransaction(Event.Created, { info: result })
    Bus.publishOwnedInTransaction(Event.Updated, { info: result })
    return result
  }

  /** Persist one exact prepared Session in its own transaction. */
  export function persistPreparedNext(result: Info, options?: { origin?: SessionCreationOrigin }): Info {
    return Database.immediateTransaction((db) =>
      persistPreparedNextInTransaction(db, result, undefined, undefined, options),
    )
  }

  export async function createNext(
    input: PrepareNextInput & { signal?: AbortSignal },
    existing?: (db: Database.TxOrDb) => Info | undefined,
  ) {
    input.signal?.throwIfAborted()
    const prepared = await prepareNext(input)
    return Database.immediateTransaction(db =>
      existing?.(db) ?? persistPreparedNextInTransaction(db, prepared, input.signal),
    )
  }
  export const lineageInProjectInTransaction = SessionOwnership.lineageInProjectInTransaction
  export const getRoot = SessionOwnership.getRoot
  export const readLiveInTransaction = config.readLiveInTransaction
  export const getInProject = tree.getInProject
  export const assertLineageInProject = SessionOwnership.assertLineageInProject
  export const get = SessionOwnership.get

  export const setTitleInTransaction = sessionMutations.setTitleInTransaction
  export const setTitle = sessionMutations.setTitle
  export const setArchived = sessionMutations.setArchived
  export const setPinned = sessionMutations.setPinned
  export const setPermission = sessionMutations.setPermission
  export const setSummary = sessionMutations.setSummary
  export const messages = sessionMutations.messages
  export const snapshotAssistantMessage = sessionMutations.snapshotAssistantMessage
  export const deleteExactTreeInProject = sessionMutations.deleteExactTreeInProject

  export const SecurityTransitionConflict = config.SecurityTransitionConflict
  export const ChildSessionConfigError = config.ChildSessionConfigError
  export const assertConfigurableRoot = config.assertConfigurableRoot
  export const mergeMetadataInTransaction = config.mergeMetadataInTransaction
  export const mergeMetadata = config.mergeMetadata
  export const prepareConfigOverlayMergeInProject = config.prepareConfigOverlayMergeInProject
  export const mergeConfigOverlayInProject = config.mergeConfigOverlayInProject
  export const replaceRootPromptProfile = config.replaceRootPromptProfile
  export const mergeConfigOverlay = config.mergeConfigOverlay
  export const listLiveRootSessionSkillMounts = config.listLiveRootSessionSkillMounts
  export const reconcileSessionSkillMountsInProject = config.reconcileSessionSkillMountsInProject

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
  export const SnapshotIncompleteToolError = SessionSnapshotIncompleteToolError

  export const importSnapshot = fn(
    z.object({
      schemaVersion: z.unknown().optional(),
      info: Info.superRefine(model.validateSessionWrite),
      messages: z.array(Message.WithParts).superRefine((messages, ctx) => {
        const seen = new Set<string>()
        const sessionIDSchema = Identifier.canonicalSchema("session")
        const messageIDSchema = Identifier.canonicalSchema("message")
        const partIDSchema = Identifier.canonicalSchema("part")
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
          if (info.copySources) {
            const localPartIDs = new Set(parts.map((part) => part.id))
            for (const [copyIndex, entry] of info.copySources.entries()) {
              if (!("partID" in entry)) continue
              if (!localPartIDs.has(entry.partID)) {
                ctx.addIssue({
                  code: "custom",
                  path: [index, "info", "copySources", copyIndex, "partID"],
                  message: `Copied Part ${entry.partID} does not belong to message ${info.id}`,
                })
              }
            }
          }
        }
      }),
      attachments: z.array(SessionSnapshotAttachment).optional(),
      artifacts: z.array(InteractiveArtifactRecord).optional(),
      artifactPins: z.array(SessionSnapshotArtifactPin).optional(),
    }).superRefine((snapshot, ctx) => {
      if (snapshot.info.metadata?.configOverlay !== undefined) {
        try {
          parseStoredOverlay(snapshot.info.metadata.configOverlay)
        } catch (error) {
          ctx.addIssue({
            code: "custom",
            path: ["info", "metadata", "configOverlay"],
            message: error instanceof Error ? error.message : "Invalid stored session configOverlay",
          })
        }
      }
      if (snapshot.artifactPins) {
        const seenPins = new Set<string>()
        for (const [index, pin] of snapshot.artifactPins.entries()) {
          if (seenPins.has(pin.entryID)) {
            ctx.addIssue({
              code: "custom",
              path: ["artifactPins", index, "entryID"],
              message: `Duplicate artifact pin entryID in session snapshot: ${pin.entryID}`,
            })
          }
          seenPins.add(pin.entryID)
        }
      }
      const localMessageIDs = new Set(snapshot.messages.map(({ info }) => info.id))
      const localArtifactsByID = new Map(
        (snapshot.artifacts ?? []).map((artifact) => [artifact.id, artifact]),
      )
      for (const [index, { info, parts }] of snapshot.messages.entries()) {
        if (info.sessionID !== snapshot.info.id) {
          ctx.addIssue({
            code: "custom",
            path: ["messages", index, "info", "sessionID"],
            message: `Message ${info.id} does not belong to snapshot Session ${snapshot.info.id}`,
          })
        }
        const violation = validateSessionMessageRole({
          sessionID: snapshot.info.id,
          kind: snapshot.info.kind,
          parentID: snapshot.info.parentID,
          role: info.role,
          author: info.author,
        })
        if (violation) {
          ctx.addIssue({
            code: "custom",
            path: ["messages", index, "info", "role"],
            message: violation,
          })
        }
        for (const [partIndex, part] of parts.entries()) {
          if (part.type !== "tool" || part.state.status !== "completed") continue
          if (part.state.attachments) {
            for (const [attIndex, attachment] of part.state.attachments.entries()) {
              if (attachment.sessionID !== snapshot.info.id) {
                ctx.addIssue({
                  code: "custom",
                  path: ["messages", index, "parts", partIndex, "state", "attachments", attIndex, "sessionID"],
                  message: `Tool attachment ${attachment.id} does not belong to snapshot Session ${snapshot.info.id}`,
                })
              }
              if (attachment.messageID !== info.id) {
                ctx.addIssue({
                  code: "custom",
                  path: ["messages", index, "parts", partIndex, "state", "attachments", attIndex, "messageID"],
                  message: `Tool attachment ${attachment.id} does not belong to Message ${info.id}`,
                })
              }
            }
          }
          if (part.tool === "publish_interactive_artifact" || part.tool === "work_artifact_deliver") {
            const checkArtifactOwner = (artifactID: string, path: (string | number)[]) => {
              const record = localArtifactsByID.get(artifactID)
              if (!record || record.sessionID !== snapshot.info.id || record.messageID !== info.id) {
                ctx.addIssue({
                  code: "custom",
                  path,
                  message: `Tool ${part.tool} references Interactive Artifact ${artifactID} outside Message ${info.id}`,
                })
              }
            }
            if (typeof part.state.metadata?.artifactID === "string") {
              checkArtifactOwner(part.state.metadata.artifactID, [
                "messages",
                index,
                "parts",
                partIndex,
                "state",
                "metadata",
                "artifactID",
              ])
            }
            if (typeof part.state.output === "string" && part.state.output.trim().startsWith("{")) {
              try {
                const parsed = JSON.parse(part.state.output) as Record<string, unknown>
                if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && typeof parsed.artifactID === "string") {
                  checkArtifactOwner(parsed.artifactID, ["messages", index, "parts", partIndex, "state", "output"])
                }
              } catch {
                // Non-JSON historical tool outputs are allowed.
              }
            }
          }
          if (part.tool === "capability_search" && part.state.metadata) {
            const rawReceipt = part.state.metadata[CAPABILITY_REVEAL_RECEIPT_METADATA_KEY]
            if (rawReceipt !== undefined) {
              const parsed = CapabilityRevealReceiptV3.safeParse(rawReceipt)
              if (parsed.success && !localMessageIDs.has(parsed.data.occurrence_id)) {
                ctx.addIssue({
                  code: "custom",
                  path: ["messages", index, "parts", partIndex, "state", "metadata", CAPABILITY_REVEAL_RECEIPT_METADATA_KEY],
                  message: `Capability reveal receipt references occurrence ${parsed.data.occurrence_id} outside snapshot Session ${snapshot.info.id}`,
                })
              }
            }
          }
        }
      }
    }),
    async (input) => {
      assertSupportedSnapshotSchemaVersion(input.schemaVersion)
      const generation = Instance.projectGeneration
      if (input.info.projectID !== Instance.project.id) {
        throw new HostProcessingFaultError(`Session snapshot ${input.info.id} conflicts with Project directory or replay ownership`)
      }
      await materializeSnapshotAttachments({ ...input, projectID: input.info.projectID }, (publish, attachmentSizes) => mutations.withExternalMutationTransaction(input.info.id, (db) => {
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
          let persistedInfo = input.info
          if (persistedInfo.kind === "mission") {
            const rawMission = persistedInfo.metadata?.mission
            const missionMeta =
              rawMission && typeof rawMission === "object" && !Array.isArray(rawMission)
                ? (rawMission as Record<string, unknown>)
                : undefined
            if (missionMeta && missionMeta.draftCreation !== undefined && missionMeta.pendingPrompt === undefined) {
              const hasDispatchedUserMessage = input.messages.some((message) => message.info.role === "user")
              if (!hasDispatchedUserMessage) {
                throw new HostProcessingFaultError(
                  `Session snapshot ${id} has a consumed Mission draft without dispatched user message evidence`,
                )
              }
              if (missionMeta.draftDispatched === undefined) {
                const draftCreation =
                  missionMeta.draftCreation &&
                  typeof missionMeta.draftCreation === "object" &&
                  !Array.isArray(missionMeta.draftCreation)
                    ? (missionMeta.draftCreation as { requestID?: unknown })
                    : undefined
                const fallbackRequestID =
                  typeof draftCreation?.requestID === "string" && draftCreation.requestID.trim().length > 0
                    ? draftCreation.requestID
                    : undefined
                if (fallbackRequestID) {
                  persistedInfo = {
                    ...persistedInfo,
                    metadata: {
                      ...persistedInfo.metadata,
                      mission: {
                        ...missionMeta,
                        draftDispatched: {
                          version: 1,
                          requestID: fallbackRequestID,
                        },
                      },
                    },
                  }
                }
              }
            }
          }
          persistPreparedNextInTransaction(db, persistedInfo, undefined, undefined, { origin: "import" })
        }

        for (const msg of input.messages) {
          if (msg.info.sessionID !== id) {
            throw new HostProcessingFaultError(`Message ${msg.info.id} does not belong to snapshot Session ${id}`)
          }
          bundle.writeMessageContent(db, msg, {
            publish: false,
            snapshot: true,
            snapshotAttachmentSizes: attachmentSizes,
          })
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
        for (const artifact of input.artifacts ?? []) {
          insertInteractiveArtifactInTransaction(db, artifact, { knownAttachmentSizes: attachmentSizes })
        }
        if (input.artifactPins && input.artifactPins.length > 0) {
          ArtifactSpace.restoreSessionPinsInTransaction(db, {
            projectID: input.info.projectID,
            sessionID: id,
            pins: input.artifactPins,
          })
        }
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
