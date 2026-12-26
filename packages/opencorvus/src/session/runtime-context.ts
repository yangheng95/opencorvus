import {
  RUNTIME_CONTEXT_METADATA_KEY,
  RuntimeContextMetadataSchema,
  type RuntimeContextMetadata,
} from "@opencorvus-ai/transport-protocol"
import { shellTermination } from "@opencorvus-ai/util/shell-result"
import { alias } from "drizzle-orm/sqlite-core"
import { Identifier } from "@/id/id"
import { skillCatalogSummary, skillTriggerSignature } from "@/skill/catalog-summary"
import type { Skill } from "@/skill/skill"
import { ProjectMemory } from "@/memory/project-memory"
import { Database, and, desc, eq, inArray, or, sql } from "@/storage/db"
import { sliceUtf16 } from "@/util/utf8"
import { CompactionCoverage } from "./compaction-coverage"
import { CompactionHandoff } from "./compaction-handoff"
import { SessionEventLog, type SessionEventRecord } from "./event-log"
import { Message } from "./message"
import { MessageStore } from "./message-store"
import { MessageTable, PartTable, SessionTable, ToolPartOutcomeTable, ToolPartRequestTable } from "./session.sql"
import { readSubagentReport } from "./tool-output-authority"
import { RUNTIME_CONTEXT_UPDATES_METADATA_KEY } from "./tool-result-normalization"
import { EPHEMERAL_HANDLES_CONTEXT_METADATA_KEY, isHostRuntimeContextPart } from "./runtime-context-part"

export { EPHEMERAL_HANDLES_CONTEXT_METADATA_KEY, isHostRuntimeContextPart }

function utcOffset(now: Date): string {
  const min = -now.getTimezoneOffset()
  const sign = min >= 0 ? "+" : "-"
  const abs = Math.abs(min)
  const h = String(Math.floor(abs / 60)).padStart(2, "0")
  const m = String(abs % 60).padStart(2, "0")
  return `${sign}${h}:${m}`
}

export namespace SessionRuntimeContext {
  export const MEMORY_BASELINE = "project_memory_baseline"
  export const CALENDAR_BASELINE = "calendar_baseline"
  export const SKILL_BASELINE_CONTROL_KIND = "skill_surface_baseline" as const

  export function formatCalendar(now = new Date()): string {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "unknown"
    return `Today's date: ${now.toDateString()}\nLocal timezone: ${zone} (UTC${utcOffset(now)})`
  }

  // Live readers and forks must agree on which imported events are usable.
  export function readBaseline({ ref_id, payload }: Pick<SessionEventRecord, "ref_id" | "payload">) {
    const kind = payload.control_kind
    if (kind === MEMORY_BASELINE || kind === CALENDAR_BASELINE) {
      const snapshot = payload.snapshot
      if (ref_id === kind && typeof snapshot === "string" && snapshot) return { kind, snapshot }
    } else if (kind === SKILL_BASELINE_CONTROL_KIND) {
      const { agent, tool_id: toolID, baseline_names: names, stable_section: stable } = payload
      if (typeof agent !== "string" || typeof toolID !== "string" || ref_id !== skillBaselineRef(agent, toolID)) return
      if (!Array.isArray(names) || (stable !== undefined && typeof stable !== "string")) return
      return { kind, agent, toolID, names, stable, rawEntries: payload.baseline_entries }
    }
  }

  function savedCalendar(sessionID: string): string | undefined {
    const [event] = SessionEventLog.list(sessionID, {
      kinds: ["session_control"], controlKind: CALENDAR_BASELINE, refID: CALENDAR_BASELINE, limit: 1,
    })
    if (!event) return undefined
    const baseline = readBaseline(event)
    if (baseline?.kind !== CALENDAR_BASELINE) throw new Error(`Invalid calendar baseline for ${sessionID}`)
    return baseline.snapshot
  }

  /** The session timestamp has no zone. Freeze its first admitted rendering across restarts and checkpoints. */
  export function calendarBaseline(sessionID: string, sessionCreatedAt: number) {
    const saved = savedCalendar(sessionID)
    if (saved) return { text: saved }
    const text = formatCalendar(new Date(sessionCreatedAt))
    return {
      text,
      commit(db: Database.TxOrDb) {
        const existing = savedCalendar(sessionID)
        if (existing === text) return
        if (existing) throw new Error(`Calendar baseline changed before reply admission for ${sessionID}`)
        SessionEventLog.appendInTransaction(db, {
          sessionID, kind: "session_control", refID: CALENDAR_BASELINE,
          payload: { control_kind: CALENDAR_BASELINE, snapshot: text },
        })
      },
    }
  }

  export function formatCalendarUpdateText(calendar: string): string {
    return [
      "<current_time_reminder>",
      "Use this local date and timezone for the current request.",
      calendar,
      "</current_time_reminder>",
    ].join("\n")
  }

  /** A delivered update supersedes the initial observation in this checkpoint
   * window. Only the observation identifier is persisted, never a second copy
   * of the Project document or the semantic notes. */
  export function projectMemoryUpdate(
    sessionID: string, projectID: string, messages: readonly Message.WithParts[], includeGlobal = true,
  ) {
    const snapshot = ProjectMemory.changeSnapshot(projectID, includeGlobal)
    let previous: string | undefined
    for (let i = messages.length - 1; i >= 0 && !previous; i--) {
      const message = messages[i]!
      if (message.info.role !== "user") continue
      for (const part of message.parts) {
        const meta = readContextPart(part)
        if (meta?.kind === "project_memory") previous = meta.snapshot
      }
    }
    if (!previous) {
      const baseline = SessionEventLog.listAfterLatestKind(sessionID, {
        checkpointKind: "compaction_checkpoint", kinds: ["session_control"],
        refID: MEMORY_BASELINE, controlKind: MEMORY_BASELINE,
      }).map(readBaseline).find(item => item?.kind === MEMORY_BASELINE)
      if (!baseline) {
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
      previous = baseline.snapshot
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
    entries: readonly (SkillCatalogSnapshotEntry & { skill?: Skill.Info })[],
  ): SkillCatalogSnapshotEntry[] {
    const byName = new Map<string, SkillCatalogSnapshotEntry>()
    for (const entry of entries) {
      if (!entry.name) continue
      const deployed = entry.skill?.location.startsWith("genome:") ? entry.skill : undefined
      const hints = deployed?.auto_detect?.task_signals?.request_text_any
      const scope = deployed && skillTriggerSignature(deployed.content)
      const criteria = hints?.length ? `Request cues: ${JSON.stringify(hints)}. ` : ""
      const description = scope ? `Scope: ${scope}` : entry.description
      byName.set(entry.name, {
        name: entry.name,
        description: skillCatalogSummary(criteria + (description ?? "")),
      })
    }
    return [...byName.values()].sort((left, right) => left.name.localeCompare(right.name))
  }

  export function serializeSkillCatalogSnapshot(
    toolID: string,
    entries: readonly SkillCatalogSnapshotEntry[],
  ): string {
    return JSON.stringify({
      tool_id: toolID,
      entries: entries.map(({ name, description }) => ({ name, description })),
    })
  }

  /** Persisted entries describe exactly what was delivered, even when today's preview limit differs. */
  function deliveredSkillEntries(values: unknown[]): SkillCatalogSnapshotEntry[] {
    return values.flatMap(entry => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) return []
      const { name, description } = entry as { name?: unknown; description?: unknown }
      if (typeof name !== "string" || !name) return []
      return [{ name, description: typeof description === "string" ? description : "" }]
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
      return { toolID: rec.tool_id, entries: deliveredSkillEntries(rec.entries) }
    } catch {
      return undefined
    }
  }

  export function diffSkillCatalog(
    previous: readonly SkillCatalogSnapshotEntry[],
    current: readonly SkillCatalogSnapshotEntry[],
  ): SkillCatalogDiff {
    const remaining = new Map(previous.map(item => [item.name, item.description]))
    const added: string[] = []
    const updated: string[] = []
    for (const { name, description } of current) {
      if (!remaining.has(name)) added.push(name)
      else if (remaining.get(name) !== description) updated.push(name)
      remaining.delete(name)
    }
    const removed = [...remaining.keys()]
    return {
      changed: added.length > 0 || removed.length > 0 || updated.length > 0,
      added,
      removed,
      updated,
    }
  }

  export function skillCatalogUpdate(input: {
    toolID: string
    entries: readonly SkillCatalogSnapshotEntry[]
    previous: readonly SkillCatalogSnapshotEntry[]
    toolAvailable: boolean
  }) {
    const { entries } = input
    const diff = diffSkillCatalog(input.previous, entries)
    if (!diff.changed) return
    const summaryParts: string[] = []
    if (diff.added.length > 0) summaryParts.push(`added: ${diff.added.join(", ")}`)
    if (diff.removed.length > 0) summaryParts.push(`removed: ${diff.removed.join(", ")}`)
    if (diff.updated.length > 0) summaryParts.push(`updated: ${diff.updated.join(", ")}`)
    const changeSummary = `Changes: ${summaryParts.join("; ")}.`
    const rows =
      entries.length === 0
        ? ["- none: No enabled skills are currently mounted for this agent."]
        : entries.map((item) => `- ${item.name}: ${item.description}`)
    const header =
      input.toolAvailable === false
        ? `The \`${input.toolID}\` skill loader is no longer available in this session. This update completely replaces all earlier \`<available_skills>\` lists; do not call previously listed skills.`
        : entries.length === 0
          ? `The mounted skill catalog for \`${input.toolID}\` has changed. This update completely replaces all earlier \`<available_skills>\` lists in this session. No skills are currently mounted or allowed; do not call previously listed skills.`
          : `The mounted skill catalog for \`${input.toolID}\` has changed. This list completely replaces all earlier \`<available_skills>\` lists in this session. Do not call removed or disabled skills.`
    const text = [
      "<available_skills_update>",
      header,
      changeSummary,
      "<available_skills>",
      ...rows,
      "</available_skills>",
      "</available_skills_update>",
    ].join("\n")
    const snapshot = serializeSkillCatalogSnapshot(input.toolID, entries)
    return { text, metadata: RuntimeContextMetadataSchema.parse({ version: 1, kind: "skills_catalog", snapshot }) }
  }

  export function formatContinuedUserInputText(): string {
    return [
      "<system-reminder>",
      "A real user message arrived after the last completed assistant response. Address that message as current input, then continue the active work.",
      "</system-reminder>",
    ].join("\n")
  }

  export function readMetadata(metadata: Record<string, unknown> | undefined): RuntimeContextMetadata | undefined {
    if (!metadata || !(RUNTIME_CONTEXT_METADATA_KEY in metadata)) return undefined
    const parsed = RuntimeContextMetadataSchema.safeParse(metadata[RUNTIME_CONTEXT_METADATA_KEY])
    return parsed.success ? parsed.data : undefined
  }

  function isSystemContext(part: Message.Part): part is Message.TextPart {
    return part.type === "text" && part.source === "system" && part.kind === "context" && part.text.length > 0
  }

  // Other context producers own their own metadata. Validate a runtime
  // snapshot only when this part actually declares one.
  export function isPreparedContext(part: Message.TextPart): boolean {
    if (!isSystemContext(part)) return false
    return !part.metadata || !(RUNTIME_CONTEXT_METADATA_KEY in part.metadata) || !!readMetadata(part.metadata)
  }

  function readContextPart(part: Message.Part): RuntimeContextMetadata | undefined {
    return isSystemContext(part) ? readMetadata(part.metadata) : undefined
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

  function activeCompactionWindowInTransaction(db: Database.TxOrDb, sessionID: string) {
    // Match compactedHistory: a summary is a boundary only when its marker
    // and the earlier user input it covers are both in this Session.
    const source = alias(MessageTable, "source")
    const anchor = alias(MessageTable, "anchor")
    const tailRow = alias(MessageTable, "tail")
    const latestSummary = (() => {
      let cursor: { timeCreated: number; id: string; partTime: number; partID: string } | undefined
      for (;;) {
        const rows = db.select({
          partTime: PartTable.time_created,
          partID: PartTable.id,
          id: MessageTable.id,
          timeCreated: MessageTable.time_created,
          data: MessageTable.data,
          partData: PartTable.data,
          sourceID: source.id,
          sourceTime: source.time_created,
          anchorID: anchor.id,
          anchorTime: anchor.time_created,
          tailID: tailRow.id,
          tailTime: tailRow.time_created,
        }).from(MessageTable)
          .crossJoin(PartTable)
          .innerJoin(source, and(
            eq(source.id, sql`json_extract(${MessageTable.data}, '$.parentID')`),
            eq(source.session_id, MessageTable.session_id),
            sql`json_extract(${source.data}, '$.role') = 'user'`,
            sql`(${source.time_created}, ${source.id}) < (${MessageTable.time_created}, ${MessageTable.id})`,
          ))
          .leftJoin(anchor, and(
            eq(anchor.id, sql`json_extract(${PartTable.data}, '$.anchor_id')`),
            eq(anchor.session_id, MessageTable.session_id),
            sql`json_extract(${anchor.data}, '$.role') = 'user'`,
            sql`(${anchor.time_created}, ${anchor.id}) <= (${source.time_created}, ${source.id})`,
          ))
          .leftJoin(tailRow, and(
            eq(tailRow.id, sql`json_extract(${PartTable.data}, '$.tail_start_id')`),
            eq(tailRow.session_id, MessageTable.session_id),
            sql`(${tailRow.time_created}, ${tailRow.id}) < (${MessageTable.time_created}, ${MessageTable.id})`,
          ))
          .where(and(
            eq(MessageTable.session_id, sessionID),
            cursor && sql`((${MessageTable.time_created}, ${MessageTable.id}) < (${cursor.timeCreated}, ${cursor.id})
              or (${MessageTable.id} = ${cursor.id} and (${PartTable.time_created}, ${PartTable.id}) > (${cursor.partTime}, ${cursor.partID})))`,
            sql`json_extract(${MessageTable.data}, '$.role') = 'assistant'`,
            sql`json_extract(${MessageTable.data}, '$.summary') = 1`,
            sql`json_extract(${MessageTable.data}, '$.time.completed') is not null`,
            eq(PartTable.message_id, MessageTable.id),
            sql`json_extract(${PartTable.data}, '$.type') = 'compaction'`,
          ))
          .orderBy(desc(MessageTable.time_created), desc(MessageTable.id), PartTable.time_created, PartTable.id)
          .limit(64).all()
        const valid = rows.find(({ data }) => CompactionHandoff.isValidSummaryMessage({ ...data, summary: data.summary === true }))
        if (valid || rows.length < 64) return valid
        cursor = rows.at(-1)!
      }
    })()
    if (!latestSummary) return undefined

    const { sourceID, sourceTime, anchorID, anchorTime, tailID, tailTime, id, timeCreated, partData } = latestSummary
    const position = sql`(${MessageTable.time_created}, ${MessageTable.id})`
    const tail = tailID
      ? sql`${position} >= (${tailTime}, ${tailID})`
      : MessageStore.afterPosition(latestSummary)
    const whole = or(eq(MessageTable.id, sourceID), anchorID ? eq(MessageTable.id, anchorID) : undefined, tail)!
    const users = anchorID
      ? sql`${position} >= (${anchorTime}, ${anchorID})`
      : tailID
        ? sql`(${position} >= (${tailTime}, ${tailID}) OR (${tailTime}, ${tailID}) >= (${sourceTime}, ${sourceID}))`
        : sql`${position} >= (${sourceTime}, ${sourceID})`
    const preCheckpointUser = or(
      anchorID ? eq(MessageTable.id, anchorID) : undefined,
      tailID
        ? and(
            sql`${position} <= (${sourceTime}, ${sourceID})`,
            sql`${position} < (${tailTime}, ${tailID})`,
          )
        : sql`${position} <= (${sourceTime}, ${sourceID})`,
    )!
    const userAfterCheckpoint = sql`CASE WHEN ${preCheckpointUser} THEN 0 ELSE 1 END`
    const parsedCoverage =
      partData.type === "compaction" ? CompactionCoverage.Schema.safeParse(partData.covered_parts) : undefined
    const coveredByMessage = new Map<string, ReadonlyMap<string, string>>(
      (parsedCoverage?.success ? parsedCoverage.data : []).map((entry) => [
        entry.messageID,
        new Map(entry.parts.map((part) => [part.partID, part.sha256])),
      ]),
    )
    const coveredMessageIDs = [...coveredByMessage.keys()]
    const assistant = coveredMessageIDs.length > 0 ? or(tail, inArray(MessageTable.id, coveredMessageIDs))! : tail

    function isUncoveredToolPart(messageID: string, partID: string): boolean {
      const boundParts = coveredByMessage.get(messageID)
      if (!boundParts) return true
      const boundSha = boundParts.get(partID)
      if (boundSha === undefined) return true
      const [hydrated] = MessageStore.matching({ sessionID, messageIDs: [messageID], partIDs: [partID] })
      const part = hydrated?.parts.find((candidate) => candidate.id === partID)
      return !!hydrated && !!part && CompactionCoverage.digest(hydrated.info, part) !== boundSha
    }

    // Only a calendar outside the intact inputs needs the bounded user projection.
    // Keep assistant tool bodies out of this read, including on the first step after restart.
    function retainedParts() {
      const before = MessageStore.matching({
        sessionID,
        condition: and(users, sql`json_extract(${MessageTable.data}, '$.role') = 'user'`,
          or(eq(MessageTable.id, sourceID), sql`NOT ${whole}`))!,
      })
      const after = MessageStore.matching({
        sessionID, partIDs: [],
        condition: and(MessageStore.afterPosition({ id, timeCreated }), sql`json_extract(${MessageTable.data}, '$.role') = 'assistant'`)!,
      })
      return new Set(Message.retainedUserInputs({
        before, after, cutoffMessageID: sourceID, included: [sourceID],
      }).flatMap(message => message.parts.map(part => part.id)))
    }
    return { whole, users, tail, assistant, userAfterCheckpoint, isUncoveredToolPart, retainedParts }
  }

  /**
   * Return the latest calendar snapshot visible to the model in the session's
   * active history, including the original calendar in `system[0]`.
   */
  export function latestActiveCalendarInTransaction(
    db: Database.TxOrDb,
    sessionID: string,
    sessionCreatedAt: number,
  ): string {
    const window = activeCompactionWindowInTransaction(db, sessionID)
    const session = eq(MessageTable.session_id, sessionID)
    // Match MessageStore's timeline and compactedHistory's post-checkpoint placement
    // (including CompactionCoverage open-assistant suffixes). A tool's position belongs
    // to its request, not the independently identified outcome or completion time.
    // The sparse calendar indexes keep ordinary text and large tool outputs
    // outside this lookup even when the selected Session has years of history.
    type CalendarRow = {
      after_checkpoint: number
      message_time: number
      message_key: string
      part_time: number
      entry: string
      part_key: string
      whole: number
      is_tool: number
    }
    let cursor: CalendarRow | undefined
    let retained: Set<string> | undefined
    for (;;) {
      const updates: CalendarRow[] = db.all<CalendarRow>(sql`SELECT * FROM (
      SELECT ${window?.userAfterCheckpoint ?? sql`1`} AS after_checkpoint,
             ${MessageTable.time_created} AS message_time, ${MessageTable.id} AS message_key,
             ${PartTable.time_created} AS part_time, ${PartTable.id} AS part_key,
             json_extract(${PartTable.data}, '$.metadata.runtime_context') AS entry,
             ${window?.whole ?? sql`1`} AS whole,
             0 AS is_tool
      FROM ${MessageTable} JOIN ${PartTable} INDEXED BY part_calendar_idx ON ${PartTable.message_id} = ${MessageTable.id}
      WHERE ${and(session, window?.users)} AND json_extract(${MessageTable.data}, '$.role') = 'user'
        AND json_extract(${MessageTable.data}, '$.pendingDelivery') IS NOT 1
        AND json_extract(${PartTable.data}, '$.metadata.runtime_context.kind') = 'calendar'
        AND json_extract(${PartTable.data}, '$.type') = 'text'
        AND json_extract(${PartTable.data}, '$.source') = 'system'
        AND json_extract(${PartTable.data}, '$.kind') = 'context'
        AND length(json_extract(${PartTable.data}, '$.text')) > 0
      UNION ALL
      SELECT 1,
             ${MessageTable.time_created}, ${MessageTable.id},
             ${ToolPartRequestTable.time_created}, ${ToolPartRequestTable.id},
             json_extract(${ToolPartOutcomeTable.data}, '$.metadata.runtime_context'),
             1,
             1
      FROM ${MessageTable} JOIN ${ToolPartRequestTable} ON ${ToolPartRequestTable.message_id} = ${MessageTable.id}
      JOIN ${ToolPartOutcomeTable} INDEXED BY tool_part_outcome_calendar_idx
        ON ${ToolPartOutcomeTable.request_part_id} = ${ToolPartRequestTable.id}
      WHERE ${and(session, window?.assistant)} AND json_extract(${MessageTable.data}, '$.role') = 'assistant'
        AND json_extract(${ToolPartOutcomeTable.data}, '$.metadata.runtime_context.kind') = 'calendar'
        AND json_extract(${ToolPartOutcomeTable.data}, '$.outcome') = 'completed'
      ) WHERE ${cursor ? sql`(after_checkpoint, message_time, message_key, part_time, part_key, is_tool) <
        (${cursor.after_checkpoint}, ${cursor.message_time}, ${cursor.message_key}, ${cursor.part_time}, ${cursor.part_key}, ${cursor.is_tool})` : sql`1`}
      ORDER BY after_checkpoint DESC, message_time DESC, message_key DESC, part_time DESC, part_key DESC, is_tool DESC LIMIT 64
    `)
      for (const { message_key, entry, part_key, whole, is_tool } of updates) {
        if (window && is_tool && !window.isUncoveredToolPart(message_key, part_key)) continue
        if (window && !whole) {
          retained ??= window.retainedParts()
          if (!retained.has(part_key)) continue
        }
        const parsed = RuntimeContextMetadataSchema.safeParse(JSON.parse(entry))
        if (parsed.success) return parsed.data.snapshot
      }
      if (updates.length < 64) break
      cursor = updates.at(-1)
    }
    return calendarBaseline(sessionID, sessionCreatedAt).text
  }

  export function calendarChange(known: string, now = new Date()) {
    const snapshot = formatCalendar(now)
    if (snapshot === known) return undefined
    return {
      text: formatCalendarUpdateText(snapshot),
      metadata: { version: 1, kind: "calendar", snapshot } satisfies RuntimeContextMetadata,
    }
  }

  function calendarChangeInTransaction(db: Database.TxOrDb, sessionID: string, now: Date) {
    const session = db.select({ timeCreated: SessionTable.time_created }).from(SessionTable)
      .where(eq(SessionTable.id, sessionID)).get()
    if (session) return calendarChange(latestActiveCalendarInTransaction(db, sessionID, session.timeCreated), now)
  }

  // The caller has already partitioned pending inputs and applied compaction.
  // Reading all stored messages here could expose a later turn during preparation.
  function* visibleUpdates(messages: readonly Message.WithParts[]) {
    for (let mi = messages.length - 1; mi >= 0; mi--) {
      const msg = messages[mi]!
      for (let pi = msg.parts.length - 1; pi >= 0; pi--) {
        const part = msg.parts[pi]!
        if (msg.info.role === "user") {
          const meta = readContextPart(part)
          if (meta) yield meta
        } else if (part.type === "tool" && part.state.status === "completed") {
          yield* readAllMetadata(part.state.metadata).reverse()
        }
      }
    }
  }

  /** A single reverse traversal finds the latest date and matching catalog independently. */
  export function visibleContext(
    messages: readonly Message.WithParts[],
    skill?: { toolID: string; baselineEntries: readonly SkillCatalogSnapshotEntry[] },
  ) {
    let calendar: string | undefined
    let skills: SkillCatalogSnapshotEntry[] | undefined
    for (const meta of visibleUpdates(messages)) {
      if (meta.kind === "calendar") calendar ??= meta.snapshot
      if (skill && !skills && meta.kind === "skills_catalog") {
        const parsed = parseSkillCatalogSnapshot(meta.snapshot)
        if (parsed?.toolID === skill.toolID) skills = parsed.entries
      }
      if (calendar !== undefined && (!skill || skills)) break
    }
    return { calendar, skills: skills ?? skill?.baselineEntries ?? [] }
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

    // A queued input may outlive a timezone change or an intervening tool.
    // Its date belongs to the eventual reply admission, not this write.
    if (!input.info.pendingDelivery && !input.parts.some(part => readContextPart(part)?.kind === "calendar")) {
      const update = calendarChangeInTransaction(db, input.info.sessionID, new Date(input.info.time.created))
      if (update) {
        extra.push(buildContextPart({
          sessionID: input.info.sessionID, messageID: input.info.id,
          kind: "calendar", snapshot: update.metadata.snapshot, text: update.text,
        }))
      }
    }

    const hasContinuedPart = input.parts.some(
      (part) => readContextPart(part)?.kind === "continued_user_input",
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

  export interface PersistedSkillSurfaceBaseline {
    readonly stableSection: string | undefined
    readonly baselineEntries: readonly SkillCatalogSnapshotEntry[]
  }

  function skillBaselineRef(agent: string, toolID: string) {
    return `${agent}:${toolID}`
  }

  /** Read the initial skill catalog for this agent and tool in the current compaction window. */
  export function loadSkillSurfaceBaseline(
    sessionID: string,
    agent: string,
    toolID: string,
  ): PersistedSkillSurfaceBaseline | undefined {
    const events = SessionEventLog.listAfterLatestKind(sessionID, {
      checkpointKind: "compaction_checkpoint",
      kinds: ["session_control"],
      controlKind: SKILL_BASELINE_CONTROL_KIND,
      refID: skillBaselineRef(agent, toolID),
    })
    for (const event of events) {
      const baseline = readBaseline(event)
      if (baseline?.kind !== SKILL_BASELINE_CONTROL_KIND || baseline.agent !== agent || baseline.toolID !== toolID) continue
      const { names, stable, rawEntries } = baseline
      const baselineEntries = Array.isArray(rawEntries)
        ? deliveredSkillEntries(rawEntries)
        : normalizeSkillCatalogEntries(names.flatMap((name) => typeof name === "string" ? [{ name, description: "" }] : []))
      return {
        stableSection: stable,
        baselineEntries,
      }
    }
    return undefined
  }

  /** Called inside the same transaction that accepts the assistant reply and consumes its input. */
  export function commitSkillSurfaceBaseline(
    db: Database.TxOrDb,
    input: PersistedSkillSurfaceBaseline & { sessionID: string; agent: string; toolID: string },
  ): void {
    const { sessionID, agent, toolID, baselineEntries, stableSection } = input
    const existing = loadSkillSurfaceBaseline(sessionID, agent, toolID)
    if (existing) {
      if (existing.stableSection !== stableSection || diffSkillCatalog(existing.baselineEntries, baselineEntries).changed) {
        throw new Error(`Skill baseline changed before reply admission for ${sessionID} (${agent}, ${toolID})`)
      }
      return
    }
    SessionEventLog.appendInTransaction(db, {
      sessionID,
      kind: "session_control",
      refID: skillBaselineRef(agent, toolID),
      payload: {
        control_kind: SKILL_BASELINE_CONTROL_KIND,
        agent,
        tool_id: toolID,
        baseline_names: baselineEntries.map((entry) => entry.name),
        baseline_entries: baselineEntries,
        ...(stableSection !== undefined ? { stable_section: stableSection } : {}),
      },
    })
  }

  export interface LiveEphemeralProcessSummary {
    readonly id: string
    readonly status: "running" | "exited" | "stopped"
    readonly command: string
  }

  export interface LiveEphemeralShellSummary {
    readonly shellID: string
    readonly cwd: string
    readonly busy: boolean
    readonly commandCount: number
  }

  export interface LiveEphemeralSubagentSummary {
    readonly sessionID: string
    readonly agent: string
    readonly status: string
  }

  export function readEphemeralHandlesSnapshot(metadata: Record<string, unknown> | undefined): string | undefined {
    const raw = metadata?.[EPHEMERAL_HANDLES_CONTEXT_METADATA_KEY]
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
    const snap = (raw as { snapshot?: unknown }).snapshot
    return typeof snap === "string" && snap.length > 0 ? snap : undefined
  }

  export function buildEphemeralHandlesContextPart(input: {
    sessionID: string
    messageID: string
    snapshot: string
    text: string
  }): Message.TextPart {
    return {
      id: Identifier.ascending("part"),
      sessionID: input.sessionID,
      messageID: input.messageID,
      type: "text",
      kind: "context",
      source: "system",
      text: input.text,
      metadata: {
        [EPHEMERAL_HANDLES_CONTEXT_METADATA_KEY]: {
          version: 1,
          snapshot: input.snapshot,
        },
      },
    }
  }

  /** Inbox admission preserves the sender and places its receipt directly in extra. */
  export function backgroundHandoff(user: Message.User) {
    const receipt = user.extra?.backgroundWakeup
    if (user.author === "subagent" && receipt?.kind === "subagent" && typeof receipt.childSessionID === "string") {
      return { kind: "subagent", childSessionID: receipt.childSessionID } as const
    }
    if (user.author === "process" && receipt?.kind === "process" && typeof receipt.processID === "string") {
      return { kind: "process", processID: receipt.processID } as const
    }
    if (user.author === "process" && receipt?.kind === "persistent_shell" && receipt.closed === true &&
        typeof receipt.shellID === "string" && typeof receipt.commandID === "string" && receipt.commandID) {
      return { kind: "persistent_shell", shellID: receipt.shellID, commandID: receipt.commandID } as const
    }
  }

  /**
   * Deterministic reconciliation between active conversation history and live
   * in-memory registries (`BackgroundProcessRegistry`, `PersistentShellRegistry`,
   * `SubagentRuntime`):
   * 1. After a cold process restart (or idle lease eviction), reports any
   *    ephemeral `bg_*`, `shell:*`, or background `subagent` handles that were
   *    last recorded as active in the visible window but are no longer live in
   *    process memory, so the model does not waste a tool call polling a dead handle.
   * 2. After compaction, surface live handles missing from the retained
   *    receipts. Ordinary prose is not evidence of a resource lifetime.
   */
  export function ephemeralHandlesUpdate(input: {
    messages: readonly Message.WithParts[]
    liveProcesses: readonly LiveEphemeralProcessSummary[]
    liveShells: readonly LiveEphemeralShellSummary[]
    resolveSubagents: (referenced: ReadonlySet<string>) => readonly LiveEphemeralSubagentSummary[]
  }): { snapshot: string; text: string } | undefined {
    const expectedProcesses = new Set<string>()
    // A delayed close only settles the command observed before this handoff.
    const expectedShells = new Map<string, unknown>()
    const expectedRunningSubagents = new Set<string>()
    const deliveredHandoffs = new Set<string>()
    const observeRunning = (id: string) => {
      deliveredHandoffs.delete(id)
      expectedRunningSubagents.add(id)
    }
    let hasCompactionSummary = false

    for (const msg of input.messages) {
      // Forks copy the transcript, while handles belong to the session that opened them.
      if (msg.info.copySources !== undefined) continue
      if (CompactionHandoff.isCheckpoint(msg)) {
        hasCompactionSummary = true
      }
      if (msg.info.role === "user") {
        const wakeMeta = backgroundHandoff(msg.info)
        if (wakeMeta?.kind === "subagent") {
          // This handoff may predate a resume of the same child. Resolve the current run.
          deliveredHandoffs.add(wakeMeta.childSessionID)
        } else if (wakeMeta?.kind === "process") {
          expectedProcesses.delete(wakeMeta.processID)
        } else if (wakeMeta?.kind === "persistent_shell" && expectedShells.get(wakeMeta.shellID) === wakeMeta.commandID) {
          expectedShells.delete(wakeMeta.shellID)
        }
      }
      for (const part of msg.parts) {
        if (part.type === "text") {
          if (msg.info.role !== "user") continue
          const snapshot = readEphemeralHandlesSnapshot(part.metadata)
          if (!snapshot || !isHostRuntimeContextPart(part)) continue
          // A delivered update may be the only remaining observation after a fold.
          let observed: Record<string, unknown>
          try {
            observed = JSON.parse(snapshot)
          } catch {
            continue
          }
          // Consume each reported loss at its position in the conversation.
          // A later launch can reuse the same name and needs its own notice.
          for (const [lost, live, target] of [
            [observed?.lostProcesses, observed?.unmentionedLiveProcesses, expectedProcesses],
            [observed?.lostShells, observed?.unmentionedLiveShells, expectedShells],
            [observed?.lostSubagents, observed?.unmentionedLiveSubagents, expectedRunningSubagents],
          ] as const) {
            if (Array.isArray(lost)) {
              for (const id of lost) if (typeof id === "string") target.delete(id)
            }
            if (Array.isArray(live)) {
              for (const id of live) {
                if (typeof id !== "string") continue
                if (target === expectedRunningSubagents) observeRunning(id)
                else if (target === expectedShells) expectedShells.set(id, undefined)
                else expectedProcesses.add(id)
              }
            }
          }
          continue
        }
        if (part.type !== "tool" || part.state.status !== "completed") continue
        const meta = (part.state.metadata ?? {}) as Record<string, unknown>

        if (part.tool === "bash" || part.tool === "process") {
          // Refusals echo the requested options without touching a shell.
          if (meta.refused === true) continue
          if (typeof meta.stoppedPersistentShellID === "string") {
            expectedShells.delete(meta.stoppedPersistentShellID)
          } else if (part.tool === "bash") {
            const shellID = typeof meta.shell_id === "string" ? meta.shell_id.trim() : ""
            const processID = typeof meta.process_id === "string" ? meta.process_id.trim() : ""
            if (shellID) expectedShells.set(shellID, meta.commandID)
            else if (meta.background === true && processID && typeof meta.exit !== "number" && !shellTermination(meta)) {
              expectedProcesses.add(processID)
            }
          } else if (Array.isArray(meta.processes) && Array.isArray(meta.persistentShells)) {
            // A complete session listing can outlive the launches that preceded it.
            expectedProcesses.clear()
            expectedShells.clear()
            for (const process of meta.processes) {
              if (process?.status === "running" && typeof process.id === "string") expectedProcesses.add(process.id)
            }
            for (const shell of meta.persistentShells) {
              if (typeof shell?.shellID === "string") expectedShells.set(shell.shellID, shell.commandID)
            }
          } else {
            const snapshot = meta.snapshot as { id?: unknown; status?: unknown; commandID?: unknown } | undefined
            if (typeof snapshot?.id !== "string") continue
            if (snapshot.id.startsWith("shell:")) {
              // An exited command leaves its persistent shell idle.
              const id = snapshot.id.slice("shell:".length)
              if (snapshot.status === "stopped") expectedShells.delete(id)
              else if (snapshot.status === "running" || snapshot.status === "exited") expectedShells.set(id, snapshot.commandID)
            } else if (snapshot.status === "running") expectedProcesses.add(snapshot.id)
            else if (snapshot.status === "exited" || snapshot.status === "stopped") expectedProcesses.delete(snapshot.id)
          }
        } else if (part.tool === "delegate_agent") {
          // Only background launches return a live single-child receipt.
          if (typeof meta.childSessionID === "string") {
            if (meta.background === true) observeRunning(meta.childSessionID)
            else expectedRunningSubagents.delete(meta.childSessionID)
            continue
          }
          // The receipt names the children actually observed after argument
          // normalization and deduplication, including fully settled waits.
          const receipt = readSubagentReport(part.state.output, part.state.metadata)
          if (!receipt || !("subagents" in receipt)) continue
          if (meta.truncated === true && receipt.truncated !== true) continue
          // A retained observation can outlive the launch. Lists are bounded,
          // so only the children named by this receipt change state.
          for (const run of receipt.subagents) {
            if (typeof run?.sessionID !== "string") continue
            if (run.status === "running") observeRunning(run.sessionID)
            else if (run.status === "completed" || run.status === "error" || run.status === "aborted") {
              expectedRunningSubagents.delete(run.sessionID)
            }
          }
        }
      }
    }

    if (!hasCompactionSummary && !expectedProcesses.size && !expectedShells.size && !expectedRunningSubagents.size) return

    // Read a registry once, only if a handle needs reconciliation or a fold may
    // have hidden a launch. Unmatched observations are the lost handles.
    const unmentionedLiveProcesses: LiveEphemeralProcessSummary[] = []
    const unmentionedLiveShells: LiveEphemeralShellSummary[] = []
    const unmentionedLiveSubagents: LiveEphemeralSubagentSummary[] = []
    if (hasCompactionSummary || expectedProcesses.size) {
      for (const proc of input.liveProcesses) {
        if (!expectedProcesses.delete(proc.id) && hasCompactionSummary && proc.status === "running") {
          unmentionedLiveProcesses.push(proc)
        }
      }
    }
    if (hasCompactionSummary || expectedShells.size) {
      for (const shell of input.liveShells) {
        if (!expectedShells.delete(shell.shellID) && hasCompactionSummary) unmentionedLiveShells.push(shell)
      }
    }
    if (hasCompactionSummary || expectedRunningSubagents.size) {
      for (const run of input.resolveSubagents(expectedRunningSubagents)) {
        if (run.status === "aborted") {
          // The current interruption takes precedence over a prior handoff.
          deliveredHandoffs.delete(run.sessionID)
        } else if (!expectedRunningSubagents.delete(run.sessionID) && hasCompactionSummary && run.status === "running") {
          unmentionedLiveSubagents.push(run)
        }
      }
    }
    const lostProcesses = [...expectedProcesses].sort()
    const lostShells = [...expectedShells.keys()].sort()
    const lostSubagents = [...expectedRunningSubagents].filter(id => !deliveredHandoffs.has(id)).sort()

    if (
      lostProcesses.length === 0 &&
      lostShells.length === 0 &&
      lostSubagents.length === 0 &&
      unmentionedLiveProcesses.length === 0 &&
      unmentionedLiveShells.length === 0 &&
      unmentionedLiveSubagents.length === 0
    ) {
      return undefined
    }

    const snapshot = JSON.stringify({
      lostProcesses,
      lostShells,
      lostSubagents,
      unmentionedLiveProcesses: unmentionedLiveProcesses.map((p) => p.id).sort(),
      unmentionedLiveShells: unmentionedLiveShells.map((s) => s.shellID).sort(),
      unmentionedLiveSubagents: unmentionedLiveSubagents.map((s) => s.sessionID).sort(),
    })

    const lines: string[] = ["<ephemeral_handles_update>"]
    if (lostProcesses.length > 0 || lostShells.length > 0 || lostSubagents.length > 0) {
      lines.push(
        "In-memory runtime handles from earlier in this session are no longer active:",
      )
      if (lostProcesses.length > 0) {
        lines.push(`- Terminated background processes (do not poll via process): ${lostProcesses.join(", ")}`)
      }
      if (lostShells.length > 0) {
        lines.push(
          `- Closed persistent shells (re-calling bash with shell_id will start a fresh shell): ${lostShells
            .map((s) => `shell:${s}`)
            .join(", ")}`,
        )
      }
      if (lostSubagents.length > 0) {
        lines.push(
          `- Interrupted background subagent runs (call delegate_agent with action='list' or 'resume' if needed): ${lostSubagents.join(", ")}`,
        )
      }
    }
    if (
      unmentionedLiveProcesses.length > 0 ||
      unmentionedLiveShells.length > 0 ||
      unmentionedLiveSubagents.length > 0
    ) {
      lines.push("Active in-memory runtime handles still running in this session:")
      for (const proc of unmentionedLiveProcesses) {
        lines.push(`- Background process process_id=${proc.id}: ${sliceUtf16(proc.command, 0, 120)}`)
      }
      for (const sh of unmentionedLiveShells) {
        lines.push(
          `- Persistent shell shell_id=${sh.shellID} (cwd=${sh.cwd}, busy=${sh.busy}, commands=${sh.commandCount})`,
        )
      }
      for (const sub of unmentionedLiveSubagents) {
        lines.push(`- Managed subagent session_id=${sub.sessionID} (agent=${sub.agent}, status=${sub.status})`)
      }
    }
    lines.push("</ephemeral_handles_update>")

    return {
      snapshot,
      text: lines.join("\n"),
    }
  }
}
