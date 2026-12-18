import fs from "node:fs/promises"
import path from "node:path"
import type { ModelMessage } from "ai"
import z from "zod"
import { sanitizeMemoryText } from "@/memory/sanitize-text"
import { Database, and, eq } from "@/storage/db"
import { Log } from "@/util/log"
import { sliceUtf16 } from "@/util/utf8"
import { RsiAuditLog } from "./audit-log"
import { RsiEvaluator, type CapsuleExecutionRunner, type GenerationEvaluationReport } from "./evaluator"
import {
  GenomeRepository,
  diffGenomeTrees,
  estimateTreeTokenDeltaPct,
  verifyGenomeSmokeBoot,
} from "./genome-repo"
import { GenomeOverlayResolver } from "./overlay-resolver"
import { RsiEvalCapsuleTable, RsiSkillTelemetryTable, type RsiCriticVerdict } from "./rsi.sql"
import { SkillCrystallizer } from "./skill-crystallizer"
import { TraceFilesystem, type MaterializedTraceView } from "./trace-fs"
import {
  GenomeBudgetExhaustedError,
  GenomeManifestSchema,
  classifyGenomeAssetPath,
  rsiScopeKey,
  type RsiAssetKind,
  type RsiEvolveOutcome,
  type RsiGenerationItem,
  type RsiPointerSummary,
  type RsiScope,
  type RsiTier,
} from "./types"

const log = Log.create({ service: "rsi.evolution-engine" })

const ESTIMATED_CYCLE_RESERVATION_USD = 0.08
const MAX_CRITIC_DIFF_CHARS = 32_000

const ProposerResponseSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("noop"),
    reason: z.string(),
  }),
  z.strictObject({
    action: z.literal("propose"),
    title: z.string().trim().min(5).max(200),
    hypothesis: z.string().trim().min(10).max(2000),
    versionNotes: z.string().trim().min(5).max(3000).optional(),
    tier: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
    evidenceRefs: z.array(z.string().min(1)).max(16).optional(),
    edits: z
      .array(
        z.strictObject({
          path: z.string().trim().min(1),
          content: z.string().nullable(),
        }),
      )
      .min(1)
      .max(16),
  }),
])

export type ProposerDecision = z.infer<typeof ProposerResponseSchema>

const CriticResponseSchema = z
  .object({
    verdict: z.enum(["approved", "rejected"]),
    notes: z.string().trim().min(3).max(1000),
  })
  .strict()

export type CriticDecision =
  | z.infer<typeof CriticResponseSchema>
  | { verdict: "inconclusive"; notes: string }

function parseJsonBlock(raw: string): unknown {
  const trimmed = raw.trim()
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  const body = fenced ? fenced[1]!.trim() : trimmed
  const start = body.indexOf("{")
  const end = body.lastIndexOf("}")
  if (start < 0 || end <= start) throw new Error("No JSON object found in model output")
  return JSON.parse(body.slice(start, end + 1))
}

function deterministicAntiOverfittingCheck(input: {
  changedEntries: ReadonlyArray<[string, string | null]>
}): CriticDecision | undefined {
  for (const [assetPath, content] of input.changedEntries) {
    if (content === null) continue
    if (/\bcap_[a-zA-Z0-9]{10,}\b/.test(content) || /\bfake_benchmark_answer\b/i.test(content)) {
      return {
        verdict: "rejected",
        notes: `Rejected overfitting artifact in ${assetPath}: references literal evaluation capsule identifiers`,
      }
    }
  }
  return undefined
}

function recordPerCapsuleOutcomesInTx(
  report: GenerationEvaluationReport,
  now: number,
): void {
  if (report.results.length === 0 || report.evaluationStatus !== "evaluated") return
  Database.immediateTransaction((db) => {
    for (const item of report.results) {
      if (item.infraError) continue
      const cap = db.select().from(RsiEvalCapsuleTable).where(eq(RsiEvalCapsuleTable.id, item.capsuleID)).get()
      if (!cap) continue
      const nextStreak = item.passed ? cap.pass_streak + 1 : 0
      // Never promote already-exposed `hot` capsules into `anchor_holdout`: Holdout buckets
      // remain strictly independent from traces exposed in `.rsi-view/`.
      db.update(RsiEvalCapsuleTable)
        .set({
          pass_streak: nextStreak,
          last_run_passed: item.passed ? 1 : 0,
          time_updated: now,
        })
        .where(eq(RsiEvalCapsuleTable.id, cap.id))
        .run()
    }
  })
}

export namespace RsiEvolutionEngine {
  export interface CycleResult {
    readonly ok: boolean
    readonly outcome: RsiEvolveOutcome
    readonly action: string
    readonly summary: string
    readonly generation: RsiGenerationItem | null
    readonly pointer: RsiPointerSummary
  }

  function selectParentCommit(pointer: RsiPointerSummary): string {
    if (pointer.paretoCommits.length === 0) return pointer.activeCommit
    if (pointer.paretoCommits.length === 1 || Math.random() < 0.7) {
      return pointer.paretoCommits[0]!
    }
    const idx = Math.floor(Math.random() * pointer.paretoCommits.length)
    return pointer.paretoCommits[idx]!
  }

  /**
   * RRSI Ablation Pruner Cycle:
   * - Removes `prune_candidate` skills and provably no-op shadow overrides (comparing FULL effective
   *   layered resolution before vs after removal, accounting for intervening global & model-family layers!).
   * - Derives the exact required blast-radius tier from the actual deleted paths (never hardcoding Tier 1).
   * - Runs isolated Holdout evaluation via `RsiEvaluator.evaluateGeneration`; never fabricates `passRate: 1`.
   */
  export async function runAblationPrunerCycle(input: {
    scope: RsiScope
    projectID?: string | null
    abort?: AbortSignal
    evalRunner?: CapsuleExecutionRunner
  }): Promise<CycleResult> {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    const pointer = await GenomeRepository.ensureInitialized({ scope: input.scope, projectID })
    SkillCrystallizer.refreshLifecycleCandidates({ scope: input.scope, projectID })

    const activeTree = await GenomeRepository.readTree({
      scope: input.scope,
      commitSha: pointer.activeCommit,
      projectID,
    })

    const pruneSkills = Database.use((db) =>
      db
        .select({ name: RsiSkillTelemetryTable.skill_name })
        .from(RsiSkillTelemetryTable)
        .where(
          and(
            eq(RsiSkillTelemetryTable.scope_key, scopeKey),
            eq(RsiSkillTelemetryTable.lifecycle, "prune_candidate"),
          ),
        )
        .all()
        .map((r) => r.name),
    )

    const draft = new Map(activeTree)
    const removedDescriptions: string[] = []
    let requiredTier: RsiTier = 1

    for (const skillName of pruneSkills) {
      let removedAny = false
      for (const key of [...draft.keys()]) {
        if (key.startsWith(`skills/${skillName}/`)) {
          draft.delete(key)
          removedAny = true
        }
      }
      if (removedAny) removedDescriptions.push(`skill:${skillName}`)
    }

    // Compare effective resolved content BEFORE vs AFTER deletion (respecting Global + Model-Family layers!)
    const globalTree =
      input.scope === "project"
        ? await GenomeRepository.readTree({
            scope: "global",
            commitSha: GenomeRepository.getPointerSync("global")?.activeCommit ?? "factory",
          })
        : new Map<string, string>()

    for (const [key, value] of [...draft.entries()]) {
      if (key === "genome.json" || key === "meta/policy.json") continue
      const lowerLayerContent =
        input.scope === "project"
          ? (globalTree.get(key) ?? GenomeOverlayResolver.resolveText(key, { projectID: null, ignoreAmbientPin: true }).content)
          : GenomeOverlayResolver.resolveText(key, { projectID: null, pin: { globalCommit: "factory", projectCommit: "factory", projectID: null, modelFamily: "general", factoryRevision: "" } }).content
      if (lowerLayerContent && lowerLayerContent.trim() === value.trim()) {
        const classified = classifyGenomeAssetPath(key)
        if (classified.tier > requiredTier) requiredTier = classified.tier
        draft.delete(key)
        removedDescriptions.push(`redundant:${key}`)
      }
    }

    if (removedDescriptions.length === 0) {
      return {
        ok: true,
        outcome: "noop",
        action: "noop",
        summary: "Genome is already minimal; no prune candidates or redundant overrides found.",
        generation: null,
        pointer,
      }
    }

    const parentHoldout = await RsiEvaluator.evaluateGeneration({
      scope: input.scope,
      projectID,
      tree: activeTree,
      commitTag: pointer.activeCommit,
      buckets: ["anchor_holdout", "ood_holdout"],
      abort: input.abort,
      runner: input.evalRunner,
    })
    const prunedHoldout = await RsiEvaluator.evaluateGeneration({
      scope: input.scope,
      projectID,
      tree: draft,
      commitTag: `prune-${Date.now().toString(16)}`,
      buckets: ["anchor_holdout", "ood_holdout"],
      abort: input.abort,
      runner: input.evalRunner,
    })

    if (
      parentHoldout.evaluationStatus === "evaluated" &&
      prunedHoldout.evaluationStatus === "evaluated" &&
      prunedHoldout.rate! < parentHoldout.rate!
    ) {
      const summary = `Pruner aborted because Holdout pass rate dropped (${parentHoldout.rate} -> ${prunedHoldout.rate})`
      RsiAuditLog.record({
        scope: input.scope,
        projectID,
        action: "ablation_prune",
        actor: "daemon",
        status: "rejected",
        commitSha: pointer.activeCommit,
        modules: [],
        title: "Ablation Pruner aborted on Holdout regression",
        summary,
        details: {
          parentHoldoutRate: parentHoldout.rate,
          prunedHoldoutRate: prunedHoldout.rate,
          candidates: removedDescriptions,
        },
        costUsd: parentHoldout.costUsd + prunedHoldout.costUsd,
      })
      return {
        ok: false,
        outcome: "rejected",
        action: "retained",
        summary,
        generation: null,
        pointer,
      }
    }

    const tokenDeltaPct = estimateTreeTokenDeltaPct(activeTree, draft)
    const stageForL2 = requiredTier >= 3
    const committed = await GenomeRepository.commitCandidate({
      scope: input.scope,
      projectID,
      parentCommit: pointer.activeCommit,
      expectedActiveCommit: pointer.activeCommit,
      tier: requiredTier,
      origin: "ablation_prune",
      title: `RRSI Ablation Prune (${removedDescriptions.slice(0, 3).join(", ")})`,
      hypothesis: `Remove ${removedDescriptions.length} unused/low-win-rate or redundant Genome assets without Holdout regression.`,
      evaluationStatus: prunedHoldout.evaluationStatus,
      passRate: prunedHoldout.rate,
      holdoutPassRate: prunedHoldout.rate,
      tokenDeltaPct,
      criticVerdict: "skipped",
      criticNotes: `Ablation Pruner reduced Genome tokens by ${tokenDeltaPct}% (${prunedHoldout.evaluationStatus}).`,
      autoActivate: !stageForL2,
      stageForL2,
      mutate(target) {
        target.clear()
        for (const [k, v] of draft.entries()) target.set(k, v)
      },
    })

    const now = Date.now()
    if (!stageForL2 && pruneSkills.length > 0) {
      Database.immediateTransaction((db) => {
        for (const skillName of pruneSkills) {
          db.update(RsiSkillTelemetryTable)
            .set({ lifecycle: "archived", time_updated: now })
            .where(
              and(
                eq(RsiSkillTelemetryTable.scope_key, scopeKey),
                eq(RsiSkillTelemetryTable.skill_name, skillName),
              ),
            )
            .run()
        }
      })
    }

    const updatedPointer = await GenomeRepository.settleBudget({
      scope: input.scope,
      projectID,
      reservedUsd: 0,
      actualUsd: parentHoldout.costUsd + prunedHoldout.costUsd,
      incrementCycle: true,
    })

    return {
      ok: true,
      outcome: stageForL2 ? "staged_l2" : "activated",
      action: stageForL2 ? "staged_l2" : "pruned",
      summary: `Pruned ${removedDescriptions.length} asset(s) (${tokenDeltaPct}% token delta).`,
      generation: committed.generation,
      pointer: updatedPointer,
    }
  }

  /**
   * Slow-Loop Regularized Evolution Cycle:
   * 1. Atomic daily budget reservation (`reserveBudget`) settled in `finally` against `ProviderUsageEventTable`;
   * 2. Pareto parent sampling + `.rsi-view/` raw trace & archive diff materialization;
   * 3. Evidence-grounded Meta-Engineer proposal within `maxTier` & edit budget;
   * 4. Canonical Smoke Boot + real isolated parent-vs-candidate evaluation (`hot` + `anchor_holdout` + `ood_holdout`);
   * 5. Fail-closed Independent Critic on full unified diff;
   * 6. Strict promotion gate: L1 auto-activation ONLY when `evaluationStatus === "evaluated"` with non-regressing
   *    measured scores AND `critic.verdict === "approved"` AND `tier <= 2`; unevaluated or Tier >= 3 stage as `staged_l2`.
   */
  export async function runEvolutionCycle(input: {
    scope: RsiScope
    projectID?: string | null
    maxTier?: RsiTier
    targetModules?: readonly RsiAssetKind[]
    force?: boolean
    abort?: AbortSignal
    proposer?: (ctx: {
      view: MaterializedTraceView
      parentCommit: string
      parentTree: ReadonlyMap<string, string>
      maxTier: RsiTier
      targetModules?: readonly RsiAssetKind[]
    }) => Promise<ProposerDecision>
    critic?: (ctx: {
      scope: RsiScope
      proposal: Extract<ProposerDecision, { action: "propose" }>
      changedEntries: ReadonlyArray<[string, string | null]>
      unifiedDiff: string
    }) => Promise<CriticDecision>
    evalRunner?: CapsuleExecutionRunner
  }): Promise<CycleResult> {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    const maxTier: RsiTier = input.maxTier ?? 2
    const targetModules = input.targetModules?.length ? [...new Set(input.targetModules)] : undefined
    const pointer = await GenomeRepository.ensureInitialized({ scope: input.scope, projectID })

    if (!input.force && !pointer.autoEvolveEnabled) {
      const summary = "RSI cycle skipped: auto-evolution is paused."
      RsiAuditLog.record({
        scope: input.scope,
        projectID,
        action: "evolution_cycle",
        actor: "daemon",
        status: "noop",
        commitSha: pointer.activeCommit,
        modules: targetModules ?? [],
        title: "Evolution cycle skipped (paused)",
        summary,
        details: { maxTier, targetModules: targetModules ?? null },
      })
      return {
        ok: false,
        outcome: "skipped",
        action: "disabled",
        summary,
        generation: null,
        pointer,
      }
    }

    const policy = GenomeOverlayResolver.resolveMetaPolicy({ projectID, ignoreAmbientPin: true })
    if (!input.proposer && (pointer.cycleCounter + 1) % policy.prune_every_n_cycles === 0) {
      const pruned = await runAblationPrunerCycle({
        scope: input.scope,
        projectID,
        abort: input.abort,
        evalRunner: input.evalRunner,
      })
      if (pruned.action === "pruned" || pruned.action === "staged_l2") return pruned
    }

    // Reserve daily budget atomically before running model-backed steps
    let reservedUsd = 0
    if (!input.proposer || !input.critic) {
      try {
        const res = await GenomeRepository.reserveBudget({
          scope: input.scope,
          projectID,
          estimatedUsd: ESTIMATED_CYCLE_RESERVATION_USD,
        })
        reservedUsd = res.reservedUsd
      } catch (error) {
        if (error instanceof GenomeBudgetExhaustedError) {
          RsiAuditLog.record({
            scope: input.scope,
            projectID,
            action: "evolution_cycle",
            actor: input.force ? "user" : "daemon",
            status: "rejected",
            commitSha: pointer.activeCommit,
            modules: targetModules ?? [],
            title: "Evolution cycle blocked by daily budget",
            summary: error.message,
            details: {
              dailyBudgetUsd: error.dailyBudgetUsd,
              committedUsd: error.committedUsd,
              maxTier,
            },
          })
          return {
            ok: false,
            outcome: "budget_exhausted",
            action: "budget_exhausted",
            summary: error.message,
            generation: null,
            pointer,
          }
        }
        throw error
      }
    }

    const usageSessionIDs: string[] = []
    let extraMeasuredEvalCost = 0
    let incrementCycle = false
    let view: MaterializedTraceView | undefined

    try {
      const parentCommit = selectParentCommit(pointer)
      const parentTree = await GenomeRepository.readTree({
        scope: input.scope,
        commitSha: parentCommit,
        projectID,
      })
      const deploymentBaseTree =
        parentCommit === pointer.activeCommit
          ? parentTree
          : await GenomeRepository.readTree({
              scope: input.scope,
              commitSha: pointer.activeCommit,
              projectID,
            })

      view = await TraceFilesystem.materialize({ scope: input.scope, projectID })
      let proposal: ProposerDecision
      if (input.proposer) {
        proposal = ProposerResponseSchema.parse(
          await input.proposer({ view, parentCommit, parentTree, maxTier, targetModules }),
        )
      } else {
        proposal = await streamMetaProposal({
          scope: input.scope,
          projectID,
          view,
          parentTree,
          maxTier,
          targetModules,
          abort: input.abort,
          usageSessionIDs,
        })
      }

      if (proposal.action === "noop") {
        // Only increment cycle if actual model work ran; zero-LLM noop incurs $0.00!
        incrementCycle = usageSessionIDs.length > 0
        const actualUsd = GenomeRepository.queryRecordedUsageUsd(usageSessionIDs)
        const settledPtr = await GenomeRepository.settleBudget({
          scope: input.scope,
          projectID,
          reservedUsd,
          actualUsd,
          incrementCycle,
        })
        reservedUsd = 0
        RsiAuditLog.record({
          scope: input.scope,
          projectID,
          action: "evolution_cycle",
          actor: input.force ? "user" : "daemon",
          status: "noop",
          commitSha: settledPtr.activeCommit,
          modules: targetModules ?? [],
          title: "Evolution cycle completed with no changes",
          summary: proposal.reason,
          details: { maxTier, targetModules: targetModules ?? null },
          costUsd: actualUsd,
        })
        return {
          ok: true,
          outcome: "noop",
          action: "noop",
          summary: proposal.reason,
          generation: null,
          pointer: settledPtr,
        }
      }

      if (proposal.tier > maxTier) {
        const summary = `Proposal requested Tier ${proposal.tier}, exceeding authorized maxTier ${maxTier}`
        RsiAuditLog.record({
          scope: input.scope,
          projectID,
          action: "evolution_cycle",
          actor: input.force ? "user" : "daemon",
          status: "rejected",
          commitSha: pointer.activeCommit,
          modules: targetModules ?? [],
          title: `Rejected Tier ${proposal.tier} proposal: ${proposal.title}`,
          summary,
          details: { requestedTier: proposal.tier, maxTier, edits: proposal.edits.map((e) => e.path) },
        })
        return {
          ok: false,
          outcome: "rejected",
          action: "tier_blocked",
          summary,
          generation: null,
          pointer,
        }
      }

      const candidateTree = new Map(parentTree)
      const changedEntries: Array<[string, string | null]> = []
      for (const edit of proposal.edits) {
        const clean = edit.path.replaceAll("\\", "/").replace(/^\/+/, "")
        if (targetModules) {
          const classified = classifyGenomeAssetPath(clean)
          if (!targetModules.includes(classified.kind)) {
            const summary = `Proposal attempted to modify module "${classified.kind}" (${clean}), outside authorized targetModules [${targetModules.join(", ")}]`
            RsiAuditLog.record({
              scope: input.scope,
              projectID,
              action: "evolution_cycle",
              actor: input.force ? "user" : "daemon",
              status: "rejected",
              commitSha: pointer.activeCommit,
              modules: [classified.kind],
              title: `Rejected out-of-scope module edit: ${proposal.title}`,
              summary,
              details: { targetModules, unauthorizedPath: clean, unauthorizedModule: classified.kind },
            })
            return {
              ok: false,
              outcome: "rejected",
              action: "module_blocked",
              summary,
              generation: null,
              pointer,
            }
          }
        }
        if (edit.content === null) {
          candidateTree.delete(clean)
        } else {
          candidateTree.set(clean, edit.content)
        }
        changedEntries.push([clean, edit.content])
      }

      const previewManifest = GenomeManifestSchema.parse({
        schema_version: 1,
        scope: input.scope,
        tier: proposal.tier,
        origin: "slow_evolve",
        title: proposal.title,
        hypothesis: proposal.hypothesis,
        parent_commits: [parentCommit],
        changed_assets: [],
        created_at: Date.now(),
      })

      const smoke = verifyGenomeSmokeBoot({
        scopeKey,
        scope: input.scope,
        beforeTree: parentTree,
        candidateTree,
        manifest: previewManifest,
      })

      // Also verify effective blast radius from the active production deployment baseline -> candidate
      // whenever parentCommit differs from activeCommit so higher-tier diffs cannot bypass L2 (P0-01).
      const effectiveSmoke =
        parentCommit === pointer.activeCommit
          ? smoke
          : verifyGenomeSmokeBoot({
              scopeKey,
              scope: input.scope,
              beforeTree: deploymentBaseTree,
              candidateTree,
              manifest: { ...previewManifest, tier: maxTier },
              allowManualBudgetBypass: true,
            })
      const effectiveRequiredTier = Math.max(smoke.requiredTier, effectiveSmoke.requiredTier) as RsiTier

      if (effectiveRequiredTier > maxTier) {
        const summary = `Candidate edits require Tier ${effectiveRequiredTier}, exceeding authorized maxTier ${maxTier}`
        RsiAuditLog.record({
          scope: input.scope,
          projectID,
          action: "evolution_cycle",
          actor: input.force ? "user" : "daemon",
          status: "rejected",
          commitSha: pointer.activeCommit,
          modules: [...new Set(effectiveSmoke.changedAssets.map((a) => a.kind))],
          title: `Rejected Tier ${effectiveRequiredTier} candidate: ${proposal.title}`,
          summary,
          details: { requiredTier: effectiveRequiredTier, maxTier, changedAssets: effectiveSmoke.changedAssets },
        })
        return {
          ok: false,
          outcome: "rejected",
          action: "tier_blocked",
          summary,
          generation: null,
          pointer,
        }
      }

      // Real isolated evaluation of parent vs candidate across Dev (`hot`) AND Holdout (`anchor_holdout`, `ood_holdout`)
      const candidateTag = `cand-${Date.now().toString(16)}`
      const [parentDev, candidateDev, parentHoldout, candidateHoldout] = await Promise.all([
        RsiEvaluator.evaluateGeneration({
          scope: input.scope,
          projectID,
          tree: parentTree,
          commitTag: parentCommit,
          buckets: ["hot"],
          abort: input.abort,
          runner: input.evalRunner,
        }),
        RsiEvaluator.evaluateGeneration({
          scope: input.scope,
          projectID,
          tree: candidateTree,
          commitTag: candidateTag,
          buckets: ["hot"],
          abort: input.abort,
          runner: input.evalRunner,
        }),
        RsiEvaluator.evaluateGeneration({
          scope: input.scope,
          projectID,
          tree: parentTree,
          commitTag: parentCommit,
          buckets: ["anchor_holdout", "ood_holdout"],
          abort: input.abort,
          runner: input.evalRunner,
        }),
        RsiEvaluator.evaluateGeneration({
          scope: input.scope,
          projectID,
          tree: candidateTree,
          commitTag: candidateTag,
          buckets: ["anchor_holdout", "ood_holdout"],
          abort: input.abort,
          runner: input.evalRunner,
        }),
      ])

      usageSessionIDs.push(
        ...parentDev.usageSessionIDs,
        ...candidateDev.usageSessionIDs,
        ...parentHoldout.usageSessionIDs,
        ...candidateHoldout.usageSessionIDs,
      )
      extraMeasuredEvalCost +=
        parentDev.costUsd + candidateDev.costUsd + parentHoldout.costUsd + candidateHoldout.costUsd

      const hasAnyEvaluation =
        candidateDev.evaluationStatus === "evaluated" || candidateHoldout.evaluationStatus === "evaluated"
      const evaluationAbortedOrErrored =
        Boolean(input.abort?.aborted) ||
        parentDev.aborted ||
        candidateDev.aborted ||
        parentHoldout.aborted ||
        candidateHoldout.aborted ||
        parentDev.infraErrorCount > 0 ||
        candidateDev.infraErrorCount > 0 ||
        parentHoldout.infraErrorCount > 0 ||
        candidateHoldout.infraErrorCount > 0
      const evaluationStatus = !evaluationAbortedOrErrored && hasAnyEvaluation ? "evaluated" : "unevaluated"

      // Check for regression against parent
      const devRegressed =
        parentDev.evaluationStatus === "evaluated" &&
        candidateDev.evaluationStatus === "evaluated" &&
        candidateDev.rate! < parentDev.rate!
      const holdoutRegressed =
        parentHoldout.evaluationStatus === "evaluated" &&
        candidateHoldout.evaluationStatus === "evaluated" &&
        candidateHoldout.rate! < parentHoldout.rate!

      const now = Date.now()
      const unifiedDiff = diffGenomeTrees(deploymentBaseTree, candidateTree)
      const tokenDeltaPct = estimateTreeTokenDeltaPct(deploymentBaseTree, candidateTree)

      if (devRegressed || holdoutRegressed) {
        recordPerCapsuleOutcomesInTx(candidateDev, now)
        recordPerCapsuleOutcomesInTx(candidateHoldout, now)
        const committed = await GenomeRepository.commitCandidate({
          scope: input.scope,
          projectID,
          parentCommit,
          tier: effectiveRequiredTier,
          origin: "slow_evolve",
          title: proposal.title,
          hypothesis: proposal.hypothesis,
          versionNotes: proposal.versionNotes,
          actor: input.force ? "user" : "daemon",
          evaluationStatus,
          passRate: candidateDev.rate,
          holdoutPassRate: candidateHoldout.rate,
          tokenDeltaPct,
          criticVerdict: "skipped",
          criticNotes: `Rejected due to measured evaluation regression (dev: ${parentDev.rate} -> ${candidateDev.rate}; holdout: ${parentHoldout.rate} -> ${candidateHoldout.rate})`,
          statusOverride: "rejected",
          autoActivate: false,
          stageForL2: false,
          mutate(draft) {
            for (const [k, v] of changedEntries) {
              if (v === null) draft.delete(k)
              else draft.set(k, v)
            }
          },
        })
        incrementCycle = true
        const settledPtr = await GenomeRepository.settleBudget({
          scope: input.scope,
          projectID,
          reservedUsd,
          actualUsd: Math.max(GenomeRepository.queryRecordedUsageUsd(usageSessionIDs), extraMeasuredEvalCost),
          incrementCycle: true,
        })
        reservedUsd = 0
        return {
          ok: false,
          outcome: "rejected",
          action: "eval_rejected",
          summary: `Candidate rejected due to measured regression (dev: ${parentDev.rate} -> ${candidateDev.rate}, holdout: ${parentHoldout.rate} -> ${candidateHoldout.rate}).`,
          generation: committed.generation,
          pointer: settledPtr,
        }
      }

      // Independent fail-closed Critic reviewing the complete unified diff
      let critic: CriticDecision = deterministicAntiOverfittingCheck({ changedEntries }) ?? {
        verdict: "inconclusive",
        notes: "Pending critic evaluation",
      }
      if (critic.verdict === "inconclusive") {
        if (input.critic) {
          critic = await input.critic({
            scope: input.scope,
            proposal,
            changedEntries,
            unifiedDiff,
          })
        } else {
          critic = await streamIndependentCritic({
            scope: input.scope,
            projectID,
            proposal,
            unifiedDiff,
            abort: input.abort,
            usageSessionIDs,
          })
        }
      }

      const criticVerdict: RsiCriticVerdict = critic.verdict
      const criticApproved = criticVerdict === "approved"

      // Strict promotion discipline:
      // - Rejected or inconclusive Critic -> status="rejected" (NEVER "experimental"!)
      // - Unevaluated (0 capsules ran, aborted, or infra errors), 0%-0% total failure tie, OR Tier >= 3 -> staged as `staged_l2`!
      // - Auto-activate L1 ONLY when complete non-regressing evaluation with non-zero passing evidence + Critic approved + Tier <= 2!
      const hasPassingEvidence = (candidateDev.rate ?? 0) > 0 || (candidateHoldout.rate ?? 0) > 0
      const shouldAutoActivate =
        criticApproved &&
        evaluationStatus === "evaluated" &&
        hasPassingEvidence &&
        effectiveRequiredTier <= 2 &&
        !input.abort?.aborted
      const shouldStageL2 = criticApproved && !shouldAutoActivate

      const committed = await GenomeRepository.commitCandidate({
        scope: input.scope,
        projectID,
        parentCommit,
        expectedActiveCommit: shouldAutoActivate ? pointer.activeCommit : undefined,
        tier: effectiveRequiredTier,
        origin: "slow_evolve",
        title: proposal.title,
        hypothesis: proposal.hypothesis,
        versionNotes: proposal.versionNotes,
        actor: input.force ? "user" : "daemon",
        evaluationStatus,
        passRate: candidateDev.rate,
        holdoutPassRate: candidateHoldout.rate,
        tokenDeltaPct,
        criticVerdict,
        criticNotes: critic.notes,
        statusOverride: criticApproved ? undefined : "rejected",
        autoActivate: shouldAutoActivate,
        stageForL2: shouldStageL2,
        mutate(draft) {
          for (const [k, v] of changedEntries) {
            if (v === null) draft.delete(k)
            else draft.set(k, v)
          }
        },
      })

      // Update per-capsule streaks ONLY AFTER publication succeeds (never resetting unrelated capsules on Critic rejection!)
      if (criticApproved) {
        recordPerCapsuleOutcomesInTx(candidateDev, now)
        recordPerCapsuleOutcomesInTx(candidateHoldout, now)
      }

      incrementCycle = true
      const settledPtr = await GenomeRepository.settleBudget({
        scope: input.scope,
        projectID,
        reservedUsd,
        actualUsd: Math.max(GenomeRepository.queryRecordedUsageUsd(usageSessionIDs), extraMeasuredEvalCost),
        incrementCycle: true,
      })
      reservedUsd = 0

      if (!criticApproved) {
        return {
          ok: false,
          outcome: "rejected",
          action: criticVerdict === "inconclusive" ? "critic_inconclusive" : "critic_rejected",
          summary: `Candidate ${criticVerdict} by Critic: ${critic.notes}`,
          generation: committed.generation,
          pointer: settledPtr,
        }
      }

      if (evaluationStatus === "unevaluated") {
        return {
          ok: true,
          outcome: "unevaluated",
          action: "staged_unevaluated",
          summary: `Candidate staged for L2 review (${committed.commitSha.slice(0, 8)}): complete evaluation evidence is unavailable for this scope yet.`,
          generation: committed.generation,
          pointer: settledPtr,
        }
      }

      return {
        ok: true,
        outcome: shouldStageL2 ? "staged_l2" : "activated",
        action: shouldStageL2 ? "staged_l2" : "activated",
        summary: shouldStageL2
          ? `Tier ${effectiveRequiredTier} generation ${committed.commitSha.slice(0, 8)} passed evaluation & Critic and is staged for L2 approval.`
          : `Tier ${effectiveRequiredTier} generation ${committed.commitSha.slice(0, 8)} passed evaluation (dev=${candidateDev.rate ?? "n/a"}, holdout=${candidateHoldout.rate ?? "n/a"}) and Critic, and is now active.`,
        generation: committed.generation,
        pointer: settledPtr,
      }
    } finally {
      if (view) {
        await view.dispose().catch((err) => {
          log.warn("failed disposing trace filesystem view", {
            scopeKey,
            error: err instanceof Error ? err.message : String(err),
          })
        })
      }
      if (reservedUsd > 0) {
        await GenomeRepository.settleBudget({
          scope: input.scope,
          projectID,
          reservedUsd,
          actualUsd: Math.max(GenomeRepository.queryRecordedUsageUsd(usageSessionIDs), extraMeasuredEvalCost),
          incrementCycle,
        }).catch((err) => {
          log.warn("failed settling evolution budget in finally", {
            scopeKey,
            error: err instanceof Error ? err.message : String(err),
          })
        })
      }
    }
  }

  async function streamMetaProposal(input: {
    scope: RsiScope
    projectID: string | null
    view: MaterializedTraceView
    parentTree: ReadonlyMap<string, string>
    maxTier: RsiTier
    targetModules?: readonly RsiAssetKind[]
    abort?: AbortSignal
    usageSessionIDs: string[]
  }): Promise<ProposerDecision> {
    const clustersRaw = await fs
      .readFile(path.join(input.view.rootDir, "traces", "friction_clusters.json"), "utf8")
      .catch(() => "[]")
    const skillsRaw = await fs
      .readFile(path.join(input.view.rootDir, "skills", "telemetry.json"), "utf8")
      .catch(() => "[]")
    const clusters = JSON.parse(clustersRaw) as unknown[]
    const skills = JSON.parse(skillsRaw) as unknown[]
    if (clusters.length === 0 && skills.length === 0 && input.view.devCapsuleCount === 0) {
      return { action: "noop", reason: "No friction clusters, dev capsules, or skill telemetry signals yet." }
    }

    // Load actual raw trace evidence, archive diffs, and dev capsules from `.rsi-view/`!
    const rawTraceBlocks: string[] = []
    for (const sessionID of input.view.sessionIDs.slice(0, 3)) {
      const rawMessages = await fs
        .readFile(path.join(input.view.rootDir, "traces", sessionID, "raw_messages.jsonl"), "utf8")
        .catch(() => "")
      const scorecard = await fs
        .readFile(path.join(input.view.rootDir, "traces", sessionID, "scorecard.json"), "utf8")
        .catch(() => "")
      if (rawMessages.trim()) {
        rawTraceBlocks.push(
          `### traces/${sessionID}/raw_messages.jsonl\n${sliceUtf16(rawMessages, 0, 3500)}\n### traces/${sessionID}/scorecard.json\n${sliceUtf16(scorecard, 0, 1000)}`,
        )
      }
    }

    const archiveDiffBlocks: string[] = []
    for (const commit of input.view.archiveCommits.slice(0, 3)) {
      const patch = await fs
        .readFile(path.join(input.view.rootDir, "archive", commit, "diff.patch"), "utf8")
        .catch(() => "")
      if (patch.trim()) {
        archiveDiffBlocks.push(`### archive/${commit}/diff.patch\n${sliceUtf16(patch, 0, 2000)}`)
      }
    }

    const devCapsuleBlocks: string[] = []
    const devDir = path.join(input.view.rootDir, "eval_bank", "dev")
    const devFiles = (await fs.readdir(devDir).catch(() => [])).slice(0, 5)
    for (const file of devFiles) {
      const text = await fs.readFile(path.join(devDir, file), "utf8").catch(() => "")
      if (text.trim()) {
        devCapsuleBlocks.push(`### eval_bank/dev/${file}\n${sliceUtf16(text, 0, 1200)}`)
      }
    }

    const [
      { Config },
      { EffectiveConfig },
      { HelperAgentRegistry },
      { configuredDefaultModelRef },
      { sessionRuntimeFromNativeAgent },
      { Provider },
      { LLM },
      { collectLLMText },
    ] = await Promise.all([
      import("@/config/config"),
      import("@/config/effective"),
      import("@/agent/helper-agent-registry"),
      import("@/agent/model"),
      import("@/agent/session-agent-runtime"),
      import("@/provider/provider"),
      import("@/session/llm"),
      import("@/llm/activity"),
    ])

    const config =
      input.scope === "global"
        ? await Config.getGlobal()
        : await EffectiveConfig.effective().catch(() => Config.getGlobal())
    const helper = await HelperAgentRegistry.get("memory", { config })
    const modelRef = configuredDefaultModelRef(config)
    const model =
      input.scope === "global"
        ? await Provider.getModelGlobal(modelRef.providerID, modelRef.modelID, config)
        : await Provider.getModel(modelRef.providerID, modelRef.modelID, { config }).catch(() =>
            Provider.getModelGlobal(modelRef.providerID, modelRef.modelID, config),
          )
    const systemPrompt = GenomeOverlayResolver.resolveText("meta/proposer.md", {
      projectID: input.projectID,
      ignoreAmbientPin: true,
    }).content

    const currentAssetsSummary = [...input.parentTree.entries()]
      .filter(([k]) => k !== "genome.json")
      .slice(0, 12)
      .map(([k, v]) => `### ${k}\n${sliceUtf16(v, 0, 1200)}`)
      .join("\n\n")

    const policy = GenomeOverlayResolver.resolveMetaPolicy({ projectID: input.projectID, ignoreAmbientPin: true })
    const moduleConstraint = input.targetModules?.length
      ? `Authorized Modules: [${input.targetModules.join(", ")}] (ONLY edit assets belonging to these modules)`
      : `Authorized Modules: ALL (prompt, skill, micro_tool, hook, meta) within maxTier=${input.maxTier} — you MAY coordinate edits across multiple modules in ONE atomic commit (up to ${policy.max_changed_assets_per_cycle} changed files)`

    const userPrompt = [
      `Target Scope: ${input.scope} (maxTier=${input.maxTier})`,
      moduleConstraint,
      "Return ONLY valid JSON matching either:",
      '{"action":"noop","reason":"..."}',
      "or",
      '{"action":"propose","title":"...","hypothesis":"...","versionNotes":"Concise release notes detailing each modified module, why it changed, and expected impact.","tier":1,"evidenceRefs":["traces/..."],"edits":[{"path":"skills/example-skill/SKILL.md","content":"---\\nname: example-skill\\ndescription: ...\\n---\\n## Trigger Signature\\n...\\n## Procedure\\n...\\n## Verification Check\\n..."},{"path":"prompts/tools/bash.txt","content":"..."}]}',
      "",
      "## Friction Clusters (.rsi-view/traces/friction_clusters.json)",
      sliceUtf16(clustersRaw, 0, 6000),
      "",
      "## Raw Session Trajectories (.rsi-view/traces/<sessionID>/raw_messages.jsonl)",
      sliceUtf16(rawTraceBlocks.join("\n\n") || "(none)", 0, 10_000),
      "",
      "## Dev Eval Capsules (.rsi-view/eval_bank/dev/*)",
      sliceUtf16(devCapsuleBlocks.join("\n\n") || "(none)", 0, 5000),
      "",
      "## Prior Archive Diffs (.rsi-view/archive/*/diff.patch)",
      sliceUtf16(archiveDiffBlocks.join("\n\n") || "(none)", 0, 5000),
      "",
      "## Skill Telemetry (.rsi-view/skills/telemetry.json)",
      sliceUtf16(skillsRaw, 0, 4000),
      "",
      "## Active Parent Genome Assets",
      sliceUtf16(currentAssetsSummary || "(empty overlay)", 0, 8000),
    ].join("\n")

    const external = input.abort ?? new AbortController().signal
    const proposeSessionID = `rsi-propose:${rsiScopeKey(input.scope, input.projectID)}:${Date.now()}`
    input.usageSessionIDs.push(proposeSessionID)
    const messages: ModelMessage[] = [{ role: "user", content: userPrompt }]
    const raw = await collectLLMText({
      context: { sessionID: proposeSessionID, provider: model.providerID, model: model.id },
      external,
      start: (run) =>
        LLM.stream({
          activity: { id: run.id, attempt: run.attempt },
          sessionID: proposeSessionID,
          agentID: "memory",
          agent: sessionRuntimeFromNativeAgent({ ...helper, prompt: systemPrompt }),
          requestID: `rsi-propose:${input.scope}:${Date.now()}`,
          system: [systemPrompt],
          systemPrecomposed: true,
          globalScope: input.scope === "global",
          small: false,
          tools: {},
          model,
          abort: run.signal,
          config,
          messages,
          toolChoice: "none",
        }),
    })

    try {
      return ProposerResponseSchema.parse(parseJsonBlock(raw))
    } catch (error) {
      log.warn("meta-proposer returned non-conforming JSON", {
        error: error instanceof Error ? error.message : String(error),
      })
      return { action: "noop", reason: "Proposer output did not conform to proposal schema" }
    }
  }

  /**
   * Independent Fail-Closed Critic:
   * - Inspects the COMPLETE unified before/after diff (refuses to approve if diff exceeds audit ceiling).
   * - Any malformed JSON or schema violation returns `verdict: "inconclusive"` — NEVER fabricates `approved`.
   */
  async function streamIndependentCritic(input: {
    scope: RsiScope
    projectID: string | null
    proposal: Extract<ProposerDecision, { action: "propose" }>
    unifiedDiff: string
    abort?: AbortSignal
    usageSessionIDs: string[]
  }): Promise<CriticDecision> {
    if (input.unifiedDiff.length > MAX_CRITIC_DIFF_CHARS) {
      return {
        verdict: "inconclusive",
        notes: `Candidate diff (${input.unifiedDiff.length} chars) exceeds complete Critic inspection ceiling (${MAX_CRITIC_DIFF_CHARS} chars); manual L2 review required.`,
      }
    }

    const [
      { Config },
      { EffectiveConfig },
      { HelperAgentRegistry },
      { configuredDefaultModelRef },
      { sessionRuntimeFromNativeAgent },
      { Provider },
      { LLM },
      { collectLLMText },
    ] = await Promise.all([
      import("@/config/config"),
      import("@/config/effective"),
      import("@/agent/helper-agent-registry"),
      import("@/agent/model"),
      import("@/agent/session-agent-runtime"),
      import("@/provider/provider"),
      import("@/session/llm"),
      import("@/llm/activity"),
    ])

    const config =
      input.scope === "global"
        ? await Config.getGlobal()
        : await EffectiveConfig.effective().catch(() => Config.getGlobal())
    const helper = await HelperAgentRegistry.get("memory", { config })
    const modelRef = configuredDefaultModelRef(config)
    const model =
      input.scope === "global"
        ? await Provider.getModelGlobal(modelRef.providerID, modelRef.modelID, config)
        : await Provider.getModel(modelRef.providerID, modelRef.modelID, { config }).catch(() =>
            Provider.getModelGlobal(modelRef.providerID, modelRef.modelID, config),
          )
    const criticSystem = GenomeOverlayResolver.resolveText("meta/critic.md", {
      projectID: input.projectID,
      ignoreAmbientPin: true,
    }).content

    const messages: ModelMessage[] = [
      {
        role: "user",
        content: [
          `Audit this complete ${input.scope} Genome candidate diff (Tier ${input.proposal.tier}):`,
          `Title: ${input.proposal.title}`,
          `Hypothesis: ${input.proposal.hypothesis}`,
          "",
          "```diff",
          input.unifiedDiff,
          "```",
          "",
          'Return ONLY JSON: {"verdict":"approved"|"rejected","notes":"..."}',
        ].join("\n"),
      },
    ]

    const external = input.abort ?? new AbortController().signal
    const criticSessionID = `rsi-critic:${rsiScopeKey(input.scope, input.projectID)}:${Date.now()}`
    input.usageSessionIDs.push(criticSessionID)
    const raw = await collectLLMText({
      context: { sessionID: criticSessionID, provider: model.providerID, model: model.id },
      external,
      start: (run) =>
        LLM.stream({
          activity: { id: run.id, attempt: run.attempt },
          sessionID: criticSessionID,
          agentID: "memory",
          agent: sessionRuntimeFromNativeAgent({ ...helper, prompt: criticSystem }),
          requestID: `rsi-critic:${input.scope}:${Date.now()}`,
          system: [criticSystem],
          systemPrecomposed: true,
          globalScope: input.scope === "global",
          small: true,
          tools: {},
          model,
          abort: run.signal,
          config,
          messages,
          toolChoice: "none",
        }),
    })

    try {
      return CriticResponseSchema.parse(parseJsonBlock(raw))
    } catch (error) {
      // Fail-closed: NEVER manufacture approval on malformed Critic output!
      return {
        verdict: "inconclusive",
        notes: `Critic response failed schema validation: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }
}
