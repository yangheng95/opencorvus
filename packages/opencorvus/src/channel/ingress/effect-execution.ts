import { parseDataUrlWithDeclaredMime } from "@/session/text-mime"
import { validateUploadImageBytes } from "@/storage/attachment-content"
import { EngineService } from "@/task-api"
import { ControlMessage } from "@/control/message"
import { ControlMessageInput } from "@/control/message-schema"
import { type ChannelIngressEffect } from "../channel.sql"
import { PermissionDecision } from "@/permission/decision"
import { findInteraction } from "@/engine/store"
import z from "zod"
import {
  ChannelIngressResult,
  ChannelIngressValidationError,
  type ChannelIngressInput,
  type ChannelDirectResult,
  type MessageAttachmentInput,
} from "./schema"
import { permissionDecision, questionAnswers } from "./interaction"

export function prepareControlMessageInput(
  input: z.output<typeof ChannelIngressInput>,
  effect: Extract<ChannelIngressEffect, { kind: "control" }>,
  attachments: ReturnType<typeof toControlAttachment>[],
  defaultSource?: string,
): z.output<typeof ControlMessageInput> {
  const parsed = ControlMessageInput.safeParse({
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
    ...(attachments.length ? { attachments } : {}),
  })
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new ChannelIngressValidationError({
      path: issue?.path?.length ? issue.path.map(String).join(".") : "request_id",
      message: issue?.message ?? "Invalid control message input",
    })
  }
  return parsed.data
}

export async function executeMessage(
  input: z.output<typeof ChannelIngressInput>,
  effect: ChannelIngressEffect,
  attachments: ReturnType<typeof toControlAttachment>[],
  defaultSource?: string,
  preparedControl?: z.output<typeof ControlMessageInput>,
) {
  if (effect.kind === "interaction") return ChannelIngressResult.parse(await replyInteraction(effect, input.text))

  const result = await ControlMessage.handle(
    preparedControl ?? prepareControlMessageInput(input, effect, attachments, defaultSource),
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
export function toControlAttachment(att: z.infer<typeof MessageAttachmentInput>) {
  const url = att.data ? `data:${att.mime};base64,${att.data}` : att.url
  if (!url) throw new Error(`ChannelIngress attachment "${att.filename}" requires data or a data URL`)
  const parsed = parseDataUrlWithDeclaredMime(url, att.mime, `ChannelIngress attachment "${att.filename}"`)
  return { mime: parsed.mime, url, filename: att.filename }
}

/**
 * Validate every channel attachment's data-URL media type, base64 payload, and
 * readable image bytes BEFORE recording durable acceptance so malformed inputs
 * fail deterministically without wedging the request ID in an unresolved state.
 */
export async function preflightChannelAttachments(
  attachments: readonly z.infer<typeof MessageAttachmentInput>[],
): Promise<void> {
  for (const [index, att] of attachments.entries()) {
    const url = att.data ? `data:${att.mime};base64,${att.data}` : att.url
    if (!url) {
      throw new ChannelIngressValidationError({
        path: `attachments[${index}]`,
        message: `ChannelIngress attachment "${att.filename}" requires data or a data URL`,
      })
    }
    let parsed: ReturnType<typeof parseDataUrlWithDeclaredMime>
    try {
      parsed = parseDataUrlWithDeclaredMime(url, att.mime, `ChannelIngress attachment "${att.filename}"`)
    } catch (error) {
      throw new ChannelIngressValidationError({
        path: `attachments[${index}]`,
        message: error instanceof Error ? error.message : String(error),
      })
    }
    await validateUploadImageBytes(parsed.bytes, parsed.mime)
  }
}
