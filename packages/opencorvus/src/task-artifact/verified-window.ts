import fs from "node:fs/promises"
import { sha256, sameFileIdentity } from "./filesystem"
import { createHash } from "node:crypto"

export type ResourceWindow = { offset: number; maxBytes: number }
type VerifiedWindow = ResourceWindow & { size: number; digest: string }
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

async function readVerifiedWindow(handle: fs.FileHandle, window: VerifiedWindow) {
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
    const length = Math.min(block.length, size - pos)
    let filled = 0
    while (filled < length) {
      const { bytesRead } = await handle.read(block, filled, length - filled, pos + filled)
      if (!bytesRead) throw new Error("TaskArtifactStore: resource truncated during read")
      filled += bytesRead
    }
    const bytes = block.subarray(0, length)
    const hash = sha256(bytes)
    if (expected && expected[pos / block.length] !== hash)
      throw new Error("TaskArtifactStore: artifact bytes do not match ref")
    if (full) {
      full.update(bytes)
      hashes.push(hash)
    }
    const from = Math.max(pos, offset)
    const until = Math.min(pos + length, end)
    if (from < until) bytes.copy(result, from - offset, from - pos, until - pos)
  }
  if (full) {
    if (full.digest("hex") !== digest) throw new Error("TaskArtifactStore: artifact bytes do not match ref")
    rememberBlocks(digest, hashes)
  }
  return result
}

export async function readRegularFile(file: string, context: string, window?: VerifiedWindow): Promise<Uint8Array> {
  const lexical = await fs.lstat(file, { bigint: true })
  if (!lexical.isFile() || lexical.isSymbolicLink()) throw new Error(`${context}: only regular files are allowed`)
  if (lexical.nlink !== 1n) throw new Error(`${context}: hard links are not allowed`)
  const handle = await fs.open(file, "r")
  let bytes: Uint8Array | undefined
  let primaryFailure: unknown
  try {
    const before = await handle.stat({ bigint: true })
    if (!before.isFile() || before.nlink !== 1n || !sameFileIdentity(lexical, before)) {
      throw new Error(`${context}: opened file identity does not match its path`)
    }
    if (window && before.size !== BigInt(window.size))
      throw new Error("TaskArtifactStore: artifact bytes do not match ref")
    bytes = window ? await readVerifiedWindow(handle, window) : await handle.readFile()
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

export const STREAM_DIGEST_CHUNK_BYTES = 1024 * 1024
export const BATCH_VERIFY_CONCURRENCY = 16

export async function verifyRegularFileDigest(
  file: string,
  expectedBytes: number,
  expectedSHA256: string,
  context: string,
  scratch: Buffer = Buffer.allocUnsafe(STREAM_DIGEST_CHUNK_BYTES),
  signal?: AbortSignal,
): Promise<void> {
  const lexical = await fs.lstat(file, { bigint: true })
  if (!lexical.isFile() || lexical.isSymbolicLink()) throw new Error(`${context}: only regular files are allowed`)
  if (lexical.nlink !== 1n) throw new Error(`${context}: hard links are not allowed`)
  const handle = await fs.open(file, "r")
  let totalBytes = 0
  let digest = ""
  let primaryFailure: unknown
  try {
    const before = await handle.stat({ bigint: true })
    if (!before.isFile() || before.nlink !== 1n || !sameFileIdentity(lexical, before)) {
      throw new Error(`${context}: opened file identity does not match its path`)
    }
    const hash = createHash("sha256")
    for (;;) {
      signal?.throwIfAborted()
      const { bytesRead } = await handle.read(scratch, 0, scratch.length, totalBytes)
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
    throw new Error("TaskArtifactStore: artifact bytes do not match ref")
  }
}
