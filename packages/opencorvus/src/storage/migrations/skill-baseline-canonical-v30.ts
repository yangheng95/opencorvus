import type { Database as SQLite } from "bun:sqlite"
import { z } from "zod"
import { queryAllFinalized } from "../sqlite-statement"

export class SkillBaselineIntegrityError extends Error {
  override readonly name = "SkillBaselineIntegrityError"
}

export const skillBaselineKind = "skill_surface_baseline"
const name = z.string().min(1)
const canonical = z.object({
  control_kind: z.literal(skillBaselineKind),
  agent: name,
  tool_id: name,
  baseline_entries: z.array(z.object({ name, description: z.string() }).strict()),
  stable_section: z.string().optional(),
}).passthrough()

export function readCanonicalBaseline(payload: Record<string, unknown>, refID: string) {
  const result = canonical.safeParse(payload)
  if (!result.success || "baseline_names" in payload || refID !== `${result.data.agent}:${result.data.tool_id}`) {
    throw new SkillBaselineIntegrityError(`Invalid skill surface baseline for ${refID}`)
  }
  return result.data
}

// Only persisted pre-v30 rows and historical rollout imports enter this boundary.
export function convertHistoricalBaseline(payload: Record<string, unknown>, refID: string) {
  const { baseline_names: names, ...rest } = payload
  if (!("baseline_entries" in rest)) {
    const legacy = z.array(name).safeParse(names)
    if (!legacy.success) throw new SkillBaselineIntegrityError(`Invalid legacy skill names for ${refID}`)
    rest.baseline_entries = legacy.data.map(name => ({ name, description: "" }))
  }
  return readCanonicalBaseline(rest, refID)
}

export function migrateSkillBaselineV30(sqlite: SQLite) {
  if (!sqlite.inTransaction) throw new Error("Skill baseline migration requires the schema writer transaction")
  const [trigger] = queryAllFinalized<{ sql: string }>(sqlite,
    "SELECT sql FROM sqlite_schema WHERE type='trigger' AND tbl_name='session_event' AND name='session_event_no_update'")
  if (!trigger?.sql) throw new SkillBaselineIntegrityError("Missing immutable session_event trigger")
  sqlite.exec("DROP TRIGGER session_event_no_update")
  const select = sqlite.prepare<{ rowid: string; session_id: string; seq: number; ref_id: string; payload: string }, [string]>(
    `SELECT CAST(rowid AS TEXT) AS rowid, session_id, seq, ref_id, payload FROM session_event
     WHERE session_event.rowid >= CAST(? AS INTEGER) AND kind='session_control'
       AND json_extract(payload,'$.control_kind')='skill_surface_baseline' ORDER BY session_event.rowid LIMIT 128`)
  const update = sqlite.prepare("UPDATE session_event SET payload=? WHERE rowid=?")
  try {
    // SQLite rowids span signed 64 bits. Bind their decimal form without rounding.
    let cursor = -(1n << 63n)
    while (true) {
      const page = select.all(cursor.toString())
      if (!page.length) break
      for (const row of page) {
        const original = JSON.parse(row.payload)
        const payload = convertHistoricalBaseline(original, row.ref_id)
        if ("baseline_names" in original) {
          if ("baseline_entries" in original &&
              JSON.stringify(original.baseline_names) !== JSON.stringify(payload.baseline_entries.map(entry => entry.name))) {
            console.warn("OCV2 v30 retained structured skill delivery over conflicting names", row.session_id, row.seq)
          }
          update.run(JSON.stringify(payload), row.rowid)
        }
        cursor = BigInt(row.rowid) + 1n
      }
      if (page.length < 128 || cursor >= (1n << 63n)) break
    }
  } finally {
    select.finalize()
    update.finalize()
  }
  sqlite.exec(trigger.sql)
}
