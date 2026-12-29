import { assertSTTAudioSize, DEFAULT_STT_MAX_FILE_SIZE_BYTES } from "../stt/limits"
import type { AudioSource } from "../stt/types"

type AudioDownloadOptions = {
  url: string
  headers?: HeadersInit
  metadataSize?: number
  maxFileSizeBytes?: number
  signal?: AbortSignal
  timeoutMs?: number
}

type HttpAudioSourceOptions = Omit<AudioDownloadOptions, "maxFileSizeBytes" | "metadataSize"> & {
  mime: string
  filename?: string
  size?: number
  duration?: number
}

export function createHttpAudioSource(options: HttpAudioSourceOptions): AudioSource {
  return {
    mime: options.mime,
    filename: options.filename,
    size: options.size,
    duration: options.duration,
    read: (maxFileSizeBytes, signal) =>
      downloadAudioBuffer({
        url: options.url,
        headers: options.headers,
        metadataSize: options.size,
        maxFileSizeBytes,
        signal,
        timeoutMs: options.timeoutMs,
      }),
  }
}

export async function downloadAudioBuffer(options: AudioDownloadOptions): Promise<Buffer> {
  const maxFileSizeBytes = options.maxFileSizeBytes ?? DEFAULT_STT_MAX_FILE_SIZE_BYTES
  if (options.metadataSize !== undefined) {
    assertSTTAudioSize(options.metadataSize, maxFileSizeBytes)
  }

  const deadline = AbortSignal.timeout(options.timeoutMs ?? 30_000)
  const response = await fetch(options.url, {
    headers: options.headers,
    redirect: "error",
    signal: options.signal ? AbortSignal.any([options.signal, deadline]) : deadline,
  })
  if (!response.ok) {
    await response.body?.cancel?.().catch(() => undefined)
    throw new Error(`Failed to download audio: ${response.status}`)
  }

  let contentLength: number | undefined
  try {
    contentLength = parseContentLength(response.headers.get("content-length"))
    if (contentLength !== undefined) {
      assertSTTAudioSize(contentLength, maxFileSizeBytes)
    }
  } catch (err) {
    await response.body?.cancel?.().catch(() => undefined)
    throw err
  }

  if (!response.body) {
    throw new Error("Audio download response has no body")
  }

  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue

      total += value.byteLength
      assertSTTAudioSize(total, maxFileSizeBytes)
      chunks.push(Buffer.from(value))
    }
  } catch (err) {
    await reader.cancel().catch(() => undefined)
    throw err
  } finally {
    reader.releaseLock()
  }

  return Buffer.concat(chunks, total)
}

function parseContentLength(value: string | null): number | undefined {
  if (value === null) return undefined
  const trimmed = value.trim()
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid audio Content-Length: ${trimmed}`)
  }
  const parsed = Number(trimmed)
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`Invalid audio Content-Length: ${trimmed}`)
  }
  return parsed
}
