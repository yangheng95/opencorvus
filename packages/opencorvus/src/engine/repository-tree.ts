import { AsyncLocalStorage } from "node:async_hooks"
import { EngineGitProcess, type EngineGitRepository } from "./git-process"
import fs from "node:fs/promises"
import path from "node:path"
import { createHash } from "node:crypto"

export type RepositoryNode = {
  path: string
  directory: string
  depth: number
  authority?: RepositoryAuthority
}

export type RepositoryCheckpoint = {
  path: string
  depth: number
  ref: string
  checkpoint_ref?: string
  mode: "created_commit" | "recorded_head" | "uninitialized"
  commit?: string
  tree?: string
  message?: string
  head_before?: string
  dirty: boolean
  authority?: RepositoryAuthority
  receipt?: RepositoryCheckpointReceipt
}

type RepositoryCheckpointReceipt = {
  snapshot_path_count: number
  index_entry_count: number
  regular_file_count: number
  symlink_count: number
  gitlink_count: number
  missing_path_count: number
  directory_path_count: number
  raw_blob_count: number
  raw_byte_count: number
  blob_import_process_count: 1
  index_import_process_count: 1
  phase_ms: {
    enumeration: number
    inspection: number
    blob_import: number
    index_projection: number
    tree_and_commit: number
    apply: number
  }
}

export type RepositoryAuthority = {
  workspace: string
  git_marker_kind: "directory" | "file"
  git_marker_realpath: string
  git_marker_sha256?: string
  git_dir: string
  common_dir: string
  index_path: string
  object_format: "sha1" | "sha256"
  ref: string
}

export type FrozenRepositoryRecord = Readonly<{
  path: string
  depth: number
  authority: RepositoryAuthority
}>

export async function repositoryAuthority(repository: RepositoryNode, ref: string): Promise<RepositoryAuthority> {
  const workspace = await fs.realpath(repository.directory)
  const marker = path.join(workspace, ".git")
  const markerStat = await fs.lstat(marker)
  if (markerStat.isSymbolicLink() || (!markerStat.isFile() && !markerStat.isDirectory())) {
    throw new Error(`Repository ${repository.path} has unsupported .git marker type`)
  }
  const markerKind = markerStat.isDirectory() ? "directory" : "file"
  const markerRealpath = await fs.realpath(marker)
  const markerSHA256 =
    markerKind === "file"
      ? createHash("sha256")
          .update(await fs.readFile(marker))
          .digest("hex")
      : undefined
  const gitDirResult = await EngineGitProcess.absoluteGitDirectory(workspace)
  if (gitDirResult.exitCode !== 0) {
    throw new Error(gitOutputError(gitDirResult, `Repository ${repository.path} gitdir resolution failed`))
  }
  const commonDirResult = await EngineGitProcess.commonDirectory(workspace)
  if (commonDirResult.exitCode !== 0) {
    throw new Error(gitOutputError(commonDirResult, `Repository ${repository.path} common-dir resolution failed`))
  }
  const indexResult = await EngineGitProcess.indexPath(workspace)
  if (indexResult.exitCode !== 0) {
    throw new Error(gitOutputError(indexResult, `Repository ${repository.path} index resolution failed`))
  }
  const objectFormatResult = await EngineGitProcess.objectFormat(workspace)
  if (objectFormatResult.exitCode !== 0) {
    throw new Error(gitOutputError(objectFormatResult, `Repository ${repository.path} object format resolution failed`))
  }
  const objectFormat = objectFormatResult.text().trim()
  if (objectFormat !== "sha1" && objectFormat !== "sha256") {
    throw new Error(`Repository ${repository.path} has unsupported object format ${objectFormat}`)
  }
  const resolveAdminPath = async (value: string) => {
    const resolved = path.resolve(workspace, value.trim())
    try {
      return await fs.realpath(resolved)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return resolved
      throw error
    }
  }
  return {
    workspace,
    git_marker_kind: markerKind,
    git_marker_realpath: markerRealpath,
    git_marker_sha256: markerSHA256,
    git_dir: await resolveAdminPath(gitDirResult.text()),
    common_dir: await resolveAdminPath(commonDirResult.text()),
    index_path: await resolveAdminPath(indexResult.text()),
    object_format: objectFormat,
    ref,
  }
}

export type GitLease = Readonly<{ assertOwned(): void }>

export function repositoryTarget(repository: RepositoryNode): EngineGitRepository {
  const authority = repository.authority
  if (!authority) throw new Error(`Repository ${repository.path} has no frozen Git authority`)
  return { workTree: authority.workspace, gitDir: authority.git_dir }
}

export async function repositoryHead(repository: RepositoryNode) {
  const result = await EngineGitProcess.head(repositoryTarget(repository))
  if (result.exitCode !== 0) return
  const value = result.text().trim()
  return value || undefined
}

export async function repositorySubject(repository: RepositoryNode, ref: string | undefined) {
  if (!ref) return
  const result = await EngineGitProcess.commitSubject(repositoryTarget(repository), ref)
  if (result.exitCode !== 0) return
  const value = result.text().trim()
  return value || undefined
}

export function gitOutputError(result: Awaited<ReturnType<typeof EngineGitProcess.head>>, fallback: string) {
  return result.stderr.toString().trim() || result.stdout.toString().trim() || fallback
}

export function zeroSeparated(input: Buffer, label: string) {
  const value = input.toString()
  if (!value) return []
  if (!value.endsWith("\0")) throw new Error(`${label} did not end with a NUL record terminator`)
  return value.slice(0, -1).split("\0")
}

async function directGitlinks(cwd: string) {
  const listed = await EngineGitProcess.directGitlinks(cwd)
  if (listed.exitCode !== 0) throw new Error(gitOutputError(listed, `Failed to read gitlinks in ${cwd}`))
  return zeroSeparated(listed.stdout, `gitlinks in ${cwd}`).flatMap((entry) => {
    const match = /^160000 ([0-9a-f]+) 0\t([\s\S]+)$/i.exec(entry)
    return match?.[1] && match[2] ? [{ commit: match[1], path: match[2] }] : []
  })
}

async function initializedRepository(directory: string, repositoryPath: string) {
  try {
    if (!(await fs.stat(directory)).isDirectory()) return false
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false
    throw new Error(`Cannot inspect gitlink directory ${repositoryPath}: ${String(error)}`)
  }
  const marker = path.join(directory, ".git")
  try {
    await fs.stat(marker)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new Error(`Cannot inspect gitlink metadata ${repositoryPath}: ${String(error)}`)
    }
    const entries = await fs.readdir(directory)
    if (entries.length === 0) return false
    throw new Error(`Gitlink ${repositoryPath} exists but is not an initialized Git repository.`)
  }
  const result = await EngineGitProcess.topLevel(directory)
  if (result.exitCode !== 0) {
    throw new Error(
      `Initialized gitlink ${repositoryPath} is unreadable: ${gitOutputError(result, "git rev-parse failed")}`,
    )
  }
  const topLevel = path.resolve(result.text().trim())
  const expected = path.resolve(directory)
  const matches =
    process.platform === "win32" ? topLevel.toLowerCase() === expected.toLowerCase() : topLevel === expected
  if (!matches) throw new Error(`Gitlink ${repositoryPath} resolved to unexpected repository root ${topLevel}.`)
  return true
}

export async function repositoryTree(root: string) {
  const result: RepositoryNode[] = []
  const uninitialized: RepositoryCheckpoint[] = []
  const seen = new Set<string>()
  const visit = async (directory: string, relativePath: string, depth: number) => {
    const identity = process.platform === "win32" ? path.resolve(directory).toLowerCase() : path.resolve(directory)
    if (seen.has(identity)) throw new Error(`Git repository tree contains a cycle at ${relativePath}`)
    seen.add(identity)
    result.push({ path: relativePath, directory, depth })
    for (const gitlink of await directGitlinks(directory)) {
      const childDirectory = path.join(directory, gitlink.path)
      const childPath = relativePath === "." ? gitlink.path : `${relativePath}/${gitlink.path}`
      const normalizedChildPath = childPath.replaceAll("\\", "/")
      if (!(await initializedRepository(childDirectory, normalizedChildPath))) {
        uninitialized.push({
          path: normalizedChildPath,
          depth: depth + 1,
          ref: "gitlink",
          mode: "uninitialized",
          commit: gitlink.commit,
          head_before: gitlink.commit,
          dirty: false,
        })
        continue
      }
      await visit(childDirectory, normalizedChildPath, depth + 1)
    }
  }
  await visit(root, ".", 0)
  return { repositories: result, uninitialized }
}

type FinalizedGitTransaction = {
  rollback(): Promise<string[]>
  cleanup(): Promise<void>
}

export type RegisterFinalizedGitTransaction = (transaction: FinalizedGitTransaction) => void

type FinalizedHook = (checkpoint: Readonly<{ commit: string; checkpoint_ref: string }>) => Promise<void>
const finalizedHook = new AsyncLocalStorage<FinalizedHook>()

export function withFinalizedCheckpointHookForTest<T>(hook: FinalizedHook, operation: () => Promise<T>) {
  return finalizedHook.run(hook, operation)
}

export async function withRepositoryTreeLock<T>(
  fn: (lease: GitLease, register: RegisterFinalizedGitTransaction) => Promise<T>,
) {
  const { Worktree } = await import("@/worktree")
  let finalized: FinalizedGitTransaction | undefined
  try {
    return await Worktree.withGitLock(async (lease) => {
      const result = await fn(lease, (transaction) => {
        if (finalized) throw new Error("Repository-tree checkpoint registered more than one finalized transaction")
        finalized = transaction
      })
      const hook = finalizedHook.getStore()
      if (finalized && hook && result && typeof result === "object" &&
        "commit" in result && typeof result.commit === "string" &&
        "checkpoint_ref" in result && typeof result.checkpoint_ref === "string") {
        await hook({ commit: result.commit, checkpoint_ref: result.checkpoint_ref })
      }
      return result
    })
  } catch (error) {
    if (!finalized) throw error
    const recoveryErrors = await finalized.rollback()
    if (recoveryErrors.length > 0) {
      throw new AggregateError(
        [error, ...recoveryErrors.map((failure) => new Error(failure))],
        `Project Git lease failed after checkpoint publication and recovery was incomplete: ${recoveryErrors.join("; ")}`,
      )
    }
    throw error
  } finally {
    await finalized?.cleanup()
  }
}
