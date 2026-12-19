import { gitSourceStatus } from "../util/git-source-links"
import fs from "fs/promises"
import path from "path"
import { Database } from "../storage/db"
import { ProjectTable, registeredProject } from "../project/project.sql"
import { Instance } from "../project/instance"
import { ProjectRuntimePaths } from "../project/runtime-paths"
import { Log } from "../util/log"
import { Filesystem } from "../util/filesystem"
import { Scheduler } from "../scheduler"
import { hostGit as runGit } from "../util/git"
import { Worktree } from "./index"
import { Ownership } from "../engine/ownership"
import { Project } from "../project/project"
import z from "zod"

/**
 * Orphan worktree garbage collection.
 *
 * Implements the current control-plane lifecycle's orphaned-worktree sweep.
 *
 * A managed path under a Task Session or `.opencorvus/.r/project/worktrees/` is removed ONLY when
 * it is genuinely abandoned junk. "Older than N days" is necessary but NOT
 * sufficient for physical directories: current control-plane lifecycle contracts forbid
 * deleting failed / aborted / cancelled / restart worktrees because that
 * in-transit state is the input to the next retry. So a physical worktree is
 * reclaimed only when ALL hold:
 *
 *   1. NOT registered as a Task-owned sandbox.
 *   2. directory mtime older than `retentionDays` (default 3).
 *   3. clean: `git status --porcelain` empty (no uncommitted, no untracked).
 *   4. no in-transit commits: nothing on HEAD that is not yet merged into
 *      the project's primary branch.
 *
 * OR it is one of the non-physical residues proven by the 2026-06-27 audit:
 * a registry-only prunable entry whose branch has no in-transit commits, or
 * Durable database (DB) sandbox membership remains ownership even when its
 * path is missing or unavailable. GC reports that preserved authority; only
 * an explicit release occurrence may remove the binding.
 *
 * Any uncertainty (a git probe fails while `.git` is present) → PRESERVE.
 * We never trade a false delete of in-transit acceptance work for tidiness.
 */
export namespace WorktreeGC {
  const log = Log.create({ service: "worktree.gc" })
  const GC_INTERVAL_MS = 6 * 60 * 60 * 1000
  export const DEFAULT_RETENTION_DAYS = 3
  export const PreservationReason = z.enum([
    "primary-directory-unavailable",
    "managed-state-unavailable",
    "registry-unavailable",
    "durable-sandbox-owner",
    "non-git-project",
    "git-state-unavailable",
  ])

  // Re-entrancy guard: a sweep shells out to many slow git commands; runs
  // are 6h apart and idempotent, so simply skip if a prior run is still in
  // flight rather than overlapping git operations on the same repos.
  let running = false

  export type Candidate = {
    projectID: string
    primaryDir: string
    directory: string
    reason: "old-clean" | "old-zombie" | "registry-prunable"
  }
  export type Preservation = {
    projectID: string
    primaryDir: string
    reason: z.infer<typeof PreservationReason>
    detail: string
  }
  export type Plan = { candidates: Candidate[]; preservations: Preservation[] }
  export type ApplySettlement =
    | {
        status: "removed"
        projectID: string
        directory: string
        reason: Candidate["reason"]
        cleanupPreservations: Array<{
          operation: string
          code: string
          scope: "worktree-cleanup"
          message: string
        }>
      }
    | {
        status: "preserved"
        scope: "project" | "candidate"
        projectID: string
        directory?: string
        reason: "ownership-observation" | "active-owner" | "removal-failed"
        operation: string
        code: string
      }
  export type ApplyResult = {
    settlements: ApplySettlement[]
    summary: { removed: number; preserved: number }
  }

  export function init() {
    Scheduler.register({
      id: "worktree.gc",
      interval: GC_INTERVAL_MS,
      runAtStart: true,
      run: async (signal) => {
        if (running) return
        running = true
        try {
          const plan = await inspect({ signal })
          signal.throwIfAborted()
          if (plan.candidates.length === 0) return
          await apply(plan, { signal })
        } finally {
          running = false
        }
      },
    })
  }

  async function realCanon(input: string): Promise<string> {
    const abs = path.resolve(input)
    const real = await fs.realpath(abs).catch(() => abs)
    return Filesystem.normalizeForCompare(real)
  }

  function isOlderThan(stat: { mtimeMs: number }, cutoff: number): boolean {
    return stat.mtimeMs < cutoff
  }

  async function gitClean(directory: string, signal?: AbortSignal): Promise<boolean> {
    const status = await gitSourceStatus({
      cwd: directory,
      timeoutProfile: "default",
      abort: signal,
    }).catch(() => undefined)
    // Probe failure with a present .git linkage is uncertainty → not clean.
    if (!status || status.exitCode !== 0) return false
    return decode(status.stdout).trim().length === 0
  }

  async function noInTransitCommits(directory: string, primaryBranch: string, signal?: AbortSignal): Promise<boolean> {
    const revs = await runGit(["rev-list", "--count", `${primaryBranch}..HEAD`], {
      cwd: directory,
      timeoutProfile: "fast",
      abort: signal,
    }).catch(() => undefined)
    if (!revs || revs.exitCode !== 0) return false
    return decode(revs.stdout).trim() === "0"
  }

  async function branchHasNoInTransitCommits(
    primaryDir: string,
    primaryBranch: string,
    branch: string,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const revs = await runGit(["rev-list", "--count", `${primaryBranch}..${branch}`], {
      cwd: primaryDir,
      timeoutProfile: "fast",
      abort: signal,
    }).catch(() => undefined)
    if (!revs || revs.exitCode !== 0) return false
    return decode(revs.stdout).trim() === "0"
  }

  function decode(input: Uint8Array | undefined): string {
    if (!input?.length) return ""
    return new TextDecoder().decode(input)
  }

  async function worktreeDirectories(primaryDir: string): Promise<string[]> {
    const root = Worktree.worktreesRoot(primaryDir)
    const entries = await fs.readdir(root, { withFileTypes: true }).catch((err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") return [] as import("fs").Dirent[]
      throw err
    })
    const directories = entries.filter((entry) => entry.isDirectory()).map((entry) => path.join(root, entry.name))
    const tasksRoot = ProjectRuntimePaths.taskCollectionRoot(primaryDir)
    const tasks = await fs.readdir(tasksRoot, { withFileTypes: true }).catch((err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") return [] as import("fs").Dirent[]
      throw err
    })
    for (const task of tasks) {
      if (!task.isDirectory() || task.isSymbolicLink()) continue
      const sessionsRoot = path.join(tasksRoot, task.name, "sessions")
      const sessions = await fs.readdir(sessionsRoot, { withFileTypes: true }).catch(() => [] as import("fs").Dirent[])
      for (const session of sessions) {
        if (!session.isDirectory() || session.isSymbolicLink()) continue
        const worktree = path.join(sessionsRoot, session.name, "worktree")
        const stat = await fs.stat(worktree).catch(() => undefined)
        if (stat?.isDirectory()) directories.push(worktree)
      }
    }
    return directories
  }

  async function primaryBranchOf(primaryDir: string, signal?: AbortSignal): Promise<string | undefined> {
    const head = await runGit(["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: primaryDir,
      timeoutProfile: "fast",
      abort: signal,
    }).catch(() => undefined)
    if (!head || head.exitCode !== 0) return undefined
    const branch = decode(head.stdout).trim()
    if (!branch || branch === "HEAD") return undefined
    return branch
  }

  async function addManagedPath(input: { primaryDir: string; directory: string; out: Map<string, string> }) {
    if (!(await Worktree.isManagedWorktreeDirectory(input.primaryDir, input.directory))) return
    input.out.set(await realCanon(input.directory), input.directory)
  }

  export async function inspect(opts?: { retentionDays?: number; now?: number; signal?: AbortSignal }): Promise<Plan> {
    opts?.signal?.throwIfAborted()
    const days = opts?.retentionDays ?? DEFAULT_RETENTION_DAYS
    if (!Number.isFinite(days) || days < 0) {
      throw new RangeError(`WorktreeGC retentionDays must be a finite non-negative number, received ${days}`)
    }
    const cutoff = (opts?.now ?? Date.now()) - days * 24 * 60 * 60 * 1000

    const projects = Database.use((db) =>
      db
        .select({ id: ProjectTable.id, worktree: ProjectTable.worktree, sandboxes: ProjectTable.sandboxes })
        .from(ProjectTable)
        .where(registeredProject)
        .all(),
    )

    const candidates: Candidate[] = []
    const preservations: Preservation[] = []

    for (const project of projects) {
      opts?.signal?.throwIfAborted()
      const primaryDir = project.worktree
      if (!primaryDir) continue
      const primaryProbe = await fs
        .stat(primaryDir)
        .then((stat) => ({ stat }))
        .catch((error: unknown) => ({ error }))
      if (!("stat" in primaryProbe) || !primaryProbe.stat.isDirectory()) {
        const detail =
          "error" in primaryProbe
            ? `Persisted Project root is unavailable: ${primaryDir}: ${
                primaryProbe.error instanceof Error ? primaryProbe.error.message : String(primaryProbe.error)
              }`
            : `Persisted Project root is not a directory: ${primaryDir}`
        preservations.push({
          projectID: project.id,
          primaryDir,
          reason: "primary-directory-unavailable",
          detail,
        })
        log.warn("project root is unavailable; preserving the entire project without probing Git", {
          projectID: project.id,
          primaryDir,
          error: detail,
        })
        continue
      }
      let git: boolean
      try {
        git = Project.isGitRepo(primaryDir)
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        preservations.push({ projectID: project.id, primaryDir, reason: "git-state-unavailable", detail })
        log.warn("physical Git state is unavailable; preserving the entire project", {
          projectID: project.id,
          primaryDir,
          error: detail,
        })
        continue
      }
      if (!git) {
        preservations.push({
          projectID: project.id,
          primaryDir,
          reason: "non-git-project",
          detail: "Available Project has no physical Git marker.",
        })
        log.info("non-Git project does not require worktree collection", { projectID: project.id, primaryDir })
        continue
      }
      const directories = new Map<string, string>()
      try {
        for (const directory of await worktreeDirectories(primaryDir)) {
          opts?.signal?.throwIfAborted()
          await addManagedPath({ primaryDir, directory, out: directories })
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        preservations.push({
          projectID: project.id,
          primaryDir,
          reason: "managed-state-unavailable",
          detail,
        })
        log.warn("failed to inspect managed worktree state; preserving the entire project", {
          projectID: project.id,
          primaryDir,
          error: detail,
        })
        continue
      }

      const registeredByDirectory = new Map<string, Worktree.RegisteredWorktreeEntry>()
      const sandboxKeys = new Set<string>()
      let registered: Worktree.RegisteredWorktreeEntry[]
      try {
        registered = await Worktree.listRegisteredWorktrees(primaryDir)
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        preservations.push({
          projectID: project.id,
          primaryDir,
          reason: "registry-unavailable",
          detail,
        })
        log.warn("failed to read git worktree registry; preserving the entire project", {
          projectID: project.id,
          primaryDir,
          error: detail,
        })
        continue
      }
      for (const entry of registered) {
        opts?.signal?.throwIfAborted()
        if (!(await Worktree.isManagedWorktreeDirectory(primaryDir, entry.path))) continue
        const key = await realCanon(entry.path)
        registeredByDirectory.set(key, entry)
        directories.set(key, entry.path)
      }
      for (const sandbox of project.sandboxes ?? []) {
        if (!(await Worktree.isManagedWorktreeDirectory(primaryDir, sandbox))) continue
        const key = await realCanon(sandbox)
        sandboxKeys.add(key)
        directories.set(key, sandbox)
      }
      // Resolved once per project; if we cannot determine primary branch we
      // cannot evaluate the in-transit-commits gate → preserve everything.
      const primaryBranch = await primaryBranchOf(primaryDir, opts?.signal)

      for (const directory of directories) {
        opts?.signal?.throwIfAborted()
        const [key, displayDirectory] = directory
        const registeredEntry = registeredByDirectory.get(key)
        const stat = await fs.stat(displayDirectory).catch(() => undefined)
        if (!stat) {
          // Durable sandbox ownership outranks a lossy physical/registry
          // observation. A missing directory can simultaneously appear as a
          // prunable Git registration after a crash or external deletion; it
          // is still not GC authority while the sandbox binding exists.
          if (sandboxKeys.has(key)) {
            preservations.push({
              projectID: project.id,
              primaryDir,
              reason: "durable-sandbox-owner",
              detail: `Durable sandbox ownership is preserved for ${displayDirectory}`,
            })
            continue
          }
          if (
            registeredEntry?.prunable === true &&
            primaryBranch &&
            registeredEntry.branch &&
            (await branchHasNoInTransitCommits(primaryDir, primaryBranch, registeredEntry.branch, opts?.signal))
          ) {
            candidates.push({
              projectID: project.id,
              primaryDir,
              directory: displayDirectory,
              reason: "registry-prunable",
            })
            continue
          }
          continue
        }
        if (!isOlderThan(stat, cutoff)) continue
        // A sandbox registration is durable Task/workflow ownership. Physical
        // age is not orphan evidence while that ownership still exists.
        if (sandboxKeys.has(key)) continue

        const gitLink = path.join(displayDirectory, ".git")
        const hasGitLink = await fs
          .stat(gitLink)
          .then(() => true)
          .catch(() => false)

        if (!hasGitLink) {
          // Zombie residue (lifecycle §8.1): old, under the worktrees root,
          // no git linkage and no Task-owned sandbox registration
          // binding → reclaim.
          candidates.push({ projectID: project.id, primaryDir, directory: displayDirectory, reason: "old-zombie" })
          continue
        }

        if (!primaryBranch) continue
        if (!(await gitClean(displayDirectory, opts?.signal))) continue
        if (!(await noInTransitCommits(displayDirectory, primaryBranch, opts?.signal))) continue

        candidates.push({ projectID: project.id, primaryDir, directory: displayDirectory, reason: "old-clean" })
      }
    }

    return { candidates, preservations }
  }

  export async function apply(plan: Plan, options?: { signal?: AbortSignal }): Promise<ApplyResult> {
    options?.signal?.throwIfAborted()
    const settlements: ApplySettlement[] = []
    const preservedProjects = new Set<string>()
    const projects = Database.use((db) =>
      db.select({ id: ProjectTable.id, worktree: ProjectTable.worktree }).from(ProjectTable).where(registeredProject).all(),
    )
    for (const project of projects) {
      options?.signal?.throwIfAborted()
      if (!project.worktree) continue
      try {
        const receipt = await Instance.provide({
          directory: project.worktree,
          fn: () => Worktree.reconcileOrphanWorktreeOwners(),
        })
        if (receipt.integrity.status !== "complete") {
          const error = receipt.integrity.errors[0]
          preservedProjects.add(project.id)
          settlements.push({
            status: "preserved",
            scope: "project",
            projectID: project.id,
            reason: "ownership-observation",
            operation: error.data.operation,
            code: error.data.code,
          })
        }
      } catch (error) {
        options?.signal?.throwIfAborted()
        preservedProjects.add(project.id)
        const observed = Ownership.Worktree.ObservationError.isInstance(error)
        settlements.push({
          status: "preserved",
          scope: "project",
          projectID: project.id,
          reason: observed ? "ownership-observation" : "removal-failed",
          operation: observed ? error.data.operation : "reconcile-worktree-owners",
          code: observed ? error.data.code : "UNKNOWN",
        })
        log.warn("orphan worktree owner reconciliation failed", {
          primaryDir: project.worktree,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    for (const c of plan.candidates) {
      options?.signal?.throwIfAborted()
      if (preservedProjects.has(c.projectID)) {
        settlements.push({
          status: "preserved",
          scope: "candidate",
          projectID: c.projectID,
          directory: c.directory,
          reason: "ownership-observation",
          operation: "reconcile-worktree-owners",
          code: "PROJECT_AUTHORITY_PRESERVED",
        })
        continue
      }
      try {
        const result = await Instance.provide({
          directory: c.primaryDir,
          fn: () =>
            Worktree.removeManagedProjectWorktreeDirectory({
              projectID: c.projectID,
              directory: c.directory,
            }),
        })
        options?.signal?.throwIfAborted()
        if (!result.removed || result.proof !== "ownerless") {
          settlements.push({
            status: "preserved",
            scope: "candidate",
            projectID: c.projectID,
            directory: c.directory,
            reason: "active-owner",
            operation: "prove-worktree-ownerless",
            code: "ACTIVE_OWNER",
          })
          continue
        }
        settlements.push({
          status: "removed",
          projectID: c.projectID,
          directory: c.directory,
          reason: c.reason,
          cleanupPreservations:
            result.receipt?.status === "removed_with_preservation" ? result.receipt.preservations : [],
        })
        log.info("orphan worktree removed", {
          projectID: c.projectID,
          directory: c.directory,
          reason: c.reason,
        })
      } catch (err) {
        options?.signal?.throwIfAborted()
        const observed = Ownership.Worktree.ObservationError.isInstance(err)
        settlements.push({
          status: "preserved",
          scope: "candidate",
          projectID: c.projectID,
          directory: c.directory,
          reason: observed ? "ownership-observation" : "removal-failed",
          operation: observed ? err.data.operation : "remove-worktree",
          code: observed ? err.data.code : "UNKNOWN",
        })
        log.warn("orphan worktree removal failed", {
          projectID: c.projectID,
          directory: c.directory,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }
    const summary = {
      removed: settlements.filter((settlement) => settlement.status === "removed").length,
      preserved: settlements.filter((settlement) => settlement.status === "preserved").length,
    }
    if (summary.removed > 0 || summary.preserved > 0) log.info("applied", summary)
    return { settlements, summary }
  }
}
