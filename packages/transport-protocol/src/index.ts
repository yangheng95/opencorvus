/**
 * Shared transport contracts used by the server, desktop host, browser
 * overlay, and their tests. Keeping these values here prevents route,
 * lifecycle, settings, and native-command validation from drifting.
 */
import { z } from "zod"
import { ATTACHMENT_WRITE_URL_PATTERN, attachmentNameFromUrl } from "./attachment-resource"
import { mcpToolResultMetadata } from "./mcp-tool-result"
import { ProductPillarSchema } from "@opencorvus-ai/util/product-pillar"
import { shellTermination } from "@opencorvus-ai/util/shell-result"

export * from "./stream-socket"
export * from "./attachment-resource"
export * from "./mcp-tool-result"
export { decodeProviderStreamError } from "./provider-stream-error"

export { ProductPillarSchema }
export type { ProductPillar } from "@opencorvus-ai/util/product-pillar"

export * from "./composer-intent"
export * from "./conversation-projection"
export * from "./route-policy"
export * from "./native-commands"

export const ToolFailureClassification = z.enum([
  "tool-input-invalid",
  "tool-execution",
  "llm-activity",
  "processor-contract",
])
export type ToolFailureClassification = z.infer<typeof ToolFailureClassification>

export const ToolFailureCause = z
  .object({
    kind: z.string().min(1),
    name: z.string().min(1),
    message: z.string().min(1),
    originSite: z.string().min(1),
    classification: ToolFailureClassification,
    data: z.record(z.string(), z.unknown()).optional(),
  })
  .meta({ ref: "ToolFailureCause" })
export type ToolFailureCause = z.infer<typeof ToolFailureCause>

/** Classify the execution without changing the stored protocol result or its output. */
export function toolExecutionStatus(
  state: { status: "completed"; metadata?: unknown; output?: unknown } | { status: "error"; failure: ToolFailureCause | undefined },
  tool?: string,
): "completed" | "error" | "cancelled" | "skipped" {
  if (state.status === "completed") {
    if (mcpToolResultMetadata(state.metadata)?.is_error) return "error"
    if (tool === "bash") {
      const cause = shellTermination(state.metadata)
      if (cause === "cancelled") return "cancelled"
      if (cause === "timeout") return "error"
    }
    const receipt = nativeActionIdentity(tool, state.metadata, state.output)
    if (!receipt || receipt.ok) return "completed"
    if (tool === "browser_act" && (receipt.code === "BROWSER_HUMAN_TAKEOVER" || receipt.code === "BROWSER_REQUEST_CANCELLED")) return "cancelled"
    if (tool === "computer_act" && receipt.code === "COMPUTER_RUN_REVOKED") return "cancelled"
    return "error"
  }
  if (state.failure?.kind === "repeated-tool-call-warning" && state.failure.name === "RepeatedToolCallSoftWarningError") {
    return "skipped"
  }
  return state.failure?.kind === "MessageAbortedError" && state.failure.name === "MessageAbortedError"
    ? "cancelled"
    : "error"
}

function safeRenderFailureData(data: Record<string, unknown>): string {
  const ancestors: object[] = []
  try {
    return (
      JSON.stringify(data, function (_key, value) {
        if (typeof value === "bigint") return `${value.toString()}n`
        if (typeof value !== "object" || value === null) return value
        while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) {
          ancestors.pop()
        }
        if (ancestors.includes(value)) return "[Circular]"
        ancestors.push(value)
        return value
      }) ?? "{}"
    )
  } catch {
    return "[Unserializable]"
  }
}

export function renderToolFailureCause(cause: ToolFailureCause): string {
  const prefix = `${cause.kind}/${cause.name}`
  const data = cause.data ? `; data=${safeRenderFailureData(cause.data)}` : ""
  return `${prefix} at ${cause.originSite}: ${cause.message}${data}`
}

const readWindowFields = {
  offset: z.number().int().min(1),
  lines: z.number().int().min(0),
  totalLines: z.number().int().min(0),
}

/** Producer-owned read facts within Tool metadata. Directory counts refer to entries. */
export const ReadToolResultFacts = z
  .discriminatedUnion("readType", [
    z.object({
      readType: z.literal("text"), ...readWindowFields,
      startColumn: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
      endColumn: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    }),
    z.object({ readType: z.literal("directory"), ...readWindowFields }),
    z.object({ readType: z.literal("binary"), lines: z.literal(0), totalLines: z.literal(0) }),
  ])
  .refine(
    (value) =>
      value.readType === "binary" ||
      (value.lines <= value.totalLines && (value.lines === 0 || value.offset + value.lines - 1 <= value.totalLines)),
    "Read window must fit the actual total",
  )
  .refine(
    (value) => value.readType !== "text" ||
      (value.startColumn === undefined && value.endColumn === undefined) ||
      (value.lines > 0 && value.startColumn !== undefined && value.endColumn !== undefined &&
        (value.lines > 1 || value.endColumn >= value.startColumn)),
    "Text columns must describe a populated window with ordered single-line bounds",
  )
export type ReadToolResultFacts = z.infer<typeof ReadToolResultFacts>

export type ReadOutputSection = {
  path: string
  kind: "file" | "directory" | "binary" | "missing"
  body: string
  note?: string
  /** Half-open UTF-16 range of the numbered file body in the original receipt. */
  textRange?: [number, number]
  /** Half-open UTF-16 range of a binary block, including its path and type. */
  binaryRange?: [number, number]
}

/** Decode a whole read receipt or leave it intact. File text is numbered, so
 * only a header at a section boundary can start a new result. File contents
 * never establish the instruction boundary. Offsets refer to the original text. */
export function decodeReadOutput(output: string, metadata: Record<string, unknown>) {
  const start = metadata.instructionStart
  let page = output
  let reminder: string | undefined
  if (start !== undefined) {
    if (typeof start !== "number" || !Number.isSafeInteger(start) || start < 0) return
    const open = "\n\n<system-reminder>\n"
    const close = "\n</system-reminder>"
    if (!output.startsWith(open, start) || !output.endsWith(close)) return
    reminder = output.slice(start + open.length, -close.length)
    page = output.slice(0, start)
  }
  const blocks = page.split(/\n\n(?=<path>)/)
  if (blocks.length !== (metadata.batchCount ?? 1)) return
  const sections: ReadOutputSection[] = []
  let blockStart = 0
  for (const block of blocks) {
    const header = /^<path>(.+)<\/path>\n<type>(file|directory|binary|missing)<\/type>\n/.exec(block)
    if (!header) return
    const [, path, kind] = header
    const blockEnd = blockStart + block.length
    const contentStart = blockStart + header[0].length
    const binaryRange: [number, number] | undefined = kind === "binary" ? [blockStart, blockEnd] : undefined
    blockStart = blockEnd + 2 // Two line feeds separate adjacent blocks.
    const content = block.slice(header[0].length)
    if (kind === "binary" || kind === "missing") {
      sections.push({ path, kind, body: content, ...(binaryRange && { binaryRange }) })
      continue
    }
    if (kind !== "file" && kind !== "directory") return
    const tag = kind === "file" ? "content" : "entries"
    const open = `<${tag}>\n`
    const close = `\n</${tag}>`
    if (!content.startsWith(open) || !content.endsWith(close)) return
    const inner = content.slice(open.length, -close.length)
    const boundary = inner.lastIndexOf("\n\n")
    if (boundary < 0) return
    const note = inner.slice(boundary + 2)
    if (!note.startsWith("(") || !note.endsWith(")") || note.includes("\n")) return
    const section: ReadOutputSection = { path, kind, body: inner.slice(0, boundary), note }
    if (kind === "file") {
      const start = contentStart + open.length
      section.textRange = [start, start + boundary]
    }
    sections.push(section)
  }
  return { sections, reminder }
}

// ── Task cancellation provenance ──

export const TASK_CANCELLATION_REQUEST_SURFACES = [
  "api",
  "overlay.work_ledger",
  "overlay.selected_task",
  "overlay.composer_stop",
  "overlay.chat_request_stop",
  "overlay.interrupt_task",
  "overlay.archive_panel",
] as const

export const TaskCancellationRequestSurface = z.enum(TASK_CANCELLATION_REQUEST_SURFACES)
export type TaskCancellationRequestSurface = z.infer<typeof TaskCancellationRequestSurface>

export const TaskCancellationReason = z.string().trim().min(1).max(2_000)
export type TaskCancellationReason = z.infer<typeof TaskCancellationReason>

export const TaskCancellationRequestBody = z
  .object({
    surface: TaskCancellationRequestSurface,
    reason: TaskCancellationReason,
  })
  .strict()
export type TaskCancellationRequestBody = z.infer<typeof TaskCancellationRequestBody>

/**
 * Archiving stops active execution while restoring does not. The
 * discriminated transport makes provenance mandatory only for the destructive
 * branch and prevents a restore request from carrying misleading cancellation
 * fields.
 */
export const TaskArchiveRequestBody = z.discriminatedUnion("archived", [
  TaskCancellationRequestBody.extend({ archived: z.literal(true) }).strict(),
  z.object({ archived: z.literal(false) }).strict(),
])
export type TaskArchiveRequestBody = z.infer<typeof TaskArchiveRequestBody>

// ── Visible composer mention directives ──

export const VisibleMentionKind = z.enum(["skill", "mission-skill", "squad"])
export type VisibleMentionKind = z.infer<typeof VisibleMentionKind>

export interface VisibleMentionDirectiveRange {
  kind: VisibleMentionKind
  value: string
  start: number
  end: number
}

export const VisibleComposerReferences = z
  .object({
    skillNames: z.array(z.string()),
    missionSkillNames: z.array(z.string()),
    /** Expert Squad IDs (Identifiers) preserve first-visible-reference order. */
    expertSquadIDs: z.array(z.string()),
  })
  .strict()
export type VisibleComposerReferences = z.infer<typeof VisibleComposerReferences>

const VISIBLE_MENTION_SYNTAX: Readonly<Record<VisibleMentionKind, string>> = {
  skill: "skill",
  "mission-skill": "mission",
  squad: "squad",
}

function visibleMentionKindForSyntax(syntax: string): VisibleMentionKind | undefined {
  return VisibleMentionKind.options.find((kind) => VISIBLE_MENTION_SYNTAX[kind] === syntax)
}

function visibleMentionBoundaryAllows(text: string, index: number): boolean {
  if (index === 0) return true
  return !/[A-Za-z0-9_]/.test(text[index - 1] ?? "")
}

export function visibleMentionDirectiveRanges(text: string): VisibleMentionDirectiveRange[] {
  const directives: VisibleMentionDirectiveRange[] = []
  const pattern = /@([a-z-]+)\((["“])((?:\\.|[^"“”\\])*)(["”])\)/g
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? -1
    if (index < 0 || !visibleMentionBoundaryAllows(text, index)) continue
    const kind = visibleMentionKindForSyntax(match[1]!)
    if (!kind) continue
    if (match[4] !== (match[2] === '"' ? '"' : "”")) continue
    let value: unknown
    try {
      value = JSON.parse(`"${match[3]!}"`)
    } catch (error) {
      // Incomplete editor text is not a directive; submission validates it separately.
      if (error instanceof SyntaxError) continue
      throw error
    }
    if (typeof value !== "string") continue
    directives.push({
      kind,
      value,
      start: index,
      end: index + match[0].length,
    })
  }
  return directives
}

export function visibleComposerReferences(text: string): VisibleComposerReferences {
  const skillNames: string[] = []
  const missionSkillNames: string[] = []
  const expertSquadIDs: string[] = []
  const skills = new Set<string>()
  const missionSkills = new Set<string>()
  const expertSquads = new Set<string>()
  for (const directive of visibleMentionDirectiveRanges(text)) {
    const value = directive.value.trim()
    if (!value) continue
    if (directive.kind === "skill") {
      if (skills.has(value)) continue
      skills.add(value)
      skillNames.push(value)
      continue
    }
    if (directive.kind === "mission-skill") {
      if (missionSkills.has(value)) continue
      missionSkills.add(value)
      missionSkillNames.push(value)
      continue
    }
    if (expertSquads.has(value)) continue
    expertSquads.add(value)
    expertSquadIDs.push(value)
  }
  return VisibleComposerReferences.parse({
    skillNames,
    missionSkillNames,
    expertSquadIDs,
  })
}

// SSE means Server-Sent Events. These names bind browser request evidence to
// the exact transport-owned stream instance that produced it.
export const STREAM_INSTANCE_QUERY_KEY = "opencorvus_stream_instance"
export const STREAM_LIFECYCLE_EVENT_NAME = "opencorvus:stream-lifecycle"
export const STREAM_LIFECYCLE_PROTOCOL = "opencorvus.stream-lifecycle.v1" as const
export const STREAM_SUPERSESSION_INITIATOR = "superseded" as const
export const STREAM_FAILURE_PROVENANCE = "transport" as const

export type StreamCloseInitiator =
  | "superseded"
  | "consumer-dispose"
  | "abort-signal"
  | "consumer-error"
  | "transport-error"
  | "watchdog"

interface StreamLifecycleEventBase {
  protocol: typeof STREAM_LIFECYCLE_PROTOCOL
  streamID: string
  sequence: number
  timestampMilliseconds: number
  requestURL: string
}

export type StreamLifecycleEvent =
  | (StreamLifecycleEventBase & { phase: "opened" })
  | (StreamLifecycleEventBase & {
      phase: "closing"
      initiator: StreamCloseInitiator | "transport"
      reason: string
    })
  | (StreamLifecycleEventBase & {
      phase: "failed"
      failureProvenance: typeof STREAM_FAILURE_PROVENANCE
      reason: string
    })

// ── Panel message stream ──

export function panelMessageStreamEventSchema<ResultSchema extends z.ZodType>(result: ResultSchema) {
  return z.discriminatedUnion("type", [
    z.object({ type: z.literal("start") }).strict(),
    z.object({ type: z.literal("tool"), tool: z.string() }).strict(),
    z.object({ type: z.literal("done"), result }).strict(),
  ])
}

// ── Version Control System commit-message stream ──

export const VcsCommitMessageStreamEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("delta"), delta: z.string() }).strict(),
  z.object({ type: z.literal("done"), message: z.string() }).strict(),
  z
    .object({
      type: z.literal("error"),
      code: z.enum(["model_not_configured", "generation_failed"]),
      message: z.string(),
    })
    .strict(),
])
export type VcsCommitMessageStreamEvent = z.infer<typeof VcsCommitMessageStreamEvent>

// ── Pseudo Terminal output stream ──

export const PtyStreamEnd = z.discriminatedUnion("type", [
  z.object({ type: z.literal("exit"), exitCode: z.number().int().nullable() }).strict(),
  z.object({ type: z.literal("close"), code: z.number().int(), reason: z.string() }).strict(),
])
export type PtyStreamEnd = z.infer<typeof PtyStreamEnd>

export const PtyOutputStreamEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("data"), data: z.string() }).strict(),
  z.object({
    type: z.literal("cursor"),
    cursor: z.number().int().nonnegative(),
    from: z.number().int().nonnegative(),
    truncated: z.boolean(),
  }).strict(),
  ...PtyStreamEnd.options,
])
export type PtyOutputStreamEvent = z.infer<typeof PtyOutputStreamEvent>

export const McpAppHostEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("mcp-app.connected") }).strict(),
  z.object({ type: z.literal("mcp-app.heartbeat") }).strict(),
  z.object({ type: z.literal("mcp-app.lifecycle_changed"), artifactID: z.string().min(1) }).strict(),
  z.object({ type: z.literal("tools/list_changed"), serverID: z.string() }).strict(),
  z.object({ type: z.literal("resources/list_changed"), serverID: z.string() }).strict(),
  z.object({ type: z.literal("prompts/list_changed"), serverID: z.string() }).strict(),
]).meta({ ref: "McpAppHostEvent" })
export type McpAppHostEvent = z.infer<typeof McpAppHostEvent>

// ── Mailbox change stream ──

export const MailboxChangeStreamEvent = z
  .object({
    type: z.literal("mailbox.changed"),
    sourceType: z.string().min(1),
    messageID: z.string().min(1),
    taskID: z.string().min(1).nullable(),
    sequence: z.number(),
  })
  .strict()
export type MailboxChangeStreamEvent = z.infer<typeof MailboxChangeStreamEvent>

// ── Work Ledger projection and change stream ──

export const WorkLedgerChatStatus = z.enum(["active", "idle", "terminal"])
export const WorkLedgerActivityStatus = z.enum(["running", "inactive"])
export const WorkLedgerTaskPriority = z.enum(["critical", "high", "normal", "low"])
export const WorkLedgerMissionID = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9-]+$/, "missionID must be lowercase alphanumerics and hyphens only")

export const WorkLedgerTaskStats = z
  .object({
    total: z.number(),
    running: z.number(),
    inactive: z.number(),
  })
  .strict()

export const WorkLedgerProjectRow = z
  .object({
    kind: z.literal("project"),
    id: z.string(),
    title: z.string(),
    directory: z.string(),
    created: z.number(),
    updated: z.number(),
    pinned: z.boolean(),
  })
  .strict()

const WorkLedgerTaskRowObject = z
  .object({
    kind: z.literal("task"),
    id: z.string(),
    title: z.string(),
    description: z.string(),
    directory: z.string(),
    created: z.number(),
    started: z.number(),
    updated: z.number(),
    lastSettledAt: z.number().optional(),
    pinned: z.boolean(),
    cancellationStatus: z.enum(["none", "cancelling"]),
    activityStatus: WorkLedgerActivityStatus,
    priority: WorkLedgerTaskPriority,
    source: z.string(),
    productPillar: ProductPillarSchema,
    pendingInteractions: z.number().int().nonnegative(),
    archived: z.number().optional(),
    missionID: WorkLedgerMissionID.optional(),
    missionSessionID: z.string().optional(),
  })
  .strict()

export const WorkLedgerTaskRow = WorkLedgerTaskRowObject

export const WorkLedgerMissionTaskRow = WorkLedgerTaskRowObject.extend({
  missionID: WorkLedgerMissionID,
  missionSessionID: z.string(),
}).strict()

export const WorkLedgerMissionRow = z
  .object({
    kind: z.literal("mission"),
    id: WorkLedgerMissionID,
    missionID: WorkLedgerMissionID,
    sessionID: z.string(),
    title: z.string(),
    pendingPromptText: z.string().optional(),
    directory: z.string(),
    created: z.number(),
    started: z.number(),
    updated: z.number(),
    lastSettledAt: z.number().optional(),
    pinned: z.boolean(),
    archived: z.number().optional(),
    interruptible: z.boolean(),
    outcome: z.enum(["accepted", "blocked"]).nullable(),
    productPillar: ProductPillarSchema,
    taskStats: WorkLedgerTaskStats,
    pendingInteractions: z.number().int().nonnegative(),
    tasks: WorkLedgerMissionTaskRow.array(),
  })
  .strict()

export const WorkLedgerForkInfo = z
  .object({
    sourceSessionID: z.string().min(1),
    sourceTitle: z.string().optional(),
    sourceDirectory: z.string().optional(),
    sourceExperience: z.enum(["chat", "work"]).optional(),
    sourceAvailable: z.boolean().optional(),
    rootSessionID: z.string().min(1),
    forkedAt: z.number(),
    forkPointMessageID: z.string().min(1).optional(),
    boundaryMode: z.enum(["full", "settled", "through_message", "before_message"]),
    inheritedMessageCount: z.number().int().nonnegative(),
    isolation: z.enum(["shared", "worktree"]),
    worktreeBranch: z.string().min(1).optional(),
  })
  .strict()

export type WorkLedgerForkInfo = z.infer<typeof WorkLedgerForkInfo>

export const WorkLedgerChatRow = z
  .object({
    kind: z.literal("chat"),
    experience: z.enum(["chat", "work"]),
    id: z.string(),
    sessionID: z.string(),
    title: z.string(),
    directory: z.string(),
    projectDirectory: z.string().optional(),
    created: z.number(),
    started: z.number(),
    updated: z.number(),
    lastSettledAt: z.number().optional(),
    pinned: z.boolean(),
    archived: z.number().optional(),
    status: WorkLedgerChatStatus,
    inputMessageID: z.string().min(1).optional(),
    fork: WorkLedgerForkInfo.optional(),
    forkCount: z.number().int().nonnegative().optional(),
  })
  .strict()

export const WorkLedgerRow = z.discriminatedUnion("kind", [
  WorkLedgerProjectRow,
  WorkLedgerMissionRow,
  WorkLedgerTaskRowObject,
  WorkLedgerChatRow,
])

export const WorkLedgerArchiveRow = z.discriminatedUnion("kind", [
  WorkLedgerMissionRow,
  WorkLedgerTaskRowObject,
  WorkLedgerChatRow,
])

export const WorkLedgerCursor = z
  .object({
    pinned: z.boolean(),
    updated: z.number(),
    rowKey: z.string(),
  })
  .strict()

export const WorkLedgerList = z
  .object({
    rows: WorkLedgerRow.array(),
    nextCursor: WorkLedgerCursor.nullable(),
  })
  .strict()

export const WorkLedgerArchiveList = z
  .object({
    rows: WorkLedgerArchiveRow.array(),
    nextCursor: WorkLedgerCursor.nullable(),
  })
  .strict()

export type WorkLedgerProjectRow = z.infer<typeof WorkLedgerProjectRow>
export type WorkLedgerTaskRow = z.infer<typeof WorkLedgerTaskRow>
export type WorkLedgerMissionTaskRow = z.infer<typeof WorkLedgerMissionTaskRow>
export type WorkLedgerMissionRow = z.infer<typeof WorkLedgerMissionRow>
export type WorkLedgerChatRow = z.infer<typeof WorkLedgerChatRow>
export type WorkLedgerRow = z.infer<typeof WorkLedgerRow>
export type WorkLedgerArchiveRow = z.infer<typeof WorkLedgerArchiveRow>
export type WorkLedgerArchiveList = z.infer<typeof WorkLedgerArchiveList>
export type WorkLedgerCursor = z.infer<typeof WorkLedgerCursor>
export type WorkLedgerList = z.infer<typeof WorkLedgerList>

const WorkLedgerConnectedEvent = z
  .object({
    type: z.literal("work-ledger.connected"),
    sourceType: z.string(),
    sequence: z.number(),
  })
  .strict()
const WorkLedgerHeartbeatEvent = z
  .object({
    type: z.literal("work-ledger.heartbeat"),
    sourceType: z.string(),
    sequence: z.number(),
  })
  .strict()

export const WorkLedgerChangedEvent = z
  .object({
    type: z.literal("work-ledger.changed"),
    source: z.string().optional(),
    sourceType: z.string(),
    automationID: z.string().min(1).optional(),
    projectID: z.string().optional(),
    directory: z.string().optional(),
    sessionID: z.string().optional(),
    conversationExperience: WorkLedgerChatRow.shape.experience.optional(),
    titleChanged: z.literal(true).optional(),
    archiveUpdated: z.literal(true).optional(),
    sessionArchived: z.literal(true).optional(),
    taskID: z.string().nullable().optional(),
    sequence: z.number(),
  })
  .strict()

export const WorkLedgerFileChangedEvent = z
  .object({
    type: z.literal("work-ledger.file-changed"),
    sourceType: z.enum(["file.edited", "file.watcher.updated"]),
    directory: z.string().min(1),
    path: z.string().min(1),
    membershipChanged: z.literal(true).optional(),
    resourceID: z.string().min(1).optional(),
    sequence: z.literal(0),
  })
  .strict()

export const WorkLedgerMissionHandoffEvent = z
  .object({
    type: z.literal("work-ledger.mission-handoff"),
    sourceType: z.literal("mission.handoff"),
    projectID: z.string().min(1),
    directory: z.string().min(1),
    missionID: WorkLedgerMissionID,
    sessionID: z.string().min(1),
    callerSessionID: z.string().min(1),
    callerExperience: z.enum(["chat", "work"]),
    callerMessageID: z.string().min(1),
    sequence: z.number(),
  })
  .strict()

export const WorkLedgerConversationHandoffEvent = z
  .object({
    type: z.literal("work-ledger.conversation-handoff"),
    sourceType: z.literal("conversation.handoff"),
    projectID: z.string().min(1),
    directory: z.string().min(1),
    sessionID: z.string().min(1),
    experience: z.literal("work"),
    callerSessionID: z.string().min(1),
    callerExperience: z.enum(["chat", "work"]),
    callerMessageID: z.string().min(1),
    sequence: z.number(),
  })
  .strict()

const WorkLedgerSideChatChangedEvent = z
  .object({
    type: z.literal("work-ledger.side-chat-changed"),
    sourceType: z.enum(["session.created", "session.updated", "session.deleted"]),
    projectID: z.string().min(1),
    directory: z.string().min(1),
    sourceSessionID: z.string().min(1),
    sessionID: z.string().min(1),
    sequence: z.literal(0),
  })
  .strict()

export const WorkLedgerActionEvent = z.discriminatedUnion("type", [
  WorkLedgerChangedEvent,
  WorkLedgerFileChangedEvent,
  WorkLedgerMissionHandoffEvent,
  WorkLedgerConversationHandoffEvent,
  WorkLedgerSideChatChangedEvent,
])
export const WorkLedgerEvent = z.discriminatedUnion("type", [
  WorkLedgerConnectedEvent,
  WorkLedgerHeartbeatEvent,
  ...WorkLedgerActionEvent.options,
  MailboxChangeStreamEvent,
])
export type WorkLedgerActionEvent = z.infer<typeof WorkLedgerActionEvent>
export type WorkLedgerEvent = z.infer<typeof WorkLedgerEvent>

// ── Project Worktree projection ──

export const ProjectWorktreeInfo = z
  .object({
    name: z.string(),
    branch: z.string().optional(),
    directory: z.string(),
    occurrenceID: z.string().min(1),
    status: z.enum(["primary", "managed"]),
    removable: z.boolean(),
  })
  .strict()
  .meta({ ref: "ProjectWorktree" })
export const ProjectWorktreeList = ProjectWorktreeInfo.array()
export const ProjectWorktreeDeleteReceipt = z.discriminatedUnion("status", [
  z.object({ ok: z.literal(true), status: z.literal("removed") }).strict(),
  z
    .object({
      ok: z.literal(true),
      status: z.literal("removed_with_preservation"),
      preservations: z
        .array(
          z
            .object({
              operation: z.string(),
              code: z.string(),
              scope: z.literal("worktree-cleanup"),
              message: z.string(),
            })
            .strict(),
        )
        .min(1),
    })
    .strict(),
])

export type ProjectWorktreeInfo = z.infer<typeof ProjectWorktreeInfo>
export type ProjectWorktreeDeleteReceipt = z.infer<typeof ProjectWorktreeDeleteReceipt>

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
  "create", "list", "update", "pause", "resume", "run", "history", "delete",
  "create_event", "list_event", "cancel_event",
] as const

export type ConversationScheduleAction = (typeof scheduleToolActions)[number]

const scheduleResultCollections: Partial<Record<ConversationScheduleAction, string>> = {
  list: "automations",
  history: "fires",
  list_event: "jobs",
}

export function isScheduleCollectionPreview(value: unknown): value is {
  collection: string; count: number; preview: string; truncated: true; full_output_path?: unknown
} {
  return toolIdentityRecord(value) && value.truncated === true && typeof value.preview === "string" &&
    typeof value.collection === "string" && Object.values(scheduleResultCollections).includes(value.collection) &&
    typeof value.count === "number" && Number.isSafeInteger(value.count) && value.count >= 0
}

function scheduleToolAction(value: unknown): value is ConversationScheduleAction {
  return typeof value === "string" && (scheduleToolActions as readonly string[]).includes(value)
}

/** Finite identity facts survive omission of large Tool result bodies. */
export type ConversationToolIdentity =
  | { kind: "native_action"; ok: boolean; index?: number; code?: string; completedCount?: number; readback?: "partial" | "failed" }
  | { kind: "window_observation"; partial?: true; visited?: number }
  | { kind: "question"; count: number; status?: "answered" | "expired" }
  | { kind: "patch"; count: number; path?: string }
  | { kind: "mcp"; ref: string }
  | { kind: "capability_search"; returned: number; active: number }
  | { kind: "schedule"; action: ConversationScheduleAction; count?: number; name?: string; id?: string }

function toolIdentityRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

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
    if (toolIdentityRecord(header)) return { header, body: end < 0 ? undefined : output.slice(end + 2) }
  } catch {
    // A bounded tool output can end before the header is complete.
  }
}

function partialWindowRead(coverage: unknown): boolean {
  return toolIdentityRecord(coverage) &&
    (coverage.truncated === true || coverage.degraded === true || coverage.elements_complete === false)
}

function windowObservationIdentity(partial: boolean, visited: unknown): ConversationToolIdentity | undefined {
  const measured = typeof visited === "number" && Number.isSafeInteger(visited) && visited >= 0
  if (!partial && !measured) return
  return { kind: "window_observation", ...(partial ? { partial: true } : {}), ...(measured ? { visited } : {}) }
}

// Both native action producers return an ordered receipt before any optional
// accessibility tree. Keep its execution outcome independent of RPC completion.
function nativeActionIdentity(
  tool: string | undefined,
  metadata: unknown,
  output: unknown,
): Extract<ConversationToolIdentity, { kind: "native_action" }> | undefined {
  if ((tool !== "browser_act" && tool !== "computer_act") || !toolIdentityRecord(metadata)) return
  const deferred = conversationDeferredToolState(metadata)
  const facts = deferred ? metadata[CONVERSATION_TOOL_IDENTITY_METADATA_KEY] : metadata
  if (!toolIdentityRecord(facts) || (deferred && facts.kind !== "native_action") || typeof facts.ok !== "boolean") return
  if (facts.ok) return { kind: "native_action", ok: true }

  let failure: unknown = deferred ? facts : undefined
  if (!deferred) {
    const receipt = decodeNativeToolReceipt(output)?.header
    if (receipt?.ok === false) failure = receipt.failed_action
  }
  if (toolIdentityRecord(failure) && typeof failure.index === "number" && Number.isSafeInteger(failure.index) &&
      failure.index >= 0 && boundedIdentityText(failure.code)) {
    return { kind: "native_action", ok: false, index: failure.index, code: failure.code }
  }
  return { kind: "native_action", ok: false }
}

function capabilitySearchIdentity(returned: unknown, active: unknown): ConversationToolIdentity | undefined {
  if (typeof returned !== "number" || !Number.isSafeInteger(returned) || returned < 0 ||
    typeof active !== "number" || !Number.isSafeInteger(active) || active < 0) return undefined
  return { kind: "capability_search", returned, active }
}

/** Full records derive facts from their producer; deferred records carry that same projection. */
export function conversationToolIdentity(
  tool: string,
  input: unknown,
  metadata: unknown,
  output?: unknown,
): ConversationToolIdentity | undefined {
  const meta = toolIdentityRecord(metadata) ? metadata : {}
  const native = nativeActionIdentity(tool, meta, output)
  if (native?.ok) {
    // Keep presentation facts out of the status-only path. A failed
    // readback cannot turn an already executed batch into a failed action.
    if (conversationDeferredToolState(meta)) {
      const facts = meta[CONVERSATION_TOOL_IDENTITY_METADATA_KEY]
      if (toolIdentityRecord(facts)) {
        if (typeof facts.completedCount === "number" && Number.isSafeInteger(facts.completedCount) && facts.completedCount >= 0) {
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
      if (toolIdentityRecord(error)) native.readback = "failed"
      else if (tool === "computer_act" && toolIdentityRecord(header.observe) && partialWindowRead(header.observe.coverage)) {
        native.readback = "partial"
      }
    }
  }
  if (native) return native
  if (tool === "computer_observe") {
    if (conversationDeferredToolState(meta)) {
      const facts = meta[CONVERSATION_TOOL_IDENTITY_METADATA_KEY]
      if (toolIdentityRecord(facts) && facts.kind === "window_observation") {
        return windowObservationIdentity(facts.partial === true, facts.visited)
      }
      return
    }
    const header = decodeNativeToolReceipt(output)?.header
    if (header?.mode === "window" && toolIdentityRecord(header.coverage)) {
      return windowObservationIdentity(partialWindowRead(header.coverage), header.coverage.nodes_visited)
    }
    return
  }
  if (conversationDeferredToolState(meta)) {
    const value = meta[CONVERSATION_TOOL_IDENTITY_METADATA_KEY]
    if (!toolIdentityRecord(value)) return undefined
    if (value.kind === "mcp" && boundedIdentityText(value.ref)) return { kind: "mcp", ref: value.ref }
    if (tool === "capability_search" && value.kind === "capability_search") {
      return capabilitySearchIdentity(value.returned, value.active)
    }
    if (tool === "schedule" && value.kind === "schedule" && scheduleToolAction(value.action)) {
      if (value.count !== undefined && (
        !Number.isSafeInteger(value.count) || Number(value.count) < 0 || !scheduleResultCollections[value.action]
      )) return undefined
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
  if (tool === "schedule" && toolIdentityRecord(input) && scheduleToolAction(input.action)) {
    const action = input.action
    let result: Record<string, unknown> | undefined
    if (typeof output === "string") {
      try {
        const parsed: unknown = JSON.parse(output)
        if (toolIdentityRecord(parsed)) result = parsed
      } catch {}
    }
    const collectionKey = scheduleResultCollections[action]
    const collection = collectionKey ? result?.[collectionKey] : undefined
    const count = isScheduleCollectionPreview(result) && result.collection === collectionKey
      ? result.count
      : Array.isArray(collection) ? collection.length : undefined
    const name = result ? result.name : input.name
    const id = action === "create" ? result?.automationId
      : action === "create_event" ? result?.jobId
      : action === "cancel_event" ? input.jobId
      : input.automationId
    return {
      kind: "schedule",
      action,
      ...(count !== undefined ? { count } : {}),
      ...(boundedIdentityText(name) ? { name } : {}),
      ...(boundedIdentityText(id) ? { id } : {}),
    }
  }
  if (tool === "question" && toolIdentityRecord(input) && Array.isArray(input.questions)) {
    const count = input.questions.length
    if (count < 1 || count > 4) return undefined
    const status = meta.status === "answered" || meta.status === "expired" ? meta.status : undefined
    return { kind: "question", count, ...(status ? { status } : {}) }
  }
  if (tool !== "apply_patch" || !Array.isArray(meta.files) || meta.files.length === 0) return undefined
  const paths = new Set<string>()
  for (const file of meta.files) {
    if (!toolIdentityRecord(file) || typeof file.filePath !== "string" || !file.filePath.trim()) return undefined
    if (file.movePath !== undefined && (typeof file.movePath !== "string" || !file.movePath.trim())) return undefined
    paths.add(typeof file.movePath === "string" ? file.movePath : file.filePath)
  }
  const path = paths.size === 1 ? [...paths][0] : undefined
  return { kind: "patch", count: paths.size, ...(boundedIdentityText(path) ? { path } : {}) }
}

/** Recorded text excerpts have absolute line numbers, never full version endpoints. */
export const ToolTextExcerptSchema = z.object({
  firstLine: z.number().int().positive(),
  beforeLines: z.number().int().nonnegative(),
  afterLines: z.number().int().nonnegative(),
  before: z.string(),
  after: z.string(),
}).strict()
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
  if (row.before === "" && row.after === "" && row.comparisonKind !== "text" &&
      (row.additions || row.deletions || row.status === "modified" || row.type === "update" || row.type === "move")) return
  return { kind: "text" as const, before: row.before, after: row.after }
}

/** Bounded observations of one immutable Tool comparison, not composed worktree totals. */
export type ConversationToolFileChange = {
  fileIndex: number
  filePath: string
  movePath?: string
  status?: "added" | "deleted" | "modified"
} & ({ isText?: true; additions: number; deletions: number } | { isText: boolean; additions: null; deletions: null })

/** Validate a recorded snapshot identity. Reading the bytes still requires the project attachment store. */
export function recordedAttachmentEndpoint(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return
  const source = value as Record<string, unknown>
  if (typeof source.url !== "string" || typeof source.sha !== "string" ||
      !Number.isSafeInteger(source.size) || Number(source.size) < 0 ||
      ATTACHMENT_WRITE_URL_PATTERN.exec(source.url)?.[1] !== source.sha) return
  const location = attachmentNameFromUrl(source.url)
  if (location) return {
    projectID: location.projectID, bytes: Number(source.size), url: source.url,
    filename: typeof source.filename === "string" ? source.filename : undefined,
  }
}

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
    fileIndex: 0, filePath: metadata.filepath, status: metadata.exists ? "modified" : "added",
    isText: false, additions: null, deletions: null,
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
