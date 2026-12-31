import { QuestionAnswerSchema } from "@opencorvus-ai/transport-protocol"
import type { InteractionData, InteractionQuestion } from "../services/interaction-reply"
// ── Transcript & context utilities ──
// Exported surface:
// permissionRequestTitle – original Tool identity → current-locale heading
// interactionReplyLabel – permission reply enum → label
// interactionAnswerLines – interaction answers → string[]
// interactionResponseText – full interaction response → plain text

import { localeTag, t } from "./i18n"
import { describePermissionGrantScope } from "./permission-grant-scope"

// ── Internal helpers ──

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

/** Localize the product label while retaining the original technical Tool name. */
export function permissionRequestTitle(toolName: unknown, label = t("interaction.icon.permission")): string {
  return typeof toolName === "string" && toolName.trim() ? `${label} · ${toolName}` : label
}

/** Label for a durable permission decision. */
function interactionReplyLabel(decision: unknown, scope?: Record<string, unknown> | null): string {
  const broad = describePermissionGrantScope(scope).broad
  if (decision === "allow_once") return t("permissions.event.allowed_once")
  if (decision === "allow_project") return t(broad ? "interaction.approved_project_matching" : "interaction.approved_project")
  if (decision === "allow_task") return t(broad ? "interaction.approved_task_matching" : "interaction.approved_task")
  if (decision === "deny") return t("permissions.event.denied")
  throw new Error(`permission response has unknown decision ${String(decision)}`)
}

function questionAnswerText(question: InteractionQuestion, answers: unknown): string {
  if (!Array.isArray(answers)) return ""
  const options: InteractionQuestion["options"] = Array.isArray(question?.options) ? question.options : []
  return QuestionAnswerSchema.parse(answers)
    .map((value) => {
      if (typeof value !== "string") return value.literal
      if (!value.trim()) return ""
      const option = options.find((candidate) => candidate?.value === value)
      return typeof option?.label === "string" && option.label.trim() ? option.label : value
    })
    .filter(Boolean)
    .join(t("interaction.answer_separator"))
}

function questionAnswerHistory(questions: InteractionQuestion[], answers: unknown[]) {
  let answered = 0
  const lines = Array.from({ length: Math.max(questions.length, answers.length) }, (_, index) => {
    const question = record(questions[index]) ? questions[index] : null
    const answer = questionAnswerText(question, answers[index])
    if (answer) answered++
    const value = answer || t("interaction.no_answer_provided")
    const label =
      typeof question?.header === "string" && question.header.trim()
        ? question.header.trim()
        : typeof question?.question === "string" && question.question.trim()
          ? question.question.trim()
          : ""
    return label ? t("interaction.answer_line", { label, value }) : `- ${value}`
  })
  return { lines, answered, total: lines.length }
}

/** Build retained answer lines from the original option labels and custom text. */
function interactionAnswerLines(interaction: InteractionData): string[] {
  const response = record(interaction?.response) ? interaction.response : null
  const payload = record(interaction?.payload) ? interaction.payload : null
  const questions: InteractionQuestion[] = Array.isArray(payload?.questions) ? payload.questions : []
  if (Array.isArray(response?.answers)) {
    return questionAnswerHistory(questions, response.answers).lines
  }
  if (record(response?.answers)) {
    return Object.entries(response.answers).flatMap(([key, item]: [string, unknown], index: number) => {
      const answer = record(item) ? item : null
      const question = record(questions[index]) ? questions[index] : null
      const value = questionAnswerText(question, answer?.answers)
      if (!value) return []
      const label =
        typeof question?.header === "string" && question.header.trim()
          ? question.header.trim()
          : typeof question?.question === "string" && question.question.trim()
            ? question.question.trim()
            : key
      return [label ? t("interaction.answer_line", { label, value }) : `- ${value}`]
    })
  }
  const message = typeof response?.message === "string" ? response.message.trim() : ""
  return message ? [message] : []
}

/** Check whether the canonical response identifies an automatic reply. */
function isAutoReplied(interaction: InteractionData): boolean {
  const response = record(interaction?.response) ? interaction.response : null
  return response?.auto_reply === true
}

/** Build full interaction response text (mirrors app.js interactionResponseText). */
export function interactionResponseText(interaction: InteractionData): string {
  if (interaction?.type === "question" && interaction.status === "expired") {
    const origin = interaction.response?.origin
    if (origin === "deadline") return t("interaction.expired")
    if (origin === "infrastructure") return t("interaction.closed")
    throw new Error(`question ${interaction.id} has unknown expiry origin ${String(origin)}`)
  }
  const auto = isAutoReplied(interaction)
  const prefix = auto ? `[${t("interaction.auto_reply")}] ` : ""
  if (interaction?.type === "permission") {
    const response = record(interaction?.response) ? interaction.response : null
    const decision = response?.decision
    const label = interactionReplyLabel(decision, interaction.payload?.scope)
    if (
      (interaction.status === "answered" && decision !== "deny") ||
      (interaction.status === "rejected" && decision === "deny")
    ) {
      const termination = response?.termination
      if (termination !== undefined) {
        if (decision !== "deny" || !record(termination)) {
          throw new Error(`permission ${interaction.id} termination conflicts with its decision`)
        }
        if (termination.status === "cancelled") return prefix + t("permissions.event.cancelled")
        if (termination.status === "stale") return prefix + t("permissions.event.stale")
        throw new Error(`permission ${interaction.id} has unknown termination status ${String(termination.status)}`)
      }
      return prefix + label
    }
    throw new Error(
      `permission ${interaction.id} status ${interaction.status} conflicts with decision ${String(decision)}`,
    )
  }
  if (interaction?.status === "rejected") return prefix + t("interaction.skip")
  if (interaction?.type === "question" && Array.isArray(interaction.response?.answers)) {
    const questions = Array.isArray(interaction.payload?.questions) ? interaction.payload.questions : []
    const history = questionAnswerHistory(questions, interaction.response.answers)
    const summary = t("interaction.reply_summary", {
      total: history.total.toLocaleString(localeTag()),
      answered: history.answered.toLocaleString(localeTag()),
      blank: (history.total - history.answered).toLocaleString(localeTag()),
    })
    return `${prefix}**${summary}**\n\n${history.lines.join("\n")}`
  }
  const answers = interactionAnswerLines(interaction)
  if (answers.length > 0) return prefix + answers.join("\n")
  return prefix + t("interaction.answer")
}
