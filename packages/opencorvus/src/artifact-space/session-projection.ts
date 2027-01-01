import { BROWSER_PREVIEW_EVIDENCE_ARTIFACT_TYPE } from "@/engine/artifact-catalog-constants"
import { BrowserPreviewCaptureToolID } from "@/tool/browser-preview-tool-ids"
import { officeDeliverySource } from "@/work-artifact/office-delivery"
import {
  attachmentNameFromUrl, ATTACHMENT_ROUTE_PREFIX, ATTACHMENT_WRITE_URL_PATTERN, sanitizeAttachmentDownloadFilename,
  attachmentDownloadUrl, parseAttachmentResourceUrl, recordedAttachmentEndpoint,
  type ArtifactSpaceDownloadTarget, type ArtifactSpaceLocator, type ArtifactSpaceOwnerKind,
  type ArtifactSpaceSourceKind,
} from "@opencorvus-ai/transport-protocol"
import { and, eq, sql } from "drizzle-orm"
import { createMarkdownParser } from "@opencorvus-ai/util/markdown-preview"
import { acceptedInputMessageIDs, isOrdinaryAssistantInfo, type Info } from "@/session/message-schema"
import { localReadDownload } from "@/session/read-receipt"
import { memoryIndexTextV1 } from "@/memory/search-text"
import type { Database } from "@/storage/db"
import fs from "node:fs"
import path from "node:path"
import { attachmentStorageDir, metadataPath, parseReferenceMetadata } from "@/storage/attachment-metadata"
import type { ArtifactSpaceEntryTable } from "./artifact-space.sql"
import { PartTable, ToolPartOutcomeTable, ToolPartRequestTable, type PartData } from "@/session/session.sql"
import type { InteractiveArtifactRecord } from "@/interactive-artifact/schema"
import {
  basenameOfPath, boundedSearchText, categoryForInteractiveRenderer, categoryForMimeAndPath,
  extractInteractivePreviewMeta, interactiveSpaceEntryID, isInternalReceiptOrNoiseAttachment, isScreenshotToolName,
  ownerKindFromSession, sessionFileSpaceEntryID, sideChatSourceSessionID,
} from "./classify"

type SessionOwnerContext = {
  projectID: string
  projectWorktree: string
  directory: string
  ownerKind: ArtifactSpaceOwnerKind
  ownerID: string
  ownerTitle: string
  sessionID: string
  taskID: string | null
  isForkCopy: number
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

export type SpaceEntry = typeof ArtifactSpaceEntryTable.$inferInsert
export type Write = (row: SpaceEntry) => void

type OwnerNode = {
  id: string
  projectID: string
  projectWorktree: string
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
  let sideChatFallback: SessionOwnerContext | undefined
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor)
    // Join every durable Task first. Filtering tombstones in the join would
    // silently reclassify retained Task messages as ordinary conversations.
    const nodes: OwnerNode[] = db.all<OwnerNode>(sql`
      SELECT s.id, s.project_id projectID, p.worktree projectWorktree, s.directory directory, s.kind, s.title,
             s.parent_id parentID, s.metadata, t.id taskID, t.project_id taskProject, t.title taskTitle,
             (EXISTS (SELECT 1 FROM protocol_event WHERE aggregate_type='session'
                      AND aggregate_id=s.id AND type='session.deleted')
              OR EXISTS (SELECT 1 FROM protocol_event WHERE aggregate_type='task'
                      AND aggregate_id=t.id AND type='task.deleted')) deleted
      FROM session s JOIN project p ON p.id=s.project_id
      LEFT JOIN engine_task t ON t.session_id=s.id
      WHERE s.id=${cursor} AND p.replay_run_id IS NULL LIMIT 2`)
    const row = nodes[0]
    if (!row || nodes.length !== 1 || row.deleted || row.kind === "system") {
      return sideChatFallback ?? null
    }
    projectID ??= row.projectID
    if (row.projectID !== projectID || (row.taskID && row.taskProject !== projectID)) {
      return sideChatFallback ?? null
    }
    const metadata = row.metadata ? asRecord(JSON.parse(row.metadata)) : undefined
    const sideSource = !row.parentID ? sideChatSourceSessionID(metadata) : undefined
    const parent = row.parentID ?? sideSource
    if (row.taskID || !parent) {
      return {
        projectID, projectWorktree: row.projectWorktree, directory: row.directory, sessionID, taskID: row.taskID,
        ownerID: row.taskID ?? row.id,
        ownerKind: ownerKindFromSession({ kind: row.kind, metadata, taskID: row.taskID }),
        ownerTitle: row.taskID ? row.taskTitle || row.taskID : row.title || row.id,
        isForkCopy: message.isForkCopy,
      }
    }
    // An independently retained side chat is its own root session. When its
    // historical source is deleted/tombstoned, original artifacts authored in
    // the surviving side chat retain live ownership under that side chat while
    // inherited copies continue obeying retired source visibility.
    if (cursor === sessionID && sideSource && !message.isForkCopy) {
      sideChatFallback = {
        projectID, projectWorktree: row.projectWorktree, directory: row.directory, sessionID, taskID: null,
        ownerID: row.id,
        ownerKind: ownerKindFromSession({ kind: row.kind, metadata, taskID: null }),
        ownerTitle: row.title || row.id,
        isForkCopy: 0,
      }
    }
    cursor = parent
  }
  return sideChatFallback ?? null
}

export function rehomeLiveSideChatArtifactsOnSourceDeletionInTransaction(
  db: Database.TxOrDb,
  sourceSessionID: string,
  projectID: string,
): number {
  const candidates = db.all<{
    rowid: number
    entryID: string
    entryTitle: string
    entrySubtitle: string | null
    prevOwnerTitle: string
    sessionID: string
    kind: string
    title: string
    metadata: string | null
    searchText: string
  }>(sql`
    SELECT e.rowid AS rowid, e.id AS entryID, e.title AS entryTitle, e.subtitle AS entrySubtitle,
           e.owner_title AS prevOwnerTitle,
           s.id AS sessionID, s.kind AS kind, s.title AS title,
           s.metadata AS metadata, e.search_text AS searchText
    FROM artifact_space_entry e
    JOIN session s ON s.id = e.session_id
    WHERE e.project_id = ${projectID}
      AND e.owner_id = ${sourceSessionID}
      AND e.session_id != ${sourceSessionID}
      AND e.is_fork_copy = 0
      AND s.parent_id IS NULL
      AND json_extract(s.metadata, '$.sideChat.sourceSessionID') = ${sourceSessionID}
      AND NOT EXISTS (
        SELECT 1 FROM protocol_event pe
        WHERE pe.aggregate_type = 'session' AND pe.aggregate_id = s.id AND pe.type = 'session.deleted'
      )
  `)
  for (const row of candidates) {
    const metadata = row.metadata ? asRecord(JSON.parse(row.metadata)) : undefined
    const ownerKind = ownerKindFromSession({ kind: row.kind, metadata, taskID: null })
    const ownerTitle = row.title || row.sessionID
    const prevPrefix = row.prevOwnerTitle ? `${row.prevOwnerTitle}\n` : ""
    const body =
      prevPrefix && row.searchText.startsWith(prevPrefix)
        ? row.searchText.slice(prevPrefix.length)
        : (() => {
            const newline = row.searchText.indexOf("\n")
            return newline >= 0 ? row.searchText.slice(newline + 1) : row.searchText
          })()
    const nextSearch = ownerSearchText(ownerTitle, body)
    db.run(sql`
      UPDATE artifact_space_entry
      SET owner_kind = ${ownerKind},
          owner_id = ${row.sessionID},
          owner_title = ${ownerTitle},
          task_id = NULL,
          search_text = ${nextSearch}
      WHERE id = ${row.entryID}
    `)
    db.run(sql`DELETE FROM artifact_space_fts WHERE rowid = ${row.rowid}`)
    db.run(
      sql`INSERT INTO artifact_space_fts(rowid, title, subtitle, owner_title, search_text, entry_id, project_id)
          VALUES(
            ${row.rowid},
            ${memoryIndexTextV1(row.entryTitle)},
            ${memoryIndexTextV1(row.entrySubtitle ?? "")},
            ${memoryIndexTextV1(ownerTitle)},
            ${memoryIndexTextV1(nextSearch)},
            ${row.entryID},
            ${projectID}
          )`,
    )
  }
  return candidates.length
}

function fileIdentity(db: Database.TxOrDb, ctx: SessionOwnerContext, url: string, size?: number) {
  const located = attachmentNameFromUrl(url)
  if (located?.projectID !== ctx.projectID) return
  const sha = ATTACHMENT_WRITE_URL_PATTERN.exec(url)?.[1]
  let bytes = typeof size === "number" && Number.isSafeInteger(size) && size >= 0 ? size : undefined
  if (sha && bytes === undefined && /^[a-f0-9]{64}\.[a-zA-Z0-9_-]+$/.test(located.name)) {
    const file = db.get<{ file: string }>(sql`SELECT file FROM pragma_database_list WHERE name='main'`)?.file
    if (file) {
      const sidecar = metadataPath(path.join(attachmentStorageDir(ctx.projectWorktree, file), located.name))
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
    knownAttachmentSizes?: ReadonlyMap<string, number>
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
      const identity = fileIdentity(
        db,
        ctx,
        source.url,
        source.byteSize ?? source.size ?? input.knownAttachmentSizes?.get(source.url),
      )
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
    knownAttachmentSizes?: ReadonlyMap<string, number>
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
      knownAttachmentSizes: input.knownAttachmentSizes,
    }, write)
  }
}

const markdown = createMarkdownParser()
export const linkedTextCandidate = sql`json_extract(data,'$.type')='text'
  AND instr(json_extract(data,'$.text'),${ATTACHMENT_ROUTE_PREFIX})>0`

/** A snapshot read alone is a tool fact. Bind it to the reply that actually shared the original. */
export function syncDeliveredSnapshotsInTransaction(db: Database.TxOrDb, messageID: string, write: Write) {
  const parts = db.all<{ text: string }>(sql`
    SELECT json_extract(data,'$.text') text FROM part WHERE message_id=${messageID} AND ${linkedTextCandidate}`)
  if (!parts.length) return
  const message = db.get<{ sessionID: string; data: string }>(sql`
    SELECT session_id sessionID, data FROM message WHERE id=${messageID}`)
  if (!message) return
  const { sessionID } = message
  const info: Info = { ...JSON.parse(message.data), id: messageID, sessionID }
  if (!isOrdinaryAssistantInfo(info) || info.finish !== "stop" || info.error || info.time.completed === undefined) return
  const receipts = db.all<{ id: string; source: string; downloadUrl: string }>(sql`
    SELECT r.id, json_extract(o.data,'$.metadata.source') source,
      json_extract(o.data,'$.metadata.downloadUrl') downloadUrl
    FROM message m JOIN tool_part_request r ON r.message_id=m.id
    JOIN tool_part_outcome o ON o.request_part_id=r.id
    WHERE m.session_id=${sessionID} AND (m.time_created,m.id) <= (${info.time.created},${messageID})
      AND json_extract(m.data,'$.parentID') IN (SELECT value FROM json_each(${JSON.stringify(acceptedInputMessageIDs(info))}))
      AND json_extract(r.data,'$.tool')='read' AND json_extract(r.data,'$.input.asAttachment')=1
      AND json_extract(o.data,'$.outcome')='completed' AND json_type(o.data,'$.metadata.source')='object'
    ORDER BY m.time_created DESC,m.id DESC,r.time_created DESC,r.id DESC`)
  if (!receipts.length) return
  const links = new Set<string>()
  for (const { text } of parts) {
    markdown.walkTokens(markdown.lexer(text), token => {
      if ((token.type === "link" || token.type === "image") && typeof token.href === "string") {
        const resource = parseAttachmentResourceUrl(token.href)
        if (resource) links.add(resource.downloadFilename
          ? attachmentDownloadUrl({ url: resource.url, filename: resource.downloadFilename })
          : resource.url)
      }
    })
  }
  if (!links.size) return
  const ctx = resolveSessionOwnerContextInTransaction(db, sessionID, messageID)
  if (!ctx) return
  for (const receipt of receipts) {
    const source = JSON.parse(receipt.source)
    const file = recordedAttachmentEndpoint(source)
    if (!file?.filename || file.projectID !== ctx.projectID || typeof source.mime !== "string") continue
    const download = localReadDownload({ source, downloadUrl: receipt.downloadUrl })
    if (!download) continue
    const named = links.delete(download)
    const canonical = links.delete(file.url)
    if (!named && !canonical) continue
    projectFile(db, ctx, {
      partID: receipt.id, messageID, timeCreated: info.time.completed, timeUpdated: info.time.completed,
      attachment: { url: file.url, filename: file.filename, mime: source.mime, size: file.bytes },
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
    knownAttachmentSizes?: ReadonlyMap<string, number>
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
    knownAttachmentSizes?: ReadonlyMap<string, number>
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
  const identity = fileIdentity(db, ctx, url, attachment.size ?? input.knownAttachmentSizes?.get(url))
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
