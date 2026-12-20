import { projectCompactionAnchor } from "./compaction-context"
import { baseMediaType, mediaInputModality } from "@opencorvus-ai/util/mime"
import { BusEvent } from "@/bus/bus-event"
import { createImageProjection, REPLAY_ATTACHMENT_WINDOW } from "./model-image-projection"
import z from "zod"
import {
  attachmentNameFromUrl,
  conversationAttachmentWriteChange,
  toolTextEvidence,
  type ConversationToolFileChange,
  LOCAL_DIRECTORY_REFERENCE_MIME,
  mcpToolResultMetadata,
} from "@opencorvus-ai/transport-protocol"
import { NamedError } from "@opencorvus-ai/util/error"
import { APICallError, convertToModelMessages, LoadAPIKeyError, type ModelMessage, type UIMessage } from "ai"
import { RangeSchema } from "./range"
import { activityFailureCause, activityTimeout } from "@/llm/activity"
import { ProviderError } from "@/provider/error"
import {
  ProviderAuthOAuthExchangeActiveError,
  ProviderAuthOAuthExchangeUncertainError,
  ProviderAuthRequiredError,
  ProviderCredentialExchangeFailedError,
  ProviderCredentialExchangeReplacedError,
} from "@/provider/auth-required-error"
import { safeStringify } from "@/util/log-safety"
import { transportErrorFacts } from "@/util/stream-activity"
import type { Provider } from "@/provider/provider"
import { CompactionHandoff } from "./compaction-handoff"
import { CompactionCoverage } from "./compaction-coverage"
import { CompactionRetainedUsers } from "./compaction-retained-users"
import { indexedUserParts, isTextAttachment, projectCheckpointLocators, typedFileNote } from "./attachment-index"
import { projectAttachmentReceipt } from "./read-receipt"
import { AssistantDiagnostics } from "./assistant-diagnostics"
import { ToolFailureCause, toolFailureModelText } from "./tool-failure-cause"
import { normalizeToolInput } from "./tool-input-norm"
import { ModelImagePreparationError, prepareModelImageInput } from "./model-image-input"
import { VISIBLE_PART_TYPE } from "./part-types"
import { ExecutionCancellationError } from "./prompt/cancellation"
import { ToolContextPruning } from "./tool-context-pruning"
import type { ToolResultPart } from "@ai-sdk/provider-utils"
import { HostProcessingFaultError } from "@/llm/host-fault"
import { toolText, projectToolResult } from "./tool-result-projection"
import * as AssistantContract from "./assistant-contract"
export {
  HabitGuardCategorySchema,
  HabitGuardSourceSchema,
  HabitGuardReviewSchema,
  type HabitGuardReview,
} from "./assistant-contract"

function replayToolInput(raw: unknown): Record<string, unknown> {
  const normalized = normalizeToolInput(raw)
  if (normalized.ok) return normalized.value
  // The persisted part keeps the raw invalid value for diagnostics. The model
  // replay path must still emit object-shaped tool arguments; the paired
  // tool-error result carries the exact validation failure back to the model.
  return {}
}

export namespace Message {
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

  export interface ToModelMessagesOptions {
    signal?: AbortSignal
    stripMedia?: boolean
    omitAssistantReasoning?: boolean
  }

  /**
   * Converts both live tool execution results and persisted tool-result replay
   * through the same provider-aware multimodal path.
   */
  export async function toolResultToModelOutput(args: unknown, model: Provider.Model, tool?: string) {
    return projectToolResult(args, model, tool)
  }

  export async function toModelMessages(
    input: WithParts[],
    model: Provider.Model,
    options: ToModelMessagesOptions = {},
  ): Promise<ModelMessage[]> {
    return (await toModelProjection(input, model, options)).messages
  }

  export async function toModelProjection(
    input: WithParts[],
    model: Provider.Model,
    options: ToModelMessagesOptions = {},
  ): Promise<{
    messages: ModelMessage[]
    lastUserID?: string
    toolResults: Map<string, { part: ToolPart; result: ToolResultPart }>
  }> {
    const { signal } = options
    signal?.throwIfAborted()
    const result: UIMessage[] = []
    let lastUserID: string | undefined
    const toolNames = new Set<string>()
    const toolSources = new Map<string, ToolPart[]>()
    const sourceKey = (name: string, callID: string) => JSON.stringify([name, callID])
    const coveredDiagnostics = CompactionCoverage.coveredDiagnostics(input)
    const replay = createImageProjection(signal)

    // Persisted file parts have one source: a canonical AttachmentStore URL.
    // Bytes are read on demand and converted to the AI SDK (Artificial
    // Intelligence Software Development Kit) data URL only at the provider
    // boundary. Live tool-result attachments have their own conversion path
    // above and may still carry process-local data URLs before persistence.
    const modelBoundFilePart = async (part: {
      mime: string
      url: string
      filename?: string
    }): Promise<{ url: string; mime: string; note?: string }> => {
      if (!attachmentNameFromUrl(part.url)) {
        throw new Error(
          `Persisted file part ${part.filename ?? part.mime} must use a canonical AttachmentStore URL; received ${part.url}`,
        )
      }
      const { reference, bytes } = await replay.readOriginal(part)
      replay.batch.signal.throwIfAborted()
      const prepared = await prepareModelImageInput({
        mime: part.mime,
        bytes,
        source: part.filename ?? part.url,
        verifiedURL: reference.url,
        needsImage: replay.needsImage,
      }, replay.batch.signal)
      replay.batch.signal.throwIfAborted()
      const mime = baseMediaType(prepared.mime)
      return {
        url: `data:${mime};base64,${replay.encode(prepared.bytes)}`,
        mime,
        ...(prepared.note ? { note: prepared.note } : {}),
      }
    }

    // The SDK awaits toModelOutput serially. Prepare independent historical
    // results first, leaving ordering and error conversion to the SDK.
    const pending: { width: number; prepare: () => Promise<void> }[] = []
    const userSegments = new Map<UIMessage, UIMessage["parts"][]>()
    const toModelOutput = ({ output }: { output: ToolResultPart["output"] }) => output

    for (const msg of input) {
      const diagnostics = msg.info.role === "assistant" && !coveredDiagnostics.has(msg.info.id)
        ? AssistantDiagnostics.project(msg.info) : undefined
      if (msg.parts.length === 0 && !diagnostics) continue

      if (msg.info.role === "user") {
        const userMessage: UIMessage = {
          id: msg.info.id,
          role: "user",
          parts: [],
        }
        const segments: UIMessage["parts"][] = []
        for (const { part, index } of indexedUserParts(msg.parts)) {
          if (part.type === "text")
            userMessage.parts.push({
              type: "text",
              text: part.text,
            })
          // Manual uploads explicitly choose index presentation. Persistence
          // retains the real canonical file part, while provider replay gets
          // the numbered index with its link and a read/write locator for
          // stored files. Programmatic evidence without this marker retains its typed
          // multimodal behavior.
          if (index !== undefined) {
            userMessage.parts.push({ type: "text", text: index })
            continue
          }
          // Canonical text attachments remain concise refs for the historical
          // API path. Noncanonical text inputs are handled by SessionPrompt.
          if (part.type === "file" && isTextAttachment(part)) {
            if (attachmentNameFromUrl(part.url)) {
              userMessage.parts.push({
                type: "text",
                text: `[Attached ${part.mime}: ${part.filename ?? "file"} (${part.url})]`,
              })
            }
            continue
          }
          if (part.type !== "file" || part.mime === LOCAL_DIRECTORY_REFERENCE_MIME) continue
          // Preserve file-only turns even when this request cannot carry bytes.
          // A declared modality alone does not enable an unimplemented transport.
          const modality = mediaInputModality(part.mime)
          const supported = modality && model.capabilities.input[modality]
          if (options.stripMedia || !supported || (modality !== "image" && modality !== "pdf")) {
            const reason = options.stripMedia ? "omitted from compaction context"
              : modality && !supported ? `this model does not support ${modality} input`
              : `no native user file transport for ${part.mime}`
            const note = typedFileNote(part) ?? `[Attached ${part.mime}: ${part.filename ?? "file"}]`
            userMessage.parts.push({ type: "text", text: `${note} (original reference only; ${reason})` })
            continue
          }
          // End the current segment with this file and its note. Later text
          // starts the next segment even if the reads finish in reverse order.
          replay.observe(part)
          const segment = userMessage.parts
          segments.push(segment)
          userMessage.parts = []
          pending.push({
            width: 1,
            async prepare() {
              const file = await modelBoundFilePart(part).catch((error: unknown) => {
                if (!(error instanceof ModelImagePreparationError)) throw error
                return error
              })
              if (!(file instanceof ModelImagePreparationError)) {
                segment.push({ type: "file", url: file.url, mediaType: file.mime, filename: part.filename })
              }
              const note = typedFileNote(part, file instanceof ModelImagePreparationError ? file.message : file.note)
              if (note) segment.push({ type: "text", text: note })
            },
          })
        }
        if (segments.length) {
          segments.push(userMessage.parts)
          userSegments.set(userMessage, segments)
        }
        if (segments.length || userMessage.parts.length) {
          lastUserID = msg.info.id
          result.push(userMessage)
        }
      }

      if (msg.info.role === "assistant") {
        const differentModel = `${model.providerID}/${model.id}` !== `${msg.info.providerID}/${msg.info.modelID}`
        const assistantMessage: UIMessage = {
          id: msg.info.id,
          role: "assistant",
          parts: [],
        }
        if (diagnostics) {
          const json = JSON.stringify(diagnostics)
            .replaceAll("&", "&amp;")
            .replaceAll("<", "&lt;")
            .replaceAll(">", "&gt;")
          assistantMessage.parts.push({
            type: "text",
            text: `<assistant-diagnostics>${json}</assistant-diagnostics>`,
          })
        }
        const continuation = CompactionHandoff.isValidSummaryMessage(msg.info)
        const continuationMetadata = continuation
          ? (await import("@/provider/transform")).ProviderTransform.compactionContinuationMetadata(model)
          : undefined
        const parts = continuation ? compactionContinuationTextParts(msg.parts) : msg.parts
        for (const part of parts) {
          if (part.type === "text") {
            const metadata = continuation ? continuationMetadata : differentModel ? undefined : part.metadata
            assistantMessage.parts.push({
              type: "text",
              text: part.text,
              ...(metadata ? { providerMetadata: metadata } : {}),
            })
          }
          if (part.type === "source-url")
            assistantMessage.parts.push({
              type: "source-url",
              sourceId: part.sourceId,
              url: part.url,
              title: part.title,
              ...(differentModel ? {} : { providerMetadata: part.providerMetadata }),
            })
          if (part.type === "source-document")
            assistantMessage.parts.push({
              type: "source-document",
              sourceId: part.sourceId,
              mediaType: part.mediaType,
              title: part.title,
              filename: part.filename,
              ...(differentModel ? {} : { providerMetadata: part.providerMetadata }),
            })
          if (part.type === "source-file")
            assistantMessage.parts.push({
              type: "text",
              text: `<source-file path=${JSON.stringify(part.path)}${
                part.range
                  ? ` start-line=${JSON.stringify(part.range.startLine)} end-line=${JSON.stringify(part.range.endLine)}${
                      part.range.startColumn === undefined ? "" : ` start-column=${JSON.stringify(part.range.startColumn)}`
                    }`
                  : ""
              } />`,
            })
          if (part.type === "step-start")
            assistantMessage.parts.push({
              type: "step-start",
            })
          if (part.type === "tool") {
            // MCP App calls are real, visible tool evidence, but they are not
            // provider-authored tool calls. Replaying them to the model would
            // manufacture an unmatched provider tool_call_id.
            if (part.metadata?.origin === "mcp-app") continue
            toolNames.add(part.tool)
            if (part.state.status === "completed" || part.state.status === "error") {
              const key = sourceKey(part.tool, part.callID)
              const queue = toolSources.get(key) ?? []
              queue.push(part)
              toolSources.set(key, queue)
            }
            if (part.state.status === "completed") {
              const receipt = projectAttachmentReceipt(part.id, part.tool, part.state) ?? part.state
              const outputText = receipt.output
              const attachments = options.stripMedia ? [] : (part.state.attachments ?? [])
              const { metadata } = receipt

              const completed: UIMessage["parts"][number] = {
                type: ("tool-" + part.tool) as `tool-${string}`,
                state: "output-available",
                toolCallId: part.callID,
                input: replayToolInput(part.state.input),
                output: toolText(outputText),
                ...(differentModel ? {} : { callProviderMetadata: part.metadata }),
              }
              if (attachments.length || mcpToolResultMetadata(metadata)) {
                for (const attachment of attachments) replay.observe(attachment)
                pending.push({
                  width: Math.max(1, attachments.length),
                  async prepare() {
                    completed.output = await projectToolResult({
                      text: outputText,
                      attachments,
                      metadata,
                    }, model, part.tool, replay, part.id)
                  },
                })
              }
              assistantMessage.parts.push(completed)
            }
            if (part.state.status === "error") {
              const errorText = toolFailureModelText(part, part.state, observedFileChanges(part))
              assistantMessage.parts.push({
                type: ("tool-" + part.tool) as `tool-${string}`,
                state: "output-error",
                toolCallId: part.callID,
                input: replayToolInput(part.state.input),
                errorText,
                ...(differentModel ? {} : { callProviderMetadata: part.metadata }),
              })
            }
          }
          if (part.type === "reasoning" && !options.omitAssistantReasoning) {
            assistantMessage.parts.push({
              type: "reasoning",
              text: part.text,
              ...(differentModel ? {} : { providerMetadata: part.metadata }),
            })
          }
        }
        // Structural validity check for provider replay. The chat-completion
        // contract (OpenAI / DeepSeek / vLLM / etc.) requires every assistant
        // message to carry `content` or `tool_calls`. When a stream early-dies
        // â€” provider truncates the response after opening a reasoning block,
        // socket dies, model returns nothing â€” the persisted assistant turn
        // ends up with only [step-start, reasoning("")] and `finish=null,
        // error=null`. Replaying it serialises to {role:"assistant",
        // content:"", tool_calls:undefined}; the provider rejects with HTTP
        // 4xx. Before restart recovery became passive, `monitorRuns` kept
        // replaying the same broken history, burning a deterministic retry storm
        // (orchestrator-stream-error artifact loop, 2026-05-08, see
        // stream early-death retry-fuse contract).
        // A step marker or reasoning alone has no visible chat-completion content.
        const hasProviderVisibleContent = assistantMessage.parts.some(
          (part) =>
            (part.type === "text" && typeof part.text === "string" && part.text.length > 0) ||
            (typeof part.type === "string" && part.type.startsWith("tool-")),
        )
        if (hasProviderVisibleContent) result.push(assistantMessage)
      }
    }

    for (let start = 0; start < pending.length;) {
      signal?.throwIfAborted()
      let end = start + 1
      let width = pending[start]!.width
      while (end < pending.length && width + pending[end]!.width <= REPLAY_ATTACHMENT_WINDOW) {
        width += pending[end++]!.width
      }
      await replay.batch.join(pending.slice(start, end).map(job => job.prepare()))
      start = end
    }
    signal?.throwIfAborted()
    for (const [message, segments] of userSegments) message.parts = segments.flat()
    const tools = Object.fromEntries(Array.from(toolNames).map((toolName) => [toolName, { toModelOutput }]))

    // Reasoning blocks intentionally pass through unchanged. An earlier
    // attempt stripped reasoning from every assistant message except the
    // last to "save context" â€” that miscarried (rule 14: æ€€ç–‘è‡ªå·±ï¼Œæ²¡
    // æ•°æ®æ”¯æ’‘å°±æ˜¯èƒ¡è¯´):
    //   1. Stripping reasoning from messages BEFORE the cache breakpoint
    //      (provider/transform.ts:applyCaching marks system[0], system[-1],
    //      messages[-2], messages[-1]) changes the cache-prefix bytes
    //      every turn â€” every request would cache-miss and pay full input
    //      price for the entire history. Anthropic 5-min cache hit is
    //      0.1Ã— input price; cache write is 1.25Ã— â€” even a 50%-reasoning
    //      history costs ~80% MORE under the strip strategy than under
    //      pass-through with cache hits.
    //   2. Anthropic's thinking + tool_use protocol requires the
    //      immediately-prior assistant's thinking blocks to remain when
    //      the current request is a tool_result follow-up; "last assistant"
    //      in our store may not coincide with that protocol position.
    // Net: pass-through wins on cost AND correctness. Don't strip.

    const messages = await convertToModelMessages(result, {
      //@ts-expect-error (convertToModelMessages expects a ToolSet but only actually needs tools[name]?.toModelOutput)
      tools,
    })
    signal?.throwIfAborted()
    const toolResults = new Map<string, { part: ToolPart; result: ToolResultPart }>()
    for (const message of messages) {
      if (!Array.isArray(message.content)) continue
      for (const result of message.content) {
        if (result.type !== "tool-result") continue
        const part = toolSources.get(sourceKey(result.toolName, result.toolCallId))?.shift()
        if (!part) throw new HostProcessingFaultError(`Tool result ${result.toolName}/${result.toolCallId} has no source Part`)
        if (part.contextPruning) {
          const projection = ToolContextPruning.project(
            result.output,
            part.contextPruning.policy,
            part.contextPruning.version,
          )
          result.output = projection.output
        }
        toolResults.set(part.id, { part, result })
      }
    }
    return { messages, lastUserID, toolResults }
  }

  export function isPendingInput(message: WithParts): boolean {
    return message.info.role === "user" && message.info.pendingDelivery === true && message.info.copySources === undefined
  }

  export function isCompactionTailBoundary(message: Message.WithParts): boolean {
    if (message.info.role === "user") return true
    return (
      message.info.role === "assistant" &&
      message.info.time.completed !== undefined &&
      message.parts.some((part) => part.type === "step-start") &&
      message.parts.every(
        (part) => part.type !== "tool" || part.state.status === "completed" || part.state.status === "error",
      )
    )
  }

  // A checkpoint cannot replace an input accepted later, including in copied
  // history. Only isPendingInput decides whether it still needs delivery.
  export function retainedUserInputs(input: {
    before: readonly WithParts[]
    after: readonly WithParts[]
    anchorID?: string
    cutoffMessageID: string
    included: Iterable<string>
  }) {
    const existing = new Set(input.included)
    const deliveredAfter = new Set<string>()
    for (const { info } of input.after) {
      if (info.role !== "assistant" || info.summary) continue
      for (const id of acceptedInputMessageIDs(info)) deliveredAfter.add(id)
    }
    const originals = input.before.filter(source => {
      if (source.info.role !== "user" || existing.has(source.info.id)) return false
      if (!isPendingInput(source) && !deliveredAfter.has(source.info.id)) return false
      existing.add(source.info.id)
      return true
    })
    return originals.concat(CompactionRetainedUsers.select({
      chronological: input.before,
      anchorID: input.anchorID,
      cutoffMessageID: input.cutoffMessageID,
      alreadyIncludedIDs: existing,
    }))
  }

  /** Project newest-first durable input into chronological model history. */
  export async function filterCompacted(stream: AsyncIterable<Message.WithParts> | Iterable<Message.WithParts>) {
    return (await compactedHistory(stream)).messages
  }

  export async function compactedHistory(stream: AsyncIterable<WithParts> | Iterable<WithParts>) {
    let result: WithParts[] = []
    let inputHistory: WithParts[] | undefined
    const sources = new Map<string, Message.WithParts>()
    const completed = new Map<string, { part: Message.CompactionPart; summaryID: string }>()
    let projectedCheckpointID: string | undefined
    let retain:
      | {
          tailID?: string
          anchorID?: string
          afterCompactionIndex: number
          tailSatisfied: boolean
        }
      | undefined
    for await (const msg of stream) {
      sources.set(msg.info.id, msg)
      if (retain) {
        if (!retain.tailSatisfied) {
          result.push(msg)
          if (msg.info.id === retain.tailID) {
            if (!isCompactionTailBoundary(msg)) {
              result.splice(retain.afterCompactionIndex)
              retain = undefined
              break
            }
            retain.tailSatisfied = true
            if (!retain.anchorID || msg.info.id === retain.anchorID) {
              retain = undefined
              break
            }
          }
          continue
        }
        if (retain.anchorID && msg.info.id === retain.anchorID) {
          result.push(msg)
          retain = undefined
          break
        }
        continue
      }
      result.push(msg)
      if (msg.info.role === "user" && completed.has(msg.info.id)) {
        const checkpoint = completed.get(msg.info.id)!
        const part = checkpoint.part
        projectedCheckpointID = checkpoint.summaryID
        if (part.anchor_id === msg.info.id) {
          const markerIndex = result.length - 1
          const summaryIndex = result.findIndex(
            (candidate) =>
              candidate.info.role === "assistant" &&
              candidate.info.id === checkpoint.summaryID &&
              candidate.info.parentID === msg.info.id &&
              CompactionHandoff.isValidSummaryMessage(candidate.info),
          )
          if (summaryIndex < 0) break
          const newer = result.slice(0, summaryIndex)
          const summary = result[summaryIndex]!
          if (part.tail_start_id) {
            const tailIndex = result.findIndex((candidate) => candidate.info.id === part.tail_start_id)
            const tail = tailIndex >= 0 ? result[tailIndex] : undefined
            if (tail && isCompactionTailBoundary(tail) && tailIndex > summaryIndex && tailIndex < markerIndex) {
              const tailBlock = result.slice(summaryIndex + 1, tailIndex + 1)
              result.splice(0, result.length, ...newer, ...tailBlock, summary, msg)
              break
            }
          }
          result.splice(0, result.length, ...newer, summary, msg)
          break
        }
        if (!part.tail_start_id && !part.anchor_id) {
          const summaryIndex = result.findIndex((candidate) => candidate.info.id === checkpoint.summaryID)
          if (summaryIndex < 0) break
          const newer = result.slice(0, summaryIndex)
          result.splice(0, result.length, ...newer, result[summaryIndex]!, msg)
          break
        }
        // An assistant-step tail newer than the summary's source has already
        // been traversed. Continue toward the original anchor instead of
        // searching for that tail again in older history.
        const collectedTail = part.tail_start_id
          ? result.find((candidate) => candidate.info.id === part.tail_start_id)
          : undefined
        const tailSatisfied = !part.tail_start_id || (!!collectedTail && isCompactionTailBoundary(collectedTail))
        if (tailSatisfied) {
          const summaryIndex = result.findIndex((candidate) => candidate.info.id === checkpoint.summaryID)
          if (summaryIndex < 0) break
          const newer = result.slice(0, summaryIndex)
          const tailIndex = collectedTail ? result.indexOf(collectedTail) : -1
          const tailEnd = collectedTail?.info.id === msg.info.id ? tailIndex : tailIndex + 1
          const tailBlock = tailIndex > summaryIndex ? result.slice(summaryIndex + 1, tailEnd) : []
          result.splice(0, result.length, ...newer, ...tailBlock, result[summaryIndex]!, msg)
        }
        retain = {
          tailID: part.tail_start_id,
          anchorID: part.anchor_id,
          afterCompactionIndex: result.length,
          tailSatisfied,
        }
        continue
      }
      if (msg.info.role === "assistant" && CompactionHandoff.isCheckpoint(msg)) {
        const part = msg.parts.find((item): item is Message.CompactionPart => item.type === "compaction")
        if (part && !completed.has(msg.info.parentID)) {
          completed.set(msg.info.parentID, { part, summaryID: msg.info.id })
        }
      }
    }
    if (retain && !retain.tailSatisfied) result.splice(retain.afterCompactionIndex)
    result.reverse()
    const markerIndex = projectedCheckpointID
      ? result.findIndex((msg) => msg.info.id === projectedCheckpointID)
      : -1
    if (markerIndex >= 0) {
      const marker = result[markerIndex]
      const part = marker.parts.find((item): item is Message.CompactionPart => item.type === "compaction")
      const anchorIndex = part?.anchor_id ? result.findIndex((msg) => msg.info.id === part.anchor_id) : -1
      // The selected marker is already a validated summary. Keep any original
      // prefix through the anchor and move the remainder to the continuation.
      const prefixEnd = anchorIndex >= 0 && anchorIndex < markerIndex ? anchorIndex + 1 : markerIndex
      const coverage = part?.covered_parts ?? []
      const tail = coverage.map((entry) => CompactionCoverage.suffix(entry, sources.get(entry.messageID)))
      const coveredIDs = new Set(coverage.map((entry) => entry.messageID))
      const chronological = [...sources.values()].reverse()
      if (chronological.findLast(row => row.info.role === "assistant")?.info.id === marker.info.id) {
        // Only an ordinary assistant can close an input batch. Recover its receipt
        // and the outstanding inputs from the same read, before projecting the summary.
        const boundary = chronological.findLastIndex(row => row.info.role === "assistant" && !row.info.summary)
        inputHistory = chronological.filter((row, index) =>
          index === boundary || (row.info.role === "user" && (index > boundary || isPendingInput(row))),
        )
      }
      const positions = new Map(chronological.map((message, index) => [message.info.id, index]))
      const checkpointPosition = positions.get(marker.info.id)!
      const before = chronological.slice(0, checkpointPosition)
      const checkpoint = projectCheckpointLocators(marker, compactionContinuationTextParts(marker.parts), before)
      const retained = retainedUserInputs({
        before,
        after: chronological.slice(checkpointPosition + 1),
        anchorID: part?.anchor_id,
        cutoffMessageID: marker.info.role === "assistant" ? marker.info.parentID : marker.info.id,
        included: result.map(message => message.info.id),
      })
      // Original pending inputs and budgeted excerpts are selected separately.
      // Merge both by durable position, keeping covered users before the summary.
      const sourceEnd = marker.info.role === "assistant" ? (positions.get(marker.info.parentID) ?? -1) + 1 : 0
      const coveredEnd = part?.tail_start_id ? Math.min(sourceEnd, positions.get(part.tail_start_id) ?? 0) : sourceEnd
      const inputs = new Map<number, WithParts>()
      for (const row of retained) inputs.set(positions.get(row.info.id)!, row)
      const selected = result
      result = []
      for (const [index, row] of selected.entries()) {
        if (row === marker || coveredIDs.has(row.info.id)) continue
        const position = positions.get(row.info.id)!
        if (row.info.role === "user" && row.info.id !== part?.anchor_id && position < coveredEnd) {
          inputs.set(position, row)
        } else if (index < prefixEnd) result.push(row)
        else tail.push(row)
      }
      for (let position = 0; position < coveredEnd; position++) {
        const row = inputs.get(position)
        if (row) result.push(row)
      }
      result.push(checkpoint)
      // Preserve the declared order of open assistant suffixes and the selected
      // tail. Each newly retained input precedes the first newer tail row.
      let cursor = 0
      for (let position = coveredEnd; position < checkpointPosition; position++) {
        const row = inputs.get(position)
        if (!row) continue
        while (cursor < tail.length && positions.get(tail[cursor]!.info.id)! < position) result.push(tail[cursor++]!)
        result.push(row)
      }
      while (cursor < tail.length) result.push(tail[cursor++]!)
      const anchorID = part?.anchor_id
      const projectedAnchorIndex = anchorID ? result.findIndex((message) => message.info.id === anchorID) : -1
      if (projectedAnchorIndex >= 0) {
        result[projectedAnchorIndex] = await projectCompactionAnchor(result[projectedAnchorIndex]!)
      }
    }
    // The input stream is newest first. A checkpoint may move or cover its first row.
    return { messages: result, inputHistory: inputHistory ?? result, newest: sources.values().next().value?.info }
  }

  const AssistantErrorSchema = Assistant.shape.error.unwrap()

  export function fromError(error: unknown, ctx: { providerID: string }) {
    const e = activityFailureCause(error)
    // Persisted failures and reconstructed exceptions share the same wire
    // contract. A matching name alone does not imply a toObject method exists.
    const canonical = AssistantErrorSchema.safeParse(e)
    if (canonical.success) return AssistantErrorSchema.parse(ProviderError.redactSensitiveProviderValue(canonical.data))
    const timeout = activityTimeout(e)
    if (timeout) {
      const { code, message, isRetryable } = timeout
      return new Message.APIError({ message, isRetryable, metadata: { code } }, { cause: e }).toObject()
    }
    const { code: errnoCode } = transportErrorFacts(e)
    switch (true) {
      case e instanceof ExecutionCancellationError:
        return new Message.AbortedError(
          { message: e.message, cancellation: e.origin },
          {
            cause: e,
          },
        ).toObject()
      case e instanceof DOMException && e.name === "AbortError":
        return new Message.AbortedError(
          { message: e.message },
          {
            cause: e,
          },
        ).toObject()
      case e instanceof Error && e.name === "ProcessExecutionInterruptedError":
        return new Message.ProcessExecutionInterruptedError({ message: e.message }, { cause: e }).toObject()
      case LoadAPIKeyError.isInstance(e):
        return new Message.AuthError(
          {
            providerID: ctx.providerID,
            message: e.message,
          },
          { cause: e },
        ).toObject()
      case ProviderAuthRequiredError.isInstance(e):
        return new Message.AuthError(
          {
            providerID: e.data.providerID,
            message: e.data.message,
          },
          { cause: e },
        ).toObject()
      case ProviderAuthOAuthExchangeUncertainError.isInstance(e):
        return new Message.AuthError(
          {
            providerID: e.data.providerID,
            message: `Provider "${e.data.providerID}" OAuth credential refresh became uncertain (flow ${e.data.flowID}); reconnect the provider before retrying.`,
          },
          { cause: e },
        ).toObject()
      case ProviderCredentialExchangeFailedError.isInstance(e):
        return new Message.AuthError(
          {
            providerID: e.data.providerID,
            message: `Provider "${e.data.providerID}" OAuth credential exchange failed (flow ${e.data.flowID}); reconnect the provider before retrying.`,
          },
          { cause: e },
        ).toObject()
      case ProviderCredentialExchangeReplacedError.isInstance(e):
        return new Message.AuthError(
          {
            providerID: e.data.providerID,
            message: `Provider "${e.data.providerID}" OAuth credential changed during exchange (flow ${e.data.flowID}); retry or reconnect the provider.`,
          },
          { cause: e },
        ).toObject()
      case ProviderAuthOAuthExchangeActiveError.isInstance(e):
        return new Message.AuthError(
          {
            providerID: e.data.providerID,
            message: `Provider "${e.data.providerID}" OAuth credential exchange is currently active (flow ${e.data.flowID}).`,
          },
          { cause: e },
        ).toObject()
      case errnoCode !== undefined: {
        const sysErr = e as NodeJS.ErrnoException
        const message =
          errnoCode === "ECONNRESET"
            ? "Connection reset by server"
            : sysErr.message
              ? `Transient network error (${errnoCode}): ${sysErr.message}`
              : `Transient network error (${errnoCode})`
        return new Message.APIError(
          {
            message,
            isRetryable: true,
            metadata: {
              code: errnoCode,
              syscall: sysErr.syscall ?? "",
              message: sysErr.message ?? "",
            },
          },
          { cause: e },
        ).toObject()
      }
      case APICallError.isInstance(e):
        const parsed = ProviderError.parseAPICallError({
          providerID: ctx.providerID,
          error: e,
        })
        if (parsed.type === "context_overflow") {
          return new Message.ContextOverflowError(
            {
              message: parsed.message,
              responseBody: parsed.responseBody,
            },
            { cause: e },
          ).toObject()
        }

        return new Message.APIError(
          {
            message: parsed.message,
            statusCode: parsed.statusCode,
            isRetryable: parsed.isRetryable,
            responseHeaders: parsed.responseHeaders,
            responseBody: parsed.responseBody,
            metadata: parsed.metadata,
          },
          { cause: e },
        ).toObject()
      case e instanceof Error && /LLM stream stalled|stream inactivity/i.test(e.message):
        return new Message.APIError(
          {
            message: e.message,
            isRetryable: true,
          },
          { cause: e },
        ).toObject()
      case e instanceof Error &&
        e.name === "StaleCatalogOccurrenceError" &&
        Array.isArray((e as Error & { mismatches?: unknown }).mismatches):
        return {
          name: "StaleCatalogOccurrenceError" as const,
          data: {
            message: e.message,
            mismatches: [...((e as Error & { mismatches: string[] }).mismatches)],
          },
        }
      default:
        try {
          const parsed = ProviderError.parseStreamError(e)
          if (parsed) {
            if (parsed.type === "context_overflow") {
              return new Message.ContextOverflowError(
                {
                  message: parsed.message,
                  responseBody: parsed.responseBody,
                },
                { cause: e },
              ).toObject()
            }
            return new Message.APIError(
              {
                message: parsed.message,
                isRetryable: parsed.isRetryable,
                responseBody: parsed.responseBody,
              },
              {
                cause: e,
              },
            ).toObject()
          }
        } catch {}
        return new NamedError.Unknown(
          { message: e instanceof Error ? e.toString() : safeStringify(e) },
          { cause: e },
        ).toObject()
    }
  }
}
