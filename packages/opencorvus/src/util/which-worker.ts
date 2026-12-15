import { parentPort } from "node:worker_threads"
import { lookupExecutable, type ExecutableLookup } from "./which"

const port = parentPort
if (!port) throw new Error("Executable lookup requires a worker port")

port.on("message", (request: ExecutableLookup) => {
  port.postMessage({ id: request.id, result: lookupExecutable(request.cmd, request.opts) })
})
