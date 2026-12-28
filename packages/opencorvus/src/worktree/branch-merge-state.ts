import { createHash } from "node:crypto"
import { GitObjectIDSchema } from "../util/git-object-id"
import { outputText, runGit } from "./git-operations"
import { readRegistry, type RegisteredWorktreeEntry } from "./registry"

export type WorktreeBranchMergeState =
  | {
      status: "merged"
      branch: string
      commit: string
      primaryBranch: string
      primaryHead: string
    }
  | {
      status: "unmerged"
      branch: string
      commit: string
      primaryBranch: string
      primaryHead: string
    }
  | {
      status: "unavailable"
      branch: string
      reason: string
    }

export function normalizeWorktreeBranchName(branch: string): string {
  return branch.replace(/^refs\/heads\//, "")
}

export function worktreeUnmergedDigest(occurrenceID: string, branch: string, commit: string): string {
  return createHash("sha256")
    .update(JSON.stringify([occurrenceID, normalizeWorktreeBranchName(branch), commit]))
    .digest("hex")
}

/**
 * Single source of truth for checking whether a managed worktree branch's
 * commit is already reachable from the primary worktree HEAD. Shared by
 * deterministic reclaim (`worktree/reclaim.ts`) and destructive removal
 * (`worktree/removal-preflight.ts`).
 */
export async function inspectWorktreeBranchMergeState(input: {
  primaryDirectory: string
  branch: string
  commit?: string
  entries?: readonly RegisteredWorktreeEntry[]
  signal?: AbortSignal
}): Promise<WorktreeBranchMergeState> {
  const branch = normalizeWorktreeBranchName(input.branch)
  const options = { cwd: input.primaryDirectory, timeoutProfile: "fast" as const, abort: input.signal }
  const entries = input.entries ?? (await readRegistry(input.primaryDirectory, input.signal))
  const primary = entries[0]
  if (!primary?.head || !GitObjectIDSchema.safeParse(primary.head).success) {
    return { status: "unavailable", branch, reason: "commit identity unavailable" }
  }
  const primaryBranch = primary.branch ? normalizeWorktreeBranchName(primary.branch) : "HEAD"

  let commit = input.commit?.trim()
  if (!commit) {
    const tip = await runGit(["rev-parse", "--verify", `refs/heads/${branch}^{commit}`], options)
    if (tip.exitCode !== 0) {
      return { status: "unavailable", branch, reason: "commit identity unavailable" }
    }
    commit = outputText(tip.stdout).trim()
  }
  if (!GitObjectIDSchema.safeParse(commit).success) {
    return { status: "unavailable", branch, reason: "commit identity unavailable" }
  }

  const merged = await runGit(["merge-base", "--is-ancestor", commit, primary.head], options)
  if (merged.exitCode === 0) {
    return { status: "merged", branch, commit, primaryBranch, primaryHead: primary.head }
  }
  if (merged.exitCode === 1) {
    return { status: "unmerged", branch, commit, primaryBranch, primaryHead: primary.head }
  }
  return { status: "unavailable", branch, reason: "ancestry unavailable" }
}
