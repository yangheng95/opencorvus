import { BusEvent } from "@/bus/bus-event"
import z from "zod"
import { conversationAttachmentWriteChange, toolTextEvidence, type ConversationToolFileChange } from "@opencorvus-ai/transport-protocol"
import { RangeSchema } from "./range"
import { CompactionCoverage } from "./compaction-coverage"
import { ToolFailureCause } from "./tool-failure-cause"
import { VISIBLE_PART_TYPE } from "./part-types"
import { ToolContextPruning } from "./tool-context-pruning"
import * as AssistantContract from "./assistant-contract"

export const OutputLengthError = AssistantContract.OutputLengthError
export const AbortedError = AssistantContract.AbortedError
export const ProcessExecutionInterruptedError = AssistantContract.ProcessExecutionInterruptedError
export const StructuredOutputPayloadError = AssistantContract.StructuredOutputPayloadError
export const AuthError = AssistantContract.AuthError
export const APIError = AssistantContract.APIError
export const CatalogOccurrenceStaleError = AssistantContract.CatalogOccurrenceStaleError
export type APIError = AssistantContract.APIError
export const ContextOverflowError = AssistantContract.ContextOverflowError
export const CompactionTaskAuthorityError = AssistantContract.CompactionTaskAuthorityError
export const CompactionContinuationMissingError = AssistantContract.CompactionContinuationMissingError
export const CompactionSummaryInvalidError = AssistantContract.CompactionSummaryInvalidError
export const PromptBudgetOverflowError = AssistantContract.PromptBudgetOverflowError
export const ToolSchemaBudgetError = AssistantContract.ToolSchemaBudgetError

export const OutputFormatText = z
  .object({
    type: z.literal("text"),
  })
  .meta({
    ref: "OutputFormatText",
  })

export const OutputFormatJsonSchema = z
  .object({
    type: z.literal("json_schema"),
    schema: z.record(z.string(), z.any()).meta({ ref: "JSONSchema" }),
    retryCount: z.number().int().min(0).default(2),
  })
  .meta({
    ref: "OutputFormatJsonSchema",
  })

export const Format = z.discriminatedUnion("type", [OutputFormatText, OutputFormatJsonSchema]).meta({
  ref: "OutputFormat",
})
export type OutputFormat = z.infer<typeof Format>

const PartBase = z.object({
  id: z.string(),
  sessionID: z.string(),
  messageID: z.string(),
  orderKey: z.string().optional(),
})

export const SnapshotPart = PartBase.extend({
  type: z.literal(VISIBLE_PART_TYPE.snapshot),
  snapshot: z.string(),
}).meta({
  ref: "SnapshotPart",
})
export type SnapshotPart = z.infer<typeof SnapshotPart>

export const PatchPart = PartBase.extend({
  type: z.literal(VISIBLE_PART_TYPE.patch),
  hash: z.string(),
  files: z.string().array(),
}).meta({
  ref: "PatchPart",
})
export type PatchPart = z.infer<typeof PatchPart>

export const TextPart = PartBase.extend({
  type: z.literal(VISIBLE_PART_TYPE.text),
  text: z.string(),
  kind: z.enum(["user_content", "control", "context"]).optional(),
  source: z.enum(["user", "system", "task_tool", "mcp_app"]).optional(),
  time: z
    .object({
      start: z.number(),
      end: z.number().optional(),
    })
    .optional(),
  metadata: z.record(z.string(), z.any()).optional(),
})
  .strict()
  .meta({
    ref: "TextPart",
  })
export type TextPart = z.infer<typeof TextPart>

export const ReasoningPart = PartBase.extend({
  type: z.literal(VISIBLE_PART_TYPE.reasoning),
  text: z.string(),
  metadata: z.record(z.string(), z.any()).optional(),
  time: z.object({
    start: z.number(),
    end: z.number().optional(),
  }),
}).meta({
  ref: "ReasoningPart",
})
export type ReasoningPart = z.infer<typeof ReasoningPart>

export const PartErrorIssue = z
  .object({
    path: z.string(),
    message: z.string(),
  })
  .meta({
    ref: "PartErrorIssue",
  })
export type PartErrorIssue = z.infer<typeof PartErrorIssue>

export const PartErrorPart = PartBase.extend({
  type: z.literal(VISIBLE_PART_TYPE.partError),
  title: z.string(),
  message: z.string(),
  issues: z.array(PartErrorIssue),
  originalType: z.string().optional(),
  originalTool: z.string().optional(),
}).meta({
  ref: "PartErrorPart",
})
export type PartErrorPart = z.infer<typeof PartErrorPart>

const SourceProviderFields = {
  provider: z.string().trim().min(1).optional(),
  providerMetadata: z.record(z.string(), z.any()).optional(),
}

const HttpSourceUrl = z.url({ protocol: /^https?$/ })

export const SourceUrlPayload = z
  .object({
    type: z.literal(VISIBLE_PART_TYPE.sourceUrl),
    sourceId: z.string().trim().min(1),
    url: HttpSourceUrl,
    title: z.string().trim().min(1).optional(),
    snippet: z.string().trim().min(1).optional(),
    author: z.string().trim().min(1).optional(),
    publishedAt: z.string().trim().min(1).optional(),
    ...SourceProviderFields,
  })
  .strict()
  .meta({ ref: "SourceUrlPayload" })
export type SourceUrlPayload = z.infer<typeof SourceUrlPayload>

export const SourceDocumentPayload = z
  .object({
    type: z.literal(VISIBLE_PART_TYPE.sourceDocument),
    sourceId: z.string().trim().min(1),
    mediaType: z.string().trim().min(1),
    title: z.string().trim().min(1),
    filename: z.string().trim().min(1).optional(),
    ...SourceProviderFields,
  })
  .strict()
  .meta({ ref: "SourceDocumentPayload" })
export type SourceDocumentPayload = z.infer<typeof SourceDocumentPayload>

export const SourceFileRange = z
  .object({
    startLine: z.number().int().positive(),
    endLine: z.number().int().positive(),
    startColumn: z.number().int().positive().describe("1-based UTF-16 column within a single-line source").optional(),
  })
  .refine((value) => value.endLine >= value.startLine, {
    message: "source file range endLine must be greater than or equal to startLine",
    path: ["endLine"],
  })
  .refine((value) => value.startColumn === undefined || value.startLine === value.endLine, {
    message: "source file range startColumn requires a single-line range",
    path: ["startColumn"],
  })
  .meta({ ref: "SourceFileRange" })

export const SourceFilePayload = z
  .object({
    type: z.literal(VISIBLE_PART_TYPE.sourceFile),
    sourceId: z.string().trim().min(1),
    path: z.string().min(1),
    title: z.string().min(1),
    snippet: z.string().optional(),
    origin: z.literal("attachment").optional(),
    range: SourceFileRange.optional(),
    symbol: z.string().trim().min(1).optional(),
    ...SourceProviderFields,
  })
  .strict()
  .meta({ ref: "SourceFilePayload" })
export type SourceFilePayload = z.infer<typeof SourceFilePayload>

export const SourcePayload = z
  .discriminatedUnion("type", [SourceUrlPayload, SourceDocumentPayload, SourceFilePayload])
  .meta({ ref: "SourcePayload" })
export type SourcePayload = z.infer<typeof SourcePayload>

const ToolResultPartBinding = { toolPartID: PartBase.shape.id.optional() }

export const SourceUrlPart = PartBase.extend({ ...SourceUrlPayload.shape, ...ToolResultPartBinding }).meta({ ref: "SourceUrlPart" })
export type SourceUrlPart = z.infer<typeof SourceUrlPart>

export const SourceDocumentPart = PartBase.extend({ ...SourceDocumentPayload.shape, ...ToolResultPartBinding }).meta({ ref: "SourceDocumentPart" })
export type SourceDocumentPart = z.infer<typeof SourceDocumentPart>

export const SourceFilePart = PartBase.extend({ ...SourceFilePayload.shape, ...ToolResultPartBinding }).meta({ ref: "SourceFilePart" })
export type SourceFilePart = z.infer<typeof SourceFilePart>

export const SourcePart = z
  .discriminatedUnion("type", [SourceUrlPart, SourceDocumentPart, SourceFilePart])
  .meta({ ref: "SourcePart" })
export type SourcePart = z.infer<typeof SourcePart>

const FilePartSourceBase = z.object({
  text: z
    .object({
      value: z.string(),
      start: z.number().int(),
      end: z.number().int(),
    })
    .meta({
      ref: "FilePartSourceText",
    }),
})

export const FileSource = FilePartSourceBase.extend({
  type: z.literal("file"),
  path: z.string(),
}).meta({
  ref: "FileSource",
})

export const SymbolSource = FilePartSourceBase.extend({
  type: z.literal("symbol"),
  path: z.string(),
  range: RangeSchema,
  name: z.string(),
  kind: z.number().int(),
}).meta({
  ref: "SymbolSource",
})

export const ResourceSource = FilePartSourceBase.extend({
  type: z.literal("resource"),
  clientName: z.string(),
  uri: z.string(),
}).meta({
  ref: "ResourceSource",
})

export const FilePartSource = z.discriminatedUnion("type", [FileSource, SymbolSource, ResourceSource]).meta({
  ref: "FilePartSource",
})

export const FilePart = PartBase.extend({
  type: z.literal(VISIBLE_PART_TYPE.file),
  mime: z.string(),
  filename: z.string().optional(),
  url: z.string(),
  /** Manual uploads and links emitted in tool output can carry a locator instead of provider-bound bytes. */
  presentation: z.literal("attachment-index").optional(),
  source: FilePartSource.optional(),
}).meta({
  ref: "FilePart",
})
export type FilePart = z.infer<typeof FilePart>

export const InteractiveArtifactPart = PartBase.extend({
  type: z.literal(VISIBLE_PART_TYPE.interactiveArtifact),
  artifactID: z.string().trim().min(1),
  ...ToolResultPartBinding,
})
  .strict()
  .meta({
    ref: "InteractiveArtifactPart",
  })
export type InteractiveArtifactPart = z.infer<typeof InteractiveArtifactPart>

export const CompactionPart = PartBase.extend({
  type: z.literal(VISIBLE_PART_TYPE.compaction),
  auto: z.boolean(),
  overflow: z.boolean().optional(),
  tail_start_id: z.string().optional(),
  anchor_id: z.string().optional(),
  covered_parts: CompactionCoverage.Schema.optional(),
  focus: z.string().optional(),
}).meta({
  ref: "CompactionPart",
})
export type CompactionPart = z.infer<typeof CompactionPart>

export const RetryPart = PartBase.extend({
  type: z.literal(VISIBLE_PART_TYPE.retry),
  attempt: z.number(),
  error: APIError.Schema,
  time: z.object({
    created: z.number(),
  }),
}).meta({
  ref: "RetryPart",
})
export type RetryPart = z.infer<typeof RetryPart>

export const StepStartPart = PartBase.extend({
  type: z.literal(VISIBLE_PART_TYPE.stepStart),
  snapshot: z.string().optional(),
}).meta({
  ref: "StepStartPart",
})
export type StepStartPart = z.infer<typeof StepStartPart>
export const TokenUsage = AssistantContract.TokenUsage
export type TokenUsage = AssistantContract.TokenUsage
export const BillingCoverage = AssistantContract.BillingCoverage
export type BillingCoverage = AssistantContract.BillingCoverage

export const StepTiming = z
  .object({
    durationMs: z.number().positive(),
    firstTokenMs: z.number().nonnegative().optional(),
    outputDurationMs: z.number().nonnegative().optional(),
    hiddenReasoning: z.boolean().optional(),
  })
  .strict()
  .meta({
    ref: "StepTiming",
  })
export type StepTiming = z.infer<typeof StepTiming>

export const StepFinishPart = PartBase.extend({
  type: z.literal(VISIBLE_PART_TYPE.stepFinish),
  reason: z.string(),
  snapshot: z.string().optional(),
  cost: z.number(),
  tokens: TokenUsage,
  billing: BillingCoverage.optional(),
  timing: StepTiming.optional(),
}).meta({
  ref: "StepFinishPart",
})
export type StepFinishPart = z.infer<typeof StepFinishPart>

/** JSON (JavaScript Object Notation) is the persisted Tool input value
 * domain. Sharing this schema with every Tool state makes compaction a total
 * projection over exactly the values that can be stored. */
const PersistedJSONValue = z.json()
// An empty OpenAPI schema is the complete JSON wire-value domain. Keep the
// recursive runtime validation in Zod without exporting its local $defs.
export const ToolInput: z.ZodType<unknown> = z.unknown().superRefine((value, context) => {
  if (PersistedJSONValue.safeParse(value).success) return
  context.addIssue({ code: "custom", message: "Expected a JSON value" })
})
export type ToolInput = z.infer<typeof ToolInput>

export const ToolStatePending = z
  .object({
    status: z.literal("pending"),
    input: ToolInput,
    raw: z.string(),
    time: z.object({
      start: z.number(),
    }),
  })
  .meta({
    ref: "ToolStatePending",
  })

export type ToolStatePending = z.infer<typeof ToolStatePending>

export const ToolStateRunning = z
  .object({
    status: z.literal("running"),
    input: ToolInput,
    title: z.string().optional(),
    metadata: z.record(z.string(), z.any()).optional(),
    time: z.object({
      start: z.number(),
    }),
  })
  .meta({
    ref: "ToolStateRunning",
  })
export type ToolStateRunning = z.infer<typeof ToolStateRunning>

/** Terminal tools require positive elapsed time, even on equal or regressing wall-clock reads. */
export function completedToolTime(start: number, observedAt = Date.now()) {
  return { start, end: Math.max(observedAt, start + 1) }
}

export const ToolStateCompleted = z
  .object({
    status: z.literal("completed"),
    input: ToolInput,
    output: z.string(),
    title: z.string(),
    metadata: z.record(z.string(), z.any()),
    time: z.object({
      start: z.number(),
      end: z.number(),
    }),
    attachments: FilePart.array().optional(),
  })
  .refine((state) => state.time.end > state.time.start, {
    message: "tool terminal end time must be later than start time",
    path: ["time", "end"],
  })
  .meta({
    ref: "ToolStateCompleted",
  })
export type ToolStateCompleted = z.infer<typeof ToolStateCompleted>

export const ToolStateError = z
  .object({
    status: z.literal("error"),
    input: ToolInput,
    failure: ToolFailureCause,
    metadata: z.record(z.string(), z.any()).optional(),
    time: z.object({
      start: z.number(),
      end: z.number(),
    }),
  })
  .refine((state) => state.time.end > state.time.start, {
    message: "tool terminal end time must be later than start time",
    path: ["time", "end"],
  })
  .meta({
    ref: "ToolStateError",
  })
export type ToolStateError = z.infer<typeof ToolStateError>

export const ToolState = z
  .discriminatedUnion("status", [ToolStatePending, ToolStateRunning, ToolStateCompleted, ToolStateError])
  .meta({
    ref: "ToolState",
  })

export const ToolPart = PartBase.extend({
  type: z.literal(VISIBLE_PART_TYPE.tool),
  callID: z.string(),
  tool: z.string(),
  state: ToolState,
  metadata: z.record(z.string(), z.any()).optional(),
  contextPruning: ToolContextPruning.Receipt.optional().describe("Orchestrator context projection receipt; original Tool outcome remains intact."),
}).meta({
  ref: "ToolPart",
})
export type ToolPart = z.infer<typeof ToolPart>

/** Committed comparisons can survive a later tool failure. */
export function observedFileChanges(part: {
  tool: string
  state: { status: ToolPart["state"]["status"]; metadata?: Record<string, unknown> }
}): ConversationToolFileChange[] | undefined {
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

export const User = AssistantContract.Base.extend({
  role: z.literal("user"),
  time: z.object({
    created: z.number(),
  }),
  /** Persisted while another Turn was in flight. Excluded from prompt
   *  assembly until the loop delivers it at the next Turn boundary; every
   *  other reader (UI, API, exports) sees the Message immediately. */
  pendingDelivery: z.boolean().optional(),
  /** Durable inbox lane that admitted this user Message (`next_step` marks mid-turn steering). */
  deliveryLane: z.enum(["next_turn", "next_step"]).optional(),
  format: Format.optional(),
  summary: z
    .object({
      title: z.string().optional(),
      body: z.string().optional(),
    })
    .optional(),
  agent: z.string(),
  model: z.object({
    providerID: z.string(),
    modelID: z.string(),
  }),
  tools: z.record(z.string(), z.boolean()).optional(),
  includeMcpTools: z.boolean().optional(),
  variant: z.string().optional(),
  extra: z.record(z.string(), z.any()).optional(),
}).meta({
  ref: "UserMessage",
})
export type User = z.infer<typeof User>

export const Part = z
  .discriminatedUnion("type", [
    TextPart,
    PartErrorPart,
    ReasoningPart,
    SourceUrlPart,
    SourceDocumentPart,
    SourceFilePart,
    FilePart,
    InteractiveArtifactPart,
    ToolPart,
    StepStartPart,
    StepFinishPart,
    SnapshotPart,
    PatchPart,
    RetryPart,
    CompactionPart,
  ])
  .meta({
    ref: "Part",
  })
export type Part = z.infer<typeof Part>

export function compactionContinuationTextParts(parts: readonly Part[]): TextPart[] {
  const finalStepStart = parts.findLastIndex((part) => part.type === "step-start")
  return parts.slice(finalStepStart + 1).filter((part): part is TextPart => part.type === "text")
}

export const VisiblePart = z
  .discriminatedUnion("type", [
    TextPart.extend({ orderKey: z.string().min(1) }),
    PartErrorPart.extend({ orderKey: z.string().min(1) }),
    ReasoningPart.extend({ orderKey: z.string().min(1) }),
    SourceUrlPart.extend({ orderKey: z.string().min(1) }),
    SourceDocumentPart.extend({ orderKey: z.string().min(1) }),
    SourceFilePart.extend({ orderKey: z.string().min(1) }),
    FilePart.extend({ orderKey: z.string().min(1) }),
    InteractiveArtifactPart.extend({ orderKey: z.string().min(1) }),
    ToolPart.extend({ orderKey: z.string().min(1) }),
    StepStartPart.extend({ orderKey: z.string().min(1) }),
    StepFinishPart.extend({ orderKey: z.string().min(1) }),
    SnapshotPart.extend({ orderKey: z.string().min(1) }),
    PatchPart.extend({ orderKey: z.string().min(1) }),
    RetryPart.extend({ orderKey: z.string().min(1) }),
    CompactionPart.extend({ orderKey: z.string().min(1) }),
  ])
  .meta({
    ref: "VisibleMessagePart",
  })
export type VisiblePart = z.infer<typeof VisiblePart>
export const Assistant = AssistantContract.Assistant
export type Assistant = AssistantContract.Assistant

/**
 * One durable reply-acceptance authority. Historical assistant Messages
 * predate delivery batching and therefore accept exactly their parent.
 */
export function acceptedInputMessageIDs(message: Pick<Assistant, "acceptedInputMessageIDs" | "parentID">): readonly string[] {
  return message.acceptedInputMessageIDs ?? [message.parentID]
}

export function acceptsInputMessage(message: Assistant, messageID: string): boolean {
  return acceptedInputMessageIDs(message).includes(messageID)
}

export const Info = z.discriminatedUnion("role", [User, Assistant]).meta({
  ref: "Message",
})
export type Info = z.infer<typeof Info>

export const VisibleInfo = z
  .discriminatedUnion("role", [
    User.extend({ orderKey: z.string().min(1) }),
    Assistant.safeExtend({ orderKey: z.string().min(1) }),
  ])
  .meta({
    ref: "VisibleMessage",
  })
export type VisibleInfo = z.infer<typeof VisibleInfo>

export const DeltaPartType = z.enum(["text", "reasoning"])
export type DeltaPartType = z.infer<typeof DeltaPartType>

export const Event = {
  Created: BusEvent.define(
    "message.created",
    z.object({
      info: VisibleInfo,
    }),
    { tier: 3 },
    ({ info }) => ({ rebuildable: info.role === "assistant" }),
  ),
  Updated: BusEvent.define(
    "message.updated",
    z.object({
      info: VisibleInfo,
    }),
    { tier: 3 },
    ({ info }) => ({
      rebuildable: true,
      peer: info.role === "assistant"
        ? { sessionID: info.sessionID, lane: "assistant", messageID: info.id }
        : { sessionID: info.sessionID, lane: "refresh" },
    }),
  ),
  Removed: BusEvent.define(
    "message.removed",
    z.object({
      sessionID: z.string(),
      messageID: z.string(),
      info: VisibleInfo,
    }),
    { tier: 3 },
    ({ sessionID }) => ({ rebuildable: false, peer: { sessionID, lane: "refresh" } }),
  ),
  Moved: BusEvent.define(
    "message.moved",
    z.object({
      sourceSessionID: z.string().min(1),
      info: VisibleInfo,
      parts: z.array(VisiblePart),
    }),
    { tier: 3 },
  ),
  PartUpdated: BusEvent.define(
    "message.part.updated",
    z.object({
      orderKey: z.string().min(1),
      part: VisiblePart,
    }),
    { tier: 3 },
    ({ part }) => ({
      rebuildable: true,
      peer: part.type === "tool"
        ? { sessionID: part.sessionID, lane: "tool", messageID: part.messageID }
        : { sessionID: part.sessionID, lane: "refresh" },
    }),
  ),
  PartDelta: BusEvent.define(
    "message.part.delta",
    z.object({
      sessionID: z.string(),
      messageID: z.string(),
      partID: z.string(),
      partType: DeltaPartType,
      field: z.literal("text"),
      delta: z.string(),
      value: z.string(),
    }),
    { tier: 3 },
  ),
  AttemptCleanup: BusEvent.define(
    "message.attempt.cleanup",
    z.object({
      sessionID: z.string(), messageID: z.string(), attempt: z.number().int().positive(),
      disposition: z.enum(["retained", "revoked"]), partIDs: z.array(z.string()),
    }),
  ),
  PartRemoved: BusEvent.define(
    "message.part.removed",
    z.object({
      sessionID: z.string(),
      messageID: z.string(),
      partID: z.string(),
      partType: z.string().min(1),
    }),
    { tier: 3 },
    ({ sessionID }) => ({ rebuildable: false, peer: { sessionID, lane: "refresh" } }),
  ),
}

/** A bundle describes one state. Streaming edits reuse identities across separate writes. */
export function checkPartIdentities(parts: readonly { id?: string }[], ctx: z.RefinementCtx) {
  if (parts.length < 2) return
  const submitted = new Set<string>()
  for (const [index, { id }] of parts.entries()) {
    if (id === undefined) continue
    if (submitted.has(id)) {
      ctx.addIssue({ code: "custom", path: [index, "id"], message: "Duplicate part ID in submitted input" })
    }
    submitted.add(id)
  }
}

export const WithParts = z.object({
  info: Info,
  parts: z.array(Part).superRefine(checkPartIdentities),
})
export type WithParts = z.infer<typeof WithParts>

export const VisibleWithParts = z
  .object({
    info: VisibleInfo,
    parts: z.array(VisiblePart),
  })
  .meta({
    ref: "VisibleMessageWithParts",
  })
export type VisibleWithParts = z.infer<typeof VisibleWithParts>
