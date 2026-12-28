import { Info, CreateFailedError, RemoveFailedError, WorktreeUnmergedError, occurrenceChanged } from "./contracts"
import { inspectWorktreeBranchMergeState, worktreeUnmergedDigest } from "./branch-merge-state"
import { WorktreeOwnershipCriticalSection } from "@/worktree/ownership-critical-section"
import { Instance } from "../project/instance"
import { Project } from "../project/project"
import { exists, runGit, outputText, mutateGit, errorText } from "./git-operations"
import { readRegistry, findWorktreeEntry, worktreeOccurrenceID } from "./registry"
import { GitObjectIDSchema } from "../util/git-object-id"
import path from "path"
import { inspectBlockedMergeWorktree } from "./merge"
import { removeWithAcquisition, namespacePresentSync } from "./removal"
import { WorktreeReadiness } from "./readiness"
import { assertWorkspaceOwnership } from "@/workspace/physical-ownership"
import { ProjectDirectoryAdmission } from "@/project/directory-admission"
import { Database } from "../storage/db"
import { ProjectTable } from "../project/project.sql"
import { SessionTable } from "@/session/session.sql"
import { sessionNotDeletedSql } from "@/session/retention-predicate"

export async function retireMissingManagedWorktree(input: {
  directory: string
  branch: string
  requireMerged: boolean
  enforceUnmergedGuard?: boolean
  forceUnmergedDigest?: string
  expectedOccurrenceID?: string
  signal?: AbortSignal
}): Promise<void> {
  const { directory, branch, requireMerged, enforceUnmergedGuard, forceUnmergedDigest, expectedOccurrenceID, signal } = input
  const ref = `refs/heads/${branch}`
  const options = { cwd: Instance.worktree, timeoutProfile: "fast" as const, abort: signal }
  const preserve = (reason: string) =>
    requireMerged
      ? new CreateFailedError({
          message: `Worktree reclaim preserved ${branch} at ${directory}: ${reason}`,
        })
      : new RemoveFailedError({
          message: `Worktree removal preserved ${branch} at ${directory}: ${reason}`,
        })

  if (namespacePresentSync(directory)) throw preserve("directory reappeared")
  const entries = await readRegistry(Instance.worktree, signal)
  const primary = entries[0]
  const registration = await findWorktreeEntry(entries, directory)
  const tip = await runGit(["rev-parse", "--verify", `${ref}^{commit}`], options)
  const commit = outputText(tip.stdout)
  if (!primary?.branch || !primary.head || tip.exitCode !== 0 || !GitObjectIDSchema.safeParse(commit).success) {
    throw preserve("commit identity unavailable")
  }
  if (
    registration?.branch !== branch ||
    registration.head !== commit ||
    registration.locked ||
    entries.some((entry) => entry !== registration && entry.branch === branch)
  ) {
    throw preserve("exclusive Git registration cannot be proven")
  }
  // A missing directory has no live inode to authorize removal. Require both
  // the exact prunable registration and this Project generation's creation receipt.
  const missingOccurrenceID = registration.prunable
    ? await WorktreeReadiness.missingBranchOccurrenceID(directory, branch)
    : undefined
  if (!missingOccurrenceID) {
    throw preserve("missing worktree ownership cannot be proven")
  }
  if (expectedOccurrenceID && missingOccurrenceID !== expectedOccurrenceID) {
    throw occurrenceChanged(directory)
  }
  if (requireMerged || enforceUnmergedGuard) {
    const mergeState = await inspectWorktreeBranchMergeState({
      primaryDirectory: Instance.worktree,
      branch,
      commit,
      entries,
      signal,
    })
    if (mergeState.status === "unavailable") throw preserve(mergeState.reason)
    if (mergeState.status === "unmerged") {
      if (requireMerged) throw preserve("unmerged commits")
      const digest = worktreeUnmergedDigest(missingOccurrenceID, mergeState.branch, mergeState.commit)
      if (forceUnmergedDigest !== digest) {
        throw new WorktreeUnmergedError({
          directory,
          branch: mergeState.branch,
          commit: mergeState.commit,
          primaryBranch: mergeState.primaryBranch,
          forceUnmergedDigest: digest,
          message:
            `Refusing to remove worktree branch ${mergeState.branch} (${mergeState.commit.slice(0, 12)}) with commits not merged into ${mergeState.primaryBranch}. ` +
            `Merge the branch first or confirm deletion with forceUnmergedDigest=${digest}.`,
        })
      }
    }
  }
  const assertUnclaimed = () => {
    assertNoExternalDurableDirectoryOwner(directory, Instance.project.id)
    assertWorkspaceOwnership({ projectID: Instance.project.id, directory, branch })
    if (namespacePresentSync(directory)) throw preserve("directory reappeared")
  }
  assertUnclaimed()
  const removed = await mutateGit(["worktree", "remove", "--force", directory], options)
  if (removed.exitCode !== 0) throw preserve(errorText(removed))
  if ((await readRegistry(Instance.worktree)).some((entry) => entry.branch === branch)) {
    throw preserve("branch became registered during removal")
  }
  assertUnclaimed()
  const deleted = await mutateGit(["update-ref", "-d", ref, commit], { cwd: Instance.worktree, timeoutProfile: "fast" })
  if (deleted.exitCode !== 0) throw preserve(errorText(deleted))
  await Project.removeSandbox(Instance.project.id, directory)
}

/** Remove a leftover worktree directory and its branch ref so the same
 *  `name` can be reused. Called only when the caller explicitly passed a
 *  `base` name — i.e. asked for a deterministic physical path. Any
 *  failure throws; we do NOT silently fall back to a randomized suffix
 *  because that rotation is exactly what silently breaks prompt-cache
 *  continuity across retries (new path → new system-prompt bytes → new
 *  1h system cache). Surfacing a hard error here is the contract: the
 *  operator sees that reclaim failed and can intervene. */
export async function reclaimInfo(
  info: Info,
  ownershipAcquisition: WorktreeOwnershipCriticalSection.Acquisition,
  signal?: AbortSignal,
): Promise<Info> {
  const { branch, directory } = info
  const ref = `refs/heads/${branch}`
  const options = { cwd: Instance.worktree, timeoutProfile: "fast" as const, abort: signal }
  const present = await exists(directory)
  const probe = await runGit(["show-ref", "--verify", "--quiet", ref], options)
  if (probe.exitCode === 1 && !present) return info
  const preserve = (reason: string) =>
    new CreateFailedError({
      message: `Worktree reclaim preserved ${branch} at ${directory}: ${reason}`,
    })
  if (probe.exitCode !== 0) throw preserve("branch identity unavailable")
  if (!present) {
    await retireMissingManagedWorktree({ directory, branch, requireMerged: true, signal })
    return info
  }
  const entries = await readRegistry(Instance.worktree, signal)
  const primary = entries[0]
  const registration = await findWorktreeEntry(entries, directory)
  const mergeState = await inspectWorktreeBranchMergeState({
    primaryDirectory: Instance.worktree,
    branch,
    entries,
    signal,
  })
  if (!primary?.branch || mergeState.status === "unavailable") {
    throw preserve(mergeState.status === "unavailable" ? mergeState.reason : "commit identity unavailable")
  }
  if (mergeState.status === "unmerged") throw preserve("unmerged commits")
  const commit = mergeState.commit
  if (
    registration?.branch !== branch ||
    registration.head !== commit ||
    registration.locked ||
    entries.some((entry) => entry !== registration && entry.branch === branch)
  )
    throw preserve("exclusive Git registration cannot be proven")
  if (registration.prunable || !(await exists(path.join(directory, ".git"))))
    throw preserve("worktree linkage cannot be verified")
  const state = await inspectBlockedMergeWorktree(directory)
  if (state.mergeHead || state.dirtyPaths.length) throw preserve("worktree has local changes")
  signal?.throwIfAborted()
  await removeWithAcquisition({ directory, occurrenceID: await worktreeOccurrenceID(directory, branch) }, ownershipAcquisition)
  return info
}

export function hasExternalDurableDirectoryOwner(directory: string, allowProjectSandboxID?: string): boolean {
  const key = ProjectDirectoryAdmission.keySync(directory)
  return Database.use((db) => {
    for (const row of db.select({ id: ProjectTable.id, sandboxes: ProjectTable.sandboxes }).from(ProjectTable).all()) {
      if (allowProjectSandboxID && row.id === allowProjectSandboxID) continue
      if (row.sandboxes.some((sandbox) => ProjectDirectoryAdmission.keySync(sandbox) === key)) return true
    }
    for (const row of db
      .select({ directory: SessionTable.directory })
      .from(SessionTable)
      .where(sessionNotDeletedSql(SessionTable.id))
      .all()) {
      if (ProjectDirectoryAdmission.keySync(row.directory) === key) return true
    }
    return false
  })
}

function assertNoExternalDurableDirectoryOwner(directory: string, allowProjectSandboxID?: string) {
  const key = ProjectDirectoryAdmission.keySync(directory)
  Database.use((db) => {
    for (const row of db.select({ id: ProjectTable.id, sandboxes: ProjectTable.sandboxes }).from(ProjectTable).all()) {
      if (allowProjectSandboxID && row.id === allowProjectSandboxID) continue
      if (row.sandboxes.some((sandbox) => ProjectDirectoryAdmission.keySync(sandbox) === key))
        throw new RemoveFailedError({ message: `Durable sandbox owns ${directory}` })
    }
    for (const row of db
      .select({ directory: SessionTable.directory })
      .from(SessionTable)
      .where(sessionNotDeletedSql(SessionTable.id))
      .all()) {
      if (ProjectDirectoryAdmission.keySync(row.directory) === key)
        throw new RemoveFailedError({ message: `Durable Session owns ${directory}` })
    }
  })
}

export function assertNoDurableDirectoryOwner(directory: string) {
  assertNoExternalDurableDirectoryOwner(directory)
}
