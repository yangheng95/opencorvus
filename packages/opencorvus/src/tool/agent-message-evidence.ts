import { ProviderError } from "@/provider/error"
import { sliceUtf16, splitsSurrogatePair } from "@/util/utf8"
import { createHash } from "node:crypto"
import z from "zod"
import { numericInput } from "@opencorvus-ai/util/fn"

export const CAUSAL_PART_INVENTORY_LIMIT_PER_SOURCE = 16
const TOOL_INPUT_PREVIEW_CHARS = 240
const CAUSAL_PART_REFERENCE_PREVIEW_CHARS = 160
export const CAUSAL_PART_REFERENCE_INDEX_MAX_CHARS = 40_000
export const EVIDENCE_OUTPUT_DEFAULT_CHARS = 8_000
export const EVIDENCE_OUTPUT_MAX_CHARS_PER_CALL = 30_000
export const EVIDENCE_SOURCE_LIMIT = 8
const EVIDENCE_READS_DESCRIPTION = `Optional exact visible text, Tool input, output, or failure chunks from the selected sources' causal Part inventory in this or an earlier call. Use field='text' for a text Part, including narration in earlier assistant Messages. Keep sources anchored to the settled final; earlier message_id values are chunk targets, not dispatch_result anchors. Copy returned message_id and part_id values exactly. Each omitted limit requests ${EVIDENCE_OUTPUT_DEFAULT_CHARS} characters, even for a short field. The sum of every effective limit in one call must be at most ${EVIDENCE_OUTPUT_MAX_CHARS_PER_CALL} characters. At most ${Math.floor(EVIDENCE_OUTPUT_MAX_CHARS_PER_CALL / EVIDENCE_OUTPUT_DEFAULT_CHARS)} reads fit with all limits omitted. For 4–8 reads, explicitly allocate limits within that total; eight reads can each request ${Math.floor(EVIDENCE_OUTPUT_MAX_CHARS_PER_CALL / 8)} characters. Follow next_offset until null.`

export const EvidenceSource = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("dispatch_result"), message_id: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("dispatch_origin"), dispatch_id: z.string().min(1) }).strict(),
])
export type EvidenceSource = z.infer<typeof EvidenceSource>
export function sourceKey(source: EvidenceSource) {
  return source.kind === "dispatch_result" ? `result:${source.message_id}` : `origin:${source.dispatch_id}`
}
const Sources = z
  .array(EvidenceSource)
  .min(1)
  .max(EVIDENCE_SOURCE_LIMIT)
  .superRefine((sources, context) => {
    const seen = new Set<string>()
    sources.forEach((source, index) => {
      const key = sourceKey(source)
      if (seen.has(key)) context.addIssue({ code: "custom", path: [index], message: "Evidence sources must be unique" })
      seen.add(key)
    })
  })
const InventoryCursor = z
  .object({ source: EvidenceSource, before_message_id: z.string().min(1), before_part_id: z.string().min(1) })
  .strict()

export class TaskEvidenceSourceError extends Error {
  readonly code = "TASK_EVIDENCE_SOURCE_INVALID"
  constructor(detail: string) {
    super(detail)
    this.name = "TaskEvidenceSourceError"
  }
}

export const EvidenceRead = z
  .object({
    message_id: z.string().min(1),
    part_id: z.string().min(1),
    field: z.enum(["text", "input", "output", "failure"]),
    offset: numericInput(z.number().int().min(0).default(0)),
    limit: numericInput(
      z.number().int().min(1).max(EVIDENCE_OUTPUT_MAX_CHARS_PER_CALL).default(EVIDENCE_OUTPUT_DEFAULT_CHARS),
    )
      .describe(
        `Requested character budget for this chunk; omission consumes ${EVIDENCE_OUTPUT_DEFAULT_CHARS} of the ${EVIDENCE_OUTPUT_MAX_CHARS_PER_CALL}-character aggregate call budget.`,
      ),
  })
  .strict()

export function safeInputPreview(input: unknown, limit = TOOL_INPUT_PREVIEW_CHARS) {
  const serialized = JSON.stringify(input) ?? "null"
  const redacted = JSON.stringify(ProviderError.redactSensitiveProviderValue(input)) ?? "null"
  return {
    input_preview: sliceUtf16(redacted, 0, limit),
    input_chars: serialized.length,
    input_preview_truncated: redacted.length > limit,
  }
}

export type CausalToolFact = {
  part_id: string
  part_type: "tool"
  call_id: string
  tool_name: string
  status: string
  input_preview: string
  input_chars: number
  input_preview_truncated: boolean
  stored_output_chars?: number
}

type CausalTextFact = {
  part_id: string
  part_type: "text"
  text_preview: string
  text_chars: number
  text_preview_truncated: boolean
}
export type CausalPartFact = CausalToolFact | CausalTextFact
export type CausalPartReference = { source: EvidenceSource; message_id: string } & (
  | Omit<CausalToolFact, "call_id" | "input_chars" | "stored_output_chars">
  | CausalTextFact
)

export function projectEvidenceText(raw: string, limit = TOOL_INPUT_PREVIEW_CHARS) {
  const text = ProviderError.redactSensitiveProviderPayload(raw)
  return {
    text,
    preview: {
      text_preview: sliceUtf16(text, 0, limit),
      text_chars: text.length,
      text_preview_truncated: text.length > limit,
    },
  }
}

export function causalPartReference(source: EvidenceSource, messageID: string, fact: CausalPartFact): CausalPartReference {
  if (fact.part_type === "text")
    return {
      ...fact,
      source,
      message_id: messageID,
      text_preview: sliceUtf16(fact.text_preview, 0, CAUSAL_PART_REFERENCE_PREVIEW_CHARS),
      text_preview_truncated:
        fact.text_preview_truncated || fact.text_preview.length > CAUSAL_PART_REFERENCE_PREVIEW_CHARS,
    }
  return {
    source,
    message_id: messageID,
    part_id: fact.part_id,
    part_type: "tool",
    tool_name: fact.tool_name,
    status: fact.status,
    input_preview: sliceUtf16(fact.input_preview, 0, CAUSAL_PART_REFERENCE_PREVIEW_CHARS),
    input_preview_truncated:
      fact.input_preview_truncated || fact.input_preview.length > CAUSAL_PART_REFERENCE_PREVIEW_CHARS,
  }
}

export function causalInventoryPage<T extends { message_id: string; part_id: string }>(
  entries: T[],
  before?: { message_id: string; part_id: string },
) {
  const beforeIndex = before
    ? entries.findIndex((entry) => entry.message_id === before.message_id && entry.part_id === before.part_id)
    : entries.length
  if (beforeIndex < 0) throw new TaskEvidenceSourceError("Inventory cursor is not a causal Part of the selected source")
  const start = Math.max(0, beforeIndex - CAUSAL_PART_INVENTORY_LIMIT_PER_SOURCE)
  const page = entries.slice(start, beforeIndex)
  const first = page[0]
  return {
    page,
    next_before:
      start > 0 && first
        ? { before_message_id: first.message_id, before_part_id: first.part_id }
        : null,
  }
}

export function evidenceOutputChunk(output: string, offset: number, limit: number) {
  const text = ProviderError.redactSensitiveProviderPayload(output)
  return redactedChunk({ text, redacted: text !== output }, offset, limit)
}

export function redactedChunk({ text: safeOutput, redacted }: { text: string; redacted: boolean }, offset: number, limit: number) {
  if (offset > safeOutput.length) {
    throw new Error(`Evidence output offset ${offset} exceeds ${safeOutput.length} characters`)
  }
  if (splitsSurrogatePair(safeOutput, offset)) {
    throw new RangeError(`Evidence offset ${offset} splits a Unicode character. Resume at offset ${offset - 1}.`)
  }
  const content = sliceUtf16(safeOutput, offset, offset + limit)
  if (!content && offset < safeOutput.length) {
    throw new RangeError(`Evidence limit ${limit} cannot fit the character at offset ${offset}. Use at least 2.`)
  }
  const end = offset + content.length
  return {
    redacted,
    total_chars: safeOutput.length,
    sha256: createHash("sha256").update(safeOutput).digest("hex"),
    offset,
    end,
    next_offset: end < safeOutput.length ? end : null,
    content,
  }
}

const DIGEST_TEXT_MAX_CHARS = 1_600
const DIGEST_TEXT_HEAD_CHARS = 1_100
const DIGEST_TEXT_TAIL_CHARS = 450

export function compactDigestText(fullText: string): {
  text: string
  total_chars: number
  truncated: boolean
} {
  if (fullText.length <= DIGEST_TEXT_MAX_CHARS) {
    return { text: fullText, total_chars: fullText.length, truncated: false }
  }
  const head = sliceUtf16(fullText, 0, DIGEST_TEXT_HEAD_CHARS)
  const tail = sliceUtf16(fullText, fullText.length - DIGEST_TEXT_TAIL_CHARS)
  const omitted = fullText.length - head.length - tail.length
  return {
    text: `${head}\n\n[${omitted} UTF-16 units omitted]\n\n${tail}`,
    total_chars: fullText.length,
    truncated: true,
  }
}

export const ReadAgentMessageTestHooks = Object.freeze({
  safeInputPreview,
  projectEvidenceText,
  compactDigestText,
  causalInventoryPage,
  evidenceOutputChunk,
  causalPartInventoryLimitPerSource: CAUSAL_PART_INVENTORY_LIMIT_PER_SOURCE,
  evidenceOutputDefaultChars: EVIDENCE_OUTPUT_DEFAULT_CHARS,
  evidenceOutputMaxCharsPerCall: EVIDENCE_OUTPUT_MAX_CHARS_PER_CALL,
  evidenceReadsDescription: EVIDENCE_READS_DESCRIPTION,
})

export const ReadAgentMessageInputSchema = z
  .object({
    sources: Sources.describe(
      "One to eight ordered Task evidence sources: an exact physically settled worker final report or the root Tool facts preceding an exact dispatch.",
    ),
    mode: z
      .enum(["full", "digest", "reads_only"])
      .optional()
      .describe(
        `'digest' returns report text (up to ${DIGEST_TEXT_MAX_CHARS} UTF-16 units including the omission marker), Part IDs and tool summaries. 'reads_only' returns origins and requested chunks. 'full' (default) returns reports and paged inventories. Its compact reference array is included when its JSON fits ${CAUSAL_PART_REFERENCE_INDEX_MAX_CHARS} UTF-16 units.`,
      ),
    inventory_before: z
      .array(InventoryCursor)
      .max(8)
      .superRefine((cursors, context) => {
        const seen = new Set<string>()
        cursors.forEach((cursor, index) => {
          if (seen.has(sourceKey(cursor.source))) {
            context.addIssue({
              code: "custom",
              path: [index, "source"],
              message: "Each source may have only one inventory cursor",
            })
          }
          seen.add(sourceKey(cursor.source))
        })
      })
      .optional()
      .describe("Optional older-page cursors returned by a prior causal Part Message inventory."),
    evidence_reads: z
      .array(EvidenceRead)
      .max(8)
      .superRefine((reads, context) => {
        const seen = new Set<string>()
        reads.forEach((read, index) => {
          const identity = `${read.message_id}\0${read.part_id}\0${read.field}\0${read.offset}`
          if (seen.has(identity)) {
            context.addIssue({ code: "custom", path: [index], message: "Evidence reads must be unique" })
          }
          seen.add(identity)
        })
        const requestedChars = reads.reduce((total, read) => total + read.limit, 0)
        if (requestedChars > EVIDENCE_OUTPUT_MAX_CHARS_PER_CALL) {
          context.addIssue({
            code: "custom",
            message: `Evidence reads requested ${requestedChars} characters; the aggregate maximum is ${EVIDENCE_OUTPUT_MAX_CHARS_PER_CALL}. Each omitted limit requests ${EVIDENCE_OUTPUT_DEFAULT_CHARS}; explicitly allocate per-read limits within the aggregate budget.`,
            params: {
              requested_total: requestedChars,
              default_limit: EVIDENCE_OUTPUT_DEFAULT_CHARS,
              max_total: EVIDENCE_OUTPUT_MAX_CHARS_PER_CALL,
            },
          })
        }
      })
      .optional()
      .describe(EVIDENCE_READS_DESCRIPTION),
  })
  .strict()

export const READ_AGENT_MESSAGE_DESCRIPTION =
  "Read exact Task participant evidence. sources accepts {kind:'dispatch_result',message_id} for exact physically settled worker final reports, " +
  "or {kind:'dispatch_origin',dispatch_id} for the root's completed Tool facts strictly before that dispatch's Provider step. " +
  "Use current_dispatch_id from your real dispatch context for root evidence. Discover other exact dispatch/result identities in Task dispatch facts. " +
  "Use 'digest' to inspect settlements, 'reads_only' with evidence_reads for exact fields or excerpts, and 'full' for complete reports and paged evidence. Sensitive fields are redacted before excerpts and offsets are computed. " +
  "Origin facts are historical observations, not a final report or proof of current state. Same-step calls and outcomes at/after the boundary are outside that source; absence does not prove an operation never occurred. " +
  "The full result includes a compact redacted causal Part index plus pages of at most 16 Parts per source. Worker result sources include that worker's visible text and Tool facts from the exact accepted input occurrence through the final; intermediate prose remains attributed to its original Message and is not a final decision. Root origin sources contain only the bounded Tool facts. part_type distinguishes text from Tool Parts. If complete=false, follow the exact inventory_next_before Message/Part cursors. " +
  EVIDENCE_READS_DESCRIPTION +
  " " +
  "Offsets and limits count UTF-16 code units. A page may be shorter to keep a Unicode character intact."
