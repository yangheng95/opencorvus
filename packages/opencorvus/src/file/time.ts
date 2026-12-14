import { createInstanceState } from "../project/instance-state"
import { Log } from "../util/log"
import { Flag } from "../flag/flag"
import { Filesystem } from "../util/filesystem"
import { contentRevision, FileWriteConflictError } from "./content-revision"

export namespace FileTime {
  const log = Log.create({ service: "file.time" })
  export const MAX_FILE_TIME_SESSIONS = 256
  export const MAX_FILES_PER_SESSION = 2_048

  function fileKey(file: string) {
    return Filesystem.normalizeForCompare(Filesystem.normalizePath(file))
  }
  // Per-session observed byte revisions plus per-file write locks.
  // All tools that overwrite existing files should run their
  // read/assert/write/update sequence inside withLock(filepath, ...)
  // so concurrent writes to the same file are serialized.
  export const state = createInstanceState(
    () => {
      const read = new Map<string, Map<string, string>>()
      const locks = new Map<string, Promise<void>>()
      return {
        read,
        locks,
      }
    },
    async (current) => {
      current.read.clear()
      current.locks.clear()
    },
    "file-time",
  )

  export function clearSession(sessionID: string) {
    for (const { state: current } of state.inspectAll()) {
      current.read.delete(sessionID)
    }
  }

  /**
   * Copy observed file revisions from `sourceSessionID` to `targetSessionID`
   * within the current Instance (and optionally re-record matching relative
   * files inside `targetDirectory` when forking into an isolated worktree).
   */
  export function copySession(sourceSessionID: string, targetSessionID: string) {
    if (!sourceSessionID || !targetSessionID || sourceSessionID === targetSessionID) return
    const { read } = state()
    const sourceFiles = read.get(sourceSessionID)
    if (!sourceFiles || sourceFiles.size === 0) return
    if (read.size >= MAX_FILE_TIME_SESSIONS && !read.has(targetSessionID)) {
      const oldestSession = read.keys().next().value
      if (oldestSession !== undefined && oldestSession !== sourceSessionID) {
        read.delete(oldestSession)
      }
    }
    read.set(targetSessionID, new Map(sourceFiles))
  }

  export function observedKeys(sessionID: string): string[] {
    const sessionFiles = state().read.get(sessionID)
    return sessionFiles ? [...sessionFiles.keys()] : []
  }

  export function forget(sessionID: string, file: string) {
    const { read } = state()
    const sessionFiles = read.get(sessionID)
    if (!sessionFiles) return
    sessionFiles.delete(fileKey(file))
    if (sessionFiles.size === 0) read.delete(sessionID)
  }

  export function revisionKey(file: string) {
    return fileKey(file)
  }

  export function recordRevision(sessionID: string, file: string, revision: string) {
    log.info("read", { sessionID, file })
    const { read } = state()
    let sessionFiles = read.get(sessionID)
    if (sessionFiles) {
      read.delete(sessionID)
    } else {
      if (read.size >= MAX_FILE_TIME_SESSIONS) {
        const oldestSession = read.keys().next().value
        if (oldestSession !== undefined) read.delete(oldestSession)
      }
      sessionFiles = new Map<string, string>()
    }
    read.set(sessionID, sessionFiles)
    const key = fileKey(file)
    if (sessionFiles.has(key)) {
      sessionFiles.delete(key)
    } else if (sessionFiles.size >= MAX_FILES_PER_SESSION) {
      const oldestFile = sessionFiles.keys().next().value
      if (oldestFile !== undefined) sessionFiles.delete(oldestFile)
    }
    sessionFiles.set(key, revision)
    return revision
  }

  export function read(sessionID: string, file: string, bytes: Uint8Array) {
    return recordRevision(sessionID, file, contentRevision(fileKey(file), bytes))
  }

  export function get(sessionID: string, file: string) {
    const { read } = state()
    const sessionFiles = read.get(sessionID)
    if (!sessionFiles) return undefined
    // Refresh session recency for true LRU eviction.
    read.delete(sessionID)
    read.set(sessionID, sessionFiles)
    const key = fileKey(file)
    const revision = sessionFiles.get(key)
    if (revision !== undefined) {
      sessionFiles.delete(key)
      sessionFiles.set(key, revision)
    }
    return revision
  }

  export async function withLock<T>(filepath: string, fn: () => Promise<T>): Promise<T> {
    filepath = fileKey(filepath)
    const current = state()
    const currentLock = current.locks.get(filepath) ?? Promise.resolve()
    let release: () => void = () => {}
    const nextLock = new Promise<void>((resolve) => {
      release = resolve
    })
    const chained = currentLock.then(() => nextLock)
    current.locks.set(filepath, chained)
    await currentLock
    try {
      return await fn()
    } finally {
      release()
      if (current.locks.get(filepath) === chained) {
        current.locks.delete(filepath)
      }
    }
  }

  export function withLocks<T>(filepaths: readonly string[], fn: () => Promise<T>): Promise<T> {
    const keys = [...new Set(filepaths.map(fileKey))].sort()
    const acquire = (index: number): Promise<T> =>
      index === keys.length ? fn() : withLock(keys[index], () => acquire(index + 1))
    return acquire(0)
  }

  export function assert(sessionID: string, filepath: string, bytes: Uint8Array) {
    if (Flag.OPENCORVUS_DISABLE_FILETIME_CHECK === true) {
      return
    }

    filepath = Filesystem.normalizePath(filepath)
    const key = Filesystem.normalizeForCompare(filepath)
    const { read } = state()
    const sessionFiles = read.get(sessionID)
    const observed = sessionFiles?.get(key)
    if (!observed) throw new Error(`You must read file ${filepath} before overwriting it. Use the Read tool first`)
    if (observed !== contentRevision(key, bytes)) {
      throw new FileWriteConflictError({
        path: filepath,
        message: `File ${filepath} has been modified since it was last read. Please read the file again before modifying it.`,
      })
    }
  }

  /**
   * Optimistic concurrency check for context-verifying edit primitives (`edit`,
   * `apply_patch`): rejects stale edits with `FileWriteConflictError` whenever
   * this session previously observed a different byte revision of `filepath`,
   * while permitting direct context-anchored edits after restarts, LRU eviction,
   * forked transcripts, or `search_code` / `git diff` localization.
   */
  export function assertUnmodifiedIfObserved(sessionID: string, filepath: string, bytes: Uint8Array) {
    if (Flag.OPENCORVUS_DISABLE_FILETIME_CHECK === true) {
      return
    }

    filepath = Filesystem.normalizePath(filepath)
    const key = Filesystem.normalizeForCompare(filepath)
    const observed = state().read.get(sessionID)?.get(key)
    if (!observed) return
    if (observed !== contentRevision(key, bytes)) {
      throw new FileWriteConflictError({
        path: filepath,
        message: `File ${filepath} has been modified since it was last read. Please read the file again before modifying it.`,
      })
    }
  }
}
