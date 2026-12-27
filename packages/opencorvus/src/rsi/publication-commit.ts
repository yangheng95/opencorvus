import { RsiConversation } from "./conversation"
import { EffectiveGenome } from "./effective-genome"
import { assertControlLeaseInTransaction, releaseControlLeaseInTransaction } from "@/engine/control-lease"
import { Database, eq, sql } from "@/storage/db"
import { RsiOperationStore as Store, withRsiLease, type OperationContext, type Command } from "./operation-store"
import { assertDeployment, pointer } from "./operator-policy"
import { GenomeRepository as Repo, computeChangedAssets, buildDefaultVersionNotes } from "./genome-repo"
import { GenomeTreeCache } from "./tree-cache"
import { RsiBudgetLedger as Ledger } from "./budget-ledger"
import {
  RsiActivationTable as Activation,
  RsiGenomePointerTable as Pointer,
  RsiGenomeGenerationTable as Generation,
} from "./rsi.sql"
import { GenomeRepositoryCorruptError, RsiDomainError, type DeploymentRef, type ScopeRef, GenomeManifestSchema } from "./types"

export function activation(db: Database.TxOrDb, key: string, id: string) {
  const a = db.select().from(Activation).where(eq(Activation.id, id)).get()
  if (!a || a.scope_key !== key) throw new RsiDomainError("generation_never_activated")
  const activeOp = db.get<{ ok: number }>(
    sql`SELECT 1 ok FROM rsi_operation WHERE id=${id} AND scope_key=${key} AND json_extract(result,'$.retiredProjectGeneration') IS NULL`,
  )
  if (!activeOp) throw new RsiDomainError("generation_never_activated")
  return a
}
export function tree(scope: ScopeRef, commitSha: string) {
  return Repo.readTreeSync({ ...scope, commitSha })
}

function deployedProjectCommits(db: Database.TxOrDb) {
  return db.all<{ projectID: string; commitSha: string }>(sql`
    SELECT p.project_id projectID, a.commit_sha commitSha
    FROM rsi_genome_pointer p
    JOIN rsi_activation a ON a.id=p.active_id
    JOIN project pr ON pr.id=p.project_id
    WHERE p.project_id IS NOT NULL AND pr.replay_run_id IS NULL AND a.commit_sha!='factory'`)
}

export function warmDeployedProjectTrees() {
  const projects = Database.use(deployedProjectCommits)
  for (const { projectID, commitSha } of projects) {
    GenomeTreeCache.readTreeSync({ scope: "project", projectID, commitSha })
  }
}

export function assertGlobalProjectCompatibility(
  db: Database.TxOrDb,
  candidateGlobal: ReadonlyMap<string, string>,
  activeGlobal: ReadonlyMap<string, string> | undefined,
  modelFamily: string,
) {
  if (activeGlobal) {
    const delta = computeChangedAssets(activeGlobal, candidateGlobal).changed
    if (!delta.some((item) => item.kind === "micro_tool" || item.kind === "hook" || item.kind === "skill")) return
  }
  const projects = deployedProjectCommits(db)
  const factoryRevision = GenomeTreeCache.factoryRevision()
  for (const { projectID, commitSha } of projects) {
    const projectTree = GenomeTreeCache.readTreeSync({ scope: "project", projectID, commitSha })
    let hasDependentAsset = false
    for (const key of projectTree.keys()) {
      if (key.startsWith("skills/") || key === "hooks/hooks.json" || key.startsWith("micro-tools/")) {
        hasDependentAsset = true
        break
      }
    }
    if (!hasDependentAsset) continue
    try {
      EffectiveGenome.compile(candidateGlobal, projectTree, {
        globalCommit: "candidate",
        projectCommit: commitSha,
        projectID,
        modelFamily,
        factoryRevision,
      })
    } catch (error) {
      if (error instanceof RsiDomainError) {
        throw new RsiDomainError(
          error.code,
          { ...error.context, scopeKey: "global", affectedProjectID: projectID },
          `Global change breaks deployed project ${projectID}: ${error.message}`,
        )
      }
      throw error
    }
  }
}

export function activate(
  db: Database.TxOrDb,
  ctx: OperationContext,
  scope: ScopeRef,
  sha: string,
  expected: DeploymentRef,
  sourceRecovery?: string | null,
) {
  const { op, scopeKey } = ctx
  const prior = activation(db, scopeKey, expected.activationID)
  const recovery =
    sourceRecovery !== undefined
      ? sourceRecovery
      : prior.commit_sha === "factory" || Repo.healthStats(db, prior.id).verified > 0
        ? prior.id
        : prior.recovery_id
  Repo.verifyGitCommitReadable(scopeKey, pointer(db, scopeKey).repo_path, sha)
  // The recovery audit records a corrupt source explicitly when a diff is unavailable.
  const destination = tree(scope, sha)
  let changed: ReturnType<typeof computeChangedAssets> | undefined
  try {
    changed = computeChangedAssets(tree(scope, prior.commit_sha), destination)
  } catch (error) {
    if (
      !(error instanceof GenomeRepositoryCorruptError) ||
      !["rollback", "circuit_break"].includes(op.kind) ||
      error.scopeKey !== scopeKey
    )
      throw error
  }
  const breaker = op.kind === "circuit_break"
  const rollback = op.kind === "rollback" || breaker
  // Only reselecting the exact active occurrence is a no-op. A factory
  // restore or a different historical activation establishes a new baseline
  // even if both occurrences point to identical content.
  if (changed && op.kind === "rollback" && op.request.targetActivationID === prior.id &&
      sha === prior.commit_sha && changed.changed.length === 0) {
    Store.finish(db, op, "noop", "no_changes")
    return
  }
  if (scope.scope === "global") {
    const published = op.kind === "approve" ? Store.row(db, String(op.request.stagedOperationID)) : op
    assertGlobalProjectCompatibility(
      db,
      destination,
      rollback ? undefined : tree(scope, prior.commit_sha),
      typeof published.basis?.modelFamily === "string" ? published.basis.modelFamily : "general",
    )
  }
  Store.supersede(db, scopeKey, "revision")
  db.insert(Activation)
    .values({ id: op.id, scope_key: scopeKey, commit_sha: sha, prior_id: prior.id, recovery_id: recovery })
    .run()
  db.update(Pointer)
    .set({ active_id: op.id, rev: expected.revision + 1 })
    .where(eq(Pointer.scope_key, scopeKey))
    .run()
  Database.effect(() => Repo.emitPointerChanged(scopeKey, scope.scope, scope.projectID))
  RsiConversation.notifyStateInTransaction(db, Store.row(db, prior.id).correlation_id)
  if (!changed) {
    Store.finish(db, op, "activated", "recovered_from_corruption", {
      event: op.kind === "rollback" ? "rollback" : "breaker",
      commit: sha,
      details: { prior: prior.id, diagnostic: "genome_corrupt" },
    })
    return
  }
  const published = op.kind === "approve" ? Store.row(db, String(op.request.stagedOperationID)) : op
  const risk = published.basis?.effectiveTier ?? changed.maxRequiredTier
  const modules = [...new Set(changed.changed.map((item) => item.kind))]
  const title = breaker
    ? "circuit_breaker_rollback"
    : rollback
      ? "rolled_back"
      : op.kind === "approve"
        ? "promoted"
        : "activated"
  const generation = rollback
    ? undefined
    : db
        .select()
        .from(Generation)
        .where(sql`scope_key=${scopeKey} AND commit_sha=${sha}`)
        .get()
  const manifest = rollback ? undefined : GenomeManifestSchema.parse(JSON.parse(destination.get("genome.json")!))
  const versionNotes = generation?.version_notes?.trim() ? generation.version_notes : buildDefaultVersionNotes({
    title: generation?.title ?? title,
    hypothesis: generation?.hypothesis ?? String(op.request.reason ?? title),
    changedAssets: generation?.changed_assets ?? changed.changed,
  })
  const notesSource = rollback ? "generated" : manifest?.version_notes_source ?? "generated"
  Store.finish(db, op, "activated", title, {
    event: breaker ? "breaker" : rollback ? "rollback" : "activate",
    commit: sha,
    audit: { modules, title: generation?.title ?? title, summary: versionNotes },
    details: {
      prior: prior.id,
      changedAssets: changed.changed,
      notesSource,
      hypothesis: generation?.hypothesis ?? null,
      tier: risk,
      healthOccurrenceIDs: op.request.healthOccurrenceIDs,
    },
  })
}

export async function publish(
  ctx: OperationContext,
  effect: "change" | "measurement" | "noop",
  fn: (db: Database.TxOrDb, request: Command) => void,
) {
  const request = ctx.op.request as Command
  await withRsiLease("publish", ctx.scopeKey, async (fence) =>
    Database.immediateTransaction((db) => {
      assertControlLeaseInTransaction(db, fence)
      Ledger.assertRunning(db, ctx)
      ctx.signal.throwIfAborted()
      assertDeployment(db, request.expected, ctx.op.kind === "rollback")
      // Replay attempts reconcile individually. A completed no-op stream has no plan to close its retries.
      const billing =
        effect === "noop" ? Ledger.reconcile(db, ctx.operationID) : Ledger.totals(db, { operationID: ctx.operationID })
      if (billing.blocking || (effect === "change" && billing.open))
        throw new RsiDomainError("budget_ledger_inconsistent")
      if (billing.cost && Ledger.overrun(db, ctx.scopeKey)) throw new RsiDomainError("quote_overrun")
      fn(db, request)
      releaseControlLeaseInTransaction(db, fence)
    }),
  )
}
