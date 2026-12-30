import { PromptProfile } from "@/agent/prompt-profile"
import { Config } from "@/config/config"
import { ExpertSquadPackageManager } from "@/expert-squad/manager"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { Instance } from "@/project/instance"
import { SkillMount } from "@/skill/mounts"
import { SkillMountAgentIDSchema } from "@/skill/mount-config"
import { assertActiveProjectSession } from "../active-project-session"
import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import z from "zod"
import {
  AuthReadUnavailableResponse,
  ExpertSquadCatalogCursorErrorResponses,
  ExpertSquadCatalogInvalidRequestSchema,
  StoredConfigConflictResponse,
  errors,
  badRequestOrNamedErrorResponse,
  namedErrorResponse,
} from "../error"
import {
  ExpertSquadCatalogInspectionQuerySchema,
  ExpertSquadCatalogInspectionSchema,
  ExpertSquadCatalogPageSchema,
  ExpertSquadCatalogSchema,
  ExpertSquadCatalogSearchQuerySchema,
  ExpertSquadDiagnosticPageSchema,
  ExpertSquadInventoryStatusSchema,
  ExpertSquadSettingsDetailQuerySchema,
  ExpertSquadSettingsDetailSchema,
} from "@/expert-squad/catalog"
import { ExpertSquadIDSchema } from "@/expert-squad/id"
import { NotFoundError } from "@/storage/db"
import { ExpertSquadPackageError, CatalogQuery, PayloadMarketPage, PayloadMarketItem } from "./squad-route-contracts"
import { HttpEmptyQuery, httpQueryLimitWithDefault } from "../query-schema"
import { resolvedCatalog, packageRoute } from "./squad-route-operations"

const RoleQuery = SkillMount.MatrixQuery.omit({ refresh: true }).extend({ agentID: SkillMountAgentIDSchema })
const RoleCapabilities = SkillMount.Matrix.pick({
  scope: true, active_profile: true, projection_hash: true, disabled_default_mcp_servers: true,
}).extend({ agent: SkillMount.AgentEntry, grants: SkillMount.MatrixRow.shape.grants })

export function squadReads() {
  return new Hono()
    .get(
      "/catalog",
      describeRoute({
        summary: "Resolve the active expert-squad capability projection",
        description:
          "Returns only the active runtime projection for the current project or session. Use bounded search and exact inspection for inactive packages. Task sessions remain pinned to their creation-time package revision.",
        operationId: "expertSquad.catalog",
        responses: {
          200: {
            description: "Expert squad catalog",
            content: {
              "application/json": {
                schema: resolver(ExpertSquadCatalogSchema),
              },
            },
          },
          ...errors(400, 500),
          409: StoredConfigConflictResponse,
          503: AuthReadUnavailableResponse,
          404: namedErrorResponse("Expert Squad not found", "NotFoundError"),
        },
      }),
      validator("query", CatalogQuery),
      async (c) => {
        return c.json(await resolvedCatalog(c.req.valid("query")))
      },
    )
    .get(
      "/capabilities",
      describeRoute({
        summary: "Inspect one Expert Squad role and its Skill prerequisites",
        description: "Reports prospective eligibility separately from effective grants. Private stage tools are declarations until the matching Session has installed a runtime owner. Binding describes the factory, not approval for an invocation. Browser preview checks apply only to browser-visible reports.",
        operationId: "expertSquad.capabilities",
        responses: {
          200: {
            description: "Role capabilities from the project or session mount matrix",
            content: { "application/json": { schema: resolver(RoleCapabilities) } },
          },
          400: badRequestOrNamedErrorResponse("Invalid role or squad selection", "PromptProfileNotFoundError", "SkillMountReferenceError"),
          ...errors(404, 500),
          503: AuthReadUnavailableResponse,
        },
      }),
      validator("query", RoleQuery),
      async (c) => {
        const { agentID, ...query } = c.req.valid("query")
        if (query.sessionID) await assertActiveProjectSession(query.sessionID)
        const matrix = await SkillMount.matrix(query)
        const agent = matrix.agents.find(entry => entry.agent_id === agentID)
        const row = matrix.matrix.find(entry => entry.agent_id === agentID)
        if (!agent || !row) throw new NotFoundError({ message: `Expert Squad role not found: ${agentID}` })
        const { scope, active_profile, projection_hash, disabled_default_mcp_servers } = matrix
        return c.json({ scope, active_profile, projection_hash, disabled_default_mcp_servers, agent, grants: row.grants })
      },
    )
    .get(
      "/search",
      describeRoute({
        summary: "Search expert-squad declarations",
        description:
          "Returns at most twenty manifest-derived entries and an opaque cursor. Rich selector guidance and full package detail require exact follow-up requests.",
        operationId: "expertSquad.search",
        responses: {
          200: {
            description: "Bounded expert-squad search page",
            content: { "application/json": { schema: resolver(ExpertSquadCatalogPageSchema) } },
          },
          ...ExpertSquadCatalogCursorErrorResponses,
          ...errors(500),
        },
      }),
      validator("query", ExpertSquadCatalogSearchQuerySchema),
      async (c) => {
        const query = c.req.valid("query")
        const config = await Config.get()
        return c.json(
          await PromptProfileResolver.searchCatalog({
            projectDirectory: Instance.project.worktree,
            view: query.view,
            query: query.query,
            productPillar: query.productPillar,
            cursor: query.cursor,
            limit: query.limit,
            activeEffective: PromptProfile.activeID(config),
          }),
        )
      },
    )
    .get(
      "/inventory-status",
      describeRoute({
        summary: "Get expert-squad inventory status",
        description: "Returns declaration and diagnostic counts without package bodies or unbounded diagnostic arrays.",
        operationId: "expertSquad.inventoryStatus",
        responses: {
          200: {
            description: "Expert-squad inventory status",
            content: { "application/json": { schema: resolver(ExpertSquadInventoryStatusSchema) } },
          },
          ...errors(400, 500),
        },
      }),
      validator("query", HttpEmptyQuery),
      async (c) => c.json(await PromptProfileResolver.settingsInventory(Instance.project.worktree)),
    )
    .get(
      "/inspect",
      describeRoute({
        summary: "Inspect one expert-squad declaration",
        description:
          'Returns bounded selector and workflow guidance for one exact effective or physical installation identity. Supply `namespace` if and only if `installationScope` is "project" or "global"; omit `namespace` when `installationScope` is "built_in" or omitted.',
        operationId: "expertSquad.inspect",
        responses: {
          200: {
            description: "Expert-squad declaration inspection",
            content: { "application/json": { schema: resolver(ExpertSquadCatalogInspectionSchema) } },
          },
          ...ExpertSquadCatalogCursorErrorResponses,
          ...errors(500),
          404: namedErrorResponse("Expert Squad not found", "NotFoundError"),
          409: namedErrorResponse(
            "Expert Squad catalog revision or concurrent inventory conflict",
            "ExpertSquadCatalogRevisionConflictError",
            "ExpertSquadCatalogConflictError",
          ),
        },
      }),
      validator("query", ExpertSquadCatalogInspectionQuerySchema),
      async (c) => {
        const query = c.req.valid("query")
        const selected = await PromptProfileResolver.catalogInspection({
          projectDirectory: Instance.project.worktree,
          id: query.id,
          installationScope: "installationScope" in query ? query.installationScope : undefined,
          namespace: "namespace" in query ? query.namespace : undefined,
          workflowCursor: query.workflowCursor,
          agentCursor: query.agentCursor,
        })
        if (!selected) throw new NotFoundError({ message: `Expert squad not found: ${query.id}` })
        return c.json(selected)
      },
    )
    .get(
      "/diagnostics",
      describeRoute({
        summary: "Page Expert Squad discovery diagnostics",
        description: "Returns at most 20 discovery issues or override warnings from the current catalog snapshot.",
        operationId: "expertSquad.diagnostics",
        responses: {
          200: {
            description: "Bounded Expert Squad diagnostics",
            content: { "application/json": { schema: resolver(ExpertSquadDiagnosticPageSchema) } },
          },
          ...ExpertSquadCatalogCursorErrorResponses,
          ...errors(500),
        },
      }),
      validator(
        "query",
        z.object({ cursor: z.string().min(1).optional(), limit: httpQueryLimitWithDefault(20, 20) }).strict(),
      ),
      async (c) => {
        const query = c.req.valid("query")
        return c.json(
          await PromptProfileResolver.catalogDiagnostics({
            projectDirectory: Instance.project.worktree,
            cursor: query.cursor,
            limit: query.limit,
          }),
        )
      },
    )
    .get(
      "/settings/detail",
      describeRoute({
        summary: "Load one full expert-squad settings declaration",
        description:
          'Loads README, selector instructions, digest, and runtime declaration only for one exact selected identity. Supply `namespace` if and only if `installationScope` is "project" or "global"; omit `namespace` for "built_in".',
        operationId: "expertSquad.settingsDetail",
        responses: {
          200: {
            description: "Exact expert-squad settings detail",
            content: { "application/json": { schema: resolver(ExpertSquadSettingsDetailSchema) } },
          },
          ...errors(400, 500),
          404: namedErrorResponse("Expert Squad not found", "NotFoundError"),
          409: namedErrorResponse(
            "Expert Squad catalog changed concurrently while loading settings detail",
            "ExpertSquadCatalogConflictError",
          ),
        },
      }),
      validator("query", ExpertSquadSettingsDetailQuerySchema),
      async (c) => {
        const query = c.req.valid("query")
        const detail = await packageRoute(() =>
          PromptProfileResolver.settingsDetail({
            projectDirectory: Instance.project.worktree,
            id: query.id,
            installationScope: query.installationScope,
            namespace: "namespace" in query ? query.namespace : undefined,
          }),
        )
        if (!detail) throw new NotFoundError({ message: `Expert squad not found: ${query.id}` })
        return c.json(detail)
      },
    )
    .get(
      "/market",
      describeRoute({
        summary: "Browse bundled expert squads",
        description:
          "Returns a bounded page of bundled expert squads. Installation scopes identify the exact market package. Available results exclude installed packages and identities blocked in the current project. Rich detail is loaded only for an exact selection.",
        operationId: "expertSquad.market",
        responses: {
          200: {
            description: "Expert squad market entries",
            content: {
              "application/json": {
                schema: resolver(PayloadMarketPage),
              },
            },
          },
          400: {
            description: "Invalid Expert Squad market request, cursor, or package",
            content: {
              "application/json": {
                schema: resolver(z.union([ExpertSquadCatalogInvalidRequestSchema, ExpertSquadPackageError.Schema])),
              },
            },
          },
          409: ExpertSquadCatalogCursorErrorResponses[409],
        },
      }),
      validator(
        "query",
        z
          .object({
            query: z.string().max(500).default(""),
            availability: z.enum(["all", "available", "installed"]).default("all"),
            productPillar: z.enum(["code", "work"]).optional(),
            cursor: z.string().min(1).optional(),
            limit: httpQueryLimitWithDefault(20, 20),
          })
          .strict(),
      ),
      async (c) => {
        const query = c.req.valid("query")
        const page = await packageRoute(() =>
          ExpertSquadPackageManager.payloadMarketPage({
            projectDirectory: Instance.project.worktree,
            query: query.query,
            availability: query.availability,
            productPillar: query.productPillar,
            cursor: query.cursor,
            limit: query.limit,
          }),
        )
        return c.json(
          PayloadMarketPage.parse({
            catalog_revision: page.catalogRevision,
            entries: page.entries.map((item) => ({
              namespace: item.namespace,
              id: item.id,
              name: item.name,
              label: item.label,
              description: item.description,
              version: item.version,
              product_pillars: item.productPillars,
              installation_scopes: item.installationScopes,
            })),
            next_cursor: page.nextCursor,
            total_count: page.totalCount,
          }),
        )
      },
    )
    .get(
      "/market/detail",
      describeRoute({
        summary: "Inspect one bundled expert squad",
        description:
          "Returns digest, selector, agents, capability counts, and exact installation revisions for one selection.",
        operationId: "expertSquad.marketDetail",
        responses: {
          200: {
            description: "Bundled expert-squad detail",
            content: { "application/json": { schema: resolver(PayloadMarketItem) } },
          },
          400: badRequestOrNamedErrorResponse("Expert squad market rejected", "ExpertSquadPackageError"),
          404: namedErrorResponse("Expert Squad not found", "NotFoundError"),
        },
      }),
      validator("query", z.object({ id: ExpertSquadIDSchema }).strict()),
      async (c) => {
        const item = await packageRoute(() =>
          ExpertSquadPackageManager.payloadMarketDetail({
            projectDirectory: Instance.project.worktree,
            id: c.req.valid("query").id,
          }),
        )
        if (!item)
          throw new NotFoundError({ message: `Expert squad market package not found: ${c.req.valid("query").id}` })
        return c.json(
          PayloadMarketItem.parse({
            namespace: item.namespace,
            id: item.id,
            name: item.name,
            label: item.label,
            description: item.description,
            version: item.version,
            product_pillars: item.productPillars,
            package_digest: item.packageDigest,
            selector_summary: item.selectorSummary,
            agents: item.agents.map((agent) => ({
              id: agent.id,
              label: agent.label,
              description: agent.description,
              base_role: agent.baseRole,
            })),
            skill_count: item.skillCount,
            tool_count: item.toolCount,
            mcp_count: item.mcpCount,
            installations: item.installations.map((installation) => ({
              installation_scope: installation.installationScope,
              installed_version: installation.installedVersion,
              installed_package_digest: installation.installedPackageDigest,
              update_available: installation.updateAvailable,
            })),
          }),
        )
      },
    )
}
