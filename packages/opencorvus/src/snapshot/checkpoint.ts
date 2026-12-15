import { createHash, randomUUID } from "node:crypto"
import { lstat, mkdir, readdir, readFile, rm, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { Global } from "@/global"
import { FileTime } from "@/file/time"
import { ProjectInstanceContext } from "@/project/instance-context"
import { Filesystem } from "@/util/filesystem"
import { Lock } from "@/util/lock"

const MAX_CHECKPOINTS_PER_SESSION = 100
const MAX_SINGLE_FILE_BYTES = 10 * 1024 * 1024
const CHECKPOINT_BLOB_HASH_RE = /^[a-f0-9]{64}$/

async function withSessionWriteLock<T>(sessionID: string, fn: () => Promise<T>): Promise<T> {
  const key = Filesystem.normalizeForCompare(sessionCheckpointRoot(sessionID))
  using _ = await Lock.write(`file-checkpoint:${key}`)
  return await fn()
}

interface FileCheckpointEntry {
  filePath: string
  existedBefore: boolean
  beforeHash?: string
  afterHash?: string
}

export interface FileCheckpointRecord {
  id: string
  sessionID: string
  messageID: string
  tool: string
  createdAt: number
  files: FileCheckpointEntry[]
}

function sessionCheckpointRoot(sessionID: string): string {
  const safe = sessionID.trim().replace(/[^a-zA-Z0-9._-]/g, "_")
  if (!safe || safe === "." || safe === "..") {
    throw new Error(`Invalid checkpoint sessionID: ${JSON.stringify(sessionID)}`)
  }
  const checkpointsRoot = path.resolve(Global.Path.data, "checkpoints")
  const resolved = path.resolve(checkpointsRoot, safe)
  if (
    !Filesystem.contains(checkpointsRoot, resolved) ||
    Filesystem.normalizeForCompare(resolved) === Filesystem.normalizeForCompare(checkpointsRoot)
  ) {
    throw new Error(`Checkpoint sessionID escapes checkpoint root: ${JSON.stringify(sessionID)}`)
  }
  return resolved
}

function blobPath(sessionID: string, hash: string): string {
  if (!CHECKPOINT_BLOB_HASH_RE.test(hash)) {
    throw new Error(`Invalid checkpoint blob hash: ${JSON.stringify(hash)}`)
  }
  return path.join(sessionCheckpointRoot(sessionID), "blobs", hash)
}

function manifestPath(sessionID: string): string {
  return path.join(sessionCheckpointRoot(sessionID), "manifest.json")
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex")
}

async function storeBlob(sessionID: string, bytes: Uint8Array): Promise<string | undefined> {
  if (bytes.byteLength > MAX_SINGLE_FILE_BYTES) return undefined
  const hash = sha256(bytes)
  const target = blobPath(sessionID, hash)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, bytes, { flag: "wx" }).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== "EEXIST") throw err
  })
  return hash
}

async function readManifest(sessionID: string): Promise<FileCheckpointRecord[]> {
  const target = manifestPath(sessionID)
  try {
    const raw = await readFile(target, "utf8")
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as FileCheckpointRecord[]) : []
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error ? (error as NodeJS.ErrnoException).code : undefined
    if (code === "ENOENT" || error instanceof SyntaxError) {
      return []
    }
    throw error
  }
}

async function writeManifest(sessionID: string, records: FileCheckpointRecord[]): Promise<void> {
  const root = sessionCheckpointRoot(sessionID)
  await mkdir(root, { recursive: true })
  const temp = path.join(root, `manifest.${randomUUID()}.tmp`)
  try {
    await writeFile(temp, JSON.stringify(records), "utf8")
    await Filesystem.renameAfterTransientContention(temp, manifestPath(sessionID))
  } catch (error) {
    await unlink(temp).catch(() => undefined)
    throw error
  }
}

async function pruneUnreferencedBlobs(sessionID: string, records: readonly FileCheckpointRecord[]): Promise<void> {
  const keep = new Set<string>()
  for (const record of records) {
    for (const file of record.files) {
      if (file.beforeHash) keep.add(file.beforeHash)
      if (file.afterHash) keep.add(file.afterHash)
    }
  }
  const blobsDir = path.join(sessionCheckpointRoot(sessionID), "blobs")
  const entries = await readdir(blobsDir).catch(() => [] as string[])
  for (const name of entries) {
    if (!keep.has(name)) {
      await unlink(path.join(blobsDir, name)).catch(() => undefined)
    }
  }
}

async function recordFileCheckpoint(input: {
  sessionID: string
  messageID: string
  tool: string
  files: ReadonlyArray<{
    filePath: string
    existedBefore: boolean
    beforeBytes?: Uint8Array
    afterBytes?: Uint8Array
  }>
}): Promise<FileCheckpointRecord | undefined> {
  if (!input.sessionID || !input.messageID || input.files.length === 0) return undefined
  return withSessionWriteLock(input.sessionID, async () => {
    const entries: FileCheckpointEntry[] = []
    for (const file of input.files) {
      const absPath = path.resolve(file.filePath)
      const beforeHash =
        file.existedBefore && file.beforeBytes ? await storeBlob(input.sessionID, file.beforeBytes) : undefined
      const afterHash = file.afterBytes ? await storeBlob(input.sessionID, file.afterBytes) : undefined
      entries.push({
        filePath: absPath,
        existedBefore: file.existedBefore,
        ...(beforeHash ? { beforeHash } : {}),
        ...(afterHash ? { afterHash } : {}),
      })
    }
    const record: FileCheckpointRecord = {
      id: `chk_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`,
      sessionID: input.sessionID,
      messageID: input.messageID,
      tool: input.tool,
      createdAt: Date.now(),
      files: entries,
    }
    const existing = await readManifest(input.sessionID)
    existing.push(record)
    const pruned = existing.length > MAX_CHECKPOINTS_PER_SESSION
    const bounded = pruned ? existing.slice(existing.length - MAX_CHECKPOINTS_PER_SESSION) : existing
    await writeManifest(input.sessionID, bounded)
    if (pruned) {
      await pruneUnreferencedBlobs(input.sessionID, bounded)
    }
    return record
  })
}

async function listSessionCheckpoints(sessionID: string): Promise<FileCheckpointRecord[]> {
  return readManifest(sessionID)
}

async function checkpointsForMessages(
  sessionID: string,
  messageIDs: ReadonlySet<string>,
): Promise<FileCheckpointRecord[]> {
  sessionCheckpointRoot(sessionID)
  if (messageIDs.size === 0) return []
  const records = await readManifest(sessionID)
  return records.filter((record) => messageIDs.has(record.messageID))
}

async function writeFileAtomic(filePath: string, bytes: Uint8Array): Promise<void> {
  const dir = path.dirname(filePath)
  await mkdir(dir, { recursive: true })
  const temp = path.join(dir, `.oc-revert-${randomUUID()}.tmp`)
  try {
    await writeFile(temp, bytes)
    await Filesystem.renameAfterTransientContention(temp, filePath)
  } catch (error) {
    await unlink(temp).catch(() => undefined)
    throw error
  }
}

async function revertCheckpoints(
  sessionID: string,
  records: readonly FileCheckpointRecord[],
): Promise<{ revertedFiles: string[]; skippedFiles: string[] }> {
  sessionCheckpointRoot(sessionID)
  const changes = new Map<string, { first: FileCheckpointEntry; after?: string; continuous: boolean }>()
  // Stable ordering preserves manifest order within a millisecond, including moves in a single patch.
  for (const record of records.toSorted((left, right) => left.createdAt - right.createdAt)) {
    for (const file of record.files) {
      const key = Filesystem.normalizeForCompare(path.resolve(file.filePath))
      const prior = changes.get(key)
      if (!prior) {
        if (file.beforeHash) blobPath(sessionID, file.beforeHash)
        changes.set(key, { first: file, after: file.afterHash, continuous: true })
        continue
      }
      if (prior.after !== file.beforeHash || file.existedBefore !== Boolean(prior.after)) prior.continuous = false
      prior.after = file.afterHash
    }
  }

  const hasInstance = Boolean(ProjectInstanceContext.tryUse())
  const revert = () => withSessionWriteLock(sessionID, async () => {
    const revertedFiles: string[] = []
    const skippedFiles: string[] = []
    for (const { first, after, continuous } of changes.values()) {
      const filePath = path.resolve(first.filePath)
      if (!continuous || (first.existedBefore && !first.beforeHash)) {
        skippedFiles.push(filePath)
        continue
      }
      const stat = await lstat(filePath).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error
      })
      if (stat && (!stat.isFile() || stat.size > MAX_SINGLE_FILE_BYTES)) {
        skippedFiles.push(filePath)
        continue
      }
      const current = stat && sha256(await readFile(filePath))
      if (current === first.beforeHash) continue
      if (current !== after) {
        skippedFiles.push(filePath)
        continue
      }
      if (first.beforeHash) {
        const bytes = await readFile(blobPath(sessionID, first.beforeHash))
        if (sha256(bytes) !== first.beforeHash) throw new Error(`Checkpoint blob does not match its content address: ${first.beforeHash}`)
        await writeFileAtomic(filePath, bytes)
        if (hasInstance) FileTime.read(sessionID, filePath, bytes)
      } else {
        await unlink(filePath)
        if (hasInstance) FileTime.forget(sessionID, filePath)
      }
      revertedFiles.push(filePath)
    }
    return { revertedFiles: revertedFiles.sort(), skippedFiles: skippedFiles.sort() }
  })
  // All writers take file locks before registering the session checkpoint.
  return hasInstance ? FileTime.withLocks([...changes.keys()], revert) : revert()
}

async function clearSessionCheckpoints(sessionID: string): Promise<void> {
  const root = sessionCheckpointRoot(sessionID)
  await withSessionWriteLock(sessionID, async () => {
    await rm(root, { recursive: true, force: true }).catch(() => undefined)
  })
}

export const FileCheckpoints = {
  MAX_CHECKPOINTS_PER_SESSION,
  record: recordFileCheckpoint,
  list: listSessionCheckpoints,
  forMessages: checkpointsForMessages,
  revert: revertCheckpoints,
  clearSession: clearSessionCheckpoints,
}
