import * as commits from "./assistant-commits"
import { assertSynchronousResult } from "@/storage/db-lifecycle"
import { type SyncResult, assertPartOwner, withMutationTransaction } from "./tool-result-writes"
import { assertMessageOwner, upsertMessageRow, updatePartRow } from "./message-row-writers"
import * as writers from "./message-row-writers"
import { Bus } from "@/bus"
import z from "zod"
import { Identifier } from "../id/id"
import { Database, NotFoundError, asc, eq } from "../storage/db"
import { SessionTable, MessageTable, PartTable, ToolPartRequestTable } from "./session.sql"
import { compareTimelineText, requireTimelineEntityOrderKey } from "@/timeline/order"
import { Message } from "./message"
import { MessageStore } from "./message-store"
import { SessionRuntimeContext } from "./runtime-context"
import { SessionControl } from "./control"
import { ProjectMemory } from "@/memory/project-memory"
import type { CopiedToolFacts } from "./tool-part-facts"
import { assertSessionDeletionAdmissionInTransaction } from "./deletion-cleanup"
import * as tree from "./session-tree"
import * as mutations from "./message-mutations"
import * as config from "./session-config"
export function touchInTransaction(db: Database.TxOrDb, sessionID: string) {
  Database.requireActiveTransaction("Session.touchInTransaction")
  assertSessionDeletionAdmissionInTransaction(db, sessionID)
  const row = db
    .update(SessionTable)
    .set({ time_updated: Date.now() })
    .where(eq(SessionTable.id, sessionID))
    .returning()
    .get()
  if (!row) throw new NotFoundError({ message: `Session not found: ${sessionID}` })
  Bus.publishOwnedInTransaction(config.Event.Updated, { info: tree.fromRow(row) })
}

/**
 * Persist one logical message atomically.
 *
 * The message row itself must exist before parts can reference it, but
 * publishing `message.updated` before the parts are durable creates an
 * observable split-brain: listeners can see a header-only message and miss
 * the authored text if the process dies mid-write. We therefore:
 *   1. save the message row silently as the foreign-key target,
 *   2. queue the first-write `message.created` event when applicable,
 *   3. queue the visible `message.updated` event in the same transaction,
 *   4. write every part in that same transaction,
 *   5. write any message-owned control records in the same transaction,
 *   6. merge any related session metadata facts in the same transaction,
 *   7. optionally touch the owning session before commit.
 *
 * Because the bus effects drain only after the transaction commits, any
 * observer that sees `message.created`, `message.updated`, or
 * `message.part.updated` is guaranteed to read the fully durable message
 * bundle from SQLite.
 */
const PersistMessageInput = Message.WithParts.extend({
  controls: z.array(SessionControl.CreateInput).optional(),
  metadataPatches: z.array(config.MetadataPatchInput).optional(),
  touchSessionID: Identifier.schema("session").optional(),
})
export type PersistMessageInput = z.infer<typeof PersistMessageInput>

function initialMessageForPartWrite(info: Message.Info): Message.Info {
  if (info.role !== "assistant" || info.time.completed === undefined) return info
  const { completed: _completed, ...time } = info.time
  const {
    finish: _finish,
    error: _error,
    failureOccurrence: _failureOccurrence,
    convergenceFailure: _convergenceFailure,
    observationFailures: _observationFailures,
    ...assistant
  } = info
  return { ...assistant, time }
}

function snapshotPartTimes(
  db: Database.TxOrDb,
  info: Message.Info,
  parts: readonly Message.Part[],
  storedCreated: number | undefined,
  copied?: ReadonlyMap<string, number>,
) {
  const times = new Map<string, number>()
  if (storedCreated !== undefined) {
    const stored = db.select({ id: PartTable.id, time: PartTable.time_created })
      .from(PartTable).where(eq(PartTable.message_id, info.id))
      .orderBy(asc(PartTable.time_created), asc(PartTable.id)).all()
    if (info.role === "user" && (stored.length !== parts.length || stored.some((row, i) => row.id !== parts[i].id))) {
      throw new mutations.ImmutableContentError(
        `Snapshot conflicts with user Message ${info.id} part membership`,
        "immutable_message",
      )
    }
    for (const row of stored) times.set(row.id, row.time)
    if (parts.some(part => part.type === "tool")) {
      const tools = db.select({ id: ToolPartRequestTable.id, time: ToolPartRequestTable.time_created })
        .from(ToolPartRequestTable).where(eq(ToolPartRequestTable.message_id, info.id)).all()
      for (const row of tools) times.set(row.id, row.time)
    }
  }

  // The reader merges ordinary and tool rows by (time_created, id). A descending
  // ID needs one millisecond of separation. Reserve that space before each anchor.
  const step = (i: number) => (i > 0 && compareTimelineText(parts[i - 1].id, parts[i].id) >= 0 ? 1 : 0)
  const conflict = (id: string) => new mutations.ImmutableContentError(
    `Snapshot Message ${info.id} has an invalid or conflicting orderKey for Part ${id}`,
  )
  let latest = Number.MAX_SAFE_INTEGER
  for (let i = parts.length - 1; i >= 0; i--) {
    const { id, orderKey } = parts[i]
    let keyed: number | undefined
    if (orderKey !== undefined) {
      try {
        keyed = requireTimelineEntityOrderKey(orderKey, "part", id).timeCreated
      } catch {
        throw conflict(id)
      }
    }
    const stored = times.get(id)
    const copiedTime = copied?.get(id)
    const anchor = keyed ?? copiedTime ?? stored
    if (anchor !== undefined) {
      if (
        !Number.isSafeInteger(anchor) || anchor < 1 || anchor > latest ||
        (stored !== undefined && stored !== anchor) || (copiedTime !== undefined && copiedTime !== anchor)
      ) throw conflict(id)
      times.set(id, anchor)
      latest = anchor
    }
    latest -= step(i)
    if (latest < 1) throw conflict(id)
  }

  // Use message creation for an unkeyed prefix, bounded by the first anchor.
  let time = Math.min(storedCreated ?? info.time.created, latest)
  for (const [i, part] of parts.entries()) {
    time = times.get(part.id) ?? time + step(i)
    times.set(part.id, time)
  }
  return times
}

/**
 * A new bundle needs a parent row before its parts. An existing assistant
 * needs its last streamed values before completion freezes those parts.
 * Late tool sources and checkpoints still require their own commit owners.
 */
export function writeMessageContent(
  db: Database.TxOrDb,
  { info, parts }: Pick<PersistMessageInput, "info" | "parts">,
  options: {
    publish: boolean
    beforeVisibilityEffects?: (createdAt: number) => void
    snapshot?: boolean
    snapshotAttachmentSizes?: ReadonlyMap<string, number>
    copiedTools?: ReadonlyMap<string, CopiedToolFacts>
    copiedPartTimes?: ReadonlyMap<string, number>
  },
) {
  const existing = db.select({ sessionID: MessageTable.session_id, createdAt: MessageTable.time_created })
    .from(MessageTable).where(eq(MessageTable.id, info.id)).get()
  assertMessageOwner(info, existing)
  const partTimes = options.snapshot
    ? snapshotPartTimes(db, info, parts, existing?.createdAt, options.copiedPartTimes)
    : options.copiedPartTimes
  const writtenParts: Message.Part[] = []
  const write = (part: Message.Part) => {
    assertPartOwner(info, part)
    const written = updatePartRow(
      part,
      {
        publish: false,
        snapshot: options.snapshot,
        snapshotAttachmentSizes: options.snapshotAttachmentSizes,
        copiedTool: options.copiedTools?.get(part.id),
        copiedPartTime: partTimes?.get(part.id),
      },
      db,
    )
    if (written.wrotePart && options.publish) writtenParts.push(written.outputPart)
  }
  const completing = existing && info.role === "assistant" && info.time.completed !== undefined
  const streamFirst = (part: Message.Part) => completing && (part.type === "text" || part.type === "reasoning")
  if (completing) for (const part of parts) if (streamFirst(part)) write(part)

  const initial = existing ? info : initialMessageForPartWrite(info)
  if (existing) {
    assertSynchronousResult(options.beforeVisibilityEffects?.(existing.createdAt), "Session.beforeVisibilityEffects")
  }
  const stored = upsertMessageRow(initial, {
    publishCreated: false,
    publishUpdated: existing && options.publish ? "changed" : false,
    preserveCreated: options.snapshot || options.copiedTools !== undefined,
    snapshot: options.snapshot,
  })
  const visible = initial === info ? stored : MessageStore.messageWithPersistedCreated(info, stored.time.created)
  if (!existing && options.publish) {
    assertSynchronousResult(options.beforeVisibilityEffects?.(visible.time.created), "Session.beforeVisibilityEffects")
    Bus.publishOwnedInTransaction(Message.Event.Created, { info: visible })
  }
  const context = !existing && options.publish
    ? SessionRuntimeContext.buildUserMessagePartsInTransaction(db, { info: visible, parts })
    : []
  const historical = options.snapshot || options.copiedTools !== undefined
  for (const part of parts) {
    if (!streamFirst(part) && !(historical && part.type === "compaction")) write(part)
  }
  for (const part of context) write(part)
  if (initial !== info) upsertMessageRow(info, { publishCreated: false, publishUpdated: false })
  if (historical) for (const part of parts) {
    if (part.type !== "compaction") continue
    if (info.role !== "assistant") throw new mutations.ImmutableContentError("Checkpoint requires a summary assistant")
    commits.writeCheckpoint(db, { info, part }, false, {
      snapshot: options.snapshot,
      copiedPartTime: partTimes?.get(part.id),
    })
  }
  if (options.publish) {
    if (!existing) Bus.publishOwnedInTransaction(Message.Event.Updated, { info: visible })
    for (const part of writtenParts) {
      Bus.publishOwnedInTransaction(Message.Event.PartUpdated, {
        orderKey: visible.orderKey, part: part as Message.VisiblePart,
      })
    }
    if (!existing) ProjectMemory.captureMessageInTransaction(db, { info: visible, parts })
  }
}

function persistMessageBundleRows(
  db: Database.TxOrDb,
  input: PersistMessageInput,
  beforeVisibilityEffects?: (createdAt: number) => void,
  preflightBundle?: () => void,
) {
  for (const control of input.controls ?? []) {
    if (control.sessionID !== input.info.sessionID) {
      throw new Error(
        `Message-owned session control ${control.kind} targets ${control.sessionID}, not message session ${input.info.sessionID}`,
      )
    }
  }
  // Let the caller report its exact admission boundary before the shared
  // deletion fence. Both guards run before the bundle is persisted.
  assertSynchronousResult(preflightBundle?.(), "Session.preflightBundle")
  assertSessionDeletionAdmissionInTransaction(db, input.info.sessionID)
  writeMessageContent(db, input, { publish: true, beforeVisibilityEffects })
  for (const control of input.controls ?? []) SessionControl.createInTransaction(db, control)
  for (const patch of input.metadataPatches ?? []) config.mergeMetadataInTransaction(db, patch)
  if (input.touchSessionID) touchInTransaction(db, input.touchSessionID)
}

export async function persistMessage(input: PersistMessageInput) {
  return persistMessageWithCommit(input, () => undefined)
}

/** Return the Session that durably owns one globally unique Message occurrence. */
export function messageOccurrenceSessionID(messageID: string): string | undefined {
  const id = Identifier.schema("message").parse(messageID)
  return Database.use((db) =>
    db.select({ sessionID: MessageTable.session_id }).from(MessageTable).where(eq(MessageTable.id, id)).get(),
  )?.sessionID
}

/** Call from the writer transaction before inserting the claimed Message. */
export function assertMessageOccurrenceUnclaimed(input: { sessionID: string; messageID: string }) {
  const existingSessionID = messageOccurrenceSessionID(input.messageID)
  if (existingSessionID) {
    throw new writers.MessageOccurrenceClaimConflictError(input.sessionID, input.messageID, existingSessionID)
  }
}

/** Claim an input occurrence and publish its dependent execution Message in
 * one cross-process writer transaction. A losing peer can therefore always
 * join a complete durable execution graph; it never observes the claimed
 * input without the assistant/Tool owner that owes the effect. */
export async function persistClaimedMessagePair<Result = void>(input: {
  claim: PersistMessageInput
  dependent: PersistMessageInput
  commit?: () => SyncResult<Result>
}) {
  const claim = PersistMessageInput.parse(input.claim)
  const dependent = PersistMessageInput.parse(input.dependent)
  if (claim.info.sessionID !== dependent.info.sessionID) {
    throw new Error(`Claimed Message pair crosses Sessions ${claim.info.sessionID} and ${dependent.info.sessionID}`)
  }
  Database.immediateTransaction(db => {
    assertMessageOccurrenceUnclaimed({ sessionID: claim.info.sessionID, messageID: claim.info.id })
    persistMessageBundleRows(db, claim)
    persistMessageBundleRows(db, dependent)
    assertSynchronousResult(input.commit?.(), "Session.persistClaimedMessagePair")
  })
}

/**
 * Persist a message bundle and one synchronous owner commit in the same
 * SQLite transaction. The callback is for durable facts whose validity is
 * defined by the exact message/Part set, such as a projected-worker Turn
 * descriptor and its dispatch lineage. It must not perform asynchronous
 * work or publish process-local runtime state. `beforeVisibilityEffects`
 * may only register post-commit effects that must run before the Message
 * publication effects registered by this bundle.
 */
export async function persistMessageWithCommit<Commit, Visibility = void, Preflight = void>(
  input: PersistMessageInput,
  commit: () => SyncResult<Commit>,
  beforeVisibilityEffects?: (createdAt: number) => SyncResult<Visibility>,
  preflightBundle?: () => SyncResult<Preflight>,
) {
  const persisted = persistMessageWithCommitInTransaction<Commit, Visibility, Preflight>(
    input, commit, beforeVisibilityEffects, preflightBundle,
  )
  return persisted.complete()
}

export function persistMessageWithCommitInTransaction<Commit, Visibility = void, Preflight = void>(
  input: PersistMessageInput,
  commit: () => SyncResult<Commit>,
  beforeVisibilityEffects?: (createdAt: number) => SyncResult<Visibility>,
  preflightBundle?: () => SyncResult<Preflight>,
) {
  const parsed = PersistMessageInput.parse(input)
  withMutationTransaction(db => {
    persistMessageBundleRows(db, parsed, beforeVisibilityEffects, preflightBundle)
    assertSynchronousResult(commit(), "Session.persistMessageWithCommitInTransaction")
  })
  const { sessionID, id: messageID } = parsed.info
  return {
    async complete() {
      const { info, parts } = await MessageStore.get({ sessionID, messageID })
      return { info: MessageStore.messageWithPersistedCreated(info, info.time.created), parts }
    },
  }
}
