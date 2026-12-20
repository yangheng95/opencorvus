import { createHash } from "node:crypto"
import type { PathLike, ObjectEncodingOptions, BufferEncodingOption } from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import type { ToolFiles } from "@opencorvus-ai/plugin"
import { FileTime } from "@/file/time"
import { FileCheckpoints, type FileCheckpointChange } from "@/snapshot/checkpoint"
import { fileMutations } from "@/tool/file-mutations"

// The mutation primitive normally resolves links for editor operations.
// Apply owns the leaf itself. Replace its directory entry even if a link
// was substituted between planning and the final contents check.
function mutationLeaf(file: PathLike, options?: ObjectEncodingOptions | BufferEncoding | null): Promise<string>
function mutationLeaf(file: PathLike, options: BufferEncodingOption): Promise<Buffer>
async function mutationLeaf(
  file: PathLike,
  options?: ObjectEncodingOptions | BufferEncoding | BufferEncodingOption | null,
): Promise<string | Buffer> {
  if (typeof file !== "string" || !(await fs.lstat(file)).isFile()) {
    throw new Error(`Worktree entry changed during apply: ${file}`)
  }
  const encoding = typeof options === "string" ? options : options?.encoding
  return encoding === "buffer" ? Buffer.from(file) : file
}

type Change = {
  sourceAbs: string
  targetAbs: string
  parentDigest: string
  worktreeDigest: string
}

async function image(file: string, digest: string) {
  const stat = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
  })
  if (!stat && digest === "<deleted>") return
  if (stat?.isSymbolicLink()) {
    const link = await fs.readlink(file)
    if (digest === `symlink:${createHash("sha256").update(link).digest("hex")}`) return { link }
  } else if (stat?.isFile()) {
    const bytes = await fs.readFile(file)
    if (digest === createHash("sha256").update(bytes).digest("hex")) return { bytes }
  }
  throw new Error(`Worktree entry changed during apply: ${file}`)
}

/** Caller holds the complete FileTime lock set. No source reads after the first mutation. */
export async function commitWorktreeChanges(
  pending: readonly Change[],
  owner: { sessionID: string; messageID?: string; signal: AbortSignal },
) {
  type Image = Awaited<ReturnType<typeof image>>
  const plans: { file: string; before: Image; after: Image }[] = []
  const checkpoints: FileCheckpointChange[] = []
  for (const { sourceAbs, targetAbs: file, worktreeDigest, parentDigest } of pending) {
    owner.signal.throwIfAborted()
    const before = await image(file, parentDigest)
    const after = await image(sourceAbs, worktreeDigest)
    plans.push({ file, before, after })
    // A checkpoint cannot represent a link. recordCommitted reports the gap.
    if (before?.link || after?.link) continue
    checkpoints.push({
      filePath: file, existedBefore: Boolean(before),
      beforeBytes: before?.bytes && before.bytes.length <= FileCheckpoints.MAX_SINGLE_FILE_BYTES ? before.bytes : undefined,
      ...(after?.bytes && FileCheckpoints.afterImage(after.bytes)),
    })
  }
  owner.signal.throwIfAborted()
  const worktreeFiles: ToolFiles = { ...fs, realpath: mutationLeaf }
  const undo: ((failure: unknown) => Promise<void>)[] = []
  try {
    for (const { file, before, after } of plans) {
      owner.signal.throwIfAborted()
      if (after && !before) {
        const first = await fs.mkdir(path.dirname(file), { recursive: true })
        if (first) {
          const directories: string[] = []
          for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
            directories.push(dir)
            if (dir === first || dir === path.dirname(dir)) break
          }
          for (const created of directories.reverse()) undo.push(() => fs.rmdir(created))
        }
      }
      // A per-entry mutation journal lets link actions participate in the
      // same reverse commit order as ordinary creates, replacements and deletes.
      const batch = fileMutations(worktreeFiles, {
        sessionID: owner.sessionID, messageID: owner.messageID!, abort: owner.signal,
      })
      if (before?.link) {
        await fs.unlink(file)
        undo.push(() => fs.symlink(before.link, file))
      }
      undo.push(async failure => {
        try {
          await batch.rollback(failure)
        } catch (error) {
          if (error !== failure) throw error
        }
      })
      if (before?.bytes && after?.bytes) {
        await batch.update(file, before.bytes, after.bytes)
      } else {
        if (before?.bytes) await batch.remove(file, before.bytes)
        if (after?.bytes) await batch.create(file, after.bytes)
        if (after?.link) {
          await fs.symlink(after.link, file)
          undo.push(() => fs.unlink(file))
        }
      }
    }
  } catch (error) {
    const errors = [error]
    for (const restore of undo.reverse()) {
      try { await restore(error) } catch (rollback) { errors.push(rollback) }
    }
    if (errors.length > 1) throw new AggregateError(errors, "Subagent apply rollback failed", { cause: error })
    throw error
  }
  for (const { file, after } of plans) {
    if (after?.bytes) FileTime.read(owner.sessionID, file, after.bytes, owner.messageID)
    else FileTime.forget(owner.sessionID, file)
  }
  return checkpoints
}
