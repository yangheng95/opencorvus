import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createWriteStream, type ReadStream } from "node:fs"
import { finished, pipeline } from "node:stream/promises"
import archiver from "archiver"

const ARCHIVE_TIMEOUT_MS = 5 * 60_000

export async function archiveRuntimeEvidence(root: string, prefixes: string[], outputParent = os.tmpdir()) {
  if (!prefixes.length || prefixes.some((prefix) => !/^[a-zA-Z0-9][a-zA-Z0-9._-]*-$/.test(prefix)))
    throw new Error("Runtime evidence requires explicit directory-name prefixes ending in a hyphen")
  const selectedRoot = path.resolve(root)
  const entries = await fs.readdir(selectedRoot, { withFileTypes: true }).catch((error) => {
    if (error.code === "ENOENT") return []
    throw error
  })
  const roots = entries
    .filter(
      (entry) =>
        (entry.isDirectory() || entry.isSymbolicLink()) && prefixes.some((prefix) => entry.name.startsWith(prefix)),
    )
    .map((entry) => entry.name)
    .sort()
  if (!roots.length) return { status: "empty" as const, path: "", roots, exitCode: 0 }
  const physicalRoot = await fs.realpath(selectedRoot)
  const output = await fs.mkdtemp(path.join(outputParent, "opencorvus-ci-evidence-"))
  const archive = "runtime-evidence.tar.gz"
  const errors: Array<{ path: string; code: string; message: string }> = []
  const endpoints: Array<{ path: string; kind: "fifo" | "socket"; mode: number; mtimeMs: number }> = []
  function record(name: string, error: unknown) {
    const detail = error instanceof Error ? error : new Error(String(error))
    errors.push({
      path: name,
      code: String(typeof error === "object" && error && "code" in error ? error.code : detail.name),
      message: detail.message,
    })
  }
  const writer = archiver("tar", { gzip: true })
  const destination = createWriteStream(path.join(output, archive))
  let active: ReadStream | undefined
  let streamError: Error | undefined
  writer.on("warning", (error) => record("archive", error))
  const completion = pipeline(writer, destination)
  void completion.catch((error) => {
    streamError = error
    active?.destroy(error)
  })
  const timeout = setTimeout(() => {
    const error = new Error("Runtime evidence archive exceeded its five-minute budget")
    active?.destroy(error)
    writer.destroy(error)
  }, ARCHIVE_TIMEOUT_MS)
  async function append(name: string): Promise<void> {
    if (streamError) throw streamError
    const source = path.join(physicalRoot, name)
    const stats = await fs.lstat(source).catch((error) => {
      record(name, error)
      return undefined
    })
    if (!stats) return
    const entry = { name, mode: stats.mode, date: stats.mtime }
    if (stats.isSymbolicLink()) {
      const target = await fs.readlink(source).catch((error) => {
        record(name, error)
        return undefined
      })
      if (target !== undefined) writer.symlink(name, target, stats.mode)
    } else if (stats.isDirectory()) {
      writer.append(Buffer.alloc(0), { ...entry, name: name + "/" })
      const children = await fs.readdir(source).catch((error) => {
        record(name, error)
        return []
      })
      for (const child of children.sort()) await append(name + "/" + child)
    } else if (stats.isFile()) {
      const handle = await fs.open(source, "r").catch((error) => {
        record(name, error)
        return undefined
      })
      if (!handle) return
      try {
        if (streamError) throw streamError
        active = handle.createReadStream()
        writer.append(active, entry)
        await finished(active)
      } finally {
        active = undefined
        await handle.close()
      }
    } else if (stats.isFIFO() || stats.isSocket()) {
      // IPC endpoints have metadata but no file bytes. Opening a FIFO could block forever.
      endpoints.push({ path: name, kind: stats.isFIFO() ? "fifo" : "socket", mode: stats.mode, mtimeMs: stats.mtimeMs })
    } else {
      record(name, {
        code: "unsupported_file_type",
        message: "Runtime entry is not a regular file, directory or symbolic link",
      })
    }
  }
  try {
    for (const name of roots) await append(name)
    await Promise.all([writer.finalize(), completion])
  } catch (error) {
    record("archive", error)
    active?.destroy()
    writer.destroy()
    destination.destroy()
    await completion.catch(() => {})
  } finally {
    clearTimeout(timeout)
  }
  const archived = await fs.stat(path.join(output, archive)).catch((error) => {
    if (error.code === "ENOENT") return undefined
    throw error
  })
  const complete = errors.length === 0 && archived?.isFile() && archived.size > 0
  const report = {
    status: complete ? "complete" : "archive_failed",
    sourceRoot: physicalRoot,
    roots,
    archive,
    archiveBytes: archived?.size ?? 0,
    writer: "archiver",
    timeoutMs: ARCHIVE_TIMEOUT_MS,
    endpoints,
    errors,
  }
  await fs.writeFile(path.join(output, "archive-report.json"), JSON.stringify(report, null, 2) + "\n")
  return { status: report.status, path: output, roots, exitCode: complete ? 0 : 1 }
}

if (import.meta.main) {
  const [root, ...prefixes] = process.argv.slice(2)
  if (!root) throw new Error("Usage: archive-runtime-evidence.ts <root> <directory-prefix> [...]")
  const result = await archiveRuntimeEvidence(root, prefixes)
  if (process.env.GITHUB_OUTPUT)
    await fs.appendFile(process.env.GITHUB_OUTPUT, `path=${result.path.split(path.sep).join("/")}\n`)
  console.log(JSON.stringify(result))
  process.exitCode = result.exitCode
}
