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
import { requireTaskInCurrentProject } from "@/engine/task-project-read"
import { requireInteraction, viewInteraction, type InteractionRow } from "@/engine/store"

function requireInteractionInCurrentProject(interactionID: string): InteractionRow {
  const row = requireInteraction(interactionID)
  requireTaskInCurrentProject(row.task_id)
  return row
}

function assertQuestionNotExpired(row: InteractionRow, interactionID: string): void {
  const payload = row.payload as { expiry?: { timeExpires?: unknown } } | null | undefined
  const timeExpires = payload?.expiry?.timeExpires
  if (typeof timeExpires === "number" && Number.isFinite(timeExpires) && Date.now() >= timeExpires) {
    throw new Question.AnswerValidationError({
      questionNumber: 1,
      reason: "expired",
      message: `Question interaction ${interactionID} expired at ${timeExpires}`,
    })
  }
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
  if (row.request_type === "question") {
    assertQuestionNotExpired(row, interactionID)
    const answers = input.answers ?? answersFromMessage(input.message)
    if (!answers) {
      throw new Question.AnswerValidationError({
        questionNumber: 1,
        reason: "is required",
        message: "answers or message are required for question replies",
      })
    }
    if ((row.payload as { activity_reconciliation?: unknown }).activity_reconciliation) {
      if (answers.length !== 1 || answers[0]?.length !== 1 || answers[0][0] !== "acknowledge_unknown") {
        throw new Question.AnswerValidationError({
          questionNumber: 1,
          reason: "must be acknowledge_unknown",
          message: "Activity reconciliation requires the exact acknowledge_unknown answer",
        })
      }
      Database.immediateTransaction((db) =>
        resolveEngineInteractionRequest(db, {
          row,
          status: "answered",
          response: { answers },
          eventSource: "task-control.activity-reconciliation",
        }),
      )
      requestTaskControlScanInBackground(row.task_id, "activity-reconciliation-reply")
    } else {
      await Question.reply({ requestID: row.external_id, answers })
    }
  }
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
    assertInteractionIsRejectable(row, interactionID)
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
function assertInteractionIsRejectable(row: { payload: unknown }, interactionID: string): void {
  if (!(row.payload as { activity_reconciliation?: unknown }).activity_reconciliation) return
  throw new Error(
    `Interaction ${interactionID} reconciles an external effect of unknown outcome and cannot be rejected. ` +
      `Answer it with acknowledge_unknown to let the Task continue.`,
  )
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
  if (row.request_type === "question") {
    assertQuestionNotExpired(row, interactionID)
    const answers = input.answers ?? answersFromMessage(input.message)
    if (!answers) {
      throw new Question.AnswerValidationError({
        questionNumber: 1,
        reason: "is required",
        message: "answers or message are required for question replies",
      })
    }
    if ((row.payload as { activity_reconciliation?: unknown }).activity_reconciliation) {
      if (answers.length !== 1 || answers[0]?.length !== 1 || answers[0][0] !== "acknowledge_unknown") {
        throw new Question.AnswerValidationError({
          questionNumber: 1,
          reason: "must be acknowledge_unknown",
          message: "Activity reconciliation requires the exact acknowledge_unknown answer",
        })
      }
      Database.immediateTransaction((db) =>
        resolveEngineInteractionRequest(db, {
          row,
          status: "answered",
          response: { answers, user_input: input.userInput },
          eventSource: "task-control.activity-reconciliation",
        }),
      )
      requestTaskControlScanInBackground(row.task_id, "activity-reconciliation-user-reply")
    } else {
      await Question.reply({ requestID: row.external_id, answers, userInput: input.userInput })
    }
  }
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
    assertInteractionIsRejectable(row, interactionID)
    await Question.reject(row.external_id, input.userInput)
  }
  return viewInteraction(requireInteractionInCurrentProject(interactionID))
}

function answersFromMessage(message?: string) {
  const text = message?.trim()
  if (!text) return
  return [[text]]
}
