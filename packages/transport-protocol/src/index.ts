/**
 * Shared transport contracts used by the server, desktop host, browser
 * overlay, and their tests. Keeping these values here prevents route,
 * lifecycle, settings, and native-command validation from drifting.
 */
import { z } from "zod"
import { ATTACHMENT_WRITE_URL_PATTERN, attachmentNameFromUrl } from "./attachment-resource"
import { mcpToolResultMetadata } from "./mcp-tool-result"
export * from "./stream-socket"
export * from "./attachment-resource"
export * from "./mcp-tool-result"
import { ProductPillarSchema } from "@opencorvus-ai/util/product-pillar"
import { markdownPreviewText } from "@opencorvus-ai/util/markdown-preview"
import { shellTermination } from "@opencorvus-ai/util/shell-result"
export { decodeProviderStreamError } from "./provider-stream-error"

export { ProductPillarSchema }
export type { ProductPillar } from "@opencorvus-ai/util/product-pillar"

export const ConversationTargetSchema = z.enum(["chat", "mission"])
export type ConversationTarget = z.output<typeof ConversationTargetSchema>

export const ComposerIntentSchema = z
  .object({
    productPillar: ProductPillarSchema,
    conversationTarget: ConversationTargetSchema,
  })
  .strict()
export type ComposerIntent = z.output<typeof ComposerIntentSchema>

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

export const DEFAULT_COMPOSER_INTENT: ComposerIntent = {
  productPillar: "work",
  conversationTarget: "chat",
}

export function productPillarFromConversationExperience(experience: "chat" | "work"): "code" | "work" {
  return experience === "work" ? "work" : "code"
}

export function conversationExperienceFromProductPillar(pillar: "code" | "work"): "chat" | "work" {
  return pillar === "work" ? "work" : "chat"
}

export function resolveComposerIntentRoute(intent: ComposerIntent, explicitMission: boolean) {
  if (explicitMission || intent.conversationTarget === "mission") {
    return { kind: "mission" as const, productPillar: intent.productPillar }
  }
  return {
    kind: "conversation" as const,
    productPillar: intent.productPillar,
    experience: conversationExperienceFromProductPillar(intent.productPillar),
  }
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
  z.object({ type: z.literal("cursor"), cursor: z.number().int().nonnegative() }).strict(),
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

// ── Attachment resource variants ──

export const SCREENSHOT_BROWSER_THUMBNAIL_VARIANT = "screenshot-browser-thumbnail" as const
export const ATTACHMENT_IMAGE_PREVIEW_VARIANT = "image-preview" as const
export const ATTACHMENT_IMAGE_DISPLAY_VARIANT = "image-display" as const

// ── Conversation message part projection ──

export const CONVERSATION_DISPLAY_MESSAGE_PART_TYPES = [
  "text",
  "part-error",
  "reasoning",
  "source-url",
  "source-document",
  "source-file",
  "tool",
  "patch",
  "file",
  "interactive-artifact",
  "interaction-question",
  "interaction-permission",
  "subtask",
] as const

export const CONVERSATION_SEPARATOR_MESSAGE_PART_TYPES = ["boundary"] as const

export type ConversationDisplayMessagePartType = (typeof CONVERSATION_DISPLAY_MESSAGE_PART_TYPES)[number]
export type ConversationSeparatorMessagePartType = (typeof CONVERSATION_SEPARATOR_MESSAGE_PART_TYPES)[number]

/** Maximum number of real persisted part facts carried by one child-session
 * progress card. This is deliberately smaller than a transcript: exact
 * session history remains owned by the session conversation route. */
export const CONVERSATION_AGENT_ACTIVITY_LIMIT = 24 as const
export const CONVERSATION_ACTIVITY_ITEM_BYTES = 2048
const ACTIVITY_WINDOW_BYTES = 8192
const activityEncoder = new TextEncoder()

function activityBytes(value: unknown) {
  return activityEncoder.encode(JSON.stringify(value)).byteLength
}

export function conversationActivityWindow(sorted: ConversationAgentActivityItem[]) {
  let bytes = 2
  let start = sorted.length
  while (start > 0 && sorted.length - start < CONVERSATION_AGENT_ACTIVITY_LIMIT) {
    bytes += activityBytes(sorted[start - 1]) + (start < sorted.length ? 1 : 0)
    if (bytes > ACTIVITY_WINDOW_BYTES) break
    start--
  }
  return sorted.slice(start)
}

/** Message observations do not establish a queued or running execution. */
export const CONVERSATION_AGENT_ACTIVITY_STATUSES = [
  "unobserved",
  "pending",
  "running",
  "idle",
  "completed",
  "error",
  "skipped",
] as const
export type ConversationAgentActivityStatus = (typeof CONVERSATION_AGENT_ACTIVITY_STATUSES)[number]

interface ConversationAgentActivityBase {
  id: string
  messageID: string
  orderKey: string
}

export type ConversationAgentActivityItem =
  | (ConversationAgentActivityBase & {
      type: "text"
      text: string
    })
  | (ConversationAgentActivityBase & {
      type: "tool"
      tool: string
      callID?: string
      state: Record<string, unknown>
    })
  | (ConversationAgentActivityBase & {
      type: "patch"
      files: unknown[]
    })
  | (ConversationAgentActivityBase & {
      type: "file"
      filename: string
    })
  | (ConversationAgentActivityBase & {
      type: "part-error"
      title?: string
      message: string
    })
  | (ConversationAgentActivityBase & {
      type: "source-url"
      sourceId: string
      url: string
      title?: string
    })
  | (ConversationAgentActivityBase & {
      type: "source-document"
      sourceId: string
      mediaType: string
      title: string
      filename?: string
    })
  | (ConversationAgentActivityBase & {
      type: "source-file"
      sourceId: string
      path: string
      title: string
      range?: { startLine: number; endLine: number }
    })

function compactConversationAgentActivityText(value: unknown, limit: number): string {
  const text = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
  if (text.length <= limit) return text
  return `${text.slice(0, Math.max(0, limit - 3)).trim()}...`
}

function boundedConversationAgentActivityValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return compactConversationAgentActivityText(value, 360)
  if (typeof value === "number" || typeof value === "boolean" || value == null) return value
  if (depth >= 3) {
    if (Array.isArray(value)) return `[${value.length} nested items]`
    if (typeof value === "object") return "{nested value}"
    return compactConversationAgentActivityText(value, 160)
  }
  if (Array.isArray(value)) {
    return value.slice(0, 8).map((item) => boundedConversationAgentActivityValue(item, depth + 1))
  }
  if (typeof value !== "object") return compactConversationAgentActivityText(value, 160)
  const result: Record<string, unknown> = {}
  for (const key of Object.keys(value as Record<string, unknown>)
    .slice(0, 6)) {
    if (key.length > 80) continue
    result[key] = boundedConversationAgentActivityValue((value as Record<string, unknown>)[key], depth + 1)
  }
  return result
}

function conversationSourceIdentityText(value: unknown): string {
  return typeof value === "string" && value.trim().length > 0 ? value : ""
}

/** Project one visible persisted part into the compact child-progress
 * contract. Transcript-only parts (reasoning, interactions, boundaries, and
 * control markers) intentionally return null. */
export function projectConversationAgentActivityPart(value: unknown): ConversationAgentActivityItem | null {
  const item = activityPreview(value)
  // Source locators are indivisible. A full citation can use the available
  // window, including its array delimiters. Text and tools keep the item cap.
  if (item && (item.type === "source-url" || item.type === "source-file" || item.type === "source-document"))
    return activityBytes([item]) <= ACTIVITY_WINDOW_BYTES ? item : null
  return item && activityBytes(item) <= CONVERSATION_ACTIVITY_ITEM_BYTES ? item : null
}

function activityPreview(value: unknown): ConversationAgentActivityItem | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const part = value as Record<string, unknown>
  const id = typeof part.id === "string" ? part.id.trim() : ""
  const messageID = typeof part.messageID === "string" ? part.messageID.trim() : ""
  const orderKey = typeof part.orderKey === "string" ? part.orderKey.trim() : ""
  if (!id || !messageID || !orderKey) return null
  const base = { id, messageID, orderKey }
  if (part.type === "text") {
    // Interpret the complete original before bounding: a Markdown destination
    // cut in half cannot be recovered by a later presentation reader.
    const text = compactConversationAgentActivityText(markdownPreviewText(String(part.text ?? "")), 360)
    return text ? { ...base, type: "text", text } : null
  }
  if (part.type === "tool") {
    const tool = compactConversationAgentActivityText(part.tool, 120)
    if (!tool) return null
    const original = part.state && typeof part.state === "object" && !Array.isArray(part.state)
      ? part.state as Record<string, unknown>
      : {}
    const state: Record<string, unknown> = {}
    // Spend one shared budget in display order. Key count and recursion
    // limits alone can multiply the size of a nested input by several orders.
    for (const key of ["status", "title", "time", "input", "failure", "metadata", "output", "raw"]) {
      if (!(key in original)) continue
      const preview = boundedConversationAgentActivityValue(original[key])
      if (activityBytes({ ...state, [key]: preview }) <= 1100) state[key] = preview
    }
    const callID = compactConversationAgentActivityText(part.callID, 120)
    return {
      ...base,
      type: "tool",
      tool,
      ...(callID ? { callID } : {}),
      state,
    }
  }
  if (part.type === "patch") {
    const files = Array.isArray(part.files) ? part.files.slice(0, 4).map(file =>
      compactConversationAgentActivityText(typeof file === "string" ? file : file?.file ?? file?.path ?? file?.filename, 96),
    ).filter(Boolean) : []
    return files.length > 0 ? { ...base, type: "patch", files } : null
  }
  if (part.type === "file") {
    const filename = compactConversationAgentActivityText(part.filename ?? part.name ?? part.url, 180)
    return filename ? { ...base, type: "file", filename } : null
  }
  if (part.type === "part-error") {
    const title = compactConversationAgentActivityText(part.title, 160)
    const message = compactConversationAgentActivityText(part.message ?? part.title, 360)
    return message
      ? {
          ...base,
          type: "part-error",
          ...(title ? { title } : {}),
          message,
        }
      : null
  }
  if (part.type === "source-url") {
    const sourceId = conversationSourceIdentityText(part.sourceId)
    const url = conversationSourceIdentityText(part.url)
    const title = compactConversationAgentActivityText(part.title, 240)
    return sourceId && /^https?:\/\//i.test(url)
      ? { ...base, type: "source-url", sourceId, url, ...(title ? { title } : {}) }
      : null
  }
  if (part.type === "source-document") {
    const sourceId = conversationSourceIdentityText(part.sourceId)
    const mediaType = conversationSourceIdentityText(part.mediaType)
    const title = compactConversationAgentActivityText(part.title, 240)
    const filename = conversationSourceIdentityText(part.filename)
    return sourceId && mediaType && title
      ? {
          ...base,
          type: "source-document",
          sourceId,
          mediaType,
          title,
          ...(filename ? { filename } : {}),
        }
      : null
  }
  if (part.type === "source-file") {
    const sourceId = conversationSourceIdentityText(part.sourceId)
    const path = conversationSourceIdentityText(part.path)
    const title = compactConversationAgentActivityText(part.title, 240)
    const rawRange = part.range && typeof part.range === "object" ? (part.range as Record<string, unknown>) : undefined
    const startLine = typeof rawRange?.startLine === "number" ? rawRange.startLine : undefined
    const endLine = typeof rawRange?.endLine === "number" ? rawRange.endLine : undefined
    const range =
      startLine !== undefined && endLine !== undefined && startLine > 0 && endLine >= startLine
        ? { startLine, endLine }
        : undefined
    return sourceId && path && title
      ? { ...base, type: "source-file", sourceId, path, title, ...(range ? { range } : {}) }
      : null
  }
  return null
}

export interface ConversationInteractiveArtifactMessagePart {
  type: "interactive-artifact"
  artifactID: string
}

export function parseConversationInteractiveArtifactMessagePart(
  value: unknown,
): ConversationInteractiveArtifactMessagePart {
  if (!value || typeof value !== "object") throw new Error("conversation interactive artifact part must be an object")
  const part = value as Record<string, unknown>
  if (part.type !== "interactive-artifact") {
    throw new Error("conversation interactive artifact part type must be interactive-artifact")
  }
  const artifactID = typeof part.artifactID === "string" ? part.artifactID.trim() : ""
  if (!artifactID) throw new Error("conversation interactive artifact part artifactID is required")
  for (const forbidden of ["url", "html", "payload", "renderer", "sandboxPermissions"]) {
    if (forbidden in part) {
      throw new Error(`conversation interactive artifact part must not contain ${forbidden}`)
    }
  }
  return {
    type: "interactive-artifact",
    artifactID,
  }
}

export function isConversationDisplayMessagePartType(type: string): type is ConversationDisplayMessagePartType {
  return (CONVERSATION_DISPLAY_MESSAGE_PART_TYPES as readonly string[]).includes(type)
}

export function isConversationRenderableMessagePartType(
  type: string,
): type is ConversationDisplayMessagePartType | ConversationSeparatorMessagePartType {
  return (
    isConversationDisplayMessagePartType(type) ||
    (CONVERSATION_SEPARATOR_MESSAGE_PART_TYPES as readonly string[]).includes(type)
  )
}

// ── Server route directory policy ──

/**
 * Routes listed here are served before the project-directory middleware
 * or are intentionally global. They must not receive `?directory=`.
 */
export const PROJECT_DIRECTORY_BYPASS_PATHS = [
  "/doc",
  "/shutdown",
  "/restart",
  "/log",
  "/favicon.ico",
  "/global/tasks",
  "/mission",
  "/mailbox",
  "/work-ledger",
  "/work-ledger/archive",
  "/work-ledger/events",
] as const

/**
 * Whole routers that are global end to end. A prefix may only appear here when
 * every route under it is global: the Work Ledger and attachment routers mix a
 * global reader with project-owned writers, so their global members are listed
 * above and in `GLOBAL_MIXED_ROUTER_ROUTES` one route at a time.
 */
export const PROJECT_DIRECTORY_BYPASS_PREFIXES = [
  "/gateway/rsi/",
  "/global/",
  "/auth/",
  "/ui/",
  "/log/",
  "/mailbox/",
  // A lifecycle occurrence is state of the process itself. Its whole point is
  // to be readable while the process is shutting down, which is exactly when
  // a project bootstrap can be refused.
  "/lifecycle/",
] as const

/**
 * Global routes that live on a router whose other routes are project-owned.
 * A route can name its own owner in the path or read across projects, as the
 * global session list does. Their project-owned siblings
 * (`PATCH /work-ledger/item/:kind/:itemID/pin`,
 * `POST /attachment/directory-reference`) run inside the named Project, which
 * their Bus publication and attachment store both require.
 */
const GLOBAL_MIXED_ROUTER_ROUTES = [
  /^GET \/session\/global$/,
  /^PATCH \/work-ledger\/project\/[^/]+\/pin$/,
  /^GET \/attachment\/[^/]+\/[^/]+(?:\/reference)?$/,
] as const

export const REQUEST_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const
export type RequestMethod = (typeof REQUEST_METHODS)[number]

const TASK_RECORD_READ_ROUTE =
  /^\/task\/[^/]+(?:\/(?:status|bindings|progress|events|brief|board|transcript|operator-model-context|interactions|conversation(?:\/(?:board|history|events|session\/[^/]+))?))?$/
const CHANNEL_ATTACHMENT_PUBLIC_ROUTE = /^\/channel\/attachment\/[^/]+$/

export function normalizedServerRoutePath(routePath: string): string {
  const withoutQuery = String(routePath || "").split("?", 1)[0] || "/"
  const withSlash = withoutQuery.startsWith("/") ? withoutQuery : `/${withoutQuery}`
  return withSlash.replace(/\/+$/, "") || "/"
}

function normalizedServerRouteMethod(method?: string): RequestMethod {
  const upper = String(method || "GET").toUpperCase()
  return (REQUEST_METHODS as readonly string[]).includes(upper) ? (upper as RequestMethod) : "GET"
}

export function routeRequiresProjectDirectory(routePath: string, method?: string): boolean {
  const pathOnly = normalizedServerRoutePath(routePath)
  const routeMethod = normalizedServerRouteMethod(method)
  if ((PROJECT_DIRECTORY_BYPASS_PATHS as readonly string[]).includes(pathOnly)) return false
  if (pathOnly === "/" && routeMethod === "GET") return false
  if (pathOnly === "/global" || pathOnly === "/auth" || pathOnly === "/ui") return false
  if (routeMethod === "GET" && TASK_RECORD_READ_ROUTE.test(pathOnly)) return false
  if (routeMethod === "GET" && CHANNEL_ATTACHMENT_PUBLIC_ROUTE.test(pathOnly)) return false
  const routeKey = `${routeMethod} ${pathOnly}`
  if (GLOBAL_MIXED_ROUTER_ROUTES.some((route) => route.test(routeKey))) return false
  return !(PROJECT_DIRECTORY_BYPASS_PREFIXES as readonly string[]).some((prefix) => pathOnly.startsWith(prefix))
}

// ── Host native commands ──

export const PROJECT_EDITOR_IDS = ["vscode", "pycharm", "webstorm", "intellij", "cursor"] as const

export type ProjectEditorID = (typeof PROJECT_EDITOR_IDS)[number]

export const OVERLAY_THEME_IDS = ["dark", "light", "system"] as const

export type OverlayThemeID = (typeof OVERLAY_THEME_IDS)[number]

export const WORK_LEDGER_ORGANIZATIONS = ["by-project", "one-list"] as const
export type WorkLedgerOrganization = (typeof WORK_LEDGER_ORGANIZATIONS)[number]

export const WORK_LEDGER_SORTS = ["priority", "updated", "manual"] as const
export type WorkLedgerSort = (typeof WORK_LEDGER_SORTS)[number]

export interface ProjectComposerIntent extends ComposerIntent {
  serverUrl: string
  directory: string
}

export interface OverlayPersistedSettings {
  serverUrl: string
  autoServer: boolean
  password: string
  username: string
  projectEditor: ProjectEditorID
  initGit: boolean
  sidebarCollapsed: boolean
  sidebarWidth?: number
  rightDockWidth?: number
  workLedgerOrganization: WorkLedgerOrganization
  workLedgerSort: WorkLedgerSort
  zoom: number
  theme: OverlayThemeID
  locale: string
  directory?: string
  workspaceTaskID?: string
  workspaceDirectory?: string
  desktopNotifications: boolean
  lastSelectedModel?: string
  projectComposerIntents?: ProjectComposerIntent[]
}

export type HostPermission = "granted" | "denied" | "default" | "unsupported"

/** Composer attachment cardinality is one shared client/server data contract. */
export const COMPOSER_FILE_ATTACHMENT_LIMIT = 10
export const COMPOSER_FOLDER_ATTACHMENT_LIMIT = 3
export const LOCAL_DIRECTORY_REFERENCE_MIME = "application/x-directory"
export const DIRECTORY_REFERENCE_MIME = "application/vnd.opencorvus.directory-reference+json"
export const DirectoryReferenceManifestSchema = z.object({
  version: z.literal(1),
  kind: z.literal("directory"),
  path: z.string().min(1),
}).strict()

export const LOCAL_FILE_CONTEXT_METADATA_KEY = "local_file_context"
export const LocalFileContextMetadataSchema = z.object({
  version: z.literal(1),
  captureID: z.string().min(1),
  kind: z.enum(["file", "directory"]),
}).strict()
export type LocalFileContextMetadata = z.infer<typeof LocalFileContextMetadataSchema>

export const RUNTIME_CONTEXT_METADATA_KEY = "runtime_context"
export const RuntimeContextMetadataSchema = z.object({
  version: z.literal(1),
  kind: z.enum(["calendar", "skills_catalog", "skills_delta", "continued_user_input", "project_memory"]),
  snapshot: z.string().min(1),
}).strict()
export type RuntimeContextMetadata = z.infer<typeof RuntimeContextMetadataSchema>

export interface BrowserPreviewNativeBounds {
  x: number
  y: number
  width: number
  height: number
}

export const BROWSER_PREVIEW_NATIVE_NAVIGATION_ACTIONS = ["back", "forward", "reload"] as const
export type BrowserPreviewNativeNavigationAction = (typeof BROWSER_PREVIEW_NATIVE_NAVIGATION_ACTIONS)[number]

export interface BrowserPreviewNativeSelection {
  x: number
  y: number
  width: number
  height: number
  label: string
  tagName?: string
  selector?: string
  jsPath?: string
  domPath?: string
  textPreview?: string
  role?: string
  accessibleName?: string
  pageUrl?: string
  pageTitle?: string
  sourceHint?: string
  computedColor?: string
  computedFont?: string
  anchorX?: number
  anchorY?: number
  capturedAt?: number
}

/**
 * Localized labels passed into the injected guest comment panel so its DOM
 * overlay renders in the overlay's active language.
 */
export interface BrowserPreviewNativeSelectionLabels {
  page: string
  target: string
  source: string
  color: string
  font: string
  placeholder: string
  cancel: string
  send: string
  label: string
  annotate: string
  contextHint: string
}

/**
 * Resolved semantic colors copied from the active Overlay client into the
 * injected Browser annotation runtime. The guest WebView cannot inherit CSS
 * custom properties from its parent document, so this is the single palette
 * bridge rather than a second theme definition.
 */
export interface BrowserPreviewNativeSelectionPalette {
  surface: string
  surfaceInset: string
  surfaceHover: string
  text: string
  textMuted: string
  border: string
  accent: string
  accentDim: string
  accentRing: string
  shadow: string
}

export interface BrowserPreviewNativeSelectionPresentation {
  labels: BrowserPreviewNativeSelectionLabels
  palette: BrowserPreviewNativeSelectionPalette
}

/**
 * Discriminated result returned by `browserPreview.selection.take`.
 * - `kind: "waiting"` — no selection yet, keep polling.
 * - `kind: "comment"` — user wrote a comment in the injected panel; host writes it to the composer.
 * - `kind: "canceled"` — user exited selection mode.
 */
export type BrowserPreviewNativeSelectionResult =
  | { kind: "waiting" }
  | { kind: "comment"; selection: BrowserPreviewNativeSelection; comment: string }
  | { kind: "canceled" }

export interface BrowserPreviewNativePage {
  url: string
  title: string
  annotationRequested: boolean
  interactionReady: boolean
}

export type NativeCommand =
  | { kind: "expertSquadInstallHandoff.current" }
  | { kind: "expertSquadInstallHandoff.acknowledge"; raw: string }
  | { kind: "open-url"; url: string }
  | { kind: "open-path"; path: string }
  | { kind: "file.save"; filename: string; bytes: Uint8Array }
  | {
      kind: "browserPreview.sync"
      surfaceID: string
      scopeKey: string
      mountUrl: string
      bounds: BrowserPreviewNativeBounds
    }
  | {
      kind: "browserPreview.navigate"
      surfaceID: string
      scopeKey: string
      action: BrowserPreviewNativeNavigationAction
    }
  | { kind: "browserPreview.navigateUrl"; surfaceID: string; scopeKey: string; url: string }
  | { kind: "browserPreview.close"; surfaceID: string; scopeKey: string }
  | { kind: "browserPreview.destroy"; surfaceID: string }
  | {
      kind: "browserPreview.selection.setEnabled"
      surfaceID: string
      scopeKey: string
      enabled: true
      presentation: BrowserPreviewNativeSelectionPresentation
    }
  | {
      kind: "browserPreview.selection.setEnabled"
      surfaceID: string
      scopeKey: string
      enabled: false
      presentation?: BrowserPreviewNativeSelectionPresentation
    }
  | { kind: "browserPreview.selection.take"; surfaceID: string; scopeKey: string }
  | { kind: "browserPreview.currentPage"; surfaceID: string; scopeKey: string }
  | { kind: "browserPreview.setZoom"; surfaceID: string; scopeKey: string; factor: number }
  | { kind: "clipboard.readText" }
  | { kind: "clipboard.writeText"; text: string }
  | { kind: "settings.load" }
  | {
      kind: "settings.save"
      payload: OverlayPersistedSettings
      fields: readonly OverlaySettingsField[]
      projectComposerIntent?: ProjectComposerIntent
    }
  | { kind: "menu.refresh" }
  | { kind: "server.info" }
  | { kind: "server.restart" }
  | { kind: "devtools.toggle" }
  | { kind: "desktopUpdate.check" }
  | { kind: "desktopUpdate.download"; expectedVersion: string }
  | { kind: "desktopUpdate.install"; expectedVersion: string }
  | { kind: "window.quit" }
  | { kind: "workspace.pickDir"; start?: string }
  | { kind: "workspace.pickFiles"; start?: string; multiple?: boolean }
  | { kind: "workspace.openProjectEditor"; editor: ProjectEditorID; path: string; line?: number; column?: number }
  | { kind: "notification.permission" }
  | { kind: "notification.requestPermission" }
  | { kind: "notification.send"; title: string; body?: string; tag?: string }

export type NativeCommandKind = NativeCommand["kind"]

/**
 * Every NativeCommandKind, in the union's declaration order.
 *
 * Each host declares its capability matrix as `Record<NativeCommandKind, boolean>`,
 * so the compiler already forces every host to answer for every command. This array
 * is the ordered companion for callers that need to *enumerate* the kinds rather than
 * look one up. It lives beside the union so that no second, hand-maintained copy has
 * to be kept in sync: the assertion below turns a forgotten entry into a compile
 * error instead of a runtime surprise.
 */
export const NATIVE_COMMAND_KINDS = [
  "expertSquadInstallHandoff.current",
  "expertSquadInstallHandoff.acknowledge",
  "open-url",
  "open-path",
  "file.save",
  "browserPreview.sync",
  "browserPreview.navigate",
  "browserPreview.navigateUrl",
  "browserPreview.close",
  "browserPreview.destroy",
  "browserPreview.selection.setEnabled",
  "browserPreview.selection.take",
  "browserPreview.currentPage",
  "browserPreview.setZoom",
  "clipboard.readText",
  "clipboard.writeText",
  "settings.load",
  "settings.save",
  "menu.refresh",
  "server.info",
  "server.restart",
  "devtools.toggle",
  "desktopUpdate.check",
  "desktopUpdate.download",
  "desktopUpdate.install",
  "window.quit",
  "workspace.pickDir",
  "workspace.pickFiles",
  "workspace.openProjectEditor",
  "notification.permission",
  "notification.requestPermission",
  "notification.send",
] as const satisfies readonly NativeCommandKind[]

type AssertNever<T extends never> = T

/** Compile error when a NativeCommand member is missing from NATIVE_COMMAND_KINDS. */
type _NativeCommandKindsAreExhaustive = AssertNever<Exclude<NativeCommandKind, (typeof NATIVE_COMMAND_KINDS)[number]>>

export function isBrowserPreviewSurfaceID(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_:-]{1,160}$/.test(value)
}

function isNonBlankString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}

function isHttpBrowserPreviewUrl(value: unknown): value is string {
  if (!isNonBlankString(value)) return false
  try {
    const url = new URL(value)
    return url.protocol === "http:" || url.protocol === "https:"
  } catch {
    return false
  }
}

const BROWSER_PREVIEW_NATIVE_SELECTION_LABEL_KEYS = [
  "page",
  "target",
  "source",
  "color",
  "font",
  "placeholder",
  "cancel",
  "send",
  "label",
  "annotate",
  "contextHint",
] as const

const BROWSER_PREVIEW_NATIVE_SELECTION_PALETTE_KEYS = [
  "surface",
  "surfaceInset",
  "surfaceHover",
  "text",
  "textMuted",
  "border",
  "accent",
  "accentDim",
  "accentRing",
  "shadow",
] as const

function isBrowserPreviewNativeSelectionLabels(value: unknown): value is BrowserPreviewNativeSelectionLabels {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const labels = value as Record<string, unknown>
  const keys = Object.keys(labels)
  return (
    keys.length === BROWSER_PREVIEW_NATIVE_SELECTION_LABEL_KEYS.length &&
    keys.every((key) => (BROWSER_PREVIEW_NATIVE_SELECTION_LABEL_KEYS as readonly string[]).includes(key)) &&
    BROWSER_PREVIEW_NATIVE_SELECTION_LABEL_KEYS.every((key) => isNonBlankString(labels[key]))
  )
}

function isBrowserPreviewNativeSelectionPalette(value: unknown): value is BrowserPreviewNativeSelectionPalette {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const palette = value as Record<string, unknown>
  const keys = Object.keys(palette)
  return (
    keys.length === BROWSER_PREVIEW_NATIVE_SELECTION_PALETTE_KEYS.length &&
    keys.every((key) => (BROWSER_PREVIEW_NATIVE_SELECTION_PALETTE_KEYS as readonly string[]).includes(key)) &&
    BROWSER_PREVIEW_NATIVE_SELECTION_PALETTE_KEYS.every((key) => isNonBlankString(palette[key]))
  )
}

function isBrowserPreviewNativeSelectionPresentation(
  value: unknown,
): value is BrowserPreviewNativeSelectionPresentation {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const presentation = value as Record<string, unknown>
  const keys = Object.keys(presentation)
  return (
    keys.length === 2 &&
    keys.includes("labels") &&
    keys.includes("palette") &&
    isBrowserPreviewNativeSelectionLabels(presentation["labels"]) &&
    isBrowserPreviewNativeSelectionPalette(presentation["palette"])
  )
}

export const OVERLAY_PERSISTED_SETTINGS_KEYS = [
  "serverUrl",
  "autoServer",
  "password",
  "username",
  "projectEditor",
  "initGit",
  "sidebarCollapsed",
  "sidebarWidth",
  "rightDockWidth",
  "workLedgerOrganization",
  "workLedgerSort",
  "zoom",
  "theme",
  "locale",
  "directory",
  "workspaceTaskID",
  "workspaceDirectory",
  "desktopNotifications",
  "lastSelectedModel",
  "projectComposerIntents",
] as const

export type OverlaySettingsField = (typeof OVERLAY_PERSISTED_SETTINGS_KEYS)[number]

const SERVER_BASE_URL_MESSAGES = {
  malformed: "Server URL is not a valid absolute URL.",
  unsupported_protocol: "Server URL must use HTTP or HTTPS.",
  query: "Server URL must not include a query.",
  fragment: "Server URL must not include a fragment.",
  user_info: "Use the username and password fields instead of credentials in the server URL.",
} as const

export class ServerBaseUrlError extends Error {
  override readonly name = "ServerBaseUrlError"

  constructor(readonly reason: keyof typeof SERVER_BASE_URL_MESSAGES) {
    super(SERVER_BASE_URL_MESSAGES[reason])
  }
}

/** Operational admission; persisted documents retain their original readable identity. */
export function parseServerBaseUrl(value: string): URL {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    throw new ServerBaseUrlError("malformed")
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new ServerBaseUrlError("unsupported_protocol")
  // Empty delimiters are still URL components. Clearing each parsed component
  // detects their presence without parsing the operator's input a second way.
  const components = new URL(url)
  components.search = ""
  if (components.href !== url.href) throw new ServerBaseUrlError("query")
  components.hash = ""
  if (components.href !== url.href) throw new ServerBaseUrlError("fragment")
  if (url.username || url.password) throw new ServerBaseUrlError("user_info")
  return url
}

/** Interpret a server-relative target beneath the parsed base's own authority. */
export function joinServerBaseUrl(value: string, target: string): URL {
  const base = parseServerBaseUrl(value)
  base.pathname = `${base.pathname.replace(/\/+$/, "")}/`
  return new URL(`./${target.replace(/^\/+/, "")}`, base)
}

const MAXIMUM_UNSIGNED_32_BIT_INTEGER = 0xffff_ffff

function isOptionalPositiveUnsigned32BitInteger(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === "number" && Number.isInteger(value) && value > 0 && value <= MAXIMUM_UNSIGNED_32_BIT_INTEGER)
  )
}

function isOptionalNonBlankString(value: unknown): boolean {
  return value === undefined || isNonBlankString(value)
}

function isProjectComposerIntent(value: unknown): value is ProjectComposerIntent {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const entry = value as Record<string, unknown>
  return (
    Object.keys(entry).every((key) => ["serverUrl", "directory", "productPillar", "conversationTarget"].includes(key)) &&
    isNonBlankString(entry.serverUrl) &&
    isNonBlankString(entry.directory) &&
    (entry.productPillar === "code" || entry.productPillar === "work") &&
    (entry.conversationTarget === "chat" || entry.conversationTarget === "mission")
  )
}

export function isOverlayPersistedSettings(value: unknown): value is OverlayPersistedSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const settings = value as Record<string, unknown>
  if (Object.keys(settings).some((key) => !(OVERLAY_PERSISTED_SETTINGS_KEYS as readonly string[]).includes(key))) {
    return false
  }
  return (
    isNonBlankString(settings.serverUrl) &&
    typeof settings.autoServer === "boolean" &&
    typeof settings.password === "string" &&
    typeof settings.username === "string" &&
    (PROJECT_EDITOR_IDS as readonly unknown[]).includes(settings.projectEditor) &&
    typeof settings.initGit === "boolean" &&
    typeof settings.sidebarCollapsed === "boolean" &&
    isOptionalPositiveUnsigned32BitInteger(settings.sidebarWidth) &&
    isOptionalPositiveUnsigned32BitInteger(settings.rightDockWidth) &&
    (WORK_LEDGER_ORGANIZATIONS as readonly unknown[]).includes(settings.workLedgerOrganization) &&
    (WORK_LEDGER_SORTS as readonly unknown[]).includes(settings.workLedgerSort) &&
    typeof settings.zoom === "number" &&
    Number.isFinite(settings.zoom) &&
    settings.zoom >= 0.8 &&
    settings.zoom <= 1.6 &&
    (OVERLAY_THEME_IDS as readonly unknown[]).includes(settings.theme) &&
    isNonBlankString(settings.locale) &&
    isOptionalNonBlankString(settings.directory) &&
    isOptionalNonBlankString(settings.workspaceTaskID) &&
    isOptionalNonBlankString(settings.workspaceDirectory) &&
    typeof settings.desktopNotifications === "boolean" &&
    isOptionalNonBlankString(settings.lastSelectedModel) &&
    (settings.projectComposerIntents === undefined ||
      (Array.isArray(settings.projectComposerIntents) &&
        settings.projectComposerIntents.every(isProjectComposerIntent)))
  )
}

export interface NativeNotificationCapabilities {
  /** A tag replaces an earlier notification only on hosts implementing that operation. */
  readonly notificationReplacementTag: boolean
}

export function parseNativeCommand(value: unknown, capabilities: NativeNotificationCapabilities): NativeCommand {
  if (!isNativeCommand(value)) throw new TypeError("Invalid native command payload")
  if (value.kind === "notification.send" && value.tag !== undefined && !capabilities.notificationReplacementTag) {
    throw new TypeError("This host does not support notification replacement tags")
  }
  return value
}

export function isNativeCommand(value: unknown): value is NativeCommand {
  if (!value || typeof value !== "object") return false
  const obj = value as Record<string, unknown>
  switch (obj["kind"]) {
    case "expertSquadInstallHandoff.current":
      return true
    case "expertSquadInstallHandoff.acknowledge":
      return isNonBlankString(obj["raw"])
    case "open-url":
      return typeof obj["url"] === "string"
    case "open-path":
      return typeof obj["path"] === "string"
    case "file.save":
      return isNonBlankString(obj["filename"]) && obj["bytes"] instanceof Uint8Array
    case "browserPreview.sync":
      return (
        isBrowserPreviewSurfaceID(obj["surfaceID"]) &&
        isNonBlankString(obj["scopeKey"]) &&
        isHttpBrowserPreviewUrl(obj["mountUrl"]) &&
        isBrowserPreviewNativeBounds(obj["bounds"])
      )
    case "browserPreview.navigate":
      return (
        isBrowserPreviewSurfaceID(obj["surfaceID"]) &&
        isNonBlankString(obj["scopeKey"]) &&
        (BROWSER_PREVIEW_NATIVE_NAVIGATION_ACTIONS as readonly string[]).includes(obj["action"] as string)
      )
    case "browserPreview.navigateUrl":
      return (
        isBrowserPreviewSurfaceID(obj["surfaceID"]) && isNonBlankString(obj["scopeKey"]) && isHttpBrowserPreviewUrl(obj["url"])
      )
    case "browserPreview.close":
      return isBrowserPreviewSurfaceID(obj["surfaceID"]) && isNonBlankString(obj["scopeKey"])
    case "browserPreview.destroy":
      return isBrowserPreviewSurfaceID(obj["surfaceID"])
    case "browserPreview.selection.setEnabled":
      return (
        isBrowserPreviewSurfaceID(obj["surfaceID"]) &&
        isNonBlankString(obj["scopeKey"]) &&
        ((obj["enabled"] === true && isBrowserPreviewNativeSelectionPresentation(obj["presentation"])) ||
          (obj["enabled"] === false &&
            (obj["presentation"] === undefined || isBrowserPreviewNativeSelectionPresentation(obj["presentation"]))))
      )
    case "browserPreview.selection.take":
      return isBrowserPreviewSurfaceID(obj["surfaceID"]) && isNonBlankString(obj["scopeKey"])
    case "browserPreview.currentPage":
      return isBrowserPreviewSurfaceID(obj["surfaceID"]) && isNonBlankString(obj["scopeKey"])
    case "browserPreview.setZoom":
      return (
        isBrowserPreviewSurfaceID(obj["surfaceID"]) &&
        isNonBlankString(obj["scopeKey"]) &&
        typeof obj["factor"] === "number" &&
        Number.isFinite(obj["factor"]) &&
        obj["factor"] >= 0.25 &&
        obj["factor"] <= 5
      )
    case "settings.load":
    case "clipboard.readText":
      return true
    case "clipboard.writeText":
      return typeof obj["text"] === "string" && obj["text"].length > 0
    case "settings.save": {
      if (!isOverlayPersistedSettings(obj["payload"])) return false
      if (
        !Array.isArray(obj["fields"]) ||
        obj["fields"].length === 0 ||
        obj["fields"].some((field) => !(OVERLAY_PERSISTED_SETTINGS_KEYS as readonly unknown[]).includes(field))
      ) return false
      const projectIntent = obj["projectComposerIntent"]
      if (obj["fields"].includes("projectComposerIntents")) {
        if (!isProjectComposerIntent(projectIntent)) return false
        if (!obj["payload"].projectComposerIntents?.some((entry) =>
          entry.serverUrl === projectIntent.serverUrl &&
          entry.directory === projectIntent.directory &&
          entry.productPillar === projectIntent.productPillar &&
          entry.conversationTarget === projectIntent.conversationTarget
        )) return false
      } else if (projectIntent !== undefined) {
        return false
      }
      try {
        parseServerBaseUrl(obj["payload"].serverUrl)
        return true
      } catch {
        return false
      }
    }
    case "menu.refresh":
    case "server.info":
    case "server.restart":
    case "devtools.toggle":
    case "desktopUpdate.check":
    case "window.quit":
    case "notification.permission":
    case "notification.requestPermission":
      return true
    case "desktopUpdate.download":
    case "desktopUpdate.install":
      return isNonBlankString(obj["expectedVersion"])
    case "workspace.pickDir":
      return obj["start"] === undefined || typeof obj["start"] === "string"
    case "workspace.pickFiles":
      return (
        (obj["start"] === undefined || typeof obj["start"] === "string") &&
        (obj["multiple"] === undefined || typeof obj["multiple"] === "boolean")
      )
    case "workspace.openProjectEditor":
      return (
        (PROJECT_EDITOR_IDS as readonly string[]).includes(obj["editor"] as string) &&
        typeof obj["path"] === "string" &&
        isOptionalPositiveUnsigned32BitInteger(obj["line"]) &&
        isOptionalPositiveUnsigned32BitInteger(obj["column"]) &&
        // A column without a line cannot be honoured by any editor launcher.
        (obj["column"] === undefined || obj["line"] !== undefined)
      )
    case "notification.send":
      return (
        typeof obj["title"] === "string" &&
        (obj["body"] === undefined || typeof obj["body"] === "string") &&
        (obj["tag"] === undefined || typeof obj["tag"] === "string")
      )
    default:
      return false
  }
}

function isBrowserPreviewNativeBounds(value: unknown): value is BrowserPreviewNativeBounds {
  if (!value || typeof value !== "object") return false
  const obj = value as Record<string, unknown>
  return (
    finiteNumber(obj["x"]) &&
    finiteNumber(obj["y"]) &&
    finiteNumber(obj["width"]) &&
    finiteNumber(obj["height"]) &&
    (obj["width"] as number) > 0 &&
    (obj["height"] as number) > 0
  )
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
}

// ── Body encoding helpers (Buffer-free; works in both webview + node) ──

export { encodeBasicAuthHeader, uint8ToBase64 } from "@opencorvus-ai/util/base64"

/**
 * Decode a base64 string. Wraps the engine's `atob` so a
 * malformed payload surfaces a typed `Error` instead of a
 * platform-specific `InvalidCharacterError` that the consumer's
 * try/catch may not recognise (audit-2026-04-29 transport F4).
 */
export function base64ToUint8(b64: string): Uint8Array {
  let bin: string
  try {
    bin = atob(b64)
  } catch (err) {
    throw new Error(`base64ToUint8: invalid base64 payload (${err instanceof Error ? err.message : String(err)})`)
  }
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export interface DesktopUpdateInfo {
  currentVersion: string
  available: boolean
  version?: string
  notes?: string
  publicationDate?: string
  downloadedBytes?: number
}

export interface DesktopUpdateProgress {
  version: string
  downloadedBytes: number
  totalBytes?: number
  finished: boolean
}

function requiredBytes(value: unknown, label: string): number {
  const bytes = optionalUpdateBytes(value, label)
  if (bytes === undefined) throw new DesktopUpdatePayloadError(label)
  return bytes
}

export function parseDesktopUpdateProgress(value: unknown): DesktopUpdateProgress {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new DesktopUpdatePayloadError("progress")
  }
  const input = value as Record<string, unknown>
  if (typeof input.finished !== "boolean") throw new DesktopUpdatePayloadError("finished")
  return {
    version: requiredUpdateText(input.version, "version"),
    downloadedBytes: requiredBytes(input.downloadedBytes, "downloadedBytes"),
    totalBytes: optionalUpdateBytes(input.totalBytes, "totalBytes"),
    finished: input.finished,
  }
}

export class DesktopUpdatePayloadError extends Error {}

function requiredUpdateText(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new DesktopUpdatePayloadError(label)
  return value.trim()
}

function optionalString(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null) return undefined
  return requiredUpdateText(value, label)
}

function optionalText(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== "string") throw new DesktopUpdatePayloadError(label)
  return value.trim() || undefined
}

function optionalUpdateBytes(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new DesktopUpdatePayloadError(label)
  }
  return value
}

function parseDesktopUpdateInfo(value: unknown): DesktopUpdateInfo {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new DesktopUpdatePayloadError("response")
  }
  const input = value as Record<string, unknown>
  const available = input.available
  if (typeof available !== "boolean") throw new DesktopUpdatePayloadError("available")
  const parsed: DesktopUpdateInfo = {
    currentVersion: requiredUpdateText(input.currentVersion, "currentVersion"),
    available,
    version: optionalString(input.version, "version"),
    notes: optionalText(input.notes, "notes"),
    publicationDate: optionalString(input.publicationDate, "publicationDate"),
    downloadedBytes: optionalUpdateBytes(input.downloadedBytes, "downloadedBytes"),
  }
  if (available && !parsed.version) throw new DesktopUpdatePayloadError("version")
  return parsed
}

const NATIVE_SELECTION_TEXT_KEYS = [
  "tagName",
  "selector",
  "jsPath",
  "domPath",
  "textPreview",
  "role",
  "accessibleName",
  "pageUrl",
  "pageTitle",
  "sourceHint",
  "computedColor",
  "computedFont",
] as const

const NATIVE_SELECTION_NUMBER_KEYS = ["anchorX", "anchorY", "capturedAt"] as const
const NATIVE_SELECTION_KEYS = [
  "x",
  "y",
  "width",
  "height",
  "label",
  ...NATIVE_SELECTION_TEXT_KEYS,
  ...NATIVE_SELECTION_NUMBER_KEYS,
] as const

function truncateCodePoints(value: string, maximum: number): string {
  return Array.from(value).slice(0, maximum).join("")
}

function parseNativeSelection(value: unknown): BrowserPreviewNativeSelection | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const selection = value as Record<string, unknown>
  if (Object.keys(selection).some((key) => !(NATIVE_SELECTION_KEYS as readonly string[]).includes(key))) return null
  if (
    typeof selection.x !== "number" ||
    !Number.isFinite(selection.x) ||
    typeof selection.y !== "number" ||
    !Number.isFinite(selection.y) ||
    typeof selection.width !== "number" ||
    !Number.isFinite(selection.width) ||
    selection.width <= 0 ||
    typeof selection.height !== "number" ||
    !Number.isFinite(selection.height) ||
    selection.height <= 0 ||
    typeof selection.label !== "string" ||
    !selection.label.trim()
  ) {
    return null
  }
  const result: BrowserPreviewNativeSelection = {
    x: selection.x,
    y: selection.y,
    width: selection.width,
    height: selection.height,
    label: truncateCodePoints(selection.label.trim(), 200),
  }
  for (const key of NATIVE_SELECTION_TEXT_KEYS) {
    const candidate = selection[key]
    if (candidate === undefined) continue
    if (typeof candidate !== "string") return null
    const normalized = candidate.trim()
    if (normalized) result[key] = truncateCodePoints(normalized, 500)
  }
  for (const key of NATIVE_SELECTION_NUMBER_KEYS) {
    const candidate = selection[key]
    if (candidate === undefined) continue
    if (typeof candidate !== "number" || !Number.isFinite(candidate)) return null
    result[key] = candidate
  }
  return result
}

function decodePreviewSelection(result: unknown): BrowserPreviewNativeSelectionResult {
  if (result === null) return { kind: "waiting" }
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw new TypeError("browser preview selection result kind is invalid")
  }
  const r = result as Record<string, unknown>
  if (r.kind === "canceled" && Object.keys(r).length === 1) return { kind: "canceled" }
  if (r.kind === "comment") {
    const keys = Object.keys(r)
    if (keys.length !== 3 || !keys.includes("kind") || !keys.includes("selection") || !keys.includes("comment")) {
      throw new TypeError("browser preview selection comment result is invalid")
    }
    const selection = parseNativeSelection(r.selection)
    if (selection && typeof r.comment === "string" && r.comment.trim().length > 0) {
      return { kind: "comment", selection, comment: truncateCodePoints(r.comment.trim(), 2000) }
    }
    throw new TypeError("browser preview selection comment result is invalid")
  }
  throw new TypeError("browser preview selection result kind is invalid")
}

function decodePreviewPage(result: unknown): BrowserPreviewNativePage | null {
  if (result === null) return null
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw new TypeError("browser preview current page result is invalid")
  }
  const page = result as Record<string, unknown>
  const keys = Object.keys(page)
  if (
    keys.length !== 4 ||
    !keys.includes("url") ||
    !keys.includes("title") ||
    !keys.includes("annotationRequested") ||
    !keys.includes("interactionReady") ||
    typeof page.url !== "string" ||
    !page.url.trim() ||
    typeof page.title !== "string" ||
    typeof page.annotationRequested !== "boolean" ||
    typeof page.interactionReady !== "boolean"
  ) {
    throw new TypeError("browser preview current page result is invalid")
  }
  return {
    url: page.url.trim(),
    title: page.title.trim(),
    annotationRequested: page.annotationRequested,
    interactionReady: page.interactionReady,
  }
}

const OverlayServerInfoSchema = z.object({
  url: z.string().url(),
  port: z.number().int().min(1).max(65535),
  pid: z.number().int().positive().max(0xffff_ffff).optional(),
  sidecarLogPath: z.string().min(1).optional(),
}).strict()

const ManagedStartupFailureSchema = z.object({
  executionId: z.string().min(1),
  stage: z.enum(["settings", "prepare", "stop", "spawn", "health"]),
  detail: z.string().min(1),
  logPath: z.string().min(1).optional(),
  recovery: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("notRequired") }).strict(),
    z.object({ kind: z.literal("stopped") }).strict(),
    z.object({ kind: z.literal("failed"), detail: z.string().min(1) }).strict(),
  ]),
}).strict()

const ManagedServerOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("external") }).strict(),
  z.object({ kind: z.literal("ready"), value: OverlayServerInfoSchema }).strict(),
  z.object({ kind: z.literal("failed"), value: ManagedStartupFailureSchema }).strict(),
])

export type OverlayServerInfo = z.infer<typeof OverlayServerInfoSchema>
export type ManagedServerOutcome = z.infer<typeof ManagedServerOutcomeSchema>

function decodeSettings(value: unknown): OverlayPersistedSettings {
  if (!isOverlayPersistedSettings(value)) throw new TypeError("persisted overlay settings payload is invalid")
  return value
}

const booleanResult = z.boolean().parse
const optionalTextResult = z.string().nullable().parse
const permissionResult = z.enum(["granted", "denied", "default", "unsupported"]).parse

// One exhaustive registry owns wire validation and the result type of every host command.
const nativeResultDecoders = {
  "expertSquadInstallHandoff.current": optionalTextResult,
  "expertSquadInstallHandoff.acknowledge": booleanResult,
  "open-url": booleanResult,
  "open-path": booleanResult,
  "file.save": booleanResult,
  "browserPreview.sync": booleanResult,
  "browserPreview.navigate": booleanResult,
  "browserPreview.navigateUrl": booleanResult,
  "browserPreview.close": booleanResult,
  "browserPreview.destroy": booleanResult,
  "browserPreview.selection.setEnabled": booleanResult,
  "browserPreview.selection.take": decodePreviewSelection,
  "browserPreview.currentPage": decodePreviewPage,
  "browserPreview.setZoom": booleanResult,
  "clipboard.readText": z.string().parse,
  "clipboard.writeText": z.nullish(z.never()).transform(() => undefined).parse,
  "settings.load": (value: unknown) => value === null ? null : decodeSettings(value),
  "settings.save": decodeSettings,
  "menu.refresh": booleanResult,
  "server.info": ManagedServerOutcomeSchema.parse,
  "server.restart": ManagedServerOutcomeSchema.parse,
  "devtools.toggle": booleanResult,
  "desktopUpdate.check": parseDesktopUpdateInfo,
  "desktopUpdate.download": parseDesktopUpdateInfo,
  "desktopUpdate.install": booleanResult,
  "window.quit": booleanResult,
  "workspace.pickDir": optionalTextResult,
  "workspace.pickFiles": z.array(z.string()).parse,
  "workspace.openProjectEditor": booleanResult,
  "notification.permission": permissionResult,
  "notification.requestPermission": permissionResult,
  "notification.send": booleanResult,
} satisfies Record<NativeCommandKind, (value: unknown) => unknown>

export type NativeResultMap = {
  [K in NativeCommandKind]: ReturnType<(typeof nativeResultDecoders)[K]>
}
export type NativeResult<C extends NativeCommand> = NativeResultMap[C["kind"]]

export function decodeNativeResult<K extends NativeCommandKind>(kind: K, value: unknown): NativeResultMap[K] {
  const decoders: { [P in NativeCommandKind]: (input: unknown) => NativeResultMap[P] } = nativeResultDecoders
  return decoders[kind](value)
}
