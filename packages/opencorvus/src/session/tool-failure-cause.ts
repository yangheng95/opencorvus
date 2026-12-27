import z from "zod"
import { redactInlinePayloads } from "@/util/inline-base64"
import { redactToolDiagnosticValue, toolFailureText } from "@/tool/diagnostic-value"
import { LIVE_OUTPUT_PREVIEW_BYTES, liveOutputPreview } from "@/tool/live-metadata-sink"
import { recordedFileChanges } from "./attachment-index"
import type { Message } from "./message"
import { isRecord } from "@opencorvus-ai/util/is-record"
import { NamedError } from "@opencorvus-ai/util/error"
import { TextDecodingError } from "@opencorvus-ai/util/text-decoding"
import {
  ToolFailureCause as SharedToolFailureCause,
  ToolFailureClassification as SharedToolFailureClassification,
  renderToolFailureCause,
  toolExecutionStatus,
  type ConversationToolFileChange,
  type ToolFailureCause as SharedToolFailureCauseType,
  type ToolFailureClassification as SharedToolFailureClassificationType,
} from "@opencorvus-ai/transport-protocol"

export const ToolFailureClassification = SharedToolFailureClassification
export type ToolFailureClassification = SharedToolFailureClassificationType
export const ToolFailureCause = SharedToolFailureCause
export type ToolFailureCause = SharedToolFailureCauseType
export { renderToolFailureCause }

type FailedCall = Pick<Message.ToolPart, "id" | "messageID" | "tool">

export function toolFailureModelText(
  part: FailedCall,
  state: Message.ToolStateError,
  changes: readonly ConversationToolFileChange[] | undefined,
): string {
  const sections = [renderToolFailureCause(state.failure)]
  if (changes?.length) {
    const receipt = recordedFileChanges(part, state, changes, LIVE_OUTPUT_PREVIEW_BYTES)
    sections.push(`Recorded file changes before this error (historical)\n${JSON.stringify(receipt)}`)
  }
  if ((part.tool === "bash" || part.tool === "run_script") && toolExecutionStatus(state, part.tool) === "cancelled") {
    const output = state.metadata?.output
    if (typeof output === "string" && output.trim()) {
      sections.push(`Recorded output before cancellation (partial):\n${liveOutputPreview(redactInlinePayloads(output))}`)
    }
  }
  return sections.join("\n\n")
}

export const FailureOccurrenceAnchor = z
  .object({
    session_id: z.string().min(1),
    assistant_message_id: z.string().min(1),
    error_name: z.string().min(1),
  })
  .strict()

export type FailureOccurrenceAnchor = z.infer<typeof FailureOccurrenceAnchor>

export const ToolPersistenceConvergenceFailure = z
  .object({
    failure_occurrence: FailureOccurrenceAnchor,
    unconverged_part_ids: z.array(z.string().min(1)),
    write_errors: z.array(
      z
        .object({
          part_id: z.string().min(1),
          message: z.string().min(1),
        })
        .strict(),
    ),
    inspection_error: z.string().min(1).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.unconverged_part_ids.length > 0 || value.write_errors.length > 0 || value.inspection_error) return
    ctx.addIssue({
      code: "custom",
      message: "Tool convergence failure requires a physical or observation failure",
    })
  })

export type ToolPersistenceConvergenceFailure = z.infer<typeof ToolPersistenceConvergenceFailure>

export const ProcessorObservationFailure = z
  .object({
    phase: z.literal("snapshot_patch"),
    message: z.string().min(1),
  })
  .strict()

export type ProcessorObservationFailure = z.infer<typeof ProcessorObservationFailure>

export function failureOccurrenceAnchor(input: {
  sessionID: string
  assistantMessageID: string
  error: NonNullable<Message.Assistant["error"]>
}): FailureOccurrenceAnchor {
  return FailureOccurrenceAnchor.parse({
    session_id: input.sessionID,
    assistant_message_id: input.assistantMessageID,
    error_name: input.error.name,
  })
}

export function sameFailureOccurrence(left: FailureOccurrenceAnchor, right: FailureOccurrenceAnchor): boolean {
  return (
    left.session_id === right.session_id &&
    left.assistant_message_id === right.assistant_message_id &&
    left.error_name === right.error_name
  )
}

function failureMessage(message: unknown, name: string) {
  return redactInlinePayloads(typeof message === "string" && message.length > 0 ? message : name)
}

export function toolFailureCauseFromMessageError(input: {
  error: NonNullable<Message.Assistant["error"]>
  occurrence: FailureOccurrenceAnchor
  originSite: string
  classification: ToolFailureClassification
  data?: Record<string, unknown>
}): ToolFailureCause {
  const { message, ...canonicalMetadata } = input.error.data
  return ToolFailureCause.parse({
    kind: input.error.name,
    name: input.error.name,
    message: failureMessage(message, input.error.name),
    originSite: input.originSite,
    classification: input.classification,
    data: redactToolDiagnosticValue({
      ...(input.data ?? {}),
      ...(Object.keys(canonicalMetadata).length > 0 ? { canonical_error_metadata: canonicalMetadata } : {}),
      failure_occurrence: input.occurrence,
    }),
  })
}

export function toolFailureCauseFromUnknown(input: {
  error: unknown
  originSite: string
  classification: ToolFailureClassification
  kind?: string
  data?: Record<string, unknown>
}): ToolFailureCause {
  const { error, classification, originSite } = input
  if (error && typeof error === "object" && !(error instanceof Error)) {
    const parsed = ToolFailureCause.safeParse(error)
    if (parsed.success) {
      return {
        ...parsed.data,
        message: redactInlinePayloads(parsed.data.message),
        ...(parsed.data.data ? { data: redactToolDiagnosticValue(parsed.data.data) } : {}),
      }
    }
  }

  const details =
    error instanceof NamedError
      ? error.toObject().data
      : error instanceof TextDecodingError
        ? { code: error.code, encoding: error.encoding }
        : undefined
  const { message: _message, ...metadata } = isRecord(details) ? details : {}
  const data = Object.keys(metadata).length ? { ...input.data, canonical_error_metadata: metadata } : input.data
  const name = error instanceof Error ? error.name || classification : typeof error === "string" ? classification : "NonError"
  return {
    kind: input.kind ?? classification,
    name,
    message: failureMessage(toolFailureText(error), name),
    originSite,
    classification,
    ...(data ? { data: redactToolDiagnosticValue(data) } : {}),
  }
}
