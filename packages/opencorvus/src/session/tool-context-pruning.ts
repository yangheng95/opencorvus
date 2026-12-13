import type { ToolResultOutput } from "@ai-sdk/provider-utils"
import z from "zod"

/**
 * Receipt versions select the exact marker bytes, so a latched receipt replays
 * the same projection across steps, turns and restarts. Version 1 is replayed
 * read-only from pre-existing receipts; new receipts use the current version.
 */
export namespace ToolContextPruning {
  export const MARKER = "\n\n[... tool result middle pruned ...]\n\n"
  export const CURRENT_VERSION = 2 as const
  export const Version = z.union([z.literal(1), z.literal(CURRENT_VERSION)])
  export type Version = z.infer<typeof Version>

  /** States what was removed and how to recover it, like Anthropic's cleared tool-result placeholder. */
  export function marker(version: Version, omittedChars: number, totalChars: number): string {
    if (version === 1) return MARKER
    return (
      `\n\n[... ${omittedChars} of ${totalChars} characters omitted from this earlier tool result to save context. ` +
      "Call the tool again, narrowing the range when possible, if the omitted content is needed. ...]\n\n"
    )
  }

  /** Character count of a pruned projection of `charsBefore` text characters. */
  export function projectedChars(policy: Policy, charsBefore: number, version: Version): number {
    const omitted = charsBefore - policy.head_chars - policy.tail_chars
    return policy.head_chars + Array.from(marker(version, omitted, charsBefore)).length + policy.tail_chars
  }

  const fields = {
    threshold_chars: z.number().int().positive(),
    head_chars: z.number().int().nonnegative(),
    tail_chars: z.number().int().nonnegative(),
  }
  const fits = (policy: z.infer<z.ZodObject<typeof fields>>) =>
    policy.head_chars + Array.from(MARKER).length + policy.tail_chars <= policy.threshold_chars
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

  export function textBlocks(output: ToolResultOutput): string[] {
    if (output.type === "text" || output.type === "error-text") return [output.value]
    if (output.type === "content") return output.value.flatMap((part) => (part.type === "text" ? [part.text] : []))
    return []
  }

  /** One budget across all text blocks. Media, structured values and transport metadata stay intact. */
  export function project(output: ToolResultOutput, policy: Policy, version: Version) {
    Policy.parse(policy)
    const charsBefore = textBlocks(output).reduce((sum, text) => sum + Array.from(text).length, 0)
    if (charsBefore <= policy.threshold_chars) return { output, charsBefore, charsAfter: charsBefore }
    const separator = marker(version, charsBefore - policy.head_chars - policy.tail_chars, charsBefore)
    let offset = 0
    let marked = false
    const tailStart = charsBefore - policy.tail_chars
    const crop = (text: string) => {
      const chars = Array.from(text)
      const clamp = (value: number) => Math.max(0, Math.min(chars.length, value - offset))
      const head = chars.slice(0, clamp(policy.head_chars)).join("")
      const tail = chars.slice(clamp(tailStart)).join("")
      const insertMarker = !marked && offset + chars.length > policy.head_chars
      marked ||= insertMarker
      offset += chars.length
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
