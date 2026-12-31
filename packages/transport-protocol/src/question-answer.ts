import { z } from "zod"

// A string equal to an option value selects it. Only text which would be
// ambiguous in that position needs a literal marker.
export const QuestionAnswerSchema = z.array(z.union([
  z.string(),
  z.strictObject({ literal: z.string() }),
])).meta({
  ref: "QuestionAnswer",
  description: "Selected values and custom text. Use {literal: text} only for custom text exactly equal to an option value.",
})
export type QuestionAnswer = z.output<typeof QuestionAnswerSchema>

export function composeQuestionAnswer(
  options: readonly { value: string }[],
  selected: readonly string[],
  customText: string,
): QuestionAnswer {
  const answer: QuestionAnswer = [...selected]
  if (customText.trim()) {
    answer.push(options.some((option) => option.value === customText) ? { literal: customText } : customText)
  }
  return answer
}
