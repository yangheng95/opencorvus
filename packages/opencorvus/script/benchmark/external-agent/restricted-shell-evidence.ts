import crypto from "node:crypto"
import path from "node:path"
import fs from "node:fs/promises"
import { AUTOMATIONBENCH_BASE_RESTRICTED_SHELL_SHA256 } from "./batch-plan"

function sha256(bytes: Uint8Array) {
  return crypto.createHash("sha256").update(bytes).digest("hex")
}

export class RestrictedShellIntegrityError extends Error {
  override readonly name = "RestrictedShellIntegrityError"
}

async function installedDigest(file: string) {
  const entry = await fs.lstat(file)
  if (!entry.isFile()) throw new RestrictedShellIntegrityError("Restricted shell must be a regular file")
  const handle = await fs.open(file, "r")
  try {
    const stat = await handle.stat()
    if (
      !stat.isFile() ||
      stat.dev !== entry.dev ||
      stat.ino !== entry.ino ||
      stat.uid !== 0 ||
      (stat.mode & 0o022) !== 0 ||
      (stat.mode & 0o111) === 0
    )
      throw new RestrictedShellIntegrityError(
        "Restricted shell must be a root-owned executable protected against group and other writes",
      )
    return sha256(await handle.readFile())
  } finally {
    await handle.close()
  }
}

export async function verifyAutomationBenchRestrictedShells(input: { base: string; extended: string }) {
  const [base, extended] = await Promise.all([installedDigest(input.base), installedDigest(input.extended)])
  if (base !== AUTOMATIONBENCH_BASE_RESTRICTED_SHELL_SHA256)
    throw new RestrictedShellIntegrityError("Installed base restricted shell differs from its frozen identity")
  return { base, extended }
}

export type SealedFile = { path: string; bytes: number; sha256: string }

/** Bind the executable identity and behavior to the same verified bytes.
 * A second unchecked parse could observe a replacement after inventory. */
export async function readSealedSandboxAudit(directory: string, files: readonly SealedFile[]) {
  const name = "sandbox-isolation-audit.json"
  const expected = files.find(entry => entry.path === name)
  if (!expected) throw new RestrictedShellIntegrityError("Run manifest is missing the sandbox audit")
  const bytes = await fs.readFile(path.join(directory, name))
  if (bytes.byteLength !== expected.bytes || sha256(bytes) !== expected.sha256)
    throw new RestrictedShellIntegrityError("Sandbox audit differs from the sealed run manifest")
  return JSON.parse(bytes.toString("utf8")) as Record<string, unknown>
}
