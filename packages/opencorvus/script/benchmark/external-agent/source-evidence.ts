import path from "node:path"
import crypto from "node:crypto"

const SCRIPT_DIRECTORY = import.meta.dir
const REPOSITORY_DIRECTORY = path.resolve(SCRIPT_DIRECTORY, "../../../../..")

export async function readBenchmarkSourceEvidence() {
  if (process.env.OPENCORVUS_AGENT_TRACE_EVENT_MAX_BYTES !== undefined) {
    throw new Error("Formal benchmark runs require the frozen default AgentTrace event byte bound")
  }
  const git = (args: string[]) => {
    const result = Bun.spawnSync(["git", ...args], { cwd: REPOSITORY_DIRECTORY })
    if (result.exitCode !== 0) throw new Error(`Benchmark source identity failed: git ${args.join(" ")}`)
    return result.stdout.toString().trim()
  }
  const commit = git(["rev-parse", "HEAD"])
  const status = git(["status", "--short"])
  // Bind the plan to the immutable tree recorded by the admitted Git commit.
  const tree = git(["rev-parse", commit + "^{tree}"])
  const bundle = crypto.createHash("sha256").update("git-tree\0").update(tree)
  return {
    commit,
    worktree_clean: status.length === 0,
    dirty_paths: status ? status.split(/\r?\n/) : [],
    benchmark_bundle_sha256: bundle.digest("hex"),
  }
}
