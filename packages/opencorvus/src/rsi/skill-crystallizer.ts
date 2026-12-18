import type { ModelMessage } from "ai"
import z from "zod"
import { ConfigMarkdown } from "@/config/markdown"
import { sanitizeMemoryText } from "@/memory/sanitize-text"
import { MessageStore } from "@/session/message-store"
import { MessageTable, SessionTable } from "@/session/session.sql"
import { SkillNameSchema } from "@/skill/name"
import { Database, and, asc, desc, eq } from "@/storage/db"
import { Log } from "@/util/log"
import { sliceUtf16 } from "@/util/utf8"
import { GenomeRepository } from "./genome-repo"
import { GenomeOverlayResolver } from "./overlay-resolver"
import { RsiSkillTelemetryTable, type RsiSkillLifecycle } from "./rsi.sql"
import {
  GenomeMicroToolSpecSchema,
  RsiSkillItemSchema,
  rsiScopeKey,
  type RsiGenerationItem,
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
    description: z.string().trim().min(10).max(360),
    triggerSignature: z.string().trim().min(5).max(400),
    verificationCheck: z.string().trim().min(3).max(400).optional(),
    requiredTools: z.array(z.string().trim().min(1)).max(12).optional(),
    requestTextAny: z.array(z.string().trim().min(2)).max(6).optional(),
    markdownBody: z.string().trim().min(40).max(16_000),
    hypothesis: z.string().trim().min(10).max(1000),
  }),
  z.strictObject({
    action: z.literal("refine"),
    skillName: SkillNameSchema,
    description: z.string().trim().min(10).max(360),
    triggerSignature: z.string().trim().min(5).max(400),
    verificationCheck: z.string().trim().min(3).max(400).optional(),
    markdownBody: z.string().trim().min(40).max(16_000),
    hypothesis: z.string().trim().min(10).max(1000),
  }),
  z.strictObject({
    action: z.literal("crystallize_micro_tool"),
    toolId: z.string().regex(/^[a-z][a-z0-9_]{2,63}$/),
    description: z.string().trim().min(10).max(500),
    parameters: z.record(z.string(), z.unknown()).optional(),
    typescriptCode: z.string().trim().min(15).max(12_000),
    hypothesis: z.string().trim().min(10).max(1000),
  }),
])

type CrystallizeDecision = z.infer<typeof CrystallizeDecisionSchema>

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim()
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  const candidate = fenced ? fenced[1]!.trim() : trimmed
  const firstBrace = candidate.indexOf("{")
  const lastBrace = candidate.lastIndexOf("}")
  if (firstBrace < 0 || lastBrace <= firstBrace) {
    throw new Error("Model response did not contain a JSON object")
  }
  return JSON.parse(candidate.slice(firstBrace, lastBrace + 1))
}

function buildStructuredSkillMarkdown(input: {
  skillName: string
  description: string
  triggerSignature: string
  verificationCheck?: string
  requiredTools?: string[]
  requestTextAny?: string[]
  markdownBody: string
}): string {
  const frontmatter: Record<string, unknown> = {
    name: input.skillName,
    description: sanitizeMemoryText(input.description).replace(/\s+/g, " ").trim(),
    ...(input.requiredTools?.length ? { required_tools: input.requiredTools } : {}),
    ...(input.requestTextAny?.length
      ? {
          auto_detect: {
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

function renderSessionTrajectoryDigest(sessionID: string): string {
  const messages = Database.transaction((db) =>
    db
      .select()
      .from(MessageTable)
      .where(eq(MessageTable.session_id, sessionID))
      .orderBy(asc(MessageTable.time_created), asc(MessageTable.id))
      .limit(100)
      .all()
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
    readonly action: "noop" | "create" | "refine" | "crystallize_micro_tool" | "skipped"
    readonly summary: string
    readonly generation: RsiGenerationItem | null
  }

  /**
   * Online Fast-Loop Skill & Micro-Tool Crystallization:
   * Streams a structured decision from a settled trajectory (or custom synthesis handler in deterministic tests),
   * validates via `verifyGenomeSmokeBoot`, commits a Tier 1 Project Genome revision, and tracks telemetry.
   */
  export async function crystallizeFromSession(input: {
    projectID: string
    sessionID: string
    force?: boolean
    abort?: AbortSignal
    synthesizer?: (prompt: { systemPrompt: string; userPrompt: string }) => Promise<CrystallizeDecision>
  }): Promise<CrystallizeOutcome> {
    const ptr = await GenomeRepository.ensureInitialized({ scope: "project", projectID: input.projectID })
    if (!input.force && (!ptr.autoEvolveEnabled || ptr.spentTodayUsd >= ptr.dailyBudgetUsd)) {
      return { action: "skipped", summary: "Auto-evolution disabled or daily RSI budget reached", generation: null }
    }

    const sessionRow = Database.use((db) =>
      db
        .select({ id: SessionTable.id, title: SessionTable.title, projectID: SessionTable.project_id })
        .from(SessionTable)
        .where(eq(SessionTable.id, input.sessionID))
        .get(),
    )
    if (!sessionRow || sessionRow.projectID !== input.projectID) {
      return { action: "skipped", summary: "Session not found in target project", generation: null }
    }

    // Avoid re-crystallizing the exact same session unless forced
    const scopeKey = rsiScopeKey("project", input.projectID)
    if (!input.force) {
      const alreadyUsed = Database.use((db) =>
        db
          .select({ name: RsiSkillTelemetryTable.skill_name, sources: RsiSkillTelemetryTable.source_session_ids })
          .from(RsiSkillTelemetryTable)
          .where(eq(RsiSkillTelemetryTable.scope_key, scopeKey))
          .all()
          .some((row) => row.sources.includes(input.sessionID)),
      )
      if (alreadyUsed) {
        return { action: "skipped", summary: "Session already crystallized", generation: null }
      }
    }

    const trajectoryDigest = renderSessionTrajectoryDigest(input.sessionID)
    if (!trajectoryDigest.trim()) {
      return { action: "noop", summary: "Empty session trajectory", generation: null }
    }

    const existingSkills = GenomeOverlayResolver.resolveSkills({ projectID: input.projectID })
    const existingInventory = existingSkills.length
      ? existingSkills
          .map((s) => `- ${s.name} (${s.source}):\n${sliceUtf16(s.skillMarkdown, 0, 800)}`)
          .join("\n\n")
      : "(none yet)"

    const systemPrompt = GenomeOverlayResolver.resolveText("meta/skill-crystallizer.md", {
      projectID: input.projectID,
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
      decision = await streamCrystallizeDecision({
        sessionID: input.sessionID,
        systemPrompt,
        userPrompt,
        abort: input.abort,
      })
    }

    if (decision.action === "noop") {
      return { action: "noop", summary: decision.reason ?? "No reusable skill detected", generation: null }
    }

    if (decision.action === "crystallize_micro_tool") {
      const spec = GenomeMicroToolSpecSchema.parse({
        id: decision.toolId,
        description: sanitizeMemoryText(decision.description),
        readonly: true,
        timeout_ms: 15_000,
        parameters: decision.parameters ?? { type: "object", properties: {}, additionalProperties: false },
      })
      const committed = await GenomeRepository.commitCandidate({
        scope: "project",
        projectID: input.projectID,
        tier: 1,
        origin: "fast_compile",
        title: `Crystallize read-only micro-tool ${spec.id}`,
        hypothesis: sanitizeMemoryText(decision.hypothesis),
        autoActivate: true,
        passRate: 1,
        mutate(draft) {
          draft.set(`micro-tools/${spec.id}.json`, `${JSON.stringify(spec, null, 2)}\n`)
          draft.set(`micro-tools/${spec.id}.ts`, `${sanitizeMemoryText(decision.typescriptCode).trim()}\n`)
        },
      })
      return {
        action: "crystallize_micro_tool",
        summary: `Crystallized read-only QuickJS micro-tool '${spec.id}'`,
        generation: committed.generation,
      }
    }

    const skillMarkdown = buildStructuredSkillMarkdown({
      skillName: decision.skillName,
      description: decision.description,
      triggerSignature: decision.triggerSignature,
      verificationCheck: decision.verificationCheck,
      requiredTools: decision.action === "create" ? decision.requiredTools : undefined,
      requestTextAny: decision.action === "create" ? decision.requestTextAny : undefined,
      markdownBody: decision.markdownBody,
    })

    const committed = await GenomeRepository.commitCandidate({
      scope: "project",
      projectID: input.projectID,
      tier: 1,
      origin: "fast_compile",
      title:
        decision.action === "create"
          ? `Crystallize Skill '${decision.skillName}'`
          : `Refine Skill '${decision.skillName}'`,
      hypothesis: sanitizeMemoryText(decision.hypothesis),
      autoActivate: true,
      passRate: 1,
      mutate(draft) {
        draft.set(`skills/${decision.skillName}/SKILL.md`, skillMarkdown)
      },
    })

    const now = Date.now()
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
            avg_token_overhead: Math.ceil(Buffer.byteLength(skillMarkdown, "utf8") / 4),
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
            avg_token_overhead: Math.ceil(Buffer.byteLength(skillMarkdown, "utf8") / 4),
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

    // Notify Skill catalog to refresh on next lookup
    const { Skill } = await import("@/skill/skill")
    await Skill.state.reset().catch(() => undefined)

    return {
      action: decision.action,
      summary:
        decision.action === "create"
          ? `Crystallized new experimental Skill '${decision.skillName}'`
          : `Refined Skill '${decision.skillName}'`,
      generation: committed.generation,
    }
  }

  async function streamCrystallizeDecision(input: {
    sessionID: string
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
      context: { sessionID: input.sessionID, provider: model.providerID, model: model.id },
      external,
      start: (run) =>
        LLM.stream({
          activity: { id: run.id, attempt: run.attempt },
          agentID: "memory",
          agent: sessionRuntimeFromNativeAgent({ ...helper, prompt: input.systemPrompt }),
          requestID: `rsi-skill-crystallize:${input.sessionID}:${Date.now()}`,
          system: [],
          small: true,
          tools: {},
          model,
          abort: run.signal,
          sessionID: input.sessionID,
          config,
          messages,
          toolChoice: "none",
        }),
    })

    try {
      return CrystallizeDecisionSchema.parse(extractJsonObject(raw))
    } catch (error) {
      log.warn("skill crystallizer returned non-conforming JSON; treating as noop", {
        sessionID: input.sessionID,
        error: error instanceof Error ? error.message : String(error),
      })
      return { action: "noop", reason: "Model output did not match skill crystallization schema" }
    }
  }

  export function refreshLifecycleCandidates(input?: { projectID?: string | null }): number {
    const policy = GenomeOverlayResolver.resolveMetaPolicy({ projectID: input?.projectID })
    const unusedCutoff = Date.now() - policy.skill_prune_unused_days * 86_400_000
    let updated = 0

    Database.immediateTransaction((db) => {
      const rows = db.select().from(RsiSkillTelemetryTable).all()
      for (const row of rows) {
        if (row.lifecycle === "archived") continue
        const lastTouch = row.last_used_at ?? row.time_created
        let next: RsiSkillLifecycle = row.lifecycle
        if (row.invocations === 0 && lastTouch < unusedCutoff) {
          next = "prune_candidate"
        } else if (
          row.scope === "project" &&
          row.lifecycle === "active" &&
          row.invocations >= policy.skill_promotion_min_invocations + 1 &&
          row.helped_count / Math.max(1, row.invocations) >= policy.skill_promotion_min_win_rate
        ) {
          next = "candidate_global"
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
      return listSkills({ projectID }).find((s) => s.scopeKey === scopeKey && s.skillName === input.skillName) ?? null
    }

    if (input.action === "archive") {
      await GenomeRepository.commitCandidate({
        scope: input.scope,
        projectID,
        tier: 1,
        origin: "ablation_prune",
        title: `Archive low-utility Skill '${input.skillName}'`,
        hypothesis: `Remove archived Skill '${input.skillName}' to keep active skill catalog lean.`,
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
      const { Skill } = await import("@/skill/skill")
      await Skill.state.reset().catch(() => undefined)
      return listSkills({ projectID, includeArchived: true }).find((s) => s.scopeKey === scopeKey && s.skillName === input.skillName) ?? null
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

    await GenomeRepository.commitCandidate({
      scope: "global",
      tier: 1,
      origin: "manual",
      title: `Promote crystallized Skill '${input.skillName}' to Global Genome`,
      hypothesis: `Cross-project promotion of verified Skill '${input.skillName}' after passing global sanitization checks.`,
      autoActivate: true,
      mutate(draft) {
        for (const [k, v] of skillFiles) {
          draft.set(k, sanitizeMemoryText(v))
        }
      },
    })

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
          invocations: srcRow?.invocations ?? 0,
          helped_count: srcRow?.helped_count ?? 0,
          failed_count: 0,
          reverted_count: 0,
          avg_token_overhead: srcRow?.avg_token_overhead ?? 0,
          last_used_at: srcRow?.last_used_at ?? null,
          time_created: now,
          time_updated: now,
        })
        .onConflictDoUpdate({
          target: [RsiSkillTelemetryTable.scope_key, RsiSkillTelemetryTable.skill_name],
          set: { lifecycle: "active", time_updated: now },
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
          row.invocations > 0 ? Number((row.helped_count / row.invocations).toFixed(3)) : null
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
