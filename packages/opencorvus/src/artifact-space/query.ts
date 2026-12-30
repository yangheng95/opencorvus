import fs from "node:fs"
import path from "node:path"
import { AttachmentStore } from "@/storage/attachment-store"
import { unicodeCaseInsensitiveGlob } from "@opencorvus-ai/util/unicode-search"
import { canonicalForkSearchPattern } from "@/session/fork-search"
import {
  ARTIFACT_SPACE_CATEGORIES,
  ArtifactSpaceItem,
  ArtifactSpacePage,
  ArtifactSpacePinResult,
  type ArtifactSpaceCategory,
  type ArtifactSpaceCursor,
  type ArtifactSpaceOwnerKind,
  type ArtifactSpaceSort,
  type ArtifactSpaceSourceKind,
} from "@opencorvus-ai/transport-protocol"
import { effectiveTaskArchivedAtSql } from "@/engine/task-scope"
import { Database, NotFoundError, and, eq, sql } from "@/storage/db"
import { ArtifactSpacePinTable } from "./artifact-space.sql"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { memoryFtsPhrases } from "@/memory/search-text"
import { Filesystem } from "@/util/filesystem"
import { basenameOfPath } from "./classify"
import { emitArtifactSpaceChangedAfterCommit } from "./events"

const DEFAULT_LIMIT = 40
const MAX_LIMIT = 100
const MAX_FTS_TOKENS = 12

export type ArtifactSpaceListQuery = {
  directory?: string
  projectID?: string
  category?: ArtifactSpaceCategory
  ownerKind?: ArtifactSpaceOwnerKind
  sourceKind?: ArtifactSpaceSourceKind
  pinnedOnly?: boolean
  includeArchived?: boolean
  includeForkCopies?: boolean
  includeScreenshots?: boolean
  search?: string
  sort?: ArtifactSpaceSort
  limit?: number
  cursor?: ArtifactSpaceCursor
}

type RawJoinedRow = {
  id: string
  project_id: string
  directory: string
  project_worktree: string
  project_name: string | null
  owner_kind: ArtifactSpaceOwnerKind
  owner_id: string
  live_owner_title: string
  session_id: string | null
  task_id: string | null
  message_id: string | null
  source_kind: ArtifactSpaceSourceKind
  category: ArtifactSpaceCategory
  renderer_or_mime: string
  title: string
  sort_name: string
  subtitle: string | null
  subtitle_metrics_json: string | null
  byte_size: number | null
  cover_url: string | null
  source_download_json: string | null
  locator_json: string
  is_fork_copy: number
  time_created: number
  time_updated: number
  time_pinned: number | null
  live_archived: number | null
}

function asciiLower(value: string): string {
  return value.replace(/[A-Z]/g, (ch) => ch.toLowerCase())
}

function normalizeDirectoryKey(directory: string): string {
  const resolved = Filesystem.normalizePath(path.resolve(directory))
  return process.platform === "win32" ? resolved.toLowerCase() : resolved
}

function safeParseJson<T>(raw: string | null): T | null {
  if (!raw) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

function resolveAvailableSourceDownload(raw: string | null) {
  const parsed = safeParseJson<{ kind?: string; url?: string; mime?: string; filename?: string; bytes?: number; sha?: string }>(raw)
  if (!parsed) return null
  if (parsed.kind === "attachment" && typeof parsed.url === "string") {
    const match = /^\/attachment\/([^/?#]+)\/([^/?#]+)$/.exec(parsed.url)
    if (match) {
      try {
        const projectID = decodeURIComponent(match[1]!)
        const name = decodeURIComponent(match[2]!)
        const abs = AttachmentStore.resolveAbsolute(projectID, name)
        if (!abs || !fs.existsSync(abs)) return null
      } catch {
        return null
      }
    }
  }
  return parsed
}

function computeDisambiguators(
  entries: ReadonlyArray<{ id: string; title: string; ownerTitle: string }>,
): Map<string, string> {
  const byGroup = new Map<string, string[]>()
  for (const entry of entries) {
    const key = `${entry.title.trim()}\0${entry.ownerTitle.trim()}`
    const ids = byGroup.get(key)
    if (ids) ids.push(entry.id)
    else byGroup.set(key, [entry.id])
  }
  const suffixes = new Map<string, string>()
  for (const ids of byGroup.values()) {
    if (ids.length <= 1) continue
    const short4Counts = new Map<string, number>()
    for (const id of ids) {
      const s4 = id.slice(-4)
      short4Counts.set(s4, (short4Counts.get(s4) ?? 0) + 1)
    }
    for (const id of ids) {
      const s4 = id.slice(-4)
      const shortID = (short4Counts.get(s4) ?? 0) > 1 ? id.slice(-8) : s4
      suffixes.set(id, `(#${shortID})`)
    }
  }
  return suffixes
}

function matchDisambiguatorSearchIDs(
  entries: ReadonlyArray<{ id: string; title: string; ownerTitle: string }>,
  disambiguators: ReadonlyMap<string, string>,
  searchRaw?: string,
): string[] {
  if (!searchRaw || searchRaw.includes("\0") || disambiguators.size === 0) return []
  const cleaned = searchRaw.normalize("NFC").trim().toLowerCase()
  if (!cleaned) return []
  const terms = cleaned.split(/\s+/).filter(Boolean)
  if (terms.length === 0) return []
  const matched: string[] = []
  for (const entry of entries) {
    const suffix = disambiguators.get(entry.id)
    if (!suffix) continue
    const lowerSuffix = suffix.toLowerCase()
    const haystack = `${entry.title} ${entry.ownerTitle} ${suffix}`.toLowerCase()
    const hitsSuffix = terms.some((term) => lowerSuffix.includes(term))
    if (hitsSuffix && terms.every((term) => haystack.includes(term))) {
      matched.push(entry.id)
    }
  }
  return matched
}

function mapRowToItem(row: RawJoinedRow, disambiguator?: string): ArtifactSpaceItem {
  const projectName = row.project_name?.trim() || basenameOfPath(row.project_worktree) || row.project_id
  return ArtifactSpaceItem.parse({
    id: row.id,
    projectID: row.project_id,
    directory: row.directory,
    projectName,
    ownerKind: row.owner_kind,
    ownerID: row.owner_id,
    ownerTitle: row.live_owner_title,
    sessionID: row.session_id,
    taskID: row.task_id,
    messageID: row.message_id,
    sourceKind: row.source_kind,
    category: row.category,
    rendererOrMime: row.renderer_or_mime,
    title: row.title,
    ...(disambiguator ? { disambiguator } : {}),
    subtitle: row.subtitle,
    ...(row.subtitle_metrics_json ? { subtitleMetrics: JSON.parse(row.subtitle_metrics_json) } : {}),
    byteSize: row.byte_size,
    coverUrl: row.cover_url,
    sourceDownload: resolveAvailableSourceDownload(row.source_download_json),
    locator: JSON.parse(row.locator_json),
    pinned: row.time_pinned !== null,
    pinnedAt: row.time_pinned,
    archived: row.live_archived,
    isForkCopy: row.is_fork_copy === 1,
    timeCreated: row.time_created,
    timeUpdated: row.time_updated,
  })
}

const SPACE_FROM = sql`
  FROM artifact_space_entry e
  JOIN project p ON p.id = e.project_id
  LEFT JOIN session s ON s.id = e.session_id
  LEFT JOIN session os ON os.id = CASE WHEN e.owner_kind != 'task' THEN e.owner_id ELSE e.session_id END
  LEFT JOIN engine_task t ON t.id = e.task_id
  LEFT JOIN session ts ON ts.id = t.session_id
  LEFT JOIN artifact_space_pin pin ON pin.entry_id = e.id AND pin.project_id = e.project_id
`

const BASE_SELECT_SQL = sql`
  SELECT
    e.id,
    e.project_id,
    COALESCE(
      CASE WHEN e.owner_kind = 'task' THEN ts.directory ELSE os.directory END,
      s.directory,
      e.directory,
      p.worktree
    ) AS directory,
    p.worktree AS project_worktree,
    p.name AS project_name,
    e.owner_kind,
    e.owner_id,
    COALESCE(
      CASE WHEN e.owner_kind = 'task' THEN t.title ELSE os.title END,
      e.owner_title
    ) AS live_owner_title,
    e.session_id,
    e.task_id,
    e.message_id,
    e.source_kind,
    e.category,
    e.renderer_or_mime,
    e.title,
    lower(e.title) AS sort_name,
    e.subtitle,
    e.subtitle_metrics_json,
    e.byte_size,
    e.cover_url,
    e.source_download_json,
    e.locator_json,
    e.is_fork_copy,
    e.time_created,
    e.time_updated,
    pin.time_pinned AS time_pinned,
    CASE WHEN e.owner_kind = 'task' THEN COALESCE(${effectiveTaskArchivedAtSql("t")}, s.time_archived) ELSE COALESCE(os.time_archived, s.time_archived) END AS live_archived
`

function buildAliveConditions() {
  return sql`
    p.replay_run_id IS NULL
    AND (e.session_id IS NULL OR (s.project_id = e.project_id AND ${sessionNotDeletedSql(sql.raw("s.id"))}))
    AND (e.owner_kind = 'task' OR (os.project_id = e.project_id AND ${sessionNotDeletedSql(sql.raw("os.id"))}))
    AND (
      e.task_id IS NULL
      OR (
        t.project_id = e.project_id
        AND (t.session_id IS NULL OR ${sessionNotDeletedSql(sql.raw("t.session_id"))})
        AND NOT EXISTS (
          SELECT 1 FROM protocol_event pe
          WHERE pe.aggregate_type = 'task' AND pe.aggregate_id = t.id AND pe.type = 'task.deleted'
        )
      )
    )
  `
}

function buildSearchCondition(searchRaw?: string, matchedDisambiguatorIDs: readonly string[] = []) {
  const raw = searchRaw ?? ""
  if (raw.includes("\0")) return sql`AND 0 = 1`
  const cleaned = raw.normalize("NFC").trim()
  if (!cleaned) return sql``
  const phrases = memoryFtsPhrases(cleaned, MAX_FTS_TOKENS)
  const globPattern = unicodeCaseInsensitiveGlob(cleaned)
  const forkGlobPattern = canonicalForkSearchPattern(cleaned)
  const ownerTitleExpr = sql`COALESCE(CASE WHEN e.owner_kind = 'task' THEN t.title ELSE os.title END, e.owner_title)`
  const hasPunctuation = /[^\p{L}\p{M}\p{N}_\s]/u.test(cleaned)
  const disambiguatorCond =
    matchedDisambiguatorIDs.length > 0
      ? sql`OR e.id IN (${sql.join(matchedDisambiguatorIDs.map((id) => sql`${id}`), sql`, `)})`
      : sql``
  const ftsLiteralCond = sql`OR e.rowid IN (
    SELECT rowid FROM artifact_space_fts
    WHERE title GLOB ${globPattern}
       OR subtitle GLOB ${globPattern}
       OR owner_title GLOB ${globPattern}
       OR search_text GLOB ${globPattern}
  )`
  const literalCond = forkGlobPattern
    ? sql`(
        e.title GLOB ${globPattern}
        OR COALESCE(e.subtitle, '') GLOB ${globPattern}
        OR ${ownerTitleExpr} GLOB ${globPattern}
        OR ${ownerTitleExpr} GLOB ${forkGlobPattern}
        OR COALESCE(e.search_text, '') GLOB ${globPattern}
        ${ftsLiteralCond}
        ${disambiguatorCond}
      )`
    : sql`(
        e.title GLOB ${globPattern}
        OR COALESCE(e.subtitle, '') GLOB ${globPattern}
        OR ${ownerTitleExpr} GLOB ${globPattern}
        OR COALESCE(e.search_text, '') GLOB ${globPattern}
        ${ftsLiteralCond}
        ${disambiguatorCond}
      )`
  if (hasPunctuation) {
    return sql`AND ${literalCond}`
  }
  if (phrases.length > 0) {
    const ftsQuery = phrases.join(" ")
    return sql`AND (
      e.rowid IN (SELECT rowid FROM artifact_space_fts WHERE artifact_space_fts MATCH ${ftsQuery})
      OR ${literalCond}
    )`
  }
  return sql`AND ${literalCond}`
}

function resolveProjectIDByDirectory(directory: string): string | undefined {
  const target = normalizeDirectoryKey(directory)
  return Database.use((db) => {
    const rows = db.all<{ id: string; worktree: string; sandboxes: string | null }>(
      sql`SELECT id, worktree, sandboxes FROM project WHERE replay_run_id IS NULL`,
    )
    return rows.find((row) => {
      if (normalizeDirectoryKey(row.worktree) === target) return true
      const sandboxes = safeParseJson<unknown[]>(row.sandboxes)
      return Array.isArray(sandboxes) && sandboxes.some((dir) => typeof dir === "string" && dir.trim() && normalizeDirectoryKey(dir) === target)
    })?.id
  })
}

export interface ArtifactSpaceScopeFilter {
  directory?: string
  projectID?: string
}

type ResolvedArtifactSpaceScope =
  | { kind: "global" }
  | { kind: "project"; projectID: string }
  | { kind: "empty" }

function resolveArtifactSpaceScope(input?: ArtifactSpaceScopeFilter): ResolvedArtifactSpaceScope {
  if (input?.projectID !== undefined && !input.projectID.trim()) return { kind: "empty" }
  if (input?.directory !== undefined && !input.directory.trim()) return { kind: "empty" }
  let scopedProjectID = input?.projectID?.trim() || undefined
  const directory = input?.directory?.trim() || undefined
  if (directory) {
    const resolvedByDir = resolveProjectIDByDirectory(directory)
    if (!resolvedByDir) return { kind: "empty" }
    if (scopedProjectID && scopedProjectID !== resolvedByDir) return { kind: "empty" }
    scopedProjectID = resolvedByDir
  }
  return scopedProjectID ? { kind: "project", projectID: scopedProjectID } : { kind: "global" }
}

export function listArtifactSpace(input: ArtifactSpaceListQuery = {}): ArtifactSpacePage {
  const limit = Math.min(MAX_LIMIT, Math.max(1, Math.floor(input.limit ?? DEFAULT_LIMIT)))
  const sort: ArtifactSpaceSort = input.sort ?? "newest"
  const includeArchived = input.includeArchived === true
  const includeForkCopies = input.includeForkCopies === true
  const includeScreenshots = input.includeScreenshots === true || input.category === "screenshot"

  return Database.readSnapshot((db) => {
    const resolvedScope = resolveArtifactSpaceScope({ directory: input.directory, projectID: input.projectID })
    if (resolvedScope.kind === "empty") {
      return emptyPage()
    }
    const scopedProjectID = resolvedScope.kind === "project" ? resolvedScope.projectID : undefined

    const alive = buildAliveConditions()
    const archiveCond = includeArchived
      ? sql``
      : sql`AND (CASE WHEN e.owner_kind = 'task' THEN COALESCE(${effectiveTaskArchivedAtSql("t")}, s.time_archived) ELSE COALESCE(os.time_archived, s.time_archived) END) IS NULL`
    const forkCond = includeForkCopies ? sql`` : sql`AND e.is_fork_copy = 0`
    const ownerCond = input.ownerKind ? sql`AND e.owner_kind = ${input.ownerKind}` : sql``
    const sourceCond = input.sourceKind ? sql`AND e.source_kind = ${input.sourceKind}` : sql``
    const projectCond = scopedProjectID ? sql`AND e.project_id = ${scopedProjectID}` : sql``

    // Compute title collision markers over the full authoritative live project
    // collection before archive/fork visibility filters so gallery, search, and
    // detail projections always agree on `disambiguator` and `(#short4)` lookup.
    const collisionRows = db.all<{ id: string; title: string; owner_title: string }>(sql`
      SELECT
        e.id,
        e.title,
        COALESCE(
          CASE WHEN e.owner_kind = 'task' THEN t.title ELSE os.title END,
          e.owner_title
        ) AS owner_title
      ${SPACE_FROM}
      WHERE ${alive}
    `)
    const collisionEntries = collisionRows.map((row) => ({
      id: row.id,
      title: row.title,
      ownerTitle: row.owner_title,
    }))
    const disambiguators = computeDisambiguators(collisionEntries)
    const matchedDisambiguatorIDs = matchDisambiguatorSearchIDs(collisionEntries, disambiguators, input.search)
    const searchCond = buildSearchCondition(input.search, matchedDisambiguatorIDs)

    const categoryCond = input.category
      ? sql`AND e.category = ${input.category}`
      : includeScreenshots ? sql`` : sql`AND e.category != 'screenshot'`
    const pinnedCond = input.pinnedOnly ? sql`AND pin.time_pinned IS NOT NULL` : sql``
    // Each facet drops only its own selection. The category grouping also
    // supplies the separate screenshot count and the pinned subset.
    const scope = (exclude?: "project" | "category") => sql`
      ${SPACE_FROM}
      WHERE ${alive} ${archiveCond} ${forkCond} ${ownerCond} ${sourceCond} ${searchCond}
        ${exclude === "project" ? sql`` : projectCond}
        ${exclude === "category" ? sql`` : categoryCond}
        ${pinnedCond}`

    const projectFacetRows = db.all<{ project_id: string; directory: string; project_name: string | null; count: number }>(
      sql`
        SELECT
          e.project_id,
          p.worktree AS directory,
          p.name AS project_name,
          COUNT(*) AS count
        ${scope("project")}
        GROUP BY e.project_id, p.worktree, p.name
        ORDER BY count DESC, p.worktree ASC
      `,
    )

    const categoryFacetRows = db.all<{ category: ArtifactSpaceCategory; count: number; pinned_count: number }>(
      sql`
        SELECT
          e.category,
          COUNT(*) AS count,
          SUM(CASE WHEN pin.time_pinned IS NOT NULL THEN 1 ELSE 0 END) AS pinned_count
        ${scope("category")}
        GROUP BY e.category
      `,
    )

    const byCategory: Record<ArtifactSpaceCategory, number> = {
      document: 0,
      presentation: 0,
      spreadsheet: 0,
      chart_dashboard: 0,
      code_diff: 0,
      interactive_app: 0,
      media: 0,
      file: 0,
      screenshot: 0,
    }
    let total = 0
    let pinnedTotal = 0
    let screenshots = 0
    for (const row of categoryFacetRows) {
      const count = Number(row.count) || 0
      const pinnedCount = Number(row.pinned_count) || 0
      if ((ARTIFACT_SPACE_CATEGORIES as readonly string[]).includes(row.category)) {
        byCategory[row.category] = count
      }
      if (row.category === "screenshot") {
        screenshots = count
        if (input.category === "screenshot" || (includeScreenshots && !input.category)) {
          pinnedTotal += pinnedCount
        }
      } else {
        total += count
        if (input.category === row.category || (!input.category)) {
          pinnedTotal += pinnedCount
        }
      }
    }

    let cursorCond = sql``
    if (input.cursor) {
      const cPinned = input.cursor.pinned ? 1 : 0
      const cTime = input.cursor.time
      const cID = input.cursor.id
      const isPinnedExpr = sql`(CASE WHEN pin.time_pinned IS NOT NULL THEN 1 ELSE 0 END)`
      if (sort === "name") {
        const cName = asciiLower(input.cursor.name ?? "")
        cursorCond = sql`AND (
          ${isPinnedExpr} < ${cPinned}
          OR (${isPinnedExpr} = ${cPinned} AND lower(e.title) > ${cName})
          OR (${isPinnedExpr} = ${cPinned} AND lower(e.title) = ${cName} AND e.id > ${cID})
        )`
      } else {
        const timeCol = sort === "updated" ? sql`e.time_updated` : sql`e.time_created`
        cursorCond = sql`AND (
          ${isPinnedExpr} < ${cPinned}
          OR (${isPinnedExpr} = ${cPinned} AND ${timeCol} < ${cTime})
          OR (${isPinnedExpr} = ${cPinned} AND ${timeCol} = ${cTime} AND e.id < ${cID})
        )`
      }
    }

    const orderBy =
      sort === "name"
        ? sql`ORDER BY (CASE WHEN pin.time_pinned IS NOT NULL THEN 1 ELSE 0 END) DESC, lower(e.title) ASC, e.id ASC`
        : sort === "updated"
          ? sql`ORDER BY (CASE WHEN pin.time_pinned IS NOT NULL THEN 1 ELSE 0 END) DESC, e.time_updated DESC, e.id DESC`
          : sql`ORDER BY (CASE WHEN pin.time_pinned IS NOT NULL THEN 1 ELSE 0 END) DESC, e.time_created DESC, e.id DESC`

    const rawRows = db.all<RawJoinedRow>(sql`
      ${BASE_SELECT_SQL}
      ${scope()}
        ${cursorCond}
      ${orderBy}
      LIMIT ${limit + 1}
    `)

    const hasMore = rawRows.length > limit
    const pageRows = hasMore ? rawRows.slice(0, limit) : rawRows
    const items = pageRows.map((row) => mapRowToItem(row, disambiguators.get(row.id)))
    const lastRow = pageRows[pageRows.length - 1]
    const last = items[items.length - 1]
    const nextCursor: ArtifactSpaceCursor | null =
      hasMore && last && lastRow
        ? {
            pinned: last.pinned,
            time: sort === "updated" ? last.timeUpdated : last.timeCreated,
            ...(sort === "name" ? { name: lastRow.sort_name } : {}),
            id: last.id,
          }
        : null

    return ArtifactSpacePage.parse({
      items,
      nextCursor,
      facets: {
        total,
        pinned: pinnedTotal,
        screenshots,
        byCategory,
        projects: projectFacetRows.map((row) => ({
          projectID: row.project_id,
          directory: row.directory,
          name: row.project_name?.trim() || basenameOfPath(row.directory) || row.project_id,
          count: Number(row.count) || 0,
        })),
      },
    })
  })
}

export function getArtifactSpaceEntry(entryID: string, scope?: ArtifactSpaceScopeFilter): ArtifactSpaceItem {
  const result = Database.readSnapshot((db) => {
    const resolvedScope = resolveArtifactSpaceScope(scope)
    if (resolvedScope.kind === "empty") return undefined
    const projectCond = resolvedScope.kind === "project" ? sql`AND e.project_id = ${resolvedScope.projectID}` : sql``
    const row = db.all<RawJoinedRow>(sql`
      ${BASE_SELECT_SQL}
      ${SPACE_FROM}
      WHERE e.id = ${entryID}
        ${projectCond}
        AND ${buildAliveConditions()}
      LIMIT 1
    `)[0]
    if (!row) return undefined
    const siblingRows = db.all<{ id: string; title: string; owner_title: string }>(sql`
      SELECT
        e.id,
        e.title,
        COALESCE(
          CASE WHEN e.owner_kind = 'task' THEN t.title ELSE os.title END,
          e.owner_title
        ) AS owner_title
      ${SPACE_FROM}
      WHERE ${buildAliveConditions()}
        AND e.title = ${row.title}
    `)
    const disambiguators = computeDisambiguators(
      siblingRows.map((entry) => ({ id: entry.id, title: entry.title, ownerTitle: entry.owner_title })),
    )
    return { row, disambiguator: disambiguators.get(row.id) }
  })
  if (!result) {
    throw new NotFoundError({ message: `Artifact Space entry not found: ${entryID}` })
  }
  return mapRowToItem(result.row, result.disambiguator)
}

export function setArtifactSpacePin(input: {
  entryID: string
  projectID: string
  directory: string
  pinned: boolean
}): ArtifactSpacePinResult {
  return Database.immediateTransaction((db) => {
    const now = Date.now()
    const entry = db.all<{ id: string; project_id: string }>(sql`
      SELECT e.id, e.project_id
      FROM artifact_space_entry e
      JOIN project p ON p.id = e.project_id
      LEFT JOIN session s ON s.id = e.session_id
      LEFT JOIN session os ON os.id = CASE WHEN e.owner_kind != 'task' THEN e.owner_id ELSE e.session_id END
      LEFT JOIN engine_task t ON t.id = e.task_id
      WHERE e.id = ${input.entryID}
        AND e.project_id = ${input.projectID}
        AND ${buildAliveConditions()}
      LIMIT 1
    `)[0]
    if (!entry) {
      throw new NotFoundError({ message: `Artifact Space entry not found in project: ${input.entryID}` })
    }

    const existingPin = db.all<{ time_pinned: number }>(sql`
      SELECT time_pinned
      FROM artifact_space_pin
      WHERE entry_id = ${input.entryID}
        AND project_id = ${input.projectID}
      LIMIT 1
    `)[0]

    if (input.pinned) {
      if (existingPin) {
        return ArtifactSpacePinResult.parse({
          entryID: input.entryID,
          pinned: true,
          pinnedAt: existingPin.time_pinned,
        })
      }
      db.insert(ArtifactSpacePinTable)
        .values({
          entry_id: input.entryID,
          project_id: input.projectID,
          time_pinned: now,
        })
        .run()
    } else {
      if (!existingPin) {
        return ArtifactSpacePinResult.parse({
          entryID: input.entryID,
          pinned: false,
          pinnedAt: null,
        })
      }
      db.delete(ArtifactSpacePinTable)
        .where(and(eq(ArtifactSpacePinTable.entry_id, input.entryID), eq(ArtifactSpacePinTable.project_id, input.projectID)))
        .run()
    }

    emitArtifactSpaceChangedAfterCommit({
      projectID: input.projectID,
      directory: input.directory,
      entryID: input.entryID,
      action: "pinned",
    })

    return ArtifactSpacePinResult.parse({
      entryID: input.entryID,
      pinned: input.pinned,
      pinnedAt: input.pinned ? now : null,
    })
  })
}

export function listSessionArtifactSpacePins(input: {
  projectID: string
  sessionID: string
}): Array<{ entryID: string; pinnedAt: number }> {
  return Database.use((db) =>
    db
      .all<{ entry_id: string; time_pinned: number }>(sql`
        SELECT p.entry_id, p.time_pinned
        FROM artifact_space_pin p
        JOIN artifact_space_entry e
          ON e.id = p.entry_id
         AND e.project_id = p.project_id
        WHERE p.project_id = ${input.projectID}
          AND e.session_id = ${input.sessionID}
        ORDER BY p.time_pinned DESC, p.entry_id ASC
      `)
      .map((row) => ({ entryID: row.entry_id, pinnedAt: row.time_pinned })),
  )
}

export function restoreSessionArtifactSpacePinsInTransaction(
  db: Database.TxOrDb,
  input: {
    projectID: string
    sessionID: string
    pins: readonly { entryID: string; pinnedAt: number }[]
  },
): void {
  if (input.pins.length === 0) return
  for (const pin of input.pins) {
    const owned = db.get<{ id: string }>(sql`
      SELECT id
      FROM artifact_space_entry
      WHERE id = ${pin.entryID}
        AND project_id = ${input.projectID}
        AND session_id = ${input.sessionID}
      LIMIT 1
    `)
    if (!owned) {
      throw new NotFoundError({
        message: `Artifact Space pin entry ${pin.entryID} does not belong to imported session ${input.sessionID}`,
      })
    }
    db.insert(ArtifactSpacePinTable)
      .values({
        entry_id: pin.entryID,
        project_id: input.projectID,
        time_pinned: pin.pinnedAt,
      })
      .onConflictDoNothing()
      .run()
  }
}

function emptyPage(): ArtifactSpacePage {
  return ArtifactSpacePage.parse({
    items: [],
    nextCursor: null,
    facets: {
      total: 0,
      pinned: 0,
      screenshots: 0,
      byCategory: {
        document: 0,
        presentation: 0,
        spreadsheet: 0,
        chart_dashboard: 0,
        code_diff: 0,
        interactive_app: 0,
        media: 0,
        file: 0,
        screenshot: 0,
      },
      projects: [],
    },
  })
}
