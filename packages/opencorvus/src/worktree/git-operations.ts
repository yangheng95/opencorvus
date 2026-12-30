import { ProjectGitLock } from "@/worktree/git-lock"
import { Instance } from "../project/instance"
import { hostGit, type GitOptions } from "../util/git"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import path from "path"
import { ProjectDirectoryAdmission } from "@/project/directory-admission"
import fs from "fs/promises"

// One filesystem lease serializes every repository mutation across this
// process and sibling OpenCorvus processes. proper-lockfile owns renewal;
// the adjacent JSON file is atomic diagnostic metadata, not a second lock.
export async function withGitLock<T>(
  fn: (lease: ProjectGitLock.Lease) => Promise<T>,
  target?: { projectID: string; primaryWorktreeDir: string },
): Promise<T> {
  const projectID = target?.projectID ?? Instance.project.id
  const primaryWorktreeDir = target?.primaryWorktreeDir ?? Instance.project.worktree
  return ProjectGitLock.withLease({ projectID, primaryWorktreeDir }, fn)
}

export function runGit(args: string[], options: GitOptions) {
  const lease = ProjectGitLock.currentSignal()
  const abort = options.abort && lease ? AbortSignal.any([lease, options.abort]) : (options.abort ?? lease)
  abort?.throwIfAborted()
  return hostGit(args, { ...options, abort })
}

export function mutateGit(args: string[], options: GitOptions) {
  ProjectGitLock.requireOwned()
  return runGit(args, options)
}

/**
 * Single source for the per-project worktree root. Managed worktrees live
 * under the Task Session that owns them, while unscoped worktrees live under
 * `<primary>/.opencorvus/.r/project/worktrees/` (co-located with other
 * runtime scratch, covered by the `/.opencorvus/` .gitignore entry). `create()`
 * and `WorktreeGC` MUST both derive the root from here — two inline
 * `path.join(...,".opencorvus","worktrees")` would be a double source
 * (rule 8) and the GC sweep could scan the wrong directory.
 */
export function worktreesRoot(primaryDir: string) {
  return ProjectRuntimePaths.worktreesRoot(primaryDir)
}

export async function exists(target: string) {
  return !(await directoryNamespaceMissing(target))
}

export function outputText(input: Uint8Array | undefined) {
  if (!input?.length) return ""
  return new TextDecoder().decode(input).trim()
}

export function errorText(result: { stdout?: Uint8Array; stderr?: Uint8Array }) {
  return [outputText(result.stderr), outputText(result.stdout)].filter(Boolean).join("\n")
}

export async function canonical(input: string) {
  const abs = path.resolve(input)
  const real = (await ProjectDirectoryAdmission.resolve(abs)).physicalPath
  const normalized = path.normalize(real)
  const insensitive = process.platform === "darwin" ? await probeDarwinVolume(normalized) : process.platform === "win32"
  return insensitive ? normalized.toLowerCase() : normalized
}

export async function directoryNamespaceMissing(directory: string): Promise<boolean> {
  try {
    await fs.lstat(directory)
    return false
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === "ENOENT" || code === "ENOTDIR") return true
    throw error
  }
}

// Admission resolved all existing components. A file or an unpublished
// worktree belongs to the nearest existing directory's volume.
async function locateProbeDirectory(physicalPath: string): Promise<{ directory: string; dev?: bigint } | undefined> {
  let directory = physicalPath
  while (true) {
    try {
      const info = await fs.stat(directory, { bigint: true })
      if (info.isDirectory()) return { directory, dev: info.dev }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
    const parent = path.dirname(directory)
    if (parent === directory) return
    directory = parent
  }
}

// Test a name inside the directory. The spelling of a mount point itself
// is resolved by its parent volume. Keep worktree reads free of probe files.
async function probeDirectoryCase(directory: string): Promise<boolean | undefined> {
  for await (const { name } of await fs.opendir(directory)) {
    const toggled = name.replace(/[a-zA-Z]/, c => c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase())
    if (toggled === name) continue
    const variant = await fs.lstat(path.join(directory, toggled), { bigint: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error
    })
    // A missing variant is evidence only if the listed name still exists.
    const original = await fs.lstat(path.join(directory, name), { bigint: true })
    if (!variant || original.dev !== variant.dev || original.ino !== variant.ino) return false
    // Two hard links can also share an inode on a case-sensitive volume.
    if (original.isDirectory() || original.nlink === 1n) return true
  }
}

export function createDarwinCaseProbe(probe = probeDirectoryCase, locate = locateProbeDirectory) {
  const cache = new Map<bigint | string, boolean>()
  return async (physicalPath: string) => {
    try {
      const volume = await locate(physicalPath)
      if (!volume) return
      const key = volume.dev ?? volume.directory
      const cached = cache.get(key)
      if (cached !== undefined) return cached

      const insensitive = await probe(volume.directory)
      if (insensitive !== undefined) cache.set(key, insensitive)
      return insensitive
    } catch {
      // Failed lookups leave the original spelling intact and allow a retry.
      return undefined
    }
  }
}

const probeDarwinVolume = createDarwinCaseProbe()
