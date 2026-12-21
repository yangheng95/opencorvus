import { ArtifactIntegrityError } from "./contracts"
import path from "node:path"
import fs from "node:fs/promises"
import type { BigIntStats } from "node:fs"
import { createHash } from "node:crypto"
import { readSync } from "node:fs"

export const STREAM_DIGEST_CHUNK_BYTES = 1024 * 1024

export interface DigestFile {
  index: number
  root: string
  tree: string
  path: string
  bytes: number
  sha256: string
}

export async function verifyFiles(files: readonly DigestFile[], signal?: AbortSignal, workerStop?: Int32Array) {
  const scratch = Buffer.allocUnsafe(STREAM_DIGEST_CHUNK_BYTES)
  for (const file of files) {
    signal?.throwIfAborted()
    try {
      const parents = await verifiedArtifactParentDirectories(file.root, file.tree, file.path)
      await verifyRegularFileDigest(path.join(file.root, file.tree, ...file.path.split("/")),
        file.bytes, file.sha256, "TaskArtifactStore artifact", scratch, signal, workerStop)
      await revalidateArtifactParentDirectories(parents)
    } catch (error) {
      signal?.throwIfAborted()
      return { index: file.index, error: error instanceof Error ? error : new Error(String(error)) }
    }
  }
  return null
}

export function sameFileIdentity(
  left: Readonly<Pick<BigIntStats, "dev" | "ino">>,
  right: Readonly<Pick<BigIntStats, "dev" | "ino">>,
): boolean {
  return left.dev === right.dev && left.ino === right.ino
}

type VerifiedDirectory = Readonly<{
  path: string
  identity: BigIntStats
}>

export async function verifiedArtifactParentDirectories(root: string, tree: string, artifactPath: string) {
  const relativeDirectories = [tree, ...artifactPath.split("/").slice(0, -1)]
  const directories: VerifiedDirectory[] = []
  let current = root
  for (const segment of relativeDirectories) {
    current = path.join(current, segment)
    const identity = await fs.lstat(current, { bigint: true })
    if (!identity.isDirectory() || identity.isSymbolicLink()) {
      throw new ArtifactIntegrityError(`TaskArtifactStore: artifact parent must be a real directory at ${current}`)
    }
    directories.push(Object.freeze({ path: current, identity }))
  }
  return directories
}

export async function revalidateArtifactParentDirectories(directories: readonly VerifiedDirectory[]) {
  for (const directory of directories) {
    const current = await fs.lstat(directory.path, { bigint: true })
    if (!current.isDirectory() || current.isSymbolicLink() || !sameFileIdentity(directory.identity, current)) {
      throw new Error(`TaskArtifactStore: artifact parent changed during read at ${directory.path}`)
    }
  }
}

export async function verifyRegularFileDigest(
  file: string,
  expectedBytes: number,
  expectedSHA256: string,
  context: string,
  scratch: Buffer = Buffer.allocUnsafe(STREAM_DIGEST_CHUNK_BYTES),
  signal?: AbortSignal,
  workerStop?: Int32Array,
): Promise<void> {
  const lexical = await fs.lstat(file, { bigint: true })
  if (!lexical.isFile() || lexical.isSymbolicLink()) throw new ArtifactIntegrityError(`${context}: only regular files are allowed`)
  if (lexical.nlink !== 1n) throw new ArtifactIntegrityError(`${context}: hard links are not allowed`)
  const handle = await fs.open(file, "r")
  let totalBytes = 0
  let digest = ""
  let primaryFailure: unknown
  try {
    const before = await handle.stat({ bigint: true })
    if (!before.isFile() || before.nlink !== 1n || !sameFileIdentity(lexical, before)) {
      throw new ArtifactIntegrityError(`${context}: opened file identity does not match its path`)
    }
    const hash = createHash("sha256")
    for (;;) {
      signal?.throwIfAborted()
      // Dedicated workers own the descriptor and buffer. A second handoff to
      // the shared filesystem pool per chunk contends with other projects.
      if (workerStop && Atomics.load(workerStop, 0)) throw new Error("Artifact verification cancelled")
      const bytesRead = workerStop
        ? readSync(handle.fd, scratch, 0, scratch.length, totalBytes)
        : (await handle.read(scratch, 0, scratch.length, totalBytes)).bytesRead
      if (bytesRead === 0) break
      hash.update(bytesRead === scratch.length ? scratch : scratch.subarray(0, bytesRead))
      totalBytes += bytesRead
    }
    digest = hash.digest("hex")
    const [after, lexicalAfter] = await Promise.all([handle.stat({ bigint: true }), fs.lstat(file, { bigint: true })])
    if (
      !after.isFile() ||
      after.nlink !== 1n ||
      !lexicalAfter.isFile() ||
      lexicalAfter.isSymbolicLink() ||
      lexicalAfter.nlink !== 1n ||
      !sameFileIdentity(before, after) ||
      !sameFileIdentity(after, lexicalAfter) ||
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs ||
      BigInt(totalBytes) !== after.size
    ) {
      throw new Error(`${context}: file changed while it was read`)
    }
  } catch (cause) {
    primaryFailure = cause
  }
  let closeFailure: unknown
  try {
    await handle.close()
  } catch (cause) {
    closeFailure = cause
  }
  if (primaryFailure && closeFailure) {
    throw new AggregateError([primaryFailure, closeFailure], `${context}: read and descriptor cleanup both failed`)
  }
  if (primaryFailure) throw primaryFailure
  if (closeFailure) throw closeFailure
  if (totalBytes !== expectedBytes || digest !== expectedSHA256) {
    throw new ArtifactIntegrityError("TaskArtifactStore: artifact bytes do not match ref")
  }
}
