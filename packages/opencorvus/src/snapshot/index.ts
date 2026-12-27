import { freezeTree, materialize as materializeFrozen, snapshotAttributes } from "./materialize"
import { sessionSnapshotExcludes } from "./excludes"
import { randomUUID } from "node:crypto"
import path from "path"
import fs from "fs/promises"
import { isUtf8 } from "node:buffer"
import { Global } from "../global"
import { removeManagedDirectoryTree } from "@opencorvus-ai/util/runtime-directories"
import { Log } from "../util/log"
import { Flag } from "../flag/flag"
import { Config } from "../config/config"
import { ProjectInstanceContext } from "../project/instance-context"
import { Project } from "../project/project"
import { ProjectRuntimePaths } from "../project/runtime-paths"
import { Filesystem } from "../util/filesystem"
import { gitPathBatches, hostGit as runGit, type GitResult } from "../util/git"
import { inspectGitBlobs, parseTreeDiff, treeDiffArgs, type GitTreeChange, type GitTreeEntry as TreeEntry } from "../util/git-tree"
import { LruCache } from "../util/lru-cache"
import { stageGitSourceEntries } from "../util/git-source-stage"
import type { RewindFile } from "./checkpoint"
import { existingRewindDirectory, exactBaseNameOnDisk, MAX_SINGLE_FILE_BYTES, sha256 } from "./rewind-target"
import {
  EMPTY_TREE_HASH as _EMPTY_TREE_HASH,
  EMPTY_TREE_WHOLE_WORKTREE_FILE_COUNT as _EMPTY_TREE_WHOLE_WORKTREE_FILE_COUNT,
  FileDiff as _FileDiff,
  formatPatchEvidence as _formatPatchEvidence,
  Patch as _Patch,
  patchEvidenceSummary as _patchEvidenceSummary,
} from "./types"
import type {
  FileDiff as _FileDiffType,
  Patch as _PatchType,
  PatchEvidenceSummary as _PatchEvidenceSummaryType,
  SavedSnapshotFileDiff,
} from "./types"
import {
  SnapshotEmptyTreeError as _SnapshotEmptyTreeError,
  SnapshotIntegrityError as _SnapshotIntegrityError,
} from "./errors"

// Disk reclamation belongs to ProjectGC alone: every tree object emitted by
// `track()` is dangling immediately (no ref, no reflog), so any local
// `git gc --prune=now` would shred snapshot hashes that live message parts
// and task baselines still point to. The previous hourly Scheduler job and
// the per-deleteTask cleanup had exactly that effect — confirmed by
// snapshot-benchmark.ts. Whole-project rm via ProjectGC is the only safe
// reclaim path; per-snapshot pruning would need ref-anchored snapshots,
// which we deliberately do not maintain.

export namespace Snapshot {
  const log = Log.create({ service: "snapshot" })
  export const EMPTY_TREE_HASH = _EMPTY_TREE_HASH
  export const EMPTY_TREE_WHOLE_WORKTREE_FILE_COUNT = _EMPTY_TREE_WHOLE_WORKTREE_FILE_COUNT
  export const SnapshotIntegrityError = _SnapshotIntegrityError
  export const SnapshotEmptyTreeError = _SnapshotEmptyTreeError
  const coreSymlinks =
    process.env.OPENCORVUS_SNAPSHOT_CORE_SYMLINKS || (process.platform === "win32" ? "false" : "true")
  const pendingGitDirs = new Map<string, Promise<void>>()
  const MAX_SNAPSHOT_CAT_FILE_BATCH_BYTES = 64 * 1024 * 1024
  const MAX_SNAPSHOT_PATHS = 200
  const resolvedExcludePaths = new LruCache<string, string>(256)

  function currentProject() {
    return ProjectInstanceContext.use()
  }

  export const materialize=materializeFrozen
  export async function captureRequired(sourceOccurrenceID:string){
    return freezeTree(await trackRequired(),sourceOccurrenceID)
  }
  export async function track() {
    const project = currentProject().project
    if (!Project.isGitRepo(project.worktree) || Flag.OPENCORVUS_CLIENT === "acp") return
    const cfg = await Config.get()
    if (cfg.snapshot !== true) return
    return trackRequired()
  }

  /** Capture a tree for an execution contract that requires exact worktree attribution. */
  export async function trackRequired() {
    const project = currentProject().project
    if (!Project.isGitRepo(project.worktree)) {
      throw new SnapshotIntegrityError({
        message: "Required snapshot capture needs a Git project worktree.",
        operation: "required snapshot track",
        cwd: currentProject().directory,
        worktree: currentProject().worktree,
        gitDir: gitdir(),
      })
    }
    return withSnapshotIndex(async (git, indexFile) => {
      const hash = (
        await gitText(
          runGit([...snapshotArgs(git), "write-tree"], {
            cwd: currentProject().directory,
            env: { GIT_INDEX_FILE: indexFile },
            timeoutProfile: "default",
          }),
          "snapshot write-tree",
        )
      ).trim()
      if (hash === EMPTY_TREE_HASH && (await hasTrackableContent(git, indexFile))) {
        throw new SnapshotEmptyTreeError({
          message: "Snapshot track produced the Git empty tree for a non-empty worktree.",
          operation: "snapshot track",
          cwd: currentProject().directory,
          worktree: currentProject().worktree,
          gitDir: git,
        })
      }
      log.info("tracking", { hash, cwd: currentProject().directory, git })
      return hash
    })
  }

  // Re-exported from ./types so schema-only consumers (engine/store, engine/model)
  // can import directly from "@/snapshot/types" without pulling in the runtime
  // surface (Scheduler, Instance, file I/O). External callers using the
  // `Snapshot.Patch` namespace form keep working unchanged.
  export const Patch = _Patch
  export type Patch = _PatchType
  export function patchEvidenceSummary(patch: Pick<Patch, "hash" | "files">) {
    return _patchEvidenceSummary(normalizePatchEvidence(patch))
  }
  export type PatchEvidenceSummary = _PatchEvidenceSummaryType
  export function formatPatchEvidence(patch: Pick<Patch, "hash" | "files">) {
    return _formatPatchEvidence(normalizePatchEvidence(patch))
  }

  export function assertPatchEvidenceIntegrity(patch: Patch) {
    if (patch.hash !== EMPTY_TREE_HASH) return
    if (patch.files.length < EMPTY_TREE_WHOLE_WORKTREE_FILE_COUNT) return
    throw new SnapshotEmptyTreeError({
      message: "Refusing to persist empty-tree patch evidence that appears to cover the whole worktree.",
      operation: "snapshot patch",
      cwd: currentProject().directory,
      worktree: currentProject().worktree,
      gitDir: gitdir(),
      fileCount: patch.files.length,
    })
  }

  export async function patch(hash: string, after?: string): Promise<Patch> {
    const end = after ?? (await trackRequired())
    const files = await gitText(
      runGit(
        [
          "-c",
          "diff.relative=false",
          ...snapshotArgs(gitdir()),
          "diff",
          "--no-ext-diff",
          "--no-renames",
          "--name-only",
          "-z",
          hash,
          end,
          "--",
          ".",
        ],
        { cwd: currentProject().directory, timeoutProfile: "default" },
      ),
      "snapshot patch diff",
    )
    return { hash, files: files.split("\0").filter(Boolean).map(toWorktreeRelative) }
  }

  // Restore = "make the worktree match this snapshot exactly". Implemented
  // by going through the same primitive `revert()` already uses: collect the
  // worktree-vs-snapshot delta via `patch()`, then let `revert()` re-checkout
  // each modified path and unlink the ones absent from the snapshot tree.
  // The previous `read-tree + checkout-index -a -f` form left untracked
  // worktree files behind because checkout-index only writes — it never
  // removes — so restoring after `track() → write extras → restore()` would
  // silently leave the extras on disk.
  export async function restore(snapshot: string) {
    log.info("restore", { commit: snapshot })
    const p = await patch(snapshot)
    await revert([p])
  }

  export type StepPatch = Patch & { after?: string; resumeBefore?: string[] }
  type Change = {
    file: string
    hash: string
    before?: TreeEntry
    after?: TreeEntry
    afterFile?: string
    resumed?: { entry?: TreeEntry; file?: string }
    continuous: boolean
    removeBeforeCheckout?: string[]
  }

  function sameEntry(left?: TreeEntry, right?: TreeEntry) {
    return left?.id === right?.id && left?.mode === right?.mode
  }

  function snapshotPathKey(file: string) {
    return process.platform === "win32" ? file.toLowerCase() : file
  }

  function recordRemoveBeforeCheckout(existing: string[] | undefined, target: string, keepFile: string) {
    if (target === keepFile) return existing
    if (!existing) return [target]
    return existing.includes(target) ? existing : [...existing, target]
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
        return { file, hash: item.hash, before: first, after: last, continuous, resumed }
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
      let removeBeforeCheckout: string[] | undefined
      if (first) {
        for (const spelling of spellings) {
          removeBeforeCheckout = recordRemoveBeforeCheckout(removeBeforeCheckout, spelling, canonicalFile)
        }
      }
      steps.push({
        file: canonicalFile,
        hash: item.hash,
        before: first,
        after: last,
        afterFile,
        continuous,
        resumed,
        removeBeforeCheckout,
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
      cwd, prefix: snapshotArgs(git), changes,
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
          if (prior.before) {
            prior.removeBeforeCheckout = recordRemoveBeforeCheckout(prior.removeBeforeCheckout, step.file, prior.file)
            for (const stale of step.removeBeforeCheckout ?? []) {
              prior.removeBeforeCheckout = recordRemoveBeforeCheckout(prior.removeBeforeCheckout, stale, prior.file)
            }
          }
        } else {
          changes.set(key, step)
        }
      }
    }

    return () => applyRevert(git, changes, mode)
  }

  async function restoreSnapshotSymlink(git: string, change: Change) {
    const entry = change.before
    if (!entry || entry.mode !== "120000") return
    const target = await gitText(
      runGit([...snapshotArgs(git), "cat-file", "blob", entry.id], {
        cwd: currentProject().worktree,
        timeoutProfile: "default",
      }),
      "snapshot read symlink target",
    )
    const root = currentProject().worktree
    const absolute = path.join(root, change.file)
    await fs.mkdir(path.dirname(absolute), { recursive: true })
    for (const stale of change.removeBeforeCheckout ?? []) {
      await removeSnapshotAbsentFile(path.join(root, stale))
    }
    await removeSnapshotAbsentFile(absolute)
    const resolvedTarget = path.resolve(path.dirname(absolute), target)
    const targetStat = await fs.stat(resolvedTarget).catch(() => undefined)
    const type = process.platform === "win32" ? (targetStat?.isDirectory() ? "dir" : "file") : undefined
    try {
      await fs.symlink(target, absolute, type)
    } catch (cause) {
      throw new SnapshotIntegrityError(
        {
          message: `Failed to restore symbolic link ${change.file}: ${cause instanceof Error ? cause.message : String(cause)}`,
          operation: "snapshot restore symlink",
          cwd: currentProject().directory,
          worktree: root,
          gitDir: git,
        },
        { cause },
      )
    }
    const stat = await fs.lstat(absolute)
    const actual = await fs.readlink(absolute)
    if (!stat.isSymbolicLink() || actual !== target) {
      throw new SnapshotIntegrityError({
        message: `Symbolic link verification failed after restoring ${change.file}`,
        operation: "snapshot verify symlink",
        cwd: currentProject().directory,
        worktree: root,
        gitDir: git,
      })
    }
  }

  type RevertPreimage =
    | { kind: "absent" }
    | { kind: "symlink"; target: string }
    | { kind: "file"; backupPath: string; mode: number; digest: string }
    | { kind: "directory"; entries: Array<{ relativePath: string; preimage: Exclude<RevertPreimage, { kind: "directory" }> }> }

  async function collectDirectoryDescendants(dirPath: string): Promise<string[]> {
    const descendants: string[] = []
    const entries = await fs.readdir(dirPath, { withFileTypes: true })
    for (const entry of entries) {
      const childPath = path.join(dirPath, entry.name)
      if (entry.isDirectory()) {
        descendants.push(...(await collectDirectoryDescendants(childPath)))
      } else {
        descendants.push(childPath)
      }
    }
    return descendants
  }

  async function assertDirectoryReplacementsCovered(git: string, eligible: readonly Change[]) {
    const root = currentProject().worktree
    const coveredKeys = new Set<string>()
    for (const change of eligible) {
      coveredKeys.add(snapshotPathKey(change.file))
      for (const stale of change.removeBeforeCheckout ?? []) {
        coveredKeys.add(snapshotPathKey(stale))
      }
    }
    for (const change of eligible) {
      if (!change.before) continue
      const absolute = path.join(root, change.file)
      const stat = await fs.lstat(absolute).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined
        throw error
      })
      if (!stat?.isDirectory()) continue
      const descendants = await collectDirectoryDescendants(absolute)
      const uncovered: string[] = []
      for (const descendant of descendants) {
        const relative = toWorktreeRelative(descendant)
        if (!coveredKeys.has(snapshotPathKey(relative))) uncovered.push(relative)
      }
      if (uncovered.length > 0) {
        uncovered.sort()
        const sample = uncovered.slice(0, 10).join(", ")
        const more = uncovered.length > 10 ? ` (+${uncovered.length - 10} more)` : ""
        throw new SnapshotIntegrityError({
          message: `Refusing to replace directory ${change.file} with snapshot file: directory contains unsnapshotted entries (${sample}${more}).`,
          operation: "snapshot revert directory coverage",
          cwd: currentProject().directory,
          worktree: root,
          gitDir: git,
        })
      }
    }
  }

  async function captureLeafPreimage(
    absolute: string,
    journalDir: string,
    index: { next: number },
  ): Promise<Exclude<RevertPreimage, { kind: "directory" }>> {
    const stat = await fs.lstat(absolute).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined
      throw error
    })
    if (!stat) return { kind: "absent" }
    if (stat.isSymbolicLink()) return { kind: "symlink", target: await fs.readlink(absolute) }
    if (stat.isFile()) {
      const backupPath = path.join(journalDir, `preimage-${index.next++}`)
      const bytes = await fs.readFile(absolute)
      await fs.writeFile(backupPath, bytes)
      return { kind: "file", backupPath, mode: stat.mode, digest: sha256(bytes) }
    }
    throw new Error(`Unsupported filesystem entry for snapshot revert journal: ${absolute}`)
  }

  async function capturePreimage(
    root: string,
    relative: string,
    journalDir: string,
    index: { next: number },
  ): Promise<RevertPreimage> {
    const absolute = path.join(root, relative)
    const stat = await fs.lstat(absolute).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined
      throw error
    })
    if (!stat) return { kind: "absent" }
    if (stat.isDirectory()) {
      const descendants = await collectDirectoryDescendants(absolute)
      const entries: Array<{ relativePath: string; preimage: Exclude<RevertPreimage, { kind: "directory" }> }> = []
      for (const descendant of descendants) {
        entries.push({
          relativePath: toWorktreeRelative(descendant),
          preimage: await captureLeafPreimage(descendant, journalDir, index),
        })
      }
      return { kind: "directory", entries }
    }
    return captureLeafPreimage(absolute, journalDir, index)
  }

  async function restoreLeafPreimage(
    absolute: string,
    preimage: Exclude<RevertPreimage, { kind: "directory" }>,
  ): Promise<void> {
    if (preimage.kind === "absent") {
      await fs.rm(absolute, { force: true, recursive: true })
      return
    }
    if (preimage.kind === "symlink") {
      const existing = await fs.lstat(absolute).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined
        throw error
      })
      if (existing?.isSymbolicLink() && (await fs.readlink(absolute)) === preimage.target) return
      await fs.mkdir(path.dirname(absolute), { recursive: true })
      await fs.rm(absolute, { force: true, recursive: true })
      const resolvedTarget = path.resolve(path.dirname(absolute), preimage.target)
      const targetStat = await fs.stat(resolvedTarget).catch(() => undefined)
      const type = process.platform === "win32" ? (targetStat?.isDirectory() ? "dir" : "file") : undefined
      await fs.symlink(preimage.target, absolute, type)
      return
    }
    const existing = await fs.lstat(absolute).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined
      throw error
    })
    if (existing?.isFile()) {
      const currentBytes = await fs.readFile(absolute)
      if (sha256(currentBytes) === preimage.digest) return
    }
    await fs.mkdir(path.dirname(absolute), { recursive: true })
    if (existing?.isDirectory() || existing?.isSymbolicLink()) {
      await fs.rm(absolute, { force: true, recursive: true })
    }
    await fs.copyFile(preimage.backupPath, absolute)
    if (process.platform !== "win32") await fs.chmod(absolute, preimage.mode).catch(() => undefined)
  }

  async function restorePreimage(root: string, relative: string, preimage: RevertPreimage): Promise<void> {
    const absolute = path.join(root, relative)
    if (preimage.kind === "directory") {
      const existing = await fs.lstat(absolute).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined
        throw error
      })
      if (existing && !existing.isDirectory()) await fs.rm(absolute, { force: true, recursive: true })
      await fs.mkdir(absolute, { recursive: true })
      for (const child of preimage.entries) {
        await restoreLeafPreimage(path.join(root, child.relativePath), child.preimage)
      }
      return
    }
    await restoreLeafPreimage(absolute, preimage)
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

    // Verify all directory-to-file replacements before any filesystem mutation.
    await assertDirectoryReplacementsCovered(git, eligible)

    // Capture a durable preimage journal for every physical target so partial
    // failures (such as Windows sharing violations) never leave a half-reverted tree.
    const journalDir = await Global.createTemporaryDirectory("snapshot-revert-journal-")
    let preserveJournal = false
    const preimages = new Map<string, { file: string; preimage: RevertPreimage }>()
    const counter = { next: 0 }
    try {
      for (const change of eligible) {
        for (const target of [...(change.removeBeforeCheckout ?? []), change.file]) {
          const key = snapshotPathKey(target)
          if (preimages.has(key)) continue
          preimages.set(key, {
            file: target,
            preimage: await capturePreimage(root, target, journalDir, counter),
          })
        }
      }

      const appliedKeys: string[] = []
      const appliedSet = new Set<string>()
      const markTouched = (file: string) => {
        const key = snapshotPathKey(file)
        if (!appliedSet.has(key)) {
          appliedSet.add(key)
          appliedKeys.push(key)
        }
      }

      const revertedFiles: string[] = []
      try {
        for (const batch of gitPathBatches(eligible, change => change.file, MAX_SNAPSHOT_PATHS)) {
          const symlinks = batch.filter((change) => change.before?.mode === "120000")
          const regular = batch.filter((change) => change.before?.mode !== "120000")
          for (const link of symlinks) {
            for (const stale of link.removeBeforeCheckout ?? []) markTouched(stale)
            markTouched(link.file)
            await restoreSnapshotSymlink(git, link)
            revertedFiles.push(link.file)
          }
          for (const [hash, group] of Map.groupBy(regular, change => change.before ? change.hash : undefined)) {
            const files = group.map(change => change.file)
            if (hash) {
              for (const change of group) {
                for (const stale of change.removeBeforeCheckout ?? []) {
                  markTouched(stale)
                  await removeSnapshotAbsentFile(path.join(root, stale))
                }
                markTouched(change.file)
              }
              await checkoutSnapshotPaths(git, hash, files)
            } else {
              for (const file of files) {
                markTouched(file)
                await removeSnapshotAbsentFile(path.join(root, file))
              }
            }
            revertedFiles.push(...files)
          }
        }
      } catch (applyError) {
        const rollbackFailures: Array<{ file: string; error: string }> = []
        for (let i = appliedKeys.length - 1; i >= 0; i--) {
          const record = preimages.get(appliedKeys[i]!)
          if (!record) continue
          try {
            await restorePreimage(root, record.file, record.preimage)
          } catch (rollbackError) {
            rollbackFailures.push({
              file: record.file,
              error: rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
            })
          }
        }
        if (rollbackFailures.length > 0) {
          preserveJournal = true
          await fs
            .writeFile(
              path.join(journalDir, "manifest.json"),
              JSON.stringify(
                {
                  operation: "snapshot revert rollback",
                  worktree: root,
                  originalError: applyError instanceof Error ? applyError.message : String(applyError),
                  outstanding: rollbackFailures,
                },
                null,
                2,
              ),
              "utf8",
            )
            .catch(() => undefined)
          throw new SnapshotIntegrityError(
            {
              message:
                `Snapshot revert failed (${applyError instanceof Error ? applyError.message : String(applyError)}) ` +
                `and rollback left unrecovered paths [${rollbackFailures.map((item) => item.file).join(", ")}]; ` +
                `recovery journal preserved at ${journalDir}`,
              operation: "snapshot revert rollback",
              cwd: currentProject().directory,
              worktree: root,
              gitDir: git,
            },
            { cause: applyError },
          )
        }
        throw applyError
      }
      return { revertedFiles, skippedFiles }
    } finally {
      if (!preserveJournal) await removeManagedDirectoryTree(journalDir)
    }
  }

  export async function diff(hash: string) {
    return withSnapshotIndex(async (git, indexFile) => {
      return await gitText(
        runGit([...snapshotArgs(git), "-c", "core.quotepath=false", "diff", "--no-ext-diff", hash, "--", "."], {
          cwd: currentProject().worktree,
          env: { GIT_INDEX_FILE: indexFile },
          timeoutProfile: "default",
        }),
        "snapshot diff",
      )
    })
  }

  // Re-exported from ./types — see Patch above for rationale.
  export const FileDiff = _FileDiff
  export type FileDiff = _FileDiffType
  export function diffFull(from: string, to: string) {
    return diffRanges([{ from, to }])
  }

  export async function diffRanges(ranges: readonly { from: string; to: string }[]): Promise<SavedSnapshotFileDiff[]> {
    if (!ranges.length) return []
    const git = gitdir()
    const project = currentProject()
    const prefix = snapshotArgs(git)
    try {
      // Independent steps keep their own endpoints but share one body budget.
      const rows: GitTreeChange[] = []
      for (const { from, to } of ranges) {
        const output = await gitText(
          runGit([...prefix, ...treeDiffArgs(from, to)], { cwd: project.directory, timeoutProfile: "default" }),
          "snapshot comparison",
        )
        for (const row of parseTreeDiff(output)) rows.push(row)
      }
      const candidates = rows.filter(row => !row.binary && row.before?.mode !== "160000" && row.after?.mode !== "160000")
      const included = new Set<GitTreeChange>()
      const blobs = await inspectGitBlobs({
        cwd: project.worktree,
        prefix,
        changes: candidates,
        contents: {
          maxBytes: MAX_SNAPSHOT_CAT_FILE_BATCH_BYTES,
          select(blobs, available) {
            // Keep both sides together. Charge each path for its saved text,
            // even when Git can send the same object just once.
            const selected = new Set<string>()
            const size = (side?: TreeEntry) => side ? blobs.get(side.id)!.size : 0
            const costs = candidates.map(row => ({ row, bytes: size(row.before) + size(row.after) }))
            for (const { row, bytes } of costs.sort((a, b) => a.bytes - b.bytes)) {
              if (bytes > available) break
              available -= bytes
              included.add(row)
              if (row.before) selected.add(row.before.id)
              if (row.after) selected.add(row.after.id)
            }
            return selected
          },
        },
      })
      const decoder = new TextDecoder("utf-8", { ignoreBOM: true })
      const texts = new Map<string, string>()
      for (const [id, { body }] of blobs) {
        if (body && isUtf8(body) && !body.includes(0)) texts.set(id, decoder.decode(body))
      }
      return rows.map(row => {
        const before = included.has(row) && row.before ? texts.get(row.before.id) : undefined
        const after = included.has(row) && row.after ? texts.get(row.after.id) : undefined
        const verified =
          (!row.before || (before !== undefined && row.before.mode.startsWith("100"))) &&
          (!row.after || (after !== undefined && row.after.mode.startsWith("100")))
        return {
          file: row.file,
          before: before ?? "",
          after: after ?? "",
          additions: row.additions,
          deletions: row.deletions,
          status: row.status,
          comparisonKind: row.binary ? "binary" : verified ? "text" : "unknown",
        }
      })
    } catch (error) {
      if (error instanceof SnapshotIntegrityError) throw error
      throw new SnapshotIntegrityError({
        message: error instanceof Error ? error.message : String(error),
        operation: "snapshot comparison",
        cwd: project.directory,
        worktree: project.worktree,
        gitDir: git,
      })
    }
  }

  function gitdir() {
    const project = currentProject().project
    return ProjectRuntimePaths.snapshotCacheRoot(project.worktree, project.id)
  }

  function snapshotArgs(git: string) {
    return [
      "-c", "core.fsmonitor=false",
      "-c", `core.symlinks=${coreSymlinks}`,
      "--git-dir", git, "--work-tree", currentProject().worktree,
    ]
  }

  async function gitText(command: Promise<GitResult>, label: string) {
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

  function ensureGitDir(git: string) {
    const pending = pendingGitDirs.get(git)
    if (pending) return pending
    const next = initialize(git).finally(() => pendingGitDirs.delete(git))
    pendingGitDirs.set(git, next)
    return next
  }

  async function initialize(git: string) {
    // A capture owns a separate index. Probing the default index with status
    // can refresh it or mistake an unrelated index error for a missing repo.
    if (Filesystem.stat(path.join(git, "HEAD"))) return
    await fs.mkdir(git, { recursive: true })
    await gitText(
      runGit([...snapshotArgs(git), "init"], { cwd: currentProject().directory, timeoutProfile: "default" }),
      "snapshot init",
    )
    log.info("initialized", { cwd: currentProject().directory, git })
  }

  async function hasTrackableContent(git: string, indexFile: string) {
    const text = await gitText(
      runGit(
        [
          ...snapshotArgs(git),
          "ls-files",
          "--cached",
          "--others",
          "--exclude-standard",
          "-z",
          "--",
          ".",
        ],
        {
          cwd: currentProject().directory,
          env: { GIT_INDEX_FILE: indexFile },
          timeoutProfile: "default",
        },
      ),
      "snapshot list trackable content",
    )
    return text.length > 0
  }

  function normalizePatchEvidence<P extends Pick<Patch, "hash" | "files">>(patch: P): P {
    return {
      ...patch,
      files: patch.files.map(toWorktreeRelative),
    }
  }

  function toWorktreeRelative(file: string) {
    const absolute = path.isAbsolute(file) ? file : path.join(currentProject().worktree, file)
    const relative = path.relative(currentProject().worktree, absolute)
    if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
      throw new Error(`snapshot path outside worktree: ${file}`)
    }
    return relative.split(path.sep).join("/")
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
        runGit([...snapshotArgs(git), "hash-object", "--no-filters", "--", ...files],
          { cwd: root, timeoutProfile: "default" }),
        "snapshot compare worktree",
      )
      const ids = text.trim().split(/\r?\n/)
      if (ids.length !== files.length) throw new Error("Incomplete snapshot worktree comparison")
      for (const [index, file] of files.entries()) entries.get(file)!.id = ids[index]!
    }
    return entries
  }

  async function checkoutSnapshotPaths(git: string, hash: string, files: string[]) {
    await syncAttributes(git)
    await withTemporaryIndex(git, (indexFile) =>
      gitText(
        runGit([...snapshotArgs(git), "--literal-pathspecs", "checkout", hash, "--", ...files], {
          cwd: currentProject().worktree,
          timeoutProfile: "default",
          env: { GIT_INDEX_FILE: indexFile },
        }),
        "snapshot checkout",
      ),
    )
  }

  async function removeSnapshotAbsentFile(file: string) {
    try {
      await fs.unlink(file)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return
      throw err
    }
  }

  async function treeObjects(git: string, hash: string, files: string[]) {
    const objects = new Map<string, TreeEntry>()
    for (const chunk of gitPathBatches(files, file => file, MAX_SNAPSHOT_PATHS)) {
      const text = await gitText(
        runGit(
          [...snapshotArgs(git), "--literal-pathspecs", "ls-tree", "-r", "-z", hash, "--", ...chunk],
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

  // Each capture or live comparison stages into its own temporary index.
  async function withSnapshotIndex<T>(read: (git: string, indexFile: string) => Promise<T>) {
    const git = gitdir()
    await ensureGitDir(git)
    await syncAttributes(git)
    await syncExclude(git)
    return withTemporaryIndex(git, async (indexFile) => {
      await stageGitSourceEntries({
        cwd: currentProject().directory,
        prefix: snapshotArgs(git),
        env: { GIT_INDEX_FILE: indexFile },
        trackedIndexCwd: currentProject().directory,
        timeoutProfile: "default",
      })
      return read(git, indexFile)
    })
  }

  async function withTemporaryIndex<T>(git: string, run: (indexFile: string) => Promise<T>) {
    const indexFile = path.join(git, `index-${randomUUID()}`)
    try {
      return await run(indexFile)
    } finally {
      await Promise.all([fs.rm(indexFile, { force: true }), fs.rm(`${indexFile}.lock`, { force: true })])
    }
  }

  async function readInfo(file: string) {
    return fs.readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return ""
      throw error
    })
  }

  async function syncInfo(git: string, name: "attributes" | "exclude", content: string) {
    const target = path.join(git, "info", name)
    if ((await readInfo(target)) !== content) await Filesystem.writeAtomic(target, content)
  }

  function syncAttributes(git: string) {
    return syncInfo(git, "attributes", snapshotAttributes)
  }

  async function syncExclude(git: string) {
    const worktree = currentProject().worktree
    const key = `${git}\0${worktree}`
    let file = resolvedExcludePaths.get(key)
    if (!file) {
      const output = await gitText(
        runGit(["rev-parse", "--path-format=absolute", "--git-path", "info/exclude"], {
          cwd: worktree, timeoutProfile: "fast",
        }),
        "snapshot resolve project excludes",
      )
      file = output.replace(/\r?\n$/, "")
      resolvedExcludePaths.set(key, file)
    }
    // Later user rules, including negations, take precedence over the baseline.
    const user = await readInfo(file)
    await syncInfo(git, "exclude", sessionSnapshotExcludes + user)
  }
}
