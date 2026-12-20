import { baseMediaType, mediaInputModality } from "@opencorvus-ai/util/mime"
import { BusEvent } from "@/bus/bus-event"
import { createHash } from "node:crypto"
import { AsyncLruCache } from "@/util/lru-cache"
import { cancellableBatch } from "@/util/queue"
import {
  type AdmitInput, createImageProjection, projectInputs, REPLAY_ATTACHMENT_WINDOW, verifiedOriginal, type VerifiedOriginal,
} from "./model-image-projection"
import z from "zod"
import {
  ATTACHMENT_WRITE_URL_PATTERN,
  attachmentNameFromUrl,
  conversationAttachmentWriteChange,
  toolTextEvidence,
  type ConversationToolFileChange,
  LOCAL_DIRECTORY_REFERENCE_MIME,
  MCP_TOOL_RESULT_METADATA_FIELD,
  mcpToolResultMetadata,
} from "@opencorvus-ai/transport-protocol"
import { NamedError } from "@opencorvus-ai/util/error"
import { APICallError, convertToModelMessages, LoadAPIKeyError, type ModelMessage, type UIMessage } from "ai"
import { RangeSchema } from "./range"
import { SnapshotEmptyTreeError, SnapshotIntegrityError } from "@/snapshot/errors"
import { fn } from "@opencorvus-ai/util/fn"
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
import { decodeDataUrlBase64Bytes, decodeTextBytes } from "./text-mime"
import { CompactionHandoff } from "./compaction-handoff"
import { CompactionCoverage } from "./compaction-coverage"
import { CompactionRetainedUsers } from "./compaction-retained-users"
import { attachmentIndexText, indexedUserParts, isTextAttachment, projectCheckpointLocators, toolImageBindings, typedFileNote } from "./attachment-index"
import { projectAttachmentReceipt, regionReceipt } from "./read-receipt"
import { MessageCopyEvidence } from "./copy-evidence"
import { isHostRuntimeContextPart } from "./runtime-context-part"
import { AssistantDiagnostics } from "./assistant-diagnostics"
import {
  FailureOccurrenceAnchor,
  ProcessorObservationFailure,
  ToolFailureCause,
  ToolPersistenceConvergenceFailure,
  toolFailureModelText,
  sameFailureOccurrence,
} from "./tool-failure-cause"
import { normalizeToolInput } from "./tool-input-norm"
import { ModelImageInputTooLargeError, ModelImagePreparationError, prepareModelImageInput, prepareModelToolImage } from "./model-image-input"
import { VISIBLE_PART_TYPE } from "./part-types"
import { ExecutionCancellationError, ExecutionCancellationOrigin } from "./prompt/cancellation"
import { ProcessExecutionInterruptedError as TypedProcessExecutionInterruptedError } from "./process-execution-interrupted-error"
import { ToolContextPruning } from "./tool-context-pruning"
import type { ToolResultPart } from "@ai-sdk/provider-utils"
import { HostProcessingFaultError } from "@/llm/host-fault"

function replayToolInput(raw: unknown): Record<string, unknown> {
  const normalized = normalizeToolInput(raw)
  if (normalized.ok) return normalized.value
  // The persisted part keeps the raw invalid value for diagnostics. The model
  // replay path must still emit object-shaped tool arguments; the paired
  // tool-error result carries the exact validation failure back to the model.
  return {}
}

export const HabitGuardCategorySchema = z.enum([
  "habit_violation",
  "unverified_completion",
  "incomplete_request",
  "scope_violation",
])
export const HabitGuardSourceSchema = z.enum(["global_memory", "global_note", "project_memory", "workspace_memory"])
export const HabitGuardReviewSchema = z.object({
  verdict: z.enum(["intercepted", "advisory", "exhausted"]),
  category: HabitGuardCategorySchema,
  violatedHabit: z.string().min(1).max(400),
  summary: z.string().min(1).max(600),
  evidence: z.string().min(1).max(1200),
  actionableFix: z.string().min(1).max(800),
  habitSources: z.array(HabitGuardSourceSchema).min(1),
  attempt: z.number().int().min(1),
  maxAttempts: z.number().int().min(1),
  modelID: z.string().optional(),
  providerID: z.string().optional(),
  reviewedAt: z.number().int().nonnegative(),
}).meta({ ref: "HabitGuardReview" })
export type HabitGuardReview = z.infer<typeof HabitGuardReviewSchema>

export namespace Message {
  export const OutputLengthError = NamedError.create(
    "MessageOutputLengthError",
    z.object({
      message: z.string().optional(),
      effectiveOutputLimit: z.number().int().positive().optional(),
    }),
  )
  export const AbortedError = NamedError.create(
    "MessageAbortedError",
    z.object({
      message: z.string(),
      cancellation: ExecutionCancellationOrigin.optional(),
    }),
  )
  export const ProcessExecutionInterruptedError = TypedProcessExecutionInterruptedError
  export const StructuredOutputPayloadError = NamedError.create(
    "StructuredOutputPayloadError",
    z.object({
      message: z.string(),
      reason: z.string(),
    }),
  )
  export const AuthError = NamedError.create(
    "ProviderAuthError",
    z.object({
      providerID: z.string(),
      message: z.string(),
    }),
  )
  export const APIError = NamedError.create(
    "APIError",
    z.object({
      message: z.string(),
      statusCode: z.number().optional(),
      isRetryable: z.boolean(),
      responseHeaders: z.record(z.string(), z.string()).optional(),
      responseBody: z.string().optional(),
      metadata: z.record(z.string(), z.string()).optional(),
    }),
  )
  export const CatalogOccurrenceStaleError = z
    .object({
      name: z.literal("StaleCatalogOccurrenceError"),
      data: z
        .object({
          message: z.string(),
          mismatches: z.array(z.string()),
        })
        .strict(),
    })
    .strict()
  export type APIError = z.infer<typeof APIError.Schema>
  export const ContextOverflowError = NamedError.create(
    "ContextOverflowError",
    z.object({ message: z.string(), responseBody: z.string().optional() }),
  )
  export const CompactionTaskAuthorityError = NamedError.create(
    "CompactionTaskAuthorityError",
    z.object({ message: z.string(), sessionID: z.string(), anchorMessageID: z.string() }),
  )
  export const CompactionContinuationMissingError = NamedError.create(
    "CompactionContinuationMissingError",
    z.object({ message: z.string(), sessionID: z.string(), assistantMessageID: z.string() }),
  )
  export const CompactionSummaryInvalidError = NamedError.create(
    "CompactionSummaryInvalidError",
    z.object({
      message: z.string(),
      sessionID: z.string(),
      assistantMessageID: z.string(),
      reason: z.enum(["incomplete", "not_smaller"]),
      finish: z.string().optional(),
      sourceTokens: z.number().optional(),
      summaryTokens: z.number().optional(),
    }),
  )
  /**
   * Predictive-compaction fired but compaction cannot rescue this turn â€”
   * either there is no message history to summarise (`assistantMsgCount=0`
   * and the user message itself fits) or the non-compressible prompt
   * (system prompt + tool schemas) is already at/over budget. Carries the
   * full breakdown so the operator can identify whether to drop tools, raise
   * the budget, or change the agent design (rule 26: surface the actual
   * cause, do not loop a useless action).
   * See structured-output systemic fix record Â§C.
   */
  export const PromptBudgetOverflowError = NamedError.create(
    "PromptBudgetOverflowError",
    z.object({
      message: z.string(),
      systemTokensEst: z.number(),
      messagePayloadChars: z.number(),
      toolSchemaChars: z.number(),
      compressibleMessageChars: z.number(),
      nonCompressiblePromptChars: z.number(),
      usableBudget: z.number(),
      limit: z.number(),
      toolNames: z.string(),
    }),
  )
  /**
   * Tool schemas alone overrun a configurable share of the model's input
   * budget. Compaction never touches tool definitions, so this is a
   * structural problem with the agent's tool surface (often Zod-rich
   * register/submit tools); fail-fast and refuse to retry.
   */
  export const ToolSchemaBudgetError = NamedError.create(
    "ToolSchemaBudgetError",
    z.object({
      message: z.string(),
      toolSchemaChars: z.number(),
      usableBudget: z.number(),
      ratio: z.number(),
      toolNames: z.string(),
    }),
  )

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

  export const TokenUsage = z
    .object({
      total: z.number(),
      input: z.number(),
      output: z.number(),
      reasoning: z.number(),
      cache: z.object({
        read: z.number(),
        write: z.number(),
      }),
    })
    .meta({
      ref: "TokenUsage",
    })
  export type TokenUsage = z.infer<typeof TokenUsage>

  export const BillingCoverage = z
    .object({
      status: z.enum(["priced", "unpriced"]),
    })
    .strict()
    .meta({
      ref: "BillingCoverage",
    })
  export type BillingCoverage = z.infer<typeof BillingCoverage>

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

  const Base = z.object({
    id: z.string(),
    sessionID: z.string(),
    orderKey: z.string().optional(),
    author: z.string().min(1),
    copySources: MessageCopyEvidence.Schema.optional(),
  })

  export const User = Base.extend({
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

  export const Assistant = Base.extend({
    role: z.literal("assistant"),
    time: z.object({
      created: z.number(),
      completed: z.number().optional(),
    }),
    error: z
      .discriminatedUnion("name", [
        AuthError.Schema,
        NamedError.Unknown.Schema,
        OutputLengthError.Schema,
        AbortedError.Schema,
        ProcessExecutionInterruptedError.Schema,
        StructuredOutputPayloadError.Schema,
        SnapshotIntegrityError.Schema,
        SnapshotEmptyTreeError.Schema,
        ContextOverflowError.Schema,
        CompactionContinuationMissingError.Schema,
        CompactionSummaryInvalidError.Schema,
        CompactionCoverage.IntegrityError.Schema,
        PromptBudgetOverflowError.Schema,
        ToolSchemaBudgetError.Schema,
        ModelImageInputTooLargeError.Schema,
        APIError.Schema,
        CatalogOccurrenceStaleError,
      ])
      .optional(),
    failureOccurrence: FailureOccurrenceAnchor.optional(),
    convergenceFailure: ToolPersistenceConvergenceFailure.optional(),
    observationFailures: z.array(ProcessorObservationFailure).optional(),
    parentID: z.string(),
    /** Ordered user Messages accepted by this physical reply Turn. The tail
     *  remains `parentID`; older Messages are co-consumed inputs from the same
     *  delivery batch and resolve to this one canonical assistant reply. */
    acceptedInputMessageIDs: z.array(z.string().min(1)).min(1).optional(),
    modelID: z.string(),
    providerID: z.string(),
    agent: z.string(),
    path: z.object({
      cwd: z.string(),
      root: z.string(),
    }),
    summary: z.boolean().optional(),
    cost: z.number(),
    tokens: TokenUsage,
    billing: BillingCoverage.optional(),
    structured: z.any().optional(),
    habitGuard: HabitGuardReviewSchema.optional(),
    variant: z.string().optional(),
    finish: z.string().optional(),
    /** Physical fencing token only. Business ingress identity is derived from
     * the exact parent control/participant Message chain. */
    activationID: z.string().min(1).optional(),
  })
    .superRefine((value, ctx) => {
      if (value.acceptedInputMessageIDs) {
        if (new Set(value.acceptedInputMessageIDs).size !== value.acceptedInputMessageIDs.length) {
          ctx.addIssue({
            code: "custom",
            message: "Assistant accepted input Message identities must be unique",
            path: ["acceptedInputMessageIDs"],
          })
        }
        if (value.acceptedInputMessageIDs.at(-1) !== value.parentID) {
          ctx.addIssue({
            code: "custom",
            message: "Assistant parent must be the tail accepted input Message",
            path: ["acceptedInputMessageIDs"],
          })
        }
      }
      const occurrence = value.failureOccurrence
      if (!occurrence) {
        if (value.convergenceFailure || value.observationFailures?.length) {
          ctx.addIssue({
            code: "custom",
            message: "Processor failure evidence requires a failure occurrence",
            path: ["failureOccurrence"],
          })
        }
        return
      }
      if (
        !value.error ||
        occurrence.session_id !== value.sessionID ||
        occurrence.assistant_message_id !== value.id ||
        occurrence.error_name !== value.error.name
      ) {
        ctx.addIssue({
          code: "custom",
          message: "Assistant failure occurrence must match its Session, message, and canonical error",
          path: ["failureOccurrence"],
        })
      }
      if (value.convergenceFailure && !sameFailureOccurrence(value.convergenceFailure.failure_occurrence, occurrence)) {
        ctx.addIssue({
          code: "custom",
          message: "Tool convergence evidence must reference the assistant failure occurrence",
          path: ["convergenceFailure", "failure_occurrence"],
        })
      }
    })
    .meta({
      ref: "AssistantMessage",
    })
  export type Assistant = z.infer<typeof Assistant>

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

  type ToolResultAttachment = Pick<FilePart, "mime" | "url" | "filename" | "presentation">

  type ResolvedToolResultAttachment = {
    mime: string
    bytes: Buffer
    sha256: string
    byteLength: number
    safeReference: string
    filename?: string
  }

  type ToolResultAttachmentContentPart =
    | {
        type: "image-data"
        mediaType: string
        data: string
      }
    | {
        type: "file-data"
        mediaType: string
        data: string
        filename?: string
      }

  const attachmentDigest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")

  const inlineAttachmentMime = (url: string, attachment: ToolResultAttachment): string => {
    const match = /^data:([^;,]+(?:;[^;,]+)*);base64,/i.exec(url)
    if (!match) {
      throw new Error(
        `Tool-result attachment ${attachment.filename ?? attachment.mime} must use a valid base64 data URL or canonical AttachmentStore URL`,
      )
    }
    return match[1]
  }

  const resolveToolResultAttachment = async (
    attachment: ToolResultAttachment,
    readOriginal: (file: ToolResultAttachment, admit?: AdmitInput) => Promise<VerifiedOriginal>,
    signal: AbortSignal,
    admit?: AdmitInput,
  ): Promise<ResolvedToolResultAttachment> => {
    signal.throwIfAborted()
    if (!attachment.mime.trim()) {
      throw new Error(`Tool-result attachment ${attachment.filename ?? "unnamed"} has an empty MIME type`)
    }

    if (attachment.url.startsWith("data:")) {
      const encodedMime = inlineAttachmentMime(attachment.url, attachment)
      if (encodedMime.toLowerCase() !== attachment.mime.toLowerCase()) {
        throw new Error(
          `Tool-result attachment ${attachment.filename ?? "inline attachment"} declares MIME ${attachment.mime} but its data URL declares ${encodedMime}`,
        )
      }
      await admit?.acquire()
      const bytes = decodeDataUrlBase64Bytes(
        attachment.url,
        `Message.toModelOutput tool-result attachment ${attachment.filename ?? attachment.mime}`,
      )
      return {
        mime: attachment.mime,
        bytes,
        sha256: attachmentDigest(bytes),
        byteLength: bytes.byteLength,
        safeReference: attachment.filename
          ? `inline attachment ${attachment.filename}`
          : `inline attachment (${attachment.mime})`,
        ...(attachment.filename ? { filename: attachment.filename } : {}),
      }
    }

    if (!attachmentNameFromUrl(attachment.url)) {
      throw new Error(
        `Tool-result attachment ${attachment.filename ?? attachment.mime} must use a valid base64 data URL or canonical AttachmentStore URL`,
      )
    }

    try {
      const { reference, bytes } = await readOriginal(attachment, admit)
      return {
        mime: reference.mime,
        bytes,
        sha256: reference.sha,
        byteLength: bytes.byteLength,
        safeReference: reference.url,
        ...((attachment.filename ?? reference.filename) ? { filename: attachment.filename ?? reference.filename } : {}),
      }
    } catch (error) {
      if (signal.aborted && Object.is(error, signal.reason)) throw error
      throw new Error(
        `Failed to validate tool-result attachment ${attachment.url}: ${
          error instanceof Error ? error.message : String(error)
        }`,
        { cause: error },
      )
    }
  }

  type PreparedImages = Awaited<ReturnType<typeof prepareModelToolImage>>

  async function prepareToolImage(
    attachment: ResolvedToolResultAttachment,
    preserveFrame: boolean,
    signal: AbortSignal,
    needsImage?: (url: string) => boolean,
  ): Promise<PreparedImages> {
    // resolveToolResultAttachment verifies the original on every replay before
    // reaching this point. The canonical URL includes both project and digest.
    return prepareModelToolImage({
      preserveFrame,
      needsImage,
      mime: attachment.mime,
      bytes: attachment.bytes,
      source: attachment.filename ?? attachment.safeReference,
      verifiedURL: attachmentNameFromUrl(attachment.safeReference) ? attachment.safeReference : undefined,
    }, signal)
  }

  function unwrapToolModelOutputArgs(args: unknown): unknown {
    if (!args || typeof args !== "object" || Array.isArray(args)) return args
    const record = args as Record<string, unknown>
    if ("toolCallId" in record && "output" in record) return record.output
    return args
  }

  /**
   * Converts both live tool execution results and persisted tool-result replay
   * through the same provider-aware multimodal path.
   */
  export async function toolResultToModelOutput(args: unknown, model: Provider.Model, tool?: string) {
    return projectToolResult(args, model, tool)
  }

  const toolText = (value: string) => ({ type: "text" as const, value })

  async function projectToolResult(
    args: unknown,
    model: Provider.Model,
    tool: string | undefined,
    replay?: ReturnType<typeof createImageProjection>,
    partID?: string,
  ) {
    const output = unwrapToolModelOutputArgs(args)
    if (typeof output === "string") return toolText(output)
    if (!output || typeof output !== "object" || Array.isArray(output)) {
      return { type: "json" as const, value: output as never }
    }

    const outputObject = output as {
      output?: string
      text?: string
      attachments?: ToolResultAttachment[]
      metadata?: unknown
    }
    // Keep the producer's protocol fact outside the prunable text payload.
    // ProviderTransform consumes it when encoding the final tool result.
    const mcpResult = mcpToolResultMetadata(outputObject.metadata)
    const protocolOptions = mcpResult
      ? { providerOptions: { [MCP_TOOL_RESULT_METADATA_FIELD]: mcpResult } }
      : {}
    const rawAttachments = outputObject.attachments ?? []
    // All occurrences register their read before the first physical load.
    // Only repeat images spanning a replay need to outlive that read.
    const originals = rawAttachments.length > 1 ? new AsyncLruCache<string, VerifiedOriginal>(0) : undefined
    const batchLoad = originals?.load.bind(originals)
    const batch = replay?.batch ?? cancellableBatch()
    const readOriginal = (file: ToolResultAttachment, admit?: AdmitInput) => replay
      ? replay.readOriginal(file, admit, batchLoad)
      : verifiedOriginal(file, batchLoad, batch.signal, admit)
    const { ProviderTransform } = await import("@/provider/transform")
    const bindings = tool && rawAttachments.length ? toolImageBindings(tool, rawAttachments, outputObject.metadata, partID) : undefined
    const frameURLs = new Set<string>()
    for (const index of bindings?.fullFrames.keys() ?? []) frameURLs.add(rawAttachments[index]!.url)

    // Measured facts belong to the occurrence, independent of whether this
    // model and adapter can receive the pixels or share them with another slot.
    function describeImage(index: number, filename: string | undefined, delivery: string) {
      const name = filename ? ` ${JSON.stringify(filename)}` : ""
      const location = bindings?.locations[index]
      const occurrence = location ? `; read/write: ${location.locator}` : ""
      // Direct reads include the receipt in their output. Scripts can return arbitrary text.
      const selection = tool === "run_script" ? bindings?.fullFrames.get(index) : undefined
      const receipt = selection ? `; ${regionReceipt(selection.region, selection.source).preview}` : ""
      const source = partID ? location?.originalLocator : selection?.source
      const original = source ? `; original: ${source}` : ""
      return `Tool attachment ${index + 1}${name} -> ${delivery}${occurrence}${original}${receipt}`
    }

    type EncodedImage = {
      parts: ToolResultAttachmentContentPart[]
      geometry?: string
      failure?: ModelImagePreparationError
    }
    const images = new Map<string, { frame: boolean; output: Promise<EncodedImage> }>()
    async function encodeImage(attachment: ResolvedToolResultAttachment, frame: boolean): Promise<EncodedImage> {
      try {
        const prepared = await prepareToolImage(attachment, frame, batch.signal, replay?.needsImage)
        batch.signal.throwIfAborted()
        return {
          parts: prepared.map(image => ({
            type: "image-data",
            mediaType: image.mime,
            data: replay ? replay.encode(image.bytes) : image.bytes.toString("base64"),
          })),
          geometry: prepared[0]?.note,
        }
      } catch (error) {
        if (!(error instanceof ModelImagePreparationError)) throw error
        return { parts: [], failure: error }
      }
    }

    // Finish each input while it owns the byte budget. Keep only the final
    // payload and its position, never the batch of verified original buffers.
    const verified = await projectInputs(batch, rawAttachments, async (value, index, admit) => {
      const attachment = await resolveToolResultAttachment(value, readOriginal, batch.signal, admit)
      batch.signal.throwIfAborted()
      const { mime, filename, safeReference, sha256, byteLength, bytes } = attachment
      const indexText = attachmentIndexText({ ...value, type: "file" })
      if (indexText) return { indexText, safeReference }
      if (isTextAttachment(attachment)) {
        return { text: [
          `[Tool-result text attachment: ${filename ?? safeReference}; mime=${mime}; ref=${safeReference}; sha256=${sha256}; bytes=${byteLength}]`,
          decodeTextBytes(bytes, mime),
        ].join("\n") }
      }
      const transport = ProviderTransform.toolResultAttachmentTransport(model, mime)
      if (transport.contentType === "unsupported") {
        const image = mediaInputModality(mime) === "image"
        const digestInRef = image && ATTACHMENT_WRITE_URL_PATTERN.exec(safeReference)?.[1] === sha256
        const identity = digestInRef ? safeReference : `${safeReference}; sha256=${sha256}`
        const evidence = `${mime}; ref=${identity}; bytes=${byteLength}; reason=${transport.reason}`
        const description = image
          ? describeImage(index, filename, `reference only; ${evidence}`)
          : evidence
        return { unsupported: `- ${description}` }
      }
      if (transport.contentType === "file-data") {
        return { file: {
          type: "file-data" as const,
          mediaType: baseMediaType(mime),
          data: bytes.toString("base64"),
          ...(filename ? { filename } : {}),
        } }
      }

      // Distinct addresses (including inline data) can verify as the same
      // original. A diagnostic always supplies its full canvas, even if an
      // ordinary read at another address was prepared first.
      const key = JSON.stringify([mime, sha256])
      const frame = frameURLs.has(value.url)
      let job = images.get(key)
      if (!job || (frame && !job.frame)) {
        job = { frame, output: encodeImage(attachment, frame) }
        images.set(key, job)
      }
      await job.output
      return { image: { key, mime, filename, safeReference, index } }
    })
    batch.signal.throwIfAborted()
    const decodedAttachmentText = verified.flatMap(item => item.text ? [item.text] : []).join("\n\n")
    const unsupportedTextRows = verified.flatMap(item => item.unsupported ? [item.unsupported] : [])
    const unsupportedText =
      unsupportedTextRows.length > 0
        ? [
            "Attachments remain tool-owned evidence because this provider transport cannot send them as typed tool results:",
            ...unsupportedTextRows,
          ].join("\n")
        : ""

    // Only input order assigns transport positions. A failed image contributes
    // zero pixels and a long one can contribute several panels.
    const attachmentParts: ToolResultAttachmentContentPart[] = []
    const imageNotes: string[] = []
    const ranges = new Map<string, string>()
    let nextImage = 1
    for (const item of verified) {
      if (item.file) attachmentParts.push(item.file)
      const attachment = item.image
      if (!attachment) continue
      const image = await images.get(attachment.key)!.output
      let range = ranges.get(attachment.key)
      if (!range) {
        const count = image.parts.length
        range = count === 0 ? "unavailable" : count === 1 ? `image ${nextImage}` : `images ${nextImage}-${nextImage + count - 1}`
        nextImage += count
        ranges.set(attachment.key, range)
        attachmentParts.push(...image.parts)
      }
      // A single image in a mixed file read still needs its verified
      // locator when a subsequent tool embeds the original.
      const ref = attachmentNameFromUrl(attachment.safeReference) ? `; ref=${attachment.safeReference}` : ""
      if (rawAttachments.length > 1 || ref || image.geometry) {
        const geometry = image.geometry ? `; ${image.geometry}` : ""
        const description = describeImage(attachment.index, attachment.filename, range + ref + geometry)
        imageNotes.push(`[model-image-input] ${description}`)
      }
      if (image.failure) {
        const source = attachment.filename ?? attachment.safeReference
        imageNotes.push(new ModelImagePreparationError(source, attachment.mime, image.failure.cause).message)
      }
    }
    const baseText =
      typeof outputObject.text === "string"
        ? outputObject.text
        : typeof outputObject.output === "string"
          ? outputObject.output
          : ""
    // The stored transcript is historical. Only add a file locator when the
    // current project reference is not already visible (e.g. after import).
    const indexes = verified.flatMap(({ indexText, safeReference }) =>
      indexText && !baseText.includes(safeReference) ? [indexText] : [],
    )
    const text = [baseText, ...indexes, decodedAttachmentText, unsupportedText, ...imageNotes]
      .filter((item) => item.length > 0)
      .join("\n\n")

    if (attachmentParts.length === 0) {
      if (text.length > 0 || mcpResult) {
        return { type: mcpResult?.is_error ? "error-text" as const : "text" as const, value: text, ...protocolOptions }
      }
      return { type: "json" as const, value: outputObject as never }
    }
    return {
      type: "content" as const,
      value: [
        ...(text.length > 0 ? [{ type: "text" as const, text }] : []),
        ...attachmentParts.map((part, index) => index === 0 && mcpResult ? { ...part, ...protocolOptions } : part),
      ],
    }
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
        const anchor = result[projectedAnchorIndex]!
        const rawDescriptorRef = anchor.info.role === "user" ? anchor.info.extra?.workerTurnDescriptor : undefined
        const descriptorRef =
          rawDescriptorRef &&
          typeof rawDescriptorRef === "object" &&
          !Array.isArray(rawDescriptorRef) &&
          typeof (rawDescriptorRef as { id?: unknown }).id === "string" &&
          typeof (rawDescriptorRef as { hash?: unknown }).hash === "string"
            ? (rawDescriptorRef as { id: string; hash: string })
            : undefined
        const { WorkerTurnDescriptor } = await import("@/agent/worker-turn-descriptor")
        const latestDescriptor = WorkerTurnDescriptor.latestForSession(anchor.info.sessionID)
        const [{ taskIDForSession }, { findDispatchLineageBySession }] = await Promise.all([
          import("@/engine/task-session-lineage"),
          import("@/engine/dispatch-lineage"),
        ])
        const taskID = taskIDForSession(anchor.info.sessionID)
        const dispatchLineage = taskID
          ? findDispatchLineageBySession({ taskID, sessionID: anchor.info.sessionID })
          : undefined
        let inheritedReference = false
        if (descriptorRef && anchor.info.copySources && !taskID && !latestDescriptor) {
          // A copied anchor remains historical through further forks of a side chat.
          const { Session } = await import(".")
          inheritedReference = (await Session.get(anchor.info.sessionID)).kind === "assistant"
        }
        const failAuthority = (message: string): never => {
          throw new Message.CompactionTaskAuthorityError({
            message,
            sessionID: anchor.info.sessionID,
            anchorMessageID: anchor.info.id,
          })
        }
        if (!inheritedReference && (descriptorRef || latestDescriptor || dispatchLineage)) {
          const currentDescriptor =
            latestDescriptor ?? failAuthority("projected worker compaction Session has no current descriptor")
          const exactDescriptorRef =
            descriptorRef ?? failAuthority("projected worker compaction anchor has no descriptor reference")
          const descriptor =
            WorkerTurnDescriptor.get({ id: exactDescriptorRef.id, sessionID: anchor.info.sessionID }) ??
            failAuthority("projected worker compaction anchor descriptor does not exist")
          if (descriptor.hash !== exactDescriptorRef.hash) {
            failAuthority("projected worker compaction anchor descriptor hash does not match")
          }
          const authority =
            descriptor.payload.dispatchTurn?.task_authority ??
            failAuthority("projected worker compaction anchor descriptor has no Task authority")
          if (authority.initial_user_message_id !== anchor.info.id) {
            failAuthority("projected worker compaction anchor does not match persisted Task authority")
          }
          const currentAuthority = currentDescriptor.payload.dispatchTurn?.task_authority
          if (!currentAuthority || JSON.stringify(currentAuthority) !== JSON.stringify(authority)) {
            failAuthority("projected worker compaction anchor Task authority does not match the latest Turn descriptor")
          }
          const controlParts = new Map(authority.initial_control_text_parts.map((item) => [item.part_id, item]))
          const actualControlTextParts = anchor.parts.filter(
            (item): item is Message.TextPart =>
              item.type === "text" && (controlParts.has(item.id) || !isHostRuntimeContextPart(item)),
          )
          if (actualControlTextParts.length !== controlParts.size) {
            failAuthority("projected worker compaction text-Part set does not match persisted authority")
          }
          const projectedParts = anchor.parts.filter((item) => {
            if (item.type !== "text") return false
            if (!controlParts.has(item.id) && isHostRuntimeContextPart(item)) return true
            const expected = controlParts.get(item.id)
            return expected?.text_sha256 === createHash("sha256").update(item.text).digest("hex")
          })
          const matchedControlCount = projectedParts.filter((item) => controlParts.has(item.id)).length
          if (matchedControlCount !== controlParts.size) {
            failAuthority("projected worker compaction control-text content does not match persisted authority")
          }
          result[projectedAnchorIndex] = { ...anchor, parts: projectedParts }
        }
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
