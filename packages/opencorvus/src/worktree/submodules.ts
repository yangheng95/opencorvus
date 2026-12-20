import { runGit, errorText, exists, outputText, mutateGit } from "./git-operations"
import path from "path"
import { ProjectGitLock } from "@/worktree/git-lock"
import fs from "fs/promises"
import { log } from "./lifecycle-hooks"
import { CreateFailedError } from "./contracts"

type Gitlink = { object: string; path: string }

async function readGitlinks(directory: string, signal?: AbortSignal): Promise<Gitlink[]> {
  const listed = await runGit(["ls-files", "--stage", "-z"], {
    cwd: directory,
    abort: signal,
    timeoutProfile: "default",
  })
  if (listed.exitCode !== 0) {
    throw new Error(errorText(listed) || "Failed to read gitlinks")
  }

  return new TextDecoder()
    .decode(listed.stdout)
    .split("\0")
    .flatMap((record): Gitlink[] => {
      if (!record) return []
      const match = record.match(/^160000\s+([0-9a-f]+)\s+\d+\t(.+)$/)
      if (!match?.[1] || !match[2]) return []
      return [{ object: match[1], path: match[2] }]
    })
}

async function readUrlBackedSubmodulePaths(directory: string, signal?: AbortSignal): Promise<Set<string>> {
  if (!(await exists(path.join(directory, ".gitmodules")))) return new Set()

  const paths = await runGit(["config", "-f", ".gitmodules", "--get-regexp", "^submodule\\..*\\.path$"], {
    cwd: directory,
    abort: signal,
    timeoutProfile: "fast",
  })
  if (paths.exitCode === 1) return new Set()
  if (paths.exitCode !== 0) {
    throw new Error(errorText(paths) || "Failed to read .gitmodules paths")
  }

  const result = new Set<string>()
  for (const line of outputText(paths.stdout).split("\n")) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const separator = trimmed.search(/\s/)
    if (separator < 0) continue
    const key = trimmed.slice(0, separator)
    const submodulePath = trimmed.slice(separator).trim()
    const urlKey = key.replace(/\.path$/, ".url")
    const url = await runGit(["config", "-f", ".gitmodules", "--get", urlKey], {
      cwd: directory,
      abort: signal,
      timeoutProfile: "fast",
    })
    if (url.exitCode === 0 && outputText(url.stdout)) result.add(submodulePath)
  }
  return result
}

async function isGitWorkTree(directory: string, signal?: AbortSignal) {
  const checked = await runGit(["rev-parse", "--is-inside-work-tree"], {
    cwd: directory,
    abort: signal,
    timeoutProfile: "fast",
  }).catch(() => undefined)
  return checked?.exitCode === 0 && outputText(checked.stdout) === "true"
}

function pathInside(root: string, relativePath: string) {
  const base = path.resolve(root)
  const target = path.resolve(base, relativePath)
  const relative = path.relative(base, target)
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Gitlink path escapes worktree root: ${relativePath}`)
  }
  return target
}

async function updateUrlBackedGitlinks(
  directory: string,
  paths: string[],
  input?: { force?: boolean; signal?: AbortSignal },
) {
  if (!paths.length) return

  const args = ["-c", "protocol.file.allow=always", "submodule", "update", "--init"]
  if (input?.force) args.push("--force")
  args.push("--", ...paths)

  const updated = await mutateGit(args, {
    cwd: directory,
    abort: input?.signal,
    timeoutProfile: "network",
  })
  if (updated.exitCode !== 0) {
    throw new Error(errorText(updated) || "Failed to update URL-backed gitlinks")
  }
}

async function materializeLocalGitlink(input: {
  sourceRoot: string
  targetRoot: string
  gitlink: Gitlink
  signal?: AbortSignal
}) {
  const source = pathInside(input.sourceRoot, input.gitlink.path)
  const target = pathInside(input.targetRoot, input.gitlink.path)
  if (!(await isGitWorkTree(source, input.signal))) {
    throw new Error(
      `Gitlink ${input.gitlink.path} has no .gitmodules URL and no local nested Git checkout at ${source}`,
    )
  }

  const commit = await runGit(["cat-file", "-e", `${input.gitlink.object}^{commit}`], {
    cwd: source,
    abort: input?.signal,
    timeoutProfile: "fast",
  })
  if (commit.exitCode !== 0) {
    throw new Error(
      `Local nested Git checkout ${source} does not contain gitlink commit ${input.gitlink.object}: ${errorText(commit)}`,
    )
  }

  ProjectGitLock.requireOwned()
  input.signal?.throwIfAborted()
  await fs.rm(target, { recursive: true, force: true })
  ProjectGitLock.requireOwned()
  await fs.mkdir(path.dirname(target), { recursive: true })

  const cloned = await mutateGit(
    ["-c", "protocol.file.allow=always", "clone", "--local", "--no-checkout", source, target],
    {
      cwd: input.targetRoot,
      abort: input?.signal,
      timeoutProfile: "network",
    },
  )
  if (cloned.exitCode !== 0) {
    throw new Error(errorText(cloned) || `Failed to clone local gitlink ${input.gitlink.path}`)
  }

  const reset = await mutateGit(["reset", "--hard", input.gitlink.object], {
    cwd: target,
    abort: input?.signal,
    timeoutProfile: "default",
  })
  if (reset.exitCode !== 0) {
    throw new Error(errorText(reset) || `Failed to checkout local gitlink ${input.gitlink.path}`)
  }
}

export async function materializeGitlinks(input: {
  sourceRoot: string
  targetRoot: string
  force?: boolean
  signal?: AbortSignal
}) {
  const gitlinks = await readGitlinks(input.targetRoot, input.signal)
  if (!gitlinks.length) return

  const urlBackedPaths = await readUrlBackedSubmodulePaths(input.targetRoot, input.signal)
  const urlBacked = gitlinks.filter((gitlink) => urlBackedPaths.has(gitlink.path))
  await updateUrlBackedGitlinks(
    input.targetRoot,
    urlBacked.map((gitlink) => gitlink.path),
    {
      force: input.force,
      signal: input.signal,
    },
  )

  for (const gitlink of gitlinks) {
    if (urlBackedPaths.has(gitlink.path)) continue
    await materializeLocalGitlink({
      sourceRoot: input.sourceRoot,
      targetRoot: input.targetRoot,
      gitlink,
      signal: input.signal,
    })
  }

  for (const gitlink of gitlinks) {
    const target = pathInside(input.targetRoot, gitlink.path)
    if (!(await isGitWorkTree(target, input.signal))) {
      throw new Error(`Gitlink ${gitlink.path} was not materialized at ${target}`)
    }
    const source = pathInside(input.sourceRoot, gitlink.path)
    await materializeGitlinks({
      sourceRoot: (await isGitWorkTree(source, input.signal)) ? source : target,
      targetRoot: target,
      force: input.force,
      signal: input.signal,
    })
  }
}

export async function resetMaterializedGitlinks(directory: string) {
  const gitlinks = await readGitlinks(directory)
  for (const gitlink of gitlinks) {
    const target = pathInside(directory, gitlink.path)
    if (!(await isGitWorkTree(target))) {
      throw new Error(`Gitlink ${gitlink.path} was not materialized at ${target}`)
    }

    const reset = await mutateGit(["reset", "--hard"], {
      cwd: target,
      timeoutProfile: "default",
    })
    if (reset.exitCode !== 0) {
      throw new Error(errorText(reset) || `Failed to reset gitlink ${gitlink.path}`)
    }

    const clean = await mutateGit(["clean", "-ffdx"], {
      cwd: target,
      timeoutProfile: "default",
    })
    if (clean.exitCode !== 0) {
      throw new Error(errorText(clean) || `Failed to clean gitlink ${gitlink.path}`)
    }

    await resetMaterializedGitlinks(target)
  }
}

export async function initializeSubmodules(input: { sourceRoot: string; targetRoot: string; signal?: AbortSignal }) {
  await materializeGitlinks(input).catch((error) => {
    const message = error instanceof Error ? error.message : String(error)
    log.error("worktree gitlink materialization failed", { directory: input.targetRoot, message })
    throw new CreateFailedError({ message })
  })
}
