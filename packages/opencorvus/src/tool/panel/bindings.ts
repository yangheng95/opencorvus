import { Tool } from "../tool"
import { MessageStore } from "@/session/message-store"
import { Message } from "@/session/message"
import { PanelChannelBindingIdentity } from "./schemas"
import { controlContext } from "./context"
import { ChannelId } from "@/channel/catalog"
import z from "zod"

export async function callerUserAttachmentRefs(ctx: Tool.Context) {
  const assistant = MessageStore.info({ sessionID: ctx.sessionID, messageID: ctx.messageID })
  if (assistant.role !== "assistant" || !assistant.parentID) {
    throw new Error(`panel tool call ${ctx.callID} has no exact caller user message`)
  }
  const user = await MessageStore.get({
    sessionID: ctx.sessionID,
    messageID: assistant.parentID,
  })
  if (user.info.role !== "user") {
    throw new Error(`panel tool call ${ctx.callID} parent ${assistant.parentID} is not a user message`)
  }
  return user.parts
    .filter((part): part is Message.FilePart => part.type === "file")
    .map((part) => ({
      url: part.url,
      mime: part.mime,
      ...(part.filename ? { filename: part.filename } : {}),
    }))
}

function channelBindingKey(input: PanelChannelBindingIdentity) {
  return `${input.platform}:${input.channel}:${input.thread}`
}

function channelBindingFromContext(ctx: Tool.Context): PanelChannelBindingIdentity | undefined {
  if (ctx.agent === "control") {
    const control = controlContext(ctx)
    const platform = ChannelId.safeParse(control.surface)
    if (!platform.success) return undefined
    if (!control.channel || !control.thread) {
      throw new Error(`Control channel surface "${control.surface}" requires channel and thread.`)
    }
    return PanelChannelBindingIdentity.parse({
      platform: platform.data,
      channel: control.channel,
      thread: control.thread,
    })
  }
  const raw = ctx.extra?.channelBinding
  if (raw === undefined) return undefined
  return PanelChannelBindingIdentity.parse(raw)
}

function explicitCreateTaskChannelBinding(params: {
  platform?: z.infer<typeof ChannelId>
  channel?: string
  thread?: string
}): PanelChannelBindingIdentity | undefined {
  const hasPlatform = params.platform !== undefined
  const hasChannel = params.channel !== undefined
  const hasThread = params.thread !== undefined
  if (!hasPlatform && !hasChannel && !hasThread) return undefined
  if (!hasPlatform || !hasChannel || !hasThread) {
    throw new Error("panel.create_task channel binding requires platform, channel, and thread together.")
  }
  return PanelChannelBindingIdentity.parse({
    platform: params.platform,
    channel: params.channel,
    thread: params.thread,
  })
}

export function resolveCreateTaskChannelBinding(
  params: {
    platform?: z.infer<typeof ChannelId>
    channel?: string
    thread?: string
    metadata?: Record<string, unknown>
  },
  ctx: Tool.Context,
) {
  const serverBinding = channelBindingFromContext(ctx)
  const toolBinding = explicitCreateTaskChannelBinding(params)
  if (serverBinding && toolBinding && channelBindingKey(serverBinding) !== channelBindingKey(toolBinding)) {
    throw new Error(
      `panel.create_task channel binding conflict: server context ${channelBindingKey(
        serverBinding,
      )} does not match tool params ${channelBindingKey(toolBinding)}.`,
    )
  }
  const identity = serverBinding ?? toolBinding
  if (!identity) return undefined
  return {
    ...identity,
    payload: params.metadata ?? {},
  }
}
