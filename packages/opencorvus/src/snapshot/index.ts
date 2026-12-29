import { freezeTree, materialize as materializeFrozen, snapshotAttributes } from "./materialize"
import { sessionSnapshotExcludes } from "./excludes"
import { randomUUID } from "node:crypto"
import path from "path"
import fs from "fs/promises"
import { isUtf8 } from "node:buffer"
import { Log } from "../util/log"
import { Flag } from "../flag/flag"
import { Config } from "../config/config"
import { Project } from "../project/project"
import { Filesystem } from "../util/filesystem"
import { hostGit as runGit } from "../util/git"
import { inspectGitBlobs, parseTreeDiff, treeDiffArgs, type GitTreeChange, type GitTreeEntry as TreeEntry } from "../util/git-tree"
import { LruCache } from "../util/lru-cache"
import { stageGitSourceEntries } from "../util/git-source-stage"
import {
  currentProject, gitdir, snapshotArgs, gitText, normalizePatchEvidence, toWorktreeRelative,
  MAX_SNAPSHOT_CAT_FILE_BATCH_BYTES, type StepPatch as RevertStepPatch,
  revert as revertSteps, prepareRevert as prepareSteps, checkpointFiles as checkpointStepFiles,
} from "./revert"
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
  const pendingGitDirs = new Map<string, Promise<void>>()
  const resolvedExcludePaths = new LruCache<string, string>(256)

  export const materialize=materializeFrozen
  export async function captureRequired(sourceOccurrenceID:string){
    return freezeTree(await trackRequired(),sourceOccurrenceID)
  }
  export type TrackResult =
    | { status: "tracked"; hash: string }
    | { status: "skipped"; reason: "not_git_repo" | "acp_client" | "snapshot_disabled" }

  export async function trackResult(signal?: AbortSignal): Promise<TrackResult> {
    signal?.throwIfAborted()
    const project = currentProject().project
    if (!Project.isGitRepo(project.worktree)) return { status: "skipped", reason: "not_git_repo" }
    if (Flag.OPENCORVUS_CLIENT === "acp") return { status: "skipped", reason: "acp_client" }
    const cfg = await Config.get()
    signal?.throwIfAborted()
    if (cfg.snapshot !== true) return { status: "skipped", reason: "snapshot_disabled" }
    return { status: "tracked", hash: await trackRequired(signal) }
  }

  export async function track(signal?: AbortSignal) {
    const result = await trackResult(signal)
    return result.status === "tracked" ? result.hash : undefined
  }

  /** Capture a tree for an execution contract that requires exact worktree attribution. */
  export async function trackRequired(signal?: AbortSignal) {
    signal?.throwIfAborted()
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
      signal?.throwIfAborted()
      const hash = (
        await gitText(
          runGit([...snapshotArgs(git), "write-tree"], {
            cwd: currentProject().directory,
            env: { GIT_INDEX_FILE: indexFile },
            timeoutProfile: "default",
            abort: signal,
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
    }, signal)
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

  // Restoring the delta also removes paths absent from the requested tree.
  export async function restore(snapshot: string) {
    log.info("restore", { commit: snapshot })
    const p = await patch(snapshot)
    await revert([p])
  }

  export type StepPatch = RevertStepPatch
  export const revert = revertSteps
  export const prepareRevert = prepareSteps
  export const checkpointFiles = checkpointStepFiles

  export async function diff(hash: string) {
    return withSnapshotIndex(async (git, indexFile) => {
      const worktree = currentProject().worktree
      return await gitText(
        runGit([...snapshotArgs(git, worktree), "-c", "core.quotepath=false", "diff", "--no-ext-diff", hash, "--", "."], {
          cwd: worktree,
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
    const prefix = snapshotArgs(git, project.directory)
    const worktreePrefix = snapshotArgs(git, project.worktree)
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
        prefix: worktreePrefix,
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

  // Each capture or live comparison stages into its own temporary index.
  async function withSnapshotIndex<T>(read: (git: string, indexFile: string) => Promise<T>, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const git = gitdir()
    await ensureGitDir(git)
    await syncAttributes(git)
    await syncExclude(git)
    signal?.throwIfAborted()
    return withTemporaryIndex(git, async (indexFile) => {
      await stageGitSourceEntries({
        cwd: currentProject().directory,
        prefix: snapshotArgs(git),
        env: { GIT_INDEX_FILE: indexFile },
        trackedIndexCwd: currentProject().directory,
        timeoutProfile: "default",
        abort: signal,
      })
      signal?.throwIfAborted()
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
