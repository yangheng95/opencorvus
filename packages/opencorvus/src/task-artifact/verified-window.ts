import { ArtifactIntegrityError } from "./contracts"
import fs from "node:fs/promises"
import { sha256 } from "./filesystem"
import { sameFileIdentity } from "./file-digest"
import { createHash } from "node:crypto"

export type ResourceWindow = { offset: number; maxBytes: number }
type VerifiedWindow = ResourceWindow & { size: number; digest: string }
// Full Task resource reads are bounded independently of document profiles.
export const TASK_ARTIFACT_MAX_READ_BYTES = 128 * 1024 * 1024
const RESOURCE_BLOCK_BYTES = 64 * 1024
// The manifest authenticates the whole resource. Only derive block hashes
// from those exact bytes. A cold reader streams once and retains no payload.
const verifiedBlocks = new Map<string, string[]>()

function rememberBlocks(digest: string, blocks: string[]) {
  verifiedBlocks.set(digest, blocks)
  if (verifiedBlocks.size > 64) verifiedBlocks.delete(verifiedBlocks.keys().next().value!)
}

export function indexResource(bytes: Uint8Array) {
  const digest = sha256(bytes)
  const hashes: string[] = []
  for (let start = 0; start < bytes.byteLength; start += RESOURCE_BLOCK_BYTES) {
    hashes.push(sha256(bytes.subarray(start, start + RESOURCE_BLOCK_BYTES)))
  }
  rememberBlocks(digest, hashes)
  return digest
}

async function readVerifiedWindow(handle: fs.FileHandle, window: VerifiedWindow, signal?: AbortSignal) {
  const { offset, maxBytes, size, digest } = window
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > size || !Number.isSafeInteger(maxBytes) || maxBytes < 0)
    throw new RangeError("Invalid artifact byte window")
  const end = Math.min(offset + maxBytes, size)
  const result = Buffer.alloc(end - offset)
  const expected = verifiedBlocks.get(digest)
  const hashes: string[] = []
  const full = expected ? undefined : createHash("sha256")
  const block = Buffer.allocUnsafe(RESOURCE_BLOCK_BYTES)
  const first = expected ? Math.floor(offset / block.length) * block.length : 0
  for (let pos = first; pos < (expected ? end : size); pos += block.length) {
    signal?.throwIfAborted()
    const length = Math.min(block.length, size - pos)
    let filled = 0
    while (filled < length) {
      const { bytesRead } = await handle.read(block, filled, length - filled, pos + filled)
      if (!bytesRead) throw new ArtifactIntegrityError("TaskArtifactStore: resource truncated during read")
      filled += bytesRead
    }
    const bytes = block.subarray(0, length)
    const hash = sha256(bytes)
    if (expected && expected[pos / block.length] !== hash)
      throw new ArtifactIntegrityError("TaskArtifactStore: artifact bytes do not match ref")
    if (full) {
      full.update(bytes)
      hashes.push(hash)
    }
    const from = Math.max(pos, offset)
    const until = Math.min(pos + length, end)
    if (from < until) bytes.copy(result, from - offset, from - pos, until - pos)
  }
  if (full) {
    if (full.digest("hex") !== digest)
      throw new ArtifactIntegrityError("TaskArtifactStore: artifact bytes do not match ref")
    rememberBlocks(digest, hashes)
  }
  return result
}

export class FileExtentExceededError extends RangeError {}

export class NonRegularFileError extends Error {
  readonly code = "EISDIR"
}

/** Fixed-size reads keep file growth from expanding a preflight allocation. */
async function readFileExtent(
  handle: fs.FileHandle,
  size: number,
  maxBytes: number,
  label: string,
  signal?: AbortSignal,
) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || !Number.isSafeInteger(size) || size < 0 || size > maxBytes)
    throw new FileExtentExceededError(`${label} exceeds ${maxBytes} bytes`)
  signal?.throwIfAborted()
  const result = Buffer.allocUnsafe(size)
  let offset = 0
  while (offset < size) {
    signal?.throwIfAborted()
    const { bytesRead } = await handle.read(result, offset, Math.min(RESOURCE_BLOCK_BYTES, size - offset), offset)
    if (!bytesRead) throw new Error(`${label} changed during read`)
    offset += bytesRead
  }
  return result
}

export async function readBoundedRegularFile(file: string, maxBytes: number, label: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const info = await fs.stat(file, { bigint: true })
  if (!info.isFile()) throw new NonRegularFileError(`${label} is not a regular file`)
  const handle = await fs.open(file, "r")
  try {
    const before = await handle.stat({ bigint: true })
    if (!before.isFile() || !sameFileIdentity(info, before)) throw new Error(`${label} changed before read`)
    const bytes = await readFileExtent(handle, Number(before.size), maxBytes, label, signal)
    const after = await fs.stat(file, { bigint: true })
    if (
      !sameFileIdentity(before, after) ||
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs
    )
      throw new Error(`${label} changed during read`)
    signal?.throwIfAborted()
    return bytes
  } finally {
    await handle.close()
  }
}

export async function readRegularFile(
  file: string,
  context: string,
  window?: VerifiedWindow,
  signal?: AbortSignal,
  maxBytes: number = TASK_ARTIFACT_MAX_READ_BYTES,
): Promise<Buffer> {
  signal?.throwIfAborted()
  const lexical = await fs.lstat(file, { bigint: true })
  if (!lexical.isFile() || lexical.isSymbolicLink())
    throw new ArtifactIntegrityError(`${context}: only regular files are allowed`)
  if (lexical.nlink !== 1n) throw new ArtifactIntegrityError(`${context}: hard links are not allowed`)
  const handle = await fs.open(file, "r")
  let bytes: Buffer | undefined
  let primaryFailure: unknown
  try {
    const before = await handle.stat({ bigint: true })
    if (!before.isFile() || before.nlink !== 1n || !sameFileIdentity(lexical, before)) {
      throw new ArtifactIntegrityError(`${context}: opened file identity does not match its path`)
    }
    if (window && before.size !== BigInt(window.size))
      throw new ArtifactIntegrityError("TaskArtifactStore: artifact bytes do not match ref")
    signal?.throwIfAborted()
    if (window && Math.min(window.size - window.offset, window.maxBytes) > maxBytes)
      throw new ArtifactIntegrityError(`${context}: requested window exceeds ${maxBytes} bytes`)
    bytes = window
      ? await readVerifiedWindow(handle, window, signal)
      : await readFileExtent(handle, Number(before.size), maxBytes, context, signal)
    signal?.throwIfAborted()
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
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs ||
      BigInt(window?.size ?? bytes.byteLength) !== after.size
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
  if (!bytes) throw new Error(`${context}: file read produced no byte buffer`)
  return bytes
}

export const BATCH_VERIFY_CONCURRENCY = 16
