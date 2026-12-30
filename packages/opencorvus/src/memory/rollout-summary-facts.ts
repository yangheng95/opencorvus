import { randomUUID } from "node:crypto"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { MessageTable, SessionPromptOwnerTable, unfinishedLocalAssistantSql } from "@/session/session.sql"
import { Database, and, asc, desc, eq, getColumns, notInArray, or, sql, type SQL, type SQLWrapper } from "@/storage/db"
import { canonicalDigestSource } from "@/util/canonical-digest"
import { sliceUtf16, splitsSurrogatePair } from "@/util/utf8"
import {
  MemoryRolloutSummaryTable,
  type RolloutExtractionStatus,
  type RolloutOutcome,
} from "./memory.sql"
import { sanitizeConversationSearchText } from "./sanitize-text"
import {
  classifyMemorySearchQuery,
  memoryExcerptMarkers,
  memoryIndexTextV1,
  memoryLiteralExcerpt,
  memorySourceExcerpt,
} from "./search-text"

const EXTRACTION_LEASE_TTL_MS = 10 * 60_000

export const DEFAULT_MAX_ROLLOUT_AGE_DAYS = 14

const DEFAULT_MAX_UNUSED_DAYS = 30

const DEFAULT_MAX_CONSOLIDATION_ROLLOUTS = 64

function buildRolloutFtsBody(input: {
  handoffSummary: string
  rolloutSummary: string
  keywords: readonly string[]
  pointers: readonly string[]
}): string {
  return sanitizeConversationSearchText(
    [input.handoffSummary, input.rolloutSummary, input.keywords.join(" "), input.pointers.join(" ")]
      .filter(Boolean)
      .join("\n"),
  )
}

function buildRolloutFtsTitle(input: { title: string; slug: string }): string {
  return sanitizeConversationSearchText([input.title, input.slug].filter(Boolean).join(" "))
}

export interface RolloutListItem {
  sessionID: string
  projectID: string
  directory: string
  gitBranch: string | null
  slug: string
  title: string
  outcome: Exclude<RolloutOutcome, "">
  handoffSummary: string
  keywords: string[]
  pointers: string[]
  tokenCount: number
  sourceUpdatedAt: number
  usageCount: number
  lastUsedAt: number | null
  timeCreated: number
  timeUpdated: number
  citation: string
}

export interface RolloutSearchHit extends RolloutListItem {
  score: number
  excerpt: string
  matchField: "title" | "slug" | "body"
  matchOffset: number
}

export interface ConsolidationSnapshotItem {
  sessionID: string
  slug: string
  title: string
  outcome: Exclude<RolloutOutcome, "">
  handoffSummary: string
  rolloutSummary: string
  keywords: string[]
  pointers: string[]
  directory: string
  gitBranch: string | null
  sourceUpdatedAt: number
  usageCount: number
  lastUsedAt: number | null
  timeUpdated: number
  digest: string
}

export function citationFor(sessionID: string): string {
  return `rollout:${sessionID}`
}

const {
  rollout_summary, global_preference_signals: _signals, extraction_status: _status,
  last_error: _error, retry_after: _retry, lease_id: _lease, lease_expires_at: _expiry,
  ...listColumns
} = getColumns(MemoryRolloutSummaryTable)

const evidenceColumns = { ...listColumns, rollout_summary }

function toListItem(row: Pick<typeof MemoryRolloutSummaryTable.$inferSelect, keyof typeof listColumns>): RolloutListItem {
  const outcome = (row.outcome || "uncertain") as Exclude<RolloutOutcome, "">
  return {
    sessionID: row.session_id,
    projectID: row.project_id,
    directory: row.directory,
    gitBranch: row.git_branch ?? null,
    slug: row.slug,
    title: row.title,
    outcome,
    handoffSummary: row.handoff_summary,
    keywords: Array.isArray(row.keywords) ? row.keywords : [],
    pointers: Array.isArray(row.pointers) ? row.pointers : [],
    tokenCount: row.token_count,
    sourceUpdatedAt: row.source_updated_at,
    usageCount: row.usage_count,
    lastUsedAt: row.last_used_at ?? null,
    timeCreated: row.time_created,
    timeUpdated: row.time_updated,
    citation: citationFor(row.session_id),
  }
}

export function syncFtsInTransaction(
  db: Database.TxOrDb,
  input: {
    sessionID: string
    projectID: string
    slug: string
    title: string
    handoffSummary: string
    rolloutSummary: string
    keywords: readonly string[]
    pointers: readonly string[]
    status: RolloutExtractionStatus
  },
): void {
  db.run(sql`DELETE FROM memory_rollout_fts WHERE session_id = ${input.sessionID}`)
  if (input.status !== "ready") return
  const body = buildRolloutFtsBody(input)
  const heading = buildRolloutFtsTitle(input)
  db.run(
    sql`INSERT INTO memory_rollout_fts(content, session_id, project_id, title) VALUES (${memoryIndexTextV1(body)}, ${input.sessionID}, ${input.projectID}, ${memoryIndexTextV1(heading)})`,
  )
}

function clearReadySummaries(
  db: Database.TxOrDb,
  projectID: string,
  ids: string[],
  now: number,
  options?: { sourceUpdatedAt?: SQL; preserveGlobalPreferences?: boolean },
) {
  const table = MemoryRolloutSummaryTable
  const targets = sql`(SELECT value FROM json_each(${JSON.stringify(ids)}))`
  db.update(table)
    .set({
      source_updated_at: options?.sourceUpdatedAt,
      slug: "",
      title: "",
      outcome: "",
      handoff_summary: "",
      rollout_summary: "",
      keywords: [],
      pointers: [],
      ...(options?.preserveGlobalPreferences ? {} : { global_preference_signals: [] }),
      token_count: 0,
      extraction_status: "noop",
      last_error: null,
      retry_after: null,
      lease_id: null,
      lease_expires_at: null,
      usage_count: 0,
      last_used_at: null,
      time_updated: now,
    })
    .where(and(eq(table.project_id, projectID), eq(table.extraction_status, "ready"), sql`${table.session_id} IN ${targets}`))
    .run()
  db.run(sql`DELETE FROM memory_rollout_fts WHERE project_id = ${projectID} AND session_id IN ${targets}`)
}

export function pruneStaleInTransaction(
  db: Database.TxOrDb,
  input: { projectID: string; maxUnusedDays?: number; maxRolloutAgeDays?: number; now?: number },
): string[] {
  const now = input.now ?? Date.now()
  const cutoff = now - (input.maxUnusedDays ?? DEFAULT_MAX_UNUSED_DAYS) * 86_400_000
  const oldestEligible = now - (input.maxRolloutAgeDays ?? DEFAULT_MAX_ROLLOUT_AGE_DAYS) * 86_400_000
  const stale = db.all<{ session_id: string; source_updated_at: number; has_preferences: number }>(sql`
      SELECT
        session_id,
        source_updated_at,
        CASE WHEN json_array_length(global_preference_signals) > 0 THEN 1 ELSE 0 END AS has_preferences
      FROM memory_rollout_summary
      WHERE project_id = ${input.projectID}
        AND (lease_expires_at IS NULL OR lease_expires_at <= ${now})
        AND (retry_after IS NULL OR retry_after <= ${now})
        AND COALESCE(last_used_at, time_updated) < ${cutoff}
        AND (
          extraction_status = 'ready'
          OR (json_array_length(global_preference_signals) = 0 AND source_updated_at < ${Math.min(cutoff, oldestEligible)})
        )
    `)
  // Keep the processed boundary while discovery could still pick the same
  // messages, and preserve distilled cross-project personal preference signals
  // across 30-day project handoff decay until the owning session is deleted.
  const clear: string[] = []
  const drop: string[] = []
  for (const row of stale) {
    if (row.has_preferences || row.source_updated_at >= oldestEligible) clear.push(row.session_id)
    else drop.push(row.session_id)
  }
  if (clear.length) clearReadySummaries(db, input.projectID, clear, now, { preserveGlobalPreferences: true })
  if (drop.length) db.run(sql`
      DELETE FROM memory_rollout_summary WHERE project_id = ${input.projectID}
        AND session_id IN (SELECT value FROM json_each(${JSON.stringify(drop)}))
    `)
  return stale.map(row => row.session_id)
}

export function visibleInProject(projectID: string) {
  const table = MemoryRolloutSummaryTable
  return and(eq(table.project_id, projectID), eq(table.extraction_status, "ready"), sessionNotDeletedSql(table.session_id))
}

export function hasVisibleInProject(db: Database.TxOrDb, projectID: string) {
  return Boolean(db.select({ id: MemoryRolloutSummaryTable.session_id }).from(MemoryRolloutSummaryTable)
    .where(visibleInProject(projectID)).limit(1).get())
}

export function selectForConsolidationInTransaction(
  db: Database.TxOrDb,
  input: { projectID: string; maxRollouts?: number; maxUnusedDays?: number; now?: number },
): ConsolidationSnapshotItem[] {
  const now = input.now ?? Date.now()
  const maxRollouts = input.maxRollouts ?? DEFAULT_MAX_CONSOLIDATION_ROLLOUTS
  const maxUnusedDays = input.maxUnusedDays ?? DEFAULT_MAX_UNUSED_DAYS
  const cutoff = now - maxUnusedDays * 86_400_000

  const rows = db
    .select(evidenceColumns)
    .from(MemoryRolloutSummaryTable)
    .where(
      and(
        visibleInProject(input.projectID),
        sql`COALESCE(${MemoryRolloutSummaryTable.last_used_at}, ${MemoryRolloutSummaryTable.time_updated}) >= ${cutoff}`,
      ),
    )
    .orderBy(
      desc(MemoryRolloutSummaryTable.usage_count),
      desc(sql<number>`COALESCE(${MemoryRolloutSummaryTable.last_used_at}, ${MemoryRolloutSummaryTable.source_updated_at})`),
      asc(MemoryRolloutSummaryTable.session_id),
    )
    .limit(maxRollouts)
    .all()

  return rows.map((row) => {
    const record = toListItem(row)
    const evidence = {
      sessionID: record.sessionID,
      slug: record.slug,
      title: record.title,
      outcome: record.outcome,
      handoffSummary: record.handoffSummary,
      rolloutSummary: row.rollout_summary,
      keywords: record.keywords,
      pointers: record.pointers,
      directory: record.directory,
    }
    return {
      ...evidence,
      gitBranch: record.gitBranch,
      sourceUpdatedAt: record.sourceUpdatedAt,
      usageCount: record.usageCount,
      lastUsedAt: record.lastUsedAt,
      timeUpdated: record.timeUpdated,
      digest: canonicalDigestSource("memory-rollout-consolidation-item", evidence).sha256,
    }
  })
}

export function list(projectID: string, options?: { limit?: number }): RolloutListItem[] {
  const limit = Math.max(1, Math.min(200, options?.limit ?? 50))
  return Database.use((db) =>
    db
      .select(listColumns)
      .from(MemoryRolloutSummaryTable)
      .where(visibleInProject(projectID))
      .orderBy(desc(MemoryRolloutSummaryTable.time_updated), desc(MemoryRolloutSummaryTable.usage_count))
      .limit(limit)
      .all()
      .map(toListItem),
  )
}

export function search(
  projectID: string,
  input: { query: string; limit?: number },
): { query: string; results: RolloutSearchHit[] } {
  const sanitizedQuery = sanitizeConversationSearchText(input.query).trim()
  const limit = Math.max(1, Math.min(50, input.limit ?? 10))
  const plan = classifyMemorySearchQuery(sanitizedQuery, 32)
  if (plan.kind === "empty") return { query: "", results: [] }

  if (plan.kind === "literal") {
    const candidates = Database.readSnapshot((db) => {
      const summary = MemoryRolloutSummaryTable
      return db
        .select({
          row: evidenceColumns,
          score: sql<number>`round(
            CASE WHEN fts.title GLOB ${plan.globPattern} THEN 0.75 ELSE 0.6 END
            + min(0.15, ln(1.0 + ${summary.usage_count}) * 0.04), 4
          )`.as("hit_score"),
        })
        .from(summary)
        .innerJoin(
          sql`memory_rollout_fts AS fts`,
          sql`fts.session_id = ${summary.session_id} AND fts.project_id = ${summary.project_id}`,
        )
        .where(
          and(
            sql`(fts.content GLOB ${plan.globPattern} OR fts.title GLOB ${plan.globPattern})`,
            visibleInProject(projectID),
          ),
        )
        .orderBy(({ score }) => [desc(score), desc(summary.time_updated), asc(summary.session_id)])
        .limit(limit)
        .all()
    })

    const results: RolloutSearchHit[] = []
    for (const { row, score } of candidates) {
      const record = toListItem(row)
      const body = buildRolloutFtsBody({ ...record, rolloutSummary: row.rollout_summary })
      const bodyMatch = memoryLiteralExcerpt(body, plan.query)
      if (bodyMatch) {
        results.push({ ...record, score, matchField: "body", excerpt: bodyMatch.text, matchOffset: bodyMatch.matchOffset })
        continue
      }
      const titleMatch = memoryLiteralExcerpt(record.title, plan.query)
      if (titleMatch) {
        results.push({ ...record, score, matchField: "title", excerpt: record.title, matchOffset: titleMatch.matchOffset })
        continue
      }
      const slugMatch = memoryLiteralExcerpt(record.slug, plan.query)
      if (slugMatch) {
        results.push({ ...record, score, matchField: "slug", excerpt: record.slug, matchOffset: slugMatch.matchOffset })
      }
    }
    return { query: plan.query, results }
  }

  const phrases = plan.phrases
  const markers = memoryExcerptMarkers()
  const candidates = Database.readSnapshot((db) => {
    const summary = MemoryRolloutSummaryTable
    const queryHits = (matchExpr: string, selected: string[] = []) =>
      db.select({
        row: evidenceColumns,
        // Apply the same relevance and usage score before limiting each match tier.
        score: sql<number>`round(
            0.85 / (1 + exp((1 - abs(bm25(memory_rollout_fts, 1.0, 0.0, 0.0, 2.0))) * 1.5))
            + min(0.15, ln(1.0 + ${summary.usage_count}) * 0.04), 4
          )`.as("hit_score"),
        highlightedTitle: sql<string>`highlight(memory_rollout_fts, 3, ${markers.start}, ${markers.end})`,
        highlightedBody: sql<string>`highlight(memory_rollout_fts, 0, ${markers.start}, ${markers.end})`,
      })
        .from(summary)
        .innerJoin(sql`memory_rollout_fts AS fts`, sql`fts.session_id = ${summary.session_id} AND fts.project_id = ${summary.project_id}`)
        .where(and(
          sql`memory_rollout_fts MATCH ${matchExpr}`,
          visibleInProject(projectID),
          selected.length ? notInArray(summary.session_id, selected) : undefined,
        ))
        .orderBy(({ score }) => [desc(score), desc(summary.time_updated), asc(summary.session_id)])
        .limit(limit - selected.length)
        .all()

    const hits = queryHits(phrases.join(" "))
    if (hits.length < limit && phrases.length > 1) {
      hits.push(...queryHits(phrases.join(" OR "), hits.map(hit => hit.row.session_id)))
    }
    return hits
  })

  const results = candidates.map(({ row, score, highlightedBody, highlightedTitle }): RolloutSearchHit => {
    const record = toListItem(row)
    if (highlightedBody.includes(markers.start)) {
      const body = buildRolloutFtsBody({ ...record, rolloutSummary: row.rollout_summary })
      const mapped = memorySourceExcerpt(body, highlightedBody, markers)
      return { ...record, score, matchField: "body", excerpt: mapped.text, matchOffset: mapped.matchOffset }
    }
    const title = buildRolloutFtsTitle(record)
    const mapped = memorySourceExcerpt(title, highlightedTitle, markers)
    const slugStart = record.slug ? title.length - record.slug.length : title.length
    const slug = mapped.matchOffset >= slugStart
    return {
      ...record, score, matchField: slug ? "slug" : "title",
      excerpt: slug ? record.slug : record.title,
      matchOffset: mapped.matchOffset - (slug ? slugStart : 0),
    }
  })
  return { query: sanitizedQuery, results }
}

export function read(
  projectID: string,
  input: {
    sessionID: string
    offset?: number
    limit?: number
    recordUsage?: boolean
  },
):
  | (RolloutListItem & {
      content: string
      offset: number
      totalChars: number
      nextOffset: number | null
      truncated: boolean
    })
  | null {
  const rawTarget = input.sessionID.trim().replace(/^rollout:/i, "").trim()
  if (!rawTarget) return null
  const requestedOffset = Math.max(0, Math.trunc(input.offset ?? 0))
  const requestedLimit = Math.max(200, Math.min(20_000, Math.trunc(input.limit ?? 8_000)))

  const resolveRow = (db: Database.TxOrDb) =>
    db
      .select(evidenceColumns)
      .from(MemoryRolloutSummaryTable)
      .where(
        and(
          visibleInProject(projectID),
          or(
            eq(MemoryRolloutSummaryTable.session_id, rawTarget),
            eq(MemoryRolloutSummaryTable.slug, rawTarget),
          ),
        ),
      )
      .orderBy(desc(MemoryRolloutSummaryTable.time_updated))
      .get()

  const row = input.recordUsage
    ? Database.immediateTransaction((db) => {
        const found = resolveRow(db)
        if (!found) return undefined
        const now = Date.now()
        const nextUsage = found.usage_count + 1
        db.update(MemoryRolloutSummaryTable)
          .set({ usage_count: nextUsage, last_used_at: now })
          .where(
            and(
              eq(MemoryRolloutSummaryTable.session_id, found.session_id),
              eq(MemoryRolloutSummaryTable.project_id, projectID),
            ),
          )
          .run()
        return { ...found, usage_count: nextUsage, last_used_at: now }
      })
    : Database.use((db) => resolveRow(db))

  if (!row) return null
  const fullText = row.rollout_summary
  const totalChars = fullText.length
  let start = Math.min(totalChars, requestedOffset)
  if (splitsSurrogatePair(fullText, start)) start = Math.max(0, start - 1)
  const page = sliceUtf16(fullText, start, start + requestedLimit)
  const end = start + page.length
  return {
    ...toListItem(row),
    content: page,
    offset: start,
    totalChars,
    nextOffset: end < totalChars ? end : null,
    truncated: start > 0 || end < totalChars,
  }
}

export function latestOrchestratorSessionSql(rootSessionID: string | SQLWrapper, projectID: string | SQLWrapper) {
  return sql`(
      SELECT orch.id
      FROM session orch
      WHERE orch.project_id = ${projectID}
        AND orch.parent_id = ${rootSessionID}
        AND orch.kind = 'orchestrator'
        AND ${sessionNotDeletedSql(sql`orch.id`)}
      ORDER BY orch.time_created DESC, orch.id DESC
      LIMIT 1
    )`
}

// Advance the session clock and delete any rollout summary/lease so an
// in-flight worker cannot commit stale content and the next pass re-extracts.
// Never UPDATE message rows in place: causal/ingress messages are immutable.
export function invalidateConversation(db: Database.TxOrDb, sessionID: string) {
  Database.requireActiveTransaction("SessionRolloutMemory.invalidateConversation")
  const version = sql`MAX(${Date.now()}, COALESCE(${latestMessageActivity(sessionID)}, 0) + 1)`
  db.run(sql`UPDATE session SET time_updated = MAX(time_updated + 1, ${version}) WHERE id = ${sessionID}
      OR id IN (SELECT parent_id FROM session WHERE id = ${sessionID} AND kind = 'orchestrator')`)
  db.run(sql`DELETE FROM memory_rollout_summary WHERE session_id = ${sessionID}
      OR session_id IN (SELECT parent_id FROM session WHERE id = ${sessionID} AND kind = 'orchestrator')`)
}

export function latestMessageActivity(sessionID: string | SQLWrapper, companionSessionID?: SQL) {
  if (!companionSessionID) {
    return sql`(SELECT MAX(${MessageTable.time_updated}) FROM ${MessageTable}
        WHERE ${MessageTable.session_id} = ${sessionID})`
  }
  return sql`(SELECT MAX(${MessageTable.time_updated}) FROM ${MessageTable}
      WHERE ${MessageTable.session_id} = ${sessionID}
         OR ${MessageTable.session_id} = ${companionSessionID})`
}

export function remove(projectID: string, sessionID: string): RolloutListItem | null {
  const cleanedID = sessionID.trim().replace(/^rollout:/i, "").trim()
  if (!cleanedID) return null
  return Database.immediateTransaction((db) => {
    const table = MemoryRolloutSummaryTable
    const target = and(
      eq(table.session_id, cleanedID),
      eq(table.project_id, projectID),
      eq(table.extraction_status, "ready"),
    )
    const existing = db.select(listColumns).from(table).where(target).get()
    if (!existing) return null
    const companion = latestOrchestratorSessionSql(cleanedID, projectID)
    // Forget through the messages present at deletion, including those a
    // refresh is still processing. A later turn can start a new extraction.
    clearReadySummaries(db, projectID, [cleanedID], Date.now(), {
      sourceUpdatedAt: sql`MAX(${table.source_updated_at}, COALESCE(${latestMessageActivity(cleanedID, companion)}, 0))`,
    })
    return toListItem(existing)
  })
}

/**
 * Read-only citation observer on completed assistant replies: increments
 * `usage_count` when a reply explicitly references sibling `rollout:<sessionID>`
 * locators in the same Project without altering any visible message text.
 */
export function recordPassiveCitations(input: {
  projectID: string
  consumerSessionID: string
  text: string
}): string[] {
  if (!input.text.includes("rollout:")) return []
  const matches = new Set<string>()
  for (const match of input.text.matchAll(/\brollout:([A-Za-z0-9_-]{6,120})\b/g)) {
    const candidate = match[1]?.trim()
    if (candidate && candidate !== input.consumerSessionID) matches.add(candidate)
  }
  if (matches.size === 0) return []
  // Slugs are search labels and may describe several Sessions. Only exact
  // sibling IDs in the visible reply establish a passive citation.
  const ids = [...matches]
  const summary = MemoryRolloutSummaryTable
  return Database.immediateTransaction(db => {
    const updated = db.update(summary)
      .set({ usage_count: sql`${summary.usage_count} + 1`, last_used_at: Date.now() })
      .where(and(
        visibleInProject(input.projectID),
        sql`${summary.session_id} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`,
      ))
      .returning({ id: summary.session_id })
      .all()
    const recorded = new Set(updated.map(row => row.id))
    return ids.filter(id => recorded.has(id))
  })
}

export interface CandidateSessionRow {
  sessionID: string
  orchestratorSessionID: string | null
  projectID: string
  directory: string
  title: string
  kind: string
  latestActivityAt: number
  taskID: string | null
  existingPreferenceSignals: string[] | null
}

// A root can keep its prompt generation for the next turn while idle.
// Use the same execution boundary at discovery, claim and settlement.
export function settledForExtraction(sessionID: string | SQL, companion?: SQL) {
  const sessions = companion ? sql`(${sessionID}, ${companion})` : sql`(${sessionID})`
  return sql`NOT EXISTS (
      SELECT 1 FROM ${SessionPromptOwnerTable} spo
      WHERE spo.session_id IN ${sessions}
        AND (spo.active_input_message_id IS NOT NULL OR spo.inbox_closing = 1)
    ) AND NOT EXISTS (
      SELECT 1 FROM ${MessageTable} open_m
      WHERE open_m.session_id IN ${sessions} AND ${unfinishedLocalAssistantSql(sql`open_m.data`)}
    )`
}

interface ExtractionScope {
  projectID: string
  sessionID?: string
  excludeSessionID?: string
  minIdleMs: number
  maxRolloutAgeDays: number
  maxClaimed: number
}

export function findEligibleSessions(input: ExtractionScope, now: number) {
  const minActivityCutoff = now - input.maxRolloutAgeDays * 86_400_000
  const orchExpr = sql`(
      CASE WHEN s.kind = 'root' THEN ${latestOrchestratorSessionSql(sql`s.id`, sql`s.project_id`)} ELSE NULL END
    )`
  // Keep blocked rows in the same projection as the due page. Eligibility
  // starts only when all three clocks (idle, lease, retry) permit admission.
  const rows = Database.use((db) =>
    db.all<CandidateSessionRow & { due: number; deadline: number | null }>(sql`
      WITH histories AS (
        SELECT
          max(coalesce(mrs.lease_expires_at,0),coalesce(mrs.retry_after,0)) AS blockedUntil,
          s.id AS sessionID,
          ${orchExpr} AS orchestratorSessionID,
          s.project_id AS projectID,
          s.directory AS directory,
          s.title AS title,
          s.kind AS kind,
          ${latestMessageActivity(sql`s.id`, orchExpr)} AS latestActivityAt,
          (
            SELECT t.id
            FROM engine_task t
            WHERE t.session_id = s.id
            LIMIT 1
          ) AS taskID,
          mrs.global_preference_signals AS existingPreferenceSignals
        FROM session s
        LEFT JOIN memory_rollout_summary mrs ON mrs.session_id = s.id
        WHERE s.project_id = ${input.projectID}
          AND s.parent_id IS NULL
          AND s.kind IN ('assistant', 'root', 'mission')
          ${input.sessionID ? sql`AND s.id = ${input.sessionID}` : sql``}
          ${input.excludeSessionID ? sql`AND s.id != ${input.excludeSessionID}` : sql``}
          AND ${sessionNotDeletedSql(sql`s.id`)}
          AND NOT EXISTS (
            SELECT 1 FROM engine_task mt
            WHERE mt.session_id = s.id
              AND mt.source = 'mission'
              AND json_extract(mt.metadata, '$.actor') = 'mission'
          )
          AND ${settledForExtraction(sql`s.id`, orchExpr)}
          AND EXISTS (
            SELECT 1 FROM ${MessageTable} user_m
            WHERE (user_m.session_id = s.id OR user_m.session_id = ${orchExpr})
              AND json_extract(user_m.data, '$.role') = 'user'
              AND json_extract(user_m.data, '$.author') = 'user'
              AND json_extract(user_m.data, '$.copySources') IS NULL
          )
          AND EXISTS (
            SELECT 1 FROM ${MessageTable} done_m
            WHERE (done_m.session_id = s.id OR done_m.session_id = ${orchExpr})
              AND json_extract(done_m.data, '$.role') = 'assistant'
              AND COALESCE(json_extract(done_m.data, '$.summary'), 0) != 1
              AND json_extract(done_m.data, '$.time.completed') IS NOT NULL
          )
        GROUP BY s.id
        HAVING latestActivityAt IS NOT NULL
          AND latestActivityAt >= ${minActivityCutoff}
          AND (mrs.session_id IS NULL OR mrs.source_updated_at < latestActivityAt)
      ), candidates AS MATERIALIZED (
        SELECT *,max(blockedUntil,latestActivityAt + ${Math.max(0, input.minIdleMs)}) AS eligibleAt FROM histories
      ), totals AS (
        SELECT count(*) FILTER (WHERE eligibleAt <= ${now}) AS due,
          min(eligibleAt) FILTER (WHERE eligibleAt > ${now}) AS deadline FROM candidates
      ), page AS (
        SELECT * FROM candidates WHERE eligibleAt <= ${now}
        ORDER BY latestActivityAt DESC,sessionID LIMIT ${input.maxClaimed}
      )
      SELECT * FROM totals LEFT JOIN page ON true ORDER BY latestActivityAt DESC,sessionID
      `),
  )
  const batch: CandidateSessionRow[] = rows.filter(row => row.sessionID != null)
  return { batch, remaining: rows[0]!.due - batch.length, deadline: rows[0]!.deadline }
}

export function tryClaimSessionLease(scope: ExtractionScope, sessionID: string) {
  return Database.immediateTransaction(db => {
    // A queued session may have resumed, been deleted or failed in another
    // process since discovery. Recheck the same eligibility at admission.
    const now = Date.now()
    const [candidate] = findEligibleSessions({ ...scope, sessionID }, now).batch
    if (!candidate) return
    const leaseID = randomUUID()
    const lease = { lease_id: leaseID, lease_expires_at: now + EXTRACTION_LEASE_TTL_MS }
    const table = MemoryRolloutSummaryTable
    db.insert(table)
      .values({
        session_id: sessionID,
        project_id: candidate.projectID,
        directory: candidate.directory,
        keywords: [],
        pointers: [],
        global_preference_signals: [],
        extraction_status: "extracting",
        ...lease,
      })
      .onConflictDoUpdate({
        target: table.session_id,
        set: {
          ...lease,
          // The last successful handoff remains readable during a refresh.
          extraction_status: sql`CASE WHEN ${table.extraction_status} IN ('ready','noop') THEN ${table.extraction_status} ELSE 'extracting' END`,
        },
      })
      .run()
    return { candidate, leaseID }
  })
}
