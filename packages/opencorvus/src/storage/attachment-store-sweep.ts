import { parseAttachmentName } from "./attachment-names"
import {
  CROSS_PROCESS_LOCK_RETRY,
  SHARED_JSON_FACT_QUEUE_TIMEOUT_MS,
  withProcessLock,
} from "@/util/process-lock"
import fs from "node:fs/promises"
import path from "node:path"
import { Project } from "@/project/project"
import { attachmentStorageDir, metadataPath } from "./attachment-metadata"
import { Database } from "@/storage/db"
import * as retention from "./attachment-retention"
import { Log } from "@/util/log"
import { withKeyedLock } from "@/util/lock"

export function storageDir(projectDir: string): string {
  return attachmentStorageDir(projectDir, Database.Path())
}

const log = Log.create({ service: "attachment-store" })
const publicationLocks = new Map<string, Promise<unknown>>()

export async function withAttachmentPairLock<T>(abs: string, operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  return withKeyedLock(
    publicationLocks,
    abs,
    () => withProcessLock(abs, { realpath: false, retries: CROSS_PROCESS_LOCK_RETRY, signal }, operation),
    SHARED_JSON_FACT_QUEUE_TIMEOUT_MS,
    signal,
  )
}

export type SweepDeletionOutcome =
  | { status: "deleted"; blob: string; metadata: string; bytesFreed: number; blobWasAbsent: boolean }
  | { status: "retry"; blob: string; metadata: string; code: "EBUSY" | "EPERM" }
  | { status: "failed"; blob: string; metadata: string; phase: "blob" | "metadata"; error: string }

async function deleteAttachmentPair(input: {
  blob: string
  metadata: string
  bytes: number
  staging: boolean
}): Promise<SweepDeletionOutcome> {
  let blobWasAbsent = false
  try {
    await fs.unlink(input.blob)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    if (code === "EBUSY" || code === "EPERM") {
      return { status: "retry", blob: input.blob, metadata: input.metadata, code }
    }
    if (code === "ENOENT") {
      blobWasAbsent = true
    } else {
      return {
        status: "failed",
        blob: input.blob,
        metadata: input.metadata,
        phase: "blob",
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }
  try {
    // Hidden staging files are enumerated and aged independently, including metadata-only remnants.
    if (!input.staging) await fs.unlink(input.metadata)
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
      return {
        status: "failed",
        blob: input.blob,
        metadata: input.metadata,
        phase: "metadata",
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }
  return {
    status: "deleted",
    blob: input.blob,
    metadata: input.metadata,
    bytesFreed: blobWasAbsent ? 0 : input.bytes,
    blobWasAbsent,
  }
}

// ── Garbage collection ────────────────────────────────────────────────
//
// AttachmentStore.write is content-addressed and write-only: identical
// payloads dedupe to the same `<sha>.<ext>` file. Before the GC pass
// added below, nothing ever deleted those files — every removed part /
// session / task left its referenced bytes behind on disk. The first
// OOM forensic pass (attachment-store single-source contract)
// found that screenshot tools were bloating `part.data` with
// inline base64 instead of using the store at all. As the migration
// moves them onto the store, the on-disk directory becomes the single
// source — and that source needs reaping.
//
// A published canonical pair is durable input even before a user sends it.
// Database references and publication metadata both retain original bytes.
// Only aged, unreferenced blobs without publication metadata are collectible.

/** Keep fresh, incomplete blobs while their publication may still be in flight. */
const GC_MIN_AGE_MS = 60_000

async function fileState(file: string) {
  return fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined
    throw error
  })
}

/**
 * Enumerate every `<sha>.<ext>` currently on disk under the project's
 * `.opencorvus/.r/project/attachments/` directory. Returns `[]` when the directory
 * does not exist (no attachments have ever been written for this project).
 */
export async function listOnDisk(projectID: string): Promise<
  {
    sha: string
    name: string
    abs: string
    size: number
    mtimeMs: number
    stagingFor?: string
  }[]
> {
  const project = Project.get(projectID)
  if (!project) throw new Error(`AttachmentStore.listOnDisk: unknown project ${projectID}`)
  const dir = storageDir(project.worktree)
  const entries = await fs.readdir(dir).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return [] as string[]
    throw err
  })
  const out: { sha: string; name: string; abs: string; size: number; mtimeMs: number; stagingFor?: string }[] = []
  for (const name of entries) {
    const parsed = parseAttachmentName(name)
    if (!parsed) continue
    const { sha, canonical, staging } = parsed
    const abs = path.join(dir, name)
    const stat = await fileState(abs)
    if (!stat?.isFile()) continue
    out.push({
      sha, name, abs, size: stat.size, mtimeMs: stat.mtimeMs,
      ...(staging && { stagingFor: path.join(dir, canonical) }),
    })
  }
  return out
}

/**
 * Sha-extraction primitive shared by every contributor to the live set:
 * stringify whatever JSON-shaped payload we got, run the canonical
 * `/attachment/<projectID>/<sha>.<ext>` regex over it, accumulate into the
 * per-project Map. Keeping the discovery rule in a single function is rule 8
 * (no double source): the regex + URL parser pair is the only place that
 * decides "is this a sha reference, and which project does it belong to".
 *
 * Callers pass any JSON-serializable value (drizzle gives us already-parsed
 * objects for json-mode columns). Null / undefined payloads short-circuit
 * so a nullable JSON column never costs an extra branch at every call site.
 */
export const collectReferencedNames = retention.collectReferencedNames
export const collectReferencedShas = retention.collectReferencedShas

/**
 * Collect aged, unreferenced blobs without publication metadata. Canonical
 * originals remain durable while a Composer or another caller owns their URL,
 * even before any database row references them. Age is not deletion authority
 * for a completed publication. Metadata errors remain the reader's contract.
 *
 * Returns the count and total byte size of deleted orphans for logging.
 * Idempotent: running twice in a row deletes 0 the second time.
 */
export async function sweep(projectID: string): Promise<{
  deleted: number
  bytesFreed: number
  skippedYoung: number
  kept: number
  retries: Array<{ blob: string; metadata: string; code: "EBUSY" | "EPERM" }>
  failures: Array<{ blob: string; metadata: string; phase: "blob" | "metadata"; error: string }>
}> {
  const files = await listOnDisk(projectID)
  if (files.length === 0) {
    return { deleted: 0, bytesFreed: 0, skippedYoung: 0, kept: 0, retries: [], failures: [] }
  }
  const referenced = collectReferencedNames(projectID).get(projectID) ?? new Set<string>()
  const now = Date.now()
  let deleted = 0
  let bytesFreed = 0
  let skippedYoung = 0
  let kept = 0
  const retries: Array<{ blob: string; metadata: string; code: "EBUSY" | "EPERM" }> = []
  const failures: Array<{ blob: string; metadata: string; phase: "blob" | "metadata"; error: string }> = []
  for (const f of files) {
    if (!f.stagingFor && referenced.has(f.name.toLowerCase())) {
      kept++
      continue
    }
    const metadata = metadataPath(f.abs)
    const outcome = await withAttachmentPairLock(f.stagingFor ?? f.abs, async () => {
      const current = await fileState(f.abs)
      if (!current?.isFile()) return { status: "absent" as const }
      const publication = !f.stagingFor && await fileState(metadata)
      if (publication) return { status: "published" as const }
      // Re-read age inside the writer's lock; a fresh incomplete publication
      // may have replaced the older directory snapshot.
      if (now - current.mtimeMs < GC_MIN_AGE_MS) return { status: "young" as const }
      return deleteAttachmentPair({ blob: f.abs, metadata, bytes: current.size, staging: !!f.stagingFor })
    })
    if (outcome.status === "absent") continue
    if (outcome.status === "published") {
      kept++
      continue
    }
    if (outcome.status === "young") {
      skippedYoung++
      continue
    }
    if (outcome.status === "retry") {
      retries.push({ blob: outcome.blob, metadata: outcome.metadata, code: outcome.code })
      continue
    }
    if (outcome.status === "failed") {
      failures.push({
        blob: outcome.blob,
        metadata: outcome.metadata,
        phase: outcome.phase,
        error: outcome.error,
      })
      continue
    }
    deleted++
    bytesFreed += outcome.bytesFreed
  }
  log.info("AttachmentStore.sweep", {
    projectID,
    deleted,
    bytesFreed,
    skippedYoung,
    kept,
    retries,
    failures,
  })
  if (retries.length > 0 || failures.length > 0) {
    log.warn("AttachmentStore.sweep left retryable or failed residue", {
      projectID,
      retries,
      failures,
    })
  }
  return { deleted, bytesFreed, skippedYoung, kept, retries, failures }
}
