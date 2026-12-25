import { createHash } from "node:crypto"
import { constants, type Dirent } from "node:fs"
import { lstat, open, readdir, readlink, realpath } from "node:fs/promises"
import path from "node:path"
import { TaskArtifactRelativePathSchema, type WorkspaceTreeSnapshot } from "@opencorvus-ai/plugin"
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

export type StableStat = {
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

export type StableRoot = {
  path: string
  real: string
  stat: StableStat
}

export type StableTreeEntry = {
  path: string
  kind: "file" | "symlink"
  root: StableRoot
  absolute: string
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

export function sameEntryState(left: StableStat, right: StableStat): boolean {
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

const WORKSPACE_TREE_DIGEST_HEADER = "opencorvus/execution-capsule-tree@1\0"
const STREAM_CHUNK_BYTES = 256 * 1024

export async function streamStableFile(
  root: StableRoot,
  pathname: string,
  expected: StableStat,
  onHeader: (byteLength: number) => void,
  onChunk: (chunk: Uint8Array) => void,
  scratch?: Buffer,
): Promise<void> {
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
  let openedBefore: StableStat
  let openedAfter: StableStat
  const buffer = scratch ?? Buffer.allocUnsafe(STREAM_CHUNK_BYTES)
  try {
    openedBefore = await handle.stat({ bigint: true })
    if (!openedBefore.isFile() || !sameEntryState(expected, openedBefore)) {
      inspectionConflict(pathname, "file_identity_changed")
    }
    const extent = Number(openedBefore.size)
    if (!Number.isSafeInteger(extent)) inspectionConflict(pathname, "file_identity_changed")
    onHeader(extent)
    let position = 0
    while (position < extent) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, extent - position), position)
      if (bytesRead === 0) inspectionConflict(pathname, "file_identity_changed")
      onChunk(bytesRead === buffer.length ? buffer : buffer.subarray(0, bytesRead))
      position += bytesRead
    }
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
}

export async function streamWorkspaceTreeDigest(entries: readonly StableTreeEntry[]): Promise<string> {
  const sorted = entries.toSorted((left, right) => canonicalPathOrder(left.path, right.path))
  const seen = new Set<string>()
  for (const entry of sorted) {
    TaskArtifactRelativePathSchema.parse(entry.path)
    if (seen.has(entry.path)) throw new Error(`Execution Capsule tree contains a duplicate path: ${entry.path}`)
    seen.add(entry.path)
  }
  const digest = createHash("sha256")
  digest.update(WORKSPACE_TREE_DIGEST_HEADER, "utf8")
  const scratch = Buffer.allocUnsafe(STREAM_CHUNK_BYTES)
  for (const entry of sorted) {
    if (entry.kind === "symlink") {
      const target = await readStableSymlink(entry.root, entry.absolute, entry.stat)
      digest.update(`${Buffer.byteLength(entry.path)}:${entry.path}:${target.byteLength}:`, "utf8")
      digest.update(target)
      continue
    }
    await streamStableFile(
      entry.root,
      entry.absolute,
      entry.stat,
      (byteLength) => digest.update(`${Buffer.byteLength(entry.path)}:${entry.path}:${byteLength}:`, "utf8"),
      (chunk) => digest.update(chunk),
      scratch,
    )
  }
  return digest.digest("hex")
}

async function filesystemTreeEntries(root: string): Promise<{ stableRoot: StableRoot; entries: StableTreeEntry[] }> {
  const stableRoot = await captureStableRoot(root)
  const entriesList: StableTreeEntry[] = []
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
      entriesList.push({ path: relative, kind: "file", root: stableRoot, absolute, stat: current })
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
  return { stableRoot, entries: entriesList }
}

export async function executionCapsuleTreeSnapshot(root: string): Promise<WorkspaceTreeSnapshot> {
  return filesystemTreeSnapshot(root)
}

export async function executionCapsuleTreeDigest(root: string) {
  const { stableRoot, entries } = await filesystemTreeEntries(root)
  const digest = await streamWorkspaceTreeDigest(entries)
  await assertRootStable(stableRoot)
  return digest
}
