import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import { ProjectDirectoryAdmission } from "@/project/directory-admission"
import { outputText, runGit, errorText, canonical } from "./git-operations"
import { GitObjectIDSchema } from "../util/git-object-id"
import { RemoveFailedError } from "./contracts"
import { Instance } from "../project/instance"
import path from "path"
import { ProjectRuntimePaths } from "@/project/runtime-paths"

const registeredWorktreeListRequests = new Map<string, Promise<RegisteredWorktreeEntry[]>>()

type PrimaryWorktreeInfo = { directory: string; branch: string }
export type RegisteredWorktreeEntry = {
  path: string
  branch?: string
  head?: string
  locked?: boolean
  lockReason?: string
  prunable?: boolean
  prunableReason?: string
}

function parseWorktreeList(stdout: Uint8Array | Buffer | undefined): RegisteredWorktreeEntry[] {
  const entries: RegisteredWorktreeEntry[] = []
  for (const line of outputText(stdout)
    .split("\n")
    .map((item) => item.trim())) {
    if (!line) continue
    if (line.startsWith("worktree ")) {
      const value = line.slice("worktree ".length).trim()
      if (value) entries.push({ path: value })
      continue
    }
    const current = entries[entries.length - 1]
    if (!current) continue
    if (line.startsWith("HEAD ")) {
      current.head = GitObjectIDSchema.parse(line.slice(5))
      continue
    }
    if (line.startsWith("branch ")) {
      current.branch = line
        .slice("branch ".length)
        .trim()
        .replace(/^refs\/heads\//, "")
      continue
    }
    if (line.startsWith("locked")) {
      current.locked = true
      const reason = line.slice("locked".length).trim()
      if (reason) current.lockReason = reason
      continue
    }
    if (line.startsWith("prunable")) {
      current.prunable = true
      const reason = line.slice("prunable".length).trim()
      if (reason) current.prunableReason = reason
    }
  }
  return entries
}

export async function readRegistry(primaryDir: string, signal?: AbortSignal) {
  const list = await runGit(["worktree", "list", "--porcelain"], {
    cwd: primaryDir,
    timeoutProfile: "default",
    abort: signal,
  })
  if (list.exitCode !== 0) {
    throw new RemoveFailedError({ message: errorText(list) || "Failed to read git worktrees" })
  }
  return parseWorktreeList(list.stdout)
}

export async function listRegisteredWorktrees(primaryDir = Instance.worktree): Promise<RegisteredWorktreeEntry[]> {
  const requestKey = path.resolve(primaryDir)
  const active = registeredWorktreeListRequests.get(requestKey)
  if (active) return (await active).map((entry) => ({ ...entry }))
  const request = readRegistry(primaryDir)
  registeredWorktreeListRequests.set(requestKey, request)
  try {
    return (await request).map((entry) => ({ ...entry }))
  } finally {
    if (registeredWorktreeListRequests.get(requestKey) === request) {
      registeredWorktreeListRequests.delete(requestKey)
    }
  }
}

export async function isManagedWorktreeDirectory(primaryDir: string, directory: string): Promise<boolean> {
  const target = await canonical(directory)
  return ProjectRuntimePaths.isManagedWorktreePath(await canonical(primaryDir), target)
}

export async function findWorktreeEntry(entries: RegisteredWorktreeEntry[], directory: string) {
  const target = await canonical(directory)
  for (const entry of entries) {
    const key = await canonical(entry.path)
    if (key === target) return entry
  }
}

/**
 * Resolve the primary worktree and its currently checked-out branch.
 * `git worktree list --porcelain` reports the original worktree first;
 * child worktrees follow. Managed branches are created from this branch and
 * merge_back publishes back to this same branch, whether it is dev, trunk,
 * main, master, or another local branch name.
 */
export async function primaryWorktreeInfo(signal?: AbortSignal): Promise<PrimaryWorktreeInfo> {
  const [firstEntry] = await readRegistry(Instance.worktree, signal)
  const first: { directory?: string; branch?: string } = {
    directory: firstEntry?.path,
    branch: firstEntry?.branch,
  }

  if (!first.directory) {
    throw new Error("Primary worktree not found")
  }
  if (!first.branch) {
    throw new Error(`Primary worktree is detached: ${first.directory}`)
  }
  return { directory: first.directory, branch: first.branch }
}

// A branch tip can move within one checkout. Bind the physical directory
// and its Git registration link, including birth times for recycled inodes.
export async function worktreeOccurrenceID(directory: string, branch?: string, projectGeneration = Instance.projectGeneration) {
  const occurrence = await ProjectDirectoryAdmission.observeDirectory(directory)
  const link = await fs.lstat(path.join(directory, ".git"), { bigint: true })
  return createHash("sha256").update(JSON.stringify([
    projectGeneration, occurrence.directoryKey, occurrence.device, occurrence.inode, occurrence.birthtimeNs,
    branch, String(link.dev), String(link.ino), String(link.birthtimeNs),
  ])).digest("hex")
}
