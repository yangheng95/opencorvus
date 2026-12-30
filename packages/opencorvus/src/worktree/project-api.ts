import { Instance } from "../project/instance"
import { occurrenceChanged, ProjectWorktreeInfo, NotGitError, RemoveFailedError, RemoveInput, ResetInput } from "./contracts"
import { Project } from "../project/project"
import { listRegisteredWorktrees, worktreeOccurrenceID } from "./registry"
import { canonical, outputText, runGit, withGitLock } from "./git-operations"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import path from "path"
import { SessionPromptState } from "@/session/prompt/state"
import { fn } from "@opencorvus-ai/util/fn"
import { NotFoundError } from "../storage/db"
import { Ownership } from "@/engine/ownership"
import { listProjectWorktreeOwnerDirectories, proveManagedWorktreeOwnerless } from "./owners"
import { removeManagedProjectWorktreeDirectory } from "./removal"
import { reset } from "./reset"
import { WorktreeReadiness } from "./readiness"
import { hasExternalDurableDirectoryOwner, retireMissingManagedWorktree } from "./reclaim"
import { WorktreeOwnershipCriticalSection } from "./ownership-critical-section"
import { assertWorkspaceOwnership } from "@/workspace/physical-ownership"

type ProjectWorktreeRecord = {
  info: ProjectWorktreeInfo
  locked: boolean
  hasOwnedPrompt: boolean
  missing: boolean
}

async function listProjectWorktreeRecords(): Promise<ProjectWorktreeRecord[]> {
  if (!Project.isGitRepo(Instance.directory)) {
    throw new NotGitError({ message: "Worktrees are only supported for git projects" })
  }

  const parsed = await listRegisteredWorktrees(Instance.worktree)
  const primaryEntry = parsed[0]
  if (!primaryEntry?.path) {
    throw new RemoveFailedError({ message: "Primary worktree not found" })
  }
  const primaryKey = await canonical(primaryEntry.path)
  let ownerDirectories: ReturnType<typeof listProjectWorktreeOwnerDirectories> | undefined
  const out: ProjectWorktreeRecord[] = []
  for (const entry of parsed) {
    const key = await canonical(entry.path)
    const isPrimary = key === primaryKey
    const managed = ProjectRuntimePaths.isManagedWorktreePath(primaryKey, key)
    if (!isPrimary && !managed) continue
    const missing = entry.prunable === true
    const normalizedBranch = entry.branch?.replace(/^refs\/heads\//, "")
    const missingOccurrenceID =
      missing && managed && normalizedBranch
        ? await WorktreeReadiness.missingBranchOccurrenceID(entry.path, normalizedBranch)
        : undefined
    if (missing && !missingOccurrenceID) {
      continue
    }
    const status = isPrimary ? "primary" : "managed"
    const locked = entry.locked === true
    const hasOwnedPrompt = managed && SessionPromptState.hasOwnedPromptInDirectory(entry.path)
    let removable = false
    if (managed && !locked && !hasOwnedPrompt) {
      let workspaceUnowned = true
      try {
        assertWorkspaceOwnership({ projectID: Instance.project.id, directory: entry.path, branch: normalizedBranch ?? null })
      } catch {
        workspaceUnowned = false
      }
      if (!workspaceUnowned) {
        removable = false
      } else if (missing) {
        removable = !hasExternalDurableDirectoryOwner(entry.path, Instance.project.id)
      } else {
        ownerDirectories ??= listProjectWorktreeOwnerDirectories({
          projectID: Instance.project.id,
          primaryWorktreeDir: primaryEntry.path,
        })
        try {
          const directoryIdentity = await Ownership.Worktree.observeIdentity(
            entry.path,
            "inspect-project-worktree-owner",
          )
          const proof = await proveManagedWorktreeOwnerless({
            projectID: Instance.project.id,
            primaryWorktreeDir: primaryEntry.path,
            directoryIdentity,
            ownerDirectories,
            operations: {
              session: "inspect-project-worktree-session-owner",
              processBinding: "inspect-project-worktree-process-binding-owner",
            },
          })
          removable = proof.status === "ownerless"
        } catch (error) {
          if (!Ownership.Worktree.ObservationError.isInstance(error)) throw error
          removable = false
        }
      }
    }
    out.push({
      info: ProjectWorktreeInfo.parse({
        name: path.basename(entry.path),
        occurrenceID: missingOccurrenceID ?? (await worktreeOccurrenceID(entry.path, entry.branch)),
        branch: entry.branch,
        directory: entry.path,
        status,
        removable,
      }),
      locked,
      hasOwnedPrompt,
      missing,
    })
  }
  return out
}

export async function listProjectWorktrees(): Promise<ProjectWorktreeInfo[]> {
  return (await listProjectWorktreeRecords()).map((record) => record.info)
}

export const removeProjectWorktree = fn(RemoveInput, async (input) => {
  const directory = await canonical(input.directory)
  let target: ProjectWorktreeRecord | undefined
  for (const record of await listProjectWorktreeRecords()) {
    if ((await canonical(record.info.directory)) === directory) {
      // A replacement can itself be locked or owned. Report the stale
      // selection before eligibility, then prove it again under Git admission.
      if (record.info.occurrenceID !== input.occurrenceID) throw occurrenceChanged(input.directory)
      if (record.info.status !== "managed") break
      target = record
      break
    }
  }
  if (!target) {
    throw new NotFoundError({ message: `Project worktree not found: ${input.directory}` })
  }
  if (target.locked) {
    throw new RemoveFailedError({ message: `Worktree is locked: ${target.info.directory}` })
  }
  if (target.hasOwnedPrompt) {
    throw new RemoveFailedError({ message: `Worktree is actively owned: ${target.info.directory}` })
  }
  if (target.missing) {
    const branch = target.info.branch?.replace(/^refs\/heads\//, "")
    if (!branch) {
      throw new RemoveFailedError({ message: `Missing worktree branch identity unavailable: ${target.info.directory}` })
    }
    const ownership = WorktreeOwnershipCriticalSection.acquire(target.info.directory)
    try {
      await withGitLock(() =>
        retireMissingManagedWorktree({
          directory: target.info.directory,
          branch,
          requireMerged: false,
          enforceUnmergedGuard: true,
          forceUnmergedDigest: input.forceUnmergedDigest,
          expectedOccurrenceID: input.occurrenceID,
        }),
      )
    } finally {
      ownership[Symbol.dispose]()
    }
    return { target: target.info, receipt: { ok: true as const, status: "removed" as const } }
  }
  const result = await removeManagedProjectWorktreeDirectory({
    projectID: Instance.project.id,
    directory: target.info.directory,
    occurrenceID: input.occurrenceID,
    releaseSandboxOwnership: true,
    forceDirtyDigest: input.forceDirtyDigest,
    forceUnmergedDigest: input.forceUnmergedDigest,
  })
  if (!result.removed) {
    if (result.reason === "stale_snapshot") throw occurrenceChanged(target.info.directory)
    if (result.reason === "admission_closed") {
      if (result.admissionError) throw result.admissionError
      throw new RemoveFailedError({ message: `Worktree removal admission is closed: ${target.info.directory}` })
    }
    throw new RemoveFailedError({ message: `Worktree is actively owned: ${target.info.directory}` })
  }
  return { target: target.info, receipt: result.receipt }
})

export const resetProjectWorktree = fn(ResetInput, async (input) => {
  const directory = await canonical(input.directory)
  let target: ProjectWorktreeInfo | undefined
  for (const record of await listProjectWorktreeRecords()) {
    if (record.info.status !== "managed" || record.locked || record.hasOwnedPrompt || record.missing) continue
    if ((await canonical(record.info.directory)) === directory) {
      target = record.info
      break
    }
  }
  if (!target) {
    throw new NotFoundError({ message: `Project worktree not found: ${input.directory}` })
  }
  await reset({ directory: input.directory, baseRef: input.baseRef, operationID: input.operationID })
  return target
})

export async function inspectSourceSnapshot(
  directory: string,
  signal?: AbortSignal,
): Promise<{ commit?: string; dirty?: boolean }> {
  const head = await runGit(["rev-parse", "--verify", "HEAD"], {
    cwd: directory,
    abort: signal,
    timeoutProfile: "fast",
  })
  const commit = head.exitCode === 0 ? outputText(head.stdout) || undefined : undefined
  const status = await runGit(["status", "--porcelain"], {
    cwd: directory,
    abort: signal,
    timeoutProfile: "fast",
  })
  const dirty = status.exitCode === 0 ? outputText(status.stdout).length > 0 : undefined
  return { commit, dirty }
}

export { TestHooks } from "./lifecycle-hooks"
export {
  Info,
  StartupOutcomeUnknownError,
  assertReady,
  ProjectWorktreeInfo,
  CreatedInfo,
  WorktreeOccurrenceChangedError,
  WorktreeDirtyError,
  WorktreeUnmergedError,
  CreateInput,
  RemoveInput,
  NotGitError,
  StartCommandFailedError,
  RemoveFailedError,
  ResetFailedError,
} from "./contracts"
export { directoryNamespaceMissing, withGitLock, worktreesRoot } from "./git-operations"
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
  assertRemovalAuthorized,
  preflightManagedRemoval,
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
export { mergeSafely } from "./merge"
export { assertNoDurableDirectoryOwner, retireMissingManagedWorktreeForProjectDeletion } from "./reclaim"
export { reset } from "./reset"
export { create } from "./create"