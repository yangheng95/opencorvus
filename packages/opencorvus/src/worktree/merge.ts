import { fn } from "@opencorvus-ai/util/fn"
import z from "zod"
import { Project } from "../project/project"
import { Instance } from "../project/instance"
import { NotGitError, MergeFailedError, MergeConflictError, type MergeOutcome } from "./contracts"
import { withGitLock, runGit, outputText, mutateGit, errorText } from "./git-operations"
import { primaryWorktreeInfo, readRegistry, findWorktreeEntry } from "./registry"
import path from "path"
import { isValid } from "./recovery"
import { GitObjectIDSchema } from "../util/git-object-id"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { gitSourceStatus } from "../util/git-source-links"
import { ProjectGitLock } from "@/worktree/git-lock"

export const mergeWithMerge = fn(
  z.object({
    branch: z
      .string()
      .describe(
        "Local branch ref to merge (e.g. `opencorvus/build-foo`). Must already contain the dispatch's commits.",
      ),
    worktreeDir: z.string().describe("Filesystem path of the managed dispatch worktree where the merge runs."),
  }),
  async (input) => {
    if (!Project.isGitRepo(Instance.directory)) {
      throw new NotGitError({ message: "mergeWithMerge: not a git project" })
    }
    return withGitLock(async (lease) => {
      const { directory, branch: primaryBranch } = await primaryWorktreeInfo().catch((err) => {
        throw new MergeFailedError({
          message: `mergeWithMerge(${input.branch}): ${err instanceof Error ? err.message : String(err)}`,
          branch: input.branch,
        })
      })
      const primaryDir = path.normalize(directory)
      if (primaryDir !== input.worktreeDir) {
        const validity = await isValid(input.worktreeDir)
        if (!validity.valid) {
          throw new MergeFailedError({
            message:
              `mergeWithMerge(${input.branch}): worktree git linkage is invalid at ${input.worktreeDir}: ` +
              `${validity.reason ?? "unknown reason"}. Reattach or recreate the managed worktree before merge_back.`,
            branch: input.branch,
          })
        }
      }

      const verifiedHead = async (cwd: string, branch: string) => {
        const options = { cwd, timeoutProfile: "fast" as const, abort: lease.signal }
        const [registry, symbolic, head] = await Promise.all([
          readRegistry(primaryDir, lease.signal),
          runGit(["symbolic-ref", "--quiet", "HEAD"], options),
          runGit(["rev-parse", "--verify", "HEAD^{commit}"], options),
        ])
        const entry = await findWorktreeEntry(registry, cwd)
        const commit = outputText(head.stdout)
        if (
          entry?.branch !== branch ||
          symbolic.exitCode !== 0 ||
          outputText(symbolic.stdout) !== `refs/heads/${branch}` ||
          head.exitCode !== 0 ||
          !GitObjectIDSchema.safeParse(commit).success ||
          entry.head !== commit
        ) {
          throw new MergeFailedError({
            message: `mergeWithMerge: branch or HEAD changed at ${cwd}, expected ${branch}, observed ${entry?.branch ?? "detached"}`,
            branch: input.branch,
            blocked: true,
          })
        }
        return commit
      }
      const checkPrimary = async () => {
        const state = await inspectBlockedMergeWorktree(primaryDir)
        if (!state.mergeHead && !state.dirtyPaths.length) return
        throw new MergeFailedError({
          message:
            `mergeWithMerge(${input.branch}): primary worktree ${primaryDir} on ${primaryBranch} ` +
            (state.mergeHead ? "has an unfinished merge." : "has uncommitted changes.") +
            " Leave the primary worktree untouched and report the blocker.",
          branch: input.branch,
          blocked: true,
          primaryDir,
          primaryBranch,
          ...state,
        })
      }
      await checkPrimary()
      if (primaryDir !== input.worktreeDir) {
        const state = await inspectBlockedMergeWorktree(input.worktreeDir)
        if (state.mergeHead || state.dirtyPaths.length) {
          throw new MergeFailedError({
            message:
              `mergeWithMerge(${input.branch}): ` +
              (state.mergeHead
                ? "worktree has an unfinished merge. Resolve conflicts and commit before retrying."
                : "worktree is dirty. Commit or revert before retrying merge_back."),
            branch: input.branch,
            blocked: true,
            ...state,
          })
        }
      }
      const primaryTip = await verifiedHead(primaryDir, primaryBranch)
      const sourceTip = await verifiedHead(input.worktreeDir, input.branch)
      const internalRuntimeDiffs = await committedInternalRuntimeDiffs(input.worktreeDir, primaryTip, sourceTip)
      if (internalRuntimeDiffs.length > 0) {
        throw new MergeFailedError({
          message:
            `mergeWithMerge(${input.branch}): refusing to merge committed OpenCorvus internal runtime files. ` +
            `.opencorvus/.r/ is host-owned task/session state and cannot be a durable build deliverable. ` +
            `Move the deliverable into a project source/docs path and retry merge_back:\n${internalRuntimeDiffs.join("\n")}`,
          branch: input.branch,
          blocked: true,
        })
      }

      // Step 1 — merge primary into the managed worktree. Fast-forward is
      // allowed when it has no own commits; otherwise a 3-way merge
      // produces a merge commit. Conflicts leave MERGE_HEAD + markers in
      // files; we capture and re-throw without aborting so the in-session
      // agent can reconcile in place. Host-path callers preserve the same
      // worktree for the next physical dispatch.
      if ((await verifiedHead(input.worktreeDir, input.branch)) !== sourceTip)
        throw new MergeFailedError({ message: "Source HEAD changed before merge", branch: input.branch, blocked: true })
      const merged = await mutateGit(["merge", "--no-edit", primaryTip], {
        cwd: input.worktreeDir,
        timeoutProfile: "default",
      }).catch((error) => {
        throw new MergeFailedError({
          message: `mergeWithMerge(${input.branch}): failed to merge ${primaryBranch}: ${String(error)}`,
          branch: input.branch,
          stderr: String(error),
        })
      })
      if (merged.exitCode !== 0) {
        const failure = (detail: string) => {
          const stderr = errorText(merged) || `git merge exited ${merged.exitCode}`
          return new MergeFailedError({
            message: `mergeWithMerge(${input.branch}): ${stderr}\n${detail}`,
            branch: input.branch,
            stderr,
          })
        }
        // MERGE_HEAD identifies the actual integrated tip even if the branch moves during the merge.
        const [mergeHead, conflictList] = await Promise.all([
          runGit(["rev-parse", "--verify", "MERGE_HEAD^{commit}"], { cwd: input.worktreeDir, timeoutProfile: "fast" }),
          runGit(["diff", "--name-only", "--diff-filter=U", "-z"], {
            cwd: input.worktreeDir,
            timeoutProfile: "default",
          }),
        ]).catch((error) => {
          throw failure(String(error))
        })
        const primaryTip = outputText(mergeHead.stdout)
        if (mergeHead.exitCode !== 0 || !GitObjectIDSchema.safeParse(primaryTip).success) {
          throw failure(`Cannot verify MERGE_HEAD: ${errorText(mergeHead)}`)
        }
        if (conflictList.exitCode !== 0) throw failure(`Cannot inspect unmerged paths: ${errorText(conflictList)}`)
        const conflictPaths = conflictList.text().split("\0").filter(Boolean)
        if (!conflictPaths.length) throw failure("Git reported no unmerged paths.")

        throw new MergeConflictError({
          message:
            `mergeWithMerge(${input.branch}): merge of ${primaryBranch} hit conflicts in ` +
            `${conflictPaths.length} file(s); worktree left in MERGING state. ` +
            `Reconcile each path in place, \`git add\`, then \`git commit\` to finalize ` +
            `the merge and retry.`,
          branch: input.branch,
          primaryBranch,
          primaryTip,
          conflictPaths,
        })
      }

      // Step 2 — ff-merge into primary. Must succeed: the managed branch tip
      // now strictly descends primary's tip (either via ff or via merge
      // commit produced in step 1).
      const mergedTip = await verifiedHead(input.worktreeDir, input.branch)
      await checkPrimary()
      if ((await verifiedHead(primaryDir, primaryBranch)) !== primaryTip)
        throw new MergeFailedError({
          message: "Primary HEAD changed before publication",
          branch: input.branch,
          blocked: true,
        })
      const ff = await mutateGit(["merge", "--ff-only", "--no-edit", mergedTip], {
        cwd: primaryDir,
        timeoutProfile: "default",
      })
      if (ff.exitCode !== 0) {
        const stderr = errorText(ff) || "git merge --ff-only failed after successful merge"
        throw new MergeFailedError({
          message: `mergeWithMerge(${input.branch}): post-merge ff-merge failed: ${stderr}`,
          branch: input.branch,
          stderr,
        })
      }

      const primaryHead = await verifiedHead(primaryDir, primaryBranch)
      if (primaryHead !== mergedTip)
        throw new MergeFailedError({
          message: `Published HEAD ${primaryHead} differs from merged commit ${mergedTip}`,
          branch: input.branch,
          blocked: true,
        })
      return { primaryBranch, primaryHead }
    })
  },
)

/**
 * Public merge publication boundary. This is the only merge API callers
 * should use from agent/session paths: every repository condition resolves
 * to a typed outcome, so merge publication cannot crash the session loop.
 * `mergeWithMerge` remains the lower-level implementation that preserves
 * the exact git topology and named errors for focused unit tests.
 */
export async function mergeSafely(input: { branch: string; worktreeDir: string }): Promise<MergeOutcome> {
  try {
    const result = await mergeWithMerge(input)
    return {
      status: "merged",
      primaryBranch: result.primaryBranch,
      primaryHead: result.primaryHead,
    }
  } catch (err) {
    if (MergeConflictError.isInstance(err)) {
      const { branch, primaryBranch, primaryTip, conflictPaths } = err.data
      return {
        status: "conflict",
        branch,
        primaryBranch,
        primaryTip,
        conflictPaths,
        worktreeDir: input.worktreeDir,
      }
    }

    if (MergeFailedError.isInstance(err)) {
      const { message, branch, blocked, stderr, primaryDir, primaryBranch, dirtyPaths, mergeHead } = err.data
      const details = { branch, reason: message, worktreeDir: input.worktreeDir }
      if (!blocked) return { status: "infra_error", ...details, ...(stderr ? { stderr } : {}) }
      return {
        status: "blocked",
        ...details,
        ...(primaryDir && primaryBranch ? { primaryDir, primaryBranch } : {}),
        ...(dirtyPaths ? { dirtyPaths } : {}),
        ...(mergeHead ? { mergeHead } : {}),
      }
    }

    if (NotGitError.isInstance(err)) {
      return {
        status: "infra_error",
        branch: input.branch,
        reason: err.data.message,
        worktreeDir: input.worktreeDir,
      }
    }

    return {
      status: "infra_error",
      branch: input.branch,
      reason: err instanceof Error ? err.message : String(err),
      worktreeDir: input.worktreeDir,
    }
  }
}

export function statusLinesBlockingMerge(statusText: string): string[] {
  return statusText
    .split("\n")
    .map((line) => line.trimEnd())
    .filter(Boolean)
}

async function committedInternalRuntimeDiffs(
  worktreeDir: string,
  primaryBranch: string,
  branch: string,
): Promise<string[]> {
  const result = await runGit(
    ["-c", "core.quotepath=false", "diff", "--name-only", "--no-renames", primaryBranch, branch, "--", "."],
    { cwd: worktreeDir, timeoutProfile: "default" },
  )
  if (result.exitCode !== 0) {
    throw new MergeFailedError({
      message:
        `mergeWithMerge(${branch}): failed to inspect committed OpenCorvus internal runtime files before merge_back. ` +
        (errorText(result) || "git diff returned a non-zero exit code"),
      branch,
    })
  }
  return ProjectRuntimePaths.internalRuntimeRelativePaths(
    outputText(result.stdout)
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  )
}

export async function inspectBlockedMergeWorktree(directory: string) {
  const mergeHeadResult = await runGit(["rev-parse", "--verify", "--quiet", "MERGE_HEAD"], {
    cwd: directory,
    timeoutProfile: "fast",
  })
  requireMergeHeadProbe(mergeHeadResult, directory)
  const mergeHead = mergeHeadResult.exitCode === 0
  const dirtyResult = await gitSourceStatus({
    cwd: directory,
    timeoutProfile: "default",
    abort: ProjectGitLock.currentSignal(),
  })
  requireStatusProbe(dirtyResult, directory)
  const records = dirtyResult.text().split("\0")
  const dirtyPaths: string[] = []
  for (let i = 0; i < records.length; i++) {
    const record = records[i]
    if (!record) continue
    dirtyPaths.push(record.slice(3))
    // Porcelain v1 -z follows a rename/copy with its original, unprefixed pathname.
    if (/[RC]/.test(record.slice(0, 2))) dirtyPaths.push(records[++i]!)
  }
  return { mergeHead, dirtyPaths }
}

function requireMergeHeadProbe(
  result: { exitCode: number; stdout?: Uint8Array; stderr?: Uint8Array },
  directory: string,
) {
  if (result.exitCode === 0 || result.exitCode === 1) return
  throw new Error(
    `Failed to inspect MERGE_HEAD in ${directory}: ${errorText(result) || `git exited ${result.exitCode}`}`,
  )
}

function requireStatusProbe(result: { exitCode: number; stdout?: Uint8Array; stderr?: Uint8Array }, directory: string) {
  if (result.exitCode === 0) return
  throw new Error(
    `Failed to inspect git status in ${directory}: ${errorText(result) || `git exited ${result.exitCode}`}`,
  )
}
