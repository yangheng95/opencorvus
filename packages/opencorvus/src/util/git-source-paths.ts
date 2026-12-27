import fs from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { Filesystem } from "./filesystem"
import { mapBounded } from "./queue"
import { ProjectRuntimePaths } from "../project/runtime-paths"
import { gitPathBatches, hostGit, type GitResult } from "./git"

export const GitSourceEnumerationError = NamedError.create(
  "GitSourceEnumerationError",
  z.object({
    reason: z.enum(["git_failure", "protocol_error", "linked_ancestor", "entry_changed", "unsupported_entry"]),
    path: z.string(),
    message: z.string(),
  }),
)

type Runner = (args: string[], input?: AsyncIterable<Uint8Array>) => Promise<GitResult>

function fail(
  reason: z.infer<typeof GitSourceEnumerationError.Schema>["data"]["reason"],
  pathname: string,
  message: string,
): never {
  throw new GitSourceEnumerationError({ reason, path: pathname, message })
}

function records(result: GitResult, label: string): string[] {
  if (result.stdout.length === 0) return []
  if (result.stdout.at(-1) !== 0) fail("protocol_error", label, `${label} returned an unterminated NUL record`)
  return result.stdout.subarray(0, -1).toString().split("\0")
}

function relativePath(value: string): string {
  const pathname = value.endsWith("/") ? value.slice(0, -1) : value
  if (
    !pathname ||
    path.isAbsolute(pathname) ||
    pathname.split("/").some((part) => !part || part === "." || part === "..")
  ) {
    fail("protocol_error", value, "Git source enumeration returned an invalid relative path")
  }
  if (process.platform === "win32" && pathname.includes("\\")) {
    fail("protocol_error", value, "Git source enumeration returned a non-canonical Windows path")
  }
  return pathname
}

const SOURCE_STAT_CONCURRENCY = 64

function isMissingEntryError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null | undefined)?.code
  return code === "ENOENT" || code === "ENOTDIR"
}

async function assertUniqueAncestors(root: string, pathnames: readonly string[], inspected: Set<string>) {
  const pending = new Map<string, string>()
  for (const pathname of pathnames) {
    const parts = pathname.split("/")
    for (let index = 1; index < parts.length; index++) {
      const ancestor = parts.slice(0, index).join("/")
      if (!inspected.has(ancestor) && !pending.has(ancestor)) pending.set(ancestor, pathname)
    }
  }
  const checks = await mapBounded([...pending], SOURCE_STAT_CONCURRENCY, async ([ancestor, samplePath]) => {
    let stat
    try {
      stat = await fs.lstat(path.join(root, ancestor))
    } catch (error) {
      if (isMissingEntryError(error)) {
        return { ancestor, samplePath, linked: false, exists: false }
      }
      throw error
    }
    return { ancestor, samplePath, linked: stat.isSymbolicLink(), exists: true }
  })
  for (const check of checks) {
    if (check.linked) fail("linked_ancestor", check.samplePath, `Git source path ${check.samplePath} crosses link ${check.ancestor}`)
    if (check.exists) inspected.add(check.ancestor)
  }
}

async function included(run: Runner, candidates: string[], root: string) {
  if (candidates.length === 0) return []
  // Absolute input keeps the path meaning correct for Engine Git's external
  // git-dir and work-tree. NUL input preserves whitespace and Git metacharacters.
  const inputs = candidates.map(
    (value) => path.resolve(root, value).replaceAll(path.sep, "/") + (value.endsWith("/") ? "/" : ""),
  )
  async function* input() {
    // Keep the NUL protocol, with one pipe write per path batch.
    for (const group of gitPathBatches(inputs, value => value)) yield Buffer.from(group.join("\0") + "\0")
  }
  const result = await run(["check-ignore", "--no-index", "--verbose", "--non-matching", "-z", "--stdin"], input())
  if (result.exitCode !== 0 && result.exitCode !== 1) {
    fail("git_failure", root, result.stderr.toString().trim() || `Git check-ignore exited ${result.exitCode}`)
  }
  const fields = records(result, "Git check-ignore")
  if (fields.length !== inputs.length * 4)
    fail("protocol_error", root, "Git check-ignore returned an incomplete path projection")
  return candidates.filter((_, index) => {
    const [source, line, pattern, pathname] = fields.slice(index * 4, index * 4 + 4)
    if (pathname !== inputs[index])
      fail("protocol_error", pathname ?? root, "Git check-ignore returned a different input path")
    if (!source && !line && !pattern) return true
    if (!source || !/^\d+$/.test(line ?? "") || !pattern)
      fail("protocol_error", pathname, "Git check-ignore returned an invalid rule")
    return pattern.startsWith("!")
  })
}

export type GitIndexedEntry = { mode: string; object: string; stage: number; pathname: string }

function parseIndexedStageRecords(result: GitResult, label: string): GitIndexedEntry[] {
  const indexed: GitIndexedEntry[] = []
  for (const record of records(result, label)) {
    const separator = record.indexOf("\t")
    const [tag, mode, object, stage] = record.slice(0, separator).split(" ")
    if (
      separator < 0 ||
      (tag !== "H" && tag !== "S" && tag !== "M") ||
      !/^[0-7]{6}$/.test(mode ?? "") ||
      !/^[a-f0-9]{40,64}$/.test(object ?? "") ||
      !/^[0-3]$/.test(stage ?? "")
    )
      fail("protocol_error", record, "Git index returned an invalid stage entry")
    indexed.push({ mode: mode!, object: object!, stage: Number(stage), pathname: relativePath(record.slice(separator + 1)) })
  }
  return indexed
}

/** Read tracked index entries from a Git repository without modifying its index. */
export async function readGitTrackedEntries(
  root: string,
  run: Runner = (args, input) => hostGit(args, { cwd: root, input, timeoutProfile: "default" }),
): Promise<GitIndexedEntry[]> {
  const result = await run(["--no-optional-locks", "ls-files", "-t", "--stage", "-z", "--", "."])
  if (result.exitCode !== 0) {
    fail("git_failure", "ls-files", result.stderr.toString().trim() || `Git ls-files exited ${result.exitCode}`)
  }
  return parseIndexedStageRecords(result, "Git tracked entries")
}

/** Read the index and its untracked boundaries from one Git process. */
async function gitSourceEntries(run: Runner) {
  const result = await run(["ls-files", "-t", "--stage", "--others", "--exclude-standard", "--directory", "-z", "--", "."])
  if (result.exitCode !== 0) {
    fail("git_failure", "ls-files", result.stderr.toString().trim() || `Git ls-files exited ${result.exitCode}`)
  }
  const indexed: GitIndexedEntry[] = []
  const other: string[] = []
  for (const record of records(result, "Git source entries")) {
    if (record.startsWith("? ")) {
      const value = record.slice(2)
      other.push(value === "./" ? "" : relativePath(value))
      continue
    }
    const separator = record.indexOf("\t")
    const [tag, mode, object, stage] = record.slice(0, separator).split(" ")
    if (
      separator < 0 ||
      (tag !== "H" && tag !== "S" && tag !== "M") ||
      !/^[0-7]{6}$/.test(mode ?? "") ||
      !/^[a-f0-9]{40,64}$/.test(object ?? "") ||
      !/^[0-3]$/.test(stage ?? "")
    )
      fail("protocol_error", record, "Git index returned an invalid stage entry")
    indexed.push({ mode: mode!, object: object!, stage: Number(stage), pathname: relativePath(record.slice(separator + 1)) })
  }
  return { indexed, other }
}

export async function gitSourceSnapshot(
  root: string,
  run: Runner = (args, input) => hostGit(args, { cwd: root, input, timeoutProfile: "default" }),
  extraIndexed: readonly GitIndexedEntry[] = [],
) {
  const { indexed: rawIndexed, other } = await gitSourceEntries(run)
  const preparedTrackedSet = new Set(rawIndexed.map((entry) => entry.pathname))
  const indexed = extraIndexed.length ? [...rawIndexed, ...extraIndexed] : rawIndexed
  const tracked = [...new Set(indexed.map((entry) => entry.pathname))].sort()
  const inspected = new Set<string>()
  await assertUniqueAncestors(root, tracked, inspected)
  const trackedSet = new Set(tracked)
  const untracked = new Set<string>()
  const gitlinks = new Set(indexed.filter((entry) => entry.mode === "160000").map((entry) => entry.pathname))
  const nonGitlinkTracked = tracked.filter((pathname) => !gitlinks.has(pathname))
  const missingTracked = new Set<string>()
  const trackedDirChecks = await mapBounded(nonGitlinkTracked, SOURCE_STAT_CONCURRENCY, async (pathname) => {
    const fullPath = path.join(root, pathname)
    const entry = await fs.lstat(fullPath).catch((error: NodeJS.ErrnoException) => {
      if (isMissingEntryError(error)) {
        missingTracked.add(pathname)
        return undefined
      }
      throw error
    })
    return entry?.isDirectory() && !entry.isSymbolicLink() && !Filesystem.isGitRepo(fullPath) ? pathname : undefined
  })
  const replacedDirectories = trackedDirChecks.filter((pathname): pathname is string => pathname !== undefined)

  async function visit(pathname: string): Promise<string[]> {
    const absolute = path.join(root, pathname)
    let before
    try {
      before = await fs.lstat(absolute)
    } catch (error) {
      if (pathname && isMissingEntryError(error)) return []
      throw error
    }
    if (before.isSymbolicLink() || before.isFile()) {
      if (!trackedSet.has(pathname)) untracked.add(pathname)
      return []
    }
    if (!before.isDirectory())
      fail("unsupported_entry", pathname, `Git source entry ${pathname} is not a file, link or directory`)
    if (gitlinks.has(pathname)) return []
    if (pathname && Filesystem.isGitRepo(absolute)) {
      if (!trackedSet.has(pathname)) untracked.add(pathname)
      return []
    }
    let children
    try {
      children = await fs.readdir(absolute, { withFileTypes: true })
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null | undefined)?.code
      if (pathname && code === "ENOENT") return []
      if (pathname && code === "ENOTDIR") {
        fail("entry_changed", pathname, `Git source directory ${pathname} changed during enumeration`)
      }
      throw error
    }
    let after
    try {
      after = await fs.lstat(absolute)
    } catch (error) {
      if (isMissingEntryError(error)) {
        fail("entry_changed", pathname, `Git source directory ${pathname} changed during enumeration`)
      }
      throw error
    }
    if (after.isSymbolicLink() || !after.isDirectory() || before.dev !== after.dev || before.ino !== after.ino) {
      fail("entry_changed", pathname, `Git source directory ${pathname} changed during enumeration`)
    }
    return children
      .filter((entry) => entry.name !== ".git")
      .map((entry) => `${pathname ? pathname + "/" : ""}${entry.name}${entry.isDirectory() && !entry.isSymbolicLink() ? "/" : ""}`)
  }

  // An empty boundary is Git's ./ aggregate for a wholly untracked subdirectory.
  let pending = [...new Set([...other, ...replacedDirectories])]
  while (pending.length > 0) {
    // Prune only discovery. Indexed entries retain their actual Git state.
    const layer = pending.filter(ProjectRuntimePaths.isSourceEnumerationAllowed)
    await assertUniqueAncestors(root, layer, inspected)
    const children = await mapBounded(layer, SOURCE_STAT_CONCURRENCY, visit)
    pending = [...new Set((await included(run, children.flat(), root)).map(relativePath))]
  }
  const others = [...untracked].sort()
  const paths = [...new Set([...tracked, ...others])].sort()
  const existingPaths = missingTracked.size > 0 ? paths.filter((pathname) => !missingTracked.has(pathname)) : paths
  return {
    tracked,
    untracked: others,
    paths,
    existingPaths,
    missingTracked,
    indexed,
    trackedSet,
    preparedTrackedSet,
    gitlinks,
  }
}

export async function gitSourcePaths(
  root: string,
  run: Runner = (args, input) => hostGit(args, { cwd: root, input, timeoutProfile: "default" }),
) {
  const { tracked, untracked, paths, existingPaths, missingTracked } = await gitSourceSnapshot(root, run)
  return { tracked, untracked, paths, existingPaths, missingTracked }
}
