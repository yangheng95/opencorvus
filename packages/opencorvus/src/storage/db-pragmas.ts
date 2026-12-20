import { queryAllFinalized } from "./sqlite-statement"
import { type CheckpointResult } from "./checkpoint-worker"
import { Database as BunDatabase } from "bun:sqlite"
import { log, errorGraph, stringField } from "./db-errors"


export function checkpointSqlite(sqlite: BunDatabase, mode: "PASSIVE" | "TRUNCATE", source: "open" | "close" | "maintenance") {
  const started = performance.now()
  const result = queryAllFinalized<Omit<CheckpointResult, "duration">>(sqlite, `PRAGMA wal_checkpoint(${mode})`)[0]
  if (!result) throw new Error("SQLite checkpoint did not return its completion result")
  log.debug("checkpoint", {
    source,
    mode,
    busy: result.busy,
    logFrames: result.log,
    checkpointedFrames: result.checkpointed,
    duration: performance.now() - started,
  })
  return result
}

export function isCheckpointBlocked(error: unknown) {
  return errorGraph(error).some((cause) => {
    const code = stringField(cause, "code")
    return (
      code === "SQLITE_BUSY" ||
      code?.startsWith("SQLITE_BUSY_") ||
      code === "SQLITE_LOCKED" ||
      code?.startsWith("SQLITE_LOCKED_")
    )
  })
}

export function configureSqlite(sqlite: BunDatabase) {
  // auto_vacuum must be set before any table is created. An existing database
  // retains that physical setting during schema migration; changing it needs
  // an explicit VACUUM operation rather than deleting user history.
  sqlite.run("PRAGMA encoding = 'UTF-8'")
  const encoding = queryAllFinalized<{ encoding: string }>(sqlite, "PRAGMA encoding")[0]?.encoding
  if (encoding !== "UTF-8") {
    throw new Error(
      `OpenCorvus database encoding is ${encoding ?? "unknown"}; an explicit encoding migration is required because Artifact byte locators require UTF-8`,
    )
  }
  sqlite.run("PRAGMA auto_vacuum = INCREMENTAL")
  sqlite.run("PRAGMA journal_mode = WAL")
  sqlite.run("PRAGMA synchronous = NORMAL")
  // The connection owner checkpoints on a regular cadence. Avoid repeatedly
  // writing overlapping index pages inside a burst of otherwise small commits.
  sqlite.run("PRAGMA wal_autocheckpoint = 0")
  // This is per physical connection, independently of sqlite3 shell defaults.
  sqlite.run("PRAGMA cache_size = -16384")
  sqlite.run("PRAGMA mmap_size = 0")
  sqlite.run("PRAGMA foreign_keys = ON")
  // Limit retained allocation when a completed checkpoint permits WAL reuse.
  // Active readers and ongoing writes can keep a larger log temporarily.
  sqlite.run("PRAGMA journal_size_limit = 67108864")
  checkpointSqlite(sqlite, "PASSIVE", "open")
}
