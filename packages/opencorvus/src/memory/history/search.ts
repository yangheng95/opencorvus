import {
  type SearchResponse,
  MAX_ECHOED_QUERY_CHARS,
  MAX_FTS_QUERY_TOKENS,
  HISTORICAL_EVIDENCE_AUTHORITY,
  DEFAULT_SEARCH_LIMIT,
  MAX_SEARCH_LIMIT,
  DEFAULT_CONTEXT_WINDOW,
  MAX_CONTEXT_WINDOW,
  type SearchResultItem,
  MAX_METADATA_PREVIEW_CHARS,
  SEARCH_CONTEXT_MAX_CHARS,
  log,
} from "./contracts"
import { sanitizeConversationSearchText } from "../sanitize-text"
import {
  truncateUtf16Safe,
  clampInt,
  safeSessionTitle,
  bm25RankToScore,
  fitResponseMetadata,
  requireResponseBudget,
} from "./budget"
import { memoryFtsPhrases, memoryExcerptMarkers, memorySourceExcerpt } from "../search-text"
import { sql, Database } from "@/storage/db"
import { type CandidateRow, eligibleUserTextSql, loadMultipartText, locateMatch } from "./search-evidence"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { historyCitation } from "@opencorvus-ai/util/conversation-history"
import { loadSurroundingMessages } from "./context"

export function search(input: {
  query: string
  projectId: string
  sessionID?: string
  excludeSessionID?: string
  includeArchived?: boolean
  limit?: number
  contextWindow?: number
}): SearchResponse {
  const query = sanitizeConversationSearchText(input.query)
  const echoedQuery = truncateUtf16Safe(query, MAX_ECHOED_QUERY_CHARS).text
  const phrases = memoryFtsPhrases(query, MAX_FTS_QUERY_TOKENS)
  const ftsQuery = phrases.join(" ")
  if (!ftsQuery) {
    return { authority: HISTORICAL_EVIDENCE_AUTHORITY, query: echoedQuery, results: [] }
  }

  const limit = clampInt(input.limit, DEFAULT_SEARCH_LIMIT, 1, MAX_SEARCH_LIMIT)
  const contextWindow = clampInt(input.contextWindow, DEFAULT_CONTEXT_WINDOW, 0, MAX_CONTEXT_WINDOW)
  const includeArchived = input.includeArchived ?? true
  const markers = memoryExcerptMarkers()

  const sessionFilter = input.sessionID ? sql`AND s.id = ${input.sessionID}` : sql``
  const excludeSessionFilter = input.excludeSessionID ? sql`AND s.id != ${input.excludeSessionID}` : sql``
  const archivedFilter = includeArchived ? sql`` : sql`AND s.time_archived IS NULL`

  const candidates = Database.transaction((db) => {
    const rows = db.all<CandidateRow>(sql`
        WITH matches AS MATERIALIZED (
          SELECT
            conversation_user_fts.part_id,
            conversation_user_fts.message_id,
            m.session_id,
            m.time_created,
            conversation_user_fts.rank,
            conversation_user_fts.rowid AS fts_rowid
          FROM conversation_user_fts
          JOIN part p ON p.rowid = conversation_user_fts.rowid AND p.id = conversation_user_fts.part_id
            AND p.message_id = conversation_user_fts.message_id
          JOIN message m ON m.id = conversation_user_fts.message_id
          JOIN session s ON s.id = m.session_id
          WHERE conversation_user_fts MATCH ${ftsQuery}
            AND s.project_id = ${input.projectId}
            AND s.kind != 'system'
            AND ${sessionNotDeletedSql(sql.raw("s.id"))}
            AND json_extract(m.data, '$.role') = 'user'
            AND json_extract(m.data, '$.author') = 'user'
            AND json_extract(m.data, '$.copySources') IS NULL
            AND ${eligibleUserTextSql("p")}
            ${sessionFilter}
            ${excludeSessionFilter}
            ${archivedFilter}
        ),
        deduped AS (
          SELECT
            *,
            ROW_NUMBER() OVER (
              PARTITION BY message_id
              ORDER BY rank, time_created DESC, part_id
            ) AS message_position
          FROM matches
        ),
        top_hits AS (
          SELECT part_id, message_id, session_id, time_created, rank, fts_rowid
          FROM deduped
          WHERE message_position = 1
          ORDER BY rank, time_created DESC, message_id DESC
          LIMIT ${limit}
        )
        SELECT
          hit.part_id,
          hit.message_id,
          hit.session_id,
          s.title AS session_title,
          s.kind AS session_kind,
          s.time_archived,
          hit.time_created,
          json_extract(p.data, '$.text') AS text,
          hit.rank,
          EXISTS (
            SELECT 1 FROM part sibling
            WHERE sibling.message_id = hit.message_id AND sibling.id != hit.part_id
              AND (json_extract(sibling.data, '$.type') = 'file' OR (
                ${eligibleUserTextSql("sibling")} AND trim(json_extract(sibling.data, '$.text')) != ''
              ))
          ) AS has_other_content,
          (
            SELECT highlight(conversation_user_fts, 0, ${markers.start}, ${markers.end})
            FROM conversation_user_fts
            WHERE conversation_user_fts MATCH ${ftsQuery}
              AND conversation_user_fts.rowid = hit.fts_rowid
          ) AS highlighted
        FROM top_hits hit
        JOIN part p ON p.rowid = hit.fts_rowid AND p.id = hit.part_id
        JOIN session s ON s.id = hit.session_id
        ORDER BY hit.rank, hit.time_created DESC, hit.message_id DESC
      `)

    const multipart = loadMultipartText(db, rows)
    return rows.map((row): SearchResultItem => {
      const title = truncateUtf16Safe(safeSessionTitle(row.session_title), MAX_METADATA_PREVIEW_CHARS)
      const sanitized = sanitizeConversationSearchText(row.text)
      const { text: excerpt, matchOffset } = memorySourceExcerpt(sanitized, row.highlighted, markers)
      const full = !row.has_other_content && excerpt === sanitized
      return {
        sessionID: row.session_id,
        sessionTitle: title.text,
        ...(title.truncated ? { sessionTitleTruncated: true, sessionTitleTotalChars: title.totalChars } : {}),
        sessionKind: row.session_kind,
        sessionArchived: row.time_archived !== null,
        messageID: row.message_id,
        partID: row.part_id,
        timeCreated: row.time_created,
        score: Number(bm25RankToScore(row.rank).toFixed(4)),
        excerpt,
        textCoverage: full ? "full_message" : "excerpt",
        ...(full ? {} : locateMatch(row, sanitized, matchOffset, multipart.get(row.message_id))),
        citation: historyCitation({ sessionID: row.session_id, messageID: row.message_id }),
        context: loadSurroundingMessages(db, {
          sessionID: row.session_id,
          anchor: { id: row.message_id, time_created: row.time_created },
          before: contextWindow,
          after: contextWindow,
          maxChars: SEARCH_CONTEXT_MAX_CHARS,
        }),
      }
    })
  })

  const results: SearchResultItem[] = []
  let truncated = false
  for (const candidate of candidates) {
    // Reserve space for the optional `"truncated":true` field so setting it never crosses MAX_RESPONSE_BYTES.
    const trial: SearchResponse = {
      authority: HISTORICAL_EVIDENCE_AUTHORITY,
      query: echoedQuery,
      truncated: true,
      results: [...results, candidate],
    }
    const fitted = fitResponseMetadata(trial)
    if (fitted) {
      results.splice(0, results.length, ...fitted.results)
      truncated ||= fitted !== trial || Boolean(candidate.sessionTitleTruncated)
      continue
    }
    if (results.length === 0) {
      const { before, after, hasOlder, hasNewer } = candidate.context
      const compact: SearchResultItem = {
        ...candidate,
        context: {
          before: [],
          after: [],
          hasOlder: hasOlder || before.length > 0,
          hasNewer: hasNewer || after.length > 0,
        },
      }
      const compactTrial: SearchResponse = {
        authority: HISTORICAL_EVIDENCE_AUTHORITY,
        query: echoedQuery,
        truncated: true,
        results: [compact],
      }
      const fittedCompact =
        fitResponseMetadata(compactTrial) ??
        requireResponseBudget({
          ...compactTrial,
          results: [{ ...compact, excerpt: truncateUtf16Safe(compact.excerpt, 400).text, textCoverage: "excerpt" }],
        })
      results.push(...fittedCompact.results)
    }
    truncated = true
    break
  }

  log.info("historical conversation search", {
    projectId: input.projectId,
    queryLength: query.length,
    tokenCount: phrases.length,
    found: results.length,
    contextWindow,
    includeArchived,
    ...(truncated ? { truncated: true } : {}),
  })

  return requireResponseBudget({
    authority: HISTORICAL_EVIDENCE_AUTHORITY,
    query: echoedQuery,
    ...(truncated ? { truncated: true } : {}),
    results,
  })
}
