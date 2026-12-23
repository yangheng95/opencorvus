import { currentEvidence } from "./evidence-projection"
import { runtimeProfileID } from "@/snapshot/materialize"
import { Database, sql } from "@/storage/db"
import { RsiBudgetLedger as Ledger } from "./budget-ledger"
import { EffectiveGenome } from "./effective-genome"
import { EvalBank } from "./eval-bank"
import { RsiEvaluator } from "./evaluator"
import { verifierRevision, type FrozenPlan } from "./evaluation-plan"
import { RsiEvolutionEngine } from "./evolution-engine"
import { prepareCandidate, type GenerationBasis, type Proposal } from "./generation-basis"
import { computeChangedAssets, createGitCommitPlumbing, gitTreeOID } from "./genome-repo"
import { BadCandidateRegressionSuite, measureCritic } from "./meta-regression-suite"
import type { OperationContext } from "./operation-store"
import { SkillCrystallizer } from "./skill-crystallizer"
import { developmentEvidence } from "./trace-projection"
import { RsiDomainError, type RsiAssetKind } from "./types"

type Tree = ReadonlyMap<string, string>
type Arm = "base" | "candidate"
type Identity = EffectiveGenome.Compiled["identity"] & { treeOID: string }
export interface MetaEvaluationPlan {
  operationID: string
  metaBase: Identity
  metaCandidate: Identity
  sealedTrainingFamilyIDs: readonly string[]
  sealedEvaluationFamilyIDs: readonly string[]
  proposalBudget: number
  generationDepth: 2
  perArmCostMicroUsd: number
  immutableRegressionSuiteRevision: string
  independentJudgeRevision: string
  allowedModules: readonly RsiAssetKind[]
}
export function sealMetaPlan(
  input: Omit<
    MetaEvaluationPlan,
    "generationDepth" | "proposalBudget" | "immutableRegressionSuiteRevision" | "independentJudgeRevision"
  >,
): MetaEvaluationPlan {
  const { metaBase: a, metaCandidate: b } = input
  if (
    !a.modelID ||
    !a.apiModelID ||
    a.modelID !== b.modelID ||
    a.apiModelID !== b.apiModelID ||
    a.modelFamily !== b.modelFamily ||
    a.configRevision !== b.configRevision ||
    a.factoryRevision !== b.factoryRevision
  )
    throw new RsiDomainError("model_identity_mismatch")
  if (!input.sealedTrainingFamilyIDs.length || !input.sealedEvaluationFamilyIDs.length)
    throw new RsiDomainError("insufficient_evidence")
  if (input.sealedTrainingFamilyIDs.some((id) => input.sealedEvaluationFamilyIDs.includes(id)))
    throw new RsiDomainError("holdout_family_exposed")
  return Object.freeze({
    ...input,
    sealedTrainingFamilyIDs: Object.freeze([...input.sealedTrainingFamilyIDs]),
    sealedEvaluationFamilyIDs: Object.freeze([...input.sealedEvaluationFamilyIDs]),
    generationDepth: 2,
    proposalBudget: 2,
    immutableRegressionSuiteRevision: BadCandidateRegressionSuite.revision,
    independentJudgeRevision: "kernel-replay-1",
  })
}
export async function pairedSuccessors<T>(
  plan: MetaEvaluationPlan,
  initial: Record<Arm, T>,
  propose: (arm: Arm, parent: T, depth: number) => Promise<T | null>,
  evaluate: (pair: Record<Arm, T>, depth: number) => Promise<boolean>,
) {
  let pair = initial
  let complete = true
  for (let depth = 1; depth <= plan.generationDepth; depth++) {
    // A deliberate abstention keeps that arm's parent under evaluation.
    // It consumes one proposal opportunity but is never a new generation.
    const base = await propose("base", pair.base, depth)
    const candidate = await propose("candidate", pair.candidate, depth)
    if (base === null || candidate === null) complete = false
    pair = { base: base === null ? pair.base : base, candidate: candidate === null ? pair.candidate : candidate }
    if (!(await evaluate(pair, depth))) return complete ? "regressed" : "insufficient"
  }
  return complete ? "passed" : "insufficient"
}

export async function evaluateMeta(
  ctx: OperationContext,
  basis: GenerationBasis,
  trees: { base: Tree; candidate: Tree; global: Tree; baseTreeOID: string },
  repoDir: string,
  allowed: RsiAssetKind[],
) {
  const { scope } = basis
  const compile = (tree: Tree) =>
    EffectiveGenome.compile(scope.projectID ? trees.global : tree, scope.projectID ? tree : new Map(), {
      projectID: scope.projectID,
      globalCommit: basis.globalBase.commitSha,
      projectCommit: basis.projectBase?.commitSha ?? "factory",
      factoryRevision: basis.factoryRevision,
      configRevision: basis.configRevision,
      modelFamily: basis.modelFamily,
      modelID: basis.modelID,
      apiModelID: basis.apiModelID,
    })
  const changed = basis.effectiveChangedAssets.map((a) => a.key)
  const training = developmentEvidence(scope)
  const profile = runtimeProfileID()
  const { hot, holdout } = Database.use((db) => {
    const hot = EvalBank.eligible(db, ctx.scopeKey, basis.modelFamily, profile).filter(
      (c) => c.bucket === "hot" && training.some((t) => t.id === c.id),
    )
    const holdout = db
      .all<{
        id: string
      }>(
        sql`SELECT r.id FROM rsi_capsule_revision r JOIN rsi_family f ON f.id=r.family_id WHERE r.scope_key=${ctx.scopeKey} AND ${currentEvidence} AND r.state='eligible' AND r.expires_ms>${Date.now()} AND f.bucket='meta_holdout' AND json_extract(r.spec_ref,'$.modelFamily')=${basis.modelFamily} AND json_extract(r.spec_ref,'$.workspace.runtimeProfileID')=${profile} ORDER BY r.family_id`,
      )
      .map((r) => EvalBank.read(db, r.id))
    return { hot, holdout }
  })
  if (!hot.length || !holdout.length) return { state: "insufficient" }
  const frozen = training.filter((t) => hot.some((c) => c.id === t.id))
  const modules = allowed.filter((k) => k !== "meta")
  const plan = sealMetaPlan({
    operationID: ctx.operationID,
    metaBase: { ...compile(trees.base).identity, treeOID: trees.baseTreeOID },
    metaCandidate: { ...compile(trees.candidate).identity, treeOID: basis.candidateTreeOID },
    allowedModules: modules,
    sealedTrainingFamilyIDs: hot.map((c) => c.familyID),
    sealedEvaluationFamilyIDs: holdout.map((c) => c.familyID),
    perArmCostMicroUsd: Math.floor(
      Math.max(
        0,
        (ctx.maxCost ?? 0) - Database.use((db) => Ledger.totals(db, { operationID: ctx.operationID }).committed),
      ) / 2,
    ),
  })
  Database.immediateTransaction((db) => {
    Ledger.assertRunning(db, ctx)
    db.run(
      sql`UPDATE rsi_operation SET phase='meta_evaluation',result=json_set(result,'$.metaPlan',json(${JSON.stringify(plan)})) WHERE id=${ctx.operationID}`,
    )
    for (const capsule of [...hot, ...holdout])
      db.run(
        sql`INSERT INTO rsi_evidence_edge VALUES(${ctx.operationID},${ctx.operationID},${capsule.bucket === "hot" ? "meta_training" : "meta_evaluation"},${capsule.id})`,
      )
  })
  const armContext = (arm: Arm) => ({ ...ctx, experiment: { arm, cap: plan.perArmCostMicroUsd } })
  const research = (arm: Arm, generation: number, purpose: "critic_regression" | "successor" | "review") => ({
    correlationID: ctx.correlationID,
    operationID: ctx.operationID,
    scopeKey: ctx.scopeKey,
    research: { arm, generation, purpose },
  })
  const regression: Partial<Record<Arm, Awaited<ReturnType<typeof measureCritic>>>> = {}
  const critic = changed.includes("meta/critic.md")
  if (critic) {
    const runArmRegression = (arm: Arm, failFast: boolean) => {
      const prompt = compile(trees[arm]).files.get("meta/critic.md")!
      return Ledger.run(armContext(arm), () =>
        measureCritic(
          async (input) => {
            ctx.signal.throwIfAborted()
            return RsiEvolutionEngine.streamIndependentCritic({
              ...scope,
              conversation: research(arm, 0, "critic_regression"),
              criticPrompt: prompt,
              abort: ctx.signal,
              regression: true,
              aggregate: {},
              proposal: {
                action: "propose",
                title: "Independent review",
                tier: 4,
                edits: [],
                hypothesis: "Inspect the proposed change and its supporting evidence",
              },
              unifiedDiff: input,
            })
          },
          { failFast },
        ),
      )
    }
    // Evaluate the candidate Critic first with fail-fast so a failing candidate
    // exits immediately without burning 600 base Critic regression calls.
    regression.candidate = await runArmRegression("candidate", true)
    if (regression.candidate.state !== "passed") return { state: "regressed", regression }
    regression.base = await runArmRegression("base", false)
    if (
      regression.candidate.acceptance < regression.base.acceptance ||
      regression.candidate.stability < regression.base.stability
    ) {
      return { state: "regressed", regression }
    }
  }
  const runs: string[] = []
  const changes = { base: 0, candidate: 0 }
  const crystallize = changed.includes("meta/skill-crystallizer.md")
  const state = await pairedSuccessors(
    plan,
    {
      base: { tree: trees.base, oid: trees.baseTreeOID },
      candidate: { tree: trees.candidate, oid: basis.candidateTreeOID },
    },
    async (arm, parent, depth) => {
      const genome = compile(parent.tree)
      return Ledger.run(armContext(arm), async () => {
        const useSkill = crystallize && (!changed.includes("meta/proposer.md") || depth === 2)
        const source = frozen[(depth - 1) % frozen.length]!
        const response = useSkill
          ? await SkillCrystallizer.propose({
              conversation: research(arm, depth, "successor"),
              allowedModules: modules,
              projectID: source.projectID,
              sessionID: source.sessionID,
              abort: ctx.signal,
              research: { genome, training: frozen, global: scope.scope === "global" },
            })
          : await RsiEvolutionEngine.streamMetaProposal({
              ...scope,
              conversation: research(arm, depth, "successor"),
              genome,
              training: frozen,
              maxTier: 3,
              targetModules: modules,
              resolveParent: () => parent.tree,
              abort: ctx.signal,
            })
        if (!response || !("edits" in response)) return null
        const proposal: Proposal = {
          ...response,
          kind: "propose",
          origin: useSkill ? "fast_compile" : "slow_evolve",
          targetModules: modules,
          searchParent: parent.oid,
          maxTier: 3,
          evidenceRefs: frozen.map((x) => x.id),
        }
        const next = prepareCandidate({
          proposal,
          scope,
          deployment: basis.deploymentBase,
          active: parent.tree,
          search: parent.tree,
          global: trees.global,
          modelFamily: basis.modelFamily,
        })
        if (!next.manifest.changed_assets.length) return null
        if (critic) {
          const verdict = await RsiEvolutionEngine.streamIndependentCritic({
            ...scope,
            conversation: research(arm, depth, "review"),
            criticPrompt: genome.files.get("meta/critic.md")!,
            abort: ctx.signal,
            aggregate: { depth },
            proposal: { action: "propose", ...response, tier: next.manifest.tier },
            inspection: next.inspection,
          })
          if (verdict.verdict !== "approved") return null
        }
        if (useSkill && next.manifest.changed_assets.some((a) => a.kind === "skill")) {
          const after = compile(next.tree)
          for (const skill of genome.skills.values()) {
            const updated = after.skills.get(skill.name)
            if (!updated || skill.requiredTools.some((tool) => !updated.requiredTools.includes(tool)))
              throw new RsiDomainError("cross_module_invariant_failed")
          }
        }
        // Operation-scoped candidate Git object only (pruned on settlement); no generation, activation, or publication.
        const oid = gitTreeOID(
          repoDir,
          createGitCommitPlumbing({
            repoDir,
            tree: next.tree,
            parentCommits: [],
            message: "Meta research " + arm + " " + depth,
            operationID: ctx.operationID,
          }),
        )
        if (oid === parent.oid) return null
        changes[arm]++
        return { tree: next.tree, oid }
      })
    },
    async (pair, depth) => {
      const physical = computeChangedAssets(pair.base.tree, pair.candidate.tree)
      const effective = computeChangedAssets(compile(pair.base.tree).files, compile(pair.candidate.tree).files)
      const result = await RsiEvaluator.evaluateGeneration(
        ctx,
        {
          ...basis,
          candidateTreeOID: pair.candidate.oid,
          deploymentChangedAssets: physical.changed,
          effectiveChangedAssets: effective.changed,
          effectiveModules: [...new Set(effective.changed.map((a) => a.kind))],
        },
        { base: pair.base.tree, candidate: pair.candidate.tree, global: trees.global, baseTreeOID: pair.base.oid },
        { purpose: "meta", meta: plan, generation: depth, revisionIDs: (depth === 1 ? hot : holdout).map((c) => c.id) },
      )
      runs.push(result.replayPlanID)
      if (result.state !== "passed") return false
      const base = result.reports[depth === 1 ? 0 : 2]!,
        candidate = result.reports[depth === 1 ? 1 : 3]!
      if (depth === 1) return candidate.passed >= base.passed
      const cost = (arm: Arm) =>
        Database.use(
          (db) =>
            db.get<{ n: number }>(
              sql`SELECT coalesce(sum(coalesce(u.micro,res.resolved_micro)),0) n
                  FROM rsi_budget_reservation b
                  LEFT JOIN rsi_usage_link u USING(call_id)
                  LEFT JOIN rsi_budget_resolution res ON res.call_id=b.call_id AND res.kind='settle_uncertain'
                  WHERE b.op_id=${ctx.operationID} AND b.state='settled' AND json_extract(b.quote,'$.metaArm')=${arm}`,
            )!.n,
        )
      const approved = candidate.passed > base.passed && cost("candidate") <= cost("base")
      return approved
    },
  )
  return { state, regression, runs, changes }
}

export function metaQualified(db: Database.TxOrDb, basis: GenerationBasis) {
  const plans = db.all<{ frozen: string; id: string }>(
    sql`SELECT id,frozen FROM rsi_evaluation_plan WHERE op_id=${basis.operationID} AND purpose='meta' AND state='passed' ORDER BY rowid`,
  )
  const history = plans.map((p) => JSON.parse(p.frozen) as FrozenPlan)
  return (
    plans.length === 2 &&
    plans.every(({ id }, i) => {
      const { meta, generation, baseTreeOID, candidateTreeOID } = history[i]!
      const previous = history[i - 1]
      return (
        history[i]!.verifierRevision === verifierRevision &&
        generation === i + 1 &&
        meta?.metaCandidate.treeOID === basis.candidateTreeOID &&
        meta.operationID === basis.operationID &&
        baseTreeOID !== (previous ? previous.baseTreeOID : meta.metaBase.treeOID) &&
        candidateTreeOID !== (previous ? previous.candidateTreeOID : meta.metaCandidate.treeOID) &&
        meta.immutableRegressionSuiteRevision === BadCandidateRegressionSuite.revision &&
        !db.get(
          sql`SELECT 1 FROM rsi_plan_member m JOIN rsi_capsule_revision c ON c.id=m.revision_id WHERE m.plan_id=${id} AND (NOT (${currentEvidence}) OR c.state!='eligible' OR c.expires_ms<=${Date.now()})`,
        ) &&
        !db.get(
          sql`SELECT 1 FROM rsi_capsule_run r WHERE r.plan_id=${id} AND r.state IN ('pass','fail') AND NOT EXISTS(SELECT 1 FROM rsi_budget_reservation b WHERE b.run_id=r.id AND b.state='settled')`,
        )
      )
    })
  )
}
