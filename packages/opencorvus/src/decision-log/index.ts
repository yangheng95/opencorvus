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
  /** Append a decision entry. Safe to call concurrently. */
  append(entry: { goalID?: string; phase: string; key: string; value: string; reason: string }): void
  /** Read all decisions for this task, ordered by creation time. */
  read(): DecisionEntry[]
  /** Chronological decision summary for the architect. */
  toPromptSection(): string
  /**
   * Render the COMPLETE decision log as a phase-sectioned markdown document —
   * no value cap, no entry limit, every field (key/value/reason/goal/time).
   * This is the body `DecisionLogBundle` materializes under
   * `.opencorvus/.r/tasks/<task-id>/decision-log.md` so a shell/worktree agent can read the full
   * WHY behind any decision the truncated inline `toPromptSection` summary
   * elided. The SQLite `decision_log` table stays the single source of truth;
   * this is a regenerated, read-only projection. "" when the log is empty.
   */
  toFullDocument(): string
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

/**
 * Default per-entry `value` cap applied when rendering to prompt text. The
 * decision_log row retains the full value — this cap governs prompt text
 * only. Picked to fit a typical interface-contract paragraph; callers with
 * a larger budget pass `valueCap` explicitly.
 */
const DEFAULT_ENTRY_VALUE_CAP = 600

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
  // Point the reading agent at an actionable surface. The decision_log SQLite
  // row is not reachable by an LLM/shell agent; the full untruncated body is
  // materialized to the task-scoped DecisionLogBundle projection.
  return `${prefix}… [+${omitted} chars truncated; full body in the task-scoped decision-log bundle]`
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
      const id = Identifier.ascending("decision_log")
      const now = Date.now()
      const value = redactInlinePayloads(entry.value)
      const reason = redactInlinePayloads(entry.reason)
      Database.use((db) =>
        db
          .insert(DecisionLogTable)
          .values({
            id,
            task_id: taskID,
            goal_id: entry.goalID ?? null,
            phase: entry.phase,
            key: entry.key,
            value,
            reason,
            time_created: now,
          })
          .run(),
      )
      log.info("decision logged", { taskID, key: entry.key, value, phase: entry.phase })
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

    toPromptSection() {
      const entries = this.read()
      if (!entries.length) return ""
      const lines = entries.map(entry => renderDecisionLine(entry, DEFAULT_ENTRY_VALUE_CAP))
      return `## Decision Log (${entries.length} entries)\n\n${lines.join("\n")}`
    },

    toFullDocument(): string {
      const all = this.read()
      if (all.length === 0) return ""
      // Group by phase, preserving first-seen phase order and (since read()
      // is ascending by time_created) time order within each phase.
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
          // Reuse the shared per-entry value primitive with NO cap: a
          // contract-IR value still renders readably, but nothing is
          // truncated (Number.POSITIVE_INFINITY ≥ any value length).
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
    },
  }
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
