import path from "node:path"
import { Filesystem } from "@/util/filesystem"
import { ImplicitProject } from "@/project/implicit-project"
import { Database, and, eq, desc, sql } from "@/storage/db"
import { ProjectTable, registeredProject } from "@/project/project.sql"
import type { WelcomeSuggestionLocale } from "./contracts-and-starters"
import { sanitizeMemoryText } from "../sanitize-text"
import { sliceUtf16 } from "@/util/utf8"
import { SessionTable, MessageTable } from "@/session/session.sql"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { Instance } from "@/project/instance"
import { Config } from "@/config/config"

export interface ResolvedSuggestionScope {
  scope: "project" | "global"
  scopeKey: string
  projectID: string | null
  projectName: string | null
  directory: string | null
}

export function resolveSuggestionScope(directory?: string | null): ResolvedSuggestionScope {
  const raw = directory?.trim()
  if (!raw) {
    return { scope: "global", scopeKey: "global", projectID: null, projectName: null, directory: null }
  }
  const normalized = path.resolve(Filesystem.normalizePath(raw))
  if (ImplicitProject.isAnonymousDirectory(normalized)) {
    return { scope: "global", scopeKey: "global", projectID: null, projectName: null, directory: null }
  }
  const project = Database.use((db) => {
    const allProjects = db
      .select({
        id: ProjectTable.id,
        worktree: ProjectTable.worktree,
        name: ProjectTable.name,
      })
      .from(ProjectTable)
      .where(registeredProject)
      .all()
    let best: { id: string; worktree: string; name: string | null } | undefined
    for (const row of allProjects) {
      if (!row.worktree || row.worktree === "/" || ImplicitProject.isAnonymousDirectory(row.worktree)) continue
      if (Filesystem.contains(row.worktree, normalized)) {
        if (!best || row.worktree.length > best.worktree.length) {
          best = row
        }
      }
    }
    return best
  })
  if (!project) {
    return { scope: "global", scopeKey: "global", projectID: null, projectName: null, directory: normalized }
  }
  return {
    scope: "project",
    scopeKey: `project:${project.id}`,
    projectID: project.id,
    projectName: project.name?.trim() || path.basename(project.worktree) || null,
    directory: project.worktree,
  }
}

export interface RecentSessionFact {
  id: string
  kind: string
  title: string
  updatedAt: number
  latestUserExcerpt: string
}

export interface CollectedWelcomeEvidence {
  resolved: ResolvedSuggestionScope
  locale: WelcomeSuggestionLocale
  hasPersonalizationSignal: boolean
  sourceDigest: string
  renderedEvidence: string
  ownerSessionID?: string
}

export function cleanSingleLine(text: string, maxChars: number): string {
  const collapsed = sanitizeMemoryText(text).replace(/\s+/g, " ").trim()
  if (collapsed.length <= maxChars) return collapsed
  return `${sliceUtf16(collapsed, 0, Math.max(1, maxChars - 1)).trimEnd()}…`
}

export function stripPathsForGlobalTheme(text: string): string {
  return cleanSingleLine(
    text
      .replace(/[A-Za-z]:[\\/][^\s,;)"'`]+/g, "")
      .replace(/(?:^|\s)\/(?:Users|home|var|tmp|etc|opt|mnt|workspace)[^\s,;)"'`]*/g, " ")
      .replace(/\b[\w.-]+(?:\/[\w.-]+){2,}\b/g, ""),
    140,
  )
}

export function latestAuthenticUserTextInSession(
  db: Database.TxOrDb,
  sessionID: string,
  kind: string,
  projectID: string,
): string {
  const orch =
    kind === "root"
      ? db
          .select({ id: SessionTable.id })
          .from(SessionTable)
          .where(
            and(
              eq(SessionTable.project_id, projectID),
              eq(SessionTable.parent_id, sessionID),
              eq(SessionTable.kind, "orchestrator"),
              sessionNotDeletedSql(SessionTable.id),
            ),
          )
          .orderBy(desc(SessionTable.time_created), desc(SessionTable.id))
          .limit(1)
          .get()
      : undefined

  const row = db.get<{ text: string | null }>(sql`
    SELECT (
      SELECT json_extract(p.data, '$.text')
      FROM part p
      WHERE p.message_id = m.id
        AND json_extract(p.data, '$.type') = 'text'
        AND COALESCE(json_extract(p.data, '$.kind'), 'user_content') = 'user_content'
        AND COALESCE(json_extract(p.data, '$.source'), 'user') = 'user'
      ORDER BY p.time_created ASC, p.id ASC
      LIMIT 1
    ) AS text
    FROM ${MessageTable} m
    WHERE (m.session_id = ${sessionID} ${orch ? sql`OR m.session_id = ${orch.id}` : sql``})
      AND json_extract(m.data, '$.role') = 'user'
      AND json_extract(m.data, '$.author') = 'user'
      AND json_extract(m.data, '$.copySources') IS NULL
    ORDER BY m.time_created DESC, m.id DESC
    LIMIT 1
  `)
  const raw = row?.text?.trim() ?? ""
  if (!raw || raw.startsWith("# AGENTS.md") || raw.startsWith("<")) return ""
  return cleanSingleLine(raw, 220)
}

export async function welcomePolicy(resolved: ResolvedSuggestionScope) {
  const config =
    resolved.scope === "project" && resolved.directory
      ? await Instance.provideProjectIdentity({ directory: resolved.directory, fn: () => Config.get() })
      : await Config.getGlobal()
  const memory = config.experimental?.memory
  return {
    enabled: memory?.enabled !== false,
    globalEnabled: memory?.global_enabled !== false,
  }
}
