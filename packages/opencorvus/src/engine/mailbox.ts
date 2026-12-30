import { EvidenceLocatorListSchema, type EvidenceLocator } from "@opencorvus-ai/plugin/artifact-catalog"
import { BusEvent } from "@/bus/bus-event"
import { GlobalBus } from "@/bus/global"
import { EngineProtocol } from "@/engine/protocol"
import { Event } from "@/engine/model"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { ProtocolStore, protocolTimelineOrderKey } from "@/protocol/store"
import { ProjectTable } from "@/project/project.sql"
import { PartTable, SessionTable } from "@/session/session.sql"
import { markdownPreviewText } from "@opencorvus-ai/util/markdown-preview"
import { unicodeSimpleCaseFold } from "@opencorvus-ai/util/unicode-search"
import { Database, and, asc, desc, eq, inArray, or, sql } from "@/storage/db"
import { EngineInteractionRequestTable, EngineTaskTable } from "./engine.sql"
import { projectInteractionRowInTransaction } from "./store"
import {
  MailboxAcknowledgementPayload,
  MailboxAgentMessagePayload,
  MailboxAction,
  MailboxCategory,
  MailboxProgress,
  projectMailboxAcknowledgementPayload,
  projectMailboxAgentMessagePayload,
  type MailboxAgentMessagePayload as MailboxAgentMessagePayloadType,
} from "./mailbox-event"
import z from "zod"

export { MailboxAction } from "./mailbox-event"

export const MailboxView = z.enum(["active", "archived"])
export type MailboxView = z.infer<typeof MailboxView>

export const MailboxUpdateAction = MailboxAction.exclude(["delete"])
export type MailboxUpdateAction = z.infer<typeof MailboxUpdateAction>

const MailboxItem = z.object({
  id: z.string().min(1),
  eventType: z.string().min(1),
  category: MailboxCategory,
  attention: z.boolean(),
  subject: z.string().min(1),
  body: z.string(),
  evidenceLocators: EvidenceLocatorListSchema,
  progress: MailboxProgress.optional(),
  sourceAgentID: z.string().min(1),
  toolName: z.string().min(1).optional(),
  expertSquadID: z.string().optional(),
  sessionID: z.string().optional(),
  taskID: z.string().min(1),
  taskTitle: z.string().min(1),
  taskDirectory: z.string().min(1),
  orderKey: z.string().min(1),
  createdAt: z.number().int().positive(),
  readAt: z.number().int().positive().optional(),
  archivedAt: z.number().int().positive().optional(),
})
type MailboxItem = z.infer<typeof MailboxItem>

export const MailboxCursor = z.object({
  createdAt: z.number().int().positive(),
  id: z.string().min(1),
})
export type MailboxCursor = z.infer<typeof MailboxCursor>

export const MailboxPage = z.object({
  items: z.array(MailboxItem),
  nextCursor: MailboxCursor.nullable(),
  unreadCount: z.number().int().nonnegative(),
  activeCount: z.number().int().nonnegative(),
  archivedCount: z.number().int().nonnegative(),
})
export type MailboxPage = z.infer<typeof MailboxPage>

export const MailboxReadAllResult = z.object({
  changedCount: z.number().int().nonnegative(),
})
export type MailboxReadAllResult = z.infer<typeof MailboxReadAllResult>

export const MailboxDeleteResult = z.object({
  changedCount: z.number().int().nonnegative(),
})
export type MailboxDeleteResult = z.infer<typeof MailboxDeleteResult>

export const MailboxSchedulerMessage = z
  .object({
    id: z.string().min(1),
    taskID: z.string().min(1),
    createdAt: z.number().int().positive(),
    sourceAgentID: z.string().min(1),
    expertSquadID: z.string().min(1),
    sessionID: z.string().min(1),
    category: MailboxCategory,
    attention: z.boolean(),
    subject: z.string().min(1),
    body: z.string().min(1),
    evidenceLocators: EvidenceLocatorListSchema,
    progress: MailboxProgress.optional(),
  })
  .strict()
export type MailboxSchedulerMessage = z.infer<typeof MailboxSchedulerMessage>

const MAILBOX_DEFAULT_PAGE_SIZE = 40
const MAILBOX_MAX_PAGE_SIZE = 100
const MAILBOX_SCHEDULER_MESSAGE_LIMIT = 8
const MAILBOX_MESSAGE_EVENT_TYPE = Event.MailboxMessage.type
const MAILBOX_ACKNOWLEDGEMENT_EVENT_TYPE = Event.MailboxAcknowledged.type

type ProtocolEventRow = typeof ProtocolEventTable.$inferSelect

function protocolEventTaskID(event: ProtocolEventRow): string | undefined {
  return event.aggregate_type === "task" ? event.aggregate_id : (event.task_id ?? undefined)
}

function protocolEventTaskJoin() {
  return or(
    and(eq(ProtocolEventTable.aggregate_type, "task"), eq(EngineTaskTable.id, ProtocolEventTable.aggregate_id)),
    eq(EngineTaskTable.id, ProtocolEventTable.task_id),
  )!
}

const canonicalMailboxPresentation = {
  "task.settled": { category: "status", attention: false },
  "task.infrastructure.failed": { category: "notification", attention: true },
  "interaction.requested": { category: "notification", attention: true },
  "agent.coordination.requested": { category: "notification", attention: true },
  "agent.coordination.responded": { category: "status", attention: false },
  "agent.coordination.action": { category: "status", attention: false },
  "agent.coordination.cancelled": { category: "status", attention: false },
} as const satisfies Record<string, { category: MailboxCategory; attention: boolean }>

const excludedSystemMailboxEventTypes = new Set(["task.stop.settled"])

interface MailboxState {
  readAt?: number
  archiveResolved: boolean
  archivedAt?: number
  deletedAt?: number
}

interface MailboxSourceRow {
  event: ProtocolEventRow
  taskTitle: string
  directory: string
  projectName: string | null
}

export class MailboxItemNotFoundError extends Error {
  readonly messageID: string

  constructor(messageID: string) {
    super(`Mailbox item not found: ${messageID}`)
    this.name = "MailboxItemNotFoundError"
    this.messageID = messageID
  }
}

function payloadRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {}
  return value as Record<string, unknown>
}

function textField(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key]
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

function evidenceLocatorList(payload: Record<string, unknown>, key: string): EvidenceLocator[] {
  const value = payload[key]
  if (value === undefined) return []
  const parsed = EvidenceLocatorListSchema.safeParse(value)
  if (!parsed.success) throw new Error(`Mailbox source evidence field ${key} is malformed`)
  return parsed.data
}

function structuredErrorMessage(payload: Record<string, unknown>): string | undefined {
  const error = payloadRecord(payload.error)
  const data = payloadRecord(error.data)
  if (error.name === "MessageAbortedError") {
    const reason = textField(payloadRecord(data.cancellation), "reason")
    if (reason) return reason
  }
  const message = textField(data, "message")
  if (message) return message
  if (error.name === "MessageOutputLengthError") return "The model response exceeded its output limit."
  return undefined
}

const MACHINE_TASK_SETTLEMENT_SUMMARY_RE = /^Task\s+\S+\s+settled\b/i
const MAILBOX_SETTLED_EXCERPT_MAX_CHARS = 240
const MAILBOX_SETTLED_NEUTRAL_BODY = "Task settled without visible text output."

export function formatSettledAssistantExcerpt(
  parts: readonly { type?: unknown; text?: unknown; ignored?: unknown; synthetic?: unknown }[],
): string | undefined {
  const chunks: string[] = []
  for (const part of parts) {
    if (part.type !== "text" || part.ignored === true || part.synthetic === true) continue
    if (typeof part.text !== "string") continue
    const trimmed = part.text.trim()
    if (trimmed) chunks.push(trimmed)
  }
  if (chunks.length === 0) return undefined
  // Strip Markdown block structure (headings, GFM tables, code fences, math blocks)
  // while newlines are still intact so cell/row boundaries stay readable in Mailbox.
  const plain = markdownPreviewText(chunks.join("\n\n"))
  const normalized = plain.replace(/\s+/g, " ").trim()
  if (!normalized) return undefined
  const codePoints = Array.from(normalized)
  if (codePoints.length <= MAILBOX_SETTLED_EXCERPT_MAX_CHARS) return normalized
  return `${codePoints.slice(0, MAILBOX_SETTLED_EXCERPT_MAX_CHARS - 1).join("").trimEnd()}…`
}

const SETTLEMENT_BATCH_SIZE = 500

function settledAssistantOutcomes(rows: readonly MailboxSourceRow[]): Map<string, string> {
  const messageIDs = [
    ...new Set(
      rows
        .filter((row) => row.event.type === "task.settled")
        .map((row) => textField(payloadRecord(row.event.payload), "assistantMessageID"))
        .filter((id): id is string => Boolean(id)),
    ),
  ]
  const grouped = new Map<string, Array<{ type?: unknown; text?: unknown; ignored?: unknown; synthetic?: unknown }>>()
  for (let offset = 0; offset < messageIDs.length; offset += SETTLEMENT_BATCH_SIZE) {
    const ids = messageIDs.slice(offset, offset + SETTLEMENT_BATCH_SIZE)
    const partRows = Database.use((db) =>
      db
        .select({ messageID: PartTable.message_id, data: PartTable.data })
        .from(PartTable)
        .where(and(inArray(PartTable.message_id, ids), sql`json_extract(${PartTable.data}, '$.type') = 'text'`))
        .orderBy(asc(PartTable.time_created), asc(PartTable.id))
        .all(),
    )
    for (const part of partRows) {
      const bucket = grouped.get(part.messageID) ?? []
      bucket.push(part.data as { type?: unknown; text?: unknown; ignored?: unknown; synthetic?: unknown })
      grouped.set(part.messageID, bucket)
    }
  }
  const outcomes = new Map<string, string>()
  for (const [messageID, parts] of grouped) {
    const excerpt = formatSettledAssistantExcerpt(parts)
    if (excerpt) outcomes.set(messageID, excerpt)
  }
  return outcomes
}

function systemMailboxBody(
  eventType: string,
  payload: Record<string, unknown>,
  settledOutcomes?: ReadonlyMap<string, string>,
): string {
  if (eventType === "task.settled") {
    const assistantMessageID = textField(payload, "assistantMessageID")
    const assistantExcerpt = assistantMessageID ? settledOutcomes?.get(assistantMessageID) : undefined
    if (assistantExcerpt) return assistantExcerpt
    const err = structuredErrorMessage(payload)
    if (err) return err
    const summary = textField(payload, "summary")
    if (summary && !MACHINE_TASK_SETTLEMENT_SUMMARY_RE.test(summary)) return summary
    return MAILBOX_SETTLED_NEUTRAL_BODY
  }
  const message =
    textField(payload, "details") ??
    textField(payload, "error") ??
    textField(payload, "requestedDecision") ??
    textField(payload, "requested_decision") ??
    textField(payload, "message") ??
    textField(payload, "summary") ??
    structuredErrorMessage(payload)
  if (!message) throw new Error(`Mailbox source event ${eventType} has no user-facing message`)
  return message
}

function mailboxState(): Map<string, MailboxState> {
  const rows = Database.use((db) =>
    db
      .select({ event: ProtocolEventTable })
      .from(ProtocolEventTable)
      .innerJoin(EngineTaskTable, protocolEventTaskJoin())
      .where(eq(ProtocolEventTable.type, MAILBOX_ACKNOWLEDGEMENT_EVENT_TYPE))
      // Every acknowledgement for a given messageID lives on that message's owning
      // task aggregate, where `seq` is strictly monotonic even when `emitted_at` ties.
      .orderBy(desc(ProtocolEventTable.seq), desc(ProtocolEventTable.emitted_at), desc(ProtocolEventTable.id))
      .all(),
  )
  const state = new Map<string, MailboxState>()
  for (const row of rows) {
    const parsed = projectMailboxAcknowledgementPayload(row.event)
    const current = state.get(parsed.messageID) ?? { archiveResolved: false }
    if (parsed.action === "delete" && current.deletedAt === undefined) current.deletedAt = row.event.emitted_at
    if (parsed.action === "read" && current.readAt === undefined) current.readAt = row.event.emitted_at
    if (!current.archiveResolved && (parsed.action === "archive" || parsed.action === "restore")) {
      current.archiveResolved = true
      if (parsed.action === "archive") current.archivedAt = row.event.emitted_at
    }
    state.set(parsed.messageID, current)
  }
  return state
}

function canonicalPresentation(eventType: string) {
  return canonicalMailboxPresentation[eventType as keyof typeof canonicalMailboxPresentation]
}

function mailboxPresentation(eventType: string, payload: Record<string, unknown>) {
  const canonical = canonicalPresentation(eventType)
  if (canonical) return canonical
  if (excludedSystemMailboxEventTypes.has(eventType)) return undefined
  const notify = BusEvent.resolveNotify(eventType, payload)
  if (!notify || notify.tier === 3) return undefined
  return { category: "notification" as const, attention: notify.tier === 1 || notify.badge === true }
}

function mailboxSourceEventTypes(): string[] {
  return [
    ...new Set([MAILBOX_MESSAGE_EVENT_TYPE, ...Object.keys(canonicalMailboxPresentation), ...BusEvent.notifyTypes()]),
  ]
}

function isMailboxSourceEvent(type: string, payload: unknown): boolean {
  if (type === MAILBOX_MESSAGE_EVENT_TYPE) return true
  return mailboxPresentation(type, payloadRecord(payload)) !== undefined
}

function systemMailboxSourceAgentID(
  event: Pick<typeof ProtocolEventTable.$inferSelect, "type" | "source">,
  payload: Record<string, unknown>,
): string {
  // Human operator steering names the addressed worker in payload.agent while
  // the authentic author is recorded on the protocol envelope source ("operator").
  if (event.type === "agent.coordination.requested" && event.source === "operator") {
    return event.source
  }
  return textField(payload, "agent") ?? event.source
}

function interactionPermissionToolNames(rows: readonly MailboxSourceRow[]): Map<string, string> {
  const missingInteractionIDs: string[] = []
  for (const row of rows) {
    if (row.event.type !== "interaction.requested") continue
    const payload = payloadRecord(row.event.payload)
    if (textField(payload, "toolName")) continue
    if (textField(payload, "requestType") !== "permission" && row.event.source !== "interaction.permission") continue
    const interactionID = row.event.interaction_id ?? textField(payload, "interactionID")
    if (interactionID) missingInteractionIDs.push(interactionID)
  }
  const uniqueIDs = [...new Set(missingInteractionIDs)]
  if (uniqueIDs.length === 0) return new Map()
  return Database.use((db) => {
    const resolved = new Map<string, string>()
    const stored = db
      .select()
      .from(EngineInteractionRequestTable)
      .where(inArray(EngineInteractionRequestTable.id, uniqueIDs))
      .all()
    for (const entry of stored) {
      const projected = projectInteractionRowInTransaction(db, entry)
      const toolName = textField(payloadRecord(projected.payload), "toolName")
      if (toolName) resolved.set(entry.id, toolName)
    }
    return resolved
  })
}

function mailboxItemFromRow(input: {
  row: MailboxSourceRow
  state?: MailboxState
  settledOutcomes?: ReadonlyMap<string, string>
  permissionToolNames?: ReadonlyMap<string, string>
}): MailboxItem {
  const { event, taskTitle } = input.row
  const payload = payloadRecord(event.payload)
  if (event.type === MAILBOX_MESSAGE_EVENT_TYPE) {
    const message = projectMailboxAgentMessagePayload(event)
    return MailboxItem.parse({
      id: event.id,
      eventType: event.type,
      category: message.category,
      attention: message.attention,
      subject: message.subject,
      body: message.body,
      evidenceLocators: message.evidenceLocators,
      progress: message.progress,
      sourceAgentID: message.agentID,
      expertSquadID: message.expertSquadID,
      sessionID: message.sessionID,
      taskID: message.taskID,
      taskTitle,
      taskDirectory: input.row.directory,
      orderKey: protocolTimelineOrderKey(event),
      createdAt: event.emitted_at,
      readAt: input.state?.readAt,
      archivedAt: input.state?.archivedAt,
    })
  }

  const presentation = mailboxPresentation(event.type, payload)
  if (!presentation) throw new Error(`Unsupported mailbox source event ${event.type}`)
  const agent = systemMailboxSourceAgentID(event, payload)
  const interactionID =
    event.type === "interaction.requested" ? (event.interaction_id ?? textField(payload, "interactionID")) : undefined
  const toolName =
    event.type === "interaction.requested"
      ? (textField(payload, "toolName") ?? (interactionID ? input.permissionToolNames?.get(interactionID) : undefined))
      : undefined
  return MailboxItem.parse({
    id: event.id,
    eventType: event.type,
    category: presentation.category,
    attention: presentation.attention || payload.blocking === true,
    subject: taskTitle,
    body: systemMailboxBody(event.type, payload, input.settledOutcomes),
    evidenceLocators: evidenceLocatorList(payload, "evidenceLocators"),
    sourceAgentID: agent,
    ...(toolName ? { toolName } : {}),
    sessionID: event.session_id ?? textField(payload, "sessionID") ?? textField(payload, "session_id"),
    taskID: protocolEventTaskID(event),
    taskTitle,
    taskDirectory: input.row.directory,
    orderKey: protocolTimelineOrderKey(event),
    createdAt: event.emitted_at,
    readAt: input.state?.readAt,
    archivedAt: input.state?.archivedAt,
  })
}

function taskNotDeletedSql() {
  return sql`NOT EXISTS (
    SELECT 1
    FROM ${ProtocolEventTable} AS deleted_task_event
    WHERE deleted_task_event.aggregate_type = 'task'
      AND deleted_task_event.aggregate_id = ${EngineTaskTable.id}
      AND deleted_task_event.type = 'task.deleted'
  )`
}

function allMailboxSourceRows(): MailboxSourceRow[] {
  return Database.use((db) =>
    db
      .select({
        event: ProtocolEventTable,
        taskTitle: EngineTaskTable.title,
        directory: sql<string>`COALESCE(${SessionTable.directory}, ${ProjectTable.worktree})`,
        projectName: ProjectTable.name,
      })
      .from(ProtocolEventTable)
      .innerJoin(EngineTaskTable, protocolEventTaskJoin())
      .innerJoin(ProjectTable, eq(ProjectTable.id, EngineTaskTable.project_id))
      .leftJoin(SessionTable, eq(SessionTable.id, EngineTaskTable.session_id))
      .where(and(inArray(ProtocolEventTable.type, mailboxSourceEventTypes()), taskNotDeletedSql()))
      .orderBy(desc(ProtocolEventTable.emitted_at), desc(ProtocolEventTable.id))
      .all(),
  ).filter((row) => isMailboxSourceEvent(row.event.type, row.event.payload))
}

export function listMailbox(input: { view?: MailboxView; cursor?: MailboxCursor; limit?: number; search?: string }): MailboxPage {
  const view = input.view ?? "active"
  const limit = Math.min(MAILBOX_MAX_PAGE_SIZE, Math.max(1, input.limit ?? MAILBOX_DEFAULT_PAGE_SIZE))
  const trimmedSearch = input.search?.trim() ?? ""
  const search = trimmedSearch ? unicodeSimpleCaseFold(trimmedSearch) : ""
  const state = mailboxState()
  const allRows = allMailboxSourceRows()
  let activeCount = 0
  let archivedCount = 0
  let unreadCount = 0
  for (const row of allRows) {
    const itemState = state.get(row.event.id)
    if (itemState?.deletedAt !== undefined) continue
    if (itemState?.archivedAt) archivedCount += 1
    else {
      activeCount += 1
      if (!itemState?.readAt) unreadCount += 1
    }
  }

  const pageRows = allRows.filter((row) => {
    const itemState = state.get(row.event.id)
    if (itemState?.deletedAt !== undefined) return false
    const inView = view === "archived" ? itemState?.archivedAt !== undefined : itemState?.archivedAt === undefined
    if (!inView) return false
    if (!input.cursor) return true
    return (
      row.event.emitted_at < input.cursor.createdAt ||
      (row.event.emitted_at === input.cursor.createdAt && row.event.id < input.cursor.id)
    )
  })
  const items: MailboxItem[] = []
  let hasMore = false
  const batchSize = search ? SETTLEMENT_BATCH_SIZE : limit
  for (let offset = 0; offset < pageRows.length; offset += batchSize) {
    const batch = pageRows.slice(offset, offset + batchSize)
    const settledOutcomes = settledAssistantOutcomes(batch)
    const permissionToolNames = interactionPermissionToolNames(batch)
    for (const row of batch) {
      const item = mailboxItemFromRow({ row, state: state.get(row.event.id), settledOutcomes, permissionToolNames })
      if (search) {
        const fields = [item.subject, item.body, item.sourceAgentID, item.toolName, item.expertSquadID, item.taskTitle,
          item.taskDirectory, item.taskDirectory.replaceAll("\\", "/"), row.projectName]
        if (!fields.some((value) => typeof value === "string" && unicodeSimpleCaseFold(value).includes(search))) continue
      }
      if (items.length === limit) {
        hasMore = true
        break
      }
      items.push(item)
    }
    if (!search) {
      hasMore = pageRows.length > limit
      break
    }
    if (hasMore) break
  }
  const last = hasMore ? items.at(-1) : undefined
  return MailboxPage.parse({
    items,
    nextCursor: last ? { createdAt: last.createdAt, id: last.id } : null,
    unreadCount,
    activeCount,
    archivedCount,
  })
}

export function listRecentTaskMailboxMessages(
  taskID: string,
  limit = MAILBOX_SCHEDULER_MESSAGE_LIMIT,
): MailboxSchedulerMessage[] {
  return ProtocolStore.listTaskScopedEventRowsByType(taskID, MAILBOX_MESSAGE_EVENT_TYPE, {
    order: "emitted_desc",
    limit: Math.max(1, limit),
  }).map((event) => {
    const payload = projectMailboxAgentMessagePayload(event)
    if (payload.taskID !== taskID) {
      throw new Error(`Mailbox event ${event.id} payload task ${payload.taskID} does not match indexed task ${taskID}`)
    }
    return MailboxSchedulerMessage.parse({
      id: event.id,
      taskID: payload.taskID,
      createdAt: event.emitted_at,
      sourceAgentID: payload.agentID,
      expertSquadID: payload.expertSquadID,
      sessionID: payload.sessionID,
      category: payload.category,
      attention: payload.attention,
      subject: payload.subject,
      body: payload.body,
      evidenceLocators: payload.evidenceLocators,
      progress: payload.progress,
    })
  })
}

export function mailboxCorrelationID(input: { sessionID: string; messageID: string; callID: string }): string {
  return `mailbox:${input.sessionID}:${input.messageID}:${input.callID}`
}

export function findCommittedMailboxMessage(input: {
  taskID: string
  sessionID: string
  correlationID: string
}): { id: string; emittedAt: number; payload: MailboxAgentMessagePayloadType } | undefined {
  const existing = Database.use((db) =>
    ProtocolStore.findTaskScopedEventRowInTransaction(db, {
      taskID: input.taskID,
      type: MAILBOX_MESSAGE_EVENT_TYPE,
      sessionID: input.sessionID,
      correlationID: input.correlationID,
    }),
  )
  if (!existing) return undefined
  return {
    id: existing.id,
    emittedAt: existing.emitted_at,
    payload: projectMailboxAgentMessagePayload(existing),
  }
}

export function recordMailboxMessage(input: MailboxAgentMessagePayloadType & { correlationID: string }) {
  const { correlationID, ...payloadInput } = input
  const parsed = MailboxAgentMessagePayload.parse(payloadInput)
  let result: { id: string; createdNow: boolean; payload: MailboxAgentMessagePayloadType } | undefined
  Database.immediateTransaction((db) => {
    const existing = ProtocolStore.findTaskScopedEventRowInTransaction(db, {
      taskID: parsed.taskID,
      type: MAILBOX_MESSAGE_EVENT_TYPE,
      sessionID: parsed.sessionID,
      correlationID,
    })
    if (existing) {
      const payload = projectMailboxAgentMessagePayload(existing)
      if (JSON.stringify(payload) !== JSON.stringify(parsed)) {
        throw new Error(`Mailbox invocation ${correlationID} replay payload drift`)
      }
      result = { id: existing.id, createdNow: false, payload }
      return
    }
    const event = EngineProtocol.emitInTransaction(Event.MailboxMessage, parsed, {
      source: parsed.agentID,
      target: "orchestrator",
      correlationID,
    })
    result = { id: event.id, createdNow: true, payload: parsed }
  })
  if (!result) throw new Error("Mailbox message transaction produced no event")
  return result
}

function mailboxSourceEvent(messageID: string): ProtocolEventRow | undefined {
  const event = Database.use(
    (db) =>
      db
        .select({ event: ProtocolEventTable })
        .from(ProtocolEventTable)
        .innerJoin(EngineTaskTable, protocolEventTaskJoin())
        .where(and(eq(ProtocolEventTable.id, messageID), taskNotDeletedSql()))
        .get()?.event,
  )
  return event && isMailboxSourceEvent(event.type, event.payload) ? event : undefined
}

type MailboxAcknowledgementPayloadType = z.infer<typeof MailboxAcknowledgementPayload>

function emitMailboxAcknowledgement(source: ProtocolEventRow, messageID: string, action: MailboxAction) {
  const taskID = protocolEventTaskID(source)
  if (!taskID) throw new Error(`Mailbox source event ${messageID} has no task identity`)
  const properties = MailboxAcknowledgementPayload.parse({
    taskID,
    messageID,
    action,
    summary: `Mailbox item ${action}`,
  })
  const event = EngineProtocol.emitInTransaction(Event.MailboxAcknowledged, properties, {
    sessionID: source.session_id ?? undefined,
    source: "operator",
    target: source.source,
    causationID: messageID,
    correlationID: messageID,
  })
  return { event, properties }
}

function publishMailboxAcknowledgements(acknowledgements: readonly MailboxAcknowledgementPayloadType[]) {
  for (const properties of acknowledgements) {
    GlobalBus.emit("event", {
      directory: "global",
      payload: {
        type: MAILBOX_ACKNOWLEDGEMENT_EVENT_TYPE,
        properties,
      },
    })
  }
}

export function acknowledgeMailboxItem(input: { messageID: string; action: MailboxAction }) {
  const { response, acknowledgements } = Database.immediateTransaction(() => {
    const source = mailboxSourceEvent(input.messageID)
    if (!source || !protocolEventTaskID(source)) throw new MailboxItemNotFoundError(input.messageID)
    const state = mailboxState().get(input.messageID)
    if (state?.deletedAt !== undefined) throw new MailboxItemNotFoundError(input.messageID)
    const alreadyApplied =
      (input.action === "read" && state?.readAt !== undefined) ||
      (input.action === "archive" && state?.archivedAt !== undefined) ||
      (input.action === "restore" && state?.archivedAt === undefined)
    if (alreadyApplied) {
      return {
        response: { changed: false, messageID: input.messageID, action: input.action },
        acknowledgements: [] as MailboxAcknowledgementPayloadType[],
      }
    }
    const { event, properties } = emitMailboxAcknowledgement(source, input.messageID, input.action)
    return {
      response: { changed: true, eventID: event.id, messageID: input.messageID, action: input.action },
      acknowledgements: [properties],
    }
  })
  publishMailboxAcknowledgements(acknowledgements)
  return response
}

export function acknowledgeAllMailboxItemsRead(): MailboxReadAllResult {
  const { response, acknowledgements } = Database.immediateTransaction(() => {
    const state = mailboxState()
    const committed: MailboxAcknowledgementPayloadType[] = []
    for (const row of allMailboxSourceRows()) {
      const itemState = state.get(row.event.id)
      if (itemState?.deletedAt !== undefined || itemState?.archivedAt !== undefined || itemState?.readAt !== undefined)
        continue
      committed.push(emitMailboxAcknowledgement(row.event, row.event.id, "read").properties)
    }
    return {
      response: MailboxReadAllResult.parse({ changedCount: committed.length }),
      acknowledgements: committed,
    }
  })
  publishMailboxAcknowledgements(acknowledgements)
  return response
}

export function deleteMailboxItems(input: { messageIDs: string[] }): MailboxDeleteResult {
  const messageIDs = [...new Set(input.messageIDs)]
  const { response, acknowledgements } = Database.immediateTransaction(() => {
    const sources = messageIDs.map((messageID) => {
      const source = mailboxSourceEvent(messageID)
      if (!source || !protocolEventTaskID(source)) throw new MailboxItemNotFoundError(messageID)
      return { messageID, source }
    })
    const state = mailboxState()
    const committed: MailboxAcknowledgementPayloadType[] = []
    for (const { messageID, source } of sources) {
      if (state.get(messageID)?.deletedAt !== undefined) continue
      committed.push(emitMailboxAcknowledgement(source, messageID, "delete").properties)
    }
    return {
      response: MailboxDeleteResult.parse({ changedCount: committed.length }),
      acknowledgements: committed,
    }
  })
  publishMailboxAcknowledgements(acknowledgements)
  return response
}

export function isMailboxChangeEventType(type: string, payload?: unknown): boolean {
  return type === MAILBOX_ACKNOWLEDGEMENT_EVENT_TYPE || isMailboxSourceEvent(type, payload)
}
