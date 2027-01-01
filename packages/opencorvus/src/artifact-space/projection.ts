import { BROWSER_PREVIEW_EVIDENCE_ARTIFACT_TYPE } from "@/engine/artifact-catalog-constants"
import {
  ArtifactSpaceTaskResourceLocatorPayload, type ArtifactSpaceDownloadTarget, type ArtifactSpaceLocator,
} from "@opencorvus-ai/transport-protocol"
import { eq, sql, type SQL } from "drizzle-orm"
import type { Database } from "@/storage/db"
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import {
  TaskArtifactSnapshotIdentitySchema, TaskArtifactSnapshotManifestSchema, type TaskArtifactRef,
  type TaskArtifactSnapshotIdentity, type TaskArtifactSnapshotManifest,
} from "@opencorvus-ai/plugin/task-artifact"
import { EngineArtifactTable, type EngineArtifactKind } from "@/engine/engine.sql"
import { admitEngineArtifactEnvelope, engineArtifactUsesTransportEnvelope } from "@/engine/artifact-catalog-metadata"
import { EngineArtifactEnvelopeSchema, type EngineArtifactEnvelope } from "@opencorvus-ai/plugin/artifact-catalog"
import { resourceIdentity } from "@/engine/artifact-resource-identity"
import {
  InteractiveArtifactTable, MessageTable, PartTable, ToolPartOutcomeTable, ToolPartRequestTable,
} from "@/session/session.sql"
import {
  basenameOfPath, boundedSearchText, categoryForMimeAndPath, isInternalReceiptOrNoiseAttachment,
  taskResourceSpaceEntryID,
} from "./classify"
import {
  asRecord, type SpaceEntry, type Write, ownerSearchText, syncInteractiveArtifactInTransaction,
  syncToolOutcomeAttachmentsInTransaction, syncAssistantFilePartInTransaction, syncDeliveredSnapshotsInTransaction,
} from "./session-projection"
export {
  type SpaceEntry, ownerSearchText, type ToolAttachmentInput, syncInteractiveArtifactInTransaction,
  syncToolOutcomeAttachmentsInTransaction, syncAssistantFilePartInTransaction, syncDeliveredSnapshotsInTransaction,
} from "./session-projection"

// Patch retirement needs the old locator identities only. Admission to
// the index always uses the kind- and Task-bound envelope below.
export function taskResourceLocators(payload: unknown, projectID: string) {
  const parsed = EngineArtifactEnvelopeSchema.safeParse(payload)
  return parsed.success ? projectResources(parsed.data, projectID).map(item => item.locator) : []
}

function projectResources(envelope: EngineArtifactEnvelope, projectID: string) {
  const preview = envelope.artifact_type === BROWSER_PREVIEW_EVIDENCE_ARTIFACT_TYPE
  const roles = asRecord(asRecord(envelope.payload)?.resource_roles)
  const captures = new Set(Object.entries(roles ?? {})
    .filter(([role]) => role === "capture" || role === "screenshot" || role === "implementation_crop")
    .map(([, index]) => index))
  return envelope.resources.flatMap((ref, index) => {
    if (preview && roles?.manifest === index) return []
    const locator = ArtifactSpaceTaskResourceLocatorPayload.safeParse({ source: "task_artifact_resource", ref })
    if (!locator.success || ref.snapshot.project_id !== projectID ||
        isInternalReceiptOrNoiseAttachment({ mime: ref.media_type, filename: ref.path })) return []
    return [{ locator: locator.data, screenshot: captures.has(index) }]
  })
}

type LiveTaskRow = {
  projectID: string
  projectWorktree: string
  directory: string
  title: string
  sessionID: string | null
}

function findLiveTaskRow(db: Database.TxOrDb, taskID: string): LiveTaskRow | undefined {
  return db.get<LiveTaskRow>(sql`
    SELECT t.project_id projectID, p.worktree projectWorktree, COALESCE(ts.directory, p.worktree) directory, t.title, t.session_id sessionID
    FROM engine_task t JOIN project p ON p.id=t.project_id
    LEFT JOIN session ts ON ts.id=t.session_id
    WHERE t.id=${taskID} AND p.replay_run_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM protocol_event WHERE aggregate_type='task' AND aggregate_id=t.id AND type='task.deleted')
      AND NOT EXISTS (SELECT 1 FROM protocol_event WHERE aggregate_type='session' AND aggregate_id=t.session_id AND type='session.deleted')`)
}

function writeTaskResourceSpaceEntry(
  taskRow: LiveTaskRow,
  input: {
    taskID: string
    ref: TaskArtifactRef
    label?: string
    screenshot: boolean
    timeCreated: number
    timeUpdated: number
  },
  write: Write,
): string | undefined {
  const parsed = ArtifactSpaceTaskResourceLocatorPayload.safeParse({
    source: "task_artifact_resource",
    ref: input.ref,
  })
  if (
    !parsed.success ||
    input.ref.snapshot.project_id !== taskRow.projectID ||
    isInternalReceiptOrNoiseAttachment({ mime: input.ref.media_type, filename: input.ref.path })
  ) {
    return undefined
  }
  const canonicalLocator = parsed.data
  const { path: resourcePath, media_type: mediaType, bytes } = canonicalLocator.ref
  const identity = resourceIdentity(canonicalLocator.ref)
  const entryID = taskResourceSpaceEntryID(input.taskID, identity)
  const title = basenameOfPath(resourcePath)
  const dirHint = resourcePath.includes("/") ? resourcePath.slice(0, resourcePath.lastIndexOf("/")) : null
  const category = categoryForMimeAndPath(mediaType, resourcePath, { isScreenshotTool: input.screenshot })
  const download: ArtifactSpaceDownloadTarget = {
    kind: "task_resource",
    taskID: input.taskID,
    locator: canonicalLocator,
    filename: resourcePath,
    mime: mediaType,
    bytes,
  }
  const locator: ArtifactSpaceLocator = {
    kind: "task_resource",
    taskID: input.taskID,
    locator: canonicalLocator,
    path: resourcePath,
    mediaType,
  }

  write({
    id: entryID,
    project_id: taskRow.projectID,
    directory: taskRow.directory,
    owner_kind: "task",
    owner_id: input.taskID,
    owner_title: taskRow.title || input.taskID,
    session_id: taskRow.sessionID,
    task_id: input.taskID,
    message_id: null,
    source_kind: "task_resource",
    category,
    renderer_or_mime: mediaType,
    title,
    subtitle: [dirHint, input.label].filter(Boolean).join(" · ") || null,
    byte_size: bytes,
    cover_url: null,
    source_download_json: JSON.stringify(download),
    locator_json: JSON.stringify(locator),
    is_fork_copy: 0,
    search_text: ownerSearchText(
      taskRow.title || input.taskID,
      boundedSearchText([title, resourcePath, input.label ?? "", mediaType]),
    ),
    time_created: input.timeCreated,
    time_updated: input.timeUpdated,
  })
  return entryID
}

/** The last matching envelope in catalog revision order owns the metadata.
 * The full repair and targeted live updates share this ordered projection. */
export function projectEngineEnvelopes(db: Database.TxOrDb, write: Write, resource?: { taskID: string; ref: TaskArtifactRef }) {
  const filter = resource ? sql`AND task_id=${resource.taskID} AND EXISTS (
    SELECT 1 FROM json_each(payload,'$.resources') r
    WHERE json_extract(r.value,'$.path')=${resource.ref.path}
      AND json_extract(r.value,'$.snapshot.snapshot_id')=${resource.ref.snapshot.snapshot_id})` : sql``
  for (const id of spaceKeys(db, sql`
      SELECT catalog_revision key, id FROM engine_artifact WHERE catalog_resource_count>0 ${filter}`)) {
    const row = db.select().from(EngineArtifactTable).where(eq(EngineArtifactTable.id, id)).get()!
    syncEngineArtifactInTransaction(db, {
      taskID: row.task_id, kind: row.kind, payload: row.payload, label: row.label,
      timeCreated: row.time_created, timeUpdated: row.time_updated,
    }, write)
  }
}

export function syncEnvelopeResourceInTransaction(
  db: Database.TxOrDb, taskID: string, ref: TaskArtifactRef, write: Write,
) {
  const entryID = taskResourceSpaceEntryID(taskID, resourceIdentity(ref))
  let latest: SpaceEntry | undefined
  projectEngineEnvelopes(db, value => {
    if (value.id === entryID) latest = value
  }, { taskID, ref })
  if (!latest) return false
  write(latest)
  return true
}

export function syncTaskArtifactSnapshotInTransaction(
  db: Database.TxOrDb,
  input: {
    taskID: string
    snapshot: TaskArtifactSnapshotIdentity
    manifest: TaskArtifactSnapshotManifest
    resources: readonly TaskArtifactRef[]
  },
  write: Write,
): void {
  if (input.manifest.snapshot_kind !== "catalog") return
  const taskRow = findLiveTaskRow(db, input.taskID)
  if (!taskRow) return
  for (const ref of input.resources) {
    if (syncEnvelopeResourceInTransaction(db, input.taskID, ref, write)) continue
    writeTaskResourceSpaceEntry(
      taskRow,
      {
        taskID: input.taskID,
        ref,
        screenshot: false,
        timeCreated: input.manifest.created_at_ms,
        timeUpdated: input.manifest.created_at_ms,
      },
      write,
    )
  }
}

function readCommittedCatalogTaskSnapshotsSync(input: {
  projectID: string
  projectWorktree: string
  taskID: string
}): Array<{
  snapshot: TaskArtifactSnapshotIdentity
  manifest: TaskArtifactSnapshotManifest
  resources: TaskArtifactRef[]
}> {
  const snapshotsDir = path.join(ProjectRuntimePaths.taskArtifactRoot(input.projectWorktree, input.taskID), "snapshots")
  const root = fs.lstatSync(snapshotsDir, { throwIfNoEntry: false })
  if (!root) return []
  if (!root.isDirectory()) throw new Error(`Invalid snapshot catalog directory: ${snapshotsDir}`)
  const entries = fs.readdirSync(snapshotsDir, { withFileTypes: true })
  const committed: Array<{
    snapshot: TaskArtifactSnapshotIdentity
    manifest: TaskArtifactSnapshotManifest
    resources: TaskArtifactRef[]
  }> = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) {
      throw new Error(`Invalid committed snapshot directory: ${entry.name}`)
    }
    const manifestPath = path.join(snapshotsDir, entry.name, "manifest.json")
    if (!fs.lstatSync(manifestPath).isFile()) throw new Error(`Invalid snapshot manifest: ${manifestPath}`)
    const manifestBytes = fs.readFileSync(manifestPath)
    const manifest = TaskArtifactSnapshotManifestSchema.parse(JSON.parse(manifestBytes.toString("utf8")))
    if (manifest.project_id !== input.projectID || manifest.task_id !== input.taskID || manifest.snapshot_id !== entry.name) {
      throw new Error(`Snapshot identity mismatch: ${manifestPath}`)
    }
    if (manifest.snapshot_kind !== "catalog") continue
    const snapshot = TaskArtifactSnapshotIdentitySchema.parse({
      schema_version: 2,
      project_id: manifest.project_id,
      task_id: manifest.task_id,
      snapshot_id: manifest.snapshot_id,
      manifest_sha256: createHash("sha256").update(manifestBytes).digest("hex"),
    })
    const resources: TaskArtifactRef[] = []
    for (const tree of Object.keys(manifest.trees).sort()) {
      for (const file of manifest.trees[tree]!.files) {
        resources.push({
          snapshot,
          tree,
          path: file.path,
          media_type: file.media_type,
          bytes: file.bytes,
          sha256: file.sha256,
        })
      }
    }
    committed.push({ snapshot, manifest, resources })
  }
  committed.sort((left, right) => left.manifest.publication_sequence - right.manifest.publication_sequence)
  return committed
}

export function projectCommittedCatalogSnapshotsForTask(
  taskRow: LiveTaskRow & { taskID: string },
  write: Write,
): void {
  for (const committed of readCommittedCatalogTaskSnapshotsSync(taskRow)) {
    for (const ref of committed.resources) {
      writeTaskResourceSpaceEntry(
        taskRow,
        {
          taskID: taskRow.taskID,
          ref,
          screenshot: false,
          timeCreated: committed.manifest.created_at_ms,
          timeUpdated: committed.manifest.created_at_ms,
        },
        write,
      )
    }
  }
}

export function syncCatalogResourceEntryInTransaction(
  db: Database.TxOrDb,
  taskID: string,
  entryID: string,
  write: Write,
): boolean {
  const taskRow = findLiveTaskRow(db, taskID)
  if (!taskRow) return false
  let matched = false
  for (const committed of readCommittedCatalogTaskSnapshotsSync({ ...taskRow, taskID })) {
    for (const ref of committed.resources) {
      if (taskResourceSpaceEntryID(taskID, resourceIdentity(ref)) !== entryID) continue
      const written = writeTaskResourceSpaceEntry(
        taskRow,
        {
          taskID,
          ref,
          screenshot: false,
          timeCreated: committed.manifest.created_at_ms,
          timeUpdated: committed.manifest.created_at_ms,
        },
        write,
      )
      if (written === entryID) matched = true
    }
  }
  return matched
}

export function syncEngineArtifactInTransaction(
  db: Database.TxOrDb,
  input: {
    taskID: string
    kind: EngineArtifactKind
    label: string
    payload: unknown
    timeCreated: number
    timeUpdated: number
  },
  write: Write,
): void {
  if (!engineArtifactUsesTransportEnvelope(input.kind)) return

  const taskRow = findLiveTaskRow(db, input.taskID)
  if (!taskRow) return
  const admission = admitEngineArtifactEnvelope(input.kind, input.payload, input.taskID)
  if ("diagnostic" in admission) return
  for (const { locator: canonicalLocator, screenshot } of projectResources(admission.envelope, taskRow.projectID)) {
    writeTaskResourceSpaceEntry(
      taskRow,
      {
        taskID: input.taskID,
        ref: canonicalLocator.ref,
        label: input.label,
        screenshot,
        timeCreated: input.timeCreated,
        timeUpdated: input.timeUpdated,
      },
      write,
    )
  }
}

// Only the keys cross batch boundaries. Payloads are decoded one occurrence at a time.
export function* spaceKeys(db: Database.TxOrDb, source: SQL) {
  let after: string | undefined
  for (;;) {
    const page: { cursor: string; id: string }[] = db.all(sql`
      SELECT CAST(key AS TEXT) cursor, id FROM (${source})
      ${after === undefined ? sql`` : sql`WHERE key > CAST(${after} AS INTEGER)`}
      ORDER BY key LIMIT 128`)
    for (const row of page) {
      after = row.cursor
      yield row.id
    }
    if (page.length < 128) break
  }
}

export function projectMessage(db: Database.TxOrDb, messageID: string, write: Write) {
  const message = db.select({ sessionID: MessageTable.session_id, role: sql<string>`json_extract(data, '$.role')` })
    .from(MessageTable).where(eq(MessageTable.id, messageID)).get()
  if (!message) return
  const { sessionID, role } = message
  if (role === "assistant") syncDeliveredSnapshotsInTransaction(db, messageID, write)
  for (const id of spaceKeys(db, sql`SELECT rowid key, id FROM interactive_artifact WHERE message_id=${messageID}`)) {
    const row = db.select().from(InteractiveArtifactTable).where(eq(InteractiveArtifactTable.id, id)).get()!
    syncInteractiveArtifactInTransaction(db, {
      record: { id, messageID, sessionID, payload: row.payload, timeCreated: row.time_created, timeUpdated: row.time_updated },
    }, write)
  }
  for (const partID of spaceKeys(db, sql`
      SELECT rowid key, id FROM part WHERE message_id=${messageID} AND json_extract(data,'$.type')='file'`)) {
    const row = db.select().from(PartTable).where(eq(PartTable.id, partID)).get()!
    syncAssistantFilePartInTransaction(db, {
      partID, messageID, sessionID, messageRole: role, partData: row.data,
      timeCreated: row.time_created, timeUpdated: row.time_updated,
    }, write)
  }
  for (const toolPartID of spaceKeys(db, sql`
      SELECT r.rowid key, r.id FROM tool_part_request r JOIN tool_part_outcome o ON o.request_part_id=r.id
      WHERE r.message_id=${messageID} AND json_array_length(o.data,'$.attachments')>0`)) {
    const row = db.select({ toolName: sql<string>`json_extract(${ToolPartRequestTable.data}, '$.tool')`,
      outcome: ToolPartOutcomeTable.data, time: ToolPartOutcomeTable.time_created })
      .from(ToolPartRequestTable)
      .innerJoin(ToolPartOutcomeTable, eq(ToolPartOutcomeTable.request_part_id, ToolPartRequestTable.id))
      .where(eq(ToolPartRequestTable.id, toolPartID)).get()!
    if (row.outcome.outcome === "completed" && row.outcome.attachments?.length) {
      syncToolOutcomeAttachmentsInTransaction(db, {
        sessionID, messageID, toolPartID, toolName: row.toolName, attachments: row.outcome.attachments,
        timeCreated: row.time, completedAt: row.outcome.time?.end,
      }, write)
    }
  }
}
