import type { ToolResultOutput } from "@ai-sdk/provider-utils"
import z from "zod"

/** Version 1 is replayed from immutable receipts; changing its marker changes that contract. */
export namespace ToolContextPruning {
  export const MARKER = "\n\n[... tool result middle pruned ...]\n\n"
  const DEFAULTS = { threshold_chars: 8192, head_chars: 4096, tail_chars: 1024 } as const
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
  export const Config = z
    .object(fields)
    .partial()
    .strict()
    .refine((value) => fits(resolve(value)), constraint)
  export function resolve(value?: Partial<Policy>): Policy {
    return {
      threshold_chars: value?.threshold_chars ?? DEFAULTS.threshold_chars,
      head_chars: value?.head_chars ?? DEFAULTS.head_chars,
      tail_chars: value?.tail_chars ?? DEFAULTS.tail_chars,
    }
  }
  export const Decision = z
    .object({
      version: z.literal(1),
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
        value.charsAfter === value.policy.head_chars + Array.from(MARKER).length + value.policy.tail_chars,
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
  export function project(output: ToolResultOutput, policy: Policy) {
    Policy.parse(policy)
    const charsBefore = textBlocks(output).reduce((sum, text) => sum + Array.from(text).length, 0)
    if (charsBefore <= policy.threshold_chars) return { output, charsBefore, charsAfter: charsBefore }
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
      return head + (insertMarker ? MARKER : "") + tail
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
      charsAfter: policy.head_chars + Array.from(MARKER).length + policy.tail_chars,
    }
  }
}
