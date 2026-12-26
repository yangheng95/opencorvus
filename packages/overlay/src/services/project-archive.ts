import { bytesToArrayBuffer } from "../utils/binary"
import { apiRequest, ApiError, assertApiAuthorityCurrent, captureApiAuthority, type ApiAuthority } from "./api"
import { downloadBlob } from "./file-download"

export const ZIP_ARCHIVE_DOWNLOAD_TIMEOUT_MILLISECONDS = 15 * 60 * 1000

function contentDispositionFilename(header: string | undefined): string | undefined {
  if (!header) return undefined
  const match = /filename="([^"]+)"/i.exec(header) || /filename=([^;]+)/i.exec(header)
  const raw = match?.[1]?.trim()
  if (!raw) return undefined
  return raw.replace(/[\\/:*?"<>|]+/g, "-") || undefined
}

type ArchiveRequest = { path: string; authority?: ApiAuthority }

export async function downloadZipArchive(input: ArchiveRequest): Promise<boolean> {
  const authority = input.authority ?? captureApiAuthority()
  const method = "GET" as const
  const response = await apiRequest<Uint8Array>(input.path, {
    authority,
    method,
    responseKind: "binary",
    timeoutMilliseconds: ZIP_ARCHIVE_DOWNLOAD_TIMEOUT_MILLISECONDS,
  })
  assertApiAuthorityCurrent(authority, { phase: "response", response })
  if (!response.ok) {
    throw new ApiError(response.status, input.path, response.body, response.headers, method)
  }
  const filename = contentDispositionFilename(
    response.headers["content-disposition"] || response.headers["Content-Disposition"],
  )
  if (!filename) {
    throw new Error(`ZIP archive response is missing a Content-Disposition filename for ${input.path}`)
  }
  return await downloadBlob(new Blob([bytesToArrayBuffer(response.body)], { type: "application/zip" }), filename)
}

export async function downloadProjectArchive(input: ArchiveRequest): Promise<boolean> {
  return downloadZipArchive(input)
}
