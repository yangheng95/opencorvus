import { createHash } from "node:crypto"
import os from "node:os"
import path from "node:path"
import { CROSS_PROCESS_LOCK_RETRY, withProcessLock } from "../util/process-lock"
import { createInstanceState } from "../project/instance-state"
import { Log } from "../util/log"
import { LruCache } from "../util/lru-cache"
import { Flag } from "../flag/flag"
import { Filesystem } from "../util/filesystem"
import { resolveCanonicalPathSync } from "../sandbox"
import { awaitWithAbort } from "../util/abort"
import { contentRevision, FileWriteConflictError } from "./content-revision"

export namespace FileTime {
  const log = Log.create({ service: "file.time" })
  export const MAX_FILE_TIME_SESSIONS = 256
  export const MAX_FILES_PER_SESSION = 2_048

  type Observation = Readonly<{ revision: string; messageID?: string }>

  export function revisionKey(file: string) {
    // Anchor future files at the same physical directory as existing ones.
    return Filesystem.normalizeForCompare(resolveCanonicalPathSync(file))
  }
  // A physical file can belong to several active project instances.
  const locks = new Map<string, Promise<void>>()
  // Per-session observed byte revisions.
  // All tools that overwrite existing files should run their
  // read/assert/write/update sequence inside withLock(filepath, ...)
  // so concurrent writes to the same file are serialized.
  export const state = createInstanceState(
    () => {
      const read = new LruCache<string, LruCache<string, Observation>>(MAX_FILE_TIME_SESSIONS)
      return {
        read,
        locks,
      }
    },
    async (current) => {
      current.read.clear()
    },
    "file-time",
  )

  export function clearSession(sessionID: string) {
    for (const { state: current } of state.inspectAll()) {
      current.read.delete(sessionID)
    }
  }

  /** Capture at the message boundary. A fork can be requested from a different worktree. */
  export function prepareFork(source: { id: string; directory: string }) {
    const directory = Filesystem.resolve(source.directory)
    const owner = state.peek(directory)
    const observed = owner?.read.get(source.id)
    if (!owner || !observed) return
    const observations = Array.from(observed.entries())
    return (input: { sessionID: string; messageIDs: ReadonlyMap<string, string>; full: boolean }) => {
      if (state.peek(directory) !== owner) return
      const files = new LruCache<string, Observation>(MAX_FILES_PER_SESSION)
      for (const [key, entry] of observations) {
        const messageID = entry.messageID && input.messageIDs.get(entry.messageID)
        if (!input.full && !messageID) continue
        files.set(key, { revision: entry.revision, messageID })
      }
      if (files.size) owner.read.set(input.sessionID, files)
    }
  }

  export function forget(sessionID: string, file: string) {
    const { read } = state()
    const sessionFiles = read.get(sessionID)
    if (!sessionFiles) return
    sessionFiles.delete(revisionKey(file))
    if (sessionFiles.size === 0) read.delete(sessionID)
  }

  export function recordRevision(sessionID: string, key: string, revision: string, messageID?: string) {
    log.info("read", { sessionID, file: key })
    const { read } = state()
    let files = read.get(sessionID)
    if (!files) {
      files = new LruCache<string, Observation>(MAX_FILES_PER_SESSION)
      read.set(sessionID, files)
    }
    files.set(key, { revision, messageID })
    return revision
  }

  export function read(sessionID: string, file: string, bytes: Uint8Array, messageID?: string) {
    const key = revisionKey(file)
    return recordRevision(sessionID, key, contentRevision(key, bytes), messageID)
  }

  export function get(sessionID: string, file: string) {
    return state().read.get(sessionID)?.get(revisionKey(file))?.revision
  }

  export async function withLock<T>(filepath: string, fn: (queued: boolean) => Promise<T>, signal?: AbortSignal): Promise<T> {
    return withKey(revisionKey(filepath), fn, signal)
  }

  async function withKey<T>(key: string, fn: (queued: boolean) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const predecessor = locks.get(key)
    const previous = predecessor ?? Promise.resolve()
    const release = Promise.withResolvers<void>()
    const tail = previous.then(() => release.promise)
    locks.set(key, tail)
    try {
      await awaitWithAbort(previous, signal)
      signal?.throwIfAborted()
      // The parent of a new file may not exist yet. Keep the lock outside the
      // workspace so taking it neither creates directories nor triggers watchers.
      const target = path.join(os.tmpdir(), "opencorvus-write-" + createHash("sha256").update(key).digest("hex"))
      return await withProcessLock(target, { realpath: false, retries: CROSS_PROCESS_LOCK_RETRY, signal },
        () => fn(predecessor !== undefined))
    } finally {
      release.resolve()
      // Cancellation can settle a waiter before its predecessor. Successors
      // must still queue behind that owner until it releases the file.
      void tail.then(() => {
        if (locks.get(key) === tail) locks.delete(key)
      })
    }
  }

  export function withLocks<T>(filepaths: readonly string[], fn: (queued: boolean) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const keys = [...new Set(filepaths.map(revisionKey))].sort()
    const acquire = (index: number, queued: boolean): Promise<T> =>
      index === keys.length ? fn(queued) : withKey(keys[index]!, (waited) => acquire(index + 1, queued || waited), signal)
    return acquire(0, false)
  }

  function checkRevision(sessionID: string, filepath: string, bytes: Uint8Array, required: boolean) {
    if (Flag.OPENCORVUS_DISABLE_FILETIME_CHECK === true) return
    const key = revisionKey(filepath)
    const observed = state().read.get(sessionID)?.get(key)
    if (!observed) {
      if (required) throw new Error(`You must read file ${filepath} before overwriting it. Use the Read tool first`)
      return
    }
    if (observed.revision !== contentRevision(key, bytes)) {
      throw new FileWriteConflictError({
        path: filepath,
        message: `File ${filepath} has been modified since it was last read. Please read the file again before modifying it.`,
      })
    }
  }

  export function assert(sessionID: string, filepath: string, bytes: Uint8Array) {
    checkRevision(sessionID, filepath, bytes, true)
  }

  /** Context-anchored edits can start without a prior read, but must respect a known revision. */
  export function assertUnmodifiedIfObserved(sessionID: string, filepath: string, bytes: Uint8Array) {
    checkRevision(sessionID, filepath, bytes, false)
  }
}
