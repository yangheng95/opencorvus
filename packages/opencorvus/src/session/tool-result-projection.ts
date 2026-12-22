import { baseMediaType, mediaInputModality } from "@opencorvus-ai/util/mime"
import { isDeepStrictEqual } from "node:util"
import { computerOutput, computerSafetyChecks, type ComputerCall } from "@/provider/computer-tool"
import { createHash } from "node:crypto"
import { AsyncLruCache } from "@/util/lru-cache"
import { cancellableBatch } from "@/util/queue"
import {
  type AdmitInput,
  type createImageProjection,
  projectInputs,
  verifiedOriginal,
  type VerifiedOriginal,
} from "./model-image-projection"
import {
  ATTACHMENT_WRITE_URL_PATTERN,
  attachmentNameFromUrl,
  MCP_TOOL_RESULT_METADATA_FIELD,
  mcpToolResultMetadata,
} from "@opencorvus-ai/transport-protocol"
import type { Provider } from "@/provider/provider"
import { decodeDataUrlBase64Bytes, decodeTextBytes } from "./text-mime"
import { attachmentIndexText, isTextAttachment, toolImageBindings } from "./attachment-index"
import { regionReceipt } from "./read-receipt"
import { ModelImagePreparationError, prepareModelToolImage } from "./model-image-input"
import type { Message } from "./message"

type ToolResultAttachment = Pick<Message.FilePart, "mime" | "url" | "filename" | "presentation">

type ResolvedToolResultAttachment = {
  mime: string
  bytes: Buffer
  sha256: string
  byteLength: number
  safeReference: string
  filename?: string
}

type ToolResultAttachmentContentPart = {
  type: "file"
  mediaType: string
  data: {
    type: "data"
    data: string
  }
  filename?: string
}

const attachmentDigest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")

const inlineAttachmentMime = (url: string, attachment: ToolResultAttachment): string => {
  const match = /^data:([^;,]+(?:;[^;,]+)*);base64,/i.exec(url)
  if (!match) {
    throw new Error(
      `Tool-result attachment ${attachment.filename ?? attachment.mime} must use a valid base64 data URL or canonical AttachmentStore URL`,
    )
  }
  return match[1]
}

const resolveToolResultAttachment = async (
  attachment: ToolResultAttachment,
  readOriginal: (file: ToolResultAttachment, admit?: AdmitInput) => Promise<VerifiedOriginal>,
  signal: AbortSignal,
  admit?: AdmitInput,
): Promise<ResolvedToolResultAttachment> => {
  signal.throwIfAborted()
  if (!attachment.mime.trim()) {
    throw new Error(`Tool-result attachment ${attachment.filename ?? "unnamed"} has an empty MIME type`)
  }

  if (attachment.url.startsWith("data:")) {
    const encodedMime = inlineAttachmentMime(attachment.url, attachment)
    if (encodedMime.toLowerCase() !== attachment.mime.toLowerCase()) {
      throw new Error(
        `Tool-result attachment ${attachment.filename ?? "inline attachment"} declares MIME ${attachment.mime} but its data URL declares ${encodedMime}`,
      )
    }
    await admit?.acquire()
    const bytes = decodeDataUrlBase64Bytes(
      attachment.url,
      `Message.toModelOutput tool-result attachment ${attachment.filename ?? attachment.mime}`,
    )
    return {
      mime: attachment.mime,
      bytes,
      sha256: attachmentDigest(bytes),
      byteLength: bytes.byteLength,
      safeReference: attachment.filename
        ? `inline attachment ${attachment.filename}`
        : `inline attachment (${attachment.mime})`,
      ...(attachment.filename ? { filename: attachment.filename } : {}),
    }
  }

  if (!attachmentNameFromUrl(attachment.url)) {
    throw new Error(
      `Tool-result attachment ${attachment.filename ?? attachment.mime} must use a valid base64 data URL or canonical AttachmentStore URL`,
    )
  }

  try {
    const { reference, bytes } = await readOriginal(attachment, admit)
    return {
      mime: reference.mime,
      bytes,
      sha256: reference.sha,
      byteLength: bytes.byteLength,
      safeReference: reference.url,
      ...((attachment.filename ?? reference.filename) ? { filename: attachment.filename ?? reference.filename } : {}),
    }
  } catch (error) {
    if (signal.aborted && Object.is(error, signal.reason)) throw error
    throw new Error(
      `Failed to validate tool-result attachment ${attachment.url}: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    )
  }
}

type PreparedImages = Awaited<ReturnType<typeof prepareModelToolImage>>

async function prepareToolImage(
  attachment: ResolvedToolResultAttachment,
  preserveFrame: boolean,
  interactive: boolean,
  signal: AbortSignal,
  needsImage?: (url: string) => boolean,
): Promise<PreparedImages> {
  // resolveToolResultAttachment verifies the original on every replay before
  // reaching this point. The canonical URL includes both project and digest.
  return prepareModelToolImage({
    preserveFrame,
    interactive,
    needsImage,
    mime: attachment.mime,
    bytes: attachment.bytes,
    source: attachment.filename ?? attachment.safeReference,
    verifiedURL: attachmentNameFromUrl(attachment.safeReference) ? attachment.safeReference : undefined,
  }, signal)
}

function unwrapToolModelOutputArgs(args: unknown): unknown {
  if (!args || typeof args !== "object" || Array.isArray(args)) return args
  const record = args as Record<string, unknown>
  if ("toolCallId" in record && "output" in record) return record.output
  return args
}

export const toolText = (value: string) => ({ type: "text" as const, value })

export async function projectToolResult(
  args: unknown,
  model: Provider.Model,
  tool: string | undefined,
  replay?: ReturnType<typeof createImageProjection>,
  partID?: string,
  computer?: ComputerCall,
) {
  const output = unwrapToolModelOutputArgs(args)
  if (typeof output === "string") return toolText(output)
  if (!output || typeof output !== "object" || Array.isArray(output)) {
    return { type: "json" as const, value: output as never }
  }

  const outputObject = output as {
    output?: string
    text?: string
    attachments?: ToolResultAttachment[]
    metadata?: unknown
  }
  // Keep the producer's protocol fact outside the prunable text payload.
  // ProviderTransform consumes it when encoding the final tool result.
  const mcpResult = mcpToolResultMetadata(outputObject.metadata)
  const protocolOptions = mcpResult
    ? { providerOptions: { [MCP_TOOL_RESULT_METADATA_FIELD]: mcpResult } }
    : {}
  const rawAttachments = outputObject.attachments ?? []
  if (computer) {
    const meta = outputObject.metadata as Record<string, unknown>
    const desktop = meta.computer as { sessionId?: string; screenshot?: { attachmentUrl?: string } } | undefined
    const attachment = rawAttachments[0]
    if (meta.ok !== true || !attachment || rawAttachments.length !== 1 || !attachmentNameFromUrl(attachment.url) ||
        desktop?.screenshot?.attachmentUrl !== attachment.url || desktop.sessionId !== computer.target?.desktopSessionId) {
      throw new Error("Computer output requires the original observation attachment")
    }
  }
  // All occurrences register their read before the first physical load.
  // Only repeat images spanning a replay need to outlive that read.
  const originals = rawAttachments.length > 1 ? new AsyncLruCache<string, VerifiedOriginal>(0) : undefined
  const batchLoad = originals?.load.bind(originals)
  const batch = replay?.batch ?? cancellableBatch()
  const readOriginal = (file: ToolResultAttachment, admit?: AdmitInput) => replay
    ? replay.readOriginal(file, admit, batchLoad)
    : verifiedOriginal(file, batchLoad, batch.signal, admit)
  const { ProviderTransform } = await import("@/provider/transform")
  const bindings = tool && rawAttachments.length ? toolImageBindings(tool, rawAttachments, outputObject.metadata, partID) : undefined
  const frameURLs = new Set<string>()
  for (const index of bindings?.fullFrames.keys() ?? []) frameURLs.add(rawAttachments[index]!.url)

  // Measured facts belong to the occurrence, independent of whether this
  // model and adapter can receive the pixels or share them with another slot.
  function describeImage(index: number, filename: string | undefined, delivery: string) {
    const name = filename ? ` ${JSON.stringify(filename)}` : ""
    const location = bindings?.locations[index]
    const occurrence = location ? `; read/write: ${location.locator}` : ""
    // Direct reads include the receipt in their output. Scripts can return arbitrary text.
    const selection = tool === "run_script" ? bindings?.fullFrames.get(index) : undefined
    const receipt = selection ? `; ${regionReceipt(selection.region, selection.source).preview}` : ""
    const source = partID ? location?.originalLocator : selection?.source
    const original = source ? `; original: ${source}` : ""
    return `Tool attachment ${index + 1}${name} -> ${delivery}${occurrence}${original}${receipt}`
  }

  type EncodedImage = {
    parts: ToolResultAttachmentContentPart[]
    geometry?: string
    presented?: { width: number; height: number }
    failure?: ModelImagePreparationError
  }
  const images = new Map<string, { frame: boolean; output: Promise<EncodedImage> }>()
  async function encodeImage(attachment: ResolvedToolResultAttachment, frame: boolean, interactive: boolean): Promise<EncodedImage> {
    try {
      const prepared = await prepareToolImage(attachment, frame, interactive, batch.signal, replay?.needsImage)
      batch.signal.throwIfAborted()
      return {
        parts: prepared.map(image => ({
          type: "file",
          mediaType: image.mime,
          data: {
            type: "data",
            data: replay ? replay.encode(image.bytes) : image.bytes.toString("base64"),
          },
        })),
        presented: interactive ? prepared[0]!.dimensions : undefined,
        geometry: interactive ? JSON.stringify({
          presentedWidth: prepared[0]!.dimensions!.width, presentedHeight: prepared[0]!.dimensions!.height,
        }) : prepared[0]?.note,
      }
    } catch (error) {
      if (!(error instanceof ModelImagePreparationError)) throw error
      return { parts: [], failure: error }
    }
  }

  // Finish each input while it owns the byte budget. Keep only the final
  // payload and its position, never the batch of verified original buffers.
  const verified = await projectInputs(batch, rawAttachments, async (value, index, admit) => {
    const shot = bindings?.interactive.get(index)
    if (shot && partID && replay?.omitted.get(partID)?.has(index)) {
      return { omitted: JSON.stringify({ screenshot: {
        ...shot, delivery: "reference_only", reason: "historical_screenshot_budget",
        attachmentUrl: value.url, locator: bindings?.locations[index]?.locator,
      } }) }
    }
    const attachment = await resolveToolResultAttachment(value, readOriginal, batch.signal, admit)
    batch.signal.throwIfAborted()
    const { mime, filename, safeReference, sha256, byteLength, bytes } = attachment
    const indexText = attachmentIndexText({ ...value, type: "file" })
    if (indexText) return { indexText, safeReference }
    if (isTextAttachment(attachment)) {
      return { text: [
        `[Tool-result text attachment: ${filename ?? safeReference}; mime=${mime}; ref=${safeReference}; sha256=${sha256}; bytes=${byteLength}]`,
        decodeTextBytes(bytes, mime),
      ].join("\n") }
    }
    const transport = ProviderTransform.toolResultAttachmentTransport(model, mime)
    if (transport.contentType === "unsupported") {
      const image = mediaInputModality(mime) === "image"
      const digestInRef = image && ATTACHMENT_WRITE_URL_PATTERN.exec(safeReference)?.[1] === sha256
      const identity = digestInRef ? safeReference : `${safeReference}; sha256=${sha256}`
      const evidence = `${mime}; ref=${identity}; bytes=${byteLength}; reason=${transport.reason}`
      const description = image
        ? describeImage(index, filename, `reference only; ${evidence}`)
        : evidence
      return { unsupported: `- ${description}` }
    }
    if (transport.contentType === "file-data") {
      return { file: {
        type: "file" as const,
        mediaType: baseMediaType(mime),
        data: { type: "data" as const, data: bytes.toString("base64") },
        ...(filename ? { filename } : {}),
      } }
    }

    // Distinct addresses (including inline data) can verify as the same
    // original. A diagnostic always supplies its full canvas, even if an
    // ordinary read at another address was prepared first.
    const key = JSON.stringify([mime, sha256, Boolean(shot)])
    const frame = frameURLs.has(value.url)
    let job = images.get(key)
    if (!job || (frame && !job.frame)) {
      job = { frame, output: encodeImage(attachment, frame, Boolean(shot)) }
      images.set(key, job)
    }
    const encoded = await job.output
    if (shot?.geometry && encoded.presented && (shot.geometry.presentedWidth !== encoded.presented.width ||
        shot.geometry.presentedHeight !== encoded.presented.height)) {
      throw new Error("Observation geometry disagrees with the verified screenshot dimensions.")
    }
    return { image: { key, mime, filename, safeReference, index } }
  })
  batch.signal.throwIfAborted()
  const decodedAttachmentText = verified.flatMap(item => item.text ? [item.text] : []).join("\n\n")
  const unsupportedTextRows = verified.flatMap(item => item.unsupported ? [item.unsupported] : [])
  const unsupportedText =
    unsupportedTextRows.length > 0
      ? [
          "Attachments remain tool-owned evidence because this provider transport cannot send them as typed tool results:",
          ...unsupportedTextRows,
        ].join("\n")
      : ""

  // Only input order assigns transport positions. A failed image contributes
  // zero pixels and a long one can contribute several panels.
  const attachmentParts: ToolResultAttachmentContentPart[] = []
  const imageNotes: string[] = verified.flatMap(item => item.omitted ? [item.omitted] : [])
  const ranges = new Map<string, string>()
  let nextImage = 1
  for (const item of verified) {
    if (item.file) attachmentParts.push(item.file)
    const attachment = item.image
    if (!attachment) continue
    const image = await images.get(attachment.key)!.output
    let range = ranges.get(attachment.key)
    if (!range) {
      const count = image.parts.length
      range = count === 0 ? "unavailable" : count === 1 ? `image ${nextImage}` : `images ${nextImage}-${nextImage + count - 1}`
      nextImage += count
      ranges.set(attachment.key, range)
      attachmentParts.push(...image.parts)
    }
    // A single image in a mixed file read still needs its verified
    // locator when a subsequent tool embeds the original.
    const ref = attachmentNameFromUrl(attachment.safeReference) ? `; ref=${attachment.safeReference}` : ""
    if (rawAttachments.length > 1 || ref || image.geometry) {
      const geometry = image.geometry ? `; ${image.geometry}` : ""
      const description = describeImage(attachment.index, attachment.filename, range + ref + geometry)
      imageNotes.push(`[model-image-input] ${description}`)
    }
    if (image.failure) {
      const source = attachment.filename ?? attachment.safeReference
      imageNotes.push(new ModelImagePreparationError(source, attachment.mime, image.failure.cause).message)
    }
  }
  if (computer) {
    const image = attachmentParts[0]
    if (image?.type !== "file" || !image.mediaType.startsWith("image/") || attachmentParts.length !== 1) {
      throw new Error("Invalid verified computer image")
    }
    const approved = computerSafetyChecks.parse((outputObject.metadata as Record<string, unknown>).acknowledgedSafetyChecks)
    if (!isDeepStrictEqual(approved, computer.pendingSafetyChecks)) throw new Error("Computer safety receipt mismatch")
    return computerOutput(`data:${image.mediaType};base64,${image.data.data}`, approved)
  }
  const baseText =
    typeof outputObject.text === "string"
      ? outputObject.text
      : typeof outputObject.output === "string"
        ? outputObject.output
        : ""
  // The stored transcript is historical. Only add a file locator when the
  // current project reference is not already visible (e.g. after import).
  const indexes = verified.flatMap(({ indexText, safeReference }) =>
    indexText && !baseText.includes(safeReference) ? [indexText] : [],
  )
  const text = [baseText, ...indexes, decodedAttachmentText, unsupportedText, ...imageNotes]
    .filter((item) => item.length > 0)
    .join("\n\n")

  if (attachmentParts.length === 0) {
    if (text.length > 0 || mcpResult) {
      return { type: mcpResult?.is_error ? "error-text" as const : "text" as const, value: text, ...protocolOptions }
    }
    return { type: "json" as const, value: outputObject as never }
  }
  return {
    type: "content" as const,
    value: [
      ...(text.length > 0 ? [{ type: "text" as const, text }] : []),
      ...attachmentParts.map((part, index) => index === 0 && mcpResult ? { ...part, ...protocolOptions } : part),
    ],
  }
}
