import z from "zod"
import { Identifier } from "../../id/id"
import { Message } from "../message"
import { isWellFormedUnicode, LONE_SURROGATE_MESSAGE } from "@/util/unicode-schema"

export const PromptInput = z
  .object({
    sessionID: Identifier.schema("session"),
    messageID: Identifier.schema("message").optional(),
    model: z
      .object({
        providerID: z.string(),
        modelID: z.string(),
      })
      .optional(),
    agent: z.string().optional(),
    author: z.string().min(1),
    noReply: z.boolean().optional(),
    tools: z.record(z.string(), z.boolean()).optional(),
    includeMcpTools: z.boolean().optional(),
    format: Message.Format.optional(),
    variant: z.string().trim().min(1).nullable().optional(),
    extra: z.record(z.string(), z.any()).optional(),
    byteMaterializationProjectID: z.string().min(1).optional(),
    parts: z.array(
      z.discriminatedUnion("type", [
        Message.TextPart.omit({
          messageID: true,
          sessionID: true,
        })
          .partial({
            id: true,
          })
          .meta({
            ref: "TextPartInput",
          }),
        Message.FilePart.omit({
          messageID: true,
          sessionID: true,
        })
          .partial({
            id: true,
          })
          .meta({
            ref: "FilePartInput",
          }),
      ]),
    ).superRefine((parts, ctx) => {
      Message.checkPartIdentities(parts, ctx)
      for (let i = 0; i < parts.length; i += 1) {
        const part = parts[i]!
        if (part.type === "text") {
          if (!isWellFormedUnicode(part.text)) {
            ctx.addIssue({ code: "custom", path: [i, "text"], message: LONE_SURROGATE_MESSAGE })
          }
          continue
        }
        if (!isWellFormedUnicode(part.url)) {
          ctx.addIssue({ code: "custom", path: [i, "url"], message: LONE_SURROGATE_MESSAGE })
        }
        if (part.filename !== undefined && !isWellFormedUnicode(part.filename)) {
          ctx.addIssue({ code: "custom", path: [i, "filename"], message: LONE_SURROGATE_MESSAGE })
        }
        if (!isWellFormedUnicode(part.mime)) {
          ctx.addIssue({ code: "custom", path: [i, "mime"], message: LONE_SURROGATE_MESSAGE })
        }
      }
    }),
  })
  .strict()
export type PromptInput = z.infer<typeof PromptInput>
export type PromptPartInput = PromptInput["parts"][number]

/** True when a user submission carries at least one non-text part (file) or non-whitespace text. */
export function hasMeaningfulPromptParts(parts: readonly PromptPartInput[]): boolean {
  return parts.some((part) => part.type !== "text" || part.text.trim().length > 0)
}

export function checkPublicPromptParts(parts: readonly PromptPartInput[], ctx: z.RefinementCtx): void {
  if (parts.length === 0) {
    ctx.addIssue({
      code: "custom",
      path: ["parts"],
      message: "Message parts must contain at least one item.",
    })
    return
  }
  if (!hasMeaningfulPromptParts(parts)) {
    ctx.addIssue({
      code: "custom",
      path: ["parts"],
      message: "Message parts must include non-whitespace text or a file part.",
    })
  }
}
