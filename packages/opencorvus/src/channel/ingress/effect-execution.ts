import { EngineService } from "@/task-api"
import { ControlMessage } from "@/control/message"
import { ControlMessageInput } from "@/control/message-schema"
import { type ChannelIngressEffect } from "../channel.sql"
import { PermissionDecision } from "@/permission/decision"
import { findInteraction } from "@/engine/store"
import z from "zod"
import {
  ChannelIngressResult,
  type ChannelIngressInput,
  type ChannelDirectResult,
  type MessageAttachmentInput,
} from "./schema"
import { permissionDecision, questionAnswers } from "./interaction"

export async function executeMessage(
  input: z.output<typeof ChannelIngressInput>,
  effect: ChannelIngressEffect,
  defaultSource?: string,
) {
  if (effect.kind === "interaction") return ChannelIngressResult.parse(await replyInteraction(effect, input.text))

  const result = await ControlMessage.handle(
    ControlMessageInput.parse({
      surface: input.platform,
      text: input.text,
      taskID: effect.taskID,
      model: input.model,
      channel: input.channel,
      thread: input.thread,
      user_id: input.user_id,
      request_id: input.request_id,
      source: input.source ?? defaultSource,
      allow_create: input.allow_create,
      // Forward channel attachments — without this, slack/feishu/etc.
      // file uploads disappear at the control-plane boundary before
      // panel.create_task / panel.send_task_message can do anything
      // with them. Each MessageAttachmentInput (`{filename, mime, url?,
      // data?}`) is normalized into ControlAttachment's required data-URL
      // form so the downstream control-plane LLM session sees the bytes
      // as multimodal file parts and panel.* tools can decode them
      // strictly via decodeDataUrlBase64.
      ...(input.attachments.length > 0 ? { attachments: input.attachments.map(toControlAttachment) } : {}),
    }),
  )
  return ChannelIngressResult.parse(result)
}

export function originalInteraction(effect: Extract<ChannelIngressEffect, { kind: "interaction" }>) {
  const interaction = findInteraction(effect.interactionID)
  if (
    !interaction ||
    interaction.task_id !== effect.taskID ||
    interaction.session_id !== effect.sessionID ||
    interaction.external_id !== effect.requestID ||
    interaction.request_type !== effect.type
  )
    throw new Error(`Channel ingress original Interaction ${effect.interactionID} has conflicting request ownership`)
  return interaction
}

export function permissionResolutionMessage(
  result: Awaited<ReturnType<typeof EngineService.replyUserInteraction>>,
): string {
  const decision = PermissionDecision.safeParse(result.response?.decision)
  if (
    !decision.success ||
    result.type !== "permission" ||
    result.status !== (decision.data === "deny" ? "rejected" : "answered")
  )
    throw new Error(`Permission interaction ${result.id} has no exact canonical decision response`)
  switch (decision.data) {
    case "allow_once":
      return "Permission granted (once)."
    case "allow_task":
      return "Permission granted for this task."
    case "allow_project":
      return "Permission granted for this exact scope in this project."
    case "deny":
      return "Permission rejected."
  }
}

async function replyInteraction(
  effect: Extract<ChannelIngressEffect, { kind: "interaction" }>,
  text: string,
): Promise<z.infer<typeof ChannelDirectResult>> {
  const interaction = originalInteraction(effect)
  if (effect.type === "permission") {
    const decision = permissionDecision(text, interaction.payload.choices)
    if (!decision) throw new Error(`Channel ingress ${effect.interactionID} has no exact Permission choice`)
    const result = await EngineService.replyUserInteraction(effect.interactionID, {
      decision,
      message: text,
      userInput: { surface: "channel.permission", text, structured: { decision } },
    })
    return {
      kind: "interaction",
      message: permissionResolutionMessage(result),
      task_id: effect.taskID,
      interaction_id: result.id,
    }
  }

  const answers = questionAnswers(interaction.payload, text)
  if (!answers) throw new Error("Missing structured question answers")
  const result = await EngineService.replyUserInteraction(effect.interactionID, {
    answers,
    message: text,
    userInput: { surface: "channel.question", text, structured: { message: text } },
  })
  return { kind: "interaction", message: "Answer recorded.", task_id: effect.taskID, interaction_id: result.id }
}

/**
 * Normalize a channel attachment into a ControlAttachment (data-URL form).
 *
 * - `data` field: build `data:<mime>;base64,<data>` so the control-plane LLM
 *   session and `panel.create_task` see the canonical strict shape.
 * - `url` already a data URL: pass through.
 * - Anything else (`http(s)://...`, `/attachment/...`, missing both fields):
 *   throw. Pre-fix, these silently became "the user's reference image" with
 *   garbage bytes once panel.* did its lenient base64 cast. Rule 7.
 */
function toControlAttachment(att: z.infer<typeof MessageAttachmentInput>): {
  mime: string
  url: string
  filename?: string
} {
  const filename = att.filename
  if (typeof att.data === "string" && att.data.length > 0) {
    return {
      mime: att.mime,
      url: `data:${att.mime};base64,${att.data}`,
      ...(filename ? { filename } : {}),
    }
  }
  if (typeof att.url === "string" && att.url.startsWith("data:")) {
    return {
      mime: att.mime,
      url: att.url,
      ...(filename ? { filename } : {}),
    }
  }
  throw new Error(
    `ChannelIngress attachment "${filename ?? att.mime}": expected base64 \`data\` field or \`url\` of form "data:<mime>;base64,<bytes>"; got ${
      typeof att.url === "string" && att.url.length > 60 ? `${att.url.slice(0, 60)}…` : JSON.stringify(att.url)
    }`,
  )
}
