import { type PublicSquadRecord } from "../content/public-market"
import { sha256 } from "./website-registry-schema"
import { RegistryConnection } from "./website-registry-connection"
import {
  canonicalWebsiteRegistryJSON,
  type WebsiteRegistrySeedPackage,
  WebsiteRegistryConflictError,
  WebsiteRegistryIntegrityError,
} from "./website-registry-contract"

export type BaseRow = {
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

export function revisionProjection(ctx: RegistryConnection, revisionID: number) {
  const base = ctx.sqlite
    .query<
      {
        namespace: string
        squad_id: string
        version: string
        package_digest: string
        facts_sha256: string
        disposition: WebsiteRegistrySeedPackage["disposition"]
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
        archive_path: string
        archive_sha256: string
        archive_bytes: number
        archive_files: number
      },
      [number]
    >(
      `SELECT r.namespace, r.squad_id, r.version, r.package_digest, r.facts_sha256, r.disposition,
      r.name, r.label, r.canonical_description, r.canonical_selector_summary,
      r.projected_skills, r.projected_tools, r.projected_mcp, r.package_skills, r.package_tools, r.package_mcp,
      r.configuration_fields, r.configuration_required, r.archive_path,
      a.sha256 AS archive_sha256, a.bytes AS archive_bytes, a.file_count AS archive_files
      FROM squad_revision r JOIN archive a ON a.sha256 = r.archive_sha256 WHERE r.id = ?`,
    )
    .get(revisionID)
  if (!base) throw new WebsiteRegistryIntegrityError(`Website Registry revision ${revisionID} is missing`)
  const locales = ctx.sqlite
    .query<
      { locale: "en" | "zh-CN"; label: string; description: string; selector_summary: string },
      [number]
    >("SELECT locale, label, description, selector_summary FROM squad_revision_locale WHERE revision_id = ? ORDER BY locale")
    .all(revisionID)
  const pillars = ctx.sqlite
    .query<
      { pillar: "code" | "work" },
      [number]
    >("SELECT pillar FROM squad_revision_pillar WHERE revision_id = ? ORDER BY ordinal")
    .all(revisionID)
  const agents = ctx.sqlite
    .query<
      {
        agent_id: string
        label: string
        description: string | null
        base_role: string
        zh_label: string
        zh_description: string | null
      },
      [number]
    >("SELECT agent_id, label, description, base_role, zh_label, zh_description FROM squad_agent WHERE revision_id = ? ORDER BY ordinal")
    .all(revisionID)
  const workflows = ctx.sqlite
    .query<
      { workflow_id: string; label: string; description: string; zh_label: string; zh_description: string },
      [number]
    >("SELECT workflow_id, label, description, zh_label, zh_description FROM squad_workflow WHERE revision_id = ? ORDER BY ordinal")
    .all(revisionID)
  const nodes = ctx.sqlite
    .query<
      { workflow_id: string; node_id: string; agent_id: string; description: string; zh_description: string },
      [number]
    >("SELECT workflow_id, node_id, agent_id, description, zh_description FROM squad_workflow_node WHERE revision_id = ? ORDER BY workflow_id, ordinal")
    .all(revisionID)
  const dependencies = ctx.sqlite
    .query<
      { workflow_id: string; node_id: string; depends_on_node_id: string },
      [number]
    >("SELECT workflow_id, node_id, depends_on_node_id FROM squad_workflow_dependency WHERE revision_id = ? ORDER BY workflow_id, node_id, ordinal")
    .all(revisionID)
  const projection = {
    identity: { namespace: base.namespace, id: base.squad_id, version: base.version, digest: base.package_digest },
    name: base.name,
    label: base.label,
    description: base.canonical_description,
    selectorSummary: base.canonical_selector_summary,
    pillars: pillars.map((item) => item.pillar),
    agents: agents.map((agent) => ({
      id: agent.agent_id,
      label: agent.label,
      ...(agent.description === null ? {} : { description: agent.description }),
      baseRole: agent.base_role,
      displayLabel: { root: agent.label, "zh-cn": agent.zh_label },
      localizedDescription: {
        ...(agent.description === null ? {} : { root: agent.description }),
        ...(agent.zh_description === null ? {} : { "zh-cn": agent.zh_description }),
      },
    })),
    workflows: workflows.map((workflow) => ({
      id: workflow.workflow_id,
      label: workflow.label,
      description: workflow.description,
      nodes: nodes
        .filter((node) => node.workflow_id === workflow.workflow_id)
        .map((node) => ({
          id: node.node_id,
          agentID: node.agent_id,
          description: node.description,
          dependsOn: dependencies
            .filter(
              (dependency) => dependency.workflow_id === workflow.workflow_id && dependency.node_id === node.node_id,
            )
            .map((dependency) => dependency.depends_on_node_id),
          localizedDescription: { root: node.description, "zh-cn": node.zh_description },
        })),
      displayLabel: { root: workflow.label, "zh-cn": workflow.zh_label },
      localizedDescription: { root: workflow.description, "zh-cn": workflow.zh_description },
    })),
    projectedCapabilities: { skills: base.projected_skills, tools: base.projected_tools, mcp: base.projected_mcp },
    packageOwnedCapabilities: { skills: base.package_skills, tools: base.package_tools, mcp: base.package_mcp },
    configuration: { fields: base.configuration_fields, required: base.configuration_required },
    disposition: base.disposition,
    archive: {
      path: base.archive_path,
      sha256: base.archive_sha256,
      bytes: base.archive_bytes,
      files: base.archive_files,
    },
    locales: locales.map((locale) => ({
      locale: locale.locale,
      label: locale.label,
      description: locale.description,
      selectorSummary: locale.selector_summary,
    })),
  }
  return { projection, factsSha256: base.facts_sha256 }
}

export function assertRevisionProjection(
  ctx: RegistryConnection,
  revisionID: number,
  entry?: WebsiteRegistrySeedPackage,
) {
  const stored = revisionProjection(ctx, revisionID)
  const storedJSON = canonicalWebsiteRegistryJSON(stored.projection)
  if (sha256(storedJSON) !== stored.factsSha256) {
    throw new WebsiteRegistryIntegrityError(`Normalized Website Registry facts drifted for revision ${revisionID}`)
  }
  if (entry) {
    const { factsSha256, ...expected } = entry
    if (stored.factsSha256 !== factsSha256 || storedJSON !== canonicalWebsiteRegistryJSON(expected)) {
      throw new WebsiteRegistryConflictError(
        `Immutable normalized facts conflict for ${entry.identity.namespace}/${entry.identity.id}@${entry.identity.version}`,
      )
    }
  }
}

export function selectRevisions(
  ctx: RegistryConnection,
  publicationID: number,
  identity?: { namespace: string; id: string },
) {
  const select = `SELECT r.id AS revision_id, r.namespace, r.squad_id, r.version, r.package_digest, r.name, r.label, r.canonical_description, r.canonical_selector_summary, r.projected_skills, r.projected_tools, r.projected_mcp, r.package_skills, r.package_tools, r.package_mcp, r.configuration_fields, r.configuration_required
      FROM squad_revision r JOIN publication_revision pr ON pr.revision_id=r.id WHERE pr.publication_id=?`
  if (identity)
    return ctx.sqlite
      .query<BaseRow, [number, string, string]>(select + " AND r.namespace=? AND r.squad_id=? LIMIT 1")
      .all(publicationID, identity.namespace, identity.id)
  return ctx.sqlite
    .query<BaseRow, [number]>(select + " ORDER BY r.label COLLATE NOCASE,r.namespace,r.squad_id")
    .all(publicationID)
}

export function projectRevisions(ctx: RegistryConnection, bases: BaseRow[]): PublicSquadRecord[] {
  if (!bases.length) return []
  const ids = JSON.stringify(bases.map((row) => row.revision_id))
  const locales = indexRows(
    ctx.sqlite
      .query<
        { revision_id: number; locale: "en" | "zh-CN"; label: string; description: string; selector_summary: string },
        [string]
      >(`SELECT l.revision_id, l.locale, l.label, l.description, l.selector_summary FROM squad_revision_locale l WHERE l.revision_id IN (SELECT value FROM json_each(?))`)
      .all(ids),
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
          zh_label: string
          zh_description: string | null
        },
        [string]
      >(
        `SELECT a.revision_id, a.agent_id, a.label, a.description, a.base_role, a.zh_label, a.zh_description FROM squad_agent a WHERE a.revision_id IN (SELECT value FROM json_each(?)) ORDER BY a.ordinal`,
      )
      .all(ids),
  )
  const workflows = indexRows(
    ctx.sqlite
      .query<
        {
          revision_id: number
          workflow_id: string
          label: string
          description: string
          zh_label: string
          zh_description: string
        },
        [string]
      >(
        `SELECT w.revision_id, w.workflow_id, w.label, w.description, w.zh_label, w.zh_description FROM squad_workflow w WHERE w.revision_id IN (SELECT value FROM json_each(?)) ORDER BY w.ordinal`,
      )
      .all(ids),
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
          zh_description: string
        },
        [string]
      >(
        `SELECT n.revision_id, n.workflow_id, n.node_id, n.agent_id, n.description, n.zh_description FROM squad_workflow_node n WHERE n.revision_id IN (SELECT value FROM json_each(?)) ORDER BY n.ordinal`,
      )
      .all(ids),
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
        displayLabel: { root: item.label, "zh-cn": item.zh_label },
        localizedDescription: { root: item.description ?? undefined, "zh-cn": item.zh_description ?? undefined },
      })),
      workflows: workflows(row.revision_id).map((workflow) => ({
        id: workflow.workflow_id,
        label: workflow.label,
        description: workflow.description,
        displayLabel: { root: workflow.label, "zh-cn": workflow.zh_label },
        localizedDescription: { root: workflow.description, "zh-cn": workflow.zh_description },
        nodes: nodes(row.revision_id)
          .filter((node) => node.workflow_id === workflow.workflow_id)
          .map((node) => ({
            id: node.node_id,
            agentID: node.agent_id,
            description: node.description,
            localizedDescription: { root: node.description, "zh-cn": node.zh_description },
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
