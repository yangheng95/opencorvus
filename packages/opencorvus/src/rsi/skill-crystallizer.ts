import { RsiConversation } from "./conversation"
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

// One distinction for the curator, direct crystallization and broader proposals.
export const skillDecisionGuidance = `Distinguish facts from methods before proposing a skill.
Use the current request for one-off details. Stable preferences, project vocabulary, assignments, conventions, exceptions and corrected facts belong in existing memory. Repetition does not turn them into a procedure.
Ask what would still fail if the same assistant had the current facts and conventions in memory. If the answer is "nothing", or the evidence does not establish a shared procedural gap, choose noop for that change. Do not turn a lookup into a checklist or copy values from past deliveries into a skill.
A useful skill supplies a repeatable decision procedure, recovery or independent verification that works with different inputs. State the missing operation, evidence for it, and how it should improve successful deliveries or reduce work compared with the same memory alone. Respect current overrides. State the scope in terms of the requested operation, and use existing context for facts that are already available.
Qualification runs compare the same version. A later user update can supply new facts. Success with authorized memory and no skill load is evidence against a missing method. Missing memory, partial records and tool exit counts alone cannot establish a benefit.
loadedSkillTrials summarizes earlier pairs for this development revision with an actual candidate load. Calls count settled requests on the completed attempts. Treat repeated measurements as one source. If comparable work already passed directly and loading a skill added work, choose noop for that issue unless new evidence identifies a distinct unmet need. A rejected or unused procedure needs new evidence before another attempt.`

const NoopDecision = z.strictObject({
  action: z.literal("noop"),
  reason: z.string().optional(),
})
const SkillDecision = z.strictObject({
  action: z.enum(["create", "refine"]),
  skillName: SkillNameSchema,
  description: z.string().trim().min(8).max(400),
  triggerSignature: z.string().trim().min(5).max(500),
  verificationCheck: z.string().trim().min(3).max(500).optional(),
  requiredTools: z
    .array(z.string().trim().min(1))
    .max(8)
    .optional()
    .describe(
      "Exact tool IDs indispensable on every use. Each requires a successful call after selection. Omit for procedural guidance when equivalent methods work. On refinement, omission retains existing dependencies.",
    ),
  requestTextAny: z.array(z.string().min(2)).max(6).optional(),
  markdownBody: z.string().trim().min(40).max(8000),
  hypothesis: z.string().trim().min(10).max(1000),
})
const MicroToolDecision = z.strictObject({
  action: z.literal("crystallize_micro_tool"),
  toolId: z.string().regex(/^[a-z][a-z0-9_]{2,63}$/),
  description: z.string().trim().min(8).max(600),
  parameters: z.record(z.string(), z.unknown()).optional(),
  typescriptCode: z.string().trim().min(10).max(6000),
  hypothesis: z.string().trim().min(10).max(1000),
})

const CrystallizeDecisionSchema = z.discriminatedUnion("action", [NoopDecision, SkillDecision, MicroToolDecision])

type CrystallizeDecision = z.infer<typeof CrystallizeDecisionSchema>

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

export function buildStructuredSkillMarkdown(input: {
  skillName: string
  description: string
  triggerSignature: string
  verificationCheck?: string
  requiredTools?: string[]
  requestTextAny?: string[]
  markdownBody: string
  existingSkillMarkdown?: string
}): string {
  const existingData = input.existingSkillMarkdown
    ? ConfigMarkdown.parseText(input.existingSkillMarkdown, "existing:" + input.skillName).data
    : {}
  const detect = existingData.auto_detect
  const frontmatter: Record<string, unknown> = {
    ...existingData,
    name: input.skillName,
    description: sanitizeMemoryText(input.description).trim(),
    ...(input.requiredTools?.length ? { required_tools: input.requiredTools } : {}),
    ...(input.requestTextAny?.length
      ? {
          auto_detect: {
            ...detect,
            task_signals: {
              ...detect?.task_signals,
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
  export function decisionContract(allowed: readonly RsiAssetKind[]) {
    const options = [
      NoopDecision,
      ...(allowed.includes("skill") ? [SkillDecision] : []),
      ...(allowed.includes("micro_tool") ? [MicroToolDecision] : []),
    ] as const
    return z.toJSONSchema(z.discriminatedUnion("action", options), { io: "input" })
  }

  export async function propose(input: {
    conversation: RsiConversation.Context
    note?: string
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
      "Return a single JSON object matching this schema.",
      JSON.stringify(decisionContract(input.allowedModules)),
      "",
      "Use the authorized development evidence and existing skill inventory below.",
      ...(skillsAllowed ? [skillDecisionGuidance] : []),
      ...(input.curation ? ["", "## Gateway Long-Term Window Curation Brief", JSON.stringify(input.curation)] : []),
    ].join("\n")

    const requestID = `rsi-crystallize:${input.projectID}:${input.sessionID}:${crypto.randomUUID()}`
    const decision = await streamCrystallizeDecision({
      conversation: input.conversation,
      note: input.note,
      sessionID: input.sessionID,
      requestID,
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
    conversation: RsiConversation.Context
    note?: string
    global?: boolean
    sessionID: string
    requestID: string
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
      { collectLLMText, NonReplayableLLMActivityPolicy },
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
      required: input.note ? `${input.userPrompt}\n\n## Operator Guidance\n${input.note}` : input.userPrompt,
      groups: {
        evidence: { weight: 5, items: input.evidence },
        lessons: { weight: 1, items: input.lessons },
        skills: { weight: 3, items: input.inventory },
      },
    })

    return RsiConversation.observeDecision(input.conversation, "crystallizer", model, async (observer) => {
      const raw = await collectLLMText({
        ...observer,
        policy: NonReplayableLLMActivityPolicy,
        context: { sessionID: input.requestID, provider: model.providerID, model: model.id },
        external,
        start: (run) =>
          LLM.stream({
            rsiAccounting: RsiBudgetLedger.current(),
            activity: { id: run.id, attempt: run.attempt },
            agentID: "memory",
            agent: sessionRuntimeFromNativeAgent({ ...helper, prompt: input.systemPrompt }),
            requestID: `${input.requestID}:${run.attempt}`,
            system: [input.systemPrompt],
            systemPrecomposed: true,
            globalScope: input.global,
            small: true,
            tools: {},
            model,
            abort: run.signal,
            usagePurpose: "rsi",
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
    })
  }

  export function listSkills(input?: { projectID?: string | null }): RsiSkillItem[] {
    const genome = EffectiveGenome.current({ projectID: input?.projectID ?? null, ignoreAmbientPin: true })
    const allSkills = [...genome.skills.values()]
    if (!allSkills.length) return []
    return Database.use((db) => {
      const byScope = new Map<string, typeof allSkills>()
      for (const skill of allSkills) {
        const projectID = skill.source === "project" ? genome.identity.projectID : null
        const scopeKey = rsiScopeKey(skill.source, projectID)
        const list = byScope.get(scopeKey)
        if (list) list.push(skill)
        else byScope.set(scopeKey, [skill])
      }
      const metricsByScope = new Map<string, ReturnType<typeof SkillAttribution.metricsBatch>>()
      const historyByScope = new Map<string, Map<string, { origin: string; time_created: number }>>()
      for (const [scopeKey, scopedSkills] of byScope.entries()) {
        metricsByScope.set(scopeKey, SkillAttribution.metricsBatch(db, scopeKey, scopedSkills))
        const scope = scopedSkills[0]!.source
        const commit = scope === "project" ? genome.identity.projectCommit : genome.identity.globalCommit
        const wanted = new Set(scopedSkills.map((s) => s.name))
        const found = new Map<string, { origin: string; time_created: number }>()
        const visited = new Set<string>()
        let cursor: string | undefined = commit
        for (let depth = 0; cursor && depth < 4096 && found.size < wanted.size; depth++) {
          if (visited.has(cursor)) break
          visited.add(cursor)
          const gen: { origin: string; time_created: number; parent_commits: string; changed_assets: string } | undefined =
            db.get(
              sql`SELECT origin,time_created,parent_commits,changed_assets FROM rsi_genome_generation WHERE scope_key=${scopeKey} AND commit_sha=${cursor}`,
            )
          if (!gen) break
          const changed = (
            typeof gen.changed_assets === "string" ? JSON.parse(gen.changed_assets) : gen.changed_assets
          ) as Array<{ key?: string }>
          for (const item of changed) {
            const key = item.key
            if (!key || !key.startsWith("skills/")) continue
            const name = key.slice("skills/".length).split("/")[0]
            if (name && wanted.has(name) && !found.has(name)) {
              found.set(name, { origin: gen.origin, time_created: gen.time_created })
            }
          }
          const parents = (
            typeof gen.parent_commits === "string" ? JSON.parse(gen.parent_commits) : gen.parent_commits
          ) as string[]
          cursor = parents[0]
        }
        historyByScope.set(scopeKey, found)
      }

      const policy = genome.policy
      const now = Date.now()
      const minPaired = KernelLimits.regularRepeats
      return allSkills.map((skill) => {
        const scope = skill.source,
          projectID = scope === "project" ? genome.identity.projectID : null
        const scopeKey = rsiScopeKey(scope, projectID)
        const m = metricsByScope.get(scopeKey)!.get(skill.bundleKey)!
        const history = historyByScope.get(scopeKey)?.get(skill.name)
        const origin = history?.origin
        const last = m.lastUsedAt ?? history?.time_created
        const stale = last != null && now - last >= policy.skill_prune_unused_days * 86400000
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
      })
    })
  }
}
