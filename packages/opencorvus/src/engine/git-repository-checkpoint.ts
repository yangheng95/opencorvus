import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Database, and, eq } from "@/storage/db"
import {
  EngineGitProcess,
  type EngineGitFileFingerprint,
  type EngineGitIndexEntry,
  type EngineGitRawBlobSource,
} from "./git-process"
import { Log } from "@/util/log"
import { type TaskRow } from "./store"
import { EngineGitCheckpointOutcomeTable, EngineGitCheckpointRequestTable } from "./engine.sql"
import { Identifier } from "@/id/id"
import { currentTaskIngressEpochInTransaction } from "./task-stop-fence"
import fs from "node:fs/promises"
import path from "node:path"
import { Global } from "@/global"
import { createHash } from "node:crypto"
import { readTaskProcessBinding, TASK_EXECUTION_CAPSULE_BINDING_PROTOCOL } from "./task-execution-capsule-binding"
import { Filesystem } from "@/util/filesystem"
import { taskRootDirectory } from "./task-directory"
import type { Stats } from "node:fs"
import {
  type RepositoryNode,
  type RepositoryCheckpoint,
  type RepositoryAuthority,
  type FrozenRepositoryRecord,
  repositoryAuthority,
  type GitLease,
  repositoryTarget,
  repositoryHead,
  repositorySubject,
  gitOutputError,
  zeroSeparated,
  repositoryTree,
  type RegisterFinalizedGitTransaction,
} from "./repository-tree"

export const log = Log.create({ service: "engine-git" })

const AUTHOR = {
  name: "OpenCorvus",
  email: "opencorvus@local",
}

export function dict(input: unknown) {
  return input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {}
}

function clean(input: string) {
  return input.replace(/\s+/g, " ").trim()
}

export function clip(input: string, limit = 72) {
  const value = clean(input)
  if (value.length <= limit) return value
  return `${value.slice(0, limit - 1).trimEnd()}…`
}

function body(task: TaskRow) {
  return `Task request: ${clean(task.request)}`
}

export function message(task: TaskRow, mode: "baseline" | "result") {
  const base = clip(task.title || task.request, mode === "baseline" ? 54 : 72)
  return {
    subject: mode === "baseline" ? clip(`Checkpoint before ${base}`) : base,
    body: body(task),
  }
}

export function executionEpoch(taskID: string): number {
  return Database.use((db) => currentTaskIngressEpochInTransaction(db, taskID))
}

export function baselineKey(taskID: string, epoch = executionEpoch(taskID)) {
  return `baseline:${epoch}`
}

export function resultKey(finalMessageID: string) {
  if (!finalMessageID) throw new Error("A result checkpoint requires a final assistant message")
  return `result:${finalMessageID}`
}

type PreparedRepositoryCheckpoint = {
  checkpoint: RepositoryCheckpoint
  temporaryRoot: string
  projectedGitlinks: Array<{ path: string; commit: string }>
}

type RetainedCheckpointRef = {
  repository: RepositoryNode
  ref: string
  commit: string
}

async function repositoryStatus(repository: RepositoryNode) {
  const [headBefore, ref, conflicts] = await Promise.all([
    repositoryHead(repository),
    EngineGitProcess.symbolicHead(repositoryTarget(repository)),
    EngineGitProcess.unmerged(repositoryTarget(repository)),
  ])
  if (ref.exitCode !== 0 && ref.exitCode !== 1) {
    throw new Error(
      `Git HEAD inspection failed for repository ${repository.path}: ${gitOutputError(ref, "git symbolic-ref failed")}`,
    )
  }
  if (conflicts.exitCode !== 0) {
    throw new Error(
      `Git conflict inspection failed for repository ${repository.path}: ${gitOutputError(conflicts, "git ls-files failed")}`,
    )
  }
  const conflictPaths = new Set(
    zeroSeparated(conflicts.stdout, `conflicts in ${repository.path}`).flatMap((entry) => {
      const match = /^\d{6} [0-9a-f]+ [123]\t([\s\S]+)$/i.exec(entry)
      return match?.[1] ? [match[1]] : []
    }),
  )
  return {
    headBefore,
    ref: ref.exitCode === 0 ? ref.text().trim() : "HEAD",
    dirty: false,
    conflicts: [...conflictPaths].toSorted(),
  }
}

function fingerprint(stat: Stats): EngineGitFileFingerprint {
  return {
    device: stat.dev,
    inode: stat.ino,
    mode: stat.mode,
    size: stat.size,
    modifiedMilliseconds: stat.mtimeMs,
    changedMilliseconds: stat.ctimeMs,
  }
}

function sameFingerprint(left: EngineGitFileFingerprint, right: EngineGitFileFingerprint) {
  return (
    left.device === right.device &&
    left.inode === right.inode &&
    left.mode === right.mode &&
    left.size === right.size &&
    left.modifiedMilliseconds === right.modifiedMilliseconds &&
    left.changedMilliseconds === right.changedMilliseconds
  )
}

async function restoreCheckpointRefs(anchors: RetainedCheckpointRef[]) {
  const errors: string[] = []
  for (const anchor of anchors.toReversed()) {
    try {
      const removed = await EngineGitProcess.deleteRef(repositoryTarget(anchor.repository), anchor.ref, anchor.commit, {
        noDeref: true,
      })
      if (removed.exitCode !== 0) throw new Error(gitOutputError(removed, "git checkpoint ref deletion failed"))
    } catch (error) {
      errors.push(`recovery conflict: checkpoint ref ${anchor.ref}: ${String(error)}`)
    }
  }
  return errors
}

async function cleanupRepositoryTransaction(prepared: PreparedRepositoryCheckpoint[]) {
  await Promise.all(
    prepared.map((candidate) => fs.rm(candidate.temporaryRoot, { recursive: true, force: true })),
  ).catch((error) => {
    log.warn("repository-tree temporary index cleanup failed", { error: String(error) })
  })
}

function repositoryCommitMessage(subjectLine: string, bodyText: string, repositoryPath: string) {
  if (repositoryPath === ".") return { subject: subjectLine, body: bodyText }
  return {
    subject: clip(`${subjectLine} [${repositoryPath}]`),
    body: `${bodyText}\n\nRepository: ${repositoryPath}`,
  }
}

function filesOwnedByRepository(files: string[], repository: RepositoryNode, repositories: RepositoryNode[]) {
  if (files.length === 0) return []
  return files.flatMap((file) => {
    const owner = repositories
      .filter(
        (candidate) => candidate.path !== "." && (file === candidate.path || file.startsWith(`${candidate.path}/`)),
      )
      .toSorted((a, b) => b.path.length - a.path.length)[0]
    if ((owner?.path ?? ".") !== repository.path || file === repository.path) return []
    return [repository.path === "." ? file : file.slice(repository.path.length + 1)]
  })
}

async function prepareRepository(input: {
  repository: RepositoryNode
  repositories: RepositoryNode[]
  checkpointRef: string
  status: Awaited<ReturnType<typeof repositoryStatus>>
  subject: string
  body: string
  allowEmpty: boolean
  declaredFiles: string[]
  preparedCommits: ReadonlyMap<string, string>
}): Promise<PreparedRepositoryCheckpoint | { error: string }> {
  const temporary = await Global.createTemporaryDirectory("engine-git-index-")
  const temporaryIndex = path.join(temporary, "index")
  const marksFile = path.join(temporary, "blob-marks")
  const target = repositoryTarget(input.repository)
  let retained = false
  try {
    const phase = {
      enumeration: 0,
      inspection: 0,
      blob_import: 0,
      index_projection: 0,
      tree_and_commit: 0,
      apply: 0,
    }
    const enumerationStarted = performance.now()
    const unmerged = await EngineGitProcess.unmerged(target)
    if (unmerged.exitCode !== 0) {
      return { error: gitOutputError(unmerged, `Git unmerged-index inspection failed for ${input.repository.path}`) }
    }
    if (unmerged.stdout.length > 0) {
      return { error: `Repository ${input.repository.path} has unresolved index stages.` }
    }
    const listed = await EngineGitProcess.snapshotPaths(target)
    const existing = await EngineGitProcess.stageEntries(target)
    if (existing.exitCode !== 0) {
      return { error: gitOutputError(existing, `Git index mode inspection failed for ${input.repository.path}`) }
    }
    const existingEntries = new Map(
      zeroSeparated(existing.stdout, `index modes in ${input.repository.path}`).flatMap((entry) => {
        const match = /^(\d{6}) ([0-9a-f]+) 0\t([\s\S]+)$/i.exec(entry)
        return match?.[1] && match[2] && match[3] ? [[match[3], { mode: match[1], objectID: match[2] }] as const] : []
      }),
    )
    const initialized = await EngineGitProcess.initializeEmptyIndex(target, temporaryIndex)
    if (initialized.exitCode !== 0) {
      return {
        error: gitOutputError(initialized, `Git temporary index initialization failed for ${input.repository.path}`),
      }
    }
    const declared = new Set(filesOwnedByRepository(input.declaredFiles, input.repository, input.repositories))
    const paths = new Set(listed)
    for (const value of declared) paths.add(value)
    phase.enumeration = performance.now() - enumerationStarted

    const inspectionStarted = performance.now()
    const entries: Array<EngineGitIndexEntry | (Omit<EngineGitIndexEntry, "objectID"> & { mark: number })> = []
    const sources: EngineGitRawBlobSource[] = []
    let regularFileCount = 0
    let symlinkCount = 0
    let gitlinkCount = 0
    let missingPathCount = 0
    let directoryPathCount = 0
    let rawByteCount = 0
    let snapshotPathCount = 0
    const projectedGitlinks: Array<{ path: string; commit: string }> = []
    for (const relativePath of [...paths].toSorted()) {
      if (!ProjectRuntimePaths.isSourceEnumerationAllowed(relativePath)) continue
      snapshotPathCount += 1
      const child = input.repositories.find(
        (candidate) =>
          candidate.path !== "." &&
          (input.repository.path === "."
            ? candidate.path === relativePath
            : candidate.path === `${input.repository.path}/${relativePath}`),
      )
      if (child) {
        const childCommit = input.preparedCommits.get(child.path)
        if (!childCommit) return { error: `Initialized gitlink ${child.path} has no prepared commit to record.` }
        gitlinkCount += 1
        projectedGitlinks.push({ path: child.path, commit: childCommit })
        entries.push({ mode: "160000", objectID: childCommit, relativePath })
        continue
      }

      const absolute = path.join(input.repository.directory, relativePath)
      let stat: Awaited<ReturnType<typeof fs.lstat>>
      try {
        stat = await fs.lstat(absolute)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          missingPathCount += 1
          continue
        }
        throw error
      }
      if (stat.isDirectory()) {
        directoryPathCount += 1
        const existing = existingEntries.get(relativePath)
        if (existing?.mode === "160000") {
          gitlinkCount += 1
          projectedGitlinks.push({
            path: input.repository.path === "." ? relativePath : `${input.repository.path}/${relativePath}`,
            commit: existing.objectID,
          })
          entries.push({ mode: "160000", objectID: existing.objectID, relativePath })
        }
        continue
      }

      const mark = sources.length + 1
      if (stat.isSymbolicLink()) {
        const before = fingerprint(stat)
        const bytes = await fs.readlink(absolute, { encoding: "buffer" })
        const after = fingerprint(await fs.lstat(absolute))
        if (!sameFingerprint(before, after)) {
          return { error: `Symbolic link changed during checkpoint inspection: ${relativePath}` }
        }
        symlinkCount += 1
        rawByteCount += bytes.byteLength
        sources.push({ mark, content: { kind: "bytes", bytes } })
        entries.push({ mode: "120000", mark, relativePath })
        continue
      }
      if (!stat.isFile()) {
        return { error: `Repository ${input.repository.path} snapshot path ${relativePath} has unsupported file type.` }
      }
      const sourceFingerprint = fingerprint(stat)
      const mode =
        existingEntries.get(relativePath)?.mode === "100755" ||
        (process.platform !== "win32" && (stat.mode & 0o111) !== 0)
          ? "100755"
          : "100644"
      regularFileCount += 1
      rawByteCount += stat.size
      sources.push({ mark, content: { kind: "file", absolutePath: absolute, fingerprint: sourceFingerprint } })
      entries.push({ mode, mark, relativePath })
    }
    phase.inspection = performance.now() - inspectionStarted

    const blobImportStarted = performance.now()
    const imported = await EngineGitProcess.importRawBlobs(
      target,
      sources,
      marksFile,
      input.repository.authority!.object_format,
    )
    if (imported.result.exitCode !== 0) {
      return { error: gitOutputError(imported.result, `Git raw blob import failed for ${input.repository.path}`) }
    }
    phase.blob_import = performance.now() - blobImportStarted

    const projectedEntries = entries.map(
      (entry): EngineGitIndexEntry =>
        "mark" in entry
          ? {
              mode: entry.mode,
              objectID: imported.objectIDs.get(entry.mark)!,
              relativePath: entry.relativePath,
            }
          : entry,
    )
    const indexProjectionStarted = performance.now()
    const indexed = await EngineGitProcess.replaceIndexEntries(target, temporaryIndex, projectedEntries)
    if (indexed.exitCode !== 0) {
      return { error: gitOutputError(indexed, `Git temporary index projection failed for ${input.repository.path}`) }
    }
    phase.index_projection = performance.now() - indexProjectionStarted

    const treeAndCommitStarted = performance.now()
    const written = await EngineGitProcess.writeTree(target, temporaryIndex)
    if (written.exitCode !== 0) {
      return { error: gitOutputError(written, `Git tree assembly failed for ${input.repository.path}`) }
    }
    const treeID = written.text().trim()
    let priorTree: string | undefined
    if (input.status.headBefore) {
      const resolved = await EngineGitProcess.resolveTree(target, input.status.headBefore)
      if (resolved.exitCode !== 0) {
        return { error: gitOutputError(resolved, `Git parent tree resolution failed for ${input.repository.path}`) }
      }
      priorTree = resolved.text().trim()
    }
    if (treeID === priorTree && !input.allowEmpty) {
      phase.tree_and_commit = performance.now() - treeAndCommitStarted
      const checkpoint: RepositoryCheckpoint = {
        path: input.repository.path,
        depth: input.repository.depth,
        ref: input.status.ref,
        checkpoint_ref: input.checkpointRef,
        mode: "recorded_head",
        commit: input.status.headBefore,
        tree: treeID,
        message: await repositorySubject(input.repository, input.status.headBefore),
        head_before: input.status.headBefore,
        dirty: false,
        authority: input.repository.authority,
        receipt: {
          snapshot_path_count: snapshotPathCount,
          index_entry_count: projectedEntries.length,
          regular_file_count: regularFileCount,
          symlink_count: symlinkCount,
          gitlink_count: gitlinkCount,
          missing_path_count: missingPathCount,
          directory_path_count: directoryPathCount,
          raw_blob_count: sources.length,
          raw_byte_count: rawByteCount,
          blob_import_process_count: 1,
          index_import_process_count: 1,
          phase_ms: phase,
        },
      }
      retained = true
      return {
        checkpoint,
        temporaryRoot: temporary,
        projectedGitlinks,
      }
    }
    const msg = repositoryCommitMessage(input.subject, input.body, input.repository.path)
    const committed = await EngineGitProcess.commitTree(target, {
      tree: treeID,
      parent: input.status.headBefore,
      subject: msg.subject,
      body: msg.body,
      identity: AUTHOR,
    })
    if (committed.exitCode !== 0) {
      return { error: gitOutputError(committed, `Git commit object creation failed for ${input.repository.path}`) }
    }
    const commitID = committed.text().trim()
    phase.tree_and_commit = performance.now() - treeAndCommitStarted
    const checkpoint: RepositoryCheckpoint = {
      path: input.repository.path,
      depth: input.repository.depth,
      ref: input.status.ref,
      checkpoint_ref: input.checkpointRef,
      mode: "created_commit",
      commit: commitID,
      tree: treeID,
      message: msg.subject,
      head_before: input.status.headBefore,
      dirty: treeID !== priorTree,
      authority: input.repository.authority,
      receipt: {
        snapshot_path_count: snapshotPathCount,
        index_entry_count: projectedEntries.length,
        regular_file_count: regularFileCount,
        symlink_count: symlinkCount,
        gitlink_count: gitlinkCount,
        missing_path_count: missingPathCount,
        directory_path_count: directoryPathCount,
        raw_blob_count: sources.length,
        raw_byte_count: rawByteCount,
        blob_import_process_count: 1,
        index_import_process_count: 1,
        phase_ms: phase,
      },
    }
    retained = true
    return {
      checkpoint,
      temporaryRoot: temporary,
      projectedGitlinks,
    }
  } finally {
    if (!retained) await fs.rm(temporary, { recursive: true, force: true })
  }
}

function checkpointRef(requestID: string, repositoryPath: string) {
  return `refs/opencorvus/task-checkpoints/${requestID}/${Identifier.deterministic("artifact", repositoryPath)}`
}

export async function checkpointRepositoryTree(input: {
  taskID: string
  requestID: string
  root: string
  subject: string
  body: string
  allowEmptyRoot: boolean
  declaredFiles?: string[]
  expectedRepositories?: FrozenRepositoryRecord[]
  expectedUninitialized?: RepositoryCheckpoint[]
  gitLease: GitLease
  registerFinalizedTransaction: RegisterFinalizedGitTransaction
}) {
  const tree = input.expectedRepositories
    ? {
        repositories: input.expectedRepositories.map((repository) => ({
          path: repository.path,
          directory: repository.authority.workspace,
          depth: repository.depth,
          authority: repository.authority,
        })),
        uninitialized: input.expectedUninitialized ?? [],
      }
    : await repositoryTree(input.root)
  const repositories = tree.repositories
  if (!input.expectedRepositories) {
    for (const repository of repositories) {
      const refResult = await EngineGitProcess.symbolicHeadAt(repository.directory)
      if (refResult.exitCode !== 0 && refResult.exitCode !== 1) {
        throw new Error(gitOutputError(refResult, `Repository ${repository.path} owning ref resolution failed`))
      }
      const ref = refResult.exitCode === 0 ? refResult.text().trim() : "HEAD"
      repository.authority = await repositoryAuthority(repository, ref)
    }
  }
  const processBinding = readTaskProcessBinding(input.taskID)
  if (processBinding.protocol === TASK_EXECUTION_CAPSULE_BINDING_PROTOCOL) {
    const canonicalRoot = await fs.realpath(input.root)
    for (const repository of repositories) {
      const authority = repository.authority!
      if (authority.git_marker_kind !== "file") {
        throw new Error(`Capsule repository ${repository.path} requires a managed-worktree .git file`)
      }
      for (const [label, adminPath] of [
        ["git directory", authority.git_dir],
        ["common directory", authority.common_dir],
        ["index", authority.index_path],
      ] as const) {
        if (Filesystem.contains(canonicalRoot, adminPath)) {
          throw new Error(`Capsule repository ${repository.path} ${label} must be outside writable Task root`)
        }
      }
    }
  }
  const statuses = new Map<RepositoryNode, Awaited<ReturnType<typeof repositoryStatus>>>()
  for (const repository of repositories) {
    const status = await repositoryStatus(repository)
    if (status.conflicts.length > 0) {
      return { error: `Repository ${repository.path} has unresolved merge conflicts: ${status.conflicts.join(", ")}` }
    }
    statuses.set(repository, status)
  }
  const prepared: PreparedRepositoryCheckpoint[] = []
  const applied: RetainedCheckpointRef[] = []
  let cleanupTransferred = false
  try {
    const preparedCommits = new Map<string, string>()
    for (const repository of repositories.toSorted((a, b) => b.depth - a.depth)) {
      const candidate = await prepareRepository({
        repository,
        repositories,
        checkpointRef: checkpointRef(input.requestID, repository.path),
        status: statuses.get(repository)!,
        subject: input.subject,
        body: input.body,
        allowEmpty: repository.path === "." && input.allowEmptyRoot,
        declaredFiles: input.declaredFiles ?? [],
        preparedCommits,
      })
      if ("error" in candidate) throw new Error(candidate.error)
      prepared.push(candidate)
      const checkpoint = candidate.checkpoint
      if (
        checkpoint.mode === "created_commit" &&
        (!checkpoint.commit || checkpoint.commit === checkpoint.head_before)
      ) {
        throw new Error(
          checkpoint.commit
            ? `Git commit for repository ${checkpoint.path} did not produce an independent snapshot object.`
            : `Git commit for repository ${checkpoint.path} succeeded but its new commit could not be resolved.`,
        )
      }
      if (checkpoint.commit) preparedCommits.set(repository.path, checkpoint.commit)
    }

    const checkpoints = prepared.map((candidate) => candidate.checkpoint)
    const projectedGitlinks = new Map(
      prepared.flatMap((candidate) =>
        candidate.projectedGitlinks.map((gitlink) => [gitlink.path, gitlink.commit] as const),
      ),
    )
    const uninitialized = tree.uninitialized.flatMap((checkpoint) => {
      const projectedCommit = projectedGitlinks.get(checkpoint.path)
      return projectedCommit ? [{ ...checkpoint, commit: projectedCommit, head_before: projectedCommit }] : []
    })
    const root = checkpoints.find((checkpoint) => checkpoint.path === ".")
    if (!root) {
      throw new Error("Git repository tree checkpoint did not produce a root repository anchor.")
    }

    for (const candidate of prepared) {
      const checkpoint = candidate.checkpoint
      input.gitLease.assertOwned()
      const repository = repositories.find((repository) => repository.path === checkpoint.path)!
      const commitID = checkpoint.commit!
      const missing = "0".repeat(repository.authority!.object_format === "sha256" ? 64 : 40)
      const applyStarted = performance.now()
      const updated = await EngineGitProcess.compareAndSwapRef(
        repositoryTarget(repository),
        checkpoint.checkpoint_ref!,
        commitID,
        missing,
        { noDeref: true },
      )
      if (updated.exitCode !== 0) {
        throw new Error(gitOutputError(updated, `Git checkpoint-ref creation failed for ${checkpoint.path}`))
      }
      applied.push({ repository, ref: checkpoint.checkpoint_ref!, commit: commitID })
      checkpoint.receipt!.phase_ms.apply = performance.now() - applyStarted
    }
    input.gitLease.assertOwned()
    const result = {
      ...root,
      repositories: [...checkpoints, ...uninitialized].toSorted((a, b) => a.path.localeCompare(b.path)),
    }
    input.registerFinalizedTransaction({
      rollback: () => restoreCheckpointRefs(applied),
      cleanup: () => cleanupRepositoryTransaction(prepared),
    })
    cleanupTransferred = true
    return result
  } catch (error) {
    const recoveryErrors = await restoreCheckpointRefs(applied)
    const failure = error instanceof Error ? error.message : String(error)
    return {
      error: `Repository-tree checkpoint failed: ${failure}${
        recoveryErrors.length > 0 ? ` Recovery failed: ${recoveryErrors.join("; ")}` : ""
      }`,
      recovery: {
        restored: recoveryErrors.length === 0,
        createdAnchors: applied.map((anchor) => ({
          path: anchor.repository.path,
          ref: anchor.ref,
          commit: anchor.commit,
        })),
        errors: recoveryErrors,
      },
    }
  } finally {
    if (!cleanupTransferred) {
      await cleanupRepositoryTransaction(prepared)
    }
  }
}

// Read the request's private refs, never HEAD as a substitute for a missing
// anchor. Reconstruct only observable facts, without inventing timing counters.
export async function recoverPhysicalCheckpoint(task: TaskRow, request: typeof EngineGitCheckpointRequestTable.$inferSelect) {
  const root = taskRootDirectory(task)
  if (request.input.root !== root) return
  const frozen = request.stage === "baseline" ? undefined : baselineRepositories(task)
  if (frozen) await assertRepositoryAuthorities(root, frozen)
  const tree = frozen ? {
    repositories: frozen.map(row => ({ ...row, directory: row.authority.workspace })),
    uninitialized: baselineUninitializedRepositories(task),
  } : await repositoryTree(root)
  const nodes: RepositoryNode[] = tree.repositories
  const repositories: RepositoryCheckpoint[] = []
  for (const node of nodes) {
    if (!node.authority) {
      const symbolic = await EngineGitProcess.symbolicHeadAt(node.directory)
      if (symbolic.exitCode !== 0 && symbolic.exitCode !== 1) return
      node.authority = await repositoryAuthority(node, symbolic.exitCode === 0 ? symbolic.text().trim() : "HEAD")
    }
    const target = repositoryTarget(node)
    const ref = checkpointRef(request.id, node.path)
    const anchor = await EngineGitProcess.resolveRef(target, ref)
    if (anchor.exitCode !== 0) return
    const commit = anchor.text().trim()
    const observed = await EngineGitProcess.checkpointCommit(target, commit)
    if (observed.exitCode !== 0) return
    const [actual, treeID, parents, subject] = observed.text().trimEnd().split("\0")
    if (actual !== commit || !treeID || parents === undefined) return
    const head = await repositoryHead(node)
    const recorded = head === commit
    if (!recorded) {
      const expected = request.stage === "acceptance_round" ? String(request.input.subject) : message(task, request.stage).subject
      if (parents !== (head ?? "") || subject !== repositoryCommitMessage(expected, "", node.path).subject) return
    }
    const prior = !recorded && head ? await EngineGitProcess.resolveTree(target, head) : undefined
    if (prior && prior.exitCode !== 0) return
    repositories.push({
      path: node.path, depth: node.depth, authority: node.authority, ref: node.authority.ref,
      mode: recorded ? "recorded_head" : "created_commit", checkpoint_ref: ref,
      commit, tree: treeID, message: subject, head_before: head, dirty: !recorded && treeID !== prior?.text().trim(),
    })
  }
  const primary = repositories.find(row => row.path === ".")
  if (!primary) return
  repositories.push(...tree.uninitialized)
  return {
    ...primary,
    branch: primary.ref === "HEAD" ? undefined : primary.ref.replace(/^refs\/heads\//, ""),
    repositories: repositories.sort((a, b) => a.path.localeCompare(b.path)),
    checkpoint_receipt: {
      task_id: task.id, checkpoint_stage: request.stage, repository_count: repositories.length,
      outcome: "success", reconciled: true,
    },
    ...(request.stage === "baseline" ? {
      snapshot: primary.tree, workspace_tree_sha256: request.input.executionBaselineTreeSHA256,
    } : {}),
    time: request.time_created,
  }
}

export function baseline(task: TaskRow) {
  return checkpointOutcome(task.id, baselineKey(task.id))
}

export function checkpointOutcome(taskID: string, operationKey: string): Record<string, unknown> | undefined {
  return Database.use(
    (db) =>
      db
        .select({ result: EngineGitCheckpointOutcomeTable.result })
        .from(EngineGitCheckpointRequestTable)
        .innerJoin(
          EngineGitCheckpointOutcomeTable,
          eq(EngineGitCheckpointOutcomeTable.request_id, EngineGitCheckpointRequestTable.id),
        )
        .where(
          and(
            eq(EngineGitCheckpointRequestTable.task_id, taskID),
            eq(EngineGitCheckpointRequestTable.operation_key, operationKey),
          ),
        )
        .get()?.result,
  )
}

export function baselineRepositories(task: TaskRow): FrozenRepositoryRecord[] {
  const repositories = baseline(task)?.repositories
  if (!Array.isArray(repositories)) {
    throw new Error(`Task ${task.id} baseline is missing repository authority records`)
  }
  const authorities = repositories.flatMap((repository) => {
    if (!repository || typeof repository !== "object" || Array.isArray(repository)) return []
    const record = repository as Record<string, unknown>
    const authority = record.authority
    if (!authority || typeof authority !== "object" || Array.isArray(authority)) return []
    const value = authority as Record<string, unknown>
    if (
      typeof record.path !== "string" ||
      !Number.isInteger(record.depth) ||
      (record.depth as number) < 0 ||
      typeof value.workspace !== "string" ||
      (value.git_marker_kind !== "directory" && value.git_marker_kind !== "file") ||
      typeof value.git_marker_realpath !== "string" ||
      typeof value.git_dir !== "string" ||
      typeof value.common_dir !== "string" ||
      typeof value.index_path !== "string" ||
      (value.object_format !== "sha1" && value.object_format !== "sha256") ||
      typeof value.ref !== "string" ||
      (value.git_marker_sha256 !== undefined && typeof value.git_marker_sha256 !== "string")
    ) {
      throw new Error(`Task ${task.id} baseline contains an invalid repository authority record`)
    }
    return [{ path: record.path, depth: record.depth as number, authority: value as RepositoryAuthority }]
  })
  if (authorities.length === 0) throw new Error(`Task ${task.id} baseline has no initialized repository authority`)
  const roots = authorities.filter((repository) => repository.path === ".")
  if (roots.length !== 1 || roots[0]!.depth !== 0) {
    throw new Error(`Task ${task.id} baseline must contain exactly one depth-zero root repository`)
  }
  return authorities
}

export function baselineUninitializedRepositories(task: TaskRow): RepositoryCheckpoint[] {
  const repositories = baseline(task)?.repositories
  if (!Array.isArray(repositories)) {
    throw new Error(`Task ${task.id} baseline is missing repository authority records`)
  }
  return repositories.flatMap((repository) => {
    if (!repository || typeof repository !== "object" || Array.isArray(repository)) return []
    const record = repository as Record<string, unknown>
    if (record.mode !== "uninitialized") return []
    if (
      typeof record.path !== "string" ||
      !Number.isInteger(record.depth) ||
      (record.depth as number) <= 0 ||
      record.ref !== "gitlink" ||
      typeof record.commit !== "string" ||
      record.head_before !== record.commit ||
      record.dirty !== false
    ) {
      throw new Error(`Task ${task.id} baseline contains an invalid uninitialized repository record`)
    }
    return [
      {
        path: record.path,
        depth: record.depth as number,
        ref: "gitlink",
        mode: "uninitialized" as const,
        commit: record.commit,
        head_before: record.commit,
        dirty: false,
      },
    ]
  })
}

export async function assertRepositoryAuthorities(root: string, repositories: FrozenRepositoryRecord[]) {
  const canonicalRoot = await fs.realpath(root)
  const frozenRoot = repositories.find((repository) => repository.path === ".")!
  if (canonicalRoot !== frozenRoot.authority.workspace) {
    throw new Error(
      `Task root ${canonicalRoot} does not equal frozen repository root ${frozenRoot.authority.workspace}`,
    )
  }
  for (const frozen of repositories) {
    const authority = frozen.authority
    const relative = path.relative(canonicalRoot, authority.workspace)
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new Error(`Repository authority workspace is outside the Task root: ${authority.workspace}`)
    }
    const canonicalWorkspace = await fs.realpath(authority.workspace)
    if (canonicalWorkspace !== authority.workspace) {
      throw new Error(`Repository authority workspace identity changed: ${authority.workspace}`)
    }
    const marker = path.join(canonicalWorkspace, ".git")
    const markerStat = await fs.lstat(marker)
    const markerKind = markerStat.isDirectory() ? "directory" : markerStat.isFile() ? "file" : undefined
    if (markerStat.isSymbolicLink() || markerKind !== authority.git_marker_kind) {
      throw new Error(`Repository authority .git marker type changed: ${canonicalWorkspace}`)
    }
    if ((await fs.realpath(marker)) !== authority.git_marker_realpath) {
      throw new Error(`Repository authority .git marker identity changed: ${canonicalWorkspace}`)
    }
    if (markerKind === "file") {
      const digest = createHash("sha256")
        .update(await fs.readFile(marker))
        .digest("hex")
      if (digest !== authority.git_marker_sha256) {
        throw new Error(`Repository authority .git marker bytes changed: ${canonicalWorkspace}`)
      }
    }
    for (const [label, adminPath] of [
      ["git directory", authority.git_dir],
      ["common directory", authority.common_dir],
    ] as const) {
      if ((await fs.realpath(adminPath)) !== adminPath) {
        throw new Error(`Repository authority ${label} identity changed: ${canonicalWorkspace}`)
      }
    }
    const repository: RepositoryNode = {
      path: frozen.path,
      directory: canonicalWorkspace,
      depth: frozen.depth,
      authority,
    }
    const currentRef = await EngineGitProcess.symbolicHead(repositoryTarget(repository))
    const ref = currentRef.exitCode === 0 ? currentRef.text().trim() : "HEAD"
    if (ref !== authority.ref) throw new Error(`Repository authority owning ref changed: ${canonicalWorkspace}`)
  }
}
