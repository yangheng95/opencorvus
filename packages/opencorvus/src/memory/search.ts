import { unicodeCaseInsensitiveGlob } from "@opencorvus-ai/util/unicode-search"
import { Database, eq, sql } from "@/storage/db"
import { Log } from "@/util/log"
import { sliceUtf16 } from "@/util/utf8"
import { MemoryFileTable } from "./memory.sql"
import type { HostOwnedMemoryKind, MemoryKind, MemorySearchResult, MemorySource } from "./types"
import { memoryExcerptMarkers, memoryFtsPhrases, memoryQueryTerms, memorySourceExcerpt, normalizeMemoryText } from "./search-text"

export namespace MemorySearch {
  const log = Log.create({ service: "memory.search" })

  const HALF_LIFE_DAYS = 30
  const LAMBDA = Math.LN2 / HALF_LIFE_DAYS

  /**
   * Host-owned kinds are per-project singleton documents addressed by
   * deterministic identity, and their chunk content is a JSON envelope rather
   * than prose. They are not relevance-search results at all, so they are
   * absent from this map instead of carrying a zero weight: a zero weight let
   * them match full-text, consume candidate slots, and then vanish below
   * `minScore`, which reads as "indexed but unsearchable".
   *
   * Every other `MemoryKind` must appear here. `Partial<Record<...>>` was the
   * previous constraint, so a kind added to the union and forgotten here fell
   * out of `SEARCHABLE_KINDS` with nothing to say so — written, indexed, and
   * unfindable, which is the defect `HOST_OWNED_MEMORY_KINDS` was introduced
   * to end and which this map was never actually joined to.
   */
  const KIND_WEIGHT = {
    profile: 1.45,
    lesson: 1.25,
    fact: 1.1,
    note: 0.95,
    episode: 0.8,
  } as const satisfies Record<SearchableMemoryKind, number>

  type SearchableMemoryKind = Exclude<MemoryKind, HostOwnedMemoryKind>

  const SEARCHABLE_KINDS = Object.keys(KIND_WEIGHT) as SearchableMemoryKind[]

  function isSearchableKind(kind: MemoryKind): kind is SearchableMemoryKind {
    return kind in KIND_WEIGHT
  }

  function projectHasMemory(projectId: string): boolean {
    const row = Database.use((db) =>
      db
        .select({ id: MemoryFileTable.id })
        .from(MemoryFileTable)
        .where(eq(MemoryFileTable.project_id, projectId))
        .limit(1)
        .get(),
    )
    return row !== undefined
  }

  export function search(input: {
    query: string
    projectId: string
    limit?: number
    resultUnit?: "chunk" | "file"
    /** Resolve native match positions for short agent-facing passage previews. */
    passageExcerpts?: boolean
    minScore?: number
    temporalDecay?: boolean
    kinds?: MemoryKind[]
    sources?: MemorySource[]
  }) {
    const limit = input.limit ?? 6
    const minScore = input.minScore ?? 0.1

    // Argument validation precedes every data-dependent short circuit below:
    // an unsupported kind is a caller error whether or not this project has
    // any memory yet, and returning [] for it would be the same silent
    // "indexed but unsearchable" behaviour the zero weight used to produce.
    const requestedKinds = input.kinds && input.kinds.length > 0 ? input.kinds : undefined
    const unsearchable = requestedKinds?.filter((kind) => !isSearchableKind(kind)) ?? []
    if (unsearchable.length > 0) {
      throw new Error(
        `Memory search kinds must be relevance-searchable. expected one of: ${SEARCHABLE_KINDS.join(", ")}; ` +
          `received: ${unsearchable.join(", ")}`,
      )
    }
    const searchedKinds = requestedKinds ?? SEARCHABLE_KINDS

    const normalizedQuery = normalizeMemoryText(input.query).trim()
    if (!normalizedQuery) {
      log.info("empty search query after trimming")
      return []
    }
    if (!projectHasMemory(input.projectId)) {
      log.info("memory empty for project — skipping full-text search pipeline", { projectId: input.projectId })
      return []
    }

    const kindWeight = sql.join(
      SEARCHABLE_KINDS.map(kind => sql`WHEN ${kind} THEN ${KIND_WEIGHT[kind]}`),
      sql` `,
    )
    const decay = input.temporalDecay
      ? sql`* exp(${-LAMBDA} * ((${Date.now()} - time_created) / 86400000.0))`
      : sql``
    const kindFilter = sql`AND mf.kind IN (${sql.join(
      searchedKinds.map((kind) => sql`${kind}`),
      sql`, `,
    )})`
    const sourceFilter =
      input.sources && input.sources.length > 0
        ? sql`AND mf.source IN (${sql.join(
            input.sources.map((source) => sql`${source}`),
            sql`, `,
          )})`
        : sql``

    const query = memoryFtsPhrases(input.query).join(" ")
    if (!query) {
      // Non-blank symbol/emoji/punctuation queries (e.g. "🙂", "::") carry no
      // FTS5 word tokens; fall back cleanly to NFC-folded substring matching
      // for parity with global user memory and QuickNote search.
      const foldedPattern = unicodeCaseInsensitiveGlob(normalizedQuery)
      const fileResults = input.resultUnit === "file"
      const coverageColumn = input.passageExcerpts
        ? sql`, NOT EXISTS (
            SELECT 1 FROM memory_chunk sibling
            WHERE sibling.file_id = mc.file_id AND likely(sibling.project_id = mc.project_id) AND sibling.id <> mc.id
          ) AS only_chunk`
        : sql``
      const symbolMatches = sql`
        SELECT
          mc.id AS chunk_id,
          mc.file_id,
          mc.time_created,
          CASE mf.kind ${kindWeight} END AS kind_weight,
          min(100, max(0, round(mf.importance))) AS importance,
          min(100, max(0, round(mf.confidence))) AS confidence
        FROM memory_chunk mc
        JOIN memory_file mf ON mf.id = mc.file_id
        WHERE mc.project_id = ${input.projectId}
          AND mf.project_id = ${input.projectId}
          ${kindFilter}
          ${sourceFilter}
          AND (mc.content GLOB ${foldedPattern} OR mf.title GLOB ${foldedPattern})
      `
      const symbolEligible = sql`
        WITH matches AS MATERIALIZED (${symbolMatches}), scored AS (
          SELECT *, 0.6 * kind_weight
            * (0.8 + importance / 200.0) * (0.85 + confidence / 250.0) ${decay} AS score
          FROM matches
        )
        SELECT * FROM scored WHERE score >= ${minScore}
      `
      const symbolOrder = sql`score DESC, time_created DESC, chunk_id`
      const symbolPassages = fileResults
        ? sql`SELECT * FROM (
            SELECT *, ROW_NUMBER() OVER (PARTITION BY file_id ORDER BY ${symbolOrder}) AS file_position
            FROM (${symbolEligible})
          ) WHERE file_position = 1`
        : symbolEligible
      const symbolWindow = sql`
        SELECT chunk_id, importance, confidence, time_created, score
        FROM (${symbolPassages})
        ORDER BY ${symbolOrder}
        LIMIT ${limit}
      `
      type SymbolHit = Omit<MemorySearchResult, "scope" | "key" | "onlyChunk" | "excerpt"> & {
        key: string | null
        only_chunk?: number
      }
      const rows = Database.use((db) =>
        db.all<SymbolHit>(sql`
          SELECT
            mc.id AS chunkId, mc.file_id AS fileId, mf.title AS fileTitle, mc.content,
            mf.source, mf.kind, mf.key, candidate.importance, candidate.confidence,
            candidate.time_created AS timeCreated, candidate.score${coverageColumn}
          FROM (${symbolWindow}) candidate
          JOIN memory_chunk mc ON mc.id = candidate.chunk_id
          JOIN memory_file mf ON mf.id = mc.file_id
          ORDER BY candidate.score DESC, candidate.time_created DESC, candidate.chunk_id
        `),
      )
      const needle = normalizedQuery.toLowerCase()
      const final = rows.map(({ key, only_chunk, ...hit }): MemorySearchResult => {
        const content = hit.content.replace(/(?:\r?\n)+$/, "")
        const result: MemorySearchResult = { ...hit, content, scope: "project", key: key ?? undefined }
        if (only_chunk !== undefined) result.onlyChunk = Boolean(only_chunk) && content === hit.content
        if (fileResults || input.passageExcerpts) {
          const normalizedContent = normalizeMemoryText(content)
          const idx = normalizedContent.toLowerCase().indexOf(needle)
          if (idx >= 0) {
            const start = Math.max(0, idx - 80)
            const end = Math.min(normalizedContent.length, idx + needle.length + 120)
            result.excerpt = sliceUtf16(normalizedContent, start, end)
          } else {
            result.excerpt = hit.fileTitle
          }
        }
        return result
      })
      log.info("symbol substring search", {
        queryLength: input.query.length,
        projectId: input.projectId,
        kinds: input.kinds?.join(","),
        resultUnit: input.resultUnit ?? "chunk",
        found: final.length,
      })
      return final
    }
    const technicalTerms = [
      ...new Set(
        (normalizeMemoryText(input.query).match(/[^\s]*[^\p{L}\p{M}\p{N}\s][^\s]*/gu) ?? [])
          .filter((term) => /[\p{L}\p{N}]/u.test(term)),
      ),
    ]
    const technicalPatternsJson = technicalTerms.length
      ? JSON.stringify(technicalTerms.map((term) => unicodeCaseInsensitiveGlob(term)))
      : undefined
    const exactMatchExpr = technicalPatternsJson
      ? sql`CASE WHEN NOT EXISTS (
          SELECT 1 FROM json_each(${technicalPatternsJson}) tp
          WHERE NOT (mc.content GLOB tp.value OR mf.title GLOB tp.value OR memory_fts.content GLOB tp.value)
        ) THEN 1 ELSE 0 END`
      : sql`0`
    const matches = sql`
      SELECT mc.id AS chunk_id, mc.file_id, mc.time_created, mc.content AS chunk_content, mf.title AS file_title,
        memory_fts.rowid AS fts_rowid,
        ${exactMatchExpr} AS exact_match,
        CASE mf.kind ${kindWeight} END AS kind_weight,
        min(100, max(0, round(mf.importance))) AS importance,
        min(100, max(0, round(mf.confidence))) AS confidence
      FROM memory_fts
      JOIN memory_chunk mc ON mc.id = memory_fts.chunk_id
      JOIN memory_file mf ON mf.id = mc.file_id
      WHERE memory_fts MATCH ${query}
        AND memory_fts.project_id = ${input.projectId}
        AND mc.project_id = ${input.projectId}
        AND mf.project_id = ${input.projectId}
        ${kindFilter}
        ${sourceFilter}
    `
    const fileResults = input.resultUnit === "file"
    const excerptMarkers = fileResults || input.passageExcerpts ? memoryExcerptMarkers() : undefined
    const queryTokens = [...new Set(memoryQueryTerms(input.query).map((term) => term.toLowerCase()))]
    const rawMatched = Database.use((db) => {
      const stats = db.get<{ docCount: number; avgLen: number }>(sql`
        SELECT COUNT(*) AS docCount, COALESCE(AVG(length(content)), 1.0) AS avgLen
        FROM memory_chunk
        WHERE project_id = ${input.projectId}
      `)
      const matchedRows = db.all<{
        chunk_id: string
        file_id: string
        time_created: number
        chunk_content: string
        file_title: string
        fts_rowid: number
        exact_match: number
        kind_weight: number
        importance: number
        confidence: number
      }>(matches)
      return {
        docCount: Math.max(1, stats?.docCount ?? 1),
        avgLen: Math.max(1, stats?.avgLen ?? 1),
        matchedRows,
      }
    })
    const termDf = new Map<string, number>()
    const rowTermCounts = rawMatched.matchedRows.map((row) => {
      const normalized = `${normalizeMemoryText(row.file_title)} ${normalizeMemoryText(row.chunk_content)}`.toLowerCase()
      const tokens = normalized.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
      const counts = new Map<string, number>()
      for (const tok of tokens) {
        counts.set(tok, (counts.get(tok) ?? 0) + 1)
      }
      for (const qt of queryTokens) {
        if ((counts.get(qt) ?? 0) > 0) {
          termDf.set(qt, (termDf.get(qt) ?? 0) + 1)
        }
      }
      return { counts, docLen: Math.max(1, tokens.length) }
    })
    const nowMs = Date.now()
    const decayRate = input.temporalDecay ? LAMBDA / 86_400_000 : 0
    const avgTokenLen =
      rowTermCounts.length > 0
        ? rowTermCounts.reduce((acc, item) => acc + item.docLen, 0) / rowTermCounts.length
        : 1
    const scoredCandidates = rawMatched.matchedRows
      .map((row, index) => {
        const { counts, docLen } = rowTermCounts[index]!
        let bm25 = 0
        const k1 = 1.2
        const b = 0.75
        for (const qt of queryTokens) {
          const tf = counts.get(qt) ?? 0
          if (tf <= 0) continue
          const df = termDf.get(qt) ?? 1
          const idf = Math.log(1 + (rawMatched.docCount - df + 0.5) / (df + 0.5))
          bm25 += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (docLen / Math.max(1, avgTokenLen)))))
        }
        const decayFactor = decayRate > 0 ? Math.exp(-decayRate * Math.max(0, nowMs - row.time_created)) : 1
        const score =
          (1.0 / (1.0 + Math.exp((1.0 - Math.abs(bm25)) * 1.5))) *
          row.kind_weight *
          (0.8 + row.importance / 200.0) *
          (0.85 + row.confidence / 250.0) *
          decayFactor
        return { ...row, score }
      })
      .filter((row) => row.score >= minScore)
      .sort((a, b) => {
        if (b.exact_match !== a.exact_match) return b.exact_match - a.exact_match
        if (b.score !== a.score) return b.score - a.score
        if (b.time_created !== a.time_created) return b.time_created - a.time_created
        return a.chunk_id.localeCompare(b.chunk_id)
      })
    const dedupedCandidates = fileResults
      ? (() => {
          const seenFiles = new Set<string>()
          const winners: typeof scoredCandidates = []
          for (const row of scoredCandidates) {
            if (seenFiles.has(row.file_id)) continue
            seenFiles.add(row.file_id)
            winners.push(row)
            if (winners.length >= limit) break
          }
          return winners
        })()
      : scoredCandidates.slice(0, limit)
    if (dedupedCandidates.length === 0) return []
    const excerptColumn = excerptMarkers
      ? sql`, (
          SELECT highlight(memory_fts, 0, ${excerptMarkers.start}, ${excerptMarkers.end})
          FROM memory_fts
          WHERE memory_fts MATCH ${query} AND memory_fts.rowid = ${sql.raw("candidate_rowid")}
        ) AS excerpt`
      : sql``
    const includeTitleExcerpt = fileResults && !input.passageExcerpts
    const titleColumn = includeTitleExcerpt && excerptMarkers
      ? sql`, (
          SELECT highlight(memory_fts, 3, ${excerptMarkers.start}, ${excerptMarkers.end})
          FROM memory_fts
          WHERE memory_fts MATCH ${query} AND memory_fts.rowid = ${sql.raw("candidate_rowid")}
        ) AS title_excerpt`
      : sql``
    const coverageColumn = input.passageExcerpts
      ? sql`, NOT EXISTS (
          SELECT 1 FROM memory_chunk sibling
          WHERE sibling.file_id = mc.file_id AND likely(sibling.project_id = mc.project_id) AND sibling.id <> mc.id
        ) AS only_chunk`
      : sql``
    type Hit = Omit<MemorySearchResult, "scope" | "key" | "onlyChunk" | "score"> & {
      key: string | null
      only_chunk?: number
      title_excerpt?: string
    }
    const final = Database.use((db) =>
      dedupedCandidates.flatMap((cand): MemorySearchResult[] => {
        const hit = db.get<Hit>(sql`
          SELECT
            mc.id AS chunkId, mc.file_id AS fileId, mf.title AS fileTitle, mc.content,
            mf.source, mf.kind, mf.key, ${cand.importance} AS importance, ${cand.confidence} AS confidence,
            mc.time_created AS timeCreated
            ${excerptMarkers ? sql`, (SELECT highlight(memory_fts, 0, ${excerptMarkers.start}, ${excerptMarkers.end}) FROM memory_fts WHERE memory_fts MATCH ${query} AND memory_fts.rowid = ${cand.fts_rowid}) AS excerpt` : sql``}
            ${includeTitleExcerpt && excerptMarkers ? sql`, (SELECT highlight(memory_fts, 3, ${excerptMarkers.start}, ${excerptMarkers.end}) FROM memory_fts WHERE memory_fts MATCH ${query} AND memory_fts.rowid = ${cand.fts_rowid}) AS title_excerpt` : sql``}
            ${coverageColumn}
          FROM memory_chunk mc
          JOIN memory_file mf ON mf.id = mc.file_id
          WHERE mc.id = ${cand.chunk_id}
        `)
        if (!hit) return []
        const { key, only_chunk, title_excerpt, excerpt, ...rest } = hit
        const content = rest.content.replace(/(?:\r?\n)+$/, "")
        const result: MemorySearchResult = {
          ...rest,
          content,
          score: cand.score,
          scope: "project",
          key: key ?? undefined,
        }
        if (only_chunk !== undefined) result.onlyChunk = Boolean(only_chunk) && content === rest.content
        if (excerptMarkers && excerpt !== undefined) {
          if (excerpt.includes(excerptMarkers.start)) {
            result.excerpt = memorySourceExcerpt(rest.content, excerpt, excerptMarkers).text.replace(/(?:\r?\n)+$/, "")
          } else if (title_excerpt !== undefined) {
            result.excerpt = memorySourceExcerpt(rest.fileTitle, title_excerpt, excerptMarkers).text
          }
        }
        return [result]
      }),
    )
    void excerptColumn
    void titleColumn
    log.info("full-text search", {
      queryLength: input.query.length,
      projectId: input.projectId,
      kinds: input.kinds?.join(","),
      resultUnit: input.resultUnit ?? "chunk",
      found: final.length,
    })
    return final
  }

  /**
   * Normalize file metrics before persistence and when reading file metadata.
   */
  export function clampScore(value: number | undefined, defaultValue: number) {
    if (typeof value !== "number" || Number.isNaN(value)) return defaultValue
    return Math.max(0, Math.min(100, Math.round(value)))
  }
}
