import type { RegistryConnection } from "./website-registry-connection"
import { placeArchive } from "./website-registry-archives"
import { assertRevisionProjection } from "./website-registry-revisions"
import {
  registryDigest,
  type ValidatedWebsiteRegistrySeed,
  type WebsitePublicationSummary,
  WebsiteRegistryConflictError,
  WebsiteRegistryIntegrityError,
} from "./website-registry-contract"

export async function importValidatedPublication(ctx: RegistryConnection, validated: ValidatedWebsiteRegistrySeed) {
  const { seed } = validated
  const archives = new Map<string, string>()
  for (const item of validated.packages) {
    archives.set(item.entry.archive.sha256, await placeArchive(ctx, item.archiveBytes, item.entry.archive.sha256))
  }
  const projectionHashes = seed.packages.map(({ factsSha256, ...projection }) => registryDigest(projection))
  const projectionHash = registryDigest(projectionHashes)
  const now = new Date().toISOString()
  const transaction = ctx.sqlite.transaction(() => {
    const newPublication =
      ctx.sqlite.run(
        `INSERT INTO publication(catalog_sha256, catalog_path, catalog_bytes, resource_total, embedded_total, importable_total, imported_at, projection_sha256)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(catalog_sha256, projection_sha256) DO NOTHING`,
        [
          seed.catalog.sha256,
          seed.catalog.path,
          seed.catalog.bytes,
          seed.resources.total,
          seed.resources.embeddedAlreadyAvailable,
          seed.resources.bundledMarketImportable,
          now,
          projectionHash,
        ],
      ).changes === 1
    const publication = ctx.sqlite
      .query<
        {
          id: number
          catalog_path: string
          catalog_bytes: number
          resource_total: number
          embedded_total: number
          importable_total: number
        },
        [string, string]
      >(
        "SELECT id, catalog_path, catalog_bytes, resource_total, embedded_total, importable_total FROM publication WHERE catalog_sha256 = ? AND projection_sha256 = ?",
      )
      .get(seed.catalog.sha256, projectionHash)
    if (
      !publication ||
      publication.catalog_path !== seed.catalog.path ||
      publication.catalog_bytes !== seed.catalog.bytes ||
      publication.resource_total !== seed.resources.total ||
      publication.embedded_total !== seed.resources.embeddedAlreadyAvailable ||
      publication.importable_total !== seed.resources.bundledMarketImportable
    ) {
      throw new WebsiteRegistryConflictError(
        `Publication ${seed.catalog.sha256} conflicts with an existing catalog record`,
      )
    }
    for (const [ordinal, entry] of seed.packages.entries()) {
      const relativePath = archives.get(entry.archive.sha256)!
      ctx.sqlite.run(
        "INSERT INTO archive(sha256, bytes, file_count, relative_path) VALUES (?, ?, ?, ?) ON CONFLICT(sha256) DO NOTHING",
        [entry.archive.sha256, entry.archive.bytes, entry.archive.files, relativePath],
      )
      const storedArchive = ctx.sqlite
        .query<
          { bytes: number; file_count: number; relative_path: string },
          [string]
        >("SELECT bytes, file_count, relative_path FROM archive WHERE sha256 = ?")
        .get(entry.archive.sha256)
      if (
        !storedArchive ||
        storedArchive.bytes !== entry.archive.bytes ||
        storedArchive.file_count !== entry.archive.files ||
        storedArchive.relative_path !== relativePath
      ) {
        throw new WebsiteRegistryConflictError(`Archive metadata conflicts for ${entry.archive.sha256}`)
      }
      const inserted =
        ctx.sqlite.run(
          `INSERT INTO squad_revision(
             namespace, squad_id, version, package_digest, facts_sha256, archive_sha256, archive_path, disposition,
             name, label, canonical_description, canonical_selector_summary,
             package_skills, package_tools, package_mcp,
             configuration_fields, configuration_required, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(namespace, squad_id, version) DO NOTHING`,
          [
            entry.identity.namespace,
            entry.identity.id,
            entry.identity.version,
            entry.identity.digest,
            entry.factsSha256,
            entry.archive.sha256,
            entry.archive.path,
            entry.disposition,
            entry.name,
            entry.label,
            entry.description,
            entry.selectorSummary,
            entry.packageOwnedCapabilities.skills,
            entry.packageOwnedCapabilities.tools,
            entry.packageOwnedCapabilities.mcp,
            entry.configuration.fields,
            entry.configuration.required,
            now,
          ],
        ).changes === 1
      const revision = ctx.sqlite
        .query<
          { id: number; package_digest: string; facts_sha256: string; archive_sha256: string },
          [string, string, string]
        >("SELECT id, package_digest, facts_sha256, archive_sha256 FROM squad_revision WHERE namespace = ? AND squad_id = ? AND version = ?")
        .get(entry.identity.namespace, entry.identity.id, entry.identity.version)
      if (
        !revision ||
        revision.package_digest !== entry.identity.digest ||
        revision.facts_sha256 !== entry.factsSha256 ||
        revision.archive_sha256 !== entry.archive.sha256
      ) {
        throw new WebsiteRegistryConflictError(
          `Immutable revision conflict for ${entry.identity.namespace}/${entry.identity.id}@${entry.identity.version}`,
        )
      }
      if (inserted) {
        entry.pillars.forEach((pillar, ordinal) =>
          ctx.sqlite.run("INSERT INTO squad_revision_pillar(revision_id, ordinal, pillar) VALUES (?, ?, ?)", [
            revision.id,
            ordinal,
            pillar,
          ]),
        )
        entry.agents.forEach((agent, ordinal) =>
          ctx.sqlite.run(
            "INSERT INTO squad_agent(revision_id, ordinal, agent_id, label, description, base_role) VALUES (?, ?, ?, ?, ?, ?)",
            [revision.id, ordinal, agent.id, agent.label, agent.description ?? null, agent.baseRole],
          ),
        )
        entry.workflows.forEach((workflow, workflowOrdinal) => {
          ctx.sqlite.run(
            "INSERT INTO squad_workflow(revision_id, ordinal, workflow_id, label, description) VALUES (?, ?, ?, ?, ?)",
            [revision.id, workflowOrdinal, workflow.id, workflow.label, workflow.description],
          )
          workflow.nodes.forEach((node, nodeOrdinal) =>
            ctx.sqlite.run(
              "INSERT INTO squad_workflow_node(revision_id, workflow_id, ordinal, node_id, agent_id, description) VALUES (?, ?, ?, ?, ?, ?)",
              [revision.id, workflow.id, nodeOrdinal, node.id, node.agentID, node.description],
            ),
          )
          workflow.nodes.forEach((node) =>
            node.dependsOn.forEach((dependency, ordinal) =>
              ctx.sqlite.run(
                "INSERT INTO squad_workflow_dependency(revision_id, workflow_id, node_id, ordinal, depends_on_node_id) VALUES (?, ?, ?, ?, ?)",
                [revision.id, workflow.id, node.id, ordinal, dependency],
              ),
            ),
          )
        })
        ctx.sqlite.run("INSERT INTO revision_download_counter(revision_id) VALUES (?)", [revision.id])
      }
      const counter =
        ctx.sqlite
          .query<
            { count: number },
            [number]
          >("SELECT COUNT(*) AS count FROM revision_download_counter WHERE revision_id = ?")
          .get(revision.id)?.count ?? 0
      if (counter !== 1)
        throw new WebsiteRegistryConflictError(
          `Revision response counter is missing for ${entry.identity.namespace}/${entry.identity.id}@${entry.identity.version}`,
        )
      if (newPublication) {
        ctx.sqlite.run(
          `INSERT INTO publication_revision(publication_id, revision_id, ordinal, projection_sha256, projected_skills, projected_tools, projected_mcp)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            publication.id,
            revision.id,
            ordinal,
            projectionHashes[ordinal]!,
            entry.projectedCapabilities.skills,
            entry.projectedCapabilities.tools,
            entry.projectedCapabilities.mcp,
          ],
        )
        for (const locale of entry.locales) {
          ctx.sqlite.run(
            "INSERT INTO publication_locale(publication_id, revision_id, locale, label, description, selector_summary) VALUES (?, ?, ?, ?, ?, ?)",
            [publication.id, revision.id, locale.locale, locale.label, locale.description, locale.selectorSummary],
          )
        }
        for (const agent of entry.agents) {
          ctx.sqlite.run(
            `INSERT INTO publication_agent_locale(publication_id, revision_id, agent_id, en_label, zh_label, en_description, zh_description)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
              publication.id,
              revision.id,
              agent.id,
              agent.displayLabel.root,
              agent.displayLabel["zh-cn"],
              agent.localizedDescription.root ?? null,
              agent.localizedDescription["zh-cn"] ?? null,
            ],
          )
        }
        for (const workflow of entry.workflows) {
          ctx.sqlite.run(
            `INSERT INTO publication_workflow_locale(publication_id, revision_id, workflow_id, en_label, zh_label, en_description, zh_description)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
              publication.id,
              revision.id,
              workflow.id,
              workflow.displayLabel.root,
              workflow.displayLabel["zh-cn"],
              workflow.localizedDescription.root,
              workflow.localizedDescription["zh-cn"],
            ],
          )
          for (const node of workflow.nodes) {
            ctx.sqlite.run(
              `INSERT INTO publication_workflow_node_locale(publication_id, revision_id, workflow_id, node_id, en_description, zh_description)
               VALUES (?, ?, ?, ?, ?, ?)`,
              [
                publication.id,
                revision.id,
                workflow.id,
                node.id,
                node.localizedDescription.root,
                node.localizedDescription["zh-cn"],
              ],
            )
          }
        }
      }
      const membershipRow = ctx.sqlite
        .query<
          { ordinal: number },
          [number, number]
        >("SELECT ordinal FROM publication_revision WHERE publication_id = ? AND revision_id = ?")
        .get(publication.id, revision.id)
      if (!membershipRow || membershipRow.ordinal !== ordinal)
        throw new WebsiteRegistryConflictError("Publication revision ordering conflicts with the imported seed")
      assertRevisionProjection(ctx, revision.id, entry, publication.id)
    }
    const membership =
      ctx.sqlite
        .query<
          { count: number },
          [number]
        >("SELECT COUNT(*) AS count FROM publication_revision WHERE publication_id = ?")
        .get(publication.id)?.count ?? 0
    if (membership !== seed.packages.length)
      throw new WebsiteRegistryConflictError("Publication membership does not match the imported seed")
    ctx.sqlite.run("UPDATE publication SET activated_at = ? WHERE id = ?", [now, publication.id])
    const activation = ctx.sqlite.run("UPDATE registry_state SET active_publication_id = ? WHERE singleton = 1", [
      publication.id,
    ])
    if (activation.changes !== 1) throw new WebsiteRegistryIntegrityError("Missing active publication pointer")
    return publication.id
  })
  const publicationID = transaction.immediate()
  ctx.sqlite.run("PRAGMA wal_checkpoint(PASSIVE)")
  return publicationID
}

export function activePublication(ctx: RegistryConnection): WebsitePublicationSummary {
  const row = ctx.sqlite
    .query<
      {
        id: number
        catalog_sha256: string
        projection_sha256: string
        resource_total: number
        embedded_total: number
        importable_total: number
        activated_at: string | null
      },
      []
    >(
      `SELECT p.id, p.catalog_sha256, p.projection_sha256, p.resource_total, p.embedded_total, p.importable_total, p.activated_at
          FROM registry_state s JOIN publication p ON p.id = s.active_publication_id WHERE s.singleton = 1`,
    )
    .get()
  if (!row?.activated_at) throw new WebsiteRegistryIntegrityError("Website Registry has no active publication")
  const hashes = ctx.sqlite
    .query<
      { projection_sha256: string },
      [number]
    >("SELECT projection_sha256 FROM publication_revision WHERE publication_id = ? ORDER BY ordinal")
    .all(row.id)
  if (registryDigest(hashes.map((item) => item.projection_sha256)) !== row.projection_sha256) {
    throw new WebsiteRegistryIntegrityError(`Publication ${row.id} does not match its ordered projections`)
  }
  return {
    id: row.id,
    catalogSha256: row.catalog_sha256,
    total: row.resource_total,
    embeddedAlreadyAvailable: row.embedded_total,
    bundledMarketImportable: row.importable_total,
    activatedAt: row.activated_at,
  }
}
