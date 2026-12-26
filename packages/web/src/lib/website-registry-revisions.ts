import type { Database } from "bun:sqlite"
import type { PublicSquadRecord } from "../content/public-market"
import {
  canonicalWebsiteRegistryJSON,
  registryDigest,
  websiteRegistryFacts,
  websiteRegistryProjection,
  type WebsiteRegistrySeedPackage,
  WebsiteRegistryConflictError,
  WebsiteRegistryIntegrityError,
} from "./website-registry-contract"

type Reader = { sqlite: Database }

export type BaseRow = {
  publication_id: number
  projection_sha256: string
  facts_sha256: string
  disposition: WebsiteRegistrySeedPackage["disposition"]
  archive_path: string
  archive_sha256: string
  archive_bytes: number
  archive_files: number
  revision_id: number
  namespace: string
  squad_id: string
  version: string
  package_digest: string
  name: string
  label: string
  canonical_description: string
  canonical_selector_summary: string
  projected_skills: number
  projected_tools: number
  projected_mcp: number
  package_skills: number
  package_tools: number
  package_mcp: number
  configuration_fields: number
  configuration_required: number
}

function indexRows<T extends { revision_id: number }>(rows: T[]) {
  const byRevision = new Map<number, T[]>()
  for (const row of rows) {
    const bucket = byRevision.get(row.revision_id) ?? []
    bucket.push(row)
    byRevision.set(row.revision_id, bucket)
  }
  return (id: number) => byRevision.get(id) ?? []
}

export function selectRevisions(
  ctx: Reader,
  publicationID: number,
  identity?: { namespace: string; id: string } | { revisionID: number },
) {
  const select = `SELECT pr.publication_id, pr.projection_sha256, pr.projected_skills, pr.projected_tools, pr.projected_mcp,
      r.id AS revision_id, r.namespace, r.squad_id, r.version, r.package_digest, r.facts_sha256,
      r.name, r.label, r.canonical_description, r.canonical_selector_summary, r.package_skills, r.package_tools,
      r.package_mcp, r.configuration_fields, r.configuration_required, pr.disposition, pr.archive_path, pr.archive_sha256,
      a.bytes AS archive_bytes, a.file_count AS archive_files
      FROM squad_revision r JOIN publication_revision pr ON pr.revision_id=r.id
      JOIN archive a ON a.sha256 = pr.archive_sha256 WHERE pr.publication_id=?`
  if (identity && "revisionID" in identity)
    return ctx.sqlite.query<BaseRow, [number, number]>(select + " AND r.id=?").all(publicationID, identity.revisionID)
  if (identity)
    return ctx.sqlite
      .query<BaseRow, [number, string, string]>(select + " AND r.namespace=? AND r.squad_id=? LIMIT 1")
      .all(publicationID, identity.namespace, identity.id)
  return ctx.sqlite
    .query<BaseRow, [number]>(select + " ORDER BY r.label COLLATE NOCASE,r.namespace,r.squad_id")
    .all(publicationID)
}

// Both readiness and migration verify the same relational projection served
// to readers. The v1 facts digest covered this entire projection.
export function revisionProjection(ctx: Reader, revisionID: number, publicationID: number) {
  const [base] = selectRevisions(ctx, publicationID, { revisionID })
  if (!base) throw new WebsiteRegistryIntegrityError(`Missing revision ${revisionID} in publication ${publicationID}`)
  const record = projectRevisions(ctx, [base])[0]!
  const projection = websiteRegistryProjection(record, base.disposition, {
    path: base.archive_path,
    sha256: base.archive_sha256,
    bytes: base.archive_bytes,
    files: base.archive_files,
  })
  if (registryDigest(projection) !== base.projection_sha256) {
    throw new WebsiteRegistryIntegrityError(`Normalized Website Registry facts drifted for revision ${revisionID}`)
  }
  return { projection, factsSha256: base.facts_sha256 }
}

export function assertRevisionProjection(
  ctx: Reader,
  revisionID: number,
  entry?: WebsiteRegistrySeedPackage,
  publicationID = ctx.sqlite
    .query<{ active_publication_id: number }, []>("SELECT active_publication_id FROM registry_state WHERE singleton=1")
    .get()?.active_publication_id,
) {
  if (!publicationID) throw new WebsiteRegistryIntegrityError("Missing active publication pointer")
  const stored = revisionProjection(ctx, revisionID, publicationID)
  if (registryDigest(websiteRegistryFacts(stored.projection)) !== stored.factsSha256) {
    throw new WebsiteRegistryIntegrityError(`Immutable Website Registry facts drifted for revision ${revisionID}`)
  }
  if (entry) {
    const { factsSha256, ...expected } = entry
    if (
      stored.factsSha256 !== factsSha256 ||
      canonicalWebsiteRegistryJSON(stored.projection) !== canonicalWebsiteRegistryJSON(expected)
    ) {
      throw new WebsiteRegistryConflictError(
        `Normalized facts conflict for ${entry.identity.namespace}/${entry.identity.id}@${entry.identity.version}`,
      )
    }
  }
}

export function projectRevisions(ctx: Reader, bases: BaseRow[]): PublicSquadRecord[] {
  if (!bases.length) return []
  const publicationID = bases[0]!.publication_id
  if (bases.some((row) => row.publication_id !== publicationID))
    throw new WebsiteRegistryIntegrityError("Cannot mix publications in a projection")
  const ids = JSON.stringify(bases.map((row) => row.revision_id))
  const locales = indexRows(
    ctx.sqlite
      .query<
        { revision_id: number; locale: "en" | "zh-CN"; label: string; description: string; selector_summary: string },
        [number, string]
      >(`SELECT l.revision_id, l.locale, l.label, l.description, l.selector_summary FROM publication_locale l WHERE l.publication_id = ? AND l.revision_id IN (SELECT value FROM json_each(?))`)
      .all(publicationID, ids),
  )
  const pillars = indexRows(
    ctx.sqlite
      .query<
        { revision_id: number; pillar: "code" | "work" },
        [string]
      >(`SELECT p.revision_id, p.pillar FROM squad_revision_pillar p WHERE p.revision_id IN (SELECT value FROM json_each(?)) ORDER BY p.ordinal`)
      .all(ids),
  )
  const agents = indexRows(
    ctx.sqlite
      .query<
        {
          revision_id: number
          agent_id: string
          label: string
          description: string | null
          base_role: string
          en_label: string
          zh_label: string
          en_description: string | null
          zh_description: string | null
        },
        [number, string]
      >(
        `SELECT a.revision_id, a.agent_id, a.label, a.description, a.base_role, l.en_label, l.zh_label, l.en_description, l.zh_description
         FROM squad_agent a JOIN publication_agent_locale l USING (revision_id, agent_id)
         WHERE l.publication_id = ? AND a.revision_id IN (SELECT value FROM json_each(?)) ORDER BY a.ordinal`,
      )
      .all(publicationID, ids),
  )
  const workflows = indexRows(
    ctx.sqlite
      .query<
        {
          revision_id: number
          workflow_id: string
          label: string
          description: string
          en_label: string
          zh_label: string
          en_description: string
          zh_description: string
        },
        [number, string]
      >(
        `SELECT w.revision_id, w.workflow_id, w.label, w.description, l.en_label, l.zh_label, l.en_description, l.zh_description
         FROM squad_workflow w JOIN publication_workflow_locale l USING (revision_id, workflow_id)
         WHERE l.publication_id = ? AND w.revision_id IN (SELECT value FROM json_each(?)) ORDER BY w.ordinal`,
      )
      .all(publicationID, ids),
  )
  const nodes = indexRows(
    ctx.sqlite
      .query<
        {
          revision_id: number
          workflow_id: string
          node_id: string
          agent_id: string
          description: string
          en_description: string
          zh_description: string
        },
        [number, string]
      >(
        `SELECT n.revision_id, n.workflow_id, n.node_id, n.agent_id, n.description, l.en_description, l.zh_description
         FROM squad_workflow_node n JOIN publication_workflow_node_locale l USING (revision_id, workflow_id, node_id)
         WHERE l.publication_id = ? AND n.revision_id IN (SELECT value FROM json_each(?)) ORDER BY n.ordinal`,
      )
      .all(publicationID, ids),
  )
  const dependencies = indexRows(
    ctx.sqlite
      .query<
        { revision_id: number; workflow_id: string; node_id: string; depends_on_node_id: string },
        [string]
      >(`SELECT d.revision_id, d.workflow_id, d.node_id, d.depends_on_node_id FROM squad_workflow_dependency d WHERE d.revision_id IN (SELECT value FROM json_each(?)) ORDER BY d.ordinal`)
      .all(ids),
  )
  return bases.map((row) => {
    const en = locales(row.revision_id).find((item) => item.locale === "en")
    const zh = locales(row.revision_id).find((item) => item.locale === "zh-CN")
    if (!en || !zh)
      throw new WebsiteRegistryIntegrityError(
        `Revision ${row.revision_id} is missing its required bilingual projection`,
      )
    return {
      identity: { namespace: row.namespace, id: row.squad_id, version: row.version, digest: row.package_digest },
      name: row.name,
      label: row.label,
      displayLabel: { root: en.label, "zh-cn": zh.label },
      canonicalDescription: row.canonical_description,
      canonicalSelectorSummary: row.canonical_selector_summary,
      description: { root: en.description, "zh-cn": zh.description },
      selectorSummary: { root: en.selector_summary, "zh-cn": zh.selector_summary },
      pillars: pillars(row.revision_id).map((item) => item.pillar),
      agents: agents(row.revision_id).map((item) => ({
        id: item.agent_id,
        label: item.label,
        description: item.description ?? undefined,
        baseRole: item.base_role,
        displayLabel: { root: item.en_label, "zh-cn": item.zh_label },
        localizedDescription: { root: item.en_description ?? undefined, "zh-cn": item.zh_description ?? undefined },
      })),
      workflows: workflows(row.revision_id).map((workflow) => ({
        id: workflow.workflow_id,
        label: workflow.label,
        description: workflow.description,
        displayLabel: { root: workflow.en_label, "zh-cn": workflow.zh_label },
        localizedDescription: { root: workflow.en_description, "zh-cn": workflow.zh_description },
        nodes: nodes(row.revision_id)
          .filter((node) => node.workflow_id === workflow.workflow_id)
          .map((node) => ({
            id: node.node_id,
            agentID: node.agent_id,
            description: node.description,
            localizedDescription: { root: node.en_description, "zh-cn": node.zh_description },
            dependsOn: dependencies(row.revision_id)
              .filter(
                (dependency) => dependency.workflow_id === workflow.workflow_id && dependency.node_id === node.node_id,
              )
              .map((dependency) => dependency.depends_on_node_id),
          })),
      })),
      projectedCapabilities: { skills: row.projected_skills, tools: row.projected_tools, mcp: row.projected_mcp },
      packageOwnedCapabilities: { skills: row.package_skills, tools: row.package_tools, mcp: row.package_mcp },
      configuration: { fields: row.configuration_fields, required: row.configuration_required },
    }
  })
}
