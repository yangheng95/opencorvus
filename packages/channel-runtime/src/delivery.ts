import type { ChannelMessageResponse, OpenCorvusClient } from "@opencorvus-ai/sdk"
import { attachmentNameFromUrl } from "@opencorvus-ai/transport-protocol"
import { ReplyPendingError, type ChannelAdapter } from "./adapter"
import { conversationKey, type SessionEntry } from "./contracts"
import { splitText } from "./message-formatter"
import { deadline } from "./adapters/http"

const MIRROR_PREFIX = "[opencorvus-mirror]"
type AttachmentClient = Pick<OpenCorvusClient, "attachment">
type ControlResult = Extract<ChannelMessageResponse, { control_session_id: string }>
type StoredAttachment = NonNullable<ControlResult["attachments"]>[number]

export async function readStoredImage(
  client: AttachmentClient,
  item: StoredAttachment,
  signal?: AbortSignal,
): Promise<{ buffer: Buffer; filename: string; mime: string } | undefined> {
  if (!item.mime.startsWith("image/")) return
  const location = attachmentNameFromUrl(item.url)
  if (!location) throw new Error("Channel image requires a canonical stored attachment URL")
  const result = await client.attachment.get(location, {
    parseAs: "arrayBuffer",
    signal: deadline(30_000, signal),
    redirect: "error",
  })
  if (result.error || !(result.data instanceof ArrayBuffer) || !result.data.byteLength) {
    throw new Error(`Channel attachment read failed (${result.response?.status ?? "transport error"})`)
  }
  return { buffer: Buffer.from(result.data), filename: item.filename ?? location.name, mime: item.mime }
}

export class Delivery {
  constructor(
    private client: OpenCorvusClient,
    private signal: AbortSignal,
    private report: (message: string) => void,
  ) {}

  async send(adapter: ChannelAdapter, channel: string, thread: string, message: string) {
    const destination = adapter.replyDestination?.(channel)
    if (destination?.status === "pending") throw new ReplyPendingError(adapter.platform, channel, destination)
    for (const part of splitText(message, adapter.textLimit)) {
      this.signal.throwIfAborted()
      await adapter.sendMessage(channel, thread, part)
    }
  }

  async safeSend(adapter: ChannelAdapter, channel: string, thread: string, message: string) {
    try {
      await this.send(adapter, channel, thread, message)
    } catch (error) {
      if (this.signal.aborted) return
      if (error instanceof ReplyPendingError) this.report(error.message)
      else console.warn("[ChannelRuntime] delivery failed", adapter.platform, channel, String(error))
    }
  }

  async sendChannelResult(adapter: ChannelAdapter, channel: string, thread: string, result: ChannelMessageResponse) {
    const message = await this.channelResultText(result)
    if (message.trim()) {
      await this.send(adapter, channel, thread, message)
    }
    if ("message" in result) return
    for (const item of result.attachments ?? []) {
      const image = await readStoredImage(this.client, item, this.signal)
      if (image) await this.deliverImage(adapter, channel, thread, image)
    }
  }

  private async channelResultText(result: ChannelMessageResponse): Promise<string> {
    if ("message" in result) return result.message
    const response = await this.client.session.message(
      {
        sessionID: result.control_session_id,
        messageID: result.message_id,
      },
      { signal: this.signal },
    )
    if (response.error || !response.data) {
      throw new Error(
        `Failed to read Control final message ${result.control_session_id}/${result.message_id}: ${JSON.stringify(response.error)}`,
      )
    }
    return response.data.parts
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("\n")
      .trim()
  }

  async deliverImage(
    adapter: ChannelAdapter,
    channel: string,
    thread: string,
    image: { mime: string; buffer: Buffer; filename: string },
    title?: string,
  ) {
    this.signal.throwIfAborted()
    const { mime, filename, buffer } = image
    if (!adapter.uploadImageUrl) return adapter.uploadImage(channel, thread, buffer, filename, title)
    const { data, error, response } = await this.client.channel.attachment.create(
      { mime, filename, data: buffer.toString("base64") },
      { signal: deadline(30_000, this.signal), redirect: "error" },
    )
    if (error || !data?.url) {
      throw new Error(`Channel attachment publish failed (${response?.status ?? "transport error"})`)
    }
    this.signal.throwIfAborted()
    await adapter.uploadImageUrl(channel, thread, data.url, filename, title)
  }

  mirror(
    kind: "user" | "assistant" | "system",
    text: string,
    info?: { sessionId?: string; platform?: string; channel?: string; thread?: string },
  ) {
    if (process.env.OPENCORVUS_MIRROR_STDOUT !== "1") return
    const value = text.trim()
    if (!value) return
    console.log(
      `${MIRROR_PREFIX}${JSON.stringify({
        kind,
        text: value,
        ts: Date.now(),
        session_id: info?.sessionId,
        platform: info?.platform,
        channel: info?.channel,
        thread: info?.thread,
      })}`,
    )
  }

  mirrorSessions(kind: "user" | "assistant" | "system", text: string, sessionId: string, sessions: SessionEntry[]) {
    if (sessions.length === 0) {
      this.mirror(kind, text, { sessionId })
      return
    }
    const seen = new Set<string>()
    for (const item of sessions) {
      const key = conversationKey(item.adapter.platform, item.channel, item.thread)
      if (seen.has(key)) continue
      seen.add(key)
      this.mirror(kind, text, {
        sessionId,
        platform: item.adapter.platform,
        channel: item.channel,
        thread: item.thread,
      })
    }
  }
}
