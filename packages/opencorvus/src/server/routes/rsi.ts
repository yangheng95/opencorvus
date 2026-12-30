import { decimalCursor, HttpEmptyQuery, HttpEventCursor, HttpOptionalDirectoryQuery, HttpQueryBoolean, httpQueryLimit } from "../query-schema"
import { sseEncodingResponses, createSerializedSSEWriter, streamGlobalSSE } from "../sse"
import { RsiConversation } from "@/rsi/conversation"
import { RsiEventFeed } from "@/rsi/event-feed"
import { Hono, type Context, type MiddlewareHandler, type Next } from "hono"
import { HTTPException } from "hono/http-exception"
import { describeRoute, resolver } from "hono-openapi"
import { Decimal } from "decimal.js"
import { visit as visitJson } from "jsonc-parser"
import { findDuplicateJsonObjectKey } from "../json-duplicate-key"
import { attachJsonBodyRequiredMetadata, wrapQueryValidatorWithReservedKeys } from "../validator"
import z from "zod"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { GatewayRsiDaemon } from "@/rsi/gateway-daemon"
import { GenomeRepository } from "@/rsi/genome-repo"
import { EffectiveGenome } from "@/rsi/effective-genome"
import { SkillCrystallizer } from "@/rsi/skill-crystallizer"
import {
  RsiDomainError,
  RsiConversationListResponseSchema,
  RsiConversationSnapshotSchema,
  RsiConversationStreamEventSchema,
  type RsiConversationStreamEvent,
  domainError,
  NonBlankOpaqueRefSchema,
  DeploymentRefSchema,
  RsiOperationSchema,
  RsiMutationSchema,
  RsiAssetEditRequestSchema,
  validateCanonicalGenomeAssetPath,
  RsiRevertRequestSchema,
  RsiEventPageSchema,
  RsiOperationDetailsSchema,
  errorStatuses,
  RsiAssetContentResponseSchema,
  RsiAuditActionSchema,
  RsiAuditLogsResponseSchema,
  RsiEvolveRequestSchema,
  RsiGenerationDiffResponseSchema,
  RsiGenerationItemSchema,
  RsiOverviewResponseSchema,
  RsiPolicyUpdateRequestSchema,
  RsiPromoteRequestSchema,
  RsiRollbackRequestSchema,
  RsiScopeSchema,
  RsiSkillActionRequestSchema,
  RsiBudgetResolveRequestSchema,
  RsiSkillItemSchema,
} from "@/rsi/types"
import { NotFoundError } from "@/storage/db"
import { selectProjectDirectory } from "@/server/directory"
import { validator as validate } from "hono-openapi"
import { RsiOperationStore as Store, type Command } from "@/rsi/operation-store"

function selectRsiDirectory(c: Context, queryDirectory?: string): string | undefined {
  return selectProjectDirectory({
    queryDirectory,
    queryDirectories: c.req.queries("directory"),
    headerDirectory: c.req.header("x-opencorvus-directory"),
  })
}

function resolveContextualProjectID(input?: { directory?: string; projectID?: string }): string | null {
  if (input?.projectID !== undefined && !input.projectID.trim()) throw new RsiDomainError("project_identity_required")
  if (input?.projectID?.trim()) {
    const id = input.projectID.trim()
    if (input.directory?.trim() && Project.findByRegisteredDirectory(input.directory.trim())?.project.id !== id)
      throw new RsiDomainError("invalid_request")
    const known = Project.list().find((p) => p.id === id)
    if (known) return known.id
    const current = Instance.current()
    if (current?.project?.id === id) return id
    throw new NotFoundError({ message: `Registered project not found for projectID ${JSON.stringify(id)}` })
  }
  if (input?.directory?.trim()) {
    const found = Project.findByRegisteredDirectory(input.directory.trim())
    if (found) return found.project.id
    throw new NotFoundError({ message: `Registered project not found for directory ${JSON.stringify(input.directory.trim())}` })
  }
  return Instance.current()?.project?.id ?? null
}

function resolveRsiReadScope(query: {
  scope?: "project" | "global"
  directory?: string
  projectID?: string
}): { scope: "project" | "global"; projectID: string | null } {
  if (query.scope === "global") {
    if (query.projectID !== undefined || query.directory !== undefined) throw new RsiDomainError("invalid_request")
    return { scope: "global", projectID: null }
  }
  const effectiveScope: "project" | "global" =
    query.scope ?? (query.projectID !== undefined || query.directory !== undefined ? "project" : "global")
  if (effectiveScope === "global") {
    return { scope: "global", projectID: null }
  }
  const projectID = resolveContextualProjectID(query)
  if (!projectID) throw new RsiDomainError("project_identity_required")
  return { scope: "project", projectID }
}

function handleRsiDomainError(c: Context, err: unknown) {
  const failure = err instanceof NotFoundError ? new RsiDomainError("project_not_found") : domainError(err)
  const body=failure.response()
  if(failure.code==="genome_corrupt" && failure.context.scopeKey) {
    const key=failure.context.scopeKey
    const actual=key==="global"?GenomeRepository.getDeploymentSync("global")?.deployment:
      GenomeRepository.getDeploymentSync("project",key.slice("project:".length))?.deployment
    if(actual) return c.json({error:{...body.error,actual}},failure.status)
  }
  return c.json(body, failure.status)
}
const ErrorSchema = z
  .strictObject({
    error: z.strictObject({
      code: z.enum(Object.keys(errorStatuses) as [string, ...string[]]),
      message: z.string(),
      correlationID: z.string(),
      scopeKey: z.string().optional(),
      operationID: z.string().optional(),
      expected: DeploymentRefSchema.optional(),
      actual: DeploymentRefSchema.optional(),
      affectedAssets: z.array(z.string()).optional(),
      subsequentActivations: z.array(z.string()).optional(),
      retainedFrom: z.number().optional(),
      earliestSeq: z.number().nullable().optional(),
      gap: z.object({ from: z.number(), to: z.number() }).optional(),
      history: z.string().optional(),
      retryable: z.boolean(),
    }),
  })
  .meta({ ref: "RsiDomainError" })
const errors = Object.fromEntries(
  [...new Set(Object.values(errorStatuses))].map((status) => [
    status,
    { description: "RSI domain error", content: { "application/json": { schema: resolver(ErrorSchema) } } },
  ]),
)
const rsiFatalUtf8Decoder = new TextDecoder("utf-8", { fatal: true })
const RSI_BUDGET_LIMIT_KEYS = new Set([
  "dailyBudgetUsd",
  "operationLimitUsd",
  "planLimitUsd",
  "gatewayDailyLimitUsd",
])

function findInvalidRsiBudgetLiteral(text: string): string | undefined {
  let depth = 0
  let currentKey: string | undefined
  let invalidKey: string | undefined
  visitJson(text, {
    onObjectBegin() {
      depth++
    },
    onObjectEnd() {
      if (depth === 1) currentKey = undefined
      depth--
    },
    onObjectProperty(property) {
      if (depth === 1) currentKey = property
    },
    onLiteralValue(value, offset, length) {
      if (invalidKey !== undefined || depth !== 1 || !currentKey || !RSI_BUDGET_LIMIT_KEYS.has(currentKey)) return
      if (typeof value !== "number") return
      const raw = text.slice(offset, offset + length).trim()
      if (raw.startsWith("-")) {
        invalidKey = currentKey
        return
      }
      try {
        const ExactDecimal = Decimal.clone({ precision: Math.max(64, raw.length + 12) })
        const micro = new ExactDecimal(raw).mul(1_000_000)
        if (!micro.isInteger() || micro.isNegative() || micro.gt(100_000 * 1_000_000)) {
          invalidKey = currentKey
        }
      } catch {
        invalidKey = currentKey
      }
    },
  })
  return invalidKey
}

function validator<T extends "json" | "query" | "param", S extends z.ZodType>(target: T, schema: S) {
  const inner = validate(target, schema, (result, c) => {
    if (result.success) return
    const data = result.data as Record<string, unknown> | undefined
    const issues = Array.isArray(result.error) ? result.error : []
    const firstIssue = issues[0]
    const issueMessage = firstIssue?.message
    const isObjectBody = Boolean(data && typeof data === "object" && !Array.isArray(data))
    const missingExpected =
      target === "json" &&
      isObjectBody &&
      !Object.hasOwn(data!, "expected") &&
      issues.some((issue) => Array.isArray(issue?.path) && issue.path.length === 1 && issue.path[0] === "expected")
    const missingProjectID =
      target === "json" &&
      isObjectBody &&
      data!.scope === "project" &&
      (!Object.hasOwn(data!, "projectID") ||
        (typeof data!.projectID === "string" && !data!.projectID.trim()))
    const code = missingExpected
      ? "deployment_precondition_required"
      : missingProjectID
        ? "project_identity_required"
        : "invalid_request"
    return handleRsiDomainError(c, new RsiDomainError(code, {}, issueMessage))
  })
  if (target === "query") return wrapQueryValidatorWithReservedKeys(inner, schema)
  if (target !== "json") return inner
  const wrapped: MiddlewareHandler = async (c, next) => {
    let text: string
    try {
      const bytes = await c.req.raw.clone().arrayBuffer()
      text = rsiFatalUtf8Decoder.decode(bytes)
    } catch (error) {
      if (error instanceof TypeError) {
        return handleRsiDomainError(c, new RsiDomainError("invalid_request", {}, "Request body must be valid UTF-8 JSON"))
      }
      throw error
    }
    const duplicateKey = text ? findDuplicateJsonObjectKey(text) : undefined
    if (duplicateKey !== undefined) {
      return handleRsiDomainError(
        c,
        new RsiDomainError("invalid_request", {}, `Duplicate JSON object key at "${duplicateKey}"`),
      )
    }
    const invalidBudgetKey = text ? findInvalidRsiBudgetLiteral(text) : undefined
    if (invalidBudgetKey !== undefined) {
      return handleRsiDomainError(
        c,
        new RsiDomainError("invalid_request", {}, `${invalidBudgetKey}: Budget limits must be whole microdollars`),
      )
    }
    return inner(c, next)
  }
  for (const symbol of Object.getOwnPropertySymbols(inner)) {
    ;(wrapped as unknown as Record<symbol, unknown>)[symbol] = (inner as unknown as Record<symbol, unknown>)[symbol]
  }
  return attachJsonBodyRequiredMetadata(wrapped, schema) as typeof inner
}

const RSI_READ_SCOPE_DESCRIPTION =
  'Target RSI scope ("global" or "project"). When omitted, defaults to "project" if projectID or directory is provided, otherwise "global".'

const OverviewQuerySchema = z.strictObject({
  directory: HttpOptionalDirectoryQuery.optional(),
  projectID: NonBlankOpaqueRefSchema.optional(),
  scope: RsiScopeSchema.optional().meta({ description: RSI_READ_SCOPE_DESCRIPTION }),
})

// Keep defaults on the numeric side of preprocessing so OpenAPI exposes them.
function pageLimit(max: number, initial: number) {
  const limit = httpQueryLimit(max)
  return z.pipe(limit.in, limit.out.default(initial))
}

const GenerationsQuerySchema = z.strictObject({
  directory: HttpOptionalDirectoryQuery.optional(),
  projectID: NonBlankOpaqueRefSchema.optional(),
  scope: RsiScopeSchema.optional().meta({ description: RSI_READ_SCOPE_DESCRIPTION }),
  limit: pageLimit(100, 25),
})

const GenerationDiffQuerySchema = z.strictObject({
  directory: HttpOptionalDirectoryQuery.optional(),
  projectID: NonBlankOpaqueRefSchema.optional(),
  scope: RsiScopeSchema.optional().meta({ description: RSI_READ_SCOPE_DESCRIPTION }),
  commitSha: z.string().regex(/^(factory|[0-9a-f]{40})$/),
  baseCommitSha: z
    .string()
    .regex(/^(factory|[0-9a-f]{40})$/)
    .optional(),
})

const AssetContentQuerySchema = z
  .strictObject({
    scope: RsiScopeSchema.optional().meta({ description: RSI_READ_SCOPE_DESCRIPTION }),
    directory: HttpOptionalDirectoryQuery.optional(),
    projectID: NonBlankOpaqueRefSchema.optional(),
    path: NonBlankOpaqueRefSchema,
  })
  .superRefine((value, ctx) => {
    validateCanonicalGenomeAssetPath(value.path, ctx, ["path"])
  })

const SkillsQuerySchema = z.strictObject({
  directory: HttpOptionalDirectoryQuery.optional(),
  projectID: NonBlankOpaqueRefSchema.optional(),
})

const LogsQuerySchema = z.strictObject({
  directory: HttpOptionalDirectoryQuery.optional(),
  scope: RsiScopeSchema.optional(),
  projectID: NonBlankOpaqueRefSchema.optional(),
  beforeSeq: decimalCursor(z.number().int().positive()).optional(),
  operationID: NonBlankOpaqueRefSchema.optional(),
  correlationID: NonBlankOpaqueRefSchema.optional(),
  action: RsiAuditActionSchema.optional(),
  limit: pageLimit(200, 50),
})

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

const ConversationsQuery = z.strictObject({
  ...OverviewQuerySchema.shape,
  limit: pageLimit(50, 20),
})
const ConversationParams = z.strictObject({ correlationID: NonBlankOpaqueRefSchema })
const streamResponses = {
  ...sseEncodingResponses,
  200: {
    description: "RSI Gateway conversation event stream",
    content: { "text/event-stream": { schema: resolver(RsiConversationStreamEventSchema) } },
  },
  ...errors,
}

async function requireConversation(c: Context, next: Next) {
  try {
    RsiConversation.assertExists(c.req.param("correlationID")!)
  } catch (err) {
    return handleRsiDomainError(c, err)
  }
  c.header("X-Accel-Buffering", "no")
  await next()
}

async function runConversationStream(
  correlationID: string,
  ...[stream, bind]: Parameters<Parameters<typeof streamGlobalSSE>[1]>
) {
  const finished = Promise.withResolvers<void>()
  let heartbeat: ReturnType<typeof setInterval> | undefined
  let pending: string[] | undefined = []
  let bytes = 0
  // Hono's writeSSE accepts data frames only. Queue comments through the same
  // serialized writer, without introducing a fifth JSON event on the wire.
  const writer = createSerializedSSEWriter(
    {
      get aborted() {
        return stream.aborted
      },
      abort: () => stream.abort(),
      async writeSSE(frame) {
        if (frame.data === "") await stream.write(": keepalive\n\n")
        else await stream.writeSSE(frame)
      },
    },
    () => finished.resolve(),
  )
  const unsubscribe = RsiConversation.subscribe(
    correlationID,
    bind((event: RsiConversationStreamEvent) => {
      const data = JSON.stringify(event)
      if (pending) {
        bytes += Buffer.byteLength(data)
        if (writer.withinCapacity(pending.length + 2, bytes)) pending.push(data)
      } else {
        void writer.write(data)
      }
    }),
  )
  function cleanup() {
    unsubscribe()
    clearInterval(heartbeat)
    writer.stop()
    finished.resolve()
  }
  stream.onAbort(cleanup)
  try {
    const { snapshot, cursor } = RsiConversation.readCommitted(correlationID)
    // The read is synchronous. Every event through this point is already in
    // the snapshot, even if later deltas have the same millisecond timestamp.
    pending.length = 0
    bytes = 0
    const connected: RsiConversationStreamEvent = { type: "conversation.connected", snapshot }
    await writer.write(JSON.stringify(connected))
    if (stream.aborted) return
    for (const data of pending) void writer.write(data)
    pending = undefined
    heartbeat = setInterval(
      bind(() => {
        try {
          const delta = RsiConversation.pollCommittedUpdates(correlationID, cursor)
          if (delta) {
            cursor.maxSeq = delta.maxSeq
            cursor.revision = delta.revision
            if (delta.snapshot) {
              void writer.write(JSON.stringify({ type: "state.updated", snapshot: delta.snapshot }))
            } else {
              for (const message of delta.messages)
                void writer.write(JSON.stringify({ type: "message.upsert", message }))
            }
          }
        } catch {
          // Keepalive continues even if a transient read error occurs.
        }
        void writer.write("")
      }),
      15_000,
    )
    heartbeat.unref?.()
    await finished.promise
  } finally {
    cleanup()
  }
}

export function createRsiRoutes(surface: "global" | "gateway") {
  const op = (name: string) => `${surface}.rsi.${name}`
  const operation = {
    description: "Durable RSI operation",
    content: { "application/json": { schema: resolver(RsiOperationSchema) } },
  }
  const app = new Hono()
  app.use("*", async (c, next) => {
    await next()
    if (!c.error) return
    const err = c.error
    if (err instanceof SyntaxError || (err instanceof HTTPException && err.status === 400)) {
      c.error = undefined
      c.res = handleRsiDomainError(
        c,
        new RsiDomainError("invalid_request", {}, err.message || "Malformed JSON in request body"),
      )
    }
  })
  if (surface === "global") {
    app.get(
      "/conversations/:correlationID/stream",
      describeRoute({
        summary: "Stream a Gateway evolution conversation",
        operationId: "global.rsi.conversationStream",
        responses: streamResponses,
      }),
      validator("query", HttpEmptyQuery),
      validator("param", ConversationParams),
      requireConversation,
      (c) => {
        const { correlationID } = c.req.valid("param")
        return streamGlobalSSE(c, (stream, bind) => runConversationStream(correlationID, stream, bind))
      },
    )
  } else {
    app.get(
      "/conversations/:correlationID/stream",
      describeRoute({
        summary: "Stream a Gateway evolution conversation",
        operationId: "gateway.rsi.conversationStream",
        responses: streamResponses,
      }),
      validator("query", HttpEmptyQuery),
      validator("param", ConversationParams),
      requireConversation,
      (c) => {
        const { correlationID } = c.req.valid("param")
        return streamGlobalSSE(c, (stream, bind) => runConversationStream(correlationID, stream, bind))
      },
    )
  }
  return app
    .get(
      "/conversations",
      describeRoute({
        summary: "List Gateway evolution conversations",
        operationId: op("conversations"),
        responses: {
          200: {
            description: "Recent evolution conversations ordered by activity",
            content: { "application/json": { schema: resolver(RsiConversationListResponseSchema) } },
          },
          ...errors,
        },
      }),
      validator("query", ConversationsQuery),
      (c) => {
        const query = c.req.valid("query")
        try {
          const directory = selectRsiDirectory(c, query.directory)
          const resolved = resolveRsiReadScope({ ...query, directory })
          return c.json(RsiConversation.list({ scope: resolved.scope, projectID: resolved.projectID, limit: query.limit }))
        } catch (err) {
          return handleRsiDomainError(c, err)
        }
      },
    )
    .get(
      "/conversations/:correlationID",
      describeRoute({
        summary: "Read a Gateway evolution conversation and its current deployment actions",
        operationId: op("conversation"),
        responses: {
          200: {
            description: "Evolution conversation snapshot",
            content: { "application/json": { schema: resolver(RsiConversationSnapshotSchema) } },
          },
          ...errors,
        },
      }),
      validator("param", ConversationParams),
      validator("query", HttpEmptyQuery),
      (c) => {
        try {
          return c.json(RsiConversation.get(c.req.valid("param").correlationID))
        } catch (err) {
          return handleRsiDomainError(c, err)
        }
      },
    )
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
          ...errors,
        },
      }),
      validator("query", OverviewQuerySchema),
      async (c) => {
        const query = c.req.valid("query")
        try {
          const directory = selectRsiDirectory(c, query.directory)
          const resolved = resolveRsiReadScope({ ...query, directory })
          const projectID =
            resolved.projectID ??
            (resolved.scope === "global" ? resolveContextualProjectID({ directory }) : null)
          const overview = await GatewayRsiDaemon.overview({
            directory,
            projectID,
            scope: resolved.scope,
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
        description:
          "Lists Git-backed Genome generations and quality-diversity elite status for Global or Project scope.",
        operationId: op("generations"),
        responses: {
          200: {
            description: "RSI Genome generations",
            content: { "application/json": { schema: resolver(GenerationsListResponseSchema) } },
          },
          ...errors,
        },
      }),
      validator("query", GenerationsQuerySchema),
      async (c) => {
        const query = c.req.valid("query")
        try {
          const directory = selectRsiDirectory(c, query.directory)
          const { scope, projectID } = resolveRsiReadScope({ ...query, directory })
          const generations = await GenomeRepository.listGenerations({
            scope,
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
        description:
          "Returns the unified Git diff between a Genome generation commit and its parent or specified base commit.",
        operationId: op("generationDiff"),
        responses: {
          200: {
            description: "Unified Git diff for Genome generation",
            content: { "application/json": { schema: resolver(RsiGenerationDiffResponseSchema) } },
          },
          ...errors,
        },
      }),
      validator("query", GenerationDiffQuerySchema),
      async (c) => {
        const query = c.req.valid("query")
        try {
          const directory = selectRsiDirectory(c, query.directory)
          const { scope, projectID } = resolveRsiReadScope({ ...query, directory })
          const diff = await GatewayRsiDaemon.generationDiff({
            scope,
            directory,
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
          ...errors,
        },
      }),
      validator("query", AssetContentQuerySchema),
      (c) => {
        const query = c.req.valid("query")
        try {
          const directory = selectRsiDirectory(c, query.directory)
          const { scope, projectID } = resolveRsiReadScope({ ...query, directory })
          // readAssetContent resolves the active deployment and reports a missing scope.
          return c.json(
            EffectiveGenome.readAssetContent({
              scope,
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
        summary: "RSI evolve",
        operationId: op("evolve"),
        responses: { 202: operation, ...errors },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", RsiEvolveRequestSchema),
      async (c) => {
        try {
          const request = { ...c.req.valid("json") } as Command
          return c.json(await GatewayRsiDaemon.submit("evolve", request, false), 202)
        } catch (error) {
          return handleRsiDomainError(c, error)
        }
      },
    )
    .post(
      "/assets/edit",
      describeRoute({
        summary: "RSI editAsset",
        operationId: op("editAsset"),
        responses: { 202: operation, ...errors },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", RsiAssetEditRequestSchema),
      async (c) => {
        try {
          const request = { ...c.req.valid("json") } as Command
          return c.json(await GatewayRsiDaemon.submit("edit", request, false), 202)
        } catch (error) {
          return handleRsiDomainError(c, error)
        }
      },
    )
    .post(
      "/promote",
      describeRoute({
        summary: "RSI promote",
        operationId: op("promote"),
        responses: { 200: operation, ...errors },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", RsiPromoteRequestSchema),
      async (c) => {
        try {
          const request = { ...c.req.valid("json") } as Command
          return c.json(await GatewayRsiDaemon.submit("approve", request, true), 200)
        } catch (error) {
          return handleRsiDomainError(c, error)
        }
      },
    )
    .post(
      "/rollback",
      describeRoute({
        summary: "RSI rollback",
        description:
          "Roll back the active deployment to a historical activation or the factory baseline. Selecting the exact currently active activation ID settles as noop (no_changes) without advancing revision; restoring via literal 'factory' or a distinct historical activation creates a new activation revision even when bytes match.",
        operationId: op("rollback"),
        responses: { 200: operation, ...errors },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", RsiRollbackRequestSchema),
      async (c) => {
        try {
          const request = { ...c.req.valid("json") } as Command
          return c.json(await GatewayRsiDaemon.submit("rollback", request, true), 200)
        } catch (error) {
          return handleRsiDomainError(c, error)
        }
      },
    )
    .post(
      "/revert",
      describeRoute({
        summary: "RSI revert",
        operationId: op("revert"),
        responses: { 202: operation, ...errors },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", RsiRevertRequestSchema),
      async (c) => {
        try {
          const request = { ...c.req.valid("json") } as Command
          return c.json(await GatewayRsiDaemon.submit("revert", request, false), 202)
        } catch (error) {
          return handleRsiDomainError(c, error)
        }
      },
    )
    .patch(
      "/policy",
      describeRoute({
        summary: "RSI updatePolicy",
        operationId: op("updatePolicy"),
        responses: { 200: operation, ...errors },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", RsiPolicyUpdateRequestSchema),
      async (c) => {
        try {
          const request = { ...c.req.valid("json") } as Command
          return c.json(await GatewayRsiDaemon.submit("policy", request, true), 200)
        } catch (error) {
          return handleRsiDomainError(c, error)
        }
      },
    )
    .post(
      "/skills/action",
      describeRoute({
        summary: "RSI skillAction",
        operationId: op("skillAction"),
        responses: { 202: operation, ...errors },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", RsiSkillActionRequestSchema),
      async (c) => {
        try {
          const request = { ...c.req.valid("json") } as Command
          return c.json(await GatewayRsiDaemon.submit("skill", request, false), 202)
        } catch (error) {
          return handleRsiDomainError(c, error)
        }
      },
    )
    .post(
      "/budget/resolve",
      describeRoute({
        summary: "RSI resolveBudget",
        operationId: op("resolveBudget"),
        responses: { 200: operation, ...errors },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", RsiBudgetResolveRequestSchema),
      async (c) => {
        try {
          const request = { ...c.req.valid("json") } as Command
          return c.json(await GatewayRsiDaemon.submit("budget_resolve", request, true), 200)
        } catch (error) {
          return handleRsiDomainError(c, error)
        }
      },
    )
    .post(
      "/operations/:id/cancel",
      describeRoute({
        summary: "RSI cancelOperation",
        operationId: op("cancelOperation"),
        responses: { 202: operation, ...errors },
      }),
      validator("param", z.strictObject({ id: NonBlankOpaqueRefSchema })),
      validator("query", HttpEmptyQuery),
      validator("json", RsiMutationSchema),
      async (c) => {
        try {
          const request: Command = { ...c.req.valid("json"), operationID: c.req.valid("param").id }
          const target = await GatewayRsiDaemon.submit("cancel", request, true)
          return c.json(target, 202)
        } catch (error) {
          return handleRsiDomainError(c, error)
        }
      },
    )
    .get(
      "/operations/:id",
      describeRoute({
        summary: "Inspect RSI operation and usage",
        operationId: op("operation"),
        responses: {
          200: {
            description: "Operation evidence chain",
            content: { "application/json": { schema: resolver(RsiOperationDetailsSchema) } },
          },
          ...errors,
        },
      }),
      validator("param", z.strictObject({ id: NonBlankOpaqueRefSchema })),
      validator("query", HttpEmptyQuery),
      (c) => {
        try {
          return c.json(Store.details(c.req.valid("param").id))
        } catch (error) {
          return handleRsiDomainError(c, error)
        }
      },
    )
    .get(
      "/events",
      describeRoute({
        summary: "Read ordered RSI audit events",
        operationId: op("events"),
        responses: {
          200: {
            description: "Durable event page",
            content: {
              "application/json": {
                schema: resolver(RsiEventPageSchema),
              },
            },
          },
          ...errors,
        },
      }),
      validator(
        "query",
        z
          .object({
            directory: HttpOptionalDirectoryQuery.optional(),
            after: HttpEventCursor.optional().meta({
              description: "Exclusive forward cursor within [retainedFrom, highWatermark]; values above highWatermark return 400 invalid_request.",
            }),
            scope: RsiScopeSchema.optional(),
            projectID: NonBlankOpaqueRefSchema.optional(),
            recover: HttpQueryBoolean.optional(),
            limit: pageLimit(200, 50),
          })
          .strict(),
      ),
      (c) => {
        try {
          const query = c.req.valid("query")
          const directory = selectRsiDirectory(c, query.directory)
          if (query.scope === "global" && (query.projectID !== undefined || directory !== undefined)) {
            throw new RsiDomainError("invalid_request")
          }
          const projectID =
            query.projectID !== undefined || directory !== undefined
              ? resolveContextualProjectID({ directory, projectID: query.projectID }) ?? undefined
              : undefined
          const scope = query.scope ?? (projectID !== undefined ? "project" : undefined)
          return c.json(RsiEventFeed.page({ ...query, ...(scope ? { scope } : {}), ...(projectID !== undefined ? { projectID } : {}) }, surface))
        } catch (error) {
          return handleRsiDomainError(c, error)
        }
      },
    )
    .get(
      "/skills",
      describeRoute({
        summary: "List crystallized and evolved Genome skills with telemetry",
        description:
          "Lists Global and Project Genome skills along with invocation, win-rate, and token-overhead telemetry.",
        operationId: op("skills"),
        responses: {
          200: {
            description: "Crystallized and evolved skills",
            content: { "application/json": { schema: resolver(SkillsListResponseSchema) } },
          },
          ...errors,
        },
      }),
      validator("query", SkillsQuerySchema),
      async (c) => {
        const query = c.req.valid("query")
        try {
          const directory = selectRsiDirectory(c, query.directory)
          const projectID = resolveContextualProjectID({ directory, projectID: query.projectID })
          return c.json({ skills: SkillCrystallizer.listSkills({ projectID }) })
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
          ...errors,
        },
      }),
      validator("query", LogsQuerySchema),
      async (c) => {
        const query = c.req.valid("query")
        try {
          const directory = selectRsiDirectory(c, query.directory)
          if (query.scope === "global" && (query.projectID !== undefined || directory !== undefined)) {
            throw new RsiDomainError("invalid_request")
          }
          const projectID =
            query.projectID !== undefined || directory !== undefined
              ? resolveContextualProjectID({ directory, projectID: query.projectID }) ?? undefined
              : undefined
          const scope = query.scope ?? (projectID !== undefined ? "project" : undefined)
          const logs = RsiEventFeed.logs({ ...query, ...(scope ? { scope } : {}), ...(projectID !== undefined ? { projectID } : {}) })
          return c.json(logs)
        } catch (err) {
          return handleRsiDomainError(c, err)
        }
      },
    )
}
