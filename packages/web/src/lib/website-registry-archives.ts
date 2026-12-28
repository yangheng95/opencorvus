import path from "node:path"
import { randomUUID } from "node:crypto"
import { mkdir, open, rename, rm, writeFile } from "node:fs/promises"
import { sha256 } from "./website-registry-schema"
import { RegistryConnection } from "./website-registry-connection"
import {
  type WebsiteArchiveDescriptor,
  WebsiteRegistryIntegrityError,
  WebsiteRegistryStorageError,
  WebsiteRegistryCounterError,
} from "./website-registry-contract"

function archiveRelativePath(sha256: string) {
  return path.posix.join("blobs", "sha256", sha256.slice(0, 2), `${sha256}.zip`)
}

function persistentArchivePath(ctx: RegistryConnection, relativePath: string) {
  const resolved = path.resolve(ctx.dataRoot, ...relativePath.split("/"))
  const root = `${path.resolve(ctx.dataRoot)}${path.sep}`
  if (!resolved.startsWith(root))
    throw new WebsiteRegistryIntegrityError(`Archive path escapes the data root: ${relativePath}`)
  return resolved
}

export async function placeArchive(ctx: RegistryConnection, bytes: Uint8Array, sha256: string) {
  const relativePath = archiveRelativePath(sha256)
  const target = persistentArchivePath(ctx, relativePath)
  await mkdir(path.dirname(target), { recursive: true })
  try {
    await verifiedBytes(target, bytes.byteLength, sha256)
    return relativePath
  } catch (error) {
    if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) throw error
  }
  const stagingRoot = path.join(ctx.dataRoot, "staging")
  await mkdir(stagingRoot, { recursive: true })
  const staging = path.join(stagingRoot, `${randomUUID()}.zip`)
  await writeFile(staging, bytes, { flag: "wx" })
  try {
    await rename(staging, target)
  } finally {
    await rm(staging, { force: true })
  }
  return relativePath
}

export function archive(
  ctx: RegistryConnection,
  namespace: string,
  id: string,
  version: string,
  packageDigest: string,
): WebsiteArchiveDescriptor | undefined {
  const row = ctx.sqlite
    .query<
      { revision_id: number; sha256: string; bytes: number; relative_path: string },
      [string, string, string, string]
    >(`SELECT r.id AS revision_id, a.sha256, a.bytes, a.relative_path FROM registry_state state JOIN publication_revision pr ON pr.publication_id = state.active_publication_id JOIN squad_revision r ON r.id = pr.revision_id JOIN archive a ON a.sha256 = pr.archive_sha256 WHERE state.singleton = 1 AND r.namespace = ? AND r.squad_id = ? AND r.version = ? AND r.package_digest = ?`)
    .get(namespace, id, version, packageDigest)
  return row
    ? {
        revisionID: row.revision_id,
        sha256: row.sha256,
        bytes: row.bytes,
        relativePath: row.relative_path,
        filename: `${id}-${version}.zip`,
      }
    : undefined
}

export async function verifiedArchive(ctx: RegistryConnection, descriptor: WebsiteArchiveDescriptor) {
  const file = persistentArchivePath(ctx, descriptor.relativePath)
  try {
    return await verifiedBytes(file, descriptor.bytes, descriptor.sha256)
  } catch (error) {
    if (error instanceof WebsiteRegistryIntegrityError) throw error
    throw new WebsiteRegistryStorageError("Archive unavailable", { cause: error })
  }
}

export async function archiveResponse(ctx: RegistryConnection, descriptor: WebsiteArchiveDescriptor, method: "GET" | "HEAD") {
  const bytes = await verifiedArchive(ctx, descriptor)
  const response = new Response(method === "HEAD" ? null : bytes, {
    headers: {
      "content-type": "application/zip",
      "content-length": String(bytes.byteLength),
      "content-disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(descriptor.filename),
      "cache-control": "no-store",
      etag: '"' + descriptor.sha256 + '"',
      "x-content-type-options": "nosniff",
      "x-opencorvus-archive-sha256": descriptor.sha256,
    },
  })
  if (method === "HEAD") return response
  try {
    const updated = ctx.sqlite.run(
      "UPDATE revision_download_counter SET response_count = response_count + 1, last_response_at = ? WHERE revision_id = ?",
      [new Date().toISOString(), descriptor.revisionID],
    )
    if (updated.changes !== 1) throw new Error("Missing archive counter")
  } catch (error) {
    throw new WebsiteRegistryCounterError("Cannot count archive response", { cause: error })
  }
  return response
}

async function verifiedBytes(file: string, size: number, digest: string) {
  const handle = await open(file, "r")
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size !== size) throw new WebsiteRegistryIntegrityError("Archive size mismatch")
    const bytes = await handle.readFile()
    if (bytes.byteLength !== size || sha256(bytes) !== digest)
      throw new WebsiteRegistryIntegrityError("Archive digest mismatch")
    return bytes
  } finally {
    await handle.close()
  }
}
