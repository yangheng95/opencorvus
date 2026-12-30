import { convertHistoricalBaseline, readCanonicalBaseline, skillBaselineKind } from "@/storage/migrations/skill-baseline-canonical-v30"
import { subscribeExternalDatabaseWake as subscribeDatabaseWake } from "./external-database-wake"
import z from "zod"
import { Database, and, asc, desc, eq, getColumns, gt, inArray, lte, sql, type SQL } from "@/storage/db"
import { SessionEventTable, SessionTable, type SessionEventKind } from "./session.sql"
import { invalidRollout, packRolloutResources, readRolloutArtifacts, RolloutImportError } from "./rollout-resources"
import { packRolloutOutputs } from "./rollout-outputs"
import * as metrics from "./event-log-scorecard"
import { ToolContextPruning } from "./tool-context-pruning"
import { findDuplicateJsonObjectKey } from "@/util/json-duplicate-key"
import { Log } from "@/util/log"
import { assertSessionDeletionAdmissionInTransaction } from "./deletion-cleanup"
import {
  SessionEventKindSchema,
  SessionEventRolloutLineSchema,
  type SessionEventRolloutLine,
  ROLLOUT_HYDRATION_KEY,
  buildRolloutHydrationMessages,
  emptyRolloutProject,
  insertRolloutMessages,
  prepareRolloutImport,
} from "./rollout-hydration"
export {
  SessionEventRolloutLineSchema,
  type RolloutHydrationMessage,
} from "./rollout-hydration"

export const SESSION_GENOME_PIN_CONTROL_KIND = "genome_pin" as const

export function sessionGenomePinRefID(sessionID: string): string {
  return `genome-pin:${sessionID}`
}

const log = Log.create({ service: "session.event-log" })

const SessionEventRecordSchema = z
  .object({
    session_id: z.string().min(1),
    seq: z.number().int().positive(),
    kind: SessionEventKindSchema,
    ref_id: z.string().min(1),
    payload: z.record(z.string(), z.unknown()),
    time_created: z.number().int(),
  })
  .strict()

export type SessionEventRecord = z.infer<typeof SessionEventRecordSchema>

export {
  REPEAT_CALL_GUARD_METADATA_KEY,
  parseRepeatCallGuardTelemetry,
  type RepeatCallGuardTelemetry,
} from "./event-log-scorecard"

interface AppendSessionEventInput {
  readonly sessionID: string
  readonly kind: SessionEventKind
  readonly refID: string
  readonly payload: Record<string, unknown>
  readonly timeCreated?: number
}

type WakeListener = (batch: readonly Readonly<Pick<SessionEventRecord, "seq" | "kind">>[]) => void
const wakeWaiters = new Map<string, Set<WakeListener>>()

function notifyWake(sessionID: string, batch: readonly SessionEventRecord[]): void {
  const listeners = wakeWaiters.get(sessionID)
  if (!listeners || listeners.size === 0) return
  for (const listener of [...listeners]) {
    try {
      listener(batch)
    } catch (error) {
      log.warn("session event-log wake listener failed", {
        sessionID,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
}


export namespace SessionEventLog {
  export const ImportError = RolloutImportError

  /**
   * Appends one immutable event with strictly monotonic `(session_id, seq)`
   * inside the caller's active SQLite write transaction and registers a
   * post-commit in-process wake notification.
   */
  export function appendInTransaction(
    db: Database.TxOrDb,
    input: AppendSessionEventInput,
  ): SessionEventRecord {
    return appendBatchInTransaction(db, input.sessionID, [input])[0]!
  }

  const EVENT_BATCH_SIZE = 100

  /** Allocate one contiguous sequence under the writer lock. Wake readers after the whole batch commits. */
  export function appendBatchInTransaction(
    db: Database.TxOrDb,
    sessionID: string,
    events: readonly Omit<AppendSessionEventInput, "sessionID">[],
  ): SessionEventRecord[] {
    if (!events.length) return []
    let seq = latestSeq(sessionID)
    const rows = events.map(event => ({
      session_id: sessionID,
      seq: ++seq,
      kind: event.kind,
      ref_id: event.refID,
      payload: event.kind === "session_control" && event.payload.control_kind === skillBaselineKind
        ? readCanonicalBaseline(event.payload, event.refID) : event.payload,
      time_created: event.timeCreated ?? Date.now(),
    }))
    for (let index = 0; index < rows.length; index += EVENT_BATCH_SIZE) {
      db.insert(SessionEventTable).values(rows.slice(index, index + EVENT_BATCH_SIZE)).run()
    }
    Database.effect(() => notifyWake(sessionID, rows))
    return rows
  }

  export function append(input: AppendSessionEventInput): SessionEventRecord {
    return Database.immediateTransaction((db) => appendInTransaction(db, input))
  }

  export function latestSeq(sessionID: string, kind?: SessionEventKind): number {
    return Database.use((db) => {
      const row = db
        .select({ seq: SessionEventTable.seq })
        .from(SessionEventTable)
        .where(and(
          eq(SessionEventTable.session_id, sessionID),
          kind === undefined ? undefined : eq(SessionEventTable.kind, kind),
        ))
        .orderBy(desc(SessionEventTable.seq))
        .limit(1)
        .get()
      return row?.seq ?? 0
    })
  }

  type EventFilter = {
    kinds?: readonly SessionEventKind[]
    controlKind?: string
    refID?: string
    newestFirst?: boolean
    limit?: number
    omitPayloadFields?: readonly string[]
  }

  function readEvents(db: Database.TxOrDb, conditions: SQL[], filter: EventFilter): SessionEventRecord[] {
    if (filter.kinds?.length) conditions.push(inArray(SessionEventTable.kind, [...filter.kinds]))
    if (filter.refID !== undefined) conditions.push(eq(SessionEventTable.ref_id, filter.refID))
    if (filter.controlKind !== undefined) {
      conditions.push(eq(sql`json_extract(${SessionEventTable.payload}, '$.control_kind')`, filter.controlKind))
    }
    const order = filter.newestFirst ? desc(SessionEventTable.seq) : asc(SessionEventTable.seq)
    const paths = filter.omitPayloadFields?.map(field => sql`${"$." + field}`)
    const payload = paths?.length
      ? sql`json_remove(${SessionEventTable.payload}, ${sql.join(paths, sql`, `)})`.mapWith(SessionEventTable.payload)
      : SessionEventTable.payload
    const query = db.select({ ...getColumns(SessionEventTable), payload })
      .from(SessionEventTable).where(and(...conditions)).orderBy(order)
    return filter.limit === undefined ? query.all() : query.limit(filter.limit).all()
  }

  export function list(
    sessionID: string,
    options: EventFilter & { afterSeq?: number; throughSeq?: number } = {},
  ): SessionEventRecord[] {
    return Database.use((db) => {
      const conditions = [eq(SessionEventTable.session_id, sessionID)]
      if (options.afterSeq !== undefined) conditions.push(gt(SessionEventTable.seq, options.afterSeq))
      if (options.throughSeq !== undefined) conditions.push(lte(SessionEventTable.seq, options.throughSeq))
      return readEvents(db, conditions, options)
    })
  }

  /** The boundary and matching events must share one SQLite statement snapshot. */
  export function listAfterLatestKind(
    sessionID: string,
    options: EventFilter & { checkpointKind: SessionEventKind },
  ): SessionEventRecord[] {
    return Database.use((db) => {
      const session = eq(SessionEventTable.session_id, sessionID)
      const checkpoint = db
        .select({ seq: sql<number>`coalesce(max(${SessionEventTable.seq}), 0)` })
        .from(SessionEventTable)
        .where(and(session, eq(SessionEventTable.kind, options.checkpointKind)))
      const conditions = [session, gt(SessionEventTable.seq, checkpoint)]
      return readEvents(db, conditions, options)
    })
  }

  /** Exports a Session's ordered append-only event log (with self-contained message hydration) as JSONL Rollout text. */
  export async function exportJsonl(sessionID: string): Promise<string> {
    const snapshot = Database.transaction((db) => {
      const events = readEvents(db, [eq(SessionEventTable.session_id, sessionID)], {})
      if (!events.length) return
      const { projectID } = db.select({ projectID: SessionTable.project_id }).from(SessionTable)
        .where(eq(SessionTable.id, sessionID)).get()!
      const messages = buildRolloutHydrationMessages(db, sessionID)
      return { events, messages, projectID, artifacts: readRolloutArtifacts(db, sessionID, projectID, messages) }
    })
    if (!snapshot) return ""
    const { events, messages, projectID, artifacts } = snapshot
    const resources = messages.length
      ? await packRolloutResources(projectID, messages, artifacts)
      : { artifacts: [], files: [] }
    const outputs = messages.length ? await packRolloutOutputs(projectID, sessionID, messages) : []
    events[0]!.payload = {
      ...events[0]!.payload,
      [ROLLOUT_HYDRATION_KEY]: { version: 4, event_count: events.length, messages, resources, outputs },
    }
    return events.map((event) => JSON.stringify({ version: 1, ...event })).join("\n")
  }

  /** Parses and validates JSONL Rollout text line by line. */
  export function parseJsonl(jsonl: string): SessionEventRolloutLine[] {
    const trimmed = jsonl.trim()
    if (!trimmed) return []
    const lines = trimmed.split(/\r?\n/)
    const parsed: SessionEventRolloutLine[] = []
    for (let index = 0; index < lines.length; index++) {
      const raw = lines[index]!.trim()
      if (!raw) continue
      const duplicateKey = findDuplicateJsonObjectKey(raw)
      if (duplicateKey !== undefined) {
        invalidRollout(`Duplicate JSON object key at "${duplicateKey}" on line ${index + 1}`)
      }
      let json: unknown
      try {
        json = JSON.parse(raw)
      } catch (error) {
        throw new Error(
          `Invalid JSONL rollout on line ${index + 1}: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
      const result = SessionEventRolloutLineSchema.safeParse(json)
      if (!result.success) {
        throw new Error(`Invalid session_event rollout schema on line ${index + 1}: ${result.error.message}`)
      }
      parsed.push(result.data)
    }
    return parsed
  }

  /** Imports validated JSONL Rollout lines (and hydrates self-contained message bundles when present) into `targetSessionID` atomically. */
  export async function importJsonl(targetSessionID: string, jsonl: string): Promise<SessionEventRecord[]> {
    const lines = parseJsonl(jsonl)
    if (lines.length === 0) return []
    const prepared = await prepareRolloutImport(targetSessionID, lines)
    let imported: SessionEventRecord[] = []
    await prepared.commitAttachments((publishAttachments) => {
      imported = Database.immediateTransaction((db) => {
        assertSessionDeletionAdmissionInTransaction(db, targetSessionID)
        if (emptyRolloutProject(db, targetSessionID) !== prepared.projectID) invalidRollout("Target project changed")
        insertRolloutMessages(db, prepared)
        const { msgIdMap, partIdMap } = prepared
        const events = lines.map((line) => {
          let cleanPayload = line.payload
          if (ROLLOUT_HYDRATION_KEY in cleanPayload || msgIdMap.size > 0 || partIdMap.size > 0) {
            const { [ROLLOUT_HYDRATION_KEY]: _stripped, ...rest } = cleanPayload
            const rebind = (field: string, ids: Map<string, string>) => {
              const id = rest[field]
              if (typeof id === "string" && ids.has(id)) rest[field] = ids.get(id)!
            }
            rebind("message_id", msgIdMap)
            rebind("part_id", partIdMap)
            if (line.kind === "assistant_turn") rebind("parent_id", msgIdMap)
            if (line.kind === "tool_result") rebind("outcome_id", partIdMap)
            if (line.kind === "compaction_checkpoint") {
              rebind("anchor_id", msgIdMap)
              rebind("tail_start_id", msgIdMap)
            }
            if (msgIdMap.size && line.kind === "session_control" && rest.control_kind === ToolContextPruning.CONTROL_KIND) {
              rest.receipts = Object.fromEntries(ToolContextPruning.copiedReceipts(rest.receipts, msgIdMap, partIdMap))
            }
            cleanPayload = rest
          }
          let remappedRefID = msgIdMap.get(line.ref_id) ?? partIdMap.get(line.ref_id) ?? line.ref_id
          if (
            line.kind === "session_control" &&
            (cleanPayload.control_kind === SESSION_GENOME_PIN_CONTROL_KIND ||
              line.ref_id === sessionGenomePinRefID(line.session_id))
          ) {
            remappedRefID = sessionGenomePinRefID(targetSessionID)
          }
          if (line.kind === "session_control" && cleanPayload.control_kind === skillBaselineKind) {
            cleanPayload = convertHistoricalBaseline(cleanPayload, remappedRefID)
          }
          return { kind: line.kind, refID: remappedRefID, payload: cleanPayload, timeCreated: line.time_created }
        })
        const appended = appendBatchInTransaction(db, targetSessionID, events)
        publishAttachments()
        return appended
      })
    })
    return imported
  }

  export const readSummary = metrics.readSummary
  export const projectSummary = metrics.projectSummary
  export const projectTimeline = metrics.projectTimeline
  export const evaluateHarnessScorecard = metrics.evaluateHarnessScorecard
  export const formatHarnessScorecard = metrics.formatHarnessScorecard

  /** Subscribes to same-process post-commit event-log appends for one Session. */
  export function subscribeWake(sessionID: string, listener: WakeListener): () => void {
    let listeners = wakeWaiters.get(sessionID)
    if (!listeners) {
      listeners = new Set()
      wakeWaiters.set(sessionID, listeners)
    }
    listeners.add(listener)
    return () => {
      const current = wakeWaiters.get(sessionID)
      current?.delete(listener)
      if (current?.size === 0) wakeWaiters.delete(sessionID)
    }
  }

  export function subscribeExternalDatabaseWake(listener: () => void): () => void {
    return subscribeDatabaseWake(listener)
  }
}
