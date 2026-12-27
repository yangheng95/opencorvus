/**
 * Decision Log — shared context for all agents.
 *
 * Design:
 * - Append-only: multiple agents can append concurrently (safe).
 * - Scoped per task_id: Task 2 does not read Task 1's decisions.
 * - Injected via constructor into each agent (not global singleton).
 * - Carries WHY (reason), not just WHAT (value).
 *
 * Producers:
 * 1. Requirements Agent seeds: runtime, stack, frontend, test framework.
 * 2. Task workers append discovered API contracts, DB paths, and test commands;
 *    entries may cite one exact Delivery Slice revision as their subject.
 * 3. Subsequent Task workers read the applicable decisions to avoid re-discovery.
 */

import { Database, eq, and, desc, inArray, ne, sql } from "@/storage/db"
import { DecisionLogTable } from "./schema"
import { Identifier } from "@/id/id"
import { Log } from "@/util/log"
import { sliceUtf16 } from "@/util/utf8"
import { ContractIRSchema, renderContractIR } from "@/architect/contract-ir"
import { redactInlinePayloads } from "@/util/inline-base64"

const log = Log.create({ service: "decision-log" })

export interface DecisionEntry {
  id: string
  taskID: string
  goalID: string | null
  phase: string
  key: string
  value: string
  reason: string
  timeCreated: number
}

export interface DecisionLog {
  /** Append a decision entry. Safe to call concurrently. When occurrenceKey is supplied, exact replay returns the stored entry idempotently. */
  append(entry: { goalID?: string; phase: string; key: string; value: string; reason: string; occurrenceKey?: string }): DecisionEntry
  /** Read all decisions for this task, ordered by creation time. */
  read(): DecisionEntry[]
}

export function deleteDecisionLogsForTasks(taskIDs: string[], db?: Database.TxOrDb): void {
  if (taskIDs.length === 0) return
  const write = (target: Database.TxOrDb) =>
    target.delete(DecisionLogTable).where(inArray(DecisionLogTable.task_id, taskIDs)).run()
  if (db) {
    write(db)
    return
  }
  Database.use(write)
}

export const DECISION_LOG_PROMPT_CHAR_LIMIT = 5_500
export const DECISION_LOG_PROMPT_LIMIT = 20

/** Include the cursor entry so a long value can resume inside its rendered line.
 * Keep one more row to identify the next page even at the entry limit. */
export function decisionContextWindow(taskID: string, fromID?: string): DecisionEntry[] {
  const entry = DecisionLogTable
  return Database.use(db => db
    .select()
    .from(entry)
    .where(and(
      eq(entry.task_id, taskID),
      ne(entry.phase, "review"),
      fromID === undefined ? undefined : sql`(${entry.time_created}, ${entry.id}) <= (
        SELECT time_created, id FROM decision_log WHERE task_id = ${taskID} AND id = ${fromID}
      )`,
    ))
    .orderBy(desc(entry.time_created), desc(entry.id))
    .limit(DECISION_LOG_PROMPT_LIMIT + 1)
    .all()
    .map(rowToEntry))
}

export function renderDecisionLine(entry: DecisionEntry, valueCap = Number.POSITIVE_INFINITY): string {
  const value = capEntryValue(entry.value, valueCap)
  const reason = redactInlinePayloads(entry.reason)
  return `- **${entry.key}**: ${value}${reason ? ` (${reason})` : ""}${entry.goalID ? ` [goal:${entry.goalID.slice(-8)}]` : ""}`
}

function capEntryValue(value: string, cap: number): string {
  const safeValue = redactInlinePayloads(value)
  const rendered = renderContractIRValue(safeValue) ?? safeValue
  if (rendered.length <= cap) return rendered
  const prefix = sliceUtf16(rendered, 0, cap)
  const omitted = rendered.length - prefix.length
  return `${prefix}… [+${omitted} chars truncated]`
}

function renderContractIRValue(value: string): string | undefined {
  try {
    const parsed = ContractIRSchema.safeParse(JSON.parse(value))
    if (!parsed.success) return undefined
    return renderContractIR(parsed.data)
  } catch {
    return undefined
  }
}

/**
 * Create a DecisionLog instance scoped to a specific task.
 * Inject this into agents — do not use as a global singleton.
 */
export function createDecisionLog(taskID: string): DecisionLog {
  return {
    append(entry) {
      const key = entry.key.trim()
      if (!key) {
        throw new Error("DecisionLog.append requires a non-blank key")
      }
      if (!entry.value.trim()) {
        throw new Error("DecisionLog.append requires a non-blank value")
      }
      if (!entry.reason.trim()) {
        throw new Error("DecisionLog.append requires a non-blank reason")
      }
      let occurrenceKey: string | undefined
      if (entry.occurrenceKey !== undefined) {
        occurrenceKey = entry.occurrenceKey.trim()
        if (!occurrenceKey) {
          throw new Error("DecisionLog.append occurrenceKey must be non-blank when provided")
        }
      }
      const id = occurrenceKey
        ? Identifier.deterministic("decision_log", `opencorvus.decision-log.v1\0${taskID}\0${occurrenceKey}`)
        : Identifier.ascending("decision_log")
      const now = Date.now()
      const value = redactInlinePayloads(entry.value)
      const reason = redactInlinePayloads(entry.reason)
      const goalID = entry.goalID ?? null
      const row = Database.immediateTransaction((db) => {
        const task = db.all<{ id: string }>(sql`SELECT id FROM engine_task WHERE id = ${taskID} LIMIT 1`)[0]
        if (!task) {
          throw new Error(`DecisionLog.append references missing Task ${taskID}`)
        }
        if (entry.goalID !== undefined) {
          const goal = db.all<{ id: string; task_id: string }>(
            sql`SELECT id, task_id FROM engine_goal WHERE id = ${entry.goalID} LIMIT 1`,
          )[0]
          if (!goal) {
            throw new Error(`DecisionLog.append references missing Goal ${entry.goalID}`)
          }
          if (goal.task_id !== taskID) {
            throw new Error(`DecisionLog.append Goal ${entry.goalID} belongs to Task ${goal.task_id}, not Task ${taskID}`)
          }
        }
        if (occurrenceKey) {
          const existing = db.select().from(DecisionLogTable).where(eq(DecisionLogTable.id, id)).get()
          if (existing) {
            if (
              existing.task_id !== taskID ||
              existing.goal_id !== goalID ||
              existing.phase !== entry.phase ||
              existing.key !== entry.key ||
              existing.value !== value ||
              existing.reason !== reason
            ) {
              throw new Error(`DecisionLog.append occurrence ${occurrenceKey} has conflicting payload`)
            }
            return existing
          }
        }
        return db
          .insert(DecisionLogTable)
          .values({
            id,
            task_id: taskID,
            goal_id: goalID,
            phase: entry.phase,
            key: entry.key,
            value,
            reason,
            time_created: now,
          })
          .returning()
          .get()
      })
      log.info("decision logged", { taskID, key: entry.key, value, phase: entry.phase })
      return rowToEntry(row)
    },

    read(): DecisionEntry[] {
      return Database.use((db) =>
        db
          .select()
          .from(DecisionLogTable)
          .where(eq(DecisionLogTable.task_id, taskID))
          .orderBy(DecisionLogTable.time_created, DecisionLogTable.id)
          .all(),
      ).map(rowToEntry)
    },
  }
}

/** Full task document in first-seen phase order and chronological order within each phase. */
export function renderDecisionDocument(all: readonly DecisionEntry[]): string {
  if (all.length === 0) return ""
  const byPhase = new Map<string, DecisionEntry[]>()
  for (const e of all) {
    const bucket = byPhase.get(e.phase)
    if (bucket) bucket.push(e)
    else byPhase.set(e.phase, [e])
  }
  const lines: string[] = [
    "# Decision Log (complete)",
    "",
    "Materialized projection of this task's `decision_log` table. The " +
      "SQLite table is the source of truth; this file is regenerated and " +
      "read-only. Every entry carries WHY, not just WHAT.",
  ]
  for (const [phase, entries] of byPhase) {
    lines.push("", `## Phase: ${phase} (${entries.length})`)
    for (const e of entries) {
      const value = capEntryValue(e.value, Number.POSITIVE_INFINITY)
      lines.push("", `### ${e.key}`, value)
      const reason = redactInlinePayloads(e.reason)
      if (reason) lines.push(`_Why: ${reason}_`)
      const meta = [new Date(e.timeCreated).toISOString()]
      if (e.goalID) meta.push(`goal:${e.goalID}`)
      lines.push(`<sub>${meta.join(" · ")}</sub>`)
    }
  }
  return lines.join("\n")
}

function rowToEntry(row: typeof DecisionLogTable.$inferSelect): DecisionEntry {
  return {
    id: row.id,
    taskID: row.task_id,
    goalID: row.goal_id ?? null,
    phase: row.phase,
    key: row.key,
    value: row.value,
    reason: row.reason,
    timeCreated: row.time_created,
  }
}

export { DecisionLogTable } from "./schema"
