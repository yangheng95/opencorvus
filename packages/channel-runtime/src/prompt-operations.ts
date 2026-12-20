import { createHash } from "node:crypto"
import type { OpenCorvusClient } from "@opencorvus-ai/sdk"
import type { IncomingMessage, ChannelAdapter } from "./adapter"
import type { Delivery } from "./delivery"

export async function submitPrompt(
  client: OpenCorvusClient,
  signal: AbortSignal,
  delivery: Delivery,
  sessionID: string,
  text: string,
  source: IncomingMessage,
  adapter: ChannelAdapter,
) {
  signal.throwIfAborted()
  const messageID = `msg_h${createHash("sha256")
    .update(`channel-session-prompt\0${source.platform}\0${source.channel}\0${source.thread}\0${source.id}`)
    .digest("hex")
    .slice(0, 19)}`

  try {
    const result = await client.session.prompt({ sessionID, messageID, parts: [{ type: "text", text }] }, { signal })
    if (result.error) throw new Error("Session prompt failed")
  } catch (error) {
    if (signal.aborted) return
    const notice = "Failed to send prompt."
    delivery.mirror("system", notice, { ...source, sessionId: sessionID })
    await delivery.send(adapter, source.channel, source.thread, notice)
  }
}
