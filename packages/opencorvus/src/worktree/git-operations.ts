import { ProjectGitLock } from "@/worktree/git-lock"
import { Instance } from "../project/instance"
import { hostGit, type GitOptions } from "../util/git"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import path from "path"
import { ProjectDirectoryAdmission } from "@/project/directory-admission"
import fs from "fs/promises"
import { caseInsensitiveCache } from "./lifecycle-hooks"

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
  const insensitive = await isCaseInsensitiveFilesystem(normalized)
  return insensitive ? normalized.toLowerCase() : normalized
}

export async function directoryNamespaceMissing(directory: string): Promise<boolean> {
  try {
    await fs.lstat(directory)
    return false
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true
    throw error
  }
}

async function isCaseInsensitiveFilesystem(target: string) {
  if (process.platform === "win32") return true
  if (process.platform !== "darwin") return false

  const absolute = path.resolve(target)
  const root = path.parse(absolute).root || "/"
  const cached = caseInsensitiveCache.get(root)
  if (cached !== undefined) return cached

  const dir = await fs.realpath(path.dirname(absolute)).catch(() => path.dirname(absolute))
  const parent = path.dirname(dir)
  const base = path.basename(dir)
  const index = base.search(/[a-zA-Z]/)
  if (index < 0 || parent === dir) {
    caseInsensitiveCache.set(root, false)
    return false
  }

  const toggled =
    base.slice(0, index) +
    (base[index] === base[index].toLowerCase() ? base[index].toUpperCase() : base[index].toLowerCase()) +
    base.slice(index + 1)
  const probe = path.join(parent, toggled)

  const insensitive = await Promise.all([
    fs.stat(dir).catch(() => undefined),
    fs.stat(probe).catch(() => undefined),
  ]).then(([original, variant]) =>
    Boolean(original && variant && original.dev === variant.dev && original.ino === variant.ino),
  )

  caseInsensitiveCache.set(root, insensitive)
  return insensitive
}
