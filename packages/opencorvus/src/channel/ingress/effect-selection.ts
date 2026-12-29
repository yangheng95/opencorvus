import { permissionDecision, permissionNotice, questionAnswers, interactionNotice } from "./interaction"
import { type ChannelIngressEffect } from "../channel.sql"
import { listInteractions } from "@/engine/store"
import { validateAnswers } from "@/question/pending-lifecycle"
import { Info as QuestionInfo } from "@/question/types"
import z from "zod"
import { find } from "./bindings"
import type { ChannelIngressInput, ChannelDirectResult } from "./schema"

const NO_BINDING_RESULT = {
  kind: "panel_response" as const,
  message: "No task is bound to this channel thread. Start a new thread to create a task.",
}

export function selectEffect(input: z.output<typeof ChannelIngressInput>): {
  effect?: ChannelIngressEffect
  result?: z.output<typeof ChannelDirectResult>
} {
  const binding = find(input.platform, input.channel, input.thread)
  if (!binding && !input.allow_create) return { result: NO_BINDING_RESULT }
  const pending = binding ? listInteractions(binding.task_id).find((item) => item.status === "pending") : undefined
  if (!pending)
    return {
      effect: {
        kind: "control",
        ...((input.task_id ?? binding?.task_id) ? { taskID: input.task_id ?? binding?.task_id } : {}),
      },
    }
  if (pending.request_type === "permission" && permissionDecision(input.text, pending.payload.choices) === undefined)
    return {
      result: {
        kind: "panel_response",
        message: permissionNotice(pending.payload.choices),
        task_id: pending.task_id,
        interaction_id: pending.id,
      },
    }
  if (pending.request_type === "question") {
    const answers = questionAnswers(pending.payload, input.text)
    if (!answers)
      return {
        result: {
          kind: "panel_response",
          message: interactionNotice({ ...pending, requestType: "question" }),
          task_id: pending.task_id,
          interaction_id: pending.id,
        },
      }
    if (!pending.payload.activity_reconciliation) {
      validateAnswers(z.array(QuestionInfo).parse(pending.payload.questions), answers, false)
    }
  }
  return {
    effect: {
      kind: "interaction",
      interactionID: pending.id,
      taskID: pending.task_id,
      sessionID: pending.session_id,
      requestID: pending.external_id,
      type: pending.request_type,
    },
  }
}
