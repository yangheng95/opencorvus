import { isDeepStrictEqual } from "node:util"
import { ChannelId, type ChannelName } from "@opencorvus-ai/channel-config"
import type { OpenCorvusClient } from "@opencorvus-ai/sdk"
import type { ChannelAdapter, IncomingMessage } from "./adapter"
import type { Delivery } from "./delivery"
import type { STTPipeline } from "./stt/pipeline"
import { abortableSleep } from "./adapters/http"

type Dependencies = {
  client: OpenCorvusClient
  signal: AbortSignal
  delivery: Delivery
  reconcile: (adapter: ChannelAdapter) => Promise<void>
  stt?: STTPipeline
}

type ChannelInput = Parameters<OpenCorvusClient["channel"]["message"]>[0]

// A slow POST can spend most of its time executing the effect. Read the
// committed input through the project-bound evidence route to acknowledge it early.
async function observeAcceptance(
  client: OpenCorvusClient,
  input: ChannelInput,
  signal: AbortSignal,
  accepted: () => void,
) {
  await abortableSleep(150, signal)
  const { platform, request_id: requestID, ...payload } = input
  let byteOffset = 0
  const bytes: Buffer[] = []
  let occurrence: string | undefined
  while (!signal.aborted) {
    const { data, response } = await client.channel.messageInspect(
      { platform, requestID, byteOffset, limit: 1 },
      { signal },
    )
    if (response?.status === 404) {
      // The POST may still be waiting for its first writer transaction.
      await abortableSleep(250, signal)
      continue
    }
    if (
      !data ||
      signal.aborted ||
      data.owner !== "current" ||
      data.platform !== platform ||
      data.requestID !== requestID
    )
      return
    occurrence ??= data.acceptedID
    if (data.acceptedID !== occurrence || data.body.byteOffset !== byteOffset || data.body.field !== "input") return
    const page = Buffer.from(data.body.data, "base64")
    bytes.push(page)
    byteOffset += page.length
    if (data.body.nextByteOffset === null) {
      const { conversation_root: _resolved, ...original } = JSON.parse(Buffer.concat(bytes).toString())
      if (byteOffset === data.body.totalBytes && isDeepStrictEqual(original, { ...payload, attachments: [] }))
        accepted()
      return
    }
    if (!page.length || data.body.nextByteOffset !== byteOffset) return
  }
}

async function handleChannelMessage(
  deps: Dependencies,
  msg: IncomingMessage,
  adapter: ChannelAdapter,
  platform: ChannelName,
  text: string,
  accepted?: () => void,
) {
  const { client, signal, delivery } = deps
  const input = {
    platform,
    channel: msg.channel,
    thread: msg.thread,
    ...(msg.replyTo ? { reply_to: msg.replyTo } : {}),
    text,
    user_id: msg.user,
    request_id: msg.id,
    source: platform,
    allow_create: true,
  }
  const observation = new AbortController()
  let acknowledged = false
  const acknowledge = () => {
    if (signal.aborted || acknowledged) return
    acknowledged = true
    accepted?.()
    observation.abort()
  }
  const proof =
    accepted &&
    observeAcceptance(client, input, AbortSignal.any([signal, observation.signal]), acknowledge).catch(() => {
      /* An inconclusive read cannot confirm admission. Await the writer. */
    })
  try {
    const result = await client.channel.message(input, { signal })
    signal.throwIfAborted()
    if (result.error || !result.data) {
      if (accepted) throw new Error(acknowledged ? "Channel effect failed after admission" : "Channel admission failed")
      const notice = "Failed to handle message."
      delivery.mirror("system", notice, msg)
      await delivery.send(adapter, msg.channel, msg.thread, notice)
      throw new Error("Channel message failed: " + JSON.stringify(result.error))
    }
    acknowledge()
    await deps.reconcile(adapter)
  } finally {
    observation.abort()
    await proof
  }
}

export async function handleInbound(
  deps: Dependencies,
  msg: IncomingMessage,
  adapter: ChannelAdapter,
  accepted?: () => void,
) {
  const { signal, delivery, stt } = deps
  const notice = async (message: string) => {
    delivery.mirror("system", message, msg)
    await delivery.send(adapter, msg.channel, msg.thread, message)
  }

  let text = msg.text
  if (msg.audio) {
    if (!stt?.isAvailable) {
      await notice("Voice messages are not supported (no STT provider configured).")
    } else {
      try {
        const result = await stt.transcribe(msg.audio, signal)
        if (signal.aborted) return
        text = "[Voice message transcript]: " + result.text + (text ? "\n\n" + text : "")
      } catch (error) {
        if (!signal.aborted) await notice("Failed to transcribe voice message: " + String(error))
        return
      }
    }
  }
  if (!text) return
  delivery.mirror("user", text, msg)
  return handleChannelMessage(deps, msg, adapter, ChannelId.parse(msg.platform), text, accepted)
}
