import {
  RUNTIME_CONTEXT_METADATA_KEY,
  RuntimeContextMetadataSchema,
  type RuntimeContextMetadata,
} from "@opencorvus-ai/transport-protocol"
import { CAPABILITY_REVEAL_RECEIPT_METADATA_KEY } from "@/capability/reveal-receipt"
import { Identifier } from "@/id/id"
import { ProjectMemory } from "@/memory/project-memory"
import { Database, and, desc, eq, gt, gte, or, sql } from "@/storage/db"
import { CompactionHandoff } from "./compaction-handoff"
import { SessionEventLog, type SessionEventRecord } from "./event-log"
import type { Message } from "./message"
import { MessageTable, PartTable, SessionTable, ToolPartOutcomeTable, ToolPartRequestTable } from "./session.sql"

const SKILL_SURFACE_BASELINE_CONTROL_KIND = "skill_surface_baseline" as const
const MEMORY_BASELINE = "project_memory_baseline" as const
const RUNTIME_CONTEXT_UPDATES_METADATA_KEY = "runtime_context_updates" as const

function utcOffset(now: Date): string {
  const min = -now.getTimezoneOffset()
  const sign = min >= 0 ? "+" : "-"
  const abs = Math.abs(min)
  const h = String(Math.floor(abs / 60)).padStart(2, "0")
  const m = String(abs % 60).padStart(2, "0")
  return `${sign}${h}:${m}`
}

export namespace SessionRuntimeContext {
  export const SKILL_BASELINE_CONTROL_KIND = SKILL_SURFACE_BASELINE_CONTROL_KIND

  export function formatCalendar(now = new Date()): string {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "unknown"
    return `Today's date: ${now.toDateString()}\nLocal timezone: ${zone} (UTC${utcOffset(now)})`
  }

  export function formatCalendarUpdateText(calendar: string): string {
    return [
      "<current_time_reminder>",
      "Current date and timezone update (this session started on an earlier date):",
      calendar,
      "</current_time_reminder>",
    ].join("\n")
  }

  /** A delivered update supersedes the initial observation in this checkpoint
   * window. Only the observation identifier is persisted, never a second copy
   * of the Project document or the semantic notes. */
  export function projectMemoryUpdate(sessionID: string, projectID: string, messages: readonly Message.WithParts[]) {
    const snapshot = ProjectMemory.changeSnapshot(projectID)
    let previous: string | undefined
    for (let i = messages.length - 1; i >= 0 && !previous; i--) {
      const message = messages[i]!
      if (message.info.role !== "user") continue
      for (const part of message.parts) {
        if (part.type !== "text" || part.source !== "system" || part.kind !== "context") continue
        const meta = readMetadata(part.metadata)
        if (meta?.kind === "project_memory") previous = meta.snapshot
      }
    }
    if (!previous) {
      const [event] = SessionEventLog.listAfterLatestKind(sessionID, {
        checkpointKind: "compaction_checkpoint",
        kinds: ["session_control"],
        refID: MEMORY_BASELINE,
        limit: 1,
      })
      if (event?.payload.control_kind !== MEMORY_BASELINE || typeof event.payload.snapshot !== "string") {
        return {
          kind: "baseline" as const,
          commit: (db: Database.TxOrDb) => SessionEventLog.appendInTransaction(db, {
            sessionID,
            kind: "session_control",
            refID: MEMORY_BASELINE,
            payload: { control_kind: MEMORY_BASELINE, snapshot },
          }),
        }
      }
      previous = event.payload.snapshot
    }
    if (previous === snapshot) return { kind: "current" as const }
    return {
      kind: "project_memory" as const,
      snapshot,
      text: [
        "<project_memory_update>",
        "Project MEMORY.MD or saved notes changed. Earlier answers, memory reads and frozen context may be outdated.",
        "For decisions that depend on saved conventions, verify the applicable current record with memory before relying on it. Explicit user corrections take precedence.",
        "</project_memory_update>",
      ].join("\n"),
    }
  }

  export interface SkillCatalogSnapshotEntry {
    readonly name: string
    readonly description: string
  }

  export interface SkillCatalogDiff {
    readonly changed: boolean
    readonly added: readonly string[]
    readonly removed: readonly string[]
    readonly updated: readonly string[]
  }

  export function normalizeSkillCatalogEntries(
    entries: readonly SkillCatalogSnapshotEntry[],
  ): SkillCatalogSnapshotEntry[] {
    const byName = new Map<string, SkillCatalogSnapshotEntry>()
    for (const entry of entries) {
      if (!entry.name) continue
      byName.set(entry.name, { name: entry.name, description: entry.description ?? "" })
    }
    return [...byName.values()].sort((left, right) => left.name.localeCompare(right.name))
  }

  export function serializeSkillCatalogSnapshot(
    toolID: string,
    entries: readonly SkillCatalogSnapshotEntry[],
  ): string {
    return JSON.stringify({
      tool_id: toolID,
      entries: normalizeSkillCatalogEntries(entries),
    })
  }

  export function parseSkillCatalogSnapshot(
    raw: string,
  ): { toolID: string; entries: SkillCatalogSnapshotEntry[] } | undefined {
    try {
      const parsed = JSON.parse(raw) as unknown
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined
      const rec = parsed as { tool_id?: unknown; entries?: unknown }
      if (typeof rec.tool_id !== "string" || !rec.tool_id || !Array.isArray(rec.entries)) return undefined
      const entries: SkillCatalogSnapshotEntry[] = []
      for (const item of rec.entries) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue
        const obj = item as { name?: unknown; description?: unknown }
        if (typeof obj.name === "string" && obj.name.length > 0) {
          entries.push({
            name: obj.name,
            description: typeof obj.description === "string" ? obj.description : "",
          })
        }
      }
      return { toolID: rec.tool_id, entries: normalizeSkillCatalogEntries(entries) }
    } catch {
      return undefined
    }
  }

  export function diffSkillCatalog(
    previous: readonly SkillCatalogSnapshotEntry[],
    current: readonly SkillCatalogSnapshotEntry[],
  ): SkillCatalogDiff {
    const prevNorm = normalizeSkillCatalogEntries(previous)
    const currNorm = normalizeSkillCatalogEntries(current)
    const prevMap = new Map(prevNorm.map((item) => [item.name, item.description]))
    const currMap = new Map(currNorm.map((item) => [item.name, item.description]))
    const added: string[] = []
    const removed: string[] = []
    const updated: string[] = []
    for (const item of currNorm) {
      if (!prevMap.has(item.name)) {
        added.push(item.name)
      } else if (prevMap.get(item.name) !== item.description) {
        updated.push(item.name)
      }
    }
    for (const item of prevNorm) {
      if (!currMap.has(item.name)) {
        removed.push(item.name)
      }
    }
    return {
      changed: added.length > 0 || removed.length > 0 || updated.length > 0,
      added,
      removed,
      updated,
    }
  }

  export function formatSkillCatalogUpdateText(input: {
    toolID: string
    entries: readonly SkillCatalogSnapshotEntry[]
    diff: SkillCatalogDiff
    toolAvailable?: boolean
  }): string {
    const normalized = normalizeSkillCatalogEntries(input.entries)
    const summaryParts: string[] = []
    if (input.diff.added.length > 0) summaryParts.push(`added: ${input.diff.added.join(", ")}`)
    if (input.diff.removed.length > 0) summaryParts.push(`removed: ${input.diff.removed.join(", ")}`)
    if (input.diff.updated.length > 0) summaryParts.push(`updated: ${input.diff.updated.join(", ")}`)
    const changeSummary = summaryParts.length > 0 ? `Changes: ${summaryParts.join("; ")}.` : "Skill catalog refreshed."
    const rows =
      normalized.length === 0
        ? ["- none: No enabled skills are currently mounted for this agent."]
        : normalized.map((item) => `- ${item.name}: ${item.description}`)
    const header =
      input.toolAvailable === false
        ? `The \`${input.toolID}\` skill loader is no longer available in this session. This update completely replaces all earlier \`<available_skills>\` lists; do not call previously listed skills.`
        : normalized.length === 0
          ? `The mounted skill catalog for \`${input.toolID}\` has changed. This update completely replaces all earlier \`<available_skills>\` lists in this session. No skills are currently mounted or allowed; do not call previously listed skills.`
          : `The mounted skill catalog for \`${input.toolID}\` has changed. This list completely replaces all earlier \`<available_skills>\` lists in this session. Do not call removed or disabled skills.`
    return [
      "<available_skills_update>",
      header,
      changeSummary,
      "<available_skills>",
      ...rows,
      "</available_skills>",
      "</available_skills_update>",
    ].join("\n")
  }

  export function formatSkillsDeltaText(
    skills: ReadonlyArray<{ name: string; description: string }>,
    toolID: string,
  ): string {
    return [
      "<newly-mounted-skills>",
      `Additional skills mounted during this session (callable via \`${toolID}\`):`,
      ...skills.map((item) => `- ${item.name}: ${item.description}`),
      "</newly-mounted-skills>",
    ].join("\n")
  }

  export function formatContinuedUserInputText(): string {
    return [
      "<system-reminder>",
      "A real user message arrived after the last completed assistant response. Address that message as current input, then continue the active work.",
      "</system-reminder>",
    ].join("\n")
  }

  export function readMetadata(metadata: Record<string, unknown> | undefined): RuntimeContextMetadata | undefined {
    const parsed = RuntimeContextMetadataSchema.safeParse(metadata?.[RUNTIME_CONTEXT_METADATA_KEY])
    return parsed.success ? parsed.data : undefined
  }

  export function readAllMetadata(metadata: Record<string, unknown> | undefined): RuntimeContextMetadata[] {
    if (!metadata) return []
    const items: RuntimeContextMetadata[] = []
    const primary = readMetadata(metadata)
    if (primary) items.push(primary)
    const rawExtra = metadata[RUNTIME_CONTEXT_UPDATES_METADATA_KEY]
    if (Array.isArray(rawExtra)) {
      for (const candidate of rawExtra) {
        const parsed = RuntimeContextMetadataSchema.safeParse(candidate)
        if (parsed.success) items.push(parsed.data)
      }
    }
    return items
  }

  /**
   * Attach a persisted `RuntimeContextMetadata` record onto a ToolPart's
   * metadata without overwriting an earlier runtime context record emitted in
   * the same settled ToolPart (for example when a midnight calendar rollover
   * and a skill catalog refresh happen in the same tool step). Calendar records
   * always remain in the primary `runtime_context` key so SQL calendar lookups
   * stay single-key and fast.
   */
  export function attachToolMetadata(
    metadata: Record<string, unknown> | undefined,
    entry: RuntimeContextMetadata,
  ): Record<string, unknown> {
    const next: Record<string, unknown> = { ...(metadata ?? {}) }
    const existingPrimary = readMetadata(next)
    if (!existingPrimary) {
      next[RUNTIME_CONTEXT_METADATA_KEY] = entry
      return next
    }
    const existingExtras = Array.isArray(next[RUNTIME_CONTEXT_UPDATES_METADATA_KEY])
      ? (next[RUNTIME_CONTEXT_UPDATES_METADATA_KEY] as unknown[]).filter(
          (item) => RuntimeContextMetadataSchema.safeParse(item).success,
        )
      : []
    if (entry.kind === "calendar" && existingPrimary.kind !== "calendar") {
      next[RUNTIME_CONTEXT_METADATA_KEY] = entry
      next[RUNTIME_CONTEXT_UPDATES_METADATA_KEY] = [...existingExtras, existingPrimary]
      return next
    }
    next[RUNTIME_CONTEXT_UPDATES_METADATA_KEY] = [...existingExtras, entry]
    return next
  }

  export function buildContextPart(input: {
    sessionID: string
    messageID: string
    kind: RuntimeContextMetadata["kind"]
    snapshot: string
    text: string
  }): Message.TextPart {
    const metadata: RuntimeContextMetadata = RuntimeContextMetadataSchema.parse({
      version: 1,
      kind: input.kind,
      snapshot: input.snapshot,
    })
    return {
      id: Identifier.ascending("part"),
      sessionID: input.sessionID,
      messageID: input.messageID,
      type: "text",
      kind: "context",
      source: "system",
      text: input.text,
      metadata: {
        [RUNTIME_CONTEXT_METADATA_KEY]: metadata,
      },
    }
  }

  type ActiveWindowBoundary = {
    timeCreated: number
    messageID: string
    inclusive: boolean
  }

  function activeCompactionWindowInTransaction(
    db: Database.TxOrDb,
    sessionID: string,
  ): ActiveWindowBoundary | undefined {
    const summaryCandidates = db
      .select({
        id: MessageTable.id,
        timeCreated: MessageTable.time_created,
        data: MessageTable.data,
      })
      .from(MessageTable)
      .where(
        and(
          eq(MessageTable.session_id, sessionID),
          sql`json_extract(${MessageTable.data}, '$.role') = 'assistant'`,
          sql`json_extract(${MessageTable.data}, '$.summary') = 1`,
        ),
      )
      .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
      .all()

    const latestSummary = summaryCandidates.find(
      (row) =>
        row.data.role === "assistant" &&
        row.data.summary === true &&
        CompactionHandoff.isValidSummaryMessage({
          role: "assistant",
          summary: true,
          finish: "finish" in row.data ? row.data.finish : undefined,
          error: "error" in row.data ? row.data.error : undefined,
          structured: "structured" in row.data ? row.data.structured : undefined,
        }),
    )
    if (!latestSummary) return undefined

    const compactionPart = db
      .select({ data: PartTable.data })
      .from(PartTable)
      .where(
        and(
          eq(PartTable.message_id, latestSummary.id),
          sql`json_extract(${PartTable.data}, '$.type') = 'compaction'`,
        ),
      )
      .get()
    const tailStartID =
      compactionPart?.data && "tail_start_id" in compactionPart.data && typeof compactionPart.data.tail_start_id === "string"
        ? compactionPart.data.tail_start_id
        : undefined
    if (tailStartID) {
      const tailRow = db
        .select({ id: MessageTable.id, timeCreated: MessageTable.time_created })
        .from(MessageTable)
        .where(and(eq(MessageTable.session_id, sessionID), eq(MessageTable.id, tailStartID)))
        .get()
      if (tailRow) {
        return {
          timeCreated: tailRow.timeCreated,
          messageID: tailRow.id,
          inclusive: true,
        }
      }
    }
    return {
      timeCreated: latestSummary.timeCreated,
      messageID: latestSummary.id,
      inclusive: false,
    }
  }

  function messageAfterBoundaryCondition(boundary: ActiveWindowBoundary | undefined) {
    if (!boundary) return undefined
    return or(
      gt(MessageTable.time_created, boundary.timeCreated),
      and(
        eq(MessageTable.time_created, boundary.timeCreated),
        boundary.inclusive
          ? gte(MessageTable.id, boundary.messageID)
          : gt(MessageTable.id, boundary.messageID),
      ),
    )
  }

  /**
   * Return the latest calendar snapshot visible to the model in the session's
   * active (post-compaction) history, falling back to the immutable
   * `session.time.created` baseline rendered in `system[0]`.
   */
  export function latestActiveCalendarInTransaction(
    db: Database.TxOrDb,
    sessionID: string,
    sessionCreatedAt: number,
  ): string {
    const boundary = activeCompactionWindowInTransaction(db, sessionID)
    const boundaryFilter = messageAfterBoundaryCondition(boundary)

    const partRow = db
      .select({
        messageTime: MessageTable.time_created,
        messageID: MessageTable.id,
        partID: PartTable.id,
        data: PartTable.data,
      })
      .from(PartTable)
      .innerJoin(MessageTable, eq(PartTable.message_id, MessageTable.id))
      .where(
        and(
          eq(MessageTable.session_id, sessionID),
          ...(boundaryFilter ? [boundaryFilter] : []),
          sql`json_extract(${PartTable.data}, '$.metadata.runtime_context.kind') = 'calendar'`,
        ),
      )
      .orderBy(desc(MessageTable.time_created), desc(MessageTable.id), desc(PartTable.id))
      .limit(1)
      .get()

    const outcomeRow = db
      .select({
        messageTime: MessageTable.time_created,
        messageID: MessageTable.id,
        partID: ToolPartOutcomeTable.id,
        data: ToolPartOutcomeTable.data,
      })
      .from(ToolPartOutcomeTable)
      .innerJoin(ToolPartRequestTable, eq(ToolPartOutcomeTable.request_part_id, ToolPartRequestTable.id))
      .innerJoin(MessageTable, eq(ToolPartRequestTable.message_id, MessageTable.id))
      .where(
        and(
          eq(MessageTable.session_id, sessionID),
          ...(boundaryFilter ? [boundaryFilter] : []),
          sql`json_extract(${ToolPartOutcomeTable.data}, '$.metadata.runtime_context.kind') = 'calendar'`,
        ),
      )
      .orderBy(desc(MessageTable.time_created), desc(MessageTable.id), desc(ToolPartOutcomeTable.id))
      .limit(1)
      .get()

    const partMeta = partRow && "metadata" in partRow.data ? readMetadata(partRow.data.metadata) : undefined
    const outcomeMeta = outcomeRow && "metadata" in outcomeRow.data ? readMetadata(outcomeRow.data.metadata) : undefined

    if (partMeta && outcomeMeta && partRow && outcomeRow) {
      const outcomeNewer =
        outcomeRow.messageTime > partRow.messageTime ||
        (outcomeRow.messageTime === partRow.messageTime && outcomeRow.messageID > partRow.messageID)
      return outcomeNewer ? outcomeMeta.snapshot : partMeta.snapshot
    }
    if (partMeta) return partMeta.snapshot
    if (outcomeMeta) return outcomeMeta.snapshot
    return formatCalendar(new Date(sessionCreatedAt))
  }

  export function pendingCalendarUpdate(
    sessionID: string,
    now = new Date(),
  ): { calendar: string; text: string; metadata: RuntimeContextMetadata } | undefined {
    return Database.use((db) => {
      const session = db
        .select({ timeCreated: SessionTable.time_created })
        .from(SessionTable)
        .where(eq(SessionTable.id, sessionID))
        .get()
      if (!session) return undefined
      const current = formatCalendar(now)
      const known = latestActiveCalendarInTransaction(db, sessionID, session.timeCreated)
      if (current === known) return undefined
      return {
        calendar: current,
        text: formatCalendarUpdateText(current),
        metadata: RuntimeContextMetadataSchema.parse({
          version: 1,
          kind: "calendar",
          snapshot: current,
        }),
      }
    })
  }

  /**
   * Derive any persisted runtime context parts that belong atomically to a
   * brand-new `role: "user"` message at write time:
   * - `calendar`: emitted once when the message's local date/timezone differs
   *   from the session's active calendar baseline.
   * - `continued_user_input`: emitted once on mid-turn steered (`next_step`)
   *   real-user messages so the user's own text remains verbatim while the
   *   guidance is persisted and visible to UI, model, and compaction alike.
   */
  export function buildUserMessagePartsInTransaction(
    db: Database.TxOrDb,
    input: {
      info: Message.Info
      parts: readonly Message.Part[]
    },
  ): Message.TextPart[] {
    if (input.info.role !== "user") return []
    const extra: Message.TextPart[] = []

    const hasCalendarPart = input.parts.some(
      (part) => part.type === "text" && readMetadata(part.metadata)?.kind === "calendar",
    )
    if (!hasCalendarPart) {
      const session = db
        .select({ timeCreated: SessionTable.time_created })
        .from(SessionTable)
        .where(eq(SessionTable.id, input.info.sessionID))
        .get()
      if (session) {
        const current = formatCalendar(new Date(input.info.time.created))
        const known = latestActiveCalendarInTransaction(db, input.info.sessionID, session.timeCreated)
        if (current !== known) {
          extra.push(
            buildContextPart({
              sessionID: input.info.sessionID,
              messageID: input.info.id,
              kind: "calendar",
              snapshot: current,
              text: formatCalendarUpdateText(current),
            }),
          )
        }
      }
    }

    const hasContinuedPart = input.parts.some(
      (part) => part.type === "text" && readMetadata(part.metadata)?.kind === "continued_user_input",
    )
    const hasUserText = input.parts.some(
      (part) => part.type === "text" && part.kind !== "context" && part.text.trim().length > 0,
    )
    if (!hasContinuedPart && input.info.deliveryLane === "next_step" && input.info.author === "user" && hasUserText) {
      extra.push(
        buildContextPart({
          sessionID: input.info.sessionID,
          messageID: input.info.id,
          kind: "continued_user_input",
          snapshot: "next_step",
          text: formatContinuedUserInputText(),
        }),
      )
    }

    return extra
  }

  /**
   * Resolve the latest skill catalog already visible to the model in active
   * (post-compaction) conversation history. Checks persisted `skills_catalog`
   * replacement records (on user text parts or settled tool outputs) from newest
   * to oldest before falling back to the session's initial `skill_surface_baseline`.
   */
  export function latestVisibleSkillCatalogFromMessages(input: {
    toolID: string
    messages: readonly Message.WithParts[]
    baselineEntries: readonly SkillCatalogSnapshotEntry[]
  }): SkillCatalogSnapshotEntry[] {
    for (let mi = input.messages.length - 1; mi >= 0; mi--) {
      const msg = input.messages[mi]!
      for (let pi = msg.parts.length - 1; pi >= 0; pi--) {
        const part = msg.parts[pi]!
        if (part.type === "text") {
          for (const meta of readAllMetadata(part.metadata)) {
            if (meta.kind === "skills_catalog") {
              const parsed = parseSkillCatalogSnapshot(meta.snapshot)
              if (parsed && parsed.toolID === input.toolID) {
                return parsed.entries
              }
            }
          }
        }
        if (part.type === "tool" && part.state.status === "completed") {
          for (const meta of readAllMetadata(part.state.metadata)) {
            if (meta.kind === "skills_catalog") {
              const parsed = parseSkillCatalogSnapshot(meta.snapshot)
              if (parsed && parsed.toolID === input.toolID) {
                return parsed.entries
              }
            }
          }
        }
      }
    }
    return normalizeSkillCatalogEntries(input.baselineEntries)
  }

  /**
   * Collect all skill names already announced in active (post-compaction)
   * conversation history — either via persisted `runtime_context(skills_catalog | skills_delta)`
   * parts or via completed `capability_search` reveal receipts.
   */
  export function announcedSkillNamesFromMessages(messages: readonly Message.WithParts[]): Set<string> {
    const names = new Set<string>()
    for (const msg of messages) {
      for (const part of msg.parts) {
        const runtimeRecords =
          part.type === "text"
            ? readAllMetadata(part.metadata)
            : part.type === "tool" && part.state.status === "completed"
              ? readAllMetadata(part.state.metadata)
              : []
        for (const meta of runtimeRecords) {
          if (meta.kind === "skills_catalog") {
            const parsed = parseSkillCatalogSnapshot(meta.snapshot)
            if (parsed) {
              for (const entry of parsed.entries) names.add(entry.name)
            }
          } else if (meta.kind === "skills_delta") {
            try {
              const parsed = JSON.parse(meta.snapshot)
              if (Array.isArray(parsed)) {
                for (const item of parsed) {
                  if (typeof item === "string" && item.length > 0) names.add(item)
                }
              }
            } catch {
              // Ignore malformed legacy snapshot strings.
            }
          }
        }
        if (part.type === "tool" && part.tool === "capability_search" && part.state.status === "completed") {
          const receipt = part.state.metadata?.[CAPABILITY_REVEAL_RECEIPT_METADATA_KEY] as
            | { activated?: Array<{ requested_ref?: { kind?: unknown; local_ref?: unknown } }> }
            | undefined
          if (Array.isArray(receipt?.activated)) {
            for (const entry of receipt.activated) {
              const ref = entry?.requested_ref
              if (
                (ref?.kind === "skill" || ref?.kind === "mission_skill") &&
                typeof ref.local_ref === "string" &&
                ref.local_ref.length > 0
              ) {
                names.add(ref.local_ref)
              }
            }
          }
        }
      }
    }
    return names
  }

  export interface PersistedSkillSurfaceBaseline {
    readonly stableSection: string | undefined
    readonly baselineNames: ReadonlySet<string>
    readonly baselineEntries: readonly SkillCatalogSnapshotEntry[]
  }

  function extractSkillBaselineFromEvents(
    events: readonly SessionEventRecord[],
    agent: string,
    toolID: string,
  ): PersistedSkillSurfaceBaseline | undefined {
    let lastCompactionSeq = 0
    for (const event of events) {
      if (event.kind === "compaction_checkpoint" && event.seq > lastCompactionSeq) {
        lastCompactionSeq = event.seq
      }
    }
    for (const event of events) {
      if (event.kind !== "session_control" || event.seq <= lastCompactionSeq) continue
      if (event.payload.control_kind !== SKILL_SURFACE_BASELINE_CONTROL_KIND) continue
      if (event.payload.agent !== agent || event.payload.tool_id !== toolID) continue
      const names = event.payload.baseline_names
      const stable = event.payload.stable_section
      if (!Array.isArray(names) || (stable !== undefined && typeof stable !== "string")) continue
      const cleanNames = names.filter((item): item is string => typeof item === "string")
      const rawEntries = event.payload.baseline_entries
      const baselineEntries = Array.isArray(rawEntries)
        ? normalizeSkillCatalogEntries(
            rawEntries.flatMap((entry) => {
              if (!entry || typeof entry !== "object" || Array.isArray(entry)) return []
              const obj = entry as { name?: unknown; description?: unknown }
              if (typeof obj.name !== "string" || !obj.name) return []
              return [{ name: obj.name, description: typeof obj.description === "string" ? obj.description : "" }]
            }),
          )
        : normalizeSkillCatalogEntries(cleanNames.map((name) => ({ name, description: "" })))
      return {
        stableSection: stable,
        baselineNames: new Set(cleanNames),
        baselineEntries,
      }
    }
    return undefined
  }

  /**
   * Load the durable initial `<available_skills>` baseline recorded for this
   * `(sessionID, agent, toolID)` since the latest compaction checkpoint.
   */
  export function loadSkillSurfaceBaseline(
    sessionID: string,
    agent: string,
    toolID: string,
  ): PersistedSkillSurfaceBaseline | undefined {
    const exists = Database.use((db) =>
      db.select({ id: SessionTable.id }).from(SessionTable).where(eq(SessionTable.id, sessionID)).get(),
    )
    if (!exists) return undefined
    const events = SessionEventLog.listAfterLatestKind(sessionID, {
      checkpointKind: "compaction_checkpoint",
      kinds: ["session_control"],
    })
    return extractSkillBaselineFromEvents(events, agent, toolID)
  }

  /**
   * Persist the immutable initial `<available_skills>` baseline into
   * `SessionEventLog` so `system[0]` stays 100% byte-identical across turns
   * and process restarts until the next compaction boundary.
   */
  export function saveSkillSurfaceBaseline(input: {
    sessionID: string
    agent: string
    toolID: string
    baselineNames: readonly string[]
    baselineEntries?: readonly SkillCatalogSnapshotEntry[]
    stableSection: string | undefined
  }): boolean {
    const exists = Database.use((db) =>
      db.select({ id: SessionTable.id }).from(SessionTable).where(eq(SessionTable.id, input.sessionID)).get(),
    )
    if (!exists) return false
    const normalizedEntries = normalizeSkillCatalogEntries(
      input.baselineEntries ?? input.baselineNames.map((name) => ({ name, description: "" })),
    )
    SessionEventLog.append({
      sessionID: input.sessionID,
      kind: "session_control",
      refID: `${input.agent}:${input.toolID}`,
      payload: {
        control_kind: SKILL_SURFACE_BASELINE_CONTROL_KIND,
        agent: input.agent,
        tool_id: input.toolID,
        baseline_names: [...input.baselineNames],
        baseline_entries: normalizedEntries,
        ...(input.stableSection !== undefined ? { stable_section: input.stableSection } : {}),
      },
    })
    return true
  }
}
