import { GlobalBus } from "@/bus/global"
import { RsiOperationStore } from "@/rsi/operation-store"
import fs from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { deleteDecisionLogsForTasks } from "@/decision-log"
import { assertSessionPromptSubtreeFinished, cancelSessionPromptInScope } from "@/engine/cancellation-scope"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { assertSessionDeletionPromptOwnersSettledInTransaction } from "@/session/deletion-cleanup"
import { ProtocolStore } from "@/protocol/store"
import { ChannelDeliveryRejectionTable, ChannelDeliveryTable } from "@/channel/channel.sql"
import { EngineTaskTable } from "@/engine/engine.sql"
import { PermissionAuthority } from "@/permission/authority"
import { expireProjectPermissionGrantsInTransaction } from "@/permission/project-authority"
import { Question } from "@/question"
import { deleteProjectNotes } from "@/quicknote/service"
import { SessionTable } from "@/session/session.sql"
import { WorkspaceTable } from "@/workspace/workspace.sql"
import { Workspace } from "@/workspace/workspace"
import { Worktree } from "@/worktree"
import { CANCEL_INGRESS_SETTLE_INACTIVITY_MS, EngineService } from "@/task-api"
import { retireProjectAutomationsInTransaction } from "@/scheduler/automation/commands"
import { retireProjectEventsInTransaction } from "@/scheduler/event-definitions"
import { Database, eq, sql } from "@/storage/db"
import { Filesystem } from "@/util/filesystem"
import { compareCanonicalStrings } from "@/util/canonical-digest"
import type { TaskCancellationOrigin } from "@/engine/cancellation-origin"
import { createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { assertBuildObservationCleanupsCompleteInTransaction } from "@/engine/build-observation-cleanup"
import { ImplicitProject } from "./implicit-project"
import { Instance, type ProjectDeletionAdmission } from "./instance"
import { Project } from "./project"
import {
  assertProjectDeletionRegistryAdmission,
  closeProjectDeletionRegistryAdmission,
  type ProjectDeletionRegistryAdmission,
} from "./deletion-registry"
import { ProjectDirectoryAdmission } from "./directory-admission"
import { ProjectMaintenanceFenceTable, ProjectTable } from "./project.sql"
import { ProjectRuntimePaths } from "./runtime-paths"
import { ProjectWorktreeDeletion, type ProjectWorktreeDeletionEntry } from "./worktree-deletion"
import {
  cleanupCommittedProjectDeletion,
  createProjectDeletionCleanupPlan,
  acquireProjectDeletionDirectoryAdmissions,
  assertProjectDeletionCleanupPlanCurrent,
  assertProjectDeletionCleanupTargetRestored,
  assertProjectDeletionRegisteredDirectoryAuthority,
  assertProjectDeletionSessions,
  projectDeletionCleanupTargetStaged,
  projectDeletionSessions,
  ProjectDeletionDirectoryAdmissionRollbackError,
  removeProjectDeletionCleanupPlan,
  settleProjectDeletionDirectoryAdmissions,
  type ProjectDeletionCleanupPlan,
  type ProjectDeletionDirectoryAdmissions,
} from "./deletion-cleanup"

export const ProjectDeleteResult = z
  .object({
    ok: z.boolean(),
    status: z.enum(["committed", "committed_with_residue"]),
    projectID: z.string(),
    directory: z.string(),
    deletedTaskCount: z.number().int().nonnegative(),
    residue: z.array(z.object({ path: z.string(), message: z.string() })),
  })
  .meta({
    ref: "ProjectDeleteResult",
    description:
      "Physical deletion retires the Project generation and its peer invalidations. Global creation allocations " +
      "retain original requests, frozen configuration and acceptance identities for replay. Durable publication " +
      "sources (including original payload bytes) and delivery evidence remain subject to their own retention rules. " +
      "These retained records are independent of the filesystem cleanup residue reported here.",
  })

export type ProjectDeleteResult = z.infer<typeof ProjectDeleteResult>

type BeforeProjectDeletionDatabaseCommit = (input: {
  projectID: string
  taskIDs: readonly string[]
}) => void | Promise<void>

let beforeProjectDeletionDatabaseCommit: BeforeProjectDeletionDatabaseCommit | undefined

export const ProjectDeleteTestHooks = {
  replaceBeforeDatabaseCommit(hook: BeforeProjectDeletionDatabaseCommit) {
    const previous = beforeProjectDeletionDatabaseCommit
    beforeProjectDeletionDatabaseCommit = hook
    return {
      [Symbol.dispose]() {
        if (beforeProjectDeletionDatabaseCommit === hook) beforeProjectDeletionDatabaseCommit = previous
      },
    }
  },
}

export const ProjectDeletePendingError = NamedError.create(
  "ProjectDeletePendingError",
  z.object({
    projectID: z.string(),
    directory: z.string(),
    stage: z.enum(["filesystem-preflight", "runtime-settlement", "filesystem-quarantine", "database-commit"]),
    message: z.string(),
  }),
)

function assertProjectRuntimeDeleteTarget(projectDir: string, target: string): string {
  const projectRoot = path.resolve(projectDir)
  const resolvedTarget = path.resolve(target)
  const relative = path.relative(projectRoot, resolvedTarget)
  if (path.basename(resolvedTarget) !== ".r" || path.basename(path.dirname(resolvedTarget)) !== ".opencorvus") {
    throw new Error(`Refusing to delete non-OpenCorvus project state directory: ${resolvedTarget}`)
  }
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Refusing to delete project state outside project root: ${resolvedTarget}`)
  }
  return resolvedTarget
}

type ProjectRootRemoval = {
  source: string
}

async function planProjectRootRemoval(target: string, label: string): Promise<ProjectRootRemoval> {
  // Project deletion is idempotent across an interrupted previous attempt:
  // the database row can remain after the project-owned runtime directory was
  // already removed. Absence is an explicit deletion state, not an alternate
  // runtime source or compatibility path.
  let info
  try {
    info = await fs.lstat(target)
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String(error.code) : ""
    if (code === "ENOENT" || code === "ENOTDIR") return { source: target }
    throw error
  }
  if (!info.isDirectory()) {
    throw new Error(`Refusing to delete non-directory ${label}: ${target}`)
  }
  return { source: target }
}

async function stageProjectRootRemoval(
  cleanupPlan: ProjectDeletionCleanupPlan,
  index: number,
  registryAdmission: ProjectDeletionRegistryAdmission,
  directoryAdmissions: ProjectDeletionDirectoryAdmissions,
): Promise<boolean> {
  const plan = cleanupPlan.manifest.targets[index]!
  const move = () => Filesystem.renameDurableNoReplace(plan.source, plan.quarantine)
  try {
    if (process.platform === "win32" && plan.occurrence) {
      // A descendant handle can block a directory move. Waiting is safe only
      // while the original source and every deletion authority still agree.
      await Filesystem.withTransientRenameRetry(move, async () => {
        await assertProjectDeletionCleanupPlanCurrent(cleanupPlan, index)
        Database.readSnapshot((db) => {
          assertProjectDeletionRegistryAdmission(db, registryAdmission)
          for (const token of directoryAdmissions) ProjectDirectoryAdmission.assertOwned(db, token)
        })
      })
    } else {
      await move()
    }
    return projectDeletionCleanupTargetStaged(plan)
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String(error.code) : ""
    let staged: boolean
    try {
      staged = await projectDeletionCleanupTargetStaged(plan)
    } catch (settlementError) {
      throw new AggregateError([error, settlementError], `Project deletion quarantine did not settle ${plan.source}`)
    }
    if (staged) return true
    if (code === "ENOENT" || code === "ENOTDIR") return false
    throw error
  }
}

async function rollbackProjectRootRemoval(
  plan: ProjectDeletionCleanupPlan["manifest"]["targets"][number],
): Promise<void> {
  try {
    await Filesystem.renameDurableNoReplace(plan.quarantine, plan.source)
    await assertProjectDeletionCleanupTargetRestored(plan)
  } catch (error) {
    try {
      await assertProjectDeletionCleanupTargetRestored(plan)
    } catch (settlementError) {
      throw new AggregateError([error, settlementError], `Project deletion rollback did not restore ${plan.source}`)
    }
  }
}

async function projectRootRemovalPlans(project: Project.Info): Promise<ProjectRootRemoval[]> {
  const projectDir = path.resolve(project.worktree)
  await assertProjectDeletionRegisteredDirectoryAuthority({
    projectID: project.id,
    directory: project.worktree,
    sandboxes: project.sandboxes,
  })
  if (ImplicitProject.isAnonymousDirectory(projectDir)) {
    if (project.sandboxes.length > 0) {
      throw new Error(`Anonymous Project ${project.id} cannot own additional registered deletion roots`)
    }
    return [await planProjectRootRemoval(projectDir, "anonymous Project root")]
  }
  const directories = [project.worktree, ...project.sandboxes].map((directory) => path.resolve(directory))
  const roots = directories.map((directory) =>
    assertProjectRuntimeDeleteTarget(directory, ProjectRuntimePaths.projectRuntimeRoot(directory)),
  )
  return Promise.all(roots.map((root) => planProjectRootRemoval(root, "OpenCorvus project runtime state")))
}

async function projectRootRemovalPreflightBeforeManagedChildSettlement(
  project: Project.Info,
  projectGeneration: string,
  digestFor: (directory: string) => string | undefined,
): Promise<ProjectRootRemoval[]> {
  const managed = new Set(Workspace.list(project).map(row => row.config.directory))
  for (const entry of await Workspace.projectDeletionEntries(project.id)) managed.add(entry.removal.registration.directory)
  const retainedRoots: string[] = []
  for (const sandbox of project.sandboxes) {
    if (await Worktree.isManagedWorktreeDirectory(project.worktree, sandbox)) managed.add(sandbox)
    else retainedRoots.push(sandbox)
  }
  await Worktree.preflightManagedRemoval({
    primaryDirectory: project.worktree, projectGeneration, directories: [...managed], digestFor,
    confirmationMode: "project_map",
  })
  return projectRootRemovalPlans({ ...project, sandboxes: retainedRoots })
}

function projectTaskIDs(projectID: string): string[] {
  return Database.use((db) =>
    db
      .select({ id: EngineTaskTable.id })
      .from(EngineTaskTable)
      .where(eq(EngineTaskTable.project_id, projectID))
      .orderBy(EngineTaskTable.time_created, EngineTaskTable.id)
      .all()
      .map((row) => row.id),
  )
}

type ProjectPromptSession = {
  id: string
  directory: string
}

function projectPromptSessions(projectID: string): ProjectPromptSession[] {
  return Database.use((db) => projectDeletionSessions(db, projectID))
}

async function settleProjectWorktreeChildren(
  project: Project.Info,
  generation: string,
  registryAdmission: ProjectDeletionRegistryAdmission,
  digestFor: (directory: string) => string | undefined,
): Promise<string[]> {
  const workspaceRows = Database.use((db) =>
    db.select().from(WorkspaceTable).where(eq(WorkspaceTable.project_id, project.id)).orderBy(WorkspaceTable.id).all(),
  )
  const workspaceEntriesByID = new Map(
    (await Workspace.projectDeletionEntries(project.id)).map((entry) => [entry.workspaceID, entry]),
  )
  const missingWorkspaceIDs: string[] = []
  for (const workspace of workspaceRows) {
    if (workspaceEntriesByID.has(workspace.id)) continue
    const entry = await Workspace.prepareDeleteForProjectDeletion(
      { id: workspace.id, projectID: project.id },
      registryAdmission,
    )
    if (entry) workspaceEntriesByID.set(entry.workspaceID, entry)
    else missingWorkspaceIDs.push(workspace.id)
  }
  const workspaceEntries = [...workspaceEntriesByID.values()].sort((left, right) =>
    compareCanonicalStrings(left.workspaceID, right.workspaceID),
  )
  const workspaceDirectories = [
    ...workspaceRows.map((row) => row.config.directory),
    ...workspaceEntries.map((entry) => entry.removal.registration.directory),
  ]
  const managedDirectories: string[] = []
  for (const directory of registryAdmission.snapshot.sandboxes) {
    if (workspaceDirectories.some((workspace) => Project.samePath(workspace, directory))) continue
    if (await Worktree.isManagedWorktreeDirectory(project.worktree, directory)) managedDirectories.push(directory)
  }
  const managedEntries: ProjectWorktreeDeletionEntry[] = []
  const missingManagedDirectories: string[] = []
  for (const directory of managedDirectories) {
    const entry = await ProjectWorktreeDeletion.prepare({
      projectID: project.id,
      projectGeneration: generation,
      directory,
    })
    if (entry) managedEntries.push(entry)
    else missingManagedDirectories.push(directory)
  }
  // The complete immutable child set exists before the first destructive
  // effect. A crash can therefore resume from the Workspace/Project journals
  // even after Git prune removed the only registry copy of a branch identity.
  for (const entry of workspaceEntries) {
    await Workspace.reducePreparedDeleteForProjectDeletion(entry, registryAdmission, digestFor(entry.removal.registration.directory))
  }
  await Workspace.assertProjectDeletionEntriesCommitted(workspaceEntries)
  for (const workspaceID of missingWorkspaceIDs) {
    await Workspace.retireMissingForProjectDeletion({ id: workspaceID, projectID: project.id }, registryAdmission)
  }
  for (const entry of managedEntries) {
    await ProjectWorktreeDeletion.reduce(entry, registryAdmission, digestFor(entry.removal.registration.directory))
  }
  await ProjectWorktreeDeletion.assertCommitted(managedEntries)
  for (const directory of missingManagedDirectories) {
    await Worktree.retireMissingManagedWorktreeForProjectDeletion({
      projectID: project.id,
      projectGeneration: generation,
      primaryDirectory: project.worktree,
      directory,
      projectDeletionAdmission: registryAdmission,
    })
  }
  return workspaceEntries.map((entry) => entry.occurrenceID)
}

function projectDeletionInstanceDirectories(project: Project.Info): string[] {
  const roots = [project.worktree, ...project.sandboxes].map((directory) => Filesystem.resolve(directory))
  const directories = new Set(roots)
  const sessions = Database.use((db) => projectDeletionSessions(db, project.id))
  for (const { worktree } of sessions) {
    if (worktree && roots.some((root) => Filesystem.contains(root, worktree.base))) {
      roots.push(Filesystem.resolve(worktree.directory))
    }
  }
  for (const session of sessions) {
    const directory = Filesystem.resolve(session.directory)
    if (!roots.some((root) => Filesystem.contains(root, directory))) {
      throw new Error(
        `Project ${project.id} Session ${session.id} directory escapes its registered roots: ${directory}`,
      )
    }
    directories.add(directory)
  }
  return [...directories]
}

async function cancelRemainingProjectSessionPrompts(
  projectID: string,
  cancellationOrigin: TaskCancellationOrigin,
  projectDeletionAdmission: ProjectDeletionAdmission,
): Promise<void> {
  const sessions = projectPromptSessions(projectID)
  const cancelledSessions: ProjectPromptSession[] = []
  const failures: unknown[] = []
  const executionOrigin = createExecutionCancellationOrigin({
    actor: cancellationOrigin.actor,
    source: "project.delete",
    surface: cancellationOrigin.surface,
    requestID: cancellationOrigin.requestID,
    reason: cancellationOrigin.reason,
    ...(cancellationOrigin.missionID ? { missionID: cancellationOrigin.missionID } : {}),
  })

  for (const session of sessions.slice().reverse()) {
    try {
      if (
        cancelSessionPromptInScope({
          session,
          handle: "ProjectDelete.SessionPrompt.cancel",
          origin: { ...executionOrigin, targetSessionID: session.id },
          settleBeforeReuse: true,
        })
      ) {
        cancelledSessions.push(session)
      }
    } catch (error) {
      failures.push(error)
    }
  }

  const allSessionIDs = sessions.map((session) => session.id)
  const settlePendingDecisions = async () => {
    if (allSessionIDs.length === 0) return
    try {
      await Question.cancelPendingForSessions({
        projectID,
        sessionIDs: allSessionIDs,
        reason: executionOrigin.reason,
        projectDeletionAdmission,
      })
    } catch (error) {
      failures.push(error)
    }
    try {
      await PermissionAuthority.cancelPendingForSessions(allSessionIDs, executionOrigin.reason, "system", {
        projectDeletionAdmission,
      })
    } catch (error) {
      failures.push(error)
    }
  }

  // Unblock prompts awaiting user decisions under this project's deletion
  // admission before waiting for prompt owners to settle, then run a final
  // closed-producer pass after prompts exit.
  await settlePendingDecisions()

  await assertSessionPromptSubtreeFinished({
    sessions: cancelledSessions,
    failures,
    handle: "ProjectDelete.SessionPrompt.cancel",
    projectDeletionAdmission,
  })

  await settlePendingDecisions()
  if (failures.length > 0) {
    throw new Error(failures.map((error) => (error instanceof Error ? error.message : String(error))).join("; "))
  }
}

function deleteProjectRows(
  admission: ProjectDeletionRegistryAdmission,
  projectID: string,
  taskIDs: string[],
  workspaceDeletionOccurrenceIDs: readonly string[],
  plan: ProjectDeletionCleanupPlan,
): void {
  Database.immediateTransaction((db) => {
    const fence = db
      .select()
      .from(ProjectMaintenanceFenceTable)
      .where(eq(ProjectMaintenanceFenceTable.project_id, admission.projectID))
      .get()
    if (
      !fence ||
      fence.operation_id !== admission.operationID ||
      fence.project_generation !== admission.snapshot.generation ||
      fence.kind !== "delete"
    ) {
      throw new Error(`Project ${admission.projectID} deletion fence changed before commit`)
    }
    const current = db.select().from(ProjectTable).where(eq(ProjectTable.id, admission.projectID)).get()
    const expected = admission.snapshot
    if (
      !current ||
      current.generation !== expected.generation ||
      current.worktree !== expected.worktree ||
      JSON.stringify(current.sandboxes) !== JSON.stringify(expected.sandboxes)
    ) {
      throw new Error(`Project ${admission.projectID} registry identity changed during deletion`)
    }
    const currentTaskIDs = db
      .select({ id: EngineTaskTable.id })
      .from(EngineTaskTable)
      .where(eq(EngineTaskTable.project_id, projectID))
      .all()
      .map((row) => row.id)
    if (currentTaskIDs.length !== taskIDs.length || currentTaskIDs.some((taskID) => !taskIDs.includes(taskID))) {
      throw new Error(`Project ${projectID} Task ownership changed before deletion commit`)
    }
    assertBuildObservationCleanupsCompleteInTransaction(db, currentTaskIDs)
    const remainingWorkspaces = db
      .select({ id: WorkspaceTable.id })
      .from(WorkspaceTable)
      .where(eq(WorkspaceTable.project_id, projectID))
      .all()
    if (remainingWorkspaces.length > 0) {
      throw new Error(`Project ${projectID} still owns unsettled Workspace children`)
    }
    Workspace.assertProjectDeletionFrontiers(db, projectID, workspaceDeletionOccurrenceIDs)
    RsiOperationStore.settleUnavailableScopes(db, projectID)
    deleteDecisionLogsForTasks(taskIDs, db)
    deleteProjectNotes({ projectID }, db)
    expireProjectPermissionGrantsInTransaction({
      db,
      projectID,
      reason: `Project ${projectID} generation ${admission.snapshot.generation} was deleted`,
    })
    // Task creation contracts can retain Session-owned Tool requests, so retire
    // Task-owned facts first. Then remove the Session tree before deleting its
    // Project: some immutable Session-owned facts also carry a direct Project
    // foreign key, and their delete guards reject the Project cascade while
    // the owning Session still exists.
    const sessionIDs = assertProjectDeletionSessions(db, plan)
    assertSessionDeletionPromptOwnersSettledInTransaction(db, sessionIDs)
    const retiredAt = Date.now()
    retireProjectAutomationsInTransaction(db, projectID, retiredAt)
    retireProjectEventsInTransaction(db, projectID, retiredAt)
    db.run(sql`DELETE FROM memory_fts WHERE project_id = ${projectID}`)
    db.delete(ChannelDeliveryTable).where(eq(ChannelDeliveryTable.project_id, projectID)).run()
    db.delete(ChannelDeliveryRejectionTable).where(eq(ChannelDeliveryRejectionTable.project_id, projectID)).run()
    db.delete(EngineTaskTable).where(eq(EngineTaskTable.project_id, projectID)).run()
    db.delete(SessionTable).where(eq(SessionTable.project_id, projectID)).run()
    db.delete(ProjectTable).where(eq(ProjectTable.id, admission.projectID)).run()
  })
}

export async function deleteProject(
  project: Project.Info,
  cancellationOrigin: TaskCancellationOrigin,
  options: { forceDirtyWorktrees?: Record<string, string> } = {},
): Promise<ProjectDeleteResult> {
  const confirmations = Object.entries(options.forceDirtyWorktrees ?? {})
  const digestFor = (directory: string) => confirmations.find(([key]) => Project.samePath(key, directory))?.[1]
  const projectID = project.id
  using registryAdmission = closeProjectDeletionRegistryAdmission(projectID, {
    assertCanClose: (db) => Workspace.assertLifecycleAdmissionsClear(db, projectID),
  })
  const currentProject = Project.fromRow(registryAdmission.snapshot)
  const directory = currentProject.worktree
  const admission = await Instance.closeProjectAdmission({
    projectID,
    directories: projectDeletionInstanceDirectories(currentProject),
  })
  let taskIDs: string[] = []
  let cleanupPlan: ProjectDeletionCleanupPlan | undefined
  let directoryAdmissions: ProjectDeletionDirectoryAdmissions | undefined
  let workspaceDeletionOccurrenceIDs: string[] = []
  const stagedPlans: ProjectDeletionCleanupPlan["manifest"]["targets"] = []
  let stage: "filesystem-preflight" | "runtime-settlement" | "filesystem-quarantine" | "database-commit" =
    "filesystem-preflight"
  let committed = false

  try {
    await projectRootRemovalPreflightBeforeManagedChildSettlement(currentProject, registryAdmission.snapshot.generation, digestFor)
    taskIDs = projectTaskIDs(projectID)
    stage = "runtime-settlement"
    for (const taskID of taskIDs) {
      await EngineService.deleteTask(taskID, {
        projectID,
        projectDeletionAdmission: admission,
        origin: cancellationOrigin,
      })
    }

    await cancelRemainingProjectSessionPrompts(projectID, cancellationOrigin, admission)
    SessionPromptOwner.settleForDeletion(projectPromptSessions(projectID).map(session => session.id))
    const childrenSettled = await Instance.tryProvideActive({
      directory: currentProject.worktree,
      projectDeletionAdmission: admission,
      fn: async () => {
        workspaceDeletionOccurrenceIDs = await settleProjectWorktreeChildren(
          currentProject,
          registryAdmission.snapshot.generation,
          registryAdmission,
          digestFor,
        )
        return true as const
      },
    })
    if (childrenSettled === undefined) {
      throw new Error(`Project ${projectID} has no active Instance identity for external-child settlement`)
    }
    await Instance.disposeProjectEntries(projectID, CANCEL_INGRESS_SETTLE_INACTIVITY_MS)
    stage = "filesystem-quarantine"
    await projectRootRemovalPlans(currentProject)
    // The durable cleanup owner exists even when the Project has no filesystem
    // root: it also owns post-commit retirement of every project-scoped MCP
    // credential. A committed deletion can therefore report residue and let
    // startup recovery retry it instead of orphaning secrets in a global file.
    cleanupPlan = await createProjectDeletionCleanupPlan({
      projectID,
      directory,
      operationID: registryAdmission.operationID,
    })
    directoryAdmissions = await acquireProjectDeletionDirectoryAdmissions(cleanupPlan)
    await assertProjectDeletionCleanupPlanCurrent(cleanupPlan)
    for (const [index, plan] of cleanupPlan.manifest.targets.entries()) {
      stagedPlans.push(plan)
      if (!(await stageProjectRootRemoval(cleanupPlan, index, registryAdmission, directoryAdmissions))) stagedPlans.pop()
    }
    const finalTaskIDs = projectTaskIDs(projectID)
    if (finalTaskIDs.length !== taskIDs.length || finalTaskIDs.some((taskID) => !taskIDs.includes(taskID))) {
      throw new Error(`Project ${projectID} Task ownership changed after deletion admission closed`)
    }
    await beforeProjectDeletionDatabaseCommit?.({ projectID, taskIDs: finalTaskIDs })
    stage = "database-commit"
    deleteProjectRows(registryAdmission, projectID, finalTaskIDs, workspaceDeletionOccurrenceIDs, cleanupPlan)
    committed = true
    for (const taskID of finalTaskIDs) ProtocolStore.forgetDeletedTaskLiveReplay(taskID)
    GlobalBus.emit("event", {
      directory,
      payload: {
        type: Project.Event.Deleted.type,
        properties: Project.Event.Deleted.properties.parse({
          id: projectID,
          worktree: directory,
          time: { deleted: Date.now() },
        }),
      },
    })
  } catch (error) {
    if (committed) throw error
    const rollbacks = await Promise.allSettled(stagedPlans.toReversed().map((plan) => rollbackProjectRootRemoval(plan)))
    const rollbackErrors = rollbacks.flatMap((result) => (result.status === "rejected" ? [result.reason] : []))
    if (rollbackErrors.length > 0) {
      registryAdmission.preserveFence()
      throw new AggregateError(
        [error, ...rollbackErrors],
        `Project ${projectID} deletion failed and root rollback was incomplete`,
      )
    }
    if (cleanupPlan) {
      if (!directoryAdmissions) {
        if (error instanceof ProjectDeletionDirectoryAdmissionRollbackError) {
          registryAdmission.preserveFence()
          throw new ProjectDeletePendingError(
            {
              projectID,
              directory,
              stage,
              message: `Project ${projectID} deletion is pending at ${stage}; retry after restoring filesystem access or resolving runtime settlement`,
            },
            { cause: error },
          )
        }
        try {
          await removeProjectDeletionCleanupPlan(cleanupPlan)
        } catch (cleanupError) {
          registryAdmission.preserveFence()
          throw new AggregateError(
            [error, cleanupError],
            `Project ${projectID} deletion admission failed and its unused cleanup manifest could not be removed`,
          )
        }
      } else {
        try {
          settleProjectDeletionDirectoryAdmissions(directoryAdmissions)
          await removeProjectDeletionCleanupPlan(cleanupPlan)
        } catch (cleanupError) {
          registryAdmission.preserveFence()
          throw new AggregateError(
            [error, cleanupError],
            `Project ${projectID} deletion failed and its rolled-back cleanup manifest could not be removed`,
          )
        }
      }
    }
    if (Worktree.WorktreeDirtyError.isInstance(error) || Worktree.WorktreeUnmergedError.isInstance(error)) throw error
    throw new ProjectDeletePendingError(
      {
        projectID,
        directory,
        stage,
        message: `Project ${projectID} deletion is pending at ${stage}; retry after restoring filesystem access or resolving runtime settlement`,
      },
      { cause: error },
    )
  } finally {
    // Worktree retirement checks for a live Instance. After commit the active
    // manifest and directory admissions still fence recreation until it settles.
    admission[Symbol.dispose]()
  }

  const residue = cleanupPlan ? await cleanupCommittedProjectDeletion(cleanupPlan, { directoryAdmissions }) : []

  return ProjectDeleteResult.parse({
    ok: true,
    status: residue.length > 0 ? "committed_with_residue" : "committed",
    projectID,
    directory,
    deletedTaskCount: taskIDs.length,
    residue,
  })
}
