import { rolloutResources } from "@/application/execution"
import { attachmentNameFromUrl } from "@opencorvus-ai/transport-protocol"
import { mediaInputModality } from "@opencorvus-ai/util/mime"
import { ProjectInstanceContext } from "@/project/instance-context"
import type { AttachmentStore } from "@/storage/attachment-store"
import type { AsyncLruCache } from "@/util/lru-cache"
import { createPreparedImageCache } from "@/util/prepared-image-cache"
import { cancellableBatch, FifoPermitPool } from "@/util/queue"
import { RequestBudget } from "./request-budget"
import { interactionScreenshots } from "./attachment-index"
import type { Message } from "./message"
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
export function createImageProjection(signal?: AbortSignal, history: readonly Message.WithParts[] = []) {
  // Plan from newest to oldest before concurrent reads. Attachment identity
  // alone cannot distinguish repeated observations of an unchanged screen.
  const keep = RequestBudget.historicalScreenshotBudget()
  const omitted = new Map<string, Set<number>>()
  const closed = new Set<string>()
  for (let i = history.length - 1; i >= 0; i--) {
    const parts = history[i]!.parts
    for (let j = parts.length - 1; j >= 0; j--) {
      const part = parts[j]!
      if (part.type !== "tool" || part.state.status !== "completed" || part.metadata?.origin === "mcp-app") continue
      if (part.tool === "browser_session" || part.tool === "computer_session") {
        const control = part.state.metadata?.[part.tool === "browser_session" ? "browser" : "computer"]
        if (control && typeof control === "object" && "sessionId" in control && typeof control.sessionId === "string") {
          if (("closed" in control && control.closed === true) || ("destroyed" in control && control.destroyed === true)) {
            closed.add(control.sessionId)
          }
          if ("closedTabId" in control) closed.add(JSON.stringify([control.sessionId, control.closedTabId]))
        }
      }
      if (!part.state.attachments?.length) continue
      const shots = interactionScreenshots(part.tool, part.state.attachments, part.state.metadata)
      for (const shot of shots.reverse()) {
        const active = !shot.sessionId || (!closed.has(shot.sessionId) && !closed.has(JSON.stringify([shot.sessionId, shot.tabId])))
        // A conversation can have only one active desktop, even across restarts.
        const owner = shot.surface === "computer" ? part.sessionID : shot.sessionId
        if (keep(shot.surface, owner, shot.tabId, active)) continue
        const indexes = omitted.get(part.id) ?? new Set<number>()
        indexes.add(shot.attachmentIndex)
        omitted.set(part.id, indexes)
      }
    }
  }
  const batch = cancellableBatch(signal)
  const images = new Map<string, { total: number; remaining: number }>()
  const load = createPreparedImageCache<VerifiedOriginal>("tool", original => original.bytes.length)
  const encoded = new WeakMap<Buffer, string>()
  return {
    batch,
    omitted,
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
  const projectID = ProjectInstanceContext.use().project.id
  const verify = () => rolloutResources.get().readVerified({ projectID, url, mime, signal, admission })
  return load ? load(JSON.stringify([projectID, url, mime]), verify) : verify()
}
