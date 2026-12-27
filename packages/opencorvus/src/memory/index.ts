import { isWellFormedUnicode } from "@opencorvus-ai/util/text-decoding"
import { Token } from "@/util/token"
import { sliceUtf16 } from "@/util/utf8"
import { Database, NotFoundError, and, asc, desc, eq, sql } from "@/storage/db"
import { MemoryFileTable, MemoryChunkTable } from "./memory.sql"
import { Identifier } from "@/id/id"
import { Log } from "@/util/log"
import { sanitizeMemoryText } from "./sanitize-text"
import { MemorySearch } from "./search"
import { memoryIndexTextV1, memoryQueryTerms } from "./search-text"
import { isHostOwnedMemoryKind } from "./types"
import type {
  MemoryChunk as MemoryChunkRecord,
  MemoryFile as MemoryFileRecord,
  MemoryKind,
  MemorySearchResult,
  MemorySource,
} from "./types"
import { ProtectedProjectMemoryError } from "./project-memory"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"

export namespace Memory {
  const log = Log.create({ service: "memory" })
  const DEFAULT_IMPORTANCE: Record<Kind, number> = {
    profile: 95,
    lesson: 88,
    fact: 76,
    note: 60,
    episode: 52,
    user_message: 100,
    project_context: 100,
  }
  const DEFAULT_CONFIDENCE: Record<Kind, number> = {
    profile: 92,
    lesson: 85,
    fact: 80,
    note: 72,
    episode: 68,
    user_message: 100,
    project_context: 100,
  }

  export type Kind = MemoryKind
  export type Source = MemorySource
  export type MemoryFile = MemoryFileRecord
  export type MemoryChunk = MemoryChunkRecord
  export type SearchResult = MemorySearchResult

  export const InvalidKeyError = NamedError.create(
    "InvalidMemoryKeyError",
    z.object({ message: z.string(), code: z.literal("invalid_memory_key") }),
  )

  export const InvalidContentError = NamedError.create(
    "InvalidMemoryContentError",
    z.object({ message: z.string(), code: z.literal("invalid_memory_content") }),
  )

  function fromFile(row: typeof MemoryFileTable.$inferSelect): MemoryFile {
    return {
      id: row.id,
      projectId: row.project_id,
      scope: "project",
      title: row.title,
      source: row.source,
      kind: row.kind,
      key: row.key ?? undefined,
      importance: MemorySearch.clampScore(row.importance, DEFAULT_IMPORTANCE[row.kind]),
      confidence: MemorySearch.clampScore(row.confidence, DEFAULT_CONFIDENCE[row.kind]),
      timeCreated: row.time_created,
      timeUpdated: row.time_updated,
    }
  }


  function splitChunks(markdown: string, maxTokens = 400) {
    if (!markdown.trim()) {
      throw new InvalidContentError({
        message: "Memory content must contain non-whitespace text",
        code: "invalid_memory_content",
      })
    }
    const rawSections = markdown.split(/(?=^## )/m).filter((part) => part.length > 0)
    const chunks: string[] = []
    if (rawSections.length > 1 && !rawSections[0]!.trim()) {
      rawSections.splice(0, 2, rawSections[0]! + rawSections[1]!)
    }
    for (const section of rawSections) {
      // Keep every separator on its preceding paragraph, including trailing blank lines.
      let current = ""
      for (const piece of section.split(/(?<=\n\r?\n)(?!\r?\n)/)) {
        if (current.trim() && Token.estimate(current + piece) > maxTokens) {
          chunks.push(current)
          current = ""
        }
        current += piece
      }
      if (current) chunks.push(current)
    }
    return chunks.length > 0 ? chunks : [markdown]
  }

  // Within one file the project usually matches. Prefer the narrower file index.
  function chunksInFile(fileId: string, projectId: string) {
    return and(eq(MemoryChunkTable.file_id, fileId), sql`likely(${eq(MemoryChunkTable.project_id, projectId)})`)
  }

  function ftsInsert(db: Database.TxOrDb, chunkId: string, projectId: string, content: string, title: string) {
    db.run(
      sql`INSERT INTO memory_fts (content, chunk_id, project_id, title) VALUES (${memoryIndexTextV1(content)}, ${chunkId}, ${projectId}, ${memoryIndexTextV1(title)})`,
    )
  }

  function deleteFileChunks(db: Database.TxOrDb, fileId: string, projectId: string) {
    const removed = db.delete(MemoryChunkTable)
      .where(chunksInFile(fileId, projectId))
      .returning({ id: MemoryChunkTable.id })
      .all()
    if (!removed.length) return
    // Both identities are unindexed in the full-text table. Scan it once per file.
    try {
      db.run(sql`DELETE FROM memory_fts WHERE project_id = ${projectId}
        AND chunk_id IN (SELECT value FROM json_each(${JSON.stringify(removed.map(row => row.id))}))`)
    } catch (err) {
      throw new Error(
        `FTS delete by file failed for ${fileId} in project ${projectId}: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      )
    }
  }

  export const MAX_KEY_CODE_UNITS = 120

  function assertWellFormedText(value: string, field: "title" | "content" | "key") {
    if (isWellFormedUnicode(value)) return
    if (field === "key") {
      throw new InvalidKeyError({
        message: "Memory key must be well-formed Unicode",
        code: "invalid_memory_key",
      })
    }
    throw new InvalidContentError({
      message: `Memory ${field} must be well-formed Unicode`,
      code: "invalid_memory_content",
    })
  }

  function normalizeKeyWithMeta(raw: string): { key: string; clipped: boolean } {
    assertWellFormedText(raw, "key")
    const normalized = raw
      .trim()
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^\p{L}\p{N}+#.@/:$&*~=-]+/gu, "-")
      .replace(/-{2,}/g, "-")
      .replace(/^-/, "")
    const full = normalized.replace(/[-.]+$/, "").toLowerCase()
    // Clipping can expose a trailing separator/period and compatibility letters can expand to capitals.
    const key = sliceUtf16(normalized, 0, MAX_KEY_CODE_UNITS).replace(/[-.]+$/, "").toLowerCase()
    if (!key || !/[\p{L}\p{N}]/u.test(key)) {
      throw new InvalidKeyError({
        message: "Memory key must contain at least one Unicode letter or number",
        code: "invalid_memory_key",
      })
    }
    return { key, clipped: full.length > MAX_KEY_CODE_UNITS && key !== full }
  }

  function normalizeKey(raw: string) {
    return normalizeKeyWithMeta(raw).key
  }

  function compactText(raw: string, max = 240) {
    const text = raw
      .replace(/^\s*[-*]\s+/, "")
      .replace(/^\s*\d+\.\s+/, "")
      .replace(/\s+/g, " ")
      .trim()
    if (text.length <= max) return text
    return sliceUtf16(text, 0, max - 1).trimEnd() + "…"
  }

  function summarizeLine(raw: string, max = 84) {
    const text = compactText(raw, max)
    return text.replace(/[.:;,\s]+$/g, "")
  }

  type AtomicKind = "profile" | "lesson" | "fact"

  function buildAtomicTitle(kind: AtomicKind, raw: string) {
    const prefix = kind === "lesson" ? "Lesson" : kind === "profile" ? "Profile" : "Fact"
    return `${prefix}: ${summarizeLine(raw, 72)}`
  }

  function buildAtomicContent(input: { kind: AtomicKind; text: string; episodeTitle: string; section: string }) {
    return [
      input.kind === "lesson" ? "## Lesson" : input.kind === "profile" ? "## Profile" : "## Fact",
      input.text,
      "",
      `Source episode: ${input.episodeTitle}`,
      `Section: ${input.section}`,
    ].join("\n")
  }

  function queryVariants(raw: string) {
    const base = compactText(raw, 400)
    const tokens = [...new Set(memoryQueryTerms(base).map((item) => item.toLowerCase()))].filter(
      (item) => item.length > 2,
    )
    const variants = [base]
    if (tokens.length > 3) variants.push(tokens.slice(0, 4).join(" "))
    if (tokens.length > 1) variants.push(tokens.slice(0, 2).join(" "))
    if (tokens.length > 4) variants.push(tokens.slice(0, 6).join(" "))
    return [...new Set(variants.filter(Boolean))]
  }

  function parseSections(markdown: string) {
    const lines = markdown.split(/\r?\n/)
    const sections: Array<{ title: string; body: string }> = []
    let title = "Overview"
    let body: string[] = []
    const push = () => {
      const text = body.join("\n").trim()
      if (text) sections.push({ title, body: text })
      body = []
    }
    for (const line of lines) {
      const match = line.match(/^##+\s+(.*)$/)
      if (match) {
        push()
        title = match[1].trim()
        continue
      }
      body.push(line)
    }
    push()
    return sections
  }

  function atomicConfidence(kind: AtomicKind) {
    if (kind === "profile") return 92
    if (kind === "lesson") return 86
    return 80
  }

  function shouldKeepAtomic(_section: string, raw: string) {
    const text = compactText(raw)
    if (text.length < 24) return false
    if (text.length > 260) return false
    return true
  }

  function deriveAtomicMemories(input: { title: string; content: string }) {
    const seen = new Set<string>()
    const sections = parseSections(input.content)
    const kind: AtomicKind = "fact"
    const importance = 80
    const items: Array<{
      title: string
      content: string
      kind: AtomicKind
      key: string
      importance: number
      confidence: number
    }> = []

    for (const section of sections) {
      const entries = section.body
        .split(/\n+/)
        .map((line) => compactText(line))
        .filter(Boolean)
      for (const entry of entries) {
        if (!shouldKeepAtomic(section.title, entry)) continue
        const key = normalizeKey(`${kind}-${entry}`)
        if (seen.has(key)) continue
        seen.add(key)
        items.push({
          title: buildAtomicTitle(kind, entry),
          content: buildAtomicContent({
            kind,
            text: entry,
            episodeTitle: input.title,
            section: section.title,
          }),
          kind,
          key,
          importance,
          confidence: atomicConfidence(kind),
        })
      }
    }

    return items.slice(0, 8)
  }

  type FileInput = {
    title: string
    source: Source
    projectId: string
    kind?: Kind
    key?: string
    importance?: number
    confidence?: number
  }

  function fileMetadata(input: FileInput) {
    const kind = input.kind ?? "note"
    if (isHostOwnedMemoryKind(kind)) throw new Error(`${kind} memory is host-owned`)
    assertWellFormedText(input.title, "title")
    const sanitizedTitle = sanitizeMemoryText(input.title)
    if (!sanitizedTitle.trim()) {
      throw new InvalidContentError({
        message: "Memory title must contain non-whitespace text",
        code: "invalid_memory_content",
      })
    }
    const keyInfo = input.key === undefined ? undefined : normalizeKeyWithMeta(input.key)
    return {
      metadata: {
        title: sanitizedTitle,
        source: input.source,
        kind,
        key: keyInfo?.key ?? null,
        importance: MemorySearch.clampScore(input.importance, DEFAULT_IMPORTANCE[kind]),
        confidence: MemorySearch.clampScore(input.confidence, DEFAULT_CONFIDENCE[kind]),
      },
      keyClipped: keyInfo?.clipped ?? false,
    }
  }

  function insertFile(db: Database.TxOrDb, projectId: string, metadata: ReturnType<typeof fileMetadata>["metadata"]) {
    const id = Identifier.ascending("memory")
    const row = db.insert(MemoryFileTable).values({ id, project_id: projectId, ...metadata }).returning().get()
    log.info("created memory file", { id, titleLength: row.title.length, source: row.source, kind: row.kind, keyLength: row.key?.length })
    return row
  }

  export function createFile(input: FileInput) {
    const { metadata } = fileMetadata(input)
    return Database.use(db => fromFile(insertFile(db, input.projectId, metadata)))
  }

  function replaceChunks(
    db: Database.TxOrDb,
    file: Pick<MemoryFile, "id" | "projectId" | "title" | "timeUpdated">,
    texts: string[],
  ): MemoryChunk[] {
    const { id: fileId, projectId, timeUpdated: now } = file
    deleteFileChunks(db, fileId, projectId)
    const chunks = texts.map(content => {
      const id = Identifier.ascending("memchunk")
      const tokenCount = Token.estimate(content)
      db.insert(MemoryChunkTable).values({
        id, file_id: fileId, project_id: projectId, content, token_count: tokenCount,
        time_created: now, time_updated: now,
      }).run()
      ftsInsert(db, id, projectId, content, file.title)
      return { id, fileId, projectId, content, tokenCount, timeCreated: now, timeUpdated: now }
    })
    log.info("wrote memory chunks", { fileId, count: chunks.length })
    return chunks
  }

  export function writeChunks(fileId: string, projectId: string, markdown: string) {
    assertWellFormedText(markdown, "content")
    const texts = splitChunks(sanitizeMemoryText(markdown))
    return Database.immediateTransaction((db) => {
      const target = and(eq(MemoryFileTable.id, fileId), eq(MemoryFileTable.project_id, projectId))
      const file = db.select({ kind: MemoryFileTable.kind, title: MemoryFileTable.title })
        .from(MemoryFileTable).where(target).get()
      if (!file) {
        throw new NotFoundError({ message: `Memory file ${fileId} not found for project ${projectId}` })
      }
      if (isHostOwnedMemoryKind(file.kind)) {
        throw new ProtectedProjectMemoryError({
          message: `Project memory ledger file ${fileId} is read-only`,
          code: "protected_project_memory",
          fileID: fileId,
        })
      }
      const timeUpdated = Date.now()
      db.update(MemoryFileTable).set({ time_updated: timeUpdated }).where(target).run()
      return replaceChunks(db, { id: fileId, projectId, title: file.title, timeUpdated }, texts)
    })
  }

  export function writeFile(input: FileInput & { content: string; rejectClippedOverwrite?: boolean }) {
    const { metadata, keyClipped } = fileMetadata(input)
    const { projectId } = input
    assertWellFormedText(input.content, "content")
    const texts = splitChunks(sanitizeMemoryText(input.content))
    return Database.immediateTransaction((db) => {
      const existing = metadata.key === null ? undefined : db.select({ id: MemoryFileTable.id })
        .from(MemoryFileTable)
        .where(and(
          eq(MemoryFileTable.project_id, projectId),
          eq(MemoryFileTable.kind, metadata.kind),
          eq(MemoryFileTable.key, metadata.key),
        ))
        .get()
      if (existing && keyClipped && input.rejectClippedOverwrite) {
        throw new InvalidKeyError({
          message:
            `Memory key exceeds ${MAX_KEY_CODE_UNITS} UTF-16 code units and clips onto existing canonical key "${metadata.key}". ` +
            `Pass the exact canonical key "${metadata.key}" to replace it, or choose a distinct key of at most ${MAX_KEY_CODE_UNITS} code units.`,
          code: "invalid_memory_key",
        })
      }
      const row = existing
        ? db.update(MemoryFileTable).set(metadata)
          .where(and(eq(MemoryFileTable.id, existing.id), eq(MemoryFileTable.project_id, projectId)))
          .returning().get()
        : insertFile(db, projectId, metadata)
      const file = fromFile(row)
      replaceChunks(db, file, texts)
      return file
    })
  }

  export function captureEpisode(input: {
    title: string
    content: string
    source: Source
    projectId: string
    importance?: number
    confidence?: number
    atomics?: Array<{
      kind: "profile" | "lesson" | "fact"
      text: string
      section: string
      importance?: number
    }>
  }) {
    const episode = writeFile({
      title: input.title,
      content: input.content,
      source: input.source,
      projectId: input.projectId,
      kind: "episode",
      importance: input.importance ?? DEFAULT_IMPORTANCE.episode,
      confidence: input.confidence ?? DEFAULT_CONFIDENCE.episode,
    })

    let derived: MemoryFile[]
    if (input.atomics && input.atomics.length > 0) {
      // Structured path: caller already knows the kind/importance of each atomic
      const seen = new Set<string>()
      derived = input.atomics.slice(0, 8).flatMap((atom) => {
        const text = compactText(atom.text)
        if (text.length < 24 || text.length > 260) return []
        const key = normalizeKey(`${atom.kind}-${text}`)
        if (seen.has(key)) return []
        seen.add(key)
        return [
          writeFile({
            title: buildAtomicTitle(atom.kind, text),
            content: buildAtomicContent({
              kind: atom.kind,
              text,
              episodeTitle: input.title,
              section: atom.section,
            }),
            source: "reflection",
            projectId: input.projectId,
            kind: atom.kind,
            key,
            importance: atom.importance ?? DEFAULT_IMPORTANCE[atom.kind],
            confidence: DEFAULT_CONFIDENCE[atom.kind],
          }),
        ]
      })
      log.info("captured episode memory (structured atomics)", {
        fileId: episode.id,
        derived: derived.length,
        source: input.source,
      })
    } else {
      // Heuristic path: caller didn't supply structured atomics, derive from text as facts with flat importance
      derived = deriveAtomicMemories({
        title: input.title,
        content: input.content,
      }).map((item) =>
        writeFile({
          title: item.title,
          content: item.content,
          source: "reflection",
          projectId: input.projectId,
          kind: item.kind,
          key: item.key,
          importance: item.importance,
          confidence: item.confidence,
        }),
      )
      log.info("captured episode memory", {
        fileId: episode.id,
        derived: derived.length,
        source: input.source,
      })
    }
    return { episode, derived }
  }

  export function search(input: Parameters<typeof MemorySearch.search>[0]) {
    return MemorySearch.search(input)
  }

  export function passagePreview(result: SearchResult, limit: number): string {
    if (result.content.length <= limit) return result.content
    // A title-only hit still needs a sample of the body.
    const text = result.excerpt === undefined ? result.content : result.excerpt
    return text.length <= limit ? text : sliceUtf16(text, 0, limit - 1) + "…"
  }

  export function searchPreview(result: SearchResult, limit: number) {
    const snippet = passagePreview(result, limit)
    const textCoverage = result.onlyChunk && snippet === result.content ? "full_file" : "excerpt"
    return { snippet, textCoverage }
  }

  export function recall(input: {
    query: string
    projectId: string
    limit?: number
    minScore?: number
    includeEpisodes?: boolean
  }) {
    const limit = input.limit ?? 4
    const files = new Map<string, SearchResult>()
    function collect(results: SearchResult[]) {
      for (const item of results) {
        if (!files.has(item.fileId)) files.set(item.fileId, item)
        if (files.size >= limit) break
      }
    }
    for (const [idx, query] of queryVariants(input.query).entries()) {
      if (files.size >= limit) break
      // Reserve the candidate window per file. Different queries may still find the same file.
      const scope = { query, projectId: input.projectId, resultUnit: "file", passageExcerpts: true, limit } as const
      const minScore = Math.max(0.08, (input.minScore ?? 0.15) - idx * 0.03)
      collect(search({ ...scope, minScore, kinds: ["profile", "lesson", "fact", "note"] }))
      if (files.size < limit && input.includeEpisodes !== false) {
        collect(search({ ...scope, minScore: Math.max(0.06, minScore - 0.04), kinds: ["episode"], temporalDecay: true }))
      }
    }
    return [...files.values()]
  }

  export function listFiles(input: { projectId: string; kinds?: Kind[] }) {
    const rows = Database.use((db) =>
      db
        .select()
        .from(MemoryFileTable)
        .where(eq(MemoryFileTable.project_id, input.projectId))
        .orderBy(desc(MemoryFileTable.time_updated), desc(MemoryFileTable.time_created))
        .all(),
    )
    const files = rows.map(fromFile)
    const kinds = input.kinds
    if (!kinds || kinds.length === 0) return files.filter((row) => !isHostOwnedMemoryKind(row.kind))
    return files.filter((row) => kinds.includes(row.kind) && !isHostOwnedMemoryKind(row.kind))
  }

  export function getFileInProject(input: { fileId: string; projectId: string }) {
    const row = Database.use((db) =>
      db
        .select()
        .from(MemoryFileTable)
        .where(and(eq(MemoryFileTable.id, input.fileId), eq(MemoryFileTable.project_id, input.projectId)))
        .get(),
    )
    if (!row || isHostOwnedMemoryKind(row.kind)) return null
    return fromFile(row)
  }

  export function readFileInProject(input: { fileId: string; projectId: string }) {
    return Database.transaction((db) => {
      const file = getFileInProject(input)
      if (!file) return null
      // writeChunks replaces the whole file with ascending IDs in source order.
      const chunks = db
        .select()
        .from(MemoryChunkTable)
        .where(chunksInFile(input.fileId, input.projectId))
        .orderBy(asc(MemoryChunkTable.id))
        .all()
        .map((row) => ({
          id: row.id,
          fileId: row.file_id,
          projectId: row.project_id,
          content: row.content,
          tokenCount: row.token_count,
          timeCreated: row.time_created,
          timeUpdated: row.time_updated,
        }))
      let content = ""
      for (const chunk of chunks) {
        if (!content) content = chunk.content
        else if (/[\r\n\u2028\u2029]$/.test(content) || /^[\r\n\u2028\u2029]/.test(chunk.content)) content += chunk.content
        else content += "\n\n" + chunk.content
      }
      return { file, chunks, content }
    })
  }

  export function deleteFileInProject(input: { fileId: string; projectId: string }) {
    const deletedFile = Database.immediateTransaction((db) => {
      const file = db
        .select()
        .from(MemoryFileTable)
        .where(and(eq(MemoryFileTable.id, input.fileId), eq(MemoryFileTable.project_id, input.projectId)))
        .get()
      if (!file) return null
      if (isHostOwnedMemoryKind(file.kind)) {
        throw new ProtectedProjectMemoryError({
          message: `Project memory ledger file ${input.fileId} is read-only`,
          code: "protected_project_memory",
          fileID: input.fileId,
        })
      }
      deleteFileChunks(db, input.fileId, input.projectId)
      db.delete(MemoryFileTable)
        .where(and(eq(MemoryFileTable.id, input.fileId), eq(MemoryFileTable.project_id, input.projectId)))
        .run()
      return fromFile(file)
    })
    if (deletedFile) log.info("deleted memory file", { fileId: input.fileId, projectId: input.projectId })
    return deletedFile
  }
}

