import { setTimeout as sleep } from "node:timers/promises"
import z from "zod"
import { ProjectDirectoryAdmission } from "@/project/directory-admission"
import fsSync, { type BigIntStats } from "node:fs"
import { createHash } from "node:crypto"
import path from "path"
import { directoryNamespaceMissing, withGitLock, runGit, outputText, errorText, mutateGit } from "./git-operations"
import { ProjectGitLock } from "@/worktree/git-lock"
import { Filesystem } from "@/util/filesystem"
import { Project } from "../project/project"
import fs from "fs/promises"
import {
  afterSandboxAliasObservation,
  beforeRemovalSettlement,
  DIRECTORY_REMOVE_TIMEOUT_MS,
  DIRECTORY_REMOVE_RETRY_DELAY_MS,
  beforeBranchRemoval,
  afterPhysicalDirectoryRemoval,
} from "./lifecycle-hooks"
import { Instance } from "../project/instance"
import { occurrenceChanged, RemoveFailedError, NotGitError, RemoveInput, WorktreeDirtyError } from "./contracts"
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

export const ManagedRemovalPlan = z
  .object({
    version: z.literal(3),
    projectID: z.string().min(1),
    projectGeneration: z.string().uuid(),
    primaryDirectory: z.string().min(1),
    directoryKey: z.string().min(1),
    ...ProjectDirectoryAdmission.PhysicalOccurrence.shape,
    authority: z.discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("public"),
          releaseSandboxOwnership: z.boolean(),
        })
        .strict(),
      z.object({ kind: z.literal("project_delete") }).strict(),
    ]),
    registration: z
      .object({
        directory: z.string().min(1),
        branch: z.string().min(1).optional(),
        targetCommit: z.string().regex(/^[a-f0-9]{40,64}$/),
      })
      .strict(),
    sandboxAuthority: z.object({ sandboxes: z.array(z.string()), timeUpdated: z.number() }).nullable(),
    matchedSandboxes: z.array(
      z.object({
        directory: z.string(),
        ...ProjectDirectoryAdmission.PhysicalOccurrence.shape,
        symbolicLink: z.boolean(),
      }),
    ),
  })
  .strict()
export type ManagedRemovalPlan = z.infer<typeof ManagedRemovalPlan>

function removeOperationID(identity: ManagedRemovalPlan): string {
  return `worktree-remove:${Buffer.from(JSON.stringify(identity), "utf8").toString("base64url")}`
}

function parseRemoveOperationID(operationID: string): ManagedRemovalPlan | undefined {
  const prefix = "worktree-remove:"
  if (!operationID.startsWith(prefix)) return undefined
  try {
    return ManagedRemovalPlan.parse(
      JSON.parse(Buffer.from(operationID.slice(prefix.length), "base64url").toString("utf8")),
    )
  } catch {
    return undefined
  }
}

class RetainedReclamationConflict extends Error {}

export function namespacePresentSync(directory: string): boolean {
  try {
    fsSync.lstatSync(directory)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false
    throw error
  }
}

function aliasQuarantine(identity: ManagedRemovalPlan, alias: string, index: number): string {
  const suffix = createHash("sha256")
    .update(`${removeOperationID(identity)}\0${index}\0${path.resolve(alias)}`)
    .digest("hex")
    .slice(0, 24)
  return `${alias}.opencorvus-remove-${suffix}`
}

function matchesAliasOccurrence(current: BigIntStats, alias: ManagedRemovalPlan["matchedSandboxes"][number]): boolean {
  return (
    String(current.dev) === alias.device &&
    String(current.ino) === alias.inode &&
    String(current.birthtimeNs) === alias.birthtimeNs &&
    current.isSymbolicLink() === alias.symbolicLink
  )
}

async function restoreAliasQuarantine(source: string, quarantine: string): Promise<void> {
  if (!(await directoryNamespaceMissing(source))) return
  ProjectGitLock.requireOwned()
  await Filesystem.renameDurableNoReplace(quarantine, source).catch(() => undefined)
}

async function settleExactSandboxAliases(identity: ManagedRemovalPlan, targetDirectory: string): Promise<void> {
  for (const [index, alias] of identity.matchedSandboxes.entries()) {
    if (!alias.symbolicLink || Project.samePath(alias.directory, targetDirectory)) continue
    const quarantine = aliasQuarantine(identity, alias.directory, index)
    let source: BigIntStats | undefined
    let retained: BigIntStats | undefined
    try {
      source = await fs.lstat(alias.directory, { bigint: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
    try {
      retained = await fs.lstat(quarantine, { bigint: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
    if (source && retained) {
      throw new RetainedReclamationConflict(`Sandbox alias and quarantine both exist: ${alias.directory}`)
    }
    if (source) {
      await afterSandboxAliasObservation?.(alias.directory)
      ProjectGitLock.requireOwned()
      await Filesystem.renameDurableNoReplace(alias.directory, quarantine)
      retained = await fs.lstat(quarantine, { bigint: true })
    }
    if (!retained) continue
    if (!matchesAliasOccurrence(retained, alias)) {
      await restoreAliasQuarantine(alias.directory, quarantine)
      throw new RetainedReclamationConflict(`Sandbox alias occurrence changed during removal: ${alias.directory}`)
    }
    try {
      ProjectGitLock.requireOwned()
      await fs.rm(quarantine, { recursive: true, force: false })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue
      throw error
    }
  }
}

function assertRemovalNamespacesClear(identity: ManagedRemovalPlan, targetDirectory: string): void {
  if (namespacePresentSync(targetDirectory)) {
    throw new RetainedReclamationConflict(`Replacement appeared before retained settlement: ${targetDirectory}`)
  }
  for (const [index, alias] of identity.matchedSandboxes.entries()) {
    if (!alias.symbolicLink || Project.samePath(alias.directory, targetDirectory)) continue
    if (
      !namespacePresentSync(alias.directory) &&
      !namespacePresentSync(aliasQuarantine(identity, alias.directory, index))
    ) {
      continue
    }
    throw new RetainedReclamationConflict(`Sandbox alias namespace changed before settlement: ${alias.directory}`)
  }
}

async function assertSelectedOccurrence(directory: string, registration: RegisteredWorktreeEntry | undefined, expected: string) {
  if (registration && !registration.locked && !registration.prunable &&
      await worktreeOccurrenceID(registration.path, registration.branch) === expected) return
  throw occurrenceChanged(directory)
}

export async function captureManagedRemovalPlan(input: {
  occurrenceID?: string
  projectID?: string
  directory: string
  authority?: "public" | "project_delete"
  releaseSandboxOwnership?: boolean
}): Promise<ManagedRemovalPlan> {
  const projectID = input.projectID ?? Instance.project.id
  if (projectID !== Instance.project.id) {
    throw new RemoveFailedError({ message: `Managed worktree Project context mismatch: ${projectID}` })
  }
  const occurrence = await ProjectDirectoryAdmission.observeDirectory(input.directory)
  const directoryIdentity = await Ownership.Worktree.observeIdentity(input.directory, "capture-remove-operation")
  const projectOccurrence = Project.occurrence(projectID)
  if (!projectOccurrence) throw new RemoveFailedError({ message: `Project not found: ${projectID}` })
  return withGitLock(async () => {
    const registered = await readRegistry(Instance.worktree)
    const primaryEntry = registered[0]
    const primaryDirectory = primaryEntry?.path ?? Instance.worktree
    const primaryIdentity = await Ownership.Worktree.observeIdentity(primaryDirectory, "capture-remove-primary")
    if (!ProjectRuntimePaths.isManagedWorktreePath(primaryIdentity.key, directoryIdentity.key)) {
      throw new RemoveFailedError({ message: `Refusing to remove unmanaged project worktree: ${input.directory}` })
    }
    let registration: RegisteredWorktreeEntry | undefined
    for (const entry of registered) {
      if (
        (await Ownership.Worktree.compareIdentity(directoryIdentity, entry.path, "capture-remove-registration")) ===
        "same"
      ) {
        registration = entry
        break
      }
    }
    if (input.occurrenceID) await assertSelectedOccurrence(input.directory, registration, input.occurrenceID)
    const branch = registration?.branch?.replace(/^refs\/heads\//, "")
    if (!registration?.path) {
      throw new RemoveFailedError({ message: `Managed worktree has no exact Git registration: ${input.directory}` })
    }
    let targetCommit: string
    if (branch) {
      const target = await runGit(["rev-parse", "--verify", `refs/heads/${branch}^{commit}`], {
        cwd: primaryDirectory,
        timeoutProfile: "fast",
      })
      targetCommit = outputText(target.stdout).trim()
      if (target.exitCode !== 0 || !/^[a-f0-9]{40,64}$/.test(targetCommit)) {
        throw new RemoveFailedError({
          message: errorText(target) || `Managed worktree branch cannot be resolved: ${branch}`,
        })
      }
    } else if (registration.head && /^[a-f0-9]{40,64}$/.test(registration.head)) {
      targetCommit = registration.head
    } else {
      const target = await runGit(["rev-parse", "--verify", "HEAD^{commit}"], {
        cwd: registration.path,
        timeoutProfile: "fast",
      })
      targetCommit = outputText(target.stdout).trim()
      if (target.exitCode !== 0 || !/^[a-f0-9]{40,64}$/.test(targetCommit)) {
        throw new RemoveFailedError({
          message: errorText(target) || `Managed detached worktree HEAD cannot be resolved: ${input.directory}`,
        })
      }
    }
    const sandboxAuthority = Project.exactSandboxAuthority(projectID) ?? null
    const matchedSandboxes: ManagedRemovalPlan["matchedSandboxes"] = []
    for (const sandbox of sandboxAuthority?.sandboxes ?? []) {
      if ((await Ownership.Worktree.compareIdentity(directoryIdentity, sandbox, "capture-remove-sandbox")) !== "same") {
        continue
      }
      const alias = await fs.lstat(sandbox, { bigint: true })
      matchedSandboxes.push({
        directory: sandbox,
        device: String(alias.dev),
        inode: String(alias.ino),
        birthtimeNs: String(alias.birthtimeNs),
        symbolicLink: alias.isSymbolicLink(),
      })
    }
    if (matchedSandboxes.length === 0 && input.authority === "project_delete") {
      throw new RemoveFailedError({
        message: `Managed worktree has no Project sandbox authority: ${input.directory}`,
      })
    }
    return ManagedRemovalPlan.parse({
      version: 3,
      projectID,
      projectGeneration: projectOccurrence.generation,
      primaryDirectory,
      directoryKey: await ProjectDirectoryAdmission.key(input.directory),
      device: occurrence.device,
      inode: occurrence.inode,
      birthtimeNs: occurrence.birthtimeNs,
      authority:
        input.authority === "project_delete"
          ? { kind: "project_delete" }
          : { kind: "public", releaseSandboxOwnership: input.releaseSandboxOwnership === true },
      registration: {
        directory: registration.path,
        ...(branch ? { branch } : {}),
        targetCommit,
      },
      sandboxAuthority,
      matchedSandboxes,
    })
  })
}

export async function inspectManagedRemovalSettlement(planInput: ManagedRemovalPlan): Promise<{
  directoryRemoved: boolean
  registrationPruned: boolean
  branchRemoved: boolean
  sandboxSettled: boolean
}> {
  const plan = ManagedRemovalPlan.parse(planInput)
  const directoryRemoved = await directoryNamespaceMissing(plan.registration.directory)
  return withGitLock(async () => {
    const registrationPruned = !(await listRegisteredWorktrees(plan.primaryDirectory)).some((entry) =>
      Project.samePath(entry.path, plan.registration.directory),
    )
    let branchRemoved = !plan.registration.branch
    if (plan.registration.branch) {
      const branch = await runGit(["show-ref", "--verify", "--quiet", `refs/heads/${plan.registration.branch}`], {
        cwd: plan.primaryDirectory,
        timeoutProfile: "fast",
      })
      if (branch.exitCode === 1) {
        branchRemoved = true
      } else if (branch.exitCode !== 0) {
        throw new RemoveFailedError({
          message: errorText(branch) || `Failed to inspect worktree branch ${plan.registration.branch}`,
        })
      } else {
        const target = await runGit(["rev-parse", "--verify", `refs/heads/${plan.registration.branch}^{commit}`], {
          cwd: plan.primaryDirectory,
          timeoutProfile: "fast",
        })
        const currentTarget = outputText(target.stdout).trim()
        if (target.exitCode !== 0) {
          throw new RemoveFailedError({
            message: errorText(target) || `Failed to resolve worktree branch ${plan.registration.branch}`,
          })
        }
        if (currentTarget !== plan.registration.targetCommit) {
          throw new RemoveFailedError({
            message:
              `Worktree branch ${plan.registration.branch} was replaced: expected ` +
              `${plan.registration.targetCommit}, observed ${currentTarget}`,
          })
        }
      }
    }
    const sandbox = Project.exactSandboxAuthority(plan.projectID)
    const sandboxSettled =
      plan.authority.kind === "project_delete"
        ? JSON.stringify(sandbox ?? null) === JSON.stringify(plan.sandboxAuthority)
        : plan.authority.releaseSandboxOwnership
          ? plan.matchedSandboxes.every(
              (matched) => !(sandbox?.sandboxes ?? []).some((entry) => Project.samePath(entry, matched.directory)),
            )
          : JSON.stringify(sandbox ?? null) === JSON.stringify(plan.sandboxAuthority)
    return { directoryRemoved, registrationPruned, branchRemoved, sandboxSettled }
  })
}

const MAX_REPORTED_DIRTY_PATHS = 50

async function workingContent(directory: string, relative: string) {
  const file = path.join(directory, relative)
  const stat = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
  })
  if (!stat) return ["deleted"]
  if (stat.isSymbolicLink()) return ["link", (await fs.readlink(file, { encoding: "buffer" })).toString("base64")]
  if (!stat.isFile()) {
    throw new RemoveFailedError({ message: "Cannot confirm removal of a nested repository or special file: " + relative })
  }
  const digest = createHash("sha256")
  for await (const chunk of fsSync.createReadStream(file)) digest.update(chunk)
  return ["file", stat.mode, digest.digest("hex")]
}

async function inspectDirtyWorktree(directory: string, occurrenceID: string): Promise<
  | {
      dirty: false
    }
  | {
      dirty: true
      dirtyDigest: string
      dirtyPaths: string[]
      truncated: boolean
    }
> {
  const result = await runGit(["--no-optional-locks", "status", "--porcelain=v2", "--no-renames", "-z", "--untracked-files=all"], {
    cwd: directory,
    timeoutProfile: "fast",
  })
  if (result.exitCode !== 0) {
    throw new RemoveFailedError({
      message: errorText(result) || `Failed to inspect uncommitted worktree changes: ${directory}`,
    })
  }
  // Porcelain v2 includes HEAD and index object IDs, file modes and all
  // conflict stages. Disable rename folding so both paths have a record.
  const raw = new TextDecoder("utf-8", { fatal: true }).decode(result.stdout)
  if (!raw) return { dirty: false }
  const digest = createHash("sha256").update(occurrenceID)
  const paths: string[] = []
  for (const record of raw.split("\0").filter(Boolean).sort()) {
    const fields = record.startsWith("1 ") ? 8 : record.startsWith("u ") ? 10 : record.startsWith("? ") ? 1 : 0
    const relative = record.split(" ").slice(fields).join(" ")
    if (!fields || !relative) throw new RemoveFailedError({ message: "Unexpected Git status record" })
    paths.push(relative)
    digest.update(JSON.stringify([record, await workingContent(directory, relative)]))
  }
  const uniquePaths = [...new Set(paths)].sort()
  const dirtyDigest = digest.digest("hex")
  return {
    dirty: true,
    dirtyDigest,
    dirtyPaths: uniquePaths.slice(0, MAX_REPORTED_DIRTY_PATHS),
    truncated: uniquePaths.length > MAX_REPORTED_DIRTY_PATHS,
  }
}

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
  ownershipAcquisition?: WorktreeOwnershipCriticalSection.Acquisition
}): Promise<{
  directory: string
  removed: boolean
  proof?: "owned" | "ownerless"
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
    return { directory: input.directory, removed: false, proof: "owned" }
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
    return { directory: input.directory, removed: false, proof: "owned" }
  }
  if (
    (removalIdentity.authority.kind === "public" &&
      removalIdentity.authority.releaseSandboxOwnership !== (input.releaseSandboxOwnership === true)) ||
    (removalIdentity.authority.kind === "project_delete" && !input.projectDeletionAdmission)
  ) {
    return { directory: input.directory, removed: false, proof: "owned" }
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
    return { directory: input.directory, removed: false, proof: "owned" }
  }
  const immutableRemoval = removalIdentity
  const operationID =
    retained?.operationID ??
    ProjectDirectoryAdmission.scopeOperationID(projectID, removeOperationID(removalIdentity))
  const acquired = await ProjectDirectoryAdmission.acquire({
    directory: input.directory,
    operationID,
    kind: "reclamation",
    occurrence,
    expectedDirectoryKey: operationDirectoryKey,
  }).catch((error) => {
    if (ProjectDirectoryAdmission.ClosedError.isInstance(error)) return undefined
    throw error
  })
  if (!acquired) return { directory: input.directory, removed: false, proof: "owned" }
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
              if (input.occurrenceID && !projectDelete && directoryIdentity.status === "present") {
                await assertSelectedOccurrence(input.directory, registeredTarget, input.occurrenceID)
                const dirty = await inspectDirtyWorktree(directoryIdentity.requested, input.occurrenceID)
                if (dirty.dirty && input.forceDirtyDigest !== dirty.dirtyDigest) {
                  throw new WorktreeDirtyError({
                    directory: input.directory,
                    dirtyDigest: dirty.dirtyDigest,
                    dirtyPaths: dirty.dirtyPaths,
                    truncated: dirty.truncated,
                    message:
                      `Refusing to remove worktree with uncommitted or untracked changes (${dirty.dirtyPaths.length}${dirty.truncated ? "+" : ""} path(s)). ` +
                      `Commit, stash, or confirm discard with forceDirtyDigest=${dirty.dirtyDigest}.`,
                  })
                }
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
        return { directory: input.directory, removed: false, proof: "owned" as const }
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
      return { directory: input.directory, removed: false, proof: "owned" }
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
      if (WorktreeDirtyError.isInstance(cause)) throw cause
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
    ownershipAcquisition,
  })
  if (!result.removed) throw new RemoveFailedError({ message: `Worktree is actively owned: ${input.directory}` })
  return true
}

export const remove = fn(RemoveInput, (input) => removeWithAcquisition(input))
