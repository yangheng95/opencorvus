import { GlobalMemoryTokenLimit } from "@/config/schema"
import z from "zod"
import { GLOBAL_USER_MEMORY_NOTE_MAX_LENGTH } from "@opencorvus-ai/transport-protocol"
import { Identifier } from "@/id/id"
import { memorySession } from "./global-source"
import { ProjectTable, registeredProject, belongsToRegisteredProject } from "@/project/project.sql"
import { isAnonymousDirectory } from "@/project/promotion-contracts"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { SessionTable } from "@/session/session.sql"
import { Database, and, asc, desc, eq, inArray, sql } from "@/storage/db"
import { canonicalDigestSource } from "@/util/canonical-digest"
import { Token } from "@/util/token"
import {
  GlobalUserMemoryNoteTable,
  GlobalUserMemoryTable,
  MemoryRolloutSummaryTable,
} from "./memory.sql"
import { sanitizeMemoryText } from "./sanitize-text"

export const GLOBAL_ROW_ID = "global" as const

const DEFAULT_GLOBAL_TOKEN_LIMIT = GlobalMemoryTokenLimit.parse(undefined)

const ConsolidatedSourceSchema = z.object({
  sourceKey: z.string().min(1),
  label: z.string().min(1),
  digest: z.string().min(1),
  signals: z.array(z.string()).default([]),
})

export const GlobalUserMemoryStatusSchema = z.enum([
  "idle",
  "organizing",
  "capacity_reached",
  "unavailable",
  "retry_wait",
])

const GlobalEnvelopeSchema = z.object({
  version: z.literal(1),
  revision: z.number().int().nonnegative(),
  markdown: z.string(),
  tokenCount: z.number().int().nonnegative(),
  status: GlobalUserMemoryStatusSchema,
  consolidatedSources: z.array(ConsolidatedSourceSchema).default([]),
  manualBaselineSources: z.array(ConsolidatedSourceSchema).default([]),
  manualBaseline: z.boolean().default(false),
  organizerLease: z
    .object({
      id: z.string().min(1),
      revision: z.number().int().nonnegative(),
      expiresAt: z.number().int().nonnegative(),
    })
    .optional(),
  timeCreated: z.number().int().nonnegative(),
  timeUpdated: z.number().int().nonnegative(),
})

export type GlobalEnvelope = z.infer<typeof GlobalEnvelopeSchema>

export function initialGlobalEnvelope(now = Date.now()): GlobalEnvelope {
  return GlobalEnvelopeSchema.parse({
    version: 1,
    revision: 0,
    markdown: "",
    tokenCount: 0,
    status: "idle",
    consolidatedSources: [],
    manualBaseline: false,
    timeCreated: now,
    timeUpdated: now,
  })
}

export function readStoredEnvelope(db: Database.TxOrDb): GlobalEnvelope | undefined {
  const row = db.select().from(GlobalUserMemoryTable).where(eq(GlobalUserMemoryTable.id, GLOBAL_ROW_ID)).get()
  if (!row) return undefined
  return GlobalEnvelopeSchema.parse(JSON.parse(row.content))
}

export function ensureEnvelopeInTransaction(db: Database.TxOrDb): GlobalEnvelope {
  const existing = readStoredEnvelope(db)
  if (existing) return existing
  const envelope = initialGlobalEnvelope()
  db.insert(GlobalUserMemoryTable)
    .values({
      id: GLOBAL_ROW_ID,
      content: JSON.stringify(envelope),
      token_count: 0,
      time_created: envelope.timeCreated,
      time_updated: envelope.timeUpdated,
    })
    .onConflictDoNothing()
    .run()
  return readStoredEnvelope(db) ?? envelope
}

export function writeGlobalEnvelope(db: Database.TxOrDb, envelope: GlobalEnvelope): void {
  const parsed = GlobalEnvelopeSchema.parse(envelope)
  db.update(GlobalUserMemoryTable)
    .set({
      content: JSON.stringify(parsed),
      token_count: parsed.tokenCount,
      time_updated: parsed.timeUpdated,
    })
    .where(eq(GlobalUserMemoryTable.id, GLOBAL_ROW_ID))
    .run()
}

interface ActiveGlobalSource {
  sourceKey: string
  label: string
  signals: string[]
  digest: string
  sessionID?: string
}

function sessionDisablesGlobalMemory(metadata: Record<string, unknown> | null | undefined): boolean {
  if (!metadata || typeof metadata !== "object") return false
  const overlay = (metadata as { configOverlay?: unknown }).configOverlay
  if (!overlay || typeof overlay !== "object" || Array.isArray(overlay)) return false
  const experimental = (overlay as { experimental?: unknown }).experimental
  if (!experimental || typeof experimental !== "object" || Array.isArray(experimental)) return false
  const memory = (experimental as { memory?: unknown }).memory
  if (!memory || typeof memory !== "object" || Array.isArray(memory)) return false
  const record = memory as { enabled?: unknown; global_enabled?: unknown }
  return record.enabled === false || record.global_enabled === false
}

export function collectActiveGlobalSources(db: Database.TxOrDb) {
  const allSources: ActiveGlobalSource[] = []

  const notes = db
    .select()
    .from(GlobalUserMemoryNoteTable)
    .where(sql`${GlobalUserMemoryNoteTable.source_project_id} IS NULL OR ${belongsToRegisteredProject(GlobalUserMemoryNoteTable.source_project_id)}`)
    .orderBy(asc(GlobalUserMemoryNoteTable.time_created), asc(GlobalUserMemoryNoteTable.id))
    .all()
  for (const note of notes) {
    const cleaned = sanitizeMemoryText(note.content).trim()
    if (!cleaned) continue
    const sourceKey = `note:${note.id}`
    const signals = [cleaned]
    allSources.push({
      sourceKey,
      label: `Explicit user global note (${note.id})`,
      signals,
      digest: canonicalDigestSource("global-user-memory-source", { sourceKey, signals }).sha256,
      sessionID: note.source_session_id ?? undefined,
    })
  }

  // Rank only live preference sources. A deletion receipt precedes physical
  // cleanup, and project-only handoffs do not consume the global source limit.
  const evidenceLimit = allSources.length + 96
  const summary = MemoryRolloutSummaryTable
  const rollouts = db
    .select({
      session_id: summary.session_id,
      slug: summary.slug,
      global_preference_signals: summary.global_preference_signals,
      session_metadata: SessionTable.metadata,
      project_worktree: ProjectTable.worktree,
    })
    .from(summary)
    .innerJoin(SessionTable, and(eq(SessionTable.id, summary.session_id), eq(SessionTable.project_id, summary.project_id)))
    .innerJoin(ProjectTable, eq(ProjectTable.id, summary.project_id))
    .where(and(
      registeredProject,
      inArray(summary.extraction_status, ["ready", "noop"]),
      sql`json_array_length(${summary.global_preference_signals}) > 0`,
      sessionNotDeletedSql(summary.session_id),
    ))
    .orderBy(desc(summary.usage_count), desc(summary.time_updated), asc(summary.session_id))
    .all()

  for (const row of rollouts) {
    if (isAnonymousDirectory(row.project_worktree)) continue
    if (sessionDisablesGlobalMemory(row.session_metadata)) continue
    const rawSignals = Array.isArray(row.global_preference_signals) ? row.global_preference_signals : []
    const signals = rawSignals.map((item) => sanitizeMemoryText(item).trim()).filter(Boolean)
    if (signals.length === 0) continue
    const sourceKey = `rollout:${row.session_id}`
    allSources.push({
      sourceKey,
      label: `Session rollout (${row.slug || row.session_id})`,
      signals,
      digest: canonicalDigestSource("global-user-memory-source", { sourceKey, signals }).sha256,
      sessionID: row.session_id,
    })
  }

  // Ranking controls the evidence budget only. Manual edits absorb every live
  // source, including those outside the current rollout window.
  return {
    notes,
    sources: allSources.slice(0, evidenceLimit),
    allSources,
    live: new Map(allSources.map(({ sourceKey, label, digest, signals }) => [sourceKey, { sourceKey, label, digest, signals }])),
  }
}

export function diffGlobalSources(
  previous: readonly z.infer<typeof ConsolidatedSourceSchema>[],
  { sources: current, live, allSources }: ReturnType<typeof collectActiveGlobalSources>,
) {
  const prevMap = new Map(previous.map((item) => [item.sourceKey, item]))
  const added: ActiveGlobalSource[] = []
  const updated: ActiveGlobalSource[] = []
  const removed: z.infer<typeof ConsolidatedSourceSchema>[] = []

  const ranked = new Set(current.map(item => item.sourceKey))
  const changed = allSources.filter(item => {
    const old = prevMap.get(item.sourceKey)
    return old ? old.digest !== item.digest : ranked.has(item.sourceKey)
  })
  // Admit previously consolidated updates even below the ranked window.
  // Only identities actually sent to the organizer can advance on commit.
  const evidence = [...new Set([...changed, ...current])].slice(0, current.length)
  for (const item of changed) {
    const old = prevMap.get(item.sourceKey)
    if (!old) added.push(item)
    else if (old.digest !== item.digest) updated.push(item)
  }
  for (const old of previous) {
    if (!live.has(old.sourceKey)) removed.push(old)
  }

  return {
    evidence,
    added,
    updated,
    removed,
    hasChanges: added.length > 0 || updated.length > 0 || removed.length > 0,
  }
}

export const filename = "USER_MEMORY.MD" as const

export const scope = "global" as const

export const defaultTokenLimit = DEFAULT_GLOBAL_TOKEN_LIMIT

export class UpdateConflictError extends Error {
  override readonly name = "GlobalUserMemoryUpdateConflictError"
  constructor(
    public readonly expectedRevision: number,
    public readonly actualRevision: number,
  ) {
    super(`Personal preferences were updated concurrently (expected revision ${expectedRevision}, actual ${actualRevision})`)
  }
}

export class CapacityExceededError extends Error {
  override readonly name = "GlobalUserMemoryCapacityExceededError"
  constructor(
    public readonly tokenCount: number,
    public readonly tokenLimit: number,
  ) {
    super(`Personal preferences exceed token budget (${tokenCount} > ${tokenLimit} estimated tokens)`)
  }
}

export interface GlobalNoteRecord {
  id: string
  content: string
  sourceProjectID: string | null
  sourceSessionID: string | null
  timeCreated: number
  timeUpdated: number
}

function noteRecord(row: typeof GlobalUserMemoryNoteTable.$inferSelect): GlobalNoteRecord {
  return {
    id: row.id,
    content: row.content,
    sourceProjectID: row.source_project_id,
    sourceSessionID: row.source_session_id,
    timeCreated: row.time_created,
    timeUpdated: row.time_updated,
  }
}

export function readForPrompt(): { content: string; revision: number; tokenCount: number } {
  return Database.use((db) => {
    const envelope = readStoredEnvelope(db)
    if (!envelope) return { content: "", revision: 0, tokenCount: 0 }
    return {
      content: envelope.markdown,
      revision: envelope.revision,
      tokenCount: envelope.tokenCount,
    }
  })
}

export interface GlobalUserMemoryNotesPageOptions {
  limit?: number
  cursorTimeCreated?: number
  cursorNoteID?: string
  search?: string
}

export interface GlobalUserMemoryNotesCursor {
  timeCreated: number
  noteID: string
}

export function projectGlobalNotesPage(
  activeNotes: readonly ReturnType<typeof collectActiveGlobalSources>["notes"][number][],
  options?: GlobalUserMemoryNotesPageOptions,
): {
  notes: GlobalNoteRecord[]
  notesTotal: number
  notesNextCursor: GlobalUserMemoryNotesCursor | null
} {
  const limit = Math.max(1, Math.min(200, Math.trunc(options?.limit ?? 100)))
  const search = options?.search?.trim().toLowerCase()
  const ordered = activeNotes
    .map(noteRecord)
    .sort((a, b) => b.timeCreated - a.timeCreated || (b.id < a.id ? -1 : b.id > a.id ? 1 : 0))
  const filtered = search
    ? ordered.filter((item) => item.content.toLowerCase().includes(search))
    : ordered
  const notesTotal = filtered.length
  const cursorTime = options?.cursorTimeCreated
  const cursorID = options?.cursorNoteID
  const afterCursor =
    cursorTime !== undefined && cursorID !== undefined
      ? filtered.filter(
          (item) => item.timeCreated < cursorTime || (item.timeCreated === cursorTime && item.id < cursorID),
        )
      : filtered
  const slice = afterCursor.slice(0, limit)
  const hasMore = afterCursor.length > slice.length
  const last = slice.at(-1)
  return {
    notes: slice,
    notesTotal,
    notesNextCursor: hasMore && last ? { timeCreated: last.timeCreated, noteID: last.id } : null,
  }
}

export function read(options?: { tokenLimit?: number } & GlobalUserMemoryNotesPageOptions) {
  const limit = GlobalMemoryTokenLimit.parse(options?.tokenLimit)
  return Database.transaction((db) => {
    const envelope = readStoredEnvelope(db) ?? initialGlobalEnvelope(0)
    const active = collectActiveGlobalSources(db)
    const diff = diffGlobalSources(envelope.consolidatedSources, active)
    const page = projectGlobalNotesPage(active.notes, options)
    return {
      filename,
      scope,
      content: envelope.markdown,
      revision: envelope.revision,
      tokenCount: envelope.tokenCount,
      tokenLimit: limit,
      status: envelope.status,
      pendingChanges: diff.added.length + diff.updated.length + diff.removed.length,
      notes: page.notes,
      notesTotal: page.notesTotal,
      notesNextCursor: page.notesNextCursor,
      timeCreated: envelope.timeCreated,
      timeUpdated: envelope.timeUpdated,
    }
  })
}

const FORBIDDEN_MEMORY_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/
const REDACTED_ONLY_MEMORY_RE = /^(?:<redacted>[\s.,;:!?-]*)+$/i

function hasSemanticMemoryContentAfterRedaction(value: string): boolean {
  const cleaned = sanitizeMemoryText(value).trim()
  return cleaned.length > 0 && !REDACTED_ONLY_MEMORY_RE.test(cleaned)
}

export const globalDocumentContent = z
  .string()
  .max(32_000)
  .refine((value) => value.isWellFormed(), "Content must be well-formed Unicode without unpaired surrogates")
  .refine(
    (value) => !FORBIDDEN_MEMORY_CONTROL_RE.test(value),
    "Content must not contain NUL or non-whitespace control characters",
  )

export function updateContent(input: {
  content: string
  expectedRevision: number
  tokenLimit?: number
}) {
  const limit = GlobalMemoryTokenLimit.parse(input.tokenLimit)
  const validated = globalDocumentContent.parse(input.content)
  const cleaned = sanitizeMemoryText(validated).replace(/\r\n/g, "\n").trim()
  const nextMarkdown = cleaned ? `${cleaned}\n` : ""
  const nextTokens = nextMarkdown ? Token.estimate(nextMarkdown) : 0
  if (nextTokens > limit) {
    throw new CapacityExceededError(nextTokens, limit)
  }

  return Database.immediateTransaction((db) => {
    const current = ensureEnvelopeInTransaction(db)
    if (current.revision !== input.expectedRevision) {
      throw new UpdateConflictError(input.expectedRevision, current.revision)
    }
    const now = Date.now()
    const { live, notes: entries } = collectActiveGlobalSources(db)
    const baseline = [...live.values()]
    const nextRevision = current.revision + 1
    writeGlobalEnvelope(db, {
      ...current,
      revision: nextRevision,
      markdown: nextMarkdown,
      tokenCount: nextTokens,
      status: "idle",
      organizerLease: undefined,
      consolidatedSources: baseline,
      manualBaselineSources: baseline,
      manualBaseline: nextMarkdown.length > 0,
      timeUpdated: now,
    })
    const page = projectGlobalNotesPage(entries)
    return {
      filename,
      scope,
      content: nextMarkdown,
      revision: nextRevision,
      tokenCount: nextTokens,
      tokenLimit: limit,
      status: "idle" as const,
      pendingChanges: 0,
      notes: page.notes,
      notesTotal: page.notesTotal,
      notesNextCursor: page.notesNextCursor,
      timeCreated: current.timeCreated,
      timeUpdated: now,
    }
  })
}

export const globalNoteContent = z
  .string()
  .min(1)
  .max(GLOBAL_USER_MEMORY_NOTE_MAX_LENGTH)
  .regex(/\S/, "Note must contain non-whitespace text")
  .refine((value) => value.isWellFormed(), "Content must be well-formed Unicode without unpaired surrogates")
  .refine(
    (value) => !FORBIDDEN_MEMORY_CONTROL_RE.test(value),
    "Content must not contain NUL or non-whitespace control characters",
  )
  .refine(
    hasSemanticMemoryContentAfterRedaction,
    "Note must contain non-secret preference text beyond redacted credentials",
  )
  .transform((value) => value.trim())

export function addNote(input: {
  content: string
  sourceProjectID?: string
  sourceSessionID?: string
}): GlobalNoteRecord {
  const cleaned = sanitizeMemoryText(globalNoteContent.parse(input.content)).trim()
  if (!cleaned || REDACTED_ONLY_MEMORY_RE.test(cleaned)) {
    throw new Error("Global user memory note content must contain non-secret preference text")
  }
  const id = Identifier.ascending("memory")
  const now = Date.now()
  return Database.immediateTransaction((db) => {
    const owner = input.sourceSessionID ? memorySession(db, input.sourceSessionID) : undefined
    if (input.sourceSessionID && (!owner || (input.sourceProjectID && owner.projectID !== input.sourceProjectID)))
      throw new Error("Global memory requires a live session in its registered project")
    if (input.sourceProjectID && !owner && !db.select({ id: ProjectTable.id }).from(ProjectTable)
      .where(and(eq(ProjectTable.id, input.sourceProjectID), registeredProject)).get())
      throw new Error("Global memory requires a registered project")
    ensureEnvelopeInTransaction(db)
    const row = db.insert(GlobalUserMemoryNoteTable)
      .values({
        id,
        content: cleaned,
        source_project_id: input.sourceProjectID ?? null,
        source_session_id: input.sourceSessionID ?? null,
        time_created: now,
        time_updated: now,
      })
      .returning()
      .get()
    return noteRecord(row)
  })
}

export function removeNote(noteID: string): boolean {
  return Database.immediateTransaction((db) => {
    const existing = db
      .select({ id: GlobalUserMemoryNoteTable.id })
      .from(GlobalUserMemoryNoteTable)
      .where(eq(GlobalUserMemoryNoteTable.id, noteID))
      .get()
    if (!existing) return false
    db.delete(GlobalUserMemoryNoteTable).where(eq(GlobalUserMemoryNoteTable.id, noteID)).run()
    return true
  })
}
