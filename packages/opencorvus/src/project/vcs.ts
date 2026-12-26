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
import { stageGitSourceEntries, gitSourceEntryGit } from "@/util/git-source-stage"
import { gitSourceLinkDiffs, type GitSourceLinkDiff } from "@/util/git-source-links"
import { createInstanceState } from "./instance-state"
import { ProjectInstanceContext } from "./instance-context"
import { Project } from "./project"
import { Filesystem } from "@/util/filesystem"
import { FileWatcher } from "@/file/watcher"
import { Flag } from "@/flag/flag"
import { NamedError } from "@opencorvus-ai/util/error"
import { ProjectGitLock } from "@/worktree/git-lock"
import { VcsBranchRefreshOwner } from "./vcs-branch-refresh"
import { ProjectRuntimePaths } from "./runtime-paths"
import { FileDiff as DiffSchema, MAX_PATCH_BYTES, PATCH_LOAD_CONCURRENCY, VcsPrerequisiteError, type DiffOptions, type PhysicalFileDiff, normalizeGitPath, zeroSeparatedRecords, parseNumstat, gitText, hasHead, defaultBranchRef, mergeBase, diffAgainstRef, diffWithoutHead } from "./vcs-diff"

const logger = Log.create({ service: "vcs" })
function currentProject() {
  return ProjectInstanceContext.use()
}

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
  export const IndexInput = z.union([
    z.strictObject({ paths: Paths }),
    z.strictObject({ patch: z.string().min(1).max(MAX_PATCH_BYTES) }),
  ])

  function gitDirectory() {
    const { directory } = currentProject()
    if (!Project.isGitRepo(directory)) throw new PrerequisiteError({ reason: "not_git", message: "Git repository required" })
    return directory
  }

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

  // Keep the unabridged porcelain record (including HEAD/index modes and object IDs)
  // until the physical observation has been bound to it.
  type StatusRow = Omit<FileStatusEntry, "revision" | "entryIdentity"> & { record: string }
  async function statusRows(): Promise<StatusRow[]> {
    const cwd = gitDirectory()
    // Match the physical paths used by --no-renames diff and literal index operations.
    const text = await gitText(gitSourceEntryGit([
      "--no-optional-locks", "status", "--porcelain=v2", "-z", "--no-renames", "--untracked-files=all",
    ], { cwd, timeoutProfile: "default" }), "vcs status")
    const source = await gitSourceSnapshot(cwd)
    const links = await gitSourceLinkDiffs({ cwd, timeoutProfile: "default" }, "index", undefined, {
      source, filterPaths: porcelainV2ChangedPaths(text),
    })
    const untracked = new Set(source.untracked)
    return parsePorcelainV2(text, links).entries.filter(entry => !entry.untracked || untracked.has(entry.path))
  }

  async function observe(root: string, { record, ...row }: StatusRow): Promise<FileStatusEntry> {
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

  type IndexChange = { paths?: string[]; patch?: string }
  function changeIndex(action: "stage" | "unstage", input: IndexChange) {
    return withGitWrite(action, async (directory) => {
      const parsed = IndexInput.safeParse(input)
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
        const files = new Set((await statusRows()).filter(entry => action === "stage" ? entry.unstaged : entry.staged).map(entry => entry.path))
        if (!paths.every(file => files.has(file))) invalidPath()
        const command = action === "stage" ? ["add"] : await hasHead(directory)
          ? ["reset", "-q", "HEAD"] : ["rm", "--cached", "-q"]
        await runWrite(directory, [...command, "--pathspec-from-file=-", "--pathspec-file-nul"], paths.join("\0") + "\0")
      }
      return info()
    })
  }

  export function stage(input: IndexChange) { return changeIndex("stage", input) }
  export function unstage(input: IndexChange) { return changeIndex("unstage", input) }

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
          throw new ReviewConflict({
            reason: "file_changed", target: file, expected: expectedRevision, current: entry?.revision ?? null,
            message: "File or index changed since review",
          })
        }
        if (!entry.untracked) {
          tracked.push({ row, entry, target: path.join(root, file) })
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
          if (entry.untracked) await fs.unlink(target)
          else await runWrite(directory, ["restore", "--worktree", "--", row.path])
          completed.push(row.path)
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
          await git(["stash", "drop", "refs/stash@{0}"], { cwd, timeoutProfile: "default" }).catch(() => undefined)
        }
        throw error
      }
      return info()
    })
  }

  function stashWrite(action: "apply" | "pop" | "drop", review: ReviewedStash) {
    return withGitWrite("stash", async (cwd) => {
      await verifyStash(cwd, review)
      if (action !== "drop") await runWrite(cwd, ["stash", "apply", review.expectedOid])
      // Applying can take time. Re-resolve the mutable selector before the removal half of pop.
      if (action === "pop") await verifyStash(cwd, review)
      if (action !== "apply") await runWrite(cwd, ["stash", "drop", review.ref])
      return { ...await info(), ref: review.ref, oid: review.expectedOid }
    })
  }

  export function stashApply(input: ReviewedStash & { pop?: boolean }) {
    return stashWrite(input.pop ? "pop" : "apply", input)
  }
  export function stashDrop(input: ReviewedStash) {
    return stashWrite("drop", input)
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

  function fieldAfterSpaces(record: string, count: number, label: string): string {
    let offset = 0
    for (let seen = 0; seen < count; seen++) {
      const next = record.indexOf(" ", offset)
      if (next === -1) throw new Error(`${label} returned a truncated record: ${record}`)
      offset = next + 1
    }
    const value = record.slice(offset)
    if (!value) throw new Error(`${label} returned an empty path: ${record}`)
    return value
  }

  function porcelainV2ChangedPaths(text: string): Set<string> {
    const paths = new Set<string>()
    const records = zeroSeparatedRecords(text, "vcs status")
    for (let index = 0; index < records.length; index++) {
      const line = records[index]!
      const kind = line[0]
      if (kind === "1" || kind === "2") {
        paths.add(fieldAfterSpaces(line, kind === "2" ? 9 : 8, "vcs status"))
        if (kind === "2") index++
      }
    }
    return paths
  }

  function parsePorcelainV2(
    text: string,
    links: Map<string, GitSourceLinkDiff>,
  ): {
    branch?: string
    commit?: string
    hasUpstream: boolean
    entries: StatusRow[]
    ahead: number
    behind: number
    staged: number
    modified: number
    untracked: number
    conflicts: number
  } {
    let rawBranch: string | undefined
    let commit: string | undefined
    let hasUpstream = false
    let ahead = 0
    let behind = 0
    let staged = 0
    let modified = 0
    let untracked = 0
    let conflicts = 0
    const entries: StatusRow[] = []

    const records = zeroSeparatedRecords(text, "vcs status")
    for (let index = 0; index < records.length; index++) {
      const line = records[index]!
      if (line.startsWith("# ")) {
        if (line.startsWith("# branch.oid ")) {
          const oid = line.slice("# branch.oid ".length).trim()
          if (oid && oid !== "(initial)") commit = oid.slice(0, 7)
        } else if (line.startsWith("# branch.head ")) {
          const head = line.slice("# branch.head ".length).trim()
          if (head && head !== "(detached)") rawBranch = head
        } else if (line.startsWith("# branch.upstream ")) {
          if (line.slice("# branch.upstream ".length).trim()) hasUpstream = true
        } else if (line.startsWith("# branch.ab ")) {
          const match = line.match(/^# branch\.ab \+(\d+) -(\d+)$/)
          if (match) {
            ahead = Number(match[1])
            behind = Number(match[2])
          }
        }
        continue
      }

      const kind = line[0]
      if (kind === "?") {
        entries.push({
          record: line, path: normalizeGitPath(fieldAfterSpaces(line, 1, "vcs status")), indexStatus: "?", worktreeStatus: "?",
          staged: false, unstaged: true, untracked: true, conflicted: false,
        })
        untracked += 1
        continue
      }
      if (kind === "!") continue

      if (kind === "1" || kind === "2" || kind === "u") {
        const x = line[2] ?? "."
        let y = line[3] ?? "."
        if (line[1] !== " " || line[4] !== " ") {
          throw new Error(`vcs status returned an unknown porcelain v2 record: ${line}`)
        }
        const pathname = fieldAfterSpaces(line, kind === "2" ? 9 : kind === "u" ? 10 : 8, "vcs status")
        if (kind === "2") {
          const source = records[++index]
          if (!source) throw new Error("vcs status returned an incomplete rename/copy path pair")
        }
        if (kind === "u") {
          conflicts += 1
        } else {
          const link = links.get(pathname)
          if (link && x !== "?" && y !== "R" && y !== "C") {
            y = link.changed ? link.code : "."
          }
        }
        if (x !== "." && x !== "?") staged += 1
        if (y !== "." && y !== "?") modified += 1
        if (x !== "." || y !== ".") entries.push({
          record: line, path: normalizeGitPath(pathname), indexStatus: x, worktreeStatus: y,
          staged: kind !== "u" && x !== ".", unstaged: kind === "u" || y !== ".",
          untracked: false, conflicted: kind === "u",
        })
        continue
      }

      throw new Error(`vcs status returned an unknown porcelain v2 record: ${line}`)
    }

    return {
      branch: rawBranch,
      entries,
      commit,
      hasUpstream,
      ahead,
      behind,
      staged,
      modified,
      untracked,
      conflicts,
    }
  }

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

  async function currentBranch(abort?: AbortSignal): Promise<string | undefined> {
    const cwd = currentProject().directory
    if (!Project.isGitRepo(cwd)) return undefined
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

  const state = createInstanceState(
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

  export async function commit(message: string, expectedBranch: string | null, options?: { stageAll?: boolean }): Promise<CommitResult> {
    const requested = message.trim()
    if (!requested) throw new Error("vcs commit requires a non-empty message")
    return withGitWrite("commit", async (directory) => {
      const current = await info()
      requireConfirmedBranch(expectedBranch, current.branch)
      if (!current.dirty || (!current.staged && options?.stageAll === false)) {
        throw new PrerequisiteError({ reason: "nothing_to_commit", message: "vcs commit requires working-tree changes" })
      }
      if (options?.stageAll ?? !current.staged) await stageGitSourceEntries({ cwd: directory, timeoutProfile: "default" })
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
        gitSourceEntryGit(["--no-optional-locks", "status", "--porcelain=v2", "-z", "--branch", "--untracked-files=no"], {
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
    const changedPaths = porcelainV2ChangedPaths(text)
    const links = await gitSourceLinkDiffs({ cwd: directory, abort, timeoutProfile: "fast" }, "index", undefined, {
      source,
      filterPaths: changedPaths,
    })
    const parsed = parsePorcelainV2(text, links)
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

  export const ReviewComparison = z.object({
    head: z.string(),
    base: z.string().optional(),
    files: z.number(),
    additions: z.number(),
    deletions: z.number(),
  })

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
      const matches = await Promise.all(["refs/heads/", "refs/remotes/"].map(prefix =>
        run(["show-ref", "--verify", "--hash", prefix + revision])))
      const refs = matches.filter(ref => ref.exitCode === 0)
      if (refs.length !== 1) invalid()
      head = (await gitText(run(["rev-parse", "--verify", "HEAD"]), "vcs HEAD")).trim()
      base = await mergeBase(cwd, refs[0]!.text().trim(), head)
    }
    const comparison = base ? ["diff", base, head] : ["diff-tree", "--root", "-r", "--no-commit-id", head]
    const stats = parseNumstat(await gitText(git([...comparison, "--no-ext-diff", "--no-renames", "--numstat", "-z", "--", "."],
      { cwd, timeoutProfile: "default" }), "vcs review numstat"))
    let additions = 0, deletions = 0
    for (const item of stats.values()) {
      additions += item.additions
      deletions += item.deletions
    }
    return { head, base, files: stats.size, additions, deletions }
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

    if (!(await hasHead(currentProject().directory))) {
      throw new PrerequisiteError({ reason: "unborn_head", message: "vcs branch diff requires a committed HEAD" })
    }
    const target = await defaultBranchRef(currentProject().directory)
    const ref = await mergeBase(currentProject().directory, target)
    return diffAgainstRef(currentProject().directory, ref, options)
  }
}
