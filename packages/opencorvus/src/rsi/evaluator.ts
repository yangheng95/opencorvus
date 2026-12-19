import { KernelLimits } from "./kernel-limits"
import { intervention } from "./skill-exposure"
import { isDeepStrictEqual } from "node:util"
import { publicationFamilies, globalEvidence } from "./generalization"
import { Database, sql } from "@/storage/db"
import { runtimeProfileID } from "@/snapshot/materialize"
import type { MetaEvaluationPlan } from "./meta-evaluation"
import { EvalBank } from "./eval-bank"
import { EvaluationPlan, type FrozenPlan, type Arm } from "./evaluation-plan"
import { ReplayHarness } from "./replay-harness"
import { EffectiveGenome } from "./effective-genome"
import { RsiBudgetLedger as Ledger } from "./budget-ledger"
import type { GenerationBasis } from "./generation-basis"
import type { OperationContext } from "./operation-store"
import { pointer } from "./operator-policy"
import { RsiDomainError } from "./types"

export const verifierRevision = "5"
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
    let reason: string | undefined
    if (plan.purpose === "qualification" && state === "passed" && rows.every((r) => r.state === "fail"))
      reason = "stable_failure_sample"
    else if (state === "insufficient" && rows.some((r) => r.state === "infra")) reason = EvaluationPlan.inputUnavailable
    else if (state === "insufficient" && !intervention(plan, rows).complete)
      reason = basis.effectiveModules.includes("micro_tool")
        ? "micro_tool_intervention_unproven"
        : "skill_intervention_unproven"
    else reason = rows.map((r) => r.evidence_ref && JSON.parse(r.evidence_ref).reason).find(Boolean)
    return { reports, replayPlanID: plan.id, state, reason, capsuleRevisionIDs: plan.capsuleRevisionIDs }
  }
  export function qualifiedFamilies(db: Database.TxOrDb, operationID: string, planID: string, basis: GenerationBasis) {
    const plan = db.get<{ frozen: string }>(
      sql`SELECT frozen FROM rsi_evaluation_plan WHERE id=${planID} AND op_id=${operationID} AND purpose='publication' AND state='passed'`,
    )
    if (!plan) return
    const frozen: FrozenPlan = JSON.parse(plan.frozen)
    if (
      frozen.id !== planID ||
      frozen.operationID !== operationID ||
      basis.operationID !== operationID ||
      frozen.purpose !== "publication" ||
      frozen.verifierRevision !== verifierRevision ||
      frozen.candidateTreeOID !== basis.candidateTreeOID ||
      !isDeepStrictEqual(frozen.basis, JSON.parse(JSON.stringify(basis))) ||
      !frozen.capsuleRevisionIDs.length
    )
      return
    if (
      frozen.modelProviderID !== basis.modelProviderID ||
      frozen.modelID !== basis.modelID ||
      frozen.apiModelID !== basis.apiModelID ||
      frozen.basis.modelFamily !== basis.modelFamily ||
      frozen.runtimeProfileID !== runtimeProfileID()
    )
      return
    const members = frozen.capsuleRevisionIDs.map((id) => EvalBank.read(db, id))
    if (
      !members.every(
        (c) =>
          c.state === "eligible" &&
          c.expiresAt > Date.now() &&
          c.modelFamily === basis.modelFamily &&
          c.workspace.runtimeProfileID === frozen.runtimeProfileID &&
          c.scopeKey === basis.deploymentBase.scopeKey &&
          c.bucket !== "meta_holdout",
      )
    )
      return
    if (!basis.limits || basis.effectiveModules.some((m) => !basis.limits!.allowedModules.includes(m))) return
    // Revalidate the sealed membership and every repetition at approval.
    // A partial plan can still exceed the publication coverage minimum.
    const sealed = db.all<{ pair_id: string; revision_id: string; context_ref: string; repeats: number }>(
      sql`SELECT pair_id,revision_id,context_ref,repeats FROM rsi_plan_member WHERE plan_id=${planID}`,
    )
    const revisions = new Map(members.map((member) => [member.familyID, member]))
    if (sealed.length !== members.length || revisions.size !== members.length) return
    const rows = EvaluationPlan.results(db, planID)
    const attempts = new Set(rows.map((row) => JSON.stringify([row.pair_id, row.arm, row.rep])))
    for (const member of sealed) {
      const current = revisions.get(member.pair_id)
      if (
        !current ||
        current.id !== member.revision_id ||
        member.repeats !== EvaluationPlan.repetitions(frozen, current) ||
        !isDeepStrictEqual(JSON.parse(member.context_ref), current)
      )
        return
      for (let rep = 1; rep <= member.repeats; rep++)
        for (const arm of ["base", "candidate"])
          if (!attempts.delete(JSON.stringify([member.pair_id, arm, rep]))) return
    }
    if (attempts.size) return
    const families = publicationFamilies(frozen, rows)
    if (!families) return
    let demonstrated = false
    for (const { pair, baseStable, candidateStable, delta } of EvaluationPlan.comparisons(rows)) {
      if (!baseStable || !candidateStable || delta < 0) return
      if (delta > 0 && families.has(pair) && revisions.get(pair)!.bucket !== "hot") demonstrated = true
    }
    if (
      basis.scope.scope === "global" &&
      basis.effectiveModules.some((m) => m === "skill" || m === "prompt" || m === "expert_squad") &&
      !globalEvidence(db, frozen, basis.limits.minProjects, families).qualified
    )
      return
    const changes = basis.deploymentChangedAssets ?? []
    const slices = changes.filter((x) => x.key.startsWith("overrides/models/"))
    if (slices.length) {
      if (slices.some((x) => x.key.split("/")[2] !== basis.modelFamily)) return
      // A shared change needs separate per-family evidence. A single slice
      // cannot certify it for other enabled models.
      if (slices.length !== changes.length) return
      if (!demonstrated) return
    }
    if (
      rows.every((r) => {
        const evidence = JSON.parse(r.evidence_ref ?? "{}")
        return (
          ["pass", "fail"].includes(r.state) &&
          evidence.executionSessionID &&
          evidence.verificationRef &&
          evidence.finalWorkspaceTreeOID &&
          db.get(sql`SELECT 1 FROM rsi_budget_reservation WHERE run_id=${r.id} AND state='settled'`)
        )
      }) &&
      !Ledger.totals(db, { planID }).open
    )
      return families
  }
}
