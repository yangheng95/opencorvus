import { intervention } from "./skill-exposure"
import { isDeepStrictEqual } from "node:util"
import { assistedCoverage, globalEvidence } from "./generalization"
import { Database, sql } from "@/storage/db"
import { runtimeProfileID } from "@/snapshot/materialize"
import type { MetaEvaluationPlan } from "./meta-evaluation"
import { EvalBank } from "./eval-bank"
import { EvaluationPlan, KernelLimits, type FrozenPlan, type Arm } from "./evaluation-plan"
import { ReplayHarness } from "./replay-harness"
import { EffectiveGenome } from "./effective-genome"
import { RsiBudgetLedger as Ledger } from "./budget-ledger"
import type { GenerationBasis } from "./generation-basis"
import type { OperationContext } from "./operation-store"
import { pointer } from "./operator-policy"
import { RsiDomainError } from "./types"

const verifierRevision = "3"
type Tree = ReadonlyMap<string, string>
export namespace RsiEvaluator {
  export async function evaluateGeneration(
    ctx: OperationContext,
    basis: GenerationBasis,
    trees: { base: Tree; candidate: Tree; global: Tree; baseTreeOID: string },
    experiment?:
      | { purpose: "ablation"; bundleOID: string }
      | { purpose: "qualification"; request: Parameters<typeof EvalBank.fromOccurrence>[2] }
      | { purpose: "meta"; meta: MetaEvaluationPlan; generation: number; revisionIDs: string[] },
  ) {
    const key = basis.deploymentBase.scopeKey
    const purpose = experiment?.purpose ?? "publication"
    const transition =
      experiment?.purpose === "qualification" &&
      !Database.use((db) =>
        db.get(sql`SELECT 1 FROM rsi_evaluation_plan WHERE op_id=${ctx.operationID} AND purpose='qualification'`),
      )
        ? await EvalBank.checkTransition(key, experiment.request, ctx.signal)
        : undefined
    const { plan, completed } = Database.immediateTransaction((db) => {
      Ledger.assertRunning(db, ctx)
      const existing = db.get<{
        frozen: string
        state: import("./evaluation-plan").PlanOutcome | "running" | "sealed" | "draining"
      }>(
        sql`SELECT frozen,state FROM rsi_evaluation_plan WHERE op_id=${ctx.operationID} AND purpose=${purpose} AND (purpose!='meta' OR json_extract(frozen,'$.generation')=${experiment?.purpose === "meta" ? experiment.generation : 0})`,
      )
      if (existing) {
        const prior: FrozenPlan = JSON.parse(existing.frozen)
        if (
          !isDeepStrictEqual(prior.basis, JSON.parse(JSON.stringify(basis))) ||
          prior.baseTreeOID !== trees.baseTreeOID ||
          prior.runtimeProfileID !== runtimeProfileID() ||
          prior.verifierRevision !== verifierRevision
        )
          throw new RsiDomainError("genome_conflict")
        const state = existing.state
        return {
          plan: prior,
          completed: state === "running" || state === "sealed" || state === "draining" ? undefined : state,
        }
      }
      const capsules =
        experiment?.purpose === "meta"
          ? experiment.revisionIDs.map((id) => EvalBank.read(db, id))
          : experiment?.purpose === "qualification"
            ? [EvalBank.read(db, EvalBank.fromOccurrence(db, key, experiment.request, transition))]
            : EvalBank.eligible(db, key, basis.modelFamily)
      const { policy, daily_micro } = pointer(db, key)
      const costCapMicroUsd = Math.min(
        ctx.maxCost ?? daily_micro,
        policy.planLimitMicro ?? daily_micro,
        policy.operationLimitMicro ?? daily_micro,
        daily_micro,
      )
      const plan: FrozenPlan = {
        id: crypto.randomUUID(),
        operationID: ctx.operationID,
        basis,
        purpose,
        ...(experiment?.purpose === "meta" ? { meta: experiment.meta, generation: experiment.generation } : {}),
        bundleOID: experiment?.purpose === "ablation" ? experiment.bundleOID : undefined,
        baseTreeOID: trees.baseTreeOID,
        candidateTreeOID: basis.candidateTreeOID,
        capsuleRevisionIDs: capsules.map((c) => c.id),
        modelProviderID: basis.modelProviderID,
        modelID: basis.modelID,
        apiModelID: basis.apiModelID,
        runtimeProfileID: runtimeProfileID(),
        verifierRevision,
        priceRevision: basis.priceRevision,
        stepLimits: { regular: KernelLimits.steps, long: KernelLimits.longSteps },
        randomizationSeed: crypto.randomUUID(),
        costCapMicroUsd,
        deadlineMs:
          Date.now() +
          Math.max(
            KernelLimits.timeout,
            capsules.reduce(
              (sum, c) =>
                sum +
                (c.long ? KernelLimits.longTimeout : KernelLimits.timeout) *
                  2 *
                  EvaluationPlan.repetitions({ purpose, basis }, c),
              0,
            ),
          ),
      }
      EvaluationPlan.seal(db, plan, capsules)
      return { plan, completed: undefined }
    })
    const state =
      completed ??
      (await EvaluationPlan.execute(plan.id, ctx, async (frozen, row, capsule, signal) => {
        const project = basis.scope.scope === "project"
        const genome = EffectiveGenome.compile(
          project ? trees.global : trees[row.arm],
          project ? trees[row.arm] : new Map(),
          {
            globalActivationID: basis.globalBase.activationID,
            projectActivationID: basis.projectBase?.activationID,
            globalCommit: basis.globalBase.commitSha,
            projectCommit: basis.projectBase?.commitSha ?? "factory",
            projectID: basis.scope.projectID,
            factoryRevision: basis.factoryRevision,
            configRevision: basis.configRevision,
            modelFamily: basis.modelFamily,
            modelID: basis.modelID,
            apiModelID: basis.apiModelID,
            replayRunID: row.id,
          },
        )
        const stopReplay = new AbortController()
        return Ledger.run(
          {
            ...ctx,
            runID: row.id,
            stopReplay,
            experiment: frozen.meta ? { arm: row.arm, cap: frozen.meta.perArmCostMicroUsd } : undefined,
          },
          async () => {
            try {
              return await ReplayHarness.run(frozen, row, capsule, AbortSignal.any([signal, stopReplay.signal]), genome)
            } catch (error) {
              stopReplay.signal.throwIfAborted()
              throw error
            }
          },
        )
      }))
    const rows = Database.use((db) => EvaluationPlan.results(db, plan.id))
    const reports = [true, false].flatMap((development) =>
      (["base", "candidate"] as Arm[]).map((arm) => {
        const group = rows.filter((r) => r.arm === arm && (JSON.parse(r.context_ref).bucket === "hot") === development)
        const completed = group.filter((r) => r.state === "pass" || r.state === "fail"),
          passed = group.filter((r) => r.state === "pass").length
        return {
          total: completed.length,
          passed,
          plannedTotal: group.length,
          infraErrorCount: group.filter((r) => r.state === "infra").length,
          aborted: state === "cancelled",
          rate: group.length ? passed / group.length : null,
        }
      }),
    )
    const reason =
      plan.purpose === "qualification" && state === "passed" && rows.every((r) => r.state === "fail")
        ? "stable_failure_sample"
        : state === "insufficient" && !intervention(plan, rows).complete
          ? basis.effectiveModules.includes("micro_tool")
            ? "micro_tool_intervention_unproven"
            : "skill_intervention_unproven"
          : rows.map((r) => r.evidence_ref && JSON.parse(r.evidence_ref).reason).find(Boolean)
    return { reports, replayPlanID: plan.id, state, reason, capsuleRevisionIDs: plan.capsuleRevisionIDs }
  }
  export function qualified(db: Database.TxOrDb, operationID: string, planID: string, basis: GenerationBasis) {
    const plan = db.get<{ frozen: string }>(
      sql`SELECT frozen FROM rsi_evaluation_plan WHERE id=${planID} AND op_id=${operationID} AND purpose='publication' AND state='passed'`,
    )
    if (!plan) return false
    const frozen: FrozenPlan = JSON.parse(plan.frozen)
    if (
      frozen.candidateTreeOID !== basis.candidateTreeOID ||
      frozen.basis.deploymentBase.activationID !== basis.deploymentBase.activationID ||
      !frozen.capsuleRevisionIDs.length
    )
      return false
    if (
      frozen.modelProviderID !== basis.modelProviderID ||
      frozen.modelID !== basis.modelID ||
      frozen.apiModelID !== basis.apiModelID ||
      frozen.basis.modelFamily !== basis.modelFamily ||
      frozen.runtimeProfileID !== runtimeProfileID()
    )
      return false
    const members = frozen.capsuleRevisionIDs.map((id) => EvalBank.read(db, id))
    if (
      !members.every(
        (c) =>
          c.state === "eligible" &&
          c.expiresAt > Date.now() &&
          c.modelFamily === basis.modelFamily &&
          c.bucket !== "meta_holdout",
      )
    )
      return false
    if (
      !basis.limits ||
      members.length < basis.limits.minEvidence ||
      basis.effectiveModules.some((m) => !basis.limits!.allowedModules.includes(m))
    )
      return false
    if (
      basis.scope.scope === "global" &&
      basis.effectiveModules.some((m) => m === "skill" || m === "prompt") &&
      !globalEvidence(db, frozen, basis.limits.minProjects).qualified
    )
      return false
    const changes = basis.deploymentChangedAssets ?? []
    const slices = changes.filter((x) => x.key.startsWith("overrides/models/"))
    if (slices.length) {
      if (slices.some((x) => x.key.split("/")[2] !== basis.modelFamily)) return false
      // A shared change needs separate per-family evidence. A single slice
      // cannot certify it for other enabled models.
      if (slices.length !== changes.length) return false
      if (
        !db.get(
          sql`SELECT 1 FROM rsi_capsule_run r JOIN rsi_plan_member m USING(plan_id,pair_id) WHERE r.plan_id=${planID} AND arm='base' AND state='fail' AND json_extract(m.context_ref,'$.bucket')!='hot'`,
        )
      )
        return false
    }
    const rows = EvaluationPlan.results(db, planID)
    const measured = intervention(frozen, rows)
    return (
      measured.complete &&
      assistedCoverage(members.filter((m) => measured.families.has(m.familyID))) === "sufficient" &&
      rows.length > 0 &&
      rows.every((r) => {
        const evidence = JSON.parse(r.evidence_ref ?? "{}")
        return (
          (r.arm === "base" ? ["pass", "fail"].includes(r.state) : r.state === "pass") &&
          evidence.executionSessionID &&
          evidence.verificationRef &&
          evidence.finalWorkspaceTreeOID &&
          db.get(sql`SELECT 1 FROM rsi_budget_reservation WHERE run_id=${r.id} AND state='settled'`)
        )
      }) &&
      !Ledger.totals(db, { planID }).open
    )
  }
}
