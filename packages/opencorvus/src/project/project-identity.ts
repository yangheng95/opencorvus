import { Filesystem } from "../util/filesystem"
import { Global } from "../global"
import path from "path"
import { Database, eq } from "../storage/db"
import { ProjectTable, registeredProject } from "./project.sql"
import { lstat, readFile, realpath, stat } from "fs/promises"
import { hostGit as git } from "../util/git"
import { whichAsync } from "@/util/which"
import { Identifier } from "@/id/id"
import { SkillReadDiagnostics } from "@/skill/read-diagnostics"
import { GitDiscoveryError, DirectoryIntegrityError, type Row, DuplicateWorktreeIdentityError } from "./project-contracts"


function gitpath(cwd: string, name: string) {
  name = Filesystem.windowsPath(name)
  return Filesystem.resolve(path.isAbsolute(name) ? name : path.join(cwd, name))
}

function marker(dir: string) {
  return path.join(dir, "opencorvus")
}

function generated(seed: string) {
  return Identifier.deterministic("project", comparePath(path.resolve(seed)))
}

function currentMarkerIdentity(value: string | undefined) {
  return value && value.length <= Identifier.MAX_LENGTH && Identifier.isCanonical("project", value)
    ? value
    : undefined
}

export function directoryProjectID(directory: string) {
  return generated(path.join(directory, ".git"))
}

async function gitRepositoryPaths(directory: string) {
  // Windows directory names exclude line-control characters. POSIX names
  // can contain them, so those hosts read each scalar path independently.
  const commands =
    process.platform === "win32"
      ? [["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"]]
      : [
          ["rev-parse", "--show-toplevel"],
          ["rev-parse", "--path-format=absolute", "--git-common-dir"],
        ]
  // A damaged local .git must report its own failure, rather than silently
  // discovering a parent repository. Keep Git's ordinary ownership checks.
  const env = { GIT_CEILING_DIRECTORIES: path.dirname(directory) }
  const outcomes = await Promise.allSettled(commands.map((args) => git(args, { cwd: directory, env })))
  const errors = outcomes.flatMap((outcome) => (outcome.status === "rejected" ? [outcome.reason] : []))
  if (errors.length === 1) throw errors[0]
  if (errors.length > 1) throw new AggregateError(errors, `Git discovery execution failed: ${directory}`)
  const results = outcomes.flatMap((outcome) => (outcome.status === "fulfilled" ? [outcome.value] : []))
  const failed = results.filter((result) => result.exitCode !== 0)
  if (failed.length) {
    throw new GitDiscoveryError({
      directory,
      reason: "command-failed",
      message: `Cannot discover Git repository ${directory}: ${failed.map((result) => result.stderr.toString().trim()).join("; ")}`,
    })
  }
  const paths =
    process.platform === "win32"
      ? results[0]!
          .text()
          .replace(/\r?\n$/, "")
          .split(/\r?\n/)
      : results.map((result) => result.text().replace(/\n$/, ""))
  if (
    paths.length !== 2 ||
    paths.some(
      (value) =>
        !path.isAbsolute(Filesystem.windowsPath(value)) ||
        value.includes("\0") ||
        (process.platform === "win32" && /[\x01-\x1f]/.test(value)),
    )
  ) {
    throw new GitDiscoveryError({
      directory,
      reason: "invalid-output",
      message: `Git discovery did not return two valid repository paths: ${directory}`,
    })
  }
  return { top: paths[0]!, common: paths[1]! }
}

export async function captureDotGitFingerprint(directory: string): Promise<string> {
  const dotGitPath = path.join(directory, ".git")
  let info
  try {
    info = await stat(dotGitPath, { bigint: true })
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String(error.code) : ""
    if (code === "ENOENT" || code === "ENOTDIR") return "none"
    throw error
  }
  const base = `${info.isDirectory() ? "dir" : info.isFile() ? "file" : "other"}:${info.dev}:${info.ino}:${info.birthtimeNs}`
  if (info.isFile()) {
    const pointer = await readFile(dotGitPath, "utf8").catch(() => "")
    return `${base}:${pointer.trim()}`
  }
  if (info.isDirectory()) {
    // Track canonical repository identity (`.git` directory + OpenCorvus marker +
    // common-dir pointer) rather than mutable `.git/HEAD`, which ordinary
    // operations like `git branch -m` or `git checkout` replace atomically.
    const markerPath = path.join(dotGitPath, "opencorvus")
    const [markerInfo, markerContent, commonDir] = await Promise.all([
      stat(markerPath, { bigint: true }).catch(() => undefined),
      readFile(markerPath, "utf8").catch(() => ""),
      readFile(path.join(dotGitPath, "commondir"), "utf8").catch(() => ""),
    ])
    return `${base}:m=${markerInfo ? `${markerInfo.dev}:${markerInfo.ino}:${markerInfo.birthtimeNs}:${markerContent.trim()}` : "none"}:c=${commonDir.trim()}`
  }
  return base
}

/** Only a standalone repository rooted at the same registered directory can
 *  add Git capabilities to an existing non-Git project in place. */
export async function isLocalGitInitialization(directory: string, project: { id: string; worktree: string }) {
  if (!samePath(directory, project.worktree)) return false
  const dotGit = path.join(directory, ".git")
  if (!(await lstat(dotGit)).isDirectory()) return false
  const repository = await discoverGitDirectory(directory)
  if (!repository || !samePath(repository.sandbox, directory) || !samePath(repository.common, dotGit)) return false
  const registered = await findExactWorktreeRow(directory)
  return registered?.id === project.id
}

export async function discoverGitDirectory(directory: string) {
  if (!(await Filesystem.exists(path.join(directory, ".git")))) return undefined
  if (!(await whichAsync("git"))) {
    throw new GitDiscoveryError({
      directory,
      reason: "command-unavailable",
      message: `Git is required to discover the existing repository: ${directory}`,
    })
  }
  const paths = await SkillReadDiagnostics.phase("project.identity.git", () => gitRepositoryPaths(directory))
  const sandbox = await displayGitTop(directory, gitpath(directory, paths.top))
  const common = gitpath(directory, paths.common)
  const rawWorktree = common === sandbox ? sandbox : path.dirname(common)
  const worktree = await displayGitTop(directory, rawWorktree)
  return { sandbox, worktree, common }
}

/** Resolve an existing directory without registering a Project. */
export async function inspectWorkspaceDirectory(directory: string) {
  const resolved = Filesystem.resolve(directory)
  await assertDirectoryIntegrity(resolved)
  return resolved
}

/** Read the selected directory's sandbox boundary without registering a Project. */
export async function worktreeBoundary(directory: string) {
  const resolved = await inspectWorkspaceDirectory(directory)
  const repository = await discoverGitDirectory(resolved)
  return repository ? repository.sandbox : resolved
}

export function comparePath(value: string) {
  const normalized = path.normalize(Filesystem.windowsPath(value)).replace(/[\\/]+$/, "")
  return process.platform === "win32" ? normalized.toLowerCase() : normalized
}

export function samePath(a: string, b: string) {
  return comparePath(a) === comparePath(b)
}

export function isMissingPathError(error: unknown) {
  const code = typeof error === "object" && error && "code" in error ? String(error.code) : ""
  return code === "ENOENT" || code === "ENOTDIR"
}

export async function assertDirectoryIntegrity(directory: string): Promise<void> {
  const resolved = Filesystem.resolve(directory)
  const globalConfigRoot = Filesystem.resolve(Global.Path.config)
  if (Filesystem.contains(globalConfigRoot, resolved)) {
    throw new DirectoryIntegrityError({
      directory,
      reason: "reserved-internal",
      message: `Project directory cannot be inside OpenCorvus global configuration directory: ${globalConfigRoot}`,
    })
  }
  let info
  try {
    info = await stat(resolved)
  } catch (error) {
    if (!isMissingPathError(error)) throw error
    throw new DirectoryIntegrityError({
      directory,
      reason: "missing",
      message: `Project directory does not exist: ${directory}`,
    })
  }
  if (!info.isDirectory()) {
    throw new DirectoryIntegrityError({
      directory,
      reason: "not-directory",
      message: `Project directory is not a directory: ${directory}`,
    })
  }
  const realDir = await realpath(resolved).catch(() => undefined)
  const realGlobalConfig = await realpath(globalConfigRoot).catch(() => globalConfigRoot)
  if (realDir && Filesystem.contains(realGlobalConfig, realDir)) {
    throw new DirectoryIntegrityError({
      directory,
      reason: "reserved-internal",
      message: `Project directory cannot resolve inside OpenCorvus global configuration directory: ${globalConfigRoot}`,
    })
  }
}

async function realComparePath(value: string) {
  try {
    return comparePath(await realpath(value))
  } catch (error) {
    if (isMissingPathError(error)) return undefined
    throw error
  }
}

async function statIdentity(value: string) {
  try {
    const info = await stat(value, { bigint: true })
    if (info.ino === 0n) return undefined
    return `${info.dev}:${info.ino}`
  } catch (error) {
    if (isMissingPathError(error)) return undefined
    throw error
  }
}

function filesystemObservation(value: string) {
  let physical: Promise<string | undefined> | undefined
  let identity: Promise<string | undefined> | undefined
  return {
    path: value,
    physical: () => (physical ??= realComparePath(value)),
    identity: () => (identity ??= statIdentity(value)),
  }
}

async function sameObservedLocation(
  a: ReturnType<typeof filesystemObservation>,
  b: ReturnType<typeof filesystemObservation>,
) {
  if (samePath(a.path, b.path)) return true
  const [leftIdentity, rightIdentity] = await Promise.all([a.identity(), b.identity()])
  if (leftIdentity !== undefined && rightIdentity !== undefined) return leftIdentity === rightIdentity
  const [left, right] = await Promise.all([a.physical(), b.physical()])
  return left !== undefined && right !== undefined && left === right
}

export async function sameFilesystemLocation(a: string, b: string) {
  return sameObservedLocation(filesystemObservation(a), filesystemObservation(b))
}

export function sameDirectoryList(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((directory, index) => directory === b[index])
}

async function standaloneCommon(worktree: string, common: string) {
  const localCommon = path.join(worktree, ".git")
  return samePath(common, localCommon) || (await sameFilesystemLocation(common, localCommon))
}

export async function localGitDirectory(worktree: string): Promise<string | undefined> {
  const dotgit = path.join(worktree, ".git")
  const info = await stat(dotgit).catch((error) => {
    if (isMissingPathError(error)) return undefined
    throw error
  })
  if (!info) return undefined
  if (info.isDirectory()) return dotgit
  if (!info.isFile()) {
    throw new Error(`Unsupported .git filesystem entry: ${dotgit}`)
  }

  const content = await readFile(dotgit, "utf8")
  const match = /^gitdir:\s*(.+?)\s*$/i.exec(content.trim())
  if (!match?.[1]) {
    throw new Error(`Malformed .git file: ${dotgit}`)
  }
  const gitdir = Filesystem.windowsPath(match[1])
  return Filesystem.resolve(path.isAbsolute(gitdir) ? gitdir : path.join(worktree, gitdir))
}

export async function findExactWorktreeRow(worktree: string) {
  return SkillReadDiagnostics.phase("project.identity.lookup", () => scanExactWorktreeRows(worktree))
}

async function scanExactWorktreeRows(worktree: string) {
  const rows = Database.use((db) => db.select().from(ProjectTable).where(registeredProject).all())
  const matches: Row[] = []
  const target = filesystemObservation(worktree)
  for (const row of rows) {
    if (await sameObservedLocation(filesystemObservation(row.worktree), target)) matches.push(row)
  }
  if (matches.length <= 1) return matches[0]
  const projectIDs = matches.map((row) => row.id).sort()
  throw new DuplicateWorktreeIdentityError({
    worktree: path.resolve(worktree),
    projectIDs,
    message: `Worktree ${path.resolve(worktree)} belongs to multiple Projects: ${projectIDs.join(", ")}`,
  })
}

async function displayGitTop(directory: string, gitTop: string) {
  return (await sameFilesystemLocation(directory, gitTop)) ? directory : gitTop
}

export async function identify(common: string, worktree: string) {
  const markerPath = marker(common)
  const localID = generated(common)
  const cachedValue = await Filesystem.readText(marker(common))
    .then((x) => x.trim())
    .catch(() => undefined)
  const cached = currentMarkerIdentity(cachedValue)
  const selectedRow = await findExactWorktreeRow(worktree)
  if (!cached) {
    const id = selectedRow?.id ?? localID
    await Filesystem.write(markerPath, id).catch(() => undefined)
    return id
  }

  if (selectedRow && selectedRow.id !== cached) {
    await Filesystem.write(markerPath, selectedRow.id).catch(() => undefined)
    return selectedRow.id
  }

  const row = Database.use((db) => db.select().from(ProjectTable).where(eq(ProjectTable.id, cached)).get())
  if (!row) return cached
  if (samePath(row.worktree, worktree) || (await sameFilesystemLocation(row.worktree, worktree))) return cached

  // A standalone repository must never reuse another local project's ID.
  // Copied starter repos can share both the root commit and a stale marker;
  // rewrite only this repo's marker to its local .git identity.
  if (await standaloneCommon(worktree, common)) {
    await Filesystem.write(markerPath, localID).catch(() => undefined)
    return localID
  }

  return cached
}

export async function resolveNonGitDirectoryIdentity(input: {
  directory: string
  dotgit: string
}): Promise<{ id: string; sandbox: string; worktree: string }> {
  const localID = generated(input.dotgit)
  const markerPath = marker(input.dotgit)
  const cachedValue = await Filesystem.readText(markerPath)
    .then((x) => x.trim())
    .catch(() => undefined)
  const cached = currentMarkerIdentity(cachedValue)
  const selectedRow = await findExactWorktreeRow(input.directory)
  const id = selectedRow?.id ?? cached ?? localID
  const canonicalWorktree = selectedRow?.worktree ?? input.directory
  return {
    id,
    sandbox: canonicalWorktree,
    worktree: canonicalWorktree,
  }
}

export class WorktreeIdentityConflictError extends Error {
  constructor(input: { projectID: string; existingWorktree: string; nextWorktree: string }) {
    super(
      `Project identity conflict for ${input.projectID}: existing worktree ${input.existingWorktree}, next worktree ${input.nextWorktree}`,
    )
    this.name = "ProjectWorktreeIdentityConflictError"
  }
}

/**
 * The single source of truth for "is this directory a git repository."
 * Sync `.git` probe (file or directory — `.git` is a file in linked
 * worktrees). No DB cache, no Instance cache: rule 22 forbids double-source,
 * and the prior cached `Info.vcs` column silently lied whenever `.git` was
 * deleted between Instance initializations, making auto-init never run and
 * `Worktree.create` throw WorktreeCreateFailedError forever.
 */
export function isGitRepo(directory: string): boolean {
  return Filesystem.isGitRepo(directory)
}
