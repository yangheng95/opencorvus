import type { ChannelMessageResponse, OpenCorvusClient, Part, ToolPart } from "@opencorvus-ai/sdk"
import { attachmentNameFromUrl } from "@opencorvus-ai/transport-protocol"

const MAX_LENGTH = 3000

interface ImageAttachment {
  buffer: Buffer
  filename: string
  title: string
}

type AttachmentClient = Pick<OpenCorvusClient, "attachment">
type ControlResult = Extract<ChannelMessageResponse, { control_session_id: string }>
type StoredAttachment = NonNullable<ControlResult["attachments"]>[number]

export async function readStoredImage(client: AttachmentClient, item: StoredAttachment) {
  if (!item.mime.startsWith("image/")) return
  const location = attachmentNameFromUrl(item.url)
  if (!location) throw new Error("Channel image requires a canonical stored attachment URL")
  const result = await client.attachment.get(location, {
    parseAs: "arrayBuffer",
    signal: AbortSignal.timeout(30_000),
    redirect: "error",
  })
  if (result.error || !(result.data instanceof ArrayBuffer) || !result.data.byteLength) {
    throw new Error(`Channel attachment read failed (${result.response?.status ?? "transport error"})`)
  }
  return { buffer: Buffer.from(result.data), filename: item.filename ?? location.name, mime: item.mime }
}

async function extractToolImages(part: ToolPart, client: AttachmentClient): Promise<ImageAttachment[]> {
  if (part.state.status !== "completed") return []
  const images: ImageAttachment[] = []
  for (const att of part.state.attachments ?? []) {
    const image = await readStoredImage(client, att)
    if (image) images.push({ buffer: image.buffer, filename: image.filename, title: part.state.title })
  }
  return images
}

export async function formatResponse(parts: Part[], client: AttachmentClient) {
  const textLines: string[] = []
  const toolLines: string[] = []
  const images: ImageAttachment[] = []

  for (const part of parts) {
    if (part.type === "text") {
      textLines.push(part.text)
    } else if (part.type === "tool" && part.state.status === "completed") {
      toolLines.push(`*${part.tool}* - ${part.state.title}`)
      images.push(...await extractToolImages(part, client))
    }
  }

  let text = textLines.join("\n") || "I received your message but didn't have a response."

  if (toolLines.length > 0) {
    text += "\n\n" + toolLines.join("\n")
  }

  if (text.length > MAX_LENGTH) {
    text = text.slice(0, MAX_LENGTH - 3) + "..."
  }

  return { text, images }
}

export async function formatToolUpdate(part: ToolPart, client: AttachmentClient): Promise<{ text?: string; images: ImageAttachment[] }> {
  if (part.state.status !== "completed") return { images: [] }
  return { text: `*${part.tool}* - ${part.state.title}`, images: await extractToolImages(part, client) }
}
