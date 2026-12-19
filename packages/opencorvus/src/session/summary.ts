import { fn } from "@opencorvus-ai/util/fn"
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
    // Metadata describes the comparison that readers can actually reopen.
    const { sessionID, diff } = input
    await Session.setSummary({
      sessionID,
      summary: {
        additions: diff.reduce((sum, row) => sum + row.additions, 0),
        deletions: diff.reduce((sum, row) => sum + row.deletions, 0),
        files: new Set(diff.map(row => row.file)).size,
      },
    }).catch(error => log.warn("Session comparison saved but summary update failed", { sessionID, error }))
    await Bus.publishAfterCommit(Session.Event.Diff, { sessionID, diff })
    return { stored: true }
  }

  // A copy can carry the full text and patch evidence of another Session,
  // including a copySources array with no readable Parts.
  type SnapshotRow = { messageID: string; kind: string; baseline: string | null; endpoint: string | null }

  export function snapshotRangesForSession(sessionID: string, messageID?: string) {
    const rows = Database.transaction(db => {
      let scope = sql``
      if (messageID) {
        const target = MessageStore.info({ sessionID, messageID })
        const matches = target.role === "assistant"
          ? sql`m.id = ${messageID}`
          : assistantAcceptsInputSql({ data: sql`m.data`, userMessageID: sql`${messageID}` })
        scope = sql`AND ${matches}`
      }
      return db.all<SnapshotRow>(sql`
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
          AND json_extract(m.data, '$.role') = 'assistant'
          AND json_extract(p.data, '$.type') IN ('step-start', 'patch', 'step-finish')
          ${scope}
        ORDER BY m.time_created, m.id, p.time_created, p.id
      `)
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
    return ranges
  }

  export async function summarize({ sessionID }: { sessionID: string }) {
    const ranges = snapshotRangesForSession(sessionID)
    if (!ranges.length) return
    const diff = await Snapshot.diffRanges(ranges).catch(error => {
      log.warn("Session comparison failed for the recorded snapshots", { sessionID, error })
    })
    if (diff) await publishDiff({ sessionID, diff })
  }

  export const diff = fn(
    z.object({
      sessionID: Identifier.schema("session"),
      messageID: Identifier.schema("message").optional(),
    }),
    async ({ sessionID, messageID }) =>
      messageID ? Snapshot.diffRanges(snapshotRangesForSession(sessionID, messageID)) : readDiff(sessionID),
  )
}
