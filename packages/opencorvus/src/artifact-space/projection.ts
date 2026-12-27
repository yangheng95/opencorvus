import { BROWSER_PREVIEW_EVIDENCE_ARTIFACT_TYPE } from "@/engine/artifact-catalog-constants"
import { BrowserPreviewCaptureToolID } from "@/tool/browser-preview-tool-ids"
import { officeDeliverySource } from "@/work-artifact/office-delivery"
import {
  attachmentNameFromUrl,
  ATTACHMENT_WRITE_URL_PATTERN,
  ArtifactSpaceTaskResourceLocatorPayload,
  sanitizeAttachmentDownloadFilename,
  type ArtifactSpaceDownloadTarget,
  type ArtifactSpaceLocator,
  type ArtifactSpaceOwnerKind,
  type ArtifactSpaceSourceKind,
} from "@opencorvus-ai/transport-protocol"
import { and, eq, sql, type SQL } from "drizzle-orm"
import type { Database } from "@/storage/db"
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import {
  TaskArtifactSnapshotIdentitySchema,
  TaskArtifactSnapshotManifestSchema,
  type TaskArtifactRef,
  type TaskArtifactSnapshotIdentity,
  type TaskArtifactSnapshotManifest,
} from "@opencorvus-ai/plugin/task-artifact"
import { attachmentStorageDir, metadataPath, parseReferenceMetadata } from "@/storage/attachment-metadata"
import type { ArtifactSpaceEntryTable } from "./artifact-space.sql"
import { EngineArtifactTable, type EngineArtifactKind } from "@/engine/engine.sql"
import { admitEngineArtifactEnvelope, engineArtifactUsesTransportEnvelope } from "@/engine/artifact-catalog-metadata"
import { EngineArtifactEnvelopeSchema, type EngineArtifactEnvelope } from "@opencorvus-ai/plugin/artifact-catalog"
import { resourceIdentity } from "@/engine/artifact-resource-identity"
import { InteractiveArtifactTable, MessageTable, PartTable, ToolPartOutcomeTable, ToolPartRequestTable, type PartData } from "@/session/session.sql"
import type { InteractiveArtifactRecord } from "@/interactive-artifact/schema"
import {
  basenameOfPath,
  boundedSearchText,
  categoryForInteractiveRenderer,
  categoryForMimeAndPath,
  extractInteractivePreviewMeta,
  interactiveSpaceEntryID,
  isInternalReceiptOrNoiseAttachment,
  isScreenshotToolName,
  ownerKindFromSession,
  sessionFileSpaceEntryID,
  sideChatSourceSessionID,
  taskResourceSpaceEntryID,
} from "./classify"


type SessionOwnerContext = {
  projectID: string
  directory: string
  ownerKind: ArtifactSpaceOwnerKind
  ownerID: string
  ownerTitle: string
  sessionID: string
  taskID: string | null
  isForkCopy: number
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

export type SpaceEntry = typeof ArtifactSpaceEntryTable.$inferInsert
type Write = (row: SpaceEntry) => void

type OwnerNode = {
  id: string
  projectID: string
  directory: string
  kind: string
  title: string
  parentID: string | null
  metadata: string | null
  taskID: string | null
  taskProject: string | null
  taskTitle: string | null
  deleted: number
}

function resolveSessionOwnerContextInTransaction(
  db: Database.TxOrDb, sessionID: string, messageID: string,
): SessionOwnerContext | null {
  const message = db.get<{ isForkCopy: number }>(sql`
    SELECT json_extract(data, '$.copySources') IS NOT NULL AS isForkCopy
    FROM message WHERE id=${messageID} AND session_id=${sessionID}`)
  if (!message) return null
  let cursor: string | undefined = sessionID
  const visited = new Set<string>()
  let projectID: string | undefined
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor)
    // Join every durable Task first. Filtering tombstones in the join would
    // silently reclassify retained Task messages as ordinary conversations.
    const nodes: OwnerNode[] = db.all<OwnerNode>(sql`
      SELECT s.id, s.project_id projectID, p.worktree directory, s.kind, s.title,
             s.parent_id parentID, s.metadata, t.id taskID, t.project_id taskProject, t.title taskTitle,
             (EXISTS (SELECT 1 FROM protocol_event WHERE aggregate_type='session'
                      AND aggregate_id=s.id AND type='session.deleted')
              OR EXISTS (SELECT 1 FROM protocol_event WHERE aggregate_type='task'
                      AND aggregate_id=t.id AND type='task.deleted')) deleted
      FROM session s JOIN project p ON p.id=s.project_id
      LEFT JOIN engine_task t ON t.session_id=s.id
      WHERE s.id=${cursor} AND p.replay_run_id IS NULL LIMIT 2`)
    const row = nodes[0]
    if (!row || nodes.length !== 1 || row.deleted || row.kind === "system") return null
    projectID ??= row.projectID
    if (row.projectID !== projectID || (row.taskID && row.taskProject !== projectID)) return null
    const metadata = row.metadata ? asRecord(JSON.parse(row.metadata)) : undefined
    const parent = row.parentID ?? sideChatSourceSessionID(metadata)
    if (row.taskID || !parent) {
      return {
        projectID, directory: row.directory, sessionID, taskID: row.taskID,
        ownerID: row.taskID ?? row.id,
        ownerKind: ownerKindFromSession({ kind: row.kind, metadata, taskID: row.taskID }),
        ownerTitle: row.taskID ? row.taskTitle || row.taskID : row.title || row.id,
        isForkCopy: message.isForkCopy,
      }
    }
    cursor = parent
  }
  return null
}

function fileIdentity(db: Database.TxOrDb, ctx: SessionOwnerContext, url: string, size?: number) {
  const located = attachmentNameFromUrl(url)
  if (located?.projectID !== ctx.projectID) return
  const sha = ATTACHMENT_WRITE_URL_PATTERN.exec(url)?.[1]
  let bytes = typeof size === "number" && Number.isSafeInteger(size) && size >= 0 ? size : undefined
  if (sha && bytes === undefined && /^[a-f0-9]{64}\.[a-zA-Z0-9_-]+$/.test(located.name)) {
    const file = db.get<{ file: string }>(sql`SELECT file FROM pragma_database_list WHERE name='main'`)?.file
    if (file) {
      const sidecar = metadataPath(path.join(attachmentStorageDir(ctx.directory, file), located.name))
      try {
        const stat = fs.lstatSync(sidecar, { throwIfNoEntry: false })
        if (stat?.isFile() && stat.size <= 65536) {
          bytes = parseReferenceMetadata(fs.readFileSync(sidecar, "utf8"), located).size
        }
      } catch {
        // Detached histories may have only the durable URL and no readable sidecar.
      }
    }
  }
  return { ...(sha ? { sha } : {}), ...(bytes !== undefined ? { bytes } : {}) }
}

// Keep a bounded, replaceable owner prefix separate from the bounded
// content. A short rename can then restore the exact same text as repair.
export function ownerSearchText(title: string, content: string) {
  return boundedSearchText([title]) + "\n" + content
}

export type ToolAttachmentInput = {
  url: string
  mime: string
  filename?: string
  size?: number
  byteSize?: number
  sourceSha?: string
}

function resolvePersistedToolContextForInteractiveArtifact(
  db: Database.TxOrDb,
  messageID: string,
  artifactID: string,
): { toolName: string; toolAttachments: ToolAttachmentInput[] } | undefined {
  const displayPart = db
    .select({ data: PartTable.data })
    .from(PartTable)
    .where(
      and(
        eq(PartTable.message_id, messageID),
        sql`json_extract(${PartTable.data}, '$.type') = 'interactive-artifact'`,
        sql`json_extract(${PartTable.data}, '$.artifactID') = ${artifactID}`,
      ),
    )
    .get()
  const displayData = asRecord(displayPart?.data)
  const toolPartID = typeof displayData?.toolPartID === "string" ? displayData.toolPartID.trim() : ""
  if (!toolPartID) return undefined
  const req = db
    .select({ data: ToolPartRequestTable.data })
    .from(ToolPartRequestTable)
    .where(and(eq(ToolPartRequestTable.id, toolPartID), eq(ToolPartRequestTable.message_id, messageID)))
    .get()
  const reqData = asRecord(req?.data)
  const toolName = typeof reqData?.tool === "string" ? reqData.tool.trim() : ""
  if (!toolName) return undefined
  const outcome = db
    .select({ data: ToolPartOutcomeTable.data })
    .from(ToolPartOutcomeTable)
    .where(eq(ToolPartOutcomeTable.request_part_id, toolPartID))
    .get()
  const outcomeData = asRecord(outcome?.data)
  const sourceSha = asRecord(outcomeData?.metadata)?.sourceSha
  const rawAttachments = Array.isArray(outcomeData?.attachments) ? outcomeData.attachments : []
  const toolAttachments: ToolAttachmentInput[] = []
  for (const item of rawAttachments) {
    const rec = asRecord(item)
    if (!rec) continue
    const url = typeof rec.url === "string" ? rec.url.trim() : ""
    const mime = typeof rec.mime === "string" ? rec.mime.trim() : ""
    if (!url || !mime) continue
    const filename = typeof rec.filename === "string" && rec.filename.trim() ? rec.filename.trim() : undefined
    const size = typeof rec.size === "number" && Number.isFinite(rec.size) ? rec.size : undefined
    toolAttachments.push({ url, mime, ...(typeof sourceSha === "string" ? { sourceSha } : {}), ...(filename ? { filename } : {}), ...(size !== undefined ? { size } : {}) })
  }
  return { toolName, toolAttachments }
}

export function syncInteractiveArtifactInTransaction(
  db: Database.TxOrDb,
  input: {
    record: Pick<InteractiveArtifactRecord, "id" | "messageID" | "sessionID" | "payload" | "timeCreated" | "timeUpdated">
    toolName?: string
    toolAttachments?: readonly ToolAttachmentInput[]
  },
  write: Write,
): void {
  const ctx = resolveSessionOwnerContextInTransaction(db, input.record.sessionID, input.record.messageID)
  if (!ctx) return

  const payload = asRecord(input.record.payload)
  if (!payload) return
  const meta = extractInteractivePreviewMeta(payload)
  const persistedTool =
    input.toolName === undefined
      ? resolvePersistedToolContextForInteractiveArtifact(db, input.record.messageID, input.record.id)
      : undefined
  const resolvedToolName = input.toolName ?? persistedTool?.toolName
  const resolvedToolAttachments = input.toolAttachments ?? persistedTool?.toolAttachments
  const isWorkOfficeDeliver = resolvedToolName === "work_artifact_deliver"

  let officeSourceDownload: ArtifactSpaceDownloadTarget | null = null
  let officeCoverUrl = meta.coverUrl
  let officeSourceMime: string | null = null
  let officeSourceFilename: string | null = null
  let officeByteSize: number | null = null

  if (isWorkOfficeDeliver && resolvedToolAttachments?.length) {
    const attachments = resolvedToolAttachments.filter(att =>
      attachmentNameFromUrl(att.url)?.projectID === ctx.projectID && !isInternalReceiptOrNoiseAttachment(att),
    )
    const source = officeDeliverySource(attachments, attachments.find(att => att.sourceSha)?.sourceSha)
    if (source) {
      const identity = fileIdentity(db, ctx, source.url, source.byteSize ?? source.size)
      officeSourceMime = source.mime
      officeSourceFilename =
        sanitizeAttachmentDownloadFilename(source.filename) ??
        sanitizeAttachmentDownloadFilename(basenameOfPath(source.url)) ??
        basenameOfPath(source.url)
      officeByteSize = identity?.bytes ?? null
      officeSourceDownload = {
        kind: "attachment", url: source.url, mime: source.mime, filename: officeSourceFilename, ...identity,
      }
    }
    officeCoverUrl ??= attachments.find(att => att.mime.toLowerCase().startsWith("image/"))?.url ?? null
  }

  const category = categoryForInteractiveRenderer(meta.renderer, {
    officeSourceMime,
    officeSourceFilename,
    payload,
  })
  const sourceKind: ArtifactSpaceSourceKind = isWorkOfficeDeliver ? "work_office" : "interactive"
  const sourceDownload = isWorkOfficeDeliver ? officeSourceDownload : meta.sourceDownload
  if (sourceDownload?.kind === "attachment" && attachmentNameFromUrl(sourceDownload.url)?.projectID !== ctx.projectID) return
  const coverUrl = officeCoverUrl && attachmentNameFromUrl(officeCoverUrl)?.projectID === ctx.projectID ? officeCoverUrl : null
  const byteSize = isWorkOfficeDeliver ? officeByteSize : meta.byteSize
  const subtitle =
    officeSourceFilename && meta.subtitle
      ? `${officeSourceFilename} · ${meta.subtitle}`
      : officeSourceFilename ?? meta.subtitle
  const locator: ArtifactSpaceLocator = {
    kind: "interactive",
    sessionID: input.record.sessionID,
    artifactID: input.record.id,
    renderer: meta.renderer,
    messageID: input.record.messageID,
  }

  write({
    id: interactiveSpaceEntryID(input.record.sessionID, input.record.id),
    project_id: ctx.projectID,
    directory: ctx.directory,
    owner_kind: ctx.ownerKind,
    owner_id: ctx.ownerID,
    owner_title: ctx.ownerTitle,
    session_id: ctx.sessionID,
    task_id: ctx.taskID,
    message_id: input.record.messageID,
    source_kind: sourceKind,
    category,
    renderer_or_mime: officeSourceMime ?? meta.renderer,
    title: meta.title,
    subtitle,
    subtitle_metrics_json: meta.subtitleMetrics.length ? JSON.stringify(meta.subtitleMetrics) : null,
    byte_size: byteSize,
    cover_url: coverUrl,
    source_download_json: sourceDownload ? JSON.stringify(sourceDownload) : null,
    locator_json: JSON.stringify(locator),
    is_fork_copy: ctx.isForkCopy,
    search_text: ownerSearchText(ctx.ownerTitle, boundedSearchText([meta.searchText, officeSourceFilename])),
    time_created: input.record.timeCreated,
    time_updated: input.record.timeUpdated,
  })
}

const NON_DELIVERABLE_PREVIEW_TOOLS = new Set([
  "work_artifact_deliver",
  "work_artifact_validate",
  "read",
  "skill",
  "webfetch",
])

export function syncToolOutcomeAttachmentsInTransaction(
  db: Database.TxOrDb,
  input: {
    sessionID: string
    messageID: string
    toolPartID: string
    toolName: string
    attachments: readonly ToolAttachmentInput[]
    timeCreated: number
    completedAt?: number
  },
  write: Write,
): void {
  if (!input.attachments.length) return
  if (NON_DELIVERABLE_PREVIEW_TOOLS.has(input.toolName)) return
  const ctx = resolveSessionOwnerContextInTransaction(db, input.sessionID, input.messageID)
  if (!ctx) return

  const time = input.completedAt ?? input.timeCreated
  for (const attachment of input.attachments) {
    projectFile(db, ctx, {
      partID: input.toolPartID, messageID: input.messageID, toolName: input.toolName,
      timeCreated: time, timeUpdated: time, attachment,
    }, write)
  }
}

export function syncAssistantFilePartInTransaction(
  db: Database.TxOrDb,
  input: {
    partID: string
    messageID: string
    sessionID: string
    messageRole: string
    partData: PartData
    timeCreated: number
    timeUpdated: number
  },
  write: Write,
): void {
  if (input.messageRole !== "assistant") return
  const part = asRecord(input.partData)
  if (!part || part.type !== "file") return
  const ctx = resolveSessionOwnerContextInTransaction(db, input.sessionID, input.messageID)
  if (!ctx || typeof part.url !== "string" || typeof part.mime !== "string") return
  projectFile(db, ctx, {
    ...input, attachment: {
      url: part.url, mime: part.mime,
      filename: typeof part.filename === "string" ? part.filename : undefined,
      size: typeof part.size === "number" ? part.size : undefined,
    },
  }, write)
}

function projectFile(
  db: Database.TxOrDb, ctx: SessionOwnerContext,
  input: {
    attachment: ToolAttachmentInput; messageID: string; partID: string; toolName?: string
    timeCreated: number; timeUpdated: number
  },
  write: Write,
) {
  const { attachment, messageID, toolName } = input
  if (typeof attachment?.url !== "string" || typeof attachment.mime !== "string") return
  const url = attachment.url.trim()
  const mime = attachment.mime.trim()
  const filename =
    sanitizeAttachmentDownloadFilename(attachment.filename) ??
    sanitizeAttachmentDownloadFilename(basenameOfPath(url)) ??
    basenameOfPath(url)
  if (!mime || isInternalReceiptOrNoiseAttachment({ url, mime, filename })) return
  const identity = fileIdentity(db, ctx, url, attachment.size)
  if (!identity) return
  // The capture tool copies the already published task resource into the message
  // for model inspection. Only collapse an exact match in this Task.
  if (toolName === BrowserPreviewCaptureToolID && ctx.taskID && identity.sha &&
    db.get(sql`SELECT 1 FROM engine_artifact a
      JOIN json_each(a.payload, '$.resources') r
      WHERE a.task_id = ${ctx.taskID} AND a.kind = 'browser_preview_evidence'
        AND a.catalog_artifact_type = ${BROWSER_PREVIEW_EVIDENCE_ARTIFACT_TYPE}
        AND r.key = json_extract(a.payload, '$.payload.resource_roles.capture')
        AND json_extract(r.value, '$.sha256') = ${identity.sha}
        AND json_extract(r.value, '$.snapshot.project_id') = ${ctx.projectID}
        AND json_extract(r.value, '$.snapshot.task_id') = ${ctx.taskID}
      LIMIT 1`)) return
  const category = categoryForMimeAndPath(mime, filename, { isScreenshotTool: isScreenshotToolName(toolName ?? "") })
  const download: ArtifactSpaceDownloadTarget = { kind: "attachment", url, mime, filename, ...identity }
  const locator: ArtifactSpaceLocator = {
    ...download, kind: "session_file", sessionID: ctx.sessionID, messageID, filename,
  }
  write({
    id: sessionFileSpaceEntryID(messageID, `${input.partID}:${url}`),
    project_id: ctx.projectID,
    directory: ctx.directory,
    owner_kind: ctx.ownerKind,
    owner_id: ctx.ownerID,
    owner_title: ctx.ownerTitle,
    session_id: ctx.sessionID,
    task_id: ctx.taskID,
    message_id: input.messageID,
    source_kind: "session_file",
    category,
    renderer_or_mime: mime,
    title: filename,
    subtitle: toolName || null,
    byte_size: identity.bytes ?? null,
    cover_url: mime.toLowerCase().startsWith("image/") ? url : null,
    source_download_json: JSON.stringify(download),
    locator_json: JSON.stringify(locator),
    is_fork_copy: ctx.isForkCopy,
    search_text: ownerSearchText(ctx.ownerTitle, boundedSearchText([filename, mime, toolName])),
    time_created: input.timeCreated,
    time_updated: input.timeUpdated,
  })
}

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
  directory: string
  title: string
  sessionID: string | null
}

function findLiveTaskRow(db: Database.TxOrDb, taskID: string): LiveTaskRow | undefined {
  return db.get<LiveTaskRow>(sql`
    SELECT t.project_id projectID, p.worktree directory, t.title, t.session_id sessionID
    FROM engine_task t JOIN project p ON p.id=t.project_id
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
  directory: string
  taskID: string
}): Array<{
  snapshot: TaskArtifactSnapshotIdentity
  manifest: TaskArtifactSnapshotManifest
  resources: TaskArtifactRef[]
}> {
  const snapshotsDir = path.join(ProjectRuntimePaths.taskArtifactRoot(input.directory, input.taskID), "snapshots")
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
