import { FifoPermitPool } from "@/util/queue"
import { isDeepStrictEqual } from "node:util"
import { Identifier } from "@/id/id"
import { InteractiveArtifactTable, MessageTable, SessionTable } from "@/session/session.sql"
import { AttachmentStore } from "@/storage/attachment-store"
import { sameMimeIdentity } from "@/storage/attachment-names"
import { Database, and, eq } from "@/storage/db"
import { NamedError } from "@opencorvus-ai/util/error"
import { projectCandlestickSeries } from "@opencorvus-ai/util/candlestick-series"
import { createHash } from "node:crypto"
import z from "zod"
import { InteractiveArtifactPayload, type InteractiveArtifactRecord } from "./schema"
import { copiedAppParticipantBindings } from "./copy"
import {
  syncInteractiveArtifactInTransaction,
  type ToolAttachmentInput,
} from "@/artifact-space/indexer"
import {
  InteractiveArtifactConflictError,
  InteractiveArtifactCorruptionError,
  McpAppLifecycleChanged,
  boundedMcpAppMessage,
  findInteractiveArtifact,
  settleMcpAppsInTransaction,
  updateMcpAppToolLifecycle,
} from "./mcp-app-settlement"

export {
  InteractiveArtifactConflictError,
  InteractiveArtifactCorruptionError,
  McpAppLifecycleChanged,
  boundedMcpAppMessage,
  findInteractiveArtifact,
  settleMcpAppsInTransaction,
  updateMcpAppToolLifecycle,
}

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
      for (const item of current) pending.push(item)
      continue
    }
    for (const [key, child] of Object.entries(current as Record<string, unknown>)) {
      if (key === "uri" && (typeof child !== "string" || !child.startsWith("data:"))) return false
      pending.push(child)
    }
  }
  return true
}

function binaryGltfJson(bytes: Buffer) {
  const invalid = () => new Error("Invalid binary glTF 2.0 container")
  if (bytes.length < 20 || bytes.readUInt32LE(0) !== 0x46546c67 ||
      bytes.readUInt32LE(4) !== 2 || bytes.readUInt32LE(8) !== bytes.length) throw invalid()
  let json: Buffer | undefined
  for (let start = 12; start < bytes.length;) {
    if (start + 8 > bytes.length) throw invalid()
    const size = bytes.readUInt32LE(start)
    const type = bytes.readUInt32LE(start + 4)
    const end = start + 8 + size
    if (size % 4 !== 0 || end > bytes.length) throw invalid()
    if (type === 0x4e4f534a) {
      if (start !== 12 || !size) throw invalid()
      json = bytes.subarray(start + 8, end)
    } else if (!json || (type === 0x004e4942 && start !== 20 + json.length)) throw invalid()
    start = end
  }
  if (!json) throw invalid()
  return json
}

function validateEmbeddedGltf(bytes: Buffer) {
  let document: unknown
  try {
    document = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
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

// Bound verified file handles across simultaneous publications, including
// delegated sessions. Each caller retains its own ordered reference checks.
const attachmentReads = new FifoPermitPool(4)

export async function validateInteractiveArtifact(
  payload: InteractiveArtifactPayload,
  read: (ref: { url: string; mime: string }) => ReturnType<typeof AttachmentStore.readVerifiedReference>,
  signal?: AbortSignal,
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
  for (const reference of interactiveArtifactAttachments(payload)) {
    await attachmentReads.run(async () => {
      signal?.throwIfAborted()
      const { reference: canonical, bytes } = await read(reference)
      if (
        canonical.sha !== reference.sha ||
        canonical.size !== reference.size ||
        !sameMimeIdentity(canonical.mime, reference.mime)
      ) {
        throw new Error(`attachment payload does not match canonical metadata: ${reference.url}`)
      }
      if (payload.renderer === "model-3d@1" && reference === payload.source) {
        validateEmbeddedGltf(reference.mime.toLowerCase() === "model/gltf-binary" ? binaryGltfJson(bytes) : bytes)
      }
      signal?.throwIfAborted()
    }, signal)
  }
}

export function interactivePublicationID(requestPartID: string, ordinal: number) {
  if (typeof requestPartID !== "string" || !requestPartID.trim() || !Number.isSafeInteger(ordinal) || ordinal < 0)
    throw new Error("Interactive publication requires a Tool request Part and ordinal")
  return Identifier.deterministic("artifact", `interactive-artifact\0${requestPartID}\0${ordinal}`)
}

export async function prepareInteractiveArtifactRecord(input: {
  id: string
  sessionID: string
  messageID: string
  mcpToolCallID?: string
  signal?: AbortSignal
  payload: unknown
}): Promise<InteractiveArtifactRecord> {
  let payload = InteractiveArtifactPayload.parse(input.payload)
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
    payload = validateVegaPublication(payload)
  }
  await validateInteractiveArtifact(payload, ({ url, mime }) =>
    AttachmentStore.readVerifiedReference({ projectID: owner.projectID, url, mime, signal: input.signal }),
    input.signal,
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

export function insertInteractiveArtifactInTransaction(
  db: Database.TxOrDb,
  record: InteractiveArtifactRecord,
  options?: {
    toolName?: string
    toolAttachments?: readonly ToolAttachmentInput[]
    knownAttachmentSizes?: ReadonlyMap<string, number>
  },
) {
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
    const existing = { ...record, timeCreated: prior.time_created, timeUpdated: prior.time_updated }
    syncInteractiveArtifactInTransaction(db, {
      record: existing,
      toolName: options?.toolName,
      toolAttachments: options?.toolAttachments,
      knownAttachmentSizes: options?.knownAttachmentSizes,
    })
    return existing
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
  syncInteractiveArtifactInTransaction(db, {
    record,
    toolName: options?.toolName,
    toolAttachments: options?.toolAttachments,
    knownAttachmentSizes: options?.knownAttachmentSizes,
  })
  return record
}

export async function publishInteractiveArtifact(input: { sessionID: string; messageID: string; payload: unknown }) {
  const record = await prepareInteractiveArtifactRecord({ ...input, id: Identifier.ascending("artifact") })
  return Database.immediateTransaction((db) => insertInteractiveArtifactInTransaction(db, record))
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
  const apps = new Map<string, string>()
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
      if (source.artifact.payload.renderer === "mcp-app@1") apps.set(sourceID, id)
      syncInteractiveArtifactInTransaction(db, {
        record: {
          id,
          sessionID: input.sessionID,
          messageID: message.messageID,
          ...(source.artifact.mcp_tool_call_id ? { mcpToolCallID: source.artifact.mcp_tool_call_id } : {}),
          payload: source.artifact.payload,
          timeCreated: source.artifact.time_created,
          timeUpdated: source.artifact.time_updated,
        },
      })
    }
    settleMcpAppsInTransaction(db, { sessionID: input.sessionID, messageID: message.messageID }, {
      reason: "Copied history has no live MCP App tool execution",
    })
  }
  if (apps.size) db.run(copiedAppParticipantBindings(input.sessionID, apps))
}
