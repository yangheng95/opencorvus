import { randomUUID } from "node:crypto"
import path from "node:path"
import type { BigIntStats } from "node:fs"
import type { ToolFiles } from "@opencorvus-ai/plugin"
import { FileTime } from "@/file/time"
import { FileWriteConflictError } from "@/file/content-revision"
import type { Tool } from "./tool"

type Undo = { file: string; restore: () => Promise<void> }
type Stamp = { identity: string; revision: string; mode: number }

export function mutationStamp(stat: BigIntStats): Stamp {
  const kind = stat.isFile() ? "file" : stat.isSymbolicLink() ? "link" : stat.isDirectory() ? "directory" : "other"
  return {
    identity: [kind, stat.dev, stat.ino, stat.birthtimeNs].join(":"),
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
    try {
      await action.restore()
      restored.push(action.file)
    } catch (cause) {
      failures.push({ file: action.file, cause })
    }
  }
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

async function exclusive(files: ToolFiles, file: string, bytes: Uint8Array, mode?: number) {
  try {
    await files.writeFile(file, bytes, { flag: "wx", ...(mode === undefined ? {} : { mode: mode & 0o777 }) })
  } catch (error) {
    // A failed exclusive write can leave a prefix. Without a successful
    // publication receipt its current pathname is not safe to unlink.
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw error
    if (await leaf(files, file)) throw new FileRollbackError(error, [], [{ file, cause: mutationConflict(file) }])
    throw error
  }
  const written = await snapshot(files, file, false)
  if (!written.bytes.equals(bytes)) throw mutationConflict(file)
  return written
}

async function replace(files: ToolFiles, file: string, expected: Revision, bytes: Uint8Array, signal?: AbortSignal) {
  const staged = path.join(path.dirname(expected.target), `.oc-write-${randomUUID()}.tmp`)
  const candidate = await exclusive(files, staged, bytes, expected.stamp.mode)
  try {
    await verify(files, staged, candidate)
    await verify(files, file, expected)
    signal?.throwIfAborted()
    await files.rename(staged, expected.target)
  } catch (error) {
    return rollback(error, [
      {
        file: staged,
        restore: async () => {
          await verify(files, staged, candidate)
          await files.rm(staged)
        },
      },
    ])
  }
  const committed = await snapshot(files, file, !!expected.link)
  if (
    committed.stamp.identity !== candidate.stamp.identity ||
    committed.parent !== expected.parent ||
    committed.target !== expected.target ||
    !committed.bytes.equals(bytes)
  )
    throw mutationConflict(file)
  return committed
}

export function fileMutations(files: ToolFiles, ctx: Pick<Tool.Context, "sessionID" | "messageID" | "abort">) {
  const undo: Undo[] = []
  const planned = new Map<string, Revision>()
  const published = new Map<string, Revision>()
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
    journal(file: string, restore: Undo["restore"]) {
      undo.push({ file, restore })
    },
    async assertPublished(file: string) {
      const current = published.get(file)
      if (!current) throw mutationConflict(file)
      await verify(files, file, current)
      ctx.abort.throwIfAborted()
    },
    async create(file: string, bytes: Uint8Array) {
      ctx.abort.throwIfAborted()
      const parent = await parentIdentity(files, file)
      ctx.abort.throwIfAborted()
      const written = await exclusive(files, file, bytes)
      if (written.parent !== parent) throw mutationConflict(file)
      published.set(file, written)
      undo.push({
        file,
        restore: async () => {
          await verify(files, file, written)
          await files.rm(file)
          FileTime.forget(ctx.sessionID, file)
        },
      })
    },
    async update(file: string, before: Buffer, after: Uint8Array) {
      const entry = await original(file, before, true)
      const written = await replace(files, file, entry, after, ctx.abort)
      published.set(file, written)
      undo.push({
        file,
        restore: async () => {
          await replace(files, file, written, entry.bytes)
          FileTime.read(ctx.sessionID, file, entry.bytes, ctx.messageID)
        },
      })
    },
    async remove(file: string, before: Buffer) {
      const entry = await original(file, before, false)
      await verify(files, file, entry)
      ctx.abort.throwIfAborted()
      await files.rm(file)
      undo.push({
        file,
        restore: async () => {
          await verifyAbsent(files, file, entry.parent)
          await exclusive(files, file, entry.bytes, entry.stamp.mode)
          FileTime.read(ctx.sessionID, file, entry.bytes, ctx.messageID)
        },
      })
    },
    rollback: (error: unknown) => rollback(error, undo),
  }
}
