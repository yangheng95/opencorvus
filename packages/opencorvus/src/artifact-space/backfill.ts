import type { Database as SQLite } from "bun:sqlite"
import {
  attachmentNameFromUrl,
  type ArtifactSpaceCategory,
  type ArtifactSpaceDownloadTarget,
  type ArtifactSpaceLocator,
  type ArtifactSpaceOwnerKind,
  type ArtifactSpaceSourceKind,
} from "@opencorvus-ai/transport-protocol"
import { memoryIndexTextV1 } from "@/memory/search-text"
import { queryAllFinalized } from "@/storage/sqlite-statement"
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

const TRANSPORT_ENVELOPE_KINDS = new Set(["expert_output", "browser_preview_evidence", "frontend_research_brief"])

type UpsertRow = {
  id: string
  project_id: string
  directory: string
  owner_kind: ArtifactSpaceOwnerKind
  owner_id: string
  owner_title: string
  session_id: string | null
  task_id: string | null
  message_id: string | null
  source_kind: ArtifactSpaceSourceKind
  category: ArtifactSpaceCategory
  renderer_or_mime: string
  title: string
  subtitle: string | null
  byte_size: number | null
  cover_url: string | null
  source_download_json: string | null
  locator_json: string
  is_fork_copy: number
  search_text: string
  time_created: number
  time_updated: number
}

function safeParseJson(raw: string | null | undefined): unknown {
  if (!raw) return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

type ResolvedSessionOwner = {
  ownerKind: ArtifactSpaceOwnerKind
  ownerID: string
  ownerTitle: string
  taskID: string | null
}

function extractWorkOfficeMergeFromAttachments(
  attachments: unknown,
  fallbackCoverUrl: string | null,
): {
  sourceDownload: ArtifactSpaceDownloadTarget | null
  coverUrl: string | null
  sourceMime: string | null
  sourceFilename: string | null
  byteSize: number | null
} {
  const list = Array.isArray(attachments) ? attachments : []
  let sourceDownload: ArtifactSpaceDownloadTarget | null = null
  let coverUrl = fallbackCoverUrl
  let sourceMime: string | null = null
  let sourceFilename: string | null = null
  let byteSize: number | null = null

  for (const item of list) {
    const rec = asRecord(item)
    if (!rec) continue
    const url = typeof rec.url === "string" ? rec.url.trim() : ""
    const mime = typeof rec.mime === "string" ? rec.mime.trim() : ""
    const filename = typeof rec.filename === "string" ? rec.filename.trim() : ""
    if (!url || !mime) continue
    if (isInternalReceiptOrNoiseAttachment({ url, mime, filename })) continue
    if (!sourceDownload && isEditableOfficeSourceMime(mime, filename)) {
      sourceMime = mime
      sourceFilename = filename || basenameOfPath(url)
      const size = typeof rec.size === "number" && Number.isFinite(rec.size) ? Math.max(0, Math.floor(rec.size)) : undefined
      if (size !== undefined) byteSize = size
      sourceDownload = {
        kind: "attachment",
        url,
        mime,
        ...(sourceFilename ? { filename: sourceFilename } : {}),
        ...(size !== undefined ? { bytes: size } : {}),
      }
      continue
    }
    if (!coverUrl && mime.toLowerCase().startsWith("image/")) {
      coverUrl = url
    }
  }

  return { sourceDownload, coverUrl, sourceMime, sourceFilename, byteSize }
}

function buildResourceIdentity(resource: Record<string, unknown>): string | undefined {
  const snapshot = asRecord(resource.snapshot)
  if (!snapshot) return undefined
  const fields = [
    snapshot.schema_version,
    snapshot.project_id,
    snapshot.task_id,
    snapshot.snapshot_id,
    snapshot.manifest_sha256,
    resource.tree,
    resource.path,
    resource.media_type,
    resource.bytes,
    resource.sha256,
  ]
  if (fields.some((field) => field === undefined || field === null || field === "")) return undefined
  return fields.map(String).join("\u0000")
}

function upsertRow(sqlite: SQLite, stmt: ReturnType<SQLite["query"]>, row: UpsertRow, validIDs?: Set<string>): void {
  validIDs?.add(row.id)
  stmt.run(
    row.id,
    row.project_id,
    row.directory,
    row.owner_kind,
    row.owner_id,
    row.owner_title,
    row.session_id,
    row.task_id,
    row.message_id,
    row.source_kind,
    row.category,
    row.renderer_or_mime,
    row.title,
    row.subtitle,
    row.byte_size,
    row.cover_url,
    row.source_download_json,
    row.locator_json,
    row.is_fork_copy,
    row.search_text,
    row.time_created,
    row.time_updated,
  )
}

const UPSERT_ENTRY_SQL = `INSERT INTO artifact_space_entry (
  id, project_id, directory, owner_kind, owner_id, owner_title,
  session_id, task_id, message_id, source_kind, category, renderer_or_mime,
  title, subtitle, byte_size, cover_url, source_download_json, locator_json,
  is_fork_copy, search_text, time_created, time_updated
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET
  project_id = excluded.project_id,
  directory = excluded.directory,
  owner_kind = excluded.owner_kind,
  owner_id = excluded.owner_id,
  owner_title = excluded.owner_title,
  session_id = excluded.session_id,
  task_id = excluded.task_id,
  message_id = excluded.message_id,
  source_kind = excluded.source_kind,
  category = excluded.category,
  renderer_or_mime = excluded.renderer_or_mime,
  title = excluded.title,
  subtitle = excluded.subtitle,
  byte_size = excluded.byte_size,
  cover_url = excluded.cover_url,
  source_download_json = excluded.source_download_json,
  locator_json = excluded.locator_json,
  is_fork_copy = excluded.is_fork_copy,
  search_text = excluded.search_text,
  time_created = excluded.time_created,
  time_updated = excluded.time_updated`

function resolveSessionOwnerMap(sqlite: SQLite): Map<string, ResolvedSessionOwner> {
  const taskByRootSession = new Map<string, { taskID: string; title: string }>()
  const tasks = queryAllFinalized<{ id: string; session_id: string | null; title: string }>(
    sqlite,
    `SELECT t.id, t.session_id, t.title
     FROM engine_task t
     JOIN project p ON p.id = t.project_id
     WHERE p.replay_run_id IS NULL
       AND t.session_id IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM protocol_event pe
         WHERE pe.aggregate_type = 'task' AND pe.aggregate_id = t.id AND pe.type = 'task.deleted'
       )`,
  )
  for (const task of tasks) {
    if (task.session_id) taskByRootSession.set(task.session_id, { taskID: task.id, title: task.title })
  }

  type SessionNode = {
    id: string
    kind: string
    title: string
    parentID: string | null
    metadata: Record<string, unknown> | undefined
  }
  const byID = new Map<string, SessionNode>()
  const sessions = queryAllFinalized<{
    id: string
    kind: string
    title: string
    parent_id: string | null
    metadata: string | null
  }>(
    sqlite,
    `SELECT s.id, s.kind, s.title, s.parent_id, s.metadata
     FROM session s
     JOIN project p ON p.id = s.project_id
     WHERE p.replay_run_id IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM protocol_event pe
         WHERE pe.aggregate_type = 'session' AND pe.aggregate_id = s.id AND pe.type = 'session.deleted'
       )`,
  )
  for (const session of sessions) {
    byID.set(session.id, {
      id: session.id,
      kind: session.kind,
      title: session.title,
      parentID: session.parent_id,
      metadata: asRecord(safeParseJson(session.metadata)),
    })
  }

  const resolved = new Map<string, ResolvedSessionOwner>()
  for (const session of sessions) {
    let cursor: string | null | undefined = session.id
    const visited = new Set<string>()
    let root: SessionNode | undefined
    let taskHit: { taskID: string; title: string } | undefined
    let broken = false

    while (cursor && !visited.has(cursor)) {
      visited.add(cursor)
      const node = byID.get(cursor)
      if (!node) {
        broken = true
        break
      }
      const hit = taskByRootSession.get(node.id)
      if (hit) {
        taskHit = hit
        root = node
        break
      }
      root = node
      const next = node.parentID ?? sideChatSourceSessionID(node.metadata) ?? null
      cursor = next && !visited.has(next) ? next : null
    }
    if (broken || !root) continue
    if (taskHit) {
      resolved.set(session.id, {
        ownerKind: "task",
        ownerID: taskHit.taskID,
        ownerTitle: taskHit.title || root.title || taskHit.taskID,
        taskID: taskHit.taskID,
      })
      continue
    }
    resolved.set(session.id, {
      ownerKind: ownerKindFromSession({ kind: root.kind, metadata: root.metadata, taskID: null }),
      ownerID: root.id,
      ownerTitle: root.title || root.id,
      taskID: null,
    })
  }
  return resolved
}

/**
 * Deterministically reconcile `artifact_space_entry` from authoritative tables
 * (`interactive_artifact`, `tool_part_outcome`, `part`, `engine_artifact`).
 * Runs synchronously inside v28 upgrade transactions and `db repair --rebuild-fts`.
 */
export function backfillArtifactSpaceSqlite(sqlite: SQLite, options?: { pruneStale?: boolean }): void {
  const tableExists = queryAllFinalized<{ name: string }>(
    sqlite,
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'artifact_space_entry' LIMIT 1",
  )
  if (tableExists.length === 0) return

  const ownerBySession = resolveSessionOwnerMap(sqlite)
  const upsert = sqlite.query(UPSERT_ENTRY_SQL)
  const validIDs = options?.pruneStale ? new Set<string>() : undefined

  try {
    // 1. Interactive artifacts (including work_artifact_deliver office merges and MCP Apps).
    const interactiveRows = queryAllFinalized<{
      id: string
      message_id: string
      payload: string
      time_created: number
      time_updated: number
      session_id: string
      project_id: string
      directory: string
      session_kind: string
      session_title: string
      session_metadata: string | null
      message_data: string
      tool_name: string | null
      tool_outcome_data: string | null
    }>(
      sqlite,
      `SELECT
         ia.id,
         ia.message_id,
         ia.payload,
         ia.time_created,
         ia.time_updated,
         s.id AS session_id,
         s.project_id,
         p.worktree AS directory,
         s.kind AS session_kind,
         s.title AS session_title,
         s.metadata AS session_metadata,
         m.data AS message_data,
         json_extract(tpr.data, '$.tool') AS tool_name,
         tpo.data AS tool_outcome_data
       FROM interactive_artifact ia
       JOIN message m ON m.id = ia.message_id
       JOIN session s ON s.id = m.session_id
       JOIN project p ON p.id = s.project_id
       LEFT JOIN part dp ON dp.message_id = ia.message_id
         AND json_extract(dp.data, '$.type') = 'interactive-artifact'
         AND json_extract(dp.data, '$.artifactID') = ia.id
       LEFT JOIN tool_part_request tpr ON tpr.id = json_extract(dp.data, '$.toolPartID')
       LEFT JOIN tool_part_outcome tpo ON tpo.request_part_id = tpr.id
       WHERE p.replay_run_id IS NULL
         AND s.kind != 'system'
         AND NOT EXISTS (
           SELECT 1 FROM protocol_event pe
           WHERE pe.aggregate_type = 'session' AND pe.aggregate_id = s.id AND pe.type = 'session.deleted'
         )
       ORDER BY ia.time_created ASC, ia.id ASC`,
    )

    for (const row of interactiveRows) {
      const payload = asRecord(safeParseJson(row.payload))
      if (!payload) continue
      const owner = ownerBySession.get(row.session_id)
      if (!owner) continue
      const messageData = asRecord(safeParseJson(row.message_data))
      const isForkCopy = messageData && messageData.copySources !== undefined && messageData.copySources !== null ? 1 : 0

      const meta = extractInteractivePreviewMeta(payload)
      const isWorkOfficeDeliver = row.tool_name === "work_artifact_deliver"
      const outcomeData = isWorkOfficeDeliver ? asRecord(safeParseJson(row.tool_outcome_data)) : undefined
      const officeMerge = isWorkOfficeDeliver
        ? extractWorkOfficeMergeFromAttachments(outcomeData?.attachments, meta.coverUrl)
        : undefined

      const category = categoryForInteractiveRenderer(meta.renderer, {
        officeSourceMime: officeMerge?.sourceMime,
        officeSourceFilename: officeMerge?.sourceFilename,
        payload,
      })
      const sourceKind: ArtifactSpaceSourceKind = isWorkOfficeDeliver ? "work_office" : "interactive"
      const sourceDownload = officeMerge?.sourceDownload ?? meta.sourceDownload
      const coverUrl = officeMerge?.coverUrl ?? meta.coverUrl
      const byteSize = officeMerge?.byteSize ?? meta.byteSize
      const subtitle =
        officeMerge?.sourceFilename && meta.subtitle
          ? `${officeMerge.sourceFilename} · ${meta.subtitle}`
          : officeMerge?.sourceFilename ?? meta.subtitle
      const locator: ArtifactSpaceLocator = {
        kind: "interactive",
        sessionID: row.session_id,
        artifactID: row.id,
        renderer: meta.renderer,
        messageID: row.message_id,
      }

      upsertRow(sqlite, upsert, {
        id: interactiveSpaceEntryID(row.session_id, row.id),
        project_id: row.project_id,
        directory: row.directory,
        owner_kind: owner.ownerKind,
        owner_id: owner.ownerID,
        owner_title: owner.ownerTitle,
        session_id: row.session_id,
        task_id: owner.taskID,
        message_id: row.message_id,
        source_kind: sourceKind,
        category,
        renderer_or_mime: officeMerge?.sourceMime ?? meta.renderer,
        title: meta.title,
        subtitle,
        byte_size: byteSize,
        cover_url: coverUrl,
        source_download_json: sourceDownload ? JSON.stringify(sourceDownload) : null,
        locator_json: JSON.stringify(locator),
        is_fork_copy: isForkCopy,
        search_text: boundedSearchText([meta.searchText, officeMerge?.sourceFilename, owner.ownerTitle]),
        time_created: row.time_created,
        time_updated: row.time_updated,
      }, validIDs)
    }

    // 2. Non-work-artifact tool outcome attachments (generated media, PDFs, files, screenshots).
    const toolOutcomeRows = queryAllFinalized<{
      request_part_id: string
      message_id: string
      tool_name: string
      outcome_data: string
      time_created: number
      session_id: string
      project_id: string
      directory: string
      session_kind: string
      session_title: string
      session_metadata: string | null
      message_data: string
    }>(
      sqlite,
      `SELECT
         tpo.request_part_id,
         tpr.message_id,
         json_extract(tpr.data, '$.tool') AS tool_name,
         tpo.data AS outcome_data,
         tpo.time_created,
         s.id AS session_id,
         s.project_id,
         p.worktree AS directory,
         s.kind AS session_kind,
         s.title AS session_title,
         s.metadata AS session_metadata,
         m.data AS message_data
       FROM tool_part_outcome tpo
       JOIN tool_part_request tpr ON tpr.id = tpo.request_part_id
       JOIN message m ON m.id = tpr.message_id
       JOIN session s ON s.id = m.session_id
       JOIN project p ON p.id = s.project_id
       WHERE p.replay_run_id IS NULL
         AND s.kind != 'system'
         AND json_extract(tpo.data, '$.outcome') = 'completed'
         AND json_type(tpo.data, '$.attachments') = 'array'
         AND json_array_length(json_extract(tpo.data, '$.attachments')) > 0
         AND json_extract(tpr.data, '$.tool') NOT IN ('work_artifact_deliver', 'work_artifact_validate')
         AND NOT EXISTS (
           SELECT 1 FROM protocol_event pe
           WHERE pe.aggregate_type = 'session' AND pe.aggregate_id = s.id AND pe.type = 'session.deleted'
         )
       ORDER BY tpo.time_created ASC, tpo.request_part_id ASC`,
    )

    for (const row of toolOutcomeRows) {
      const outcomeData = asRecord(safeParseJson(row.outcome_data))
      const attachments = Array.isArray(outcomeData?.attachments) ? outcomeData.attachments : []
      if (attachments.length === 0) continue
      const owner = ownerBySession.get(row.session_id)
      if (!owner) continue
      const messageData = asRecord(safeParseJson(row.message_data))
      const isForkCopy = messageData && messageData.copySources !== undefined && messageData.copySources !== null ? 1 : 0
      const screenshotTool = isScreenshotToolName(row.tool_name)

      for (const item of attachments) {
        const att = asRecord(item)
        if (!att) continue
        const url = typeof att.url === "string" ? att.url.trim() : ""
        const mime = typeof att.mime === "string" ? att.mime.trim() : ""
        const filename = typeof att.filename === "string" && att.filename.trim() ? att.filename.trim() : basenameOfPath(url)
        if (!url || !mime || !attachmentNameFromUrl(url)) continue
        if (isInternalReceiptOrNoiseAttachment({ url, mime, filename })) continue

        const category = categoryForMimeAndPath(mime, filename, { isScreenshotTool: screenshotTool })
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
          sessionID: row.session_id,
          messageID: row.message_id,
          url,
          mime,
          filename,
        }

        upsertRow(sqlite, upsert, {
          id: sessionFileSpaceEntryID(row.message_id, `${row.request_part_id}:${url}`),
          project_id: row.project_id,
          directory: row.directory,
          owner_kind: owner.ownerKind,
          owner_id: owner.ownerID,
          owner_title: owner.ownerTitle,
          session_id: row.session_id,
          task_id: owner.taskID,
          message_id: row.message_id,
          source_kind: "session_file",
          category,
          renderer_or_mime: mime,
          title: filename,
          subtitle: row.tool_name || null,
          byte_size: size,
          cover_url: isImage ? url : null,
          source_download_json: JSON.stringify(download),
          locator_json: JSON.stringify(locator),
          is_fork_copy: isForkCopy,
          search_text: boundedSearchText([filename, mime, row.tool_name, owner.ownerTitle]),
          time_created: row.time_created,
          time_updated: row.time_created,
        }, validIDs)
      }
    }

    // 3. Assistant message FileParts (stored attachment URLs only).
    const filePartRows = queryAllFinalized<{
      part_id: string
      message_id: string
      part_data: string
      time_created: number
      time_updated: number
      session_id: string
      project_id: string
      directory: string
      session_kind: string
      session_title: string
      session_metadata: string | null
      message_data: string
    }>(
      sqlite,
      `SELECT
         pt.id AS part_id,
         pt.message_id,
         pt.data AS part_data,
         pt.time_created,
         pt.time_updated,
         s.id AS session_id,
         s.project_id,
         p.worktree AS directory,
         s.kind AS session_kind,
         s.title AS session_title,
         s.metadata AS session_metadata,
         m.data AS message_data
       FROM part pt
       JOIN message m ON m.id = pt.message_id
       JOIN session s ON s.id = m.session_id
       JOIN project p ON p.id = s.project_id
       WHERE p.replay_run_id IS NULL
         AND s.kind != 'system'
         AND json_extract(m.data, '$.role') = 'assistant'
         AND json_extract(pt.data, '$.type') = 'file'
         AND NOT EXISTS (
           SELECT 1 FROM protocol_event pe
           WHERE pe.aggregate_type = 'session' AND pe.aggregate_id = s.id AND pe.type = 'session.deleted'
         )
       ORDER BY pt.time_created ASC, pt.id ASC`,
    )

    for (const row of filePartRows) {
      const partData = asRecord(safeParseJson(row.part_data))
      if (!partData) continue
      const url = typeof partData.url === "string" ? partData.url.trim() : ""
      const mime = typeof partData.mime === "string" ? partData.mime.trim() : ""
      const filename = typeof partData.filename === "string" && partData.filename.trim() ? partData.filename.trim() : basenameOfPath(url)
      if (!url || !mime || !attachmentNameFromUrl(url)) continue
      if (isInternalReceiptOrNoiseAttachment({ url, mime, filename })) continue

      const owner = ownerBySession.get(row.session_id)
      if (!owner) continue
      const messageData = asRecord(safeParseJson(row.message_data))
      const isForkCopy = messageData && messageData.copySources !== undefined && messageData.copySources !== null ? 1 : 0
      const category = categoryForMimeAndPath(mime, filename)
      const isImage = mime.toLowerCase().startsWith("image/")
      const download: ArtifactSpaceDownloadTarget = { kind: "attachment", url, mime, filename }
      const locator: ArtifactSpaceLocator = {
        kind: "session_file",
        sessionID: row.session_id,
        messageID: row.message_id,
        url,
        mime,
        filename,
      }

      upsertRow(sqlite, upsert, {
        id: sessionFileSpaceEntryID(row.message_id, `${row.part_id}:${url}`),
        project_id: row.project_id,
        directory: row.directory,
        owner_kind: owner.ownerKind,
        owner_id: owner.ownerID,
        owner_title: owner.ownerTitle,
        session_id: row.session_id,
        task_id: owner.taskID,
        message_id: row.message_id,
        source_kind: "session_file",
        category,
        renderer_or_mime: mime,
        title: filename,
        subtitle: null,
        byte_size: null,
        cover_url: isImage ? url : null,
        source_download_json: JSON.stringify(download),
        locator_json: JSON.stringify(locator),
        is_fork_copy: isForkCopy,
        search_text: boundedSearchText([filename, mime, owner.ownerTitle]),
        time_created: row.time_created,
        time_updated: row.time_updated,
      }, validIDs)
    }

    // 4. Engine artifact transport envelopes (Task / Mission declared deliverable resources).
    const engineRows = queryAllFinalized<{
      artifact_id: string
      task_id: string
      kind: string
      label: string
      payload: string | null
      time_created: number
      time_updated: number
      project_id: string
      directory: string
      task_title: string
      session_id: string | null
    }>(
      sqlite,
      `SELECT
         ea.id AS artifact_id,
         ea.task_id,
         ea.kind,
         ea.label,
         ea.payload,
         ea.time_created,
         ea.time_updated,
         t.project_id,
         p.worktree AS directory,
         t.title AS task_title,
         t.session_id
       FROM engine_artifact ea
       JOIN engine_task t ON t.id = ea.task_id
       JOIN project p ON p.id = t.project_id
       WHERE p.replay_run_id IS NULL
         AND ea.kind IN ('expert_output', 'browser_preview_evidence', 'frontend_research_brief')
         AND ea.catalog_resource_count > 0
         AND NOT EXISTS (
           SELECT 1 FROM protocol_event pe
           WHERE pe.aggregate_type = 'task' AND pe.aggregate_id = t.id AND pe.type = 'task.deleted'
         )
       ORDER BY ea.time_created ASC, ea.id ASC`,
    )

    for (const row of engineRows) {
      if (!TRANSPORT_ENVELOPE_KINDS.has(row.kind)) continue
      const envelope = asRecord(safeParseJson(row.payload))
      const resources = Array.isArray(envelope?.resources) ? envelope.resources : []
      if (resources.length === 0) continue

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
          taskID: row.task_id,
          locator: canonicalLocator,
          filename: resourcePath,
          mime: mediaType,
          ...(bytes !== null ? { bytes } : {}),
        }
        const locator: ArtifactSpaceLocator = {
          kind: "task_resource",
          taskID: row.task_id,
          locator: canonicalLocator,
          path: resourcePath,
          mediaType,
        }

        upsertRow(sqlite, upsert, {
          id: taskResourceSpaceEntryID(row.task_id, identity),
          project_id: row.project_id,
          directory: row.directory,
          owner_kind: "task",
          owner_id: row.task_id,
          owner_title: row.task_title || row.task_id,
          session_id: row.session_id,
          task_id: row.task_id,
          message_id: null,
          source_kind: "task_resource",
          category,
          renderer_or_mime: mediaType,
          title,
          subtitle: [dirHint, row.label].filter(Boolean).join(" · ") || null,
          byte_size: bytes,
          cover_url: null,
          source_download_json: JSON.stringify(download),
          locator_json: JSON.stringify(locator),
          is_fork_copy: 0,
          search_text: boundedSearchText([title, resourcePath, row.label, mediaType, row.task_title]),
          time_created: row.time_created,
          time_updated: row.time_updated,
        }, validIDs)
      }
    }

    if (validIDs) {
      const existing = queryAllFinalized<{ id: string }>(sqlite, `SELECT id FROM artifact_space_entry`)
      const removeStmt = sqlite.query(`DELETE FROM artifact_space_entry WHERE id = ?`)
      try {
        for (const row of existing) {
          if (!validIDs.has(row.id)) removeStmt.run(row.id)
        }
      } finally {
        removeStmt.finalize()
      }
    }
  } finally {
    upsert.finalize()
  }
}

export function populateArtifactSpaceFtsSqlite(sqlite: SQLite): void {
  const tableExists = queryAllFinalized<{ name: string }>(
    sqlite,
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'artifact_space_entry' LIMIT 1",
  )
  if (tableExists.length === 0) return

  backfillArtifactSpaceSqlite(sqlite, { pruneStale: true })
  sqlite.exec(`DELETE FROM artifact_space_pin WHERE entry_id NOT IN (SELECT id FROM artifact_space_entry)`)

  const rows = queryAllFinalized<{
    rowid: number
    id: string
    project_id: string
    title: string
    subtitle: string | null
    owner_title: string
    search_text: string
  }>(
    sqlite,
    `SELECT rowid, id, project_id, title, subtitle, owner_title, search_text
     FROM artifact_space_entry
     ORDER BY rowid ASC`,
  )
  if (rows.length === 0) return

  const insert = sqlite.query(
    `INSERT INTO artifact_space_fts(rowid, title, subtitle, owner_title, search_text, entry_id, project_id)
     VALUES(?, ?, ?, ?, ?, ?, ?)`,
  )
  try {
    for (const row of rows) {
      insert.run(
        row.rowid,
        memoryIndexTextV1(row.title),
        memoryIndexTextV1(row.subtitle ?? ""),
        memoryIndexTextV1(row.owner_title),
        memoryIndexTextV1(row.search_text),
        row.id,
        row.project_id,
      )
    }
  } finally {
    insert.finalize()
  }
}
