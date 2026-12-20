import {
  type ResolvedSuggestionScope,
  welcomePolicy,
  type CollectedWelcomeEvidence,
  type RecentSessionFact,
  latestAuthenticUserTextInSession,
  cleanSingleLine,
  stripPathsForGlobalTheme,
} from "./scope"
import { type WelcomeSuggestionLocale, PROMPT_VERSION } from "./contracts-and-starters"
import * as GlobalUserMemory from "../global-user-memory-facts"
import { sanitizeMemoryText } from "../sanitize-text"
import { ProjectMemory } from "../project-memory"
import { sliceUtf16 } from "@/util/utf8"
import * as SessionRolloutMemory from "../rollout-summary-facts"
import { Database, sql, and, eq, desc, isNull } from "@/storage/db"
import { SessionTable } from "@/session/session.sql"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { EngineTaskTable } from "@/engine/engine.sql"
import { canonicalDigestSource } from "@/util/canonical-digest"
import { MemoryRolloutSummaryTable } from "../memory.sql"
import { belongsToRegisteredProject } from "@/project/project.sql"

export function collectWelcomeEvidence(
  resolved: ResolvedSuggestionScope,
  locale: WelcomeSuggestionLocale,
  policy: Awaited<ReturnType<typeof welcomePolicy>>,
): CollectedWelcomeEvidence {
  if (!policy.enabled) {
    return { resolved, locale, hasPersonalizationSignal: false, sourceDigest: "", renderedEvidence: "" }
  }
  const globalPrefs = policy.globalEnabled ? GlobalUserMemory.readForPrompt() : { content: "", revision: null }
  const safeGlobalPrefs = sanitizeMemoryText(globalPrefs.content).trim()

  if (resolved.scope === "project" && resolved.projectID) {
    const projectID = resolved.projectID
    const projectMem = ProjectMemory.readForPrompt(projectID)
    const safeProjectMem = sliceUtf16(sanitizeMemoryText(projectMem.content).trim(), 0, 2_400)
    const rollouts = SessionRolloutMemory.list(projectID, { limit: 8 })
    const rolloutIDs = new Set(rollouts.map((r) => r.sessionID))

    const unfinishedDetails = new Map<string, string>()
    for (const item of rollouts) {
      if (item.outcome === "completed" || unfinishedDetails.size >= 3) continue
      const detail = SessionRolloutMemory.read(projectID, {
        sessionID: item.sessionID,
        limit: 900,
        recordUsage: false,
      })
      if (detail?.content) {
        unfinishedDetails.set(item.sessionID, sliceUtf16(sanitizeMemoryText(detail.content).trim(), 0, 800))
      }
    }

    const recentSessions = Database.use((db) => {
      const candidates = db.all<{ id: string; kind: string; title: string; time_updated: number }>(sql`
        SELECT s.id, s.kind, s.title, s.time_updated
        FROM ${SessionTable} s
        WHERE s.project_id = ${projectID}
          AND s.parent_id IS NULL
          AND s.kind IN ('assistant', 'root', 'mission')
          AND ${sessionNotDeletedSql(sql`s.id`)}
          AND NOT EXISTS (
            SELECT 1 FROM ${EngineTaskTable} mt
            WHERE mt.session_id = s.id
              AND mt.source = 'mission'
              AND json_extract(mt.metadata, '$.actor') = 'mission'
          )
        ORDER BY s.time_updated DESC
        LIMIT 8
      `)
      const out: RecentSessionFact[] = []
      for (const row of candidates) {
        const latestUserExcerpt = rolloutIDs.has(row.id)
          ? ""
          : latestAuthenticUserTextInSession(db, row.id, row.kind, projectID)
        if (!rolloutIDs.has(row.id) && !latestUserExcerpt && !row.title.trim()) continue
        out.push({
          id: row.id,
          kind: row.kind,
          title: cleanSingleLine(row.title, 120),
          updatedAt: row.time_updated,
          latestUserExcerpt,
        })
      }
      return out
    })

    const hasPersonalizationSignal = Boolean(
      safeGlobalPrefs ||
        safeProjectMem ||
        rollouts.length > 0 ||
        recentSessions.some((s) => Boolean(s.latestUserExcerpt)),
    )

    const sourceDigest = canonicalDigestSource("welcome-suggestions-source", {
      promptVersion: PROMPT_VERSION,
      scopeKey: resolved.scopeKey,
      locale,
      globalPrefRevision: globalPrefs.revision,
      projectMemRevision: projectMem.revision,
      rollouts: rollouts.map((r) => [r.sessionID, r.outcome, r.sourceUpdatedAt]),
      recent: recentSessions.map((s) => [s.id, s.updatedAt, s.latestUserExcerpt]),
    }).sha256

    const lines: string[] = [
      `UI_LOCALE: ${locale}`,
      `SCOPE: project`,
      `PROJECT_NAME: ${resolved.projectName ?? "workspace"}`,
      "",
      ...(policy.globalEnabled
        ? ["=== USER PERSONAL PREFERENCES ===", safeGlobalPrefs || "(none recorded yet)", ""]
        : []),
      "=== PROJECT ACTIVE MEMORY & CONTEXT ===",
      safeProjectMem || "(none recorded yet)",
      "",
      "=== RECENT PROJECT SESSION ROLLOUTS (NEWEST FIRST) ===",
    ]
    if (rollouts.length === 0) {
      lines.push("(none)")
    } else {
      for (const r of rollouts) {
        lines.push(`- [${r.outcome.toUpperCase()}] ${cleanSingleLine(r.title, 120)}`)
        lines.push(`  handoff: ${cleanSingleLine(r.handoffSummary, 320)}`)
        if (r.pointers.length > 0) {
          lines.push(
            `  pointers: ${r.pointers
              .slice(0, 5)
              .map((p) => cleanSingleLine(p, 100))
              .join(", ")}`,
          )
        }
        const detail = unfinishedDetails.get(r.sessionID)
        if (detail) {
          lines.push(`  unfinished_notes: ${detail.replace(/\s+/g, " ")}`)
        }
      }
    }
    const unextracted = recentSessions.filter((s) => !rolloutIDs.has(s.id) && s.latestUserExcerpt)
    if (unextracted.length > 0) {
      lines.push("", "=== LATEST RECENT CONVERSATIONS IN THIS PROJECT ===")
      for (const s of unextracted) {
        lines.push(`- [${s.kind}] ${s.title || "Untitled"}: ${s.latestUserExcerpt}`)
      }
    }

    return {
      resolved,
      locale,
      hasPersonalizationSignal,
      sourceDigest,
      renderedEvidence: lines.join("\n"),
      ownerSessionID: recentSessions[0]?.id ?? rollouts[0]?.sessionID,
    }
  }

  // Global Welcome Page (no project selected) — strictly abstract workflow themes + personal preferences.
  const globalHistory = Database.use((db) => {
    const rollouts = db
      .select({
        sessionID: MemoryRolloutSummaryTable.session_id,
        title: MemoryRolloutSummaryTable.title,
        outcome: MemoryRolloutSummaryTable.outcome,
        updatedAt: MemoryRolloutSummaryTable.time_updated,
      })
      .from(MemoryRolloutSummaryTable)
      .where(
        and(
          belongsToRegisteredProject(MemoryRolloutSummaryTable.project_id),
          eq(MemoryRolloutSummaryTable.extraction_status, "ready"),
          sessionNotDeletedSql(MemoryRolloutSummaryTable.session_id),
        ),
      )
      .orderBy(desc(MemoryRolloutSummaryTable.time_updated))
      .limit(8)
      .all()

    const recentRoots = db
      .select({
        id: SessionTable.id,
        kind: SessionTable.kind,
        title: SessionTable.title,
        updatedAt: SessionTable.time_updated,
      })
      .from(SessionTable)
      .where(
        and(
          isNull(SessionTable.parent_id),
          belongsToRegisteredProject(SessionTable.project_id),
          sql`${SessionTable.kind} IN ('assistant', 'root', 'mission')`,
          sessionNotDeletedSql(SessionTable.id),
        ),
      )
      .orderBy(desc(SessionTable.time_updated))
      .limit(8)
      .all()

    return { rollouts, recentRoots }
  })

  const themeLines: string[] = []
  for (const r of globalHistory.rollouts) {
    const cleaned = stripPathsForGlobalTheme(r.title)
    if (cleaned) themeLines.push(`- [${r.outcome || "recent"}] ${cleaned}`)
  }
  if (themeLines.length < 6) {
    const seen = new Set(globalHistory.rollouts.map((r) => r.sessionID))
    for (const s of globalHistory.recentRoots) {
      if (seen.has(s.id)) continue
      const cleaned = stripPathsForGlobalTheme(s.title)
      if (cleaned && !/^new\s/i.test(cleaned)) themeLines.push(`- [${s.kind}] ${cleaned}`)
      if (themeLines.length >= 8) break
    }
  }

  const hasPersonalizationSignal = Boolean(safeGlobalPrefs || themeLines.length > 0)
  const sourceDigest = canonicalDigestSource("welcome-suggestions-source", {
    promptVersion: PROMPT_VERSION,
    scopeKey: "global",
    locale,
    globalPrefRevision: globalPrefs.revision,
    themes: themeLines,
  }).sha256

  const lines = [
    `UI_LOCALE: ${locale}`,
    `SCOPE: global`,
    "",
    ...(policy.globalEnabled
      ? ["=== USER PERSONAL PREFERENCES ===", safeGlobalPrefs || "(none recorded yet)", ""]
      : []),
    "=== RECENT WORKFLOW THEMES ACROSS SESSIONS (REPOSITORY-AGNOSTIC) ===",
    themeLines.length > 0 ? themeLines.join("\n") : "(none)",
  ]

  return {
    resolved,
    locale,
    hasPersonalizationSignal,
    sourceDigest,
    renderedEvidence: lines.join("\n"),
    ownerSessionID: globalHistory.recentRoots[0]?.id,
  }
}
