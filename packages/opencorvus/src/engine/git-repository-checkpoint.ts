import { Database, and, eq } from "@/storage/db"
import { EngineGitProcess } from "./git-process"
import { Log } from "@/util/log"
import { type TaskRow } from "./store"
import { EngineGitCheckpointOutcomeTable, EngineGitCheckpointRequestTable } from "./engine.sql"
import { Identifier } from "@/id/id"
import { currentTaskIngressEpochInTransaction } from "./task-stop-fence"
import fs from "node:fs/promises"
import path from "node:path"
import { createHash } from "node:crypto"
import { readTaskProcessBinding, TASK_EXECUTION_CAPSULE_BINDING_PROTOCOL } from "./task-execution-capsule-binding"
import { Filesystem } from "@/util/filesystem"
import { taskRootDirectory } from "./task-directory"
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

import { checkpointPreparation, type PreparedRepositoryCheckpoint, repositoryCommitMessage, message as checkpointMessage } from "./git-checkpoint-prepare"
export { clip } from "./git-checkpoint-prepare"
export const message: (task: TaskRow, mode: "baseline" | "result") => ReturnType<typeof checkpointMessage> = checkpointMessage

const { repositoryStatus, prepareRepository } = checkpointPreparation({
  EngineGitProcess, repositoryHead, repositoryTarget, repositorySubject, gitOutputError, zeroSeparated,
})

export const log = Log.create({ service: "engine-git" })

export function dict(input: unknown) {
  return input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {}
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

type RetainedCheckpointRef = {
  repository: RepositoryNode
  ref: string
  commit: string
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
    if (!Filesystem.contains(canonicalRoot, authority.workspace)) {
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
