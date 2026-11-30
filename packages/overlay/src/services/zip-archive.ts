import { matchesSearchParts, normalizeSearchText } from "./text-search"

export const ZIP_PREVIEW_LIMITS = Object.freeze({ bytes: 64 * 1024 * 1024, entries: 2000 })

export class ZipPreviewError extends Error {
  override readonly name = "ZipPreviewError"
  constructor(readonly code: "ARCHIVE_BYTES_LIMIT" | "ENTRY_COUNT_LIMIT" | "INVALID_ARCHIVE", options?: ErrorOptions) {
    super(`ZIP preview: ${code}`, options)
  }
}

export interface ZipMember {
  path: string
  directory: boolean
  encrypted: boolean
  bytes: number
}

export interface ZipDirectory {
  entries: ZipMember[]
  files: number
  directories: number
  bytes: number
}

/** Select from the accepted directory while retaining original member identities and order. */
export function filterZipMembers(entries: readonly ZipMember[], query: string): readonly ZipMember[] {
  if (!normalizeSearchText(query)) return entries
  return entries.filter(entry => matchesSearchParts(query, [entry.path]))
}

export function isZipArchive(mime: string | undefined, filename: string): boolean {
  const type = mime?.split(";", 1)[0]?.trim().toLowerCase()
  return type === "application/zip" || type === "application/x-zip-compressed" ||
    ((!type || type === "application/octet-stream") && /\.zip$/i.test(filename))
}

export function assertZipPreviewSize(bytes: number | undefined): void {
  if (bytes !== undefined && bytes > ZIP_PREVIEW_LIMITS.bytes) throw new ZipPreviewError("ARCHIVE_BYTES_LIMIT")
}

/** Central-directory metadata only: member names remain archive identities, never filesystem paths. */
export async function readZipDirectory(blob: Blob, signal: AbortSignal): Promise<ZipDirectory> {
  signal.throwIfAborted()
  assertZipPreviewSize(blob.size)
  const { BlobReader, ZipReader } = await import("@zip.js/zip.js")
  signal.throwIfAborted()
  const reader = new ZipReader(new BlobReader(blob), { useWebWorkers: false, signal })
  try {
    const result: ZipDirectory = { entries: [], files: 0, directories: 0, bytes: 0 }
    for await (const entry of reader.getEntriesGenerator()) {
      signal.throwIfAborted()
      if (result.entries.length === ZIP_PREVIEW_LIMITS.entries) throw new ZipPreviewError("ENTRY_COUNT_LIMIT")
      if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0 ||
          !Number.isSafeInteger(result.bytes + entry.uncompressedSize)) throw new ZipPreviewError("INVALID_ARCHIVE")
      result.entries.push({ path: entry.filename, directory: entry.directory, encrypted: entry.encrypted, bytes: entry.uncompressedSize })
      if (entry.directory) result.directories++
      else result.files++
      result.bytes += entry.uncompressedSize
    }
    signal.throwIfAborted()
    return result
  } catch (cause) {
    signal.throwIfAborted()
    if (cause instanceof ZipPreviewError) throw cause
    throw new ZipPreviewError("INVALID_ARCHIVE", { cause })
  } finally {
    await reader.close()
  }
}
