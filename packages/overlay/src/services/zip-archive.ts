import { matchesSearchTerms, normalizeSearchText } from "./text-search"
import { isDecodableText } from "@opencorvus-ai/util/text-mime"
import type { Entry, ZipReader as ArchiveReader } from "@zip.js/zip.js"

export const ZIP_PREVIEW_LIMITS = Object.freeze({ bytes: 64 * 1024 * 1024, entries: 2000, memberBytes: 4 * 1024 * 1024 })

export class ZipPreviewError extends Error {
  override readonly name = "ZipPreviewError"
  constructor(readonly code: "ARCHIVE_BYTES_LIMIT" | "ENTRY_COUNT_LIMIT" | "INVALID_ARCHIVE" |
    "MEMBER_BYTES_LIMIT" | "MEMBER_CHANGED" | "MEMBER_UNSUPPORTED", options?: ErrorOptions) {
    super(`ZIP preview: ${code}`, options)
  }
}

export interface ZipMember {
  index: number
  path: string
  directory: boolean
  encrypted: boolean
  bytes: number
}

export interface ZipDirectory {
  entries: ZipMember[]
  files: number
  /** Declared directory records in the archive central directory (`files + directories === entries.length`). */
  directories: number
  /** Unique logical folder prefixes inferred across all member paths. */
  logicalDirectories: number
  bytes: number
}

/** Select from the accepted directory while retaining original member identities and order. */
export function filterZipMembers(entries: readonly ZipMember[], query: string): readonly ZipMember[] {
  if (!normalizeSearchText(query)) return entries
  return entries.filter(entry => matchesSearchTerms(query, [entry.path]))
}

export function isZipArchive(mime: string | undefined, filename: string): boolean {
  const type = mime?.split(";", 1)[0]?.trim().toLowerCase()
  return type === "application/zip" || type === "application/x-zip-compressed" ||
    ((!type || type === "application/octet-stream") && /\.zip$/i.test(filename))
}

export function assertZipPreviewSize(bytes: number | undefined): void {
  if (bytes !== undefined && bytes > ZIP_PREVIEW_LIMITS.bytes) throw new ZipPreviewError("ARCHIVE_BYTES_LIMIT")
}

export function zipMemberPreviewMime(member: ZipMember): string | undefined {
  if (member.directory || member.encrypted) return undefined
  const extension = member.path.split(".").pop()?.toLowerCase()
  if (extension === "pdf") return "application/pdf"
  if (extension === "png") return "image/png"
  if (extension === "jpg" || extension === "jpeg") return "image/jpeg"
  if (extension === "csv") return "text/csv"
  if (extension === "tsv") return "text/tab-separated-values"
  if (isDecodableText("application/octet-stream", member.path)) return "text/plain"
}

async function withZipReader<T>(blob: Blob, signal: AbortSignal, read: (reader: ArchiveReader<Blob>) => Promise<T>): Promise<T> {
  signal.throwIfAborted()
  assertZipPreviewSize(blob.size)
  const { BlobReader, ZipReader } = await import("@zip.js/zip.js")
  signal.throwIfAborted()
  const reader = new ZipReader(new BlobReader(blob), { useWebWorkers: false, signal })
  let failure: unknown
  let failed = false
  let result: T
  try {
    result = await read(reader)
    signal.throwIfAborted()
  } catch (cause) {
    failed = true
    failure = signal.aborted ? signal.reason : cause instanceof ZipPreviewError ? cause : new ZipPreviewError("INVALID_ARCHIVE", { cause })
  }
  try {
    await reader.close()
  } catch (cause) {
    if (failed) throw new AggregateError([failure, cause], "ZIP preview read and cleanup failed")
    throw new ZipPreviewError("INVALID_ARCHIVE", { cause })
  }
  if (failed) throw failure
  return result!
}

async function readDirectory(reader: ArchiveReader<Blob>, signal: AbortSignal) {
  const result: ZipDirectory = { entries: [], files: 0, directories: 0, logicalDirectories: 0, bytes: 0 }
  const original: Entry[] = []
  const logicalDirectories = new Set<string>()
  for await (const entry of reader.getEntriesGenerator()) {
    signal.throwIfAborted()
    if (result.entries.length === ZIP_PREVIEW_LIMITS.entries) throw new ZipPreviewError("ENTRY_COUNT_LIMIT")
    if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0 ||
        !Number.isSafeInteger(result.bytes + entry.uncompressedSize)) throw new ZipPreviewError("INVALID_ARCHIVE")
    result.entries.push({ index: original.length, path: entry.filename, directory: entry.directory, encrypted: entry.encrypted, bytes: entry.uncompressedSize })
    original.push(entry)
    const segments = entry.filename.replaceAll("\\", "/").split("/").filter(Boolean)
    const dirDepth = entry.directory ? segments.length : Math.max(0, segments.length - 1)
    for (let depth = 1; depth <= dirDepth; depth++) {
      logicalDirectories.add(segments.slice(0, depth).join("/"))
    }
    if (entry.directory) result.directories++
    else result.files++
    result.bytes += entry.uncompressedSize
  }
  result.logicalDirectories = logicalDirectories.size
  return { directory: result, original }
}

/** Directory reads preserve names as archive identities and never extract members. */
export async function readZipDirectory(blob: Blob, signal: AbortSignal): Promise<ZipDirectory> {
  return withZipReader(blob, signal, async reader => (await readDirectory(reader, signal)).directory)
}

/** Extract only the selected central-directory occurrence, bounded before each output write. */
export async function readZipMember(blob: Blob, member: ZipMember, signal: AbortSignal): Promise<Blob> {
  return withZipReader(blob, signal, async reader => {
    const { directory, original } = await readDirectory(reader, signal)
    const actual = directory.entries[member.index]
    if (!actual || actual.path !== member.path || actual.bytes !== member.bytes ||
        actual.directory !== member.directory || actual.encrypted !== member.encrypted) throw new ZipPreviewError("MEMBER_CHANGED")
    const mime = zipMemberPreviewMime(actual)
    if (!mime) throw new ZipPreviewError("MEMBER_UNSUPPORTED")
    if (actual.bytes > ZIP_PREVIEW_LIMITS.memberBytes) throw new ZipPreviewError("MEMBER_BYTES_LIMIT")
    const { BlobWriter } = await import("@zip.js/zip.js")
    signal.throwIfAborted()
    const writer = new BlobWriter(mime)
    const action = new AbortController()
    const ownedSignal = AbortSignal.any([signal, action.signal])
    let bytes = 0
    const bounded = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytes += chunk.byteLength
        if (bytes > ZIP_PREVIEW_LIMITS.memberBytes) throw new ZipPreviewError("MEMBER_BYTES_LIMIT")
        controller.enqueue(chunk)
      },
    })
    const pipe = bounded.readable.pipeTo(writer.writable, { signal: ownedSignal })
    const extraction = original[member.index]!.getData!(bounded.writable, { signal: ownedSignal, useWebWorkers: false, checkSignature: true })
    const output = writer.getData()
    try {
      const [, , result] = await Promise.all([extraction, pipe, output])
      signal.throwIfAborted()
      if (bytes !== actual.bytes || result.size !== actual.bytes) throw new ZipPreviewError("INVALID_ARCHIVE")
      return new Blob([result], { type: mime })
    } catch (cause) {
      action.abort(cause)
      await Promise.allSettled([extraction, pipe, output])
      signal.throwIfAborted()
      throw cause
    }
  })
}
