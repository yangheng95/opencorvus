import * as statusRuntime from "./vcs-status"
import { zeroSeparatedRecords, type StatusRow } from "./vcs-porcelain"
import { Bus } from "@/bus"
import { FileWatcher } from "@/file/watcher"
import z from "zod"
import path from "path"
import fs from "node:fs/promises"
import { physicalEntryIdentity } from "@/util/file-entry"
import { hostGit as git } from "@/util/git"
import { stageGitSourceEntries, gitSourceEntryGit } from "@/util/git-source-stage"
import { Project } from "./project"
import { Filesystem } from "@/util/filesystem"
import { ProjectGitLock } from "@/worktree/git-lock"
import { ProjectRuntimePaths } from "./runtime-paths"
import { VcsPrerequisiteError, parseNumstat, gitText, hasHead } from "./vcs-diff"

const { currentProject, gitDirectory, statusRows, observe, currentBranch, StagePaths, state } = statusRuntime
const STASH_RUNTIME_EXCLUSION_PATHS = [
  ".opencorvus-meta.json",
  ".opencorvus/.r",
  ".opencorvus/runtime",
  ".opencorvus/worktrees",
  ".opencorvus-worktrees",
] as const

async function nonIgnoredRuntimeExclusionPathspecs(cwd: string): Promise<string[]> {
  async function* stdinBytes() {
    yield Buffer.from(STASH_RUNTIME_EXCLUSION_PATHS.map((entry) => `${entry}\0`).join(""))
  }
  const result = await git(["check-ignore", "-z", "--stdin"], {
    cwd,
    timeoutProfile: "default",
    input: stdinBytes(),
  })
  const ignored = new Set<string>()
  if (result.exitCode === 0) {
    for (const raw of result.text().split("\0")) {
      const normalized = raw.replace(/\\/g, "/").replace(/\/+$/, "")
      if (normalized) ignored.add(normalized)
    }
  }
  return STASH_RUNTIME_EXCLUSION_PATHS.filter((entry) => !ignored.has(entry)).map(
    (entry) => `:(exclude,top)${entry}`,
  )
}

function parseBranchSwitchConflictPaths(detail: string): string[] {
  const lines = detail.split(/\r?\n/)
  const paths: string[] = []
  let collecting = false
  for (const line of lines) {
    if (/would be overwritten by (?:checkout|switch|merge):/i.test(line)) {
      collecting = true
      continue
    }
    if (!collecting) continue
    if (/^\s+/.test(line) && line.trim()) {
      paths.push(line.trim())
      continue
    }
    if (line.trim()) collecting = false
  }
  return [...new Set(paths)]
}

async function currentStashTip(cwd: string): Promise<string | null> {
  const result = await git(["rev-parse", "--verify", "--quiet", "refs/stash"], {
    cwd,
    timeoutProfile: "default",
  })
  return result.exitCode === 0 ? result.text().trim() || null : null
}

type WorktreeFileUpdate = {
  readonly path: string
  readonly event: "add" | "change" | "unlink"
}

export function mergeWorktreeFileUpdates(updates: readonly WorktreeFileUpdate[]): WorktreeFileUpdate[] {
  const priority = { change: 1, add: 2, unlink: 3 } as const
  const merged = new Map<string, WorktreeFileUpdate>()
  for (const item of updates) {
    const normalized = item.path.replace(/\\/g, "/").replace(/^\/+/, "")
    if (!normalized || normalized.includes("\0") || normalized === "." || normalized.startsWith(".git/") || normalized === ".git") continue
    const existing = merged.get(normalized)
    if (!existing || priority[item.event] >= priority[existing.event]) {
      merged.set(normalized, { path: normalized, event: item.event })
    }
  }
  return [...merged.values()]
}

async function publishWorktreeFileUpdates(cwd: string, updates: readonly WorktreeFileUpdate[]): Promise<void> {
  for (const item of mergeWorktreeFileUpdates(updates)) {
    await Bus.publishAfterCommit(FileWatcher.Event.Updated, {
      file: path.resolve(cwd, item.path),
      event: item.event,
    })
  }
}

async function readStashCommitUpdates(cwd: string, oid: string): Promise<WorktreeFileUpdate[]> {
  const updates: WorktreeFileUpdate[] = []
  const tracked = await git(["diff-tree", "--no-commit-id", "--name-status", "-r", "-z", `${oid}^1`, oid], {
    cwd,
    timeoutProfile: "default",
  })
  if (tracked.exitCode === 0) {
    const records = zeroSeparatedRecords(tracked.text(), "vcs stash diff-tree")
    for (let index = 0; index + 1 < records.length; index += 2) {
      const code = records[index] ?? ""
      const file = records[index + 1] ?? ""
      if (!file) continue
      const event: WorktreeFileUpdate["event"] = code.startsWith("A")
        ? "add"
        : code.startsWith("D")
          ? "unlink"
          : "change"
      updates.push({ path: file, event })
    }
  }
  const untracked = await git(["ls-tree", "-r", "--name-only", "-z", `${oid}^3`], {
    cwd,
    timeoutProfile: "default",
  })
  if (untracked.exitCode === 0) {
    for (const file of zeroSeparatedRecords(untracked.text(), "vcs stash untracked")) {
      if (file) updates.push({ path: file, event: "add" })
    }
  }
  return updates
}

function withGitWrite<T>(action: "branches" | "commit" | "push" | "stage" | "unstage" | "discard" | "stash", write: (directory: string) => Promise<T>): Promise<T> {
  const { directory, project } = currentProject()
  if (!Project.isGitRepo(directory)) {
    throw new VcsPrerequisiteError({ reason: "not_git", message: `vcs ${action} requires a git repository` })
  }
  return ProjectGitLock.withLease(
    { projectID: project.id, primaryWorktreeDir: project.worktree },
    () => write(directory),
  )
}

function requireConfirmedBranch(expectedBranch: string | null, currentBranch: string | undefined): void {
  if (expectedBranch === (currentBranch ?? null)) return
  throw new VcsPrerequisiteError({
    reason: "branch_changed",
    message: "The Git branch changed after this action was prepared.",
  })
}

export namespace Vcs {
  export const PrerequisiteError = statusRuntime.PrerequisiteError
  export const Event = statusRuntime.Event
  export const Info = statusRuntime.Info
  export const Mode = statusRuntime.Mode
  export const ReviewConflict = statusRuntime.ReviewConflict
  export const ObjectID = statusRuntime.ObjectID
  export const DiscardInput = statusRuntime.DiscardInput
  export const DiscardResult = statusRuntime.DiscardResult
  export const StashResult = statusRuntime.StashResult
  export const FileStatusEntry = statusRuntime.FileStatusEntry
  export const CommitLogEntry = statusRuntime.CommitLogEntry
  export const StashEntry = statusRuntime.StashEntry
  export const StashRef = statusRuntime.StashRef
  export const Paths = statusRuntime.Paths
  export const IndexInput = statusRuntime.IndexInput
  export const StageInput = statusRuntime.StageInput
  export const status = statusRuntime.status
  export const log = statusRuntime.log
  export const stashes = statusRuntime.stashes
  export const Branch = statusRuntime.Branch
  export const FileDiff = statusRuntime.FileDiff
  export const CommitResult = statusRuntime.CommitResult
  export const PushResult = statusRuntime.PushResult
  export const init = statusRuntime.init
  export const branch = statusRuntime.branch
  export const branches = statusRuntime.branches
  export const recentSubjects = statusRuntime.recentSubjects
  export const info = statusRuntime.info
  export const ReviewComparison = statusRuntime.ReviewComparison
  export const review = statusRuntime.review
  export const diff = statusRuntime.diff
  export type Info = statusRuntime.Info
  export type Mode = statusRuntime.Mode
  export type FileStatusEntry = statusRuntime.FileStatusEntry
  export type CommitLogEntry = statusRuntime.CommitLogEntry
  export type StashEntry = statusRuntime.StashEntry
  export type StageInput = statusRuntime.StageInput
  export type Branch = statusRuntime.Branch
  export type FileDiff = statusRuntime.FileDiff
  export type CommitResult = statusRuntime.CommitResult
  export type PushResult = statusRuntime.PushResult
  function invalidPath(): never {
    throw new PrerequisiteError({ reason: "invalid_path", message: "Expected a literal repository-relative file path" })
  }

  function literalPaths(paths: string[]) {
    if (!paths.length) invalidPath()
    return [...new Set(paths.map((file) => {
      const canonical = process.platform === "win32" ? file.toLowerCase() : file
      if (!file.trim() || !ProjectRuntimePaths.isSourceEnumerationAllowed(canonical) || /[\0\\]/.test(file) || path.win32.parse(file).root ||
        file.split("/").some((part) => !part || part === "." || part === ".." || /^\.git[ .]*$/i.test(part) ||
          (process.platform === "win32" && /:|[ .]$/.test(part)))) invalidPath()
      return file
    }))]
  }

  async function runWrite(cwd: string, args: string[], input?: string) {
    async function* bytes() { yield Buffer.from(input!) }
    const literal = ["add", "rm", "reset", "restore"].includes(args[0])
    const result = await gitSourceEntryGit(literal ? ["--literal-pathspecs", ...args] : args, {
      cwd, timeoutProfile: "default", input: input === undefined ? undefined : bytes(),
    })
    if (result.exitCode !== 0) throw new PrerequisiteError({
      reason: "git_operation_failed", message: result.stderr.toString().trim() || "Git operation failed",
    })
    return result.text()
  }

  function changedSinceReview(file: string, expected: string | null, current: string | null) {
    return new ReviewConflict({
      reason: "file_changed", target: file, expected: expected ?? "absent", current,
      message: "File or index changed since review",
    })
  }

  function requireConflictResolution(blockingPaths: string[]): never {
    throw new PrerequisiteError({
      reason: "local_changes_conflict", blockingPaths,
      message: "Unmerged files require explicit conflict-resolution confirmation before staging.",
    })
  }

  async function checkStage(directory: string, rows: Map<string, StatusRow>, paths: string[], input: z.infer<typeof StagePaths>) {
    const conflicts = paths.filter(file => rows.get(file)?.conflicted)
    if (conflicts.length && !input.resolveConflicts) requireConflictResolution(conflicts)
    if (!input.expectedEntries) return
    const pathSet = new Set(paths)
    const expected = new Map(input.expectedEntries.map(entry => [entry.path, entry]))
    if (expected.size !== input.expectedEntries.length) invalidPath()
    for (const file of expected.keys()) {
      if (!pathSet.has(file)) invalidPath()
    }
    for (const file of paths) {
      const row = rows.get(file)
      const review = expected.get(file)
      if (!review && !row?.conflicted) continue
      const entry = row && await observe(directory, row)
      if (!review || !entry || entry.revision !== review.expectedRevision || entry.entryIdentity !== review.expectedEntryIdentity) {
        throw changedSinceReview(file, review?.expectedRevision ?? null, entry?.revision ?? null)
      }
    }
  }

  function changeIndex(action: "stage" | "unstage", input: StageInput) {
    return withGitWrite(action, async (directory) => {
      const parsed = (action === "stage" ? StageInput : IndexInput).safeParse(input)
      if (!parsed.success) invalidPath()
      if ("patch" in parsed.data) {
        const { patch } = parsed.data
        if (!patch.trim() || !/^@@ -\d+/m.test(patch) || /^(?:rename|copy) (?:from|to) /m.test(patch)) invalidPath()
        // Ask Git to decode quoted names and preserve the prefix until after validation.
        const stats = parseNumstat(await runWrite(directory, ["apply", "--numstat", "-z", "-p0", "-"], patch))
        literalPaths([...stats.keys()].map((file) => {
          if (!/^[ab]\//.test(file)) invalidPath()
          return file.slice(2)
        }))
        await runWrite(directory, ["apply", "--cached", ...(action === "unstage" ? ["--reverse"] : []), "--unidiff-zero", "-"], patch)
      } else {
        const paths = literalPaths(parsed.data.paths)
        const rows = new Map((await statusRows()).map(row => [row.path, row]))
        if (action === "stage") await checkStage(directory, rows, paths, parsed.data)
        if (!paths.every(file => action === "stage" ? rows.get(file)?.unstaged : rows.get(file)?.staged)) invalidPath()
        if (action === "stage") {
          const dirReplaced: string[] = []
          const normal: string[] = []
          for (const file of paths) {
            const stat = await fs.lstat(path.join(directory, file)).catch(() => undefined)
            if (stat?.isDirectory()) dirReplaced.push(file)
            else normal.push(file)
          }
          if (dirReplaced.length) {
            await runWrite(
              directory,
              ["rm", "--cached", "--ignore-unmatch", "-q", "--pathspec-from-file=-", "--pathspec-file-nul"],
              dirReplaced.join("\0") + "\0",
            )
          }
          if (normal.length) {
            await runWrite(directory, ["add", "--pathspec-from-file=-", "--pathspec-file-nul"], normal.join("\0") + "\0")
          }
        } else {
          const command = (await hasHead(directory)) ? ["reset", "-q", "HEAD"] : ["rm", "--cached", "-q"]
          await runWrite(directory, [...command, "--pathspec-from-file=-", "--pathspec-file-nul"], paths.join("\0") + "\0")
        }
      }
      return info()
    })
  }

  export function stage(input: StageInput) { return changeIndex("stage", input) }
  export function unstage(input: z.infer<typeof IndexInput>) { return changeIndex("unstage", input) }

  export function discard(input: z.infer<typeof DiscardInput>) {
    return withGitWrite("discard", async (directory) => {
      const paths = literalPaths(input.entries.map(entry => entry.path))
      if (paths.length !== input.entries.length) invalidPath()
      const rows = new Map((await statusRows()).map(row => [row.path, row]))
      const root = await Filesystem.realpath(directory)
      type Plan = { row: StatusRow; entry: FileStatusEntry; target: string }
      const tracked: Plan[] = []
      const remove: Plan[] = []
      for (const { path: file, expectedRevision, expectedEntryIdentity } of input.entries) {
        const row = rows.get(file)
        const entry = row && await observe(root, row)
        if (!row || !entry?.unstaged || entry.conflicted || entry.revision !== expectedRevision ||
            entry.entryIdentity !== expectedEntryIdentity) {
          throw changedSinceReview(file, expectedRevision, entry?.revision ?? null)
        }
        if (!entry.untracked) {
          const target = path.join(root, file)
          const existing = await fs.lstat(target).catch(() => undefined)
          if (existing?.isDirectory()) {
            throw new ReviewConflict({
              reason: "file_changed",
              target: file,
              expected: expectedRevision,
              current: entry.revision,
              message: `Cannot discard tracked file ${file} while a directory occupies that path`,
            })
          }
          tracked.push({ row, entry, target })
          continue
        }
        if (!input.includeUntracked) invalidPath()
        const parent = await Filesystem.realpath(path.dirname(path.join(root, file)))
        if (path.relative(path.dirname(path.join(root, file)), parent) || !Filesystem.contains(root, parent)) invalidPath()
        const target = path.join(parent, path.basename(file))
        const stat = await fs.lstat(target, { bigint: true })
        if ((!stat.isFile() && !stat.isSymbolicLink()) || physicalEntryIdentity(stat) !== expectedEntryIdentity) invalidPath()
        remove.push({ target, row, entry })
      }
      // Restore one literal path per command. A failed multi-path restore
      // otherwise has no authoritative completed prefix. Never overwrite a
      // competitor to reconstruct discarded worktree bytes from the index.
      const plan = [...tracked, ...remove]
      const completed: string[] = []
      const completedUpdates: WorktreeFileUpdate[] = []
      try {
        for (const [index, { row, target, entry }] of plan.entries()) {
          let current: FileStatusEntry | undefined
          let admitted = false
          try {
            current = await observe(root, row)
            if (current.revision !== entry.revision || current.entryIdentity !== entry.entryIdentity) {
              throw new ReviewConflict({
                reason: "file_changed", target: row.path, expected: entry.revision, current: current.revision,
                message: "File changed before discard",
              })
            }
            admitted = true
            if (entry.untracked) {
              await fs.unlink(target)
            } else {
              const existing = await fs.lstat(target).catch(() => undefined)
              if (existing?.isDirectory()) {
                throw new ReviewConflict({
                  reason: "file_changed",
                  target: row.path,
                  expected: entry.revision,
                  current: current.revision,
                  message: `Cannot discard tracked file ${row.path} while a directory occupies that path`,
                })
              }
              await runWrite(directory, ["restore", "--worktree", "--", row.path])
            }
            completed.push(row.path)
            completedUpdates.push({ path: row.path, event: entry.untracked ? "unlink" : "change" })
          } catch (cause) {
            if (!completed.length && !admitted) throw cause
            const conflict = ReviewConflict.isInstance(cause)
            throw new ReviewConflict({
              reason: "discard_partial", target: row.path, expected: entry.revision,
              current: admitted ? null : current?.revision ?? null,
              message: "Discard interrupted at " + row.path + ". Refresh Git status before retrying. " +
                (cause instanceof Error ? cause.message : String(cause)),
              recovery: {
                completed, restored: [],
                conflicted: conflict ? [row.path] : [],
                uncertain: conflict ? [] : [row.path],
                pending: plan.slice(index + 1).map(item => item.row.path),
              },
            }, { cause })
          }
        }
      } finally {
        if (completedUpdates.length > 0) await publishWorktreeFileUpdates(directory, completedUpdates)
      }
      return { ...await info(), discarded: input.entries }
    })
  }

  export function createBranch(input: { name: string; startPoint?: string }) {
    return withGitWrite("branches", async (cwd) => {
      const { name, startPoint } = input
      const checked = name.trim() && !name.startsWith("-") && !name.includes("\0")
        ? await git(["check-ref-format", "--branch", name], { cwd, timeoutProfile: "fast" }) : undefined
      if (!checked || checked.exitCode !== 0 || checked.text().trimEnd() !== name ||
        (startPoint !== undefined && (!startPoint.trim() || /^-|[\0\r\n]/.test(startPoint)))) {
        throw new PrerequisiteError({ reason: "invalid_branch", message: "Invalid Git branch name or start point" })
      }
      const watcher = await state()
      await runWrite(cwd, ["switch", "-c", name, ...(startPoint ? [startPoint] : [])])
      await watcher.branchRefresh?.refresh()
      return info()
    })
  }

  export const DeleteBranchInput = z.strictObject({
    name: Branch.shape.name.min(1),
    expectedTip: z.string().length(40).regex(/^[0-9a-f]{40}$/i),
  })

  export function deleteBranch(input: z.infer<typeof DeleteBranchInput>) {
    const parsed = DeleteBranchInput.safeParse(input)
    return withGitWrite("branches", async (cwd) => {
      if (!parsed.success || parsed.data.name.startsWith("-") || parsed.data.name.includes("\0")) {
        throw new PrerequisiteError({ reason: "invalid_branch", message: "Expected a local branch name and a full 40-hex commit ID" })
      }
      const { name, expectedTip } = parsed.data
      const ref = `refs/heads/${name}`
      const valid = await git(["check-ref-format", ref], { cwd, timeoutProfile: "fast" })
      if (valid.exitCode !== 0) {
        throw new PrerequisiteError({ reason: "invalid_branch", message: "Invalid local branch name" })
      }
      // Full refnames avoid tag ambiguity. A pattern can also match descendants,
      // so require the exact direct ref before handing the name to Git.
      const listing = await runWrite(cwd, [
        "for-each-ref", "--format=%(refname)%00%(objectname)%00%(symref)%00%(worktreepath)", ref,
      ])
      const [actual, tip, symbolic, checkout] = listing.split(/\r?\n/, 1)[0]!.split("\0")
      if (actual !== ref || symbolic) {
        throw new PrerequisiteError({ reason: "branch_missing", message: `Expected an exact local branch at ${ref}` })
      }
      if (tip !== expectedTip.toLowerCase()) {
        throw new PrerequisiteError({ reason: "branch_changed", message: `The reviewed tip of ${ref} has changed` })
      }
      if (checkout) {
        throw new PrerequisiteError({ reason: "invalid_branch", message: `${ref} is checked out in a worktree` })
      }
      // Git repeats the worktree check and enforces the upstream/HEAD merge rule.
      await runWrite(cwd, ["branch", "-d", "--", name])
      return info()
    })
  }

  type ReviewedStash = { ref: string; expectedOid: string }
  async function verifyStash(cwd: string, { ref, expectedOid }: ReviewedStash) {
    if (!StashRef.safeParse(ref).success || !ObjectID.safeParse(expectedOid).success) {
      throw new PrerequisiteError({ reason: "invalid_stash", message: "Invalid Git stash reference or object ID" })
    }
    const result = await git(["rev-parse", "--verify", "--quiet", ref], { cwd, timeoutProfile: "default" })
    const current = result.exitCode === 0 ? result.text().trim() : null
    if (current !== expectedOid) throw new ReviewConflict({
      reason: "stash_changed", target: ref, expected: expectedOid, current, message: "Stash changed since review",
    })
  }

  export function stashPush(input?: { message?: string; includeUntracked?: boolean }) {
    return withGitWrite("stash", async (cwd) => {
      // The active project lease is itself untracked. Exclude OpenCorvus runtime paths
      // rather than passing individual deleted/renamed paths that fail `git stash push -u`.
      const selected = (await statusRows()).filter(entry => !entry.untracked || input?.includeUntracked)
      if (!selected.length) throw new PrerequisiteError({ reason: "nothing_to_commit", message: "No changes to stash" })
      const conflicted = selected.filter(entry => entry.conflicted).map(entry => entry.path)
      if (conflicted.length) {
        throw new PrerequisiteError({
          reason: "local_changes_conflict",
          blockingPaths: conflicted,
          message: "Unmerged files must be resolved before creating a stash.",
        })
      }
      if (!(await hasHead(cwd))) {
        throw new PrerequisiteError({
          reason: "unborn_head",
          message: "vcs stash requires a committed HEAD",
        })
      }
      const beforeTip = await currentStashTip(cwd)
      const excludePathspecs = await nonIgnoredRuntimeExclusionPathspecs(cwd)
      const args = [
        ...(input?.includeUntracked ? ["-u"] : []),
        ...(input?.message ? ["-m", input.message] : []),
        "--",
        ".",
        ...excludePathspecs,
      ]
      try {
        await runWrite(cwd, ["stash", "push", ...args])
      } catch (error) {
        const afterTip = await currentStashTip(cwd)
        if (afterTip && afterTip !== beforeTip) {
          throw new PrerequisiteError({
            reason: "git_operation_failed",
            message:
              `Stash partially created (${afterTip}) and preserved at refs/stash@{0}: ` +
              (error instanceof Error ? error.message : String(error)),
          })
        }
        throw error
      }
      await publishWorktreeFileUpdates(
        cwd,
        selected.map((entry) => ({
          path: entry.path,
          event: entry.untracked || (entry.indexStatus === "A" && entry.worktreeStatus === ".") ? "unlink" : "change",
        })),
      )
      return info()
    })
  }

  function stashWrite(action: "apply" | "pop" | "drop", review: ReviewedStash) {
    return withGitWrite("stash", async (cwd) => {
      await verifyStash(cwd, review)
      const plannedUpdates = action === "drop" ? [] : await readStashCommitUpdates(cwd, review.expectedOid)
      let applyAttempted = false
      try {
        if (action !== "drop") {
          applyAttempted = true
          // Preserve distinct staged-only bytes (stash^2 vs stash^1) so pop/apply
          // restores both the saved index and working tree losslessly.
          const indexDelta = await git(["diff", "--quiet", `${review.expectedOid}^1`, `${review.expectedOid}^2`], {
            cwd,
            timeoutProfile: "fast",
          })
          const applyArgs =
            indexDelta.exitCode === 1
              ? ["stash", "apply", "--index", review.expectedOid]
              : ["stash", "apply", review.expectedOid]
          const result = await gitSourceEntryGit(applyArgs, {
            cwd,
            timeoutProfile: "default",
          })
          if (result.exitCode !== 0) {
            const postRows = await statusRows()
            const blockingPaths = postRows.filter((entry) => entry.conflicted).map((entry) => entry.path)
            const detail = result.stderr.toString().trim() || result.stdout.toString().trim()
            if (blockingPaths.length > 0) {
              throw new PrerequisiteError({
                reason: "local_changes_conflict",
                blockingPaths,
                message:
                  detail || `Applying stash ${review.ref} produced merge conflicts in ${blockingPaths.join(", ")}`,
              })
            }
            throw new PrerequisiteError({
              reason: "git_operation_failed",
              message: detail || "Git operation failed",
            })
          }
        }
        // Applying can take time. Re-resolve the mutable selector before the removal half of pop.
        if (action === "pop") await verifyStash(cwd, review)
        if (action !== "apply") await runWrite(cwd, ["stash", "drop", review.ref])
      } finally {
        if (applyAttempted) {
          const postRows = await statusRows().catch(() => [])
          await publishWorktreeFileUpdates(cwd, [
            ...plannedUpdates,
            ...postRows.map((entry) => ({
              path: entry.path,
              event: entry.untracked ? ("add" as const) : ("change" as const),
            })),
          ])
        }
      }
      return { ...await info(), ref: review.ref, oid: review.expectedOid }
    })
  }

  export function stashApply(input: ReviewedStash & { pop?: boolean }) {
    return stashWrite(input.pop ? "pop" : "apply", input)
  }
  export function stashDrop(input: ReviewedStash) {
    return stashWrite("drop", input)
  }

  export async function switchBranch(name: string): Promise<Info> {
    const requested = name.trim()
    return withGitWrite("branches", async (directory) => {
      const target = (await branches()).find((branch) => branch.name === requested)
      if (!target) {
        throw new PrerequisiteError({
          reason: "branch_missing",
          message: `vcs branch "${requested}" is not a local branch`,
        })
      }
      if (target.current) return info()

      const checkout = await state()
      const result = await git(["switch", "--no-guess", "--", requested], {
        cwd: directory,
        timeoutProfile: "default",
      })
      if (result.exitCode !== 0) {
        const detail = result.stderr.toString().trim() || result.stdout.toString().trim()
        const blockingPaths = parseBranchSwitchConflictPaths(detail)
        if (blockingPaths.length > 0) {
          throw new PrerequisiteError({
            reason: "local_changes_conflict",
            blockingPaths,
            message: `vcs switch to "${requested}" blocked by local changes in ${blockingPaths.join(", ")}${detail ? `: ${detail}` : ""}`,
          })
        }
        throw new PrerequisiteError({
          reason: "branch_switch_failed",
          message: `vcs switch to "${requested}" failed${detail ? `: ${detail}` : ""}`,
        })
      }
      await checkout.branchRefresh?.refresh()
      return info()
    })
  }

  async function hasMergeHead(cwd: string): Promise<boolean> {
    const result = await git(["rev-parse", "--verify", "--quiet", "MERGE_HEAD"], { cwd, timeoutProfile: "default" })
    return result.exitCode === 0
  }

  export async function commit(message: string, expectedBranch: string | null, options?: { stageAll?: boolean }): Promise<CommitResult> {
    const requested = message.trim()
    if (!requested) throw new Error("vcs commit requires a non-empty message")
    return withGitWrite("commit", async (directory) => {
      const current = await info()
      requireConfirmedBranch(expectedBranch, current.branch)
      if (current.conflicts) requireConflictResolution((await statusRows()).filter(row => row.conflicted).map(row => row.path))
      const mergeInProgress =
        !current.dirty || (!current.staged && options?.stageAll === false) ? await hasMergeHead(directory) : false
      if (!current.dirty && !mergeInProgress) {
        throw new PrerequisiteError({ reason: "nothing_to_commit", message: "vcs commit requires working-tree changes" })
      }
      if (!current.staged && options?.stageAll === false && !mergeInProgress) {
        throw new PrerequisiteError({ reason: "nothing_to_commit", message: "vcs commit with stageAll=false requires staged changes" })
      }
      if ((options?.stageAll ?? !current.staged) && current.dirty) {
        await stageGitSourceEntries({ cwd: directory, timeoutProfile: "default" })
      }
      await gitText(
        git(["commit", "-m", requested, "--"], { cwd: directory, timeoutProfile: "default" }),
        "vcs commit",
      )
      const nextInfo = await info()
      if (!nextInfo.commit) throw new Error("vcs commit completed without a HEAD commit")
      return { commit: nextInfo.commit, info: nextInfo }
    })
  }

  export async function push(expectedBranch: string | null): Promise<PushResult> {
    return withGitWrite("push", async (directory) => {
      if (!(await hasHead(directory))) {
        throw new PrerequisiteError({ reason: "unborn_head", message: "vcs push requires a committed HEAD" })
      }
      requireConfirmedBranch(expectedBranch, await currentBranch())
      const result = await git(["push"], { cwd: directory, timeoutProfile: "network" })
      if (result.exitCode !== 0) {
        const detail = result.stderr.toString().trim() || result.stdout.toString().trim()
        if (/no configured push destination|does not appear to be a git repository/i.test(detail)) {
          throw new PrerequisiteError({
            reason: "no_remote",
            message: detail || "No configured Git push destination",
          })
        }
        throw new Error(`vcs push failed: ${detail || `exit ${result.exitCode}`}`)
      }
      return { info: await info() }
    })
  }

}
