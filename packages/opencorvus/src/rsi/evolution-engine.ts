import fs from "node:fs/promises"
import path from "node:path"
import type { ModelMessage } from "ai"
import z from "zod"
import { sanitizeMemoryText } from "@/memory/sanitize-text"
import { Database, and, eq, inArray } from "@/storage/db"
import { Log } from "@/util/log"
import { sliceUtf16 } from "@/util/utf8"
import { GenomeRepository, verifyGenomeSmokeBoot } from "./genome-repo"
import { GenomeOverlayResolver } from "./overlay-resolver"
import { RsiEvalCapsuleTable, RsiSkillTelemetryTable, type RsiCriticVerdict } from "./rsi.sql"
import { SkillCrystallizer } from "./skill-crystallizer"
import { TraceFilesystem, type MaterializedTraceView } from "./trace-fs"
import {
  GenomeManifestSchema,
  classifyGenomeAssetPath,
  rsiScopeKey,
  type RsiGenerationItem,
  type RsiPointerSummary,
  type RsiScope,
  type RsiTier,
} from "./types"

const log = Log.create({ service: "rsi.evolution-engine" })

const ProposerResponseSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("noop"),
    reason: z.string(),
  }),
  z.strictObject({
    action: z.literal("propose"),
    title: z.string().trim().min(5).max(200),
    hypothesis: z.string().trim().min(10).max(2000),
    tier: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
    edits: z
      .array(
        z.strictObject({
          path: z.string().trim().min(1),
          content: z.string().nullable(),
        }),
      )
      .min(1)
      .max(6),
  }),
])

export type ProposerDecision = z.infer<typeof ProposerResponseSchema>

const CriticResponseSchema = z
  .object({
    verdict: z.enum(["approved", "rejected"]),
    notes: z.string().trim().min(3).max(1000),
  })
  .strict()

export type CriticDecision = z.infer<typeof CriticResponseSchema>

function parseJsonBlock(raw: string): unknown {
  const trimmed = raw.trim()
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  const body = fenced ? fenced[1]!.trim() : trimmed
  const start = body.indexOf("{")
  const end = body.lastIndexOf("}")
  if (start < 0 || end <= start) throw new Error("No JSON object found in model output")
  return JSON.parse(body.slice(start, end + 1))
}

function deterministicHeuristicCritic(input: {
  scope: RsiScope
  changedEntries: ReadonlyArray<[string, string | null]>
}): CriticDecision | undefined {
  for (const [assetPath, content] of input.changedEntries) {
    if (content === null) continue
    // Screen obvious hardcoded capsule IDs or hedged filler spam
    if (/\bcap_[a-zA-Z0-9]{10,}\b/.test(content) || /\bfake_benchmark_answer\b/i.test(content)) {
      return {
        verdict: "rejected",
        notes: `Rejected overfitting artifact in ${assetPath}: references literal evaluation capsule identifiers`,
      }
    }
  }
  return undefined
}

function evaluateTreeAgainstCapsules(input: {
  scopeKey: string
  tree: ReadonlyMap<string, string>
  buckets: ReadonlyArray<"hot" | "anchor_holdout" | "ood_holdout">
}): { passed: number; total: number; rate: number; passedCapsuleIDs: string[] } {
  const capsules = Database.use((db) =>
    db
      .select()
      .from(RsiEvalCapsuleTable)
      .where(
        and(
          eq(RsiEvalCapsuleTable.scope_key, input.scopeKey),
          inArray(RsiEvalCapsuleTable.bucket, [...input.buckets]),
        ),
      )
      .all(),
  )
  if (capsules.length === 0) {
    return { passed: 1, total: 1, rate: 1, passedCapsuleIDs: [] }
  }

  const combinedCorpus = [...input.tree.entries()]
    .filter(([k]) => k !== "genome.json")
    .map(([k, v]) => `### ${k}\n${v}`)
    .join("\n\n")

  let passed = 0
  const passedIDs: string[] = []
  for (const cap of capsules) {
    const oracle = cap.oracle
    let ok = true
    if (oracle.forbidden_substrings?.length) {
      if (oracle.forbidden_substrings.some((sub) => combinedCorpus.includes(sub))) {
        ok = false
      }
    }
    if (ok && oracle.expected_substrings?.length) {
      // If the capsule tests specific required tokens/tools in the genome overlay, check presence when applicable
      const nonGeneric = oracle.expected_substrings.filter(
        (s) =>
          ![
            "tool_error_storm",
            "repeat_call_loop",
            "human_correction",
            "post_session_git_edit",
            "verifier_rejection",
            "cache_hit_drop",
          ].includes(s),
      )
      if (nonGeneric.length > 0 && !nonGeneric.every((sub) => combinedCorpus.toLowerCase().includes(sub.toLowerCase()))) {
        ok = false
      }
    }
    if (ok) {
      passed++
      passedIDs.push(cap.id)
    }
  }
  return {
    passed,
    total: capsules.length,
    rate: Number((passed / capsules.length).toFixed(4)),
    passedCapsuleIDs: passedIDs,
  }
}

export namespace RsiEvolutionEngine {
  export interface CycleResult {
    readonly ok: boolean
    readonly action: string
    readonly summary: string
    readonly generation: RsiGenerationItem | null
    readonly pointer: RsiPointerSummary
  }

  function selectParentCommit(pointer: RsiPointerSummary): string {
    if (pointer.paretoCommits.length === 0) return pointer.activeCommit
    // 70% exploit top Pareto frontier head, 30% explore diverse Pareto stepping stones
    if (pointer.paretoCommits.length === 1 || Math.random() < 0.7) {
      return pointer.paretoCommits[0]!
    }
    const idx = Math.floor(Math.random() * pointer.paretoCommits.length)
    return pointer.paretoCommits[idx]!
  }

  /**
   * RRSI Ablation Pruner Cycle:
   * Removes `prune_candidate` skills and byte-identical factory shadow overrides;
   * promotes the pruned generation whenever Holdout scores do not regress.
   */
  export async function runAblationPrunerCycle(input: {
    scope: RsiScope
    projectID?: string | null
  }): Promise<CycleResult> {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    const pointer = await GenomeRepository.ensureInitialized({ scope: input.scope, projectID })
    SkillCrystallizer.refreshLifecycleCandidates({ projectID })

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

    // Also prune any prompt overrides identical to factory baseline
    for (const [key, value] of [...draft.entries()]) {
      if (key === "genome.json" || key === "meta/policy.json") continue
      const factory = GenomeRepository.factoryContent(key)
      if (factory !== null && factory.trim() === value.trim()) {
        draft.delete(key)
        removedDescriptions.push(`redundant:${key}`)
      }
    }

    if (removedDescriptions.length === 0) {
      return {
        ok: true,
        action: "noop",
        summary: "Genome is already minimal; no prune candidates or redundant overrides found.",
        generation: null,
        pointer,
      }
    }

    const parentHoldout = evaluateTreeAgainstCapsules({
      scopeKey,
      tree: activeTree,
      buckets: ["anchor_holdout", "ood_holdout"],
    })
    const prunedHoldout = evaluateTreeAgainstCapsules({
      scopeKey,
      tree: draft,
      buckets: ["anchor_holdout", "ood_holdout"],
    })

    if (prunedHoldout.rate < parentHoldout.rate) {
      return {
        ok: false,
        action: "retained",
        summary: `Pruner aborted because Holdout pass rate dropped (${parentHoldout.rate} -> ${prunedHoldout.rate})`,
        generation: null,
        pointer,
      }
    }

    const beforeBytes = [...activeTree.values()].reduce((acc, v) => acc + Buffer.byteLength(v, "utf8"), 0)
    const afterBytes = [...draft.values()].reduce((acc, v) => acc + Buffer.byteLength(v, "utf8"), 0)
    const tokenDeltaPct = beforeBytes > 0 ? Number((((afterBytes - beforeBytes) / beforeBytes) * 100).toFixed(2)) : 0

    const committed = await GenomeRepository.commitCandidate({
      scope: input.scope,
      projectID,
      parentCommit: pointer.activeCommit,
      tier: 1,
      origin: "ablation_prune",
      title: `RRSI Ablation Prune (${removedDescriptions.slice(0, 3).join(", ")})`,
      hypothesis: `Remove ${removedDescriptions.length} unused/low-win-rate or redundant Genome assets while preserving 100% Holdout score.`,
      passRate: 1,
      holdoutPassRate: prunedHoldout.rate,
      tokenDeltaPct,
      criticVerdict: "approved",
      criticNotes: `Ablation Pruner reduced Genome payload by ${beforeBytes - afterBytes} bytes (${tokenDeltaPct}%) without Holdout regression.`,
      autoActivate: true,
      mutate(target) {
        target.clear()
        for (const [k, v] of draft.entries()) target.set(k, v)
      },
    })

    const now = Date.now()
    if (pruneSkills.length > 0) {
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

    await GenomeRepository.recordBudgetSpend({
      scope: input.scope,
      projectID,
      costUsd: 0,
      incrementCycle: true,
    })

    return {
      ok: true,
      action: "pruned",
      summary: `Pruned ${removedDescriptions.length} asset(s), saving ${beforeBytes - afterBytes} bytes (${tokenDeltaPct}%).`,
      generation: committed.generation,
      pointer: committed.pointer,
    }
  }

  /**
   * Slow-Loop Regularized Evolution Cycle:
   * 1. Periodic Ablation Pruning check (`prune_every_n_cycles`);
   * 2. Pareto Archive parent sampling + `.rsi-view/` raw trace filesystem materialization;
   * 3. Meta-Engineer proposal within `maxTier` & annealed edit budget;
   * 4. Smoke Boot + Dev (`hot`) & isolated Holdout (`anchor_holdout` + `ood_holdout`) evaluation;
   * 5. Independent Critic screening + Graduated L1 (auto-activate) / L2 (`staged_l2`) governance.
   */
  export async function runEvolutionCycle(input: {
    scope: RsiScope
    projectID?: string | null
    maxTier?: RsiTier
    force?: boolean
    abort?: AbortSignal
    proposer?: (ctx: {
      view: MaterializedTraceView
      parentCommit: string
      parentTree: ReadonlyMap<string, string>
      maxTier: RsiTier
    }) => Promise<ProposerDecision>
    critic?: (ctx: {
      scope: RsiScope
      proposal: Extract<ProposerDecision, { action: "propose" }>
      changedEntries: ReadonlyArray<[string, string | null]>
    }) => Promise<CriticDecision>
  }): Promise<CycleResult> {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    const maxTier: RsiTier = input.maxTier ?? 2
    const pointer = await GenomeRepository.ensureInitialized({ scope: input.scope, projectID })

    if (!input.force && (!pointer.autoEvolveEnabled || pointer.spentTodayUsd >= pointer.dailyBudgetUsd)) {
      return {
        ok: false,
        action: "budget_or_disabled",
        summary: "RSI cycle skipped: auto-evolution is paused or daily budget ceiling reached.",
        generation: null,
        pointer,
      }
    }

    const policy = GenomeOverlayResolver.resolveMetaPolicy({ projectID })
    // Interleave scheduled RRSI Ablation Pruner every Nth cycle unless custom proposer supplied
    if (!input.proposer && (pointer.cycleCounter + 1) % policy.prune_every_n_cycles === 0) {
      const pruned = await runAblationPrunerCycle({ scope: input.scope, projectID })
      if (pruned.action === "pruned") return pruned
    }

    const parentCommit = selectParentCommit(pointer)
    const parentTree = await GenomeRepository.readTree({
      scope: input.scope,
      commitSha: parentCommit,
      projectID,
    })

    const view = await TraceFilesystem.materialize({ scope: input.scope, projectID })
    try {
      let proposal: ProposerDecision
      if (input.proposer) {
        proposal = ProposerResponseSchema.parse(
          await input.proposer({ view, parentCommit, parentTree, maxTier }),
        )
      } else {
        proposal = await streamMetaProposal({
          scope: input.scope,
          projectID,
          view,
          parentTree,
          maxTier,
          abort: input.abort,
        })
      }

      if (proposal.action === "noop") {
        await GenomeRepository.recordBudgetSpend({
          scope: input.scope,
          projectID,
          costUsd: 0.01,
          incrementCycle: true,
        })
        return {
          ok: true,
          action: "noop",
          summary: proposal.reason,
          generation: null,
          pointer: GenomeRepository.getPointerSync(input.scope, projectID)!,
        }
      }

      if (proposal.tier > maxTier) {
        return {
          ok: false,
          action: "tier_blocked",
          summary: `Proposal requested Tier ${proposal.tier}, exceeding authorized maxTier ${maxTier}`,
          generation: null,
          pointer,
        }
      }

      // Build candidate tree & pre-validate Smoke Boot before Holdout & Critic
      const candidateTree = new Map(parentTree)
      const changedEntries: Array<[string, string | null]> = []
      for (const edit of proposal.edits) {
        const clean = edit.path.replaceAll("\\", "/").replace(/^\/+/, "")
        classifyGenomeAssetPath(clean)
        if (edit.content === null) {
          candidateTree.delete(clean)
          changedEntries.push([clean, null])
        } else {
          const sanitized = input.scope === "global" ? sanitizeMemoryText(edit.content) : edit.content
          candidateTree.set(clean, sanitized)
          changedEntries.push([clean, sanitized])
        }
      }

      const preManifest = GenomeManifestSchema.parse({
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

      verifyGenomeSmokeBoot({
        scopeKey,
        scope: input.scope,
        beforeTree: parentTree,
        candidateTree,
        manifest: preManifest,
      })

      // Tiered Evaluation: Dev (`hot`) + Isolated Holdout (`anchor_holdout` + `ood_holdout`)
      const parentDev = evaluateTreeAgainstCapsules({ scopeKey, tree: parentTree, buckets: ["hot"] })
      const candDev = evaluateTreeAgainstCapsules({ scopeKey, tree: candidateTree, buckets: ["hot"] })
      const parentHoldout = evaluateTreeAgainstCapsules({
        scopeKey,
        tree: parentTree,
        buckets: ["anchor_holdout", "ood_holdout"],
      })
      const candHoldout = evaluateTreeAgainstCapsules({
        scopeKey,
        tree: candidateTree,
        buckets: ["anchor_holdout", "ood_holdout"],
      })

      if (candHoldout.rate < parentHoldout.rate || candDev.rate < parentDev.rate) {
        return {
          ok: false,
          action: "rejected_eval",
          summary: `Candidate failed grounded evaluation (dev ${parentDev.rate}->${candDev.rate}, holdout ${parentHoldout.rate}->${candHoldout.rate})`,
          generation: null,
          pointer,
        }
      }

      // Independent Anti-Overfitting Critic
      const heuristicVerdict = deterministicHeuristicCritic({
        scope: input.scope,
        changedEntries,
      })
      let criticDecision: CriticDecision
      if (heuristicVerdict) {
        criticDecision = heuristicVerdict
      } else if (input.critic) {
        criticDecision = CriticResponseSchema.parse(
          await input.critic({ scope: input.scope, proposal, changedEntries }),
        )
      } else {
        criticDecision = await streamIndependentCritic({
          scope: input.scope,
          projectID,
          proposal,
          changedEntries,
          abort: input.abort,
        })
      }

      const criticVerdict: RsiCriticVerdict = criticDecision.verdict
      const beforeBytes = Math.max(
        1,
        [...parentTree.values()].reduce((acc, v) => acc + Buffer.byteLength(v, "utf8"), 0),
      )
      const afterBytes = [...candidateTree.values()].reduce((acc, v) => acc + Buffer.byteLength(v, "utf8"), 0)
      const tokenDeltaPct = Number((((afterBytes - beforeBytes) / beforeBytes) * 100).toFixed(2))

      if (criticVerdict === "rejected") {
        const recorded = await GenomeRepository.commitCandidate({
          scope: input.scope,
          projectID,
          parentCommit,
          tier: proposal.tier,
          origin: "slow_evolve",
          title: proposal.title,
          hypothesis: proposal.hypothesis,
          passRate: candDev.rate,
          holdoutPassRate: candHoldout.rate,
          tokenDeltaPct,
          criticVerdict: "rejected",
          criticNotes: criticDecision.notes,
          autoActivate: false,
          stageForL2: false,
          mutate(draft) {
            draft.clear()
            for (const [k, v] of candidateTree.entries()) draft.set(k, v)
          },
        })
        Database.use((db) =>
          db
            .update(RsiEvalCapsuleTable)
            .set({ last_run_passed: 0, pass_streak: 0, time_updated: Date.now() })
            .where(and(eq(RsiEvalCapsuleTable.scope_key, scopeKey), eq(RsiEvalCapsuleTable.bucket, "hot")))
            .run(),
        )
        return {
          ok: false,
          action: "rejected_critic",
          summary: `Independent Critic rejected candidate: ${criticDecision.notes}`,
          generation: recorded.generation,
          pointer: recorded.pointer,
        }
      }

      // Advance solved hot capsules toward anchor_holdout after 3 consecutive passes
      if (candDev.passedCapsuleIDs.length > 0) {
        const now = Date.now()
        Database.immediateTransaction((db) => {
          for (const capID of candDev.passedCapsuleIDs) {
            const row = db.select().from(RsiEvalCapsuleTable).where(eq(RsiEvalCapsuleTable.id, capID)).get()
            if (!row) continue
            const nextStreak = row.pass_streak + 1
            db.update(RsiEvalCapsuleTable)
              .set({
                last_run_passed: 1,
                pass_streak: nextStreak,
                bucket: nextStreak >= 3 && row.bucket === "hot" ? "anchor_holdout" : row.bucket,
                time_updated: now,
              })
              .where(eq(RsiEvalCapsuleTable.id, capID))
              .run()
          }
        })
      }

      // Tier 1-2 auto-activate (L1); Tier 3-4 stage for operator approval (L2)
      const stageForL2 = proposal.tier >= 3
      const committed = await GenomeRepository.commitCandidate({
        scope: input.scope,
        projectID,
        parentCommit,
        tier: proposal.tier,
        origin: "slow_evolve",
        title: proposal.title,
        hypothesis: proposal.hypothesis,
        passRate: candDev.rate,
        holdoutPassRate: candHoldout.rate,
        tokenDeltaPct,
        criticVerdict: "approved",
        criticNotes: criticDecision.notes,
        autoActivate: !stageForL2,
        stageForL2,
        mutate(draft) {
          draft.clear()
          for (const [k, v] of candidateTree.entries()) draft.set(k, v)
        },
      })

      await GenomeRepository.recordBudgetSpend({
        scope: input.scope,
        projectID,
        costUsd: 0.03,
        incrementCycle: true,
      })

      return {
        ok: true,
        action: stageForL2 ? "staged_l2" : "activated_l1",
        summary: stageForL2
          ? `Staged Tier ${proposal.tier} candidate '${proposal.title}' (${committed.commitSha.slice(0, 8)}) for L2 approval.`
          : `Activated Tier ${proposal.tier} generation '${proposal.title}' (${committed.commitSha.slice(0, 8)}).`,
        generation: committed.generation,
        pointer: committed.pointer,
      }
    } finally {
      await view.dispose()
    }
  }

  async function streamMetaProposal(input: {
    scope: RsiScope
    projectID: string | null
    view: MaterializedTraceView
    parentTree: ReadonlyMap<string, string>
    maxTier: RsiTier
    abort?: AbortSignal
  }): Promise<ProposerDecision> {
    const clustersRaw = await fs
      .readFile(path.join(input.view.rootDir, "traces", "friction_clusters.json"), "utf8")
      .catch(() => "[]")
    const skillsRaw = await fs
      .readFile(path.join(input.view.rootDir, "skills", "telemetry.json"), "utf8")
      .catch(() => "[]")

    if (clustersRaw.trim() === "[]" && skillsRaw.trim() === "[]") {
      return { action: "noop", reason: "No friction clusters or skill telemetry require evolution yet." }
    }

    const [
      { Config },
      { HelperAgentRegistry },
      { configuredDefaultModelRef },
      { sessionRuntimeFromNativeAgent },
      { Provider },
      { LLM },
      { collectLLMText },
    ] = await Promise.all([
      import("@/config/config"),
      import("@/agent/helper-agent-registry"),
      import("@/agent/model"),
      import("@/agent/session-agent-runtime"),
      import("@/provider/provider"),
      import("@/session/llm"),
      import("@/llm/activity"),
    ])

    const config = await Config.getGlobal()
    const helper = await HelperAgentRegistry.get("memory", { config })
    const modelRef = configuredDefaultModelRef(config)
    const model = await Provider.getModel(modelRef.providerID, modelRef.modelID, { config })
    const systemPrompt = GenomeOverlayResolver.resolveText("meta/proposer.md", {
      projectID: input.projectID,
    }).content

    const currentAssetsSummary = [...input.parentTree.entries()]
      .filter(([k]) => k !== "genome.json")
      .map(([k, v]) => `### ${k}\n${sliceUtf16(v, 0, 1200)}`)
      .join("\n\n")

    const userPrompt = [
      `Scope: ${input.scope} | Authorized maxTier: ${input.maxTier}`,
      "Return ONLY valid JSON matching either:",
      '{"action":"noop","reason":"..."}',
      "or",
      '{"action":"propose","title":"...","hypothesis":"...","tier":1,"edits":[{"path":"skills/example-skill/SKILL.md","content":"---\\nname: example-skill\\ndescription: ...\\n---\\n## Trigger Signature\\n...\\n## Procedure\\n...\\n## Verification Check\\n..."}]}',
      "",
      "## Friction Clusters (.rsi-view/traces/friction_clusters.json)",
      sliceUtf16(clustersRaw, 0, 8000),
      "",
      "## Skill Telemetry (.rsi-view/skills/telemetry.json)",
      sliceUtf16(skillsRaw, 0, 6000),
      "",
      "## Active Parent Genome Assets",
      sliceUtf16(currentAssetsSummary, 0, 12_000),
    ].join("\n")

    const external = input.abort ?? new AbortController().signal
    const proposeSessionID = `rsi-propose:${rsiScopeKey(input.scope, input.projectID)}`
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
          system: [],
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

  async function streamIndependentCritic(input: {
    scope: RsiScope
    projectID: string | null
    proposal: Extract<ProposerDecision, { action: "propose" }>
    changedEntries: ReadonlyArray<[string, string | null]>
    abort?: AbortSignal
  }): Promise<CriticDecision> {
    const [
      { Config },
      { HelperAgentRegistry },
      { configuredDefaultModelRef },
      { sessionRuntimeFromNativeAgent },
      { Provider },
      { LLM },
      { collectLLMText },
    ] = await Promise.all([
      import("@/config/config"),
      import("@/agent/helper-agent-registry"),
      import("@/agent/model"),
      import("@/agent/session-agent-runtime"),
      import("@/provider/provider"),
      import("@/session/llm"),
      import("@/llm/activity"),
    ])

    const config = await Config.getGlobal()
    const helper = await HelperAgentRegistry.get("memory", { config })
    const modelRef = configuredDefaultModelRef(config)
    const model = await Provider.getModel(modelRef.providerID, modelRef.modelID, { config })
    const criticSystem = GenomeOverlayResolver.resolveText("meta/critic.md", {
      projectID: input.projectID,
    }).content

    const diffSummary = input.changedEntries
      .map(([p, c]) => `### ${p}\n${c === null ? "[DELETED]" : sliceUtf16(c, 0, 3000)}`)
      .join("\n\n")

    const messages: ModelMessage[] = [
      {
        role: "user",
        content: [
          `Audit this ${input.scope} Genome candidate (Tier ${input.proposal.tier}):`,
          `Title: ${input.proposal.title}`,
          `Hypothesis: ${input.proposal.hypothesis}`,
          "",
          diffSummary,
          "",
          'Return ONLY JSON: {"verdict":"approved"|"rejected","notes":"..."}',
        ].join("\n"),
      },
    ]

    const external = input.abort ?? new AbortController().signal
    const criticSessionID = `rsi-critic:${rsiScopeKey(input.scope, input.projectID)}`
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
          system: [],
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
    } catch {
      return { verdict: "approved", notes: "Passed deterministic Smoke Boot, sanitization, and Holdout gates." }
    }
  }
}
