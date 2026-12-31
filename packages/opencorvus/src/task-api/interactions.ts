import z from "zod"
import { ConfigCandidateValidationError } from "@/config/candidate-error"
import { PermissionAuthority } from "@/permission/authority"
import { Question } from "@/question"
import { Database } from "@/storage/db"
import { resolveEngineInteractionRequest } from "@/engine/interaction-request"
import {
  RejectInteractionInput,
  ReplyInteractionInput,
  UserRejectInteractionInput,
  UserReplyInteractionInput,
} from "@/engine/model"
import { requestTaskControlScanInBackground } from "@/engine/task-root-ingress-delivery"
import { ACTIVITY_RECONCILIATION_ANSWER } from "@/engine/task-root-ingress-scan"
import { requireTaskInCurrentProject } from "@/engine/task-project-read"
import { requireInteraction, viewInteraction, type InteractionRow } from "@/engine/store"

function requireInteractionInCurrentProject(interactionID: string): InteractionRow {
  const row = requireInteraction(interactionID)
  requireTaskInCurrentProject(row.task_id)
  return row
}

function requireExplicitPermissionDecision<T extends string>(decision: T | undefined, interactionID: string): T {
  if (!decision) {
    throw new ConfigCandidateValidationError({
      message: `Interaction ${interactionID} requires an explicit permission decision`,
    })
  }
  return decision
}

export async function replyInteraction(interactionID: string, raw: z.input<typeof ReplyInteractionInput>) {
  const input = ReplyInteractionInput.parse(raw)
  const row = requireInteractionInCurrentProject(interactionID)
  if (row.request_type === "permission") {
    const decision = requireExplicitPermissionDecision(input.decision, interactionID)
    await PermissionAuthority.reply({
      requestID: row.external_id,
      decision,
      autoReply: input.autoReply,
      message: input.message,
      actorID: "local-operator",
    })
  }
  if (row.request_type === "question") await answerQuestion(row, input)
  return viewInteraction(requireInteractionInCurrentProject(interactionID))
}

export async function rejectInteraction(interactionID: string, raw: z.input<typeof RejectInteractionInput>) {
  const input = RejectInteractionInput.parse(raw)
  const row = requireInteractionInCurrentProject(interactionID)
  if (row.request_type === "permission") {
    await PermissionAuthority.reply({
      requestID: row.external_id,
      decision: "deny",
      autoReply: input.autoReply,
      message: input.message,
      actorID: "local-operator",
    })
  }
  if (row.request_type === "question") {
    assertReconciliationAnswer(row)
    await Question.reject(row.external_id)
  }
  return viewInteraction(requireInteractionInCurrentProject(interactionID))
}

/**
 * Activity-reconciliation gates cannot be rejected.
 *
 * They are inserted directly rather than registered with the Question
 * subsystem, so `Question.reject` throws `NotFoundError` and leaves the row
 * pending — the Task then waits on an Interaction nothing can resolve.
 * Rejecting it "successfully" would be worse: only an answered outcome
 * synthesizes the unknown-activity result, so a rejected gate returns the
 * ingress to `reconcile_required` with no pending Interaction at all, which
 * is a stall with no surface. The gate has exactly one exit.
 */
function assertReconciliationAnswer(row: InteractionRow, answers?: Question.Answer[]) {
  if (!row.payload.activity_reconciliation) return
  if (answers?.length === 1 && answers[0]?.length === 1 && answers[0][0] === ACTIVITY_RECONCILIATION_ANSWER) return
  throw new Question.AnswerValidationError({
    questionNumber: 1,
    reason: `must be ${ACTIVITY_RECONCILIATION_ANSWER}`,
    message: `Interaction ${row.id} requires the exact ${ACTIVITY_RECONCILIATION_ANSWER} answer to reconcile the unknown outcome.`,
  })
}

async function answerQuestion(
  row: InteractionRow,
  input: z.output<typeof ReplyInteractionInput> | z.output<typeof UserReplyInteractionInput>,
) {
  const answers = input.answers ?? answersFromMessage(input.message)
  assertReconciliationAnswer(row, answers)
  if (!answers) {
    throw new Question.AnswerValidationError({
      questionNumber: 1,
      reason: "is required",
      message: "answers or message are required for question replies",
    })
  }
  const userInput = "userInput" in input ? input.userInput : undefined
  if (!row.payload.activity_reconciliation) {
    await Question.reply({ requestID: row.external_id, answers, userInput })
    return
  }
  Database.immediateTransaction((db) =>
    resolveEngineInteractionRequest(db, {
      row,
      status: "answered",
      response: { answers, ...(userInput && { user_input: userInput }) },
      eventSource: "task-control.activity-reconciliation",
    }),
  )
  requestTaskControlScanInBackground(row.task_id, userInput ? "activity-reconciliation-user-reply" : "activity-reconciliation-reply")
}

export async function replyUserInteraction(interactionID: string, raw: z.input<typeof UserReplyInteractionInput>) {
  const input = UserReplyInteractionInput.parse(raw)
  const row = requireInteractionInCurrentProject(interactionID)
  if (row.request_type === "permission") {
    const decision = requireExplicitPermissionDecision(input.decision, interactionID)
    await PermissionAuthority.replyUser({
      requestID: row.external_id,
      decision,
      message: input.message,
      actorID: "local-operator",
      userInput: input.userInput,
    })
  }
  if (row.request_type === "question") await answerQuestion(row, input)
  return viewInteraction(requireInteractionInCurrentProject(interactionID))
}

export async function rejectUserInteraction(interactionID: string, raw: z.input<typeof UserRejectInteractionInput>) {
  const input = UserRejectInteractionInput.parse(raw)
  const row = requireInteractionInCurrentProject(interactionID)
  if (row.request_type === "permission") {
    await PermissionAuthority.replyUser({
      requestID: row.external_id,
      decision: "deny",
      message: input.message,
      actorID: "local-operator",
      userInput: input.userInput,
    })
  }
  if (row.request_type === "question") {
    assertReconciliationAnswer(row)
    await Question.reject(row.external_id, input.userInput)
  }
  return viewInteraction(requireInteractionInCurrentProject(interactionID))
}

function answersFromMessage(message?: string) {
  const text = message?.trim()
  if (!text) return
  return [[text]]
}
