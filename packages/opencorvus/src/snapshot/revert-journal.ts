import fs from "node:fs/promises"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { removeManagedDirectoryTree } from "@opencorvus-ai/util/runtime-directories"
import { Filesystem } from "../util/filesystem"
import { SnapshotIntegrityError } from "./errors"
import { exactBaseNameOnDisk, existingRewindDirectory, sha256 } from "./rewind-target"

export function snapshotPathKey(file: string) {
  return process.platform === "win32" ? file.toLowerCase() : file
}

type Image =
  | { kind: "absent" }
  | {
      kind: "file" | "symlink" | "directory"
      diskName: string
      identity: string
      birth: string
      mode: number
      hash?: string
      link?: string
      written?: string
      revision?: string
    }

type RecordEntry = {
  file: string
  preimage: Image
  holding: string
  backup?: string
  published?: Image
  restored?: boolean
}

type Target = { file: string; before?: { id: string; mode: string } }
type Publish = (file: string, gitMode: string, bytes: Buffer) => Promise<void>

function missing(error: NodeJS.ErrnoException) {
  if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error
}

async function inspect(file: string, backup?: string): Promise<Image> {
  const stat = await fs.lstat(file, { bigint: true }).catch(missing)
  if (!stat) return { kind: "absent" }
  const diskName = await exactBaseNameOnDisk(file)
  if (!diskName) throw new Error(`Lost directory entry for ${file}`)
  const identity = [stat.dev, stat.ino].join(":")
  const mode = Number(stat.mode) & 0o7777
  const common = { diskName, identity, mode, birth: String(stat.birthtimeNs) }
  // Mutating a covered child changes the directory timestamps. Its identity
  // still has to match, and only an empty directory can be removed.
  if (stat.isDirectory()) return { ...common, kind: "directory" }
  const written = [stat.mtimeNs, stat.size].join(":")
  const revision = String(stat.ctimeNs)
  if (stat.isSymbolicLink()) {
    const link = await fs.readlink(file)
    return { ...common, kind: "symlink", written, revision, link, hash: sha256(Buffer.from(link)) }
  }
  if (!stat.isFile()) throw new Error(`Unsupported snapshot target: ${file}`)
  const bytes = await fs.readFile(file)
  if (backup) await Filesystem.writeDurableAtomic(backup, bytes, 0o600)
  return { ...common, kind: "file", written, revision, hash: sha256(bytes) }
}

function sameImage(expected: Image, actual: Image, renamed = false) {
  if (expected.kind === "absent" || actual.kind === "absent") return expected.kind === actual.kind
  // Windows tunnels a recently removed destination's creation time across
  // rename. Compare the file ID during that transition and the full stamp thereafter.
  return expected.kind === actual.kind && expected.identity === actual.identity &&
    ((renamed && process.platform === "win32") || expected.birth === actual.birth) &&
    expected.mode === actual.mode && expected.hash === actual.hash && expected.written === actual.written &&
    (renamed || (expected.diskName === actual.diskName && expected.revision === actual.revision))
}

async function removeOwned(file: string, image: Image, holding: string) {
  const conflict = () => new Error(`Snapshot target ownership changed: ${file}`)
  if (!(await existingRewindDirectory(file)) || !sameImage(image, await inspect(file))) throw conflict()
  if (image.kind === "absent") return
  if (image.kind === "directory") return fs.rmdir(file)

  // A writer could replace the directory entry between inspection and
  // removal. Claim the leaf first and verify the actual entry we moved.
  const claimed = path.join(path.dirname(file), holding)
  await Filesystem.renameNoReplace(file, claimed)
  try {
    if (!sameImage(image, await inspect(claimed), true)) throw conflict()
    await fs.unlink(claimed)
  } catch (error) {
    const original = path.join(path.dirname(file), image.diskName)
    try {
      await Filesystem.renameNoReplace(claimed, original)
    } catch (restoreError) {
      throw new AggregateError([error, restoreError], `Snapshot entry retained at ${claimed}`)
    }
    throw error
  }
}

// Stage next to the destination. A competing creation always wins the
// no-replace rename, even if it occurs after the preceding ownership check.
async function install(file: string, kind: "file" | "symlink", bytes: Buffer, mode: number) {
  const temp = path.join(path.dirname(file), `.oc-revert-${randomUUID()}`)
  if (kind === "symlink") {
    const link = bytes.toString()
    const target = path.resolve(path.dirname(file), link)
    const stat = process.platform === "win32" ? await fs.stat(target).catch(missing) : undefined
    await fs.symlink(link, temp, stat?.isDirectory() ? "dir" : "file")
  } else {
    const handle = await fs.open(temp, "wx", mode)
    try {
      await handle.writeFile(bytes)
      if (process.platform !== "win32") await handle.chmod(mode)
      await handle.sync()
    } catch (error) {
      await handle.close()
      await fs.unlink(temp)
      throw error
    }
    await handle.close()
  }
  try {
    const staged = await inspect(temp)
    if (staged.kind !== kind || staged.hash !== sha256(bytes)) throw new Error(`Damaged staging file for ${file}`)
    await Filesystem.renameNoReplace(temp, file)
    return staged
  } catch (error) {
    await fs.unlink(temp)
    throw error
  }
}

export async function withRevertJournal(
  input: { root: string; git: string; targets: readonly Target[] },
  apply: (publish: Publish) => Promise<void>,
) {
  const { root, git, targets } = input
  const journal = await fs.mkdtemp(path.join(git, "revert-journal-"))
  const records = new Map<string, RecordEntry>()
  const paths = new Map(targets.map(target => [snapshotPathKey(target.file), target]))
  const outstanding: { file: string; error: string }[] = []
  let preserve = false
  const absolute = (file: string) => path.join(root, file)
  const describe = (error: unknown) => error instanceof Error ? error.message : String(error)
  const save = (phase: "prepared" | "applying" | "rollback" | "committed", originalError?: string) =>
    Filesystem.writeDurableAtomic(path.join(journal, "manifest.json"), JSON.stringify({
      version: 1, operation: "snapshot revert", worktree: root, gitDir: git, phase,
      targets: [...records.values()], outstanding, originalError,
    }), 0o600)

  async function capture(file: string, ancestor = false) {
    const key = snapshotPathKey(file)
    if (records.has(key)) return
    const target = absolute(file)
    const stat = await fs.lstat(target).catch(missing)
    if (ancestor && stat?.isDirectory()) return
    if (ancestor && stat && !paths.has(key)) throw new Error(`Unsafe snapshot parent: ${file}`)
    const backup = stat?.isFile() ? `preimage-${records.size}` : undefined
    const preimage = await inspect(target, backup && path.join(journal, backup))
    if ((preimage.kind === "file") !== Boolean(backup)) throw new Error(`Snapshot target changed: ${file}`)
    records.set(key, { file, preimage, backup, holding: `.oc-revert-claim-${randomUUID()}` })
    if (preimage.kind !== "directory") return
    for (const entry of await fs.readdir(target, { withFileTypes: true })) {
      const child = file + "/" + entry.name
      if (!entry.isDirectory() && !paths.has(snapshotPathKey(child))) {
        throw new Error(`Refusing to replace directory ${file}: unsnapshotted entry ${child}`)
      }
      await capture(paths.get(snapshotPathKey(child))?.file ?? child)
    }
  }

  async function publish(file: string, gitMode: string, bytes: Buffer) {
    const record = records.get(snapshotPathKey(file))
    if (!record || record.file !== file || record.published?.kind !== "absent")
      throw new Error(`Snapshot target not reserved: ${file}`)
    const target = absolute(file)
    if (await existingRewindDirectory(target) !== path.dirname(target)) throw new Error(`Unsafe parent for ${file}`)
    const staged = await install(target, gitMode === "120000" ? "symlink" : "file", bytes, gitMode === "100755" ? 0o755 : 0o644)
    record.published = { ...staged, diskName: path.basename(file) }
    const current = await inspect(target)
    if (!sameImage(staged, current, true) || current.kind === "absent" || current.diskName !== path.basename(file))
      throw new Error(`Snapshot publication ownership changed: ${file}`)
    record.published = current
    await save("applying")
  }

  async function restore(record: RecordEntry) {
    const { file, preimage } = record
    const target = absolute(file)
    if (!await existingRewindDirectory(target)) throw new Error(`Unsafe rollback parent: ${file}`)
    if (preimage.kind !== "absent") {
      const original = path.join(path.dirname(target), preimage.diskName)
      if (preimage.kind === "directory") {
        await fs.mkdir(original, { mode: preimage.mode })
        if (process.platform !== "win32") await fs.chmod(original, preimage.mode)
      } else {
        const bytes = preimage.kind === "symlink"
          ? Buffer.from(preimage.link!)
          : await fs.readFile(path.join(journal, record.backup!))
        if (sha256(bytes) !== preimage.hash) throw new Error(`Invalid snapshot backup: ${file}`)
        await install(original, preimage.kind, bytes, preimage.mode)
      }
    }
    record.restored = true
  }

  try {
    const parents = new Set<string>()
    for (const { file, before } of targets) {
      const segments = file.split("/")
      for (let end = 1; end < segments.length; end++) {
        const parent = segments.slice(0, end).join("/")
        const key = snapshotPathKey(parent)
        if (before) parents.add(key)
        await capture(paths.get(key)?.file ?? parent, true)
        const image = records.get(key)?.preimage
        if (image?.kind === "symlink") throw new Error(`Linked snapshot parent: ${parent}`)
      }
      await capture(file)
    }
    const ordered = [...records.values()].sort((a, b) => a.file.split("/").length - b.file.split("/").length)
    await save("prepared")
    try {
      for (const record of ordered.toReversed()) {
        if (record.preimage.kind !== "absent") {
          await removeOwned(absolute(record.file), record.preimage, record.holding)
          record.published = { kind: "absent" }
          await save("applying")
        }
      }
      for (const record of ordered) {
        if (record.preimage.kind === "absent" && !record.published) {
          if (!parents.has(snapshotPathKey(record.file)) && !paths.get(snapshotPathKey(record.file))?.before) continue
          await removeOwned(absolute(record.file), record.preimage, record.holding)
          record.published = { kind: "absent" }
        }
        if (!parents.has(snapshotPathKey(record.file))) continue
        await fs.mkdir(absolute(record.file))
        record.published = await inspect(absolute(record.file))
        await save("applying")
      }
      await apply(publish)
      for (const { file, before } of targets) {
        if (!before) continue
        const published = records.get(snapshotPathKey(file))?.published
        if (!published || published.kind === "absent") throw new Error(`Incomplete snapshot publication: ${file}`)
      }
      await save("committed")
    } catch (error) {
      // Unwind created descendants before restoring a former leaf, and
      // restore replaced directories before their original children.
      for (const record of ordered.toReversed()) {
        if (!record.published || record.published.kind === "absent") continue
        try {
          await removeOwned(absolute(record.file), record.published, record.holding)
          record.published = { kind: "absent" }
        } catch (cause) {
          outstanding.push({ file: record.file, error: describe(cause) })
        }
      }
      for (const record of ordered) {
        if (record.published?.kind !== "absent" || record.preimage.kind === "absent") continue
        try {
          await restore(record)
        } catch (cause) {
          outstanding.push({ file: record.file, error: describe(cause) })
        }
      }
      if (outstanding.length) {
        preserve = true
        await save("rollback", describe(error))
        throw new Error(`${describe(error)}; recovery journal preserved at ${journal} for ${outstanding.map(row => row.file).join(", ")}`, { cause: error })
      }
      throw error
    }
  } catch (cause) {
    throw new SnapshotIntegrityError({
      operation: preserve ? "snapshot revert rollback" : "snapshot revert",
      message: describe(cause), cwd: root, worktree: root, gitDir: git,
    }, { cause })
  } finally {
    if (!preserve) await removeManagedDirectoryTree(journal)
  }
}
