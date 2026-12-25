import { realpath } from "node:fs/promises"
import path from "node:path"
import { type WorkspaceTreeSnapshot } from "@opencorvus-ai/plugin"
import { EngineGitProcess } from "@/engine/git-process"
import { joinAll, mapBounded } from "@/util/queue"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import {
  canonicalPathOrder,
  inspectionConflict,
  pathInside,
  stableLstat,
  sameEntryState,
  captureStableRoot,
  assertRootStable,
  captureDirectory,
  assertDirectoryStable,
  readStableFile,
  readStableSymlink,
  streamWorkspaceTreeDigest,
  type StableTreeEntry,
} from "./filesystem-tree"
export {
  ExecutionCapsuleTreeInspectionConflictError,
  assertExecutionCapsuleDirectoryEntriesStable,
  executionCapsuleTreeSnapshot,
  executionCapsuleTreeDigest,
} from "./filesystem-tree"

function sourcePaths(paths: string[]): string[] {
  return paths.filter(ProjectRuntimePaths.isSourceEnumerationAllowed).toSorted()
}

async function sameFilesystemPath(left: string, right: string): Promise<boolean> {
  try {
    const [resolvedLeft, resolvedRight] = await joinAll([realpath(left), realpath(right)])
    return process.platform === "win32"
      ? resolvedLeft.toLocaleLowerCase("en-US") === resolvedRight.toLocaleLowerCase("en-US")
      : resolvedLeft === resolvedRight
  } catch {
    return false
  }
}

export function assertExecutionCapsuleSourceEnumerationStable(
  pathname: string,
  before: readonly string[],
  after: readonly string[],
): void {
  if (JSON.stringify(before) !== JSON.stringify(after)) inspectionConflict(pathname, "source_enumeration_changed")
}

const SOURCE_READ_CONCURRENCY = 16

async function selectedTreeSnapshot(
  root: string,
  relativePaths: readonly string[],
  prefix = "",
): Promise<WorkspaceTreeSnapshot> {
  const stableRoot = await captureStableRoot(root)
  const files: WorkspaceTreeSnapshot["files"] = []
  // A nested repository occupies its parent's slot, including its own reads.
  await mapBounded(relativePaths, prefix ? 1 : SOURCE_READ_CONCURRENCY, async relativePath => {
    const absolute = path.join(root, ...relativePath.split("/"))
    if (!pathInside(path.resolve(root), path.resolve(absolute))) inspectionConflict(absolute, "path_outside_root")
    const stat = await stableLstat(absolute, "file_identity_changed")
    const projectedPath = prefix ? `${prefix}/${relativePath}` : relativePath
    if (stat.isSymbolicLink()) {
      const target = await readStableSymlink(stableRoot, absolute, stat)
      files.push({ path: projectedPath, bytes_base64: target.toString("base64") })
      return
    }
    if (stat.isDirectory()) {
      const captured = await captureDirectory(stableRoot, absolute, stat)
      const topLevel = await EngineGitProcess.topLevel(absolute)
      if (topLevel.exitCode !== 0 || !(await sameFilesystemPath(topLevel.text().trim(), absolute))) {
        await assertDirectoryStable(stableRoot, absolute, captured.stat, captured.real)
        return
      }
      const listed = await EngineGitProcess.sourceSnapshotPaths(absolute)
      const initialSourcePaths = sourcePaths(listed)
      const nested = await selectedTreeSnapshot(absolute, initialSourcePaths, projectedPath)
      const finalTopLevel = await EngineGitProcess.topLevel(absolute)
      const finalListed = await EngineGitProcess.sourceSnapshotPaths(absolute)
      if (finalTopLevel.exitCode !== 0 || !(await sameFilesystemPath(finalTopLevel.text().trim(), absolute))) {
        inspectionConflict(absolute, "source_enumeration_changed")
      }
      assertExecutionCapsuleSourceEnumerationStable(absolute, initialSourcePaths, sourcePaths(finalListed))
      await assertDirectoryStable(stableRoot, absolute, captured.stat, captured.real)
      files.push(...nested.files)
      return
    }
    if (!stat.isFile()) throw new Error(`Execution Capsule tree contains a non-regular entry: ${relativePath}`)
    const bytes = await readStableFile(stableRoot, absolute, stat)
    files.push({ path: projectedPath, bytes_base64: bytes.toString("base64") })
  })
  await assertRootStable(stableRoot)
  return {
    protocol: "opencorvus/workspace-tree@1",
    files: files.toSorted((left, right) => canonicalPathOrder(left.path, right.path)),
  }
}

export async function executionCapsuleSourceTreeSnapshot(root: string): Promise<WorkspaceTreeSnapshot> {
  const stableRoot = await captureStableRoot(root)
  const listed = await EngineGitProcess.sourceSnapshotPaths(root)
  await assertRootStable(stableRoot)
  const initialSourcePaths = sourcePaths(listed)
  const snapshot = await selectedTreeSnapshot(root, initialSourcePaths)
  const finalListed = await EngineGitProcess.sourceSnapshotPaths(root)
  await assertRootStable(stableRoot)
  assertExecutionCapsuleSourceEnumerationStable(root, initialSourcePaths, sourcePaths(finalListed))
  return snapshot
}

async function selectedTreeEntries(
  root: string,
  relativePaths: readonly string[],
  prefix = "",
): Promise<StableTreeEntry[]> {
  const stableRoot = await captureStableRoot(root)
  const entries: StableTreeEntry[] = []
  await mapBounded(relativePaths, prefix ? 1 : SOURCE_READ_CONCURRENCY, async relativePath => {
    const absolute = path.join(root, ...relativePath.split("/"))
    if (!pathInside(path.resolve(root), path.resolve(absolute))) inspectionConflict(absolute, "path_outside_root")
    const stat = await stableLstat(absolute, "file_identity_changed")
    const projectedPath = prefix ? `${prefix}/${relativePath}` : relativePath
    if (stat.isSymbolicLink()) {
      entries.push({ path: projectedPath, kind: "symlink", root: stableRoot, absolute, stat })
      return
    }
    if (stat.isDirectory()) {
      const captured = await captureDirectory(stableRoot, absolute, stat)
      const topLevel = await EngineGitProcess.topLevel(absolute)
      if (topLevel.exitCode !== 0 || !(await sameFilesystemPath(topLevel.text().trim(), absolute))) {
        await assertDirectoryStable(stableRoot, absolute, captured.stat, captured.real)
        return
      }
      const listed = await EngineGitProcess.sourceSnapshotPaths(absolute)
      const initialSourcePaths = sourcePaths(listed)
      const nested = await selectedTreeEntries(absolute, initialSourcePaths, projectedPath)
      const finalTopLevel = await EngineGitProcess.topLevel(absolute)
      const finalListed = await EngineGitProcess.sourceSnapshotPaths(absolute)
      if (finalTopLevel.exitCode !== 0 || !(await sameFilesystemPath(finalTopLevel.text().trim(), absolute))) {
        inspectionConflict(absolute, "source_enumeration_changed")
      }
      assertExecutionCapsuleSourceEnumerationStable(absolute, initialSourcePaths, sourcePaths(finalListed))
      await assertDirectoryStable(stableRoot, absolute, captured.stat, captured.real)
      entries.push(...nested)
      return
    }
    if (!stat.isFile()) throw new Error(`Execution Capsule tree contains a non-regular entry: ${relativePath}`)
    entries.push({ path: projectedPath, kind: "file", root: stableRoot, absolute, stat })
  })
  await assertRootStable(stableRoot)
  return entries
}

export async function executionCapsuleSourceTreeDigest(root: string) {
  const stableRoot = await captureStableRoot(root)
  const listed = await EngineGitProcess.sourceSnapshotPaths(root)
  await assertRootStable(stableRoot)
  const initialSourcePaths = sourcePaths(listed)
  const entries = await selectedTreeEntries(root, initialSourcePaths)
  const digest = await streamWorkspaceTreeDigest(entries)
  const finalListed = await EngineGitProcess.sourceSnapshotPaths(root)
  await assertRootStable(stableRoot)
  assertExecutionCapsuleSourceEnumerationStable(root, initialSourcePaths, sourcePaths(finalListed))
  // A writer can replace an early entry while later files are streaming
  // without changing the enumerated paths. Recheck the captured identities.
  await mapBounded(entries, SOURCE_READ_CONCURRENCY, async entry => {
    const current = await stableLstat(entry.absolute, "file_identity_changed")
    if (!sameEntryState(entry.stat, current)) inspectionConflict(entry.absolute, "file_identity_changed")
  })
  await assertRootStable(stableRoot)
  return digest
}
