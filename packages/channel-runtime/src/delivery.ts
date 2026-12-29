import type { ChannelMessageResponse, OpenCorvusClient } from "@opencorvus-ai/sdk"
import { attachmentNameFromUrl } from "@opencorvus-ai/transport-protocol"
import { ChannelAddressError, ChannelId, channelTextLimit } from "@opencorvus-ai/channel-config"
import { deliveryDiagnostic, DeliveryRejectedError, ReplyPendingError, type ChannelAdapter } from "./adapter"
import { conversationKey, type SessionEntry } from "./contracts"
import { splitText } from "./message-formatter"
import { deadline } from "./adapters/http"

type DeliveryCommand = Parameters<OpenCorvusClient["channel"]["delivery"]>[0]["command"]
export type DeliveryDisposition = Extract<DeliveryCommand, { kind: "confirmed" | "rejected" }>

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
    private mirrorStdout = false,
  ) {}

  async send(adapter: ChannelAdapter, channel: string, thread: string, message: string) {
    const destination = adapter.replyDestination?.(channel, thread)
    if (destination?.status === "pending") throw new ReplyPendingError(adapter.platform, channel, destination)
    for (const part of splitText(message, channelTextLimit(adapter.platform))) {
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
      else console.warn("[ChannelRuntime] delivery failed", adapter.platform, channel, deliveryDiagnostic(error))
    }
  }

  async operate(platform: string, command: DeliveryCommand) {
    const result = await this.client.channel.delivery(
      { platform: ChannelId.parse(platform), command },
      { signal: deadline(30000, this.signal) },
    )
    this.signal.throwIfAborted()
    if (result.error || !result.data) throw new Error("Channel delivery operation failed: " + command.kind)
    return result.data
  }

  async mirrorMessage(entry: SessionEntry, messageID: string) {
    const { adapter, channel, thread, sessionId } = entry
    const result = await this.operate(adapter.platform, {
      kind: "mirror",
      sessionID: sessionId,
      messageID,
      channel,
      thread,
    })
    if (result.status === "conflict") throw new Error("Shared message outside current project")
    if (result.mirrored) this.mirrorSessions("assistant", result.mirrored, sessionId, [entry])
    return result.status
  }

  async reconcile(adapter: ChannelAdapter) {
    const platform = ChannelId.parse(adapter.platform)
    const operate = (command: DeliveryCommand) => this.operate(platform, command)
    // A page contains only the oldest outstanding part per destination. A confirmed
    // send exposes its successor. A failed head is revisited on the next wake.
    let after = 0
    let progressed = false
    const attempted = new Set<number>()
    while (!this.signal.aborted) {
      const page = await operate({ kind: "pending", after })
      if (!page.parts.length) {
        if (!progressed) return
        // Confirmations can expose an older successor behind the page cursor.
        after = 0
        progressed = false
        continue
      }
      const next = page.parts.at(-1)!.id
      if (next <= after) throw new Error("Channel delivery cursor did not advance")
      after = next
      await Promise.all(
        page.parts.map(async ({ id, part, channel, reply_to }) => {
          if (attempted.has(id)) return
          attempted.add(id)
          try {
            if (adapter.replyDestination?.(channel, reply_to)?.status === "pending") return
            // Complete local preparation before fencing the externally visible send.
            let send: () => Promise<{ receipt: string; providerID?: string }>
            try {
              send =
                part.kind === "text"
                  ? adapter.prepareSend
                    ? await adapter.prepareSend(channel, reply_to, part.text)
                    : () => adapter.sendMessage(channel, reply_to, part.text)
                  : await this.prepareImage(
                      adapter,
                      channel,
                      reply_to,
                      (await readStoredImage(this.client, part, this.signal))!,
                    )
            } catch (error) {
              if (error instanceof ChannelAddressError) {
                const detail = deliveryDiagnostic(error) || error.name
                const retired = await operate({ kind: "reject_local", id, evidence: detail })
                if (retired.status === "rejected_local") progressed = true
              }
              throw error
            }
            this.signal.throwIfAborted()
            const claim = await operate({ kind: "begin", id })
            if (claim.status !== "claimed" || !claim.attempt) return
            const attempt = claim.attempt
            let receipt
            try {
              receipt = await send()
            } catch (error) {
              if (error instanceof DeliveryRejectedError || error instanceof ReplyPendingError) {
                const detail = deliveryDiagnostic(error) || error.name
                await operate({ kind: "rejected", id, attempt, evidence: detail })
              }
              throw error
            }
            if (!receipt?.receipt?.trim()) throw new Error("Missing provider receipt")
            const settled = await operate({
              kind: "confirmed",
              id,
              attempt,
              receipt: receipt.receipt,
              providerID: receipt.providerID,
            })
            if (settled.status !== "confirmed") throw new Error("Provider receipt conflict")
            progressed = true
          } catch (error) {
            if (this.signal.aborted) return
            this.report(
              `Channel ${platform} delivery ${id}: ${deliveryDiagnostic(error)}`,
            )
          }
        }),
      )
      this.signal.throwIfAborted()
    }
  }

  async deliverImage(...args: Parameters<Delivery["prepareImage"]>) {
    return (await this.prepareImage(...args))()
  }

  private async prepareImage(
    adapter: ChannelAdapter,
    channel: string,
    thread: string,
    image: { mime: string; buffer: Buffer; filename: string },
    title?: string,
  ) {
    this.signal.throwIfAborted()
    const { mime, filename, buffer } = image
    const media = adapter.media
    if (media.kind === "binary") {
      if (media.prepare) return media.prepare(channel, thread, buffer, filename, title)
      return () => media.send(channel, thread, buffer, filename, title)
    }
    const { data, error, response } = await this.client.channel.attachment.create(
      { mime, filename, data: buffer.toString("base64") },
      { signal: deadline(30_000, this.signal), redirect: "error" },
    )
    if (error || !data?.url) {
      throw new Error(`Channel attachment publish failed (${response?.status ?? "transport error"})`)
    }
    this.signal.throwIfAborted()
    if (media.prepare) return media.prepare(channel, thread, data.url, filename, title)
    return () => media.send(channel, thread, data.url, filename, title)
  }

  mirror(
    kind: "user" | "assistant" | "system",
    text: string,
    info?: { sessionId?: string; platform?: string; channel?: string; thread?: string },
  ) {
    if (!this.mirrorStdout) return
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
