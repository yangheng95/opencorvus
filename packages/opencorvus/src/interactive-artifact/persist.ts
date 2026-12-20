import { isDeepStrictEqual } from "node:util"
import { Identifier } from "@/id/id"
import { BusEvent } from "@/bus/bus-event"
import { GlobalBus } from "@/bus/global"
import { Instance } from "@/project/instance"
import {
  InteractiveArtifactTable,
  MessageTable,
  SessionTable,
  PartTable,
  ToolPartOutcomeTable,
  ToolPartRequestTable,
} from "@/session/session.sql"
import type { Message } from "@/session/message"
import { projectToolPartInTransaction } from "@/session/tool-part-facts"
import { attachmentNameFromUrl } from "@opencorvus-ai/transport-protocol"
import { AttachmentStore } from "@/storage/attachment-store"
import { Database, and, eq, sql } from "@/storage/db"
import { NamedError } from "@opencorvus-ai/util/error"
import { projectCandlestickSeries } from "@opencorvus-ai/util/candlestick-series"
import { createHash } from "node:crypto"
import z from "zod"
import {
  InteractiveArtifactPayload,
  McpAppResultFields,
  McpAppToolLifecycle,
  type InteractiveArtifactRecord,
} from "./schema"

export const McpAppLifecycleChanged = BusEvent.define(
  "interactive-artifact.mcp-app.lifecycle.changed",
  z.object({
    sessionID: z.string(),
    artifactID: z.string(),
  }),
)

export const InteractiveArtifactCorruptionError = NamedError.create(
  "InteractiveArtifactCorruptionError",
  z.object({
    message: z.string(),
    artifactID: z.string(),
  }),
)

export const InteractiveArtifactCandlestickTimeConflictError = NamedError.create(
  "InteractiveArtifactCandlestickTimeConflictError",
  z.object({
    message: z.string(),
    time: z.number().int().positive(),
    rows: z.tuple([z.number().int().positive(), z.number().int().positive()]),
  }),
)

export const InteractiveArtifactCandlestickTimeRangeError = NamedError.create(
  "InteractiveArtifactCandlestickTimeRangeError",
  z.object({
    message: z.string(),
    time: z.number().int().positive(),
    row: z.number().int().positive(),
    maxTime: z.number().int().positive(),
  }),
)

export function interactiveArtifactAttachments(payload: InteractiveArtifactPayload) {
  const direct =
    payload.renderer === "media@1" || payload.renderer === "file-preview@1" || payload.renderer === "model-3d@1"
      ? payload.source
      : undefined
  const presentation =
    payload.renderer === "presentation@1" ? payload.slides.flatMap((slide) => (slide.image ? [slide.image] : [])) : []
  const notebook =
    payload.renderer === "notebook@1"
      ? payload.cells.flatMap((cell) =>
          cell.kind === "code"
            ? cell.outputs.flatMap((output) => (output.kind === "media" ? [output.source] : []))
            : [],
        )
      : []
  const modelPoster = payload.renderer === "model-3d@1" && payload.poster ? [payload.poster] : []
  return [...(direct ? [direct] : []), ...presentation, ...notebook, ...modelPoster]
}

function gltfUsesOnlyEmbeddedResources(value: unknown): boolean {
  const pending: unknown[] = [value]
  while (pending.length) {
    const current = pending.pop()
    if (!current || typeof current !== "object") continue
    if (Array.isArray(current)) {
      pending.push(...current)
      continue
    }
    for (const [key, child] of Object.entries(current as Record<string, unknown>)) {
      if (key === "uri" && (typeof child !== "string" || !child.startsWith("data:"))) return false
      pending.push(child)
    }
  }
  return true
}

function validateEmbeddedGltf(bytes: Buffer) {
  let document: unknown
  try {
    document = JSON.parse(bytes.toString("utf8"))
  } catch {
    throw new Error("3D model glTF attachment must contain valid JSON")
  }
  const asset =
    document && typeof document === "object" && !Array.isArray(document)
      ? (document as Record<string, unknown>).asset
      : undefined
  if (
    !asset ||
    typeof asset !== "object" ||
    Array.isArray(asset) ||
    (asset as Record<string, unknown>).version !== "2.0"
  ) {
    throw new Error("3D model glTF attachment must declare asset.version 2.0")
  }
  if (!gltfUsesOnlyEmbeddedResources(document)) {
    throw new Error("3D model glTF attachment resources must be embedded data URIs")
  }
}

export async function validateInteractiveArtifact(
  payload: InteractiveArtifactPayload,
  read: (ref: { url: string; mime: string }) => ReturnType<typeof AttachmentStore.readVerifiedReference>,
) {
  if (payload.renderer === "candlestick@1") {
    const projection = projectCandlestickSeries(payload.series)
    if (projection.kind === "time-out-of-range") {
      throw new InteractiveArtifactCandlestickTimeRangeError({
        message: `Candlestick row ${projection.row} has time ${projection.time} Unix seconds, exceeding the supported date maximum ${projection.maxTime}. Preserve the original timestamp in the source.`,
        time: projection.time,
        row: projection.row,
        maxTime: projection.maxTime,
      })
    }
    if (projection.kind === "duplicate-time") {
      throw new InteractiveArtifactCandlestickTimeConflictError({
        message: `Candlestick rows ${projection.rows.join(" and ")} share time ${projection.time}. Each time can represent only one interval; use a table to preserve separate same-time observations without merging or changing timestamps.`,
        time: projection.time,
        rows: projection.rows,
      })
    }
  }
  if (
    payload.renderer === "mcp-app@1" &&
    createHash("sha256").update(payload.resource.html).digest("hex") !== payload.resource.sha
  ) {
    throw new Error("MCP App resource snapshot digest does not match the supplied HTML")
  }
  await Promise.all(
    interactiveArtifactAttachments(payload).map(async (reference) => {
      const { reference: canonical, bytes } = await read(reference)
      if (canonical.sha !== reference.sha || canonical.size !== reference.size || canonical.mime !== reference.mime) {
        throw new Error(`attachment payload does not match canonical metadata: ${reference.url}`)
      }
      if (payload.renderer === "model-3d@1" && reference === payload.source && reference.mime.toLowerCase() === "model/gltf+json") {
        validateEmbeddedGltf(bytes)
      }
    }),
  )
}

export function interactivePublicationID(requestPartID: string, ordinal: number) {
  if (typeof requestPartID !== "string" || !requestPartID.trim() || !Number.isSafeInteger(ordinal) || ordinal < 0)
    throw new Error("Interactive publication requires a Tool request Part and ordinal")
  return Identifier.deterministic("artifact", `interactive-artifact\0${requestPartID}\0${ordinal}`)
}

export const InteractiveArtifactConflictError = NamedError.create(
  "InteractiveArtifactConflictError",
  z.object({ artifactID: z.string(), message: z.string() }),
)

export async function prepareInteractiveArtifactRecord(input: {
  id: string
  sessionID: string
  messageID: string
  mcpToolCallID?: string
  payload: unknown
}): Promise<InteractiveArtifactRecord> {
  const payload = InteractiveArtifactPayload.parse(input.payload)
  const owner = Database.use((db) =>
    db
      .select({ projectID: SessionTable.project_id })
      .from(MessageTable)
      .innerJoin(SessionTable, eq(MessageTable.session_id, SessionTable.id))
      .where(and(eq(MessageTable.id, input.messageID), eq(MessageTable.session_id, input.sessionID)))
      .get(),
  )
  if (!owner) throw new Error(`Interactive artifact owner message not found: ${input.messageID}`)
  if (payload.renderer === "chart@1" || payload.renderer === "dashboard@1") {
    const { validateVegaPublication } = await import("./vega-publication")
    validateVegaPublication(payload)
  }
  await validateInteractiveArtifact(payload, ({ url, mime }) =>
    AttachmentStore.readVerifiedReference({ projectID: owner.projectID, url, mime }),
  )
  const timeCreated = Date.now()
  return {
    id: input.id,
    sessionID: input.sessionID,
    messageID: input.messageID,
    ...(input.mcpToolCallID !== undefined && { mcpToolCallID: input.mcpToolCallID }),
    payload,
    timeCreated,
    timeUpdated: timeCreated,
  }
}

export async function prepareInteractiveArtifact(input: {
  sessionID: string
  messageID: string
  requestPartID: string
  ordinal: number
  payload: unknown
  signal?: AbortSignal
}) {
  input.signal?.throwIfAborted()
  const record = await prepareInteractiveArtifactRecord({ ...input, id: interactivePublicationID(input.requestPartID, input.ordinal) })
  input.signal?.throwIfAborted()
  return record
}

export function insertInteractiveArtifactInTransaction(db: Database.TxOrDb, record: InteractiveArtifactRecord) {
  const { id, messageID, sessionID, payload } = record
  const callID = record.mcpToolCallID ?? null
  if (callID !== null && (!callID.trim() || payload.renderer !== "mcp-app@1")) {
    throw new InteractiveArtifactConflictError({ artifactID: id, message: "Invalid MCP App tool call binding" })
  }
  const owner = db
    .select({ sessionID: MessageTable.session_id })
    .from(MessageTable)
    .where(eq(MessageTable.id, messageID))
    .get()
  if (owner?.sessionID !== sessionID) throw new Error(`Interactive artifact owner message not found: ${messageID}`)
  const table = InteractiveArtifactTable
  const prior = db.select().from(table).where(eq(table.id, id)).get()
  if (prior) {
    if (prior.message_id !== messageID || prior.mcp_tool_call_id !== callID ||
      !isDeepStrictEqual(prior.payload, JSON.parse(JSON.stringify(payload))))
      throw new InteractiveArtifactConflictError({
        artifactID: id,
        message: `Conflicting interactive artifact publication ${id}`,
      })
    return { ...record, timeCreated: prior.time_created, timeUpdated: prior.time_updated }
  }
  db.insert(table)
    .values({
      id,
      message_id: messageID,
      mcp_tool_call_id: callID,
      payload,
      time_created: record.timeCreated,
      time_updated: record.timeUpdated,
    })
    .run()
  return record
}

export async function publishInteractiveArtifact(input: { sessionID: string; messageID: string; payload: unknown }) {
  const record = await prepareInteractiveArtifactRecord({ ...input, id: Identifier.ascending("artifact") })
  return Database.immediateTransaction((db) => insertInteractiveArtifactInTransaction(db, record))
}

export function findInteractiveArtifact(input: {
  sessionID: string
  artifactID: string
  projectID: string
}): InteractiveArtifactRecord | undefined {
  const row = Database.use((db) =>
    db
      .select({
        artifact: InteractiveArtifactTable,
        sessionID: MessageTable.session_id,
      })
      .from(InteractiveArtifactTable)
      .innerJoin(MessageTable, eq(InteractiveArtifactTable.message_id, MessageTable.id))
      .innerJoin(SessionTable, eq(MessageTable.session_id, SessionTable.id))
      .where(
        and(
          eq(InteractiveArtifactTable.id, input.artifactID),
          eq(MessageTable.session_id, input.sessionID),
          eq(SessionTable.project_id, input.projectID),
        ),
      )
      .get(),
  )
  if (!row) return undefined
  const parsed = InteractiveArtifactPayload.safeParse(row.artifact.payload)
  if (!parsed.success) {
    throw new InteractiveArtifactCorruptionError({
      message: `Interactive artifact payload is corrupt: ${parsed.error.message}`,
      artifactID: row.artifact.id,
    })
  }
  if (
    parsed.data.renderer === "mcp-app@1" &&
    createHash("sha256").update(parsed.data.resource.html).digest("hex") !== parsed.data.resource.sha
  ) {
    throw new InteractiveArtifactCorruptionError({
      message: "MCP App resource snapshot digest does not match the stored HTML",
      artifactID: row.artifact.id,
    })
  }
  const completed = Database.use((db) =>
    db
      .select({ data: ToolPartOutcomeTable.data })
      .from(PartTable)
      .innerJoin(
        ToolPartOutcomeTable,
        eq(ToolPartOutcomeTable.request_part_id, sql<string>`json_extract(${PartTable.data}, '$.toolPartID')`),
      )
      .where(
        and(
          eq(PartTable.message_id, row.artifact.message_id),
          sql`json_extract(${PartTable.data}, '$.type') = 'interactive-artifact'`,
          sql`json_extract(${PartTable.data}, '$.artifactID') = ${row.artifact.id}`,
        ),
      )
      .all(),
  )
  const downloads = new Map<string, NonNullable<InteractiveArtifactRecord["downloads"]>[number]>()
  for (const { data } of completed) {
    if (data.outcome !== "completed" || data.metadata.sourceSha === undefined) continue
    const sha = data.metadata.sourceSha
    const attachment =
      typeof sha === "string" && /^[a-f0-9]{64}$/.test(sha)
        ? data.attachments?.find((file) => {
            const located = attachmentNameFromUrl(file.url)
            return located?.projectID === input.projectID && located.name.startsWith(`${sha}.`)
          })
        : undefined
    if (!attachment)
      throw new InteractiveArtifactCorruptionError({
        message: "Interactive artifact producing Tool has no attachment matching its declared source identity",
        artifactID: row.artifact.id,
      })
    downloads.set(attachment.url, {
      url: attachment.url,
      mime: attachment.mime,
      ...(attachment.filename ? { filename: attachment.filename } : {}),
    })
  }
  return {
    id: row.artifact.id,
    sessionID: row.sessionID,
    messageID: row.artifact.message_id,
    ...(row.artifact.mcp_tool_call_id !== null && { mcpToolCallID: row.artifact.mcp_tool_call_id }),
    payload: parsed.data,
    ...(downloads.size ? { downloads: [...downloads.values()] } : {}),
    timeCreated: row.artifact.time_created,
    timeUpdated: row.artifact.time_updated,
  }
}

/** Commit copied snapshots with their new Messages in the caller's atomic fork. */
export function copyMessageInteractiveArtifactsInTransaction(
  db: Database.TxOrDb,
  input: {
    projectID: string
    sourceSessionID: string
    sessionID: string
    messages: readonly { sourceMessageID: string; messageID: string; artifacts: ReadonlyMap<string, string> }[]
  },
): void {
  Database.requireActiveTransaction("copyMessageInteractiveArtifactsInTransaction")
  for (const message of input.messages) {
    if (!message.artifacts.size) continue
    const target = db.select({ id: MessageTable.id }).from(MessageTable)
      .innerJoin(SessionTable, eq(MessageTable.session_id, SessionTable.id))
      .where(and(eq(MessageTable.id, message.messageID), eq(MessageTable.session_id, input.sessionID),
        eq(SessionTable.project_id, input.projectID))).get()
    if (!target) throw new Error(`Copied interactive artifact Message not found: ${message.messageID}`)
    for (const [sourceID, id] of message.artifacts) {
      const source = db.select({ artifact: InteractiveArtifactTable }).from(InteractiveArtifactTable)
        .innerJoin(MessageTable, eq(InteractiveArtifactTable.message_id, MessageTable.id))
        .innerJoin(SessionTable, eq(MessageTable.session_id, SessionTable.id))
        .where(and(eq(InteractiveArtifactTable.id, sourceID), eq(MessageTable.id, message.sourceMessageID),
          eq(MessageTable.session_id, input.sourceSessionID), eq(SessionTable.project_id, input.projectID))).get()
      if (!source) throw new InteractiveArtifactCorruptionError({
        artifactID: sourceID,
        message: `Copied Message ${message.sourceMessageID} has no owned interactive artifact ${sourceID}`,
      })
      db.insert(InteractiveArtifactTable).values({
        ...source.artifact, id, message_id: message.messageID,
      }).run()
    }
    settleMcpAppsInTransaction(db, { sessionID: input.sessionID, messageID: message.messageID }, {
      reason: "Copied history has no live MCP App tool execution",
    })
  }
}

export function updateMcpAppToolLifecycle(input: {
  sessionID: string
  artifactID: string
  mcpToolCallID?: string
  projectID: string
  lifecycle: z.input<typeof McpAppToolLifecycle>
}): InteractiveArtifactRecord {
  return Database.immediateTransaction(db => {
    const current = findInteractiveArtifact(input)
    if (!current || current.mcpToolCallID !== input.mcpToolCallID) {
      throw new InteractiveArtifactConflictError({ artifactID: input.artifactID, message: "MCP App call owner changed" })
    }
    return writeLifecycle(db, current, input.lifecycle)
  })
}

function writeLifecycle(
  db: Database.TxOrDb,
  current: InteractiveArtifactRecord,
  lifecycle: z.input<typeof McpAppToolLifecycle>,
): InteractiveArtifactRecord {
  Database.requireActiveTransaction("writeLifecycle")
  if (current.payload.renderer !== "mcp-app@1") {
    throw new InteractiveArtifactCorruptionError({ artifactID: current.id, message: "Expected an MCP App artifact" })
  }
  const previous = current.payload.tool.lifecycle
  if (previous.status !== "input-streaming" && previous.status !== "running") return current
  if (previous.status === "running" && lifecycle.status === "input-streaming") return current
  if (isDeepStrictEqual(previous, lifecycle)) return current
  const payload = InteractiveArtifactPayload.parse({
    ...current.payload,
    tool: { ...current.payload.tool, lifecycle },
  })
  const timeUpdated = Math.max(Date.now(), current.timeUpdated + 1)
  db.update(InteractiveArtifactTable)
    .set({ payload, time_updated: timeUpdated })
    .where(eq(InteractiveArtifactTable.id, current.id))
    .run()
  const directory = Instance.directory
  Database.effect(() => {
    GlobalBus.emit("event", {
      directory,
      payload: {
        type: McpAppLifecycleChanged.type,
        properties: { sessionID: current.sessionID, artifactID: current.id },
      },
    })
  })
  return { ...current, payload, timeUpdated }
}

/** The permission receipt can survive a restart before the Tool outcome write.
 * Project only protocol fields, never Session titles, notices or attachments. */
function completedAppResult(value: unknown, output: string) {
  if (value && typeof value === "object" && "content" in value && Array.isArray(value.content)) {
    return McpAppResultFields.parse(value)
  }
  return { content: [{ type: "text", text: output }] }
}

/** The caller has already checked the immutable Message and Tool request owners.
 * A streaming draft can precede the durable request or be abandoned without one. */
export function settleMcpAppsInTransaction(
  db: Database.TxOrDb,
  owner: { sessionID: string; messageID: string },
  settlement: { tool: Message.ToolPart; result?: unknown } | { reason: string; interrupted?: boolean },
) {
  Database.requireActiveTransaction("settleMcpAppsInTransaction")
  const table = InteractiveArtifactTable
  const exact = "tool" in settlement ? settlement.tool : undefined
  const pending = db.select({ id: table.id, mcp_tool_call_id: table.mcp_tool_call_id }).from(table).where(and(
    eq(table.message_id, owner.messageID),
    // A pre-v23 abandoned App has no trustworthy call identifier. Cancel
    // that snapshot only on actual interruption, never infer it from a name.
    exact ? eq(table.mcp_tool_call_id, exact.callID)
      : "interrupted" in settlement && settlement.interrupted
        ? sql`json_extract(${table.payload}, '$.renderer') = 'mcp-app@1'`
        : sql`${table.mcp_tool_call_id} IS NOT NULL`,
    sql`json_extract(${table.payload}, '$.tool.lifecycle.status') IN ('input-streaming','running')`,
  )).all()
  for (const row of pending) {
    const current = findInteractiveArtifact({
      sessionID: owner.sessionID, projectID: Instance.project.id, artifactID: row.id,
    })
    if (!current || current.payload.renderer !== "mcp-app@1") {
      throw new InteractiveArtifactCorruptionError({ artifactID: row.id, message: "Invalid MCP App call owner" })
    }
    const previous = current.payload.tool.lifecycle
    const originalInput = "input" in previous ? previous.input : previous.partialInput
    let tool = exact
    if (!tool && row.mcp_tool_call_id !== null) {
      const request = db.select().from(ToolPartRequestTable).where(and(
        eq(ToolPartRequestTable.message_id, owner.messageID),
        sql`json_extract(${ToolPartRequestTable.data}, '$.callID') = ${row.mcp_tool_call_id}`,
      )).get()
      if (request) tool = projectToolPartInTransaction(db, request, owner.sessionID)
    }
    const state = tool?.state
    const input = state?.input && typeof state.input === "object" && !Array.isArray(state.input)
      ? state.input as Record<string, unknown> : originalInput
    if (state?.status === "completed") {
      writeLifecycle(db, current, {
        status: "completed", input,
        result: completedAppResult("result" in settlement ? settlement.result : undefined, state.output),
      })
    } else if (state?.status === "error") {
      const message = boundedMcpAppMessage(state.failure.message)
      const cancelled = state.failure.name === "AbortError" || state.failure.name === "ExecutionCancellationError"
      writeLifecycle(db, current, cancelled
        ? { status: "cancelled", input, reason: message }
        : { status: "error", input, message })
    } else if ("reason" in settlement) {
      writeLifecycle(db, current, {
        status: "cancelled", input, reason: boundedMcpAppMessage(settlement.reason),
      })
    }
  }
}

export function boundedMcpAppMessage(value: string) {
  const text = value.trim() || "MCP App tool execution failed"
  const last = text.charCodeAt(1_999)
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? 1_999 : 2_000)
}
