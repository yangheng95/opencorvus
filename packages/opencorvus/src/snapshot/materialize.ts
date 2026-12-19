import path from "node:path"
import os from "node:os"
import fs from "node:fs/promises"
import { hostGit } from "@/util/git"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { ProjectInstanceContext } from "@/project/instance-context"
import { RsiDomainError } from "@/rsi/types"

export interface FrozenWorkspace {
  projectID: string
  snapshotTreeOID: string
  sourceOccurrenceID: string
  capturedAt: number
  runtimeProfileID: string
  dependencyLockRefs: readonly string[]
  artifactRefs: readonly string[]
}
export interface ReplayWorkspace {
  root: string
  runID: string
  snapshot: FrozenWorkspace
  finish(): Promise<{ finalWorkspaceTreeOID: string; diff: string }>
  artifactDiff(finalTree:string): Promise<string>
  dispose(): Promise<void>
}
export function runtimeProfileID() {
  return [process.platform, process.arch, process.version].join("/")
}
async function git(cwd: string, args: string[], abort?: AbortSignal, env?: Record<string, string>) {
  const result = await hostGit(args, { cwd, env, abort })
  if (result.exitCode !== 0) throw new RsiDomainError("workspace_unreproducible")
  return result.text().trimEnd()
}
export async function freezeTree(tree: string, sourceOccurrenceID: string): Promise<FrozenWorkspace> {
  const { project } = ProjectInstanceContext.use()
  const store = ProjectRuntimePaths.snapshotCacheRoot(project.worktree, project.id)
  const files = await git(store, ["ls-tree", "-r", "--name-only", tree])
  const ref = "refs/rsi/snapshots/" + tree
  await git(store, ["update-ref", ref, tree])
  return {
    projectID: project.id,
    snapshotTreeOID: tree,
    sourceOccurrenceID,
    capturedAt: Date.now(),
    runtimeProfileID: runtimeProfileID(),
    dependencyLockRefs: files
      .split("\n")
      .filter((f) => /(^|\/)([^/]+\.lock|package-lock.json|pnpm-lock.yaml|go.sum)$/.test(f)),
    artifactRefs: [ref],
  }
}
export async function materialize(
  snapshot: FrozenWorkspace,
  runID: string,
  signal: AbortSignal,
): Promise<ReplayWorkspace> {
  signal.throwIfAborted()
  const { project } = ProjectInstanceContext.use()
  const oid = snapshot.snapshotTreeOID
  if (
    snapshot.projectID !== project.id ||
    snapshot.runtimeProfileID !== runtimeProfileID() ||
    !/^[0-9a-f]{40}$/.test(oid)
  )
    throw new RsiDomainError("workspace_unreproducible")
  const store = ProjectRuntimePaths.snapshotCacheRoot(project.worktree, project.id)
  if ((await git(store, ["rev-parse", "--verify", "refs/rsi/snapshots/" + oid], signal)) !== oid)
    throw new RsiDomainError("workspace_unreproducible")
  if(!/^[a-zA-Z0-9_-]+$/.test(runID)) throw new RsiDomainError("invalid_request")
  const prefix="oc-replay-"+runID+"-"
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),prefix))
  const root = path.join(temp, "workspace")
  const dispose = () => fs.rm(temp, { recursive: true, force: true, maxRetries: 3 })
  try {
    await fs.mkdir(root)
    // A private index is essential. The snapshot store's live index belongs to production.
    const env = { GIT_INDEX_FILE: path.join(temp, "index"), GIT_DIR: store, GIT_WORK_TREE: root }
    const run = (args: string[]) => git(root, args, signal, env)
    if (/^(120000|160000) /m.test(await run(["ls-tree", "-r", oid])))
      throw new RsiDomainError("workspace_unreproducible")
    await run(["read-tree", oid])
    await run(["checkout-index", "--all"])
    await git(root, ["init", "-q"], signal)
    for (const lock of snapshot.dependencyLockRefs) await fs.access(path.join(root, lock))
    return {
      root,
      runID,
      snapshot,
      dispose,
      artifactDiff: (tree) => run(["diff","--no-ext-diff","--no-textconv","--patch",oid,tree]),
      async finish() {
        await run(["add", "-A", "--", "."])
        const finalWorkspaceTreeOID = await run(["write-tree"])
        await run(["update-ref", "refs/rsi/results/" + finalWorkspaceTreeOID, finalWorkspaceTreeOID])
        const diff = await run(["diff", "--no-ext-diff", "--no-textconv", "--name-status", oid, finalWorkspaceTreeOID])
        return { finalWorkspaceTreeOID, diff }
      },
    }
  } catch (e) {
    await dispose()
    signal.throwIfAborted()
    throw new RsiDomainError("workspace_unreproducible", {}, String(e))
  }
}
