import fs from "node:fs/promises"
import path from "node:path"
import { Global } from "@/global"
import { removeManagedDirectoryTree } from "@opencorvus-ai/util/runtime-directories"
import { hostGit, type GitOptions, type GitResult } from "./git"
import { gitSourceSnapshot, readGitTrackedEntries } from "./git-source-paths"
import { Filesystem } from "./filesystem"
import { diagnosticExcerpt } from "./utf8"
import { MAX_LOG_ERROR_TEXT_CHARS } from "./log-safety"
import {
  installGitIndexLock,
  prepareGitIndexLock,
  readOptionalGitIndex,
  removeOwnedGitIndexLock,
  type OwnedGitIndexLock,
} from "./git-index-lock"

type Runner = (args: string[], options: GitOptions) => Promise<GitResult>

/** Physical entry operations do not interpret regular files as symlink placeholders. */
export function gitSourceEntryArgs(args: string[]) {
  return ["-c", "core.symlinks=true", ...args]
}

export function gitSourceEntryGit(args: string[], options: GitOptions) {
  return hostGit(gitSourceEntryArgs(args), options)
}

export type GitSourceOptions = GitOptions & {
  prefix?: string[]
  run?: Runner
  /** Read tracked-file identity from the workspace's real Git index without mutating it. */
  trackedIndexCwd?: string
}

export function gitSourceRunner(options: GitSourceOptions, indexFile?: string) {
  const { prefix = [], run = hostGit, ...opts } = options
  return (args: string[], input?: AsyncIterable<Uint8Array>) =>
    run([...prefix, ...args], {
      ...opts,
      input,
      ...(indexFile ? { env: { ...opts.env, GIT_INDEX_FILE: indexFile } } : {}),
    })
}

export async function checkedSourceGit(
  run: ReturnType<typeof gitSourceRunner>,
  args: string[],
  input?: AsyncIterable<Uint8Array>,
) {
  const result = await run(args, input)
  if (result.exitCode !== 0)
    throw new Error(`git ${args[0]} failed: ${diagnosticExcerpt(result.stderr.toString().trim(), MAX_LOG_ERROR_TEXT_CHARS) || result.exitCode}`)
  return result
}

async function* gitSourceInput(bytes: Uint8Array) {
  yield bytes
}

/** Preserve native file filters while staging terminal links as raw 120000 entries. */
export async function stageGitSourceEntries(options: GitSourceOptions) {
  const index = options.env?.GIT_INDEX_FILE
  const indexPath = index && path.isAbsolute(index)
    ? index
    : (await checkedSourceGit(gitSourceRunner(options), ["rev-parse", "--path-format=absolute", "--git-path", "index"]))
        .text().replace(/\n$/, "")
  const predecessor = await readOptionalGitIndex(indexPath)
  const temporary = await Global.createTemporaryDirectory("git-source-stage-")
  if (path.dirname(path.resolve(temporary)) !== path.resolve(Global.Path.temporary))
    throw new Error(`Git staging temporary directory escaped its owner: ${temporary}`)
  const preparedIndex = path.join(temporary, "index")
  let lock: OwnedGitIndexLock | undefined
  try {
    const run = gitSourceRunner(options, preparedIndex)
    if (predecessor) await fs.writeFile(preparedIndex, predecessor)
    const workspaceTracked = options.trackedIndexCwd
      ? await readGitTrackedEntries(options.trackedIndexCwd, (args, input) =>
          (options.run ?? hostGit)(args, {
            cwd: options.trackedIndexCwd!,
            input,
            timeoutProfile: options.timeoutProfile ?? "default",
            abort: options.abort,
          }),
        )
      : []
    const { tracked, untracked, paths, gitlinks, trackedSet, preparedTrackedSet } = await gitSourceSnapshot(
      options.cwd,
      run,
      workspaceTracked,
    )
    // The first add or update-index creates the preparation index for a new tree.
    if (!predecessor && !paths.length) await checkedSourceGit(run, ["read-tree", "--empty"])
    const ordinary: string[] = []
    const forcedTracked: string[] = []
    const directoryReplacements: string[] = []
    const links: { pathname: string; bytes: Buffer; device: bigint; inode: bigint }[] = []
    for (const pathname of paths) {
      const entry = await fs
        .lstat(path.join(options.cwd, pathname), { bigint: true })
        .catch((error: NodeJS.ErrnoException) => {
          if (["ENOENT", "ENOTDIR"].includes(error.code ?? "")) return undefined
          throw error
        })
      if (entry?.isSymbolicLink()) {
        links.push({
          pathname,
          bytes: await fs.readlink(path.join(options.cwd, pathname), { encoding: "buffer" }),
          device: entry.dev,
          inode: entry.ino,
        })
      } else if (
        entry?.isDirectory() &&
        gitlinks.has(pathname) &&
        !Filesystem.isGitRepo(path.join(options.cwd, pathname))
      ) {
        // An uninitialized gitlink retains its existing commit identity in the parent index.
        continue
      } else if (
        entry?.isDirectory() &&
        !gitlinks.has(pathname) &&
        !Filesystem.isGitRepo(path.join(options.cwd, pathname))
      ) {
        if (trackedSet.has(pathname)) directoryReplacements.push(pathname)
        else throw new Error(`Git source enumeration returned an ordinary directory: ${pathname}`)
      } else if (trackedSet.has(pathname) && !preparedTrackedSet.has(pathname)) {
        // Workspace-tracked paths (including force-tracked ignored files) do not
        // yet exist in a fresh snapshot index; stage live bytes with --force only
        // while the file is present on disk.
        if (entry) forcedTracked.push(pathname)
      } else ordinary.push(pathname)
    }
    const preparedDirectoryReplacements = directoryReplacements.filter((pathname) => preparedTrackedSet.has(pathname))
    if (preparedDirectoryReplacements.length)
      await checkedSourceGit(
        run,
        ["update-index", "--force-remove", "-z", "--stdin"],
        gitSourceInput(Buffer.from(preparedDirectoryReplacements.map((pathname) => pathname + "\0").join(""))),
      )
    // Existing index entries retain their authority when a parent later becomes
    // ignored. Git's update operation stages those entries without treating the
    // literal pathspec as a request to add ignored new content.
    for (const [args, batch] of [
      [["--update"], ordinary.filter((pathname) => preparedTrackedSet.has(pathname))],
      [["--force", "--all"], forcedTracked],
      [["--all"], ordinary.filter((pathname) => !preparedTrackedSet.has(pathname))],
    ] as const) {
      if (batch.length)
        await checkedSourceGit(
          run,
          gitSourceEntryArgs(["--literal-pathspecs", "add", ...args, "--pathspec-from-file=-", "--pathspec-file-nul"]),
          gitSourceInput(Buffer.from(batch.map((pathname) => pathname + "\0").join(""))),
        )
    }
    if (!predecessor && !forcedTracked.length && !ordinary.length && !links.length) {
      await checkedSourceGit(run, ["read-tree", "--empty"])
    }
    const records: string[] = []
    const prefix = links.length ? (await checkedSourceGit(run, ["rev-parse", "--show-prefix"])).text().replace(/\n$/, "") : ""
    for (const link of links) {
      const object = (await checkedSourceGit(run, ["hash-object", "-w", "--stdin"], gitSourceInput(link.bytes)))
        .text()
        .trim()
      if (!/^[a-f0-9]{40,64}$/.test(object)) throw new Error(`Git returned an invalid link object for ${link.pathname}`)
      // The zero-mode record replaces every conflict stage at the exact index path.
      records.push(
        `0 ${"0".repeat(object.length)}\t${prefix}${link.pathname}\0`,
        `120000 ${object}\t${prefix}${link.pathname}\0`,
      )
    }
    if (records.length)
      await checkedSourceGit(run, ["update-index", "-z", "--index-info"], gitSourceInput(Buffer.from(records.join(""))))
    for (const link of links) {
      const filename = path.join(options.cwd, link.pathname)
      const actual = await fs.lstat(filename, { bigint: true })
      if (
        !actual.isSymbolicLink() ||
        actual.dev !== link.device ||
        actual.ino !== link.inode ||
        !(await fs.readlink(filename, { encoding: "buffer" })).equals(link.bytes)
      )
        throw new Error(`Git source link changed during staging: ${link.pathname}`)
    }
    lock = await prepareGitIndexLock({ indexPath, predecessor, preparedIndex, label: options.cwd })
    await installGitIndexLock(lock, indexPath)
    lock = undefined
    return { tracked, untracked, paths }
  } finally {
    if (lock) await removeOwnedGitIndexLock(lock)
    await removeManagedDirectoryTree(temporary)
  }
}
