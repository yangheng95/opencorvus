import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validateEmptyOptionalJsonBody, validator } from "@/server/validator"
import z from "zod"
import { badRequestBody, errors, BAD_REQUEST_SCHEMA, WorktreeNotGitResponse } from "../error"
import { resolveIdempotentRequestID } from "@/server/error-handler"
import { httpQueryLimit } from "../query-schema"
import {
  AutomationCreationConflictError,
  AutomationDeletionConflictError,
  AutomationCreationUnavailableError,
  AutomationRevisionConflictError,
  AutomationUpdateConflictError,
  AutomationUpdateUnavailableError,
  AutomationRunningConflictError,
  AutomationManualRunPendingError,
  AutomationManualRunReceiptUnavailableError,
  AutomationRunOutcomes,
  AutomationService,
} from "@/scheduler/automation-service"

import {
  AutomationRequestID,
  AutomationRevisionID,
  CreateAutomationBody,
  UpdateAutomationBody,
  AutomationTargetSchema as AutomationTarget,
} from "@/scheduler/automation/commands"
import { InvalidAutomationRecurrenceError } from "@/scheduler/recurrence"
import { Provider } from "@/provider/provider"

export const AutomationView = z
  .object({
    id: z.string(),
    revisionId: z.string(),
    name: z.string(),
    target: AutomationTarget,
    targetSession: z.object({ id: z.string(), title: z.string(), directory: z.string() }).strict().nullable(),
    recurrence: z.string(),
    executionMode: z.enum(["local", "worktree"]),
    model: z.object({ providerID: z.string(), modelID: z.string() }).nullable(),
    reasoningEffort: z.string().nullable(),
    prompt: z.string(),
    status: z.enum(["active", "paused"]),
    lastRun: z.number().nullable(),
    pendingState: z.enum(["running", "retry_wait"]).nullable(),
    nextRun: z.number().nullable(),
    failureCount: z.number(),
    lastError: z.string().nullable(),
  })
  .strict()

export const AutomationCreated = AutomationView.pick({ id: true, revisionId: true, name: true, nextRun: true })
const AutomationDisposition = z
  .enum(["mission_closed", "target_deleted", "target_archived", "superseded", "owner_unresolved"])
  .nullable()

const AutomationRunViewSchema = z
  .object({
    id: z.string(),
    automationId: z.string(),
    fireId: z.string(),
    origin: z.enum(["scheduled", "manual_api", "manual_tool"]),
    targetScope: z.enum(["session", "project", "global"]),
    targetProjectId: z.string().nullable(),
    session: z
      .object({
        id: z.string(),
        title: z.string(),
        directory: z.string(),
        kind: z.string(),
        experience: z.enum(["chat", "work"]).nullable(),
        productPillar: z.enum(["code", "work"]).nullable(),
      })
      .nullable(),
    outcome: z.enum(AutomationRunOutcomes),
    disposition: AutomationDisposition,
    closureEventID: z.string().nullable(),
    fireStartedAt: z.number(),
    startedAt: z.number(),
    completedAt: z.number().nullable(),
    error: z.string().nullable(),
  })
  .strict()

export const AUTOMATION_HAS_MORE_HEADER = "x-opencorvus-has-more"
export const AUTOMATION_NEXT_CURSOR_HEADER = "x-opencorvus-next-cursor"

const AutomationPaginationHeaders = {
  [AUTOMATION_HAS_MORE_HEADER]: {
    description: 'Set to "true" or "false" on bounded keyset-paginated responses (when limit or cursor is supplied).',
    schema: { type: "string" as const, enum: ["true", "false"] },
  },
  [AUTOMATION_NEXT_CURSOR_HEADER]: {
    description: "Opaque continuation cursor returned when x-opencorvus-has-more is true.",
    schema: { type: "string" as const },
  },
}

const AutomationHistoryQuery = z
  .object({
    limit: httpQueryLimit(100).optional(),
    cursor: z.string().regex(/\S/, "Cursor must not be blank").trim().min(1).optional(),
  })
  .strict()

const AutomationFireHistoryViewSchema = z
  .object({
    fireId: z.string(),
    automationId: z.string(),
    automationRevisionId: z.string(),
    origin: z.enum(["scheduled", "manual_api", "manual_tool"]),
    scheduledDueAt: z.number(),
    createdAt: z.number(),
    startedAt: z.number().nullable(),
    completedAt: z.number().nullable(),
    state: z.enum(["scheduled", "running", "retry_wait", "succeeded", "failed", "partial", "disposition"]),
    attemptCount: z.number(),
    retryAt: z.number().nullable(),
    error: z.string().nullable(),
    runs: z.array(
      z
        .object({
          id: z.string(),
          targetScope: z.enum(["session", "project", "global"]),
          targetProjectId: z.string().nullable(),
          sessionId: z.string().nullable(),
          outcome: z.enum(AutomationRunOutcomes),
          disposition: AutomationDisposition,
          closureEventID: z.string().nullable(),
          startedAt: z.number(),
          completedAt: z.number().nullable(),
          error: z.string().nullable(),
        })
        .strict(),
    ),
  })
  .strict()

const definitionBadRequest = {
  description: "Invalid automation definition, recurrence or model",
  content: { "application/json": { schema: resolver(z.union([
    BAD_REQUEST_SCHEMA, InvalidAutomationRecurrenceError.Schema, Provider.ModelNotFoundError.Schema,
  ])) } },
}

const RunAutomationBody = z.object({
  requestID: AutomationRequestID.optional(),
  expectedRevisionId: AutomationRevisionID.optional(),
}).strict().optional()

export function GlobalAutomationRoutes() {
  return new Hono()
    .get(
      "/automations",
      describeRoute({
        summary: "List scheduled automations",
        description: "The bound conversation’s live title and directory are included in targetSession when available. The target retains the exact scheduled identity.",
        operationId: "global.automations.list",
        responses: {
          200: {
            description: "Scheduled automations with explicit targets",
            content: { "application/json": { schema: resolver(z.array(AutomationView)) } },
          },
          ...errors(400),
        },
      }),
      validator("query", z.object({}).strict()),
      (c) => c.json(AutomationService.list()),
    )
    .post(
      "/automations",
      describeRoute({
        summary: "Create a scheduled automation",
        description: "Reuse requestID with the original input to recover the same accepted definition after a lost response.",
        operationId: "global.automations.create",
        responses: {
          201: {
            description: "Created scheduled automation",
            content: {
              "application/json": {
                schema: resolver(AutomationCreated),
              },
            },
          },
          ...errors(404),
          400: definitionBadRequest,
          409: {
            description: "The creation request is already bound to a different definition",
            content: { "application/json": { schema: resolver(AutomationCreationConflictError.Schema) } },
          },
          410: {
            description: "The accepted scheduled automation was deleted",
            content: { "application/json": { schema: resolver(AutomationCreationUnavailableError.Schema) } },
          },
          412: WorktreeNotGitResponse,
        },
      }),
      validator("query", z.object({}).strict()),
      validator("json", CreateAutomationBody),
      async (c) => {
        const { requestID: bodyRequestID, ...input } = c.req.valid("json")
        const requestID = resolveIdempotentRequestID(c, bodyRequestID)
        try {
          return c.json(await AutomationService.create(input, requestID), 201)
        } catch (error) {
          if (error instanceof z.ZodError) return c.json(badRequestBody("Request validation failed", error.issues), 400)
          throw error
        }
      },
    )
    .patch(
      "/automations/:id",
      describeRoute({
        summary: "Update a scheduled automation",
        description: "Reuse requestID and the original expectedRevisionId and inputs to recover the accepted revision after a lost response.",
        operationId: "global.automations.update",
        responses: {
          200: {
            description: "Updated scheduled automation with live metadata for its bound conversation when available",
            content: { "application/json": { schema: resolver(AutomationView) } },
          },
          ...errors(404),
          400: definitionBadRequest,
          409: {
            description: "Observed definition changed, its execution is running or waiting in retry_wait, or the update request is bound to different inputs",
            content: {
              "application/json": {
                schema: resolver(z.union([
                  AutomationRevisionConflictError.Schema,
                  AutomationRunningConflictError.Schema,
                  AutomationUpdateConflictError.Schema,
                ])),
              },
            },
          },
          410: {
            description: "The scheduled automation accepted for this update was deleted",
            content: { "application/json": { schema: resolver(AutomationUpdateUnavailableError.Schema) } },
          },
          412: WorktreeNotGitResponse,
        },
      }),
      validator("query", z.object({}).strict()),
      validator("json", UpdateAutomationBody),
      async (c) => {
        const { requestID: bodyRequestID, ...input } = c.req.valid("json")
        const requestID = resolveIdempotentRequestID(c, bodyRequestID)
        try {
          return c.json(await AutomationService.update({ ...input, id: c.req.param("id") }, requestID))
        } catch (error) {
          if (error instanceof z.ZodError) return c.json(badRequestBody("Request validation failed", error.issues), 400)
          throw error
        }
      },
    )
    .post(
      "/automations/:id/run",
      describeRoute({
        summary: "Run a scheduled automation now",
        description: "Run the reviewed expectedRevisionId or the revision observed at request entry. A change before acceptance returns 409. Reuse requestID to retrieve an accepted manual Fire even after later edits.",
        operationId: "global.automations.run",
        responses: {
          200: {
            description: "Current target receipts for one accepted manual Fire",
            content: { "application/json": { schema: resolver(z.array(AutomationRunViewSchema)) } },
          },
          ...errors(400, 404),
          409: {
            description: "The definition changed, an execution conflicts, or the accepted Fire has pending or unavailable target receipts",
            content: { "application/json": { schema: resolver(z.union([
              AutomationRevisionConflictError.Schema,
              AutomationRunningConflictError.Schema,
              AutomationManualRunPendingError.Schema,
              AutomationManualRunReceiptUnavailableError.Schema,
            ])) } },
          },
        },
      }),
      validator("query", z.object({}).strict()),
      validator("json", RunAutomationBody),
      async (c) =>
        c.json(
          await AutomationService.runNow(
            c.req.param("id"),
            resolveIdempotentRequestID(c, c.req.valid("json")?.requestID),
            c.req.raw.signal,
            c.req.valid("json")?.expectedRevisionId,
          ),
        ),
    )
    .get(
      "/automations/:id/fires",
      describeRoute({
        summary: "List scheduled automation Fire history",
        description:
          "Lists logical Fire occurrences with immutable target-run receipts, including terminal Fires that reserved no target runs. Pass limit and/or cursor for bounded keyset pagination (next cursor returned in x-opencorvus-next-cursor).",
        operationId: "global.automations.fires",
        responses: {
          200: {
            description: "Scheduled automation Fire history",
            headers: AutomationPaginationHeaders,
            content: { "application/json": { schema: resolver(z.array(AutomationFireHistoryViewSchema)) } },
          },
          ...errors(400, 404),
        },
      }),
      validator("query", AutomationHistoryQuery),
      (c) => {
        const { limit, cursor } = c.req.valid("query")
        const id = c.req.param("id")
        if (limit === undefined && cursor === undefined) {
          return c.json(AutomationService.completeHistory(id, AutomationService.listFireHistory, fire => fire.fireId))
        }
        const pageSize = limit ?? 50
        try {
          const rows = AutomationService.listFireHistory(id, { limit: pageSize + 1, cursor })
          const hasMore = rows.length > pageSize
          const items = hasMore ? rows.slice(0, pageSize) : rows
          c.header(AUTOMATION_HAS_MORE_HEADER, String(hasMore))
          if (hasMore && items.length > 0) c.header(AUTOMATION_NEXT_CURSOR_HEADER, items.at(-1)!.fireId)
          return c.json(items)
        } catch (error) {
          if (error instanceof RangeError) return c.json(badRequestBody(error.message), 400)
          throw error
        }
      },
    )
    .get(
      "/automations/:id/runs",
      describeRoute({
        summary: "List scheduled automation target executions",
        description:
          "Lists scheduled automation target executions. Pass limit and/or cursor for bounded keyset pagination (next cursor returned in x-opencorvus-next-cursor).",
        operationId: "global.automations.runs",
        responses: {
          200: {
            description: "Scheduled automation target-execution history; use /fires for logical occurrence history",
            headers: AutomationPaginationHeaders,
            content: { "application/json": { schema: resolver(z.array(AutomationRunViewSchema)) } },
          },
          ...errors(400, 404),
        },
      }),
      validator("query", AutomationHistoryQuery),
      (c) => {
        const { limit, cursor } = c.req.valid("query")
        const id = c.req.param("id")
        if (limit === undefined && cursor === undefined) {
          return c.json(AutomationService.completeHistory(id, AutomationService.listRuns, run => run.id))
        }
        const pageSize = limit ?? 50
        try {
          const rows = AutomationService.listRuns(id, { limit: pageSize + 1, cursor })
          const hasMore = rows.length > pageSize
          const items = hasMore ? rows.slice(0, pageSize) : rows
          c.header(AUTOMATION_HAS_MORE_HEADER, String(hasMore))
          if (hasMore && items.length > 0) c.header(AUTOMATION_NEXT_CURSOR_HEADER, items.at(-1)!.id)
          return c.json(items)
        } catch (error) {
          if (error instanceof RangeError) return c.json(badRequestBody(error.message), 400)
          throw error
        }
      },
    )
    .delete(
      "/automations/:id",
      describeRoute({
        summary: "Delete a scheduled automation",
        description: "Reuse requestID and expectedRevisionId to recover the accepted deletion receipt.",
        operationId: "global.automations.delete",
        responses: {
          200: {
            description: "Deleted scheduled automation receipt",
            content: {
              "application/json": { schema: resolver(z.object({ id: z.string(), name: z.string() }).strict()) },
            },
          },
          ...errors(400, 404),
          409: {
            description: "Observed definition changed, its execution is running, or the deletion request belongs to another revision",
            content: {
              "application/json": {
                schema: resolver(
                  z.union([
                    AutomationRevisionConflictError.Schema,
                    AutomationRunningConflictError.Schema,
                    AutomationDeletionConflictError.Schema,
                  ]),
                ),
              },
            },
          },
        },
      }),
      validator(
        "query",
        z
          .object({
            expectedRevisionId: AutomationRevisionID,
            requestID: AutomationRequestID.optional(),
          })
          .strict(),
      ),
      validateEmptyOptionalJsonBody,
      (c) => {
        const { expectedRevisionId, requestID: queryRequestID } = c.req.valid("query")
        const requestID = resolveIdempotentRequestID(c, queryRequestID, "requestID query")
        return c.json(AutomationService.remove(c.req.param("id"), expectedRevisionId, requestID))
      },
    )
}
