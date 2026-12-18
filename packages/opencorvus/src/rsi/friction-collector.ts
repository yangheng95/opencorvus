import { createHash } from "node:crypto"
import { Identifier } from "@/id/id"
import { sanitizeMemoryText } from "@/memory/sanitize-text"
import { SessionEventLog } from "@/session/event-log"
import { MessageStore } from "@/session/message-store"
import { MessageTable, SessionEventTable, SessionTable } from "@/session/session.sql"
import { Database, and, desc, eq, sql } from "@/storage/db"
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

const RSI_OBSERVATION_CURSOR_KIND = "rsi_observation_cursor" as const

const CORRECTION_CUES = [
  "不对",
  "错了",
  "不要这样",
  "别用",
  "别再",
  "以后",
  "记住",
  "重新按",
  "actually no",
  "instead of",
  "please make sure",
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

/**
 * Reads the MOST RECENT 120 chronological messages of a session inside a read snapshot transaction,
 * optionally filtering parts/messages created after `afterTimeMs` so session continuations observe
 * only newly appended turns and never lose the final repair/correction on long sessions.
 */
function extractRecentSessionFacts(
  sessionID: string,
  afterTimeMs: number,
): { firstPrompt: string; corrections: string[]; completedLoadedSkills: string[]; latestMessageTimeMs: number } {
  const messages = Database.transaction((db) =>
    db
      .select()
      .from(MessageTable)
      .where(eq(MessageTable.session_id, sessionID))
      .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
      .limit(120)
      .all()
      .reverse()
      .map((row) => MessageStore.fromRowInTransaction(db, row)),
  )

  let firstPrompt = ""
  let latestMessageTimeMs = 0
  const corrections: string[] = []
  const completedLoadedSkills = new Set<string>()
  let userIndex = 0

  for (const msg of messages) {
    const msgCreated = msg.info.time.created
    const msgCompleted =
      "completed" in msg.info.time && typeof msg.info.time.completed === "number" ? msg.info.time.completed : 0
    latestMessageTimeMs = Math.max(latestMessageTimeMs, msgCreated, msgCompleted)
    if (msg.info.role === "user") {
      const textParts = msg.parts
        .filter((p): p is Extract<typeof p, { type: "text" }> => p.type === "text" && !("synthetic" in p && Boolean(p.synthetic)))
        .map((p) => p.text.trim())
        .filter(Boolean)
      const joined = sanitizeMemoryText(textParts.join("\n")).trim()
      if (!joined) continue
      if (userIndex === 0) {
        firstPrompt = sliceUtf16(joined, 0, 2000)
      } else if (msgCreated > afterTimeMs) {
        const lower = joined.toLowerCase()
        if (CORRECTION_CUES.some((cue) => lower.includes(cue))) {
          corrections.push(sliceUtf16(joined, 0, 1000))
        }
      }
      userIndex++
    } else if (msg.info.role === "assistant" && msgCreated > afterTimeMs) {
      for (const part of msg.parts) {
        if (
          part.type === "tool" &&
          (part.tool === "skill" || part.tool === "mission_skill") &&
          part.state.status === "completed"
        ) {
          const input = part.state.input as { name?: unknown; file?: unknown } | undefined
          // Match SkillTool's invocation population: count primary completed skill loads only, excluding supporting-file reads.
          if (typeof input?.name === "string" && input.name.trim() && !input.file) {
            completedLoadedSkills.add(input.name.trim())
          }
        }
      }
    }
  }

  return { firstPrompt, corrections, completedLoadedSkills: [...completedLoadedSkills], latestMessageTimeMs }
}

function readLastObservedCursorInTx(db: Database.TxOrDb, sessionID: string): { seq: number; timeMs: number } {
  const row = db
    .select({ payload: SessionEventTable.payload })
    .from(SessionEventTable)
    .where(
      and(
        eq(SessionEventTable.session_id, sessionID),
        eq(SessionEventTable.kind, "session_control"),
        sql`json_extract(${SessionEventTable.payload}, '$.control_kind') = ${RSI_OBSERVATION_CURSOR_KIND}`,
      ),
    )
    .orderBy(desc(SessionEventTable.seq))
    .limit(1)
    .get()
  const payload = row?.payload as { through_seq?: unknown; through_time_ms?: unknown } | undefined
  const seq = typeof payload?.through_seq === "number" && Number.isFinite(payload.through_seq) ? payload.through_seq : 0
  const timeMs =
    typeof payload?.through_time_ms === "number" && Number.isFinite(payload.through_time_ms)
      ? payload.through_time_ms
      : 0
  return { seq, timeMs }
}

export namespace FrictionCollector {
  export interface SessionObservationResult {
    readonly sessionID: string
    readonly projectID: string
    readonly alreadyObserved: boolean
    readonly observedThroughSeq: number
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
   * Occurrence-exact, transactionally idempotent zero-LLM observation of a settled session:
   * - Tracks the exact observed event watermark (`rsi_observation_cursor`) inside the same transaction
   *   so unchanged sessions are never double-counted while continued sessions observe new turns cleanly.
   * - Distills recurring friction into real runnable/rubric `rsi_eval_capsule` entries and promotes
   *   cross-project capsules into `ood_holdout`.
   * - Attributes settled turn outcomes strictly to completed primary skill loads with bounded win rates.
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
        alreadyObserved: false,
        observedThroughSeq: 0,
        frictionEventsRecorded: 0,
        capsulesCreatedOrUpdated: 0,
        loadedSkillsSettled: 0,
        overcameFriction: false,
        hasExplicitCorrection: false,
      }
    }

    const priorCursor = Database.use((db) => readLastObservedCursorInTx(db, input.sessionID))
    const allNewEvents = SessionEventLog.list(input.sessionID, { afterSeq: priorCursor.seq }).filter(
      (evt) => !(evt.kind === "session_control" && evt.payload.control_kind === RSI_OBSERVATION_CURSOR_KIND),
    )
    const { firstPrompt, corrections, completedLoadedSkills, latestMessageTimeMs } = extractRecentSessionFacts(
      input.sessionID,
      priorCursor.timeMs,
    )

    if (allNewEvents.length === 0 && latestMessageTimeMs <= priorCursor.timeMs) {
      return {
        sessionID: input.sessionID,
        projectID: input.projectID,
        alreadyObserved: true,
        observedThroughSeq: priorCursor.seq,
        frictionEventsRecorded: 0,
        capsulesCreatedOrUpdated: 0,
        loadedSkillsSettled: 0,
        overcameFriction: false,
        hasExplicitCorrection: false,
      }
    }

    const latestSeq = allNewEvents.length > 0 ? allNewEvents[allNewEvents.length - 1]!.seq : priorCursor.seq
    const latestEventTimeMs = Math.max(
      priorCursor.timeMs,
      allNewEvents.length > 0 ? allNewEvents[allNewEvents.length - 1]!.time_created : 0,
      latestMessageTimeMs,
    )
    const scorecard = SessionEventLog.evaluateHarnessScorecard(input.sessionID, allNewEvents)
    const timeline = SessionEventLog.projectTimeline(allNewEvents)

    const failedTools = timeline.entries
      .filter((entry) => entry.kind === "tool_result" && Boolean(entry.error))
      .map((entry) => `${entry.tool ?? "unknown"}:${sliceUtf16(sanitizeMemoryText(entry.error ?? ""), 0, 140)}`)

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
          from_seq: priorCursor.seq + 1,
          through_seq: latestSeq,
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
          from_seq: priorCursor.seq + 1,
          through_seq: latestSeq,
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
          from_seq: priorCursor.seq + 1,
          through_seq: latestSeq,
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
          from_seq: priorCursor.seq + 1,
          through_seq: latestSeq,
          correction,
          firstPrompt: sliceUtf16(firstPrompt, 0, 400),
        },
      })
    }

    const succeeded =
      input.sessionSucceeded ??
      (scorecard.assistantTurns > 0 && scorecard.assistantErrorCount === 0 && scorecard.repeatCallHardBreaks === 0)

    const now = Date.now()
    const policy = GenomeOverlayResolver.resolveMetaPolicy({ projectID: input.projectID, ignoreAmbientPin: true })
    const projectScopeKey = rsiScopeKey("project", input.projectID)
    let eventsAdded = 0
    let capsulesUpdated = 0
    let skillsSettled = 0
    let racedAlreadyObserved = false

    Database.immediateTransaction((db) => {
      // Atomic idempotency check inside the write transaction so concurrent observers never double-count.
      const latestCursorInTx = readLastObservedCursorInTx(db, input.sessionID)
      if (latestCursorInTx.seq >= latestSeq && latestCursorInTx.timeMs >= latestEventTimeMs) {
        racedAlreadyObserved = true
        return
      }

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

        if (distinctProjects >= policy.min_cross_project_count_for_global) {
          const bucket: RsiEvalBucket =
            distinctProjects >= policy.min_cross_project_count_for_global + 1 ? "ood_holdout" : "hot"
          capsulesUpdated += upsertEvalCapsuleInTx(db, {
            scope: "global",
            scopeKey: "global",
            projectID: null,
            bucket,
            fingerprint: item.fingerprint,
            title: sliceUtf16(sanitizeMemoryText(item.summary), 0, 180),
            taskPrompt: sliceUtf16(sanitizeMemoryText(firstPrompt || item.summary), 0, 800),
            kind: item.kind,
            evidence: { ...item.evidence, distinctProjects },
            sourceSessionID: null,
            now,
          })
        }
      }

      // Attribute turn outcome once per observed occurrence strictly to completed primary skill loads.
      for (const skillName of completedLoadedSkills) {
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
          const helpedDelta = succeeded && detected.length === 0 ? 1 : 0
          const failedDelta = !succeeded || detected.some((d) => d.severity === "high") ? 1 : 0
          const nextHelped = row.helped_count + helpedDelta
          const nextFailed = row.failed_count + failedDelta
          // Keep invocations >= settled outcomes so winRate = helped / invocations is always in [0, 1].
          const nextInvocations = Math.max(row.invocations, nextHelped + nextFailed)
          const winRate = nextInvocations > 0 ? nextHelped / nextInvocations : 0

          let nextLifecycle = row.lifecycle
          if (
            row.lifecycle === "experimental" &&
            nextInvocations >= policy.skill_promotion_min_invocations &&
            winRate >= policy.skill_promotion_min_win_rate
          ) {
            nextLifecycle = "active"
          } else if (nextInvocations >= 3 && nextFailed + row.reverted_count > nextHelped && row.lifecycle !== "archived") {
            nextLifecycle = "prune_candidate"
          }

          db.update(RsiSkillTelemetryTable)
            .set({
              invocations: nextInvocations,
              helped_count: nextHelped,
              failed_count: nextFailed,
              lifecycle: nextLifecycle,
              last_used_at: row.last_used_at ?? now,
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

      // Commit the durable observation cursor atomically with all friction and telemetry updates.
      SessionEventLog.appendInTransaction(db, {
        sessionID: input.sessionID,
        kind: "session_control",
        refID: `rsi-obs:${latestSeq}`,
        payload: {
          control_kind: RSI_OBSERVATION_CURSOR_KIND,
          from_seq: priorCursor.seq + 1,
          through_seq: latestSeq,
          through_time_ms: latestEventTimeMs,
          events_recorded: eventsAdded,
          skills_settled: skillsSettled,
        },
      })
    })

    if (racedAlreadyObserved) {
      return {
        sessionID: input.sessionID,
        projectID: input.projectID,
        alreadyObserved: true,
        observedThroughSeq: latestSeq,
        frictionEventsRecorded: 0,
        capsulesCreatedOrUpdated: 0,
        loadedSkillsSettled: 0,
        overcameFriction: false,
        hasExplicitCorrection: false,
      }
    }

    return {
      sessionID: input.sessionID,
      projectID: input.projectID,
      alreadyObserved: false,
      observedThroughSeq: latestSeq,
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
            rubric: `Must satisfy operator rule without regression: ${sliceUtf16(sanitizeMemoryText(input.evidence.correction), 0, 500)}`,
          }
        : {
            kind: "rubric",
            rubric: `Resolve the recurring ${input.kind} pattern cleanly without repeating failed tool errors (${sliceUtf16(sanitizeMemoryText(input.title), 0, 260)}).`,
          }

    if (existing) {
      // Allow forward bucket promotion (hot -> ood_holdout) when cross-project evidence increases.
      const nextBucket: RsiEvalBucket =
        existing.bucket === "hot" && input.bucket === "ood_holdout" ? "ood_holdout" : existing.bucket
      db.update(RsiEvalCapsuleTable)
        .set({
          title: input.title,
          bucket: nextBucket,
          time_updated: input.now,
        })
        .where(eq(RsiEvalCapsuleTable.id, existing.id))
        .run()
      return nextBucket !== existing.bucket ? 1 : 0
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

  /**
   * Scope-consistent eval bank summary:
   * - `scope: "project"` reports `project:<projectID>` capsules
   * - `scope: "global"` reports `global` capsules (matching `RsiEvaluator` / `RsiEvolutionEngine` scope semantics!)
   */
  export function evalBankSummary(input?: {
    scope?: "global" | "project"
    projectID?: string | null
  }): RsiEvalBankSummary {
    const scopeKey =
      input?.scope === "project" && input.projectID ? rsiScopeKey("project", input.projectID) : "global"
    return Database.use((db) => {
      const rows = db
        .select({
          bucket: RsiEvalCapsuleTable.bucket,
          count: sql<number>`count(*)`,
        })
        .from(RsiEvalCapsuleTable)
        .where(eq(RsiEvalCapsuleTable.scope_key, scopeKey))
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
