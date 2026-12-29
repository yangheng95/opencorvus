import { isUtf8 } from "node:buffer"
import { fn } from "@opencorvus-ai/util/fn"
import { FileCheckpoints, type FileCheckpointRecord, type MutationBoundary } from "@/snapshot/checkpoint"
import { MAX_SNAPSHOT_CAT_FILE_BATCH_BYTES } from "@/snapshot/revert"
import { toolTextChange } from "@/tool/text-change"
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
  type SnapshotRow = {
    messageID: string
    id: string
    time: number
    kind: MutationBoundary["type"] | null
    snapshot: string | null
    files: string | null
  }

  function mutationBatches(sessionID: string, records: FileCheckpointRecord[], messageID?: string) {
    const rows = Database.transaction(db => {
      let scope = sql``
      if (messageID) {
        const target = MessageStore.info({ sessionID, messageID })
        const matches = target.role === "assistant"
          ? sql`m.id = ${messageID}`
          : assistantAcceptsInputSql({ data: sql`m.data`, userMessageID: sql`${messageID}` })
        scope = sql`AND ${matches}`
      }
      // Keep local assistants with no snapshot Parts, without materializing
      // transcript bodies. A checkpoint must belong to one of these messages.
      return db.all<SnapshotRow>(sql`
        SELECT m.id AS messageID, p.id, p.time_created AS time, json_extract(p.data, '$.type') AS kind,
          CASE
            WHEN json_extract(p.data, '$.type') = 'patch' THEN NULLIF(json_extract(p.data, '$.hash'), '')
            WHEN json_type(p.data, '$.snapshot') = 'text' THEN NULLIF(json_extract(p.data, '$.snapshot'), '')
          END AS snapshot, json_extract(p.data, '$.files') AS files
        FROM ${MessageTable} m
        LEFT JOIN ${PartTable} p ON m.id = p.message_id
          AND json_extract(p.data, '$.type') IN ('step-start', 'patch', 'step-finish')
        WHERE m.session_id = ${sessionID}
          AND json_type(m.data, '$.copySources') IS NULL
          AND json_extract(m.data, '$.role') = 'assistant'
          ${scope}
        ORDER BY m.time_created, m.id, p.time_created, p.id
      `)
    })
    const byMessage = Map.groupBy(records, record => record.messageID)
    return Array.from(Map.groupBy(rows, row => row.messageID)).flatMap(([id, parts]) => {
      const boundaries: MutationBoundary[] = []
      for (const row of parts) {
        if (row.kind === "patch") {
          if (row.snapshot) boundaries.push({
            type: row.kind, time: row.time, id: row.id, hash: row.snapshot,
            files: z.array(z.string()).parse(JSON.parse(row.files!)),
          })
        } else if (row.kind) {
          boundaries.push({ type: row.kind, time: row.time, snapshot: row.snapshot ?? undefined })
        }
      }
      return FileCheckpoints.mutationBatches(boundaries, byMessage.get(id) ?? [])
    })
  }

  export function snapshotRangesForSession(sessionID: string, messageID?: string) {
    const ranges: { from: string; to: string }[] = []
    for (const { from, to } of mutationBatches(sessionID, [], messageID)) {
      if (!from || !to) continue
      const prior = ranges.at(-1)
      if (prior?.to === from) prior.to = to
      else ranges.push({ from, to })
    }
    return ranges
  }

  async function comparison(sessionID: string, messageID?: string, checkpointOwner?: string) {
    const records = await FileCheckpoints.list(sessionID)
    if (checkpointOwner && !records.some(record => record.messageID === checkpointOwner)) return []
    const worktree = Instance.worktree
    const diff: SavedSnapshotFileDiff[] = []
    let remaining = MAX_SNAPSHOT_CAT_FILE_BATCH_BYTES
    function append(change: SavedSnapshotFileDiff) {
      const size = Buffer.byteLength(change.before) + Buffer.byteLength(change.after)
      if (size > remaining) {
        diff.push({ ...change, before: "", after: "", comparisonKind: "unknown" })
      } else {
        remaining -= size
        diff.push(change)
      }
    }

    for (const { checkpoints, patch, from, to } of mutationBatches(sessionID, records, messageID)) {
      // Per-tool checkpoints are authoritative for the paths they cover so
      // concurrent sibling-session edits in the closing Git tree never pollute
      // this session's recorded diff.
      for (const record of checkpoints) {
        for (const entry of record.files) {
          const file = FileCheckpoints.displayPath(entry.filePath, worktree)
          const status = !entry.existedBefore ? "added" : entry.afterHash ? "modified" : "deleted"
          const { before, after } = await FileCheckpoints.readImages(sessionID, entry)
          if (!before || !after || before.includes(0) || after.includes(0) || !isUtf8(before) || !isUtf8(after)) {
            const binary = before && after && (before.includes(0) || after.includes(0))
            append({ file, status, before: "", after: "", additions: 0, deletions: 0, comparisonKind: binary ? "binary" : "unknown" })
            continue
          }
          const left = before.toString("utf8")
          const right = after.toString("utf8")
          const { additions, deletions } = toolTextChange(file, left, right).comparison
          append({
            file, status, before: left, after: right, additions: additions ?? 0, deletions: deletions ?? 0,
            comparisonKind: additions === null ? "unknown" : "text",
          })
        }
      }
      // A Git range owns only the remaining paths admitted by its patch that were not
      // already captured by per-tool checkpoints in this batch.
      const owned = patch && new Set(patch.files)
      const git = from && to
        ? (await Snapshot.diffFull(from, to)).filter(row => !owned || owned.has(row.file))
        : []
      const remainingGitPaths = new Set(
        FileCheckpoints.excludeCheckpointCoveredPaths(checkpoints, git.map(row => row.file), worktree),
      )
      for (const change of git) {
        if (remainingGitPaths.has(change.file)) append(change)
      }
    }
    return diff
  }

  export async function summarize({ sessionID, checkpointOwner }: { sessionID: string; checkpointOwner?: string }) {
    const diff = await comparison(sessionID, undefined, checkpointOwner).catch(error => {
      log.warn("Session comparison failed for recorded mutations", { sessionID, error })
    })
    if (diff?.length) await publishDiff({ sessionID, diff })
  }

  export const diff = fn(
    z.object({
      sessionID: Identifier.schema("session"),
      messageID: Identifier.schema("message").optional(),
    }),
    async ({ sessionID, messageID }) =>
      messageID ? comparison(sessionID, messageID) : readDiff(sessionID),
  )
}
