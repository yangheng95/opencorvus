import { assertSynchronousResult } from "@/storage/db-lifecycle"
import * as toolWrites from "./tool-result-writes"
import {
  type SyncResult,
  assertPartOwner,
  assertMutationOwner,
  withMutationTransaction,
} from "./tool-result-writes"
import { upsertMessageRow, updatePartRow, assertCheckpointMutable, assertSideChatInheritedMutable, assertTaskRootMessageMutable } from "./message-row-writers"
import { Bus } from "@/bus"
import z from "zod"
import { Identifier } from "../id/id"
import { Database, NotFoundError, eq, and, sql } from "../storage/db"
import { MessageTable, PartTable, SessionTable, ToolPartRequestTable } from "./session.sql"
import { Message } from "./message"
import { MessageStore } from "./message-store"
import { fn } from "@opencorvus-ai/util/fn"
import * as SessionRolloutMemory from "@/memory/rollout-summary-facts"
import { timelineMessageOrderKey } from "@/timeline/order"
import * as PartStorage from "./part-storage"
import { HostProcessingFaultError } from "@/llm/host-fault"
import { ArtifactSpace } from "@/artifact-space"
import { assertSessionDeletionAdmissionInTransaction } from "./deletion-cleanup"
import { ArchivedSessionMutationError } from "./archive-target"
import { ImmutableContentError, withExternalMutationTransaction, withoutProcessorWrites } from "./message-mutations"
import { SessionSummary } from "./summary"

export const removeMessage = fn(
  z.object({
    sessionID: Identifier.schema("session"),
    messageID: Identifier.schema("message"),
  }),
  async (input) => {
    // CASCADE delete handles parts automatically
    let removedRole: string | undefined
    withExternalMutationTransaction(input.sessionID, (db) => {
      assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
      const sessionOwner = db
        .select({
          projectID: SessionTable.project_id,
          directory: SessionTable.directory,
          timeArchived: SessionTable.time_archived,
        })
        .from(SessionTable)
        .where(eq(SessionTable.id, input.sessionID))
        .get()
      if (!sessionOwner) throw new NotFoundError({ message: `Session not found: ${input.sessionID}` })
      if (sessionOwner.timeArchived !== null) {
        throw new ArchivedSessionMutationError({
          sessionID: input.sessionID,
          archivedAt: sessionOwner.timeArchived,
          message: `Session ${input.sessionID} is archived and cannot delete messages until restored`,
        })
      }
      const current = db
        .select({ data: MessageTable.data, timeCreated: MessageTable.time_created })
        .from(MessageTable)
        .where(and(eq(MessageTable.id, input.messageID), eq(MessageTable.session_id, input.sessionID)))
        .get()
      if (!current) throw new NotFoundError({ message: `Message not found: ${input.messageID}` })
      assertTaskRootMessageMutable(db, input.messageID)
      assertCheckpointMutable(db, input)
      assertSideChatInheritedMutable(db, input)
      const info = MessageStore.messageWithPersistedCreated(
        { ...current.data, id: input.messageID, sessionID: input.sessionID } as Message.Info,
        current.timeCreated,
      )
      if (info.role === "assistant" && info.time.completed !== undefined) {
        throw new ImmutableContentError(
          `Message ${input.messageID} is immutable after assistant completion`,
          "immutable_message",
        )
      }
      removedRole = info.role
      SessionRolloutMemory.invalidateConversation(db, input.sessionID)
      ArtifactSpace.notifyRemovedForMessageInTransaction(db, input.messageID)
      const removed = db
        .delete(MessageTable)
        .where(and(eq(MessageTable.id, input.messageID), eq(MessageTable.session_id, input.sessionID)))
        .returning({ id: MessageTable.id })
        .get()
      if (!removed) throw new NotFoundError({ message: `Message not found: ${input.messageID}` })
      Bus.publishProjectOwnedInTransaction(
        Message.Event.Removed,
        {
          sessionID: input.sessionID,
          messageID: input.messageID,
          info,
        },
        sessionOwner,
      )
    })
    if (removedRole === "assistant") {
      await SessionSummary.summarize({ sessionID: input.sessionID, persistEmpty: true })
    }
    return input.messageID
  },
)

export function removePartInTransaction(
  db: Database.TxOrDb,
  input: { sessionID: string; messageID: string; partID: string },
) {
  Database.requireActiveTransaction("removePartInTransaction")
  assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
  const sessionArchive = db
    .select({ timeArchived: SessionTable.time_archived })
    .from(SessionTable)
    .where(eq(SessionTable.id, input.sessionID))
    .get()
  if (sessionArchive && sessionArchive.timeArchived !== null) {
    throw new ArchivedSessionMutationError({
      sessionID: input.sessionID,
      archivedAt: sessionArchive.timeArchived,
      message: `Session ${input.sessionID} is archived and cannot delete parts until restored`,
    })
  }
  assertMutationOwner(db, input.sessionID, true)
  const target = db.select({
    partID: PartTable.id,
    toolID: ToolPartRequestTable.id,
    messageRole: sql<string | null>`json_extract(${MessageTable.data}, '$.role')`,
    messageCompleted: sql<number | null>`json_extract(${MessageTable.data}, '$.time.completed')`,
  })
    .from(MessageTable)
    .leftJoin(PartTable, and(eq(PartTable.id, input.partID), eq(PartTable.message_id, MessageTable.id)))
    .leftJoin(ToolPartRequestTable, and(
      eq(ToolPartRequestTable.id, input.partID), eq(ToolPartRequestTable.message_id, MessageTable.id),
    ))
    .where(and(eq(MessageTable.id, input.messageID), eq(MessageTable.session_id, input.sessionID))).get()
  if (!target) throw new NotFoundError({ message: `Message not found: ${input.messageID}` })
  if (!target.partID && !target.toolID) throw new NotFoundError({ message: `Part not found: ${input.partID}` })
  assertTaskRootMessageMutable(db, input.messageID)
  assertCheckpointMutable(db, input)
  assertSideChatInheritedMutable(db, input)
  if (target.messageRole === "assistant" && target.messageCompleted !== null && target.messageCompleted !== undefined) {
    throw new ImmutableContentError(`Part ${input.partID} is immutable after assistant completion`)
  }
  if (target.toolID) throw new ImmutableContentError(`Tool request Part ${input.partID} is immutable`, "immutable_tool_request")
  const removed = db.delete(PartTable)
    .where(and(eq(PartTable.id, input.partID), eq(PartTable.message_id, input.messageID)))
    .returning({
      type: sql<string>`json_extract(${PartTable.data}, '$.type')`,
      url: sql<string | null>`json_extract(${PartTable.data}, '$.url')`,
    })
    .get()
  const partType = removed?.type
  if (!partType) throw new HostProcessingFaultError(`Removed Part ${input.partID} is missing its persisted type`)
  if (partType === "interactive-artifact") ArtifactSpace.syncMessageInTransaction(db, input.messageID)
  if (partType === "file") {
    ArtifactSpace.removeSessionFilePartInTransaction(db, {
      messageID: input.messageID,
      partID: input.partID,
      url: removed.url,
    })
  }
  const sessionOwner = db
    .select({ projectID: SessionTable.project_id, directory: SessionTable.directory })
    .from(SessionTable)
    .where(eq(SessionTable.id, input.sessionID))
    .get()
  if (!sessionOwner) throw new NotFoundError({ message: `Session not found: ${input.sessionID}` })
  SessionRolloutMemory.invalidateConversation(db, input.sessionID)
  Bus.publishProjectOwnedInTransaction(
    Message.Event.PartRemoved,
    {
      sessionID: input.sessionID,
      messageID: input.messageID,
      partID: input.partID,
      partType,
    },
    sessionOwner,
  )
  return partType
}

export const removePart = fn(
  z.object({
    sessionID: Identifier.schema("session"),
    messageID: Identifier.schema("message"),
    partID: Identifier.schema("part"),
  }),
  async (input) => {
    let removedPartType: string | undefined
    withExternalMutationTransaction(input.sessionID, (db) => {
      removedPartType = removePartInTransaction(db, input)
    })
    if (removedPartType === "patch" || removedPartType === "step-start" || removedPartType === "step-finish") {
      await SessionSummary.summarize({ sessionID: input.sessionID, persistEmpty: true })
    }
    return input.partID
  },
)

const UpdatePartInput = Message.Part

export const InlineBase64InPartError = PartStorage.InlineBase64InPartError
export type InlineBase64InPartError = PartStorage.InlineBase64InPartError

export const appendToolProgress = toolWrites.appendToolProgress
export const appendToolProgressWithCommit = toolWrites.appendToolProgressWithCommit
export const writePartInTransaction = toolWrites.writePartInTransaction
export const persistMessageSources = toolWrites.persistMessageSources
export const persistCompletedToolResult = toolWrites.persistCompletedToolResult

/** Atomically publish one Part update and its parent Message update while a
 * caller-owned durable fence is valid. `beforeWrite` validates the exact
 * owner inside the writer transaction; `afterWrite` may consume that owner
 * only after both Session facts have been accepted by their canonical
 * writers. */
export function updateMessageAndPartWithCommit<Before, After = void>(
  input: { info: Message.Info; part: Message.Part; extraParts?: readonly Message.Part[] },
  beforeWrite: (db: Database.TxOrDb) => SyncResult<Before>,
  afterWrite?: (db: Database.TxOrDb) => SyncResult<After>,
): { info: Message.VisibleInfo; part: Message.Part; extraParts: Message.Part[] } {
  const info = Message.Info.parse(input.info)
  const part = Message.Part.parse(input.part)
  const extraParts = (input.extraParts ?? []).map((extra) => Message.Part.parse(extra))
  assertPartOwner(info, part)
  for (const extra of extraParts) assertPartOwner(info, extra)
  let persistedInfo!: Message.VisibleInfo
  let persistedPart!: Message.Part
  const persistedExtraParts: Message.Part[] = []
  withMutationTransaction((db) => {
    assertSynchronousResult(beforeWrite(db), "Session.beforeWrite")
    persistedPart = writePartInTransaction(db, part, { publish: true }).outputPart
    for (const extra of extraParts) {
      persistedExtraParts.push(writePartInTransaction(db, extra, { publish: true }).outputPart)
    }
    persistedInfo = upsertMessageRow(info, { publishCreated: true, publishUpdated: true })
    assertSynchronousResult(afterWrite?.(db), "Session.afterWrite")
  })
  return { info: persistedInfo, part: persistedPart, extraParts: persistedExtraParts }
}

async function updatePartImpl(part: Message.Part, signal?: AbortSignal, external = false) {
  signal?.throwIfAborted()
  const publishAfterCommit = Database.hasActiveTransaction()
  const { outputPart, wrotePart } = updatePartRow(part, { publish: true, external })
  // SSE (Server-Sent Events) stream deltas depend on the part-created
  // event already being visible to live subscribers. Outside an existing
  // DB transaction, publish and await that event before callers emit
  // message.part.delta. Inside a transaction, keep the post-commit effect
  // boundary so observers never see uncommitted parts.
  if (wrotePart && !publishAfterCommit) {
    const messageOrderKey = timelineMessageOrderKey({
      info: {
        id: outputPart.messageID,
        time: {
          created: Database.use((db) => {
            const row = db
              .select({ timeCreated: MessageTable.time_created })
              .from(MessageTable)
              .where(
                and(eq(MessageTable.id, outputPart.messageID), eq(MessageTable.session_id, outputPart.sessionID)),
              )
              .get()
            if (!row) throw new NotFoundError({ message: `Message not found: ${outputPart.messageID}` })
            return row.timeCreated
          }),
        },
      },
    })
    await withoutProcessorWrites(() =>
      Bus.publish(
        Message.Event.PartUpdated,
        {
          orderKey: messageOrderKey,
          part: outputPart as Message.VisiblePart,
        },
        { signal },
      ),
    )
  }
  signal?.throwIfAborted()
  return outputPart
}

export const editPart = fn(UpdatePartInput, async part => updatePartImpl(part, undefined, true))
// Tool execution and recovery write their own outcomes, including under a
// locally owned turn. Ordinary edits use the external mutation fence.
export const updatePart = fn(UpdatePartInput, async part => updatePartImpl(part, undefined, part.type !== "tool"))

/** Persist and publish one streamed Part under its physical activity owner. */
export function updatePartWithSignal(signal: AbortSignal, part: Message.Part): Promise<Message.Part> {
  return updatePartImpl(UpdatePartInput.parse(part), signal)
}

// Deltas remain ephemeral live transport. The processor owns their content
// accumulator and checkpoints full text through the existing Part writer
// on its bounded streamed-Part cadence and at natural/failure boundaries.
// Each delta carries the producer's complete field value so a subscriber
// can resume across an unpersisted prefix. CLI and ACP consume the original
// fragment; no additional text store or per-token transaction is needed.
const UpdatePartDeltaInput = Message.Event.PartDelta.properties

async function updatePartDeltaImpl(input: z.output<typeof UpdatePartDeltaInput>, signal?: AbortSignal) {
  signal?.throwIfAborted()
  await Bus.publish(Message.Event.PartDelta, input, { signal })
  signal?.throwIfAborted()
}

export const updatePartDelta = fn(UpdatePartDeltaInput, async (input) => updatePartDeltaImpl(input))

/** Publish one ephemeral streamed delta under its physical activity owner. */
export function updatePartDeltaWithSignal(
  signal: AbortSignal,
  input: z.output<typeof UpdatePartDeltaInput>,
): Promise<void> {
  return updatePartDeltaImpl(UpdatePartDeltaInput.parse(input), signal)
}
