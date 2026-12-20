import { ProjectDirectoryAdmission } from "@/project/directory-admission"
import { runGit, errorText, outputText, withGitLock, canonical, mutateGit } from "./git-operations"
import {
  ResetFailedError,
  ResetInput,
  NotGitError,
  StartupOutcomeUnknownError,
  StartCommandFailedError,
} from "./contracts"
import z from "zod"
import { Project } from "../project/project"
import { Database, eq } from "../storage/db"
import { ProjectDirectoryAdmissionTable } from "../project/project.sql"
import { observeRuntimeProcessOccurrence } from "@/runtime/process-occurrence"
import { WorktreeReadiness } from "./readiness"
import path from "path"
import { fn } from "@opencorvus-ai/util/fn"
import { Instance } from "../project/instance"
import { primaryWorktreeInfo } from "./registry"
import { Ownership } from "@/engine/ownership"
import { WorktreeOwnershipCriticalSection } from "@/worktree/ownership-critical-section"
import { SessionTable } from "@/session/session.sql"
import { activeTaskProcessBindingRoots } from "@/engine/task-execution-capsule-binding"
import { findTask } from "@/engine/store"
import { afterResetHard, afterResetStartup } from "./lifecycle-hooks"
import { sweep } from "./sweep"
import { materializeGitlinks, resetMaterializedGitlinks } from "./submodules"
import { gitSourceStatus } from "../util/git-source-links"
import { statusLinesBlockingMerge } from "./merge"
import { runStartScript } from "./startup"

async function resolveResetPlanUnderGitLock(input: {
  resource: ProjectDirectoryAdmission.ResolvedDirectory
  primaryDirectory: string
  targetRef: string
}): Promise<{ worktreePath: string; branch: string; targetCommit: string }> {
  const list = await runGit(["worktree", "list", "--porcelain"], {
    cwd: input.primaryDirectory,
    timeoutProfile: "default",
  })
  if (list.exitCode !== 0) {
    throw new ResetFailedError({ message: errorText(list) || "Failed to read git worktrees" })
  }
  const entries = outputText(list.stdout)
    .split("\n")
    .map((line) => line.trim())
    .reduce<{ path?: string; branch?: string }[]>((acc, line) => {
      if (!line) return acc
      if (line.startsWith("worktree ")) {
        acc.push({ path: line.slice("worktree ".length).trim() })
        return acc
      }
      const current = acc[acc.length - 1]
      if (current && line.startsWith("branch ")) current.branch = line.slice("branch ".length).trim()
      return acc
    }, [])
  let entry: { path?: string; branch?: string } | undefined
  for (const candidate of entries) {
    if (candidate.path && (await ProjectDirectoryAdmission.key(candidate.path)) === input.resource.directoryKey) {
      entry = candidate
      break
    }
  }
  if (!entry?.path) throw new ResetFailedError({ message: "Worktree not found" })
  const target = await runGit(["rev-parse", "--verify", `${input.targetRef}^{commit}`], {
    cwd: input.primaryDirectory,
    timeoutProfile: "fast",
  })
  if (target.exitCode !== 0) {
    throw new ResetFailedError({ message: errorText(target) || `Reset target not found: ${input.targetRef}` })
  }
  return {
    worktreePath: input.resource.physicalPath,
    branch: entry.branch ?? "",
    targetCommit: outputText(target.stdout).trim(),
  }
}

async function resolveResetPlan(input: {
  resource: ProjectDirectoryAdmission.ResolvedDirectory
  primaryDirectory: string
  targetRef: string
}): Promise<{ worktreePath: string; branch: string; targetCommit: string }> {
  return withGitLock(() => resolveResetPlanUnderGitLock(input))
}

const HistoricalResetOperationIdentity = z.object({
  version: z.literal(2),
  projectID: z.string().min(1),
  directoryKey: z.string().min(1),
  ...ProjectDirectoryAdmission.PhysicalOccurrence.shape,
  branch: z.string(),
  requestedRef: z.string().min(1),
  targetCommit: z.string().regex(/^[0-9a-f]{40,64}$/),
})
const ResetOperationIdentity = z.union([
  HistoricalResetOperationIdentity.extend({ version: z.literal(3), requestOperationID: z.string().min(1).max(200) }),
  HistoricalResetOperationIdentity,
])
type ResetOperationIdentity = z.infer<typeof ResetOperationIdentity>

function resetOperationID(identity: ResetOperationIdentity): string {
  return `worktree-reset:${Buffer.from(JSON.stringify(identity), "utf8").toString("base64url")}`
}

function parseResetOperationID(operationID: string): ResetOperationIdentity | undefined {
  const prefix = "worktree-reset:"
  if (!operationID.startsWith(prefix)) return undefined
  try {
    return ResetOperationIdentity.parse(
      JSON.parse(Buffer.from(operationID.slice(prefix.length), "base64url").toString("utf8")),
    )
  } catch {
    return undefined
  }
}

/** Resolve only this domain's abandoned fence, before Project registration
 * needs the namespace. No Git or startup action is part of recovery. */
export async function recoverAbandonedResets(input: { projectID: string; directory: string }): Promise<void> {
  const project = Project.occurrence(input.projectID)
  if (!project) return
  const directoryKey = await ProjectDirectoryAdmission.key(input.directory)
  const rows = Database.use((db) =>
    db
      .select()
      .from(ProjectDirectoryAdmissionTable)
      .where(eq(ProjectDirectoryAdmissionTable.kind, "reclamation"))
      .all(),
  )
  for (const row of rows) {
    if (!ProjectDirectoryAdmission.overlaps(directoryKey, row.directory_key)) continue
    const source = parseResetOperationID(
      ProjectDirectoryAdmission.domainOperationID(input.projectID, row.operation_id) ?? "",
    )
    if (!source || source.projectID !== input.projectID || source.directoryKey !== row.directory_key) continue
    const token: ProjectDirectoryAdmission.Token & { timeCreated: number } = {
      directory: row.directory,
      directoryKey: row.directory_key,
      generation: row.generation,
      operationID: row.operation_id,
      kind: "reclamation",
      timeCreated: row.time_created,
      owner: {
        pid: row.owner_pid,
        processInstanceID: row.owner_process_instance_id,
        occurrenceID: row.owner_occurrence_id,
      },
    }
    if (observeRuntimeProcessOccurrence(token.owner) !== "dead_or_reused") continue
    await WorktreeReadiness.withHistoricalOwner(row.directory_key, async () => {
      const stillCurrent = Database.use((db) =>
        db
          .select()
          .from(ProjectDirectoryAdmissionTable)
          .where(eq(ProjectDirectoryAdmissionTable.directory_key, row.directory_key))
          .get(),
      )
      if (!stillCurrent || stillCurrent.generation !== row.generation) return
      ProjectDirectoryAdmission.assertOwnedNow(token)
      if (observeRuntimeProcessOccurrence(token.owner) !== "dead_or_reused") return
      const resource = await ProjectDirectoryAdmission.resolve(source.directoryKey)
      const physical = await ProjectDirectoryAdmission.observeDirectory(resource.physicalPath).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return undefined
          throw error
        },
      )
      const samePhysical =
        resource.directoryKey === row.directory_key &&
        physical &&
        ProjectDirectoryAdmission.sameOccurrence(source, physical)
      const exact = samePhysical
        ? await WorktreeReadiness.inspect({
            directory: source.directoryKey,
            projectID: input.projectID,
            projectGeneration: project.generation,
          })
        : undefined
      if (exact?.resetOperationID === row.operation_id && exact.resetAdmission?.generation === row.generation) {
        if (exact.populated) await WorktreeReadiness.commitReady(exact.id)
        else await WorktreeReadiness.preserve(exact.id)
      } else {
        const history = await WorktreeReadiness.history(
          row.directory,
          { projectID: input.projectID, projectGeneration: project.generation },
          row.directory_key,
        )
        const prior = history.find((item) => {
          const admission = item.intent.payload.resetAdmission as { generation?: string } | undefined
          return admission?.generation === row.generation && item.terminal?.payload.disposition === "resource_retired"
        })
        const id =
          prior?.intent.occurrenceID ??
          (await WorktreeReadiness.begin(
            {
              projectID: input.projectID,
              projectGeneration: project.generation,
              directory: row.directory,
              branch: source.branch.replace(/^refs\/heads\//, ""),
              name: path.basename(row.directory),
              primaryBranch: source.requestedRef,
              startup: { project: "", extra: "" },
              resetOperationID: row.operation_id,
              resetAdmission: {
                directory: token.directory,
                directoryKey: token.directoryKey,
                generation: token.generation,
                operationID: token.operationID,
                kind: "reclamation",
                owner: token.owner,
                timeCreated: row.time_created,
              },
              resetOrigin: "historical_unknown",
            },
            {
              physicalPath: samePhysical ? resource.physicalPath : source.directoryKey,
              directoryKey: row.directory_key,
            },
          ))
        if (samePhysical) {
          await WorktreeReadiness.markCreated(id, source)
          await WorktreeReadiness.preserve(id)
        } else await WorktreeReadiness.retire(id)
      }
      // Domain evidence is durable before this exact old generation is released.
      ProjectDirectoryAdmission.settleAbandoned(token)
    })
  }
}

export const reset = fn(ResetInput, async (input) => {
  return WorktreeReadiness.withOwner(input.directory, async (resourceOwner) => {
    if (!Project.isGitRepo(Instance.directory)) {
      throw new NotGitError({ message: "Worktrees are only supported for git projects" })
    }

    const primaryInfo = await primaryWorktreeInfo().catch((err) => {
      throw new ResetFailedError({ message: err instanceof Error ? err.message : String(err) })
    })
    const directory = await canonical(input.directory)
    const primary = await canonical(primaryInfo.directory)
    if (directory === primary) {
      throw new ResetFailedError({ message: "Cannot reset the primary workspace" })
    }
    const projectID = Instance.project.id
    const directoryIdentity = await Ownership.Worktree.observeIdentity(input.directory, "resolve-reset-worktree")
    const occurrence = await ProjectDirectoryAdmission.observeDirectory(input.directory)
    if (directoryIdentity.key !== resourceOwner.directoryKey || occurrence.directoryKey !== resourceOwner.directoryKey)
      throw new ResetFailedError({
        message: "Worktree canonical resource changed after owner admission; the replacement is preserved",
      })
    const requestedRef = input.baseRef ?? primaryInfo.branch
    const historical = await WorktreeReadiness.history(input.directory)
    const matchingRequests = historical.filter((item) => {
      if (item.intent.payload.requestedDirectory !== WorktreeReadiness.requestedDirectoryKey(input.directory))
        return false
      const operation = item.intent.payload.resetOperationID
      if (typeof operation !== "string") return false
      const parsed = parseResetOperationID(ProjectDirectoryAdmission.domainOperationID(projectID, operation) ?? "")
      return parsed?.version === 3 && parsed.requestOperationID === input.operationID
    })
    const supersededRequests = new Set(
      matchingRequests.flatMap((item) => (item.intent.payload.historicalOccurrenceIDs as string[]) ?? []),
    )
    const previousRequests = matchingRequests.filter((item) => !supersededRequests.has(item.intent.occurrenceID))
    if (previousRequests.length > 1)
      throw new ResetFailedError({ message: "Reset operationID has multiple immutable recovery owners" })
    const previousRequest = previousRequests[0]
    if (previousRequest) {
      const original = parseResetOperationID(
        ProjectDirectoryAdmission.domainOperationID(
          projectID,
          String(previousRequest.intent.payload.resetOperationID),
        ) ?? "",
      )!
      if (
        original.requestedRef !== requestedRef ||
        !ProjectDirectoryAdmission.sameOccurrence(original, occurrence) ||
        previousRequest.intent.payload.projectGeneration !== Instance.projectGeneration ||
        previousRequest.intent.payload.databaseInstanceID !== Database.Identity()
      )
        throw new ResetFailedError({
          message: "Reset operationID belongs to a different immutable reset intent; the current resource is preserved",
        })
      const previous = await WorktreeReadiness.read(previousRequest.intent.occurrenceID)
      if (previous.disposition === "resource_retired")
        throw new ResetFailedError({
          message: "The physical resource of this reset operation has been retired; the current resource is preserved",
        })
      if (previous.outcome === "rolled_back")
        throw new ResetFailedError({
          message: "This reset operation failed before mutation; use a new operationID for a new reset",
        })
      if (previous.populated) {
        await WorktreeReadiness.commitReady(previous.id)
        return true
      }
      const recovery = previous.recovery ?? (await WorktreeReadiness.preserve(previous.id))
      throw new StartupOutcomeUnknownError({ directory: input.directory, recovery })
    }
    const resetPlan = await resolveResetPlan({
      resource: resourceOwner,
      primaryDirectory: primaryInfo.directory,
      targetRef: requestedRef,
    })
    const operationIdentity: ResetOperationIdentity = {
      version: 3,
      requestOperationID: input.operationID,
      projectID,
      directoryKey: directoryIdentity.key,
      device: occurrence.device,
      inode: occurrence.inode,
      birthtimeNs: occurrence.birthtimeNs,
      branch: resetPlan.branch,
      requestedRef,
      targetCommit: resetPlan.targetCommit,
    }
    const operationID = ProjectDirectoryAdmission.scopeOperationID(projectID, resetOperationID(operationIdentity))
    const acquired = await ProjectDirectoryAdmission.acquire({
      directory: input.directory,
      operationID,
      kind: "reclamation",
      expectedDirectoryKey: resourceOwner.directoryKey,
      occurrence,
    }).catch((error) => {
      if (ProjectDirectoryAdmission.ClosedError.isInstance(error)) {
        throw new ResetFailedError({ message: error.data.message })
      }
      throw error
    })
    if (acquired.outcome !== "acquired") throw new ResetFailedError({ message: "Reset admission was not acquired" })
    const admission = acquired.token
    let publicationID: string | undefined
    let mutationStarted = false
    let settled = false
    try {
      const readinessID = (publicationID = await WorktreeReadiness.begin(
        {
          projectID,
          projectGeneration: Instance.projectGeneration,
          directory: input.directory,
          branch: resetPlan.branch.replace(/^refs\/heads\//, ""),
          name: path.basename(input.directory),
          primaryBranch: primaryInfo.branch,
          startup: { project: Project.get(projectID)?.commands?.start ?? "", extra: "" },
          resetOperationID: operationID,
          resetAdmission: {
            directory: admission.directory,
            directoryKey: admission.directoryKey,
            generation: admission.generation,
            operationID: admission.operationID,
            kind: "reclamation",
            owner: admission.owner,
          },
          resetOrigin: "current",
        },
        resourceOwner,
      ))
      await WorktreeReadiness.markCreated(readinessID, occurrence).catch((error) => {
        throw new ResetFailedError({ message: error instanceof Error ? error.message : String(error) })
      })
      const mutation = await WorktreeOwnershipCriticalSection.mutate({
        directory: directoryIdentity.key,
        mutate: async () => {
          if (!(await ProjectDirectoryAdmission.ownsCurrentOccurrence(admission, input.directory))) {
            throw new ResetFailedError({ message: `Worktree occurrence changed before reset: ${input.directory}` })
          }
          const sessions = Database.use((db) =>
            db
              .select({ directory: SessionTable.directory })
              .from(SessionTable)
              .where(eq(SessionTable.project_id, projectID))
              .all(),
          )
          for (const session of sessions) {
            if (
              (await Ownership.Worktree.compareIdentity(
                directoryIdentity,
                session.directory,
                "compare-reset-session-owner",
              )) === "same"
            ) {
              throw new ResetFailedError({ message: `Worktree is owned by a durable Session: ${input.directory}` })
            }
          }
          for (const binding of activeTaskProcessBindingRoots({ projectID, diagnosticRoot: primaryInfo.directory })) {
            if (
              (await Ownership.Worktree.compareIdentity(
                directoryIdentity,
                binding.directory,
                "compare-reset-process-binding-owner",
              )) === "same"
            ) {
              throw new ResetFailedError({ message: `Worktree is owned by a Task process: ${input.directory}` })
            }
          }
          const markerProof = await Ownership.Worktree.proveOwnerless({
            primaryWorktreeDir: primaryInfo.directory,
            worktreeDir: directoryIdentity.requested,
            canReleaseDeadOwner: (taskID) => !findTask(taskID),
          })
          if (markerProof.status === "owned") {
            throw new ResetFailedError({ message: `Worktree is owned by a durable Task: ${input.directory}` })
          }
          Ownership.Worktree.requireCompleteRelease(await Ownership.Worktree.settleOwnerlessProof(markerProof))
          return withGitLock(async (lease) => {
            const currentPlan = await resolveResetPlanUnderGitLock({
              resource: resourceOwner,
              primaryDirectory: primaryInfo.directory,
              targetRef: resetPlan.targetCommit,
            })
            if (
              (await canonical(currentPlan.worktreePath)) !== (await canonical(resetPlan.worktreePath)) ||
              currentPlan.branch !== resetPlan.branch ||
              currentPlan.targetCommit !== resetPlan.targetCommit
            ) {
              throw new ResetFailedError({
                message: `Worktree reset intent changed before mutation: ${input.directory}`,
              })
            }
            if (!(await ProjectDirectoryAdmission.ownsCurrentOccurrence(admission, input.directory))) {
              throw new ResetFailedError({
                message: `Worktree occurrence changed before destructive reset: ${input.directory}`,
              })
            }
            lease.assertOwned()
            mutationStarted = true
            const resetToTarget = await mutateGit(["reset", "--hard", resetPlan.targetCommit], {
              cwd: resetPlan.worktreePath,
              timeoutProfile: "default",
            })
            if (resetToTarget.exitCode !== 0) {
              throw new ResetFailedError({
                message: errorText(resetToTarget) || "Failed to reset worktree to target",
              })
            }
            await afterResetHard?.({ directory: resetPlan.worktreePath, targetCommit: resetPlan.targetCommit })

            const clean = await sweep(resetPlan.worktreePath)
            if (clean.exitCode !== 0) {
              throw new ResetFailedError({ message: errorText(clean) || "Failed to clean worktree" })
            }

            await materializeGitlinks({
              sourceRoot: primaryInfo.directory,
              targetRoot: resetPlan.worktreePath,
              force: true,
            }).catch((error) => {
              throw new ResetFailedError({ message: error instanceof Error ? error.message : String(error) })
            })

            await resetMaterializedGitlinks(resetPlan.worktreePath).catch((error) => {
              throw new ResetFailedError({ message: error instanceof Error ? error.message : String(error) })
            })

            const status = await gitSourceStatus(
              {
                cwd: resetPlan.worktreePath,
                timeoutProfile: "default",
                abort: lease.signal,
              },
              "lines",
            )
            if (status.exitCode !== 0) {
              throw new ResetFailedError({ message: errorText(status) || "Failed to read git status" })
            }

            const dirty = statusLinesBlockingMerge(outputText(status.stdout))
            if (dirty.length > 0) {
              throw new ResetFailedError({ message: `Worktree reset left local changes:\n${dirty.join("\n")}` })
            }

            const worktreePath = resetPlan.worktreePath
            lease.assertOwned()
            await WorktreeReadiness.markCheckedOut(readinessID)
            lease.assertOwned()
            await WorktreeReadiness.markStartupStarted(readinessID)
            const startup = (await WorktreeReadiness.read(readinessID)).startup
            const started = await runStartScript(worktreePath, startup.project, "project")
            if (!started) {
              throw new StartCommandFailedError({ message: `Worktree startup scripts failed: ${worktreePath}` })
            }
            lease.assertOwned()
            await WorktreeReadiness.markPopulated(readinessID)
            await afterResetStartup?.({ directory: worktreePath })
            return worktreePath
          })
        },
      })
      if (mutation.status === "owned") {
        await WorktreeReadiness.rollback(readinessID, "Worktree is actively owned")
        ProjectDirectoryAdmission.settle(admission, () => undefined)
        settled = true
        throw new ResetFailedError({ message: `Worktree is actively owned: ${input.directory}` })
      }
      await WorktreeReadiness.commitReady(readinessID)
      ProjectDirectoryAdmission.settle(admission, () => undefined)
      settled = true
      return true
    } catch (error) {
      if (!mutationStarted && !settled) {
        if (publicationID)
          await WorktreeReadiness.rollback(publicationID, error instanceof Error ? error.message : String(error))
        ProjectDirectoryAdmission.settle(admission, () => undefined)
        settled = true
      }
      if (mutationStarted && !settled) {
        const recorded = await WorktreeReadiness.read(publicationID!)
        if (!recorded.ready && !recorded.recovery) await WorktreeReadiness.preserve(publicationID!)
        ProjectDirectoryAdmission.settle(admission, () => undefined)
        settled = true
      }
      throw error
    }
  })
})
