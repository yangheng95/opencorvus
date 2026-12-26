import { createHash } from "node:crypto"
import fsSync from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import { SHARED_DEPENDENCY_DIRS } from "./subagent-worktree-cleanup"
import { Filesystem } from "@/util/filesystem"
import { gitPathBatches, hostGit } from "@/util/git"
import { joinAll, mapBounded } from "@/util/queue"

const WORKTREE_HASH_CONCURRENCY = 8

interface WorktreeStatusEntry {
  readonly path: string
  readonly untracked: boolean
  readonly digest: string
}

// Git tracks the owner execute bit. Keep ordinary non-executable file versions stable.
export function regularFileVersion(hash: string, mode: number) {
  return process.platform !== "win32" && (mode & 0o100) ? `executable:${hash}` : hash
}

export async function computeWorktreeFileDigest(absPath: string): Promise<string> {
  const stat = await fs.lstat(absPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error
  })
  if (!stat) return "<deleted>"
  if (stat.isSymbolicLink()) {
    const target = await fs.readlink(absPath)
    return `symlink:${createHash("sha256").update(target).digest("hex")}`
  }
  if (stat.isDirectory()) return "<dir>"
  if (!stat.isFile()) return "<special>"

  const hash = createHash("sha256")
  for await (const chunk of fsSync.createReadStream(absPath)) hash.update(chunk)
  return regularFileVersion(hash.digest("hex"), stat.mode)
}

export function isSharedDependencyRelPath(relPath: string): boolean {
  const normalized = relPath.replaceAll("\\", "/")
  return SHARED_DEPENDENCY_DIRS.some((dir) => normalized === dir || normalized.startsWith(`${dir}/`))
}

export async function worktreePaths(cwd: string, baseHead: string, selected?: string[]) {
  // Full scans exclude shared dependencies. A conflict check must also see
  // ignored files that now occupy one of the exact destinations.
  const flags = selected ? ["--literal-pathspecs"] : []
  const batches = selected
    ? [...gitPathBatches(selected, file => file)]
    : [[".", ...SHARED_DEPENDENCY_DIRS.map((dir) => `:(exclude)${dir}`)]]
  async function list(args: string[]) {
    const records: string[] = []
    for (const specs of batches) {
      const result = await hostGit([...flags, ...args, "--", ...specs], { cwd })
      if (result.exitCode !== 0) {
        throw new Error(`Cannot enumerate worktree changes with git ${args[0]}: ${result.stderr.toString().trim()}`)
      }
      for (const record of result.text().split("\0")) if (record) records.push(record)
    }
    return records
  }
  const [tracked, others] = await joinAll([
    list(["diff", "--no-renames", "--name-status", "-z", baseHead]),
    list(["ls-files", "--others", "-z", ...(selected ? [] : ["--exclude-standard"])]),
  ])
  const paths = new Set<string>()
  const deleted = new Set<string>()
  const untracked = new Set(others)
  // With rename detection off each status has exactly one NUL-delimited path.
  for (let i = 0; i < tracked.length; i += 2) {
    const file = tracked[i + 1]
    if (!file) throw new Error("Incomplete worktree path from git diff")
    paths.add(file)
    // A staged deletion may now be occupied by an eligible untracked file.
    if (tracked[i] === "D" && !untracked.has(file)) deleted.add(file)
  }
  for (const file of untracked) paths.add(file)
  return { paths, deleted, untracked }
}

export async function worktreeChanges(
  worktreeDir: string,
  baseHead: string,
  baseline: Record<string, string>,
): Promise<WorktreeStatusEntry[]> {
  return scanWorktreeFiles(worktreeDir, await worktreePaths(worktreeDir, baseHead), baseline)
}

export async function scanWorktreeFiles(
  worktreeDir: string,
  { paths, untracked }: Awaited<ReturnType<typeof worktreePaths>>,
  baseline: Record<string, string>,
) {
  // A file restored to the Git version can still differ from the inherited
  // workspace or the last retained apply, even with a clean index.
  for (const file of Object.keys(baseline)) paths.add(file)
  const candidates = [...paths].filter((file) => file && !isSharedDependencyRelPath(file)).sort()
  const results = await mapBounded(candidates, WORKTREE_HASH_CONCURRENCY, async file => {
    const absolute = path.resolve(worktreeDir, file)
    if (!Filesystem.contains(worktreeDir, absolute)) throw new Error(`Invalid worktree path: ${file}`)
    const digest = await computeWorktreeFileDigest(absolute)
    if (Object.hasOwn(baseline, file) && baseline[file] === digest) return
    return { path: file, digest, untracked: untracked.has(file) }
  })
  return results.filter(entry => entry !== undefined)
}

export function worktreeVersions(entries: WorktreeStatusEntry[]) {
  return Object.fromEntries(entries.map((entry) => [entry.path, entry.digest]))
}
