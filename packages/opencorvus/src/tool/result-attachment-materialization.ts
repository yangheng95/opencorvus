import { Identifier } from "@/id/id"
import type { Message } from "@/session/message"
import { AttachmentStore } from "@/storage/attachment-store"
import { findNextInlineBase64DataUrl, inlineBase64DataUrlSnippet } from "@/util/inline-base64"
import { decodeBase64Candidate, decodeRawBase64Payload } from "@/util/base64"
export { redactToolDiagnosticValue } from "./diagnostic-value"

type MaterializationContext = {
  signal?: AbortSignal
  projectID: string | (() => string)
  resolvedProjectID?: string
  references: Map<string, AttachmentStore.Reference>
  memo: WeakMap<object, unknown>
  ancestors: WeakSet<object>
}

type OutputFiles = Map<string, AttachmentStore.Reference>

// RFC 2397 allows a missing type, including a charset parameter on its own.
const mediaType = (mime: string) => mime.toLowerCase() || "text/plain"

async function materializeString(
  input: string,
  context: MaterializationContext,
  files?: OutputFiles,
  declared?: { filename?: string },
): Promise<string> {
  const first = findNextInlineBase64DataUrl(input, 0)
  if (!first) return input
  const chunks: string[] = []
  let cursor = 0
  let span: ReturnType<typeof findNextInlineBase64DataUrl> = first
  while (span) {
    context.signal?.throwIfAborted()
    if (span.start > cursor) {
      chunks.push(input.slice(cursor, span.start))
    }
    const dataUrl = input.slice(span.start, span.end)
    let reference = context.references.get(dataUrl)
    if (!reference) {
      const payload = dataUrl.slice(span.header.length)
      const bytes = declared
        ? decodeRawBase64Payload(payload, "materializeToolResultInlineAttachments")
        : decodeBase64Candidate(payload)
      if (bytes) {
        context.resolvedProjectID ??=
          typeof context.projectID === "function" ? context.projectID() : context.projectID
        reference = await AttachmentStore.write(context.resolvedProjectID, bytes, mediaType(span.mime), declared?.filename, context.signal)
        context.references.set(dataUrl, reference)
      }
    }
    if (reference) files?.set(reference.url, reference)
    chunks.push(reference?.url ?? inlineBase64DataUrlSnippet(span))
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
    let attachment: { url: string; mime: string; filename?: string } | undefined
    if (
      typeof record.url === "string" &&
      /^data:/i.test(record.url) &&
      typeof record.mime === "string"
    ) {
      const declaredMime = record.mime.toLowerCase()
      const span = findNextInlineBase64DataUrl(record.url)
      if (span?.start !== 0 || span.end !== record.url.length) {
        throw new Error("Tool result attachment URL must be a single complete inline base64 data URL")
      }
      if (mediaType(span.mime) !== declaredMime) {
        throw new Error(
          `Tool result attachment MIME ${record.mime} does not match its inline data URL media type`,
        )
      }
      attachment = { url: record.url, mime: declaredMime, filename: typeof record.filename === "string" ? record.filename : undefined }
    }
    const output: Record<string, unknown> = {}
    context.memo.set(value, output)
    const bodyKey = typeof record.output === "string" ? "output" : "text"
    for (const [key, item] of Object.entries(record)) {
      if (key === "url" && attachment) {
        output.url = await materializeString(attachment.url, context, undefined, attachment)
      } else if (key === "mime" && attachment) {
        output.mime = attachment.mime
      } else if (key === bodyKey && typeof item === "string") {
        output[key] = await materializeString(item, context, files)
      } else {
        output[key] = await materializeValue(item, context)
      }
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

type ResultInput<T> = { signal?: AbortSignal; projectID: string | (() => string); value: T }
type Owner = Pick<Message.FilePart, "sessionID" | "messageID">
export type ToolResultFile = AttachmentStore.Reference & Pick<Message.FilePart, "presentation">

export function toolResultFileParts(files: readonly ToolResultFile[], owner: Owner): Message.FilePart[] {
  return files.map(({ url, mime, filename, presentation }) => ({
    type: "file", id: Identifier.ascending("part"), sessionID: owner.sessionID, messageID: owner.messageID,
    mime, url, ...(filename && { filename }), ...(presentation && { presentation }),
  }))
}

/** Persist inline bytes before result binding. A file explicitly delivered
 * by the producer takes precedence over an index for the same original. */
export async function materializeToolResultData<T>(input: ResultInput<T>) {
  const files: OutputFiles = new Map()
  const result = await materializeValue(input.value, {
    signal: input.signal,
    projectID: input.projectID,
    references: new Map(),
    memo: new WeakMap(),
    ancestors: new WeakSet(),
  }, files) as T
  if (files.size) {
    const declared = (result as { attachments?: { url: string }[] }).attachments
    for (const file of declared ?? []) files.delete(file.url)
  }
  const indexes: ToolResultFile[] = Array.from(files.values(), (file) => ({ ...file, presentation: "attachment-index" }))
  return { result, indexes }
}

export async function materializeToolResultInlineAttachments<T>(input: ResultInput<T> & { owner?: Owner }): Promise<T> {
  const { result, indexes } = await materializeToolResultData(input)
  if (input.owner && indexes.length) {
    const record = result as { attachments?: Message.FilePart[] }
    record.attachments = [...(record.attachments ?? []), ...toolResultFileParts(indexes, input.owner)]
  }
  return result
}
