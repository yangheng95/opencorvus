import { gitSourceStatus } from "../util/git-source-links"
import fs from "fs/promises"
import path from "path"
import { Database } from "../storage/db"
import { ProjectTable, registeredProject } from "../project/project.sql"
import { ProjectDirectoryAdmission } from "../project/directory-admission"
import { Instance } from "../project/instance"
import { ProjectRuntimePaths } from "../project/runtime-paths"
import { Log } from "../util/log"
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
 *   3. clean: `git status --ignored --porcelain` empty (including ignored files).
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
  const INITIAL_DELAY_MS = 30_000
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
    projectGeneration: string
    checkedAt: number
    occurrence: ProjectDirectoryAdmission.DirectoryOccurrence | null
    mtimeNs: string | null
    primaryBranch: string | null
    primaryHead: string | null
    branch: string | null
    head: string | null
    reason: "old-clean" | "old-zombie" | "registry-prunable"
  }
  export type Preservation = {
    projectID: string
    primaryDir: string
    directory?: string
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
        reason: "ownership-observation" | "active-owner" | "candidate-changed" | "removal-failed"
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
      initialDelayMs: INITIAL_DELAY_MS,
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

  export async function gitClean(directory: string, signal?: AbortSignal): Promise<boolean> {
    const status = await gitSourceStatus({
      cwd: directory,
      timeoutProfile: "default",
      abort: signal,
    }).catch(() => undefined)
    // Probe failure with a present .git linkage is uncertainty → not clean.
    if (!status || status.exitCode !== 0) return false
    if (status.stdout.length) return false
    // The source snapshot deliberately excludes ignored entries. Destructive
    // reclamation must account for user-owned ignored files (such as .env or
    // local notes) while excluding OpenCorvus's own internal runtime state.
    const ignored = await runGit(["ls-files", "--others", "--ignored", "--exclude-standard", "-z"], {
      cwd: directory, timeoutProfile: "default", abort: signal,
    }).catch(() => undefined)
    if (!ignored || ignored.exitCode !== 0) return false
    const ignoredRaw = new TextDecoder("utf-8", { fatal: true }).decode(ignored.stdout)
    return ignoredRaw.split("\0").filter(Boolean).every((entry) => ProjectRuntimePaths.isInternalRuntimeRelativePath(entry))
  }

  async function merged(primaryDir: string, primaryHead: string, head: string, signal?: AbortSignal) {
    const probe = await runGit(["merge-base", "--is-ancestor", head, primaryHead], {
      cwd: primaryDir,
      timeoutProfile: "fast",
      abort: signal,
    })
    return probe.exitCode === 0
  }

  async function observe(
    candidate: Pick<Candidate, "directory" | "projectID" | "projectGeneration" | "primaryDir" | "checkedAt">,
    primary: Worktree.RegisteredWorktreeEntry | undefined,
    entry: Worktree.RegisteredWorktreeEntry | undefined,
    cutoff: number,
    signal?: AbortSignal,
  ): Promise<Candidate | undefined> {
    const { directory, primaryDir } = candidate
    if (entry?.locked || !primary || !Project.samePath(primary.path, primaryDir)) return
    const stat = await fs.lstat(directory, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error
      return undefined
    })
    if (stat && (!stat.isDirectory() || Number(stat.mtimeMs) >= cutoff)) return
    const facts = {
      ...candidate,
      primaryBranch: primary.branch ?? null,
      primaryHead: primary.head ?? null,
      branch: entry?.branch ?? null,
      head: entry?.head ?? null,
      occurrence: stat ? await ProjectDirectoryAdmission.observeDirectory(directory) : null,
      mtimeNs: stat ? String(stat.mtimeNs) : null,
    }
    if (!entry) {
      if (stat && (await fs.readdir(directory)).length === 0) return { ...facts, reason: "old-zombie" }
      return
    }
    if (
      !primary.branch ||
      !primary.head ||
      !entry.branch ||
      !entry.head ||
      !(await merged(primaryDir, primary.head, entry.head, signal))
    )
      return
    if (!stat) return entry.prunable ? { ...facts, reason: "registry-prunable" } : undefined
    if (entry.prunable || !(await fs.lstat(path.join(directory, ".git"))).isFile()) return
    const options = { cwd: directory, timeoutProfile: "fast" as const, abort: signal }
    const head = await runGit(["rev-parse", "--verify", "HEAD^{commit}"], options)
    if (head.exitCode !== 0 || head.text().trim() !== entry.head) return
    const branch = await runGit(["symbolic-ref", "--quiet", "HEAD"], options)
    if (branch.exitCode !== 0 || branch.text().trim() !== `refs/heads/${entry.branch}`) return
    const merge = await runGit(["rev-parse", "--verify", "--quiet", "MERGE_HEAD"], options)
    if (merge.exitCode !== 1 || !(await gitClean(directory, signal))) return
    return { ...facts, reason: "old-clean" }
  }

  class CandidateChanged extends Error {}

  async function revalidate(c: Candidate, signal: AbortSignal) {
    const registry = await Worktree.readRegistry(c.primaryDir, signal)
    const entry = registry.find((item) => Project.samePath(item.path, c.directory))
    const observed = await observe(c, registry[0], entry, Infinity, signal)
    if (
      !observed ||
      observed.reason !== "old-clean" ||
      observed.reason !== c.reason ||
      observed.branch !== c.branch ||
      observed.head !== c.head ||
      observed.primaryBranch !== c.primaryBranch ||
      observed.primaryHead !== c.primaryHead ||
      observed.mtimeNs !== c.mtimeNs ||
      !c.occurrence ||
      !observed.occurrence ||
      !ProjectDirectoryAdmission.sameOccurrence(c.occurrence, observed.occurrence) ||
      Project.occurrence(c.projectID)?.generation !== c.projectGeneration
    ) {
      throw new CandidateChanged(`Worktree GC candidate changed or cannot be verified: ${c.directory}`)
    }
    signal.throwIfAborted()
    Worktree.assertNoDurableDirectoryOwner(c.directory)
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

  async function addManagedPath(input: { primaryDir: string; directory: string; out: Map<string, string> }) {
    if (!(await Worktree.isManagedWorktreeDirectory(input.primaryDir, input.directory))) return
    input.out.set(await ProjectDirectoryAdmission.key(input.directory), input.directory)
  }

  export async function inspect(opts?: { retentionDays?: number; now?: number; signal?: AbortSignal }): Promise<Plan> {
    opts?.signal?.throwIfAborted()
    const days = opts?.retentionDays ?? DEFAULT_RETENTION_DAYS
    if (!Number.isFinite(days) || days < 0) {
      throw new RangeError(`WorktreeGC retentionDays must be a finite non-negative number, received ${days}`)
    }
    const checkedAt = opts?.now ?? Date.now()
    const cutoff = checkedAt - days * 24 * 60 * 60 * 1000

    const projects = Database.use((db) =>
      db
        .select({
          id: ProjectTable.id,
          generation: ProjectTable.generation,
          worktree: ProjectTable.worktree,
          sandboxes: ProjectTable.sandboxes,
        })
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
        opts?.signal?.throwIfAborted()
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
        registered = await Worktree.readRegistry(primaryDir, opts?.signal)
        for (const entry of registered) {
          opts?.signal?.throwIfAborted()
          if (!(await Worktree.isManagedWorktreeDirectory(primaryDir, entry.path))) continue
          const key = await ProjectDirectoryAdmission.key(entry.path)
          registeredByDirectory.set(key, entry)
          directories.set(key, path.normalize(entry.path))
        }
        for (const sandbox of project.sandboxes ?? []) {
          if (!(await Worktree.isManagedWorktreeDirectory(primaryDir, sandbox))) continue
          const key = await ProjectDirectoryAdmission.key(sandbox)
          sandboxKeys.add(key)
          directories.set(key, sandbox)
        }
      } catch (error) {
        opts?.signal?.throwIfAborted()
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
      for (const [key, directory] of directories) {
        opts?.signal?.throwIfAborted()
        try {
          if (sandboxKeys.has(key)) {
            const present = Boolean(
              await fs.stat(directory).catch((error: NodeJS.ErrnoException) => {
                if (error.code !== "ENOENT") throw error
                return undefined
              }),
            )
            preservations.push({
              projectID: project.id,
              primaryDir,
              directory,
              reason: "durable-sandbox-owner",
              detail: present
                ? `Durable sandbox ownership is preserved for present worktree ${directory}; release explicitly via project worktree removal.`
                : `Durable sandbox ownership is preserved for missing worktree ${directory}; release explicitly via project worktree removal.`,
            })
            continue
          }
          const candidate = await observe(
            { projectID: project.id, projectGeneration: project.generation, primaryDir, directory, checkedAt },
            registered[0],
            registeredByDirectory.get(key),
            cutoff,
            opts?.signal,
          )
          if (candidate) candidates.push(candidate)
        } catch (error) {
          opts?.signal?.throwIfAborted()
          preservations.push({
            projectID: project.id,
            primaryDir,
            reason: "managed-state-unavailable",
            detail: String(error),
          })
        }
      }
    }

    return { candidates, preservations }
  }

  export async function apply(plan: Plan, options?: { signal?: AbortSignal }): Promise<ApplyResult> {
    options?.signal?.throwIfAborted()
    const settlements: ApplySettlement[] = []
    const preservedProjects = new Set<string>()
    const projects = Database.use((db) =>
      db
        .select({ id: ProjectTable.id, worktree: ProjectTable.worktree })
        .from(ProjectTable)
        .where(registeredProject)
        .all(),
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
        // Registry-only and unlinked residues have no live checkout with which
        // to prove clean Git state. Never borrow a retained public deletion.
        if (
          c.reason !== "old-clean" ||
          !c.occurrence ||
          !c.branch ||
          !c.head ||
          Project.occurrence(c.projectID)?.generation !== c.projectGeneration
        )
          throw new CandidateChanged("A current physical Git occurrence is required for collection")
        const result = await Instance.provide({
          directory: c.primaryDir,
          fn: () =>
            Worktree.removeManagedProjectWorktreeDirectory({
              projectID: c.projectID,
              directory: c.directory,
              revalidate: (lease) =>
                revalidate(c, options?.signal ? AbortSignal.any([lease.signal, options.signal]) : lease.signal),
            }),
        })
        options?.signal?.throwIfAborted()
        if (!result.removed || result.proof !== "ownerless") {
          const stale = result.reason === "stale_snapshot"
          settlements.push({
            status: "preserved",
            scope: "candidate",
            projectID: c.projectID,
            directory: c.directory,
            reason: stale ? "candidate-changed" : "active-owner",
            operation: stale ? "revalidate-worktree" : "prove-worktree-ownerless",
            code: stale ? "GC_CANDIDATE_CHANGED" : "ACTIVE_OWNER",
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
        const changed = err instanceof CandidateChanged
        settlements.push({
          status: "preserved",
          scope: "candidate",
          projectID: c.projectID,
          directory: c.directory,
          reason: observed ? "ownership-observation" : changed ? "candidate-changed" : "removal-failed",
          operation: observed ? err.data.operation : changed ? "revalidate-worktree" : "remove-worktree",
          code: observed ? err.data.code : changed ? "GC_CANDIDATE_CHANGED" : "UNKNOWN",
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
