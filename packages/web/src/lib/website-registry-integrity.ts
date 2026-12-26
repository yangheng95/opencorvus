import { SCHEMA_VERSION, SCHEMA_CHECKSUM, assertSchema } from "./website-registry-schema"
import { RegistryConnection } from "./website-registry-connection"
import { verifiedArchive } from "./website-registry-archives"
import { assertRevisionProjection } from "./website-registry-revisions"
import { activePublication } from "./website-registry-publication"
import { assertViewSummary } from "./website-registry-views"
import { WebsiteRegistryIntegrityError } from "./website-registry-contract"

export async function readiness(ctx: RegistryConnection) {
  const integrity = ctx.sqlite.query<{ integrity_check: string }, []>("PRAGMA integrity_check").all()
  const foreignKeys = ctx.sqlite.query<Record<string, unknown>, []>("PRAGMA foreign_key_check").all()
  if (integrity.length !== 1 || integrity[0]?.integrity_check !== "ok" || foreignKeys.length !== 0) {
    throw new WebsiteRegistryIntegrityError("Website Registry SQLite integrity or foreign-key validation failed")
  }
  assertSchema(ctx.sqlite)
  const publication = activePublication(ctx)
  const rows = ctx.sqlite
    .query<
      {
        revision_id: number
        sha256: string
        bytes: number
        relative_path: string
        squad_id: string
        version: string
        disposition: "embedded_already_available" | "bundled_market_importable"
        counter_present: number
      },
      [number]
    >(`SELECT r.id AS revision_id, a.sha256, a.bytes, a.relative_path, r.squad_id, r.version, pr.disposition, CASE WHEN c.revision_id IS NULL THEN 0 ELSE 1 END AS counter_present FROM registry_state state JOIN publication_revision pr ON pr.publication_id = state.active_publication_id JOIN squad_revision r ON r.id = pr.revision_id JOIN archive a ON a.sha256 = pr.archive_sha256 LEFT JOIN revision_download_counter c ON c.revision_id = r.id WHERE state.singleton = 1 AND pr.publication_id = ?`)
    .all(publication.id)
  if (rows.length !== publication.total)
    throw new WebsiteRegistryIntegrityError("Active publication count does not match its declared total")
  const embedded = rows.filter((row) => row.disposition === "embedded_already_available").length
  const importable = rows.filter((row) => row.disposition === "bundled_market_importable").length
  if (embedded !== publication.embeddedAlreadyAvailable || importable !== publication.bundledMarketImportable) {
    throw new WebsiteRegistryIntegrityError("Active publication disposition counts do not match its declared resources")
  }
  for (const row of rows) {
    if (row.counter_present !== 1)
      throw new WebsiteRegistryIntegrityError(`Revision ${row.revision_id} is missing its archive response counter`)
    assertRevisionProjection(ctx, row.revision_id, undefined, publication.id)
    await verifiedArchive(ctx, {
      revisionID: row.revision_id,
      sha256: row.sha256,
      bytes: row.bytes,
      relativePath: row.relative_path,
      filename: `${row.squad_id}-${row.version}.zip`,
    })
  }
  const current = activePublication(ctx)
  if (
    current.id !== publication.id ||
    current.activatedAt !== publication.activatedAt ||
    current.catalogSha256 !== publication.catalogSha256
  )
    throw new WebsiteRegistryIntegrityError("Active publication changed during verification")
  assertViewSummary(ctx)
  return { status: "ready" as const, schemaVersion: SCHEMA_VERSION, schemaChecksum: SCHEMA_CHECKSUM, publication }
}
