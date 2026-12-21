import { ArtifactIntegrityError } from "./contracts"
import { parentPort, workerData } from "node:worker_threads"
import { verifyFiles, type DigestFile } from "./file-digest"

if (!parentPort) throw new Error("Artifact verification requires a worker port")
const { files, stop }: { files: DigestFile[]; stop: Int32Array } = workerData
try {
  const failure = await verifyFiles(files, undefined, stop)
  parentPort.postMessage(failure && { index: failure.index, message: failure.error.message, integrity: failure.error instanceof ArtifactIntegrityError, code: (failure.error as NodeJS.ErrnoException).code })
} finally {
  parentPort.close()
}
