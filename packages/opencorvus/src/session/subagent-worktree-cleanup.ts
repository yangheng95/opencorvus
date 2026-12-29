import fsSync from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import { Global } from "@/global"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { Filesystem } from "@/util/filesystem"
import { hostGit } from "@/util/git"

export const SHARED_DEPENDENCY_DIRS = ["node_modules", ".venv"] as const

export function assertSubagentWorktreePath(directory: string) {
  const root = path.dirname(directory)
  if (path.basename(directory) !== "wt" || !path.basename(root).startsWith("subagent-worktree-") ||
      Filesystem.normalizeForCompare(path.dirname(root)) !== Filesystem.normalizeForCompare(Global.Path.temporary)) {
    throw new Error(`Not a managed subagent worktree: ${directory}`)
  }
}

export function ownedSubagentWorktree(session: { id: string; directory: string; metadata?: unknown }) {
  const delegation = (session.metadata as { delegation?: Record<string, unknown> } | null)?.delegation
  if (delegation?.worktreeIsolation !== true || delegation.worktreeState === "discarded" || delegation.worktreeState === "applied") return
  const { worktreeDirectory: directory, baseWorktree: base } = delegation
  if (typeof directory !== "string" || typeof base !== "string" || !path.isAbsolute(base) ||
      ![base, directory].some(path => Filesystem.normalizeForCompare(path) === Filesystem.normalizeForCompare(session.directory))) {
    throw new Error(`Invalid isolated worktree identity for Session ${session.id}`)
  }
  assertSubagentWorktreePath(directory)
  return { directory, base }
}

const removals = new Map<string, Promise<void>>()

export async function removeSubagentWorktree(
  baseWorktree: string,
  worktreeDir: string,
  options?: { projectID?: string },
) {
  assertSubagentWorktreePath(worktreeDir)
  const key = Filesystem.normalizeForCompare(worktreeDir)
  const running = removals.get(key)
  if (running) return running
  const removal = removeOwnedWorktree(baseWorktree, worktreeDir, options).finally(() => removals.delete(key))
  removals.set(key, removal)
  return removal
}

async function unlinkSharedDependencyDirs(worktreeDir: string): Promise<void> {
  if (!fsSync.existsSync(worktreeDir)) return
  for (const depDir of SHARED_DEPENDENCY_DIRS) {
    const dstDep = path.join(worktreeDir, depDir)
    const stat = await fs.lstat(dstDep).catch(() => undefined)
    if (!stat?.isSymbolicLink()) continue
    await fs.unlink(dstDep).catch(async () => {
      await fs.rmdir(dstDep).catch(() => undefined)
    })
  }
}

async function removeOwnedWorktree(
  baseWorktree: string,
  worktreeDir: string,
  options?: { projectID?: string },
): Promise<void> {
  const ownerProjectID =
    options?.projectID ??
    Project.findByRegisteredDirectory(worktreeDir)?.project.id ??
    Project.findByRegisteredDirectory(baseWorktree)?.project.id
  for (const dir of [path.dirname(worktreeDir), worktreeDir]) {
    const info = await fs.lstat(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error
    })
    if (info && !info.isDirectory()) throw new Error(`Unsafe subagent worktree directory: ${dir}`)
  }
  if (!fsSync.existsSync(path.dirname(worktreeDir))) {
    if (ownerProjectID) {
      await Project.removeSandbox(ownerProjectID, worktreeDir).catch(() => undefined)
    }
    return
  }
  if (fsSync.existsSync(worktreeDir)) {
    await Instance.tryProvideActive({
      directory: worktreeDir,
      fn: () => Instance.dispose(),
    })
    await unlinkSharedDependencyDirs(worktreeDir)
  }
  let gitRemoveError: string | undefined
  if (fsSync.existsSync(path.join(baseWorktree, ".git"))) {
    const removed = await hostGit(["worktree", "remove", "--force", worktreeDir], {
      cwd: baseWorktree,
      timeoutProfile: "default",
    }).catch((error) => {
      gitRemoveError = error instanceof Error ? error.message : String(error)
      return undefined
    })
    if (removed && removed.exitCode !== 0) {
      gitRemoveError = removed.stderr.toString("utf8").trim() || removed.stdout.toString("utf8").trim() || undefined
    }
    await hostGit(["worktree", "prune"], {
      cwd: baseWorktree,
      timeoutProfile: "fast",
    }).catch(() => undefined)
  }
  const parentTempRoot = path.dirname(worktreeDir)
  let fsRemoveError: unknown
  try {
    await fs.rm(parentTempRoot, { recursive: true, force: true })
  } catch (error) {
    fsRemoveError = error
  }
  if (fsSync.existsSync(parentTempRoot)) {
    const detail = [
      gitRemoveError,
      fsRemoveError instanceof Error ? fsRemoveError.message : fsRemoveError ? String(fsRemoveError) : undefined,
    ]
      .filter(Boolean)
      .join("; ")
    throw new Error(
      `Failed to remove subagent worktree '${worktreeDir}'${detail ? `: ${detail}` : " (directory still present on disk)"}`,
    )
  }
  if (ownerProjectID) {
    await Project.removeSandbox(ownerProjectID, worktreeDir).catch(() => undefined)
  }
}
