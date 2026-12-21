import { isRecord } from "@opencorvus-ai/util/is-record"
import { z } from "zod"
import { recordedAttachmentEndpoint } from "./attachment-resource"

// ── Conversation message ownership ──

export interface ConversationMessageOrigin {
  role: string
  author: string
  channel: string
  source: string
}

/** A delegated prompt is a real provider-facing user message owned by the
 * receiving non-main agent session. Canonical author identifies the actual
 * participant; provider role and origin source do not identify a human. */
export function isDelegatedContextMessage(origin: ConversationMessageOrigin): boolean {
  const author = String(origin.author || "").trim()
  if (!author) throw new Error("conversation message origin is missing author")
  // A goal controller is an independent orchestration participant, even when
  // its continuation is delivered to a non-main native conversation.
  return origin.role === "user" && origin.channel !== "main" && author !== "user" && author !== "goal-controller"
}

/** A compaction handoff summary is a real persisted assistant message owned by
 * the compaction helper. It stays inspectable on demand, collapsed by default
 * so internal continuation handoff context does not flood the user stream. */
export function isCompactionContextMessage(origin: Pick<ConversationMessageOrigin, "role" | "author">): boolean {
  const author = String(origin.author || "").trim()
  if (!author) throw new Error("conversation message origin is missing author")
  return origin.role === "assistant" && author === "compaction"
}

/** Single default-collapsed context predicate shared by Overlay conversation
 * cards and subagent transcripts: delegated user/control prompts and compaction
 * handoff summaries remain persisted and expandable behind a disclosure. */
export function isCollapsedContextMessage(origin: ConversationMessageOrigin): boolean {
  return isDelegatedContextMessage(origin) || isCompactionContextMessage(origin)
}

/** Single display-ownership projection shared by the server conversation view
 * and the Overlay live/hydrated transcript. Provider role is not authorship:
 * delegated user-role prompts belong to their receiving agent channel. */
export function conversationMessageDisplayStage(origin: ConversationMessageOrigin): string {
  const role = String(origin.role || "").trim()
  if (!role) throw new Error("conversation message origin is missing role")
  const channel = String(origin.channel || "").trim()
  if (!channel) throw new Error("conversation message origin is missing channel")
  if (channel === "filtered") {
    throw new Error("conversation message origin cannot use the retired hidden channel")
  }
  const delegatedContext = isDelegatedContextMessage({ ...origin, role, channel })
  if (role === "user" && !delegatedContext) return "user"
  if (channel === "main") return "user"
  return channel
}

/**
 * Conversation HTTP/SSE responses keep collapsed large Tool state out of the
 * first-paint payload. The exact persisted Part remains available through the
 * project-scoped Session/Message/Part read route when the disclosure is opened.
 */
export const CONVERSATION_DEFERRED_TOOL_STATE_METADATA_KEY = "opencorvus_conversation_tool_state" as const
export const CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES = 4 * 1024
export const CONVERSATION_TOOL_FILE_CHANGES_METADATA_KEY = "opencorvus_tool_file_changes" as const
export const CONVERSATION_TOOL_IDENTITY_METADATA_KEY = "opencorvus_tool_identity" as const

const scheduleToolActions = [
  "create",
  "list",
  "update",
  "pause",
  "resume",
  "run",
  "history",
  "delete",
  "create_event",
  "list_event",
  "cancel_event",
] as const

export type ConversationScheduleAction = (typeof scheduleToolActions)[number]

const scheduleResultCollections: Partial<Record<ConversationScheduleAction, string>> = {
  list: "automations",
  history: "fires",
  list_event: "jobs",
}

export function isScheduleCollectionPreview(value: unknown): value is {
  collection: string
  count: number
  preview: string
  truncated: true
  full_output_path?: unknown
} {
  return (
    isRecord(value) &&
    value.truncated === true &&
    typeof value.preview === "string" &&
    typeof value.collection === "string" &&
    Object.values(scheduleResultCollections).includes(value.collection) &&
    typeof value.count === "number" &&
    Number.isSafeInteger(value.count) &&
    value.count >= 0
  )
}

function scheduleToolAction(value: unknown): value is ConversationScheduleAction {
  return typeof value === "string" && (scheduleToolActions as readonly string[]).includes(value)
}

/** Finite identity facts survive omission of large Tool result bodies. */
export type ConversationToolIdentity =
  | {
      kind: "native_action"
      ok: boolean
      index?: number
      code?: string
      completedCount?: number
      readback?: "partial" | "failed"
    }
  | { kind: "window_observation"; partial?: true; visited?: number }
  | { kind: "question"; count: number; status?: "answered" | "expired" }
  | { kind: "patch"; count: number; path?: string }
  | { kind: "mcp"; ref: string }
  | { kind: "capability_search"; returned: number; active: number }
  | { kind: "schedule"; action: ConversationScheduleAction; count?: number; name?: string; id?: string }

function boundedIdentityText(value: unknown): value is string {
  return (
    typeof value === "string" && !!value.trim() && new TextEncoder().encode(JSON.stringify(value)).byteLength <= 512
  )
}

// Only the native receipt header describes execution and coverage. The tree
// following the blank line belongs to the observed page or application.
export function decodeNativeToolReceipt(output: unknown) {
  if (typeof output !== "string") return
  const end = output.indexOf("\n\n")
  try {
    const header: unknown = JSON.parse(end < 0 ? output : output.slice(0, end))
    if (isRecord(header)) return { header, body: end < 0 ? undefined : output.slice(end + 2) }
  } catch {
    // A bounded tool output can end before the header is complete.
  }
}

function partialWindowRead(coverage: unknown): boolean {
  return (
    isRecord(coverage) &&
    (coverage.truncated === true || coverage.degraded === true || coverage.elements_complete === false)
  )
}

function windowObservationIdentity(partial: boolean, visited: unknown): ConversationToolIdentity | undefined {
  const measured = typeof visited === "number" && Number.isSafeInteger(visited) && visited >= 0
  if (!partial && !measured) return
  return { kind: "window_observation", ...(partial ? { partial: true } : {}), ...(measured ? { visited } : {}) }
}

// Both native action producers return an ordered receipt before any optional
// accessibility tree. Keep its execution outcome independent of RPC completion.
export function nativeActionIdentity(
  tool: string | undefined,
  metadata: unknown,
  output: unknown,
): Extract<ConversationToolIdentity, { kind: "native_action" }> | undefined {
  if ((tool !== "browser_act" && tool !== "computer_act") || !isRecord(metadata)) return
  const deferred = conversationDeferredToolState(metadata)
  const facts = deferred ? metadata[CONVERSATION_TOOL_IDENTITY_METADATA_KEY] : metadata
  if (!isRecord(facts) || (deferred && facts.kind !== "native_action") || typeof facts.ok !== "boolean") return
  if (facts.ok) return { kind: "native_action", ok: true }

  let failure: unknown = deferred ? facts : undefined
  if (!deferred) {
    const receipt = decodeNativeToolReceipt(output)?.header
    if (receipt?.ok === false) failure = receipt.failed_action
  }
  if (
    isRecord(failure) &&
    typeof failure.index === "number" &&
    Number.isSafeInteger(failure.index) &&
    failure.index >= 0 &&
    boundedIdentityText(failure.code)
  ) {
    return { kind: "native_action", ok: false, index: failure.index, code: failure.code }
  }
  return { kind: "native_action", ok: false }
}

function capabilitySearchIdentity(returned: unknown, active: unknown): ConversationToolIdentity | undefined {
  if (
    typeof returned !== "number" ||
    !Number.isSafeInteger(returned) ||
    returned < 0 ||
    typeof active !== "number" ||
    !Number.isSafeInteger(active) ||
    active < 0
  )
    return undefined
  return { kind: "capability_search", returned, active }
}

/** Full records derive facts from their producer; deferred records carry that same projection. */
export function conversationToolIdentity(
  tool: string,
  input: unknown,
  metadata: unknown,
  output?: unknown,
): ConversationToolIdentity | undefined {
  const meta = isRecord(metadata) ? metadata : {}
  const native = nativeActionIdentity(tool, meta, output)
  if (native?.ok) {
    // Keep presentation facts out of the status-only path. A failed
    // readback cannot turn an already executed batch into a failed action.
    if (conversationDeferredToolState(meta)) {
      const facts = meta[CONVERSATION_TOOL_IDENTITY_METADATA_KEY]
      if (isRecord(facts)) {
        if (
          typeof facts.completedCount === "number" &&
          Number.isSafeInteger(facts.completedCount) &&
          facts.completedCount >= 0
        ) {
          native.completedCount = facts.completedCount
        }
        if (facts.readback === "failed" || facts.readback === "partial") native.readback = facts.readback
      }
      return native
    }
    const header = decodeNativeToolReceipt(output)?.header
    if (header?.ok === true) {
      if (Array.isArray(header.completed_actions)) native.completedCount = header.completed_actions.length
      const error = tool === "browser_act" ? header.readback_error : header.observe_error
      if (isRecord(error)) native.readback = "failed"
      else if (tool === "computer_act" && isRecord(header.observe) && partialWindowRead(header.observe.coverage)) {
        native.readback = "partial"
      }
    }
  }
  if (native) return native
  if (tool === "computer_observe") {
    if (conversationDeferredToolState(meta)) {
      const facts = meta[CONVERSATION_TOOL_IDENTITY_METADATA_KEY]
      if (isRecord(facts) && facts.kind === "window_observation") {
        return windowObservationIdentity(facts.partial === true, facts.visited)
      }
      return
    }
    const header = decodeNativeToolReceipt(output)?.header
    if (header?.mode === "window" && isRecord(header.coverage)) {
      return windowObservationIdentity(partialWindowRead(header.coverage), header.coverage.nodes_visited)
    }
    return
  }
  if (conversationDeferredToolState(meta)) {
    const value = meta[CONVERSATION_TOOL_IDENTITY_METADATA_KEY]
    if (!isRecord(value)) return undefined
    if (value.kind === "mcp" && boundedIdentityText(value.ref)) return { kind: "mcp", ref: value.ref }
    if (tool === "capability_search" && value.kind === "capability_search") {
      return capabilitySearchIdentity(value.returned, value.active)
    }
    if (tool === "schedule" && value.kind === "schedule" && scheduleToolAction(value.action)) {
      if (
        value.count !== undefined &&
        (!Number.isSafeInteger(value.count) || Number(value.count) < 0 || !scheduleResultCollections[value.action])
      )
        return undefined
      if (value.name !== undefined && !boundedIdentityText(value.name)) return undefined
      if (value.id !== undefined && !boundedIdentityText(value.id)) return undefined
      return {
        kind: "schedule",
        action: value.action,
        ...(typeof value.count === "number" ? { count: value.count } : {}),
        ...(typeof value.name === "string" ? { name: value.name } : {}),
        ...(typeof value.id === "string" ? { id: value.id } : {}),
      }
    }
    if (!Number.isSafeInteger(value.count) || Number(value.count) < 1) return undefined
    if (tool === "question" && value.kind === "question" && Number(value.count) <= 4) {
      const status = value.status
      if (status !== undefined && status !== "answered" && status !== "expired") return undefined
      return {
        kind: "question",
        count: Number(value.count),
        ...(status === "answered" || status === "expired" ? { status } : {}),
      }
    }
    if (tool === "apply_patch" && value.kind === "patch") {
      if (value.path !== undefined && (value.count !== 1 || !boundedIdentityText(value.path))) return undefined
      return {
        kind: "patch",
        count: Number(value.count),
        ...(typeof value.path === "string" ? { path: value.path } : {}),
      }
    }
    return undefined
  }
  if (meta.provider_tool_name === tool) {
    const keys = ["default_mcp_tool_ref", "package_mcp_tool_ref"].filter((key) => meta[key] !== undefined)
    const ref = keys.length === 1 ? meta[keys[0]!] : undefined
    if (boundedIdentityText(ref)) return { kind: "mcp", ref }
  }
  if (tool === "capability_search") return capabilitySearchIdentity(meta.result_count, meta.active_ref_count)
  if (tool === "schedule" && isRecord(input) && scheduleToolAction(input.action)) {
    const action = input.action
    let result: Record<string, unknown> | undefined
    if (typeof output === "string") {
      try {
        const parsed: unknown = JSON.parse(output)
        if (isRecord(parsed)) result = parsed
      } catch {}
    }
    const collectionKey = scheduleResultCollections[action]
    const collection = collectionKey ? result?.[collectionKey] : undefined
    const count =
      isScheduleCollectionPreview(result) && result.collection === collectionKey
        ? result.count
        : Array.isArray(collection)
          ? collection.length
          : undefined
    const name = result ? result.name : input.name
    const id =
      action === "create"
        ? result?.automationId
        : action === "create_event"
          ? result?.jobId
          : action === "cancel_event"
            ? input.jobId
            : input.automationId
    return {
      kind: "schedule",
      action,
      ...(count !== undefined ? { count } : {}),
      ...(boundedIdentityText(name) ? { name } : {}),
      ...(boundedIdentityText(id) ? { id } : {}),
    }
  }
  if (tool === "question" && isRecord(input) && Array.isArray(input.questions)) {
    const count = input.questions.length
    if (count < 1 || count > 4) return undefined
    const status = meta.status === "answered" || meta.status === "expired" ? meta.status : undefined
    return { kind: "question", count, ...(status ? { status } : {}) }
  }
  if (tool !== "apply_patch" || !Array.isArray(meta.files) || meta.files.length === 0) return undefined
  const paths = new Set<string>()
  for (const file of meta.files) {
    if (!isRecord(file) || typeof file.filePath !== "string" || !file.filePath.trim()) return undefined
    if (file.movePath !== undefined && (typeof file.movePath !== "string" || !file.movePath.trim())) return undefined
    paths.add(typeof file.movePath === "string" ? file.movePath : file.filePath)
  }
  const path = paths.size === 1 ? [...paths][0] : undefined
  return { kind: "patch", count: paths.size, ...(boundedIdentityText(path) ? { path } : {}) }
}

/** Recorded text excerpts have absolute line numbers, never full version endpoints. */
export const ToolTextExcerptSchema = z
  .object({
    firstLine: z.number().int().positive(),
    beforeLines: z.number().int().nonnegative(),
    afterLines: z.number().int().nonnegative(),
    before: z.string(),
    after: z.string(),
  })
  .strict()
export type ToolTextExcerpt = z.output<typeof ToolTextExcerptSchema>

/** Bounded observations and full readers must agree about the recorded evidence. */
export function toolTextEvidence(row: Record<string, unknown>) {
  if (row.excerpt !== undefined) {
    const parsed = ToolTextExcerptSchema.safeParse(row.excerpt)
    if (parsed.success) return { kind: "excerpt" as const, excerpt: parsed.data }
    return
  }
  if (typeof row.before !== "string" || typeof row.after !== "string") return
  // Two empty endpoints are ambiguous in older large edits, including
  // equal-length substitutions where both reported line deltas were zero.
  if (
    row.before === "" &&
    row.after === "" &&
    row.comparisonKind !== "text" &&
    (row.additions || row.deletions || row.status === "modified" || row.type === "update" || row.type === "move")
  )
    return
  return { kind: "text" as const, before: row.before, after: row.after }
}

/** Bounded observations of one immutable Tool comparison, not composed worktree totals. */
export type ConversationToolFileChange = {
  fileIndex: number
  filePath: string
  movePath?: string
  status?: "added" | "deleted" | "modified"
} & ({ isText?: true; additions: number; deletions: number } | { isText: boolean; additions: null; deletions: null })

/** An attachment replacement binds both recorded versions to the same project. */
export function conversationAttachmentWriteChange(value: unknown): ConversationToolFileChange | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  const metadata = value as Record<string, unknown>
  if (typeof metadata.filepath !== "string" || !metadata.filepath.trim()) return
  const after = recordedAttachmentEndpoint(metadata.source)
  if (!after || after.bytes !== metadata.bytes) return
  if (metadata.exists === true) {
    if (recordedAttachmentEndpoint(metadata.previousSource)?.projectID !== after.projectID) return
  } else if (metadata.exists !== false || metadata.previousSource !== undefined) return
  return {
    fileIndex: 0,
    filePath: metadata.filepath,
    status: metadata.exists ? "modified" : "added",
    isText: false,
    additions: null,
    deletions: null,
  }
}

export function conversationToolFileChanges(value: unknown): ConversationToolFileChange[] | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  const changes = (value as Record<string, unknown>)[CONVERSATION_TOOL_FILE_CHANGES_METADATA_KEY]
  if (!Array.isArray(changes) || changes.length === 0) return undefined
  const indices = new Set<number>()
  for (const change of changes) {
    if (!change || typeof change !== "object" || Array.isArray(change)) return undefined
    const row = change as Record<string, unknown>
    if (
      !Number.isSafeInteger(row.fileIndex) ||
      Number(row.fileIndex) < 0 ||
      indices.has(Number(row.fileIndex)) ||
      typeof row.filePath !== "string" ||
      row.filePath.trim().length === 0 ||
      (row.movePath !== undefined && (typeof row.movePath !== "string" || row.movePath.trim().length === 0)) ||
      (row.status !== undefined && !["added", "deleted", "modified"].includes(String(row.status))) ||
      (row.additions === null && row.deletions === null
        ? typeof row.isText !== "boolean"
        : (row.isText !== undefined && row.isText !== true) ||
          ![row.additions, row.deletions].every((count) => Number.isSafeInteger(count) && Number(count) >= 0))
    )
      return undefined
    indices.add(Number(row.fileIndex))
  }
  return changes as ConversationToolFileChange[]
}

export interface ConversationDeferredToolState {
  kind: "deferred"
  outputBytes: number
  stateBytes: number
  stateSha256: string
}

export function conversationDeferredToolState(value: unknown): ConversationDeferredToolState | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  const marker = (value as Record<string, unknown>)[CONVERSATION_DEFERRED_TOOL_STATE_METADATA_KEY]
  if (!marker || typeof marker !== "object" || Array.isArray(marker)) return undefined
  const kind = (marker as Record<string, unknown>).kind
  const outputBytes = Number((marker as Record<string, unknown>).outputBytes)
  const stateBytes = Number((marker as Record<string, unknown>).stateBytes)
  const stateSha256 = String((marker as Record<string, unknown>).stateSha256 || "")
  if (
    kind !== "deferred" ||
    !Number.isInteger(outputBytes) ||
    outputBytes < 0 ||
    !Number.isInteger(stateBytes) ||
    stateBytes <= CONVERSATION_INLINE_TOOL_STATE_MAX_BYTES ||
    !/^[a-f0-9]{64}$/.test(stateSha256)
  ) {
    return undefined
  }
  return { kind, outputBytes, stateBytes, stateSha256 }
}
