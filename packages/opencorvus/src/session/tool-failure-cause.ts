import z from "zod"
import { redactInlinePayloads } from "@/util/inline-base64"
import {
  formatNestedHookModifiedInputs,
  redactToolDiagnosticValue,
  toolFailureText,
  type NestedHookModifiedInputReceipt,
} from "@/tool/diagnostic-value"
import { LIVE_OUTPUT_PREVIEW_BYTES, liveOutputPreview } from "@/tool/live-metadata-sink"
import { decodeUtf8Prefix, sliceUtf16 } from "@/util/utf8"
import { toolOutputRecoveryHint } from "./tool-output-authority"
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

export const TOOL_FAILURE_MODEL_MAX_BYTES = 8 * 1024
export const TOOL_FAILURE_MODEL_MAX_LINES = 120

type FailedCall = Pick<Message.ToolPart, "id" | "messageID" | "tool">

function collapseRepeatedFailureLines(text: string): string {
  const lines = text.split("\n")
  if (lines.length < 6) return text
  const out: string[] = []
  let i = 0
  while (i < lines.length) {
    let matchedPeriod = 0
    let matchedRepeats = 1
    const maxPeriod = Math.min(8, Math.floor((lines.length - i) / 3))
    for (let period = 1; period <= maxPeriod; period++) {
      let repeats = 1
      while (i + (repeats + 1) * period <= lines.length) {
        let same = true
        for (let offset = 0; offset < period; offset++) {
          if (lines[i + offset] !== lines[i + repeats * period + offset]) {
            same = false
            break
          }
        }
        if (!same) break
        repeats++
      }
      if (repeats >= 3) {
        matchedPeriod = period
        matchedRepeats = repeats
        break
      }
    }
    if (matchedPeriod > 0) {
      const keepCycles = 2
      for (let cycle = 0; cycle < keepCycles; cycle++) {
        for (let offset = 0; offset < matchedPeriod; offset++) {
          out.push(lines[i + cycle * matchedPeriod + offset]!)
        }
      }
      const omittedRepeats = matchedRepeats - keepCycles
      out.push(
        matchedPeriod === 1
          ? `... (${omittedRepeats} repeated identical lines omitted) ...`
          : `... (${omittedRepeats} repeated ${matchedPeriod}-line stack cycles omitted) ...`,
      )
      i += matchedRepeats * matchedPeriod
      continue
    }
    out.push(lines[i]!)
    i++
  }
  return out.join("\n")
}

function decodeUtf8Suffix(encoded: Buffer, budget: number): string {
  if (budget <= 0) return ""
  if (encoded.length <= budget) return encoded.toString("utf8")
  let start = encoded.length - budget
  while (start < encoded.length && (encoded[start]! & 0xc0) === 0x80) start++
  return encoded.subarray(start).toString("utf8")
}

function previewFailureWindow(lines: readonly string[], direction: "head" | "tail", maxLines: number, maxBytes: number) {
  const head = direction === "head"
  const out: string[] = []
  let bytes = 0
  for (let i = 0; i < Math.min(lines.length, maxLines); i++) {
    const line = lines[head ? i : lines.length - 1 - i]!
    const separator = i === 0 ? 0 : 1
    const remaining = maxBytes - bytes - separator
    const size = line.length > remaining ? line.length : Buffer.byteLength(line)
    if (size <= remaining) {
      out.push(line)
      bytes += separator + size
      continue
    }
    if (remaining <= 0) break
    const edge = head ? sliceUtf16(line, 0, remaining) : sliceUtf16(line, line.length - remaining)
    const encoded = Buffer.from(edge)
    const fragment = head ? decodeUtf8Prefix(encoded, remaining) : decodeUtf8Suffix(encoded, remaining)
    if (fragment) {
      out.push(fragment)
      bytes += separator + Buffer.byteLength(fragment)
    }
    break
  }
  if (!head) out.reverse()
  return { text: out.join("\n"), count: out.length, bytes }
}

function boundToolFailureCauseText(raw: string, outputPath?: string): string {
  const collapsed = collapseRepeatedFailureLines(raw)
  const totalBytes = Buffer.byteLength(collapsed)
  const lines = collapsed.split("\n")
  if (totalBytes <= TOOL_FAILURE_MODEL_MAX_BYTES && lines.length <= TOOL_FAILURE_MODEL_MAX_LINES) {
    return collapsed
  }
  const headByteBudget = Math.floor(TOOL_FAILURE_MODEL_MAX_BYTES * 0.4)
  const headLineBudget = Math.max(1, Math.floor(TOOL_FAILURE_MODEL_MAX_LINES * 0.4))
  const headLimit = lines.length === 1 ? 1 : Math.min(headLineBudget, lines.length - 1)
  const head = previewFailureWindow(lines, "head", headLimit, headByteBudget)
  const tail = previewFailureWindow(
    lines,
    "tail",
    Math.max(1, TOOL_FAILURE_MODEL_MAX_LINES - head.count),
    TOOL_FAILURE_MODEL_MAX_BYTES - head.bytes,
  )
  const omittedBytes = Math.max(0, totalBytes - Buffer.byteLength(head.text) - Buffer.byteLength(tail.text))
  const omittedLines = Math.max(0, lines.length - Math.min(lines.length, head.count + tail.count))
  const notice = `...truncated (${omittedBytes} bytes / ${omittedLines} lines omitted from ${totalBytes} bytes / ${lines.length} lines)...`
  const bounded = [head.text, notice, tail.text].filter((section) => section.length > 0).join("\n\n")
  return outputPath ? `${bounded}\n\n${toolOutputRecoveryHint(outputPath)}` : bounded
}

function nestedHookRewritesFromMetadata(metadata: Record<string, unknown> | undefined): NestedHookModifiedInputReceipt[] {
  const raw = metadata?.nestedHookModifiedInputs
  if (!Array.isArray(raw)) return []
  return raw.filter((item): item is NestedHookModifiedInputReceipt => {
    if (!isRecord(item)) return false
    return (
      typeof item.rpcIndex === "number" &&
      typeof item.tool === "string" &&
      Array.isArray(item.modifiedKeys) &&
      item.modifiedKeys.every((key) => typeof key === "string") &&
      isRecord(item.effectiveInput)
    )
  })
}

export function toolFailureModelText(
  part: FailedCall,
  state: Message.ToolStateError,
  changes: readonly ConversationToolFileChange[] | undefined,
): string {
  const outputPath = typeof state.metadata?.outputPath === "string" && state.metadata.outputPath.trim()
    ? state.metadata.outputPath
    : undefined
  const sections = [boundToolFailureCauseText(renderToolFailureCause(state.failure), outputPath)]
  if (changes?.length) {
    const receipt = recordedFileChanges(part, state, changes, LIVE_OUTPUT_PREVIEW_BYTES)
    sections.push(`Recorded file changes before this error (historical)\n${JSON.stringify(receipt)}`)
  }
  if (part.tool === "run_script") {
    const rewrites = nestedHookRewritesFromMetadata(state.metadata)
    if (rewrites.length > 0) {
      sections.push(formatNestedHookModifiedInputs(rewrites))
    }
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

  const hookProjected =
    error instanceof Error &&
    error.name === "DeclarativeHookBlockedError" &&
    "toObject" in error &&
    typeof (error as { toObject?: unknown }).toObject === "function"
      ? (error as { toObject: () => { data: { message: string; [key: string]: unknown } } }).toObject()
      : undefined
  const details =
    hookProjected
      ? hookProjected.data
      : error instanceof NamedError
        ? error.toObject().data
        : error instanceof TextDecodingError
          ? { code: error.code, encoding: error.encoding }
          : undefined
  const { message: _message, ...metadata } = isRecord(details) ? details : {}
  const data = Object.keys(metadata).length ? { ...input.data, canonical_error_metadata: metadata } : input.data
  const name = error instanceof Error ? error.name || classification : typeof error === "string" ? classification : "NonError"
  const rawMessage = hookProjected ? hookProjected.data.message : toolFailureText(error)
  return {
    kind: input.kind ?? classification,
    name,
    message: failureMessage(rawMessage, name),
    originSite,
    classification,
    ...(data ? { data: redactToolDiagnosticValue(data) } : {}),
  }
}
