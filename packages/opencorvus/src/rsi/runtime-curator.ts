import type { ModelMessage } from "ai"
import z from "zod"
import { sanitizeMemoryText } from "@/memory/sanitize-text"
import { Database, sql } from "@/storage/db"
import { Log } from "@/util/log"
import { sliceUtf16 } from "@/util/utf8"
import { RsiBudgetLedger } from "./budget-ledger"
import { EffectiveGenome } from "./effective-genome"
import { lastSettledCurationWatermarkMs } from "./learning-queue"
import type { evolutionPolicy } from "./operator-policy"
import { SkillCrystallizer } from "./skill-crystallizer"
import { developmentEvidence } from "./trace-projection"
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

export const GATEWAY_RUNTIME_CURATOR_PROMPT = `# OpenCorvus Gateway Central RSI Runtime Curator

You are the central Gateway RSI (Recursive Self-Improvement) Curator. Individual sessions, tasks, and missions NEVER trigger evolution directly; instead, they record immutable runtime facts over a multi-day observation window. Your responsibility is to audit the accumulated time-window runtime ledger and decide WHETHER a genuine long-term experience warrants initiating a targeted evolution request.

## Curation Discipline
1. **High Bar — Default to \`noop\`**:
   - Return \`{"action":"noop","summary":"..."}\` whenever observed failures, retries, or corrections are sporadic one-off incidents, user typos, transient environment hiccups, contradictory signals, or narrow single-task noise without a durable multi-session / multi-day root cause.
   - Never initiate an evolution request merely because many runs occurred; every initiated evolution spends isolated replay evaluation budget.
2. **Initiate \`crystallize\` (Project Scope Procedural Experience)**:
   - Choose \`"mode":"crystallize"\` when multiple sessions across the observation window repeatedly overcame the same domain workflow, build/test diagnosis sequence, or multi-call read-only inspection pattern that should be distilled into a reusable Skill (\`skills/<name>/SKILL.md\`) or read-only QuickJS Micro-Tool (\`micro-tools/<id>\`).
3. **Initiate \`evolve\` (Systemic Multi-Module Harness Improvement)**:
   - Choose \`"mode":"evolve"\` with minimal necessary \`targetModules\` (\`prompt\`, \`skill\`, \`micro_tool\`, \`hook\`, \`meta\`) and \`recommendedTier\` when cross-day clusters expose a systemic Harness instruction, mode, tool-usage convention, or hook gap (and for all cross-project \`global\` improvements).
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
    targetModules: z.array(RsiAssetKindSchema).min(1).max(5).optional(),
    recommendedTier: RsiTierSchema.optional(),
    focusFingerprints: z.array(z.string().min(1)).max(12).optional(),
  }),
])

export type CuratorModelDecision = z.infer<typeof CuratorResponseSchema>

function parseJsonBlock(raw: string): unknown {
  const trimmed = raw.trim()
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  const body = fenced ? fenced[1]!.trim() : trimmed
  const start = body.indexOf("{")
  const end = body.lastIndexOf("}")
  if (start < 0 || end <= start) throw new Error("No JSON object found in curator output")
  return JSON.parse(body.slice(start, end + 1))
}

export interface WindowDigestSummary {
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

export interface WindowClusterEntry {
  fingerprint: string
  kind: string
  severity: string
  freshOccurrences: number
  totalOccurrences: number
  distinctSessions: number
  spanHours: number
  projectCount: number
}

export interface WindowRuntimeDigest {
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
  pruneCandidates: string[]
  healthCounts: Array<{ classification: string; count: number }>
  evolvableAssetCount: number
}

export type CurationOutcome =
  | {
      action: "noop"
      reasonCode: "curated_noop" | "curated_no_qualified_evidence"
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
  }): WindowRuntimeDigest {
    const now = input.now ?? Date.now()
    const projectID = input.scope === "project" ? input.projectID : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    const isGlobal = scopeKey === "global"

    const dbData = Database.use((db) => {
      const sinceMs = input.sinceMs ?? lastSettledCurationWatermarkMs(db, scopeKey) ?? 0
      const agg = db.get<{
        totalOccurrences: number
        successfulOccurrences: number
        failedOrBlockedOccurrences: number
        firstAt: number | null
        activeDays: number
        freshSignalOccurrences: number
      }>(sql`
        WITH win AS (
          SELECT o.idem occurrence, p.id project, o.created_ms at_ms,
                 coalesce(json_extract(o.result, '$.terminal'), 'unknown') terminal
          FROM rsi_operation o JOIN project p ON o.scope_key = 'project:' || p.id
          WHERE o.kind = 'observe' AND o.state = 'done' AND p.replay_run_id IS NULL
            AND ${isGlobal ? sql`1` : sql`o.scope_key = ${scopeKey}`}
            AND o.created_ms > ${sinceMs}
        )
        SELECT
          count(DISTINCT occurrence) AS totalOccurrences,
          count(DISTINCT CASE WHEN terminal IN ('completed', 'resolved', 'accepted') THEN occurrence END) AS successfulOccurrences,
          count(DISTINCT CASE WHEN terminal IN ('failed', 'blocked') THEN occurrence END) AS failedOrBlockedOccurrences,
          min(at_ms) AS firstAt,
          count(DISTINCT date(at_ms / 1000, 'unixepoch')) AS activeDays,
          (
            SELECT count(DISTINCT w.occurrence)
            FROM win w JOIN rsi_friction_event e
              ON e.occurrence_id = w.occurrence AND e.project_id = w.project
            WHERE w.terminal IN ('completed', 'resolved', 'accepted')
          ) AS freshSignalOccurrences
        FROM win
      `)!

      const byKind = db.all<{ kind: string; terminal: string; count: number }>(sql`
        SELECT
          coalesce(json_extract(o.request, '$.kind'), 'session') AS kind,
          coalesce(json_extract(o.result, '$.terminal'), 'unknown') AS terminal,
          count(*) AS count
        FROM rsi_operation o JOIN project p ON o.scope_key = 'project:' || p.id
        WHERE o.kind = 'observe' AND o.state = 'done' AND p.replay_run_id IS NULL
          AND ${isGlobal ? sql`1` : sql`o.scope_key = ${scopeKey}`}
          AND o.created_ms > ${sinceMs}
        GROUP BY 1, 2
        ORDER BY count DESC
      `)

      const recentOccurrences = db.all<{
        occurrenceID: string
        kind: string
        terminal: string
        verifiedSteps: number
        skillsUsed: number
        atMs: number
      }>(sql`
        SELECT
          o.idem AS occurrenceID,
          coalesce(json_extract(o.request, '$.kind'), 'session') AS kind,
          coalesce(json_extract(o.result, '$.terminal'), 'unknown') AS terminal,
          coalesce(json_array_length(o.result, '$.verified'), 0) AS verifiedSteps,
          coalesce(json_array_length(o.result, '$.links'), 0) AS skillsUsed,
          o.created_ms AS atMs
        FROM rsi_operation o JOIN project p ON o.scope_key = 'project:' || p.id
        WHERE o.kind = 'observe' AND o.state = 'done' AND p.replay_run_id IS NULL
          AND ${isGlobal ? sql`1` : sql`o.scope_key = ${scopeKey}`}
          AND o.created_ms > ${sinceMs}
        ORDER BY o.created_ms DESC
        LIMIT 25
      `)

      const clusters = db
        .all<{
          fingerprint: string
          kind: string
          severity: string
          freshOccurrences: number
          totalOccurrences: number
          distinctSessions: number
          spanMs: number
          projectCount: number
        }>(sql`
          SELECT
            e.fingerprint AS fingerprint,
            e.kind AS kind,
            e.severity AS severity,
            count(DISTINCT CASE WHEN o.created_ms > ${sinceMs} THEN o.idem END) AS freshOccurrences,
            count(DISTINCT o.idem) AS totalOccurrences,
            count(DISTINCT e.session_id) AS distinctSessions,
            coalesce(max(o.created_ms) - min(o.created_ms), 0) AS spanMs,
            count(DISTINCT e.project_id) AS projectCount
          FROM rsi_friction_event e
          JOIN project p ON p.id = e.project_id AND p.replay_run_id IS NULL
          JOIN rsi_operation o
            ON o.idem = e.occurrence_id
           AND o.kind = 'observe'
           AND o.state = 'done'
           AND o.scope_key = 'project:' || p.id
          WHERE e.occurrence_id IS NOT NULL
            AND ${isGlobal ? sql`1` : sql`o.scope_key = ${scopeKey}`}
            AND json_extract(o.result, '$.terminal') IN ('completed', 'resolved', 'accepted')
          GROUP BY e.fingerprint, e.kind, e.severity
          HAVING max(o.created_ms) > ${sinceMs}
          ORDER BY freshOccurrences DESC, totalOccurrences DESC, projectCount DESC
          LIMIT 15
        `)
        .map(
          (row): WindowClusterEntry => ({
            fingerprint: row.fingerprint,
            kind: row.kind,
            severity: row.severity,
            freshOccurrences: Number(row.freshOccurrences),
            totalOccurrences: Number(row.totalOccurrences),
            distinctSessions: Number(row.distinctSessions),
            spanHours: Math.max(0, Math.floor(Number(row.spanMs) / HOUR_MS)),
            projectCount: Number(row.projectCount),
          }),
        )

      const healthCounts = db.all<{ classification: string; count: number }>(sql`
        SELECT class AS classification, count(*) AS count
        FROM rsi_runtime_health_event
        WHERE scope_key = ${scopeKey} AND activation_id = ${input.activeActivationID}
        GROUP BY class
        ORDER BY count DESC
      `)

      return { sinceMs, agg, byKind, recentOccurrences, clusters, healthCounts }
    })

    const evidence = developmentEvidence({ scope: input.scope, projectID })
    const allSkills = SkillCrystallizer.listSkills({ projectID }).filter((s) => s.scopeKey === scopeKey)
    const pruneCandidates = allSkills.filter((s) => s.lifecycle === "prune_candidate").map((s) => s.skillName)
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
      qualifiedEvidenceCount: evidence.length,
      clusterCount: dbData.clusters.length,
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
      return {
        action: "noop",
        reasonCode: "curated_no_qualified_evidence",
        summary:
          "Runtime window shows friction signals, but zero qualified development capsules are eligible for replay verification.",
        digest: digest.summary,
      }
    }

    const mode: "crystallize" | "evolve" | "prune" =
      input.scope === "global" && rawDecision.mode === "crystallize" ? "evolve" : rawDecision.mode

    const requestedModules =
      input.scope === "global" && rawDecision.mode === "crystallize" && !rawDecision.targetModules?.length
        ? (["skill"] as RsiAssetKind[])
        : rawDecision.targetModules

    let targetModules: RsiAssetKind[] | undefined
    if (mode === "evolve" && requestedModules?.length) {
      const allowed = requestedModules.filter((m) => limits.allowedModules.includes(m))
      if (!allowed.length) {
        return {
          action: "noop",
          reasonCode: "curated_noop",
          summary: "Curated target modules are disallowed by active operator or meta policy.",
          digest: digest.summary,
        }
      }
      targetModules = [...new Set(allowed)]
    } else if (mode === "crystallize" && !limits.allowedModules.includes("skill") && !limits.allowedModules.includes("micro_tool")) {
      return {
        action: "noop",
        reasonCode: "curated_noop",
        summary: "Skill crystallization is disallowed by active operator module policy.",
        digest: digest.summary,
      }
    }

    const knownFingerprints = new Set([
      ...digest.clusters.map((c) => c.fingerprint),
      ...digest.evidence.map((e) => e.fingerprint),
    ])
    const focusFingerprints = rawDecision.focusFingerprints?.filter((fp) => knownFingerprints.has(fp))
    const effectiveTier = Math.max(1, Math.min(input.maxTier, rawDecision.recommendedTier ?? input.maxTier)) as RsiTier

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
      ...(targetModules ? { targetModules } : {}),
      curation,
      digest: digest.summary,
    }
  }

  export async function curate(input: {
    operationID: string
    scope: RsiScope
    projectID: string | null
    activeActivationID: string
    maxTier: RsiTier
    limits: ReturnType<typeof evolutionPolicy>
    sinceMs?: number
    now?: number
    abort?: AbortSignal
  }): Promise<CurationOutcome> {
    const digest = buildWindowDigest({
      scope: input.scope,
      projectID: input.projectID,
      activeActivationID: input.activeActivationID,
      allowBuiltinToolEvolution: input.limits.allowBuiltinToolEvolution,
      sinceMs: input.sinceMs,
      now: input.now,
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

    const userPrompt = [
      `Target Scope: ${input.scope} (maxTier=${input.maxTier})`,
      `Authorized Modules: [${input.limits.allowedModules.join(", ")}]`,
      `allowBuiltinToolEvolution: ${input.limits.allowBuiltinToolEvolution}`,
      "",
      "Return ONLY valid JSON matching either:",
      '{"action":"noop","summary":"Concise explanation of why the accumulated window records do not warrant mutating the Genome."}',
      "or",
      '{"action":"request_evolution","mode":"crystallize"|"evolve"|"prune","summary":"Cross-day multi-run pattern synthesis","hypothesis":"Concrete falsifiable improvement hypothesis for downstream proposal and replay verification","targetModules":["skill"],"recommendedTier":1,"focusFingerprints":["..."]}',
      "",
      "## Time-Window Summary",
      JSON.stringify({
        ...digest.summary,
        breakdownByKindAndTerminal: digest.byKind,
        deploymentHealth: digest.healthCounts,
        evolvableAssetCount: digest.evolvableAssetCount,
      }),
      "",
      "## Cross-Session & Cross-Day Friction Clusters",
      sliceUtf16(JSON.stringify(digest.clusters), 0, 5000),
      "",
      "## Recent Window Runtime Occurrences",
      sliceUtf16(JSON.stringify(digest.recentOccurrences), 0, 4000),
      "",
      "## Skill Causal Telemetry & Prune Candidates",
      sliceUtf16(JSON.stringify({ skills: digest.skills, pruneCandidates: digest.pruneCandidates }), 0, 4000),
      "",
      "## Qualified Development Trajectories",
      sliceUtf16(JSON.stringify(digest.evidence), 0, 9000),
    ].join("\n")

    const external = input.abort ?? new AbortController().signal
    const curateSessionID = `rsi-curate:${digest.summary.scopeKey}:${Date.now()}`
    const messages: ModelMessage[] = [{ role: "user", content: userPrompt }]
    const raw = await collectLLMText({
      context: { sessionID: curateSessionID, provider: model.providerID, model: model.id },
      external,
      start: (run) =>
        LLM.stream({
          rsiAccounting: RsiBudgetLedger.current(),
          activity: { id: run.id, attempt: run.attempt },
          sessionID: curateSessionID,
          agentID: "memory",
          agent: sessionRuntimeFromNativeAgent({ ...helper, prompt: GATEWAY_RUNTIME_CURATOR_PROMPT }),
          requestID: `rsi-curate:${input.operationID}:${run.attempt}`,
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

    let parsed: CuratorModelDecision
    try {
      parsed = CuratorResponseSchema.parse(parseJsonBlock(raw))
    } catch (error) {
      log.warn("gateway runtime curator returned non-conforming JSON", {
        operationID: input.operationID,
        error: error instanceof Error ? error.message : String(error),
      })
      throw new RsiDomainError("invalid_genome")
    }

    return enforceKernelCurationDecision({
      operationID: input.operationID,
      scope: input.scope,
      maxTier: input.maxTier,
      limits: input.limits,
      digest,
      rawDecision: parsed,
    })
  }
}
