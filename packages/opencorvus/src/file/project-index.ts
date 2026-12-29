import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"
import { resolveProjectIndexRuntime } from "../runtime/project-index"
import { ProcessSupervisor } from "../shell/process-supervisor"
import { Filesystem } from "../util/filesystem"

export type ProjectIndex = { files: string[]; dirs: string[] }

export const ProjectIgnorePolicyError = NamedError.create(
  "ProjectIgnorePolicyError",
  z.object({
    root: z.string(),
    detail: z.string(),
    message: z.string(),
  }),
)

function parseIgnorePolicyDiagnostic(diagnostic: string): { root: string; detail: string } {
  const rootMatch = /\broot="((?:\\.|[^"\\])*)"/.exec(diagnostic)
  const detailMatch = /\bdetail="((?:\\.|[^"\\])*)"/.exec(diagnostic)
  const unescape = (raw: string | undefined, fallback: string) => {
    if (raw === undefined) return fallback
    try {
      return JSON.parse(`"${raw}"`) as string
    } catch {
      return raw
    }
  }
  return {
    root: unescape(rootMatch?.[1], "."),
    detail: unescape(detailMatch?.[1], diagnostic),
  }
}

// Includes the tag byte, excludes the NUL terminator. This accommodates
// even a full Windows extended-length path encoded as UTF-8.
export const PROJECT_INDEX_MAX_RECORD_BYTES = 128 * 1024

export class ProjectIndexFrameError extends Error {
  override readonly name = "ProjectIndexFrameError"
  readonly code = "PROJECT_INDEX_INVALID_FRAME"

  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
  }
}

export async function decodeProjectIndex(stream: AsyncIterable<Uint8Array>): Promise<ProjectIndex> {
  const result: ProjectIndex = { files: [], dirs: [] }
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
  const pending = new Uint8Array(PROJECT_INDEX_MAX_RECORD_BYTES)
  let used = 0
  for await (const chunk of stream) {
    let offset = 0
    while (offset < chunk.length) {
      const end = chunk.indexOf(0, offset)
      const bytes = chunk.subarray(offset, end === -1 ? chunk.length : end)
      if (bytes.length > pending.length - used)
        throw new ProjectIndexFrameError(`Project index record exceeds ${pending.length} bytes`)
      pending.set(bytes, used)
      used += bytes.length
      if (end === -1) break
      if (used < 2 || (pending[0] !== 0x66 && pending[0] !== 0x64))
        throw new ProjectIndexFrameError("Invalid project index entry")
      let name: string
      try {
        name = decoder.decode(pending.subarray(1, used))
      } catch (cause) {
        throw new ProjectIndexFrameError("Invalid UTF-8 project index path", { cause })
      }
      if (pending[0] === 0x66) result.files.push(name)
      else result.dirs.push(name + "/")
      used = 0
      offset = end + 1
    }
  }
  if (used) throw new ProjectIndexFrameError("Project index ended without an entry terminator")
  return result
}

// Keep draining the pipe so the walker can exit even after a large diagnostic.
async function readDiagnostic(stream: AsyncIterable<Uint8Array | string>) {
  const retained = Buffer.alloc(16 * 1024)
  let bytes = 0
  for await (const data of stream) {
    const chunk = typeof data === "string" ? Buffer.from(data) : data
    if (bytes < retained.length) retained.set(chunk.subarray(0, retained.length - bytes), bytes)
    bytes += chunk.byteLength
  }
  return retained.subarray(0, bytes).toString().trim() + (bytes > retained.length ? " [stderr truncated]" : "")
}

export async function readProjectIndex(cwd: string, signal?: AbortSignal): Promise<ProjectIndex> {
  await Filesystem.assertExistingDirectory(cwd)
  const process = await ProcessSupervisor.spawnHostCommand({
    executable: await resolveProjectIndexRuntime(),
    args: [],
    cwd,
    owner: "project-index",
    signal,
  })
  // Spawn admission alone cannot cancel a walker already writing its inventory.
  let termination: Promise<number> | undefined
  const terminate = () => {
    termination ??= ProcessSupervisor.terminateAndWaitForExit(process, "project index")
    void termination.catch(() => undefined)
  }
  signal?.addEventListener("abort", terminate, { once: true })
  if (signal?.aborted) terminate()
  const stderr = process.stderr ? readDiagnostic(process.stderr) : Promise.resolve("")
  void stderr.catch(() => undefined)
  let result: ProjectIndex
  try {
    if (!process.stdout || !process.stderr) throw new Error("Project index output is unavailable")
    result = await decodeProjectIndex(process.stdout as AsyncIterable<Uint8Array>)
    const [code, diagnostic] = await Promise.all([process.exited, stderr, process.outputSettled])
    signal?.throwIfAborted()
    if (code !== 0) {
      if (code === 3) {
        const parsed = parseIgnorePolicyDiagnostic(diagnostic)
        throw new ProjectIgnorePolicyError({
          root: parsed.root,
          detail: parsed.detail,
          message: parsed.detail
            ? `Invalid workspace ignore policy: ${parsed.detail}`
            : "Invalid workspace ignore policy",
        })
      }
      throw new Error(`Project index failed with code ${code}${diagnostic ? `: ${diagnostic}` : ""}`)
    }
  } catch (error) {
    const primary = signal?.aborted ? signal.reason : error
    terminate()
    const cleanup = await Promise.allSettled([termination, stderr, process.outputSettled])
    const failures = cleanup.flatMap((outcome) => outcome.status === "rejected" ? [outcome.reason] : [])
    throw ProcessSupervisor.combineFailures("Project index and cleanup failed", [primary, ...failures])
  } finally {
    signal?.removeEventListener("abort", terminate)
  }
  await process.dispose()
  return result
}
