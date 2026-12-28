import { ownedSubagentWorktree, removeSubagentWorktree } from "./subagent-worktree-cleanup"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import fs from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { observeRuntimeProcessOccurrence, type RuntimeProcessOccurrenceObserver } from "@/runtime/process-occurrence"
import { ProjectTable } from "@/project/project.sql"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { SessionTable } from "@/session/session.sql"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { Database, and, eq, inArray, sql } from "@/storage/db"
import { Filesystem } from "@/util/filesystem"
import {
  claimSessionDeletionCleanup,
  assertSessionDeletionAuthorityInTransaction,
  releaseSessionDeletionAuthorityInTransaction,
  closeSessionDeletionAuthority,
  SessionDeletionCleanupManifest,
  type SessionDeletionCleanupPlan,
  type SessionDeletionCleanupResidue,
  type SessionDeletionCleanupAuthority,
  SessionDeletionCleanupTarget,
  QUERY_PAGE_SIZE,
  activeRoot,
  completedRoot,
  operationID,
  validateManifest,
  parseManifest,
  rowsForSessionIDs,
} from "./deletion-authority"

export {
  SessionDeletionFenceError,
  SessionDeletionRuntimeNotSettledError,
  ProjectConversationCreationUnavailableError,
  assertSessionDeletionAdmissionInTransaction,
  activeSessionDeletionFenceInTransaction,
  claimSessionDeletionCleanup,
  assertSessionDeletionPromptOwnersSettledInTransaction,
  assertSessionDeletionAuthorityInTransaction,
  releaseSessionDeletionAuthorityInTransaction,
  closeSessionDeletionAuthority,
  type SessionDeletionCleanupManifest,
  type SessionDeletionCleanupPlan,
  type SessionDeletionCleanupResidue,
  type SessionDeletionCleanupAuthority,
} from "./deletion-authority"

let beforeCommittedTargetCleanupForTest: ((target: string) => void | Promise<void>) | undefined
let beforeManifestCreateForTest: ((rootSessionID: string) => void | Promise<void>) | undefined
let beforeManifestReadForTest: ((manifestPath: string) => void | Promise<void>) | undefined
let beforeRetainedBoundaryCommitForTest: ((rootSessionID: string) => void | Promise<void>) | undefined
let retainedSettlementTimeoutForTest: ((rootSessionID: string) => number) | undefined

export async function runBeforeRetainedSessionDeletionBoundaryCommitForTest(rootSessionID: string): Promise<void> {
  await beforeRetainedBoundaryCommitForTest?.(rootSessionID)
}

export function retainedSessionDeletionSettlementTimeoutForTest(rootSessionID: string, defaultTimeout: number): number {
  return retainedSettlementTimeoutForTest?.(rootSessionID) ?? defaultTimeout
}

function immutableManifestIdentity(manifest: SessionDeletionCleanupManifest): string {
  return JSON.stringify({
    format: manifest.format,
    operationID: manifest.operationID,
    databaseInstanceID: manifest.databaseInstanceID,
    projectID: manifest.projectID,
    rootSessionID: manifest.rootSessionID,
    rootIdentity: manifest.rootIdentity,
    sessionIDs: manifest.sessionIDs,
    targets: manifest.targets,
  })
}

function manifestRequestIdentity(manifest: SessionDeletionCleanupManifest): string {
  return JSON.stringify({
    format: manifest.format,
    operationID: manifest.operationID,
    databaseInstanceID: manifest.databaseInstanceID,
    projectID: manifest.projectID,
    rootSessionID: manifest.rootSessionID,
    rootIdentity: manifest.rootIdentity,
    sessionIDs: manifest.sessionIDs,
    targets: manifest.targets.map(({ sourcePresent: _sourcePresent, ...target }) => target),
  })
}

async function pathState(target: string): Promise<"present" | "absent"> {
  try {
    const info = await fs.lstat(target)
    if (!info.isDirectory()) throw new Error(`Session deletion cleanup target is not a directory: ${target}`)
    return "present"
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String(error.code) : ""
    if (code === "ENOENT" || code === "ENOTDIR") return "absent"
    throw error
  }
}

async function removeActiveManifest(plan: SessionDeletionCleanupPlan): Promise<void> {
  await fs.rm(plan.manifestPath, { force: true })
  await Filesystem.syncDirectoryMetadata(path.dirname(plan.manifestPath))
}

type WorktreeTarget = NonNullable<z.infer<typeof SessionDeletionCleanupTarget>["worktree"]>

export function sessionDeletionWorktrees(db: Database.TxOrDb, projectID: string, sessionIDs: readonly string[]) {
  const owned = new Map<string, WorktreeTarget>()
  for (const row of rowsForSessionIDs(sessionIDs, ids => db
    .select({ id: SessionTable.id, directory: SessionTable.directory, metadata: SessionTable.metadata })
    .from(SessionTable)
    .where(and(eq(SessionTable.project_id, projectID), inArray(SessionTable.id, ids))).all())) {
    const target = ownedSubagentWorktree(row)
    if (target) owned.set(row.id, target)
  }
  return owned
}

export function sessionDeletionRetainedWorktrees(
  db: Database.TxOrDb,
  projectID: string,
  sessionDirectories: readonly string[],
  removedSubagentDirectories?: Iterable<string>,
): Array<{ directory: string; owner: "project_sandbox" }> {
  const project = db
    .select({ worktree: ProjectTable.worktree, sandboxes: ProjectTable.sandboxes })
    .from(ProjectTable)
    .where(eq(ProjectTable.id, projectID))
    .get()
  if (!project || !project.sandboxes?.length) return []
  const worktreeKey = Filesystem.normalizeForCompare(project.worktree)
  const removedKeys = removedSubagentDirectories
    ? new Set(Array.from(removedSubagentDirectories, (dir) => Filesystem.normalizeForCompare(dir)))
    : undefined
  const sandboxesByKey = new Map<string, string>()
  for (const sandbox of project.sandboxes) {
    const key = Filesystem.normalizeForCompare(sandbox)
    if (key !== worktreeKey && !sandboxesByKey.has(key)) sandboxesByKey.set(key, sandbox)
  }
  const retained = new Map<string, { directory: string; owner: "project_sandbox" }>()
  for (const directory of sessionDirectories) {
    const key = Filesystem.normalizeForCompare(directory)
    if (removedKeys?.has(key)) continue
    const canonical = sandboxesByKey.get(key)
    if (canonical && !retained.has(key)) {
      retained.set(key, { directory: canonical, owner: "project_sandbox" })
    }
  }
  return [...retained.values()].sort((left, right) => left.directory.localeCompare(right.directory))
}

export async function cleanupSessionWorktrees(targets: Iterable<WorktreeTarget>) {
  const residue: SessionDeletionCleanupResidue[] = []
  for (const target of targets) {
    try {
      await removeSubagentWorktree(target.base, target.directory)
    } catch (error) {
      residue.push({ path: target.directory, message: error instanceof Error ? error.message : String(error) })
    }
  }
  return residue
}

export async function createSessionDeletionCleanupPlan(input: {
  projectID: string
  rootSessionID: string
  rootIdentity: { kind: string; conversationExperience: "chat" | "work" | null }
  sessions: ReadonlyArray<{ id: string; directory: string }>
}): Promise<SessionDeletionCleanupPlan> {
  const sessions = [...input.sessions]
    .map((session) => ({ id: session.id, directory: path.resolve(session.directory) }))
    .sort((left, right) => left.id.localeCompare(right.id))
  const sessionIDs = sessions.map((session) => session.id)
  if (new Set(sessionIDs).size !== sessionIDs.length || !sessionIDs.includes(input.rootSessionID)) {
    throw new Error(`Session deletion cleanup input has invalid membership for ${input.rootSessionID}`)
  }
  const id = operationID(input.rootSessionID)
  const worktrees = Database.use(db => sessionDeletionWorktrees(db, input.projectID, sessionIDs))
  const targets = await Promise.all(
    sessions.map(async (session, index) => {
      const source = ProjectRuntimePaths.rootSessionRuntimeRoot(session.directory, session.id)
      return {
        sessionID: session.id,
        directory: session.directory,
        source,
        quarantine: `${source}.deleting-${id}-${index}`,
        sourcePresent: (await pathState(source)) === "present",
        worktree: worktrees.get(session.id),
      }
    }),
  )
  const manifest = SessionDeletionCleanupManifest.parse({
    format: "opencorvus.session-deletion-cleanup.v1",
    operationID: id,
    databaseInstanceID: Database.Identity(),
    projectID: input.projectID,
    rootSessionID: input.rootSessionID,
    rootIdentity: input.rootIdentity,
    sessionIDs,
    targets,
    timeCreated: Date.now(),
  })
  const manifestPath = path.join(activeRoot(), `${manifest.operationID}.json`)
  validateManifest(manifest, manifestPath)
  await beforeManifestCreateForTest?.(manifest.rootSessionID)
  const created = await Filesystem.writeDurableAtomicIfAbsent(
    manifestPath,
    `${JSON.stringify(manifest, null, 2)}\n`,
    0o600,
  )
  if (created) return { manifest, manifestPath }
  await beforeManifestReadForTest?.(manifestPath)
  const existing = parseManifest(await fs.readFile(manifestPath, "utf8"), manifestPath)
  if (manifestRequestIdentity(existing) !== manifestRequestIdentity(manifest)) {
    throw new Error(`Session deletion cleanup ${manifest.operationID} has conflicting immutable input`)
  }
  return { manifest: existing, manifestPath }
}

export async function stageSessionDeletionCleanup(plan: SessionDeletionCleanupPlan): Promise<void> {
  validateManifest(plan.manifest, plan.manifestPath)
  for (const target of plan.manifest.targets) {
    const [source, quarantine] = await Promise.all([pathState(target.source), pathState(target.quarantine)])
    if (!target.sourcePresent) {
      if (source !== "absent" || quarantine !== "absent") {
        throw new Error(`Session deletion cleanup found an unadmitted runtime root for ${target.sessionID}`)
      }
      continue
    }
    if (source === "present" && quarantine === "present") {
      throw new Error(`Session deletion cleanup found source and quarantine for ${target.sessionID}`)
    }
    if (source === "present") {
      try {
        await Filesystem.renameDurableNoReplace(target.source, target.quarantine)
      } catch (error) {
        const [settledSource, settledQuarantine] = await Promise.all([
          pathState(target.source),
          pathState(target.quarantine),
        ])
        if (settledSource !== "absent" || settledQuarantine !== "present") throw error
      }
    }
    if (source === "absent" && quarantine === "absent") {
      throw new Error(`Session deletion cleanup lost the admitted runtime root for ${target.sessionID}`)
    }
  }
}

export async function rollbackSessionDeletionCleanup(
  plan: SessionDeletionCleanupPlan,
  authority: SessionDeletionCleanupAuthority,
): Promise<void> {
  validateManifest(plan.manifest, plan.manifestPath)
  if (authority.operationID !== plan.manifest.operationID) {
    throw new Error(`Session deletion rollback authority does not match ${plan.manifest.operationID}`)
  }
  if (deletionMembership(plan.manifest, authority) !== "live") {
    throw new Error(`Cannot roll back committed deletion ${authority.operationID}`)
  }
  for (const target of plan.manifest.targets.toReversed()) {
    const [source, quarantine] = await Promise.all([pathState(target.source), pathState(target.quarantine)])
    if (!target.sourcePresent) {
      if (source !== "absent" || quarantine !== "absent") {
        throw new Error(`Session deletion rollback found an unadmitted runtime root for ${target.sessionID}`)
      }
      continue
    }
    if (source === "present" && quarantine === "present") {
      throw new Error(`Session deletion rollback found source and quarantine for ${target.sessionID}`)
    }
    if (source === "absent" && quarantine === "present") {
      try {
        await Filesystem.renameDurableNoReplace(target.quarantine, target.source)
      } catch (error) {
        const [settledSource, settledQuarantine] = await Promise.all([
          pathState(target.source),
          pathState(target.quarantine),
        ])
        if (settledSource !== "present" || settledQuarantine !== "absent") throw error
      }
    }
    if (source === "absent" && quarantine === "absent") {
      throw new Error(`Session deletion rollback lost the admitted runtime root for ${target.sessionID}`)
    }
  }
  Database.immediateTransaction((db) => releaseSessionDeletionAuthorityInTransaction(db, authority))
  await removeActiveManifest(plan)
}

async function completedManifestMatches(plan: SessionDeletionCleanupPlan, completedPath: string): Promise<boolean> {
  try {
    const completed = parseManifest(await fs.readFile(completedPath, "utf8"), completedPath)
    return immutableManifestIdentity(completed) === immutableManifestIdentity(plan.manifest)
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String(error.code) : ""
    if (code === "ENOENT" || code === "ENOTDIR") return false
    throw error
  }
}

export async function cleanupCommittedSessionDeletion(
  plan: SessionDeletionCleanupPlan,
  authority: SessionDeletionCleanupAuthority,
): Promise<SessionDeletionCleanupResidue[]> {
  validateManifest(plan.manifest, plan.manifestPath)
  if (authority.operationID !== plan.manifest.operationID) {
    throw new Error(`Session deletion cleanup authority does not match ${plan.manifest.operationID}`)
  }
  assertCommittedDatabaseState(plan.manifest, authority)
  const residue = await FileCheckpoints.clearDeletedSessions(plan.manifest.sessionIDs)
  for (const target of plan.manifest.targets) {
    try {
      if ((await pathState(target.source)) === "present") {
        throw new Error(`committed deletion still has live source ${target.source}`)
      }
      if (!target.sourcePresent) {
        if ((await pathState(target.quarantine)) === "present") {
          throw new Error(`committed deletion has an unadmitted quarantine ${target.quarantine}`)
        }
        continue
      }
      await beforeCommittedTargetCleanupForTest?.(target.quarantine)
      try {
        await fs.rm(target.quarantine, { recursive: true, force: true })
      } catch (error) {
        if ((await pathState(target.quarantine)) !== "absent") throw error
      }
      try {
        await Filesystem.syncDirectoryMetadata(path.dirname(target.quarantine))
      } catch (error) {
        const code = typeof error === "object" && error && "code" in error ? String(error.code) : ""
        if ((code !== "ENOENT" && code !== "ENOTDIR") || (await pathState(target.quarantine)) !== "absent") {
          throw error
        }
      }
    } catch (error) {
      residue.push({ path: target.quarantine, message: error instanceof Error ? error.message : String(error) })
    }
  }
  // Only the committed manifest may retire the worktree. Keep the manifest
  // active until every failed cleanup is successfully replayed.
  if (!residue.length) {
    residue.push(...await cleanupSessionWorktrees(plan.manifest.targets.flatMap(target => target.worktree ?? [])))
  }
  if (residue.length > 0) return residue
  const root = completedRoot(plan.manifest.databaseInstanceID)
  const completedPath = path.join(root, path.basename(plan.manifestPath))
  try {
    await Filesystem.mkdirDurable(root)
    await Filesystem.renameDurableNoReplace(plan.manifestPath, completedPath)
  } catch (error) {
    if (!(await completedManifestMatches(plan, completedPath))) {
      residue.push({ path: plan.manifestPath, message: error instanceof Error ? error.message : String(error) })
    } else {
      await removeActiveManifest(plan)
    }
  }
  return residue
}

type SessionDeletionCleanupReconcileResult =
  | { status: "rolled_back" }
  | {
      status: "in_progress"
      operationID: string
      projectID: string
      rootIdentity: SessionDeletionCleanupManifest["rootIdentity"]
      ownerOccurrenceID: string
    }
  | {
      status: "committed"
      operationID: string
      projectID: string
      rootIdentity: SessionDeletionCleanupManifest["rootIdentity"]
      residue: SessionDeletionCleanupResidue[]
    }

function deletionMembership(manifest: SessionDeletionCleanupManifest, authority?: SessionDeletionCleanupAuthority) {
  return Database.immediateTransaction((db) => {
    if (authority) assertSessionDeletionAuthorityInTransaction(db, authority)
    const rows = rowsForSessionIDs(manifest.sessionIDs, (page) =>
      db
        .select({ id: SessionTable.id, projectID: SessionTable.project_id })
        .from(SessionTable)
        .where(inArray(SessionTable.id, page))
        .all(),
    )
    const deleted = rowsForSessionIDs(manifest.sessionIDs, (page) =>
      db
        .select({
          sessionID: ProtocolEventTable.aggregate_id,
          operationID: sql<string | null>`json_extract(${ProtocolEventTable.payload}, '$.cleanupOperationID')`,
        })
        .from(ProtocolEventTable)
        .where(
          and(
            eq(ProtocolEventTable.aggregate_type, "session"),
            eq(ProtocolEventTable.type, "session.deleted"),
            inArray(ProtocolEventTable.aggregate_id, page),
          ),
        )
        .all(),
    )
    if (rows.length === manifest.sessionIDs.length && rows.every(row => row.projectID === manifest.projectID) && !deleted.length) return "live"
    if (!rows.length && deleted.every(row => row.operationID === manifest.operationID) &&
      new Set(deleted.map(row => row.sessionID)).size === manifest.sessionIDs.length) return "committed"
    throw new Error(`Session deletion cleanup ${manifest.operationID} has ambiguous database evidence`)
  })
}

function assertCommittedDatabaseState(manifest: SessionDeletionCleanupManifest, authority?: SessionDeletionCleanupAuthority): void {
  if (deletionMembership(manifest, authority) !== "committed") {
    throw new Error(
      `Completed Session deletion cleanup ${manifest.operationID} does not match canonical database facts`,
    )
  }
}

async function reconcileManifest(
  manifestPath: string,
  observeProcessOccurrence: RuntimeProcessOccurrenceObserver = observeRuntimeProcessOccurrence,
  authorize?: (manifest: SessionDeletionCleanupManifest) => void,
): Promise<SessionDeletionCleanupReconcileResult | undefined> {
  let serialized: string
  try {
    serialized = await fs.readFile(manifestPath, "utf8")
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String(error.code) : ""
    if (code === "ENOENT" || code === "ENOTDIR") return
    throw error
  }
  const manifest = parseManifest(serialized, manifestPath)
  authorize?.(manifest)
  if (manifest.databaseInstanceID !== Database.Identity()) {
    throw new Error(
      `Session deletion cleanup ${manifest.operationID} belongs to database ${manifest.databaseInstanceID}`,
    )
  }
  const plan = { manifest, manifestPath }
  const claim = claimSessionDeletionCleanup(plan, Date.now(), observeProcessOccurrence)
  const identity = { operationID: manifest.operationID, projectID: manifest.projectID, rootIdentity: manifest.rootIdentity }
  if (!claim.acquired) return { status: "in_progress", ...identity, ownerOccurrenceID: claim.ownerOccurrenceID }
  try {
    if (deletionMembership(manifest, claim.authority) === "live") {
      await rollbackSessionDeletionCleanup(plan, claim.authority)
      return { status: "rolled_back" }
    }
    try {
      const residue = await cleanupCommittedSessionDeletion(plan, claim.authority)
      return { status: "committed", ...identity, residue }
    } finally {
      Database.immediateTransaction((db) => releaseSessionDeletionAuthorityInTransaction(db, claim.authority))
    }
  } finally {
    closeSessionDeletionAuthority(claim.authority)
  }
}

export async function resumeSessionDeletionCleanup(
  rootSessionID: string,
  authorize: (manifest: SessionDeletionCleanupManifest) => void,
): Promise<SessionDeletionCleanupReconcileResult | undefined> {
  const name = `${operationID(rootSessionID)}.json`
  const reconciled = await reconcileManifest(path.join(activeRoot(), name), observeRuntimeProcessOccurrence, authorize)
  if (reconciled) return reconciled
  const completedPath = path.join(completedRoot(), name)
  try {
    const manifest = parseManifest(await fs.readFile(completedPath, "utf8"), completedPath)
    if (manifest.rootSessionID !== rootSessionID) {
      throw new Error(`Session deletion cleanup ${manifest.operationID} has conflicting root Session identity`)
    }
    authorize(manifest)
    assertCommittedDatabaseState(manifest)
    return {
      status: "committed",
      operationID: manifest.operationID,
      projectID: manifest.projectID,
      rootIdentity: manifest.rootIdentity,
      residue: [],
    }
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String(error.code) : ""
    if (code === "ENOENT" || code === "ENOTDIR") return
    throw error
  }
}

export async function recoverSessionDeletionCleanup(
  observeProcessOccurrence: RuntimeProcessOccurrenceObserver = observeRuntimeProcessOccurrence,
): Promise<{ unreconciled: unknown[] }> {
  const unreconciled: unknown[] = []
  // Retained history keeps the exact delegation in SQLite. Its committed
  // tombstone and retained Session row are the recovery manifest.
  let cursor = ""
  for (;;) {
    const rows = Database.use(db => db.select({ id: SessionTable.id, directory: SessionTable.directory,
      metadata: SessionTable.metadata }).from(SessionTable)
      .where(and(sql`${SessionTable.id} > ${cursor}`,
        sql`json_extract(${SessionTable.metadata}, '$.delegation.worktreeIsolation') = 1`,
        sql`NOT (${sessionNotDeletedSql(SessionTable.id)})`))
      .orderBy(SessionTable.id).limit(QUERY_PAGE_SIZE).all())
    if (!rows.length) break
    for (const row of rows) {
      try {
        const target = ownedSubagentWorktree(row)
        if (target) unreconciled.push(...await cleanupSessionWorktrees([target]))
      } catch (error) {
        unreconciled.push(error)
      }
    }
    cursor = rows.at(-1)!.id
  }
  let names: string[]
  try {
    names = await fs.readdir(activeRoot())
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String(error.code) : ""
    if (code !== "ENOENT" && code !== "ENOTDIR") unreconciled.push(error)
    return { unreconciled }
  }
  for (const name of names.filter((candidate) => candidate.endsWith(".json")).sort()) {
    try {
      const result = await reconcileManifest(path.join(activeRoot(), name), observeProcessOccurrence)
      if (result?.status === "committed" && result.residue.length > 0) {
        throw new AggregateError(
          result.residue.map((item) => new Error(`${item.path}: ${item.message}`)),
          `Session deletion cleanup ${result.operationID} remains pending`,
        )
      }
    } catch (error) {
      unreconciled.push(error)
    }
  }
  return { unreconciled }
}

export const SessionDeletionCleanupTestHooks = {
  activeRoot,
  completedRoot,
  installBeforeCommittedTargetCleanup(hook: (target: string) => void | Promise<void>): Disposable {
    if (beforeCommittedTargetCleanupForTest) throw new Error("Session deletion cleanup test hook is already installed")
    beforeCommittedTargetCleanupForTest = hook
    return {
      [Symbol.dispose]() {
        if (beforeCommittedTargetCleanupForTest === hook) beforeCommittedTargetCleanupForTest = undefined
      },
    }
  },
  installBeforeManifestCreate(hook: (rootSessionID: string) => void | Promise<void>): Disposable {
    if (beforeManifestCreateForTest) throw new Error("Session deletion manifest hook is already installed")
    beforeManifestCreateForTest = hook
    return {
      [Symbol.dispose]() {
        if (beforeManifestCreateForTest === hook) beforeManifestCreateForTest = undefined
      },
    }
  },
  installBeforeManifestRead(hook: (manifestPath: string) => void | Promise<void>): Disposable {
    if (beforeManifestReadForTest) throw new Error("Session deletion manifest read hook is already installed")
    beforeManifestReadForTest = hook
    return {
      [Symbol.dispose]() {
        if (beforeManifestReadForTest === hook) beforeManifestReadForTest = undefined
      },
    }
  },
  installBeforeRetainedBoundaryCommit(hook: (rootSessionID: string) => void | Promise<void>): Disposable {
    if (beforeRetainedBoundaryCommitForTest) {
      throw new Error("Retained Session deletion boundary hook is already installed")
    }
    beforeRetainedBoundaryCommitForTest = hook
    return {
      [Symbol.dispose]() {
        if (beforeRetainedBoundaryCommitForTest === hook) beforeRetainedBoundaryCommitForTest = undefined
      },
    }
  },
  installRetainedSettlementTimeout(hook: (rootSessionID: string) => number): Disposable {
    if (retainedSettlementTimeoutForTest) {
      throw new Error("Retained Session deletion settlement timeout hook is already installed")
    }
    retainedSettlementTimeoutForTest = hook
    return {
      [Symbol.dispose]() {
        if (retainedSettlementTimeoutForTest === hook) retainedSettlementTimeoutForTest = undefined
      },
    }
  },
}
