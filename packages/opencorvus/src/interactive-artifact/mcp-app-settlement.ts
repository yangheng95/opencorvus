import { createHash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import z from "zod"
import { BusEvent } from "@/bus/bus-event"
import { GlobalBus } from "@/bus/global"
import { Instance } from "@/project/instance"
import type { Message } from "@/session/message"
import { sessionNotDeletedSql } from "@/session/retention-predicate"
import {
  InteractiveArtifactTable,
  MessageTable,
  PartTable,
  SessionTable,
  ToolPartOutcomeTable,
  ToolPartRequestTable,
} from "@/session/session.sql"
import { projectToolPartInTransaction } from "@/session/tool-part-facts"
import { Database, and, eq, sql } from "@/storage/db"
import { attachmentNameFromUrl } from "@opencorvus-ai/transport-protocol"
import { NamedError } from "@opencorvus-ai/util/error"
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

export const InteractiveArtifactConflictError = NamedError.create(
  "InteractiveArtifactConflictError",
  z.object({ artifactID: z.string(), message: z.string() }),
)

export function findInteractiveArtifact(input: {
  sessionID: string
  artifactID: string
  projectID: string
}): InteractiveArtifactRecord | undefined {
  const row = Database.use((db) =>
    db
      .select({
        id: InteractiveArtifactTable.id,
        message_id: InteractiveArtifactTable.message_id,
        mcp_tool_call_id: InteractiveArtifactTable.mcp_tool_call_id,
        rawPayload: sql<unknown>`${InteractiveArtifactTable.payload}`,
        time_created: InteractiveArtifactTable.time_created,
        time_updated: InteractiveArtifactTable.time_updated,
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
          sessionNotDeletedSql(SessionTable.id),
        ),
      )
      .get(),
  )
  if (!row) return undefined
  let decodedPayload: unknown
  if (typeof row.rawPayload === "string") {
    try {
      decodedPayload = JSON.parse(row.rawPayload)
    } catch (error) {
      throw new InteractiveArtifactCorruptionError({
        message: `Interactive artifact payload JSON is corrupt: ${error instanceof Error ? error.message : String(error)}`,
        artifactID: row.id,
      })
    }
  } else {
    decodedPayload = row.rawPayload
  }
  const parsed = InteractiveArtifactPayload.safeParse(decodedPayload)
  if (!parsed.success) {
    throw new InteractiveArtifactCorruptionError({
      message: `Interactive artifact payload is corrupt: ${parsed.error.message}`,
      artifactID: row.id,
    })
  }
  if (
    parsed.data.renderer === "mcp-app@1" &&
    createHash("sha256").update(parsed.data.resource.html).digest("hex") !== parsed.data.resource.sha
  ) {
    throw new InteractiveArtifactCorruptionError({
      message: "MCP App resource snapshot digest does not match the stored HTML",
      artifactID: row.id,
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
          eq(PartTable.message_id, row.message_id),
          sql`json_extract(${PartTable.data}, '$.type') = 'interactive-artifact'`,
          sql`json_extract(${PartTable.data}, '$.artifactID') = ${row.id}`,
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
        artifactID: row.id,
      })
    downloads.set(attachment.url, {
      url: attachment.url,
      mime: attachment.mime,
      ...(attachment.filename ? { filename: attachment.filename } : {}),
    })
  }
  return {
    id: row.id,
    sessionID: row.sessionID,
    messageID: row.message_id,
    ...(row.mcp_tool_call_id !== null && { mcpToolCallID: row.mcp_tool_call_id }),
    payload: parsed.data,
    ...(downloads.size ? { downloads: [...downloads.values()] } : {}),
    timeCreated: row.time_created,
    timeUpdated: row.time_updated,
  }
}

export function updateMcpAppToolLifecycle(input: {
  sessionID: string
  artifactID: string
  mcpToolCallID?: string
  projectID: string
  lifecycle: z.input<typeof McpAppToolLifecycle>
}): InteractiveArtifactRecord {
  return Database.immediateTransaction((db) => {
    const current = findInteractiveArtifact(input)
    if (!current || current.mcpToolCallID !== input.mcpToolCallID) {
      throw new InteractiveArtifactConflictError({
        artifactID: input.artifactID,
        message: "MCP App call owner changed",
      })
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
    throw new InteractiveArtifactCorruptionError({
      artifactID: current.id,
      message: "Expected an MCP App artifact",
    })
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
export function completedAppLifecycle(input: Record<string, unknown>, value: unknown): z.input<typeof McpAppToolLifecycle> {
  const receipt = McpAppResultFields.safeParse(value)
  if (!receipt.success) {
    return { status: "error", input, message: "MCP_APP_RESULT_UNAVAILABLE: original protocol result unavailable" }
  }
  return { status: "completed", input, result: receipt.data }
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
  const pending = db
    .select({ id: table.id, mcp_tool_call_id: table.mcp_tool_call_id })
    .from(table)
    .where(
      and(
        eq(table.message_id, owner.messageID),
        // A pre-v23 abandoned App has no trustworthy call identifier. Cancel
        // that snapshot only on actual interruption, never infer it from a name.
        exact
          ? eq(table.mcp_tool_call_id, exact.callID)
          : "interrupted" in settlement && settlement.interrupted
            ? sql`json_extract(${table.payload}, '$.renderer') = 'mcp-app@1'`
            : sql`${table.mcp_tool_call_id} IS NOT NULL`,
        sql`json_extract(${table.payload}, '$.tool.lifecycle.status') IN ('input-streaming','running')`,
      ),
    )
    .all()
  for (const row of pending) {
    const current = findInteractiveArtifact({
      sessionID: owner.sessionID,
      projectID: Instance.project.id,
      artifactID: row.id,
    })
    if (!current || current.payload.renderer !== "mcp-app@1") {
      throw new InteractiveArtifactCorruptionError({ artifactID: row.id, message: "Invalid MCP App call owner" })
    }
    const previous = current.payload.tool.lifecycle
    const originalInput = "input" in previous ? previous.input : previous.partialInput
    let tool = exact
    if (!tool && row.mcp_tool_call_id !== null) {
      const request = db
        .select()
        .from(ToolPartRequestTable)
        .where(
          and(
            eq(ToolPartRequestTable.message_id, owner.messageID),
            sql`json_extract(${ToolPartRequestTable.data}, '$.callID') = ${row.mcp_tool_call_id}`,
          ),
        )
        .get()
      if (request) tool = projectToolPartInTransaction(db, request, owner.sessionID)
    }
    const state = tool?.state
    const input =
      state?.input && typeof state.input === "object" && !Array.isArray(state.input)
        ? (state.input as Record<string, unknown>)
        : originalInput
    if (state?.status === "completed") {
      writeLifecycle(db, current, completedAppLifecycle(input, "result" in settlement ? settlement.result : undefined))
    } else if (state?.status === "error") {
      const message = boundedMcpAppMessage(state.failure.message)
      const cancelled = state.failure.name === "AbortError" || state.failure.name === "ExecutionCancellationError"
      writeLifecycle(
        db,
        current,
        cancelled ? { status: "cancelled", input, reason: message } : { status: "error", input, message },
      )
    } else if ("reason" in settlement) {
      writeLifecycle(db, current, {
        status: "cancelled",
        input,
        reason: boundedMcpAppMessage(settlement.reason),
      })
    }
  }
}

export function boundedMcpAppMessage(value: string) {
  const text = value.trim() || "MCP App tool execution failed"
  const last = text.charCodeAt(1_999)
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? 1_999 : 2_000)
}
