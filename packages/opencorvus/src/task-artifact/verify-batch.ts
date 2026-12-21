import { ArtifactIntegrityError } from "./contracts"
import { availableParallelism } from "node:os"
import { Worker } from "node:worker_threads"
import { workerURL } from "@/runtime/compiled-binary"
import { FifoPermitPool, mapBounded } from "@/util/queue"
import { STREAM_DIGEST_CHUNK_BYTES, verifyFiles, type DigestFile } from "./file-digest"

// Share the CPU budget across projects. A lane holds one streaming buffer and
// sends no file contents over the worker channel.
const slots = new FifoPermitPool(Math.max(1, Math.min(6, Math.floor(availableParallelism() / 2))))
const laneBytes = 16 * STREAM_DIGEST_CHUNK_BYTES

async function runLane(files: DigestFile[], signal?: AbortSignal) {
  signal?.throwIfAborted()
  const stop = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
  const worker = new Worker(workerURL("artifactDigest"), { workerData: { files, stop }, env: {} })
  const cancel = () => Atomics.store(stop, 0, 1)
  try {
    const result = await new Promise<{ index: number; message: string; integrity: boolean; code?: string } | null>((resolve, reject) => {
      worker.once("message", resolve)
      worker.once("error", reject)
      worker.once("exit", code => reject(new Error(`Artifact digest worker exited before settlement (${code})`)))
      signal?.addEventListener("abort", cancel, { once: true })
    })
    return result && { index: result.index, error: result.integrity ? new ArtifactIntegrityError(result.message) : Object.assign(new Error(result.message), { code: result.code }) }
  } finally {
    signal?.removeEventListener("abort", cancel)
    await worker.terminate()
    signal?.throwIfAborted()
  }
}

export async function verifyFileBatch(files: DigestFile[], signal?: AbortSignal) {
  const total = files.reduce((bytes, file) => bytes + file.bytes, 0)
  const count = Math.min(slots.limit, files.length, Math.ceil(total / laneBytes))
  if (count <= 1) return verifyFiles(files, signal)
  const lanes = Array.from({ length: count }, () => ({ files: [] as DigestFile[], bytes: 0 }))
  // Balance by actual byte volume, then restore input order within each lane.
  for (const file of files.toSorted((a, b) => b.bytes - a.bytes)) {
    const lane = lanes.reduce((a, b) => a.bytes < b.bytes ? a : b)
    lane.files.push(file)
    lane.bytes += file.bytes + 1
  }
  const results = await mapBounded(lanes, count, lane =>
    slots.run(() => runLane(lane.files.sort((a, b) => a.index - b.index), signal), signal))
  return results.reduce<(typeof results)[number]>((first, result) =>
    result && (!first || first.index > result.index) ? result : first, null)
}
