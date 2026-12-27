import { randomUUID } from "node:crypto"
import path from "node:path"
import type { BigIntStats } from "node:fs"
import type { ToolFiles } from "@opencorvus-ai/plugin"
import { FileTime } from "@/file/time"
import { FileWriteConflictError } from "@/file/content-revision"
import { trackActiveFormatterTempPath } from "@/util/git-source-stage"
import type { ExecutionFiles } from "./plugin-tool-files-host"
import type { Tool } from "./tool"

type Undo = { file: string; published: boolean; restore: () => Promise<void> }

function intent(actions: Undo[], file: string, restore: Undo["restore"]) {
  const entry = { file, published: false, restore }
  actions.push(entry)
  return () => {
    entry.published = true
  }
}
type Stamp = { identity: string; renameIdentity: string; revision: string; mode: number }

export function mutationStamp(stat: BigIntStats): Stamp {
  const kind = stat.isFile() ? "file" : stat.isSymbolicLink() ? "link" : stat.isDirectory() ? "directory" : "other"
  return {
    identity: [kind, stat.dev, stat.ino, stat.birthtimeNs].join(":"),
    // Windows can tunnel a recently deleted destination's creation time
    // across rename. Bind the staged file ID, mode, size and last write
    // across this transition only. Full snapshots retain creation time.
    renameIdentity: [
      kind,
      stat.dev,
      stat.ino,
      stat.mode,
      stat.size,
      stat.mtimeNs,
      process.platform === "win32" ? undefined : stat.birthtimeNs,
    ].join(":"),
    revision: [stat.mode, stat.size, stat.ctimeNs, stat.mtimeNs].join(":"),
    mode: Number(stat.mode),
  }
}

export function mutationConflict(file: string) {
  return new FileWriteConflictError({
    path: file,
    message: `File ${file} changed after validation. Preserved the current entry. Read it before retrying.`,
  })
}

export class FileRollbackError extends AggregateError {
  readonly receipt: { restored: string[]; conflicts: { path: string; reason: string }[]; failed: string[] }
  constructor(error: unknown, restored: string[], failures: { file: string; cause: unknown }[]) {
    const failed = failures.map((f) => f.file)
    super(
      [error, ...failures.map((f) => f.cause)],
      `${String(error)}. Rollback restored [${restored.join(", ")}], unrecovered [${failed.join(", ")}]`,
      { cause: error },
    )
    this.receipt = {
      restored,
      failed,
      conflicts: failures.flatMap(({ file, cause }) =>
        FileWriteConflictError.isInstance(cause) ? [{ path: file, reason: cause.data.message }] : [],
      ),
    }
  }
}

async function rollback(error: unknown, actions: Undo[]): Promise<never> {
  const restored: string[] = []
  const failures: { file: string; cause: unknown }[] = []
  while (actions.length) {
    const action = actions.pop()!
    if (!action.published) continue
    try {
      await action.restore()
      restored.push(action.file)
    } catch (cause) {
      failures.push({ file: action.file, cause })
    }
  }
  if (
    failures.length === 1 &&
    FileWriteConflictError.isInstance(error) &&
    failures[0]!.file === error.data.path &&
    FileWriteConflictError.isInstance(failures[0]!.cause)
  )
    throw error
  if (failures.length) throw new FileRollbackError(error, restored, failures)
  throw error
}

async function leaf(files: ToolFiles, file: string) {
  try {
    return await files.lstat(file, { bigint: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
}

async function parentIdentity(files: ToolFiles, file: string) {
  return mutationStamp(await files.stat(path.dirname(file), { bigint: true })).identity
}

export async function verifyAbsent(files: ToolFiles, file: string, parent: string) {
  if ((await parentIdentity(files, file)) !== parent || (await leaf(files, file))) throw mutationConflict(file)
}

type Revision = { target: string; parent: string; link?: Stamp; stamp: Stamp; bytes: Buffer }

function same(a: Stamp, b: Stamp) {
  return a.identity === b.identity && a.revision === b.revision
}

async function snapshot(files: ToolFiles, file: string, follow: boolean): Promise<Revision> {
  const entry = await leaf(files, file)
  if (!entry || !(entry.isFile() || (follow && entry.isSymbolicLink()))) throw mutationConflict(file)
  const link = entry.isSymbolicLink() ? mutationStamp(entry) : undefined
  const target = link ? await files.realpath(file) : file
  const parent = await parentIdentity(files, target)
  const stat = link ? await leaf(files, target) : entry
  if (!stat?.isFile()) throw mutationConflict(file)
  const stamp = mutationStamp(stat)
  const bytes = await files.readFile(target)
  const final = await leaf(files, target)
  if (!final || !same(stamp, mutationStamp(final))) throw mutationConflict(file)
  return { target, parent, stamp, link, bytes }
}

async function verify(files: ToolFiles, file: string, expected: Revision) {
  const current = await snapshot(files, file, !!expected.link)
  if (
    current.target !== expected.target ||
    current.parent !== expected.parent ||
    (expected.link && (!current.link || !same(expected.link, current.link))) ||
    !same(expected.stamp, current.stamp) ||
    !current.bytes.equals(expected.bytes)
  )
    throw mutationConflict(file)
}

// Before the first complete snapshot, reconcile only the identity and bytes
// supplied by this publication. Once verified, require the full revision.
type Publication = {
  target: string
  parent: string
  link?: Stamp
  staged?: Stamp
  bytes: Uint8Array
  verified?: Revision
}

async function reconcile(files: ToolFiles, file: string, publication: Publication) {
  if (publication.verified) {
    await verify(files, file, publication.verified)
    return publication.verified
  }
  const current = await snapshot(files, file, !!publication.link)
  if (
    current.parent !== publication.parent ||
    current.target !== publication.target ||
    (publication.link && (!current.link || !same(publication.link, current.link))) ||
    (publication.staged && current.stamp.renameIdentity !== publication.staged.renameIdentity) ||
    !current.bytes.equals(publication.bytes)
  )
    throw mutationConflict(file)
  publication.verified = current
  return current
}

async function exclusive(
  files: ToolFiles,
  file: string,
  bytes: Uint8Array,
  mode?: number,
  journal?: { undo: Undo[]; onRemove: () => void; signal: AbortSignal },
) {
  const undo = journal?.undo ?? []
  const publication: Publication = { target: file, parent: await parentIdentity(files, file), bytes }
  const published = intent(undo, file, async () => {
    await reconcile(files, file, publication)
    await files.rm(file)
    journal?.onRemove()
  })
  journal?.signal.throwIfAborted()
  try {
    await files.writeFile(file, bytes, { flag: "wx", ...(mode === undefined ? {} : { mode: mode & 0o777 }) })
    published()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw error
    // An incomplete exclusive write has no trustworthy identity.
    if (await leaf(files, file)) throw new FileRollbackError(error, [], [{ file, cause: mutationConflict(file) }])
    throw error
  }
  try {
    const stat = await leaf(files, file)
    if (!stat?.isFile()) throw mutationConflict(file)
    publication.staged = mutationStamp(stat)
    await reconcile(files, file, publication)
    if (mode !== undefined && process.platform !== "win32" && ((publication.staged.mode ^ mode) & 0o100)) {
      throw new Error(`Executable permission was not preserved for ${file}`)
    }
    return publication
  } catch (error) {
    return rollback(error, undo)
  }
}

async function replace(
  files: ToolFiles,
  file: string,
  expected: Revision,
  bytes: Uint8Array,
  journal?: { undo: Undo[]; onRestore?: () => void; signal: AbortSignal },
  mode = expected.stamp.mode,
): Promise<Publication> {
  const staged = path.join(path.dirname(expected.target), `.oc-write-${randomUUID()}.tmp`)
  const candidate = (await exclusive(files, staged, bytes, mode)).verified!
  const publication: Publication = {
    target: expected.target,
    parent: expected.parent,
    link: expected.link,
    staged: candidate.stamp,
    bytes,
  }
  const undo = journal?.undo ?? []
  const published = intent(undo, file, async () => {
    const current = await reconcile(files, file, publication)
    await replace(files, file, current, expected.bytes, undefined, expected.stamp.mode)
    journal?.onRestore?.()
  })
  try {
    await verify(files, staged, candidate)
    await verify(files, file, expected)
    journal?.signal.throwIfAborted()
    await files.rename(staged, expected.target)
    published()
  } catch (error) {
    return rollback(error, [
      {
        file: staged,
        published: true,
        restore: async () => {
          await verify(files, staged, candidate)
          await files.rm(staged)
        },
      },
    ])
  }
  try {
    await reconcile(files, file, publication)
    return publication
  } catch (error) {
    // Recovery itself must not recursively try to undo a restoration.
    if (!journal) throw error
    return rollback(error, undo)
  }
}

export function fileMutations(files: ToolFiles & Pick<ExecutionFiles, "rmdir">, ctx: Pick<Tool.Context, "sessionID" | "messageID" | "abort">) {
  const undo: Undo[] = []
  const planned = new Map<string, Revision>()
  const published = new Map<string, Publication>()
  async function observe(file: string, follow = true) {
    const current = await snapshot(files, file, follow)
    planned.set(file, current)
    return Buffer.from(current.bytes)
  }
  async function original(file: string, before: Buffer, follow: boolean) {
    const entry = planned.get(file) ?? (await snapshot(files, file, follow))
    planned.delete(file)
    if ((!follow && entry.link) || !entry.bytes.equals(before)) throw mutationConflict(file)
    return entry
  }
  return {
    observe,
    publicationMode(file: string) {
      return published.get(file)?.verified?.stamp.mode
    },
    intent(file: string, restore: Undo["restore"]) {
      return intent(undo, file, restore)
    },
    async ensureParentDir(file: string) {
      ctx.abort.throwIfAborted()
      const missing: string[] = []
      let current = path.dirname(path.resolve(file))
      while (true) {
        const stat = await leaf(files, current)
        if (stat) {
          if (!stat.isDirectory()) {
            throw Object.assign(new Error(`Parent path is not a directory: ${current}`), { code: "EEXIST" })
          }
          break
        }
        const parent = path.dirname(current)
        if (parent === current) break
        missing.push(current)
        current = parent
      }
      for (let i = missing.length - 1; i >= 0; i--) {
        ctx.abort.throwIfAborted()
        const dir = missing[i]!
        try {
          await files.mkdir(dir)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EEXIST") {
            const existing = await leaf(files, dir)
            if (existing?.isDirectory()) continue
          }
          throw error
        }
        const createdStat = await files.lstat(dir, { bigint: true })
        const createdIdentity = mutationStamp(createdStat).identity
        const publishedDir = intent(undo, dir, async () => {
          const currentStat = await leaf(files, dir)
          if (!currentStat) return
          if (!currentStat.isDirectory() || mutationStamp(currentStat).identity !== createdIdentity) return
          try {
            await files.rmdir(dir)
          } catch (error) {
            const code = (error as NodeJS.ErrnoException).code
            if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EEXIST" && code !== "EBUSY") throw error
          }
        })
        publishedDir()
      }
    },
    async format<T>(file: string, format: (candidate: string) => Promise<T>) {
      const publication = published.get(file)
      if (!publication) throw mutationConflict(file)
      const before = await reconcile(files, file, publication)
      ctx.abort.throwIfAborted()
      // Formatters can replace the inode even on warnings. Only grant them a
      // private sibling, retaining the destination's verified rollback revision.
      const candidate = path.join(path.dirname(before.target), `.oc-format-${randomUUID()}${path.extname(file)}`)
      const releaseTemp = trackActiveFormatterTempPath(candidate)
      try {
        await exclusive(files, candidate, before.bytes, before.stamp.mode)
        const formatted = await format(candidate)
        const formatFailed =
          formatted !== null &&
          typeof formatted === "object" &&
          "failed" in formatted &&
          (formatted as { failed?: unknown }).failed === true
        if (formatFailed) {
          await verify(files, file, before)
          return { formatted, afterBytes: Buffer.from(publication.verified!.bytes) }
        }
        const after = await snapshot(files, candidate, false)
        ctx.abort.throwIfAborted()
        if (after.bytes.equals(before.bytes)) await verify(files, file, before)
        else {
          const committed = await replace(files, file, before, after.bytes, {
            undo: [],
            signal: ctx.abort,
          })
          publication.verified = committed.verified
        }
        return { formatted, afterBytes: Buffer.from(publication.verified!.bytes) }
      } catch (error) {
        await reconcile(files, file, publication)
        throw error
      } finally {
        await files.rm(candidate, { force: true }).finally(releaseTemp)
      }
    },
    async create(file: string, bytes: Uint8Array, mode?: number) {
      ctx.abort.throwIfAborted()
      const written = await exclusive(files, file, bytes, mode, {
        undo,
        signal: ctx.abort,
        onRemove: () => FileTime.forget(ctx.sessionID, file),
      })
      published.set(file, written)
    },
    async update(file: string, before: Buffer, after: Uint8Array, mode?: number) {
      const entry = await original(file, before, true)
      const written = await replace(files, file, entry, after, {
        undo,
        signal: ctx.abort,
        onRestore: () => FileTime.read(ctx.sessionID, file, entry.bytes, ctx.messageID),
      }, mode)
      published.set(file, written)
    },
    async remove(file: string, before: Buffer) {
      const entry = await original(file, before, false)
      await verify(files, file, entry)
      const removed = intent(undo, file, async () => {
        await verifyAbsent(files, file, entry.parent)
        await exclusive(files, file, entry.bytes, entry.stamp.mode)
        FileTime.read(ctx.sessionID, file, entry.bytes, ctx.messageID)
      })
      ctx.abort.throwIfAborted()
      await files.rm(file)
      removed()
      published.delete(file)
      await verifyAbsent(files, file, entry.parent)
    },
    rollback: (error: unknown) => rollback(error, undo),
  }
}
