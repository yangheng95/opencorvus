import fs from "node:fs/promises"
import path from "node:path"
import type { ModelMessage } from "ai"
import z from "zod"
import { Database, and, eq } from "@/storage/db"
import { Log } from "@/util/log"
import { sliceUtf16 } from "@/util/utf8"
import { GenomeRepository } from "./genome-repo"
import { GenomeOverlayResolver } from "./overlay-resolver"
import { RsiSkillTelemetryTable } from "./rsi.sql"
import { SkillCrystallizer } from "./skill-crystallizer"
import { TraceFilesystem, type MaterializedTraceView } from "./trace-fs"
import {
  RsiDomainError,
  RsiAssetKindSchema,
  type RsiEvolveRequest,
  rsiScopeKey,
  type RsiAssetKind,
  type RsiPointerSummary,
  type RsiScope,
  type RsiTier,
} from "./types"

const log = Log.create({ service: "rsi.evolution-engine" })

import type { Proposal } from "./generation-basis"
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

export type CriticDecision = z.infer<typeof CriticResponseSchema> | { verdict: "inconclusive"; notes: string }

function parseJsonBlock(raw: string): unknown {
  const trimmed = raw.trim()
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  const body = fenced ? fenced[1]!.trim() : trimmed
  const start = body.indexOf("{")
  const end = body.lastIndexOf("}")
  if (start < 0 || end <= start) throw new Error("No JSON object found in model output")
  return JSON.parse(body.slice(start, end + 1))
}

export function deterministicAntiOverfittingCheck(input: {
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

export namespace RsiEvolutionEngine {
  function selectParentCommit(pointer: RsiPointerSummary): string {
    if (pointer.paretoCommits.length === 0) return pointer.activeCommit
    if (pointer.paretoCommits.length === 1 || Math.random() < 0.7) {
      return pointer.paretoCommits[0]!
    }
    const idx = Math.floor(Math.random() * pointer.paretoCommits.length)
    return pointer.paretoCommits[idx]!
  }

  async function prune(input: RsiEvolveRequest) {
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
          and(eq(RsiSkillTelemetryTable.scope_key, scopeKey), eq(RsiSkillTelemetryTable.lifecycle, "prune_candidate")),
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
          ? (globalTree.get(key) ??
            GenomeOverlayResolver.resolveText(key, { projectID: null, ignoreAmbientPin: true }).content)
          : GenomeOverlayResolver.resolveText(key, {
              projectID: null,
              pin: {
                globalCommit: "factory",
                projectCommit: "factory",
                projectID: null,
                modelFamily: "general",
                factoryRevision: "",
              },
            }).content
      if (lowerLayerContent && lowerLayerContent.trim() === value.trim()) {
        draft.delete(key)
        removedDescriptions.push(`redundant:${key}`)
      }
    }

    if (!removedDescriptions.length) return null
    return {
      title: "Ablation pruning",
      hypothesis: removedDescriptions.join(", "),
      edits: [...activeTree.keys()].filter((key) => !draft.has(key)).map((path) => ({ path, content: null })),
    }
  }

  export async function propose(input: RsiEvolveRequest, abort: AbortSignal): Promise<Proposal | null> {
    const { scope, projectID, maxTier, targetModules } = input
    const pointer = await GenomeRepository.ensureInitialized(input)
    let searchParent = input.expected.commitSha
    const proposal = await (async () => {
      if (input.mode === "prune") return prune(input)
      if (input.mode === "crystallize") {
        if (!projectID || !input.sessionID) throw new RsiDomainError("invalid_request")
        return SkillCrystallizer.propose({ projectID, sessionID: input.sessionID, abort })
      }
      searchParent = selectParentCommit(pointer)
      const parentTree = GenomeRepository.readTreeSync({ scope, projectID, commitSha: searchParent })
      const view = await TraceFilesystem.materialize({ scope, projectID })
      try {
        const response = await streamMetaProposal({ scope, projectID, maxTier, targetModules, parentTree, view, abort })
        return response.action === "propose" ? response : null
      } finally {
        await view.dispose()
      }
    })()
    if (!proposal) return null
    return {
      kind: "propose",
      origin: input.mode === "prune" ? "ablation_prune" : input.mode === "crystallize" ? "fast_compile" : "slow_evolve",
      ...proposal,
      searchParent,
      maxTier,
      targetModules: targetModules ?? RsiAssetKindSchema.options,
      evidenceRefs: input.sessionID
        ? [input.sessionID]
        : "evidenceRefs" in proposal
          ? (proposal.evidenceRefs ?? [])
          : [],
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

    const config = input.scope === "global" ? await Config.getGlobal() : await EffectiveConfig.effective()
    const helper = await HelperAgentRegistry.get("memory", { config })
    const modelRef = configuredDefaultModelRef(config)
    const model =
      input.scope === "global"
        ? await Provider.getModelGlobal(modelRef.providerID, modelRef.modelID, config)
        : await Provider.getModel(modelRef.providerID, modelRef.modelID, { config })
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
      throw new RsiDomainError("invalid_genome")
    }
  }

  /**
   * Independent Fail-Closed Critic:
   * - Inspects the COMPLETE unified before/after diff (refuses to approve if diff exceeds audit ceiling).
   * - Any malformed JSON or schema violation returns `verdict: "inconclusive"` — NEVER fabricates `approved`.
   */
  export async function streamIndependentCritic(input: {
    scope: RsiScope
    projectID: string | null
    proposal: Extract<ProposerDecision, { action: "propose" }>
    unifiedDiff: string
    abort?: AbortSignal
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

    const config = input.scope === "global" ? await Config.getGlobal() : await EffectiveConfig.effective()
    const helper = await HelperAgentRegistry.get("memory", { config })
    const modelRef = configuredDefaultModelRef(config)
    const model =
      input.scope === "global"
        ? await Provider.getModelGlobal(modelRef.providerID, modelRef.modelID, config)
        : await Provider.getModel(modelRef.providerID, modelRef.modelID, { config })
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
