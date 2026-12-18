import { createHash } from "node:crypto"
import { Identifier } from "@/id/id"
import { sanitizeMemoryText } from "@/memory/sanitize-text"
import { MessageStore } from "@/session/message-store"
import { SessionEventLog } from "@/session/event-log"
import { MessageTable, SessionTable } from "@/session/session.sql"
import { Database, and, asc, desc, eq, sql } from "@/storage/db"
import { sliceUtf16 } from "@/util/utf8"
import { GenomeOverlayResolver } from "./overlay-resolver"
import {
  RsiEvalCapsuleTable,
  RsiFrictionEventTable,
  RsiSkillTelemetryTable,
  type RsiEvalBucket,
  type RsiEvalOracleRecord,
  type RsiFrictionKind,
  type RsiFrictionSeverity,
} from "./rsi.sql"
import {
  RsiEvalBankSummarySchema,
  RsiFrictionClusterSchema,
  rsiScopeKey,
  type RsiEvalBankSummary,
  type RsiFrictionCluster,
} from "./types"

const CORRECTION_CUES = [
  "不对",
  "错了",
  "不要这样",
  "别用",
  "以后都",
  "记住",
  "重新按",
  "not what i asked",
  "that is wrong",
  "don't do that",
  "stop doing",
  "from now on",
  "always use",
  "never use",
] as const

function frictionFingerprint(kind: RsiFrictionKind, signature: string): string {
  return `${kind}:${createHash("sha256").update(signature, "utf8").digest("hex").slice(0, 16)}`
}

function extractUserTexts(sessionID: string): { firstPrompt: string; corrections: string[]; loadedSkills: string[] } {
  const messages = Database.transaction((db) =>
    db
      .select()
      .from(MessageTable)
      .where(eq(MessageTable.session_id, sessionID))
      .orderBy(asc(MessageTable.time_created), asc(MessageTable.id))
      .limit(120)
      .all()
      .map((row) => MessageStore.fromRowInTransaction(db, row)),
  )
  let firstPrompt = ""
  const corrections: string[] = []
  const loadedSkills = new Set<string>()
  let userIndex = 0

  for (const msg of messages) {
    if (msg.info.role === "user") {
      const textParts = msg.parts
        .filter((p): p is Extract<typeof p, { type: "text" }> => p.type === "text" && !("synthetic" in p && Boolean(p.synthetic)))
        .map((p) => p.text.trim())
        .filter(Boolean)
      const joined = sanitizeMemoryText(textParts.join("\n")).trim()
      if (!joined) continue
      if (userIndex === 0) {
        firstPrompt = sliceUtf16(joined, 0, 2000)
      } else {
        const lower = joined.toLowerCase()
        if (CORRECTION_CUES.some((cue) => lower.includes(cue))) {
          corrections.push(sliceUtf16(joined, 0, 1000))
        }
      }
      userIndex++
    } else if (msg.info.role === "assistant") {
      for (const part of msg.parts) {
        if (part.type === "tool" && (part.tool === "skill" || part.tool === "mission_skill")) {
          const input = part.state.input as { name?: unknown } | undefined
          if (typeof input?.name === "string" && input.name.trim()) {
            loadedSkills.add(input.name.trim())
          }
        }
      }
    }
  }

  return { firstPrompt, corrections, loadedSkills: [...loadedSkills] }
}

export namespace FrictionCollector {
  export interface SessionObservationResult {
    readonly sessionID: string
    readonly projectID: string
    readonly frictionEventsRecorded: number
    readonly capsulesCreatedOrUpdated: number
    readonly loadedSkillsSettled: number
    readonly overcameFriction: boolean
    readonly hasExplicitCorrection: boolean
  }

  export function recordSkillInvocation(input: {
    skillName: string
    projectID?: string | null
    tokenOverhead?: number
  }): void {
    const now = Date.now()
    const tokenEstimate = Math.max(0, Math.round(input.tokenOverhead ?? 0))

    Database.immediateTransaction((db) => {
      const scopes: Array<{ scope: "project" | "global"; scopeKey: string; projectID: string | null }> = []
      if (input.projectID) {
        scopes.push({
          scope: "project",
          scopeKey: rsiScopeKey("project", input.projectID),
          projectID: input.projectID,
        })
      }
      scopes.push({ scope: "global", scopeKey: "global", projectID: null })

      for (const target of scopes) {
        const row = db
          .select()
          .from(RsiSkillTelemetryTable)
          .where(
            and(
              eq(RsiSkillTelemetryTable.scope_key, target.scopeKey),
              eq(RsiSkillTelemetryTable.skill_name, input.skillName),
            ),
          )
          .get()
        if (!row) continue
        const nextInvocations = row.invocations + 1
        const nextAvgTokens =
          tokenEstimate > 0
            ? Math.round((row.avg_token_overhead * row.invocations + tokenEstimate) / nextInvocations)
            : row.avg_token_overhead
        db.update(RsiSkillTelemetryTable)
          .set({
            invocations: nextInvocations,
            avg_token_overhead: nextAvgTokens,
            last_used_at: now,
            time_updated: now,
          })
          .where(
            and(
              eq(RsiSkillTelemetryTable.scope_key, target.scopeKey),
              eq(RsiSkillTelemetryTable.skill_name, input.skillName),
            ),
          )
          .run()
        return
      }
    })
  }

  /**
   * Deterministic zero-LLM observation of a settled root session:
   * 1. Extracts friction events from `SessionEventLog.evaluateHarnessScorecard` and user corrections;
   * 2. Distills recurring friction into `rsi_eval_capsule` (`hot` -> `anchor_holdout` / `ood_holdout`);
   * 3. Attributes session success/failure back to invoked Genome Skills (`rsi_skill_telemetry`).
   */
  export function observeSettledSession(input: {
    projectID: string
    sessionID: string
    sessionSucceeded?: boolean
  }): SessionObservationResult {
    const sessionRow = Database.use((db) =>
      db
        .select({ id: SessionTable.id, projectID: SessionTable.project_id, title: SessionTable.title })
        .from(SessionTable)
        .where(eq(SessionTable.id, input.sessionID))
        .get(),
    )
    if (!sessionRow || sessionRow.projectID !== input.projectID) {
      return {
        sessionID: input.sessionID,
        projectID: input.projectID,
        frictionEventsRecorded: 0,
        capsulesCreatedOrUpdated: 0,
        loadedSkillsSettled: 0,
        overcameFriction: false,
        hasExplicitCorrection: false,
      }
    }

    // Idempotency: avoid duplicating friction events for an unchanged session state
    const existingForSession = Database.use((db) =>
      db
        .select({ id: RsiFrictionEventTable.id })
        .from(RsiFrictionEventTable)
        .where(eq(RsiFrictionEventTable.session_id, input.sessionID))
        .limit(1)
        .get(),
    )

    const events = SessionEventLog.list(input.sessionID)
    const scorecard = SessionEventLog.evaluateHarnessScorecard(input.sessionID, events)
    const timeline = SessionEventLog.projectTimeline(events)
    const { firstPrompt, corrections, loadedSkills } = extractUserTexts(input.sessionID)

    const failedTools = timeline.entries
      .filter((entry) => entry.kind === "tool_result" && Boolean(entry.error))
      .map((entry) => `${entry.tool ?? "unknown"}:${sliceUtf16(sanitizeMemoryText(entry.error ?? ""), 0, 120)}`)

    const detected: Array<{
      kind: RsiFrictionKind
      severity: RsiFrictionSeverity
      fingerprint: string
      summary: string
      evidence: Record<string, unknown>
    }> = []

    if (scorecard.toolErrorCount >= 3 || (scorecard.toolCalls >= 4 && scorecard.toolErrorRatePct >= 25)) {
      const topTools = [...new Set(failedTools.map((item) => item.split(":")[0]!))].sort().join(",") || "tools"
      detected.push({
        kind: "tool_error_storm",
        severity: scorecard.toolErrorCount >= 5 ? "high" : "medium",
        fingerprint: frictionFingerprint("tool_error_storm", topTools),
        summary: `High tool error rate (${scorecard.toolErrorCount}/${scorecard.toolCalls} calls failed across ${topTools})`,
        evidence: {
          toolCalls: scorecard.toolCalls,
          toolErrorCount: scorecard.toolErrorCount,
          toolErrorRatePct: scorecard.toolErrorRatePct,
          sampleErrors: failedTools.slice(0, 5),
        },
      })
    }

    if (scorecard.repeatCallHardBreaks > 0 || scorecard.repeatCallSoftWarnings > 0) {
      detected.push({
        kind: "repeat_call_loop",
        severity: scorecard.repeatCallHardBreaks > 0 ? "high" : "medium",
        fingerprint: frictionFingerprint("repeat_call_loop", failedTools[0]?.split(":")[0] ?? "loop"),
        summary: `Repeated identical tool call loop (${scorecard.repeatCallSoftWarnings} warnings, ${scorecard.repeatCallHardBreaks} hard breaks)`,
        evidence: {
          advisories: scorecard.repeatCallAdvisories,
          softWarnings: scorecard.repeatCallSoftWarnings,
          hardBreaks: scorecard.repeatCallHardBreaks,
        },
      })
    }

    if (
      scorecard.steadyFollowUpTurns >= 4 &&
      scorecard.steadyFollowUpCacheHitRatePct !== null &&
      scorecard.steadyFollowUpCacheHitRatePct < 60
    ) {
      detected.push({
        kind: "cache_hit_drop",
        severity: "medium",
        fingerprint: frictionFingerprint("cache_hit_drop", "steady_followup_below_60"),
        summary: `Steady follow-up KV-cache hit rate dropped to ${scorecard.steadyFollowUpCacheHitRatePct.toFixed(1)}%`,
        evidence: {
          steadyFollowUpTurns: scorecard.steadyFollowUpTurns,
          steadyFollowUpCacheHitRatePct: scorecard.steadyFollowUpCacheHitRatePct,
        },
      })
    }

    for (const correction of corrections.slice(0, 3)) {
      const normalized = correction.toLowerCase().replace(/\s+/g, " ").slice(0, 80)
      detected.push({
        kind: "human_correction",
        severity: "high",
        fingerprint: frictionFingerprint("human_correction", normalized),
        summary: `Operator procedural correction: ${sliceUtf16(correction, 0, 140)}`,
        evidence: {
          correction,
          firstPrompt: sliceUtf16(firstPrompt, 0, 400),
        },
      })
    }

    const succeeded =
      input.sessionSucceeded ??
      (scorecard.assistantTurns > 0 && scorecard.assistantErrorCount === 0 && scorecard.repeatCallHardBreaks === 0)

    const now = Date.now()
    const policy = GenomeOverlayResolver.resolveMetaPolicy({ projectID: input.projectID })
    const projectScopeKey = rsiScopeKey("project", input.projectID)
    let eventsAdded = 0
    let capsulesUpdated = 0
    let skillsSettled = 0

    Database.immediateTransaction((db) => {
      if (!existingForSession) {
        for (const item of detected) {
          const eventID = Identifier.ascending("part")
          db.insert(RsiFrictionEventTable)
            .values({
              id: `frc_${eventID}`,
              project_id: input.projectID,
              session_id: input.sessionID,
              fingerprint: item.fingerprint,
              kind: item.kind,
              severity: item.severity,
              summary: item.summary,
              evidence: item.evidence,
              consumed_by_capsule_id: null,
              time_created: now,
              time_updated: now,
            })
            .run()
          eventsAdded++

          // Auto-distill into Living Eval Bank when explicit human correction or >= 2 occurrences
          const countRow = db
            .select({
              total: sql<number>`count(*)`,
              projects: sql<number>`count(distinct ${RsiFrictionEventTable.project_id})`,
            })
            .from(RsiFrictionEventTable)
            .where(eq(RsiFrictionEventTable.fingerprint, item.fingerprint))
            .get()

          const totalOccurrences = Number(countRow?.total ?? 1)
          const distinctProjects = Number(countRow?.projects ?? 1)

          if (item.kind === "human_correction" || totalOccurrences >= 2) {
            capsulesUpdated += upsertEvalCapsuleInTx(db, {
              scope: "project",
              scopeKey: projectScopeKey,
              projectID: input.projectID,
              bucket: "hot",
              fingerprint: item.fingerprint,
              title: sliceUtf16(item.summary, 0, 180),
              taskPrompt: firstPrompt || item.summary,
              kind: item.kind,
              evidence: item.evidence,
              sourceSessionID: input.sessionID,
              now,
            })
          }

          // Cross-project friction promotes a sanitized OOD / Global Hot capsule
          if (distinctProjects >= policy.min_cross_project_count_for_global) {
            const bucket: RsiEvalBucket = distinctProjects >= policy.min_cross_project_count_for_global + 1 ? "ood_holdout" : "hot"
            capsulesUpdated += upsertEvalCapsuleInTx(db, {
              scope: "global",
              scopeKey: "global",
              projectID: null,
              bucket,
              fingerprint: item.fingerprint,
              title: sliceUtf16(sanitizeMemoryText(item.summary), 0, 180),
              taskPrompt: sliceUtf16(sanitizeMemoryText(item.summary), 0, 800),
              kind: item.kind,
              evidence: { kind: item.kind, distinctProjects },
              sourceSessionID: null,
              now,
            })
          }
        }
      }

      // Attribute session outcome to loaded Genome skills
      for (const skillName of loadedSkills) {
        for (const scopeKey of [projectScopeKey, "global"]) {
          const row = db
            .select()
            .from(RsiSkillTelemetryTable)
            .where(
              and(
                eq(RsiSkillTelemetryTable.scope_key, scopeKey),
                eq(RsiSkillTelemetryTable.skill_name, skillName),
              ),
            )
            .get()
          if (!row) continue
          const helped = succeeded && detected.length === 0 ? row.helped_count + 1 : row.helped_count
          const failed = !succeeded || detected.some((d) => d.severity === "high") ? row.failed_count + 1 : row.failed_count
          const total = Math.max(1, row.invocations)
          const winRate = helped / total

          let nextLifecycle = row.lifecycle
          if (
            row.lifecycle === "experimental" &&
            total >= policy.skill_promotion_min_invocations &&
            winRate >= policy.skill_promotion_min_win_rate
          ) {
            nextLifecycle = "active"
          } else if (total >= 3 && failed + row.reverted_count > helped && row.lifecycle !== "archived") {
            nextLifecycle = "prune_candidate"
          }

          db.update(RsiSkillTelemetryTable)
            .set({
              helped_count: helped,
              failed_count: failed,
              lifecycle: nextLifecycle,
              time_updated: now,
            })
            .where(
              and(
                eq(RsiSkillTelemetryTable.scope_key, scopeKey),
                eq(RsiSkillTelemetryTable.skill_name, skillName),
              ),
            )
            .run()
          skillsSettled++
          break
        }
      }
    })

    return {
      sessionID: input.sessionID,
      projectID: input.projectID,
      frictionEventsRecorded: eventsAdded,
      capsulesCreatedOrUpdated: capsulesUpdated,
      loadedSkillsSettled: skillsSettled,
      overcameFriction: succeeded && (scorecard.toolErrorCount >= 1 || scorecard.toolCalls >= 4),
      hasExplicitCorrection: corrections.length > 0,
    }
  }

  function upsertEvalCapsuleInTx(
    db: Database.TxOrDb,
    input: {
      scope: "global" | "project"
      scopeKey: string
      projectID: string | null
      bucket: RsiEvalBucket
      fingerprint: string
      title: string
      taskPrompt: string
      kind: RsiFrictionKind
      evidence: Record<string, unknown>
      sourceSessionID: string | null
      now: number
    },
  ): number {
    const existing = db
      .select()
      .from(RsiEvalCapsuleTable)
      .where(
        and(
          eq(RsiEvalCapsuleTable.scope_key, input.scopeKey),
          eq(RsiEvalCapsuleTable.fingerprint, input.fingerprint),
        ),
      )
      .get()

    const oracle: RsiEvalOracleRecord =
      input.kind === "human_correction" && typeof input.evidence.correction === "string"
        ? {
            kind: "rubric",
            rubric: `Must satisfy operator rule without regression: ${sliceUtf16(input.evidence.correction, 0, 500)}`,
          }
        : {
            kind: "assertion",
            expected_substrings: [input.kind],
            forbidden_substrings: ["SyntaxError", "unredacted"],
          }

    if (existing) {
      db.update(RsiEvalCapsuleTable)
        .set({
          title: input.title,
          time_updated: input.now,
        })
        .where(eq(RsiEvalCapsuleTable.id, existing.id))
        .run()
      return 0
    }

    const capsuleID = `cap_${Identifier.ascending("part")}`
    db.insert(RsiEvalCapsuleTable)
      .values({
        id: capsuleID,
        scope_key: input.scopeKey,
        scope: input.scope,
        project_id: input.projectID,
        bucket: input.bucket,
        fingerprint: input.fingerprint,
        title: input.title,
        task_prompt: sanitizeMemoryText(input.taskPrompt),
        base_git_commit: null,
        oracle,
        source_session_id: input.sourceSessionID,
        pass_streak: 0,
        last_run_passed: null,
        time_created: input.now,
        time_updated: input.now,
      })
      .run()
    return 1
  }

  export function listFrictionClusters(input?: {
    projectID?: string | null
    limit?: number
  }): RsiFrictionCluster[] {
    const limit = Math.min(Math.max(input?.limit ?? 15, 1), 50)
    return Database.use((db) => {
      const rows = input?.projectID
        ? db
            .select({
              fingerprint: RsiFrictionEventTable.fingerprint,
              kind: RsiFrictionEventTable.kind,
              severity: RsiFrictionEventTable.severity,
              summary: RsiFrictionEventTable.summary,
              occurrences: sql<number>`count(*)`,
              projectCount: sql<number>`count(distinct ${RsiFrictionEventTable.project_id})`,
              latestAt: sql<number>`max(${RsiFrictionEventTable.time_created})`,
            })
            .from(RsiFrictionEventTable)
            .where(eq(RsiFrictionEventTable.project_id, input.projectID))
            .groupBy(RsiFrictionEventTable.fingerprint)
            .orderBy(desc(sql`count(*)`), desc(sql`max(${RsiFrictionEventTable.time_created})`))
            .limit(limit)
            .all()
        : db
            .select({
              fingerprint: RsiFrictionEventTable.fingerprint,
              kind: RsiFrictionEventTable.kind,
              severity: RsiFrictionEventTable.severity,
              summary: RsiFrictionEventTable.summary,
              occurrences: sql<number>`count(*)`,
              projectCount: sql<number>`count(distinct ${RsiFrictionEventTable.project_id})`,
              latestAt: sql<number>`max(${RsiFrictionEventTable.time_created})`,
            })
            .from(RsiFrictionEventTable)
            .groupBy(RsiFrictionEventTable.fingerprint)
            .orderBy(desc(sql`count(distinct ${RsiFrictionEventTable.project_id})`), desc(sql`count(*)`))
            .limit(limit)
            .all()

      return rows.map((row) =>
        RsiFrictionClusterSchema.parse({
          fingerprint: row.fingerprint,
          kind: row.kind,
          severity: row.severity,
          summary: row.summary,
          occurrences: Number(row.occurrences),
          projectCount: Number(row.projectCount),
          latestAt: Number(row.latestAt),
        }),
      )
    })
  }

  export function evalBankSummary(input?: {
    scope?: "global" | "project"
    projectID?: string | null
  }): RsiEvalBankSummary {
    const scopeKey =
      input?.scope === "project" && input.projectID ? rsiScopeKey("project", input.projectID) : undefined
    return Database.use((db) => {
      const rows = scopeKey
        ? db
            .select({
              bucket: RsiEvalCapsuleTable.bucket,
              count: sql<number>`count(*)`,
            })
            .from(RsiEvalCapsuleTable)
            .where(eq(RsiEvalCapsuleTable.scope_key, scopeKey))
            .groupBy(RsiEvalCapsuleTable.bucket)
            .all()
        : db
            .select({
              bucket: RsiEvalCapsuleTable.bucket,
              count: sql<number>`count(*)`,
            })
            .from(RsiEvalCapsuleTable)
            .groupBy(RsiEvalCapsuleTable.bucket)
            .all()

      let hot = 0
      let anchorHoldout = 0
      let oodHoldout = 0
      for (const row of rows) {
        if (row.bucket === "hot") hot += Number(row.count)
        else if (row.bucket === "anchor_holdout") anchorHoldout += Number(row.count)
        else if (row.bucket === "ood_holdout") oodHoldout += Number(row.count)
      }
      return RsiEvalBankSummarySchema.parse({
        hot,
        anchorHoldout,
        oodHoldout,
        total: hot + anchorHoldout + oodHoldout,
      })
    })
  }
}
