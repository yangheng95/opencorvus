import { Log } from "@/util/log"
import { Bus } from "@/bus"
import { isDeepStrictEqual } from "node:util"
import {
  Database,
  NotFoundError,
  eq,
  and,
  desc,
  sql,
} from "../storage/db"
import {
  MessageTable,
  PartTable,
  ProviderActivityRequestTable,
  SessionTable,
  ToolPartRequestTable,
  ToolPartOutcomeTable,
  type PartData,
} from "./session.sql"
import { ArchivedSessionMutationError } from "./archive-target"
import { Message } from "./message"
import { settleMcpAppsInTransaction } from "@/interactive-artifact/persist"
import { settleCompletedReply, assistantAcceptsInputSql } from "./completed-reply"
import {
  REPEAT_CALL_GUARD_METADATA_KEY,
  SessionEventLog,
  parseRepeatCallGuardTelemetry,
} from "./event-log"
import { MessageStore } from "./message-store"
import { PermissionAuthority } from "@/permission/authority"
import { SessionRuntimeContext } from "./runtime-context"
import { requireTimelineEntityOrderKey, timelineMessageOrderKey, timelinePartOrderKey } from "@/timeline/order"
import * as PartStorage from "./part-storage"
import { ConversationHistory } from "@/memory/conversation-history"
import { ArtifactSpace } from "@/artifact-space"
import { HostProcessingFaultError } from "@/llm/host-fault"
import {
  type CopiedToolFacts,
  canonicalToolPartTimeCreated,
  equivalentToolOutcome,
  insertCopiedProgress,
  reconcileToolRequestFact,
  projectToolPartInTransaction,
  toolOutcomeData,
  toolRequestData,
} from "./tool-part-facts"
import {
  assertTaskRootAssistantActivationFenceInTransaction,
} from "@/engine/task-root-fact-store"
import { EngineTaskRootIngressTable } from "@/engine/engine.sql"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { normalizeToolResult } from "./tool-result-normalization"
import { completedToolExecutionResult, toolOutcomePartIdentity } from "./tool-outcome-facts"
import { assertSessionDeletionAdmissionInTransaction } from "./deletion-cleanup"
import * as mutations from "./message-mutations"

const log = Log.create({ service: "session.message-writer" })
const { withMutationTransaction, assertMutationOwner, ImmutableContentError } = mutations

function jsonEquivalent(left: unknown, right: unknown) {
  return isDeepStrictEqual(JSON.parse(JSON.stringify(left)), JSON.parse(JSON.stringify(right)))
}

/** Compute the next append time under the caller's writer. A receipt can
 * bind its Message, Parts and owner metadata to the same instant. */
export function nextMessageCreatedInTransaction(db: Database.TxOrDb, sessionID: string, requested: number) {
  Database.requireActiveTransaction("Session.nextMessageCreatedInTransaction")
  const latest = db
    .select({ timeCreated: MessageTable.time_created })
    .from(MessageTable)
    .where(eq(MessageTable.session_id, sessionID))
    .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
    .limit(1)
    .get()
  return latest ? Math.max(requested, latest.timeCreated + 1) : requested
}

// Upload IDs can predate their captions. With (time_created, id) ordering,
// a prior row needs one extra millisecond only if its ID would sort last.
// Rows before the time floor already satisfy that constraint.
function nextUserPartCreated(db: Database.TxOrDb, messageID: string, id: string, time: number) {
  return db.get<{ created: number }>(sql`
    SELECT coalesce(max(${PartTable.time_created} + (${PartTable.id} >= ${id})), ${time}) AS created
    FROM ${PartTable}
    WHERE ${PartTable.message_id} = ${messageID} AND ${PartTable.time_created} >= ${time}
  `).created
}

export function assertMessageOwner(msg: Message.Info, owner?: { sessionID: string }) {
  if (owner && owner.sessionID !== msg.sessionID) {
    throw new MessageOccurrenceClaimConflictError(msg.sessionID, msg.id, owner.sessionID)
  }
}

export function upsertMessageRow(
  msg: Message.Info,
  options: {
    publishCreated: boolean
    publishUpdated: boolean | "changed"
    preserveCreated?: boolean
    snapshot?: boolean
    interruption?: Error
    inputContext?: readonly Message.TextPart[]
  },
  commitAcceptance?: (db: Database.TxOrDb, inputs: readonly Message.User[]) => void,
): Message.VisibleInfo {
  let persisted: Message.VisibleInfo | undefined
  withMutationTransaction((db) => {
    assertMutationOwner(db, msg.sessionID)
    assertSessionDeletionAdmissionInTransaction(db, msg.sessionID)
    const existing = db
      .select({ sessionID: MessageTable.session_id, time_created: MessageTable.time_created, data: MessageTable.data })
      .from(MessageTable)
      .where(eq(MessageTable.id, msg.id))
      .get()
    assertMessageOwner(msg, existing)
    const persistedCreated = existing?.time_created ?? (options.preserveCreated
      ? msg.time.created
      : nextMessageCreatedInTransaction(db, msg.sessionID, msg.time.created))
    const persistedMessage = MessageStore.messageWithPersistedCreated(msg, persistedCreated)
    const { id, sessionID, ...data } = persistedMessage
    const changed = !existing || !jsonEquivalent(existing.data, data)
    let allowAcceptedActivitySettlement = false
    if (existing) {
      const prior = Message.Info.parse({
        ...existing.data,
        id: msg.id,
        sessionID: existing.sessionID,
      })
      if (prior.role !== persistedMessage.role) {
        throw new ImmutableContentError(`Message ${msg.id} cannot change role`, "immutable_message")
      }
      if (prior.role === "assistant" && prior.time.completed !== undefined) {
        if (changed) {
          throw new Error(`Completed assistant Message ${msg.id} is immutable`)
        }
        persisted = MessageStore.messageWithPersistedCreated(prior, existing.time_created)
        PermissionAuthority.retireMessageContinuations({ sessionID: msg.sessionID, messageID: msg.id })
        return
      }
      if (prior.role === "assistant" && persistedMessage.role === "assistant") {
        if (!isDeepStrictEqual(Message.acceptedInputMessageIDs(prior), Message.acceptedInputMessageIDs(persistedMessage))) {
          throw new ImmutableContentError(`Assistant Message ${msg.id} cannot change its accepted inputs`, "immutable_message")
        }
        allowAcceptedActivitySettlement =
          prior.time.completed === undefined && persistedMessage.time.completed !== undefined
        const effectBound = Boolean(prior.activationID) || Boolean(
          db.select({ id: ProviderActivityRequestTable.id })
            .from(ProviderActivityRequestTable)
            .where(eq(ProviderActivityRequestTable.assistant_message_id, msg.id))
            .get(),
        ) || Boolean(
          db.select({ id: ToolPartRequestTable.id })
            .from(ToolPartRequestTable)
            .where(eq(ToolPartRequestTable.message_id, msg.id))
            .get(),
        )
        const priorIdentity = {
          author: prior.author,
          activationID: prior.activationID,
          agent: prior.agent,
          modelID: prior.modelID,
          providerID: prior.providerID,
        }
        const nextIdentity = {
          author: persistedMessage.author,
          activationID: persistedMessage.activationID,
          agent: persistedMessage.agent,
          modelID: persistedMessage.modelID,
          providerID: persistedMessage.providerID,
        }
        if (effectBound && !jsonEquivalent(priorIdentity, nextIdentity)) {
          throw new Error(`Assistant Message ${msg.id} effect causal/model identity is immutable`)
        }
      }
      if (changed && prior.role === "user") {
        if (options.snapshot) throw new ImmutableContentError(`Snapshot conflicts with user Message ${msg.id}`, "immutable_message")
        assertTaskRootMessageMutable(db, msg.id)
      }
    }
    if (persistedMessage.role === "assistant" && persistedMessage.activationID) {
      assertTaskRootAssistantActivationFenceInTransaction(db, {
        assistantMessageID: persistedMessage.id,
        now: Date.now(),
        candidate: {
          sessionID: persistedMessage.sessionID,
          parentID: persistedMessage.parentID,
          activationID: persistedMessage.activationID,
        },
        allowAcceptedActivitySettlement,
      })
    }
    // Inserting the assistant freezes its accepted inputs. Write the exact
    // prepared parts before that boundary, under the same writer reservation.
    for (const candidate of options.inputContext ?? []) {
      const part = Message.TextPart.parse(candidate)
      if (
        persistedMessage.role !== "assistant" || part.sessionID !== persistedMessage.sessionID ||
        part.messageID !== persistedMessage.parentID || !SessionRuntimeContext.isPreparedContext(part)
      ) {
        throw new Error(`Invalid runtime context Part ${part.id} for assistant Message ${persistedMessage.id}`)
      }
      updatePartRow(part, { publish: true, operation: "appendContext" }, db)
    }
    persisted = persistedMessage
    const time_created = persistedMessage.time.created
    if (persistedMessage.role === "assistant" && persistedMessage.time.completed !== undefined) {
      const completedAt = persistedMessage.time.completed
      const openParts = db
        .select({ id: PartTable.id, data: PartTable.data, timeCreated: PartTable.time_created })
        .from(PartTable)
        .where(eq(PartTable.message_id, persistedMessage.id))
        .all()
      for (const openPart of openParts) {
        if (openPart.data.type !== "text" && openPart.data.type !== "reasoning") continue
        const existingTime = openPart.data.time
        if (!existingTime || existingTime.start === undefined || existingTime.end !== undefined) continue
        const closedData = {
          ...openPart.data,
          time: { ...existingTime, end: Math.max(existingTime.start, completedAt) },
        } as Message.Part
        const closed = Message.Part.parse({
          ...closedData,
          id: openPart.id,
          sessionID: persistedMessage.sessionID,
          messageID: persistedMessage.id,
        })
        const { id: _partID, sessionID: _partSessionID, messageID: _partMessageID, orderKey: _partOrderKey, ...storedPartData } = closed
        db.update(PartTable)
          .set({ data: storedPartData as typeof PartTable.$inferInsert.data })
          .where(eq(PartTable.id, openPart.id))
          .run()
        const canonicalPartOrderKey = timelinePartOrderKey({ id: openPart.id, timeCreated: openPart.timeCreated })
        const publishedPart = { ...closed, orderKey: canonicalPartOrderKey }
        Database.effect(() => {
          Bus.publish(Message.Event.PartUpdated, { part: publishedPart, orderKey: canonicalPartOrderKey })
        })
      }
    }
    if (changed) {
      db.insert(MessageTable)
        .values({ id, session_id: sessionID, time_created, data })
        .onConflictDoUpdate({ target: MessageTable.id, set: { data } })
        .run()
    }
    if (!existing && persistedMessage.role === "user") {
      SessionEventLog.appendInTransaction(db, {
        sessionID,
        kind: "user_input",
        refID: id,
        payload: {
          message_id: id,
          role: "user",
          author: persistedMessage.author,
          agent: persistedMessage.agent,
        },
        timeCreated: time_created,
      })
    } else if (
      persistedMessage.role === "assistant" &&
      (!existing ||
        (existing.data.role === "assistant" &&
          !("completed" in existing.data.time && existing.data.time.completed !== undefined) &&
          persistedMessage.time.completed !== undefined))
    ) {
      SessionEventLog.appendInTransaction(db, {
        sessionID,
        kind: "assistant_turn",
        refID: id,
        payload: {
          message_id: id,
          role: "assistant",
          parent_id: persistedMessage.parentID,
          agent: persistedMessage.agent,
          provider_id: persistedMessage.providerID,
          model_id: persistedMessage.modelID,
          ...(persistedMessage.finish ? { finish: persistedMessage.finish } : {}),
          ...(persistedMessage.time.completed !== undefined
            ? {
                completed_at: persistedMessage.time.completed,
                tokens: persistedMessage.tokens,
                cost: persistedMessage.cost,
              }
            : {}),
          ...(persistedMessage.error && typeof persistedMessage.error.name === "string"
            ? { error_name: persistedMessage.error.name }
            : {}),
        },
        timeCreated: persistedMessage.time.completed ?? time_created,
      })
    }
    if (persistedMessage.role === "assistant" && (!existing || commitAcceptance)) {
      const inputs = checkReplyInputs(db, persistedMessage, Boolean(commitAcceptance))
      commitAcceptance?.(db, inputs)
    }
    if (persistedMessage.role === "assistant" && persistedMessage.time.completed !== undefined) {
      settleMcpAppsInTransaction(db, { sessionID, messageID: id }, {
        reason: options.interruption?.message ?? "Assistant finished before the MCP App tool call was accepted",
        interrupted: !!options.interruption,
      })
      settleCompletedReply(db,persistedMessage)
      if (persistedMessage.finish === "stop") ArtifactSpace.syncDeliveredSnapshotsInTransaction(db, id)
      PermissionAuthority.retireMessageContinuations({ sessionID, messageID: id })
    }
    if (options.publishCreated && !existing) {
      Bus.publishOwnedInTransaction(Message.Event.Created, { info: persistedMessage })
    }
    if (options.publishUpdated === true || (options.publishUpdated === "changed" && changed)) {
      Bus.publishOwnedInTransaction(Message.Event.Updated, { info: persistedMessage })
    }
  })
  if (!persisted) throw new Error(`Session message ${msg.id} was not persisted`)
  return persisted
}

function checkReplyInputs(db: Database.TxOrDb, msg: Message.Assistant, consume: boolean) {
  const ids = Message.acceptedInputMessageIDs(msg)
  const byID = MessageStore.inputRowsByIDInTransaction(db, ids)
  const inputs: Message.User[] = []
  // Admission order governs both delivery events and the first invalid input.
  for (const messageID of ids) {
    const row = byID.get(messageID)
    // A partial history may reference an earlier input outside the snapshot.
    // An explicit acceptance batch must resolve every input.
    if (!row && !msg.acceptedInputMessageIDs) continue
    if (!row || row.sessionID !== msg.sessionID) {
      throw new HostProcessingFaultError(`Assistant Message ${msg.id} accepted missing Session input ${messageID}`)
    }
    if (row.data.role !== "user") {
      throw new HostProcessingFaultError(`Assistant Message ${msg.id} accepted non-user Message ${messageID}`)
    }
    if (consume) {
      const input = Message.User.parse({ ...row.data, id: messageID, sessionID: row.sessionID })
      MessageStore.clearPendingDeliveryInTransaction(db, input, row)
      inputs.push(input)
    }
  }
  return inputs
}

export class MessageOccurrenceClaimConflictError extends Error {
  override readonly name = "MessageOccurrenceClaimConflictError"

  constructor(
    readonly sessionID: string,
    readonly messageID: string,
    readonly existingSessionID: string,
  ) {
    super(`Message occurrence ${messageID} is already claimed by Session ${existingSessionID}`)
  }
}

export type TransactionPartWriteOptions = {
  publish: boolean
  copiedTool?: CopiedToolFacts
  /** Provider definitions actually added by the committing capability owner. */
  addedProviderTools?: number
}

/** Deletion may not invalidate the history needed to reconstruct a published checkpoint. */
export function assertCheckpointMutable(db: Database.TxOrDb, input: {
  sessionID: string; messageID: string; partID?: string
}) {
  const dependency = db.get<{ marker: string }>(sql`
    SELECT p.id AS marker FROM message m JOIN part p ON p.message_id=m.id
    WHERE m.session_id=${input.sessionID} AND json_extract(p.data,'$.type')='compaction' AND (
      m.id=${input.messageID} OR
      (${input.partID ?? null} IS NULL AND ${input.messageID} IN (
        json_extract(m.data,'$.parentID'),json_extract(p.data,'$.anchor_id'),json_extract(p.data,'$.tail_start_id')
      )) OR EXISTS (
        SELECT 1 FROM json_each(p.data,'$.covered_parts') c
        WHERE json_extract(c.value,'$.messageID')=${input.messageID} AND (
          ${input.partID ?? null} IS NULL OR EXISTS (
            SELECT 1 FROM json_each(c.value,'$.parts') item WHERE json_extract(item.value,'$.partID')=${input.partID ?? null}
          )
        )
      )
    ) LIMIT 1`)
  if (dependency) throw new ImmutableContentError(
    `Checkpoint ${dependency.marker} requires ${input.partID ?? input.messageID}`,
    input.partID ? "immutable_part" : "immutable_message",
  )
}

/** Side-conversation inherited history forms an immutable reference prefix. */
export function assertSideChatInheritedMutable(
  db: Database.TxOrDb,
  input: { sessionID: string; messageID: string; partID?: string },
) {
  const inherited = db.get<{ id: string }>(sql`
    SELECT i.value AS id
    FROM session s
    JOIN json_each(s.metadata, '$.sideChat.inheritedMessageIDs') i
    WHERE s.id = ${input.sessionID} AND i.value = ${input.messageID}
    LIMIT 1
  `)
  if (inherited) {
    throw new ImmutableContentError(
      `Side conversation inherited reference history requires ${input.partID ?? input.messageID}`,
      input.partID ? "immutable_part" : "immutable_message",
    )
  }
}

/** The external mutation fence is also used for ordinary creation. Only a
 * targeted edit requires an existing fact and publishes under the same lock. */
export function editExistingPart(part: Message.Part) {
  return mutations.withExternalMutationTransaction(part.sessionID, (db) => {
    const sessionArchive = db
      .select({ timeArchived: SessionTable.time_archived })
      .from(SessionTable)
      .where(eq(SessionTable.id, part.sessionID))
      .get()
    if (sessionArchive && sessionArchive.timeArchived !== null) {
      throw new ArchivedSessionMutationError({
        sessionID: part.sessionID,
        archivedAt: sessionArchive.timeArchived,
        message: `Session ${part.sessionID} is archived and cannot edit parts until restored`,
      })
    }
    return updatePartRow(part, { publish: true, external: true, operation: "edit" }, db).outputPart
  })
}

export function updatePartRow(
  part: Message.Part,
  options: TransactionPartWriteOptions & {
    completedCompactionCheckpoint?: boolean
    allowAcceptedActivitySettlement?: boolean
    mcpAppResult?: unknown
    settledToolPartID?: string
    operation?: "appendContext" | "edit"
    external?: boolean
    snapshot?: boolean
    snapshotAttachmentSizes?: ReadonlyMap<string, number>
    copiedPartTime?: number
  },
  transaction?: Database.TxOrDb,
): { outputPart: Message.Part; wrotePart: boolean } {
  const { id, messageID, sessionID, orderKey: providedOrderKey, ...data } = part
  const assertProvidedPartOrderKey = (canonicalOrderKey: string) => {
    const supplied = typeof providedOrderKey === "string" ? providedOrderKey.trim() : ""
    if (supplied && supplied !== canonicalOrderKey) {
      if (options.external) {
        throw new ImmutableContentError(
          `orderKey does not match canonical part orderKey for part ${id}`,
          "immutable_part",
        )
      }
      throw new HostProcessingFaultError(`Session.updatePart: part ${id} orderKey drift between input and persisted row`)
    }
  }
  const requestedTime = Date.now()
  let outputPart = part
  let messageOrderKey = ""
  const publishPartUpdated = () =>
    Bus.publishOwnedInTransaction(Message.Event.PartUpdated, {
      orderKey: messageOrderKey,
      part: outputPart as Message.VisiblePart,
    })
  const publishAfterCommit = options.publish && Database.hasActiveTransaction()
  let wrotePart = false
  const write = (db: Database.TxOrDb) => {
    assertMutationOwner(db, sessionID, options.external)
    assertSessionDeletionAdmissionInTransaction(db, sessionID)
    const message = db
      .select({ id: MessageTable.id, timeCreated: MessageTable.time_created, data: MessageTable.data })
      .from(MessageTable)
      .where(and(eq(MessageTable.id, messageID), eq(MessageTable.session_id, sessionID)))
      .get()
    if (!message) throw new NotFoundError({ message: `Message not found: ${messageID}` })
    const existingPart = db
      .select({
        data: PartTable.data,
        messageID: PartTable.message_id,
        timeCreated: PartTable.time_created,
      })
      .from(PartTable)
      .where(eq(PartTable.id, id))
      .get()
    const existingToolRequest = db.select().from(ToolPartRequestTable).where(eq(ToolPartRequestTable.id, id)).get()
    if (options.operation === "appendContext" && (existingPart || existingToolRequest)) {
      throw new HostProcessingFaultError(`Part ${id} already exists`)
    }
    if (
      (options.operation === "edit" && !existingPart && !existingToolRequest) ||
      (existingPart && existingPart.messageID !== messageID) ||
      (existingToolRequest && existingToolRequest.message_id !== messageID)
    ) {
      throw new NotFoundError({ message: `Part not found: ${id}` })
    }
    if (part.type === "compaction" && !options.completedCompactionCheckpoint) {
      throw new ImmutableContentError(`Compaction Part ${id} requires validated checkpoint publication`)
    }
    if (part.type !== "tool") {
      PartStorage.assertOrdinaryPartStorable(id, data, message.data)
    } else if (part.state.status !== "pending") {
      PartStorage.assertToolFactsStorable(id, toolRequestData(part), toolOutcomeData(part))
    }
    let acceptedToolResult = false
    const boundToolPartID = "toolPartID" in part ? part.toolPartID : undefined
    if (boundToolPartID !== undefined || options.settledToolPartID !== undefined) {
      const request = db.select({ messageID: ToolPartRequestTable.message_id }).from(ToolPartRequestTable)
        .where(eq(ToolPartRequestTable.id, boundToolPartID ?? "")).get()
      const outcome = db.select({ data: ToolPartOutcomeTable.data }).from(ToolPartOutcomeTable)
        .where(eq(ToolPartOutcomeTable.request_part_id, boundToolPartID ?? "")).get()
      const validBinding = request?.messageID === messageID && outcome?.data.outcome === "completed" &&
        (part.type === "source-url" || part.type === "source-document" || part.type === "source-file" ||
          part.type === "interactive-artifact")
      if (!validBinding || (options.settledToolPartID !== undefined && boundToolPartID !== options.settledToolPartID)) {
        throw new HostProcessingFaultError(`Part ${id} has no matching completed Tool result`)
      }
      acceptedToolResult = options.settledToolPartID !== undefined
    }
    const importedTime =
      options.copiedPartTime ??
      (options.snapshot && providedOrderKey
        ? requireTimelineEntityOrderKey(providedOrderKey, "part", id).timeCreated
        : undefined)
    const time = importedTime ?? Math.max(requestedTime, message.timeCreated)
    messageOrderKey = timelineMessageOrderKey({
      info: {
        id: messageID,
        time: { created: message.timeCreated },
      },
    })
    if (part.type === "tool") {
      if (existingPart) throw new ImmutableContentError(`Tool request Part identity ${id} is occupied by a non-Tool fact`)
      // A pending provider input draft is stream transport, not evidence that
      // an external operation may have started. Persist only the complete
      // write-ahead request and its separate terminal outcome fact.
      if (part.state.status === "pending") {
        if (!existingToolRequest) return
        const canonicalOrderKey = timelinePartOrderKey({ id, timeCreated: existingToolRequest.time_created })
        assertProvidedPartOrderKey(canonicalOrderKey)
        outputPart = { ...projectToolPartInTransaction(db, existingToolRequest)!, orderKey: canonicalOrderKey }
        return
      }
      const request = options.copiedTool?.request ?? toolRequestData(part)
      const toolRequestCreated =
        importedTime ?? canonicalToolPartTimeCreated(message.timeCreated, request.time.start, requestedTime)
      const parent = message.data as { role?: string; time?: { completed?: number } }
      if (!existingToolRequest && parent.role === "assistant" && parent.time?.completed !== undefined) {
        throw new ImmutableContentError(`Tool request Part ${id} cannot be appended after assistant completion`)
      }
      if (!existingToolRequest) {
        assertTaskRootAssistantActivationFenceInTransaction(db, {
          assistantMessageID: messageID,
          now: time,
        })
      }
      if (existingToolRequest) {
        const reconciled = reconcileToolRequestFact(existingToolRequest.data, request)
        if (reconciled.kind === "conflict") {
          throw new ImmutableContentError(
            `Tool request Part ${id} conflicts with its immutable request fact — ${reconciled.description}`,
            "immutable_tool_request",
          )
        }
      } else {
        db.insert(ToolPartRequestTable).values({
          id,
          message_id: messageID,
          time_created: toolRequestCreated,
          data: request,
        }).run()
        if (options.copiedTool) insertCopiedProgress(db, id, options.copiedTool.progress)
        SessionEventLog.appendInTransaction(db, {
          sessionID,
          kind: "tool_call",
          refID: id,
          payload: {
            part_id: id,
            message_id: messageID,
            call_id: request.callID,
            tool: request.tool,
          },
          timeCreated: time,
        })
        wrotePart = true
      }
      let outcome = options.copiedTool?.failure ?? toolOutcomeData(part)
      let mcpAppResult = options.mcpAppResult
      if (outcome?.outcome === "completed" && part.state.status === "completed") {
        const resultReceipt = completedToolExecutionResult(db, part)
        if (resultReceipt) {
          mcpAppResult = resultReceipt.value
          // The receipt is the sole authority for a permission-bearing Tool
          // output: the outcome fact below stores no `output`, and reads
          // project it back from this receipt. The caller's `part.state.output`
          // reached here through the Session normalization pipeline instead,
          // so the two strings are independently derived and may legitimately
          // differ. Recording the divergence keeps it diagnosable; raising it
          // would destroy an external effect that already succeeded, for a
          // value this write discards anyway.
          const projected = (() => {
            try {
              return normalizeToolResult(resultReceipt.value).output
            } catch {
              // A receipt this write cannot project is still the authority;
              // reads surface the real projection failure at their own site.
            }
            return undefined
          })()
          if (projected !== part.state.output) {
            log.warn("tool outcome diverges from its Permission result", {
              partID: id,
              attemptID: resultReceipt.attemptID,
              tool: part.tool,
              projectedLength: projected?.length,
              persistedLength: part.state.output.length,
            })
          }
          outcome = {
            outcome: "completed",
            resultAttemptID: resultReceipt.attemptID,
            title: outcome.title,
            metadata: outcome.metadata,
            time: outcome.time,
            ...(outcome.attachments ? { attachments: outcome.attachments } : {}),
          }
        }
      }
      if (outcome) {
        const outcomeID = toolOutcomePartIdentity(id)
        const existingOutcome = db.select().from(ToolPartOutcomeTable)
          .where(eq(ToolPartOutcomeTable.request_part_id, id)).get()
        if (existingOutcome) {
          if (existingOutcome.id !== outcomeID || !equivalentToolOutcome(existingOutcome.data, outcome)) {
            throw new ImmutableContentError(`Tool outcome Part ${outcomeID} conflicts with its immutable receipt`, "immutable_tool_outcome")
          }
        } else {
          db.insert(ToolPartOutcomeTable).values({
            id: outcomeID,
            request_part_id: id,
            data: outcome,
            time_created: time,
          }).run()
          if (outcome.outcome === "completed" && Array.isArray(outcome.attachments) && outcome.attachments.length > 0) {
            ArtifactSpace.syncToolOutcomeAttachmentsInTransaction(db, {
              sessionID,
              messageID,
              toolPartID: id,
              toolName: part.tool,
              attachments: outcome.attachments,
              knownAttachmentSizes: options.snapshotAttachmentSizes,
              timeCreated: time,
              completedAt: outcome.time?.end,
            })
          }
          const startMs = existingToolRequest?.data.time?.start ?? request.time.start
          const endMs = outcome.time?.end
          const toolDurationMs =
            typeof startMs === "number" &&
            typeof endMs === "number" &&
            Number.isFinite(endMs - startMs)
              ? Math.max(0, endMs - startMs)
              : undefined
          const repeatGuard = parseRepeatCallGuardTelemetry(outcome.metadata?.[REPEAT_CALL_GUARD_METADATA_KEY])
          const capabilityRevealTools =
            part.tool === "capability_search" && outcome.outcome === "completed" ? options.addedProviderTools ?? 0 : 0
          const toolEventTime =
            typeof endMs === "number" && Number.isFinite(endMs) ? Math.max(message.timeCreated, endMs) : time
          SessionEventLog.appendInTransaction(db, {
            sessionID,
            kind: "tool_result",
            refID: id,
            payload: {
              outcome_id: outcomeID,
              part_id: id,
              message_id: messageID,
              tool: part.tool,
              outcome: outcome.outcome,
              ...(outcome.outcome === "completed" && outcome.title ? { title: outcome.title } : {}),
              ...(outcome.outcome === "failed" && outcome.failure?.kind ? { error_kind: outcome.failure.kind } : {}),
              ...(repeatGuard ? { repeat_guard: repeatGuard } : {}),
              ...(capabilityRevealTools > 0 ? { capability_reveal_tools: capabilityRevealTools } : {}),
              ...(toolDurationMs !== undefined ? { duration_ms: toolDurationMs } : {}),
            },
            timeCreated: toolEventTime,
          })
          wrotePart = true
        }
      }
      const canonicalOrderKey = timelinePartOrderKey({
        id,
        timeCreated: existingToolRequest?.time_created ?? toolRequestCreated,
      })
      assertProvidedPartOrderKey(canonicalOrderKey)
      outputPart = projectToolPartInTransaction(
        db,
        existingToolRequest ?? db.select().from(ToolPartRequestTable).where(eq(ToolPartRequestTable.id, id)).get()!,
      )!
      outputPart = { ...outputPart, orderKey: canonicalOrderKey }
      if (outcome && !options.copiedTool) {
        settleMcpAppsInTransaction(db, { sessionID, messageID }, { tool: outputPart, result: mcpAppResult })
      }
      if (wrotePart && publishAfterCommit) publishPartUpdated()
      return
    }
    if (existingToolRequest) throw new ImmutableContentError(`Part identity ${id} is occupied by an immutable Tool request fact`, "immutable_tool_request")
    const parent = message.data as { role?: string; time?: { completed?: number } }
    const created = existingPart?.timeCreated ?? importedTime ??
      (parent.role === "user" ? nextUserPartCreated(db, messageID, id, time) : time)
    const canonicalOrderKey = timelinePartOrderKey({ id, timeCreated: created })
    assertProvidedPartOrderKey(canonicalOrderKey)
    outputPart = {
      ...part,
      orderKey: canonicalOrderKey,
    } as Message.Part
    if (existingPart && jsonEquivalent(existingPart.data, data)) return
    if (options.external) {
      assertSideChatInheritedMutable(db, { sessionID, messageID, partID: id })
    }
    if (options.snapshot && existingPart && parent.role === "user") {
      throw new ImmutableContentError(`Snapshot conflicts with user Part ${id}`)
    }
    if (parent.role === "user") {
      assertTaskRootMessageMutable(db, messageID, options.operation === "appendContext" ? options.operation : undefined)
    }
    if (parent.role === "assistant" && parent.time?.completed !== undefined) {
      const isCheckpointAppend =
        options.completedCompactionCheckpoint === true &&
        part.type === "compaction" &&
        existingPart === undefined
      if (!isCheckpointAppend && !acceptedToolResult) {
        throw new ImmutableContentError(`Part ${id} is immutable after assistant completion`)
      }
    }
    if (existingPart) {
      const current = existingPart.data as { type?: string; snapshot?: unknown }
      const isStepFinishSnapshotAttachment =
        current.type === "step-finish" &&
        part.type === "step-finish" &&
        current.snapshot === undefined &&
        typeof part.snapshot === "string" &&
        part.snapshot.length > 0 &&
        jsonEquivalent({ ...current, snapshot: part.snapshot }, data)
      if (
        !isStepFinishSnapshotAttachment &&
        !(["text", "reasoning"].includes(current.type ?? "") && current.type === part.type)
      ) {
        throw new ImmutableContentError(`Non-streaming Part ${id} is immutable`)
      }
    }
    if (!acceptedToolResult) {
      const existingTimed =
        existingPart && (existingPart.data.type === "text" || existingPart.data.type === "reasoning")
          ? existingPart.data
          : undefined
      const incomingTimed = part.type === "text" || part.type === "reasoning" ? part : undefined
      const isOpenTimedPartClosure =
        options.allowAcceptedActivitySettlement === true &&
        parent.role === "assistant" &&
        parent.time?.completed === undefined &&
        existingTimed !== undefined &&
        incomingTimed !== undefined &&
        existingTimed.type === incomingTimed.type &&
        existingTimed.time?.start !== undefined &&
        existingTimed.time.end === undefined &&
        incomingTimed.time?.start === existingTimed.time.start &&
        typeof incomingTimed.time?.end === "number" &&
        incomingTimed.time.end >= existingTimed.time.start &&
        jsonEquivalent(
          { ...existingTimed, time: { ...existingTimed.time, end: incomingTimed.time.end } },
          data,
        )
      assertTaskRootAssistantActivationFenceInTransaction(db, {
        assistantMessageID: messageID,
        now: time,
        allowAcceptedActivitySettlement: isOpenTimedPartClosure,
      })
    }
    const isNewPart = existingPart === undefined
    db.insert(PartTable)
      .values({
        id,
        message_id: messageID,
        time_created: created,
        time_updated: time,
        data: data as PartData,
      })
      .onConflictDoUpdate({ target: PartTable.id, set: { data: data as PartData, time_updated: time } })
      .run()
    ConversationHistory.syncPartInTransaction(db, {
      partID: id,
      messageID,
      sessionID,
      messageData: message.data,
      partData: data as PartData,
      isNewPart,
    })
    ArtifactSpace.syncAssistantFilePartInTransaction(db, {
      partID: id,
      messageID,
      sessionID,
      messageRole: parent.role ?? "",
      partData: data as PartData,
      knownAttachmentSizes: options.snapshotAttachmentSizes,
      timeCreated: created,
      timeUpdated: time,
    })
    if (isNewPart && part.type === "compaction") {
      SessionEventLog.appendInTransaction(db, {
        sessionID,
        kind: "compaction_checkpoint",
        refID: id,
        payload: {
          part_id: id,
          message_id: messageID,
          auto: part.auto,
          ...(part.overflow !== undefined ? { overflow: part.overflow } : {}),
          ...(part.anchor_id ? { anchor_id: part.anchor_id } : {}),
          ...(part.tail_start_id ? { tail_start_id: part.tail_start_id } : {}),
        },
        timeCreated: time,
      })
    }
    wrotePart = true
    if (publishAfterCommit) publishPartUpdated()
  }
  if (transaction) write(transaction)
  else if (options.external) mutations.withExternalMutationTransaction(sessionID, write)
  else withMutationTransaction(write)
  return { outputPart, wrotePart }
}

function acceptedIngressMessage(db: Database.TxOrDb, messageID: string): boolean {
  return Boolean(db.select({ id: EngineTaskRootIngressTable.id }).from(EngineTaskRootIngressTable)
    .where(and(eq(EngineTaskRootIngressTable.source, "message"), eq(EngineTaskRootIngressTable.source_id, messageID))).get())
}

function protocolCausalMessage(db: Database.TxOrDb, messageID: string): boolean {
  return Boolean(db.select({ id: ProtocolEventTable.id }).from(ProtocolEventTable)
    .where(eq(sql`json_extract(${ProtocolEventTable.payload}, '$.inputMessageID')`, messageID)).get())
}

export function taskRootMessageIsImmutable(db: Database.TxOrDb, messageID: string, operation?: "appendContext"): boolean {
  if (acceptedIngressMessage(db, messageID) || protocolCausalMessage(db, messageID)) return true
  const row = db.select({
    sessionID: MessageTable.session_id,
    activationID: sql<string | null>`json_extract(${MessageTable.data}, '$.activationID')`,
    copied: sql<number>`json_type(${MessageTable.data}, '$.copySources') IS NOT NULL`,
  }).from(MessageTable).where(eq(MessageTable.id, messageID)).get()
  if (row?.activationID) return true
  // A summary freezes the source text but does not admit a turn. Only a
  // prepared append to the original input may ignore that reference.
  const preparing = operation === "appendContext" && row && !row.copied
  return Boolean(db.select({ id: MessageTable.id }).from(MessageTable)
    .where(and(
      preparing ? eq(MessageTable.session_id, row.sessionID) : undefined,
      preparing ? sql`json_extract(${MessageTable.data}, '$.summary') IS NOT 1` : undefined,
      assistantAcceptsInputSql({ data: sql`${MessageTable.data}`, userMessageID: sql`${messageID}` }),
    )).limit(1).get())
}

export function assertTaskRootMessageMutable(db: Database.TxOrDb, messageID: string, operation?: "appendContext"): void {
  if (taskRootMessageIsImmutable(db, messageID, operation)) {
    throw new ImmutableContentError(`Task-root causal Message ${messageID} is immutable`, "immutable_message")
  }
}
