import type { ToolResultOutput } from "@ai-sdk/provider-utils"
import z from "zod"

/**
 * Receipt versions select the exact marker bytes, so a latched receipt replays
 * the same projection across steps, turns and restarts.
 */
export namespace ToolContextPruning {
  export const CONTROL_KIND = "observation_micro_compaction"
  export const CURRENT_VERSION = 2 as const
  export const Version = z.literal(CURRENT_VERSION)
  export type Version = z.infer<typeof Version>

  /** States what was removed and how to recover it, like Anthropic's cleared tool-result placeholder. */
  export function marker(_version: Version, omittedChars: number, totalChars: number): string {
    return (
      `\n\n[... ${omittedChars} of ${totalChars} characters omitted from this earlier tool result to save context. ` +
      "Call the tool again, narrowing the range when possible, if the omitted content is needed. ...]\n\n"
    )
  }

  /** Zero-allocation Unicode code-point count identical to `Array.from(text).length`. */
  export function countCodePoints(text: string): number {
    let count = 0
    const len = text.length
    for (let i = 0; i < len; i += 1) {
      const code = text.charCodeAt(i)
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
        const next = text.charCodeAt(i + 1)
        if (next >= 0xdc00 && next <= 0xdfff) i += 1
      }
      count += 1
    }
    return count
  }

  function codePointOffsetToUtf16Index(text: string, targetCodePoints: number): number {
    if (targetCodePoints <= 0) return 0
    let cp = 0
    const len = text.length
    let i = 0
    while (i < len && cp < targetCodePoints) {
      const code = text.charCodeAt(i)
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
        const next = text.charCodeAt(i + 1)
        if (next >= 0xdc00 && next <= 0xdfff) i += 2
        else i += 1
      } else {
        i += 1
      }
      cp += 1
    }
    return i
  }

  /** Zero-allocation code-point slice identical to `Array.from(text).slice(start, end).join("")`. */
  export function sliceCodePoints(text: string, start: number, end?: number): string {
    const clampedStart = Math.max(0, start)
    if (end !== undefined && end <= clampedStart) return ""
    const startIdx = codePointOffsetToUtf16Index(text, clampedStart)
    if (end === undefined) return startIdx === 0 ? text : text.slice(startIdx)
    const endIdx = codePointOffsetToUtf16Index(text, end)
    return text.slice(startIdx, endIdx)
  }

  const MIN_MARKER_CHARS = countCodePoints(marker(CURRENT_VERSION, 1, 1))

  /** Character count of a pruned projection of `charsBefore` text characters. */
  export function projectedChars(policy: Policy, charsBefore: number, version: Version): number {
    const omitted = charsBefore - policy.head_chars - policy.tail_chars
    return policy.head_chars + countCodePoints(marker(version, omitted, charsBefore)) + policy.tail_chars
  }

  const fields = {
    threshold_chars: z.number().int().positive(),
    head_chars: z.number().int().nonnegative(),
    tail_chars: z.number().int().nonnegative(),
  }
  const fits = (policy: z.infer<z.ZodObject<typeof fields>>) =>
    policy.head_chars + MIN_MARKER_CHARS + policy.tail_chars <= policy.threshold_chars
  const constraint = { message: "head_chars + marker + tail_chars must fit threshold_chars" }
  export const Policy = z.object(fields).strict().refine(fits, constraint)
  export type Policy = z.infer<typeof Policy>
  export const Decision = z
    .object({
      version: Version,
      actor: z.literal("orchestrator"),
      policy: Policy,
      providerID: z.string().min(1),
      modelID: z.string().min(1),
      charsBefore: z.number().int().positive(),
      charsAfter: z.number().int().positive(),
      timeCreated: z.number().int().nonnegative(),
    })
    .strict()
    .refine(
      (value) =>
        value.charsBefore > value.policy.threshold_chars &&
        value.charsAfter === projectedChars(value.policy, value.charsBefore, value.version) &&
        value.charsAfter < value.charsBefore,
      { message: "Tool context pruning counts must describe the accepted policy" },
    )
  export type Decision = z.infer<typeof Decision>
  export const Receipt = Decision.safeExtend({
    sourceMessageID: z.string().min(1),
    promptGeneration: z.string().min(1),
  }).meta({ ref: "ToolContextPruningReceipt" })
  export type Receipt = z.infer<typeof Receipt>

  export function* validReceipts(raw: unknown) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return
    for (const [partID, candidate] of Object.entries(raw)) {
      const parsed = Receipt.safeParse(candidate)
      if (parsed.success) yield [partID, parsed.data] as const
    }
  }

  export function* copiedReceipts(
    raw: unknown,
    messageIDs: ReadonlyMap<string, string>,
    partIDs: ReadonlyMap<string, string>,
  ) {
    for (const [id, receipt] of validReceipts(raw)) {
      const partID = partIDs.get(id)
      const sourceMessageID = messageIDs.get(receipt.sourceMessageID)
      if (partID && sourceMessageID) yield [partID, { ...receipt, sourceMessageID }] as const
    }
  }

  export function textBlocks(output: ToolResultOutput): string[] {
    if (output.type === "text" || output.type === "error-text") return [output.value]
    if (output.type === "content") return output.value.flatMap((part) => (part.type === "text" ? [part.text] : []))
    return []
  }

  /** One budget across all text blocks. Media, structured values and transport metadata stay intact. */
  export function project(output: ToolResultOutput, policy: Policy, version: Version) {
    Policy.parse(policy)
    const charsBefore = textBlocks(output).reduce((sum, text) => sum + countCodePoints(text), 0)
    if (charsBefore <= policy.threshold_chars) return { output, charsBefore, charsAfter: charsBefore }
    const separator = marker(version, charsBefore - policy.head_chars - policy.tail_chars, charsBefore)
    let offset = 0
    let marked = false
    const tailStart = charsBefore - policy.tail_chars
    const crop = (text: string) => {
      const charCount = countCodePoints(text)
      const clamp = (value: number) => Math.max(0, Math.min(charCount, value - offset))
      const headCount = clamp(policy.head_chars)
      const tailOffset = clamp(tailStart)
      const head = headCount <= 0 ? "" : headCount >= charCount ? text : sliceCodePoints(text, 0, headCount)
      const tail = tailOffset >= charCount ? "" : tailOffset <= 0 ? text : sliceCodePoints(text, tailOffset)
      const insertMarker = !marked && offset + charCount > policy.head_chars
      marked ||= insertMarker
      offset += charCount
      return head + (insertMarker ? separator : "") + tail
    }
    const projected: ToolResultOutput =
      output.type === "text" || output.type === "error-text"
        ? { ...output, value: crop(output.value) }
        : output.type === "content"
          ? {
              ...output,
              value: output.value.flatMap<(typeof output.value)[number]>((part) => {
                if (part.type !== "text") return [part]
                const text = crop(part.text)
                return text ? [{ ...part, text }] : []
              }),
            }
          : output
    return {
      output: projected,
      charsBefore,
      charsAfter: projectedChars(policy, charsBefore, version),
    }
  }
}
