import { Instance } from "../project/instance"
import { occurrenceChanged, ProjectWorktreeInfo, NotGitError, RemoveFailedError, RemoveInput, ResetInput } from "./contracts"
import { Project } from "../project/project"
import { listRegisteredWorktrees, worktreeOccurrenceID } from "./registry"
import { canonical } from "./git-operations"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import path from "path"
import { SessionPromptState } from "@/session/prompt/state"
import { fn } from "@opencorvus-ai/util/fn"
import { NotFoundError } from "../storage/db"
import { removeManagedProjectWorktreeDirectory } from "./removal"
import { reset } from "./reset"

export async function listProjectWorktrees(): Promise<ProjectWorktreeInfo[]> {
  if (!Project.isGitRepo(Instance.directory)) {
    throw new NotGitError({ message: "Worktrees are only supported for git projects" })
  }

  const parsed = await listRegisteredWorktrees(Instance.worktree)
  const primaryEntry = parsed[0]
  if (!primaryEntry?.path) {
    throw new RemoveFailedError({ message: "Primary worktree not found" })
  }
  const primaryKey = await canonical(primaryEntry.path)
  const out: ProjectWorktreeInfo[] = []
  for (const entry of parsed) {
    const key = await canonical(entry.path)
    const isPrimary = key === primaryKey
    const owned = ProjectRuntimePaths.isManagedWorktreePath(primaryKey, key)
    if (!isPrimary && !owned) continue
    if (entry.prunable) continue
    const status = isPrimary ? "primary" : "managed"
    out.push(
      ProjectWorktreeInfo.parse({
        name: path.basename(entry.path),
        occurrenceID: await worktreeOccurrenceID(entry.path, entry.branch),
        branch: entry.branch,
        directory: entry.path,
        status,
        removable: owned && entry.locked !== true && !SessionPromptState.hasOwnedPromptInDirectory(entry.path),
      }),
    )
  }
  return out
}

export const removeProjectWorktree = fn(RemoveInput, async (input) => {
  const directory = await canonical(input.directory)
  let target: ProjectWorktreeInfo | undefined
  for (const entry of await listProjectWorktrees()) {
    if ((await canonical(entry.directory)) === directory) {
      // A replacement can itself be locked or owned. Report the stale
      // selection before eligibility, then prove it again under Git admission.
      if (entry.occurrenceID !== input.occurrenceID) throw occurrenceChanged(input.directory)
      if (!entry.removable) break
      target = entry
      break
    }
  }
  if (!target) {
    throw new NotFoundError({ message: `Project worktree not found: ${input.directory}` })
  }
  const result = await removeManagedProjectWorktreeDirectory({
    projectID: Instance.project.id,
    directory: target.directory,
    occurrenceID: input.occurrenceID,
    releaseSandboxOwnership: true,
  })
  if (!result.removed) {
    throw new RemoveFailedError({ message: `Worktree is actively owned: ${target.directory}` })
  }
  return { target, receipt: result.receipt }
})

export const resetProjectWorktree = fn(ResetInput, async (input) => {
  const directory = await canonical(input.directory)
  let target: ProjectWorktreeInfo | undefined
  for (const entry of await listProjectWorktrees()) {
    if (!entry.removable) continue
    if ((await canonical(entry.directory)) === directory) {
      target = entry
      break
    }
  }
  if (!target) {
    throw new NotFoundError({ message: `Project worktree not found: ${input.directory}` })
  }
  await reset({ directory: input.directory, baseRef: input.baseRef, operationID: input.operationID })
  return target
})

export { TestHooks } from "./lifecycle-hooks"
export {
  Event,
  MergeFailedError,
  type MergeOutcome,
  MergeConflictError,
  Info,
  StartupOutcomeUnknownError,
  assertReady,
  ProjectWorktreeInfo,
  CreatedInfo,
  WorktreeOccurrenceChangedError,
  CreateInput,
  RemoveInput,
  ResetInput,
  NotGitError,
  NameGenerationFailedError,
  CreateFailedError,
  StartCommandFailedError,
  RemoveFailedError,
  ResetFailedError,
} from "./contracts"
export { withGitLock, worktreesRoot } from "./git-operations"
export {
  type RegisteredWorktreeEntry,
  readRegistry,
  listRegisteredWorktrees,
  isManagedWorktreeDirectory,
} from "./registry"
export { isValid, recoverRecorded } from "./recovery"
export { NamedPlan, planNamed } from "./plan"
export {
  ManagedRemovalPlan,
  captureManagedRemovalPlan,
  inspectManagedRemovalSettlement,
  removeManagedProjectWorktreeDirectory,
  remove,
} from "./removal"
export {
  withSandboxAdmission,
  renewManagedWorktreeOwner,
  releaseManagedWorktreeSessionOwner,
  releaseManagedWorktreeTaskOwners,
  reconcileOrphanWorktreeOwners,
} from "./owners"
export { mergeWithMerge, mergeSafely } from "./merge"
export { assertNoDurableDirectoryOwner } from "./reclaim"
export { recoverAbandonedResets, reset } from "./reset"
export { create } from "./create"