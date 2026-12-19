import { RsiBudgetLedger } from "./budget-ledger"
import { sanitizeMemoryText } from "@/memory/sanitize-text"
import { packContext } from "./context-packing"
import { reflectiveLessons } from "./reflective-lessons"
import z from "zod"
import { ConfigMarkdown } from "@/config/markdown"
import { SessionTable } from "@/session/session.sql"
import { SkillNameSchema } from "@/skill/name"
import { Database, eq, sql } from "@/storage/db"
import { Log } from "@/util/log"
import { sliceUtf16 } from "@/util/utf8"
import { EffectiveGenome } from "./effective-genome"
import { SkillAttribution } from "./skill-attribution"
import { KernelLimits } from "./kernel-limits"
import type { PublicDevelopmentEvidence } from "./trace-projection"
import {
  RsiDomainError,
  GenomeMicroToolSpecSchema,
  RsiSkillItemSchema,
  rsiScopeKey,
  type RsiCurationBrief,
  type RsiAssetKind,
  type RsiSkillItem,
} from "./types"

const log = Log.create({ service: "rsi.skill-crystallizer" })

const CrystallizeDecisionSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("noop"),
    reason: z.string().optional(),
  }),
  z.strictObject({
    action: z.literal("create"),
    skillName: SkillNameSchema,
    description: z.string().trim().min(8).max(400),
    triggerSignature: z.string().trim().min(5).max(500),
    verificationCheck: z.string().trim().min(3).max(500).optional(),
    requiredTools: z.array(z.string().min(1)).max(8).optional(),
    requestTextAny: z.array(z.string().min(2)).max(6).optional(),
    markdownBody: z.string().trim().min(40).max(8000),
    hypothesis: z.string().trim().min(10).max(1000),
  }),
  z.strictObject({
    action: z.literal("refine"),
    skillName: SkillNameSchema,
    description: z.string().trim().min(8).max(400),
    triggerSignature: z.string().trim().min(5).max(500),
    verificationCheck: z.string().trim().min(3).max(500).optional(),
    requiredTools: z.array(z.string().min(1)).max(8).optional(),
    requestTextAny: z.array(z.string().min(2)).max(6).optional(),
    markdownBody: z.string().trim().min(40).max(8000),
    hypothesis: z.string().trim().min(10).max(1000),
  }),
  z.strictObject({
    action: z.literal("crystallize_micro_tool"),
    toolId: z.string().regex(/^[a-z][a-z0-9_]{2,63}$/),
    description: z.string().trim().min(8).max(600),
    parameters: z.record(z.string(), z.unknown()).optional(),
    typescriptCode: z.string().trim().min(10).max(6000),
    hypothesis: z.string().trim().min(10).max(1000),
  }),
])

export type CrystallizeDecision = z.infer<typeof CrystallizeDecisionSchema>

function parseJsonBlock(raw: string): unknown {
  const trimmed = raw.trim()
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  const body = fenced ? fenced[1]!.trim() : trimmed
  const start = body.indexOf("{")
  const end = body.lastIndexOf("}")
  if (start < 0 || end <= start) {
    throw new Error("Model output did not contain a JSON object")
  }
  return JSON.parse(body.slice(start, end + 1))
}

function buildStructuredSkillMarkdown(input: {
  skillName: string
  description: string
  triggerSignature: string
  verificationCheck?: string
  requiredTools?: string[]
  requestTextAny?: string[]
  markdownBody: string
  existingSkillMarkdown?: string
}): string {
  // Preserve existing validated frontmatter fields (required_tools, auto_detect, aliases, platforms, etc.) during refine!
  let existingData: Record<string, unknown> = {}
  if (input.existingSkillMarkdown) {
    try {
      const parsed = ConfigMarkdown.parseText(input.existingSkillMarkdown, `existing:${input.skillName}`)
      if (parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data)) {
        existingData = { ...(parsed.data as Record<string, unknown>) }
      }
    } catch {}
  }

  const frontmatter: Record<string, unknown> = {
    ...existingData,
    name: input.skillName,
    description: sanitizeMemoryText(input.description).trim(),
    ...(input.requiredTools?.length ? { required_tools: input.requiredTools } : {}),
    ...(input.requestTextAny?.length
      ? {
          auto_detect: {
            ...(typeof existingData.auto_detect === "object" && existingData.auto_detect
              ? existingData.auto_detect
              : {}),
            task_signals: {
              request_text_any: input.requestTextAny,
            },
          },
        }
      : {}),
  }

  let body = sanitizeMemoryText(input.markdownBody).trim()
  if (!body.includes("## Trigger Signature")) {
    body = `## Trigger Signature\n${sanitizeMemoryText(input.triggerSignature).trim()}\n\n${body}`
  }
  if (input.verificationCheck && !body.includes("## Verification Check")) {
    body = `${body}\n\n## Verification Check\n${sanitizeMemoryText(input.verificationCheck).trim()}`
  }
  return ConfigMarkdown.stringify(`${body}\n`, frontmatter)
}

// Evidence is limited to authorized development occurrences, including in meta research.
export namespace SkillCrystallizer {
  export async function propose(input: {
    allowedModules: readonly RsiAssetKind[]
    research?: { genome: EffectiveGenome.Compiled; training: readonly PublicDevelopmentEvidence[]; global: boolean }
    projectID: string
    sessionID: string
    training?: readonly PublicDevelopmentEvidence[]
    curation?: RsiCurationBrief
    abort: AbortSignal
  }) {
    const skillsAllowed = input.allowedModules.includes("skill")
    const toolsAllowed = input.allowedModules.includes("micro_tool")
    if (!skillsAllowed && !toolsAllowed) throw new RsiDomainError("module_scope_exceeded")
    const sessionRow = Database.use((db) =>
      db
        .select({ id: SessionTable.id, title: SessionTable.title, projectID: SessionTable.project_id })
        .from(SessionTable)
        .where(eq(SessionTable.id, input.sessionID))
        .get(),
    )
    if (!sessionRow || sessionRow.projectID !== input.projectID) throw new RsiDomainError("invalid_request")
    const accounting = RsiBudgetLedger.current()
    if (!input.research && accounting?.scopeKey !== rsiScopeKey("project", input.projectID))
      throw new RsiDomainError("evaluation_incomplete")
    const evidence = input.research ? input.research.training : input.training
    if (!evidence?.length) return null
    const existingSkills = input.research
      ? [...input.research.genome.skills.values()]
      : EffectiveGenome.resolveSkills({ projectID: input.projectID })
    const existingSkillByName = new Map(existingSkills.map((s) => [s.name, s]))
    const existingInventory = existingSkills.map(({ name, source, skillMarkdown }) => ({ name, source, skillMarkdown }))

    const systemPrompt = input.research
      ? input.research.genome.files.get("meta/skill-crystallizer.md")!
      : EffectiveGenome.resolveText("meta/skill-crystallizer.md", {
          projectID: input.projectID,
          ignoreAmbientPin: true,
        }).content

    const userPrompt = [
      "Use only the authorized actions below, even if the general guidance describes other actions.",
      "Return a single JSON object matching one of these shapes.",
      '{"action":"noop","reason":"..."}',
      ...(skillsAllowed
        ? [
            '{"action":"create","skillName":"kebab-case-name","description":"...","triggerSignature":"...","verificationCheck":"...","requiredTools":["read"],"requestTextAny":["keyword"],"markdownBody":"## Trigger Signature\\n...\\n## Procedure\\n...\\n## Known Pitfalls\\n...\\n## Verification Check\\n...","hypothesis":"..."}',
            '{"action":"refine","skillName":"existing-skill-name","description":"...","triggerSignature":"...","verificationCheck":"...","markdownBody":"...","hypothesis":"..."}',
          ]
        : []),
      ...(toolsAllowed
        ? [
            '{"action":"crystallize_micro_tool","toolId":"inspect_xyz","description":"...","parameters":{"type":"object","properties":{}},"typescriptCode":"const res = await tools.glob({ pattern: \\"**/*.ts\\" }); return res.output;","hypothesis":"..."}',
          ]
        : []),
      ...(input.curation ? ["", "## Gateway Long-Term Window Curation Brief", JSON.stringify(input.curation)] : []),
      "",
      "Use the authorized development evidence and existing skill inventory below.",
    ].join("\n")

    const usageSessionID = `rsi-crystallize:${input.projectID}:${input.sessionID}:${crypto.randomUUID()}`
    const decision = await streamCrystallizeDecision({
      sessionID: input.sessionID,
      usageSessionID,
      global: input.research?.global,
      systemPrompt,
      userPrompt,
      evidence,
      inventory: skillsAllowed ? existingInventory : [],
      lessons: input.research || !accounting ? [] : reflectiveLessons(accounting.scopeKey, accounting.correlationID),
      abort: input.abort,
    })
    if (decision.action === "noop") return null
    if (decision.action === "crystallize_micro_tool" ? !toolsAllowed : !skillsAllowed)
      throw new RsiDomainError("module_scope_exceeded")
    if (decision.action === "crystallize_micro_tool") {
      const spec = GenomeMicroToolSpecSchema.parse({
        id: decision.toolId,
        description: sanitizeMemoryText(decision.description),
        readonly: true,
        timeout_ms: 15_000,
        parameters: decision.parameters ?? { type: "object", properties: {}, additionalProperties: false },
      })
      return {
        title: "Crystallize " + spec.id,
        hypothesis: decision.hypothesis,
        edits: [
          { path: "micro-tools/" + spec.id + ".json", content: JSON.stringify(spec, null, 2) + "\n" },
          {
            path: "micro-tools/" + spec.id + ".ts",
            content: sanitizeMemoryText(decision.typescriptCode).trim() + "\n",
          },
        ],
      }
    }
    const existingSkill = existingSkillByName.get(decision.skillName)
    const skillMarkdown = buildStructuredSkillMarkdown({
      skillName: decision.skillName,
      description: decision.description,
      triggerSignature: decision.triggerSignature,
      verificationCheck: decision.verificationCheck,
      requiredTools: decision.requiredTools,
      requestTextAny: decision.requestTextAny,
      markdownBody: decision.markdownBody,
      existingSkillMarkdown: decision.action === "refine" ? existingSkill?.skillMarkdown : undefined,
    })

    return {
      title: decision.action + " " + decision.skillName,
      hypothesis: decision.hypothesis,
      edits: [{ path: "skills/" + decision.skillName + "/SKILL.md", content: skillMarkdown }],
    }
  }

  async function streamCrystallizeDecision(input: {
    global?: boolean
    sessionID: string
    usageSessionID: string
    systemPrompt: string
    userPrompt: string
    evidence: readonly PublicDevelopmentEvidence[]
    inventory: { name: string; source: string; skillMarkdown: string }[]
    lessons: ReturnType<typeof reflectiveLessons>
    abort?: AbortSignal
  }): Promise<CrystallizeDecision> {
    const [
      { EffectiveConfig },
      { HelperAgentRegistry },
      { configuredDefaultModelRef },
      { sessionRuntimeFromNativeAgent },
      { Provider },
      { LLM },
      { collectLLMText },
    ] = await Promise.all([
      import("@/config/effective"),
      import("@/agent/helper-agent-registry"),
      import("@/agent/model"),
      import("@/agent/session-agent-runtime"),
      import("@/provider/provider"),
      import("@/session/llm"),
      import("@/llm/activity"),
    ])

    const config = input.global
      ? await (await import("@/config/config")).Config.getGlobal()
      : await EffectiveConfig.effective({ sessionID: input.sessionID })
    const helper = await HelperAgentRegistry.get("memory", { config })
    const modelRef = configuredDefaultModelRef(config)
    const model = input.global
      ? await Provider.getModelGlobal(modelRef.providerID, modelRef.modelID, config)
      : await Provider.getModel(modelRef.providerID, modelRef.modelID, { config })
    const external = input.abort ?? new AbortController().signal
    const { messages } = packContext({
      config,
      model,
      system: input.systemPrompt,
      required: input.userPrompt,
      groups: {
        evidence: { weight: 5, items: input.evidence },
        lessons: { weight: 1, items: input.lessons },
        skills: { weight: 3, items: input.inventory },
      },
    })

    const raw = await collectLLMText({
      context: { sessionID: input.usageSessionID, provider: model.providerID, model: model.id },
      external,
      start: (run) =>
        LLM.stream({
          rsiAccounting: RsiBudgetLedger.current(),
          activity: { id: run.id, attempt: run.attempt },
          agentID: "memory",
          agent: sessionRuntimeFromNativeAgent({ ...helper, prompt: input.systemPrompt }),
          requestID: `${input.usageSessionID}:${run.attempt}`,
          system: [input.systemPrompt],
          systemPrecomposed: true,
          globalScope: input.global,
          small: true,
          tools: {},
          model,
          abort: run.signal,
          sessionID: input.usageSessionID,
          config,
          messages,
          toolChoice: "none",
        }),
    })

    try {
      return CrystallizeDecisionSchema.parse(parseJsonBlock(raw))
    } catch (error) {
      log.warn("skill crystallizer returned invalid JSON", {
        sessionID: input.sessionID,
        error: error instanceof Error ? error.message : String(error),
      })
      throw new RsiDomainError("invalid_genome")
    }
  }

  export function listSkills(input?: { projectID?: string | null }): RsiSkillItem[] {
    const genome = EffectiveGenome.current({ projectID: input?.projectID ?? null, ignoreAmbientPin: true })
    return Database.use((db) =>
      [...genome.skills.values()].map((skill) => {
        const scope = skill.source,
          projectID = scope === "project" ? genome.identity.projectID : null
        const scopeKey = rsiScopeKey(scope, projectID)
        const m = SkillAttribution.metrics(db, scopeKey, skill)
        const commit = scope === "project" ? genome.identity.projectCommit : genome.identity.globalCommit
        const history = db.get<{ origin: string; time_created: number }>(sql`
          WITH RECURSIVE lineage(sha,depth,visited) AS (
            SELECT ${commit},0,json_array(${commit})
            UNION ALL SELECT json_extract(g.parent_commits,'$[0]'),depth+1,
              json_insert(visited,'$[#]',json_extract(g.parent_commits,'$[0]'))
            FROM lineage l JOIN rsi_genome_generation g ON g.scope_key=${scopeKey} AND g.commit_sha=l.sha
            WHERE depth < 256 AND json_array_length(g.parent_commits)>0
              AND NOT EXISTS (SELECT 1 FROM json_each(l.visited) WHERE value=json_extract(g.parent_commits,'$[0]'))
          )
          SELECT g.origin,g.time_created FROM lineage l JOIN rsi_genome_generation g
            ON g.scope_key=${scopeKey} AND g.commit_sha=l.sha JOIN json_each(g.changed_assets) a
          WHERE instr(json_extract(a.value,'$.key'),${"skills/" + skill.name + "/"})=1 ORDER BY l.depth LIMIT 1`)
        const origin = history?.origin
        const policy = genome.policy
        const last = m.lastUsedAt ?? history?.time_created
        const stale = last != null && Date.now() - last >= policy.skill_prune_unused_days * 86400000
        const minPaired = KernelLimits.regularRepeats
        const hasCausalSample = m.contribution !== null && m.pairedSamples >= minPaired
        const winRateLowerBound = SkillAttribution.wilsonLowerBound(m.helpedCount, m.associations)
        const ready =
          m.associations >= policy.skill_promotion_min_invocations &&
          m.winRate !== null &&
          m.winRate >= policy.skill_promotion_min_win_rate &&
          winRateLowerBound >= 0.5
        const lifecycle = !hasCausalSample
          ? "experimental"
          : m.contribution! < 0 || (m.contribution === 0 && stale)
            ? "prune_candidate"
            : m.contribution! > 0 && ready
              ? scope === "project"
                ? "candidate_global"
                : "active"
              : "experimental"
        const definition = ConfigMarkdown.parseText(skill.skillMarkdown, skill.name)
        return RsiSkillItemSchema.parse({
          ...m,
          scopeKey,
          scope,
          projectID,
          skillName: skill.name,
          origin: !origin
            ? "unknown"
            : origin === "fast_compile"
              ? "crystallized"
              : origin === "slow_evolve"
                ? "evolved"
                : "manual",
          lifecycle,
          description: definition.data.description,
          requiredTools: skill.requiredTools,
          timeUpdated: history?.time_created ?? null,
          contentPreview: sliceUtf16(skill.skillMarkdown, 0, 600),
        })
      }),
    )
  }
}
