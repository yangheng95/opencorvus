import { Instance } from "@/project/instance"
import { ProjectTable } from "@/project/project.sql"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionTable } from "@/session/session.sql"
import { and, Database, eq, inArray } from "@/storage/db"
import { Filesystem } from "@/util/filesystem"
import { NamedError } from "@opencorvus-ai/util/error"
import path from "node:path"
import z from "zod"
import { taskIDForSession } from "./task-session-lineage"

export const OwnedPromptControllersError = NamedError.create(
  "OwnedPromptControllersError",
  z.object({
    message: z.string(),
    operation: z.string(),
  }),
)

export function ownedPromptControllersError(operation: string) {
  return new OwnedPromptControllersError({
    operation,
    message: `Owned prompt controllers exist; refusing ${operation}.`,
  })
}

/**
 * Process-local execution ownership is the only source for physical activity.
 * Durable Session status and Task/Goal history are deliberately excluded.
 */
export function hasProjectOwnedPromptControllers(): boolean {
  const ownedPromptSessionIDs = SessionPromptState.ownedPromptSessionIDs()
  if (ownedPromptSessionIDs.length === 0) return false
  return Boolean(
    Database.use((db) =>
      db
        .select({ id: SessionTable.id })
        .from(SessionTable)
        .where(andProjectSession(ownedPromptSessionIDs, Instance.project.id))
        .limit(1)
        .get(),
    ),
  )
}

/**
 * Retire parked idle-standby prompt loops belonging to the current project
 * before mutating project identity or disposing the instance. Active turns and
 * concurrently woken sessions stay owned and still surface 409 conflicts.
 */
export async function retireProjectIdleStandbyPromptControllers(): Promise<void> {
  const ownedPromptSessionIDs = SessionPromptState.ownedPromptSessionIDs()
  if (ownedPromptSessionIDs.length === 0) return
  const projectSessionIDs = Database.use((db) =>
    db
      .select({ id: SessionTable.id })
      .from(SessionTable)
      .where(andProjectSession(ownedPromptSessionIDs, Instance.project.id))
      .all(),
  ).map((row) => row.id)
  if (projectSessionIDs.length === 0) return
  await SessionPromptState.retireIdleStandbyPrompts(projectSessionIDs)
}

/** Check physical SessionPrompt ownership across all open project databases. */
export function hasAnyOwnedPromptControllers(): boolean {
  return SessionPromptState.ownedPromptSessionIDs().length > 0
}

/** Retire parked idle-standby prompt loops across all open project databases. */
export async function retireAllIdleStandbyPromptControllers(): Promise<void> {
  await SessionPromptState.retireIdleStandbyPrompts()
}

/** Exact Sessions with a prompt controller physically owned by this process. */
export function listOwnedPromptSessionsForTask(taskID: string) {
  return SessionPromptState.ownedPromptSessionIDs().flatMap((sessionID) => {
    if (taskIDForSession(sessionID) !== taskID) return []
    const row = Database.use((db) =>
      db
        .select({
          sessionID: SessionTable.id,
          kind: SessionTable.kind,
        })
        .from(SessionTable)
        .where(eq(SessionTable.id, sessionID))
        .get(),
    )
    if (!row) return []
    return [
      {
        ...row,
        lastActivityMs: SessionPromptState.activity(sessionID)?.timeUpdated ?? 0,
      },
    ]
  })
}

function ownedPromptSessionIDsForDirectory(directory: string): string[] {
  const ownedPromptSessionIDs = SessionPromptState.ownedPromptSessionIDs()
  if (ownedPromptSessionIDs.length === 0) return []
  const targetKey = Filesystem.normalizeForCompare(path.resolve(directory))
  return Database.use((db) => {
    const sessions = db
      .select({
        id: SessionTable.id,
        directory: SessionTable.directory,
        projectID: SessionTable.project_id,
      })
      .from(SessionTable)
      .where(inArray(SessionTable.id, ownedPromptSessionIDs))
      .all()
    if (sessions.length === 0) return []
    const projectIDs = [...new Set(sessions.map((row) => row.projectID))]
    const projectWorktrees = new Map(
      db
        .select({ id: ProjectTable.id, worktree: ProjectTable.worktree })
        .from(ProjectTable)
        .where(inArray(ProjectTable.id, projectIDs))
        .all()
        .map((row) => [row.id, Filesystem.normalizeForCompare(path.resolve(row.worktree))]),
    )
    return sessions
      .filter((row) => {
        const sessionDirKey = Filesystem.normalizeForCompare(path.resolve(row.directory))
        if (sessionDirKey === targetKey) return true
        const worktreeKey = projectWorktrees.get(row.projectID)
        return worktreeKey === targetKey
      })
      .map((row) => row.id)
  })
}

/** Check physical SessionPrompt ownership for a target directory without booting Instance. */
export function hasProjectOwnedPromptControllersForDirectory(directory: string): boolean {
  return ownedPromptSessionIDsForDirectory(directory).length > 0
}

/** Retire parked idle-standby prompt loops for a target directory without booting Instance. */
export async function retireProjectIdleStandbyPromptControllersForDirectory(directory: string): Promise<void> {
  const sessionIDs = ownedPromptSessionIDsForDirectory(directory)
  if (sessionIDs.length === 0) return
  await SessionPromptState.retireIdleStandbyPrompts(sessionIDs)
}

function andProjectSession(sessionIDs: string[], projectID: string) {
  return and(inArray(SessionTable.id, sessionIDs), eq(SessionTable.project_id, projectID))
}
