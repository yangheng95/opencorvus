import { attachmentNameFromUrl } from "@opencorvus-ai/transport-protocol"
import { mediaInputModality } from "@opencorvus-ai/util/mime"
import { ProjectInstanceContext } from "@/project/instance-context"
import type { AttachmentStore } from "@/storage/attachment-store"
import type { AsyncLruCache } from "@/util/lru-cache"
import { createPreparedImageCache } from "@/util/prepared-image-cache"
import { cancellableBatch } from "@/util/queue"

type FileReference = { url: string; mime: string }
export type VerifiedOriginal = Awaited<ReturnType<typeof AttachmentStore.readVerifiedReference>>

// Register the actual file occurrences before starting any reads. Only repeated
// originals need request-local retention, never their occurrence-specific names.
export function createImageProjection(signal?: AbortSignal) {
  const repeated = new Map<string, boolean>()
  const load = createPreparedImageCache<VerifiedOriginal>("tool", original => original.bytes.length)
  const encoded = new WeakMap<Buffer, string>()
  return {
    batch: cancellableBatch(signal),
    observe({ url, mime }: FileReference) {
      if (mediaInputModality(mime) === "image" && attachmentNameFromUrl(url)) {
        repeated.set(url, repeated.has(url))
      }
    },
    forAttachment({ url, mime }: FileReference) {
      return repeated.get(url) && mediaInputModality(mime) === "image" ? load : undefined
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
) {
  signal?.throwIfAborted()
  const { AttachmentStore } = await import("@/storage/attachment-store")
  const projectID = ProjectInstanceContext.use().project.id
  const verify = () => AttachmentStore.readVerifiedReference({ projectID, url, mime, signal })
  return load ? load(JSON.stringify([projectID, url, mime]), verify) : verify()
}
