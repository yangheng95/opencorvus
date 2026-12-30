import { unicodeCaseInsensitiveGlob } from "@opencorvus-ai/util/unicode-search"
import { Database, eq, sql } from "@/storage/db"
import { Log } from "@/util/log"
import { sliceUtf16 } from "@/util/utf8"
import { MemoryFileTable } from "./memory.sql"
import type { HostOwnedMemoryKind, MemoryKind, MemorySearchResult, MemorySource } from "./types"
import { memoryExcerptMarkers, memoryFtsPhrases, memorySourceExcerpt, normalizeMemoryText } from "./search-text"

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
        (normalizeMemoryText(input.query).match(/[^\s]*[^\p{L}\p{M}\p{N}_\s][^\s]*/gu) ?? [])
          .filter((term) => /[\p{L}\p{N}]/u.test(term)),
      ),
    ]
    const technicalPatternsJson = technicalTerms.length
      ? JSON.stringify(technicalTerms.map((term) => unicodeCaseInsensitiveGlob(term)))
      : undefined
    const exactMatchExpr = technicalPatternsJson
      ? sql`CASE WHEN NOT EXISTS (
          SELECT 1 FROM json_each(${technicalPatternsJson}) tp
          WHERE NOT (mc.content GLOB tp.value OR mf.title GLOB tp.value)
        ) THEN 1 ELSE 0 END`
      : sql`0`
    const matches = sql`
      SELECT mc.id AS chunk_id, mc.file_id, mc.time_created, memory_fts.rank AS rank, memory_fts.rowid AS fts_rowid,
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
    // Eligibility applies before both the per-file winner and the global
    // prefix. Materialize FTS rank while its MATCH cursor is still available.
    const eligible = sql`
      WITH matches AS MATERIALIZED (${matches}), scored AS (
        SELECT *, 1.0 / (1.0 + exp((1.0 - abs(rank)) * 1.5)) * kind_weight
          * (0.8 + importance / 200.0) * (0.85 + confidence / 250.0) ${decay} AS score
        FROM matches
      )
      SELECT * FROM scored WHERE score >= ${minScore}
    `
    const order = sql`exact_match DESC, score DESC, time_created DESC, chunk_id`
    const passages = fileResults
      ? sql`SELECT * FROM (
          SELECT *, ROW_NUMBER() OVER (PARTITION BY file_id ORDER BY ${order}) AS file_position
          FROM (${eligible})
        ) WHERE file_position = 1`
      : eligible
    const candidateWindow = sql`
      SELECT chunk_id, fts_rowid, importance, confidence, time_created, exact_match, score
      FROM (${passages})
      ORDER BY ${order}
      LIMIT ${limit}
    `
    const excerptColumn = excerptMarkers
      ? sql`, (
          SELECT highlight(memory_fts, 0, ${excerptMarkers.start}, ${excerptMarkers.end})
          FROM memory_fts
          WHERE memory_fts MATCH ${query} AND memory_fts.rowid = candidate.fts_rowid
        ) AS excerpt`
      : sql``
    const includeTitleExcerpt = fileResults && !input.passageExcerpts
    const titleColumn = includeTitleExcerpt && excerptMarkers
      ? sql`, (
          SELECT highlight(memory_fts, 3, ${excerptMarkers.start}, ${excerptMarkers.end})
          FROM memory_fts
          WHERE memory_fts MATCH ${query} AND memory_fts.rowid = candidate.fts_rowid
        ) AS title_excerpt`
      : sql``
    // A single match can be one of many chunks. Check the original file in the same read
    // for both chunk and file result units so full_file vs excerpt coverage is consistent.
    const coverageColumn = input.passageExcerpts
      ? sql`, NOT EXISTS (
          SELECT 1 FROM memory_chunk sibling
          WHERE sibling.file_id = mc.file_id AND likely(sibling.project_id = mc.project_id) AND sibling.id <> mc.id
        ) AS only_chunk`
      : sql``
    type Hit = Omit<MemorySearchResult, "scope" | "key" | "onlyChunk"> & {
      key: string | null
      only_chunk?: number
      title_excerpt?: string
    }
    const rows = Database.use((db) =>
      db.all<Hit>(sql`
        SELECT
          mc.id AS chunkId, mc.file_id AS fileId, mf.title AS fileTitle, mc.content,
          mf.source, mf.kind, mf.key, candidate.importance, candidate.confidence,
          candidate.time_created AS timeCreated, candidate.score${excerptColumn}${titleColumn}${coverageColumn}
        FROM (${candidateWindow}) candidate
        JOIN memory_chunk mc ON mc.id = candidate.chunk_id
        JOIN memory_file mf ON mf.id = mc.file_id
        ORDER BY candidate.exact_match DESC, candidate.score DESC, candidate.time_created DESC, candidate.chunk_id
      `),
    )

    const final = rows.map(({ key, only_chunk, title_excerpt, excerpt, ...hit }): MemorySearchResult => {
      const content = hit.content.replace(/(?:\r?\n)+$/, "")
      const result: MemorySearchResult = { ...hit, content, scope: "project", key: key ?? undefined }
      if (only_chunk !== undefined) result.onlyChunk = Boolean(only_chunk) && content === hit.content
      if (excerptMarkers && excerpt !== undefined) {
        if (excerpt.includes(excerptMarkers.start)) {
          // FTS5 highlights map against the persisted chunk text before display trimming.
          result.excerpt = memorySourceExcerpt(hit.content, excerpt, excerptMarkers).text.replace(/(?:\r?\n)+$/, "")
        } else if (title_excerpt !== undefined) {
          result.excerpt = memorySourceExcerpt(hit.fileTitle, title_excerpt, excerptMarkers).text
        }
      }
      return result
    })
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
