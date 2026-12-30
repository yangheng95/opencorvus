import fsSync from "node:fs"
import { createHash } from "node:crypto"
import path from "path"
import fs from "fs/promises"
import { Ownership } from "@/engine/ownership"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { inspectWorktreeBranchMergeState, worktreeUnmergedDigest } from "./branch-merge-state"

type Registration = { path: string; branch?: string; head?: string }
type GitResult = { exitCode: number; stdout?: Uint8Array; stderr?: Uint8Array }
type Physical = { device: string; inode: string; birthtimeNs: string }

export function removalPreflight<Plan extends {
  projectID: string; primaryDirectory: string
  registration: { directory: string; branch?: string; targetCommit: string }
  authority: { kind: "project_delete" } | { kind: "public"; releaseSandboxOwnership: boolean }
  matchedSandboxes: { directory: string }[]
  sandboxAuthority: unknown
}>(ops: {
  ManagedRemovalPlan: { parse(input: unknown): Plan }
  Instance: { project: { id: string }; worktree: string }
  Project: {
    occurrence(id: string): { generation: string } | undefined
    exactSandboxAuthority(id: string): { sandboxes: string[] } | undefined
    samePath(a: string, b: string): boolean
  }
  ProjectDirectoryAdmission: { observeDirectory(path: string): Promise<Physical>; key(path: string): Promise<string> }
  RemoveFailedError: new (input: { message: string }) => Error
  WorktreeDirtyError: new (input: { directory: string; dirtyDigest: string; dirtyPaths: string[]; truncated: boolean; message: string }) => Error
  WorktreeUnmergedError: new (input: {
    directory: string
    branch: string
    commit: string
    primaryBranch: string
    forceUnmergedDigest: string
    message: string
  }) => Error
  directoryNamespaceMissing(directory: string): Promise<boolean>
  withGitLock<T>(run: () => Promise<T>): Promise<T>
  runGit(args: string[], options: { cwd: string; timeoutProfile: "fast" }): Promise<GitResult>
  outputText(bytes?: Uint8Array): string
  errorText(result: GitResult): string
  assertSelectedOccurrence(directory: string, entry: Registration | undefined, expected: string): Promise<void>
  readRegistry(directory: string): Promise<Registration[]>
  listRegisteredWorktrees(directory: string): Promise<Registration[]>
  findWorktreeEntry(entries: Registration[], directory: string): Promise<Registration | undefined>
  worktreeOccurrenceID(directory: string, branch: string | undefined, generation: string): Promise<string>
}) {
  const { ManagedRemovalPlan, Instance, Project, ProjectDirectoryAdmission, RemoveFailedError, WorktreeDirtyError,
    WorktreeUnmergedError,
    directoryNamespaceMissing, withGitLock, runGit, outputText, errorText, assertSelectedOccurrence,
    readRegistry, listRegisteredWorktrees, findWorktreeEntry, worktreeOccurrenceID } = ops

  async function captureManagedRemovalPlan(input: {
    occurrenceID?: string
    projectID?: string
    directory: string
    authority?: "public" | "project_delete"
    releaseSandboxOwnership?: boolean
  }): Promise<Plan> {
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
      let registration: Registration | undefined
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
      const matchedSandboxes: (Physical & { directory: string; symbolicLink: boolean })[] = []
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

  async function inspectManagedRemovalSettlement(planInput: Plan): Promise<{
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
    const [result, ignoredResult] = await Promise.all([
      runGit(["--no-optional-locks", "status", "--porcelain=v2", "--no-renames", "-z", "--untracked-files=all"], {
        cwd: directory,
        timeoutProfile: "fast",
      }),
      // Share destructive-operation inventory with WorktreeGC.gitClean: ignored
      // local files (such as .env or local notes) must require explicit discard
      // confirmation before recursive directory removal.
      runGit(["--no-optional-locks", "ls-files", "--others", "--ignored", "--exclude-standard", "-z"], {
        cwd: directory,
        timeoutProfile: "fast",
      }),
    ])
    if (result.exitCode !== 0) {
      throw new RemoveFailedError({
        message: errorText(result) || `Failed to inspect uncommitted worktree changes: ${directory}`,
      })
    }
    if (ignoredResult.exitCode !== 0) {
      throw new RemoveFailedError({
        message: errorText(ignoredResult) || `Failed to inspect ignored worktree files: ${directory}`,
      })
    }
    // Porcelain v2 includes HEAD and index object IDs, file modes and all
    // conflict stages. Disable rename folding so both paths have a record.
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(result.stdout)
    const ignoredRaw = new TextDecoder("utf-8", { fatal: true }).decode(ignoredResult.stdout)
    if (!raw && !ignoredRaw) return { dirty: false }
    const digest = createHash("sha256").update(occurrenceID)
    const paths: string[] = []
    const records: Array<{ record: string; relative: string }> = []
    for (const record of raw.split("\0").filter(Boolean)) {
      const fields = record.startsWith("1 ") ? 8 : record.startsWith("u ") ? 10 : record.startsWith("? ") ? 1 : 0
      const relative = record.split(" ").slice(fields).join(" ")
      if (!fields || !relative) throw new RemoveFailedError({ message: "Unexpected Git status record" })
      records.push({ record, relative })
    }
    for (const ignoredPath of ignoredRaw.split("\0").filter(Boolean)) {
      if (ProjectRuntimePaths.isInternalRuntimeRelativePath(ignoredPath)) continue
      records.push({ record: `! ${ignoredPath}`, relative: ignoredPath })
    }
    if (records.length === 0) return { dirty: false }
    records.sort((left, right) => (left.record < right.record ? -1 : left.record > right.record ? 1 : 0))
    for (const { record, relative } of records) {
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

  /** Bind discard consent to this physical checkout and its exact reviewed contents.
   * Frozen removal plans predate the public occurrence selector. Derive it from
   * the verified registration without changing the durable plan format. */
  async function assertRemovalAuthorized(input: {
    primaryDirectory?: string
    directory: string
    branch?: string
    commit?: string
    projectGeneration: string
    occurrenceID?: string
    forceDirtyDigest?: string
    forceUnmergedDigest?: string
    confirmationMode?: "single" | "project_map"
  }) {
    const occurrenceID = input.occurrenceID ??
      await worktreeOccurrenceID(input.directory, input.branch, input.projectGeneration)
    const dirty = await inspectDirtyWorktree(input.directory, occurrenceID)
    if (dirty.dirty && input.forceDirtyDigest !== dirty.dirtyDigest) {
      const confirmationHint =
        input.confirmationMode === "project_map"
          ? `forceDirtyWorktrees[${JSON.stringify(input.directory)}]=${JSON.stringify(dirty.dirtyDigest)}`
          : `forceDirtyDigest=${dirty.dirtyDigest}`
      throw new WorktreeDirtyError({
        directory: input.directory,
        dirtyDigest: dirty.dirtyDigest,
        dirtyPaths: dirty.dirtyPaths,
        truncated: dirty.truncated,
        message:
          `Refusing to remove worktree with uncommitted or untracked changes (${dirty.dirtyPaths.length}${dirty.truncated ? "+" : ""} path(s)). ` +
          `Commit, stash, or confirm discard with ${confirmationHint}.`,
      })
    }
    if (!input.branch) return
    const primaryDirectory = input.primaryDirectory ?? Instance.worktree
    const mergeState = await inspectWorktreeBranchMergeState({
      primaryDirectory,
      branch: input.branch,
      commit: input.commit,
    })
    if (mergeState.status === "merged") return
    if (mergeState.status === "unavailable") {
      throw new RemoveFailedError({
        message: `Refusing to remove worktree branch ${mergeState.branch}: ${mergeState.reason}`,
      })
    }
    const digest = worktreeUnmergedDigest(occurrenceID, mergeState.branch, mergeState.commit)
    if (input.forceUnmergedDigest === digest) return
    throw new WorktreeUnmergedError({
      directory: input.directory,
      branch: mergeState.branch,
      commit: mergeState.commit,
      primaryBranch: mergeState.primaryBranch,
      forceUnmergedDigest: digest,
      message:
        `Refusing to remove worktree branch ${mergeState.branch} (${mergeState.commit.slice(0, 12)}) with commits not merged into ${mergeState.primaryBranch}. ` +
        `Merge the branch first or confirm deletion with forceUnmergedDigest=${digest}.`,
    })
  }

  async function preflightManagedRemoval(input: {
    primaryDirectory: string
    projectGeneration: string
    directories: readonly string[]
    digestFor: (directory: string) => string | undefined
    unmergedDigestFor?: (directory: string) => string | undefined
    confirmationMode?: "single" | "project_map"
  }) {
    let registry: Registration[] | undefined
    for (const directory of input.directories) {
      if (await directoryNamespaceMissing(directory)) continue
      registry ??= await readRegistry(input.primaryDirectory)
      const entry = await findWorktreeEntry(registry, directory)
      if (!entry) throw new RemoveFailedError({ message: `Managed worktree has no exact Git registration: ${directory}` })
      await assertRemovalAuthorized({
        primaryDirectory: input.primaryDirectory,
        directory: entry.path,
        branch: entry.branch,
        commit: entry.head,
        projectGeneration: input.projectGeneration,
        forceDirtyDigest: input.digestFor(entry.path),
        forceUnmergedDigest: input.unmergedDigestFor?.(entry.path),
        confirmationMode: input.confirmationMode,
      })
    }
  }

  return { captureManagedRemovalPlan, inspectManagedRemovalSettlement, assertRemovalAuthorized, preflightManagedRemoval }
}
