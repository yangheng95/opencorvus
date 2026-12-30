import { LanguageProtocol } from "../provider/protocol"
import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { SnapshotEmptyTreeError, SnapshotIntegrityError } from "@/snapshot/errors"
import { CompactionCoverage } from "./compaction-coverage"
import { MessageCopyEvidence } from "./copy-evidence"
import {
  FailureOccurrenceAnchor,
  ProcessorObservationFailure,
  ToolPersistenceConvergenceFailure,
  sameFailureOccurrence,
} from "./tool-failure-cause"
import { ModelImageInputTooLargeError } from "./model-image-input"
import { ExecutionCancellationOrigin } from "./prompt/cancellation"
import { ProcessExecutionInterruptedError as TypedProcessExecutionInterruptedError } from "./process-execution-interrupted-error"

const HabitGuardCategorySchema = z.enum([
  "habit_violation",
  "unverified_completion",
  "incomplete_request",
  "scope_violation",
])

const HabitGuardSourceSchema = z.enum(["global_memory", "global_note", "project_memory", "workspace_memory"])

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
    diagnostic: z.string().optional(),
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

export const StructuredOutputUnsupportedModelError = NamedError.create(
  "StructuredOutputUnsupportedModelError",
  z.object({
    providerID: z.string(),
    modelID: z.string(),
    message: z.string(),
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

export const Base = z.object({
  id: z.string(),
  sessionID: z.string(),
  orderKey: z.string().optional(),
  author: z.string().min(1),
  copySources: MessageCopyEvidence.Schema.optional(),
})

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
  protocol: LanguageProtocol.optional(),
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
