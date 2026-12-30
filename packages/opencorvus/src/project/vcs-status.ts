import { parsePorcelainV2, zeroSeparatedRecords, type StatusRow } from "./vcs-porcelain"
import { BusEvent } from "@/bus/bus-event"
import { Bus } from "@/bus"
import z from "zod"
import path from "path"
import fs from "node:fs/promises"
import { physicalEntryIdentity } from "@/util/file-entry"
import { createContentRevisionHasher } from "@/file/content-revision"
import { Log } from "@/util/log"
import { hostGit as git } from "@/util/git"
import { gitSourceSnapshot } from "@/util/git-source-paths"
import { gitSourceEntryGit } from "@/util/git-source-stage"
import { gitSourceLinkDiffs } from "@/util/git-source-links"
import { createInstanceState } from "./instance-state"
import { ProjectInstanceContext } from "./instance-context"
import { Project } from "./project"
import { FileWatcher } from "@/file/watcher"
import { Flag } from "@/flag/flag"
import { NamedError } from "@opencorvus-ai/util/error"
import { VcsBranchRefreshOwner } from "./vcs-branch-refresh"
import {
  FileDiff as DiffSchema,
  MAX_PATCH_BYTES,
  PATCH_LOAD_CONCURRENCY,
  VcsPrerequisiteError,
  type DiffOptions,
  type PhysicalFileDiff,
  parseNumstat,
  gitText,
  hasHead,
  defaultBranchRef,
  mergeBase,
  diffAgainstRef,
  diffRevisions,
  diffWithoutHead,
} from "./vcs-diff"

const logger = Log.create({ service: "vcs" })
export function currentProject() {
  return ProjectInstanceContext.use()
}

export const PrerequisiteError = VcsPrerequisiteError

export const Event = {
  BranchUpdated: BusEvent.define(
    "vcs.branch.updated",
    z.object({
      branch: z.string().optional(),
    }),
  ),
}

export const Info = z
  .object({
    /** True when a git repository exists at the working directory. False means no .git is present. */
    initialized: z.boolean(),
    /** Current symbolic branch name. Undefined only when HEAD is detached or uninitialized. */
    branch: z.string().optional(),
    /** Current HEAD commit short hash. Undefined when no commits exist (unborn HEAD). */
    commit: z.string().optional(),
    clean: z.boolean(),
    dirty: z.boolean(),
    staged: z.number().int().nonnegative(),
    modified: z.number().int().nonnegative(),
    untracked: z.number().int().nonnegative(),
    conflicts: z.number().int().nonnegative(),
    ahead: z.number().int().nonnegative(),
    behind: z.number().int().nonnegative(),
    /** True when this repository has at least one configured Git remote. */
    hasRemote: z.boolean(),
  })
  .meta({
    ref: "VcsInfo",
  })
export type Info = z.infer<typeof Info>

export const Mode = z.enum(["git", "branch", "staged", "unstaged"])
export type Mode = z.infer<typeof Mode>

export const ReviewConflict = NamedError.create("VcsReviewConflictError", z.object({
  reason: z.enum(["stash_changed", "file_changed", "discard_partial"]),
  recovery: z.object({
    completed: z.array(z.string()),
    restored: z.array(z.string()),
    conflicted: z.array(z.string()),
    uncertain: z.array(z.string()),
    pending: z.array(z.string()),
  }).optional(),
  target: z.string(),
  expected: z.string(),
  current: z.string().nullable(),
  message: z.string(),
}))
export const ObjectID = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
const Revision = z.string().regex(/^[a-f0-9]{64}$/)
export const DiscardInput = z.strictObject({
  entries: z.array(z.strictObject({
    path: z.string().min(1), expectedRevision: Revision, expectedEntryIdentity: z.string().min(1),
  })).min(1),
  includeUntracked: z.boolean().optional(),
})
export const DiscardResult = Info.extend({
  discarded: DiscardInput.shape.entries,
}).meta({ ref: "VcsDiscardResult" })
export const StashResult = Info.extend({ ref: z.string(), oid: ObjectID }).meta({ ref: "VcsStashResult" })
export const FileStatusEntry = z.strictObject({
  revision: Revision, entryIdentity: z.string().min(1),
  path: z.string(), indexStatus: z.string(), worktreeStatus: z.string(),
  staged: z.boolean(), unstaged: z.boolean(), untracked: z.boolean(), conflicted: z.boolean(),
}).meta({ ref: "VcsFileStatusEntry" })
export type FileStatusEntry = z.infer<typeof FileStatusEntry>
export const CommitLogEntry = z.strictObject({
  hash: z.string(), shortHash: z.string(), subject: z.string(), author: z.string(),
  email: z.string(), date: z.string(), refs: z.array(z.string()),
}).meta({ ref: "VcsCommitLogEntry" })
export type CommitLogEntry = z.infer<typeof CommitLogEntry>
export const StashEntry = z.strictObject({
  ref: z.string(), oid: ObjectID, index: z.number().int(), message: z.string(), date: z.string(),
}).meta({ ref: "VcsStashEntry" })
export type StashEntry = z.infer<typeof StashEntry>
export const StashRef = z.string().regex(/^stash@\{\d+\}$/)
export const Paths = z.array(z.string().min(1)).min(1)
const IndexPaths = z.strictObject({ paths: Paths })
const IndexPatch = z.strictObject({ patch: z.string().min(1).max(MAX_PATCH_BYTES) })
export const IndexInput = z.union([IndexPaths, IndexPatch])
export const StagePaths = IndexPaths.extend({
  resolveConflicts: z.boolean().optional(),
  expectedEntries: z.array(DiscardInput.shape.entries.element.extend({
    expectedRevision: Revision.nullable(),
    expectedEntryIdentity: z.string().min(1).nullable(),
  })).optional(),
})
export const StageInput = z.union([StagePaths, IndexPatch])
export type StageInput = z.infer<typeof StageInput>

export function gitDirectory() {
  const { directory } = currentProject()
  if (!Project.isGitRepo(directory)) throw new PrerequisiteError({ reason: "not_git", message: "Git repository required" })
  return directory
}

export async function statusRows(): Promise<StatusRow[]> {
  const cwd = gitDirectory()
  // Match the physical paths used by --no-renames diff and literal index operations.
  const text = await gitText(gitSourceEntryGit([
    "--no-optional-locks", "status", "--porcelain=v2", "-z", "--no-renames", "--untracked-files=all",
  ], { cwd, timeoutProfile: "default" }), "vcs status")
  const source = await gitSourceSnapshot(cwd)
  const parsed = await parsePorcelainV2(text, (filterPaths) =>
    gitSourceLinkDiffs({ cwd, timeoutProfile: "default" }, "index", undefined, { source, filterPaths }))
  const untracked = new Set(source.untracked)
  const rows = parsed.entries.filter(entry => !entry.untracked || untracked.has(entry.path))
  const seen = new Set(rows.map((entry) => entry.path))
  for (const extraPath of source.untracked) {
    if (seen.has(extraPath)) continue
    rows.push({
      path: extraPath,
      staged: false,
      unstaged: true,
      untracked: true,
      conflicted: false,
      indexStatus: "?",
      worktreeStatus: "?",
      record: `? ${extraPath}`,
    })
  }
  return rows.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
}

export async function observe(root: string, { record, ...row }: StatusRow): Promise<FileStatusEntry> {
  const target = path.join(root, row.path)
  const stamp = await fs.lstat(target, { bigint: true }).catch((error) => {
    if (error.code !== "ENOENT") throw error
  })
  const entryIdentity = stamp ? physicalEntryIdentity(stamp) : "absent"
  const digest = createContentRevisionHasher(JSON.stringify([
    record, row.worktreeStatus, entryIdentity, String(stamp?.mode), String(stamp?.mtimeNs),
  ]))
  if (stamp?.isSymbolicLink()) digest.update(await fs.readlink(target, { encoding: "buffer" }))
  if (stamp?.isFile()) {
    const handle = await fs.open(target, "r")
    try {
      for await (const chunk of handle.createReadStream({ autoClose: false })) digest.update(chunk)
    } finally {
      await handle.close()
    }
  }
  return { ...row, entryIdentity, revision: digest.digest() }
}

export async function status(): Promise<FileStatusEntry[]> {
  const root = gitDirectory()
  const rows = await statusRows()
  const entries: FileStatusEntry[] = []
  for (let i = 0; i < rows.length; i += PATCH_LOAD_CONCURRENCY) {
    entries.push(...await Promise.all(rows.slice(i, i + PATCH_LOAD_CONCURRENCY).map(row => observe(root, row))))
  }
  return entries
}

async function records(args: string[], format: string) {
  const cwd = gitDirectory()
  const data = await gitText(git([...args, "-z", "--format=" + format], { cwd, timeoutProfile: "fast" }), "vcs history")
  const fields = zeroSeparatedRecords(data, "vcs history")
  const size = format.split("%x00").length
  if (fields.length % size) throw new Error("Incomplete Git history record")
  return Array.from({ length: fields.length / size }, (_, i) => fields.slice(i * size, (i + 1) * size))
}

export async function log(options?: { limit?: number }): Promise<CommitLogEntry[]> {
  if (!(await hasHead(gitDirectory()))) return []
  const limit = Math.min(100, Math.max(1, Math.trunc(options?.limit ?? 25)))
  const rows = await records(["log", "-" + limit, "--decorate=short"], "%H%x00%h%x00%s%x00%an%x00%ae%x00%aI%x00%D")
  return rows.map(([hash, shortHash, subject, author, email, date, refs]) => ({
    hash, shortHash, subject, author, email, date, refs: refs.split(", ").filter(Boolean),
  }))
}

export async function stashes(): Promise<StashEntry[]> {
  const rows = await records(["stash", "list"], "%gd%x00%H%x00%gs%x00%cI")
  return rows.map(([ref, oid, message, date], index) => ({ ref, oid, message, date, index }))
}

export const Branch = z
  .object({
    name: z.string(),
    current: z.boolean(),
    worktreeDirectory: z.string().optional(),
  })
  .meta({
    ref: "VcsBranch",
  })
export type Branch = z.infer<typeof Branch>

export const FileDiff = DiffSchema
export type FileDiff = z.infer<typeof FileDiff>

export const CommitResult = z
  .object({
    commit: z.string(),
    info: Info,
  })
  .meta({
    ref: "VcsCommitResult",
  })
export type CommitResult = z.infer<typeof CommitResult>

export const PushResult = z
  .object({
    info: Info,
  })
  .meta({
    ref: "VcsPushResult",
  })
export type PushResult = z.infer<typeof PushResult>

async function hasConfiguredRemote(cwd: string, abort?: AbortSignal): Promise<boolean> {
  const text = await gitText(
    git(["remote"], {
      cwd,
      abort,
      timeoutProfile: "fast",
    }),
    "vcs list configured remotes",
  )
  return text.split(/\r?\n/).some((remote) => remote.trim().length > 0)
}

export async function currentBranch(abort?: AbortSignal): Promise<string | undefined> {
  abort?.throwIfAborted()
  const cwd = currentProject().directory
  if (!Project.isGitRepo(cwd)) return undefined
  const localGitDir = await Project.localGitDirectory(cwd)
  if (!localGitDir) return undefined
  const headPath = path.join(localGitDir, "HEAD")
  const headText = await fs.readFile(headPath, "utf8").catch((error: NodeJS.ErrnoException) => {
    throw new Error(`vcs resolve current branch failed: cannot read ${headPath}: ${error.message}`)
  })
  abort?.throwIfAborted()
  const trimmed = headText.trim()
  if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(trimmed)) return undefined
  if (trimmed.startsWith("ref:")) {
    const ref = trimmed.slice(4).trim()
    if (ref.startsWith("refs/heads/") && ref !== "refs/heads/.invalid") {
      const branch = ref.slice("refs/heads/".length)
      if (!branch) throw new Error("vcs resolve current branch returned an empty name")
      return branch
    }
    // Reftable repositories store `ref: refs/heads/.invalid` as their HEAD stub,
    // and non-branch symbolic refs require Git's own shortening rules.
    const result = await git(["symbolic-ref", "--quiet", "--short", "HEAD"], {
      cwd,
      abort,
      timeoutProfile: "fast",
    })
    if (result.exitCode === 1 && result.stderr.length === 0 && result.stdout.length === 0) return undefined
    const out = (await gitText(Promise.resolve(result), "vcs resolve current branch")).trim()
    if (!out) throw new Error("vcs resolve current branch returned an empty name")
    return out
  }
  throw new Error(`vcs resolve current branch failed: invalid HEAD content in ${headPath}`)
}

export const state = createInstanceState(
  async () => {
    if (!Project.isGitRepo(currentProject().directory)) {
      return { branch: async () => undefined, unsubscribe: undefined }
    }
    const current = await currentBranch()
    logger.info("initialized", { branch: current })

    const branchRefresh = new VcsBranchRefreshOwner(current, currentBranch, async (next, previous) => {
      logger.info("branch changed", { from: previous, to: next })
      await Bus.publish(Event.BranchUpdated, { branch: next })
    })
    const unsubscribe = Bus.subscribe(FileWatcher.Event.Updated, async (evt) => {
      if (!evt.properties.file.endsWith("HEAD")) return
      await branchRefresh.refresh()
    })

    return {
      branch: async () => branchRefresh.current(),
      branchRefresh,
      unsubscribe,
    }
  },
  async (state) => {
    state.unsubscribe?.()
    await state.branchRefresh?.dispose()
  },
  "vcs",
)

export async function init() {
  return state()
}

export async function branch() {
  return await state().then((s) => s.branch())
}

export async function branches(): Promise<Branch[]> {
  const project = currentProject()
  if (!Project.isGitRepo(project.directory)) {
    throw new PrerequisiteError({ reason: "not_git", message: "vcs branches requires a git repository" })
  }
  const text = await gitText(
    git(["for-each-ref", "--format=%(refname:short)%09%(worktreepath)", "--sort=refname", "refs/heads"], {
      cwd: project.directory,
      timeoutProfile: "fast",
    }),
    "vcs list local branches",
  )
  const entries = text
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [rawName, rawWorktree = ""] = line.split("\t")
      const name = (rawName ?? "").trim()
      const worktree = rawWorktree.trim()
      return { name, worktree }
    })
  if (entries.some((entry) => !entry.name)) throw new Error("vcs list local branches returned an empty branch name")
  const current = await currentBranch()
  return entries
    .map(({ name, worktree }) => {
      const isCurrent = name === current
      const otherWorktree =
        worktree && !isCurrent && !Project.samePath(worktree, project.directory) ? worktree : undefined
      return {
        name,
        current: isCurrent,
        ...(otherWorktree ? { worktreeDirectory: otherWorktree } : {}),
      }
    })
    .toSorted((left, right) => Number(right.current) - Number(left.current) || left.name.localeCompare(right.name))
}

export async function recentSubjects(limit: number): Promise<string[]> {
  if (!Number.isInteger(limit) || limit <= 0) throw new Error("vcs recent subjects requires a positive limit")
  const project = currentProject()
  if (!Project.isGitRepo(project.directory) || !(await hasHead(project.directory))) return []
  const text = await gitText(
    git(["log", `-${limit}`, "--format=%s"], {
      cwd: project.directory,
      timeoutProfile: "fast",
    }),
    "vcs recent commit subjects",
  )
  return text
    .split(/\r?\n/)
    .map((subject) => subject.trim())
    .filter(Boolean)
}

export async function info(options?: { abort?: AbortSignal }): Promise<Info> {
  const abort = options?.abort
  abort?.throwIfAborted()
  // Single source of truth for "is this a git repo": disk probe via
  // Project.isGitRepo. Never consult a cached column/field — rule 22.
  const directory = currentProject().directory
  const initialized = Project.isGitRepo(directory)
  if (!initialized) {
    return {
      initialized: false,
      branch: undefined,
      commit: undefined,
      clean: true,
      dirty: false,
      staged: 0,
      modified: 0,
      untracked: 0,
      conflicts: 0,
      ahead: 0,
      behind: 0,
      hasRemote: false,
    }
  }
  abort?.throwIfAborted()
  const ensureMonitoring = async () => {
    if (Flag.OPENCORVUS_EXPERIMENTAL_DISABLE_FILEWATCHER || abort?.aborted) return
    try {
      await init()
      if (abort?.aborted) return
      await FileWatcher.init()
    } catch (error) {
      if (abort?.aborted) return
      logger.warn("could not start worktree monitoring for Git status", {
        directory,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  // Single porcelain=v2 status call resolves HEAD commit, branch, ahead/behind,
  // upstream presence, and working-tree entries without spawning separate rev-parse
  // and symbolic-ref child processes. Link diffs are scoped strictly to the paths
  // reported by status, skipping all symlink blob reads on clean trees.
  // Settle monitoring before throwing any abort/git failure so the active
  // Instance lease never closes while ensureMonitoring() is still in flight.
  const [, textResult, sourceResult, configuredRemoteResult] = await Promise.allSettled([
    ensureMonitoring(),
    gitText(
      gitSourceEntryGit(["--no-optional-locks", "status", "--porcelain=v2", "-z", "--branch", "--no-renames", "--untracked-files=no"], {
        cwd: directory,
        abort,
        timeoutProfile: "fast",
      }),
      "vcs status",
    ),
    gitSourceSnapshot(directory, (args, input) =>
      git(args, { cwd: directory, input, abort, timeoutProfile: "fast" }),
    ),
    hasConfiguredRemote(directory, abort),
  ])
  if (textResult.status === "rejected") throw textResult.reason
  if (sourceResult.status === "rejected") throw sourceResult.reason
  if (configuredRemoteResult.status === "rejected") throw configuredRemoteResult.reason
  const text = textResult.value
  const source = sourceResult.value
  const configuredRemote = configuredRemoteResult.value
  const parsed = await parsePorcelainV2(text, (filterPaths) =>
    gitSourceLinkDiffs({ cwd: directory, abort, timeoutProfile: "fast" }, "index", undefined, { source, filterPaths }))
  const hasRemote = parsed.hasUpstream ? true : configuredRemote
  const totalUntracked = parsed.untracked + source.untracked.length
  const dirty = parsed.staged > 0 || parsed.modified > 0 || totalUntracked > 0 || parsed.conflicts > 0
  return {
    initialized: true,
    branch: parsed.branch,
    commit: parsed.commit,
    clean: !dirty,
    dirty,
    staged: parsed.staged,
    modified: parsed.modified,
    untracked: totalUntracked,
    conflicts: parsed.conflicts,
    ahead: parsed.ahead,
    behind: parsed.behind,
    hasRemote,
  }
}

export const ReviewComparison = z
  .object({
    head: z.string(),
    base: z.string().optional(),
    files: z.number(),
    additions: z.number(),
    deletions: z.number(),
    changes: DiffSchema.array(),
  })
  .meta({
    ref: "VcsReviewComparison",
  })

async function requireBranchHead(cwd: string) {
  if (!(await hasHead(cwd))) {
    throw new PrerequisiteError({ reason: "unborn_head", message: "Branch comparison requires a committed HEAD" })
  }
}

/** Compare immutable revisions only. No dirty checkout or untracked files in a branch review. */
export async function review(kind: "base" | "commit", revision: string): Promise<z.infer<typeof ReviewComparison>> {
  const cwd = gitDirectory()
  const run = (args: string[]) => git(args, { cwd, timeoutProfile: "fast" })
  const invalid = (): never => {
    throw new PrerequisiteError({
      reason: kind === "base" ? "invalid_branch" : "git_operation_failed",
      message: kind === "base" ? "Expected one existing local or remote branch" : "Expected one unique Git commit ID",
    })
  }
  let head: string
  let base: string | undefined
  if (kind === "commit") {
    if (!/^[a-f0-9]{4,64}$/i.test(revision)) invalid()
    const objects = (await gitText(run(["rev-parse", "--disambiguate=" + revision]), "vcs resolve object")).trim().split(/\s+/)
    if (objects.length !== 1 || !objects[0]) invalid()
    head = objects[0]!
    if ((await gitText(run(["cat-file", "-t", head]), "vcs object type")).trim() !== "commit") invalid()
    const parents = await gitText(run(["rev-list", "--parents", "-n", "1", head]), "vcs parents")
    base = parents.trim().split(/\s+/)[1]
  } else {
    if (revision.startsWith("-") || /[\0\r\n]/.test(revision)) invalid()
    const checked = await run(["check-ref-format", "--branch", revision])
    if (checked.exitCode || checked.text().trimEnd() !== revision) invalid()
    await requireBranchHead(cwd)
    const matches = await Promise.all(["refs/heads/", "refs/remotes/"].map(prefix =>
      run(["show-ref", "--verify", "--hash", prefix + revision])))
    const refs = matches.filter(ref => ref.exitCode === 0)
    if (refs.length !== 1) invalid()
    head = (await gitText(run(["rev-parse", "--verify", "HEAD"]), "vcs HEAD")).trim()
    base = await mergeBase(cwd, refs[0]!.text().trim(), head)
  }
  const changes = await diffRevisions(cwd, base, head)
  let additions = 0, deletions = 0
  for (const item of changes) {
    additions += item.additions
    deletions += item.deletions
  }
  return { head, base, files: changes.length, additions, deletions, changes }
}

export async function diff(mode: Mode, options?: DiffOptions): Promise<PhysicalFileDiff[]> {
  if (!Project.isGitRepo(currentProject().directory)) {
    throw new PrerequisiteError({ reason: "not_git", message: "vcs diff requires a git repository" })
  }
  if (mode === "staged" || mode === "unstaged") {
    return diffAgainstRef(currentProject().directory, "index", { ...options, context: options?.context ?? 3 }, mode === "staged")
  }
  if (mode === "git") {
    if (!(await hasHead(currentProject().directory))) return diffWithoutHead(currentProject().directory, options)
    return diffAgainstRef(currentProject().directory, "HEAD", options)
  }

  await requireBranchHead(currentProject().directory)
  const target = await defaultBranchRef(currentProject().directory)
  const ref = await mergeBase(currentProject().directory, target)
  return diffAgainstRef(currentProject().directory, ref, options)
}
