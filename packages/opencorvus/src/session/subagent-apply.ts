import { regularFileVersion } from "./subagent-worktree-scan"
import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { FileTime } from "@/file/time"
import { FileCheckpoints, type FileCheckpointChange } from "@/snapshot/checkpoint"
import { fileMutations, mutationStamp, mutationConflict, verifyAbsent } from "@/tool/file-mutations"

type Change = {
  sourceAbs: string
  targetAbs: string
  parentDigest: string
  worktreeDigest: string
}

async function image(file: string, digest: string) {
  const stat = await fs.lstat(file, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
  })
  if (!stat && digest === "<deleted>") return
  if (stat?.isSymbolicLink()) {
    const link = await fs.readlink(file)
    if (digest === `symlink:${createHash("sha256").update(link).digest("hex")}`)
      return { link, stamp: mutationStamp(stat) }
  } else if (stat?.isFile()) {
    const bytes = await fs.readFile(file)
    if (digest === regularFileVersion(createHash("sha256").update(bytes).digest("hex"), Number(stat.mode))) return { bytes, stamp: mutationStamp(stat) }
  }
  throw new Error(`Worktree entry changed during apply: ${file}`)
}

/** Caller holds the complete FileTime lock set. No source reads after the first mutation. */
export async function commitWorktreeChanges(
  pending: readonly Change[],
  owner: { sessionID: string; messageID?: string; signal: AbortSignal },
) {
  type Image = Awaited<ReturnType<typeof image>>
  const batch = fileMutations(fs, { sessionID: owner.sessionID, messageID: owner.messageID!, abort: owner.signal })
  const plans: { file: string; before: Image; after: Image }[] = []
  const checkpoints: FileCheckpointChange[] = []
  for (const { sourceAbs, targetAbs: file, worktreeDigest, parentDigest } of pending) {
    owner.signal.throwIfAborted()
    const before = await image(file, parentDigest)
    if (before?.bytes) {
      const observed = await batch.observe(file, false)
      const check = mutationStamp(await fs.lstat(file, { bigint: true }))
      if (
        check.identity !== before.stamp.identity ||
        check.revision !== before.stamp.revision ||
        !observed.equals(before.bytes)
      )
        throw mutationConflict(file)
    }
    const after = await image(sourceAbs, worktreeDigest)
    plans.push({ file, before, after })
    // A checkpoint cannot represent a link. recordCommitted reports the gap.
    if (before?.link || after?.link) continue
    checkpoints.push({
      filePath: file,
      existedBefore: Boolean(before),
      beforeMode: before?.stamp.mode,
      executableAfter: after && process.platform !== "win32" ? Boolean(after.stamp.mode & 0o100) : undefined,
      beforeBytes:
        before?.bytes && before.bytes.length <= FileCheckpoints.MAX_SINGLE_FILE_BYTES ? before.bytes : undefined,
      ...(after?.bytes && FileCheckpoints.afterImage(after.bytes)),
    })
  }
  owner.signal.throwIfAborted()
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
          for (const created of directories.reverse()) {
            const identity = mutationStamp(await fs.lstat(created, { bigint: true })).identity
            batch.intent(created, async () => {
              if (mutationStamp(await fs.lstat(created, { bigint: true })).identity !== identity)
                throw mutationConflict(created)
              await fs.rmdir(created)
            })()
          }
        }
      }
      if (before?.link) {
        const parent = mutationStamp(await fs.stat(path.dirname(file), { bigint: true })).identity
        await verifyLink(file, before.link, before.stamp)
        owner.signal.throwIfAborted()
        const removed = batch.intent(file, async () => {
          await verifyAbsent(fs, file, parent)
          await fs.symlink(before.link, file)
        })
        await fs.unlink(file)
        removed()
      }
      if (before?.bytes && after?.bytes) {
        const mode = (before.stamp.mode & ~0o111) | (after.stamp.mode & 0o111)
        await batch.update(file, before.bytes, after.bytes, mode)
      } else {
        if (before?.bytes) await batch.remove(file, before.bytes)
        if (after?.bytes) await batch.create(file, after.bytes, after.stamp.mode)
        if (after?.link) {
          owner.signal.throwIfAborted()
          const link = after.link
          let written: ReturnType<typeof mutationStamp> | undefined
          const linked = batch.intent(file, async () => {
            if (!written) throw mutationConflict(file)
            await verifyLink(file, link, written)
            await fs.unlink(file)
          })
          await fs.symlink(link, file)
          linked()
          written = mutationStamp(await fs.lstat(file, { bigint: true }))
          await verifyLink(file, link, written)
        }
      }
    }
  } catch (error) {
    return batch.rollback(error)
  }
  for (const { file, after } of plans) {
    if (after?.bytes) FileTime.read(owner.sessionID, file, after.bytes, owner.messageID)
    else FileTime.forget(owner.sessionID, file)
  }
  return checkpoints
}

async function verifyLink(file: string, expected: string, stamp: ReturnType<typeof mutationStamp>) {
  const stat = await fs.lstat(file, { bigint: true })
  const current = mutationStamp(stat)
  if (
    !stat.isSymbolicLink() ||
    current.identity !== stamp.identity ||
    current.revision !== stamp.revision ||
    (await fs.readlink(file)) !== expected
  )
    throw mutationConflict(file)
}
