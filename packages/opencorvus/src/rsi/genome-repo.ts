import { deploymentHealth } from "@/application/execution"
import fsSync from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import { RsiBudgetLedger } from "./budget-ledger"
import { canonicalAllowedModules, deployment, resolveTriggerPolicy, type OperatorPolicy } from "./operator-policy"
import { completedEvolutionCycle } from "./learning-queue"
import { RsiOperationTable, RsiActivationTable } from "./rsi.sql"
import { Database, and, desc, eq, sql } from "@/storage/db"
import { hostGit } from "@/util/git"
import { withKeyedLock } from "@/util/lock"
import { Log } from "@/util/log"
import { RsiGenomeGenerationTable, RsiGenomePointerTable } from "./rsi.sql"
import { COMMIT_SHA_REGEX, GenomeTreeCache } from "./tree-cache"
import {
  GenomeRepositoryCorruptError,
  RsiDomainError,
  RsiGenerationItemSchema,
  RsiPointerStateSchema,
  triggerLimits,
  rsiScopeKey,
  type RsiGenerationItem,
  type RsiPointerState,
  type RsiScope,
  type RsiTier,
} from "./types"
import { gitEnv, runGitPlumbingSync } from "./genome-git"
import { extractModulesFromChangedAssets, buildDefaultVersionNotes, diffGenomeTrees } from "./genome-assets"

export {
  listCandidateReferences,
  findUnretainedCandidateReferences,
  deleteCandidateReferences,
  gitTreeOID,
  createGitCommitPlumbing,
} from "./genome-git"
export {
  buildDefaultVersionNotes,
  totalTreeBytes,
  diffGenomeTrees,
  logicalAssetKey,
  computeChangedAssets,
} from "./genome-assets"
export { GenomeSmokeBootError, verifyGenomeSmokeBoot } from "./genome-smoke"

const log = Log.create({ service: "rsi.genome-repo" })

const repoLocks = new Map<string, Promise<unknown>>()
const pointerChangeListeners = new Set<
  (event: { scopeKey: string; scope: RsiScope; projectID: string | null }) => void
>()

export namespace GenomeRepository {
  export function isFactoryMode(): boolean {
    return GenomeTreeCache.isFactoryMode()
  }

  export function repoPath(scope: RsiScope, projectID?: string | null): string {
    return GenomeTreeCache.repoPath(scope, projectID)
  }

  export function clearCaches(): void {
    GenomeTreeCache.clearCaches()
  }

  export function onPointerChanged(
    listener: (event: { scopeKey: string; scope: RsiScope; projectID: string | null }) => void,
  ): () => void {
    pointerChangeListeners.add(listener)
    return () => pointerChangeListeners.delete(listener)
  }

  export function emitPointerChanged(scopeKey: string, scope: RsiScope, projectID: string | null) {
    for (const listener of [...pointerChangeListeners]) {
      try {
        listener({ scopeKey, scope, projectID })
      } catch (error) {
        log.warn("genome pointer listener failed", {
          scopeKey,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }

  async function gitMustSucceed(repoDir: string, args: string[], profile: "fast" | "default" = "default") {
    const res = await hostGit(args, { cwd: repoDir, env: gitEnv(), timeoutProfile: profile })
    if (res.exitCode !== 0) {
      throw new Error(
        `Genome git ${args.join(" ")} failed (${res.exitCode}): ${res.stderr.toString().trim() || res.text().trim()}`,
      )
    }
    return res.text()
  }

  export function verifyGitCommitReadable(scopeKey: string, repoDir: string, commitSha: string): void {
    if (commitSha === "factory") return
    if (!COMMIT_SHA_REGEX.test(commitSha))
      throw new GenomeRepositoryCorruptError({ scopeKey, repoPath: repoDir, message: "Invalid Git commit" })
    if (!fsSync.existsSync(path.join(repoDir, ".git"))) {
      throw new GenomeRepositoryCorruptError({
        scopeKey,
        repoPath: repoDir,
        message: `Genome Git directory missing at ${repoDir} while SQLite pointer references ${commitSha}`,
      })
    }
    try {
      const resolved = runGitPlumbingSync(repoDir, ["rev-parse", "--verify", `${commitSha}^{commit}`])
      if (resolved !== commitSha) {
        throw new Error(`rev-parse returned ${resolved}`)
      }
    } catch (error) {
      throw new GenomeRepositoryCorruptError({
        scopeKey,
        repoPath: repoDir,
        message: `Genome commit ${commitSha} is corrupt or missing in ${repoDir}: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  }

  export async function ensureInitialized(input: {
    scope: RsiScope
    projectID?: string | null
    reportIntegrityFault?: boolean
  }): Promise<RsiPointerState> {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    const dir = repoPath(input.scope, projectID)

    if (projectID) await ensureInitialized({ scope: "global", reportIntegrityFault: input.reportIntegrityFault })
    return withKeyedLock(repoLocks, scopeKey, async () => {
      const existing = getPointerSync(input.scope, projectID)
      if (existing) {
        try {
          verifyGitCommitReadable(scopeKey, existing.repoPath, existing.activeCommit)
        } catch (error) {
          if (input.reportIntegrityFault && error instanceof GenomeRepositoryCorruptError) {
            GenomeTreeCache.reportIntegrityFault(scopeKey, existing.deployment.activationID, existing.activeCommit)
          }
          throw error
        }
        return existing
      }
      await fs.mkdir(dir, { recursive: true })
      if (!fsSync.existsSync(path.join(dir, ".git"))) await gitMustSucceed(dir, ["init", "-q"], "fast")
      Database.immediateTransaction((db) => {
        if (deployment(db, scopeKey)) return
        const now = Date.now(),
          id = crypto.randomUUID()
        db.insert(RsiOperationTable)
          .values({
            id,
            scope_key: scopeKey,
            correlation_id: id,
            idem: id,
            kind: "import",
            request: {},
            state: "activated",
            phase: "factory",
            commit_sha: "factory",
            due_ms: now,
            created_ms: now,
            updated_ms: now,
          })
          .run()
        db.insert(RsiActivationTable).values({ id, scope_key: scopeKey, commit_sha: "factory" }).run()
        db.insert(RsiGenomePointerTable)
          .values({
            scope_key: scopeKey,
            project_id: projectID,
            repo_path: dir,
            active_id: id,
            rev: 1,
            policy: { autoEvolveEnabled: true, revision: 1 },
            daily_micro: 2000000,
          })
          .run()
      })
      return getPointerSync(input.scope, projectID)!
    })
  }

  export function readTreeSync(input: {
    scope: RsiScope
    commitSha: string
    projectID?: string | null
  }): ReadonlyMap<string, string> {
    return GenomeTreeCache.readTreeSync(input)
  }

  export async function readTree(input: {
    scope: RsiScope
    commitSha: string
    projectID?: string | null
  }): Promise<ReadonlyMap<string, string>> {
    return GenomeTreeCache.readTreeSync(input)
  }

  /**
   * Lightweight deployment identity fast-path (single primary-key join, zero budget/cycle/health aggregation)
   * for runtime cache keys, session pinning, and prompt/skill/hook resolution.
   */
  export function getDeploymentSync(
    scope: RsiScope,
    projectID?: string | null,
  ):
    | {
        scopeKey: string
        scope: RsiScope
        projectID: string | null
        repoPath: string
        factoryMode: boolean
        deployment: { scopeKey: string; activationID: string; commitSha: string; revision: number }
        activeCommit: string
        allowBuiltinToolEvolution: boolean
      }
    | undefined {
    const normalizedProjectID = scope === "project" ? (projectID ?? null) : null
    if (scope === "project" && !normalizedProjectID) return undefined
    if (!fsSync.existsSync(Database.Path())) return undefined
    const scopeKey = rsiScopeKey(scope, normalizedProjectID)
    return Database.use((db) => {
      const row = db.get<{
        project_id: string | null
        repo_path: string
        active_id: string
        rev: number
        policy: string
        commit_sha: string
      }>(sql`
        SELECT p.project_id, p.repo_path, p.active_id, p.rev, p.policy, a.commit_sha
        FROM rsi_genome_pointer p
        JOIN rsi_activation a ON a.id = p.active_id
        WHERE p.scope_key = ${scopeKey}`)
      if (!row) return undefined
      const factoryMode = isFactoryMode()
      const policy =
        typeof row.policy === "string"
          ? (JSON.parse(row.policy) as { allowBuiltinToolEvolution?: boolean })
          : (row.policy as { allowBuiltinToolEvolution?: boolean })
      return {
        scopeKey,
        scope: row.project_id ? "project" : "global",
        projectID: row.project_id,
        repoPath: row.repo_path,
        factoryMode,
        deployment: {
          scopeKey,
          activationID: row.active_id,
          commitSha: row.commit_sha,
          revision: row.rev,
        },
        activeCommit: factoryMode ? "factory" : row.commit_sha,
        allowBuiltinToolEvolution: policy?.allowBuiltinToolEvolution === true,
      }
    })
  }

  export function getPointerSync(scope: RsiScope, projectID?: string | null): RsiPointerState | undefined {
    const normalizedProjectID = scope === "project" ? (projectID ?? null) : null
    if (scope === "project" && !normalizedProjectID) return undefined
    if (!fsSync.existsSync(Database.Path())) {
      return undefined
    }
    const scopeKey = rsiScopeKey(scope, normalizedProjectID)
    return Database.transaction((db) => {
      const row = db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get()
      if (!row) return undefined
      const current = deployment(db, scopeKey)!
      const recovery = db.get<{ sha: string }>(
        sql`SELECT b.commit_sha sha FROM rsi_activation a JOIN rsi_activation b ON a.recovery_id=b.id WHERE a.id=${current.activationID}`,
      )
      const staged = db.get<{ id: string; commit_sha: string }>(
        sql`SELECT id,commit_sha FROM rsi_operation WHERE scope_key=${scopeKey} AND state='staged'`,
      )
      const budget = RsiBudgetLedger.totals(db, { scopeKey, day: new Date().toISOString().slice(0, 10) })
      const cycle = db.get<{ n: number }>(
        sql`SELECT count(*) n FROM rsi_operation WHERE scope_key=${scopeKey} AND ${completedEvolutionCycle} AND json_extract(result,'$.retiredProjectGeneration') IS NULL`,
      )!
      const latest = db.get<{ t: number }>(sql`SELECT max(
        coalesce((SELECT updated_ms FROM rsi_operation WHERE scope_key=${scopeKey} AND kind NOT IN ('import','observe') AND json_extract(result,'$.retiredProjectGeneration') IS NULL ORDER BY updated_ms DESC LIMIT 1), 0),
        coalesce((SELECT updated_ms FROM rsi_operation WHERE scope_key=${scopeKey} AND kind='observe' AND json_extract(result,'$.retiredProjectGeneration') IS NULL ORDER BY updated_ms DESC LIMIT 1), 0),
        coalesce((SELECT updated_ms FROM rsi_operation WHERE scope_key=${scopeKey} AND kind='import' AND json_extract(result,'$.retiredProjectGeneration') IS NULL ORDER BY updated_ms DESC LIMIT 1), 0)
      ) t`)!
      const stats = { n: cycle.n, t: latest.t ?? 0 }
      const health = healthStats(db, current.activationID)
      const savedPolicy = row.policy as unknown as OperatorPolicy
      return RsiPointerStateSchema.parse({
        scopeKey,
        scope: row.project_id ? "project" : "global",
        projectID: row.project_id,
        repoPath: row.repo_path,
        factoryMode: isFactoryMode(),
        deployment: current,
        activeCommit: isFactoryMode() ? "factory" : current.commitSha,
        lastKnownGoodCommit: recovery?.sha ?? "factory",
        stagedOperationID: staged?.id ?? null,
        stagedCommit: staged?.commit_sha ?? null,
        consecutiveBootFailures: health.failures,
        activeCommitVerifiedRuns: health.verified,
        autoEvolveEnabled: savedPolicy.autoEvolveEnabled,
        projectAutoActivation: savedPolicy.projectAutoActivation === true,
        allowBuiltinToolEvolution: savedPolicy.allowBuiltinToolEvolution === true,
        operatorPolicy: {
          allowedModules: canonicalAllowedModules(savedPolicy.allowedModules) ?? null,
          minEvidence: savedPolicy.minEvidence ?? null,
          operationLimitUsd: savedPolicy.operationLimitMicro == null ? null : savedPolicy.operationLimitMicro / 1e6,
          planLimitUsd: savedPolicy.planLimitMicro == null ? null : savedPolicy.planLimitMicro / 1e6,
          gatewayDailyLimitUsd:
            savedPolicy.gatewayDailyLimitMicro == null ? null : savedPolicy.gatewayDailyLimitMicro / 1e6,
        },
        triggerLimits,
        triggerPolicy: resolveTriggerPolicy(savedPolicy),
        dailyBudgetUsd: row.daily_micro / 1e6,
        spentTodayUsd: budget.cost / 1e6,
        reservedBudgetUsd: budget.pending / 1e6,
        uncertainMicro: budget.uncertain,
        cycleCounter: stats.n,
        timeUpdated: stats.t,
      })
    })
  }
  export function healthStats(db: Database.TxOrDb, id: string, windowSize = 6) {
    if (!Number.isSafeInteger(windowSize) || windowSize <= 0) throw new RsiDomainError("invalid_request")
    return db.get<{ verified: number; failures: number; windowFailures: number; windowTotal: number }>(sql`
      WITH attributable AS (
        SELECT seq, class FROM rsi_runtime_health_event
        WHERE activation_id=${id} AND class IN ('verified','boot','resolve','contract','hook')
      ), recent AS (SELECT class FROM attributable ORDER BY seq DESC LIMIT ${windowSize})
      SELECT count(*) FILTER(WHERE class='verified') verified,
        count(*) FILTER(WHERE class!='verified' AND seq>coalesce((SELECT max(seq) FROM attributable WHERE class='verified'),0)) failures,
        (SELECT count(*) FROM recent WHERE class!='verified') windowFailures,
        (SELECT count(*) FROM recent) windowTotal
      FROM attributable`)!
  }

  type GenerationHistory = {
    commitSha: string
    activationID: string | null
    withdrawal: string | null
    declined: number
  }

  // Generation rows describe the proposal at creation. A later review or
  // rollback belongs to the activation chain, including re-use of a commit.
  function generationHistory(db: Database.TxOrDb, key: string, commits: string[]) {
    const facts = db.all<GenerationHistory>(sql`
      WITH requested AS (SELECT value sha FROM json_each(${JSON.stringify(commits)})),
      latest AS (
        SELECT commit_sha,max(rowid) position FROM rsi_activation
        WHERE scope_key=${key} AND commit_sha IN (SELECT sha FROM requested) GROUP BY commit_sha
      ), declined AS (
        SELECT DISTINCT commit_sha FROM rsi_operation
        WHERE scope_key=${key} AND state='rejected' AND json_extract(result,'$.reasonCode')='approval_rejected'
      )
      SELECT r.sha commitSha,a.id activationID,op.kind withdrawal,d.commit_sha IS NOT NULL declined
      FROM requested r
      LEFT JOIN latest l ON l.commit_sha=r.sha
      LEFT JOIN rsi_activation a ON a.rowid=l.position
      LEFT JOIN rsi_activation successor ON successor.prior_id=a.id AND successor.scope_key=a.scope_key
      LEFT JOIN rsi_operation op ON op.id=successor.id AND op.scope_key=a.scope_key
        AND op.kind IN ('rollback','circuit_break') AND op.state='activated'
      LEFT JOIN declined d ON d.commit_sha=r.sha`)
    return new Map(facts.map((fact) => [fact.commitSha, fact]))
  }

  export function toGenerationItem(
    row: typeof RsiGenomeGenerationTable.$inferSelect,
    pointer?: RsiPointerState,
    history = Database.use((db) => generationHistory(db, row.scope_key, [row.commit_sha]).get(row.commit_sha)!),
  ): RsiGenerationItem {
    const isActive = pointer?.activeCommit === row.commit_sha
    const isStaged = pointer?.stagedCommit === row.commit_sha
    const status = (): RsiGenerationItem["status"] => {
      if (isActive) return "active"
      if (isStaged) return "staged_l2"
      if (history.withdrawal) return "rolled_back"
      if (row.status === "pruned") return "pruned"
      if (history.activationID) return "active"
      if (history.declined || row.status === "rejected") return "rejected"
      return row.status === "rolled_back" ? "rolled_back" : "experimental"
    }
    return RsiGenerationItemSchema.parse({
      scopeKey: row.scope_key,
      commitSha: row.commit_sha,
      scope: row.scope,
      projectID: row.project_id,
      parentCommits: row.parent_commits,
      tier: row.tier as RsiTier,
      origin: row.origin,
      title: row.title,
      hypothesis: row.hypothesis,
      versionNotes:
        row.version_notes && row.version_notes.trim()
          ? row.version_notes
          : buildDefaultVersionNotes({
              title: row.title,
              hypothesis: row.hypothesis,
              changedAssets: row.changed_assets,
            }),
      modules: extractModulesFromChangedAssets(row.changed_assets),
      changedAssets: row.changed_assets,
      status: status(),
      evaluationStatus: row.evaluation_status,
      passRate: row.pass_rate,
      holdoutPassRate: row.holdout_pass_rate,
      tokenDeltaPct: row.token_delta_pct,
      genomeBytes: row.genome_bytes,
      smokeBootOk: row.smoke_boot_ok !== 0,
      criticVerdict: row.critic_verdict,
      criticNotes: row.critic_notes,
      activationID: history.activationID,
      isActive,
      isLastKnownGood: pointer ? pointer.lastKnownGoodCommit === row.commit_sha : false,
      isStaged,
      timeCreated: row.time_created,
    })
  }

  export async function listGenerations(input: {
    scope: RsiScope
    projectID?: string | null
    limit?: number
  }): Promise<RsiGenerationItem[]> {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    await ensureInitialized({ scope: input.scope, projectID })
    return generationPage(input)
  }

  export function generationPage(input: {
    scope: RsiScope
    projectID?: string | null
    limit?: number
  }): RsiGenerationItem[] {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    const limit = Math.min(Math.max(input.limit ?? 30, 1), 100)
    return Database.transaction((db) => {
      const pointer = getPointerSync(input.scope, projectID)
      const rows = db
        .select()
        .from(RsiGenomeGenerationTable)
        .where(eq(RsiGenomeGenerationTable.scope_key, scopeKey))
        .orderBy(desc(RsiGenomeGenerationTable.time_created))
        .limit(limit)
        .all()
      const history = generationHistory(
        db,
        scopeKey,
        rows.map((row) => row.commit_sha),
      )
      return rows.map((row) => toGenerationItem(row, pointer, history.get(row.commit_sha)!))
    })
  }

  export async function diffCommit(input: {
    scope: RsiScope
    projectID?: string | null
    commitSha: string
    baseCommitSha?: string
  }): Promise<{ baseCommitSha: string; diffText: string; generation: RsiGenerationItem | null }> {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    await ensureInitialized({ scope: input.scope, projectID })
    const genRow = Database.use((db) =>
      db
        .select()
        .from(RsiGenomeGenerationTable)
        .where(
          and(
            eq(RsiGenomeGenerationTable.scope_key, scopeKey),
            eq(RsiGenomeGenerationTable.commit_sha, input.commitSha),
          ),
        )
        .get(),
    )
    const baseCommitSha = input.baseCommitSha ?? genRow?.parent_commits[0] ?? "factory"
    for (const sha of new Set([input.commitSha, baseCommitSha])) {
      if (sha === "factory" || sha === genRow?.commit_sha || genRow?.parent_commits.includes(sha)) continue
      const known = Database.use((db) =>
        db.get(sql`
        SELECT 1 FROM rsi_genome_generation WHERE scope_key=${scopeKey} AND commit_sha=${sha}
        UNION ALL SELECT 1 FROM rsi_activation WHERE scope_key=${scopeKey} AND commit_sha=${sha} LIMIT 1
      `),
      )
      if (!known) throw new RsiDomainError("generation_not_found", { scopeKey })
    }
    const diffText = diffGenomeTrees(readTreeSync({ ...input, commitSha: baseCommitSha }), readTreeSync(input))
    return {
      baseCommitSha,
      diffText,
      generation: genRow
        ? Database.transaction(() => toGenerationItem(genRow, getPointerSync(input.scope, projectID)))
        : null,
    }
  }
}

GenomeTreeCache.registerDeploymentProvider({
  readDeployment: (scope, projectID) => GenomeRepository.getDeploymentSync(scope, projectID),
  integrityFault(scopeKey, activationID, commit) {
    // Failed admission may roll back before the session loop starts.
    // Record this pinned deployment outside its admitting transaction.
    try {
      Database.runOutsideContext(() =>
        Database.effect(async () => {
          try {
            await deploymentHealth.get().record({
              activationID,
              scopeKey,
              occurrenceID: "integrity:" + activationID,
              class: "resolve",
              integrityFault: true,
              evidenceRef: commit,
            })
          } catch (error) {
            log.warn("Failed to record Genome integrity fault", {
              scopeKey,
              activationID,
              error: error instanceof Error ? error.message : String(error),
            })
          }
        }),
      )
    } catch (error) {
      log.warn("Failed to schedule Genome integrity fault", {
        scopeKey,
        activationID,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  },
  hookFault(input) {
    try {
      Database.runOutsideContext(() =>
        Database.effect(async () => {
          try {
            await deploymentHealth.get().record({
              activationID: input.activationID,
              scopeKey: input.scopeKey,
              occurrenceID: input.occurrenceID,
              class: "hook",
              evidenceRef: input.detail,
            })
          } catch (error) {
            log.warn("Failed to record async Genome hook fault", {
              scopeKey: input.scopeKey,
              activationID: input.activationID,
              error: error instanceof Error ? error.message : String(error),
            })
          }
        }),
      )
    } catch (error) {
      log.warn("Failed to record async Genome hook fault", {
        scopeKey: input.scopeKey,
        activationID: input.activationID,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  },
})
