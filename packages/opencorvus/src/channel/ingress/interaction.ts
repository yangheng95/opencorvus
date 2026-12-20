import { Info as QuestionInfo, Answer } from "@/question/types"
import z from "zod"

const permissionReplies = [
  { decision: "allow_once", words: ["allow", "approve", "yes", "y", "once"] },
  { decision: "allow_project", words: ["always", "allow always", "approve always"] },
  { decision: "deny", words: ["reject", "deny", "no", "n"] },
] as const

function allowedReplies(choices: unknown) {
  return permissionReplies.filter((item) => Array.isArray(choices) && choices.includes(item.decision))
}

export function permissionDecision(text: string, choices: unknown) {
  const value = text.trim().toLowerCase()
  return allowedReplies(choices).find((item) => item.words.some((word) => word === value))?.decision
}

export function permissionNotice(choices: unknown) {
  const words = allowedReplies(choices).map((item) => item.words[0])
  return "Available permission replies: " + words.join(", ") + "."
}

const questionsSchema = z.array(QuestionInfo)

export function interactionNotice(input: {
  requestType: string
  title: string
  body: string
  payload: Record<string, unknown>
}) {
  const { title, body, payload } = input
  if (input.requestType === "permission") return [title, body, permissionNotice(payload.choices)].join("\n")
  if (payload.activity_reconciliation) return [title, body, "Reply with acknowledge_unknown to confirm."].join("\n")
  const questions = questionsSchema.parse(payload.questions)
  const lines = questions.map((q) =>
    [q.question, ...q.options.filter((o) => !o.disabled).map((o) => o.value + " — " + o.label)].join("\n"),
  )
  const prompt =
    questions.length > 1 || questions.some((q) => q.multiple)
      ? 'Reply with one array of values per question, for example [["first"],["second","third"]].'
      : "Reply with the value of your choice or an allowed custom answer."
  return [title, ...lines, prompt].join("\n\n")
}

export function questionAnswers(payload: Record<string, unknown>, text: string) {
  if (payload.activity_reconciliation) return [[text.trim()]]
  const questions = questionsSchema.parse(payload.questions)
  if (questions.length === 1 && !questions[0]!.multiple) return [[text.trim()]]
  const answers = z.array(Answer.min(1)).length(questions.length)
  try {
    return answers.parse(JSON.parse(text))
  } catch {
    return undefined
  }
}
