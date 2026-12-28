import { type ResetOperationIdentity, parseResetOperationID, resetOperationID } from "./reset-recovery"
import { ProjectDirectoryAdmission } from "@/project/directory-admission"
import { runGit, errorText, outputText, withGitLock, canonical, mutateGit } from "./git-operations"
import {
  ResetFailedError,
  ResetInput,
  NotGitError,
  StartupOutcomeUnknownError,
  StartCommandFailedError,
} from "./contracts"
import { Project } from "../project/project"
import { Database } from "../storage/db"
import { WorktreeReadiness } from "./readiness"
import path from "path"
import { fn } from "@opencorvus-ai/util/fn"
import { Instance } from "../project/instance"
import { readRegistry } from "./registry"
import { Ownership } from "@/engine/ownership"
import { WorktreeOwnershipCriticalSection } from "@/worktree/ownership-critical-section"
import { proveManagedWorktreeOwnerless } from "./owners"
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

export const reset = fn(ResetInput, async (input) => {
  return WorktreeReadiness.withOwner(input.directory, async (resourceOwner) => {
    if (!Project.isGitRepo(Instance.directory)) {
      throw new NotGitError({ message: "Worktrees are only supported for git projects" })
    }

    const projectID = Instance.project.id
    const projectGeneration = Instance.projectGeneration
    const databaseInstanceID = Database.Identity()
    const directoryIdentity = await Ownership.Worktree.observeIdentity(input.directory, "resolve-reset-worktree")
    const occurrence = await ProjectDirectoryAdmission.observeDirectory(input.directory)
    if (directoryIdentity.key !== resourceOwner.directoryKey || occurrence.directoryKey !== resourceOwner.directoryKey)
      throw new ResetFailedError({
        message: "Worktree canonical resource changed after owner admission; the replacement is preserved",
      })
    const requestedDirectory = WorktreeReadiness.requestedDirectoryKey(input.directory)
    const historical = await WorktreeReadiness.history(
      input.directory,
      { projectID, projectGeneration },
      resourceOwner.directoryKey,
    )
    const matchingRequests = historical.flatMap(({ intent }) => {
      if (intent.payload.requestedDirectory !== requestedDirectory) return []
      const operation = intent.payload.resetOperationID
      if (typeof operation !== "string") return []
      const parsed = parseResetOperationID(ProjectDirectoryAdmission.domainOperationID(projectID, operation) ?? "")
      return parsed?.version === 3 && parsed.requestOperationID === input.operationID
        ? [{ intent, original: parsed }]
        : []
    })
    const supersededRequests = new Set(
      matchingRequests.flatMap((item) => (item.intent.payload.historicalOccurrenceIDs as string[]) ?? []),
    )
    const previousRequests = matchingRequests.filter((item) => !supersededRequests.has(item.intent.occurrenceID))
    if (previousRequests.length > 1)
      throw new ResetFailedError({ message: "Reset operationID has multiple immutable recovery owners" })
    // The primary path remains excluded even when its checkout is detached.
    const [primary] = await readRegistry(Instance.worktree).catch((err) => {
      throw new ResetFailedError({ message: err instanceof Error ? err.message : String(err) })
    })
    if (!primary) throw new ResetFailedError({ message: "Primary worktree not found" })
    if ((await canonical(resourceOwner.physicalPath)) === (await canonical(primary.path))) {
      throw new ResetFailedError({ message: "Cannot reset the primary workspace" })
    }
    const previousRequest = previousRequests[0]
    if (previousRequest) {
      const { original } = previousRequest
      if (
        (input.baseRef !== undefined && input.baseRef !== original.requestedRef) ||
        original.projectID !== projectID ||
        !ProjectDirectoryAdmission.sameOccurrence(original, occurrence) ||
        previousRequest.intent.payload.projectGeneration !== projectGeneration ||
        previousRequest.intent.payload.databaseInstanceID !== databaseInstanceID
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
    if (!primary.branch) throw new ResetFailedError({ message: `Primary worktree is detached: ${primary.path}` })
    const requestedRef = input.baseRef ?? primary.branch
    const resetPlan = await resolveResetPlan({
      resource: resourceOwner,
      primaryDirectory: primary.path,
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
          projectGeneration,
          directory: input.directory,
          branch: resetPlan.branch.replace(/^refs\/heads\//, ""),
          name: path.basename(input.directory),
          primaryBranch: primary.branch,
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
          const ownerProof = await proveManagedWorktreeOwnerless({
            projectID,
            primaryWorktreeDir: primary.path,
            directoryIdentity,
            operations: {
              session: "compare-reset-session-owner",
              processBinding: "compare-reset-process-binding-owner",
            },
          })
          if (ownerProof.status === "owned") {
            const ownerMessage =
              ownerProof.kind === "session"
                ? `Worktree is owned by a durable Session: ${input.directory}`
                : ownerProof.kind === "process_binding"
                  ? `Worktree is owned by a Task process: ${input.directory}`
                  : `Worktree is owned by a durable Task: ${input.directory}`
            throw new ResetFailedError({ message: ownerMessage })
          }
          Ownership.Worktree.requireCompleteRelease(await Ownership.Worktree.settleOwnerlessProof(ownerProof.markerProof))
          return withGitLock(async (lease) => {
            const currentPlan = await resolveResetPlanUnderGitLock({
              resource: resourceOwner,
              primaryDirectory: primary.path,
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
              sourceRoot: primary.path,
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
