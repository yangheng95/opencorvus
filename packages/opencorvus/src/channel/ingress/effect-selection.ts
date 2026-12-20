import { type ChannelIngressEffect } from "../channel.sql"
import { listInteractions } from "@/engine/store"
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
  if (pending.request_type === "permission" && permissionDecision(input.text) === undefined)
    return {
      result: {
        kind: "panel_response",
        message: "Permission reply not recognized. Reply with allow, always, or reject.",
        task_id: pending.task_id,
        interaction_id: pending.id,
      },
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

export function permissionDecision(text: string) {
  const value = text.trim().toLowerCase()
  if (["allow", "approve", "yes", "y", "once"].includes(value)) return "allow_once" as const
  if (["always", "allow always", "approve always"].includes(value)) return "allow_project" as const
  if (["reject", "deny", "no", "n"].includes(value)) return "deny" as const
}
