import { attachmentNameFromUrl } from "@opencorvus-ai/transport-protocol"
import { officeDeliverySource } from "@/work-artifact/office-delivery"
import { AttachmentStore } from "@/storage/attachment-store"
import { assertSynchronousResult } from "@/storage/db-lifecycle"
import { type TransactionPartWriteOptions, updatePartRow } from "./message-row-writers"
import { SkillAttribution } from "@/rsi/skill-attribution"
import { Bus } from "@/bus"
import { isDeepStrictEqual } from "node:util"
import z from "zod"
import { Identifier } from "../id/id"
import { Database, NotFoundError, eq, desc } from "../storage/db"
import { MessageTable, ToolPartRequestTable, ToolPartProgressTable, ToolPartOutcomeTable } from "./session.sql"
import { Message } from "./message"
import { InteractiveArtifactRecord } from "@/interactive-artifact/schema"
import {
  insertInteractiveArtifactInTransaction,
  interactivePublicationID,
  settleMcpAppsInTransaction
} from "@/interactive-artifact/persist"
import { MessageStore } from "./message-store"
import { fn } from "@opencorvus-ai/util/fn"
import { timelineMessageOrderKey, timelinePartOrderKey } from "@/timeline/order"
import { HostProcessingFaultError } from "@/llm/host-fault"
import { assembleToolPart, safeToolProgress, projectToolPartInTransaction } from "./tool-part-facts"
import { completedToolExecutionResult } from "./tool-outcome-facts"
import { assertSessionDeletionAdmissionInTransaction } from "./deletion-cleanup"
import * as mutations from "./message-mutations"

export const { withMutationTransaction, assertMutationOwner } = mutations

export type SyncResult<T> = T & (Extract<T, PromiseLike<unknown>> extends never ? unknown : never)

export function assertPartOwner(info: Message.Info, part: Message.Part) {
  if (part.sessionID !== info.sessionID || part.messageID !== info.id) {
    throw new HostProcessingFaultError(`Part ${part.id} does not belong to Message ${info.id}`)
  }
}

const AppendToolProgressInput = z
  .object({
    sessionID: Identifier.schema("session"),
    messageID: Identifier.schema("message"),
    partID: Identifier.schema("part"),
    title: z.string().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .refine((value) => value.title !== undefined || value.metadata !== undefined, {
    message: "Tool progress requires a title or metadata payload",
  })

async function appendToolProgressBundle(
  input: z.infer<typeof AppendToolProgressInput>,
  beforeWrite?: (db: Database.TxOrDb) => void,
) {
  return withMutationTransaction((db) => {
    assertMutationOwner(db, input.sessionID)
    assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
    assertSynchronousResult(beforeWrite?.(db), "Session.appendToolProgressWithCommit")
    const request = db.select().from(ToolPartRequestTable).where(eq(ToolPartRequestTable.id, input.partID)).get()
    if (!request || request.message_id !== input.messageID) {
      throw new NotFoundError({ message: `Tool request Part not found: ${input.partID}` })
    }
    const message = db
      .select({ sessionID: MessageTable.session_id, timeCreated: MessageTable.time_created })
      .from(MessageTable)
      .where(eq(MessageTable.id, input.messageID))
      .get()
    if (!message || message.sessionID !== input.sessionID) {
      throw new NotFoundError({ message: `Tool request Part not found: ${input.partID}` })
    }
    const partOrder = timelinePartOrderKey({ id: request.id, timeCreated: request.time_created })
    const outcome = db
      .select({ id: ToolPartOutcomeTable.id })
      .from(ToolPartOutcomeTable)
      .where(eq(ToolPartOutcomeTable.request_part_id, input.partID))
      .get()
    if (outcome) {
      const part = projectToolPartInTransaction(db, request, input.sessionID)
      if (!part) throw new HostProcessingFaultError(`Tool request Part ${input.partID} cannot be projected`)
      return { part: { ...part, orderKey: partOrder }, persisted: false }
    }
    const latest = db
      .select()
      .from(ToolPartProgressTable)
      .where(eq(ToolPartProgressTable.request_part_id, input.partID))
      .orderBy(desc(ToolPartProgressTable.time_created), desc(ToolPartProgressTable.id))
      .get()
    // Project the actual JSON columns, so omitted fields compare and replay
    // identically and a running append never needs to re-scan its own history.
    const snapshot = { title: input.title ?? null, metadata: input.metadata ?? null }
    const progress = safeToolProgress(JSON.parse(JSON.stringify(snapshot)) as typeof snapshot)
    const part = {
      ...assembleToolPart({ row: request, request: request.data, sessionID: input.sessionID, progress }),
      orderKey: partOrder,
    }
    if (latest && latest.title === progress.title && isDeepStrictEqual(latest.metadata, progress.metadata)) {
      return { part, persisted: false }
    }
    const id = Identifier.ascending("part")
    // Readers sort by (time_created, id). A different writer may have
    // committed in the same millisecond, or the clock may have moved back.
    const earliest = latest ? latest.time_created + (id > latest.id ? 0 : 1) : request.time_created
    db.insert(ToolPartProgressTable)
      .values({ id, request_part_id: input.partID, ...progress, time_created: Math.max(Date.now(), earliest) })
      .run()
    const orderKey = timelineMessageOrderKey({ info: { id: input.messageID, time: { created: message.timeCreated } } })
    Bus.publishOwnedInTransaction(Message.Event.PartUpdated, { orderKey, part })
    return { part, persisted: true }
  })
}

/** Append a real, durable progress fact for one still-running Tool request. */
export const appendToolProgress = fn(AppendToolProgressInput, async (input) => {
  return appendToolProgressBundle(input)
})

export async function appendToolProgressWithCommit<Result>(
  input: z.infer<typeof AppendToolProgressInput>,
  beforeWrite: (db: Database.TxOrDb) => SyncResult<Result>,
) {
  return appendToolProgressBundle(AppendToolProgressInput.parse(input), beforeWrite)
}

/**
 * Synchronous Part writer for a caller-owned transaction. Composite fact
 * commits use this instead of invoking the async public wrapper from a
 * SQLite transaction callback. Validation, monotonicity, and publication
 * remain owned by the same updatePartRow implementation.
 */
export function writePartInTransaction(
  db: Database.TxOrDb,
  part: Message.Part,
  options: TransactionPartWriteOptions = { publish: true },
): { outputPart: Message.Part; wrotePart: boolean } {
  Database.requireActiveTransaction("Session.writePartInTransaction")
  return updatePartRow(part, options, db)
}

function writeMessageSourcesInTransaction(
  db: Database.TxOrDb,
  input: { sessionID: string; messageID: string; sources: readonly Message.SourcePayload[] },
  settledToolPartID?: string,
): Message.SourcePart[] {
  const matching = MessageStore.sourcePartsInTransaction(db, input, input.sources.map(source => source.sourceId))
  const existing = new Set(matching.map(part => `${part.type}\0${part.sourceId}`))
  const created: Message.SourcePart[] = []
  for (const source of input.sources) {
    const key = `${source.type}\0${source.sourceId}`
    if (existing.has(key)) continue
    const { outputPart } = updatePartRow({
      ...source, id: Identifier.ascending("part"), sessionID: input.sessionID, messageID: input.messageID,
      ...(settledToolPartID !== undefined ? { toolPartID: settledToolPartID } : {}),
    }, { publish: true, settledToolPartID }, db)
    created.push(outputPart as Message.SourcePart)
    existing.add(key)
  }
  return created
}

/** Provider citations share the same source identity writer as Tool results. */
export async function persistMessageSources(input: {
  sessionID: string; messageID: string; sources: readonly unknown[]
}): Promise<Message.SourcePart[]> {
  const sources = input.sources.map((source) => Message.SourcePayload.parse(source))
  return withMutationTransaction((db) => writeMessageSourcesInTransaction(db, { ...input, sources }))
}

/** Settle the complete result of one accepted Tool invocation in one commit. */
export async function persistCompletedToolResult(input: {
  tool: Message.ToolPart
  mcpAppResult?: unknown
  display?: readonly unknown[]
  sources?: readonly unknown[]
  publications?: unknown
  signal?: AbortSignal
  expectedResultAttemptID?: string
}): Promise<{ tool: Message.ToolPart; parts: Message.Part[] }> {
  const tool = Message.ToolPart.parse(input.tool)
  if (tool.state.status !== "completed") throw new HostProcessingFaultError("Completed Tool result required")
  const publications =
    input.publications === undefined ? [] : z.array(InteractiveArtifactRecord).parse(input.publications)
  if (publications.length) input.signal?.throwIfAborted()
  const display = (input.display ?? []).map((candidate, index) => {
    const part = Message.InteractiveArtifactPart.parse(candidate)
    const record = publications[index]
    if (!record) return part
    if (
      record.sessionID !== tool.sessionID ||
      record.messageID !== tool.messageID ||
      record.mcpToolCallID !== undefined ||
      record.id !== interactivePublicationID(tool.id, index) ||
      part.artifactID !== record.id
    )
      throw new HostProcessingFaultError(`Interactive publication does not match Tool request ${tool.id}`)
    return { ...part, id: Identifier.deterministic("part", `interactive-display\0${record.id}`) }
  })
  if (publications.length && publications.length !== display.length)
    throw new HostProcessingFaultError(`Interactive publication count does not match Tool request ${tool.id}`)
  const sources = (input.sources ?? []).map((source) => Message.SourcePayload.parse(source))
  for (const part of display) {
    if (part.sessionID !== tool.sessionID || part.messageID !== tool.messageID) {
      throw new HostProcessingFaultError(`Tool result display Part ${part.id} belongs to a different Message or Session`)
    }
    if (part.toolPartID !== undefined && part.toolPartID !== tool.id) {
      throw new HostProcessingFaultError(`Tool result display Part ${part.id} belongs to a different Tool invocation`)
    }
  }
  const attachments = tool.state.attachments ?? []
  const sourceSha = tool.tool === "work_artifact_deliver" ? tool.state.metadata.sourceSha : undefined
  const source = officeDeliverySource(attachments, sourceSha)
  const located = source && attachmentNameFromUrl(source.url)
  const reference = located && publications.length
    ? await AttachmentStore.readReference(located.projectID, located.name, input.signal)
    : undefined
  return withMutationTransaction((db) => {
    if (publications.length) input.signal?.throwIfAborted()
    if (input.expectedResultAttemptID !== undefined) {
      const receipt = completedToolExecutionResult(db, tool)
      if (receipt?.attemptID !== input.expectedResultAttemptID) {
        throw new HostProcessingFaultError(`Tool ${tool.id} recovered result identity changed before commit`)
      }
      const outcome = db.select({ data: ToolPartOutcomeTable.data }).from(ToolPartOutcomeTable)
        .where(eq(ToolPartOutcomeTable.request_part_id, tool.id)).get()
      if (outcome?.data.outcome === "completed" && outcome.data.resultAttemptID === receipt.attemptID) {
        const request = db.select().from(ToolPartRequestTable).where(eq(ToolPartRequestTable.id, tool.id)).get()!
        const completed = projectToolPartInTransaction(db, request)!
        settleMcpAppsInTransaction(db, completed, { tool: completed, result: receipt.value })
        return { tool: completed, parts: [] }
      }
    }
    const toolAttachments = attachments.map(att => ({
      url: att.url,
      mime: att.mime,
      filename: att.filename,
      ...(typeof sourceSha === "string" ? { sourceSha } : {}),
      ...(att === source && reference ? { byteSize: reference.size } : {}),
    }))
    for (const record of publications) {
      insertInteractiveArtifactInTransaction(db, record, {
        toolName: tool.tool,
        toolAttachments,
      })
    }
    const completed = updatePartRow(tool, { publish: true, mcpAppResult: input.mcpAppResult }, db).outputPart as Message.ToolPart
    const parts: Message.Part[] = []
    for (const part of display) {
      const written = updatePartRow({ ...part, toolPartID: tool.id }, { publish: true, settledToolPartID: tool.id }, db)
      if (written.wrotePart) parts.push(written.outputPart)
    }
    if (sources.length) {
      parts.push(...writeMessageSourcesInTransaction(db, {
        sessionID: tool.sessionID, messageID: tool.messageID, sources,
      }, tool.id))
    }
    SkillAttribution.record(db, completed)
    return { tool: completed, parts }
  })
}
