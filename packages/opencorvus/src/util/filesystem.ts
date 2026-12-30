import {
  access,
  chmod,
  link,
  mkdir,
  open,
  readFile,
  realpath as runtimeRealpath,
  rename,
  rm,
  stat as statAsync,
  writeFile,
} from "fs/promises"
import { createWriteStream, existsSync, statSync } from "fs"
import { lookup } from "mime-types"
import { realpathSync } from "fs"
import path, { basename, dirname, isAbsolute, join, parse, relative, resolve as pathResolve, normalize, sep } from "node:path"
import { homedir } from "os"
import { Readable } from "stream"
import { pipeline } from "stream/promises"
import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { traceSync } from "./debug-trace"
import {
  renameNoReplace as nativeRenameNoReplace,
  renameNoReplaceWriteThrough as nativeRenameNoReplaceWriteThrough,
  renameReplace as nativeRenameReplace,
  renameReplaceWriteThrough as nativeRenameReplaceWriteThrough,
} from "./rename-no-replace"
import { Flag } from "@/flag/flag"
import { getSystemErrorName } from "node:util"
import { requireRuntimePackage } from "@/runtime/package-require"

let posixPathBindings: ReturnType<typeof loadPosixPathBindings> | undefined

/**
 * macOS x86_64 exports the legacy 10.5 `realpath` symbol which rejects a NULL
 * output buffer with EINVAL; the allocating variant is `realpath$DARWIN_EXTSN`.
 * Apple Silicon (arm64) and Linux expose the POSIX.1-2008 allocating `realpath`
 * directly under the unmangled symbol name.
 */
export function posixRealpathSymbol(
  platform: NodeJS.Platform = process.platform,
  arch: NodeJS.Architecture = process.arch,
): string {
  return platform === "darwin" && arch === "x64" ? "realpath$DARWIN_EXTSN" : "realpath"
}

function loadPosixPathBindings() {
  const koffi = requireRuntimePackage<typeof import("koffi")>("koffi")
  const library = koffi.load(null)
  return {
    library,
    koffi,
    realpath: library.func(posixRealpathSymbol(), "void *", ["const char *", "void *"]),
    free: library.func("free", "void", ["void *"]),
  }
}

let temporaryFileSequence = 0

function temporaryPath(target: string, operation: string) {
  temporaryFileSequence += 1
  return join(
    dirname(target),
    `.${basename(target)}.${process.pid}.${Date.now()}.${temporaryFileSequence}.${operation}.tmp`,
  )
}

export namespace Filesystem {
  /** Resolve the OS pathname, preserving literal POSIX filename characters. */
  export async function realpath(input: string): Promise<string> {
    if (input.includes("\0")) {
      throw Object.assign(new TypeError("Path must be a string without null bytes"), { code: "ERR_INVALID_ARG_VALUE" })
    }
    if (process.platform === "win32") return runtimeRealpath(input)
    // Bun's node:fs realpath variants reinterpret literal backslashes on POSIX.
    // Use the existing native runtime dependency and libc's pathname contract.
    const api = (posixPathBindings ??= loadPosixPathBindings())
    const pointer = api.realpath(input, null)
    if (pointer === null) {
      const errno = -api.koffi.errno()
      const code = getSystemErrorName(errno)
      throw Object.assign(new Error(`${code}: realpath '${input}'`), { code, errno, syscall: "realpath", path: input })
    }
    try {
      return api.koffi.decode(pointer, "char", -1)
    } finally {
      api.free(pointer)
    }
  }

  export function durableDirectoryTemporaryTargetName(candidate: string): string | undefined {
    const match = /^\.(.+)\.\d+\.\d+\.\d+\.durable-directory\.tmp$/.exec(candidate)
    return match?.[1]
  }
  /**
   * Thrown by `Filesystem.resolve` when the input string is a path
   * shaped for the wrong OS (e.g. a Windows `C:\foo` reaches a darwin
   * sidecar after settings sync, or a bare POSIX path reaches Windows
   * outside the supported Git Bash / Cygwin / WSL mount layouts).
   *
   * Pre-fix `Filesystem.resolve` silently fed cross-platform inputs to
   * `path.resolve`, which on POSIX treats `C:\Users\...` as a relative
   * fragment and produces a corrupted directory name with literal
   * backslashes — the corrupted path then flowed into git invocations
   * and produced opaque "no such directory" errors. Rejecting at the
   * boundary (rule 1) makes the failure observable instead of cascading.
   */
  export const InvalidDirectoryError = NamedError.create(
    "InvalidDirectoryError",
    z.object({
      value: z.string(),
      reason: z.enum(["windows-path-on-posix", "posix-path-on-windows", "invalid-null-byte", "relative-path"]),
      message: z.string(),
    }),
  )
  export async function exists(p: string): Promise<boolean> {
    return access(p).then(
      () => true,
      () => false,
    )
  }

  export async function isDir(p: string): Promise<boolean> {
    return statAsync(p).then(
      (s) => s.isDirectory(),
      () => false,
    )
  }

  export async function assertExistingDirectory(p: string): Promise<void> {
    if (await isDir(p)) return
    throw Object.assign(new Error(`No such file or directory: '${p}'`), {
      code: "ENOENT",
      errno: -2,
      path: p,
    })
  }

  export function stat(p: string): ReturnType<typeof statSync> | undefined {
    traceSync("filesystem.statSync", {
      path_len: p.length,
    })
    return statSync(p, { throwIfNoEntry: false }) ?? undefined
  }

  /** A .git file also identifies a linked checkout. */
  export function isGitRepo(directory: string): boolean {
    return stat(join(directory, ".git")) !== undefined
  }

  export async function size(p: string): Promise<number> {
    const s = stat(p)?.size ?? 0
    return typeof s === "bigint" ? Number(s) : s
  }

  export async function readText(p: string): Promise<string> {
    return readFile(p, "utf-8")
  }

  export async function readJson<T = unknown>(p: string): Promise<T> {
    return JSON.parse(await readFile(p, "utf-8"))
  }

  export async function readBytes(p: string): Promise<Buffer> {
    return readFile(p)
  }

  export async function readArrayBuffer(p: string): Promise<ArrayBuffer> {
    const buf = await readFile(p)
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
  }

  export function isEnoent(e: unknown): e is { code: "ENOENT" } {
    return typeof e === "object" && e !== null && "code" in e && (e as { code: string }).code === "ENOENT"
  }

  function isEexist(e: unknown): e is { code: "EEXIST" } {
    return typeof e === "object" && e !== null && "code" in e && (e as { code: string }).code === "EEXIST"
  }

  export async function write(p: string, content: string | Buffer | Uint8Array, mode?: number): Promise<void> {
    const doWrite = () => (mode ? writeFile(p, content, { mode }) : writeFile(p, content))
    try {
      await doWrite()
    } catch (e) {
      if (isEnoent(e)) {
        await mkdir(dirname(p), { recursive: true })
        await doWrite()
        return
      }
      if (isEexist(e)) {
        // On Windows, EEXIST from writeFile means the target path is a directory, not a file.
        throw new Error(`Filesystem.write: target path is a directory, cannot write file: ${p}`)
      }
      throw e
    }
  }

  export async function writeAtomic(p: string, content: string | Buffer | Uint8Array, mode?: number): Promise<void> {
    const dir = dirname(p)
    await mkdir(dir, { recursive: true, ...(mode === 0o600 ? { mode: 0o700 } : {}) })
    const tmp = temporaryPath(p, "replace")
    try {
      await writeFile(tmp, content, mode ? { mode } : undefined)
      await nativeRenameReplace(tmp, p)
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => {})
      throw err
    }
  }

  /** Atomically replace a durable fact after syncing the complete new bytes. */
  export async function writeDurableAtomic(
    p: string,
    content: string | Buffer | Uint8Array,
    mode?: number,
  ): Promise<void> {
    await publishDurableFile(p, content, mode, "replace")
  }

  async function publishDurableFile(
    p: string,
    content: string | Buffer | Uint8Array,
    mode: number | undefined,
    publication: "replace" | "create",
  ): Promise<boolean> {
    const dir = dirname(p)
    await mkdirDurable(dir)
    const tmp = temporaryPath(p, `durable-${publication}`)
    const failures: unknown[] = []
    let published = false
    let closed = false
    const handle = await open(tmp, "wx", mode)
    try {
      await handle.writeFile(content)
      await handle.sync()
      await handle.close()
      closed = true
      if (publication === "create") {
        try {
          await nativeRenameNoReplaceWriteThrough(tmp, p)
        } catch (error) {
          if (isEexist(error)) return false
          throw error
        }
      } else {
        await nativeRenameReplaceWriteThrough(tmp, p)
      }
      published = true
      await syncDirectoryMetadata(dir)
      return true
    } catch (error) {
      failures.push(error)
      throw error
    } finally {
      if (!closed) await handle.close().catch(error => failures.push(error))
      if (!published) await rm(tmp, { force: true }).catch(error => failures.push(error))
      if (failures.length > 1) throw new AggregateError(failures, `Durable publication and cleanup failed for ${p}`, { cause: failures[0] })
      if (failures.length === 1) throw failures[0]
    }
  }

  /**
   * Atomically creates a complete file without replacing an existing target.
   *
   * The temporary file is fully written before `link` publishes it. The hard
   * link operation is atomic and fails with EEXIST when another writer already
   * owns the target, so readers never observe partial bootstrap contents.
   */
  export async function writeAtomicIfAbsent(
    p: string,
    content: string | Buffer | Uint8Array,
    mode?: number,
  ): Promise<boolean> {
    const dir = dirname(p)
    await mkdir(dir, { recursive: true, ...(mode === 0o600 ? { mode: 0o700 } : {}) })
    const tmp = temporaryPath(p, "create")
    try {
      await writeFile(tmp, content, mode ? { mode } : undefined)
      await link(tmp, p)
      return true
    } catch (error) {
      if (isEexist(error)) return false
      throw error
    } finally {
      await rm(tmp, { force: true }).catch(() => {})
    }
  }

  export async function syncDirectoryMetadata(directory: string): Promise<void> {
    // Windows native moves request write-through; replacement also flushes
    // its renamed handle. POSIX directory metadata needs a separate sync.
    if (process.platform === "win32") return
    const handle = await open(directory, "r")
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  }

  export async function renameDurableNoReplace(source: string, target: string): Promise<void> {
    const sourceParent = dirname(source)
    const targetParent = dirname(target)
    await nativeRenameNoReplaceWriteThrough(source, target)
    await syncDirectoryMetadata(sourceParent)
    if (pathResolve(targetParent) !== pathResolve(sourceParent)) await syncDirectoryMetadata(targetParent)
  }

  /** Create every missing directory entry through the same durable rename
   * primitive used by deletion manifests, including the first parent entry. */
  export async function mkdirDurable(directory: string): Promise<void> {
    const target = pathResolve(directory)
    try {
      const info = await statAsync(target)
      if (!info.isDirectory()) throw new Error(`Durable directory target is not a directory: ${target}`)
      return
    } catch (error) {
      if (!isEnoent(error)) throw error
    }
    const parent = dirname(target)
    if (parent === target) throw new Error(`Cannot durably create filesystem root: ${target}`)
    await mkdirDurable(parent)
    const tmp = temporaryPath(target, "durable-directory")
    await mkdir(tmp)
    try {
      await renameDurableNoReplace(tmp, target)
    } catch (error) {
      if (!isEexist(error)) throw error
      const info = await statAsync(target)
      if (!info.isDirectory()) throw new Error(`Durable directory target is not a directory: ${target}`)
    } finally {
      await rm(tmp, { recursive: true, force: true }).catch(() => {})
    }
  }

  /** Publish complete bytes before a deletion protocol may rename user state. */
  export async function writeDurableAtomicIfAbsent(
    p: string,
    content: string | Buffer | Uint8Array,
    mode?: number,
  ): Promise<boolean> {
    return publishDurableFile(p, content, mode, "create")
  }

  /** Perform one atomic platform rename that never replaces its destination. */
  export async function renameNoReplace(source: string, target: string): Promise<void> {
    await nativeRenameNoReplace(source, target)
  }

  /**
   * Retry the same atomic rename while Windows releases a transient directory handle.
   * The operation does not switch to a copy/delete path, so publication stays atomic.
   */
  export async function renameAfterTransientContention(source: string, target: string): Promise<void> {
    return withTransientRenameRetry(() => rename(source, target))
  }

  export async function withTransientRenameRetry(
    move: () => Promise<void>,
    beforeRetry?: () => Promise<void>,
  ): Promise<void> {
    for (let attempt = 1; attempt <= Flag.OPENCORVUS_FILESYSTEM_RENAME_ATTEMPTS; attempt += 1) {
      if (attempt > 1) await beforeRetry?.()
      try {
        await move()
        return
      } catch (error) {
        const code =
          error && typeof error === "object" && "code" in error ? String((error as NodeJS.ErrnoException).code) : ""
        // Windows can report EBUSY, EPERM, or EACCES while another process
        // releases a directory handle around the same atomic rename.
        const retryable = code === "EBUSY" || code === "EPERM" || code === "EACCES"
        if (!retryable || attempt === Flag.OPENCORVUS_FILESYSTEM_RENAME_ATTEMPTS) throw error
        await new Promise<void>((resolve) => setTimeout(resolve, Flag.OPENCORVUS_FILESYSTEM_RENAME_DELAY_MS * attempt))
      }
    }
  }

  export async function writeJson(p: string, data: unknown, mode?: number): Promise<void> {
    return write(p, JSON.stringify(data, null, 2), mode)
  }

  export async function writeStream(
    p: string,
    stream: ReadableStream<Uint8Array> | Readable,
    mode?: number,
  ): Promise<void> {
    const dir = dirname(p)
    if (!existsSync(dir)) {
      await mkdir(dir, { recursive: true })
    }

    const nodeStream =
      stream instanceof ReadableStream
        ? Readable.fromWeb(stream as unknown as import("node:stream/web").ReadableStream<Uint8Array>)
        : stream
    const writeStream = createWriteStream(p)
    await pipeline(nodeStream, writeStream)

    if (mode) {
      await chmod(p, mode)
    }
  }

  export function mimeType(p: string): string {
    return lookup(p) || "application/octet-stream"
  }

  /**
   * Returns true if the MIME type represents text/code content that should be
   * sent as inline text rather than a binary file part to LLM providers.
   *
   * text/plain and application/x-directory are excluded because they are
   * already handled by dedicated code paths upstream.
   */
  export function isTextLikeMime(mime: string): boolean {
    if (mime === "text/plain" || mime === "application/x-directory") return false
    if (mime.startsWith("text/")) return true
    if (mime === "application/json") return true
    if (mime === "application/toml") return true
    if (mime === "application/xml") return true
    if (mime === "application/x-sh") return true
    if (mime === "application/x-yaml") return true
    if (mime.endsWith("+json") || mime.endsWith("+xml")) return true
    return false
  }

  /**
   * On Windows, normalize a path to its canonical casing using the filesystem.
   * This is needed because Windows paths are case-insensitive but external tools
   * may return paths with different casing than what we send them.
   */
  export function normalizePath(p: string): string {
    if (process.platform !== "win32") return p
    traceSync("filesystem.realpathSync.native", {
      path_len: p.length,
    })
    try {
      return normalizeWindowsPath(realpathSync.native(p))
    } catch {
      return normalizeWindowsPath(p)
    }
  }

  /**
   * Remove Windows extended-length namespace prefixes from paths before they
   * leave the filesystem boundary. `\\?\` is accepted by Windows APIs, but
   * frontend module resolvers treat it as a literal request string instead of
   * a normal absolute path. UNC means Universal Naming Convention network path.
   */
  export function normalizeWindowsPath(p: string): string {
    if (p.startsWith("\\\\?\\UNC\\")) return "\\\\" + p.slice("\\\\?\\UNC\\".length)
    if (p.startsWith("\\\\?\\")) return p.slice("\\\\?\\".length)
    if (p.startsWith("//?/UNC/")) return "//" + p.slice("//?/UNC/".length)
    if (p.startsWith("//?/")) return p.slice("//?/".length)
    return p
  }

  /**
   * Single source for the bash-style drive mounts recognized on Windows.
   * `/<drive>/...` is Git Bash; `/<mount>/<drive>/...` is Cygwin / WSL
   * with the mount root being `mnt`, `cygdrive`, or anything the user
   * exports via `OPENCORVUS_WINDOWS_DRIVE_MOUNTS`. Both `windowsPath`
   * (which translates them to native form) and `looksLikeBashMount`
   * (the cross-platform path-validation predicate) read from this same
   * collection so we never ship two parallel mount lists (rule 8).
   */
  function collectWindowsDriveMounts(): Set<string> {
    const mounts = new Set(["mnt", "cygdrive"])
    for (const item of (process.env.OPENCORVUS_WINDOWS_DRIVE_MOUNTS || "").split(",")) {
      const value = item.trim().replace(/^\/+|\/+$/g, "")
      if (value) mounts.add(value)
    }
    return mounts
  }

  function looksLikeBashMount(p: string): boolean {
    if (!p.startsWith("/")) return false
    // /X/... — Git Bash native
    if (/^\/[a-zA-Z]\//.test(p)) return true
    const mounts = Array.from(collectWindowsDriveMounts())
      .map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("|")
    return new RegExp(`^\\/(?:${mounts})\\/[a-zA-Z]\\/`).test(p)
  }

  export function expandHomePrefix(p: string, home?: string): string {
    const base = home ?? homedir()
    if (p === "~") return base
    if (p.startsWith("~/") || p.startsWith("~\\")) {
      const relative = p.slice(2).replace(/^[\\/]+/, "")
      if (!relative) return base
      return join(base, process.platform === "win32" ? relative : relative.replaceAll("\\", "/"))
    }
    return p
  }

  function validateDirectoryPlatform(p: string): string {
    if (p.includes("\0")) {
      throw new InvalidDirectoryError({
        value: p,
        reason: "invalid-null-byte",
        message: "Directory path must not contain null bytes.",
      })
    }
    const expanded = expandHomePrefix(p)
    if (process.platform !== "win32" && /^[A-Za-z]:[\\/]/.test(expanded)) {
      throw new InvalidDirectoryError({
        value: expanded,
        reason: "windows-path-on-posix",
        message: `Cannot resolve "${expanded}" on ${process.platform}: this is a Windows-style path. The directory was likely synced from a Windows session and is not interpretable here.`,
      })
    }
    if (
      process.platform === "win32" &&
      /^\//.test(expanded) &&
      !expanded.startsWith("//") && // UNC paths translate via windowsPath
      !looksLikeBashMount(expanded)
    ) {
      throw new InvalidDirectoryError({
        value: expanded,
        reason: "posix-path-on-windows",
        message: `Cannot resolve "${expanded}" on win32: this is a POSIX-style path that is not a recognized Git Bash / Cygwin / WSL mount. Set OPENCORVUS_WINDOWS_DRIVE_MOUNTS to add custom mount roots.`,
      })
    }
    return expanded
  }

  export function resolve(p: string): string {
    const expanded = validateDirectoryPlatform(p)
    return normalizeWindowsPath(pathResolve(windowsPath(expanded)))
  }

  export function resolveAbsolute(p: string): string {
    const expanded = validateDirectoryPlatform(p)
    const translated = windowsPath(expanded)
    if (!isAbsolute(translated)) {
      const encodedHint = /%[0-9a-fA-F]{2}/.test(p)
        ? " Supply a literal unencoded absolute path (do not percent-encode x-opencorvus-directory)."
        : ""
      throw new InvalidDirectoryError({
        value: p,
        reason: "relative-path",
        message: `Project directory "${p}" must be an absolute path.${encodedHint}`,
      })
    }
    return normalizeWindowsPath(pathResolve(translated))
  }

  export function windowsPath(p: string): string {
    if (process.platform !== "win32") return p
    p = normalizeWindowsPath(p)
    // UNC paths may come through as //server/share on POSIX-style tools.
    if (p.startsWith("//")) return p.replace(/\//g, "\\")

    const escapedMounts = Array.from(collectWindowsDriveMounts())
      .map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("|")

    return (
      p
        // Git Bash for Windows paths are typically /<drive>/...
        .replace(/^\/([a-zA-Z])\//, (_, drive) => `${drive.toUpperCase()}:/`)
        // Cygwin/WSL/custom paths: /<mount>/<drive>/...
        .replace(new RegExp(`^\\/(?:${escapedMounts})\\/([a-zA-Z])\\/`), (_, drive) => `${drive.toUpperCase()}:/`)
    )
  }
  export function overlaps(a: string, b: string) {
    return contains(a, b) || contains(b, a)
  }

  export function trimTrailingSeparators(p: string, flavor = path) {
    const root = flavor.parse(p).root
    let value = p
    while (value.length > root.length && (value.endsWith(flavor.sep) || value.endsWith("/"))) {
      value = value.slice(0, -1)
    }
    return value
  }

  export function normalizeForCompare(p: string) {
    let value = trimTrailingSeparators(normalize(pathResolve(normalizeWindowsPath(p))))
    if (process.platform === "win32") value = value.toLowerCase()
    return value
  }

  export function contains(parent: string, child: string) {
    const normalizedParent = normalizeForCompare(parent)
    const normalizedChild = normalizeForCompare(child)

    if (normalizedParent === normalizedChild) return true

    const parentRoot = parse(normalizedParent).root
    const childRoot = parse(normalizedChild).root
    if (parentRoot && childRoot && parentRoot !== childRoot) return false

    const rel = relative(normalizedParent, normalizedChild)
    return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
  }

  export async function findUp(target: string, start: string, stop?: string) {
    let current = start
    const result: string[] = []
    while (true) {
      const search = join(current, target)
      if (await exists(search)) result.push(search)
      if (stop === current) break
      const parent = dirname(current)
      if (parent === current) break
      current = parent
    }
    return result
  }

  export async function* up(options: { targets: string[]; start: string; stop?: string }) {
    const { targets, start, stop } = options
    let current = start
    while (true) {
      for (const target of targets) {
        const search = join(current, target)
        if (await exists(search)) yield search
      }
      if (stop === current) break
      const parent = dirname(current)
      if (parent === current) break
      current = parent
    }
  }
}
