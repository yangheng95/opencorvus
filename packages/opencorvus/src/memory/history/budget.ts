import { sliceUtf16, splitsSurrogatePair } from "@/util/utf8"
import {
  type ContextMessage,
  type SearchResponse,
  type ContextResponse,
  MAX_RESPONSE_BYTES,
  MAX_METADATA_PREVIEW_CHARS,
} from "./contracts"
import { sanitizeConversationSearchText } from "../sanitize-text"

export function bm25RankToScore(rank: number): number {
  const value = Math.abs(rank)
  return 1 / (1 + Math.exp(-(value - 1) * 1.5))
}

export function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(value)))
}

function serializedByteLength(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8")
}

export function truncateUtf16Safe(
  text: string,
  maxChars: number,
): { text: string; truncated: boolean; totalChars: number } {
  const totalChars = text.length
  if (totalChars <= maxChars) return { text, truncated: false, totalChars }
  if (maxChars <= 0) return { text: "", truncated: true, totalChars }
  return { text: `${sliceUtf16(text, 0, maxChars - 1)}…`, truncated: true, totalChars }
}

export function targetPage(source: ContextMessage, start: number, maxChars: number): ContextMessage {
  const { text, totalChars } = source
  let offset = start < 0 ? Math.max(0, totalChars + start) : Math.min(totalChars, start)
  if (splitsSurrogatePair(text, offset)) offset += start < 0 ? 1 : -1
  const page = sliceUtf16(text, offset, offset + maxChars)
  const end = offset + page.length
  return {
    ...source,
    isTarget: true,
    text: page,
    offset,
    nextOffset: end < totalChars ? end : null,
    truncated: offset > 0 || end < totalChars,
  }
}

export function safeSessionTitle(title: string): string {
  const cleaned = sanitizeConversationSearchText(title)
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim()
  return cleaned || "Untitled session"
}

function projectMessageMetadata(message: ContextMessage, maxChars: number): ContextMessage {
  const author = truncateUtf16Safe(message.author, maxChars)
  const projectLabels = (labels: string[] | undefined) =>
    labels?.slice(0, maxChars).map((label) => truncateUtf16Safe(label, maxChars).text)
  const attachments = projectLabels(message.attachments)
  // Keep whole identities and a usable first reference even under byte pressure.
  const refs = message.attachmentRefs?.slice(0, Math.max(1, maxChars))
  const shortenedRefs = refs?.length !== message.attachmentRefs?.length
  const toolNames = projectLabels(message.toolNames)
  const changed =
    author.truncated ||
    shortenedRefs ||
    (message.attachments !== undefined &&
      (attachments!.length !== message.attachments.length ||
        attachments!.some((label, index) => label !== message.attachments![index]))) ||
    (message.toolNames !== undefined &&
      (toolNames!.length !== message.toolNames.length ||
        toolNames!.some((label, index) => label !== message.toolNames![index])))
  if (!changed) return message
  return {
    ...message,
    author: author.text,
    ...(attachments ? { attachments, attachmentCount: message.attachmentCount ?? message.attachments!.length } : {}),
    ...(shortenedRefs && refs
      ? {
          attachmentRefs: refs,
          nextAttachmentOffset: (message.attachmentOffset ?? 0) + refs.length,
        }
      : {}),
    ...(toolNames ? { toolNames, toolNameCount: message.toolNameCount ?? message.toolNames!.length } : {}),
    ...(author.truncated ? { authorTotalChars: message.authorTotalChars ?? author.totalChars } : {}),
    metadataTruncated: true,
  }
}

/** Fit variable display metadata against the actual complete JSON page, preserving canonical identities and text. */
export function fitResponseMetadata<T extends SearchResponse | ContextResponse>(
  payload: T,
  neighbor?: ContextMessage,
): T | undefined {
  if (serializedByteLength(payload) <= MAX_RESPONSE_BYTES) return payload
  const project = (limit: number): T =>
    ({
      ...payload,
      truncated: true,
      ...("results" in payload
        ? {
            results: payload.results.map((item) => ({
              ...item,
              context: {
                ...item.context,
                before: item.context.before.map((message) => projectMessageMetadata(message, limit)),
                after: item.context.after.map((message) => projectMessageMetadata(message, limit)),
              },
            })),
          }
        : {
            messages: payload.messages.map((message) =>
              neighbor && message !== neighbor ? message : projectMessageMetadata(message, limit),
            ),
          }),
    }) as T
  const preview = project(MAX_METADATA_PREVIEW_CHARS)
  if (serializedByteLength(preview) <= MAX_RESPONSE_BYTES) return preview
  let best = project(0)
  if (serializedByteLength(best) > MAX_RESPONSE_BYTES) return undefined
  let low = 0,
    high = MAX_METADATA_PREVIEW_CHARS - 1
  while (low <= high) {
    const middle = Math.floor((low + high) / 2),
      candidate = project(middle)
    if (serializedByteLength(candidate) <= MAX_RESPONSE_BYTES) {
      best = candidate
      low = middle + 1
    } else high = middle - 1
  }
  return best
}

export function requireResponseBudget<T extends SearchResponse | ContextResponse>(payload: T): T {
  const fitted = fitResponseMetadata(payload)
  if (!fitted) throw new RangeError("Historical evidence identity and target text exceed the response byte budget")
  return fitted
}
