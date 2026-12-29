import {
  originSourceFromMessageExtra,
  overlayMeta,
  transcriptIdentities,
  type OverlayChannel,
  type OverlayResolvedRole,
} from "@/protocol/message-identity"
import { Message } from "@/session/message"
import { Database, and, eq } from "@/storage/db"
import { MessageTable, PartTable, ToolPartRequestTable } from "@/session/session.sql"
import { taskSession } from "@/engine/task-session-lineage"
import { timelineMessageOrderKey, timelinePartOrderKey, requireTimelineEntityOrderKey } from "@/timeline/order"

type MessageEventIdentity = {
  id: string
  role: string
  author: string
  agent: string
  parentID?: string
  orderKey: string
  originSource: string
}

const messageInfoCache = new Map<string, MessageEventIdentity>()

function rememberMessageInfo(messageID: string, info: MessageEventIdentity) {
  if (!messageID) return
  messageInfoCache.set(messageID, info)
  if (messageInfoCache.size > 500) {
    const first = messageInfoCache.keys().next().value
    if (first) messageInfoCache.delete(first)
  }
}

function eventRecord(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>
}

export function cacheMessageInfo(properties: Record<string, unknown>) {
  const info = eventRecord(properties.info)
  if (typeof info?.id !== "string" || !info.id) return
  if (typeof info.role !== "string" || info.role.length === 0) {
    throw new Error(
      `cacheMessageInfo: message ${info.id} missing info.role — every emitter ` +
        `must set role explicitly; no "assistant" fallback (一个萝卜一个坑).`,
    )
  }
  if (typeof info.orderKey !== "string" || info.orderKey.length === 0) {
    throw new Error(`cacheMessageInfo: message ${info.id} missing info.orderKey`)
  }
  if (typeof info.author !== "string" || info.author.length === 0) {
    throw new Error(`cacheMessageInfo: message ${info.id} missing info.author`)
  }
  if (typeof info.agent !== "string" || info.agent.length === 0) {
    throw new Error(`cacheMessageInfo: message ${info.id} missing info.agent`)
  }
  rememberMessageInfo(info.id, {
    id: info.id,
    role: info.role,
    author: info.author,
    agent: info.agent,
    ...(typeof info.parentID === "string" ? { parentID: info.parentID } : {}),
    orderKey: info.orderKey,
    originSource: originSourceFromMessageExtra(info.extra),
  })
}

function readPersistedMessageInfo(messageID: string): MessageEventIdentity | undefined {
  const row = Database.use((db) =>
    db
      .select({ data: MessageTable.data, timeCreated: MessageTable.time_created })
      .from(MessageTable)
      .where(eq(MessageTable.id, messageID))
      .get(),
  )
  if (!row) return undefined
  const role =
    row.data && typeof row.data === "object" && "role" in row.data
      ? (row.data as Record<string, unknown>).role
      : undefined
  if (typeof role !== "string" || !role) return undefined
  const author =
    row.data && typeof row.data === "object" && "author" in row.data
      ? (row.data as Record<string, unknown>).author
      : undefined
  if (typeof author !== "string" || !author) return undefined
  const agent =
    row.data && typeof row.data === "object" && "agent" in row.data
      ? (row.data as Record<string, unknown>).agent
      : undefined
  if (typeof agent !== "string" || !agent) return undefined
  const originSource =
    row.data && typeof row.data === "object" && "extra" in row.data
      ? originSourceFromMessageExtra((row.data as Record<string, unknown>).extra)
      : undefined
  const info = {
    id: messageID,
    role,
    author,
    agent,
    ...(row.data && typeof row.data === "object" && typeof (row.data as Record<string, unknown>).parentID === "string"
      ? { parentID: (row.data as Record<string, unknown>).parentID as string }
      : {}),
    originSource: originSource ?? "",
    orderKey: timelineMessageOrderKey({
      info: {
        id: messageID,
        time: { created: row.timeCreated },
      },
    }),
  }
  rememberMessageInfo(messageID, info)
  return info
}

function partRecord(properties: Record<string, unknown>): Record<string, unknown> {
  const part = properties.part
  if (!part || typeof part !== "object" || Array.isArray(part)) {
    throw new Error("bridge: part event missing part while enriching event")
  }
  return part as Record<string, unknown>
}

function partOrderKeysForEvent(properties: Record<string, unknown>): { messageOrderKey: string; partOrderKey: string } {
  const part = partRecord(properties)
  const partID = typeof part.id === "string" ? part.id : ""
  const messageID = typeof part.messageID === "string" ? part.messageID : ""
  const sessionID = typeof part.sessionID === "string" ? part.sessionID : ""
  if (!partID || !messageID || !sessionID) {
    throw new Error("bridge: part event missing part id/messageID/sessionID while enriching event")
  }
  const rows = Database.use((db) => {
    const genericPart = db
      .select({ messageID: PartTable.message_id, timeCreated: PartTable.time_created })
      .from(PartTable)
      .where(eq(PartTable.id, partID))
      .get()
    const toolRequest = db
      .select({ messageID: ToolPartRequestTable.message_id, timeCreated: ToolPartRequestTable.time_created })
      .from(ToolPartRequestTable)
      .where(eq(ToolPartRequestTable.id, partID))
      .get()
    if (genericPart && toolRequest) {
      throw new Error(`bridge: part ${partID} has conflicting persisted owners`)
    }
    const part = genericPart ?? toolRequest
    if (part && part.messageID !== messageID) {
      throw new Error(`bridge: part ${partID} belongs to message ${part.messageID}, not ${messageID}`)
    }
    return {
      message: db
        .select({ timeCreated: MessageTable.time_created })
        .from(MessageTable)
        .where(and(eq(MessageTable.id, messageID), eq(MessageTable.session_id, sessionID)))
        .get(),
      part,
    }
  })
  if (!rows.message) throw new Error(`bridge: message ${messageID} missing persisted row while enriching part event`)
  const state = part.state as Record<string, unknown> | undefined
  const pending = part.type === "tool" && state?.status === "pending"
  const draftStart = (state?.time as { start?: unknown } | undefined)?.start
  if (pending && (rows.part || typeof draftStart !== "number" || !Number.isFinite(draftStart))) {
    throw new Error(`bridge: pending Tool input ${partID} has invalid transport ownership`)
  }
  if (!pending && !rows.part) throw new Error(`bridge: part ${partID} missing persisted row while enriching event`)
  const messageOrderKey = timelineMessageOrderKey({
    info: {
      id: messageID,
      time: { created: rows.message.timeCreated },
    },
  })
  const partOrderKey = timelinePartOrderKey({
    id: partID,
    timeCreated: pending ? Math.max(rows.message.timeCreated, draftStart as number) : rows.part!.timeCreated,
  })
  const provided = part.orderKey
  if (typeof provided === "string" && provided.length > 0 && provided !== partOrderKey) {
    throw new Error(`bridge: part ${partID} orderKey drift between payload and persisted row`)
  }
  const eventOrderKey = properties.orderKey
  if (typeof eventOrderKey === "string" && eventOrderKey.length > 0 && eventOrderKey !== messageOrderKey) {
    throw new Error(`bridge: part event ${partID} orderKey drift between payload and owning message`)
  }
  return { messageOrderKey, partOrderKey }
}

function infoForEvent(properties: Record<string, unknown>): {
  id: string
  role: string
  author: string
  agent: string
  parentID?: string
  orderKey: string
  originSource: string
} {
  const info = eventRecord(properties.info)
  if (info && typeof info === "object" && info.role) {
    if (typeof info.orderKey !== "string" || info.orderKey.length === 0) {
      throw new Error(`bridge: message ${String(info.id || "<unknown>")} missing info.orderKey`)
    }
    if (typeof info.author !== "string" || info.author.length === 0) {
      throw new Error(`bridge: message ${String(info.id || "<unknown>")} missing info.author`)
    }
    if (typeof info.agent !== "string" || info.agent.length === 0) {
      throw new Error(`bridge: message ${String(info.id || "<unknown>")} missing info.agent`)
    }
    return {
      id: String(info.id || ""),
      role: String(info.role),
      author: String(info.author),
      agent: String(info.agent),
      ...(typeof info.parentID === "string" ? { parentID: info.parentID } : {}),
      orderKey: info.orderKey,
      originSource: originSourceFromMessageExtra(info.extra),
    }
  }
  const part = eventRecord(properties.part)
  const id = part?.messageID ?? properties.messageID
  const messageID = typeof id === "string" ? id : ""
  if (messageID && messageInfoCache.has(messageID)) {
    return messageInfoCache.get(messageID)!
  }
  if (messageID) {
    const persisted = readPersistedMessageInfo(messageID)
    if (persisted) return persisted
    throw new Error(`bridge: message ${messageID} missing role/author in cache and DB while enriching event`)
  }
  throw new Error("bridge: event missing both info.role/info.author and messageID")
}

/**
 * Stamp resolvedRole / channel / parentSessionID onto every event.
 * Source of truth: session.kind and session.parent_id.
 */
export function enrichMessageEventProperties(
  type: string,
  properties: Record<string, unknown>,
  sessionID: string,
  taskID?: string,
  page?: TranscriptContext,
): Record<string, unknown> {
  const info = infoForEvent(properties)
  let rootSessionID = ""
  if (taskID !== undefined) {
    const persistedRootSessionID = page ? page.rootSessionID : taskSession(taskID)
    if (!persistedRootSessionID) {
      throw new Error(`bridge: task-owned message event for ${taskID} has no persisted root session`)
    }
    rootSessionID = persistedRootSessionID
  }
  const meta = overlayMeta(sessionID, rootSessionID, info, page?.owners.get(sessionID))
  const enriched: Record<string, unknown> = { ...properties, ...meta }

  if (type === Message.Event.PartUpdated.type) {
    const { messageOrderKey, partOrderKey } = partOrderKeysForEvent(properties)
    enriched.part = { ...partRecord(properties), orderKey: partOrderKey }
    enriched.orderKey = messageOrderKey
  } else if (enriched.info && typeof enriched.info === "object") {
    const infoWithMeta: Record<string, unknown> = {
      ...eventRecord(enriched.info),
      ...meta,
      originSource: info.originSource,
    }
    if (typeof infoWithMeta.orderKey !== "string" || infoWithMeta.orderKey.length === 0) {
      throw new Error(`bridge: message ${String(infoWithMeta.id || "<unknown>")} missing info.orderKey`)
    }
    enriched.info = {
      ...infoWithMeta,
      orderKey: infoWithMeta.orderKey,
    }
    enriched.orderKey = info.orderKey
  } else {
    enriched.orderKey = info.orderKey
  }
  enriched.role = info.role
  enriched.author = info.author
  enriched.originSource = info.originSource
  if (info.parentID) enriched.parentMessageID = info.parentID
  return enriched
}

/**
 * Project one already-persisted task message through the same bridge used by
 * live message events. Route responses and live events must expose one
 * identical visible-message contract; otherwise the overlay's immediate
 * ingestion can fail before the matching live event arrives.
 */
export type ProjectedTaskMessage<TInfo extends Message.Info = Message.Info> = {
  info: TInfo & {
    orderKey: string
    resolvedRole: OverlayResolvedRole
    channel: OverlayChannel
    agentID: string
    sessionAgentID: string
    originSource: string
    parentSessionID?: string
  }
  parts: Message.VisiblePart[]
}

// The writer and MessageStore both stamp the key from the same row as the body.
// Only live events need to resolve a transport draft against current storage.
function assertPersistedParts(info: Message.Info, parts: Message.Part[]): asserts parts is Message.VisiblePart[] {
  for (const part of parts) {
    if (part.sessionID !== info.sessionID || part.messageID !== info.id) {
      throw new Error(
        `bridge: part ${part.id} belongs to ${part.sessionID}/${part.messageID}; expected ${info.sessionID}/${info.id}`,
      )
    }
    if (part.type === "tool" && part.state.status === "pending") {
      throw new Error(`bridge: pending Tool input ${part.id} has invalid transport ownership`)
    }
    requireTimelineEntityOrderKey(part.orderKey, "part", part.id)
  }
}

type TranscriptContext = {
  rootSessionID: string | undefined
  owners: ReturnType<typeof transcriptIdentities>
}

export function projectPersistedTaskTranscript<TInfo extends Message.Info>(
  messages: { info: TInfo; parts: Message.Part[] }[],
  taskID: string,
) {
  const page = { rootSessionID: taskSession(taskID), owners: transcriptIdentities(messages) }
  return messages.map((message) => projectPersistedMessage(message, taskID, page))
}

export function projectPersistedSessionTranscript<TInfo extends Message.Info>(
  messages: readonly { info: TInfo; parts: Message.Part[] }[],
) {
  const page = { rootSessionID: undefined, owners: transcriptIdentities(messages) }
  return messages.map(message => projectPersistedMessage(message, undefined, page))
}

function projectPersistedMessage<TInfo extends Message.Info>(
  message: { info: TInfo; parts: Message.Part[] },
  taskID?: string,
  page?: TranscriptContext,
): ProjectedTaskMessage<TInfo> {
  const sessionID = message.info.sessionID
  const messageProperties = enrichMessageEventProperties(
    Message.Event.Updated.type,
    { info: message.info },
    sessionID,
    taskID,
    page,
  )
  assertPersistedParts(message.info, message.parts)
  return {
    info: messageProperties.info as ProjectedTaskMessage<TInfo>["info"],
    parts: message.parts,
  }
}

export function projectPersistedSessionMessage<TInfo extends Message.Info>(message: {
  info: TInfo
  parts: Message.Part[]
}): ProjectedTaskMessage<TInfo> {
  return projectPersistedMessage(message)
}

export function projectPersistedTaskMessage<TInfo extends Message.Info>(
  message: { info: TInfo; parts: Message.Part[] },
  taskID: string,
): ProjectedTaskMessage<TInfo> {
  return projectPersistedMessage(message, taskID)
}
