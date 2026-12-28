import { ProjectDirectoryAdmission } from "@/project/directory-admission"
import { WorktreeOwnershipCriticalSection } from "@/worktree/ownership-critical-section"
import { randomUUID } from "node:crypto"
import { withGitLock, canonical } from "./git-operations"
import { listRegisteredWorktrees, isManagedWorktreeDirectory } from "./registry"
import { Instance } from "../project/instance"
import { CreateFailedError } from "./contracts"
import { ProjectGitLock } from "@/worktree/git-lock"
import { Project } from "../project/project"
import { Ownership } from "@/engine/ownership"
import { releaseManagedWorktreeSessionOwner as releaseManagedSessionOwner } from "@/worktree/managed-session-owner"
import { Database, and, eq } from "../storage/db"
import { SessionTable } from "@/session/session.sql"
import { sessionNotDeletedSql } from "@/session/retention-predicate"
import { activeTaskProcessBindingRoots } from "@/engine/task-execution-capsule-binding"
import { findTask } from "@/engine/store"
import fs from "fs/promises"

type DurableWorktreeOwnerKind = "session" | "process_binding" | "task_marker"

export type ProjectWorktreeOwnerDirectories = Readonly<{
  sessions: readonly string[]
  bindings: readonly string[]
}>

export type DurableWorktreeOwnerProof =
  | { status: "owned"; kind: DurableWorktreeOwnerKind }
  | {
      status: "ownerless"
      markerProof: Extract<Ownership.Worktree.OwnerProof, { status: "ownerless" }>
    }

export function listProjectWorktreeOwnerDirectories(input: {
  projectID: string
  primaryWorktreeDir: string
}): ProjectWorktreeOwnerDirectories {
  const sessions = Database.use((db) =>
    db
      .select({ directory: SessionTable.directory })
      .from(SessionTable)
      .where(and(eq(SessionTable.project_id, input.projectID), sessionNotDeletedSql(SessionTable.id)))
      .all(),
  ).map((row) => row.directory)
  const bindings = activeTaskProcessBindingRoots({
    projectID: input.projectID,
    diagnosticRoot: input.primaryWorktreeDir,
  }).map((binding) => binding.directory)
  return { sessions, bindings }
}

/**
 * Single source of truth for proving whether a managed worktree has any active
 * durable or runtime owner (durable Session, active Task process binding, or
 * live worktree ownership marker). Used by both read-only projection
 * (`listProjectWorktrees`) and lock-guarded mutations (`remove` / `reset`).
 */
export async function proveManagedWorktreeOwnerless(input: {
  projectID: string
  primaryWorktreeDir: string
  directoryIdentity: Ownership.StrictIdentity
  canReleaseDeadOwner?: (taskID: string) => boolean
  skipDurableSessionAndBindings?: boolean
  ownerDirectories?: ProjectWorktreeOwnerDirectories
  operations?: {
    session?: string
    processBinding?: string
  }
}): Promise<DurableWorktreeOwnerProof> {
  if (!input.skipDurableSessionAndBindings) {
    const owners =
      input.ownerDirectories ??
      listProjectWorktreeOwnerDirectories({
        projectID: input.projectID,
        primaryWorktreeDir: input.primaryWorktreeDir,
      })
    for (const sessionDirectory of owners.sessions) {
      if (
        (await Ownership.Worktree.compareIdentity(
          input.directoryIdentity,
          sessionDirectory,
          input.operations?.session ?? "compare-session-directory-owner",
        )) === "same"
      ) {
        return { status: "owned", kind: "session" }
      }
    }
    for (const bindingDirectory of owners.bindings) {
      if (
        (await Ownership.Worktree.compareIdentity(
          input.directoryIdentity,
          bindingDirectory,
          input.operations?.processBinding ?? "compare-process-binding-owner",
        )) === "same"
      ) {
        return { status: "owned", kind: "process_binding" }
      }
    }
  }
  const markerProof = await Ownership.Worktree.proveOwnerless({
    primaryWorktreeDir: input.primaryWorktreeDir,
    worktreeDir: input.directoryIdentity.requested,
    canReleaseDeadOwner: input.canReleaseDeadOwner ?? ((taskID) => !findTask(taskID)),
  })
  if (markerProof.status === "owned") {
    return { status: "owned", kind: "task_marker" }
  }
  return { status: "ownerless", markerProof }
}

export async function withSandboxAdmission<T>(
  directory: string,
  admit: (admission: ProjectDirectoryAdmission.Token) => Promise<T>,
): Promise<T> {
  const occurrence = await ProjectDirectoryAdmission.observeDirectory(directory)
  const acquisition = WorktreeOwnershipCriticalSection.acquire(occurrence.directoryKey)
  let durable:
    | Extract<Awaited<ReturnType<typeof ProjectDirectoryAdmission.acquire>>, { outcome: "acquired" }>
    | undefined
  try {
    const acquired = await ProjectDirectoryAdmission.acquire({
      directory,
      operationID: randomUUID(),
      kind: "registration",
      occurrence,
    })
    if (acquired.outcome !== "acquired") throw new Error(`Task execution directory admission was not acquired`)
    durable = acquired
    const token = acquired.token
    return await ProjectDirectoryAdmission.provide(token, () => withGitLock(() => admit(token)))
  } finally {
    try {
      if (durable) ProjectDirectoryAdmission.settle(durable.token, () => undefined)
    } finally {
      acquisition[Symbol.dispose]()
    }
  }
}

export async function renewManagedWorktreeOwner(input: {
  projectID?: string
  directory: string
  taskID: string
  sessionID: string
}): Promise<void> {
  await withGitLock(async () => {
    const directory = await canonical(input.directory)
    const primaryEntry = (await listRegisteredWorktrees(Instance.worktree))[0]
    const primary = primaryEntry?.path ?? Instance.worktree
    if (!(await isManagedWorktreeDirectory(primary, directory))) {
      throw new CreateFailedError({ message: `Refusing to own unmanaged project worktree: ${input.directory}` })
    }
    ProjectGitLock.requireOwned()
    await Project.addSandbox(input.projectID ?? Instance.project.id, input.directory)
    ProjectGitLock.requireOwned()
    await Ownership.Worktree.record({
      primaryWorktreeDir: primary,
      worktreeDir: input.directory,
      taskID: input.taskID,
      sessionID: input.sessionID,
    })
  })
}

export async function releaseManagedWorktreeSessionOwner(input: {
  projectID: string
  primaryWorktreeDir: string
  directory: string
  sessionID: string
}): Promise<Ownership.ReleaseReceipt> {
  return releaseManagedSessionOwner(input)
}

export async function releaseManagedWorktreeTaskOwners(
  taskID: string,
  options?: { projectID?: string; primaryWorktreeDir?: string; signal?: AbortSignal },
): Promise<void> {
  options?.signal?.throwIfAborted()
  const target =
    options?.projectID && options?.primaryWorktreeDir
      ? { projectID: options.projectID, primaryWorktreeDir: options.primaryWorktreeDir }
      : (() => {
          const current = Instance.current()
          if (current) return { projectID: current.project.id, primaryWorktreeDir: current.project.worktree }
          const task = findTask(taskID)
          const project = task ? Project.get(task.project_id) : undefined
          if (!project) return undefined
          return { projectID: project.id, primaryWorktreeDir: project.worktree }
        })()
  if (!target) return
  // All ownership markers live under this root. Taking a lease for an absent
  // root would recreate the Project directory just to release an empty set.
  try {
    await fs.lstat(target.primaryWorktreeDir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return
    throw error
  }
  await withGitLock(async () => {
    options?.signal?.throwIfAborted()
    Ownership.Worktree.requireCompleteRelease(
      await Ownership.Worktree.releaseTaskOwners({ primaryWorktreeDir: target.primaryWorktreeDir, taskID }),
    )
    options?.signal?.throwIfAborted()
  }, target)
}

export async function reconcileOrphanWorktreeOwners(): Promise<Ownership.Worktree.ReconcileReceipt> {
  return withGitLock(async () => {
    const primaryWorktreeDir = Instance.project.worktree
    const result = await Ownership.Worktree.reconcileOrphans({
      primaryWorktreeDir,
      canReleaseDeadOwner: (taskID) => {
        const task = findTask(taskID)
        return !task || task.activity_status === "inactive"
      },
    })
    return result
  })
}
