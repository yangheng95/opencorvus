import { Hono, type Context } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import z from "zod"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { GatewayRsiDaemon } from "@/rsi/gateway-daemon"
import { GenomeRepository, GenomeSmokeBootError } from "@/rsi/genome-repo"
import { GenomeOverlayResolver } from "@/rsi/overlay-resolver"
import { SkillCrystallizer } from "@/rsi/skill-crystallizer"
import {
  GenomeBudgetExhaustedError,
  GenomeConflictError,
  GenomeRepositoryCorruptError,
  RsiAssetContentResponseSchema,
  RsiAuditActionSchema,
  RsiAuditLogsResponseSchema,
  RsiEvolveRequestSchema,
  RsiEvolveResponseSchema,
  RsiGenerationDiffResponseSchema,
  RsiGenerationItemSchema,
  RsiOverviewResponseSchema,
  RsiPointerSummarySchema,
  RsiPolicyUpdateRequestSchema,
  RsiPromoteRequestSchema,
  RsiRollbackRequestSchema,
  RsiScopeSchema,
  RsiSkillActionRequestSchema,
  RsiSkillItemSchema,
} from "@/rsi/types"
import { NotFoundError } from "@/storage/db"
import { badRequestBody, BAD_REQUEST_SCHEMA } from "../error"
import { validator } from "@/server/validator"

function resolveContextualProjectID(input?: { directory?: string; projectID?: string }): string | null {
  if (input?.projectID?.trim()) {
    const id = input.projectID.trim()
    const known = Project.list().find((p) => p.id === id)
    if (known) return known.id
    const current = Instance.current()
    if (current?.project?.id === id) return id
    throw new NotFoundError({ message: `Registered project not found for projectID ${JSON.stringify(id)}` })
  }
  if (input?.directory?.trim()) {
    const found = Project.findByRegisteredDirectory(input.directory.trim())
    return found ? found.project.id : null
  }
  return Instance.current()?.project?.id ?? null
}

function handleRsiDomainError(c: Context, err: unknown) {
  const message = err instanceof Error ? err.message : String(err)
  if (err instanceof GenomeConflictError) {
    return c.json(
      {
        error: {
          code: err.code,
          message: err.message,
          scopeKey: err.scopeKey,
          expectedCommit: err.expectedCommit,
          actualCommit: err.actualCommit,
        },
      },
      409,
    )
  }
  if (err instanceof GenomeSmokeBootError) {
    return c.json(
      {
        error: {
          code: err.data.code,
          message: err.data.message,
          scopeKey: err.data.scopeKey,
        },
      },
      422,
    )
  }
  if (err instanceof GenomeBudgetExhaustedError) {
    return c.json(
      {
        error: {
          code: err.code,
          message: err.message,
          scopeKey: err.scopeKey,
          dailyBudgetUsd: err.dailyBudgetUsd,
          committedUsd: err.committedUsd,
        },
      },
      429,
    )
  }
  if (err instanceof GenomeRepositoryCorruptError) {
    return c.json(
      {
        error: {
          code: err.code,
          message: err.message,
          scopeKey: err.scopeKey,
        },
      },
      503,
    )
  }
  if (err instanceof NotFoundError) {
    return c.json({ error: { code: "not_found", message } }, 404)
  }
  return c.json(badRequestBody(message), 400)
}

const OverviewQuerySchema = z.object({
  directory: z.string().optional(),
  projectID: z.string().min(1).optional(),
  scope: RsiScopeSchema.optional(),
})

const GenerationsQuerySchema = z.object({
  directory: z.string().optional(),
  projectID: z.string().min(1).optional(),
  scope: RsiScopeSchema.default("global"),
  limit: z.coerce.number().int().min(1).max(100).default(25),
})

const GenerationDiffQuerySchema = z.object({
  directory: z.string().optional(),
  projectID: z.string().min(1).optional(),
  scope: RsiScopeSchema.default("global"),
  commitSha: z.string().min(1),
  baseCommitSha: z.string().optional(),
})

const AssetContentQuerySchema = z.object({
  scope: RsiScopeSchema.default("global"),
  directory: z.string().optional(),
  projectID: z.string().min(1).optional(),
  path: z.string().min(1),
})

const SkillsQuerySchema = z.object({
  directory: z.string().optional(),
  projectID: z.string().min(1).optional(),
})

const LogsQuerySchema = z.object({
  scope: RsiScopeSchema.optional(),
  directory: z.string().optional(),
  projectID: z.string().min(1).optional(),
  action: RsiAuditActionSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
})

const PointerEnvelopeSchema = z
  .object({
    pointer: RsiPointerSummarySchema,
  })
  .strict()

const GenerationsListResponseSchema = z
  .object({
    generations: z.array(RsiGenerationItemSchema),
  })
  .strict()

const SkillsListResponseSchema = z
  .object({
    skills: z.array(RsiSkillItemSchema),
  })
  .strict()

const SkillActionResponseSchema = z
  .object({
    skill: RsiSkillItemSchema.nullable(),
  })
  .strict()

export function createRsiRoutes(surface: "global" | "gateway") {
  const op = (name: string) => `${surface}.rsi.${name}`
  const badRequest = {
    description: "Invalid RSI Genome request",
    content: { "application/json": { schema: resolver(BAD_REQUEST_SCHEMA) } },
  }

  return new Hono()
    .get(
      "/overview",
      describeRoute({
        summary: "Get RSI Harness Genome overview",
        description:
          "Returns active Global and Project Git Genome pointers, asset inventory counts, cross-session friction clusters, scope-consistent living evaluation bank breakdown, crystallized skill telemetry, and recent generations.",
        operationId: op("overview"),
        responses: {
          200: {
            description: "RSI Harness Genome overview",
            content: { "application/json": { schema: resolver(RsiOverviewResponseSchema) } },
          },
          400: badRequest,
        },
      }),
      validator("query", OverviewQuerySchema),
      async (c) => {
        const query = c.req.valid("query")
        try {
          const projectID = resolveContextualProjectID({ directory: query.directory, projectID: query.projectID })
          const overview = await GatewayRsiDaemon.overview({
            directory: query.directory,
            projectID,
            scope: query.scope,
          })
          return c.json(overview)
        } catch (err) {
          return handleRsiDomainError(c, err)
        }
      },
    )
    .get(
      "/generations",
      describeRoute({
        summary: "List RSI Genome generations",
        description: "Lists Git-backed Genome generations and Pareto frontier status for Global or Project scope.",
        operationId: op("generations"),
        responses: {
          200: {
            description: "RSI Genome generations",
            content: { "application/json": { schema: resolver(GenerationsListResponseSchema) } },
          },
          400: badRequest,
        },
      }),
      validator("query", GenerationsQuerySchema),
      async (c) => {
        const query = c.req.valid("query")
        try {
          const projectID =
            query.scope === "project"
              ? resolveContextualProjectID({ directory: query.directory, projectID: query.projectID })
              : null
          if (query.scope === "project" && !projectID) {
            return c.json({ generations: [] })
          }
          const generations = await GenomeRepository.listGenerations({
            scope: query.scope,
            projectID,
            limit: query.limit,
          })
          return c.json({ generations })
        } catch (err) {
          return handleRsiDomainError(c, err)
        }
      },
    )
    .get(
      "/generation/diff",
      describeRoute({
        summary: "Read Git diff for a Genome generation",
        description: "Returns the unified Git diff between a Genome generation commit and its parent or specified base commit.",
        operationId: op("generationDiff"),
        responses: {
          200: {
            description: "Unified Git diff for Genome generation",
            content: { "application/json": { schema: resolver(RsiGenerationDiffResponseSchema) } },
          },
          400: badRequest,
        },
      }),
      validator("query", GenerationDiffQuerySchema),
      async (c) => {
        const query = c.req.valid("query")
        try {
          const projectID =
            query.scope === "project"
              ? resolveContextualProjectID({ directory: query.directory, projectID: query.projectID })
              : null
          const diff = await GatewayRsiDaemon.generationDiff({
            scope: query.scope,
            directory: query.directory,
            projectID,
            commitSha: query.commitSha,
            baseCommitSha: query.baseCommitSha,
          })
          return c.json(diff)
        } catch (err) {
          return handleRsiDomainError(c, err)
        }
      },
    )
    .get(
      "/asset",
      describeRoute({
        summary: "Read scope-bound Genome asset content",
        description:
          "Resolves an evolvable prompt, skill, micro-tool, hook, or meta-policy asset strictly for the requested scope and returns its baseCommit for optimistic compare-and-swap editing.",
        operationId: op("asset"),
        responses: {
          200: {
            description: "Resolved Genome asset content",
            content: { "application/json": { schema: resolver(RsiAssetContentResponseSchema) } },
          },
          400: badRequest,
        },
      }),
      validator("query", AssetContentQuerySchema),
      async (c) => {
        const query = c.req.valid("query")
        try {
          const projectID =
            query.scope === "project"
              ? resolveContextualProjectID({ directory: query.directory, projectID: query.projectID })
              : null
          return c.json(
            GenomeOverlayResolver.readAssetContent({
              scope: query.scope,
              path: query.path,
              projectID,
            }),
          )
        } catch (err) {
          return handleRsiDomainError(c, err)
        }
      },
    )
    .post(
      "/evolve",
      describeRoute({
        summary: "Trigger on-demand RSI skill crystallization, evolution, or ablation pruning",
        description:
          "Executes an immediate streaming fast-loop skill crystallization, slow-loop regularized evolution cycle, or ablation pruning pass.",
        operationId: op("evolve"),
        responses: {
          200: {
            description: "RSI cycle execution result",
            content: { "application/json": { schema: resolver(RsiEvolveResponseSchema) } },
          },
          400: badRequest,
        },
      }),
      validator("json", RsiEvolveRequestSchema),
      async (c) => {
        const body = c.req.valid("json")
        try {
          const projectID = resolveContextualProjectID({ directory: body.directory, projectID: body.projectID })
          return c.json(await GatewayRsiDaemon.triggerEvolution({ ...body, projectID }))
        } catch (err) {
          return handleRsiDomainError(c, err)
        }
      },
    )
    .post(
      "/promote",
      describeRoute({
        summary: "Promote a staged L2 Genome generation commit",
        description: "Verifies Smoke Boot and atomically promotes a staged Tier 3 or Tier 4 Genome commit to active_commit.",
        operationId: op("promote"),
        responses: {
          200: {
            description: "Updated Genome pointer",
            content: { "application/json": { schema: resolver(PointerEnvelopeSchema) } },
          },
          400: badRequest,
        },
      }),
      validator("json", RsiPromoteRequestSchema),
      async (c) => {
        const body = c.req.valid("json")
        try {
          const projectID = resolveContextualProjectID({ directory: body.directory, projectID: body.projectID })
          const pointer = await GatewayRsiDaemon.promote({ ...body, projectID })
          return c.json({ pointer })
        } catch (err) {
          return handleRsiDomainError(c, err)
        }
      },
    )
    .post(
      "/rollback",
      describeRoute({
        summary: "Atomically roll back Genome pointer",
        description:
          'Atomically switches active_commit to "last_known_good", "factory" baseline, or an exact historical Git commit SHA.',
        operationId: op("rollback"),
        responses: {
          200: {
            description: "Rolled-back Genome pointer",
            content: { "application/json": { schema: resolver(PointerEnvelopeSchema) } },
          },
          400: badRequest,
        },
      }),
      validator("json", RsiRollbackRequestSchema),
      async (c) => {
        const body = c.req.valid("json")
        try {
          const projectID = resolveContextualProjectID({ directory: body.directory, projectID: body.projectID })
          const pointer = await GatewayRsiDaemon.rollback({ ...body, projectID })
          return c.json({ pointer })
        } catch (err) {
          return handleRsiDomainError(c, err)
        }
      },
    )
    .patch(
      "/policy",
      describeRoute({
        summary: "Update RSI policy settings or commit an operator Genome asset override",
        description:
          "Updates auto-evolution toggle, daily USD budget, or commits a Smoke-Boot-verified asset override directly into the Global or Project Genome repository.",
        operationId: op("updatePolicy"),
        responses: {
          200: {
            description: "Updated Genome pointer",
            content: { "application/json": { schema: resolver(PointerEnvelopeSchema) } },
          },
          400: badRequest,
        },
      }),
      validator("json", RsiPolicyUpdateRequestSchema),
      async (c) => {
        const body = c.req.valid("json")
        try {
          const projectID = resolveContextualProjectID({ directory: body.directory, projectID: body.projectID })
          const pointer = await GatewayRsiDaemon.updatePolicyAndAsset({ ...body, projectID })
          return c.json({ pointer })
        } catch (err) {
          return handleRsiDomainError(c, err)
        }
      },
    )
    .get(
      "/skills",
      describeRoute({
        summary: "List crystallized and evolved Genome skills with telemetry",
        description: "Lists Global and Project Genome skills along with invocation, win-rate, and token-overhead telemetry.",
        operationId: op("skills"),
        responses: {
          200: {
            description: "Crystallized and evolved skills",
            content: { "application/json": { schema: resolver(SkillsListResponseSchema) } },
          },
          400: badRequest,
        },
      }),
      validator("query", SkillsQuerySchema),
      async (c) => {
        const query = c.req.valid("query")
        try {
          const projectID = resolveContextualProjectID({ directory: query.directory, projectID: query.projectID })
          return c.json({ skills: SkillCrystallizer.listSkills({ projectID }) })
        } catch (err) {
          return handleRsiDomainError(c, err)
        }
      },
    )
    .post(
      "/skills/action",
      describeRoute({
        summary: "Govern a crystallized Genome skill (activate, promote_global, or archive)",
        description:
          "Promotes a sanitized project skill to Global Genome, activates an experimental skill, or archives and prunes a low-utility skill.",
        operationId: op("skillAction"),
        responses: {
          200: {
            description: "Updated skill telemetry record",
            content: { "application/json": { schema: resolver(SkillActionResponseSchema) } },
          },
          400: badRequest,
        },
      }),
      validator("json", RsiSkillActionRequestSchema),
      async (c) => {
        const body = c.req.valid("json")
        try {
          const projectID = resolveContextualProjectID({ directory: body.directory, projectID: body.projectID })
          const skill = await GatewayRsiDaemon.skillAction({ ...body, projectID })
          return c.json({ skill })
        } catch (err) {
          return handleRsiDomainError(c, err)
        }
      },
    )
    .get(
      "/logs",
      describeRoute({
        summary: "List durable RSI operation audit logs",
        description:
          "Returns sanitized durable audit log records for all RSI evolutions, skill crystallizations, rollbacks, promotions, policy/settings updates, asset edits, and skill actions.",
        operationId: op("logs"),
        responses: {
          200: {
            description: "RSI audit log entries",
            content: { "application/json": { schema: resolver(RsiAuditLogsResponseSchema) } },
          },
          400: badRequest,
        },
      }),
      validator("query", LogsQuerySchema),
      async (c) => {
        const query = c.req.valid("query")
        try {
          const projectID =
            query.scope === "project"
              ? resolveContextualProjectID({ directory: query.directory, projectID: query.projectID })
              : null
          const logs = GatewayRsiDaemon.listLogs({
            scope: query.scope,
            directory: query.directory,
            projectID,
            action: query.action,
            limit: query.limit,
          })
          return c.json({ logs })
        } catch (err) {
          return handleRsiDomainError(c, err)
        }
      },
    )
}
