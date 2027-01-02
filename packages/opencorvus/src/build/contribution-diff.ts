import fs from "node:fs/promises"
import { Global } from "@/global"
import path from "node:path"
import { hostGit as runGit } from "@/util/git"
import { inspectGitBlobs, parseTreeDiff, treeDiffArgs, type GitTreeEntry } from "@/util/git-tree"
import { stageGitSourceEntries } from "@/util/git-source-stage"
import { taskCheckpointExcludes } from "@/snapshot/excludes"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { gitCeilingEnvForWorktree } from "@/worktree/git-ceiling"
import { Identifier } from "@/id/id"
import { BuildFileObservation, type BuildFileObservation as BuildFileObservationData } from "@/snapshot/types"
import { buildObservationRefName, deleteBuildObservationRefs } from "@/engine/build-observation-ref"

// ---------------------------------------------------------------------------
// Diff collection
// ---------------------------------------------------------------------------

export interface ExecutionContributionRefs {
  contributionCommitRef: string
  diffBaseRef: string
  diffHeadRef: string
}

/**
 * Collect per-file diffs for one physical Build execution contribution.
 *
 * When merge_back reconciles a stale Task Session branch with an already-advanced
 * primary branch, git produces a merge commit whose second parent is the
 * primary tip that was merged in. Auditing `baseRef..HEAD` after that point
 * falsely attributes unrelated files to this Build Session. The correct
 * collaboration boundary is the contribution this execution adds on top of that
 * merged primary tip: `HEAD^2..HEAD` for merge commits produced by
 * Worktree.mergeSafely, and `baseRef..HEAD` when no integration merge was
 * needed.
 */
export async function collectBuildContributionDiffs(
  worktreeDir: string,
  baseRef: string,
): Promise<BuildFileObservationData[]> {
  const refs = await resolveExecutionContributionRefs(worktreeDir, baseRef)
  const observationID = Identifier.ascending("artifact")
  const terminalTree = await pinBuildObservationTree({
    worktreeDir,
    refName: buildObservationRefName(observationID, "head"),
  })
  try {
    return await collectExecutionDiffs(worktreeDir, refs.diffBaseRef, terminalTree)
  } finally {
    await deleteBuildObservationRefs({ worktreeDir, observationIDs: [observationID] })
  }
}

function requireExecutionContributionGitSuccess(
  result: { exitCode: number; stderr: Buffer },
  args: string[],
  worktreeDir: string,
): void {
  if (result.exitCode === 0) return
  const details = result.stderr.toString().trim()
  throw new Error(
    `git ${args.join(" ")} failed with exit code ${result.exitCode} in ${worktreeDir}${details ? `\n${details}` : ""}`,
  )
}

export async function resolveRequiredGitHead(worktreeDir: string, env?: Record<string, string>): Promise<string> {
  const args = ["rev-parse", "--verify", "HEAD"]
  const result = await runGit(args, { cwd: worktreeDir, env, timeoutProfile: "fast" })
  requireExecutionContributionGitSuccess(result, args, worktreeDir)
  const head = result.text().trim()
  if (!head) throw new Error(`git ${args.join(" ")} returned empty output in ${worktreeDir}`)
  return head
}

export async function resolveExecutionContributionRefs(
  worktreeDir: string,
  baseRef: string,
): Promise<ExecutionContributionRefs> {
  const env = gitCeilingEnvForWorktree(worktreeDir)
  const diffHeadRef = await resolveRequiredGitHead(worktreeDir, env)
  const parentsArgs = ["show", "--no-patch", "--pretty=%P", "HEAD"]
  const parentsResult = await runGit(parentsArgs, {
    cwd: worktreeDir,
    env,
    timeoutProfile: "fast",
  })
  requireExecutionContributionGitSuccess(parentsResult, parentsArgs, worktreeDir)
  const parentsRaw = parentsResult.text().trim()
  const parents = parentsRaw.split(/\s+/).filter(Boolean)
  if (parents.length >= 2) {
    return {
      contributionCommitRef: parents[0]!,
      diffBaseRef: parents[1]!,
      diffHeadRef,
    }
  }
  return {
    contributionCommitRef: diffHeadRef,
    diffBaseRef: baseRef,
    diffHeadRef,
  }
}

/**
 * Pin the worktree source tree in the repository object database without
 * touching the user's index or branch. The private ref keeps every observed
 * blob reachable for later exact-file reads.
 */
export async function captureBuildObservation(input: {
  worktreeDir: string
  refName: string
  requireCommit?: boolean
}): Promise<{ tree: string; head: string | null }> {
  const tempRoot = await Global.createTemporaryDirectory("build-observation-")
  const indexFile = path.join(tempRoot, "index")
  const env = {
    ...gitCeilingEnvForWorktree(input.worktreeDir),
    GIT_INDEX_FILE: indexFile,
  }
  try {
    const head = input.requireCommit
      ? await resolveRequiredGitHead(input.worktreeDir, env)
      : await observationHead(input.worktreeDir, env)
    const seed = head === null ? ["read-tree", "--empty"] : ["read-tree", head]
    requireExecutionContributionGitSuccess(
      await runGit(seed, { cwd: input.worktreeDir, env, timeoutProfile: "default" }),
      seed,
      input.worktreeDir,
    )
    // Git accepts one lowest-priority excludes file. Preserve the user's
    // rules (including negations) after the generated-file defaults.
    const configArgs = [
      "config",
      "--path",
      "--default",
      process.env.XDG_CONFIG_HOME ? path.join(process.env.XDG_CONFIG_HOME, "git", "ignore") : "~/.config/git/ignore",
      "--get",
      "core.excludesFile",
    ]
    const config = await runGit(configArgs, { cwd: input.worktreeDir, env, timeoutProfile: "fast" })
    requireExecutionContributionGitSuccess(config, configArgs, input.worktreeDir)
    const source = config.text().replace(/\r?\n$/, "")
    const rules = source
      ? await fs.readFile(path.resolve(input.worktreeDir, source)).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return Buffer.alloc(0)
          throw error
        })
      : Buffer.alloc(0)
    const excludes = path.join(tempRoot, "excludes")
    await fs.writeFile(excludes, Buffer.concat([Buffer.from(taskCheckpointExcludes), rules]))
    await stageGitSourceEntries({
      cwd: input.worktreeDir,
      env,
      timeoutProfile: "default",
      prefix: ["-c", `core.excludesFile=${excludes}`, "-c", "core.safecrlf=false", "-c", "advice.addIgnoredFile=false"],
    })
    for (const args of [
      [
        "rm",
        "-r",
        "--cached",
        "--quiet",
        "--ignore-unmatch",
        "--",
        ".opencorvus-meta.json",
        ".opencorvus/.r",
        ".opencorvus/runtime",
        ".opencorvus/worktrees",
        ".opencorvus-worktrees",
      ],
    ]) {
      const result = await runGit(args, {
        cwd: input.worktreeDir,
        env,
        timeoutProfile: "default",
      })
      requireExecutionContributionGitSuccess(result, args, input.worktreeDir)
    }
    const writeTreeArgs = ["write-tree"]
    const writeTree = await runGit(writeTreeArgs, {
      cwd: input.worktreeDir,
      env,
      timeoutProfile: "default",
    })
    requireExecutionContributionGitSuccess(writeTree, writeTreeArgs, input.worktreeDir)
    const tree = writeTree.text().trim()
    if (!/^[0-9a-f]{40,64}$/.test(tree)) {
      throw new Error(`git write-tree returned invalid object identity ${JSON.stringify(tree)} in ${input.worktreeDir}`)
    }
    const updateRefArgs = ["update-ref", input.refName, tree]
    const updateRef = await runGit(updateRefArgs, {
      cwd: input.worktreeDir,
      env: gitCeilingEnvForWorktree(input.worktreeDir),
      timeoutProfile: "default",
    })
    requireExecutionContributionGitSuccess(updateRef, updateRefArgs, input.worktreeDir)
    return { tree, head }
  } finally {
    await fs.rm(tempRoot, { recursive: true })
  }
}

// Ask Git for branch identity only, with the observation's private index.
// Only the explicit porcelain marker authorizes an empty initial tree.
async function observationHead(worktreeDir: string, env: Record<string, string>) {
  const args = [
    "--no-optional-locks", "status", "--porcelain=v2", "--branch", "--no-ahead-behind",
    "--untracked-files=no", "--ignore-submodules=all", "--", ":(exclude)**",
  ]
  const result = await runGit(args, { cwd: worktreeDir, env, timeoutProfile: "fast" })
  requireExecutionContributionGitSuccess(result, args, worktreeDir)
  const prefix = "# branch.oid "
  const oid = result.text().split(/\r?\n/).find((line) => line.startsWith(prefix))?.slice(prefix.length)
  if (oid === "(initial)") return null
  if (!oid || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(oid)) {
    throw new Error(`Git did not identify the current commit in ${worktreeDir}`)
  }
  return oid
}

export async function pinBuildObservationTree(input: { worktreeDir: string; refName: string }): Promise<string> {
  return (await captureBuildObservation(input)).tree
}

/**
 * Collect per-file diffs between the contribution base and the terminal execution
 * worktree.
 *
 * The terminal worktree, rather than only `HEAD`, is the observed delivery
 * surface. A worker can leave a tracked modification after its latest commit;
 * Review already sees that structured Tool/Patch row, so omitting it here
 * would leave the canonical full-body artifact incomplete. Untracked files are
 * part of the same isolated execution observation.
 *
 * Returns compact immutable Git object identities and statistics. The Build
 * Host observation never materializes file bodies; selected-file readers use
 * the exact object identities on demand.
 *
 * Filters out worktree scratch (`.opencorvus/`) so the panel doesn't list
 * worktree-internal files like ownership markers.
 */
export async function collectExecutionDiffs(
  worktreeDir: string,
  baseRef: string,
  terminalRef: string,
): Promise<BuildFileObservationData[]> {
  const env = gitCeilingEnvForWorktree(worktreeDir)
  const args = treeDiffArgs(baseRef, terminalRef)
  const result = await runGit(args, { cwd: worktreeDir, env, timeoutProfile: "default" })
  requireExecutionContributionGitSuccess(result, args, worktreeDir)
  const rows = parseTreeDiff(result.text()).filter(
    (row) => !ProjectRuntimePaths.isInternalRuntimeRelativePath(row.file),
  )
  const blobs = await inspectGitBlobs({ cwd: worktreeDir, env, changes: rows })
  const metadata = (side?: GitTreeEntry) => (side ? { oid: side.id, bytes: blobs.get(side.id)!.size } : null)
  return rows
    .sort((a, b) => a.file.localeCompare(b.file))
    .map((row) =>
      BuildFileObservation.parse({
        file: row.file,
        additions: row.additions,
        deletions: row.deletions,
        status: row.status,
        is_binary: row.binary,
        before: metadata(row.before),
        after: metadata(row.after),
      }),
    )
}
