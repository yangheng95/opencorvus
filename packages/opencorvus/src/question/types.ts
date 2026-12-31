import z from "zod"
import { QuestionAnswerSchema } from "@opencorvus-ai/transport-protocol"
import { Identifier } from "@/id/id"

export const QUESTION_UNAVAILABLE = "QuestionUnavailableError"

/**
 * Pure zod schemas for question data shapes — extracted from
 * `question/index.ts` so that consumers who only need the schemas (e.g.
 * `engine/model.ts`) don't pull in the full Question module's runtime
 * dependencies (`@/bus`, `@/project/instance`, etc.).
 *
 * Same rationale as `snapshot/types.ts`: a barrel-loaded module that only
 * needs a schema must not be forced through the runtime module's import
 * chain, which can transitively load `Instance.state(...)` callsites before
 * Instance has finished its own init.
 *
 * `question/index.ts` re-exports these inside its `Question` namespace so
 * existing `Question.Option` / `Question.Info` / `Question.Request` /
 * `Question.Answer` callsites work unchanged.
 */

export const Option = z
  .object({
    value: z.string().describe("Stable value returned when this option is selected"),
    label: z.string().describe("Display text (1-5 words, concise)"),
    description: z.string().describe("Explanation of choice"),
    disabled: z.boolean().optional().describe("Display this option as unavailable and prevent selection"),
  })
  .meta({
    ref: "QuestionOption",
  })
export type Option = z.infer<typeof Option>

export const Info = z
  .object({
    question: z.string().describe("Complete question"),
    header: z.string().describe("Very short label (max 30 chars)"),
    options: z.array(Option).describe("Available choices"),
    multiple: z.boolean().optional().describe("Allow selecting multiple choices"),
    custom: z.boolean().optional().describe("Allow typing a custom answer"),
  })
  .meta({
    ref: "QuestionInfo",
  })
export type Info = z.infer<typeof Info>

export function hasSelectableAnswer(question: Pick<Info, "options" | "custom">): boolean {
  return question.custom !== false || question.options.some((option) => !option.disabled)
}

export function findDuplicateQuestionOptionValue(
  options: ReadonlyArray<Pick<Option, "value">>,
): { index: number; value: string } | undefined {
  const seen = new Set<string>()
  for (const [index, option] of options.entries()) {
    if (seen.has(option.value)) return { index, value: option.value }
    seen.add(option.value)
  }
  return undefined
}

export function refineQuestionAnswerability(
  question: Pick<Info, "options" | "custom">,
  ctx: z.RefinementCtx,
): void {
  const duplicate = findDuplicateQuestionOptionValue(question.options)
  if (duplicate) {
    ctx.addIssue({
      code: "custom",
      message: `Duplicate option value ${JSON.stringify(duplicate.value)} is not allowed.`,
      path: ["options", duplicate.index, "value"],
    })
  }
  if (!hasSelectableAnswer(question)) {
    ctx.addIssue({
      code: "custom",
      message: "Closed questions (custom: false) must include at least one enabled option.",
      path: ["custom"],
    })
  }
}

export const AskInfo = Info.superRefine(refineQuestionAnswerability)
export type AskInfo = z.infer<typeof AskInfo>

export const Answer = QuestionAnswerSchema
export type Answer = z.infer<typeof Answer>

export const Expiry = z
  .object({
    origin: z.literal("deadline"),
    timeoutMs: z.number().int().positive().describe("Configured unanswered-question deadline in milliseconds"),
    timeExpires: z.number().int().positive().describe("Absolute unanswered-question deadline in Unix milliseconds"),
  })
  .meta({ ref: "QuestionExpiry" })
export type Expiry = z.infer<typeof Expiry>

export const QuestionIdentity = z
  .string()
  .regex(Identifier.canonicalPattern("question"), { message: "Invalid canonical question identifier" })
  .meta({ ref: "QuestionIdentity" })

export const Request = z
  .object({
    id: QuestionIdentity,
    sessionID: Identifier.schema("session"),
    timeCreated: z.number().int().positive(),
    questions: z.array(Info).describe("Questions to ask"),
    tool: z
      .object({
        messageID: z.string(),
        callID: z.string(),
      })
      .optional(),
    automatic: z
      .object({
        answers: z.array(z.array(z.string())).describe("Default option values submitted when the deadline expires"),
        timeoutMs: z.number().int().positive().describe("Configured automatic-answer delay in milliseconds"),
        timeExpires: z.number().int().positive().describe("Absolute automatic-answer deadline in Unix milliseconds"),
      })
      .optional()
      .describe("Explicit automatic answer contract for this question request"),
    expiry: Expiry.optional().describe("Automatic unanswered-question expiry fixed when this request is created"),
  })
  .meta({
    ref: "QuestionRequest",
  })
export type Request = z.infer<typeof Request>
