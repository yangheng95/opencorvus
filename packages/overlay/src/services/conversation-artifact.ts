import type { TaskTurnArtifactDetailsResponse, TaskTurnArtifactsResponse } from "@opencorvus-ai/sdk"
import { boardStore } from "../store/board"
import { ApiError, apiJson, apiRequest, assertApiAuthorityCurrent, captureApiAuthority, type ApiAuthority } from "./api"
import { activeProjectDirectory } from "./project-directory"
import { taskScopedPath } from "./task-path"
import { decodeText, TextDecodingError } from "@opencorvus-ai/util/text-decoding"

export type ArtifactReadLocator = Record<string, unknown> & { source: string }

type ArtifactByteChunk = {
  mediaType: string
  byteStart: number
  byteEnd: number
  totalBytes: number
  sha256: string
  filename?: string
  bytes: Uint8Array
}

export type ConversationArtifactContent = {
  locator: ArtifactReadLocator
  mediaType: string
  sha256: string
  totalBytes: number
  text?: string
  bytes: Uint8Array
  decodingError?: TextDecodingError
  filename?: string
}

const READ_CHUNK_BYTES = 64 * 1024
const CONTENT_RANGE = /^bytes (\d+)-(\d+)\/(\d+)$/
const EMPTY_CONTENT_RANGE = /^bytes \*\/(\d+)$/
const SHA256_ETAG = /^"sha256:([a-f0-9]{64})"$/
const ATTACHMENT_FILENAME = /^attachment; filename\*=UTF-8''(.+)$/

function responseHeader(headers: Record<string, string>, name: string): string {
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase())
  if (!entry || !entry[1]) throw new Error(`Artifact byte response has no ${name} header`)
  return entry[1]
}

export function parseContentRange(value: string): { byteStart: number; byteEnd: number; totalBytes: number } {
  const empty = EMPTY_CONTENT_RANGE.exec(value)
  if (empty) {
    const totalBytes = Number(empty[1])
    if (!Number.isSafeInteger(totalBytes)) throw new Error("Artifact byte response Content-Range is inconsistent")
    return { byteStart: totalBytes, byteEnd: totalBytes, totalBytes }
  }
  const match = CONTENT_RANGE.exec(value)
  if (!match) throw new Error("Artifact byte response has an invalid Content-Range")
  const byteStart = Number(match[1])
  const byteEnd = Number(match[2]) + 1
  const totalBytes = Number(match[3])
  if (
    !Number.isSafeInteger(byteStart) ||
    !Number.isSafeInteger(byteEnd) ||
    !Number.isSafeInteger(totalBytes) ||
    byteStart < 0 ||
    byteEnd <= byteStart ||
    byteEnd > totalBytes
  ) {
    throw new Error("Artifact byte response Content-Range is inconsistent")
  }
  return { byteStart, byteEnd, totalBytes }
}

function parseETag(value: string): string {
  const match = SHA256_ETAG.exec(value)
  if (!match) throw new Error("Artifact byte response has an invalid ETag")
  return match[1]!
}

function parseAttachmentFilename(value: string): string | undefined {
  if (value === "inline") return undefined
  const match = ATTACHMENT_FILENAME.exec(value)
  if (!match) throw new Error("Artifact byte response has an invalid Content-Disposition")
  return decodeURIComponent(match[1]!)
}

async function readChunk(input: {
  authority: ApiAuthority
  directory: string
  taskID: string
  locator: ArtifactReadLocator
  byteOffset: number
  signal?: AbortSignal
}): Promise<ArtifactByteChunk> {
  const path = taskScopedPath(input.taskID, input.directory, "/artifact-read")
  const method = "POST" as const
  const response = await apiRequest<Uint8Array>(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      locator: input.locator,
      byte_offset: input.byteOffset,
      max_bytes: READ_CHUNK_BYTES,
    }),
    responseKind: "binary",
    authority: input.authority,
    signal: input.signal,
  })
  if (!response.ok) throw new ApiError(response.status, path, response.body, response.headers, method)
  const range = parseContentRange(responseHeader(response.headers, "Content-Range"))
  const filename = parseAttachmentFilename(responseHeader(response.headers, "Content-Disposition"))
  const bytes = response.body
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== range.byteEnd - range.byteStart) {
    throw new Error("Artifact byte response body does not match Content-Range")
  }
  return {
    ...range,
    filename,
    mediaType: responseHeader(response.headers, "Content-Type"),
    sha256: parseETag(responseHeader(response.headers, "ETag")),
    bytes,
  }
}

export async function loadConversationArtifactFile(
  input: Parameters<typeof loadConversationArtifactContent>[0] & { filename: string },
): Promise<File> {
  const content = await loadConversationArtifactContent(input)
  input.signal?.throwIfAborted()
  return new File([new Uint8Array(content.bytes).buffer], input.filename.split(/[\\/]/).at(-1)!, { type: content.mediaType })
}

export async function loadConversationArtifactContent(input: {
  authority?: ApiAuthority
  directory?: string
  taskID: string
  locator: ArtifactReadLocator
  signal?: AbortSignal
}): Promise<ConversationArtifactContent> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  const directory = input.directory ?? activeProjectDirectory()
  let offset = 0
  let first: ArtifactByteChunk | undefined
  const chunks: Uint8Array[] = []
  for (;;) {
    input.signal?.throwIfAborted()
    const chunk = await readChunk({ ...input, authority, directory, byteOffset: offset })
    if (chunk.byteStart !== offset) throw new Error("Artifact read returned a discontinuous byte range")
    first ??= chunk
    const { mediaType, sha256, totalBytes, filename } = first
    if (
      chunk.mediaType !== mediaType || chunk.sha256 !== sha256 ||
      chunk.totalBytes !== totalBytes || chunk.filename !== filename
    ) {
      throw new Error("Artifact read metadata changed between chunks")
    }
    chunks.push(chunk.bytes)
    if (chunk.byteEnd === totalBytes) {
      let bytes = chunk.bytes
      if (chunks.length > 1) {
        bytes = new Uint8Array(totalBytes)
        let cursor = 0
        for (const part of chunks) {
          bytes.set(part, cursor)
          cursor += part.byteLength
        }
      }
      assertApiAuthorityCurrent(authority)
      const content = { locator: input.locator, mediaType, sha256, totalBytes, bytes }
      if (filename !== undefined) return { ...content, filename }
      try {
        return { ...content, text: decodeText(bytes, mediaType) }
      } catch (error) {
        if (!(error instanceof TextDecodingError)) throw error
        return { ...content, decodingError: error }
      }
    }
    if (chunk.byteEnd <= offset) throw new Error("Artifact read did not advance")
    offset = chunk.byteEnd
  }
}

export type TurnReceipt = Omit<TaskTurnArtifactsResponse[number], "task"> & {
  task: TaskTurnArtifactsResponse[number]["task"] & { catalogAvailable?: boolean }
}
export type TurnDetail = TaskTurnArtifactDetailsResponse[number]

type Catalog = Map<string | null, TurnDetail>
const pendingCatalogs = new Map<string, Promise<Catalog>>()

/** A child Task may have several Mission receipts. Share the in-flight read,
 * retaining large catalogs only in the disclosure or panel that requested one. */
export function loadTurnCatalog(receipt: TurnReceipt, turns: readonly TurnReceipt[] = [receipt]) {
  const authority = captureApiAuthority()
  const epoch = boardStore.selectEpoch
  const directory = activeProjectDirectory()
  const query = new URLSearchParams({ scope: receipt.scope })
  if (receipt.scope === "task") query.set("message_ids", turns.map(turn => turn.messageID).join(","))
  const path = taskScopedPath(receipt.task.id, directory, `/turn-artifacts/detail?${query}`)
  const key = JSON.stringify([authority.revision, epoch, path])
  const pending = pendingCatalogs.get(key)
  if (pending) return pending
  const request = apiJson<TaskTurnArtifactDetailsResponse>(path, { authority }).then((rows) => {
    assertApiAuthorityCurrent(authority)
    if (epoch !== boardStore.selectEpoch || directory !== activeProjectDirectory()) {
      throw new DOMException("Delivery selection changed", "AbortError")
    }
    const catalog: Catalog = new Map()
    for (const row of rows) {
      if (!Array.isArray(row.entries) || !Array.isArray(row.declaredOutputs) || !Array.isArray(row.providerErrors) ||
          (receipt.scope === "mission" ? row.messageID !== null : !row.messageID)) {
        throw new Error("Invalid delivery catalog")
      }
      catalog.set(row.messageID, row)
    }
    return catalog
  }).finally(() => pendingCatalogs.delete(key))
  pendingCatalogs.set(key, request)
  return request
}

export function turnDetail(catalog: Catalog, receipt: TurnReceipt) {
  return catalog.get(receipt.scope === "mission" ? null : receipt.messageID)
}
