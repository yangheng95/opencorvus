import type { ExportSessionResponse } from "@opencorvus-ai/sdk"
import { parseAttachmentResourceUrl } from "@opencorvus-ai/transport-protocol"
import { BlobReader, BlobWriter, TextReader, ZipWriter } from "@zip.js/zip.js"
import { apiJson, assertApiAuthorityCurrent, type ApiAuthority } from "./api"
import { artifactExportFilenames, ArtifactFilenameLimitError } from "./artifact-export"
import { attachmentDownloadFilename, type StoredAttachmentReference } from "./attachment-reference"
import { artifactExportBlob } from "./file-download"
import {
  CONVERSATION_FILENAME_BYTE_LIMIT,
  conversationAttachmentUrls,
  conversationExport,
  type ConversationExportInput,
  type ConversationExportOptions,
} from "./conversation-export"

export const CONVERSATION_BUNDLE_LIMITS = Object.freeze({ attachments: 128, bytes: 256 * 1024 * 1024 })
export type ConversationBundleOptions = Omit<ConversationExportOptions, "format" | "attachmentDestination">

class ConversationBundleError extends Error {
  override readonly name = "ConversationBundleError"
  constructor(
    readonly code: "ATTACHMENT_COUNT_LIMIT" | "ATTACHMENT_BYTES_LIMIT" | "ATTACHMENT_REFERENCE_INVALID" | "ATTACHMENT_SIZE_MISMATCH",
    readonly subject: string,
    options?: ErrorOptions,
  ) {
    super(`Conversation bundle ${code}: ${subject}`, options)
  }
}

function assertCount(count: number): void {
  if (count > CONVERSATION_BUNDLE_LIMITS.attachments) {
    throw new ConversationBundleError("ATTACHMENT_COUNT_LIMIT", `${count}/${CONVERSATION_BUNDLE_LIMITS.attachments}`)
  }
}

/** One ZIP author for a complete, identity-checked snapshot and its selected resources. */
export async function createConversationBundle(
  exported: ConversationExportInput,
  options: ConversationBundleOptions,
  references: readonly StoredAttachmentReference[],
  readAttachment: (reference: StoredAttachmentReference) => Promise<Blob>,
  signal: AbortSignal,
): Promise<{ filename: string; mime: string; blob: Blob }> {
  signal.throwIfAborted()
  const urls = conversationAttachmentUrls(exported, options.sessionID)
  assertCount(urls.length)
  if (references.length !== urls.length) throw new ConversationBundleError("ATTACHMENT_REFERENCE_INVALID", "references.length")
  let bytes = 0
  const namedReferences = references.map((reference, index) => {
    const resource = parseAttachmentResourceUrl(urls[index]!)
    if (!resource || !reference || typeof reference !== "object" || reference.url !== resource.url || typeof reference.filename !== "string" || !reference.filename.trim() ||
      typeof reference.mime !== "string" || !reference.mime.trim() || typeof reference.sha !== "string" || !/^[a-f0-9]{64}$/.test(reference.sha) ||
      !Number.isSafeInteger(reference.size) || reference.size < 0) {
      throw new ConversationBundleError("ATTACHMENT_REFERENCE_INVALID", urls[index]!)
    }
    bytes += reference.size
    if (bytes > CONVERSATION_BUNDLE_LIMITS.bytes) {
      throw new ConversationBundleError("ATTACHMENT_BYTES_LIMIT", `${bytes}/${CONVERSATION_BUNDLE_LIMITS.bytes}`)
    }
    return resource.downloadFilename === undefined ? reference : { ...reference, filename: resource.downloadFilename }
  })
  let filenames: string[]
  try {
    filenames = artifactExportFilenames(namedReferences.map(attachmentDownloadFilename), { byteLimit: CONVERSATION_FILENAME_BYTE_LIMIT })
  } catch (error) {
    if (error instanceof ArtifactFilenameLimitError) {
      throw new ConversationBundleError("ATTACHMENT_REFERENCE_INVALID", error.filename, { cause: error })
    }
    throw error
  }
  const files = namedReferences.map((reference, index) => ({ ...reference, path: `attachments/${filenames[index]!}` }))
  const paths = new Map(files.map((file, index) => [urls[index]!, file.path.split("/").map(encodeURIComponent).join("/")]))
  const destination = { kind: "bundle" as const, paths }
  const markdown = conversationExport(exported, { ...options, attachmentDestination: destination, format: "markdown" })
  const original = conversationExport(exported, { ...options, attachmentDestination: destination, format: "json" })
  const manifest = { schemaVersion: 1, sessionID: options.sessionID, files }
  const textEntries: Array<readonly [string, string]> = [
    ["conversation.md", markdown.text],
    ["conversation.json", original.text],
    ["attachments.json", JSON.stringify(manifest, null, 2) + "\n"],
  ]
  if (Array.isArray(exported.artifacts) && exported.artifacts.length > 0) {
    const artifactsManifest = {
      schemaVersion: 1,
      sessionID: options.sessionID,
      artifacts: exported.artifacts,
    }
    textEntries.push(["artifacts.json", JSON.stringify(artifactsManifest, null, 2) + "\n"])
  }
  const zip = new ZipWriter(new BlobWriter("application/zip"), { level: 0 })
  let failed = false
  let writeFailure: unknown
  try {
    for (const [name, text] of textEntries) {
      signal.throwIfAborted()
      await zip.add(name, new TextReader(text), { signal, useWebWorkers: false })
    }
    for (const file of files) {
      signal.throwIfAborted()
      const blob = await readAttachment(file)
      signal.throwIfAborted()
      if (blob.size !== file.size) throw new ConversationBundleError("ATTACHMENT_SIZE_MISMATCH", file.url)
      await zip.add(file.path, new BlobReader(blob), { signal, useWebWorkers: false })
    }
  } catch (error) {
    failed = true
    writeFailure = error
  }
  let blob: Blob
  try {
    blob = await zip.close()
  } catch (error) {
    if (failed) throw new AggregateError([writeFailure, error], "Conversation bundle write and cleanup failed")
    throw error
  }
  if (failed) throw writeFailure
  signal.throwIfAborted()
  return { filename: `${markdown.filename.slice(0, -3)}.zip`, mime: "application/zip", blob }
}

/** Read canonical resources on the same authority as the accepted conversation export. */
export async function exportConversationBundle(
  exported: ExportSessionResponse,
  options: ConversationBundleOptions,
  request: { authority: ApiAuthority; signal: AbortSignal },
) {
  assertApiAuthorityCurrent(request.authority)
  const urls = conversationAttachmentUrls(exported, options.sessionID)
  assertCount(urls.length)
  const references: StoredAttachmentReference[] = []
  for (const url of urls) {
    request.signal.throwIfAborted()
    const resource = parseAttachmentResourceUrl(url)!
    references.push(await apiJson<StoredAttachmentReference>(`${resource.url}/reference`, request))
  }
  const file = await createConversationBundle(exported, options, references, (reference) =>
    artifactExportBlob({ ...reference, filename: attachmentDownloadFilename(reference) }, request), request.signal)
  assertApiAuthorityCurrent(request.authority)
  return file
}
