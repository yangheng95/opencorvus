import { automaticProjectBenefit } from "./generalization"
import { RsiConversation } from "./conversation"
import type { ObservationWindow } from "./trace-projection"
import { RsiRuntimeCurator } from "./runtime-curator"
import { SkillCrystallizer } from "./skill-crystallizer"
import { evaluateMeta, metaQualified } from "./meta-evaluation"
import { revertEdits } from "./revert"
import { EffectiveGenome } from "./effective-genome"
import { ensureGenomeExpertSquadBridge, verifyGenomeExpertSquadRuntimeLoad } from "./expert-squad-bridge"
import { EvalBank } from "./eval-bank"
import { RsiQualificationSchema } from "./types"
import { canonicalWireSha256 } from "@/util/canonical-digest"
import { assertControlLeaseInTransaction, releaseControlLeaseInTransaction } from "@/engine/control-lease"
import { Database, eq, sql } from "@/storage/db"
import {
  RsiOperationStore as Store,
  withRsiLease,
  type Operation,
  type OperationContext,
  type Command,
} from "./operation-store"
import { assertDeployment, deployment, pointer, updatePolicy, evolutionPolicy, observationRequirements } from "./operator-policy"
import {
  manualAssetEdits,
  prepareCandidate,
  revision,
  type Proposal,
  type GenerationBasis,
  type PublicationRequest,
} from "./generation-basis"
import {
  GenomeRepository as Repo,
  computeChangedAssets,
  createGitCommitPlumbing,
  totalTreeBytes,
  buildDefaultVersionNotes,
  gitTreeOID,
} from "./genome-repo"
import { RsiEvolutionEngine, deterministicAntiOverfittingCheck } from "./evolution-engine"
import { RsiEvaluator } from "./evaluator"
import { GenomeTreeCache } from "./tree-cache"
import { RsiBudgetLedger as Ledger } from "./budget-ledger"
import {
  RsiActivationTable as Activation,
  RsiOperationTable as Ops,
  RsiGenomePointerTable as Pointer,
  RsiGenomeGenerationTable as Generation,
} from "./rsi.sql"
import {
  GenomeRepositoryCorruptError,
  RsiDomainError,
  RsiAssetKindSchema,
  RsiAssetEditRequestSchema,
  normalizeModelFamily,
  type DeploymentRef,
  type ScopeRef,
  type RsiPolicyUpdateRequest,
  type RsiEvolveRequest,
  type RsiBudgetResolveRequest,
  type RsiTier,
} from "./types"

function activation(db: Database.TxOrDb, key: string, id: string) {
  const a = db.select().from(Activation).where(eq(Activation.id, id)).get()
  if (!a || a.scope_key !== key) throw new RsiDomainError("generation_never_activated")
  return a
}
function tree(scope: ScopeRef, commitSha: string) {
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

function warmDeployedProjectTrees() {
  const projects = Database.use(deployedProjectCommits)
  for (const { projectID, commitSha } of projects) {
    GenomeTreeCache.readTreeSync({ scope: "project", projectID, commitSha })
  }
}

export function assertGlobalProjectCompatibility(
  db: Database.TxOrDb,
  candidateGlobal: ReadonlyMap<string, string>,
  activeGlobal: ReadonlyMap<string, string>,
  modelFamily: string,
) {
  const delta = computeChangedAssets(activeGlobal, candidateGlobal).changed
  if (!delta.some((item) => item.kind === "micro_tool" || item.kind === "hook" || item.kind === "skill")) return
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

function activate(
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
  if (scope.scope === "global" && !rollback && changed) {
    const published = op.kind === "approve" ? Store.row(db, String(op.request.stagedOperationID)) : op
    assertGlobalProjectCompatibility(
      db,
      destination,
      tree(scope, prior.commit_sha),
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
  const versionNotes =
    generation?.version_notes ??
    buildDefaultVersionNotes({
      title,
      hypothesis: String(op.request.reason ?? title),
      changedAssets: changed.changed,
    })
  Store.finish(db, op, "activated", title, {
    event: breaker ? "breaker" : rollback ? "rollback" : "activate",
    commit: sha,
    audit: { modules, title: generation?.title ?? title, summary: versionNotes },
    details: {
      prior: prior.id,
      changedAssets: changed.changed,
      tier: risk,
      healthOccurrenceIDs: op.request.healthOccurrenceIDs,
    },
  })
}

async function publish(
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

async function proposalFor(
  ctx: OperationContext,
  scope: ScopeRef,
  req: Command,
  modelFamily: string,
): Promise<Proposal | null> {
  const base = req.expected.commitSha
  const manual: Proposal = {
    kind: "propose",
    origin: "manual",
    searchParent: base,
    edits: [],
    targetModules: RsiAssetKindSchema.options,
    evidenceRefs: [],
    maxTier: 4,
    title: String(req.title ?? ctx.op.kind),
    hypothesis: String(req.hypothesis ?? req.reason ?? req.title ?? ctx.op.kind),
  }
  switch (ctx.op.kind) {
    case "edit":
      return {
        ...manual,
        edits: manualAssetEdits(RsiAssetEditRequestSchema.parse(req)),
      }
    case "evolve":
      return RsiEvolutionEngine.propose(
        { ...req, sessionID: req.sessionID ?? ctx.op.result?.sessionID } as RsiEvolveRequest,
        ctx.signal,
        modelFamily,
        ctx.op.result?.window ? { ...ctx.op.result.window as ObservationWindow, operationID: ctx.operationID } : undefined,
      )
    case "revert": {
      const id = String(req.revertedActivationID)
      const edits = Database.use((db) => revertEdits(db, scope, req.expected, id))
      return { ...manual, edits, evidenceRefs: [id], exactPolicy: true }
    }
    case "skill": {
      const promote = req.action === "promote_global"
      const source = promote ? (req.source as DeploymentRef) : req.expected
      if (!source || (promote && (scope.scope !== "global" || !source.scopeKey.startsWith("project:"))))
        throw new RsiDomainError("invalid_request")
      Database.use((db) => assertDeployment(db, source))
      const sourceTree = tree(
        promote ? { scope: "project", projectID: source.scopeKey.slice(8) } : scope,
        source.commitSha,
      )
      if (promote) {
        const skill = SkillCrystallizer.listSkills({ projectID: source.scopeKey.slice(8) }).find(
          (s) => s.scopeKey === source.scopeKey && s.skillName === req.skillName,
        )
        if (skill?.lifecycle !== "candidate_global") throw new RsiDomainError("skill_promotion_evidence_required")
      }
      const files = [...sourceTree].filter(([key]) => key.startsWith("skills/" + req.skillName + "/"))
      if (!files.length) throw new RsiDomainError("generation_not_found")
      return {
        ...manual,
        title: req.action + " " + req.skillName,
        targetModules: ["skill"],
        evidenceRefs: [source.activationID, revision(files)],
        edits: [
          ...files.map(([path, body]) => ({ path, content: req.action === "archive" ? null : body })),
          ...(promote
            ? [...tree(scope, base).keys()]
                .filter((key) => key.startsWith("skills/" + req.skillName + "/") && !sourceTree.has(key))
                .map((path) => ({ path, content: null }))
            : []),
        ],
      }
    }
    default:
      throw new RsiDomainError("invalid_request")
  }
}
async function modelContext(scope: ScopeRef) {
  const [{ Config }, { EffectiveConfig }, { Provider }] = await Promise.all([
    import("@/config/config"),
    import("@/config/effective"),
    import("@/provider/provider"),
  ])
  const config = scope.scope === "global" ? await Config.getGlobal() : await EffectiveConfig.effective()
  const configRevision = canonicalWireSha256("rsi-config", config)
  if (!config.model)
    return {
      modelProviderID: "",
      priceRevision: "",
      modelID: "",
      apiModelID: "",
      modelFamily: "general",
      configRevision,
    }
  const ref = Provider.parseModel(config.model)
  const model =
    scope.scope === "global"
      ? await Provider.getModelGlobal(ref.providerID, ref.modelID, config)
      : await Provider.getModel(ref.providerID, ref.modelID, { config })
  return {
    modelProviderID: model.providerID,
    priceRevision: model.cost.available ? Ledger.quote(model).priceRevision : "",
    modelID: model.id,
    apiModelID: model.api.id,
    modelFamily: normalizeModelFamily(model.family),
    configRevision,
  }
}

interface Evidence {
  skillBenefit?: Awaited<ReturnType<typeof RsiEvaluator.evaluateGeneration>>["skillBenefit"]
  operationID: string
  candidateTreeOID: string
  baseline: string
  critic: string
  review?: { reason?: string; notes?: string }
  reports: {
    total: number
    passed: number
    plannedTotal: number
    infraErrorCount: number
    aborted: boolean
    rate: number | null
  }[]
}
function eligibleFamilies(db: Database.TxOrDb, id: string, basis: GenerationBasis) {
  const op = Store.row(db, id)
  const evidence = op.result?.evaluation as Evidence | undefined
  if (
    !evidence ||
    evidence.operationID !== id ||
    evidence.candidateTreeOID !== basis.candidateTreeOID ||
    evidence.baseline !== basis.deploymentBase.activationID ||
    evidence.critic !== "approved"
  )
    return
  if (
    basis.effectiveModules.includes("meta") &&
    ((op.result?.meta as { state?: string })?.state !== "passed" || !metaQualified(db, basis))
  )
    return
  if (typeof op.result?.replayPlanID === "string")
    return RsiEvaluator.qualifiedFamilies(db, id, op.result.replayPlanID, basis)
}
function checkBasis(db: Database.TxOrDb, basis: GenerationBasis) {
  assertDeployment(db, basis.deploymentBase)
  assertDeployment(db, basis.globalBase)
  if (
    basis.factoryRevision !== GenomeTreeCache.factoryRevision() ||
    basis.operatorPolicyRevision !== pointer(db, basis.deploymentBase.scopeKey).policy.revision
  )
    throw new RsiDomainError("genome_conflict")
}
export namespace RsiPublicationAuthority {
  function prepare(
    request: PublicationRequest,
    active: ReadonlyMap<string, string>,
    global: ReadonlyMap<string, string>,
    modelFamily: string,
    limits: ReturnType<typeof evolutionPolicy>,
  ) {
    const { intent, scope, expected } = request
    if (intent.kind !== "propose") throw new RsiDomainError("invalid_request")
    return prepareCandidate({
      proposal: intent,
      scope,
      deployment: expected,
      active,
      global,
      limits,
      search: tree(scope, intent.searchParent),
      modelFamily,
    })
  }
  export async function execute(ctx: OperationContext, options?: { wake?: (op: Operation) => void }) {
    const { op, scopeKey, operationID, correlationID } = ctx
    const req = op.request as Command
    const scope = { scope: req.scope, projectID: req.projectID } as ScopeRef
    if (req.automatic === true && (typeof req.maxTier !== "number" || req.maxTier > 2))
      throw new RsiDomainError("tier_exceeded")
    if (Repo.isFactoryMode()) throw new RsiDomainError("factory_mode_locked")
    if (["cancel", "policy", "rollback", "circuit_break", "approve", "budget_resolve"].includes(op.kind)) {
      const approvalModel = op.kind === "approve" ? await modelContext(scope) : undefined
      if (op.kind === "approve" && scope.scope === "global") warmDeployedProjectTrees()
      return publish(ctx, "change", (db, { expected }) => {
        if (op.kind === "cancel") {
          Store.cancel(db, String(req.operationID), scopeKey)
          Store.finish(db, op, "done", "cancel_requested", { details: { operationID: req.operationID } })
          return
        }
        if (op.kind === "budget_resolve") {
          const resolveReq = req as RsiBudgetResolveRequest
          const details =
            resolveReq.action === "settle_uncertain"
              ? Ledger.resolveUncertain(db, {
                  scopeKey,
                  callID: resolveReq.callID,
                  resolvedMicro: resolveReq.resolvedMicroUsd,
                  reason: resolveReq.reason,
                  actor: "user",
                })
              : Ledger.acknowledgeOverrun(db, {
                  scopeKey,
                  callID: resolveReq.callID,
                  reason: resolveReq.reason,
                  actor: "user",
                })
          if (resolveReq.action === "settle_uncertain" && "blockingRemaining" in details && details.blockingRemaining === 0) {
            const targetOp = Store.row(db, details.operationID)
            if (targetOp.state === "reconciling") {
              Store.finish(
                db,
                targetOp,
                targetOp.phase === "cancelled" ? "cancelled" : "failed",
                String(targetOp.result?.reasonCode ?? "budget_resolved"),
              )
            }
          }
          Store.finish(db, op, "done", resolveReq.action, { details })
          return
        }
        if (op.kind === "policy") {
          const details = updatePolicy(db, req as RsiPolicyUpdateRequest)
          Store.supersede(db, scopeKey, "revision")
          RsiConversation.notifyStateInTransaction(db, Store.row(db, expected.activationID).correlation_id)
          Store.finish(db, op, "done", "policy_updated", { details })
          return
        }
        if (op.kind === "approve") {
          const staged = Store.row(db, String(req.stagedOperationID))
          if (staged.state !== "staged") throw new RsiDomainError("staged_superseded")
          const basis = staged.basis as unknown as GenerationBasis
          if (
            !basis ||
            staged.scope_key !== scopeKey ||
            staged.commit_sha !== req.candidateCommit ||
            !eligibleFamilies(db, staged.id, basis)
          )
            throw new RsiDomainError("generation_not_promotable")
          if (
            !approvalModel ||
            basis.configRevision !== approvalModel.configRevision ||
            basis.modelID !== approvalModel.modelID ||
            basis.apiModelID !== approvalModel.apiModelID ||
            basis.modelFamily !== approvalModel.modelFamily ||
            basis.modelProviderID !== approvalModel.modelProviderID ||
            basis.priceRevision !== approvalModel.priceRevision
          ) {
            Store.finish(db, staged, "superseded", "staged_superseded", { event: "supersede" })
            Store.finish(db, op, "conflict", "staged_superseded")
            return
          }
          if (Ledger.totals(db, { operationID: staged.id }).open) throw new RsiDomainError("budget_ledger_inconsistent")
          if (staged.request.source) assertDeployment(db, staged.request.source as DeploymentRef)
          checkBasis(db, basis)
          if (gitTreeOID(pointer(db, scopeKey).repo_path, staged.commit_sha!) !== basis.candidateTreeOID)
            throw new RsiDomainError("genome_corrupt")
          Store.finish(db, staged, "promoted", "approved", { details: { activationID: op.id } })
          activate(db, ctx, scope, staged.commit_sha!, expected)
          return
        }
        const active = activation(db, scopeKey, expected.activationID)
        if (op.kind === "circuit_break" && req.failedActivationID !== active.id)
          throw new RsiDomainError("generation_not_head")
        const target =
          op.kind === "circuit_break" || req.targetActivationID === "last_known_good"
            ? active.recovery_id
            : req.targetActivationID
        let dest = !target || target === "factory" ? null : activation(db, scopeKey, String(target))
        if (op.kind === "circuit_break" || req.targetActivationID === "last_known_good") {
          const seen = new Set([active.id])
          while (dest && dest.commit_sha !== "factory") {
            if (seen.has(dest.id)) throw new RsiDomainError("genome_corrupt")
            seen.add(dest.id)
            const stats = Repo.healthStats(db, dest.id)
            const imported = Store.row(db, dest.id).kind === "import"
            if (dest.commit_sha !== active.commit_sha && !stats.failures && (stats.verified || imported)) break
            dest = dest.recovery_id ? activation(db, scopeKey, dest.recovery_id) : null
          }
        }
        activate(db, ctx, scope, dest?.commit_sha ?? "factory", expected, dest?.recovery_id ?? null)
      })
    }
    // Skills in the deployed layer are already active. Acknowledging that fact
    // needs the deployment fence, but no model, proposal or new generation.
    if (op.kind === "skill" && req.action === "activate") {
      return publish(ctx, "noop", (db, { expected }) => {
        if (!tree(scope, expected.commitSha).has(`skills/${req.skillName}/SKILL.md`))
          throw new RsiDomainError("generation_not_found")
        Store.finish(db, op, "noop", "no_changes")
      })
    }
    const { globalBase, policy, repo_path, daily_micro } = Database.use((db) => {
      assertDeployment(db, req.expected)
      return { globalBase: deployment(db, "global")!, ...pointer(db, scopeKey) }
    })
    if (req.automatic && !policy.autoEvolveEnabled) throw new RsiDomainError("operator_policy_denied")
    const model = await modelContext(scope)
    // Offline edits and inverse diffs remain reviewable even without a model.
    if (!model.modelID && op.kind !== "edit" && op.kind !== "revert") throw new RsiDomainError("model_not_configured")
    const limits = evolutionPolicy(
      policy,
      daily_micro,
      EffectiveGenome.resolveMetaPolicy({ projectID: scope.projectID, ignoreAmbientPin: true }),
    )
    ctx.maxCost = limits.maxCost
    ctx.model = model
    if (op.kind === "evolve" && req.mode === "curate") {
      const requested = (req as RsiEvolveRequest).targetModules
      if (requested) limits.allowedModules = limits.allowedModules.filter((kind) => requested.includes(kind))
      Database.immediateTransaction((db) => {
        Ledger.assertRunning(db, ctx)
        db.update(Ops).set({ phase: "curating", updated_ms: Date.now() }).where(eq(Ops.id, operationID)).run()
        RsiConversation.notifyStateInTransaction(db, correlationID)
      })
      const outcome = await RsiRuntimeCurator.curate({
        correlationID,
        requirements: observationRequirements(policy),
        note: typeof req.note === "string" ? req.note : undefined,
        window: op.result?.window as ObservationWindow | undefined,
        now: op.created_ms,
        operationID,
        scope: scope.scope,
        projectID: scope.projectID,
        activeActivationID: req.expected.activationID,
        maxTier: (typeof req.maxTier === "number" ? req.maxTier : 2) as RsiTier,
        limits,
        abort: ctx.signal,
      })
      return publish(ctx, outcome.action === "noop" ? "noop" : "change", (db) => {
        if (outcome.action === "noop") {
          Store.finish(db, op, "noop", outcome.reasonCode, {
            audit: {
              title: "Gateway window curation: no evolution needed",
              summary: outcome.summary,
            },
            details: { curation: outcome.digest, summary: outcome.summary },
          })
          return
        }
        const now = Date.now()
        const childIdem = `curated:${operationID}`
        const childOp = db
          .insert(Ops)
          .values({
            id: crypto.randomUUID(),
            scope_key: scopeKey,
            correlation_id: correlationID,
            idem: childIdem,
            kind: "evolve",
            request: {
              scope: scope.scope,
              projectID: scope.projectID,
              expected: req.expected,
              idempotencyKey: childIdem,
              automatic: Boolean(req.automatic),
              ...(typeof req.note === "string" ? { note: req.note } : {}),
              mode: outcome.mode,
              maxTier: outcome.maxTier,
              ...(outcome.targetModules ? { targetModules: outcome.targetModules } : {}),
              curation: outcome.curation,
            },
            state: "queued",
            phase: "queued",
            due_ms: now,
            created_ms: now,
            updated_ms: now,
          })
          .returning()
          .get()
        // The parent's finish schedules state.updated after the child insert commits.
        Store.finish(db, op, "done", "evolution_requested", {
          audit: {
            modules: outcome.targetModules,
            title: `Gateway window curation -> ${outcome.mode}`,
            summary: outcome.curation.summary,
          },
          details: {
            curation: outcome.curation,
            digest: outcome.digest,
            requestedOperationID: childOp.id,
            requestedMode: outcome.mode,
            targetModules: outcome.targetModules ?? [],
            maxTier: outcome.maxTier,
          },
        })
        if (options?.wake) {
          const wake = options.wake
          Database.effect(() => wake(childOp))
        }
      })
    }
    if (op.kind === "evolve" && (req.mode === "qualify" || req.mode === "ablate")) {
      const base = tree(scope, req.expected.commitSha)
      const global = tree({ scope: "global", projectID: null }, globalBase.commitSha)
      const baseTreeOID =
        req.expected.commitSha === "factory"
          ? GenomeTreeCache.factoryRevision()
          : gitTreeOID(repo_path, req.expected.commitSha)
      const projectBase = scope.scope === "project" ? req.expected : null
      const genome = EffectiveGenome.compile(global, projectBase ? base : new Map(), {
        projectID: scope.projectID,
        globalCommit: globalBase.commitSha,
        projectCommit: projectBase?.commitSha ?? "factory",
        factoryRevision: GenomeTreeCache.factoryRevision(),
        ...model,
      })
      const ablation =
        req.mode === "ablate" ? EffectiveGenome.ablate(genome, String(req.skillName), scope.scope) : undefined
      const candidate = ablation?.tree ?? base
      const candidateTreeOID = ablation
        ? gitTreeOID(
            repo_path,
            createGitCommitPlumbing({
              operationID,
              repoDir: repo_path,
              tree: candidate,
              parentCommits: [],
              message: "Skill ablation",
            }),
          )
        : baseTreeOID
      const basis: GenerationBasis = {
        scope,
        operationID,
        correlationID,
        searchParent: req.expected.commitSha,
        deploymentBase: req.expected,
        gitParent: null,
        globalBase,
        projectBase,
        factoryRevision: genome.identity.factoryRevision,
        operatorPolicyRevision: policy.revision,
        ...model,
        candidateTreeOID,
        searchChangedAssets: [],
        effectiveChangedAssets: computeChangedAssets(base, candidate).changed,
        effectiveTier: computeChangedAssets(base, candidate).maxRequiredTier,
        effectiveModules: [],
        logicalAssetCount: 0,
        netBytesDelta: 0,
      }
      const experiment = ablation
        ? { purpose: "ablation" as const, bundleOID: ablation.bundleOID }
        : {
            purpose: "qualification" as const,
            request: RsiQualificationSchema.parse(req.qualification),
          }
      const result = await RsiEvaluator.evaluateGeneration(
        ctx,
        basis,
        { global, base, candidate, baseTreeOID },
        experiment,
      )
      return publish(ctx, "measurement", (db) => {
        checkBasis(db, basis)
        if (experiment.purpose === "qualification" && result.state === "passed") {
          const status = EvalBank.calibrate(db, result.capsuleRevisionIDs[0]!)
          if (status === "superseded") return Store.finish(db, op, status, status, { details: { ...result } })
        }
        Store.finish(db, op, result.state === "passed" ? "done" : "rejected", result.reason ?? result.state, {
          details: { ...result },
        })
      })
    }
    const resumed =
      op.basis && op.commit_sha && op.result?.proposal
        ? {
            basis: op.basis as unknown as GenerationBasis,
            sha: op.commit_sha,
            proposal: op.result.proposal as Proposal,
          }
        : undefined
    if (resumed) {
      Database.use((db) => checkBasis(db, resumed.basis))
      if (
        resumed.basis.configRevision !== model.configRevision ||
        resumed.basis.priceRevision !== model.priceRevision ||
        resumed.basis.apiModelID !== model.apiModelID ||
        resumed.basis.modelID !== model.modelID
      )
        throw new RsiDomainError("model_identity_mismatch")
    }
    const proposal = resumed ? resumed.proposal : await proposalFor(ctx, scope, req, model.modelFamily)
    if (!proposal)
      return publish(ctx, "noop", (db) => {
        Store.finish(db, op, "noop", "no_proposal")
      })
    const active = tree(scope, req.expected.commitSha)
    const global = tree({ scope: "global", projectID: null }, globalBase.commitSha)
    const candidate = prepare(
      { intent: proposal, scope, expected: req.expected, idempotencyKey: req.idempotencyKey, correlationID },
      active,
      global,
      model.modelFamily,
      limits,
    )
    if (!candidate.changes.deploymentChangedAssets.length) {
      return publish(ctx, "noop", (db) => {
        assertDeployment(db, globalBase)
        Store.finish(db, op, "noop", "no_changes")
      })
    }
    if (scope.scope === "global") {
      Database.use((db) => assertGlobalProjectCompatibility(db, candidate.tree, active, model.modelFamily))
    }
    ensureGenomeExpertSquadBridge()
    if (candidate.changes.effectiveModules.includes("expert_squad")) {
      const changedSquadIDs = new Set(
        candidate.changes.deploymentChangedAssets
          .filter((item) => item.kind === "expert_squad")
          .map((item) => item.key.split("/")[1]!)
          .filter(Boolean),
      )
      if (changedSquadIDs.size > 0) {
        const compiled = EffectiveGenome.compile(
          scope.scope === "project" ? global : candidate.tree,
          scope.scope === "project" ? candidate.tree : new Map(),
          {
            globalCommit: globalBase.commitSha,
            projectCommit: scope.scope === "project" ? req.expected.commitSha : "factory",
            projectID: scope.projectID,
            modelFamily: model.modelFamily,
            factoryRevision: GenomeTreeCache.factoryRevision(),
          },
        )
        for (const squadID of changedSquadIDs) {
          const squad = compiled.expertSquads.get(squadID)
          if (!squad) continue
          await verifyGenomeExpertSquadRuntimeLoad(squad)
        }
      }
    }
    if (resumed) {
      const saved = tree(scope, resumed.sha)
      if (
        computeChangedAssets(saved, candidate.tree).changed.length ||
        gitTreeOID(repo_path, resumed.sha) !== resumed.basis.candidateTreeOID
      )
        throw new RsiDomainError("genome_corrupt")
      const manifest = saved.get("genome.json")!
      candidate.tree.set("genome.json", manifest)
      candidate.manifest = JSON.parse(manifest)
    }
    const { manifest, changes } = candidate
    ctx.signal.throwIfAborted()
    const sha =
      resumed?.sha ??
      createGitCommitPlumbing({
        operationID,
        repoDir: repo_path,
        tree: candidate.tree,
        parentCommits: manifest.parent_commits,
        message: manifest.title,
      })
    const basis: GenerationBasis = resumed?.basis ?? {
      ...changes,
      limits,
      scope,
      operationID,
      correlationID,
      deploymentBase: req.expected,
      globalBase,
      projectBase: scope.scope === "project" ? req.expected : null,
      factoryRevision: GenomeTreeCache.factoryRevision(),
      operatorPolicyRevision: policy.revision,
      ...model,
      candidateTreeOID: gitTreeOID(repo_path, sha),
    }
    Database.immediateTransaction((db) => {
      Ledger.assertRunning(db, ctx)
      checkBasis(db, basis)
      db.update(Ops)
        .set({
          phase: "evaluating",
          result: { ...ctx.op.result, proposal },
          basis: { ...basis },
          commit_sha: sha,
          updated_ms: Date.now(),
        })
        .where(eq(Ops.id, operationID))
        .run()
      RsiConversation.notifyStateInTransaction(db, correlationID)
    })
    const {
      reports,
      replayPlanID,
      state: planState,
      reason: planReason,
      skillBenefit,
    } = await RsiEvaluator.evaluateGeneration(ctx, basis, {
      base: active,
      candidate: candidate.tree,
      global,
      baseTreeOID:
        req.expected.commitSha === "factory" ? basis.factoryRevision : gitTreeOID(repo_path, req.expected.commitSha),
    })
    Database.immediateTransaction((db) => {
      Ledger.assertRunning(db, ctx)
      RsiConversation.recordInTransaction(db, {
        correlationID,
        operationID,
        scopeKey,
        role: "gateway",
        participant: "gateway",
        kind: "evaluation",
        status: "completed",
        metadata: { replayPlanID, planState, planReason: planReason ?? null, reports, skillBenefit, candidateCommit: sha },
      })
      RsiConversation.notifyStateInTransaction(db, correlationID)
    })
    ctx.signal.throwIfAborted()
    const critic =
      deterministicAntiOverfittingCheck({
        changedEntries: manifest.changed_assets.map((x) => [x.key, candidate.tree.get(x.key) ?? null]),
      }) ??
      (planState === "passed" && skillBenefit?.assisted !== "insufficient" && reports.every((x) => x.total > 0)
        ? await RsiEvolutionEngine.streamIndependentCritic({
            ...scope,
            conversation: { correlationID, operationID, scopeKey },
            note: typeof req.note === "string" ? req.note : undefined,
            proposal: {
              ...proposal,
              action: "propose",
              tier: manifest.tier,
              edits: [...proposal.edits],
              evidenceRefs: [...proposal.evidenceRefs],
            },
            aggregate: { reports, skillBenefit, review: changes.review },
            inspection: candidate.inspection,
            abort: ctx.signal,
          })
        : { verdict: "skipped" as const })
    const meta =
      critic.verdict === "approved" && basis.effectiveModules.includes("meta")
        ? await evaluateMeta(
            ctx,
            basis,
            {
              global,
              base: active,
              candidate: candidate.tree,
              baseTreeOID:
                req.expected.commitSha === "factory"
                  ? basis.factoryRevision
                  : gitTreeOID(repo_path, req.expected.commitSha),
            },
            repo_path,
            limits.allowedModules,
          )
        : undefined
    const evaluation: Evidence = {
      skillBenefit,
      operationID,
      candidateTreeOID: basis.candidateTreeOID,
      baseline: req.expected.activationID,
      critic: critic.verdict,
      review:
        critic.verdict === "skipped"
          ? undefined
          : { notes: critic.notes, reason: "reason" in critic ? critic.reason : undefined },
      reports,
    }
    Database.immediateTransaction((db) => {
      Ledger.assertRunning(db, ctx)
      db.update(Ops)
        .set({
          phase: "deciding",
          result: { ...Store.row(db, operationID).result, evaluation, replayPlanID, planState, meta },
          updated_ms: Date.now(),
        })
        .where(eq(Ops.id, operationID))
        .run()
      RsiConversation.notifyStateInTransaction(db, correlationID)
    })
    const actualModel = await modelContext(scope)
    if (
      actualModel.configRevision !== basis.configRevision ||
      actualModel.apiModelID !== basis.apiModelID ||
      actualModel.modelFamily !== basis.modelFamily ||
      actualModel.modelProviderID !== basis.modelProviderID ||
      actualModel.priceRevision !== basis.priceRevision ||
      actualModel.modelID !== basis.modelID
    )
      throw new RsiDomainError("genome_conflict")
    await publish(ctx, "change", (db) => {
      checkBasis(db, basis)
      if (req.source) assertDeployment(db, req.source as DeploymentRef)
      Repo.verifyGitCommitReadable(scopeKey, repo_path, sha)
      if (gitTreeOID(repo_path, sha) !== basis.candidateTreeOID) throw new RsiDomainError("genome_corrupt")
      const families = eligibleFamilies(db, operationID, basis)
      const eligible = families !== undefined
      const automatic =
        eligible &&
        scope.scope === "project" &&
        basis.effectiveTier <= 2 &&
        policy.autoEvolveEnabled &&
        policy.projectAutoActivation === true &&
        (skillBenefit
          ? skillBenefit.automatic !== "insufficient"
          : automaticProjectBenefit(db, replayPlanID, families))
      const stage = eligible && !automatic
      db.insert(Generation)
        .values({
          ...scope,
          scope_key: scopeKey,
          project_id: scope.projectID,
          commit_sha: sha,
          parent_commits: manifest.parent_commits,
          tier: manifest.tier,
          origin: manifest.origin,
          title: manifest.title,
          hypothesis: manifest.hypothesis,
          version_notes: manifest.version_notes,
          changed_assets: manifest.changed_assets,
          status: eligible ? (stage ? "staged_l2" : "active") : "experimental",
          evaluation_status: eligible ? "evaluated" : "unevaluated",
          pass_rate: reports[1]?.rate,
          holdout_pass_rate: reports[3]?.rate,
          genome_bytes: totalTreeBytes(candidate.tree),
          critic_verdict: critic.verdict,
          time_created: manifest.created_at,
          time_updated: Date.now(),
        })
        .onConflictDoNothing()
        .run()
      if (eligible && !stage) return activate(db, { ...ctx, op: Store.row(db, operationID) }, scope, sha, req.expected)
      if (stage) Store.supersede(db, scopeKey, "stage")
      Store.finish(
        db,
        Store.row(db, operationID),
        stage ? "staged" : "rejected",
        stage
          ? "approval_required"
          : meta && meta.state !== "passed"
            ? "meta_" + meta.state
            : (planReason ??
              (planState === "passed"
                ? critic.verdict === "approved"
                  ? "insufficient_evidence"
                  : "critic_" + critic.verdict
                : "evaluation_incomplete")),
        {
          commit: sha,
          event: stage ? "stage" : "audit",
          audit: { title: manifest.title, summary: manifest.version_notes, modules: basis.effectiveModules },
          details: { evaluation, tier: manifest.tier, changedAssets: manifest.changed_assets },
        },
      )
    })
  }
}
