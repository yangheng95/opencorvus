import { Database as SQLite } from "bun:sqlite"
import { memoryIndexTextV1 } from "@/memory/search-text"
import { sanitizeConversationSearchText } from "@/memory/sanitize-text"
import {
  backfillArtifactSpaceSqlite,
  collectExpectedArtifactSpaceEntryIDsSqlite,
  populateArtifactSpaceFtsSqlite,
} from "@/artifact-space/backfill"
import { quoteIdentifier, readSchemaObjects, SchemaMigrationError, type SchemaObject } from "./schema-contract"
import { queryAllFinalized } from "./sqlite-statement"



export type DerivedIndexDefinition = {
  readonly name: string
  /** Bump this string whenever the index schema, tokenizer, or projection changes. */
  readonly definitionVersion: string
  /** Authoritative CREATE statements included in SCHEMA_DDL and replayed on rebuild. */
  readonly ddl: string
  readonly triggerDDL?: string
  /** Deterministically populate the freshly created derived index from authoritative tables. */
  readonly populate: (sqlite: SQLite) => void
  /** Read-only bidirectional identity check against authoritative source rows. */
  readonly inspectConsistency?: (sqlite: SQLite) => string[]
}

const MEMORY_FTS_DDL = `CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
  content,
  chunk_id UNINDEXED,
  project_id UNINDEXED,
  title
);`

const MEMORY_ROLLOUT_FTS_DDL = `CREATE VIRTUAL TABLE IF NOT EXISTS memory_rollout_fts USING fts5(
  content,
  session_id UNINDEXED,
  project_id UNINDEXED,
  title
);`

const CONVERSATION_USER_FTS_DDL = `CREATE VIRTUAL TABLE IF NOT EXISTS conversation_user_fts USING fts5(
  content,
  part_id UNINDEXED,
  message_id UNINDEXED
);`

export const ARTIFACT_SPACE_FTS_DDL = `CREATE VIRTUAL TABLE IF NOT EXISTS artifact_space_fts USING fts5(
  title,
  subtitle,
  owner_title,
  search_text,
  entry_id UNINDEXED,
  project_id UNINDEXED
);`

const CONVERSATION_DELETE_TRIGGER = `CREATE TRIGGER IF NOT EXISTS conversation_user_fts_part_delete
AFTER DELETE ON part
FOR EACH ROW
BEGIN
  DELETE FROM conversation_user_fts WHERE rowid = OLD.rowid;
END;`

function populateMemoryFts(sqlite: SQLite): void {
  const rows = queryAllFinalized<{
    chunk_id: string
    project_id: string
    content: string
    title: string
  }>(
    sqlite,
    // F-16: Host-owned JSON envelope kinds (project_context, user_message) are
    // intentionally excluded from live memory_fts writes and relevance search.
    // Match that exact boundary on rebuild so live and rebuilt indexes agree.
    `SELECT mc.id AS chunk_id, mc.project_id AS project_id, mc.content AS content, mf.title AS title
     FROM memory_chunk mc
     JOIN memory_file mf ON mf.id = mc.file_id AND mf.project_id = mc.project_id
     WHERE mf.kind NOT IN ('user_message', 'project_context')
     ORDER BY mc.rowid ASC`,
  )
  if (rows.length === 0) return
  const insert = sqlite.query("INSERT INTO memory_fts(content, chunk_id, project_id, title) VALUES(?, ?, ?, ?)")
  try {
    for (const row of rows) {
      insert.run(memoryIndexTextV1(row.content), row.chunk_id, row.project_id, memoryIndexTextV1(row.title))
    }
  } finally {
    insert.finalize()
  }
}

type ConversationBackfillRow = {
  part_rowid: string
  part_id: string
  message_id: string
  text: string
}

const conversationRows = `SELECT
      CAST(p.rowid AS TEXT) AS part_rowid,
      p.id AS part_id,
      p.message_id AS message_id,
      json_extract(p.data, '$.text') AS text
     FROM part p
     JOIN message m ON m.id = p.message_id
     JOIN session s ON s.id = m.session_id
     WHERE s.kind != 'system'
       AND NOT EXISTS (
         SELECT 1 FROM protocol_event pe
         WHERE pe.aggregate_type = 'session'
           AND pe.aggregate_id = s.id
           AND pe.type = 'session.deleted'
       )
       AND json_extract(m.data, '$.role') = 'user'
       AND json_extract(m.data, '$.author') = 'user'
       AND json_extract(m.data, '$.copySources') IS NULL
       AND json_extract(p.data, '$.type') = 'text'
       AND json_type(p.data, '$.text') = 'text'
       AND (json_extract(p.data, '$.kind') IS NULL OR json_extract(p.data, '$.kind') = 'user_content')
       AND (json_extract(p.data, '$.source') IS NULL OR json_extract(p.data, '$.source') = 'user')
     ORDER BY p.rowid ASC`

function populateConversationUserFts(sqlite: SQLite): void {
  const selectBatch = sqlite.query<ConversationBackfillRow, []>(conversationRows)
  const insert = sqlite.query(
    "INSERT INTO conversation_user_fts(rowid, content, part_id, message_id) VALUES(?, ?, ?, ?)",
  )
  try {
    for (const row of selectBatch.iterate()) {
      const sanitized = sanitizeConversationSearchText(row.text)
      if (sanitized.trim()) insert.run(row.part_rowid, memoryIndexTextV1(sanitized), row.part_id, row.message_id)
    }
  } finally {
    selectBatch.finalize()
    insert.finalize()
  }
}

/**
 * Single authoritative registry of rebuildable derived SQLite indexes.
 * Updating any entry's `definitionVersion` (and `ddl` / `populate`) triggers
 * automatic transactional self-healing on next database open without requiring
 * a database schema migration revision.
 */
function populateMemoryRolloutFts(sqlite: SQLite): void {
  const tableExists = queryAllFinalized<{ name: string }>(
    sqlite,
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'memory_rollout_summary' LIMIT 1",
  )
  if (tableExists.length === 0) return
  const rows = queryAllFinalized<RolloutRow>(
    sqlite,
    `SELECT
       session_id,
       project_id,
       slug,
       title,
       handoff_summary,
       rollout_summary,
       keywords,
       pointers
     FROM memory_rollout_summary
     WHERE extraction_status = 'ready'
     ORDER BY rowid ASC`,
  )
  if (rows.length === 0) return
  const insert = sqlite.query(
    "INSERT INTO memory_rollout_fts(content, session_id, project_id, title) VALUES(?, ?, ?, ?)",
  )
  try {
    for (const row of rows) {
      const { content, title } = rolloutIndexText(row)
      insert.run(content, row.session_id, row.project_id, title)
    }
  } finally {
    insert.finalize()
  }
}

function parseStringArrayJson(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === "string")
  } catch {
    return []
  }
}

type RolloutRow = {
    session_id: string
    project_id: string
    slug: string
    title: string
    handoff_summary: string
    rollout_summary: string
    keywords: string
    pointers: string
  }

function rolloutIndexText(row: RolloutRow) {
  const keywordsText = parseStringArrayJson(row.keywords).join(" ")
  const pointersText = parseStringArrayJson(row.pointers).join(" ")
  const body = [row.handoff_summary, row.rollout_summary, keywordsText, pointersText].filter(Boolean).join("\n")
  const heading = [row.title, row.slug].filter(Boolean).join(" ")
  return {
    content: memoryIndexTextV1(sanitizeConversationSearchText(body)),
    title: memoryIndexTextV1(sanitizeConversationSearchText(heading)),
  }
}

// Stream a single set-oriented join. The count detects omitted identities
// without running a correlated virtual-table scan for every source row.
function inspectTextIndex<T extends { project_id: string }>(
  sqlite: SQLite, name: "memory_fts" | "memory_rollout_fts", key: "chunk_id" | "session_id",
  source: string, expected: (row: T) => { title: string; content: string }, missing: string, extra: string,
) {
  const query = sqlite.query<T & {
    identity: string; indexed_text: string; heading: string; matched: string | null
  }, []>(`SELECT s.*, f.${key} identity, f.content indexed_text, f.title heading, s.${key} matched
    FROM ${name} f LEFT JOIN (${source}) s ON s.${key} = f.${key} AND s.project_id = f.project_id
    ORDER BY f.${key}, f.project_id`)
  const problems = new Set<string>()
  let previous: string | undefined
  let count = 0
  try {
    for (const row of query.iterate()) {
      if (row.matched === null) {
        problems.add(extra)
        continue
      }
      if (row.identity === previous) problems.add(`${name} duplicate identity`)
      else count++
      previous = row.identity
      const text = expected(row)
      if (text.content !== row.indexed_text || text.title !== row.heading) problems.add(`${name} stale indexed content`)
    }
  } finally {
    query.finalize()
  }
  const total = queryAllFinalized<{ n: number }>(sqlite, `SELECT COUNT(*) n FROM (${source})`)[0]!.n
  if (count !== total) problems.add(missing)
  return [...problems]
}

function inspectMemoryFtsConsistency(sqlite: SQLite) {
  return inspectTextIndex<{ project_id: string; title: string; content: string }>(sqlite, "memory_fts", "chunk_id",
    `SELECT mc.id chunk_id, mc.project_id, mc.content, mf.title FROM memory_chunk mc
      JOIN memory_file mf ON mf.id=mc.file_id AND mf.project_id=mc.project_id
      WHERE mf.kind NOT IN ('user_message','project_context')`,
    row => ({ content: memoryIndexTextV1(row.content), title: memoryIndexTextV1(row.title) }),
    "memory_fts missing eligible memory_chunk identity", "memory_fts extra or ineligible search identity")
}

function inspectMemoryRolloutFtsConsistency(sqlite: SQLite) {
  if (!queryAllFinalized(sqlite, "SELECT 1 FROM sqlite_master WHERE name='memory_rollout_summary'").length) return []
  return inspectTextIndex<RolloutRow>(sqlite, "memory_rollout_fts", "session_id",
    "SELECT * FROM memory_rollout_summary WHERE extraction_status='ready'", rolloutIndexText,
    "memory_rollout_fts missing ready rollout identity", "memory_rollout_fts extra or stale rollout identity")
}

function inspectConversationUserFtsConsistency(sqlite: SQLite): string[] {
  const problems: string[] = []
  const extra = queryAllFinalized<{ found: number }>(
    sqlite,
    `SELECT 1 AS found FROM conversation_user_fts f
     LEFT JOIN part p ON p.rowid = f.rowid
     LEFT JOIN message m ON m.id = p.message_id
     LEFT JOIN session s ON s.id = m.session_id
     WHERE p.id IS NULL
        OR f.part_id IS NOT p.id
        OR f.message_id IS NOT p.message_id
        OR s.id IS NULL
        OR s.kind = 'system'
        OR EXISTS (
          SELECT 1 FROM protocol_event pe
          WHERE pe.aggregate_type = 'session'
            AND pe.aggregate_id = s.id
            AND pe.type = 'session.deleted'
        )
        OR json_extract(m.data, '$.role') IS NOT 'user'
        OR json_extract(m.data, '$.author') IS NOT 'user'
        OR json_extract(m.data, '$.copySources') IS NOT NULL
        OR json_extract(p.data, '$.type') IS NOT 'text'
        OR json_type(p.data, '$.text') IS NOT 'text'
        OR (json_extract(p.data, '$.kind') IS NOT NULL AND json_extract(p.data, '$.kind') != 'user_content')
        OR (json_extract(p.data, '$.source') IS NOT NULL AND json_extract(p.data, '$.source') != 'user')
     LIMIT 1`,
  )
  if (extra.length > 0) problems.push("conversation_user_fts extra or mismatched search identity")

  const rows = sqlite.query<ConversationBackfillRow & { indexed_text: string | null }, []>(
    `SELECT source.*, f.content indexed_text FROM (${conversationRows}) source
      LEFT JOIN conversation_user_fts f ON f.rowid = CAST(source.part_rowid AS INTEGER)`,
  )
  try {
    for (const row of rows.iterate()) {
      const content = sanitizeConversationSearchText(row.text)
      if (content.trim() ? memoryIndexTextV1(content) !== row.indexed_text : row.indexed_text !== null) {
        problems.push(row.indexed_text === null ? "conversation_user_fts missing eligible user message search identity"
          : "conversation_user_fts stale indexed content")
        break
      }
    }
  } finally {
    rows.finalize()
  }
  return problems
}

function inspectArtifactSpaceFtsConsistency(sqlite: SQLite): string[] {
  const tableExists = queryAllFinalized<{ name: string }>(
    sqlite,
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'artifact_space_entry' LIMIT 1",
  )
  if (tableExists.length === 0) return []
  const rows = queryAllFinalized<{ problem: string }>(
    sqlite,
    `SELECT 'artifact_space_entry missing or mismatched search identity' AS problem WHERE EXISTS (
       SELECT 1 FROM artifact_space_entry e LEFT JOIN artifact_space_fts f ON f.rowid = e.rowid
       WHERE f.entry_id IS NOT e.id OR f.project_id IS NOT e.project_id LIMIT 1
     )
     UNION ALL
     SELECT 'artifact_space_fts extra search identity' AS problem WHERE EXISTS (
       SELECT 1 FROM artifact_space_fts f LEFT JOIN artifact_space_entry e ON e.rowid = f.rowid
       WHERE e.id IS NULL LIMIT 1
     )
     UNION ALL
     SELECT 'artifact_space_pin orphaned identity' AS problem WHERE EXISTS (
       SELECT 1 FROM artifact_space_pin p LEFT JOIN artifact_space_entry e ON e.id = p.entry_id
       WHERE e.project_id IS NOT p.project_id LIMIT 1
     )`,
  )
  const problems = rows.map(row => row.problem)
  const expectedIDs = collectExpectedArtifactSpaceEntryIDsSqlite(sqlite)
  const actualRows = queryAllFinalized<{ id: string }>(sqlite, "SELECT id FROM artifact_space_entry")
  const actualIDs = new Set(actualRows.map((row) => row.id))
  for (const id of expectedIDs) {
    if (!actualIDs.has(id)) {
      problems.push("artifact_space_entry missing authoritative artifact")
      break
    }
  }
  for (const id of actualIDs) {
    if (!expectedIDs.has(id)) {
      problems.push("artifact_space_entry extra orphaned entry")
      break
    }
  }
  const text = sqlite.query<Record<string, string>, []>(`SELECT e.title, e.subtitle, e.owner_title, e.search_text,
    f.title ft, f.subtitle fs, f.owner_title fo, f.search_text fx FROM artifact_space_fts f
    JOIN artifact_space_entry e ON e.rowid=f.rowid AND e.id=f.entry_id AND e.project_id=f.project_id`)
  try {
    for (const row of text.iterate()) {
      if (memoryIndexTextV1(row.title) !== row.ft || memoryIndexTextV1(row.subtitle ?? "") !== row.fs ||
          memoryIndexTextV1(row.owner_title) !== row.fo || memoryIndexTextV1(row.search_text) !== row.fx) {
        problems.push("artifact_space_fts stale indexed content")
        break
      }
    }
  } finally {
    text.finalize()
  }
  return problems
}

export const DERIVED_INDEX_DEFINITIONS: readonly DerivedIndexDefinition[] = Object.freeze([
  Object.freeze({
    name: "memory_fts",
    definitionVersion: "memory_fts@v4-nfc-nul-safe",
    ddl: MEMORY_FTS_DDL,
    populate: populateMemoryFts,
    inspectConsistency: inspectMemoryFtsConsistency,
  }),
  Object.freeze({
    name: "memory_rollout_fts",
    definitionVersion: "memory_rollout_fts@v2-nfc-nul-safe",
    ddl: MEMORY_ROLLOUT_FTS_DDL,
    populate: populateMemoryRolloutFts,
    inspectConsistency: inspectMemoryRolloutFtsConsistency,
  }),
  Object.freeze({
    name: "conversation_user_fts",
    definitionVersion: "conversation_user_fts@v2-rowid-keyed",
    ddl: CONVERSATION_USER_FTS_DDL,
    triggerDDL: CONVERSATION_DELETE_TRIGGER,
    populate: populateConversationUserFts,
    inspectConsistency: inspectConversationUserFtsConsistency,
  }),
  Object.freeze({
    name: "artifact_space_fts",
    definitionVersion: "artifact_space_fts@v2-task-catalog-snapshots",
    ddl: ARTIFACT_SPACE_FTS_DDL,
    populate: populateArtifactSpaceFtsSqlite,
    inspectConsistency: inspectArtifactSpaceFtsConsistency,
  }),
])

export const DERIVED_INDEX_DDL = DERIVED_INDEX_DEFINITIONS.flatMap((def) =>
  def.triggerDDL ? [def.ddl, def.triggerDDL] : [def.ddl],
).join("\n\n")

// Obtain the exact virtual and shadow definitions from the same SQLite build.
// A name, metadata row, or an arbitrary virtual-table module cannot grant ownership.
const physicalDefinitions = new WeakMap<DerivedIndexDefinition, SchemaObject[]>()

function physicalObjects(def: DerivedIndexDefinition) {
  const cached = physicalDefinitions.get(def)
  if (cached) return cached
  using model = new SQLite(":memory:")
  model.exec(def.ddl)
  const objects = readSchemaObjects(model)
  const owner = objects.find((object) => object.name === def.name)
  if (!owner?.sql || !/^CREATE VIRTUAL TABLE .+ USING fts5\(/i.test(owner.sql))
    throw new Error("Invalid FTS5 registry entry " + def.name)
  physicalDefinitions.set(def, objects)
  return objects
}

export function inspectDerivedOwnership(actual: readonly SchemaObject[], definitions = DERIVED_INDEX_DEFINITIONS) {
  const existing = new Map(actual.map((object) => [object.name.toLowerCase(), object]))
  const missing = new Set<string>()
  const absentTables = new Set<string>()
  const conflicts: string[] = []
  for (const def of definitions) {
    const objects = physicalObjects(def)
    if (objects.every(({ name }) => !existing.has(name))) {
      missing.add(def.name)
      for (const { name } of objects) absentTables.add(name)
      continue
    }
    for (const expected of objects) {
      const found = existing.get(expected.name)
      if (found?.type !== "table" || found.sql !== expected.sql) {
        conflicts.push("Unrecognized FTS5 ownership for " + expected.name)
      }
    }
  }
  return { missing, absentTables, conflicts }
}

function rebuildSingleDerivedIndex(sqlite: SQLite, def: DerivedIndexDefinition, now: number): void {
  sqlite.exec(`DROP TABLE IF EXISTS main.${quoteIdentifier(def.name)}`)
  sqlite.exec(def.ddl)
  def.populate(sqlite)
  const upsert = sqlite.query(
    `INSERT INTO database_derived_index(name, definition_version, rebuilt_at)
     VALUES(?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET
       definition_version = excluded.definition_version,
       rebuilt_at = excluded.rebuilt_at`,
  )
  try {
    upsert.run(def.name, def.definitionVersion, now)
  } finally {
    upsert.finalize()
  }
}

/**
 * Reconcile all registered derived indexes against their recorded versions.
 * The admission and explicit repair callers own an immediate transaction.
 * Skip writes only when both the physical objects and metadata are current.
 */
export function reconcileDerivedIndexesInTransaction(
  sqlite: SQLite,
  options?: {
    definitions?: readonly DerivedIndexDefinition[]
    forceNames?: ReadonlySet<string>
    inspect?: boolean
  },
): { rebuilt: string[] } {
  const definitions = options?.definitions ?? DERIVED_INDEX_DEFINITIONS
  for (const name of options?.forceNames ?? []) {
    if (!definitions.some((definition) => definition.name === name))
      throw new Error(`Unknown derived SQLite index: ${JSON.stringify(name)}`)
  }
  const { missing, conflicts } = inspectDerivedOwnership(readSchemaObjects(sqlite), definitions)
  if (conflicts.length) throw new SchemaMigrationError("SCHEMA_MIGRATION_REQUIRED", conflicts.join(", "))
  const forceNames = options?.forceNames
  const recorded = new Map(
    queryAllFinalized<{ name: string; definition_version: string }>(
      sqlite,
      "SELECT name, definition_version FROM database_derived_index",
    ).map((row) => [row.name, row.definition_version]),
  )
  const now = Date.now()
  const rebuilt: string[] = []
  for (const def of definitions) {
    const force = forceNames !== undefined && (forceNames.size === 0 || forceNames.has(def.name))
    if (!force && !missing.has(def.name) && recorded.get(def.name) === def.definitionVersion &&
        !(options?.inspect && def.inspectConsistency?.(sqlite).length)) continue
    if (def.name === "artifact_space_fts") {
      // Entry deletion triggers require the virtual table even when repair
      // is recovering a physically missing index.
      if (missing.has(def.name)) sqlite.exec(def.ddl)
      backfillArtifactSpaceSqlite(sqlite)
    }
    rebuildSingleDerivedIndex(sqlite, def, now)
    rebuilt.push(def.name)
  }
  return { rebuilt }
}
