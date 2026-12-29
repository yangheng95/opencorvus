import { setTimeout as sleep } from "node:timers/promises"
import z from "zod"
import { ProjectDirectoryAdmission } from "@/project/directory-admission"
import path from "path"
import { directoryNamespaceMissing, withGitLock, runGit, outputText, errorText, mutateGit } from "./git-operations"
import { ProjectGitLock } from "@/worktree/git-lock"
import { Project } from "../project/project"
import fs from "fs/promises"
import {
  beforeRemovalSettlement,
  DIRECTORY_REMOVE_TIMEOUT_MS,
  DIRECTORY_REMOVE_RETRY_DELAY_MS,
  beforeBranchRemoval,
  afterPhysicalDirectoryRemoval,
} from "./lifecycle-hooks"
import { Instance } from "../project/instance"
import { occurrenceChanged, RemoveFailedError, NotGitError, RemoveInput, WorktreeDirtyError, WorktreeUnmergedError } from "./contracts"
import { Ownership } from "@/engine/ownership"
import { listRegisteredWorktrees, type RegisteredWorktreeEntry, readRegistry, findWorktreeEntry, worktreeOccurrenceID } from "./registry"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import {
  assertProjectDeletionRegistryAdmission,
  type ProjectDeletionRegistryAdmission,
} from "@/project/deletion-registry"
import { WorktreeOwnershipCriticalSection } from "@/worktree/ownership-critical-section"
import { Database } from "../storage/db"
import { findTask } from "@/engine/store"
import { proveManagedWorktreeOwnerless } from "./owners"
import { assertWorkspaceOwnership } from "@/workspace/physical-ownership"
import { fn } from "@opencorvus-ai/util/fn"
import {
  ManagedRemovalPlan,
  removeOperationID,
  parseRemoveOperationID,
  RetainedReclamationConflict,
  namespacePresentSync,
  settleExactSandboxAliases,
  assertRemovalNamespacesClear,
  assertSelectedOccurrence,
} from "./removal-identity"
import { removalPreflight } from "./removal-preflight"

export { ManagedRemovalPlan, namespacePresentSync }
export const {
  captureManagedRemovalPlan, inspectManagedRemovalSettlement, assertRemovalAuthorized, preflightManagedRemoval,
} = removalPreflight({
  ManagedRemovalPlan, Instance, Project, ProjectDirectoryAdmission, RemoveFailedError, WorktreeDirtyError,
  WorktreeUnmergedError,
  directoryNamespaceMissing, withGitLock, runGit, outputText, errorText, assertSelectedOccurrence,
  readRegistry, listRegisteredWorktrees, findWorktreeEntry, worktreeOccurrenceID,
})

export async function removeManagedProjectWorktreeDirectory(input: {
  occurrenceID?: string
  projectID?: string
  directory: string
  plan?: ManagedRemovalPlan
  workspaceID?: string
  revalidate?: (lease: ProjectGitLock.Lease) => Promise<void>
  projectDeletionAdmission?: ProjectDeletionRegistryAdmission
  releaseSandboxOwnership?: boolean
  forceDirtyDigest?: string
  forceUnmergedDigest?: string
  ownershipAcquisition?: WorktreeOwnershipCriticalSection.Acquisition
}): Promise<{
  directory: string
  removed: boolean
  proof?: "owned" | "ownerless"
  reason?: "active_owner" | "stale_snapshot" | "admission_closed"
  admissionError?: InstanceType<typeof ProjectDirectoryAdmission.ClosedError>
  receipt?: import("@opencorvus-ai/transport-protocol").ProjectWorktreeDeleteReceipt
}> {
  const projectID = input.projectID ?? Instance.project.id
  const projectOccurrence = Project.occurrence(projectID)
  const operationDirectoryKey = await ProjectDirectoryAdmission.key(input.directory)
  let occurrence: ProjectDirectoryAdmission.DirectoryOccurrence | undefined
  try {
    occurrence = await ProjectDirectoryAdmission.observeDirectory(input.directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
  const activeMutation = occurrence
    ? await ProjectDirectoryAdmission.activeOverlappingOperation(input.directory)
    : undefined
  if (activeMutation && activeMutation.kind !== "reclamation" && activeMutation.ownerObservation !== "dead_or_reused") {
    return { directory: input.directory, removed: false, proof: "owned", reason: "active_owner" }
  }
  // Recursive cleanup can time out after removing only some children.
  // Resume the durable plan even if the original directory still exists.
  const retained = await ProjectDirectoryAdmission.activeExactOperation(input.directory, "reclamation")
  const activePartial = retained && !occurrence
  let removalIdentity = input.plan ? ManagedRemovalPlan.parse(input.plan) : undefined
  if (!removalIdentity && occurrence && !retained) {
    removalIdentity = await captureManagedRemovalPlan({
      projectID,
      occurrenceID: input.occurrenceID,
      directory: input.directory,
      releaseSandboxOwnership: input.releaseSandboxOwnership === true,
    })
  } else if (!removalIdentity && retained) {
    removalIdentity = parseRemoveOperationID(
      ProjectDirectoryAdmission.domainOperationID(projectID, retained.operationID) ?? "",
    )
  }
  if (
    !removalIdentity ||
    !projectOccurrence ||
    removalIdentity.projectID !== projectID ||
    removalIdentity.projectGeneration !== projectOccurrence.generation ||
    removalIdentity.directoryKey !== operationDirectoryKey ||
    (occurrence !== undefined &&
      (removalIdentity.device !== occurrence.device ||
        removalIdentity.inode !== occurrence.inode ||
        removalIdentity.birthtimeNs !== occurrence.birthtimeNs))
  ) {
    return { directory: input.directory, removed: false, proof: "owned", reason: "stale_snapshot" }
  }
  if (
    (removalIdentity.authority.kind === "public" &&
      removalIdentity.authority.releaseSandboxOwnership !== (input.releaseSandboxOwnership === true)) ||
    (removalIdentity.authority.kind === "project_delete" && !input.projectDeletionAdmission)
  ) {
    return { directory: input.directory, removed: false, proof: "owned", reason: "stale_snapshot" }
  }
  if (removalIdentity.authority.kind === "project_delete") {
    const deletion = input.projectDeletionAdmission
    if (
      !deletion ||
      deletion.projectID !== projectID ||
      deletion.snapshot.generation !== removalIdentity.projectGeneration
    ) {
      throw new RemoveFailedError({ message: `Managed worktree Project-deletion authority is missing or changed` })
    }
    Database.use((db) => assertProjectDeletionRegistryAdmission(db, deletion))
  } else if (input.projectDeletionAdmission) {
    throw new RemoveFailedError({ message: `Public managed-worktree removal cannot use Project-deletion authority` })
  }
  if (
    retained &&
    ProjectDirectoryAdmission.domainOperationID(projectID, retained.operationID) !==
      removeOperationID(removalIdentity)
  ) {
    return { directory: input.directory, removed: false, proof: "owned", reason: "stale_snapshot" }
  }
  const immutableRemoval = removalIdentity
  const operationID =
    retained?.operationID ??
    ProjectDirectoryAdmission.scopeOperationID(projectID, removeOperationID(removalIdentity))
  let admissionError: InstanceType<typeof ProjectDirectoryAdmission.ClosedError> | undefined
  const acquired = await ProjectDirectoryAdmission.acquire({
    directory: input.directory,
    operationID,
    kind: "reclamation",
    occurrence,
    expectedDirectoryKey: operationDirectoryKey,
  }).catch((error) => {
    if (ProjectDirectoryAdmission.ClosedError.isInstance(error)) {
      admissionError = error
      return undefined
    }
    throw error
  })
  if (!acquired) {
    return {
      directory: input.directory,
      removed: false,
      proof: "owned",
      reason: "admission_closed",
      ...(admissionError ? { admissionError } : {}),
    }
  }
  if (acquired.outcome !== "acquired") throw new Error(`Managed worktree reclamation admission was not acquired`)
  const admission = acquired.token
  // A resumed operation may have partial effects even while its directory remains.
  let effectStarted = acquired.resumed
  let settled = false
  try {
    if (activePartial && !(await directoryNamespaceMissing(input.directory))) {
      throw new RetainedReclamationConflict(`Replacement appeared during retained removal: ${input.directory}`)
    }
    const outcome = await withGitLock(async (lease) => {
      const registered = await readRegistry(Instance.worktree, lease.signal)
      const primary = immutableRemoval.primaryDirectory
      const primaryIdentity = await Ownership.Worktree.observeIdentity(primary, "resolve-primary-worktree")
      const directoryIdentity = await Ownership.Worktree.observeIdentity(input.directory, "resolve-target-worktree")
      if (occurrence && !(await ProjectDirectoryAdmission.ownsCurrentOccurrence(admission, input.directory))) {
        throw occurrenceChanged(input.directory)
      }
      const managedRoot = ProjectRuntimePaths.isManagedWorktreePath(primaryIdentity.key, directoryIdentity.key)
      if (!managedRoot) {
        throw new RemoveFailedError({ message: `Refusing to remove unmanaged project worktree: ${input.directory}` })
      }
      let registeredTarget: RegisteredWorktreeEntry | undefined
      for (const entry of registered) {
        const sameTarget =
          directoryIdentity.status === "missing"
            ? (await ProjectDirectoryAdmission.key(entry.path)) === operationDirectoryKey
            : (await Ownership.Worktree.compareIdentity(
                directoryIdentity,
                entry.path,
                "compare-registered-worktree",
              )) === "same"
        if (sameTarget) {
          registeredTarget = entry
          break
        }
      }
      if (input.occurrenceID) await assertSelectedOccurrence(input.directory, registeredTarget, input.occurrenceID)
      if (
        registeredTarget &&
        (registeredTarget.branch?.replace(/^refs\/heads\//, "") !== immutableRemoval.registration.branch ||
          (await ProjectDirectoryAdmission.key(registeredTarget.path)) !==
            (await ProjectDirectoryAdmission.key(immutableRemoval.registration.directory)))
      ) {
        throw new RetainedReclamationConflict(`Git worktree registration changed during removal: ${input.directory}`)
      }
      const matchedSandboxes = immutableRemoval.matchedSandboxes.map((sandbox) => sandbox.directory)
      const sandboxAuthority = immutableRemoval.sandboxAuthority ?? undefined
      const projectDelete = immutableRemoval.authority.kind === "project_delete"
      const releaseSandboxOwnership =
        immutableRemoval.authority.kind === "public" && immutableRemoval.authority.releaseSandboxOwnership
      let staleSnapshot = false
      const result = await WorktreeOwnershipCriticalSection.remove({
        directory: directoryIdentity.key,
        acquisition: input.ownershipAcquisition,
        proveOwnerless: async () => {
          if (activePartial && !(await directoryNamespaceMissing(input.directory))) {
            throw new RetainedReclamationConflict(
              `Replacement appeared before retained owner proof: ${input.directory}`,
            )
          }
          const ownerProof = await proveManagedWorktreeOwnerless({
            projectID,
            primaryWorktreeDir: primaryIdentity.requested,
            directoryIdentity,
            skipDurableSessionAndBindings: projectDelete,
            canReleaseDeadOwner: (taskID) => {
              const task = findTask(taskID)
              return !task || (projectDelete && task.project_id === projectID && task.activity_status === "inactive")
            },
          })
          if (ownerProof.status === "owned") return WorktreeOwnershipCriticalSection.owned()
          const currentSandboxAuthority = Project.exactSandboxAuthority(projectID)
          if (JSON.stringify(currentSandboxAuthority ?? null) !== JSON.stringify(immutableRemoval.sandboxAuthority)) {
            if (activePartial)
              throw new RetainedReclamationConflict(`Sandbox authority changed during retained removal`)
            staleSnapshot = true
            return WorktreeOwnershipCriticalSection.owned()
          }
          return WorktreeOwnershipCriticalSection.ownerless(ownerProof.markerProof)
        },
        remove: async (proof) => {
          if (input.occurrenceID) await assertSelectedOccurrence(input.directory, registeredTarget, input.occurrenceID)
          if (activePartial && !(await directoryNamespaceMissing(input.directory))) {
            throw new RetainedReclamationConflict(`Replacement appeared before retained destructive effect`)
          }
          if (occurrence && !(await ProjectDirectoryAdmission.ownsCurrentOccurrence(admission, input.directory))) {
            throw new RemoveFailedError({
              message: `Worktree occurrence changed before destructive effect: ${input.directory}`,
            })
          }
          if (projectDelete) {
            Database.use((db) => assertProjectDeletionRegistryAdmission(db, input.projectDeletionAdmission!))
          }
          await removePhysical({
            verifyOccurrence: async () => {
              if (directoryIdentity.status === "present") {
                if (input.occurrenceID) await assertSelectedOccurrence(input.directory, registeredTarget, input.occurrenceID)
                await assertRemovalAuthorized({
                  primaryDirectory: immutableRemoval.primaryDirectory,
                  directory: directoryIdentity.requested,
                  branch: immutableRemoval.registration.branch,
                  commit: immutableRemoval.registration.targetCommit,
                  projectGeneration: immutableRemoval.projectGeneration,
                  occurrenceID: input.occurrenceID,
                  forceDirtyDigest: input.forceDirtyDigest,
                  forceUnmergedDigest: input.forceUnmergedDigest,
                })
              }
              lease.assertOwned()
              ProjectDirectoryAdmission.assertOwnedNow(admission)
              if (!occurrence || !(await ProjectDirectoryAdmission.ownsCurrentOccurrence(admission, input.directory)))
                throw new RetainedReclamationConflict("Worktree directory occurrence changed during physical cleanup")
              effectStarted = true
            },
            beforeRemoval: async () => {
              await input.revalidate?.(lease)
              ProjectDirectoryAdmission.assertOwnedNow(admission)
              if (occurrence && !(await ProjectDirectoryAdmission.ownsCurrentOccurrence(admission, input.directory)))
                throw new RemoveFailedError({ message: `Directory changed during revalidation: ${input.directory}` })
              assertWorkspaceOwnership({
                projectID,
                workspaceID: input.workspaceID,
                directory: input.directory,
                branch: immutableRemoval.registration.branch ?? null,
              })
              lease.assertOwned()
              if (directoryIdentity.status !== "present") effectStarted = true
            },
            directory: directoryIdentity,
            primary: primaryIdentity,
            registered: registeredTarget,
            registration: immutableRemoval.registration,
          })
          lease.assertOwned()
          await settleExactSandboxAliases(immutableRemoval, input.directory)
          if (activePartial && !(await directoryNamespaceMissing(input.directory))) {
            throw new RetainedReclamationConflict(`Replacement appeared before retained settlement`)
          }
          const preservationErrors: InstanceType<typeof Ownership.Worktree.ObservationError>[] = []
          lease.assertOwned()
          const markerCleanup = await Ownership.Worktree.settleOwnerlessProof(proof.evidence)
          if (markerCleanup.integrity.status !== "complete") preservationErrors.push(...markerCleanup.integrity.errors)
          await beforeRemovalSettlement?.(input.directory)
          lease.assertOwned()
          if (preservationErrors.length === 0) {
            try {
              if (projectDelete) {
                ProjectDirectoryAdmission.settle(admission, (db) => {
                  assertRemovalNamespacesClear(immutableRemoval, input.directory)
                  assertProjectDeletionRegistryAdmission(db, input.projectDeletionAdmission!)
                })
              } else if (releaseSandboxOwnership && matchedSandboxes.length > 0) {
                if (!sandboxAuthority) throw new Error(`Project sandbox authority disappeared: ${projectID}`)
                Project.removeExactSandboxesWithAdmission({
                  id: projectID,
                  directories: matchedSandboxes,
                  expected: sandboxAuthority,
                  admission,
                  assertFilesystemSettlement: () => assertRemovalNamespacesClear(immutableRemoval, input.directory),
                })
              } else {
                ProjectDirectoryAdmission.settle(admission, () =>
                  assertRemovalNamespacesClear(immutableRemoval, input.directory),
                )
              }
              settled = true
            } catch (error) {
              if (error instanceof RetainedReclamationConflict) throw error
              preservationErrors.push(
                Ownership.observationFailure({
                  operation: "release-project-sandbox",
                  code: "SANDBOX_RELEASE_FAILED",
                  scope: "worktree-cleanup",
                  diagnosticPath: input.directory,
                  cause: error,
                  message: "Worktree was removed but cleanup remains preserved",
                }),
              )
            }
          }
          return preservationErrors
        },
      })
      if (result.status === "owned") {
        if (!effectStarted) ProjectDirectoryAdmission.settle(admission, () => undefined)
        return {
          directory: input.directory,
          removed: false,
          proof: "owned" as const,
          reason: staleSnapshot ? ("stale_snapshot" as const) : ("active_owner" as const),
        }
      }
      return {
        directory: input.directory,
        removed: true,
        proof: "ownerless" as const,
        receipt: result.value.length
          ? {
              ok: true as const,
              status: "removed_with_preservation" as const,
              preservations: result.value.map((preservation) => ({
                operation: preservation.data.operation,
                code: preservation.data.code,
                scope: "worktree-cleanup" as const,
                message: preservation.data.message,
              })),
            }
          : { ok: true as const, status: "removed" as const },
      }
    })
    return outcome
  } catch (error) {
    if (!effectStarted && !settled) ProjectDirectoryAdmission.settle(admission, () => undefined)
    if (error instanceof RetainedReclamationConflict) {
      return { directory: input.directory, removed: false, proof: "owned", reason: "stale_snapshot" }
    }
    throw error
  }
}

// An outstanding rm must settle before the lease can be released.
export async function removeDirectoryWithinDeadline(
  remove: () => Promise<void>,
  signal: AbortSignal,
  timeoutMs = DIRECTORY_REMOVE_TIMEOUT_MS,
) {
  const deadline = performance.now() + timeoutMs
  for (;;) {
    signal.throwIfAborted()
    try {
      return await remove()
    } catch (cause) {
      if (WorktreeDirtyError.isInstance(cause) || WorktreeUnmergedError.isInstance(cause)) throw cause
      const code = (cause as NodeJS.ErrnoException).code
      if (
        !code ||
        !["EBUSY", "EMFILE", "ENFILE", "ENOTEMPTY", "EPERM"].includes(code) ||
        deadline - performance.now() <= DIRECTORY_REMOVE_RETRY_DELAY_MS
      ) {
        throw new RemoveFailedError({ message: "Worktree directory cleanup failed: " + String(cause) })
      }
      await sleep(DIRECTORY_REMOVE_RETRY_DELAY_MS, undefined, { signal })
      if (performance.now() >= deadline) throw new RemoveFailedError({ message: "Worktree cleanup deadline exceeded" })
    }
  }
}

async function removePhysical(input: {
  beforeRemoval(): Promise<void>
  verifyOccurrence(): Promise<void>
  directory: Ownership.StrictIdentity
  primary: Ownership.StrictIdentity
  registered?: RegisteredWorktreeEntry
  registration: ManagedRemovalPlan["registration"]
}): Promise<void> {
  if (!Project.isGitRepo(Instance.directory)) {
    throw new NotGitError({ message: "Worktrees are only supported for git projects" })
  }

  if (
    (await Ownership.Worktree.compareIdentity(input.primary, input.directory.requested, "compare-primary-target")) ===
    "same"
  ) {
    throw new RemoveFailedError({ message: "Cannot remove the primary workspace" })
  }

  const clean = async (target: string) => {
    const lease = ProjectGitLock.requireOwned()
    await removeDirectoryWithinDeadline(async () => {
      lease.assertOwned()
      await input.verifyOccurrence()
      lease.assertOwned()
      await fs.rm(target, { recursive: true, force: true, maxRetries: 0 })
    }, lease.signal)
  }

  const stop = async (target: string) => {
    await mutateGit(["fsmonitor--daemon", "stop"], { cwd: target, timeoutProfile: "fast" })
  }

  return withGitLock(async (lease) => {
    const entry = input.registered
    const registry = await readRegistry(input.primary.requested, lease.signal)
    const current = await findWorktreeEntry(registry, input.registration.directory)
    if (
      current?.branch !== entry?.branch ||
      current?.locked ||
      (current && current.head !== input.registration.targetCommit)
    ) {
      throw new RemoveFailedError({ message: "Worktree registration or commit changed before removal" })
    }
    await input.beforeRemoval()

    const settleBranch = async () => {
      const branch = input.registration.branch
      if (!branch) return
      const exists = await runGit(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], {
        cwd: input.primary.requested,
        timeoutProfile: "fast",
      })
      if (exists.exitCode === 1) return
      if (exists.exitCode !== 0) {
        throw new RemoveFailedError({
          message: errorText(exists) || `Failed to inspect worktree branch ${branch}`,
        })
      }
      const current = await runGit(["rev-parse", "--verify", `refs/heads/${branch}^{commit}`], {
        cwd: input.primary.requested,
        timeoutProfile: "fast",
      })
      if (current.exitCode !== 0) {
        throw new RemoveFailedError({
          message: errorText(current) || `Failed to resolve worktree branch ${branch}`,
        })
      }
      const currentTarget = outputText(current.stdout).trim()
      if (currentTarget !== input.registration.targetCommit) {
        throw new RemoveFailedError({
          message:
            `Refusing to delete replaced worktree branch ${branch}: expected ` +
            `${input.registration.targetCommit}, observed ${currentTarget}`,
        })
      }
      await beforeBranchRemoval?.({ branch, targetCommit: input.registration.targetCommit })
      const active = await readRegistry(input.primary.requested, lease.signal)
      if (active.some((item) => item.branch === branch)) {
        throw new RemoveFailedError({ message: `Worktree branch is still registered: ${branch}` })
      }
      const deleted = await mutateGit(["update-ref", "-d", `refs/heads/${branch}`, input.registration.targetCommit], {
        cwd: input.primary.requested,
        timeoutProfile: "fast",
      })
      if (deleted.exitCode !== 0) {
        throw new RemoveFailedError({ message: errorText(deleted) || "Failed to delete worktree branch" })
      }
    }

    if (!entry?.path) {
      if (input.directory.status === "present") {
        await stop(input.directory.requested)
        ProjectGitLock.requireOwned()
        await clean(input.directory.requested)
        await afterPhysicalDirectoryRemoval?.(input.directory.requested)
      }
      await settleBranch()
      return
    }

    if (input.directory.status === "present") {
      await stop(entry.path)
      ProjectGitLock.requireOwned()
      await clean(entry.path)
      await afterPhysicalDirectoryRemoval?.(entry.path)
    }
    // Only retire this registration. A repository-wide prune could consume
    // another Workspace's retained registration during its recovery.
    if (namespacePresentSync(entry.path))
      throw new RetainedReclamationConflict(`Replacement appeared before registry cleanup: ${entry.path}`)
    const pruned = await mutateGit(["worktree", "remove", "--force", entry.path], {
      cwd: input.primary.requested,
      timeoutProfile: "default",
    })
    if (pruned.exitCode !== 0) {
      throw new RemoveFailedError({
        message: `Failed to retire git worktree registration for ${entry.path}: ${errorText(pruned)}`,
      })
    }
    const next = await readRegistry(input.primary.requested, lease.signal)
    if (next.some((candidate) => Project.samePath(candidate.path, entry.path))) {
      throw new RemoveFailedError({ message: `Git worktree registry still lists ${entry.path} after removal` })
    }

    await settleBranch()

    return
  })
}

export async function removeWithAcquisition(
  input: z.infer<typeof RemoveInput>,
  ownershipAcquisition?: WorktreeOwnershipCriticalSection.Acquisition,
) {
  const result = await removeManagedProjectWorktreeDirectory({
    projectID: Instance.project.id,
    directory: input.directory,
    occurrenceID: input.occurrenceID,
    releaseSandboxOwnership: true,
    forceDirtyDigest: input.forceDirtyDigest,
    forceUnmergedDigest: input.forceUnmergedDigest,
    ownershipAcquisition,
  })
  if (!result.removed) {
    if (result.reason === "stale_snapshot") throw occurrenceChanged(input.directory)
    if (result.reason === "admission_closed") {
      if (result.admissionError) throw result.admissionError
      throw new RemoveFailedError({ message: `Worktree removal admission is closed: ${input.directory}` })
    }
    throw new RemoveFailedError({ message: `Worktree is actively owned: ${input.directory}` })
  }
  return true
}

export const remove = fn(RemoveInput, (input) => removeWithAcquisition(input))
