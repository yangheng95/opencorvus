import { artifactFilename, type ArtifactExport } from "./artifact-export"
import {
  ApiAuthorityChangedError,
  assertApiAuthorityCurrent,
  captureResourceAuthority,
  fetchResourceAsBlob,
  type ApiAuthority,
} from "./api"
import { getHostTransport } from "./host-transport-runtime"

const BROWSER_DOWNLOAD_REVOKE_DELAY_MS = 60_000

export type DownloadBlobOutcome = "saved" | "handoff" | "cancelled"

/**
 * Save a Blob as a user file through the active host's single canonical save path:
 * - Tauri desktop host: native `file.save` IPC command ("saved" or "cancelled")
 * - Browser host: attached `<a download>` element ("handoff" — browser cannot confirm final disk save)
 */
export async function downloadBlobWithOutcome(blob: Blob, filename: string): Promise<DownloadBlobOutcome> {
  const safeName = artifactFilename(filename)
  const host = getHostTransport()
  if (host.capabilities.nativeCommands["file.save"]) {
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const saved = await host.native({ kind: "file.save", filename: safeName, bytes })
    return saved === true ? "saved" : "cancelled"
  }
  // This boundary saves raw files; preview MIME metadata must not add a suffix
  // to a declared extensionless filename in the browser's download resolver.
  const url = URL.createObjectURL(blob.slice(0, blob.size, "application/octet-stream"))
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = safeName
  anchor.rel = "noopener"
  anchor.style.display = "none"
  const parent = document.body ?? document.documentElement
  parent?.appendChild(anchor)
  try {
    anchor.click()
  } finally {
    anchor.remove()
    setTimeout(() => URL.revokeObjectURL(url), BROWSER_DOWNLOAD_REVOKE_DELAY_MS)
  }
  return "handoff"
}

export async function downloadBlob(blob: Blob, filename: string): Promise<boolean> {
  return (await downloadBlobWithOutcome(blob, filename)) !== "cancelled"
}

export async function artifactExportBlob(
  file: ArtifactExport,
  options: { authority?: ApiAuthority; signal?: AbortSignal } = {},
): Promise<Blob> {
  options.signal?.throwIfAborted()
  if ("text" in file) return new Blob([file.text], { type: file.mime })
  if ("blob" in file) {
    const resolved = await file.blob()
    options.signal?.throwIfAborted()
    return resolved
  }
  const authority = captureResourceAuthority(file.url, options.authority)
  try {
    const blob = await fetchResourceAsBlob(file.url, { authority, signal: options.signal })
    if (authority) assertApiAuthorityCurrent(authority)
    options.signal?.throwIfAborted()
    return blob
  } catch (error) {
    if (error instanceof ApiAuthorityChangedError) throw error
    if (authority) assertApiAuthorityCurrent(authority, { phase: "transport_failure", cause: error })
    throw error
  }
}
