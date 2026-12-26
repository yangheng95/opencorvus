import { Info, Event, CreateInput, NotGitError, CreateFailedError, StartCommandFailedError } from "./contracts"
import { GlobalBus } from "@/bus/global"
import { WorktreeOwnershipCriticalSection } from "@/worktree/ownership-critical-section"
import { withGitLock, exists, canonical, runGit, worktreesRoot, mutateGit, errorText } from "./git-operations"
import { removeWithAcquisition } from "./removal"
import { listRegisteredWorktrees, primaryWorktreeInfo, worktreeOccurrenceID } from "./registry"
import { ProjectGitLock } from "@/worktree/git-lock"
import { Project } from "../project/project"
import { NamedPlan, planNamed } from "./plan"
import z from "zod"
import { fn } from "@opencorvus-ai/util/fn"
import { Instance } from "../project/instance"
import { canonicalWorktreeName, shortName } from "./names"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Database, eq } from "../storage/db"
import { ProjectTable } from "../project/project.sql"
import { WorktreeReadiness } from "./readiness"
import { log } from "./lifecycle-hooks"
import { initializeSubmodules } from "./submodules"
import { runStartScript } from "./startup"
import path from "path"
import { candidate } from "./candidate"
import { assertWorkspaceOwnership, WorkspaceLifecycleIdentityConflictError } from "@/workspace/physical-ownership"
import { ProjectDirectoryAdmission } from "@/project/directory-admission"
import { isValid } from "./recovery"
import { Ownership } from "@/engine/ownership"
import fs from "fs/promises"
import { reclaimInfo } from "./reclaim"

function createFailureMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function publishCreateFailure(projectDirectory: string, info: Info, error: unknown) {
  GlobalBus.emit("event", {
    directory: projectDirectory,
    payload: {
      type: Event.Failed.type,
      properties: {
        directory: info.directory,
        message: createFailureMessage(error),
      },
    },
  })
}

function publishCreateReady(projectDirectory: string, info: Info) {
  GlobalBus.emit("event", {
    directory: projectDirectory,
    payload: {
      type: info.recovery ? Event.RecoveryPreserved.type : Event.Ready.type,
      properties: {
        directory: info.directory,
        name: info.name,
        branch: info.branch,
        ...(info.recovery ? { recovery: info.recovery } : {}),
      },
    },
  })
}

async function convergeFailedCreate(input: {
  occurrenceID: string
  info: Info
  projectID: string
  primaryDirectory: string
  cause: unknown
  ownershipAcquisition: WorktreeOwnershipCriticalSection.Acquisition
}): Promise<unknown> {
  return withGitLock(async () => {
    const cleanupErrors: unknown[] = []

    try {
      await removeWithAcquisition({ directory: input.info.directory, occurrenceID: input.occurrenceID }, input.ownershipAcquisition)
    } catch (error) {
      cleanupErrors.push(error)
    }

    const directoryResidue = await exists(input.info.directory)
    let registryResidue = false
    try {
      const target = await canonical(input.info.directory)
      for (const entry of await listRegisteredWorktrees(input.primaryDirectory)) {
        if ((await canonical(entry.path)) !== target) continue
        registryResidue = true
        break
      }
    } catch (error) {
      cleanupErrors.push(error)
      registryResidue = true
    }
    const remainingBranch =
      (
        await runGit(["show-ref", "--verify", "--quiet", `refs/heads/${input.info.branch}`], {
          cwd: input.primaryDirectory,
          timeoutProfile: "fast",
        })
      ).exitCode === 0
    const physicalResidue = directoryResidue || registryResidue || remainingBranch

    try {
      ProjectGitLock.requireOwned()
      if (physicalResidue) {
        await Project.addSandbox(input.projectID, input.info.directory)
      } else {
        await Project.removeSandbox(input.projectID, input.info.directory)
      }
    } catch (error) {
      cleanupErrors.push(error)
    }

    const ownerResidue = Project.get(input.projectID)?.sandboxes.includes(input.info.directory) === true
    const ownerMismatch = ownerResidue !== physicalResidue
    const residues = [
      ...(directoryResidue ? [`directory=${input.info.directory}`] : []),
      ...(registryResidue ? [`git_registry=${input.info.directory}`] : []),
      ...(remainingBranch ? [`branch=${input.info.branch}`] : []),
      ...(ownerMismatch ? [`sandbox_owner=${ownerResidue ? "present_without_resource" : "missing_for_residue"}`] : []),
    ]

    if (cleanupErrors.length > 0 || residues.length > 0) {
      return new AggregateError(
        [input.cause, ...cleanupErrors],
        `Worktree creation failed and rollback left diagnostics: ${residues.join(", ") || "cleanup error"}`,
      )
    }
    return input.cause
  })
}

const InternalCreateInput = CreateInput.safeExtend({
  signal: z.instanceof(AbortSignal).optional(),
  plan: NamedPlan.optional(),
  workspaceID: z.string().min(1).optional(),
}).refine(
  (value) =>
    (!value.workspaceID || value.plan) &&
    (!value.plan || (!value.taskID && (value.name === undefined || value.name === value.plan.info.name))),
  "A frozen plan is the sole worktree identity",
)

export const create = fn(InternalCreateInput.optional(), async (input) => {
  const signal = input?.signal
  signal?.throwIfAborted()
  if (!Project.isGitRepo(Instance.directory)) {
    throw new NotGitError({ message: "Worktrees are only supported for git projects" })
  }
  const projectDirectory = Instance.directory
  const projectID = Instance.project.id

  // Resolve the PRIMARY worktree (main repo root) first so a dispatched
  // Session whose Instance.directory is itself a child worktree
  // doesn't cause nested `.opencorvus/.r/.opencorvus/.r/...`
  // recursion. `primaryWorktreeInfo()` always returns the primary repo root.
  //
  // Worktrees live UNDER `<primary>/.opencorvus/.r/` — co-located
  // with other runtime scratch (attachments, visual-diff output). Previous
  // design placed them in the PARENT of the project root, which leaked
  // scratch dirs into the user's workspace for real projects and piled
  // hundreds of zombie dirs into %TEMP% for benchmarks. One `.gitignore`
  // entry (`/.opencorvus/`) covers the entire tree now.
  const plan = input?.plan
  const primary = plan
    ? { directory: plan.primaryDirectory, branch: plan.primaryBranch }
    : await primaryWorktreeInfo(signal).catch((err) => {
        signal?.throwIfAborted()
        throw new CreateFailedError({ message: err instanceof Error ? err.message : String(err) })
      })
  const primaryDir = primary.directory
  const root = worktreesRoot(primaryDir)
  let base = ""
  if (plan) {
    base = plan.info.name
  } else if (input?.name !== undefined) {
    base = canonicalWorktreeName(input.name)
    if (!base) {
      throw new CreateFailedError({ message: "Managed worktree name must contain at least one letter or number" })
    }
  }
  const scopedInfo = (() => {
    if (input?.taskID && input.sessionID) {
      const name = base || `session-${shortName(input.sessionID)}`
      return Info.parse({
        name,
        branch: ProjectRuntimePaths.worktreeBranch({
          taskID: input.taskID,
          sessionID: input.sessionID,
        }),
        directory: ProjectRuntimePaths.worktreeDir(primaryDir, input.taskID, input.sessionID),
      })
    }
    return undefined
  })()

  const extra = input?.startCommand?.trim()
  const startupRow = Database.use((db) => db.select().from(ProjectTable).where(eq(ProjectTable.id, projectID)).get())
  const startup = {
    project: (startupRow ? Project.fromRow(startupRow).commands?.start : "")?.trim() ?? "",
    extra: extra ?? "",
  }
  const checkoutWorktree = async (target: Info, readinessID: string) => {
    const physicalDirectory = (await WorktreeReadiness.read(readinessID)).directory
    const populated = await mutateGit(["reset", "--hard"], {
      cwd: physicalDirectory,
      abort: signal,
      timeoutProfile: "default",
    })
    if (populated.exitCode !== 0) {
      const message = errorText(populated) || "Failed to populate worktree"
      log.error("worktree checkout failed", { directory: target.directory, message })
      throw new CreateFailedError({ message })
    }

    await initializeSubmodules({ sourceRoot: primaryDir, targetRoot: physicalDirectory, signal })
    ProjectGitLock.requireOwned()
    await WorktreeReadiness.markCheckedOut(readinessID)
  }
  const startWorktree = async (target: Info, readinessID: string, commands: typeof startup) => {
    const physicalDirectory = (await WorktreeReadiness.read(readinessID)).directory
    ProjectGitLock.requireOwned()
    signal?.throwIfAborted()
    await WorktreeReadiness.markStartupStarted(readinessID)
    if (
      !(await runStartScript(physicalDirectory, commands.project, "project", signal)) ||
      !(await runStartScript(physicalDirectory, commands.extra, "worktree", signal))
    ) {
      throw new StartCommandFailedError({ message: `Worktree startup scripts failed: ${target.directory}` })
    }
    ProjectGitLock.requireOwned()
    signal?.throwIfAborted()
    await WorktreeReadiness.markPopulated(readinessID)
  }

  const intendedInfo =
    plan?.info ??
    scopedInfo ??
    (base
      ? Info.parse({ name: base, branch: `opencorvus/${base}`, directory: path.join(root, base) })
      : await candidate(root, signal))

  const assertPlan = async () => {
    signal?.throwIfAborted()
    if (plan) {
      const current = await planNamed(plan.info.name)
      if (
        current.projectID !== plan.projectID ||
        current.projectGeneration !== plan.projectGeneration ||
        Instance.projectGeneration !== plan.projectGeneration ||
        current.primaryBranch !== plan.primaryBranch ||
        !Project.samePath(current.primaryDirectory, plan.primaryDirectory) ||
        current.info.name !== plan.info.name ||
        current.info.branch !== plan.info.branch ||
        !Project.samePath(current.info.directory, plan.info.directory) ||
        plan.info.recovery
      ) {
        const message = `Frozen worktree plan changed (expected ${plan.primaryBranch}, observed ${current.primaryBranch})`
        if (input?.workspaceID)
          throw new WorkspaceLifecycleIdentityConflictError({
            projectID,
            workspaceID: input.workspaceID,
            message,
          })
        throw new CreateFailedError({ message })
      }
    }
    assertWorkspaceOwnership({ projectID, workspaceID: input?.workspaceID, ...intendedInfo })
    ProjectGitLock.requireOwned()
  }
  if (plan) await withGitLock(assertPlan)
  return WorktreeReadiness.withOwner(intendedInfo.directory, async (resourceOwner) => {
    const assertResourceOwner = async () => {
      if ((await ProjectDirectoryAdmission.key(intendedInfo.directory)) !== resourceOwner.directoryKey)
        throw new CreateFailedError({ message: "Worktree canonical resource changed after owner admission" })
    }
    await assertResourceOwner()
    const physicalInfo = Info.parse({ ...intendedInfo, directory: resourceOwner.physicalPath })
    // Optional fast path: caller asked to reuse a previously-created worktree
    // with the same deterministic name (resumed Build Session that
    // produced files but skipped merge_back). Only honoured when the existing
    // dir + git linkage is still healthy via isValid() AND the durable ready
    // receipt exists; a registered tree without its receipt is an incomplete
    // population and is resumed to convergence before anything reuses it.
    if (base && input?.reuseIfValid) {
      const directory = physicalInfo.directory
      const branch = intendedInfo.branch
      const ownership = WorktreeOwnershipCriticalSection.acquire(directory)
      try {
        const reused = await withGitLock(async () => {
          await assertPlan()
          const validity = await isValid(directory, primaryDir, signal)
          if (!validity.valid) {
            if ("conflict" in validity) throw new CreateFailedError({ message: validity.reason })
            return { validity }
          }
          const registered = validity.entry
          if (registered?.branch?.replace(/^refs\/heads\//, "") !== branch) {
            throw new CreateFailedError({
              message: `Worktree branch identity changed: expected ${branch}, found ${registered?.branch ?? "detached"}. The existing tree is preserved.`,
            })
          }
          const info = Info.parse({ name: base, branch, directory })
          await assertPlan()
          await Project.addSandbox(projectID, directory)
          if (input?.taskID && input.sessionID) {
            ProjectGitLock.requireOwned()
            await Ownership.Worktree.record({
              primaryWorktreeDir: primaryDir,
              worktreeDir: directory,
              taskID: input.taskID,
              sessionID: input.sessionID,
            })
          }
          return { validity, info: { ...info, occurrenceID: await worktreeOccurrenceID(directory, branch) } }
        })
        if (reused.info) {
          const readiness = await WorktreeReadiness.resume(
            {
              projectID,
              projectGeneration: Instance.projectGeneration,
              directory: intendedInfo.directory,
              branch: reused.info.branch,
              name: reused.info.name,
              primaryBranch: primary.branch,
              startup,
            },
            resourceOwner,
          )
          if (readiness.recovery) {
            reused.info.recovery = readiness.recovery
          } else if (!readiness.ready) {
            if (readiness.populated) {
              await WorktreeReadiness.commitReady(readiness.id, reused.info.occurrenceID)
            } else if (readiness.startupStarted) {
              reused.info.recovery = await WorktreeReadiness.preserve(readiness.id)
            } else {
              if (!readiness.checkedOut) {
                const [tracked, untracked] = await Promise.all([
                  runGit(["ls-files", "-z"], { cwd: reused.info.directory, abort: signal, timeoutProfile: "fast" }),
                  runGit(["ls-files", "--others", "-z"], {
                    cwd: reused.info.directory,
                    abort: signal,
                    timeoutProfile: "fast",
                  }),
                ])
                if (tracked.exitCode !== 0 || untracked.exitCode !== 0)
                  throw new CreateFailedError({ message: "Cannot inspect the existing worktree population" })
                if (tracked.stdout.length > 0 || untracked.stdout.length > 0) {
                  reused.info.recovery = await WorktreeReadiness.preserve(readiness.id)
                } else {
                  await withGitLock(async () => {
                    await assertPlan()
                    await checkoutWorktree(reused.info, readiness.id)
                  })
                }
              }
              if (!reused.info.recovery) {
                await withGitLock(async (lease) => {
                  await assertPlan()
                  await startWorktree(reused.info, readiness.id, readiness.startup)
                  lease.assertOwned()
                  await WorktreeReadiness.commitReady(readiness.id, reused.info.occurrenceID)
                })
              }
            }
          }
          log.info("worktree reuse: existing valid worktree, skipping create", { name: base, directory, branch })
          publishCreateReady(projectDirectory, reused.info)
          return reused.info
        }
        log.info("worktree reuse: existing tree invalid, continuing to reclaim", {
          name: base,
          directory,
          reason: reused.validity.reason,
        })
      } catch (error) {
        publishCreateFailure(projectDirectory, Info.parse({ name: base, branch, directory }), error)
        throw error
      } finally {
        ownership[Symbol.dispose]()
      }
    }

    const ownership = WorktreeOwnershipCriticalSection.acquire(physicalInfo.directory)
    let info = physicalInfo

    let occurrenceID: string
    let createdOccurrence: string | undefined
    let readinessID: string | undefined
    try {
      occurrenceID = await withGitLock(async (lease) => {
        try {
          await assertResourceOwner()
          await assertPlan()
          await fs.mkdir(root, { recursive: true })
          if (base) info = await reclaimInfo(physicalInfo, ownership, signal)
          // CONTRACT: project opening always commits the baseline Git metadata
          // first (see engine/git-project-metadata.ts), so HEAD is non-empty by
          // the time any worktree is requested. If we still see no HEAD here,
          // bootstrap broke earlier — fail loud rather than paper over with a
          // `git add -A` "initial scaffold" empty commit that historically
          // swallowed `node_modules/` into HEAD before .gitignore landed.
          const hasCommits =
            (
              await runGit(["rev-parse", "--verify", "HEAD"], {
                cwd: primaryDir,
                abort: signal,
                timeoutProfile: "fast",
              })
            ).exitCode === 0
          if (!hasCommits) {
            throw new CreateFailedError({
              message:
                `Worktree create requires HEAD to exist on the primary repo (${primaryDir}). ` +
                `The project bootstrap path (Instance.provide → Project.initGit → ensureGitProjectMetadata) ` +
                `must seed the baseline metadata commit before any worktree dispatch — investigate ` +
                `why project metadata did not land a first commit instead of patching here.`,
            })
          }

          // The readiness occurrence is durable BEFORE the git mutation: a
          // death from here on leaves an open occurrence whose reuse path
          // resumes population instead of trusting bare git linkage.
          lease.assertOwned()
          readinessID = await WorktreeReadiness.begin(
            {
              projectID,
              projectGeneration: Instance.projectGeneration,
              directory: intendedInfo.directory,
              branch: info.branch,
              name: info.name,
              primaryBranch: primary.branch,
              startup,
            },
            resourceOwner,
          )
          await assertPlan()
          const created = await mutateGit(
            ["worktree", "add", "--no-checkout", "-b", info.branch, info.directory, primary.branch],
            { cwd: primaryDir, abort: signal, timeoutProfile: "default" },
          )
          if (created.exitCode !== 0) {
            throw new CreateFailedError({ message: errorText(created) || "Failed to create git worktree" })
          }
          createdOccurrence = await worktreeOccurrenceID(info.directory, info.branch)
          lease.assertOwned()
          await WorktreeReadiness.markCreated(readinessID)
          lease.assertOwned()
          await Project.addSandbox(projectID, info.directory)
          if (input?.taskID && input.sessionID) {
            ProjectGitLock.requireOwned()
            await Ownership.Worktree.record({
              primaryWorktreeDir: primaryDir,
              worktreeDir: info.directory,
              taskID: input.taskID,
              sessionID: input.sessionID,
            })
          }
          await checkoutWorktree(info, readinessID)
          lease.assertOwned()
          await startWorktree(info, readinessID, startup)
          lease.assertOwned()
          await WorktreeReadiness.commitReady(readinessID, createdOccurrence)
          return createdOccurrence
        } catch (error) {
          lease.assertOwned()
          if (readinessID && signal?.aborted) {
            const state = await WorktreeReadiness.read(readinessID)
            if (state.startupStarted && !state.populated) await WorktreeReadiness.preserve(readinessID)
            // An interrupted checkout remains inspectable by exact occurrence on reuse.
            throw signal.reason
          }
          if (readinessID) {
            await WorktreeReadiness.rollback(readinessID, error instanceof Error ? error.message : String(error)).catch(
              () => undefined,
            )
          }
          const failure = createdOccurrence
            ? await convergeFailedCreate({
                occurrenceID: createdOccurrence,
                info,
                projectID,
                primaryDirectory: primaryDir,
                cause: error,
                ownershipAcquisition: ownership,
              })
            : error
          throw failure
        }
      })
    } catch (error) {
      publishCreateFailure(projectDirectory, info, error)
      throw error
    } finally {
      ownership[Symbol.dispose]()
    }

    publishCreateReady(projectDirectory, info)
    return { ...info, occurrenceID }
  })
})
