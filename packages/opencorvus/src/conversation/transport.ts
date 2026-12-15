import {
  CONVERSATION_DEFERRED_TOOL_STATE_METADATA_KEY,
  CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES,
  CONVERSATION_TOOL_FILE_CHANGES_METADATA_KEY,
  CONVERSATION_TOOL_IDENTITY_METADATA_KEY,
  MCP_TOOL_RESULT_METADATA_FIELD,
  attachmentNameFromUrl,
  conversationAttachmentWriteChange,
  conversationToolIdentity,
  toolTextEvidence,
  mcpToolResultMetadata,
  type ConversationToolFileChange,
} from "@opencorvus-ai/transport-protocol"
import { createHash } from "node:crypto"
import { Message } from "@/session/message"

function outputBytes(output: string): number {
  return Buffer.byteLength(output, "utf8")
}

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value) ?? "null", "utf8")
}

function boundedRecord(value: unknown, input: { maxBytes: number; keys: string[] }): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {}
  if (jsonBytes(value) <= input.maxBytes) return value as Record<string, unknown>
  const source = value as Record<string, unknown>
  const projected: Record<string, unknown> = {}
  for (const key of input.keys) {
    if (!(key in source)) continue
    const candidate = source[key]
    if (jsonBytes(candidate) > 512) continue
    const next = { ...projected, [key]: candidate }
    if (jsonBytes(next) <= input.maxBytes) projected[key] = candidate
  }
  return projected
}

function boundedToolInput(value: unknown, maxBytes: number): Record<string, unknown> {
  return boundedRecord(value, {
    maxBytes,
    keys: [
      "file_path",
      "filePath",
      "path",
      "filename",
      "directory",
      "dirPath",
      "startLine",
      "endLine",
      "offset",
      "limit",
      "command",
      "argv",
      "cmd",
      "pattern",
      "query",
      "q",
      "glob",
      "action",
      "mode",
      "tab_id",
      "storage_op",
      "read_only",
      "title",
      "kind",
      "subject",
      "description",
      "prompt",
      "url",
      "dispatch",
      "raw",
    ],
  })
}

function observedFileChanges(part: Message.ToolPart): ConversationToolFileChange[] | undefined {
  if (part.state.status !== "completed" && part.state.status !== "error") return undefined
  const metadata = part.state.metadata ?? {}
  if (part.tool === "write") {
    const change = conversationAttachmentWriteChange(metadata)
    if (change) return [change]
  }
  const comparisonTool = part.tool === "edit" || part.tool === "write"
  const rows =
    (part.tool === "apply_patch" || part.tool === "run_script") && Array.isArray(metadata.files)
      ? metadata.files
      : comparisonTool && metadata.filediff
        ? [metadata.filediff]
        : undefined
  if (!rows?.length) return undefined
  const changes: ConversationToolFileChange[] = []
  for (const [fileIndex, raw] of rows.entries()) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
    const attachment = part.tool === "run_script" && conversationAttachmentWriteChange(raw)
    if (attachment) {
      changes.push({ ...attachment, fileIndex })
      continue
    }
    const row = raw as Record<string, unknown>
    const filePath = comparisonTool ? row.file : row.filePath
    if (
      typeof filePath !== "string" ||
      !filePath.trim() ||
      (row.movePath !== undefined && (typeof row.movePath !== "string" || !row.movePath.trim()))
    )
      return undefined
    const status = comparisonTool
      ? row.status === "added" || row.status === "deleted" || row.status === "modified"
        ? row.status
        : undefined
      : row.type === "add"
        ? ("added" as const)
        : row.type === "delete"
          ? ("deleted" as const)
          : row.type === "update" || row.type === "move"
            ? ("modified" as const)
            : undefined
    const exact = toolTextEvidence(row) &&
      [row.additions, row.deletions].every(count => Number.isSafeInteger(count) && Number(count) >= 0)
    changes.push({
      fileIndex,
      filePath,
      ...(typeof row.movePath === "string" ? { movePath: row.movePath } : {}),
      ...(status ? { status } : {}),
      ...(exact
        ? { additions: Number(row.additions), deletions: Number(row.deletions) }
        : { isText: true as const, additions: null, deletions: null }),
    })
  }
  return changes
}

function boundedToolMetadata(part: Message.ToolPart, maxBytes: number): Record<string, unknown> {
  const value = part.state.status === "completed" || part.state.status === "error" ? (part.state.metadata ?? {}) : {}
  const identity = conversationToolIdentity(
    part.tool, part.state.input, value, part.state.status === "completed" ? part.state.output : undefined,
  )
  const changes = observedFileChanges(part)
  let projected: Record<string, unknown> = identity ? { [CONVERSATION_TOOL_IDENTITY_METADATA_KEY]: identity } : {}
  const mcpResult = mcpToolResultMetadata(value)
  if (mcpResult) projected[MCP_TOOL_RESULT_METADATA_FIELD] = mcpResult
  if (changes) {
    const observation = { ...projected, [CONVERSATION_TOOL_FILE_CHANGES_METADATA_KEY]: changes }
    if (jsonBytes(observation) <= maxBytes) projected = observation
    else if (part.tool === "run_script") projected.scriptFileChangeCount = changes.length
  }
  const remainingBytes = maxBytes - (Object.keys(projected).length ? jsonBytes(projected) : 0)
  const source = Object.fromEntries(
    Object.entries(value).filter(
      ([key]) =>
        key !== CONVERSATION_TOOL_FILE_CHANGES_METADATA_KEY &&
        key !== CONVERSATION_TOOL_IDENTITY_METADATA_KEY &&
        key !== MCP_TOOL_RESULT_METADATA_FIELD &&
        (!changes || !["files", "filediff", "diff"].includes(key)),
    ),
  )
  const retained = boundedRecord(source, {
    maxBytes: Math.min(1024, Math.max(0, remainingBytes + (Object.keys(projected).length ? 1 : 0))),
    keys: [
      "exit",
      "readType",
      "batchCount",
      "missingIndexes",
      "offset",
      "lines",
      "totalLines",
      "startColumn",
      "endColumn",
      "count",
      "source",
      "title",
      "status",
      "browser",
      "computer",
    ],
  })
  return { ...retained, ...projected }
}

function boundedToolText(title: string, maxBytes: number): string {
  if (jsonBytes(title) <= maxBytes) return title
  let prefix = ""
  // Include JSON quotes, escaped characters and the truncation marker in the
  // same byte budget. String iteration keeps Unicode surrogate pairs intact.
  let bytes = jsonBytes("…")
  for (const character of title) {
    const characterBytes = jsonBytes(character) - 2
    if (bytes + characterBytes > maxBytes) break
    prefix += character
    bytes += characterBytes
  }
  return `${prefix}…`
}

/**
 * Bound one persisted Part for an Overlay conversation response. Reasoning is
 * runtime evidence but not message-card display content. Terminal large Tool
 * state is normally behind a collapsed disclosure, so the response carries
 * an explicit byte-count marker and the disclosure reads the canonical Part
 * only when opened.
 */
export function projectConversationTransportPart(part: Message.VisiblePart): Message.VisiblePart | undefined {
  if (part.type === "reasoning") return undefined
  if (part.type !== "tool" || (part.state.status !== "completed" && part.state.status !== "error")) return part
  const serializedState = JSON.stringify(part.state)
  const stateBytes = Buffer.byteLength(serializedState, "utf8")
  if (stateBytes <= CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES) return part
  const deferred = {
    kind: "deferred",
    outputBytes: part.state.status === "completed" ? outputBytes(part.state.output) : 0,
    stateBytes,
    stateSha256: createHash("sha256").update(serializedState, "utf8").digest("hex"),
  }
  const outcome =
    part.state.status === "completed"
      ? {
          status: "completed" as const,
          output: "",
          title: boundedToolText(part.state.title, 256),
        }
      : {
          status: "error" as const,
          failure: {
            kind: boundedToolText(part.state.failure.kind, 256),
            name: boundedToolText(part.state.failure.name, 256),
            message: boundedToolText(part.state.failure.message, 768),
            originSite: boundedToolText(part.state.failure.originSite, 256),
            classification: part.state.failure.classification,
          },
        }
  const state = {
    ...outcome,
    input: {},
    metadata: { [CONVERSATION_DEFERRED_TOOL_STATE_METADATA_KEY]: deferred },
    time: part.state.time,
  }
  // Prefer complete comparison facts over raw input bodies within the same wire
  // limit. Merging a nonempty metadata record adds its serialized bytes minus one;
  // replacing the empty input record reclaims its two braces.
  const metadataBudget = CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES - jsonBytes(state) + 1
  const withMetadata = {
    ...state,
    metadata: {
      ...boundedToolMetadata(part, metadataBudget),
      [CONVERSATION_DEFERRED_TOOL_STATE_METADATA_KEY]: deferred,
    },
  }
  // Preserve the complete set of stored file occurrences. A partial list could
  // make two different filenames for the same bytes look unambiguous.
  const attachments = part.state.status === "completed" ? part.state.attachments : undefined
  const candidate = attachments?.length && attachments.every((file) => attachmentNameFromUrl(file.url))
    ? { ...withMetadata, attachments }
    : undefined
  const projected = candidate && jsonBytes(candidate) <= CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES ? candidate : withMetadata
  const inputBudget = Math.min(2 * 1024, CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES - jsonBytes(projected) + 2)
  return {
    ...part,
    state: {
      ...projected,
      input: boundedToolInput(part.state.input, inputBudget),
    },
  }
}

export function projectConversationTransportMessage(message: Message.VisibleWithParts): Message.VisibleWithParts {
  return {
    ...message,
    parts: message.parts.flatMap((part) => {
      const projected = projectConversationTransportPart(part)
      return projected ? [projected] : []
    }),
  }
}

export function projectConversationTransportTranscript(
  transcript: Message.VisibleWithParts[],
): Message.VisibleWithParts[] {
  return transcript.map(projectConversationTransportMessage)
}

export function conversationTransportEventDisposition(type: string, payload: unknown): "project" | "omit" {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return "project"
  }
  if (type === Message.Event.PartDelta.type) {
    return (payload as Record<string, unknown>).partType === "reasoning" ? "omit" : "project"
  }
  if (type === Message.Event.PartRemoved.type) {
    return (payload as Record<string, unknown>).partType === "reasoning" ? "omit" : "project"
  }
  if (type !== Message.Event.PartUpdated.type) return "project"
  const parsed = Message.VisiblePart.safeParse((payload as Record<string, unknown>).part)
  return parsed.success && parsed.data.type === "reasoning" ? "omit" : "project"
}

/** Project the exact Message payload families used by both Task and Session SSE. */
export function projectConversationTransportEventPayload(type: string, payload: unknown): unknown {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return payload
  const record = payload as Record<string, unknown>
  if (type === Message.Event.PartUpdated.type) {
    const parsed = Message.VisiblePart.safeParse(record.part)
    if (!parsed.success) return payload
    const part = projectConversationTransportPart(parsed.data)
    return part ? { ...record, part } : payload
  }
  if (type === Message.Event.Moved.type) {
    const parsed = Message.VisiblePart.array().safeParse(record.parts)
    if (!parsed.success) return payload
    return {
      ...record,
      parts: parsed.data.flatMap((part) => {
        const projected = projectConversationTransportPart(part)
        return projected ? [projected] : []
      }),
    }
  }
  return payload
}
