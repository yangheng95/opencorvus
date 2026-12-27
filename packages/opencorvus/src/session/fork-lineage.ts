import z from "zod"
import { Identifier } from "@/id/id"
import { Database, and, desc, eq, isNull, sql } from "../storage/db"
import { SessionTable } from "./session.sql"
import { sessionNotDeletedSql } from "./retention-read"

const MAX_FORK_ANCESTRY_DEPTH = 64
const SESSION_TITLE_MAX_LENGTH = 200
const SIDE_CHAT_TITLE_PREFIX = "Side chat · "

export const ForkBoundaryMode = z.enum(["full", "settled", "through_message", "before_message"])
export type ForkBoundaryMode = z.output<typeof ForkBoundaryMode>

export const ForkIsolationMode = z.enum(["shared", "worktree"])
export type ForkIsolationMode = z.output<typeof ForkIsolationMode>

export const SessionForkPurpose = z.enum(["fork", "side-chat", "subagent"])
export type SessionForkPurpose = z.output<typeof SessionForkPurpose>

export const SessionForkLineage = z
  .object({
    version: z.literal(1),
    sourceSessionID: Identifier.schema("session"),
    rootSessionID: Identifier.schema("session"),
    ancestorSessionIDs: z.array(Identifier.schema("session")).min(1).max(MAX_FORK_ANCESTRY_DEPTH),
    forkedAt: z.number().int().nonnegative(),
    forkPointMessageID: Identifier.schema("message").optional(),
    boundaryMode: ForkBoundaryMode,
    inheritedMessageCount: z.number().int().nonnegative(),
    cacheAffinityKey: z.string().min(1),
    isolation: ForkIsolationMode,
    worktreeBaseDirectory: z.string().min(1).optional(),
    worktreeBranch: z.string().min(1).optional(),
    worktreeName: z.string().min(1).optional(),
    worktreeBaseCommit: z.string().min(1).optional(),
    worktreeSourceDirty: z.boolean().optional(),
    requestID: z.string().trim().min(1).optional(),
    requestedTitle: z.string().optional(),
  })
  .strict()

export type SessionForkLineage = z.output<typeof SessionForkLineage>

export const SESSION_FORKED_CONTROL_KIND = "session_forked" as const

export function sessionForkLineage(metadata: unknown): SessionForkLineage | undefined {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return undefined
  const raw = (metadata as Record<string, unknown>).fork
  if (!raw) return undefined
  const parsed = SessionForkLineage.safeParse(raw)
  return parsed.success ? parsed.data : undefined
}

export function buildSessionForkLineage(input: {
  sourceSessionID: string
  sourceMetadata?: unknown
  forkedAt: number
  forkPointMessageID?: string
  boundaryMode: ForkBoundaryMode
  inheritedMessageCount: number
  isolation: ForkIsolationMode
  worktreeBaseDirectory?: string
  worktreeBranch?: string
  worktreeName?: string
  worktreeBaseCommit?: string
  worktreeSourceDirty?: boolean
  requestID?: string
  requestedTitle?: string
}): SessionForkLineage {
  const prior = sessionForkLineage(input.sourceMetadata)
  const rootSessionID = prior?.rootSessionID ?? input.sourceSessionID
  const cacheAffinityKey = prior?.cacheAffinityKey ?? input.sourceSessionID
  const combinedAncestors = [...(prior?.ancestorSessionIDs ?? []), input.sourceSessionID]
  const uniqueAncestors = [...new Set(combinedAncestors)]
  const ancestorSessionIDs =
    uniqueAncestors.length > MAX_FORK_ANCESTRY_DEPTH
      ? [
          rootSessionID,
          ...uniqueAncestors
            .filter((id) => id !== rootSessionID)
            .slice(-(MAX_FORK_ANCESTRY_DEPTH - 1)),
        ]
      : uniqueAncestors

  return SessionForkLineage.parse({
    version: 1,
    sourceSessionID: input.sourceSessionID,
    rootSessionID,
    ancestorSessionIDs,
    forkedAt: input.forkedAt,
    ...(input.forkPointMessageID ? { forkPointMessageID: input.forkPointMessageID } : {}),
    boundaryMode: input.boundaryMode,
    inheritedMessageCount: input.inheritedMessageCount,
    cacheAffinityKey,
    isolation: input.isolation,
    ...(input.worktreeBaseDirectory ? { worktreeBaseDirectory: input.worktreeBaseDirectory } : {}),
    ...(input.worktreeBranch ? { worktreeBranch: input.worktreeBranch } : {}),
    ...(input.worktreeName ? { worktreeName: input.worktreeName } : {}),
    ...(input.worktreeBaseCommit ? { worktreeBaseCommit: input.worktreeBaseCommit } : {}),
    ...(input.worktreeSourceDirty !== undefined ? { worktreeSourceDirty: input.worktreeSourceDirty } : {}),
    ...(input.requestID ? { requestID: input.requestID } : {}),
    ...(input.requestedTitle !== undefined ? { requestedTitle: input.requestedTitle } : {}),
  })
}

export function resolveSessionCacheAffinityKey(
  session: {
    id: string
    parentID?: string
    metadata?: unknown
  },
  parent?: {
    id: string
    parentID?: string
    metadata?: unknown
  },
): string {
  const lineage = sessionForkLineage(session.metadata)
  if (lineage) return lineage.cacheAffinityKey
  if (session.metadata && typeof session.metadata === "object" && !Array.isArray(session.metadata)) {
    const rec = session.metadata as Record<string, unknown>
    if (typeof rec.forkedCacheAffinityKey === "string" && rec.forkedCacheAffinityKey.trim()) {
      return rec.forkedCacheAffinityKey.trim()
    }
    const delegation = rec.delegation
    if (
      session.parentID &&
      delegation &&
      typeof delegation === "object" &&
      !Array.isArray(delegation) &&
      (delegation as Record<string, unknown>).forked === true
    ) {
      if (parent) {
        return resolveSessionCacheAffinityKey(parent)
      }
      return session.parentID
    }
  }
  return session.id
}

function escapeLikePrefix(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`)
}

function truncateTitleSegment(raw: string, maxLength: number): string {
  const trimmed = raw.trim()
  if (trimmed.length <= maxLength) return trimmed
  let end = maxLength
  if (end > 0) {
    const code = trimmed.charCodeAt(end - 1)
    if (code >= 0xd800 && code <= 0xdbff) end -= 1
  }
  const sliced = trimmed.slice(0, end).trimEnd()
  if (sliced.length > 0) return sliced
  const first = Array.from(trimmed)[0] ?? ""
  return first.length <= maxLength ? first : ""
}

export function formatSideChatTitle(sourceTitle: string): string {
  const maxBase = Math.max(1, SESSION_TITLE_MAX_LENGTH - SIDE_CHAT_TITLE_PREFIX.length)
  const base = truncateTitleSegment(sourceTitle, maxBase)
  return base ? `${SIDE_CHAT_TITLE_PREFIX}${base}` : SIDE_CHAT_TITLE_PREFIX.trimEnd()
}

export function nextForkedTitleInProject(
  db: Database.TxOrDb,
  projectID: string,
  sourceTitle: string,
): string {
  const match = sourceTitle.match(/^(.+) \(fork #(\d+)\)$/)
  const rawBase = (match ? match[1]! : sourceTitle).trim()
  const queryBase = truncateTitleSegment(rawBase, Math.max(1, SESSION_TITLE_MAX_LENGTH - 24))
  const rows = db
    .select({ title: SessionTable.title })
    .from(SessionTable)
    .where(
      and(
        eq(SessionTable.project_id, projectID),
        sessionNotDeletedSql(SessionTable.id),
        sql`${SessionTable.title} LIKE ${`${escapeLikePrefix(queryBase)}%`} ESCAPE '\\'`,
      ),
    )
    .all()
  let maxNum = BigInt(match?.[2] ?? "0")
  for (const row of rows) {
    const rowMatch = row.title.match(/^(.+) \(fork #(\d+)\)$/)
    if (!rowMatch) continue
    const rowBase = rowMatch[1]!
    const digits = rowMatch[2]!
    const suffix = ` (fork #${digits})`
    const expectedBase = truncateTitleSegment(rawBase, Math.max(1, SESSION_TITLE_MAX_LENGTH - suffix.length))
    if (rowBase !== expectedBase && rowBase !== rawBase) continue
    const parsed = BigInt(digits)
    if (parsed > maxNum) maxNum = parsed
  }
  const nextNum = maxNum + 1n
  const suffix = ` (fork #${nextNum})`
  const base = truncateTitleSegment(rawBase, Math.max(1, SESSION_TITLE_MAX_LENGTH - suffix.length))
  return `${base}${suffix}`
}

export function listDirectSessionForkRows(
  db: Database.TxOrDb,
  input: {
    sourceSessionID: string
    projectID: string
    includeArchived?: boolean
  },
) {
  return db
    .select()
    .from(SessionTable)
    .where(
      and(
        eq(SessionTable.project_id, input.projectID),
        sessionNotDeletedSql(SessionTable.id),
        ...(input.includeArchived ? [] : [isNull(SessionTable.time_archived)]),
        sql`json_extract(${SessionTable.metadata}, '$.fork.sourceSessionID') = ${input.sourceSessionID}`,
      ),
    )
    .orderBy(desc(SessionTable.time_created), desc(SessionTable.id))
    .all()
}
