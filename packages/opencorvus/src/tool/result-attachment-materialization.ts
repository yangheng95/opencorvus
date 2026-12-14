import { Identifier } from "@/id/id"
import type { Message } from "@/session/message"
import { AttachmentStore } from "@/storage/attachment-store"
import { findNextInlineBase64DataUrl } from "@/util/inline-base64"
import { decodeDataUrlBase64Bytes } from "@/session/text-mime"
export { redactToolDiagnosticValue } from "./diagnostic-value"

type MaterializationContext = {
  projectID: string | (() => string)
  resolvedProjectID?: string
  references: Map<string, AttachmentStore.Reference>
  memo: WeakMap<object, unknown>
  ancestors: WeakSet<object>
}

type OutputFiles = Map<string, AttachmentStore.Reference>

async function materializeString(
  input: string,
  context: MaterializationContext,
  filename?: string,
  files?: OutputFiles,
): Promise<string> {
  const first = findNextInlineBase64DataUrl(input, 0)
  if (!first) return input
  const chunks: string[] = []
  let cursor = 0
  let span: ReturnType<typeof findNextInlineBase64DataUrl> = first
  while (span) {
    if (span.start > cursor) {
      chunks.push(input.slice(cursor, span.start))
    }
    const dataUrl = input.slice(span.start, span.end)
    let reference = context.references.get(dataUrl)
    if (!reference) {
      if (!span.mime) {
        throw new Error("Tool result inline base64 data URL must declare a media type")
      }
      const bytes = decodeDataUrlBase64Bytes(dataUrl, "materializeToolResultInlineAttachments")
      context.resolvedProjectID ??=
        typeof context.projectID === "function" ? context.projectID() : context.projectID
      reference = await AttachmentStore.write(context.resolvedProjectID, bytes, span.mime, filename)
      context.references.set(dataUrl, reference)
    }
    files?.set(reference.url, reference)
    chunks.push(reference.url)
    cursor = span.end
    span = findNextInlineBase64DataUrl(input, cursor)
  }
  if (cursor < input.length) {
    chunks.push(input.slice(cursor))
  }
  return chunks.join("")
}

async function materializeValue(value: unknown, context: MaterializationContext, files?: OutputFiles): Promise<unknown> {
  if (typeof value === "string") return materializeString(value, context)
  if (!value || typeof value !== "object") return value
  if (context.ancestors.has(value)) {
    throw new Error("Tool result metadata must not contain cyclic values")
  }
  const memoized = context.memo.get(value)
  if (memoized !== undefined) return memoized
  context.ancestors.add(value)
  try {
    if (Array.isArray(value)) {
      const output: unknown[] = []
      context.memo.set(value, output)
      for (const item of value) output.push(await materializeValue(item, context))
      return output
    }
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) {
      const toJSON = (value as { toJSON?: unknown }).toJSON
      if (typeof toJSON !== "function") {
        throw new Error("Tool result metadata must contain only JSON-serializable values")
      }
      return materializeValue(toJSON.call(value), context)
    }
    const record = value as Record<string, unknown>
    let inlineAttachmentUrl: string | undefined
    if (
      typeof record.url === "string" &&
      record.url.startsWith("data:") &&
      typeof record.mime === "string"
    ) {
      const declaredMime = record.mime.toLowerCase()
      const span = findNextInlineBase64DataUrl(record.url)
      if (span?.start !== 0 || span.end !== record.url.length) {
        throw new Error("Tool result attachment URL must be a single complete inline base64 data URL")
      }
      if (!span.mime || span.mime.toLowerCase() !== declaredMime) {
        throw new Error(
          `Tool result attachment MIME ${record.mime} does not match its inline data URL media type`,
        )
      }
      inlineAttachmentUrl = record.url
    }
    const output: Record<string, unknown> = {}
    context.memo.set(value, output)
    const bodyKey = typeof record.output === "string" ? "output" : "text"
    for (const [key, item] of Object.entries(record)) {
      if (files && key === bodyKey && typeof item === "string") {
        output[key] = await materializeString(item, context, undefined, files)
        continue
      }
      output[key] = key === "url" && inlineAttachmentUrl !== undefined
        ? await materializeString(inlineAttachmentUrl, context, typeof record.filename === "string" ? record.filename : undefined)
        : await materializeValue(item, context)
    }
    return output
  } finally {
    context.ancestors.delete(value)
  }
}

function cloneInputValue(value: unknown, memo: WeakMap<object, unknown>, ancestors: WeakSet<object>): unknown {
  if (!value || typeof value !== "object") return value
  if (ancestors.has(value)) throw new Error("Tool input must not contain cyclic values")
  const memoized = memo.get(value)
  if (memoized !== undefined) return memoized
  ancestors.add(value)
  try {
    if (Array.isArray(value)) {
      const output: unknown[] = []
      memo.set(value, output)
      for (const item of value) output.push(cloneInputValue(item, memo, ancestors))
      return output
    }
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) {
      const toJSON = (value as { toJSON?: unknown }).toJSON
      if (typeof toJSON !== "function") throw new Error("Tool input must contain only JSON-serializable values")
      return cloneInputValue(toJSON.call(value), memo, ancestors)
    }
    const output: Record<string, unknown> = {}
    memo.set(value, output)
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      output[key] = cloneInputValue(item, memo, ancestors)
    }
    return output
  } finally {
    ancestors.delete(value)
  }
}

/**
 * Clone the exact executed tool input without treating source text as a binary-result producer.
 * Binary result attachments use the separate content-addressed materialization boundary below.
 */
export function cloneToolInputForPersistence<T>(value: T): T {
  return cloneInputValue(value, new WeakMap(), new WeakSet()) as T
}

/**
 * Materialize inline binary data URLs emitted inside tool output or metadata.
 *
 * Tool results are a producer boundary: binary bytes become content-addressed
 * AttachmentStore objects before Session.updatePart persists the result. The
 * surrounding text remains intact and contains the durable attachment URL.
 */
export async function materializeToolResultInlineAttachments<T>(input: {
  projectID: string | (() => string)
  value: T
  owner?: Pick<Message.FilePart, "sessionID" | "messageID">
}): Promise<T> {
  const files: OutputFiles | undefined = input.owner && new Map()
  const result = await materializeValue(input.value, {
    projectID: input.projectID,
    references: new Map(),
    memo: new WeakMap(),
    ancestors: new WeakSet(),
  }, files)
  // Only the producer knows which links originated here. Explicit file delivery
  // wins over an index for the same bytes, regardless of object key order.
  if (files?.size && input.owner) {
    const record = result as { attachments?: Message.FilePart[] }
    for (const file of record.attachments ?? []) files.delete(file.url)
    for (const { url, mime } of files.values()) {
      record.attachments ??= []
      record.attachments.push({
        type: "file", id: Identifier.ascending("part"),
        sessionID: input.owner.sessionID, messageID: input.owner.messageID,
        presentation: "attachment-index", url, mime,
      })
    }
  }
  return result as T
}
