import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { cachedRuntimeProcessOccurrenceObserver, type RuntimeProcessOccurrenceInfo } from "@/runtime/process-occurrence"
import { Global } from "@/global"
import { Database, sql } from "@/storage/db"
import { Filesystem } from "@/util/filesystem"
import { hostGit } from "@/util/git"
import { Log } from "@/util/log"

const log = Log.create({ service: "rsi.retention" })
const STALE_SKILL_STAGING_MS = 3_600_000

// A completed run ID is never reused. Never reclaim a workspace merely
// because it is old or because its owner is in a different gateway database.
export async function reclaimReplayWorkspaces(
  signal?: AbortSignal,
  options?: { now?: number; projectedSkillsDir?: string },
) {
  if (signal?.aborted) return
  const observe = cachedRuntimeProcessOccurrenceObserver()
  const root = path.resolve(os.tmpdir())
  for (const item of await fs.readdir(root, { withFileTypes: true })) {
    if (signal?.aborted) return
    if (!item.isDirectory() || item.isSymbolicLink()) continue
    const runMatch = /^oc-replay-([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})-[a-zA-Z0-9]{6}$/.exec(item.name)
    const checkMatch =
      /^oc-replay-check-([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})-(?:before|after)-[a-zA-Z0-9]{6}$/.exec(item.name)
    if (!runMatch && !checkMatch) continue
    const target = path.resolve(root, item.name)
    if (path.dirname(target) !== root) continue
    // Interruption can commit a terminal outcome while sessions are still
    // draining. Require a release receipt or proof of this exact owner's death.
    const evidence = Database.use((db) =>
      db.get<{ released: number; owner: string | null }>(
        runMatch
          ? sql`SELECT json_extract(evidence_ref,'$.workspaceReleased') released,
          json_extract(evidence_ref,'$.workspaceOwner') owner FROM rsi_capsule_run
          WHERE id=${runMatch[1]!} AND ended_ms IS NOT NULL AND state IN ('pass','fail','infra','budget','timeout','cancelled')`
          : sql`SELECT json_extract(result,'$.settledAttempt')=attempt released,
          json_extract(result,'$.owner') owner FROM rsi_operation
          WHERE id=${checkMatch![1]!} AND state NOT IN ('queued','running','cancelling','reconciling')`,
      ),
    )
    if (!evidence) continue
    if (!evidence.released) {
      if (!evidence.owner) continue
      const owner: RuntimeProcessOccurrenceInfo = JSON.parse(evidence.owner)
      if (
        !Number.isSafeInteger(owner?.pid) ||
        owner.pid <= 0 ||
        !owner.processInstanceID ||
        !owner.occurrenceID ||
        observe(owner) !== "dead_or_reused"
      )
        continue
    }
    await fs.rm(target, { recursive: true, force: true, maxRetries: 3 })
  }

  // Reclaim stale temporary staging directories left behind by crashed Skill bundle materializations.
  if (signal?.aborted) return
  const now = options?.now ?? Date.now()
  const projectedRoot = path.resolve(options?.projectedSkillsDir ?? path.join(Global.Path.cache, "projected-skills"))
  let entries: Awaited<ReturnType<typeof fs.readdir>>
  try {
    entries = await fs.readdir(projectedRoot, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return
    throw error
  }
  for (const item of entries) {
    if (signal?.aborted) return
    if (!item.isDirectory() || item.isSymbolicLink() || !item.name.startsWith(".tmp-")) continue
    const target = path.resolve(projectedRoot, item.name)
    if (path.dirname(target) !== projectedRoot) continue
    const stat = await fs.lstat(target).catch(() => undefined)
    if (!stat || stat.isSymbolicLink() || now - stat.mtimeMs < STALE_SKILL_STAGING_MS) continue
    await fs.rm(target, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined)
  }
}

/**
 * Runs safe automatic Git packing (`git gc --auto --quiet`) exclusively on RSI Genome
 * repositories outside any SQLite write lock. Never touches project Snapshot object stores.
 */
export async function maintainGenomeRepositories(signal?: AbortSignal) {
  if (signal?.aborted) return
  const genomeRoot = path.resolve(Global.Path.data, "genome")
  const repos = Database.use((db) =>
    db.all<{ repo_path: string }>(sql`SELECT DISTINCT repo_path FROM rsi_genome_pointer`),
  )
  for (const { repo_path: repoPath } of repos) {
    if (signal?.aborted) return
    const resolved = path.resolve(repoPath)
    if (!Filesystem.contains(genomeRoot, resolved)) continue
    const gitDir = await fs.stat(path.join(resolved, ".git")).catch(() => undefined)
    if (!gitDir) continue
    try {
      const result = await hostGit(["gc", "--auto", "--quiet"], {
        cwd: resolved,
        abort: signal,
        timeoutProfile: "default",
      })
      if (result.exitCode !== 0 && !signal?.aborted) {
        log.warn("Genome repository git gc --auto exited non-zero", {
          repoPath: resolved,
          exitCode: result.exitCode,
          stderr: result.stderr.toString("utf8").trim(),
        })
      }
    } catch (error) {
      if (signal?.aborted) return
      log.warn("Genome repository git gc --auto failed", {
        repoPath: resolved,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
}

const day = 86_400_000
export const retentionDays = Object.freeze({ traces: 30, quarantined: 90, diagnostics: 180 })

// Only discard optional diagnostic payloads and superseded aged health telemetry.
// References, verification decisions, charges, comparison measurements, active/recovery
// health windows, and every event identity survive compaction.
export function applyRsiRetention(now = Date.now(), signal?: AbortSignal) {
  if (signal?.aborted) return
  return Database.immediateTransaction((db) => {
    const deleted = db.all<{ correlation_id: string }>(sql`DELETE FROM rsi_conversation_message WHERE seq IN (
      SELECT m.seq FROM rsi_conversation_message m WHERE m.time_updated<${now - retentionDays.diagnostics * day}
      AND NOT EXISTS (SELECT 1 FROM rsi_operation o WHERE o.correlation_id=m.correlation_id
        AND o.state IN ('queued','running','cancelling','reconciling','staged'))
      ORDER BY m.seq LIMIT 1000) RETURNING correlation_id`)
    // v27 triggers cover INSERT and UPDATE. Each deletion also invalidates
    // the cursor, even when the correlation loses its last message.
    if (deleted.length) {
      db.run(sql`INSERT INTO rsi_conversation_revision(correlation_id, revision)
        SELECT value, count(*) FROM json_each(${JSON.stringify(deleted.map((row) => row.correlation_id))})
        GROUP BY value
        ON CONFLICT(correlation_id) DO UPDATE SET revision=revision+excluded.revision`)
    }
    if (signal?.aborted) return
    db.run(sql`UPDATE rsi_capsule_run SET evidence_ref=json_remove(evidence_ref,'$.diff','$.transcriptRef','$.trace')
    WHERE rowid IN (SELECT r.rowid FROM rsi_capsule_run r JOIN rsi_evaluation_plan p ON p.id=r.plan_id
    JOIN rsi_operation o ON o.id=p.op_id WHERE o.state NOT IN ('queued','running','cancelling','reconciling')
    AND r.ended_ms<${now - retentionDays.traces * day}
    AND (json_type(r.evidence_ref,'$.diff') IS NOT NULL OR json_type(r.evidence_ref,'$.trace') IS NOT NULL OR json_type(r.evidence_ref,'$.transcriptRef') IS NOT NULL)
    LIMIT 1000)`)
    if (signal?.aborted) return
    db.run(sql`UPDATE rsi_audit_log SET details=json_remove(details,'$.diagnostic','$.debug','$.trace','$.stack')
   WHERE id IN (SELECT a.id FROM rsi_audit_log a JOIN rsi_event e ON e.audit_id=a.id JOIN rsi_operation o ON e.op_id=o.id
   WHERE a.time_created<CASE WHEN o.state='rejected' THEN ${now - retentionDays.quarantined * day} ELSE ${now - retentionDays.diagnostics * day} END
   AND (json_type(a.details,'$.diagnostic') IS NOT NULL OR json_type(a.details,'$.debug') IS NOT NULL OR json_type(a.details,'$.trace') IS NOT NULL OR json_type(a.details,'$.stack') IS NOT NULL)
   LIMIT 1000)`)
    if (signal?.aborted) return
    // UNION visits each activation once, including in cyclic history. The
    // number of activation rows is the upper bound across all live scopes.
    db.run(sql`WITH RECURSIVE protected(id) AS (
      SELECT active_id FROM rsi_genome_pointer
      UNION
      SELECT a.recovery_id FROM rsi_activation a JOIN protected p ON p.id=a.id
        WHERE a.recovery_id IS NOT NULL
      LIMIT (SELECT count(*) FROM rsi_activation)
    )
    DELETE FROM rsi_runtime_health_event WHERE seq IN (
      SELECT h.seq FROM rsi_runtime_health_event h
      WHERE h.time_ms < ${now - retentionDays.diagnostics * day}
        AND NOT EXISTS (SELECT 1 FROM protected WHERE id=h.activation_id)
        AND NOT EXISTS (SELECT 1 FROM rsi_genome_pointer p JOIN rsi_activation a ON a.id=p.active_id
          WHERE a.prior_id=h.activation_id)
      ORDER BY h.seq LIMIT 1000)`)
    if (signal?.aborted) return
    db.run(sql`UPDATE rsi_operation
      SET result = json_remove(result, '$.proposal.edits', '$.meta')
      WHERE id IN (
        SELECT id FROM rsi_operation
        WHERE state IN ('rejected', 'failed', 'cancelled', 'noop')
          AND updated_ms < ${now - retentionDays.diagnostics * day}
          AND result IS NOT NULL
          AND (
            json_type(result, '$.proposal.edits') IS NOT NULL
            OR json_type(result, '$.meta') IS NOT NULL
          )
        ORDER BY updated_ms ASC LIMIT 1000)`)
  })
}
