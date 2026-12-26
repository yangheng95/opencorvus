import { AsyncLocalStorage } from "node:async_hooks"
import fs from "node:fs"
import path from "node:path"
import { Database } from "@/storage/db"
import { Log } from "@/util/log"
import { runOutsideInstanceContext } from "@/project/instance"

const log = Log.create({ service: "session.event-log" })

const externalWatches = new Map<string, ReturnType<typeof watchDatabase>>()

function readDataVersion(filename: string) {
  try {
    // A late file event must not open a connection or compare versions across handles.
    if (!Database.hasOpenConnection() || Database.Client().$client.filename !== filename) return
    const [row] = Database.allFinalized<{ data_version: number }>("PRAGMA data_version")
    if (row) return { epoch: Database.physicalConnectionEpoch(), version: row.data_version }
  } catch {
    return undefined
  }
}

function watchDatabase(filename: string) {
  const listeners = new Set<() => void>()
  const base = path.basename(filename)
  let last = readDataVersion(filename)
  let watcher: fs.FSWatcher | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let retryMs = 0

  let verification: ReturnType<typeof setTimeout> | undefined
  let verificationMs = 0

  function check() {
    if (!listeners.size || verification) return
    const next = readDataVersion(filename)
    if (!next) {
      // A native edge is outstanding until this connection can verify it.
      // Watch reopening and version verification own independent timers.
      verificationMs = Math.min(verificationMs ? verificationMs * 2 : 50, 5000)
      verification = setTimeout(() => {
        verification = undefined
        check()
      }, verificationMs)
      verification.unref()
      return
    }
    verificationMs = 0
    if (next.epoch === last?.epoch && next.version === last.version) return
    last = next
    for (const wake of [...listeners]) {
      if (!listeners.has(wake)) continue
      try {
        wake()
      } catch (error) {
        log.warn("external database wake listener failed", { error })
      }
    }
  }

  // Back off only while the native watch is unavailable. No idle polling.
  function retryOpen() {
    if (!listeners.size || retry) return
    retryMs = Math.min(retryMs ? retryMs * 2 : 250, 5_000)
    retry = setTimeout(() => {
      retry = undefined
      start(true)
    }, retryMs)
    retry.unref()
  }

  function start(recovering = false) {
    if (watcher || retry || !listeners.size) return
    try {
      const current = fs.watch(path.dirname(filename), { persistent: false }, (_, file) => {
        if (watcher !== current || (file && !String(file).startsWith(base))) return
        recovering = false
        retryMs = 0
        check()
      })
      watcher = current
      current.on("error", (error) => {
        log.warn("external database watch failed", { error })
        current.close()
      })
      current.once("close", () => {
        if (watcher !== current) return
        watcher = undefined
        if (!listeners.size) return
        if (recovering) retryOpen()
        else start(true)
      })
      if (recovering) check()
    } catch (error) {
      log.warn("external database watch unavailable", { error })
      retryOpen()
    }
  }
  return {
    listeners,
    start,
    close() {
      if (retry) clearTimeout(retry)
      if (verification) clearTimeout(verification)
      watcher?.close()
    },
  }
}

/**
 * Subscribes to cross-process SQLite commits using OS filesystem watch events
 * on the database/WAL directory gated by `PRAGMA data_version`, avoiding
 * repeating timer-based SQLite polling while a session sits in standby.
 */
export function subscribeExternalDatabaseWake(listener: () => void): () => void {
  const filename = Database.Client().$client.filename
  if (!filename || filename === ":memory:") return () => {}
  const watch = externalWatches.get(filename) ?? watchDatabase(filename)
  externalWatches.set(filename, watch)
  const wake = Database.runOutsideContext(() => AsyncLocalStorage.bind(listener))
  watch.listeners.add(wake)
  Database.runOutsideContext(() => runOutsideInstanceContext(watch.start))
  return () => {
    if (!watch.listeners.delete(wake) || watch.listeners.size) return
    externalWatches.delete(filename)
    watch.close()
  }
}
