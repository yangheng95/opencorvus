import { Info, CreateFailedError, RemoveFailedError } from "./contracts"
import { WorktreeOwnershipCriticalSection } from "@/worktree/ownership-critical-section"
import { Instance } from "../project/instance"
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
  const entries = await readRegistry(Instance.worktree, signal)
  const primary = entries[0]
  const registration = await findWorktreeEntry(entries, directory)
  const tip = await runGit(["rev-parse", "--verify", `${ref}^{commit}`], options)
  const commit = outputText(tip.stdout)
  if (!primary?.branch || !primary.head || tip.exitCode !== 0 || !GitObjectIDSchema.safeParse(commit).success)
    throw preserve("commit identity unavailable")
  const merged = await runGit(["merge-base", "--is-ancestor", commit, primary.head], options)
  if (merged.exitCode !== 0) throw preserve(merged.exitCode === 1 ? "unmerged commits" : "ancestry unavailable")
  if (
    registration?.branch !== branch ||
    registration.head !== commit ||
    registration.locked ||
    entries.some((entry) => entry !== registration && entry.branch === branch)
  )
    throw preserve("exclusive Git registration cannot be proven")
  if (present) {
    if (registration.prunable || !(await exists(path.join(directory, ".git"))))
      throw preserve("worktree linkage cannot be verified")
    const state = await inspectBlockedMergeWorktree(directory)
    if (state.mergeHead || state.dirtyPaths.length) throw preserve("worktree has local changes")
    signal?.throwIfAborted()
    await removeWithAcquisition({ directory, occurrenceID: await worktreeOccurrenceID(directory, branch) }, ownershipAcquisition)
    return info
  }

  // A missing directory has no live inode to authorize removal. Require both
  // the exact prunable registration and this Project generation's creation receipt.
  if (!registration.prunable || !(await WorktreeReadiness.ownsMissingBranch(directory, branch)))
    throw preserve("missing worktree ownership cannot be proven")
  const assertUnclaimed = () => {
    assertNoDurableDirectoryOwner(directory)
    assertWorkspaceOwnership({ projectID: Instance.project.id, directory, branch })
    if (namespacePresentSync(directory)) throw preserve("directory reappeared")
  }
  assertUnclaimed()
  const removed = await mutateGit(["worktree", "remove", "--force", directory], options)
  if (removed.exitCode !== 0) throw preserve(errorText(removed))
  if ((await readRegistry(Instance.worktree)).some((entry) => entry.branch === branch))
    throw preserve("branch became registered during removal")
  assertUnclaimed()
  const deleted = await mutateGit(["update-ref", "-d", ref, commit], { cwd: Instance.worktree, timeoutProfile: "fast" })
  if (deleted.exitCode !== 0) throw preserve(errorText(deleted))
  return info
}

export function assertNoDurableDirectoryOwner(directory: string) {
  const key = ProjectDirectoryAdmission.keySync(directory)
  Database.use((db) => {
    for (const row of db.select({ sandboxes: ProjectTable.sandboxes }).from(ProjectTable).all()) {
      if (row.sandboxes.some((sandbox) => ProjectDirectoryAdmission.keySync(sandbox) === key))
        throw new RemoveFailedError({ message: `Durable sandbox owns ${directory}` })
    }
    for (const row of db.select({ directory: SessionTable.directory }).from(SessionTable).all()) {
      if (ProjectDirectoryAdmission.keySync(row.directory) === key)
        throw new RemoveFailedError({ message: `Durable Session owns ${directory}` })
    }
  })
}
