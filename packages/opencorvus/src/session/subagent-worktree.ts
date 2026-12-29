import {
  computeWorktreeFileDigest,
  isSharedDependencyRelPath,
  worktreePaths,
  worktreeChanges,
  scanWorktreeFiles,
  worktreeVersions,
} from "./subagent-worktree-scan"
import fsSync from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { ownedSubagentWorktree, removeSubagentWorktree, SHARED_DEPENDENCY_DIRS } from "./subagent-worktree-cleanup"
import { Bus } from "@/bus"
import { FileTime } from "@/file/time"
import { Global } from "@/global"
import { Identifier } from "@/id/id"
import { projectExecution } from "@/application/execution"
import { Instance } from "@/project/instance"
import { createInstanceState } from "@/project/instance-state"
import { Project } from "@/project/project"
import { RuntimeExecutionAdmissionClosedError, RuntimeExecutionSettlement } from "@/runtime/execution-settlement"
import type { ExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { SubagentRuntime, type ManagedSubagentRunSnapshot } from "@/runtime/subagent-runtime"
import { Sandbox } from "@/sandbox"
import { Session } from "@/session"
import { BackgroundWakeup } from "@/session/background-wakeup"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { SessionTable } from "@/session/session.sql"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import { commitWorktreeChanges } from "./subagent-apply"
import { existingRewindDirectory } from "@/snapshot/rewind-target"
import { Database, NotFoundError, and, eq, inArray, sql } from "@/storage/db"
import type { Tool } from "@/tool/tool"
import { Filesystem } from "@/util/filesystem"
import { hostGit } from "@/util/git"
import { Log } from "@/util/log"
import { rollbackCreatedWorktree } from "@/worktree/rollback"
import { type SubagentWorktreeState, type SessionLocalDelegationMetadata, type SubagentWorktreeCommit, type SubagentWorktreeSummary, readSessionDelegationMetadata, worktreeBaseline, parentBaseline, inspectSubagentWorktree } from "./subagent-worktree-inspection"

export { type SubagentWorktreeState, type SessionLocalDelegationMetadata, SubagentWorktreeSummarySchema, type SubagentWorktreeSummary, readSessionDelegationMetadata, inspectSubagentWorktree } from "./subagent-worktree-inspection"

const log = Log.create({ service: "session.subagent-worktree" })

export { removeSubagentWorktree }

export interface SubagentCancelReceipt {
  readonly kind: "cancelled"
  readonly session_id: string
  readonly status: ManagedSubagentRunSnapshot["status"]
  readonly cancelled: boolean
  readonly already_settled: boolean
  readonly snapshot: ManagedSubagentRunSnapshot
  readonly worktree?: SubagentWorktreeSummary
}

export interface SubagentDiscardReceipt {
  readonly kind: "discarded"
  readonly session_id: string
  readonly status: ManagedSubagentRunSnapshot["status"]
  readonly had_worktree: boolean
  readonly worktree_cleaned_up: boolean
  readonly worktree_path: string | null
  readonly discarded_commits: readonly SubagentWorktreeCommit[]
  readonly discarded_files: readonly string[]
  readonly snapshot: ManagedSubagentRunSnapshot
}

interface SubagentApplyConflict {
  readonly path: string
  readonly reason: string
}

export interface SubagentApplyReceipt {
  readonly kind: "applied" | "apply_conflict"
  readonly applied: boolean
  readonly session_id: string
  readonly status: ManagedSubagentRunSnapshot["status"]
  readonly checkpoint_warning?: string
  readonly applied_files: readonly string[]
  readonly deleted_files: readonly string[]
  readonly conflicts: readonly SubagentApplyConflict[]
  readonly worktree_cleaned_up: boolean
  readonly worktree_path: string | null
}

function assertChildOwner(parentSessionID: string, child: { id: string; parentID?: string | null }) {
  if (child.parentID !== parentSessionID) {
    throw new Error(
      `delegate_agent cannot access session '${child.id}' because it is not owned by current session '${parentSessionID}'`,
    )
  }
}

export async function assertOwnedChildSession(parentSessionID: string, childSessionID: string) {
  const child = await Session.get(childSessionID)
  assertChildOwner(parentSessionID, child)
  return { child, delegation: readSessionDelegationMetadata(child) }
}

const childSessionIDs = Identifier.schema("session").array()

/** Check the whole wait batch before claiming any wake, in caller order. */
export function readOwnedWaitTargets(parentSessionID: string, sessionIDs: readonly string[], stage: "validate" | "collect") {
  const ids = childSessionIDs.parse(sessionIDs)
  const rows = Database.use(db => db.select({
    id: SessionTable.id, parentID: SessionTable.parent_id,
    isolated: sql`json_type(${SessionTable.metadata}, '$.delegation.worktreeIsolation') IS 'true'`.mapWith(Boolean),
    metadata: stage === "collect" ? SessionTable.metadata : sql<null>`null`,
  }).from(SessionTable).where(and(
    inArray(SessionTable.id, ids),
    // Prefer the exact keys over scanning every session in the project.
    sql`likely(${eq(SessionTable.project_id, Instance.project.id)})`,
    sessionNotDeletedSql(SessionTable.id),
  )).all())
  const byID = new Map(rows.map(row => [row.id, row]))
  for (const id of ids) {
    const child = byID.get(id)
    if (!child) throw new NotFoundError({ message: `Session not found: ${id}` })
    assertChildOwner(parentSessionID, child)
  }
  return byID
}

export function assertSubagentWorktreeResumable(
  child: Session.Info,
  delegation: SessionLocalDelegationMetadata,
): string | undefined {
  if (delegation.worktreeIsolation !== true) return undefined
  if (delegation.worktreeState === "discarded") {
    throw new Error(
      `Subagent session '${child.id}' worktree was discarded and cannot be resumed; spawn a new subagent instead.`,
    )
  }
  if (delegation.worktreeState === "applied") {
    throw new Error(
      `Subagent session '${child.id}' worktree was already applied and cleaned up; spawn a new subagent instead.`,
    )
  }
  const worktreeDir = typeof delegation.worktreeDirectory === "string" ? delegation.worktreeDirectory.trim() : ""
  if (!worktreeDir) {
    throw new Error(
      `Subagent session '${child.id}' is marked as worktree-isolated but has no recorded worktree directory.`,
    )
  }
  if (!Project.samePath(child.directory, worktreeDir)) {
    throw new Error(
      `Subagent session '${child.id}' directory '${child.directory}' does not match its isolated worktree '${worktreeDir}'.`,
    )
  }
  if (!fsSync.existsSync(worktreeDir)) {
    throw new Error(
      `Subagent session '${child.id}' isolated worktree '${worktreeDir}' is no longer present on disk and cannot be resumed; spawn a new subagent instead.`,
    )
  }
  return worktreeDir
}

async function syncParentDirtyWorkspaceToWorktree(resolvedBase: string, worktreeDir: string, baseHead: string) {
  const inherited = await worktreePaths(resolvedBase, baseHead)
  // Git can report the new file before the old leaves below that path.
  const copies = new Map<string, { src: string; dst: string }>()
  for (const file of inherited.paths) {
    if (isSharedDependencyRelPath(file)) continue
    const src = path.resolve(resolvedBase, file)
    const dst = path.resolve(worktreeDir, file)
    if (!Filesystem.contains(resolvedBase, src) || !Filesystem.contains(worktreeDir, dst)) {
      throw new Error(`Invalid worktree path: ${file}`)
    }
    if (inherited.deleted.has(file)) await fs.rm(dst, { force: true })
    else copies.set(file, { src, dst })
  }

  // Remove only empty checkout directories between deleted leaves and
  // their replacements. An extra file from a checkout hook must survive.
  const obsolete = new Set<string>()
  for (const file of inherited.deleted) {
    const parents: string[] = []
    for (let dir = path.posix.dirname(file); dir !== "."; dir = path.posix.dirname(dir)) {
      parents.push(dir)
      if (!copies.has(dir) && !obsolete.has(dir)) continue
      for (const parent of parents) obsolete.add(parent)
      break
    }
  }
  for (const dir of [...obsolete].sort().reverse()) await fs.rmdir(path.join(worktreeDir, dir))

  for (const [file, { src, dst }] of copies) {
    const stat = await fs.lstat(src)
    // A submodule or nested repository is a directory entry, not an ordinary file.
    if (stat.isDirectory()) {
      inherited.paths.delete(file)
      continue
    }
    await fs.mkdir(path.dirname(dst), { recursive: true })
    // Replace the checkout entry itself, even when Git checked out a link.
    await fs.rm(dst, { force: true })
    if (stat.isSymbolicLink()) await fs.symlink(await fs.readlink(src), dst)
    else if (stat.isFile()) await fs.copyFile(src, dst)
    else throw new Error(`Unsupported parent workspace entry: ${file}`)
  }
  // A checkout hook can create child-only files before this copy even starts.
  return worktreeVersions(await scanWorktreeFiles(worktreeDir, inherited, {}))
}

async function linkSharedDependencyDirs(resolvedBase: string, worktreeDir: string): Promise<void> {
  for (const depDir of SHARED_DEPENDENCY_DIRS) {
    const srcDep = path.join(resolvedBase, depDir)
    const dstDep = path.join(worktreeDir, depDir)
    if (fsSync.existsSync(dstDep)) continue
    const stat = await fs.lstat(srcDep).catch(() => undefined)
    if (!stat || (!stat.isDirectory() && !stat.isSymbolicLink())) continue
    const targetDir = stat.isSymbolicLink() ? await fs.realpath(srcDep).catch(() => srcDep) : srcDep
    await fs.symlink(targetDir, dstDep, process.platform === "win32" ? "junction" : "dir").catch(() => undefined)
  }
}

// File operations can outlive the delegation snapshot, including a change to read-only.
function updateWorktree(sessionID: string, update: (current: SessionLocalDelegationMetadata) => SessionLocalDelegationMetadata) {
  Database.immediateTransaction(db => Session.mergeMetadataInTransaction(db, {
    sessionID,
    patch: session => {
      const current = readSessionDelegationMetadata(session)
      return { delegation: { ...current, ...update(current) } }
    },
  }))
}

export async function createSubagentWorktree(baseWorktree: string): Promise<{
  worktreeDir: string
  baseWorktree: string
  baseHead: string
  baselineDigests: Record<string, string>
  parentBaselineDigests: Record<string, string>
}> {
  const resolvedBase = Filesystem.resolve(baseWorktree)
  if (!Project.isGitRepo(resolvedBase)) {
    throw new Error("delegate_agent(isolation='worktree') requires a Git repository workspace.")
  }
  const headCheck = await hostGit(["rev-parse", "--verify", "HEAD"], {
    cwd: resolvedBase,
    timeoutProfile: "fast",
  })
  if (headCheck.exitCode !== 0) {
    throw new Error("delegate_agent(isolation='worktree') requires at least one Git commit (HEAD) in the repository.")
  }
  const baseHead = headCheck.text().trim()
  const tempRoot = await Global.createTemporaryDirectory("subagent-worktree-")
  const worktreeDir = Filesystem.resolve(path.join(tempRoot, "wt"))
  const added = await hostGit(["worktree", "add", "--detach", worktreeDir, baseHead], {
    cwd: resolvedBase,
    timeoutProfile: "default",
  })
  if (added.exitCode !== 0) {
    await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined)
    const reason = added.stderr.toString("utf8").trim() || added.stdout.toString("utf8").trim() || "git worktree add failed"
    throw new Error(`Failed to create isolated subagent worktree: ${reason}`)
  }

  try {
    const parentBaselineDigests = await syncParentDirtyWorkspaceToWorktree(resolvedBase, worktreeDir, baseHead)
    await linkSharedDependencyDirs(resolvedBase, worktreeDir)

    // Local configuration and runtime bootstrap files belong to the child baseline.
    for (const cfgRel of [".opencorvus/opencorvus.jsonc", ".opencorvus/opencorvus.json"]) {
      const srcCfg = path.join(resolvedBase, cfgRel)
      const dstCfg = path.join(worktreeDir, cfgRel)
      if (fsSync.existsSync(srcCfg) && !fsSync.existsSync(dstCfg)) {
        await fs.mkdir(path.dirname(dstCfg), { recursive: true })
        await fs.copyFile(srcCfg, dstCfg)
      }
    }

    const baselineDigests = await Instance.provide({
      directory: worktreeDir,
      init: await projectExecution.get().initialize(),
      fn: async () => worktreeVersions(await worktreeChanges(worktreeDir, baseHead, {})),
    })

    ensureWorktreeDeletionCleanupListener()
    return { worktreeDir, baseWorktree: resolvedBase, baseHead, baselineDigests, parentBaselineDigests }
  } catch (error) {
    return rollbackCreatedWorktree(worktreeDir, error, () => removeSubagentWorktree(resolvedBase, worktreeDir))
  }
}

function consumeActionResult(run: ManagedSubagentRunSnapshot, delivery: Tool.Context["delivery"]) {
  BackgroundWakeup.collectSubagentResults(run.parentSessionID, [run], SubagentRuntime.bindManagedRunConsumption(run), delivery)
}

/**
 * Stops a running subagent while preserving its isolated worktree and all
 * uncommitted/committed artifacts. When the child had already settled before
 * cancellation, reports `cancelled: false, already_settled: true` truthfully.
 */
export async function cancelManagedSubagent(input: {
  readonly delivery?: Tool.Context["delivery"]
  readonly parentSessionID: string
  readonly sessionID: string
  readonly reason?: string
  readonly cancellation?: Partial<ExecutionCancellationOrigin>
}): Promise<SubagentCancelReceipt> {
  const { delegation } = await assertOwnedChildSession(input.parentSessionID, input.sessionID)
  const { snapshot, cancelled } = await SubagentRuntime.cancelManagedRun(input)
  const worktree = await inspectSubagentWorktree(delegation)
  consumeActionResult(snapshot, input.delivery)
  return {
    kind: "cancelled",
    session_id: snapshot.sessionID,
    status: snapshot.status,
    cancelled,
    already_settled: !cancelled,
    snapshot,
    ...(worktree ? { worktree } : {}),
  }
}

/**
 * Explicitly abandons a child subagent's isolated worktree and reclaims its
 * environment. Stops the child first if still running, records a factual
 * receipt of discarded commits/files, removes the worktree, and persists
 * `worktreeState: "discarded"` on the child Session so subsequent `resume`
 * fails closed.
 */
export async function discardManagedSubagent(input: {
  readonly delivery?: Tool.Context["delivery"]
  readonly parentSessionID: string
  readonly sessionID: string
  readonly reason?: string
  readonly cancellation?: Partial<ExecutionCancellationOrigin>
}): Promise<SubagentDiscardReceipt> {
  const { child, delegation } = await assertOwnedChildSession(input.parentSessionID, input.sessionID)
  const { snapshot } = await SubagentRuntime.cancelManagedRun({
    parentSessionID: input.parentSessionID,
    sessionID: input.sessionID,
    reason: input.reason ?? `Discarded by parent session ${input.parentSessionID}`,
    cancellation: input.cancellation,
  })
  if (delegation.worktreeIsolation !== true) {
    consumeActionResult(snapshot, input.delivery)
    return {
      kind: "discarded",
      session_id: snapshot.sessionID,
      status: snapshot.status,
      had_worktree: false,
      worktree_cleaned_up: false,
      worktree_path: null,
      discarded_commits: [],
      discarded_files: [],
      snapshot,
    }
  }
  const worktreeDir = typeof delegation.worktreeDirectory === "string" ? delegation.worktreeDirectory : ""
  if (delegation.worktreeState === "applied") {
    throw new Error(
      `Subagent session '${input.sessionID}' worktree changes were already applied and cannot be discarded.`,
    )
  }
  if (delegation.worktreeState === "discarded") {
    consumeActionResult(snapshot, input.delivery)
    return {
      kind: "discarded",
      session_id: snapshot.sessionID,
      status: snapshot.status,
      had_worktree: true,
      worktree_cleaned_up: false,
      worktree_path: worktreeDir || null,
      discarded_commits: [],
      discarded_files: [],
      snapshot,
    }
  }
  const baseWorktree =
    typeof delegation.baseWorktree === "string" ? delegation.baseWorktree : Filesystem.resolve(Instance.worktree)
  const preDiscard = await inspectSubagentWorktree(delegation)
  if (worktreeDir) {
    await removeSubagentWorktree(baseWorktree, worktreeDir, { projectID: child.projectID })
  }
  updateWorktree(child.id, () => ({
    worktreeState: "discarded" satisfies SubagentWorktreeState,
    discardedAt: Date.now(),
  }))
  consumeActionResult(snapshot, input.delivery)
  return {
    kind: "discarded",
    session_id: snapshot.sessionID,
    status: snapshot.status,
    had_worktree: true,
    worktree_cleaned_up: true,
    worktree_path: preDiscard?.worktree_path ?? (worktreeDir || null),
    discarded_commits: preDiscard?.commits ?? [],
    discarded_files: preDiscard?.changed_files ?? [],
    snapshot,
  }
}

/**
 * Atomically merges a settled worktree-isolated subagent's net file additions,
 * modifications, and deletions back into the parent workspace (`baseWorktree`).
 * Pre-verifies that the parent workspace has zero conflicting concurrent edits
 * since spawn before writing any bytes, records `FileTime` and `FileCheckpoints`
 * on the parent session, and cleans up the temporary worktree by default.
 */
export async function applyManagedSubagent(input: {
  readonly delivery?: Tool.Context["delivery"]
  readonly parentSessionID: string
  readonly sessionID: string
  readonly signal: AbortSignal
  readonly messageID?: string
  readonly cleanup?: boolean
  readonly sandboxPolicy?: z.input<typeof Sandbox.SandboxPolicySchema>
}): Promise<SubagentApplyReceipt> {
  input.signal.throwIfAborted()
  const { child, delegation } = await assertOwnedChildSession(input.parentSessionID, input.sessionID)
  function settledRun() {
    const run = SubagentRuntime.getManagedRun(input.parentSessionID, input.sessionID)
    if (run?.status === "running") {
      throw new Error(
        `Subagent session '${input.sessionID}' is still running; call delegate_agent with action='wait' or action='cancel' before applying its worktree.`,
      )
    }
    return run
  }
  let run = settledRun()
  if (delegation.worktreeIsolation !== true) {
    throw new Error(
      `Subagent session '${input.sessionID}' was not spawned with isolation='worktree'; shared-workspace edits are already in place.`,
    )
  }
  if (delegation.worktreeState === "discarded") {
    throw new Error(`Subagent session '${input.sessionID}' worktree was discarded and cannot be applied.`)
  }
  const worktreeDir = typeof delegation.worktreeDirectory === "string" ? delegation.worktreeDirectory.trim() : ""
  const baseWorktree =
    typeof delegation.baseWorktree === "string" && delegation.baseWorktree.trim()
      ? Filesystem.resolve(delegation.baseWorktree)
      : Filesystem.resolve(Instance.worktree)
  const baseHead =
    typeof delegation.baseHead === "string" && delegation.baseHead.trim() ? delegation.baseHead.trim() : null
  if (!worktreeDir || !fsSync.existsSync(worktreeDir)) {
    throw new Error(
      delegation.worktreeState === "applied"
        ? `Subagent session '${input.sessionID}' worktree was already applied and cleaned up.`
        : `Subagent session '${input.sessionID}' isolated worktree is missing on disk.`,
    )
  }
  if (!baseHead) {
    throw new Error(`Subagent session '${input.sessionID}' worktree is missing baseHead metadata and cannot be safely applied.`)
  }

  const baselineDigests = worktreeBaseline(delegation)
  const parentBaselineDigests = parentBaseline(delegation)

  const changes = await worktreeChanges(worktreeDir, baseHead, baselineDigests)
  const ops = changes.map(({ path: relPath, digest: worktreeDigest }) => {
    const sourceAbs = path.resolve(worktreeDir, relPath)
    const targetAbs = path.resolve(baseWorktree, relPath)
    if (
      !Filesystem.contains(worktreeDir, sourceAbs) ||
      !Filesystem.contains(baseWorktree, targetAbs) ||
      Filesystem.normalizeForCompare(targetAbs) === Filesystem.normalizeForCompare(baseWorktree)
    ) {
      throw new Error(`Refusing to apply path '${relPath}' escaping parent workspace '${baseWorktree}'.`)
    }
    if (input.sandboxPolicy) {
      Sandbox.assertFileWriteAllowed(input.sandboxPolicy, targetAbs)
    }
    return { relPath, sourceAbs, targetAbs, worktreeDigest }
  })
  const applied = worktreeVersions(changes)
  const compareToHead = ops.filter((op) => !Object.hasOwn(parentBaselineDigests, op.relPath)).map((op) => op.relPath)
  let checkpointWarning: string | undefined
  const appliedFiles: string[] = []
  const deletedFiles: string[] = []
  const shouldCleanup = input.cleanup !== false
  const conflicts = await FileTime.withLocks(
    ops.map((op) => op.targetAbs),
    async (queued) => {
      // A queued deletion can become a write, or new files can appear outside
      // the locked set. Reconcile against the entire proposed child baseline.
      if (queued) {
        run = settledRun()
        const revised = await worktreeChanges(worktreeDir, baseHead, { ...baselineDigests, ...applied })
        input.signal.throwIfAborted()
        if (revised.length) return revised.map(({ path }) => ({
          path, reason: "Isolated worktree changed while waiting to apply",
        }))
      }
      // The writer ahead of us can change a clean path while we wait for its lock.
      const changed = compareToHead.length ? (await worktreePaths(baseWorktree, baseHead, compareToHead)).paths : undefined
      const detectedConflicts: SubagentApplyConflict[] = []
      const pending: (typeof ops[number] & { parentDigest: string })[] = []
      const directories = new Set<string>()
      let physicalRoot: string | undefined
      for (const op of ops) {
        // The project itself may have been opened through a directory alias.
        physicalRoot ??= await fs.realpath(baseWorktree)
        if (!(await existingRewindDirectory(path.join(physicalRoot, op.relPath), directories))) {
          detectedConflicts.push({ path: op.relPath, reason: "An ancestor of this file is not a directory in the parent workspace" })
          continue
        }
        const current = await computeWorktreeFileDigest(op.targetAbs)
        if (current === op.worktreeDigest) continue
        // A literal Git query can list a directory's children or miss a file
        // occupying an ancestor. Neither shape can accept a leaf update.
        if (current === "<dir>" || op.worktreeDigest === "<dir>" ||
            current === "<special>" || op.worktreeDigest === "<special>") {
          detectedConflicts.push({ path: op.relPath, reason: "A directory or special entry conflicts with the file change" })
          continue
        }
        const known = Object.hasOwn(parentBaselineDigests, op.relPath)
        if (known ? current === parentBaselineDigests[op.relPath] : !changed?.has(op.relPath)) {
          pending.push({ ...op, parentDigest: current })
          continue
        }
        detectedConflicts.push({
          path: op.relPath,
          reason: current === "<deleted>"
            ? "File was concurrently deleted in parent workspace after subagent spawn"
            : known
              ? "File was concurrently modified in parent workspace after subagent spawn"
              : "File was concurrently created or modified in parent workspace after subagent spawn",
        })
      }
      // Finish the entire batch and its checkpoint once publication starts.
      input.signal.throwIfAborted()
      if (detectedConflicts.length > 0) {
        return detectedConflicts
      }

      const checkpointFiles = await commitWorktreeChanges(pending, {
        sessionID: input.parentSessionID, messageID: input.messageID, signal: input.signal,
      })
      for (const op of pending) {
        if (op.worktreeDigest === "<deleted>") deletedFiles.push(op.relPath)
        else appliedFiles.push(op.relPath)
      }
      if (input.messageID && pending.length) {
        checkpointWarning = await FileCheckpoints.recordCommitted({
          sessionID: input.parentSessionID,
          messageID: input.messageID,
          tool: "delegate_agent",
          files: checkpointFiles,
        }, pending.length)
      }
      if (ops.length) {
        updateWorktree(child.id, current => ({
          worktreeBaselineDigests: { ...worktreeBaseline(current), ...applied },
          worktreeParentBaselineDigests: { ...parentBaseline(current), ...applied },
        }))
      }
      return []
    },
    input.signal,
  )

  const status = run?.status ?? "completed"
  if (conflicts.length > 0) {
    return {
      kind: "apply_conflict",
      applied: false,
      session_id: child.id,
      status,
      applied_files: [],
      deleted_files: [],
      conflicts,
      worktree_cleaned_up: false,
      worktree_path: worktreeDir,
    }
  }

  if (shouldCleanup) {
    await removeSubagentWorktree(baseWorktree, worktreeDir, { projectID: child.projectID })
    updateWorktree(child.id, () => ({
      worktreeState: "applied" satisfies SubagentWorktreeState,
      appliedAt: Date.now(),
    }))
  }

  if (run) consumeActionResult(run, input.delivery)
  return {
    kind: "applied",
    applied: true,
    session_id: child.id,
    status,
    ...(checkpointWarning && { checkpoint_warning: checkpointWarning }),
    applied_files: appliedFiles,
    deleted_files: deletedFiles,
    conflicts: [],
    worktree_cleaned_up: shouldCleanup,
    worktree_path: shouldCleanup ? null : worktreeDir,
  }
}

const worktreeDeletionCleanupState = createInstanceState(
  () => {
    const pendingCleanups = new Set<Promise<void>>()
    const unsubscribe = Bus.subscribe(Session.Event.Deleted, (evt) => {
      const deleted = evt.properties.info
      const target = ownedSubagentWorktree(deleted)
      if (!target) return
      let reservation: ReturnType<typeof RuntimeExecutionSettlement.reserve> | undefined
      try {
        reservation = RuntimeExecutionSettlement.reserve(
          "detached_dispatch_pipeline",
          `subagent-worktree-cleanup:${deleted.id}`,
        )
      } catch (error) {
        if (error instanceof RuntimeExecutionAdmissionClosedError) {
          log.warn("skipping detached subagent worktree cleanup after runtime admission closed", {
            sessionID: deleted.id,
          })
          return
        }
        throw error
      }
      const cleanupPromise = removeSubagentWorktree(target.base, target.directory, {
        projectID: deleted.projectID,
      }).catch(error => {
        log.warn("committed manifest retains failed worktree cleanup", { sessionID: deleted.id, error: String(error) })
      }).finally(() => {
        pendingCleanups.delete(cleanupPromise)
      })
      pendingCleanups.add(cleanupPromise)
      reservation.settleWith(cleanupPromise)
    })
    return { unsubscribe, pendingCleanups }
  },
  async (state) => {
    state.unsubscribe()
    if (state.pendingCleanups.size > 0) {
      await Promise.allSettled([...state.pendingCleanups])
    }
  },
  "session-subagent-worktree-cleanup",
)

function ensureWorktreeDeletionCleanupListener(): void {
  try {
    worktreeDeletionCleanupState()
  } catch {
    // Ignore when invoked outside an active Project Instance context.
  }
}
