import { createHash } from "node:crypto"
import { Database, and, desc, eq, sql } from "@/storage/db"
import { isNotNull } from "drizzle-orm"
import { RsiFrictionEventTable } from "./rsi.sql"
import { RsiFrictionClusterSchema, type RsiFrictionCluster, type RsiFrictionKind } from "./types"

export interface Outcome {
  seq: number
  part: string
  tool: string
  target: string
  result: string
  ok: boolean
  verification?: "accepted" | "rejected"
  change?: "assistant" | "user" | "unknown"
  bundle?: string
  files?: string[]
}
export interface CacheSample {
  key: string
  at: number
  ratio: number
  prefix: number
  catalog: string
}
export namespace FrictionCollector {
  export const cacheWindowMs = 14 * 86_400_000

  export function cacheRegression(samples: CacheSample[]) {
    if (!samples.length) return
    const latest = samples.reduce((a, b) => (b.at >= a.at ? b : a))
    const group = samples
      .filter((s) => s.key === latest.key && s.at <= latest.at && latest.at - s.at <= cacheWindowMs)
      .sort((a, b) => a.at - b.at)
    const stableRows = group.slice(0, -3)
    if (stableRows.length < 30) return
    const recentRows = group.slice(-3)
    function median(values: number[]) {
      const sorted = values.toSorted((a, b) => a - b),
        i = Math.floor(sorted.length / 2)
      return (sorted[i]! + sorted[sorted.length - 1 - i]!) / 2
    }
    const center = median(stableRows.map((x) => x.ratio))
    const mad = median(stableRows.map((x) => Math.abs(x.ratio - center)))
    const robustSigma = 1.4826 * mad
    const baselinePrefix = median(stableRows.map((x) => x.prefix))
    // Ratios are in [0,1]. Subtraction can round an exact 15-point drop down.
    if (
      recentRows.every(
        (x) => center - x.ratio >= 0.15 - Number.EPSILON && center - x.ratio > 3 * robustSigma + Number.EPSILON,
      )
    )
      return {
        center,
        mad,
        robustSigma,
        samples: stableRows.length,
        actual: latest.ratio,
        prefixDelta: latest.prefix - baselinePrefix,
        catalog: latest.catalog,
      }
  }
  export function habitSignal(exhausted: boolean, completed: boolean): RsiFrictionKind | undefined {
    if (exhausted) return "unresolved_quality"
    if (completed) return "verifier_rejection_recovery"
  }

  export function signals(rows: Outcome[]) {
    const signals: { kind: RsiFrictionKind; target: string; parts: string[] }[] = []
    const repeats = new Map<string, Outcome[]>(),
      failures = new Map<string, Outcome[]>()
    const rejected = new Map<string, Outcome>()
    const edits: Outcome[] = []
    for (const row of rows) {
      const emit = (kind: RsiFrictionKind, prior: Outcome[]) =>
        signals.push({ kind, target: row.target, parts: [...prior.map((x) => x.part), row.part] })
      const key = row.tool + ":" + row.target
      if (row.change) {
        repeats.clear()
        if (row.change === "unknown") emit("unattributed_edit", [])
        edits.push(row)
      }
      if (row.verification === "accepted") {
        const prior = rejected.get(key)
        if (prior) {
          const changes = edits.filter((e) => e.seq > prior.seq && e.change === "assistant" && e.files?.length)
          if (changes.length) emit("verified_error_recovery", [prior, ...changes])
          if (prior.verification === "rejected") emit("verifier_rejection_recovery", [prior])
          rejected.delete(key)
        }
        const lastEdit = edits.at(-1)
        if (lastEdit?.change === "user") emit("post_edit_correction", [lastEdit])
      }
      if (!row.ok || row.verification === "rejected") {
        rejected.set(key, row)
        if (row.bundle) {
          const id = row.bundle + ":" + key
          const errors = failures.get(id) ?? []
          if (errors.length === 1) emit("skill_contract_failure", errors)
          failures.set(id, [...errors, row])
        }
      }
      if (!row.change && row.result) {
        const signature = key + ":" + row.result
        const same = repeats.get(signature) ?? []
        if (same.length === 2) emit("repeat_execution", same)
        repeats.set(signature, [...same, row])
      }
    }
    return signals
  }
  /** Only the optimistic editor commit can identify the overwritten bytes.
   * A checkpoint match must name one delivery and its accepted result. */
  export async function editorCommit(input: { projectID: string; file: string; previous: string; revision: string }) {
    const { FileCheckpoints } = await import("@/snapshot/checkpoint")
    const { sha256 } = await import("@/snapshot/rewind-target")
    const { Filesystem } = await import("@/util/filesystem")
    const observations = Database.use((db) =>
      db.all<{ occurrenceID: string; sessionID: string; messageID: string; accepted: number }>(sql`
      SELECT DISTINCT o.idem occurrenceID,s.id sessionID,m.id messageID,json_array_length(o.result,'$.verified') accepted
      FROM session s JOIN session_event e ON s.id=e.session_id AND e.kind='tool_result'
      JOIN message m ON m.id=json_extract(e.payload,'$.message_id') AND m.session_id=s.id
      JOIN rsi_operation o ON o.kind='observe' AND o.scope_key='project:'||s.project_id AND json_extract(o.request,'$.sessionID')=s.id
      AND e.seq BETWEEN json_extract(o.result,'$.from_seq') AND json_extract(o.result,'$.through_seq')
      WHERE s.project_id=${input.projectID} AND json_extract(e.payload,'$.tool') IN ('edit','write','apply_patch')
      AND json_extract(e.payload,'$.outcome')='completed'`),
    )
    const matches: typeof observations = []
    const hash = sha256(Buffer.from(input.previous))
    const groups = new Map<string, Set<string>>()
    for (const row of observations) {
      const ids = groups.get(row.sessionID) ?? new Set<string>()
      ids.add(row.messageID)
      groups.set(row.sessionID, ids)
    }
    for (const [sessionID, ids] of groups) {
      for (const checkpoint of await FileCheckpoints.forMessages(sessionID, ids)) {
        if (
          checkpoint.files.some(
            (f) =>
              Filesystem.normalizeForCompare(f.filePath) === Filesystem.normalizeForCompare(input.file) &&
              f.afterHash === hash,
          )
        ) {
          for (const row of observations)
            if (row.sessionID === sessionID && row.messageID === checkpoint.messageID) matches.push(row)
        }
      }
    }
    if (!matches.length) return
    Database.immediateTransaction((db) => {
      for (const row of matches) {
        const kind = matches.length === 1 && row.accepted > 0 ? "post_edit_correction" : "unattributed_edit"
        append(db, { ...row, projectID: input.projectID }, kind, input.file, {
          messageID: row.messageID,
          revision: input.revision,
        })
      }
    })
  }
  export function append(
    db: Database.TxOrDb,
    scope: { sessionID: string; projectID: string; occurrenceID: string },
    kind: RsiFrictionKind,
    target: string,
    evidence: Record<string, unknown>,
  ) {
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([kind, target]))
      .digest("hex")
    db.insert(RsiFrictionEventTable)
      .values({
        id: crypto.randomUUID(),
        project_id: scope.projectID,
        session_id: scope.sessionID,
        occurrence_id: scope.occurrenceID,
        kind,
        fingerprint,
        severity: kind === "unattributed_edit" ? "low" : kind === "repeat_execution" ? "medium" : "high",
        summary: kind,
        evidence,
      })
      .onConflictDoNothing()
      .run()
  }
  export function listFrictionClusters(input?: { projectID?: string | null; limit?: number }): RsiFrictionCluster[] {
    const limit = Math.min(Math.max(input?.limit ?? 15, 1), 50)
    return Database.use((db) => {
      const rows = input?.projectID
        ? db
            .select({
              fingerprint: RsiFrictionEventTable.fingerprint,
              kind: RsiFrictionEventTable.kind,
              severity: RsiFrictionEventTable.severity,
              summary: RsiFrictionEventTable.summary,
              occurrences: sql<number>`count(*)`,
              projectCount: sql<number>`count(distinct ${RsiFrictionEventTable.project_id})`,
              latestAt: sql<number>`max(${RsiFrictionEventTable.time_created})`,
            })
            .from(RsiFrictionEventTable)
            .where(
              and(
                eq(RsiFrictionEventTable.project_id, input.projectID),
                isNotNull(RsiFrictionEventTable.occurrence_id),
              ),
            )
            .groupBy(RsiFrictionEventTable.fingerprint)
            .orderBy(desc(sql`count(*)`), desc(sql`max(${RsiFrictionEventTable.time_created})`))
            .limit(limit)
            .all()
        : db
            .select({
              fingerprint: RsiFrictionEventTable.fingerprint,
              kind: RsiFrictionEventTable.kind,
              severity: RsiFrictionEventTable.severity,
              summary: RsiFrictionEventTable.summary,
              occurrences: sql<number>`count(*)`,
              projectCount: sql<number>`count(distinct ${RsiFrictionEventTable.project_id})`,
              latestAt: sql<number>`max(${RsiFrictionEventTable.time_created})`,
            })
            .from(RsiFrictionEventTable)
            .where(isNotNull(RsiFrictionEventTable.occurrence_id))
            .groupBy(RsiFrictionEventTable.fingerprint)
            .orderBy(desc(sql`count(distinct ${RsiFrictionEventTable.project_id})`), desc(sql`count(*)`))
            .limit(limit)
            .all()

      return rows.map((row) =>
        RsiFrictionClusterSchema.parse({
          fingerprint: row.fingerprint,
          kind: row.kind,
          severity: row.severity,
          summary: row.summary,
          occurrences: Number(row.occurrences),
          projectCount: Number(row.projectCount),
          latestAt: Number(row.latestAt),
        }),
      )
    })
  }
}
