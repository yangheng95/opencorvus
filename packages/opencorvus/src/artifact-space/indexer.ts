import {
  attachmentNameFromUrl,
  type ArtifactSpaceCategory,
  type ArtifactSpaceDownloadTarget,
  type ArtifactSpaceLocator,
  type ArtifactSpaceOwnerKind,
  type ArtifactSpaceSourceKind,
} from "@opencorvus-ai/transport-protocol"
import { Database, and, eq, sql } from "@/storage/db"
import { ArtifactSpaceEntryTable } from "./artifact-space.sql"
import { EngineArtifactTable, EngineTaskTable, type EngineArtifactKind } from "@/engine/engine.sql"
import { engineArtifactUsesTransportEnvelope } from "@/engine/artifact-catalog-metadata"
import { EngineArtifactEnvelopeSchema } from "@opencorvus-ai/plugin/artifact-catalog"
import { ProjectTable } from "@/project/project.sql"
import { MessageTable, PartTable, SessionTable, ToolPartOutcomeTable, ToolPartRequestTable, type PartData } from "@/session/session.sql"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { taskNotDeleted } from "@/engine/task-scope"
import { memoryIndexTextV1 } from "@/memory/search-text"
import type { InteractiveArtifactRecord } from "@/interactive-artifact/schema"
import {
  basenameOfPath,
  boundedSearchText,
  categoryForInteractiveRenderer,
  categoryForMimeAndPath,
  extractInteractivePreviewMeta,
  interactiveSpaceEntryID,
  isEditableOfficeSourceMime,
  isInternalReceiptOrNoiseAttachment,
  isScreenshotToolName,
  ownerKindFromSession,
  sessionFileSpaceEntryID,
  sideChatSourceSessionID,
  taskResourceSpaceEntryID,
} from "./classify"
import { emitArtifactSpaceChangedAfterCommit } from "./events"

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

function resolveCanonicalSessionOwnerInTransaction(
  db: Database.TxOrDb,
  initialSessionID: string,
): {
  ownerKind: ArtifactSpaceOwnerKind
  ownerID: string
  ownerTitle: string
  taskID: string | null
} | null {
  let cursor: string | null = initialSessionID
  const visited = new Set<string>()
  let rootSession:
    | {
        id: string
        kind: string
        title: string
        metadata: Record<string, unknown> | undefined
      }
    | undefined

  while (cursor && !visited.has(cursor)) {
    visited.add(cursor)
    const session = db
      .select({
        id: SessionTable.id,
        kind: SessionTable.kind,
        title: SessionTable.title,
        parentID: SessionTable.parent_id,
        metadata: SessionTable.metadata,
      })
      .from(SessionTable)
      .where(and(eq(SessionTable.id, cursor), sessionNotDeletedSql(sql`${SessionTable.id}`)))
      .get()
    if (!session) return null
    const task = db
      .select({ id: EngineTaskTable.id, title: EngineTaskTable.title })
      .from(EngineTaskTable)
      .where(and(eq(EngineTaskTable.session_id, session.id), taskNotDeleted))
      .get()
    if (task) {
      return {
        ownerKind: "task",
        ownerID: task.id,
        ownerTitle: task.title || session.title || task.id,
        taskID: task.id,
      }
    }
    const meta = asRecord(session.metadata)
    rootSession = { id: session.id, kind: session.kind, title: session.title, metadata: meta }
    const nextParent = session.parentID ?? sideChatSourceSessionID(meta) ?? null
    cursor = nextParent && !visited.has(nextParent) ? nextParent : null
  }

  if (!rootSession) return null
  const ownerKind = ownerKindFromSession({
    kind: rootSession.kind,
    metadata: rootSession.metadata,
    taskID: null,
  })
  return {
    ownerKind,
    ownerID: rootSession.id,
    ownerTitle: rootSession.title || rootSession.id,
    taskID: null,
  }
}

function resolveSessionOwnerContextInTransaction(
  db: Database.TxOrDb,
  sessionID: string,
  messageID: string,
): SessionOwnerContext | null {
  const row = db
    .select({
      projectID: SessionTable.project_id,
      directory: ProjectTable.worktree,
      replayRunID: ProjectTable.replay_run_id,
      sessionKind: SessionTable.kind,
      messageData: MessageTable.data,
    })
    .from(MessageTable)
    .innerJoin(SessionTable, eq(MessageTable.session_id, SessionTable.id))
    .innerJoin(ProjectTable, eq(SessionTable.project_id, ProjectTable.id))
    .where(and(eq(MessageTable.id, messageID), sessionNotDeletedSql(sql`${SessionTable.id}`)))
    .get()

  if (!row || row.replayRunID !== null || row.sessionKind === "system") return null
  const owner = resolveCanonicalSessionOwnerInTransaction(db, sessionID)
  if (!owner) return null
  const msgData = asRecord(row.messageData)
  const isForkCopy = msgData && msgData.copySources !== undefined && msgData.copySources !== null ? 1 : 0

  return {
    projectID: row.projectID,
    directory: row.directory,
    ownerKind: owner.ownerKind,
    ownerID: owner.ownerID,
    ownerTitle: owner.ownerTitle,
    sessionID,
    taskID: owner.taskID,
    isForkCopy,
  }
}

function upsertSpaceEntryInTransaction(
  db: Database.TxOrDb,
  values: typeof ArtifactSpaceEntryTable.$inferInsert,
): void {
  db.insert(ArtifactSpaceEntryTable)
    .values(values)
    .onConflictDoUpdate({
      target: ArtifactSpaceEntryTable.id,
      set: {
        project_id: values.project_id,
        directory: values.directory,
        owner_kind: values.owner_kind,
        owner_id: values.owner_id,
        owner_title: values.owner_title,
        session_id: values.session_id,
        task_id: values.task_id,
        message_id: values.message_id,
        source_kind: values.source_kind,
        category: values.category,
        renderer_or_mime: values.renderer_or_mime,
        title: values.title,
        subtitle: values.subtitle,
        byte_size: values.byte_size,
        cover_url: values.cover_url,
        source_download_json: values.source_download_json,
        locator_json: values.locator_json,
        is_fork_copy: values.is_fork_copy,
        search_text: values.search_text,
        time_created: values.time_created,
        time_updated: values.time_updated,
      },
    })
    .run()

  const entryRow = db.all<{ rowid: number }>(
    sql`SELECT rowid FROM artifact_space_entry WHERE id = ${values.id} LIMIT 1`,
  )[0]
  if (entryRow) {
    db.run(sql`DELETE FROM artifact_space_fts WHERE rowid = ${entryRow.rowid}`)
    db.run(
      sql`INSERT INTO artifact_space_fts(rowid, title, subtitle, owner_title, search_text, entry_id, project_id)
          VALUES(
            ${entryRow.rowid},
            ${memoryIndexTextV1(values.title)},
            ${memoryIndexTextV1(values.subtitle ?? "")},
            ${memoryIndexTextV1(values.owner_title ?? "")},
            ${memoryIndexTextV1(values.search_text ?? "")},
            ${values.id},
            ${values.project_id}
          )`,
    )
  }

  emitArtifactSpaceChangedAfterCommit({
    projectID: values.project_id,
    directory: values.directory,
    entryID: values.id,
    action: "upserted",
  })
}

export type ToolAttachmentInput = {
  url: string
  mime: string
  filename?: string
  size?: number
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
    .where(eq(ToolPartRequestTable.id, toolPartID))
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
    toolAttachments.push({ url, mime, ...(filename ? { filename } : {}), ...(size !== undefined ? { size } : {}) })
  }
  return { toolName, toolAttachments }
}

export function syncInteractiveArtifactInTransaction(
  db: Database.TxOrDb,
  input: {
    record: InteractiveArtifactRecord
    toolName?: string
    toolAttachments?: readonly ToolAttachmentInput[]
  },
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
    for (const att of resolvedToolAttachments) {
      if (!att.url || !att.mime) continue
      if (isInternalReceiptOrNoiseAttachment(att)) continue
      if (!officeSourceDownload && isEditableOfficeSourceMime(att.mime, att.filename)) {
        officeSourceMime = att.mime
        officeSourceFilename = att.filename?.trim() || basenameOfPath(att.url)
        officeByteSize =
          typeof att.size === "number" && Number.isFinite(att.size) ? Math.max(0, Math.floor(att.size)) : null
        officeSourceDownload = {
          kind: "attachment",
          url: att.url,
          mime: att.mime,
          ...(officeSourceFilename ? { filename: officeSourceFilename } : {}),
          ...(officeByteSize !== null ? { bytes: officeByteSize } : {}),
        }
        continue
      }
      if (!officeCoverUrl && att.mime.toLowerCase().startsWith("image/")) {
        officeCoverUrl = att.url
      }
    }
  }

  const category = categoryForInteractiveRenderer(meta.renderer, {
    officeSourceMime,
    officeSourceFilename,
    payload,
  })
  const sourceKind: ArtifactSpaceSourceKind = isWorkOfficeDeliver ? "work_office" : "interactive"
  const sourceDownload = officeSourceDownload ?? meta.sourceDownload
  const coverUrl = officeCoverUrl ?? meta.coverUrl
  const byteSize = officeByteSize ?? meta.byteSize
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

  upsertSpaceEntryInTransaction(db, {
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
    byte_size: byteSize,
    cover_url: coverUrl,
    source_download_json: sourceDownload ? JSON.stringify(sourceDownload) : null,
    locator_json: JSON.stringify(locator),
    is_fork_copy: ctx.isForkCopy,
    search_text: boundedSearchText([meta.searchText, officeSourceFilename, ctx.ownerTitle]),
    time_created: input.record.timeCreated,
    time_updated: input.record.timeUpdated,
  })
}

export function syncToolOutcomeAttachmentsInTransaction(
  db: Database.TxOrDb,
  input: {
    sessionID: string
    messageID: string
    toolPartID: string
    toolName: string
    attachments: readonly ToolAttachmentInput[]
    timeCreated: number
  },
): void {
  if (!input.attachments.length) return
  if (input.toolName === "work_artifact_deliver" || input.toolName === "work_artifact_validate") return
  const ctx = resolveSessionOwnerContextInTransaction(db, input.sessionID, input.messageID)
  if (!ctx) return

  const screenshotTool = isScreenshotToolName(input.toolName)
  for (const att of input.attachments) {
    const url = att.url?.trim() ?? ""
    const mime = att.mime?.trim() ?? ""
    const filename = att.filename?.trim() || basenameOfPath(url)
    if (!url || !mime || !attachmentNameFromUrl(url)) continue
    if (isInternalReceiptOrNoiseAttachment({ url, mime, filename })) continue

    const category: ArtifactSpaceCategory = categoryForMimeAndPath(mime, filename, {
      isScreenshotTool: screenshotTool,
    })
    const isImage = mime.toLowerCase().startsWith("image/")
    const size = typeof att.size === "number" && Number.isFinite(att.size) ? Math.max(0, Math.floor(att.size)) : null
    const download: ArtifactSpaceDownloadTarget = {
      kind: "attachment",
      url,
      mime,
      filename,
      ...(size !== null ? { bytes: size } : {}),
    }
    const locator: ArtifactSpaceLocator = {
      kind: "session_file",
      sessionID: input.sessionID,
      messageID: input.messageID,
      url,
      mime,
      filename,
    }

    upsertSpaceEntryInTransaction(db, {
      id: sessionFileSpaceEntryID(input.messageID, `${input.toolPartID}:${url}`),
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
      subtitle: input.toolName || null,
      byte_size: size,
      cover_url: isImage ? url : null,
      source_download_json: JSON.stringify(download),
      locator_json: JSON.stringify(locator),
      is_fork_copy: ctx.isForkCopy,
      search_text: boundedSearchText([filename, mime, input.toolName, ctx.ownerTitle]),
      time_created: input.timeCreated,
      time_updated: input.timeCreated,
    })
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
): void {
  if (input.messageRole !== "assistant") return
  const part = asRecord(input.partData)
  if (!part || part.type !== "file") return
  const url = typeof part.url === "string" ? part.url.trim() : ""
  const mime = typeof part.mime === "string" ? part.mime.trim() : ""
  const filename = typeof part.filename === "string" && part.filename.trim() ? part.filename.trim() : basenameOfPath(url)
  if (!url || !mime || !attachmentNameFromUrl(url)) return
  if (isInternalReceiptOrNoiseAttachment({ url, mime, filename })) return

  const ctx = resolveSessionOwnerContextInTransaction(db, input.sessionID, input.messageID)
  if (!ctx) return

  const category = categoryForMimeAndPath(mime, filename)
  const isImage = mime.toLowerCase().startsWith("image/")
  const download: ArtifactSpaceDownloadTarget = { kind: "attachment", url, mime, filename }
  const locator: ArtifactSpaceLocator = {
    kind: "session_file",
    sessionID: input.sessionID,
    messageID: input.messageID,
    url,
    mime,
    filename,
  }

  upsertSpaceEntryInTransaction(db, {
    id: sessionFileSpaceEntryID(input.messageID, `${input.partID}:${url}`),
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
    subtitle: null,
    byte_size: null,
    cover_url: isImage ? url : null,
    source_download_json: JSON.stringify(download),
    locator_json: JSON.stringify(locator),
    is_fork_copy: ctx.isForkCopy,
    search_text: boundedSearchText([filename, mime, ctx.ownerTitle]),
    time_created: input.timeCreated,
    time_updated: input.timeUpdated,
  })
}

function buildResourceIdentity(ref: Record<string, unknown>): string | undefined {
  const snapshot = asRecord(ref.snapshot)
  if (!snapshot) return undefined
  const fields = [
    snapshot.schema_version,
    snapshot.project_id,
    snapshot.task_id,
    snapshot.snapshot_id,
    snapshot.manifest_sha256,
    ref.tree,
    ref.path,
    ref.media_type,
    ref.bytes,
    ref.sha256,
  ]
  if (fields.some((field) => field === undefined || field === null || field === "")) return undefined
  return fields.map(String).join("\u0000")
}

function collectValidTaskResourceEntryIDsInTransaction(db: Database.TxOrDb, taskID: string): Set<string> {
  const valid = new Set<string>()
  const rows = db
    .select({ kind: EngineArtifactTable.kind, payload: EngineArtifactTable.payload })
    .from(EngineArtifactTable)
    .where(eq(EngineArtifactTable.task_id, taskID))
    .all()
  for (const row of rows) {
    if (!engineArtifactUsesTransportEnvelope(row.kind)) continue
    const parsed = EngineArtifactEnvelopeSchema.safeParse(row.payload)
    if (!parsed.success) continue
    for (const item of parsed.data.resources) {
      const ref = asRecord(item)
      if (!ref) continue
      const resourcePath = typeof ref.path === "string" ? ref.path.trim() : ""
      const mediaType = typeof ref.media_type === "string" ? ref.media_type.trim() : "application/octet-stream"
      const identity = buildResourceIdentity(ref)
      if (!resourcePath || !identity) continue
      if (isInternalReceiptOrNoiseAttachment({ mime: mediaType, filename: resourcePath })) continue
      valid.add(taskResourceSpaceEntryID(taskID, identity))
    }
  }
  return valid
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
    reconcileRemoved?: boolean
  },
): void {
  if (!engineArtifactUsesTransportEnvelope(input.kind)) return

  const taskRow = db
    .select({
      projectID: EngineTaskTable.project_id,
      directory: ProjectTable.worktree,
      replayRunID: ProjectTable.replay_run_id,
      title: EngineTaskTable.title,
      sessionID: EngineTaskTable.session_id,
    })
    .from(EngineTaskTable)
    .innerJoin(ProjectTable, eq(EngineTaskTable.project_id, ProjectTable.id))
    .where(and(eq(EngineTaskTable.id, input.taskID), taskNotDeleted))
    .get()
  if (!taskRow || taskRow.replayRunID !== null) return

  const parsedEnvelope = EngineArtifactEnvelopeSchema.safeParse(input.payload)
  const resources = parsedEnvelope.success ? parsedEnvelope.data.resources : []

  for (const item of resources) {
    const ref = asRecord(item)
    if (!ref) continue
    const resourcePath = typeof ref.path === "string" ? ref.path.trim() : ""
    const mediaType = typeof ref.media_type === "string" ? ref.media_type.trim() : "application/octet-stream"
    const identity = buildResourceIdentity(ref)
    if (!resourcePath || !identity) continue
    if (isInternalReceiptOrNoiseAttachment({ mime: mediaType, filename: resourcePath })) continue

    const bytes = typeof ref.bytes === "number" && Number.isFinite(ref.bytes) ? Math.max(0, Math.floor(ref.bytes)) : null
    const title = basenameOfPath(resourcePath)
    const dirHint = resourcePath.includes("/") ? resourcePath.slice(0, resourcePath.lastIndexOf("/")) : null
    const canonicalLocator = { source: "task_artifact_resource", ref }
    const category = categoryForMimeAndPath(mediaType, resourcePath)
    const download: ArtifactSpaceDownloadTarget = {
      kind: "task_resource",
      taskID: input.taskID,
      locator: canonicalLocator,
      filename: resourcePath,
      mime: mediaType,
      ...(bytes !== null ? { bytes } : {}),
    }
    const locator: ArtifactSpaceLocator = {
      kind: "task_resource",
      taskID: input.taskID,
      locator: canonicalLocator,
      path: resourcePath,
      mediaType,
    }

    upsertSpaceEntryInTransaction(db, {
      id: taskResourceSpaceEntryID(input.taskID, identity),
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
      search_text: boundedSearchText([title, resourcePath, input.label, mediaType, taskRow.title]),
      time_created: input.timeCreated,
      time_updated: input.timeUpdated,
    })
  }

  if (input.reconcileRemoved) {
    const validIDs = collectValidTaskResourceEntryIDsInTransaction(db, input.taskID)
    const existingRows = db
      .select({ id: ArtifactSpaceEntryTable.id })
      .from(ArtifactSpaceEntryTable)
      .where(
        and(
          eq(ArtifactSpaceEntryTable.task_id, input.taskID),
          eq(ArtifactSpaceEntryTable.source_kind, "task_resource"),
        ),
      )
      .all()
    for (const existing of existingRows) {
      if (validIDs.has(existing.id)) continue
      db.delete(ArtifactSpaceEntryTable).where(eq(ArtifactSpaceEntryTable.id, existing.id)).run()
      emitArtifactSpaceChangedAfterCommit({
        projectID: taskRow.projectID,
        directory: taskRow.directory,
        entryID: existing.id,
        action: "removed",
      })
    }
  }
}

export function removeSessionFilePartInTransaction(
  db: Database.TxOrDb,
  input: { messageID: string; partID: string; url?: string | null },
): void {
  const trimmedUrl = typeof input.url === "string" ? input.url.trim() : ""
  if (!trimmedUrl) return
  const entryID = sessionFileSpaceEntryID(input.messageID, `${input.partID}:${trimmedUrl}`)
  const removed = db
    .delete(ArtifactSpaceEntryTable)
    .where(eq(ArtifactSpaceEntryTable.id, entryID))
    .returning({
      id: ArtifactSpaceEntryTable.id,
      projectID: ArtifactSpaceEntryTable.project_id,
      directory: ArtifactSpaceEntryTable.directory,
    })
    .get()
  if (!removed) return
  emitArtifactSpaceChangedAfterCommit({
    projectID: removed.projectID,
    directory: removed.directory,
    entryID: removed.id,
    action: "removed",
  })
}

export function notifyRemovedForMessageInTransaction(db: Database.TxOrDb, messageID: string): void {
  const existing = db
    .select({
      projectID: ArtifactSpaceEntryTable.project_id,
      directory: ArtifactSpaceEntryTable.directory,
    })
    .from(ArtifactSpaceEntryTable)
    .where(eq(ArtifactSpaceEntryTable.message_id, messageID))
    .limit(1)
    .get()
  if (!existing) return
  emitArtifactSpaceChangedAfterCommit({
    projectID: existing.projectID,
    directory: existing.directory,
    action: "removed",
  })
}
