import { fn } from "@/util/fn"
import z from "zod"
import { Log } from "@/util/log"
import { Session } from "."

import { assistantAcceptsInputSql } from "./completed-reply"
import { MessageStore } from "./message-store"
import { Identifier } from "@/id/id"
import { Snapshot } from "@/snapshot"
import { SavedSnapshotFileDiff } from "@/snapshot/types"

import { Bus } from "@/bus"
import { Database, sql } from "@/storage/db"
import { Filesystem } from "@/util/filesystem"
import { withSharedJsonFactLock } from "@/util/process-lock"
import { Instance } from "@/project/instance"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { MessageTable, PartTable } from "./session.sql"

export namespace SessionSummary {
  const log = Log.create({ service: "session.summary" })
  const storedDiff = z.strictObject({
    version: z.literal(2),
    changes: SavedSnapshotFileDiff.loose().array(),
  })
  const emptyDiff: z.infer<typeof storedDiff> = { version: 2, changes: [] }
  const diffLocks = new Map<string, Promise<unknown>>()

  function diffPath(sessionID: string) {
    return ProjectRuntimePaths.sessionDiffPath(Instance.directory, Instance.project.id, sessionID)
  }

  async function readStoredDiff(target: string): Promise<unknown> {
    try {
      return await Filesystem.readJson<unknown>(target)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return emptyDiff
      throw error
    }
  }

  function withDiffLock<T>(target: string, run: () => Promise<T>): Promise<T> {
    return withSharedJsonFactLock({
      locks: diffLocks,
      filepath: target,
      empty: JSON.stringify(emptyDiff),
      run,
    })
  }

  function writeStoredDiff(target: string, changes: SavedSnapshotFileDiff[]): Promise<void> {
    const record = storedDiff.parse({ version: 2, changes })
    return Filesystem.writeAtomic(target, JSON.stringify(record, null, 2))
  }

  export async function readDiff(sessionID: string): Promise<SavedSnapshotFileDiff[]> {
    const target = diffPath(sessionID)
    const stored = await readStoredDiff(target)
    return storedDiff.parse(stored).changes
  }

  export async function writeDiff(sessionID: string, diff: SavedSnapshotFileDiff[]): Promise<void> {
    const target = diffPath(sessionID)
    await withDiffLock(target, () => writeStoredDiff(target, diff))
  }

  function storageErrorMessage(error: unknown): string {
    const value = error as NodeJS.ErrnoException
    const message = error instanceof Error ? error.message : String(error)
    return value?.code ? `${value.code}: ${message}` : message
  }

  export async function publishDiff(input: {
    sessionID: string
    diff: SavedSnapshotFileDiff[]
  }): Promise<{ stored: true } | { stored: false; error: string }> {
    try {
      await writeDiff(input.sessionID, input.diff)
    } catch (error) {
      const message = storageErrorMessage(error)
      log.error("session diff storage failed; completed turn remains authoritative", {
        sessionID: input.sessionID,
        error: message,
      })
      return { stored: false, error: message }
    }
    await Bus.publish(Session.Event.Diff, {
      sessionID: input.sessionID,
      diff: input.diff,
    })
    return { stored: true }
  }

  // A copy can carry the full text and patch evidence of another Session,
  // including a copySources array with no readable Parts.
  function snapshotRows(sessionID: string) {
    return sql`
      SELECT m.id AS messageID, json_extract(p.data, '$.type') AS kind,
        CASE
          WHEN json_extract(p.data, '$.type') = 'step-start' AND json_type(p.data, '$.snapshot') = 'text'
            THEN NULLIF(json_extract(p.data, '$.snapshot'), '')
          WHEN json_extract(p.data, '$.type') = 'patch' AND json_type(p.data, '$.hash') = 'text'
            THEN NULLIF(json_extract(p.data, '$.hash'), '')
        END AS baseline,
        CASE WHEN json_extract(p.data, '$.type') = 'step-finish' AND json_type(p.data, '$.snapshot') = 'text'
          THEN NULLIF(json_extract(p.data, '$.snapshot'), '')
        END AS endpoint
      FROM ${PartTable} p
      JOIN ${MessageTable} m ON m.id = p.message_id
      WHERE m.session_id = ${sessionID}
        AND json_type(m.data, '$.copySources') IS NULL
        AND json_extract(p.data, '$.type') IN ('step-start', 'patch', 'step-finish')
    `
  }

  type SnapshotRow = { messageID: string; kind: string; baseline: string | null; endpoint: string | null }
  const ascending = sql`ORDER BY m.time_created, m.id, p.time_created, p.id`

  /** Only the two outer boundaries are needed for the saved session comparison. */
  export function snapshotRangeForSession(sessionID: string): { from?: string; to?: string } {
    const rows = snapshotRows(sessionID)
    return Database.transaction(db => {
      const from = db.all<SnapshotRow>(sql`${rows} AND baseline IS NOT NULL ${ascending} LIMIT 1`)[0]?.baseline
      const to = db.all<SnapshotRow>(sql`
        ${rows} AND endpoint IS NOT NULL
        ORDER BY m.time_created DESC, m.id DESC, p.time_created DESC, p.id DESC
        LIMIT 1
      `)[0]?.endpoint
      return { ...(from && { from }), ...(to && { to }) }
    })
  }

  async function messageDiff(sessionID: string, messageID: string) {
    const rows = Database.transaction(db => {
      const target = MessageStore.info({ sessionID, messageID })
      const matches = target.role === "assistant"
        ? sql`m.id = ${messageID}`
        : assistantAcceptsInputSql({ data: sql`m.data`, userMessageID: sql`${messageID}` })
      return db.all<SnapshotRow>(sql`${snapshotRows(sessionID)} AND ${matches} ${ascending}`)
    })

    // A step can persist its baseline patch after its finish. Never pair
    // endpoints across steps, or span an intervening independent edit.
    const ranges: { from: string; to: string }[] = []
    let step: SnapshotRow | undefined
    for (const row of rows) {
      if (!step || step.messageID !== row.messageID || row.kind === "step-start") step = row
      step.baseline ??= row.baseline
      step.endpoint ??= row.endpoint
      if (!step.baseline || !step.endpoint) continue
      const prior = ranges.at(-1)
      if (prior?.to === step.baseline) prior.to = step.endpoint
      else ranges.push({ from: step.baseline, to: step.endpoint })
      step = undefined
    }
    const changes: SavedSnapshotFileDiff[] = []
    for (const { from, to } of ranges) {
      for (const change of await Snapshot.diffFull(from, to)) changes.push(change)
    }
    return changes
  }

  export async function summarize(input: { sessionID: string }) {
    const range = snapshotRangeForSession(input.sessionID)
    const diffs =
      range.from && range.to
        ? await Snapshot.diffFull(range.from, range.to).catch((err) => {
            log.warn("Session comparison failed for the recorded snapshots", {
              sessionID: input.sessionID,
              error: err,
            })
            return undefined
          })
        : []
    if (!diffs) return
    await Session.setSummary({
      sessionID: input.sessionID,
      summary: {
        additions: diffs.reduce((sum, x) => sum + x.additions, 0),
        deletions: diffs.reduce((sum, x) => sum + x.deletions, 0),
        files: diffs.length,
      },
    }).catch((err) => {
      // Don't take down the diff/event publish below — this is best-effort
      // metadata. But surface the cause so a stuck overlay summary header can
      // be traced to a write failure instead of disappearing silently.
      log.warn("setSummary failed; overlay header may be stale", {
        sessionID: input.sessionID,
        error: err,
      })
    })
    await publishDiff({ sessionID: input.sessionID, diff: diffs })
  }

  export const diff = fn(
    z.object({
      sessionID: Identifier.schema("session"),
      messageID: Identifier.schema("message").optional(),
    }),
    (input) => input.messageID ? messageDiff(input.sessionID, input.messageID) : readDiff(input.sessionID),
  )
}
