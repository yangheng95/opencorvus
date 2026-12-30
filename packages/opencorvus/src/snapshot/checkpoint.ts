import { AsyncLocalStorage } from "node:async_hooks"
import { randomUUID } from "node:crypto"
import { realpathSync } from "node:fs"
import { lstat, mkdir, open, readdir, readFile, rm, unlink } from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { contentRevision } from "@/file/content-revision"
import { Global } from "@/global"
import { FileTime } from "@/file/time"
import { ProjectInstanceContext } from "@/project/instance-context"
import { Filesystem } from "@/util/filesystem"
import { withProcessLock, CROSS_PROCESS_LOCK_RETRY } from "@/util/process-lock"
import { Lock } from "@/util/lock"
import { Log } from "@/util/log"
import { existingRewindDirectory, exactBaseNameOnDisk, MAX_SINGLE_FILE_BYTES, sha256 } from "./rewind-target"

const MAX_CHECKPOINTS_PER_SESSION = 100
const blobHash = z.string().regex(/^[a-f0-9]{64}$/, "Invalid checkpoint blob hash")

const heldSessionWriteLocks = new AsyncLocalStorage<ReadonlyMap<string, { active: boolean }>>()

async function withSessionWriteLock<T>(sessionID: string, fn: () => Promise<T>): Promise<T> {
  const root = sessionCheckpointRoot(sessionID)
  const key = Filesystem.normalizeForCompare(root)
  const held = heldSessionWriteLocks.getStore()
  if (held?.get(key)?.active) return fn()
  using _ = await Lock.write(`file-checkpoint:${key}`)
  await mkdir(path.dirname(root), { recursive: true })
  // The lock lives beside the session directory so clearing it never unlinks a live lock.
  const token = { active: true }
  const next = new Map(held).set(key, token)
  return withProcessLock(root, { realpath: false, retries: CROSS_PROCESS_LOCK_RETRY }, async () => {
    try {
      return await heldSessionWriteLocks.run(next, fn)
    } finally {
      token.active = false
    }
  })
}

const checkpointEntry = z.object({
  filePath: z.string().refine(file => path.isAbsolute(file) && !file.includes("\0")),
  existedBefore: z.boolean(),
  beforeMode: z.number().int().min(0).max(0o777).optional(),
  afterMode: z.number().int().min(0).max(0o777).optional(),
  beforeHash: blobHash.optional(),
  afterHash: blobHash.optional(),
  executableAfter: z.boolean().optional(),
}).strict().refine(file => file.existedBefore || file.beforeHash === undefined)

const checkpointEvictionSchema = z.object({
  evictedCount: z.number().int().nonnegative(),
  earliestRetainedCreatedAt: z.number().int().nonnegative().optional(),
  lastEvictedAt: z.number().int().nonnegative(),
  lastEvictedMessageID: z.string().min(1).optional(),
  lastEvictedCheckpointID: z.string().min(1).optional(),
}).strict()
const checkpointManifest = z.array(z.object({
  id: z.string().min(1),
  sessionID: z.string().min(1),
  messageID: z.string().min(1),
  tool: z.string().min(1),
  createdAt: z.number().int().nonnegative(),
  files: z.array(checkpointEntry).min(1),
  incomplete: z.literal(true).optional(),
}).strict())

type FileCheckpointEntry = z.infer<typeof checkpointEntry>
export type FileCheckpointRecord = z.infer<typeof checkpointManifest>[number]

export type MutationBoundary =
  | { type: "step-start" | "step-finish"; time: number; snapshot?: string }
  | { type: "patch"; time: number; id: string; hash: string; files: string[] }

type MutationBatch = {
  checkpoints: FileCheckpointRecord[]
  patch?: Extract<MutationBoundary, { type: "patch" }>
  from?: string
  to?: string
}

// Parts and checkpoint records are separate ordered streams. A finish can
// precede its patch. Its timestamp still closes the batch, inclusively.
function mutationBatches(parts: readonly MutationBoundary[], records: readonly FileCheckpointRecord[]) {
  const batches: MutationBatch[] = []
  let index = 0
  let start: string | undefined
  let finish: { time: number; snapshot?: string } | undefined
  let patch: MutationBatch["patch"]
  function collect(until: number) {
    const first = index
    while (index < records.length && records[index]!.createdAt < until) index++
    const checkpoints = records.slice(first, index)
    if (checkpoints.length || patch || (start && finish?.snapshot)) {
      batches.push({ checkpoints, patch, from: patch?.hash ?? start, to: finish?.snapshot })
    }
    start = undefined
    finish = undefined
    patch = undefined
  }
  function closeStep() {
    if (finish || patch) collect(Math.max(finish?.time ?? 0, patch?.time ?? 0) + 1)
  }
  for (const part of parts) {
    if (part.type === "step-start") {
      closeStep()
      collect(part.time)
      start = part.snapshot
    } else if (part.type === "patch") {
      if (patch) closeStep()
      patch = part
    } else {
      if (finish) closeStep()
      finish = part
    }
    if (finish && patch) closeStep()
  }
  closeStep()
  collect(Infinity)
  return batches
}

function displayPath(file: string, baseDir: string) {
  const relative = path.relative(baseDir, path.resolve(baseDir, file))
  return relative && relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative)
    ? relative.replaceAll("\\", "/") : file
}

function pathKeys(file: string, baseDir: string) {
  const resolved = path.resolve(baseDir, file)
  const lexical = Filesystem.normalizeForCompare(resolved)
  try {
    const canonical = Filesystem.normalizeForCompare(realpathSync.native(resolved))
    return canonical === lexical ? [lexical] : [lexical, canonical]
  } catch {
    return [lexical]
  }
}

function excludeCheckpointCoveredPaths(
  records: readonly FileCheckpointRecord[],
  paths: readonly string[],
  worktree: string,
): string[] {
  if (!records.length || !paths.length) return [...paths]
  const covered = new Set(records.flatMap((record) => record.files.flatMap((file) => pathKeys(file.filePath, worktree))))
  return paths.filter((file) => !pathKeys(file, worktree).some((key) => covered.has(key)))
}

class FileCheckpointIntegrityError extends Error {
  override readonly name = "FileCheckpointIntegrityError"
}

function validatedRecords(sessionID: string, input: unknown) {
  const parsed = checkpointManifest.safeParse(input)
  if (!parsed.success) {
    throw new FileCheckpointIntegrityError(`Invalid checkpoint manifest for ${sessionID}: ${parsed.error.issues[0]?.message}`)
  }
  if (parsed.data.some(record => record.sessionID !== sessionID)) {
    throw new FileCheckpointIntegrityError(`Checkpoint manifest does not belong to session ${sessionID}`)
  }
  return parsed.data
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
  return path.join(sessionCheckpointRoot(sessionID), "blobs", hash)
}

function manifestPath(sessionID: string): string {
  return path.join(sessionCheckpointRoot(sessionID), "manifest.json")
}

const manifestV2 = z.object({
  version: z.literal(2),
  records: checkpointManifest,
  eviction: checkpointEvictionSchema.optional(),
}).strict()

async function migrateManifest(sessionID: string, records: FileCheckpointRecord[]) {
  const legacy = path.join(sessionCheckpointRoot(sessionID), "eviction.json")
  const eviction = await Filesystem.readJson<unknown>(legacy).then(value => checkpointEvictionSchema.parse(value))
    .catch(error => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
      return undefined
    })
  const migrated = { version: 2 as const, records, eviction }
  await Filesystem.writeAtomic(manifestPath(sessionID), JSON.stringify(migrated))
  if (eviction) await rm(legacy, { force: true })
  return migrated
}

/** Undefined is absence. Null marks an entry that is not an eligible regular file. */
async function smallRegularFile(file: string) {
  const stat = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
  })
  if (!stat) return undefined
  if (!stat.isFile() || stat.size > MAX_SINGLE_FILE_BYTES) return null
  return readFile(file)
}

async function storeBlob(sessionID: string, bytes: Uint8Array): Promise<string | undefined> {
  if (bytes.byteLength > MAX_SINGLE_FILE_BYTES) return undefined
  const hash = sha256(bytes)
  const target = blobPath(sessionID, hash)
  const existing = await smallRegularFile(target)
  if (!existing?.equals(bytes)) await Filesystem.writeAtomic(target, bytes)
  return hash
}

async function readImages(sessionID: string, file: FileCheckpointEntry) {
  const read = async (hash: string | undefined) => {
    if (!hash) return
    const bytes = await smallRegularFile(blobPath(sessionID, blobHash.parse(hash)))
    return bytes && sha256(bytes) === hash ? bytes : undefined
  }
  return {
    before: file.existedBefore ? await read(file.beforeHash) : Buffer.alloc(0),
    after: file.afterHash ? await read(file.afterHash) : file.existedBefore ? Buffer.alloc(0) : undefined,
  }
}

async function readManifest(sessionID: string): Promise<z.infer<typeof manifestV2>> {
  let raw: unknown
  try {
    raw = await Filesystem.readJson<unknown>(manifestPath(sessionID))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 2, records: [] }
    if (error instanceof SyntaxError) throw new FileCheckpointIntegrityError(`Invalid checkpoint manifest for ${sessionID}`)
    throw error
  }
  if (Array.isArray(raw)) return migrateManifest(sessionID, validatedRecords(sessionID, raw))
  const parsed = manifestV2.safeParse(raw)
  if (!parsed.success) throw new FileCheckpointIntegrityError(`Invalid checkpoint manifest for ${sessionID}`)
  validatedRecords(sessionID, parsed.data.records)
  return parsed.data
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

// A large write has a known endpoint even when its bytes cannot be backed up.
function afterImage(afterBytes: Uint8Array) {
  return afterBytes.byteLength > MAX_SINGLE_FILE_BYTES ? { oversizedAfterHash: sha256(afterBytes) } : { afterBytes }
}

export type FileCheckpointChange = {
  filePath: string
  existedBefore: boolean
  beforeBytes?: Uint8Array
  beforeMode?: number
  afterMode?: number
  executableAfter?: boolean
} & ({ afterBytes?: Uint8Array; oversizedAfterHash?: never } | { afterBytes?: never; oversizedAfterHash: string })

interface CheckpointInput {
  sessionID: string
  messageID: string
  tool: string
  files: readonly FileCheckpointChange[]
}

async function saveCheckpoint(input: CheckpointInput) {
  if (!input.sessionID || !input.messageID || input.files.length === 0) return undefined
  return withSessionWriteLock(input.sessionID, async () => {
    const { records: existing, eviction: priorEviction } = await readManifest(input.sessionID)
    const entries: FileCheckpointEntry[] = []
    let incomplete = false
    for (const file of input.files) {
      const absPath = path.resolve(file.filePath)
      const beforeHash =
        file.existedBefore && file.beforeBytes ? await storeBlob(input.sessionID, file.beforeBytes) : undefined
      const after = file.afterBytes ? afterImage(file.afterBytes) : file
      const afterHash = after.afterBytes ? await storeBlob(input.sessionID, after.afterBytes) : after.oversizedAfterHash
      if ((file.existedBefore && !beforeHash) || after.oversizedAfterHash ||
        (process.platform !== "win32" && afterHash && file.afterMode === undefined && file.executableAfter === undefined)) incomplete = true
      entries.push({
        filePath: absPath,
        existedBefore: file.existedBefore,
        ...(beforeHash && file.beforeMode !== undefined && process.platform !== "win32" ? { beforeMode: file.beforeMode & 0o777 } : {}),
        ...(afterHash && file.afterMode !== undefined && process.platform !== "win32" ? { afterMode: file.afterMode & 0o777 } : {}),
        ...(beforeHash ? { beforeHash } : {}),
        ...(afterHash ? { afterHash, executableAfter: file.executableAfter } : {}),
      })
    }
    const record: FileCheckpointRecord = {
      id: `chk_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`,
      sessionID: input.sessionID,
      messageID: input.messageID,
      tool: input.tool,
      createdAt: Date.now(),
      files: entries,
      ...(incomplete && { incomplete: true as const }),
    }
    existing.push(...validatedRecords(input.sessionID, [record]))
    const prunedCount = Math.max(0, existing.length - MAX_CHECKPOINTS_PER_SESSION)
    const pruned = prunedCount > 0
    const bounded = pruned ? existing.slice(existing.length - MAX_CHECKPOINTS_PER_SESSION) : existing
    const totalEvictedCount = (priorEviction?.evictedCount ?? 0) + prunedCount
    const last = existing[prunedCount - 1]
    const eviction = last ? {
      evictedCount: totalEvictedCount,
      earliestRetainedCreatedAt: bounded[0]?.createdAt,
      lastEvictedAt: Date.now(),
      lastEvictedMessageID: last.messageID,
      lastEvictedCheckpointID: last.id,
    } : priorEviction
    await Filesystem.writeAtomic(manifestPath(input.sessionID), JSON.stringify({ version: 2, records: bounded, eviction }))
    if (pruned) await pruneUnreferencedBlobs(input.sessionID, bounded)
    return { record, incomplete, prunedCount, totalEvictedCount }
  })
}

async function recordFileCheckpoint(input: CheckpointInput) {
  return (await saveCheckpoint(input))?.record
}

/** A checkpoint failure after a file commit must not turn the completed mutation into a retry. */
async function recordCommitted(input: CheckpointInput, changedFiles = input.files.length): Promise<string | undefined> {
  if (changedFiles === 0) return
  try {
    const saved = await saveCheckpoint(input)
    if (!saved || saved.record.files.length !== changedFiles || saved.incomplete) {
      return "Rewind checkpoint incomplete. Some changed files could not be backed up."
    }
    if (saved.prunedCount > 0) {
      return `Rewind checkpoint history reached the ${MAX_CHECKPOINTS_PER_SESSION}-entry cap; ${saved.totalEvictedCount} earliest checkpoint(s) were evicted and cannot be restored by rewind.`
    }
  } catch (error) {
    Log.Default.warn("checkpoint unavailable after file commit", {
      sessionID: input.sessionID, messageID: input.messageID, tool: input.tool,
      reason: error instanceof Error ? error.name : "UnknownError",
    })
    return error instanceof FileCheckpointIntegrityError
      ? "Rewind checkpoint unavailable. The session checkpoint history failed validation."
      : "Rewind checkpoint unavailable. The changes were saved but their backup could not be recorded."
  }
}

async function listSessionCheckpoints(sessionID: string): Promise<FileCheckpointRecord[]> {
  return withSessionWriteLock(sessionID, async () => (await readManifest(sessionID)).records)
}

async function checkpointsForMessages(
  sessionID: string,
  messageIDs: ReadonlySet<string>,
): Promise<FileCheckpointRecord[]> {
  sessionCheckpointRoot(sessionID)
  if (messageIDs.size === 0) return []
  const records = await listSessionCheckpoints(sessionID)
  return records.filter((record) => messageIDs.has(record.messageID))
}

export type RewindPathState =
  | { kind: "absent" }
  | { kind: "file"; hash: string; baseName?: string; mode?: number }
  | { kind: "other"; entryType: "directory" | "symlink" | "oversized" | "other"; size?: number; mtimeNs?: string; mode?: number }

async function observePathState(filePath: string): Promise<RewindPathState> {
  const stat = await lstat(filePath, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined
    throw error
  })
  if (!stat) return { kind: "absent" }
  const mode = process.platform !== "win32" ? Number(stat.mode) & 0o777 : undefined
  if (stat.isFile() && stat.size <= BigInt(MAX_SINGLE_FILE_BYTES)) {
    const bytes = await readFile(filePath).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined
      throw error
    })
    if (!bytes) return { kind: "absent" }
    const baseName = await exactBaseNameOnDisk(filePath)
    return {
      kind: "file",
      hash: sha256(bytes),
      ...(baseName !== undefined ? { baseName } : {}),
      ...(mode !== undefined ? { mode } : {}),
    }
  }
  const entryType = stat.isFile()
    ? "oversized"
    : stat.isDirectory()
      ? "directory"
      : stat.isSymbolicLink()
        ? "symlink"
        : "other"
  return {
    kind: "other",
    entryType,
    ...(stat.isFile() ? { size: Number(stat.size) } : {}),
    mtimeNs: stat.mtimeNs.toString(),
    ...(mode !== undefined ? { mode } : {}),
  }
}

async function observeTarget(filePath: string) {
  const directory = await existingRewindDirectory(filePath)
  if (!directory) return
  const bytes = await smallRegularFile(filePath)
  if (bytes === null) return
  const mode = bytes && process.platform !== "win32" ? (await lstat(filePath)).mode & 0o777 : undefined
  const baseName = bytes ? await exactBaseNameOnDisk(filePath) : undefined
  return { directory, hash: bytes && sha256(bytes), baseName, mode }
}

type Observation = Awaited<ReturnType<typeof observeTarget>>

function matchesBefore(file: FileCheckpointEntry, current: Observation) {
  if (!current || file.existedBefore !== Boolean(current.hash)) return false
  if (!file.existedBefore) return true
  return current.hash === file.beforeHash && current.baseName === path.basename(file.filePath) &&
    (file.beforeMode === undefined || process.platform === "win32" || current.mode === file.beforeMode)
}

async function atRewindTarget(file: FileCheckpointEntry) {
  return matchesBefore(file, await observeTarget(file.filePath))
}

function matchesAfter(current: Observation, change: PreparedChange): current is NonNullable<Observation> {
  if (!current || current.hash !== change.after) return false
  if (!current.hash) return true
  if (current.baseName !== (change.afterBaseName ?? path.basename(change.filePath))) return false
  if (current.mode === undefined) return true
  if (change.afterMode !== undefined) return current.mode === change.afterMode
  return change.executableAfter === undefined || Boolean(current.mode & 0o100) === change.executableAfter
}

const rewindRestoredEntry = z.strictObject({
  filePath: z.string().min(1),
  existedBefore: z.boolean(),
  beforeHash: blobHash.optional(),
  beforeMode: z.number().int().min(0).max(0o777).optional(),
  afterCheckpointID: z.string().min(1).optional(),
  afterPatchHash: z.string().min(1).optional(),
  afterPatchPartID: z.string().min(1).optional(),
})
export type RewindRestoredEntry = z.infer<typeof rewindRestoredEntry>

// The same session lock protects staging, publication and restart reconciliation.
// Only the in-flight file can have changed since the last durable acknowledgement.
const rewindJournal = z.strictObject({
  version: z.literal(1),
  operationID: z.string().uuid(),
  sessionID: z.string().min(1),
  projectID: z.string().min(1),
  directory: z.string().min(1),
  targetMessageID: z.string().min(1),
  forkedSessionID: z.string().optional(),
  files: z.array(z.string()),
  restored: z.array(rewindRestoredEntry).optional(),
  pending: checkpointEntry
    .extend({
      afterCheckpointID: z.string().min(1).optional(),
      afterPatchHash: z.string().min(1).optional(),
      afterPatchPartID: z.string().min(1).optional(),
    })
    .optional(),
})
export type RewindReceipt = z.infer<typeof rewindJournal>
type PublishRewind = (receipt: RewindReceipt) => void

function journalPath(sessionID: string) {
  return path.join(sessionCheckpointRoot(sessionID), "rewind.json")
}

async function recoverRewind(sessionID: string, publish: PublishRewind) {
  await withSessionWriteLock(sessionID, async () => {
    const file = journalPath(sessionID)
    const raw = await Filesystem.readJson<unknown>(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error
    })
    if (raw === undefined) return
    const receipt = rewindJournal.parse(raw)
    const { directory, project } = ProjectInstanceContext.use()
    if (receipt.sessionID !== sessionID || receipt.projectID !== project.id ||
        Filesystem.normalizeForCompare(receipt.directory) !== Filesystem.normalizeForCompare(directory)) {
      throw new FileCheckpointIntegrityError("Rewind intent belongs to another session or directory")
    }
    const pending = receipt.pending
    if (pending) {
      if (await atRewindTarget(pending)) {
        receipt.files.push(pending.filePath)
        receipt.restored ??= []
        receipt.restored.push({
          filePath: pending.filePath,
          existedBefore: pending.existedBefore,
          ...(pending.beforeHash ? { beforeHash: pending.beforeHash } : {}),
          ...(pending.beforeMode !== undefined ? { beforeMode: pending.beforeMode } : {}),
          ...(pending.afterCheckpointID ? { afterCheckpointID: pending.afterCheckpointID } : {}),
          ...(pending.afterPatchHash ? { afterPatchHash: pending.afterPatchHash } : {}),
          ...(pending.afterPatchPartID ? { afterPatchPartID: pending.afterPatchPartID } : {}),
        })
      }
      delete receipt.pending
    }
    if (receipt.files.length) publish(receipt)
    await unlink(file)
  })
}

type PreparedChange = {
  filePath: string
  afterBaseName?: string
  caseRename: boolean
  executableAfter?: boolean
  afterMode?: number
  after?: string
  replace?: { temp: string; key: string; revision: string }
}

export type RevertSkipReason = "external_change" | "backup_incomplete"

export type RevertSkippedFile = {
  filePath: string
  reason: RevertSkipReason
}

type RevertResult = {
  revertedFiles: string[]
  skippedFiles: string[]
  skippedFileDetails: RevertSkippedFile[]
}

export type RewindFile = FileCheckpointEntry & {
  resumeBefore?: boolean
  checkpointID?: string
  patchHash?: string
  patchPartID?: string
  restoredFrom?: {
    existedBefore: boolean
    beforeHash?: string
    beforeMode?: number
  }
  restoredAfter?: {
    existedBefore: boolean
    beforeHash?: string
    beforeMode?: number
  }
  snapshot?: {
    known: boolean
    executableAfter?: boolean
    afterFilePath?: string
    readBefore: () => Promise<Buffer | undefined>
  }
}

async function revertCheckpoints(sessionID: string, records: readonly FileCheckpointRecord[]) {
  // Stable ordering preserves manifest order within a millisecond, including moves in a single patch.
  const ordered = validatedRecords(sessionID, records).sort((left, right) => left.createdAt - right.createdAt)
  return revertFiles(sessionID, ordered.flatMap(record => record.files))
}

type RevertChain = {
  first: RewindFile
  resumed?: RewindFile
  resumedAfter?: NonNullable<RewindFile["restoredAfter"]>
  after?: string
  afterFilePath?: string
  continuous: boolean
  executableAfter?: boolean
  afterMode?: number
  lastCheckpointID?: string
  lastPatchHash?: string
  lastPatchPartID?: string
}

function buildRevertChains(files: readonly RewindFile[]): Map<string, RevertChain> {
  const changes = new Map<string, RevertChain>()
  for (const file of files) {
    const key = Filesystem.normalizeForCompare(file.filePath)
    const prior = changes.get(key)
    const continuous = file.snapshot?.known ?? true
    if (!prior) {
      changes.set(key, {
        first: file,
        resumedAfter: file.restoredAfter,
        after: file.afterHash,
        afterFilePath: file.snapshot?.afterFilePath,
        continuous,
        executableAfter: file.snapshot?.executableAfter ?? file.executableAfter,
        afterMode: file.afterMode,
        lastCheckpointID: file.checkpointID,
        lastPatchHash: file.patchHash,
        lastPatchPartID: file.patchPartID,
      })
      continue
    }
    if (file.resumeBefore) {
      prior.resumed = file
    } else {
      // A subsequent edit advances the chain past any earlier rewind boundary.
      prior.resumed = undefined
    }
    prior.resumedAfter = file.restoredAfter
    if (file.restoredFrom) {
      const restoredHash = file.restoredFrom.existedBefore ? file.restoredFrom.beforeHash : undefined
      prior.continuous &&=
        continuous &&
        restoredHash === file.beforeHash &&
        file.existedBefore === file.restoredFrom.existedBefore
      if (file.restoredFrom.beforeMode !== undefined && file.beforeMode !== undefined) {
        prior.continuous &&= (file.beforeMode & 0o777) === (file.restoredFrom.beforeMode & 0o777)
      }
    } else {
      prior.continuous &&= continuous && prior.after === file.beforeHash && file.existedBefore === Boolean(prior.after)
      if (prior.afterMode !== undefined && file.beforeMode !== undefined) {
        prior.continuous &&= (file.beforeMode & 0o777) === (prior.afterMode & 0o777)
      } else if (prior.executableAfter !== undefined && file.beforeMode !== undefined) {
        prior.continuous &&= Boolean(file.beforeMode & 0o100) === prior.executableAfter
      }
    }
    prior.executableAfter = file.snapshot?.executableAfter ?? file.executableAfter
    prior.afterMode = file.afterMode
    prior.after = file.afterHash
    prior.lastCheckpointID = file.checkpointID ?? prior.lastCheckpointID
    prior.lastPatchHash = file.patchHash ?? prior.lastPatchHash
    prior.lastPatchPartID = file.patchPartID ?? prior.lastPatchPartID
    const nextAfterPath = file.snapshot?.afterFilePath ?? file.filePath
    prior.afterFilePath = path.basename(nextAfterPath) !== path.basename(prior.first.filePath) ? nextAfterPath : undefined
  }
  return changes
}

async function evaluateRevertChain(chain: RevertChain, sessionID?: string): Promise<
  | { status: "skipped"; filePath: string; reason: RevertSkipReason }
  | { status: "at_target"; filePath: string }
  | { status: "eligible"; filePath: string; current: NonNullable<Observation>; change: PreparedChange }
> {
  const { first, resumed, resumedAfter, continuous } = chain
  const after = resumedAfter
    ? (resumedAfter.existedBefore ? resumedAfter.beforeHash : undefined)
    : resumed
      ? resumed.beforeHash
      : chain.after
  const afterMode = resumedAfter ? resumedAfter.beforeMode : resumed ? resumed.beforeMode : chain.afterMode
  const executableAfter = resumedAfter || resumed ? undefined : chain.executableAfter
  const filePath = path.resolve(first.filePath)
  const expectedBeforeBaseName = path.basename(filePath)
  const afterFilePath = resumedAfter ? undefined : resumed ? resumed.filePath : chain.afterFilePath
  const afterBaseName = afterFilePath ? path.basename(afterFilePath) : undefined
  const caseRename = process.platform === "win32" && Boolean(afterBaseName && afterBaseName !== expectedBeforeBaseName)
  if (!continuous || (first.existedBefore && !first.beforeHash)) {
    return { status: "skipped", filePath, reason: "backup_incomplete" }
  }
  if (first.existedBefore && first.beforeHash && sessionID) {
    const bytes = first.snapshot
      ? await first.snapshot.readBefore()
      : await smallRegularFile(blobPath(sessionID, first.beforeHash))
    if (!bytes || sha256(bytes) !== first.beforeHash) {
      return { status: "skipped", filePath, reason: "backup_incomplete" }
    }
  }
  const current = await observeTarget(filePath)
  if (matchesBefore(first, current)) return { status: "at_target", filePath }
  const change: PreparedChange = { filePath, afterBaseName, caseRename, after, executableAfter, afterMode }
  if (!matchesAfter(current, change)) {
    return { status: "skipped", filePath, reason: "external_change" }
  }
  return { status: "eligible", filePath, current, change }
}

async function inspectRevertEligibility(files: readonly RewindFile[], sessionID?: string): Promise<{
  eligibleFiles: string[]
  skippedFiles: string[]
  skippedFileDetails: RevertSkippedFile[]
  atTargetFiles: string[]
}> {
  const chains = buildRevertChains(files)
  const eligibleFiles: string[] = []
  const skippedFiles: string[] = []
  const skippedFileDetails: RevertSkippedFile[] = []
  const atTargetFiles: string[] = []
  for (const chain of chains.values()) {
    const verdict = await evaluateRevertChain(chain, sessionID)
    if (verdict.status === "eligible") eligibleFiles.push(verdict.filePath)
    else if (verdict.status === "skipped") {
      skippedFiles.push(verdict.filePath)
      skippedFileDetails.push({ filePath: verdict.filePath, reason: verdict.reason })
    } else atTargetFiles.push(verdict.filePath)
  }
  return {
    eligibleFiles: eligibleFiles.sort(),
    skippedFiles: skippedFiles.sort(),
    skippedFileDetails: skippedFileDetails.sort((a, b) => a.filePath.localeCompare(b.filePath)),
    atTargetFiles: atTargetFiles.sort(),
  }
}

async function revertFiles(
  sessionID: string,
  files: readonly RewindFile[],
  operation?: {
    paths: string[]
    apply: () => Promise<RevertResult | undefined>
    rewind?: {
      targetMessageID: string
      verify: () => Promise<void>
      readonly forkedSessionID?: string
      publish: PublishRewind
    }
  },
): Promise<RevertResult> {
  sessionCheckpointRoot(sessionID)
  const changes = buildRevertChains(files)

  const rewind = operation?.rewind
  const hasInstance = Boolean(ProjectInstanceContext.tryUse())
  const revert = async () => {
    const skippedFiles: string[] = []
    const skippedFileDetails: RevertSkippedFile[] = []
    const prepared: PreparedChange[] = []
    try {
      // Stage verified bytes one file at a time before changing any Git or checkpoint target.
      for (const chain of changes.values()) {
        const verdict = await evaluateRevertChain(chain, sessionID)
        if (verdict.status === "skipped") {
          skippedFiles.push(verdict.filePath)
          skippedFileDetails.push({ filePath: verdict.filePath, reason: verdict.reason })
          continue
        }
        if (verdict.status === "at_target") continue
        const { first } = chain
        const { filePath, current, change } = verdict
        prepared.push(change)
        if (first.beforeHash) {
          const bytes = first.snapshot
            ? await first.snapshot.readBefore()
            : await smallRegularFile(blobPath(sessionID, first.beforeHash))
          if (!bytes || sha256(bytes) !== first.beforeHash) {
            throw new FileCheckpointIntegrityError(`Missing or damaged checkpoint blob: ${first.beforeHash}`)
          }
          const temp = path.join(current.directory, `.oc-revert-${randomUUID()}.tmp`)
          const key = FileTime.revisionKey(filePath)
          const handle = await open(temp, "wx")
          try {
            change.replace = { temp, key, revision: contentRevision(key, bytes) }
            await handle.writeFile(bytes)
            if (first.beforeMode !== undefined && process.platform !== "win32") await handle.chmod(first.beforeMode)
            if (rewind) await handle.sync()
          } finally {
            await handle.close()
          }
        }
      }
      if (rewind) await recoverRewind(sessionID, rewind.publish)
      const revertedFiles: string[] = []
      const restoredEntries: RewindRestoredEntry[] = []
      const receipt: RewindReceipt | undefined = rewind && {
        version: 1,
        operationID: randomUUID(),
        sessionID,
        projectID: ProjectInstanceContext.use().project.id,
        directory: ProjectInstanceContext.use().directory,
        targetMessageID: rewind.targetMessageID,
        files: revertedFiles,
        restored: restoredEntries,
      }
      const save = async () => {
        if (receipt) await Filesystem.writeDurableAtomic(journalPath(sessionID), JSON.stringify(receipt), 0o600)
      }
      await rewind?.verify()
      if (prepared.length) await save()
      const result = await operation?.apply()
      if (result) {
        revertedFiles.push(...result.revertedFiles)
        skippedFiles.push(...result.skippedFiles)
        skippedFileDetails.push(
          ...(result.skippedFileDetails ?? result.skippedFiles.map((filePath) => ({ filePath, reason: "external_change" as const }))),
        )
      }
      if (receipt) receipt.forkedSessionID = rewind?.forkedSessionID
      for (const change of prepared) {
        const { filePath, afterBaseName, caseRename, after, replace, executableAfter, afterMode } = change
        const current = await observeTarget(filePath)
        if (!matchesAfter(current, change)) {
          skippedFiles.push(filePath)
          skippedFileDetails.push({ filePath, reason: "external_change" })
          continue
        }
        if (receipt) {
          const chain = changes.get(Filesystem.normalizeForCompare(filePath))!
          const { first } = chain
          receipt.pending = {
            filePath,
            existedBefore: first.existedBefore,
            ...(first.beforeHash ? { beforeHash: first.beforeHash } : {}),
            ...(first.beforeMode !== undefined ? { beforeMode: first.beforeMode } : {}),
            ...(chain.lastCheckpointID ? { afterCheckpointID: chain.lastCheckpointID } : {}),
            ...(chain.lastPatchHash ? { afterPatchHash: chain.lastPatchHash } : {}),
            ...(chain.lastPatchPartID ? { afterPatchPartID: chain.lastPatchPartID } : {}),
          }
          await save()
        }
        if (replace) {
          const dir = path.dirname(filePath)
          if (dir !== current.directory) await mkdir(dir, { recursive: true })
          const expectedBeforeBaseName = path.basename(filePath)
          if (caseRename && current.baseName && current.baseName !== expectedBeforeBaseName) {
            // NTFS MoveFileExW overwrites an existing entry in place, preserving
            // its old directory-entry spelling. Move the stale spelling aside
            // atomically before placing the restored filename so exact casing wins.
            const existingPath = path.join(dir, current.baseName)
            const caseBackup = path.join(dir, `.oc-revert-case-${randomUUID()}.tmp`)
            await Filesystem.renameAfterTransientContention(existingPath, caseBackup)
            try {
              await Filesystem.renameAfterTransientContention(replace.temp, filePath)
            } catch (error) {
              await Filesystem.renameAfterTransientContention(caseBackup, existingPath).catch(() => undefined)
              throw error
            }
            await unlink(caseBackup).catch(() => undefined)
          } else {
            await Filesystem.renameAfterTransientContention(replace.temp, filePath)
          }
          delete change.replace
          if (hasInstance) FileTime.recordRevision(sessionID, replace.key, replace.revision)
        } else {
          await unlink(filePath)
          if (hasInstance) FileTime.forget(sessionID, filePath)
        }
        if (receipt) await Filesystem.syncDirectoryMetadata(path.dirname(filePath))
        revertedFiles.push(filePath)
        if (receipt) {
          if (receipt.pending) {
            restoredEntries.push({
              filePath: receipt.pending.filePath,
              existedBefore: receipt.pending.existedBefore,
              ...(receipt.pending.beforeHash ? { beforeHash: receipt.pending.beforeHash } : {}),
              ...(receipt.pending.beforeMode !== undefined ? { beforeMode: receipt.pending.beforeMode } : {}),
              ...(receipt.pending.afterCheckpointID ? { afterCheckpointID: receipt.pending.afterCheckpointID } : {}),
              ...(receipt.pending.afterPatchHash ? { afterPatchHash: receipt.pending.afterPatchHash } : {}),
              ...(receipt.pending.afterPatchPartID ? { afterPatchPartID: receipt.pending.afterPatchPartID } : {}),
            })
          }
          delete receipt.pending
          await save()
        }
      }
      if (receipt && rewind && prepared.length) {
        if (receipt.files.length) rewind.publish(receipt)
        await unlink(journalPath(sessionID))
      }
      return {
        revertedFiles: revertedFiles.sort(),
        skippedFiles: skippedFiles.sort(),
        skippedFileDetails: skippedFileDetails.sort((a, b) => a.filePath.localeCompare(b.filePath)),
      }
    } finally {
      for (const { replace } of prepared) {
        if (replace) await unlink(replace.temp).catch(() => undefined)
      }
    }
  }

  // All writers take file locks before registering the session checkpoint.
  const apply = () => changes.size || operation ? withSessionWriteLock(sessionID, revert) : revert()
  const targets = [...changes.keys(), ...(operation?.paths ?? [])]
  return hasInstance ? FileTime.withLocks(targets, apply) : apply()
}

async function clearSessionCheckpoints(sessionID: string): Promise<void> {
  const root = sessionCheckpointRoot(sessionID)
  await withSessionWriteLock(sessionID, async () => {
    await rm(root, { recursive: true, force: true })
  })
}

export const FileCheckpoints = {
  mutationBatches,
  displayPath,
  excludeCheckpointCoveredPaths,
  readImages,
  MAX_CHECKPOINTS_PER_SESSION,
  MAX_SINGLE_FILE_BYTES,
  afterImage,
  atRewindTarget,
  observePathState,
  inspectRevertEligibility,
  record: recordFileCheckpoint,
  recordCommitted,
  list: listSessionCheckpoints,
  eviction: (sessionID: string) => withSessionWriteLock(sessionID, async () => (await readManifest(sessionID)).eviction),
  coverage: (sessionID: string) => withSessionWriteLock(sessionID, () => readManifest(sessionID)),
  forMessages: checkpointsForMessages,
  revert: revertCheckpoints,
  revertFiles,
  recoverRewind,
  clearSession: clearSessionCheckpoints,
  async clearDeletedSessions(sessionIDs: readonly string[]) {
    const residue: { path: string; message: string }[] = []
    for (const id of sessionIDs) {
      try {
        await FileCheckpoints.clearSession(id)
      } catch (error) {
        residue.push({ path: sessionCheckpointRoot(id), message: error instanceof Error ? error.message : String(error) })
      }
    }
    return residue
  },
}
