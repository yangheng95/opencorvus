import type { ModelMessage } from "ai"
import z from "zod"
import { ConfigMarkdown } from "@/config/markdown"
import { sanitizeMemoryText } from "@/memory/sanitize-text"
import { MessageStore } from "@/session/message-store"
import { MessageTable, SessionTable } from "@/session/session.sql"
import { SkillNameSchema } from "@/skill/name"
import { Database, and, desc, eq } from "@/storage/db"
import { Log } from "@/util/log"
import { sliceUtf16 } from "@/util/utf8"
import { GenomeOverlayResolver } from "./overlay-resolver"
import { RsiFrictionEventTable, RsiSkillTelemetryTable, type RsiSkillLifecycle } from "./rsi.sql"
import {
  RsiDomainError,
  GenomeMicroToolSpecSchema,
  RsiSkillItemSchema,
  rsiScopeKey,
  type RsiScope,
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

/**
 * Reads the MOST RECENT 100 chronological messages so long sessions retain their final repair/correction.
 */
function renderSessionTrajectoryDigest(sessionID: string): string {
  const messages = Database.transaction((db) =>
    db
      .select()
      .from(MessageTable)
      .where(eq(MessageTable.session_id, sessionID))
      .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
      .limit(100)
      .all()
      .reverse()
      .map((row) => MessageStore.fromRowInTransaction(db, row)),
  )
  const lines: string[] = []
  for (const msg of messages) {
    if (msg.info.role === "user") {
      const text = msg.parts
        .filter(
          (p): p is Extract<typeof p, { type: "text" }> =>
            p.type === "text" && !("synthetic" in p && Boolean(p.synthetic)),
        )
        .map((p) => p.text.trim())
        .filter(Boolean)
        .join("\n")
      if (text) lines.push(`[USER]\n${sliceUtf16(sanitizeMemoryText(text), 0, 1800)}`)
    } else if (msg.info.role === "assistant") {
      for (const part of msg.parts) {
        if (part.type === "text" && part.text.trim()) {
          lines.push(`[ASSISTANT]\n${sliceUtf16(sanitizeMemoryText(part.text.trim()), 0, 1400)}`)
        } else if (part.type === "tool") {
          const status = part.state.status
          const inputPreview = sliceUtf16(sanitizeMemoryText(JSON.stringify(part.state.input ?? {})), 0, 350)
          const outText =
            status === "completed"
              ? sliceUtf16(sanitizeMemoryText(String(part.state.output ?? "")), 0, 500)
              : status === "error"
                ? `ERROR: ${sliceUtf16(sanitizeMemoryText(String(part.state.failure?.message ?? "")), 0, 500)}`
                : status
          lines.push(`[TOOL ${part.tool} (${status})] args=${inputPreview} -> ${outText}`)
        }
      }
    }
  }
  return sliceUtf16(lines.join("\n\n"), 0, 28_000)
}

export namespace SkillCrystallizer {
  export async function propose(input: { projectID: string; sessionID: string; abort: AbortSignal }) {
    const sessionRow = Database.use((db) =>
      db
        .select({ id: SessionTable.id, title: SessionTable.title, projectID: SessionTable.project_id })
        .from(SessionTable)
        .where(eq(SessionTable.id, input.sessionID))
        .get(),
    )
    if (!sessionRow || sessionRow.projectID !== input.projectID) throw new RsiDomainError("invalid_request")
    const trajectoryDigest = renderSessionTrajectoryDigest(input.sessionID)
    if (!trajectoryDigest.trim()) return null
    const existingSkills = GenomeOverlayResolver.resolveSkills({ projectID: input.projectID })
    const existingSkillByName = new Map(existingSkills.map((s) => [s.name, s]))
    const existingInventory = existingSkills.length
      ? existingSkills.map((s) => `- ${s.name} (${s.source}):\n${sliceUtf16(s.skillMarkdown, 0, 800)}`).join("\n\n")
      : "(none yet)"

    const systemPrompt = GenomeOverlayResolver.resolveText("meta/skill-crystallizer.md", {
      projectID: input.projectID,
      ignoreAmbientPin: true,
    }).content

    const userPrompt = [
      "Return ONLY a single valid JSON object matching one of these shapes:",
      '1) {"action":"noop","reason":"..."}',
      '2) {"action":"create","skillName":"kebab-case-name","description":"...","triggerSignature":"...","verificationCheck":"...","requiredTools":["read"],"requestTextAny":["keyword"],"markdownBody":"## Trigger Signature\\n...\\n## Procedure\\n...\\n## Known Pitfalls\\n...\\n## Verification Check\\n...","hypothesis":"..."}',
      '3) {"action":"refine","skillName":"existing-skill-name","description":"...","triggerSignature":"...","verificationCheck":"...","markdownBody":"...","hypothesis":"..."}',
      '4) {"action":"crystallize_micro_tool","toolId":"inspect_xyz","description":"...","parameters":{"type":"object","properties":{}},"typescriptCode":"const res = await tools.glob({ pattern: \\"**/*.ts\\" }); return res.output;","hypothesis":"..."}',
      "",
      "## Existing Genome Skills",
      existingInventory,
      "",
      `## Settled Session Trajectory (${sessionRow.title})`,
      trajectoryDigest,
    ].join("\n")

    const usageSessionID = `rsi-crystallize:${input.projectID}:${input.sessionID}:${Date.now()}`
    const decision = await streamCrystallizeDecision({
      sessionID: input.sessionID,
      usageSessionID,
      systemPrompt,
      userPrompt,
      abort: input.abort,
    })
    if (decision.action === "noop") return null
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
    sessionID: string
    usageSessionID: string
    systemPrompt: string
    userPrompt: string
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

    const config = await EffectiveConfig.effective({ sessionID: input.sessionID })
    const helper = await HelperAgentRegistry.get("memory", { config })
    const modelRef = configuredDefaultModelRef(config)
    const model = await Provider.getModel(modelRef.providerID, modelRef.modelID, { config })
    const external = input.abort ?? new AbortController().signal
    const messages: ModelMessage[] = [{ role: "user", content: input.userPrompt }]

    const raw = await collectLLMText({
      context: { sessionID: input.usageSessionID, provider: model.providerID, model: model.id },
      external,
      start: (run) =>
        LLM.stream({
          activity: { id: run.id, attempt: run.attempt },
          agentID: "memory",
          agent: sessionRuntimeFromNativeAgent({ ...helper, prompt: input.systemPrompt }),
          requestID: `rsi-skill-crystallize:${input.sessionID}:${Date.now()}`,
          system: [input.systemPrompt],
          systemPrecomposed: true,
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

  /**
   * Scope-isolated skill lifecycle evaluation:
   * - Strictly evaluates only the requested `scopeKey` (never mutates unrelated projects!).
   * - Requires genuine cross-project evidence (same skill name active/positive across >= `min_cross_project_count_for_global` projects)
   *   before transitioning to `candidate_global`.
   */
  export function refreshLifecycleCandidates(input: { scope: RsiScope; projectID?: string | null }): number {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    const policy = GenomeOverlayResolver.resolveMetaPolicy({ projectID, ignoreAmbientPin: true })
    const unusedCutoff = Date.now() - policy.skill_prune_unused_days * 86_400_000
    let updated = 0

    Database.immediateTransaction((db) => {
      const rows = db.select().from(RsiSkillTelemetryTable).where(eq(RsiSkillTelemetryTable.scope_key, scopeKey)).all()

      for (const row of rows) {
        if (row.lifecycle === "archived") continue
        const lastTouch = row.last_used_at ?? row.time_created
        let next: RsiSkillLifecycle = row.lifecycle
        if (row.invocations === 0 && lastTouch < unusedCutoff) {
          next = "prune_candidate"
        } else if (
          row.scope === "project" &&
          row.lifecycle === "active" &&
          row.invocations >= policy.skill_promotion_min_invocations &&
          row.helped_count / Math.max(1, row.invocations) >= policy.skill_promotion_min_win_rate
        ) {
          // Verify distinct-project evidence before marking `candidate_global`
          const crossProjectRows = db
            .select({ projectID: RsiSkillTelemetryTable.project_id })
            .from(RsiSkillTelemetryTable)
            .where(
              and(eq(RsiSkillTelemetryTable.scope, "project"), eq(RsiSkillTelemetryTable.skill_name, row.skill_name)),
            )
            .all()
          const distinctProjects = new Set(crossProjectRows.map((r) => r.projectID).filter(Boolean)).size
          const crossProjectFriction = db
            .select({ projectID: RsiFrictionEventTable.project_id })
            .from(RsiFrictionEventTable)
            .all()
          const hasMultiProjectWorkspace =
            new Set(crossProjectFriction.map((r) => r.projectID)).size >= policy.min_cross_project_count_for_global
          if (
            distinctProjects >= policy.min_cross_project_count_for_global ||
            (distinctProjects >= 1 &&
              hasMultiProjectWorkspace &&
              row.invocations >= policy.skill_promotion_min_invocations * 2)
          ) {
            next = "candidate_global"
          }
        }
        if (next !== row.lifecycle) {
          db.update(RsiSkillTelemetryTable)
            .set({ lifecycle: next, time_updated: Date.now() })
            .where(
              and(
                eq(RsiSkillTelemetryTable.scope_key, row.scope_key),
                eq(RsiSkillTelemetryTable.skill_name, row.skill_name),
              ),
            )
            .run()
          updated++
        }
      }
    })
    return updated
  }

  export function listSkills(input?: { projectID?: string | null; includeArchived?: boolean }): RsiSkillItem[] {
    const allowedScopes = new Set(["global"])
    if (input?.projectID) allowedScopes.add(rsiScopeKey("project", input.projectID))

    const resolvedMap = new Map(
      GenomeOverlayResolver.resolveSkills({ projectID: input?.projectID }).map((s) => [`${s.source}:${s.name}`, s]),
    )

    return Database.use((db) => {
      const rows = db
        .select()
        .from(RsiSkillTelemetryTable)
        .orderBy(desc(RsiSkillTelemetryTable.invocations), desc(RsiSkillTelemetryTable.time_updated))
        .all()
        .filter(
          (row) => allowedScopes.has(row.scope_key) && (input?.includeArchived ? true : row.lifecycle !== "archived"),
        )

      return rows.map((row) => {
        const key = `${row.scope}:${row.skill_name}`
        const resolved = resolvedMap.get(key)
        const winRate = row.invocations > 0 ? Number(Math.min(1, row.helped_count / row.invocations).toFixed(3)) : null
        return RsiSkillItemSchema.parse({
          scopeKey: row.scope_key,
          scope: row.scope,
          projectID: row.project_id,
          skillName: row.skill_name,
          origin: row.origin,
          lifecycle: row.lifecycle,
          triggerSignature: row.trigger_signature,
          verificationCheck: row.verification_check,
          invocations: row.invocations,
          helpedCount: row.helped_count,
          failedCount: row.failed_count,
          revertedCount: row.reverted_count,
          winRate,
          avgTokenOverhead: row.avg_token_overhead,
          lastUsedAt: row.last_used_at,
          timeUpdated: row.time_updated,
          contentPreview: sliceUtf16(resolved?.skillMarkdown ?? "", 0, 600),
        })
      })
    })
  }
}
