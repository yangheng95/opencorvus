import path from "node:path"
import fs from "node:fs/promises"
import { type TaskArtifactReadAuthority, type TaskArtifactSnapshotRecord } from "./contracts"
import {
  type TaskArtifactSnapshotIdentity,
  type TaskArtifactSnapshotManifest,
  TaskArtifactSnapshotIdentitySchema,
  type TaskArtifactResourceSetLocator,
  type TaskArtifactRef,
  TaskArtifactResourceSetLocatorSchema,
  TaskArtifactRefSchema,
} from "@opencorvus-ai/plugin/task-artifact"
import {
  verifySnapshotManifestAtRoot,
  inventoryTree,
  listCommittedSnapshotRecordsUnlocked,
  assertArtifactRef,
} from "./snapshot-catalog"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Lock } from "@/util/lock"
import { mapBounded } from "@/util/queue"
import { catalogLockKey, deepFreeze, sameFileIdentity, sha256 } from "./filesystem"
import { assertTaskArtifactReadAuthority, taskArtifactResourceSetRefs } from "./authority"
import { type BigIntStats } from "node:fs"
import {
  type ResourceWindow,
  readRegularFile,
  verifyRegularFileDigest,
  BATCH_VERIFY_CONCURRENCY,
  STREAM_DIGEST_CHUNK_BYTES,
} from "./verified-window"

export async function verifySnapshotAtRoot(
  scope: TaskArtifactReadAuthority,
  identityInput: TaskArtifactSnapshotIdentity,
  root: string,
  validateScope: () => void,
): Promise<{ root: string; manifest: TaskArtifactSnapshotManifest; manifestBytes: Uint8Array }> {
  const verified = await verifySnapshotManifestAtRoot(scope, identityInput, root, validateScope)
  const identity = TaskArtifactSnapshotIdentitySchema.parse(identityInput)
  const { manifest } = verified
  const trees = Object.keys(manifest.trees)
  for (const tree of trees) {
    const actual = await inventoryTree(
      path.join(root, tree),
      `TaskArtifactStore snapshot ${identity.snapshot_id}/${tree}`,
    )
    const expected = manifest.trees[tree]!.files
    if (
      actual.length !== expected.length ||
      actual.some((file, index) => {
        const declared = expected[index]!
        return file.path !== declared.path || file.bytes !== declared.bytes || file.sha256 !== declared.sha256
      })
    ) {
      throw new Error(`TaskArtifactStore: snapshot inventory mismatch for tree ${tree}`)
    }
  }
  validateScope()
  return verified
}

export async function verifyCommittedSnapshot(
  scope: TaskArtifactReadAuthority,
  identity: TaskArtifactSnapshotIdentity,
  validateScope: () => void,
): Promise<{ root: string; manifest: TaskArtifactSnapshotManifest; manifestBytes: Uint8Array }> {
  return verifySnapshotAtRoot(
    scope,
    identity,
    ProjectRuntimePaths.taskArtifactSnapshotRoot(scope.projectDirectory, scope.taskID, identity.snapshot_id),
    validateScope,
  )
}

/** The canonical manifest is the commit point. Never rename a directory tree:
 * Windows cannot move it while a development server watches a child directory.
 * Both writers use this one publication protocol, including idempotent output. */
async function verifyCommittedSnapshotManifest(
  scope: TaskArtifactReadAuthority,
  identity: TaskArtifactSnapshotIdentity,
  validateScope: () => void,
): Promise<{ root: string; manifest: TaskArtifactSnapshotManifest; manifestBytes: Uint8Array }> {
  return verifySnapshotManifestAtRoot(
    scope,
    identity,
    ProjectRuntimePaths.taskArtifactSnapshotRoot(scope.projectDirectory, scope.taskID, identity.snapshot_id),
    validateScope,
  )
}

export async function listTaskArtifactSnapshots(
  scope: TaskArtifactReadAuthority,
): Promise<readonly TaskArtifactSnapshotRecord[]> {
  const lock = await Lock.read(catalogLockKey(scope))
  try {
    return await listCommittedSnapshotRecordsUnlocked(scope)
  } finally {
    lock[Symbol.dispose]()
  }
}

/** Holds the immutable Task Artifact catalog read lock while a consumer
 * captures correlated authoritative facts from another single-source store. */
export async function withTaskArtifactSnapshotCatalog<T>(
  scope: TaskArtifactReadAuthority,
  callback: (records: readonly TaskArtifactSnapshotRecord[]) => T & { readonly then?: never },
): Promise<T> {
  const lock = await Lock.read(catalogLockKey(scope))
  try {
    return callback(await listCommittedSnapshotRecordsUnlocked(scope))
  } finally {
    lock[Symbol.dispose]()
  }
}

export async function readTaskArtifactSnapshotManifest(
  input: TaskArtifactReadAuthority & { snapshot: TaskArtifactSnapshotIdentity },
): Promise<TaskArtifactSnapshotRecord> {
  const lock = await Lock.read(catalogLockKey(input))
  try {
    const verified = await verifyCommittedSnapshotManifest(input, input.snapshot, () =>
      assertTaskArtifactReadAuthority(input),
    )
    return Object.freeze({
      identity: deepFreeze(input.snapshot) as TaskArtifactSnapshotIdentity,
      manifest: verified.manifest,
      manifestBytes: verified.manifestBytes,
    })
  } finally {
    lock[Symbol.dispose]()
  }
}

export async function readTaskArtifactResourceSet(
  input: TaskArtifactReadAuthority & { resourceSet: TaskArtifactResourceSetLocator },
): Promise<readonly TaskArtifactRef[]> {
  const locator = TaskArtifactResourceSetLocatorSchema.parse(input.resourceSet)
  const record = await readTaskArtifactSnapshotManifest({ ...input, snapshot: locator.snapshot })
  return taskArtifactResourceSetRefs(record, locator)
}

type VerifiedDirectory = Readonly<{
  path: string
  identity: BigIntStats
}>

async function verifiedArtifactParentDirectories(root: string, tree: string, artifactPath: string) {
  const relativeDirectories = [tree, ...artifactPath.split("/").slice(0, -1)]
  const directories: VerifiedDirectory[] = []
  let current = root
  for (const segment of relativeDirectories) {
    current = path.join(current, segment)
    const identity = await fs.lstat(current, { bigint: true })
    if (!identity.isDirectory() || identity.isSymbolicLink()) {
      throw new Error(`TaskArtifactStore: artifact parent must be a real directory at ${current}`)
    }
    directories.push(Object.freeze({ path: current, identity }))
  }
  return directories
}

async function revalidateArtifactParentDirectories(directories: readonly VerifiedDirectory[]) {
  for (const directory of directories) {
    const current = await fs.lstat(directory.path, { bigint: true })
    if (!current.isDirectory() || current.isSymbolicLink() || !sameFileIdentity(directory.identity, current)) {
      throw new Error(`TaskArtifactStore: artifact parent changed during read at ${directory.path}`)
    }
  }
}

export async function readVerifiedTaskArtifactRef(
  scope: TaskArtifactReadAuthority,
  refInput: TaskArtifactRef,
  validateScope: () => void,
  window?: ResourceWindow,
) {
  const ref = TaskArtifactRefSchema.parse(refInput)
  const before = await verifyCommittedSnapshotManifest(scope, ref.snapshot, validateScope)
  assertArtifactRef(before.manifest, ref)
  const parentDirectories = await verifiedArtifactParentDirectories(before.root, ref.tree, ref.path)
  const bytes = await readRegularFile(
    path.join(before.root, ref.tree, ...ref.path.split("/")),
    "TaskArtifactStore artifact",
    window && { ...window, size: ref.bytes, digest: ref.sha256 },
  )
  await revalidateArtifactParentDirectories(parentDirectories)
  if (!window && (bytes.byteLength !== ref.bytes || sha256(bytes) !== ref.sha256)) {
    throw new Error("TaskArtifactStore: artifact bytes do not match ref")
  }
  const after = await verifyCommittedSnapshotManifest(scope, ref.snapshot, validateScope)
  assertArtifactRef(after.manifest, ref)
  return { bytes, sha256: ref.sha256 }
}

export async function readTaskArtifactRef(input: TaskArtifactReadAuthority & { ref: TaskArtifactRef }) {
  return (await readTaskArtifactContent(input)).bytes
}

/** The digest always identifies the complete immutable resource, even for a verified window. */
export async function readTaskArtifactContent(
  input: TaskArtifactReadAuthority & { ref: TaskArtifactRef; window?: ResourceWindow },
) {
  const lock = await Lock.read(catalogLockKey(input))
  try {
    return await readVerifiedTaskArtifactRef(
      input,
      input.ref,
      () => assertTaskArtifactReadAuthority(input),
      input.window,
    )
  } finally {
    lock[Symbol.dispose]()
  }
}

async function verifySingleTaskArtifactRefUnlocked(
  scope: TaskArtifactReadAuthority,
  refInput: TaskArtifactRef,
  validateScope: () => void,
): Promise<void> {
  const ref = TaskArtifactRefSchema.parse(refInput)
  const before = await verifyCommittedSnapshotManifest(scope, ref.snapshot, validateScope)
  assertArtifactRef(before.manifest, ref)
  const parentDirectories = await verifiedArtifactParentDirectories(before.root, ref.tree, ref.path)
  await verifyRegularFileDigest(
    path.join(before.root, ref.tree, ...ref.path.split("/")),
    ref.bytes,
    ref.sha256,
    "TaskArtifactStore artifact",
  )
  await revalidateArtifactParentDirectories(parentDirectories)
  const after = await verifyCommittedSnapshotManifest(scope, ref.snapshot, validateScope)
  assertArtifactRef(after.manifest, ref)
}

export async function verifyTaskArtifactRef(
  input: TaskArtifactReadAuthority & { ref: TaskArtifactRef },
): Promise<void> {
  const lock = await Lock.read(catalogLockKey(input))
  try {
    await verifySingleTaskArtifactRefUnlocked(input, input.ref, () => assertTaskArtifactReadAuthority(input))
  } finally {
    lock[Symbol.dispose]()
  }
}

async function verifyTaskArtifactRefsBatchUnlocked<T>(
  scope: TaskArtifactReadAuthority,
  items: readonly T[],
  selectRef: (item: T) => TaskArtifactRef,
  validateScope: () => void,
  signal?: AbortSignal,
): Promise<{
  records: readonly TaskArtifactSnapshotRecord[]
  firstFailure: { item: T; error: unknown } | null
}> {
  const parsedRefs: TaskArtifactRef[] = []
  for (const item of items) {
    try {
      parsedRefs.push(TaskArtifactRefSchema.parse(selectRef(item)))
    } catch (error) {
      return { records: Object.freeze([]), firstFailure: { item, error } }
    }
  }
  const records = await listCommittedSnapshotRecordsUnlocked(scope, validateScope)
  signal?.throwIfAborted()
  if (items.length === 0) {
    return { records, firstFailure: null }
  }
  const recordByID = new Map(records.map((record) => [record.identity.snapshot_id, record]))
  const uniqueSnapshots = new Map<
    string,
    { identity: TaskArtifactSnapshotIdentity; root: string; firstIndex: number }
  >()
  for (const [index, ref] of parsedRefs.entries()) {
    const item = items[index]!
    try {
      if (ref.snapshot.project_id !== scope.projectID || ref.snapshot.task_id !== scope.taskID) {
        throw new Error("TaskArtifactStore: snapshot identity is outside the current Task")
      }
      const record = recordByID.get(ref.snapshot.snapshot_id)
      if (!record) {
        await verifyCommittedSnapshotManifest(scope, ref.snapshot, validateScope)
        throw new Error(`TaskArtifactStore: missing committed snapshot ${ref.snapshot.snapshot_id}`)
      }
      if (record.identity.manifest_sha256 !== ref.snapshot.manifest_sha256) {
        throw new Error("TaskArtifactStore: manifest digest mismatch")
      }
      assertArtifactRef(record.manifest, ref)
      if (!uniqueSnapshots.has(ref.snapshot.snapshot_id)) {
        uniqueSnapshots.set(ref.snapshot.snapshot_id, {
          identity: ref.snapshot,
          root: ProjectRuntimePaths.taskArtifactSnapshotRoot(
            scope.projectDirectory,
            scope.taskID,
            ref.snapshot.snapshot_id,
          ),
          firstIndex: index,
        })
      }
    } catch (error) {
      return { records, firstFailure: { item, error } }
    }
  }

  const failures = new Array<unknown>(items.length)
  let earliestFailureIndex = items.length
  let cursor = 0
  const workerCount = Math.min(BATCH_VERIFY_CONCURRENCY, items.length)
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      const scratch = Buffer.allocUnsafe(STREAM_DIGEST_CHUNK_BYTES)
      for (;;) {
        const index = cursor++
        if (signal?.aborted || index >= items.length || index >= earliestFailureIndex) return
        const ref = parsedRefs[index]!
        const root = uniqueSnapshots.get(ref.snapshot.snapshot_id)!.root
        try {
          const parentDirectories = await verifiedArtifactParentDirectories(root, ref.tree, ref.path)
          await verifyRegularFileDigest(
            path.join(root, ref.tree, ...ref.path.split("/")),
            ref.bytes,
            ref.sha256,
            "TaskArtifactStore artifact",
            scratch,
            signal,
          )
          await revalidateArtifactParentDirectories(parentDirectories)
        } catch (error) {
          failures[index] = error
          if (index < earliestFailureIndex) earliestFailureIndex = index
        }
      }
    }),
  )
  // Join every active reader before releasing the catalog lock on cancellation.
  signal?.throwIfAborted()
  if (earliestFailureIndex < items.length) {
    return {
      records,
      firstFailure: { item: items[earliestFailureIndex]!, error: failures[earliestFailureIndex] },
    }
  }

  const afterBySnapshotID = new Map<string, TaskArtifactSnapshotManifest>()
  await mapBounded([...uniqueSnapshots.values()], BATCH_VERIFY_CONCURRENCY, async ({ identity, firstIndex }) => {
    if (signal?.aborted || firstIndex >= earliestFailureIndex) return
    try {
      const after = await verifyCommittedSnapshotManifest(scope, identity, validateScope)
      afterBySnapshotID.set(identity.snapshot_id, after.manifest)
    } catch (error) {
      failures[firstIndex] = error
      if (firstIndex < earliestFailureIndex) earliestFailureIndex = firstIndex
    }
  })
  signal?.throwIfAborted()
  if (earliestFailureIndex < items.length) {
    return {
      records,
      firstFailure: { item: items[earliestFailureIndex]!, error: failures[earliestFailureIndex] },
    }
  }
  for (const [index, ref] of parsedRefs.entries()) {
    try {
      assertArtifactRef(afterBySnapshotID.get(ref.snapshot.snapshot_id)!, ref)
    } catch (error) {
      return { records, firstFailure: { item: items[index]!, error } }
    }
  }
  validateScope()
  return { records, firstFailure: null }
}

export async function verifyTaskArtifactRefs(
  input: TaskArtifactReadAuthority & { refs: readonly TaskArtifactRef[] },
): Promise<void> {
  if (input.refs.length === 0) return
  if (input.refs.length === 1) {
    await verifyTaskArtifactRef({ ...input, ref: input.refs[0]! })
    return
  }
  const lock = await Lock.read(catalogLockKey(input))
  try {
    const result = await verifyTaskArtifactRefsBatchUnlocked(
      input,
      input.refs,
      (ref) => ref,
      () => assertTaskArtifactReadAuthority(input),
    )
    if (result.firstFailure) throw result.firstFailure.error
  } finally {
    lock[Symbol.dispose]()
  }
}

export async function verifyTaskArtifactRefsWithSnapshotCatalog<T>(
  scope: TaskArtifactReadAuthority,
  items: readonly T[],
  selectRef: (item: T) => TaskArtifactRef,
  signal?: AbortSignal,
): Promise<{
  records: readonly TaskArtifactSnapshotRecord[]
  firstFailure: { item: T; error: unknown } | null
}> {
  const lock = await Lock.read(catalogLockKey(scope))
  try {
    return await verifyTaskArtifactRefsBatchUnlocked(scope, items, selectRef,
      () => assertTaskArtifactReadAuthority(scope), signal)
  } finally {
    lock[Symbol.dispose]()
  }
}
