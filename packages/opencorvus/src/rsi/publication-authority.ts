import { automaticProjectBenefit } from "./generalization"
import { RsiConversation } from "./conversation"
import { RsiRuntimeCurator } from "./runtime-curator"
import { SkillCrystallizer } from "./skill-crystallizer"
import { evaluateMeta, metaQualified } from "./meta-evaluation"
import { revertEdits } from "./revert"
import { EffectiveGenome } from "./effective-genome"
import { ensureGenomeExpertSquadBridge, verifyGenomeExpertSquadRuntimeLoad } from "./expert-squad-bridge"
import { EvalBank } from "./eval-bank"
import { RsiQualificationSchema } from "./types"
import { Database, eq } from "@/storage/db"
import { RsiOperationStore as Store, type Operation, type OperationContext, type Command } from "./operation-store"
import {
  assertDeployment,
  deployment,
  pointer,
  updatePolicy,
  evolutionPolicy,
  observationRequirements,
} from "./operator-policy"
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
  gitTreeOID,
} from "./genome-repo"
import { RsiEvolutionEngine, deterministicAntiOverfittingCheck } from "./evolution-engine"
import { RsiEvaluator } from "./evaluator"
import { GenomeTreeCache } from "./tree-cache"
import { RsiBudgetLedger as Ledger } from "./budget-ledger"
import { RsiOperationTable as Ops, RsiGenomeGenerationTable as Generation } from "./rsi.sql"
import { RsiDomainError, type DeploymentRef, type ScopeRef } from "./types"

import {
  activation,
  tree,
  warmDeployedProjectTrees,
  assertGlobalProjectCompatibility,
  activate as commitActivation,
  publish,
} from "./publication-commit"
export { assertGlobalProjectCompatibility } from "./publication-commit"

import { createPublicationCommands, sameModelIdentity, type Evidence } from "./publication-commands"

const { command, runCurator, proposalFor, modelContext, eligibleFamilies, checkBasis } = createPublicationCommands<
  Database.TxOrDb, Operation, OperationContext, GenerationBasis,
  ReturnType<typeof evolutionPolicy>, ReturnType<typeof observationRequirements>,
  ReturnType<typeof RsiEvaluator.qualifiedFamilies>, Proposal
>({
  Database, Store, Ledger, RsiConversation, assertDeployment, activation, activate, pointer, updatePolicy,
  publish, warmDeployedProjectTrees, tree, gitTreeOID, Repo, GenomeTreeCache, RsiEvaluator, metaQualified,
  manualAssetEdits, revision, revertEdits, RsiEvolutionEngine, SkillCrystallizer,
  async resolveModel(scope) {
    const [{ Config }, { EffectiveConfig }, { Provider }] = await Promise.all([
      import("@/config/config"),
      import("@/config/effective"),
      import("@/provider/provider"),
    ])
    const config = scope.scope === "global" ? await Config.getGlobal() : await EffectiveConfig.effective()
    if (!config.model) return { config, priceRevision: "" }
    const ref = Provider.parseModel(config.model)
    const model =
      scope.scope === "global"
        ? await Provider.getModelGlobal(ref.providerID, ref.modelID, config)
        : await Provider.getModel(ref.providerID, ref.modelID, { config })
    return { config, model, priceRevision: model.cost.available ? Ledger.quote(model).priceRevision : "" }
  },
  markCurating(db, operationID) {
    db.update(Ops).set({ phase: "curating", updated_ms: Date.now() }).where(eq(Ops.id, operationID)).run()
  },
  insertChild: (db, row) => db.insert(Ops).values(row).returning().get(),
  curate: RsiRuntimeCurator.curate,
})

function activate(...args: Parameters<typeof commitActivation>) {
  const [db, , , , expected] = args
  commitActivation(...args)
  if (deployment(db, expected.scopeKey)?.activationID !== expected.activationID)
    RsiConversation.invalidateDeploymentInTransaction(db, expected.activationID)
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
    const handled = command(ctx, scope, req)
    if (handled) return handled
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
      return runCurator(ctx, scope, req, limits, observationRequirements(policy), options)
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
      if (!sameModelIdentity(resumed.basis, model)) throw new RsiDomainError("model_identity_mismatch")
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
      capsuleRevisionIDs,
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
        metadata: {
          replayPlanID,
          planState,
          planReason: planReason ?? null,
          reports,
          skillBenefit,
          candidateCommit: sha,
        },
      })
      RsiConversation.notifyStateInTransaction(db, correlationID)
    })
    ctx.signal.throwIfAborted()
    const critic =
      deterministicAntiOverfittingCheck({
        capsuleRevisionIDs,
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
    const evaluation: Evidence<typeof skillBenefit> = {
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
    if (!sameModelIdentity(basis, actualModel)) throw new RsiDomainError("genome_conflict")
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
        (skillBenefit ? skillBenefit.automatic !== "insufficient" : automaticProjectBenefit(db, replayPlanID, families))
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
          details: {
            evaluation,
            tier: manifest.tier,
            changedAssets: manifest.changed_assets,
            notesSource: manifest.version_notes_source ?? "generated",
            hypothesis: manifest.hypothesis,
          },
        },
      )
    })
  }
}
