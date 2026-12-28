import path from "node:path"
import fs from "node:fs/promises"
import { ProjectInstanceContext } from "../project/instance-context"
import { ProjectRuntimePaths } from "../project/runtime-paths"
import { gitPathBatches, hostGit as runGit, type GitResult } from "../util/git"
import { inspectGitBlobs, type GitTreeEntry as TreeEntry } from "../util/git-tree"
import type { Patch } from "./types"
import { SnapshotIntegrityError } from "./errors"
import { withRevertJournal, snapshotPathKey } from "./revert-journal"
import type { RewindFile } from "./checkpoint"
import { existingRewindDirectory, exactBaseNameOnDisk, MAX_SINGLE_FILE_BYTES, sha256 } from "./rewind-target"

const coreSymlinks =
  process.env.OPENCORVUS_SNAPSHOT_CORE_SYMLINKS || (process.platform === "win32" ? "false" : "true")
export const MAX_SNAPSHOT_CAT_FILE_BATCH_BYTES = 64 * 1024 * 1024
const MAX_SNAPSHOT_PATHS = 200

export function currentProject() {
  return ProjectInstanceContext.use()
}

export function gitdir() {
  const project = currentProject().project
  return ProjectRuntimePaths.snapshotCacheRoot(project.worktree, project.id)
}

export function snapshotArgs(git: string, cwd = currentProject().directory) {
  let effectiveGitDir = git
  if (cwd && path.isAbsolute(git) && path.isAbsolute(cwd)) {
    const relative = path.relative(cwd, git)
    if (relative && !path.isAbsolute(relative) && relative.length < git.length) {
      effectiveGitDir = relative
    }
  }
  return [
    "-c", "core.fsmonitor=false",
    "-c", `core.symlinks=${coreSymlinks}`,
    "--git-dir", effectiveGitDir, "--work-tree", currentProject().worktree,
  ]
}

export async function gitText(command: Promise<GitResult>, label: string) {
  const result = await command
  if (result.exitCode !== 0) {
    const stderr = result.stderr.toString().trim()
    const stdout = result.stdout.toString().trim()
    throw new SnapshotIntegrityError({
      message: `${label} failed${stderr ? `: ${stderr}` : ""}`,
      operation: label,
      cwd: currentProject().directory,
      worktree: currentProject().worktree,
      gitDir: gitdir(),
      exitCode: result.exitCode,
      stderr: stderr.slice(0, 4_000) || undefined,
      stdout: stdout.slice(0, 4_000) || undefined,
    })
  }
  return result.text()
}

export function normalizePatchEvidence<P extends Pick<Patch, "hash" | "files">>(patch: P): P {
  return {
    ...patch,
    files: patch.files.map(toWorktreeRelative),
  }
}

export function toWorktreeRelative(file: string) {
  const absolute = path.isAbsolute(file) ? file : path.join(currentProject().worktree, file)
  const relative = path.relative(currentProject().worktree, absolute)
  if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
    throw new Error(`snapshot path outside worktree: ${file}`)
  }
  return relative.split(path.sep).join("/")
}

export type StepPatch = Patch & { after?: string; resumeBefore?: string[] }
type Change = {
  file: string
  before?: TreeEntry
  after?: TreeEntry
  afterFile?: string
  resumed?: { entry?: TreeEntry; file?: string }
  continuous: boolean
}

function sameEntry(left?: TreeEntry, right?: TreeEntry) {
  return left?.id === right?.id && left?.mode === right?.mode
}

export async function revert(patches: StepPatch[], mode: "exact" | "if-unchanged" = "exact") {
  const apply = await prepareRevert(patches, mode)
  return apply()
}

async function resolvePatch(git: string, patch: StepPatch, compare: boolean): Promise<Change[]> {
  const item = normalizePatchEvidence(patch)
  const resume = new Set(patch.resumeBefore?.map(toWorktreeRelative))
  const before = await treeObjects(git, item.hash, item.files)
  const after = compare && item.after ? await treeObjects(git, item.after, item.files) : undefined
  const uniqueFiles = Array.from(new Set(item.files))
  if (process.platform !== "win32") {
    return uniqueFiles.map((file) => {
      const first = before.get(file)
      const last = after?.get(file)
      const continuous = !!after && (!first || first.mode.startsWith("100")) && (!last || last.mode.startsWith("100"))
      const resumed = resume.has(file) ? { entry: first } : undefined
      return { file, before: first, after: last, continuous, resumed }
    })
  }

  // On Windows, a case-only rename produces two entries in `--no-renames` diff
  // (`Low.txt` absent from `before` and `low.txt` present in `before`). Pair
  // both spellings under one case-insensitive physical key before merging
  // patches so ASCII sort order can never drop `before` and delete the file.
  const grouped = new Map<string, string[]>()
  for (const file of uniqueFiles) {
    const key = snapshotPathKey(file)
    const list = grouped.get(key)
    if (list) list.push(file)
    else grouped.set(key, [file])
  }

  const steps: Change[] = []
  for (const spellings of grouped.values()) {
    const beforeMatches = spellings.filter((file) => before.has(file))
    if (beforeMatches.length > 1) {
      throw new SnapshotIntegrityError({
        message: `Snapshot tree ${item.hash} contains ambiguous Windows case collisions: ${beforeMatches.join(", ")}`,
        operation: "snapshot resolve patch",
        cwd: currentProject().directory,
        worktree: currentProject().worktree,
        gitDir: git,
      })
    }
    const afterMatches = after ? spellings.filter((file) => after.has(file)) : []
    if (afterMatches.length > 1) {
      throw new SnapshotIntegrityError({
        message: `Snapshot target tree ${item.after} contains ambiguous Windows case collisions: ${afterMatches.join(", ")}`,
        operation: "snapshot resolve patch",
        cwd: currentProject().directory,
        worktree: currentProject().worktree,
        gitDir: git,
      })
    }
    const canonicalFile = beforeMatches[0] ?? afterMatches[0] ?? spellings[0]!
    const afterFile = afterMatches[0] && afterMatches[0] !== canonicalFile ? afterMatches[0] : undefined
    const first = beforeMatches[0] ? before.get(beforeMatches[0]) : undefined
    const last = afterMatches[0] ? after?.get(afterMatches[0]) : undefined
    const continuous = !!after && (!first || first.mode.startsWith("100")) && (!last || last.mode.startsWith("100"))
    const resumed = spellings.some((file) => resume.has(file)) ? { entry: first, file: canonicalFile } : undefined
    steps.push({
      file: canonicalFile,
      before: first,
      after: last,
      afterFile,
      continuous,
      resumed,
    })
  }
  return steps
}

// Only paths shared with separate checkpoints need byte identities across stores.
export async function checkpointFiles(patch: StepPatch) {
  const git = gitdir()
  const cwd = currentProject().worktree
  const steps = await resolvePatch(git, patch, true)
  const files: RewindFile[] = []
  const read = (changes: Pick<Change, "before" | "after">[]) => inspectGitBlobs({
    cwd, prefix: snapshotArgs(git, cwd), changes,
    contents: {
      maxBytes: MAX_SNAPSHOT_CAT_FILE_BATCH_BYTES,
      select(blobs) {
        return new Set([...blobs].filter(([, blob]) => blob.size <= MAX_SINGLE_FILE_BYTES).map(([id]) => id))
      },
    },
  })
  // Reserve space for cat-file headers and two full-size objects per path.
  const batchSize = Math.floor((MAX_SNAPSHOT_CAT_FILE_BATCH_BYTES - 4096) / (2 * MAX_SINGLE_FILE_BYTES))
  for (let offset = 0; offset < steps.length; offset += batchSize) {
    const batch = steps.slice(offset, offset + batchSize)
    const blobs = await read(batch)
    const digest = (entry?: TreeEntry) => {
      if (!entry) return undefined
      const body = blobs.get(entry.id)?.body
      return body && (entry.mode === "100644" || entry.mode === "100755") ? sha256(body) : null
    }
    for (const { file, before, after, afterFile, continuous, resumed } of batch) {
      const first = digest(before)
      const last = digest(after)
      files.push({
        filePath: path.resolve(cwd, file), existedBefore: Boolean(before),
        beforeHash: first ?? undefined, afterHash: last ?? undefined,
        resumeBefore: !!resumed,
        beforeMode: before && process.platform !== "win32" ? (before.mode === "100755" ? 0o755 : 0o644) : undefined,
        snapshot: {
          known: continuous && first !== null && last !== null,
          executableAfter: after && process.platform !== "win32" ? after.mode === "100755" : undefined,
          ...(afterFile ? { afterFilePath: path.resolve(cwd, afterFile) } : {}),
          readBefore: async () => before ? (await read([{ before }])).get(before.id)?.body : undefined,
        },
      })
    }
  }
  return files
}

export async function prepareRevert(patches: StepPatch[], mode: "exact" | "if-unchanged") {
  const git = gitdir()
  const changes = new Map<string, Change>()
  // Resolve all recorded trees before the first checkout. Only changed paths
  // have to connect across steps, unrelated changes elsewhere are irrelevant.
  for (const patch of patches) {
    for (const step of await resolvePatch(git, patch, mode === "if-unchanged")) {
      const key = snapshotPathKey(step.file)
      const prior = changes.get(key)
      if (prior) {
        prior.continuous &&= step.continuous && sameEntry(prior.after, step.before)
        if (step.resumed) prior.resumed = step.resumed
        prior.after = step.after
        const nextAfterFile = step.afterFile ?? step.file
        prior.afterFile = nextAfterFile !== prior.file ? nextAfterFile : undefined
      } else {
        changes.set(key, step)
      }
    }
  }

  return () => applyRevert(git, changes, mode)
}

async function applyRevert(git: string, changes: Map<string, Change>, mode: "exact" | "if-unchanged") {
  const root = currentProject().worktree
  const eligible: Change[] = []
  const skippedFiles: string[] = []
  for (const batch of gitPathBatches(changes.values(), change => change.file, MAX_SNAPSHOT_PATHS)) {
    const live = mode === "if-unchanged" ? await worktreeEntries(git, batch) : undefined
    for (const change of batch) {
      const { file, before, after, afterFile, continuous, resumed } = change
      if (live) {
        const current = live.get(file)
        const expectedAfterFile = resumed ? (resumed.file ?? file) : (afterFile ?? file)
        const caseRename = process.platform === "win32" && path.basename(expectedAfterFile) !== path.basename(file)
        const beforeCaseMatches = !caseRename || current?.baseName === path.basename(file)
        const afterCaseMatches = !caseRename || current?.baseName === path.basename(expectedAfterFile)
        if (current !== null && sameEntry(current, before) && beforeCaseMatches) continue
        if (
          !continuous ||
          current === null ||
          !sameEntry(current, resumed ? resumed.entry : after) ||
          !afterCaseMatches
        ) {
          skippedFiles.push(file)
          continue
        }
      }
      eligible.push(change)
    }
  }
  if (eligible.length === 0) return { revertedFiles: [], skippedFiles }

  await withRevertJournal({ root, git, targets: eligible }, async publish => {
    const restores = eligible.filter((change): change is Change & { before: TreeEntry } => Boolean(change.before))
    const source = { cwd: root, prefix: snapshotArgs(git, root) }
    for (const batch of gitPathBatches(restores, change => change.file, MAX_SNAPSHOT_PATHS)) {
      const changes = batch.map(({ before }) => ({ before }))
      const sizes = await inspectGitBlobs({ ...source, changes })
      for (let start = 0; start < changes.length;) {
        let end = start
        let maxBytes = 4096
        while (end < changes.length) {
          const size = sizes.get(changes[end]!.before.id)!.size + 256
          if (end > start && maxBytes + size > MAX_SNAPSHOT_CAT_FILE_BATCH_BYTES) break
          maxBytes += size
          end++
        }
        const blobs = await inspectGitBlobs({
          ...source, changes: changes.slice(start, end),
          contents: { maxBytes, select: entries => new Set(entries.keys()) },
        })
        for (const { file, before } of batch.slice(start, end)) {
          const body = blobs.get(before.id)?.body
          if (!body) throw new Error(`Missing snapshot blob for ${file}`)
          await publish(file, before.mode, body)
        }
        start = end
      }
    }
  })
  return { revertedFiles: eligible.map(change => change.file), skippedFiles }
}

// Missing paths have no entry. Null denotes a path that cannot be compared
// safely, including a replacement link anywhere below the worktree root.
async function worktreeEntries(git: string, changes: Change[]) {
  const root = currentProject().worktree
  const entries = new Map<string, (TreeEntry & { baseName?: string }) | null>()
  const files: string[] = []
  const directories = new Set<string>()
  for (const { file, afterFile } of changes) {
    const absolute = path.join(root, file)
    if (!(await existingRewindDirectory(absolute, directories))) {
      entries.set(file, null)
      continue
    }
    const stat = await fs.lstat(absolute).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error
    })
    if (!stat) continue
    if (!stat.isFile()) {
      entries.set(file, null)
      continue
    }
    const baseName = process.platform === "win32" && afterFile ? await exactBaseNameOnDisk(absolute) : path.basename(file)
    files.push(file)
    entries.set(file, { id: "", mode: stat.mode & 0o100 ? "100755" : "100644", baseName })
  }
  if (files.length) {
    // Compare physical bytes, without rewriting them through a clean filter or
    // storing the user's later edits in the snapshot repository.
    const text = await gitText(
      runGit([...snapshotArgs(git, root), "hash-object", "--no-filters", "--", ...files],
        { cwd: root, timeoutProfile: "default" }),
      "snapshot compare worktree",
    )
    const ids = text.trim().split(/\r?\n/)
    if (ids.length !== files.length) throw new Error("Incomplete snapshot worktree comparison")
    for (const [index, file] of files.entries()) entries.get(file)!.id = ids[index]!
  }
  return entries
}

async function treeObjects(git: string, hash: string, files: string[]) {
  const objects = new Map<string, TreeEntry>()
  for (const chunk of gitPathBatches(files, file => file, MAX_SNAPSHOT_PATHS)) {
    const text = await gitText(
      runGit(
        [...snapshotArgs(git, currentProject().worktree), "--literal-pathspecs", "ls-tree", "-r", "-z", hash, "--", ...chunk],
        { cwd: currentProject().worktree, timeoutProfile: "default" },
      ),
      "snapshot ls-tree",
    )
    for (const entry of text.split("\0")) {
      if (!entry) continue
      const tab = entry.indexOf("\t")
      if (tab < 0) throw new Error(`unexpected ls-tree entry: ${entry}`)
      const header = entry.slice(0, tab)
      const file = entry.slice(tab + 1)
      const [mode, type, id] = header.split(" ")
      if (type !== "blob" || !mode || !id) continue
      objects.set(file, { id, mode })
    }
  }
  return objects
}
