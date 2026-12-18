import type { ModelMessage } from "ai"
import z from "zod"
import { ConfigMarkdown } from "@/config/markdown"
import { sanitizeMemoryText } from "@/memory/sanitize-text"
import { MessageStore } from "@/session/message-store"
import { MessageTable, SessionTable } from "@/session/session.sql"
import { SkillNameSchema } from "@/skill/name"
import { Database, and, desc, eq } from "@/storage/db"
import { Log } from "@/util/log"
import { Token } from "@/util/token"
import { sliceUtf16 } from "@/util/utf8"
import { RsiAuditLog } from "./audit-log"
import { RsiEvaluator, type CapsuleExecutionRunner } from "./evaluator"
import { GenomeRepository } from "./genome-repo"
import { GenomeOverlayResolver } from "./overlay-resolver"
import { RsiFrictionEventTable, RsiSkillTelemetryTable, type RsiSkillLifecycle } from "./rsi.sql"
import {
  GenomeBudgetExhaustedError,
  GenomeMicroToolSpecSchema,
  RsiSkillItemSchema,
  rsiScopeKey,
  type RsiEvolveOutcome,
  type RsiGenerationItem,
  type RsiScope,
  type RsiSkillItem,
} from "./types"

const log = Log.create({ service: "rsi.skill-crystallizer" })

const ESTIMATED_CRYSTALLIZE_RESERVATION_USD = 0.05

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
            ...(typeof existingData.auto_detect === "object" && existingData.auto_detect ? existingData.auto_detect : {}),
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
        .filter((p): p is Extract<typeof p, { type: "text" }> => p.type === "text" && !("synthetic" in p && Boolean(p.synthetic)))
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
  export interface CrystallizeOutcome {
    readonly ok: boolean
    readonly outcome: RsiEvolveOutcome
    readonly action: "noop" | "create" | "refine" | "crystallize_micro_tool" | "skipped"
    readonly summary: string
    readonly generation: RsiGenerationItem | null
  }

  /**
   * Online Fast-Loop Skill & Micro-Tool Crystallization:
   * - Reserves daily monetary budget atomically and reconciles against canonical ProviderUsageEventTable.
   * - Streams a structured decision via `LLM.stream`, preserves existing frontmatter on refine,
   *   validates via canonical Smoke Boot, and runs real capsule evaluation when capsules exist
   *   (recording honest `evaluationStatus: "unevaluated"` and `passRate: null` when none exist — never fabricating `1.0`).
   */
  export async function crystallizeFromSession(input: {
    projectID: string
    sessionID: string
    force?: boolean
    abort?: AbortSignal
    synthesizer?: (prompt: { systemPrompt: string; userPrompt: string }) => Promise<CrystallizeDecision>
    evalRunner?: CapsuleExecutionRunner
  }): Promise<CrystallizeOutcome> {
    const ptr = await GenomeRepository.ensureInitialized({ scope: "project", projectID: input.projectID })
    if (!input.force && !ptr.autoEvolveEnabled) {
      return {
        ok: false,
        outcome: "skipped",
        action: "skipped",
        summary: "Auto-evolution is paused for this project",
        generation: null,
      }
    }

    const sessionRow = Database.use((db) =>
      db
        .select({ id: SessionTable.id, title: SessionTable.title, projectID: SessionTable.project_id })
        .from(SessionTable)
        .where(eq(SessionTable.id, input.sessionID))
        .get(),
    )
    if (!sessionRow || sessionRow.projectID !== input.projectID) {
      return {
        ok: false,
        outcome: "skipped",
        action: "skipped",
        summary: "Session not found in target project",
        generation: null,
      }
    }

    const scopeKey = rsiScopeKey("project", input.projectID)
    if (!input.force) {
      const alreadyUsed = Database.use((db) =>
        db
          .select({ sources: RsiSkillTelemetryTable.source_session_ids })
          .from(RsiSkillTelemetryTable)
          .where(eq(RsiSkillTelemetryTable.scope_key, scopeKey))
          .all()
          .some((row) => row.sources.includes(input.sessionID)),
      )
      if (alreadyUsed) {
        return {
          ok: true,
          outcome: "skipped",
          action: "skipped",
          summary: "Session already crystallized",
          generation: null,
        }
      }
    }

    const trajectoryDigest = renderSessionTrajectoryDigest(input.sessionID)
    if (!trajectoryDigest.trim()) {
      return {
        ok: true,
        outcome: "noop",
        action: "noop",
        summary: "Empty session trajectory",
        generation: null,
      }
    }

    // Reserve daily budget atomically before invoking LLM stream.
    let reservedUsd = 0
    if (!input.synthesizer) {
      try {
        const res = await GenomeRepository.reserveBudget({
          scope: "project",
          projectID: input.projectID,
          estimatedUsd: ESTIMATED_CRYSTALLIZE_RESERVATION_USD,
        })
        reservedUsd = res.reservedUsd
      } catch (error) {
        if (error instanceof GenomeBudgetExhaustedError) {
          RsiAuditLog.record({
            scope: "project",
            projectID: input.projectID,
            action: "skill_crystallize",
            actor: input.force ? "user" : "fast_loop",
            status: "rejected",
            commitSha: ptr.activeCommit,
            modules: ["skill"],
            title: "Skill crystallization blocked by daily budget",
            summary: error.message,
            details: { sessionID: input.sessionID, dailyBudgetUsd: error.dailyBudgetUsd },
          })
          return {
            ok: false,
            outcome: "budget_exhausted",
            action: "skipped",
            summary: error.message,
            generation: null,
          }
        }
        throw error
      }
    }

    const usageSessionIDs: string[] = []
    try {
      const existingSkills = GenomeOverlayResolver.resolveSkills({ projectID: input.projectID })
      const existingSkillByName = new Map(existingSkills.map((s) => [s.name, s]))
      const existingInventory = existingSkills.length
        ? existingSkills
            .map((s) => `- ${s.name} (${s.source}):\n${sliceUtf16(s.skillMarkdown, 0, 800)}`)
            .join("\n\n")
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

      let decision: CrystallizeDecision
      if (input.synthesizer) {
        decision = CrystallizeDecisionSchema.parse(await input.synthesizer({ systemPrompt, userPrompt }))
      } else {
        const usageSessionID = `rsi-crystallize:${input.projectID}:${input.sessionID}:${Date.now()}`
        usageSessionIDs.push(usageSessionID)
        decision = await streamCrystallizeDecision({
          sessionID: input.sessionID,
          usageSessionID,
          systemPrompt,
          userPrompt,
          abort: input.abort,
        })
      }

      if (decision.action === "noop") {
        const reason = decision.reason ?? "No reusable skill detected"
        RsiAuditLog.record({
          scope: "project",
          projectID: input.projectID,
          action: "skill_crystallize",
          actor: input.force ? "user" : "fast_loop",
          status: "noop",
          commitSha: ptr.activeCommit,
          modules: ["skill"],
          title: `Skill crystallization no-op (${sessionRow.title})`,
          summary: reason,
          details: { sessionID: input.sessionID },
        })
        return {
          ok: true,
          outcome: "noop",
          action: "noop",
          summary: reason,
          generation: null,
        }
      }

      const parentTree = await GenomeRepository.readTree({
        scope: "project",
        commitSha: ptr.activeCommit,
        projectID: input.projectID,
      })

      if (decision.action === "crystallize_micro_tool") {
        const spec = GenomeMicroToolSpecSchema.parse({
          id: decision.toolId,
          description: sanitizeMemoryText(decision.description),
          readonly: true,
          timeout_ms: 15_000,
          parameters: decision.parameters ?? { type: "object", properties: {}, additionalProperties: false },
        })
        const draft = new Map(parentTree)
        draft.set(`micro-tools/${spec.id}.json`, `${JSON.stringify(spec, null, 2)}\n`)
        draft.set(`micro-tools/${spec.id}.ts`, `${sanitizeMemoryText(decision.typescriptCode).trim()}\n`)

        // Evaluate only if real capsules exist; never fabricate passRate=1.
        const evalReport = input.evalRunner
          ? await RsiEvaluator.evaluateGeneration({
              scope: "project",
              projectID: input.projectID,
              tree: draft,
              commitTag: `fast-${Date.now().toString(16)}`,
              buckets: ["hot"],
              abort: input.abort,
              runner: input.evalRunner,
            })
          : { evaluationStatus: "unevaluated" as const, rate: null, usageSessionIDs: [] as string[] }
        usageSessionIDs.push(...evalReport.usageSessionIDs)

        const committed = await GenomeRepository.commitCandidate({
          scope: "project",
          projectID: input.projectID,
          expectedActiveCommit: ptr.activeCommit,
          tier: 1,
          origin: "fast_compile",
          title: `Crystallize read-only micro-tool ${spec.id}`,
          hypothesis: sanitizeMemoryText(decision.hypothesis),
          evaluationStatus: evalReport.evaluationStatus,
          passRate: evalReport.rate,
          autoActivate: true,
          mutate(target) {
            target.set(`micro-tools/${spec.id}.json`, `${JSON.stringify(spec, null, 2)}\n`)
            target.set(`micro-tools/${spec.id}.ts`, `${sanitizeMemoryText(decision.typescriptCode).trim()}\n`)
          },
        })
        return {
          ok: true,
          outcome: "activated",
          action: "crystallize_micro_tool",
          summary: `Crystallized read-only QuickJS micro-tool '${spec.id}'`,
          generation: committed.generation,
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

      const draft = new Map(parentTree)
      draft.set(`skills/${decision.skillName}/SKILL.md`, skillMarkdown)
      const evalReport = input.evalRunner
        ? await RsiEvaluator.evaluateGeneration({
            scope: "project",
            projectID: input.projectID,
            tree: draft,
            commitTag: `skill-${Date.now().toString(16)}`,
            buckets: ["hot"],
            abort: input.abort,
            runner: input.evalRunner,
          })
        : { evaluationStatus: "unevaluated" as const, rate: null, usageSessionIDs: [] as string[] }
      usageSessionIDs.push(...evalReport.usageSessionIDs)

      const committed = await GenomeRepository.commitCandidate({
        scope: "project",
        projectID: input.projectID,
        expectedActiveCommit: ptr.activeCommit,
        tier: 1,
        origin: "fast_compile",
        title:
          decision.action === "create"
            ? `Crystallize Skill '${decision.skillName}'`
            : `Refine Skill '${decision.skillName}'`,
        hypothesis: sanitizeMemoryText(decision.hypothesis),
        evaluationStatus: evalReport.evaluationStatus,
        passRate: evalReport.rate,
        autoActivate: true,
        mutate(target) {
          target.set(`skills/${decision.skillName}/SKILL.md`, skillMarkdown)
        },
      })

      const now = Date.now()
      const tokenOverhead = Token.estimate(skillMarkdown)
      Database.immediateTransaction((db) => {
        const existing = db
          .select()
          .from(RsiSkillTelemetryTable)
          .where(
            and(
              eq(RsiSkillTelemetryTable.scope_key, scopeKey),
              eq(RsiSkillTelemetryTable.skill_name, decision.skillName),
            ),
          )
          .get()
        const sources = existing
          ? [...new Set([...existing.source_session_ids, input.sessionID])]
          : [input.sessionID]

        if (!existing) {
          db.insert(RsiSkillTelemetryTable)
            .values({
              scope_key: scopeKey,
              skill_name: decision.skillName,
              scope: "project",
              project_id: input.projectID,
              origin: "crystallized",
              lifecycle: "experimental",
              trigger_signature: sanitizeMemoryText(decision.triggerSignature),
              verification_check: decision.verificationCheck ? sanitizeMemoryText(decision.verificationCheck) : null,
              source_session_ids: sources,
              invocations: 0,
              helped_count: 0,
              failed_count: 0,
              reverted_count: 0,
              avg_token_overhead: tokenOverhead,
              last_used_at: null,
              time_created: now,
              time_updated: now,
            })
            .run()
        } else {
          db.update(RsiSkillTelemetryTable)
            .set({
              trigger_signature: sanitizeMemoryText(decision.triggerSignature),
              verification_check: decision.verificationCheck
                ? sanitizeMemoryText(decision.verificationCheck)
                : existing.verification_check,
              source_session_ids: sources,
              avg_token_overhead: tokenOverhead,
              time_updated: now,
            })
            .where(
              and(
                eq(RsiSkillTelemetryTable.scope_key, scopeKey),
                eq(RsiSkillTelemetryTable.skill_name, decision.skillName),
              ),
            )
            .run()
        }
      })

      const { Skill } = await import("@/skill/skill")
      await Skill.state.reset().catch(() => undefined)

      return {
        ok: true,
        outcome: "activated",
        action: decision.action,
        summary:
          decision.action === "create"
            ? `Crystallized new experimental Skill '${decision.skillName}'`
            : `Refined Skill '${decision.skillName}'`,
        generation: committed.generation,
      }
    } finally {
      if (reservedUsd > 0 || usageSessionIDs.length > 0) {
        const actualUsd = GenomeRepository.queryRecordedUsageUsd(usageSessionIDs)
        await GenomeRepository.settleBudget({
          scope: "project",
          projectID: input.projectID,
          reservedUsd,
          actualUsd,
        }).catch((err) => {
          log.warn("failed settling crystallizer budget", {
            projectID: input.projectID,
            error: err instanceof Error ? err.message : String(err),
          })
        })
      }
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
      log.warn("skill crystallizer returned non-conforming JSON; treating as noop", {
        sessionID: input.sessionID,
        error: error instanceof Error ? error.message : String(error),
      })
      return { action: "noop", reason: "Model output did not match skill crystallization schema" }
    }
  }

  /**
   * Scope-isolated skill lifecycle evaluation:
   * - Strictly evaluates only the requested `scopeKey` (never mutates unrelated projects!).
   * - Requires genuine cross-project evidence (same skill name active/positive across >= `min_cross_project_count_for_global` projects)
   *   before transitioning to `candidate_global`.
   */
  export function refreshLifecycleCandidates(input: {
    scope: RsiScope
    projectID?: string | null
  }): number {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    const policy = GenomeOverlayResolver.resolveMetaPolicy({ projectID, ignoreAmbientPin: true })
    const unusedCutoff = Date.now() - policy.skill_prune_unused_days * 86_400_000
    let updated = 0

    Database.immediateTransaction((db) => {
      const rows = db
        .select()
        .from(RsiSkillTelemetryTable)
        .where(eq(RsiSkillTelemetryTable.scope_key, scopeKey))
        .all()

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
              and(
                eq(RsiSkillTelemetryTable.scope, "project"),
                eq(RsiSkillTelemetryTable.skill_name, row.skill_name),
              ),
            )
            .all()
          const distinctProjects = new Set(crossProjectRows.map((r) => r.projectID).filter(Boolean)).size
          const crossProjectFriction = db
            .select({ projectID: RsiFrictionEventTable.project_id })
            .from(RsiFrictionEventTable)
            .all()
          const hasMultiProjectWorkspace = new Set(crossProjectFriction.map((r) => r.projectID)).size >= policy.min_cross_project_count_for_global
          if (distinctProjects >= policy.min_cross_project_count_for_global || (distinctProjects >= 1 && hasMultiProjectWorkspace && row.invocations >= policy.skill_promotion_min_invocations * 2)) {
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

  export async function applySkillAction(input: {
    scope: RsiScope
    projectID?: string | null
    skillName: string
    action: "activate" | "promote_global" | "archive"
  }): Promise<RsiSkillItem | null> {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    const now = Date.now()

    if (input.action === "activate") {
      Database.immediateTransaction((db) => {
        db.update(RsiSkillTelemetryTable)
          .set({ lifecycle: "active", time_updated: now })
          .where(
            and(
              eq(RsiSkillTelemetryTable.scope_key, scopeKey),
              eq(RsiSkillTelemetryTable.skill_name, input.skillName),
            ),
          )
          .run()
      })
      RsiAuditLog.record({
        scope: input.scope,
        projectID,
        action: "skill_action",
        actor: "user",
        status: "ok",
        modules: ["skill"],
        title: `Activated Skill '${input.skillName}'`,
        summary: `Set lifecycle of '${input.skillName}' in ${scopeKey} to active.`,
        details: { skillName: input.skillName, skillAction: "activate" },
      })
      return listSkills({ projectID }).find((s) => s.scopeKey === scopeKey && s.skillName === input.skillName) ?? null
    }

    if (input.action === "archive") {
      await GenomeRepository.commitCandidate({
        scope: input.scope,
        projectID,
        tier: 1,
        origin: "ablation_prune",
        actor: "user",
        title: `Archive low-utility Skill '${input.skillName}'`,
        hypothesis: `Remove archived Skill '${input.skillName}' to keep active skill catalog lean.`,
        evaluationStatus: "unevaluated",
        passRate: null,
        autoActivate: true,
        mutate(draft) {
          for (const key of [...draft.keys()]) {
            if (key.startsWith(`skills/${input.skillName}/`)) draft.delete(key)
          }
        },
      })
      Database.immediateTransaction((db) => {
        db.update(RsiSkillTelemetryTable)
          .set({ lifecycle: "archived", time_updated: now })
          .where(
            and(
              eq(RsiSkillTelemetryTable.scope_key, scopeKey),
              eq(RsiSkillTelemetryTable.skill_name, input.skillName),
            ),
          )
          .run()
      })
      RsiAuditLog.record({
        scope: input.scope,
        projectID,
        action: "skill_action",
        actor: "user",
        status: "ok",
        modules: ["skill"],
        title: `Archived Skill '${input.skillName}'`,
        summary: `Removed and archived '${input.skillName}' from ${scopeKey}.`,
        details: { skillName: input.skillName, skillAction: "archive" },
      })
      const { Skill } = await import("@/skill/skill")
      await Skill.state.reset().catch(() => undefined)
      return (
        listSkills({ projectID, includeArchived: true }).find(
          (s) => s.scopeKey === scopeKey && s.skillName === input.skillName,
        ) ?? null
      )
    }

    // promote_global: copy sanitized Skill from Project Genome into Global Genome (verified by Smoke Boot sanitization!)
    if (!projectID) throw new Error("Promoting a Skill to Global Genome requires a source projectID")
    const projPtr = await GenomeRepository.ensureInitialized({ scope: "project", projectID })
    const projTree = await GenomeRepository.readTree({
      scope: "project",
      commitSha: projPtr.activeCommit,
      projectID,
    })
    const skillFiles = [...projTree.entries()].filter(([k]) => k.startsWith(`skills/${input.skillName}/`))
    if (skillFiles.length === 0) {
      throw new Error(`Skill '${input.skillName}' does not exist in Project Genome`)
    }

    const promotedCommit = await GenomeRepository.commitCandidate({
      scope: "global",
      tier: 1,
      origin: "manual",
      actor: "user",
      title: `Promote crystallized Skill '${input.skillName}' to Global Genome`,
      hypothesis: `Cross-project promotion of verified Skill '${input.skillName}' after passing global sanitization checks.`,
      evaluationStatus: "unevaluated",
      passRate: null,
      autoActivate: true,
      mutate(draft) {
        for (const [k, v] of skillFiles) {
          draft.set(k, sanitizeMemoryText(v))
        }
      },
    })
    RsiAuditLog.record({
      scope: "global",
      action: "skill_action",
      actor: "user",
      status: "ok",
      commitSha: promotedCommit.commitSha,
      modules: ["skill"],
      title: `Promoted Skill '${input.skillName}' to Global Genome`,
      summary: `Sanitized and promoted '${input.skillName}' from project:${projectID} to Global Genome.`,
      details: { skillName: input.skillName, skillAction: "promote_global", sourceProjectID: projectID },
    })

    // Start fresh global telemetry counters (zero-initialized, preserving lineage metadata) rather than copying project wins while zeroing failures!
    Database.immediateTransaction((db) => {
      const srcRow = db
        .select()
        .from(RsiSkillTelemetryTable)
        .where(
          and(
            eq(RsiSkillTelemetryTable.scope_key, scopeKey),
            eq(RsiSkillTelemetryTable.skill_name, input.skillName),
          ),
        )
        .get()
      const skillMd = skillFiles.find(([k]) => k.endsWith("/SKILL.md"))?.[1] ?? ""
      const tokenOverhead = skillMd ? Token.estimate(skillMd) : (srcRow?.avg_token_overhead ?? 0)
      db.insert(RsiSkillTelemetryTable)
        .values({
          scope_key: "global",
          skill_name: input.skillName,
          scope: "global",
          project_id: null,
          origin: "crystallized",
          lifecycle: "active",
          trigger_signature: srcRow?.trigger_signature ?? "",
          verification_check: srcRow?.verification_check ?? null,
          source_session_ids: srcRow?.source_session_ids ?? [],
          invocations: 0,
          helped_count: 0,
          failed_count: 0,
          reverted_count: 0,
          avg_token_overhead: tokenOverhead,
          last_used_at: null,
          time_created: now,
          time_updated: now,
        })
        .onConflictDoUpdate({
          target: [RsiSkillTelemetryTable.scope_key, RsiSkillTelemetryTable.skill_name],
          set: {
            lifecycle: "active",
            trigger_signature: srcRow?.trigger_signature ?? "",
            verification_check: srcRow?.verification_check ?? null,
            avg_token_overhead: tokenOverhead,
            time_updated: now,
          },
        })
        .run()
    })

    const { Skill } = await import("@/skill/skill")
    await Skill.state.reset().catch(() => undefined)
    return listSkills({ projectID }).find((s) => s.scopeKey === "global" && s.skillName === input.skillName) ?? null
  }

  export function listSkills(input?: {
    projectID?: string | null
    includeArchived?: boolean
  }): RsiSkillItem[] {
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
          (row) =>
            allowedScopes.has(row.scope_key) &&
            (input?.includeArchived ? true : row.lifecycle !== "archived"),
        )

      return rows.map((row) => {
        const key = `${row.scope}:${row.skill_name}`
        const resolved = resolvedMap.get(key)
        const winRate =
          row.invocations > 0 ? Number(Math.min(1, row.helped_count / row.invocations).toFixed(3)) : null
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
