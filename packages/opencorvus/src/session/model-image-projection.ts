import { attachmentNameFromUrl } from "@opencorvus-ai/transport-protocol"
import { mediaInputModality } from "@opencorvus-ai/util/mime"
import { ProjectInstanceContext } from "@/project/instance-context"
import type { AttachmentStore } from "@/storage/attachment-store"
import type { AsyncLruCache } from "@/util/lru-cache"
import { createPreparedImageCache } from "@/util/prepared-image-cache"
import { cancellableBatch, FifoPermitPool } from "@/util/queue"
import { MODEL_IMAGE_BATCH_CONCURRENCY } from "./model-image-input"

type FileReference = { url: string; mime: string }
export type VerifiedOriginal = Awaited<ReturnType<typeof AttachmentStore.readVerifiedReference>>
export type AdmitInput = AttachmentStore.ReadAdmission

// Small groups can overlap even on a single-core host. Larger results must
// release the original of one input before opening another decoder's worth.
export const REPLAY_ATTACHMENT_WINDOW = 3
export const PROJECTION_INPUT_LIMIT = Math.max(REPLAY_ATTACHMENT_WINDOW, MODEL_IMAGE_BATCH_CONCURRENCY)

export function projectInputs<T, R>(
  batch: ReturnType<typeof cancellableBatch>,
  items: readonly T[],
  prepare: (item: T, index: number, admit?: AdmitInput) => Promise<R>,
) {
  if (items.length <= PROJECTION_INPUT_LIMIT) return batch.join(items.map((item, i) => prepare(item, i)))
  const slots = new FifoPermitPool(PROJECTION_INPUT_LIMIT)
  return batch.join(items.map(async (item, i) => {
    let release: (() => void) | undefined
    try {
      return await prepare(item, i, {
        tryAcquire() {
          release = slots.tryAcquire(batch.signal)
          return !!release
        },
        async acquire() {
          release = await slots.acquire(batch.signal)
          batch.signal.throwIfAborted()
        },
      })
    } finally {
      release?.()
    }
  }))
}

// Register the actual file occurrences before starting any reads. Only repeated
// originals need request-local retention, never their occurrence-specific names.
export function createImageProjection(signal?: AbortSignal) {
  const batch = cancellableBatch(signal)
  const images = new Map<string, { total: number; remaining: number }>()
  const load = createPreparedImageCache<VerifiedOriginal>("tool", original => original.bytes.length)
  const encoded = new WeakMap<Buffer, string>()
  return {
    batch,
    observe({ url, mime }: FileReference) {
      if (mediaInputModality(mime) === "image" && attachmentNameFromUrl(url)) {
        const image = images.get(url)
        if (image) {
          image.total++
          image.remaining++
        } else images.set(url, { total: 1, remaining: 1 })
      }
    },
    async readOriginal(
      file: FileReference,
      admit?: AdmitInput,
      groupLoad?: AsyncLruCache<string, VerifiedOriginal>["load"],
    ) {
      const image = mediaInputModality(file.mime) === "image" ? images.get(file.url) : undefined
      const reader = image && image.total > 1 ? load : groupLoad
      const original = await verifiedOriginal(file, reader, batch.signal, admit)
      // A wide batch can start every read before the first one is admitted.
      // Queued images still need their prepared results.
      if (image) image.remaining--
      return original
    },
    // A retention hint only. Every input still goes through verification.
    needsImage(url: string) {
      return (images.get(url)?.remaining ?? 0) > 0
    },
    encode(bytes: Buffer) {
      const present = encoded.get(bytes)
      if (present !== undefined) return present
      const data = bytes.toString("base64")
      encoded.set(bytes, data)
      return data
    },
  }
}

export async function verifiedOriginal(
  { url, mime }: FileReference,
  load?: AsyncLruCache<string, VerifiedOriginal>["load"],
  signal?: AbortSignal,
  admission?: AdmitInput,
) {
  signal?.throwIfAborted()
  const { AttachmentStore } = await import("@/storage/attachment-store")
  const projectID = ProjectInstanceContext.use().project.id
  const verify = () => AttachmentStore.readVerifiedReference({ projectID, url, mime, signal, admission })
  return load ? load(JSON.stringify([projectID, url, mime]), verify) : verify()
}
