import { localizedHeaders } from "./website-api"
import type { BaseRow } from "./website-registry-revisions"
import { type PublicSquadRecord } from "../content/public-market"
import { sha256 } from "./website-registry-schema"
import { RegistryConnection } from "./website-registry-connection"
import { selectRevisions, projectRevisions } from "./website-registry-revisions"
import { activePublication } from "./website-registry-publication"

function presentation(
  record: Pick<PublicSquadRecord, "identity" | "name" | "pillars" | "projectedCapabilities">,
  label: string,
  description: string,
  selectorSummary: string,
) {
  const { identity, name, pillars, projectedCapabilities } = record
  return { identity, name, pillars, projectedCapabilities, label, description, selectorSummary }
}

export function registryResponse(representation: NonNullable<ReturnType<typeof projectRepresentation>>) {
  const body = JSON.stringify(representation)
  return new Response(body, {
    headers: localizedHeaders(representation.locale, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=30, must-revalidate",
      etag: `"${sha256(body)}"`,
    }),
  })
}

export function squads(ctx: RegistryConnection): PublicSquadRecord[] {
  return projectRevisions(ctx, selectRevisions(ctx, activePublication(ctx).id))
}

export function squad(ctx: RegistryConnection, namespace: string, id: string) {
  return projectRevisions(ctx, selectRevisions(ctx, activePublication(ctx).id, { namespace, id }))[0]
}

export function projectRepresentation(
  ctx: RegistryConnection,
  locale: "root" | "zh-cn",
  selection: { namespace: string; id: string } | { limit: number; offset: number },
) {
  const publication = activePublication(ctx)
  const language = locale === "root" ? "en" : "zh-CN"
  if ("namespace" in selection) {
    const [record] = projectRevisions(ctx, selectRevisions(ctx, publication.id, selection))
    if (!record) return
    return {
      protocol: "opencorvus/website-registry-detail@1",
      publication,
      locale: language,
      record: {
        ...presentation(
          record,
          record.displayLabel[locale],
          record.description[locale],
          record.selectorSummary[locale],
        ),
        packageOwnedCapabilities: record.packageOwnedCapabilities,
        configuration: record.configuration,
        agents: record.agents.map((agent) => ({
          id: agent.id,
          baseRole: agent.baseRole,
          label: agent.displayLabel[locale],
          description: agent.localizedDescription[locale],
        })),
        workflows: record.workflows.map((workflow) => ({
          id: workflow.id,
          label: workflow.displayLabel[locale],
          description: workflow.localizedDescription[locale],
          nodes: workflow.nodes.map((node) => ({
            id: node.id,
            agentID: node.agentID,
            dependsOn: node.dependsOn,
            description: node.localizedDescription[locale],
          })),
        })),
      },
    }
  }
  const { limit, offset } = selection
  // The list only needs counts, never workflow graphs or individual agents.
  const records = ctx.sqlite
    .query<
      BaseRow & {
        description: string
        display: string
        summary: string
        agents: number
        workflows: number
        pillars: string
      },
      [string, number, number, number]
    >(
      `
      SELECT r.*,l.label AS display,l.description,l.selector_summary AS summary,
        (SELECT count(*) FROM squad_agent a WHERE a.revision_id=r.id) AS agents,
        (SELECT count(*) FROM squad_workflow w WHERE w.revision_id=r.id) AS workflows,
        (SELECT json_group_array(pillar ORDER BY ordinal) FROM squad_revision_pillar p WHERE p.revision_id=r.id) AS pillars
      FROM (SELECT r.*, pr.projected_skills, pr.projected_tools, pr.projected_mcp FROM publication_revision pr JOIN squad_revision r ON r.id=pr.revision_id
        WHERE pr.publication_id=?2 ORDER BY r.label COLLATE NOCASE,r.namespace,r.squad_id LIMIT ?3 OFFSET ?4) r
      JOIN publication_locale l ON l.publication_id=?2 AND l.revision_id=r.id AND l.locale=?1
      ORDER BY r.label COLLATE NOCASE,r.namespace,r.squad_id`,
    )
    .all(language, publication.id, limit, offset)
    .map((row) => ({
      ...presentation(
        {
          identity: { namespace: row.namespace, id: row.squad_id, version: row.version, digest: row.package_digest },
          name: row.name,
          pillars: JSON.parse(row.pillars),
          projectedCapabilities: { skills: row.projected_skills, tools: row.projected_tools, mcp: row.projected_mcp },
        },
        row.display,
        row.description,
        row.summary,
      ),
      agents: row.agents,
      workflows: row.workflows,
    }))
  return {
    protocol: "opencorvus/website-registry-list@1",
    publication,
    locale: language,
    offset,
    limit,
    total: publication.total,
    records,
  }
}
