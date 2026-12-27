import { RsiConversation } from "./conversation"
import { packContext } from "./context-packing"
import { reflectiveLessons } from "./reflective-lessons"
import z from "zod"
import { sanitizeMemoryText } from "@/memory/sanitize-text"
import { Database, sql } from "@/storage/db"
import { Log } from "@/util/log"
import { sliceUtf16 } from "@/util/utf8"
import { RsiBudgetLedger } from "./budget-ledger"
import { EffectiveGenome } from "./effective-genome"
import { activeDaysInWindow, lastSettledCurationWatermarkMs } from "./learning-queue"
import type { evolutionPolicy, observationRequirements } from "./operator-policy"
import { SkillCrystallizer, skillDecisionGuidance } from "./skill-crystallizer"
import { developmentEvidence, observationWindow } from "./trace-projection"
import {
  RsiAssetKindSchema,
  RsiCurationBriefSchema,
  RsiDomainError,
  RsiTierSchema,
  rsiScopeKey,
  type RsiAssetKind,
  type RsiCurationBrief,
  type RsiScope,
  type RsiTier,
} from "./types"

const log = Log.create({ service: "rsi.runtime-curator" })
const HOUR_MS = 3_600_000
const HALF_LIFE_MS = 72 * HOUR_MS

export const GATEWAY_RUNTIME_CURATOR_PROMPT = `# OpenCorvus Gateway Central RSI Runtime Curator

You are the central Gateway RSI (Recursive Self-Improvement) Curator. Individual sessions, tasks, and missions record runtime facts. Audit the configured observation window and decide whether the evidence warrants a targeted evolution request.

Use observationRequirements for the configured thresholds. windowHours and activeDays describe the history actually observed. When minActiveDays is one, assess recurrence across independent sessions within the window. Evidence across days is optional in that case. Meeting the thresholds alone provides no evidence of benefit.

## Curation Discipline
${skillDecisionGuidance}

An observed_command_exits entry is project telemetry. It records a nonzero exit followed by a later zero exit in one completed occurrence, recurring across sessions. Its empty turns protect private inputs. The commands may be different. Infer neither the program names nor the correctness of a deliverable from exit codes alone.
1. **High Bar — Default to \`noop\`**:
   - Return \`{"action":"noop","summary":"..."}\` for sporadic incidents, user typos, transient environment hiccups, contradictory signals, or narrow single-task noise without a reusable pattern. Explain the specific gap in the evidence.
   - Never initiate an evolution request merely because many runs occurred; every initiated evolution spends isolated replay evaluation budget.
2. **Initiate \`crystallize\` (Project Scope Procedural Experience)**:
   - Choose \`"mode":"crystallize"\` when multiple sessions across the observation window repeatedly overcame the same domain workflow, build/test diagnosis sequence, or multi-call read-only inspection pattern that should be distilled into a reusable Skill (\`skills/<name>/SKILL.md\`) or read-only QuickJS Micro-Tool (\`micro-tools/<id>\`).
3. **Initiate \`evolve\` (Systemic Multi-Module & Expert Squad Improvement)**:
   - Choose \`"mode":"evolve"\` with minimal necessary \`targetModules\` (\`prompt\`, \`skill\`, \`micro_tool\`, \`hook\`, \`meta\`, \`expert_squad\`) and \`recommendedTier\` when recurring clusters expose a systemic Harness instruction, mode, tool-usage convention, or hook gap (and for all cross-project \`global\` improvements).
   - **Distill or Refine an Expert Squad (\`targetModules: ["expert_squad"]\`)**: when accumulated runs across \`session\`, \`task\`, or \`mission\` occurrences repeatedly execute a structured multi-stage or multi-role workflow (e.g., recurring triage -> diagnosis -> fix -> verification, release audit, structured research/analysis -> review -> report) that benefits from a dedicated scheduler, specialized dynamic agents, virtual workflows (DAG / loop / choice / adaptive), capability sets, configuration fields, and bundled skills/tools/MCP. Stay within the supplied maxTier. Declarative squads require tier 2. Executable package tools, remote MCP servers and privileged contracts require tier 4.
4. **Initiate \`prune\` (Degraded or Stale Skill Cleanup)**:
   - Choose \`"mode":"prune"\` only when \`pruneCandidates\` lists skills showing negative causal contribution or prolonged zero-contribution staleness.
5. **Built-in System Tool Boundary**:
   - Unless \`allowBuiltinToolEvolution\` is explicitly \`true\`, built-in system tool prompts (\`prompts/tools/*.txt\`, e.g. \`bash\`, \`read\`, \`edit\`, \`write\`, \`apply_patch\`, \`glob\`, \`grep\`, \`ls\`) are Kernel-protected and excluded; express tool-usage conventions via \`skill\`, \`micro_tool\`, or mode/core \`prompt\` assets.
6. Output ONLY a single valid JSON object matching the requested schema.`

const CuratorResponseSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("noop"),
    summary: z.string().trim().min(5).max(1500),
  }),
  z.strictObject({
    action: z.literal("request_evolution"),
    mode: z.enum(["crystallize", "evolve", "prune"]),
    summary: z.string().trim().min(10).max(1500),
    hypothesis: z.string().trim().min(10).max(2000),
    targetModules: z.array(RsiAssetKindSchema).min(1).max(RsiAssetKindSchema.options.length).optional(),
    recommendedTier: RsiTierSchema.optional(),
    focusFingerprints: z.array(z.string().min(1)).max(12).optional(),
  }),
])

type CuratorModelDecision = z.infer<typeof CuratorResponseSchema>

function parseJsonBlock(raw: string): unknown {
  const trimmed = raw.trim()
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  const body = fenced ? fenced[1]!.trim() : trimmed
  const start = body.indexOf("{")
  const end = body.lastIndexOf("}")
  if (start < 0 || end <= start) throw new Error("No JSON object found in curator output")
  return JSON.parse(body.slice(start, end + 1))
}

interface WindowDigestSummary {
  scopeKey: string
  sinceMs: number
  nowMs: number
  windowHours: number
  activeDays: number
  totalOccurrences: number
  successfulOccurrences: number
  failedOrBlockedOccurrences: number
  freshSignalOccurrences: number
  qualifiedEvidenceCount: number
  clusterCount: number
  pruneCandidateSkills: string[]
}

interface WindowClusterEntry {
  fingerprint: string
  kind: string
  severity: string
  recencyScore: number
  totalOccurrences: number
  distinctSessions: number
  spanHours: number
  projectCount: number
}

interface WindowRuntimeDigest {
  summary: WindowDigestSummary
  byKind: Array<{ kind: string; terminal: string; count: number }>
  recentOccurrences: Array<{
    occurrenceID: string
    kind: string
    terminal: string
    verifiedSteps: number
    skillsUsed: number
    atMs: number
  }>
  clusters: WindowClusterEntry[]
  evidence: ReturnType<typeof developmentEvidence>
  skills: Array<{
    skillName: string
    lifecycle: string
    invocations: number
    winRate: number | null
    contribution: number | null
  }>
  expertSquads: Array<{
    id: string
    namespace: string
    version: string
    label: string
    productPillars: readonly string[]
    agentCount: number
    workflowCount: number
    skillCount: number
    toolCount: number
    mcpCount: number
    tier: RsiTier
  }>
  workflowPatterns: Array<{
    toolSequence: string
    occurrences: number
    kinds: string[]
  }>
  pruneCandidates: string[]
  healthCounts: Array<{ classification: string; count: number }>
  evolvableAssetCount: number
}

type CurationOutcome =
  | {
      action: "noop"
      reasonCode: "curated_noop" | "curated_no_qualified_evidence" | "curated_evidence_truncated"
      summary: string
      digest: WindowDigestSummary
    }
  | {
      action: "request_evolution"
      mode: "crystallize" | "evolve" | "prune"
      maxTier: RsiTier
      targetModules?: RsiAssetKind[]
      curation: RsiCurationBrief
      digest: WindowDigestSummary
    }

export namespace RsiRuntimeCurator {
  export function buildWindowDigest(input: {
    scope: RsiScope
    projectID: string | null
    activeActivationID: string
    allowBuiltinToolEvolution: boolean
    sinceMs?: number
    now?: number
    windowOperationID?: string
  }): WindowRuntimeDigest {
    const now = input.now ?? Date.now()
    const projectID = input.scope === "project" ? input.projectID : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    const dbData = Database.transaction((db) => {
      const sinceMs = input.sinceMs ?? lastSettledCurationWatermarkMs(db, scopeKey) ?? 0
      const window = observationWindow(scopeKey, sinceMs, now, input.windowOperationID)
      const agg = db.get<{
        totalOccurrences: number
        successfulOccurrences: number
        failedOrBlockedOccurrences: number
        firstAt: number | null
        activeDays: number
        freshSignalOccurrences: number
        qualifiedEvidenceCount: number
        clusterCount: number
      }>(sql`
        WITH ${window}
        SELECT
          count(DISTINCT occurrence) AS totalOccurrences,
          (SELECT count(DISTINCT occurrence) FROM successful) AS successfulOccurrences,
          count(DISTINCT CASE WHEN terminal IN ('failed', 'blocked') THEN occurrence END) AS failedOrBlockedOccurrences,
          (SELECT min(at_ms) FROM successful) AS firstAt,
          ${activeDaysInWindow} AS activeDays,
          (SELECT count(DISTINCT occurrence) FROM signal_occurrences) AS freshSignalOccurrences,
          (SELECT count(DISTINCT revision) FROM development_sources) AS qualifiedEvidenceCount,
          (SELECT count(*) FROM (SELECT DISTINCT fingerprint, kind, severity FROM signals)) AS clusterCount
        FROM observations
      `)!

      const byKind = db.all<{ kind: string; terminal: string; count: number }>(sql`
        WITH ${window}
        SELECT kind, terminal, count(*) AS count
        FROM observations GROUP BY kind, terminal ORDER BY count DESC, kind, terminal
      `)

      const recentOccurrences = db.all<{
        occurrenceID: string
        kind: string
        terminal: string
        verifiedSteps: number
        skillsUsed: number
        atMs: number
      }>(sql`
        WITH ${window}
        SELECT
          occurrence AS occurrenceID, kind, terminal,
          coalesce(json_array_length(result, '$.verified'), 0) AS verifiedSteps,
          coalesce(json_array_length(result, '$.links'), 0) AS skillsUsed,
          at_ms AS atMs
        FROM observations
        ORDER BY at_ms DESC, occurrence
        LIMIT 25
      `)

      const signals = db.all<{
        fingerprint: string
        kind: string
        severity: string
        occurrence: string
        session_id: string
        project: string
        at_ms: number
      }>(sql`
        WITH ${window}
        SELECT DISTINCT fingerprint, kind, severity, occurrence, session_id, project, at_ms
        FROM signals ORDER BY at_ms, occurrence
      `)
      const grouped = Map.groupBy(signals, (s) => JSON.stringify([s.fingerprint, s.kind, s.severity]))
      const clusters = [...grouped.values()]
        .map((rows): WindowClusterEntry => {
          const { fingerprint, kind, severity, at_ms } = rows[0]!
          const occurrences = new Map(rows.map((s) => [s.occurrence, s.at_ms]))
          let score = 0
          for (const at of occurrences.values()) score += Math.pow(0.5, Math.max(0, now - at) / HALF_LIFE_MS)
          return {
            fingerprint,
            kind,
            severity,
            recencyScore: Number(score.toFixed(4)),
            totalOccurrences: occurrences.size,
            distinctSessions: new Set(rows.map((s) => s.session_id)).size,
            spanHours: Math.floor((rows.at(-1)!.at_ms - at_ms) / HOUR_MS),
            projectCount: new Set(rows.map((s) => s.project)).size,
          }
        })
        .sort(
          (a, b) =>
            b.recencyScore - a.recencyScore ||
            b.totalOccurrences - a.totalOccurrences ||
            b.projectCount - a.projectCount ||
            a.fingerprint.localeCompare(b.fingerprint),
        )
        .slice(0, 15)

      const healthCounts = db.all<{ classification: string; count: number }>(sql`
        SELECT class AS classification, count(*) AS count
        FROM rsi_runtime_health_event
        WHERE scope_key = ${scopeKey} AND activation_id = ${input.activeActivationID}
        AND time_ms > ${sinceMs} AND time_ms <= ${now}
        GROUP BY class
        ORDER BY count DESC
      `)

      const evidence = developmentEvidence({
        scope: input.scope,
        projectID,
        window: { sinceMs, throughMs: now, operationID: input.windowOperationID },
      })
      return { sinceMs, agg, byKind, recentOccurrences, clusters, healthCounts, evidence }
    })

    const { evidence } = dbData
    const allSkills = SkillCrystallizer.listSkills({ projectID }).filter((s) => s.scopeKey === scopeKey)
    const pruneCandidates = allSkills.filter((s) => s.lifecycle === "prune_candidate").map((s) => s.skillName)
    const activeExpertSquads = EffectiveGenome.listExpertSquadItems({ scope: input.scope, projectID }).map((squad) => ({
      id: squad.id,
      namespace: squad.namespace,
      version: squad.version,
      label: squad.label,
      productPillars: squad.productPillars,
      agentCount: squad.agentCount,
      workflowCount: squad.workflowCount,
      skillCount: squad.skillCount,
      toolCount: squad.toolCount,
      mcpCount: squad.mcpCount,
      tier: squad.tier,
    }))
    const workflowPatternMap = new Map<string, { occurrences: Set<string>; kinds: Set<string> }>()
    for (const item of evidence) {
      const tools = item.parts
        .map((entry) => entry.exit == null ? entry.tool?.trim() : `${entry.tool} (exit ${entry.exit})`)
        .filter(Boolean)
        .slice(0, 8)
      const signature = tools.length > 0 ? tools.join(" -> ") : item.kind
      let entry = workflowPatternMap.get(signature)
      if (!entry) {
        entry = { occurrences: new Set(), kinds: new Set() }
        workflowPatternMap.set(signature, entry)
      }
      entry.occurrences.add(item.occurrenceID)
      entry.kinds.add(item.kind)
    }
    const workflowPatterns = [...workflowPatternMap.entries()]
      .map(([toolSequence, stats]) => ({
        toolSequence,
        occurrences: stats.occurrences.size,
        kinds: [...stats.kinds].sort(),
      }))
      .sort((a, b) => b.occurrences - a.occurrences || a.toolSequence.localeCompare(b.toolSequence))
      .slice(0, 12)
    const assets = EffectiveGenome.listEffectiveAssetFiles({
      scope: input.scope,
      projectID,
      includeBuiltinToolPrompts: input.allowBuiltinToolEvolution,
    })

    const windowHours =
      dbData.agg.firstAt !== null ? Math.max(0, Math.floor((now - Number(dbData.agg.firstAt)) / HOUR_MS)) : 0

    const summary: WindowDigestSummary = {
      scopeKey,
      sinceMs: dbData.sinceMs,
      nowMs: now,
      windowHours,
      activeDays: Number(dbData.agg.activeDays),
      totalOccurrences: Number(dbData.agg.totalOccurrences),
      successfulOccurrences: Number(dbData.agg.successfulOccurrences),
      failedOrBlockedOccurrences: Number(dbData.agg.failedOrBlockedOccurrences),
      freshSignalOccurrences: Number(dbData.agg.freshSignalOccurrences),
      qualifiedEvidenceCount: dbData.agg.qualifiedEvidenceCount,
      clusterCount: dbData.agg.clusterCount,
      pruneCandidateSkills: pruneCandidates,
    }

    return {
      summary,
      byKind: dbData.byKind,
      recentOccurrences: dbData.recentOccurrences.map((r) => ({
        ...r,
        occurrenceID: sanitizeMemoryText(r.occurrenceID),
      })),
      clusters: dbData.clusters,
      evidence,
      skills: allSkills.map((s) => ({
        skillName: s.skillName,
        lifecycle: s.lifecycle,
        invocations: s.invocations,
        winRate: s.winRate,
        contribution: s.contribution,
      })),
      expertSquads: activeExpertSquads,
      workflowPatterns,
      pruneCandidates,
      healthCounts: dbData.healthCounts,
      evolvableAssetCount: assets.length,
    }
  }

  export function enforceKernelCurationDecision(input: {
    operationID: string
    scope: RsiScope
    maxTier: RsiTier
    limits: ReturnType<typeof evolutionPolicy>
    digest: WindowRuntimeDigest
    rawEvidenceCount?: number
    rawDecision: CuratorModelDecision
  }): CurationOutcome {
    const { digest, rawDecision, limits } = input
    if (rawDecision.action === "noop") {
      return {
        action: "noop",
        reasonCode: "curated_noop",
        summary: sanitizeMemoryText(rawDecision.summary),
        digest: digest.summary,
      }
    }

    if (rawDecision.mode === "prune" && digest.pruneCandidates.length === 0) {
      return {
        action: "noop",
        reasonCode: "curated_noop",
        summary: "Curator requested skill pruning, but zero prune_candidate skills exist in this scope.",
        digest: digest.summary,
      }
    }

    if (rawDecision.mode !== "prune" && digest.evidence.length === 0) {
      const truncated = (input.rawEvidenceCount ?? 0) > 0
      return {
        action: "noop",
        reasonCode: truncated ? "curated_evidence_truncated" : "curated_no_qualified_evidence",
        summary: truncated
          ? "Qualified development capsules exist in this window, but were omitted because the curator context budget was exhausted."
          : "Runtime window shows friction signals, but zero qualified development capsules are eligible for replay verification.",
        digest: digest.summary,
      }
    }

    const mode: "crystallize" | "evolve" | "prune" =
      input.scope === "global" && rawDecision.mode === "crystallize" ? "evolve" : rawDecision.mode

    const effectiveTier = Math.min(input.maxTier, rawDecision.recommendedTier ?? input.maxTier) as RsiTier
    const targetModules = limits.allowedModules.filter((kind) => {
      if (rawDecision.targetModules && !rawDecision.targetModules.includes(kind)) return false
      if (mode === "prune") return kind === "skill"
      if (rawDecision.mode === "crystallize") return kind === "skill" || kind === "micro_tool"
      if (kind === "meta") return effectiveTier === 4
      if (kind === "expert_squad" || kind === "hook") return effectiveTier >= 2
      return true
    })
    if (!targetModules.length) {
      return {
        action: "noop",
        reasonCode: "curated_noop",
        summary: "No requested modules are eligible for this mode, tier and policy.",
        digest: digest.summary,
      }
    }

    const knownFingerprints = new Set([
      ...digest.clusters.map((c) => c.fingerprint),
      ...digest.evidence.map((e) => e.fingerprint),
    ])
    const focusFingerprints = rawDecision.focusFingerprints?.filter((fp) => knownFingerprints.has(fp))

    const curation = RsiCurationBriefSchema.parse({
      curationOperationID: input.operationID,
      summary: sliceUtf16(sanitizeMemoryText(rawDecision.summary), 0, 2000),
      hypothesis: sliceUtf16(sanitizeMemoryText(rawDecision.hypothesis), 0, 2000),
      ...(focusFingerprints?.length ? { focusFingerprints } : {}),
      reviewedOccurrences: digest.summary.totalOccurrences,
      reviewedSignals: digest.summary.freshSignalOccurrences,
      reviewedClusters: digest.clusters.length,
      activeDays: digest.summary.activeDays,
      windowHours: digest.summary.windowHours,
    })

    return {
      action: "request_evolution",
      mode,
      maxTier: effectiveTier,
      targetModules,
      curation,
      digest: digest.summary,
    }
  }

  export async function curate(input: {
    requirements: ReturnType<typeof observationRequirements>
    operationID: string
    correlationID: string
    note?: string
    scope: RsiScope
    projectID: string | null
    activeActivationID: string
    maxTier: RsiTier
    limits: ReturnType<typeof evolutionPolicy>
    window?: { sinceMs: number; throughMs: number }
    now?: number
    abort?: AbortSignal
  }): Promise<CurationOutcome> {
    const digest = buildWindowDigest({
      scope: input.scope,
      projectID: input.projectID,
      activeActivationID: input.activeActivationID,
      allowBuiltinToolEvolution: input.limits.allowBuiltinToolEvolution,
      sinceMs: input.window?.sinceMs,
      now: input.window?.throughMs ?? input.now,
      windowOperationID: input.window && input.operationID,
    })

    if (digest.evidence.length === 0 && digest.pruneCandidates.length === 0) {
      return {
        action: "noop",
        reasonCode: "curated_no_qualified_evidence",
        summary: `Curated ${digest.summary.totalOccurrences} runtime occurrences across ${digest.summary.activeDays} active day(s) (${digest.summary.windowHours}h window); no qualified development evidence or prune-candidate skills require evolution.`,
        digest: digest.summary,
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
      { collectLLMText, NonReplayableLLMActivityPolicy },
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

    const { pruneCandidateSkills, ...summary } = digest.summary
    const userPrompt = [
      `Target Scope: ${input.scope} (maxTier=${input.maxTier})`,
      `Authorized Modules: [${input.limits.allowedModules.join(", ")}]`,
      `allowBuiltinToolEvolution: ${input.limits.allowBuiltinToolEvolution}`,
      "",
      "Return ONLY valid JSON matching either:",
      '{"action":"noop","summary":"Concise explanation of why the accumulated window records do not warrant mutating the Genome."}',
      "or",
      '{"action":"request_evolution","mode":"crystallize"|"evolve"|"prune","summary":"Recurring pattern in the observed work","hypothesis":"Concrete falsifiable improvement hypothesis for downstream proposal and replay verification","targetModules":["skill"],"recommendedTier":1,"focusFingerprints":["..."]}',
      "",
      ...(input.note ? ["## Operator Guidance", input.note, ""] : []),
      "## Time-Window Summary",
      JSON.stringify({
        ...summary,
        observationRequirements: input.requirements,
        pruneCandidateCount: pruneCandidateSkills.length,
        breakdownByKindAndTerminal: digest.byKind,
        deploymentHealth: digest.healthCounts,
        evolvableAssetCount: digest.evolvableAssetCount,
      }),
      "",
      "## Active Evolved Expert Squads & Recurring Workflow Patterns, clusters, evidence and lessons",
    ].join("\n")
    const { messages, packed } = packContext({
      config,
      model,
      system: GATEWAY_RUNTIME_CURATOR_PROMPT,
      required: userPrompt,
      groups: {
        clusters: { weight: 4, items: digest.clusters },
        evidence: { weight: 5, items: digest.evidence },
        lessons: {
          weight: 2,
          items: reflectiveLessons(
            digest.summary.scopeKey,
            RsiBudgetLedger.current()?.correlationID ?? input.operationID,
          ),
        },
        pruneCandidates: { weight: 1, items: digest.pruneCandidates },
        recentOccurrences: { weight: 2, items: digest.recentOccurrences },
        skills: { weight: 2, items: digest.skills },
        expertSquads: { weight: 2, items: digest.expertSquads },
        workflowPatterns: { weight: 2, items: digest.workflowPatterns },
      },
    })

    const external = input.abort ?? new AbortController().signal
    const curateRequestID = `rsi-curate:${input.operationID}`
    const conversation = { correlationID: input.correlationID, operationID: input.operationID, scopeKey: digest.summary.scopeKey }
    const parsed = await RsiConversation.observeDecision(conversation, "curator", model, async (observer) => {
      const raw = await collectLLMText({
        ...observer,
        policy: NonReplayableLLMActivityPolicy,
        context: { sessionID: curateRequestID, provider: model.providerID, model: model.id },
        external,
        start: (run) =>
          LLM.stream({
            rsiAccounting: RsiBudgetLedger.current(),
            activity: { id: run.id, attempt: run.attempt },
            usagePurpose: "rsi",
            agentID: "memory",
            agent: sessionRuntimeFromNativeAgent({ ...helper, prompt: GATEWAY_RUNTIME_CURATOR_PROMPT }),
            requestID: `${curateRequestID}:${run.attempt}`,
            system: [GATEWAY_RUNTIME_CURATOR_PROMPT],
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
        return CuratorResponseSchema.parse(parseJsonBlock(raw))
      } catch (error) {
        log.warn("gateway runtime curator returned non-conforming JSON", {
          operationID: input.operationID,
          error: error instanceof Error ? error.message : String(error),
        })
        throw new RsiDomainError("invalid_genome")
      }
    })

    return enforceKernelCurationDecision({
      operationID: input.operationID,
      scope: input.scope,
      maxTier: input.maxTier,
      limits: input.limits,
      rawEvidenceCount: digest.evidence.length,
      digest: {
        ...digest,
        clusters: packed.clusters,
        evidence: packed.evidence,
        pruneCandidates: packed.pruneCandidates,
      },
      rawDecision: parsed,
    })
  }
}
