import path from "path"
import { canonical, outputText, exists, runGit, errorText, withGitLock, mutateGit } from "./git-operations"
import { Instance } from "../project/instance"
import { findWorktreeEntry, readRegistry } from "./registry"
import fs from "fs/promises"
import { ProjectGitLock } from "@/worktree/git-lock"

/**
 * Verify that `directory` is a *live* git worktree: both the per-worktree
 * `.git` linkage (file or dir) is present on disk AND the primary repo's
 * `git worktree list` still has it registered.
 *
 * Exists because Windows cleanup has a partial-failure mode that silently
 * creates "zombie" worktrees: `git worktree remove --force` deletes the
 * per-worktree `.git` link + the primary repo's `.git/worktrees/<name>/`
 * metadata in one step, then tries to `rm -rf` the directory. If a child
 * process (bun test runner, fsmonitor, vite dev server, MSVC-file-locked
 * `node_modules/*.dll`) still holds a handle, the rm fails — but the two
 * git-level deletes already succeeded. Residue on disk: everything except
 * `.git`. If cleanup clears the Task-owned sandbox registration despite
 * that physical failure, the next dispatch loses the only pointer to the
 * leaked worktree. If it
 * reuses a directory with broken `.git` linkage, git operations can walk
 * up and land on the PRIMARY repo's `.git` — commits go to master, the
 * managed branch never advances and later work silently overwrites itself.
 */

export async function isValid(directory: string, primaryDir = Instance.worktree, signal?: AbortSignal) {
  const entry = await findWorktreeEntry(await readRegistry(primaryDir, signal), directory)
  if (!entry) return { valid: false as const, reason: "directory not registered in 'git worktree list'" }
  const gitLink = path.join(directory, ".git")
  const conflict = (reason: string) => ({
    valid: false as const, conflict: true as const, reason: `Worktree linkage conflict at ${directory}: ${reason}`,
  })
  if (!(await exists(gitLink))) return { valid: false as const, reason: "missing .git linkage at " + gitLink }
  if (entry.prunable) return conflict(entry.prunableReason ?? "stale worktree registration")
  const options = { cwd: directory, timeoutProfile: "fast" as const, abort: signal }
  const [primary, checkout, branch, head] = await Promise.all([
    runGit(["rev-parse", "--path-format=absolute", "--git-common-dir"], { ...options, cwd: primaryDir }),
    runGit(["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir", "--show-toplevel"], options),
    runGit(["symbolic-ref", "--quiet", "HEAD"], options),
    runGit(["rev-parse", "--verify", "HEAD^{commit}"], options),
  ])
  const [gitDir, commonDir, root] = outputText(checkout.stdout).split(/\r?\n/)
  if (primary.exitCode || checkout.exitCode || !gitDir || !commonDir || !root) return conflict("invalid Git directory")
  const common = await canonical(outputText(primary.stdout))
  if (common !== await canonical(commonDir) || await canonical(root) !== await canonical(entry.path)) {
    return conflict(`expected ${entry.path} in ${common}, observed ${root} in ${commonDir}`)
  }
  const marker = await fs.lstat(gitLink)
  if (marker.isFile()) {
    const admin = await canonical(gitDir)
    if (path.dirname(admin) !== path.join(common, "worktrees")) return conflict(`unexpected gitdir ${gitDir}`)
    const back = path.join(gitDir, "gitdir")
    if (!(await exists(back))) return conflict(`missing registration at ${back}`)
    const owner = (await fs.readFile(back, "utf8")).trim()
    if (await canonical(path.resolve(gitDir, owner)) !== await canonical(gitLink)) {
      return conflict(`gitdir ${gitDir} belongs to ${owner}`)
    }
  } else if (!marker.isDirectory() || await canonical(gitDir) !== common || await canonical(gitLink) !== common) {
    return conflict(`invalid Git marker ${gitLink}`)
  }
  if (head.exitCode !== 0 || entry.head !== outputText(head.stdout) ||
      (entry.branch ? branch.exitCode !== 0 || outputText(branch.stdout) !== `refs/heads/${entry.branch}` : branch.exitCode !== 1)) {
    return conflict(`expected ${entry.branch ?? "detached"} at ${entry.head}, observed ${outputText(branch.stdout)} at ${outputText(head.stdout)}`)
  }
  return { valid: true as const, entry }
}

export async function recoverRecorded(input: {
  directory: string
  branch: string
}): Promise<{ status: "recovered"; directory: string; branch: string } | { status: "unrecoverable"; reason: string }> {
  return withGitLock(() => recoverUnderLease(input))
}

async function recoverUnderLease(input: {
  directory: string
  branch: string
}): Promise<{ status: "recovered"; directory: string; branch: string } | { status: "unrecoverable"; reason: string }> {
  const validity = await isValid(input.directory)
  if (validity.valid) {
    const registered = validity.entry
    if (registered?.branch?.replace(/^refs\/heads\//, "") !== input.branch) {
      return {
        status: "unrecoverable",
        reason: `Worktree branch identity changed: expected ${input.branch}, found ${registered?.branch ?? "detached"}; existing bytes are preserved`,
      }
    }
    return { status: "recovered", directory: input.directory, branch: input.branch }
  }

  if ("conflict" in validity) return { status: "unrecoverable", reason: validity.reason }
  const branchCheck = await runGit(["show-ref", "--verify", "--quiet", `refs/heads/${input.branch}`], {
    cwd: Instance.worktree,
    timeoutProfile: "fast",
  })
  if (branchCheck.exitCode !== 0) {
    return { status: "unrecoverable", reason: `branch ${input.branch} does not exist` }
  }

  const gitLink = path.join(input.directory, ".git")
  const gitLinkExists = await exists(gitLink)
  if (gitLinkExists) {
    return { status: "unrecoverable", reason: validity.reason ?? "worktree registration is invalid" }
  }

  const dirExists = await exists(input.directory)
  if (dirExists) {
    const entries = await fs.readdir(input.directory)
    if (entries.length > 0) {
      return {
        status: "unrecoverable",
        reason:
          `missing .git linkage at ${gitLink}, but directory contains ${entries.length} item(s); ` +
          `preserving it instead of reclaiming automatically`,
      }
    }
  }

  ProjectGitLock.requireOwned()
  await fs.mkdir(path.dirname(input.directory), { recursive: true })
  const added = await mutateGit(["worktree", "add", "--force", input.directory, input.branch], {
    cwd: Instance.worktree,
    timeoutProfile: "default",
  })
  if (added.exitCode !== 0) {
    return { status: "unrecoverable", reason: errorText(added) || "git worktree add failed" }
  }

  const nextValidity = await isValid(input.directory)
  if (!nextValidity.valid) {
    return { status: "unrecoverable", reason: nextValidity.reason ?? "reattached worktree is still invalid" }
  }
  return { status: "recovered", directory: input.directory, branch: input.branch }
}
