import { constants, type Dirent } from "node:fs"
import { lstat, open, readdir, readlink, realpath } from "node:fs/promises"
import path from "node:path"
import { workspaceTreeDigest, type WorkspaceTreeSnapshot } from "@opencorvus-ai/plugin"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"

export const ExecutionCapsuleTreeInspectionConflictError = NamedError.create(
  "ExecutionCapsuleTreeInspectionConflictError",
  z
    .object({
      message: z.string(),
      path: z.string(),
      reason: z.enum([
        "root_identity_changed",
        "directory_identity_changed",
        "file_identity_changed",
        "symlink_identity_changed",
        "path_outside_root",
        "directory_entries_changed",
        "source_enumeration_changed",
      ]),
    })
    .strict(),
)

type StableStat = {
  dev: bigint
  ino: bigint
  mode: bigint
  size: bigint
  mtimeNs: bigint
  ctimeNs: bigint
  isDirectory(): boolean
  isFile(): boolean
  isSymbolicLink(): boolean
}

type StableRoot = {
  path: string
  real: string
  stat: StableStat
}

type ExecutionCapsuleDirectoryEntryIdentity = {
  name: string
  type: "directory" | "file" | "symlink" | "other"
}

export function canonicalPathOrder(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

export function inspectionConflict(
  pathname: string,
  reason: z.infer<typeof ExecutionCapsuleTreeInspectionConflictError.Schema>["data"]["reason"],
): never {
  throw new ExecutionCapsuleTreeInspectionConflictError({
    message: `Execution Capsule tree identity changed while reading ${pathname}.`,
    path: pathname,
    reason,
  })
}

function sameNodeIdentity(left: StableStat, right: StableStat): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.mode === right.mode
}

function sameEntryState(left: StableStat, right: StableStat): boolean {
  return (
    sameNodeIdentity(left, right) &&
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs
  )
}

function directoryEntryIdentity(entry: Dirent): ExecutionCapsuleDirectoryEntryIdentity {
  return {
    name: entry.name,
    type: entry.isDirectory() ? "directory" : entry.isFile() ? "file" : entry.isSymbolicLink() ? "symlink" : "other",
  }
}

function canonicalDirectoryEntries(entries: readonly ExecutionCapsuleDirectoryEntryIdentity[]) {
  return entries.toSorted(
    (left, right) => canonicalPathOrder(left.name, right.name) || canonicalPathOrder(left.type, right.type),
  )
}

export function assertExecutionCapsuleDirectoryEntriesStable(
  pathname: string,
  before: readonly ExecutionCapsuleDirectoryEntryIdentity[],
  after: readonly ExecutionCapsuleDirectoryEntryIdentity[],
): void {
  if (JSON.stringify(canonicalDirectoryEntries(before)) !== JSON.stringify(canonicalDirectoryEntries(after))) {
    inspectionConflict(pathname, "directory_entries_changed")
  }
}

export function pathInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`))
}

export async function stableLstat(
  pathname: string,
  reason: "root_identity_changed" | "directory_identity_changed" | "file_identity_changed" | "symlink_identity_changed",
): Promise<StableStat> {
  try {
    return await lstat(pathname, { bigint: true })
  } catch {
    return inspectionConflict(pathname, reason)
  }
}

async function containedRealPath(root: StableRoot, pathname: string): Promise<string> {
  let resolved: string
  try {
    resolved = await realpath(pathname)
  } catch {
    return inspectionConflict(pathname, "path_outside_root")
  }
  if (!pathInside(root.real, resolved)) inspectionConflict(pathname, "path_outside_root")
  return resolved
}

export async function captureStableRoot(root: string): Promise<StableRoot> {
  const before = await stableLstat(root, "root_identity_changed")
  if (!before.isDirectory() || before.isSymbolicLink()) inspectionConflict(root, "root_identity_changed")
  const resolved = await realpath(root).catch(() => inspectionConflict(root, "root_identity_changed"))
  const after = await stableLstat(root, "root_identity_changed")
  if (!after.isDirectory() || !sameNodeIdentity(before, after)) inspectionConflict(root, "root_identity_changed")
  return { path: root, real: resolved, stat: after }
}

export async function assertRootStable(root: StableRoot): Promise<void> {
  const current = await stableLstat(root.path, "root_identity_changed")
  const resolved = await realpath(root.path).catch(() => inspectionConflict(root.path, "root_identity_changed"))
  if (!current.isDirectory() || !sameNodeIdentity(root.stat, current) || resolved !== root.real) {
    inspectionConflict(root.path, "root_identity_changed")
  }
}

export async function captureDirectory(root: StableRoot, directory: string, expected?: StableStat) {
  const before = expected ?? (await stableLstat(directory, "directory_identity_changed"))
  if (!before.isDirectory() || before.isSymbolicLink()) inspectionConflict(directory, "directory_identity_changed")
  const resolved = await containedRealPath(root, directory)
  const after = await stableLstat(directory, "directory_identity_changed")
  if (!after.isDirectory() || !sameNodeIdentity(before, after)) {
    inspectionConflict(directory, "directory_identity_changed")
  }
  return { real: resolved, stat: after }
}

export async function assertDirectoryStable(root: StableRoot, directory: string, expected: StableStat, expectedReal: string) {
  const current = await stableLstat(directory, "directory_identity_changed")
  const resolved = await containedRealPath(root, directory)
  if (!current.isDirectory() || !sameEntryState(expected, current) || resolved !== expectedReal) {
    inspectionConflict(directory, "directory_identity_changed")
  }
}

export async function readStableFile(root: StableRoot, pathname: string, expected: StableStat): Promise<Buffer> {
  if (!expected.isFile() || expected.isSymbolicLink()) inspectionConflict(pathname, "file_identity_changed")
  const parent = await captureDirectory(root, path.dirname(pathname))
  await containedRealPath(root, pathname)
  const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0
  let handle
  try {
    handle = await open(pathname, constants.O_RDONLY | noFollow)
  } catch {
    return inspectionConflict(pathname, "file_identity_changed")
  }
  let bytes: Buffer
  let openedBefore: StableStat
  let openedAfter: StableStat
  try {
    openedBefore = await handle.stat({ bigint: true })
    if (!openedBefore.isFile() || !sameEntryState(expected, openedBefore)) {
      inspectionConflict(pathname, "file_identity_changed")
    }
    bytes = await handle.readFile()
    openedAfter = await handle.stat({ bigint: true })
    if (!sameEntryState(openedBefore, openedAfter)) inspectionConflict(pathname, "file_identity_changed")
  } finally {
    await handle.close()
  }
  const current = await stableLstat(pathname, "file_identity_changed")
  await containedRealPath(root, pathname)
  await assertDirectoryStable(root, path.dirname(pathname), parent.stat, parent.real)
  if (!current.isFile() || !sameEntryState(openedAfter!, current)) {
    inspectionConflict(pathname, "file_identity_changed")
  }
  return bytes!
}

export async function readStableSymlink(root: StableRoot, pathname: string, expected: StableStat): Promise<Buffer> {
  if (!expected.isSymbolicLink()) inspectionConflict(pathname, "symlink_identity_changed")
  const parent = await captureDirectory(root, path.dirname(pathname))
  let target: Buffer
  try {
    target = await readlink(pathname, { encoding: "buffer" })
  } catch {
    return inspectionConflict(pathname, "symlink_identity_changed")
  }
  const current = await stableLstat(pathname, "symlink_identity_changed")
  await assertDirectoryStable(root, path.dirname(pathname), parent.stat, parent.real)
  if (!current.isSymbolicLink() || !sameEntryState(expected, current)) {
    inspectionConflict(pathname, "symlink_identity_changed")
  }
  return target
}

async function filesystemTreeSnapshot(root: string): Promise<WorkspaceTreeSnapshot> {
  const stableRoot = await captureStableRoot(root)
  const files: WorkspaceTreeSnapshot["files"] = []
  const walk = async (directory: string) => {
    const captured = await captureDirectory(stableRoot, directory)
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch {
      return inspectionConflict(directory, "directory_identity_changed")
    }
    entries.sort((left, right) => canonicalPathOrder(left.name, right.name))
    const initialEntries = entries.map(directoryEntryIdentity)
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name)
      const relative = path.relative(root, absolute).split(path.sep).join("/")
      const current = await stableLstat(absolute, "file_identity_changed")
      if (entry.isDirectory() && !current.isDirectory()) {
        inspectionConflict(absolute, "directory_identity_changed")
      }
      if (entry.isFile() && !current.isFile()) inspectionConflict(absolute, "file_identity_changed")
      if (current.isDirectory()) {
        await walk(absolute)
        continue
      }
      if (!current.isFile() || current.isSymbolicLink()) {
        throw new Error(`Execution Capsule tree contains a non-regular entry: ${relative}`)
      }
      const bytes = await readStableFile(stableRoot, absolute, current)
      files.push({ path: relative, bytes_base64: bytes.toString("base64") })
    }
    let finalEntries
    try {
      finalEntries = await readdir(directory, { withFileTypes: true })
    } catch {
      return inspectionConflict(directory, "directory_identity_changed")
    }
    assertExecutionCapsuleDirectoryEntriesStable(directory, initialEntries, finalEntries.map(directoryEntryIdentity))
    await assertDirectoryStable(stableRoot, directory, captured.stat, captured.real)
  }
  await walk(root)
  await assertRootStable(stableRoot)
  return {
    protocol: "opencorvus/workspace-tree@1",
    files: files.toSorted((left, right) => canonicalPathOrder(left.path, right.path)),
  }
}

export async function executionCapsuleTreeSnapshot(root: string): Promise<WorkspaceTreeSnapshot> {
  return filesystemTreeSnapshot(root)
}

export async function executionCapsuleTreeDigest(root: string) {
  return workspaceTreeDigest(await executionCapsuleTreeSnapshot(root))
}
