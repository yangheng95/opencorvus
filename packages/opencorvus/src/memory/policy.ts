import { GlobalMemoryTokenLimit } from "@/config/schema"
import type { Config } from "@/config/config"
import { ProjectTable, registeredProject } from "@/project/project.sql"
import { isAnonymousDirectory } from "@/project/promotion-contracts"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { SessionTable } from "@/session/session.sql"
import { and, eq, type Database } from "@/storage/db"

type Settings = NonNullable<Config.Info["experimental"]>["memory"]

export function memoryPolicy(...settings: Settings[]) {
  const enabled = settings.every(memory => memory?.enabled !== false)
  return {
    enabled,
    injection: enabled && settings.every(memory => memory?.auto_inject !== false),
    extraction: enabled && settings.every(memory => memory?.rollout_extraction !== false),
    globalEnabled: enabled && settings.every(memory => memory?.global_enabled !== false),
  }
}

export function globalMemoryPolicy(memory: Settings) {
  return {
    enabled: memoryPolicy(memory).globalEnabled,
    tokenLimit: GlobalMemoryTokenLimit.parse(memory?.global_token_limit),
  }
}

// Resolve ownership from the current registry, including promotions that
// happened after the Session or its rollout was written.
export function preferenceOwners(db: Database.TxOrDb) {
  return db.select({
    sessionID: SessionTable.id,
    projectID: SessionTable.project_id,
    worktree: ProjectTable.worktree,
    metadata: SessionTable.metadata,
  }).from(SessionTable)
    .innerJoin(ProjectTable, eq(ProjectTable.id, SessionTable.project_id))
    .where(and(registeredProject, sessionNotDeletedSql(SessionTable.id)))
    .as("preference_owner")
}

export function eligiblePreferenceOwner(owner: { worktree: string; metadata: Record<string, unknown> | null } | undefined) {
  if (!owner || isAnonymousDirectory(owner.worktree)) return false
  const overlay = owner.metadata?.configOverlay as { experimental?: { memory?: Settings } } | undefined
  return memoryPolicy(overlay?.experimental?.memory).globalEnabled
}

export function sessionAllowsPreferences(db: Database.TxOrDb, input: { projectID: string; sessionID: string }) {
  const owners = preferenceOwners(db)
  return eligiblePreferenceOwner(db.select().from(owners)
    .where(and(eq(owners.projectID, input.projectID), eq(owners.sessionID, input.sessionID))).get())
}
