import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import z from "zod"
import { badRequestBody, errors } from "../error"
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

const AutomationTarget = z.discriminatedUnion("scope", [
  z.object({ scope: z.literal("session"), sessionId: z.string().min(1) }).strict(),
  z.object({ scope: z.literal("project"), projectIds: z.array(z.string().min(1)).min(1) }).strict(),
  z.object({ scope: z.literal("global") }).strict(),
])

const AutomationView = z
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

const AutomationDisposition = z.enum(["mission_closed", "target_deleted", "superseded", "owner_unresolved"]).nullable()

const AutomationRunViewSchema = z
  .object({
    id: z.string(),
    automationId: z.string(),
    fireId: z.string(),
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
    startedAt: z.number(),
    completedAt: z.number().nullable(),
    error: z.string().nullable(),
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

const AutomationDefinitionInput = z
  .object({
    name: z.string().min(1),
    target: AutomationTarget,
    recurrence: z.string().min(1),
    executionMode: z.enum(["local", "worktree"]).optional(),
    model: z.object({ providerID: z.string().min(1), modelID: z.string().min(1) }).optional(),
    reasoningEffort: z.string().min(1).optional(),
    prompt: z.string().min(1),
  })
  .strict()

function validateAutomationMode(input: { target?: { scope: string }; executionMode?: string }, ctx: z.RefinementCtx) {
  const issue = AutomationService.executionModeIssue({scope:input.target?.scope, executionMode:input.executionMode})
  if (issue) ctx.addIssue(issue)
}

const CreateAutomationBody = AutomationDefinitionInput.extend({
  requestID: z.string().trim().min(1).max(200).optional(),
}).strict().superRefine(validateAutomationMode)

const UpdateAutomationBody = AutomationDefinitionInput.partial()
  .extend({
    expectedRevisionId: z.string().min(1),
    requestID: z.string().trim().min(1).max(200).optional(),
    model: z
      .object({ providerID: z.string().min(1), modelID: z.string().min(1) })
      .nullable()
      .optional(),
    reasoningEffort: z.string().min(1).nullable().optional(),
    status: z.enum(["active", "paused"]).optional(),
  })
  .strict().superRefine(validateAutomationMode)

const RunAutomationBody = z.object({ requestID: z.string().trim().min(1).max(200).optional() }).strict().optional()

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
                schema: resolver(
                  z.object({
                    id: z.string(),
                    revisionId: z.string(),
                    name: z.string(),
                    nextRun: z.number().nullable(),
                  }),
                ),
              },
            },
          },
          ...errors(400, 404),
          409: {
            description: "The creation request is already bound to a different definition",
            content: { "application/json": { schema: resolver(AutomationCreationConflictError.Schema) } },
          },
          410: {
            description: "The accepted scheduled automation was deleted",
            content: { "application/json": { schema: resolver(AutomationCreationUnavailableError.Schema) } },
          },
        },
      }),
      validator("json", CreateAutomationBody),
      async (c) => {
        const { requestID, ...input } = c.req.valid("json")
        return c.json(await AutomationService.create(input, requestID), 201)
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
          ...errors(400, 404),
          409: {
            description: "Observed definition changed, its execution is running, or the update request is bound to different inputs",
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
        },
      }),
      validator("json", UpdateAutomationBody),
      async (c) => {
        const { requestID, ...input } = c.req.valid("json")
        try {
          return c.json(await AutomationService.update({ ...input, id: c.req.param("id") }, requestID))
        } catch (error) {
          // A partial update can inherit one half of an invalid mode/target pair.
          if (error instanceof z.ZodError) return c.json(badRequestBody(error.issues.map(issue => issue.message).join("; "), error.issues), 400)
          throw error
        }
      },
    )
    .post(
      "/automations/:id/run",
      describeRoute({
        summary: "Run a scheduled automation now",
        description: "Reuse requestID to retrieve the same accepted manual Fire after a lost response. A new requestID starts a distinct run when the automation is available.",
        operationId: "global.automations.run",
        responses: {
          200: {
            description: "Current target receipts for one accepted manual Fire",
            content: { "application/json": { schema: resolver(z.array(AutomationRunViewSchema)) } },
          },
          ...errors(400, 404),
          409: {
            description: "An execution conflicts, or the accepted Fire has pending or unavailable target receipts",
            content: { "application/json": { schema: resolver(z.union([
              AutomationRunningConflictError.Schema,
              AutomationManualRunPendingError.Schema,
              AutomationManualRunReceiptUnavailableError.Schema,
            ])) } },
          },
        },
      }),
      validator("json", RunAutomationBody),
      async (c) => c.json(await AutomationService.runNow(c.req.param("id"), c.req.valid("json")?.requestID, c.req.raw.signal)),
    )
    .get(
      "/automations/:id/fires",
      describeRoute({
        summary: "List scheduled automation Fire history",
        description:
          "Lists logical Fire occurrences with immutable target-run receipts, including terminal Fires that reserved no target runs.",
        operationId: "global.automations.fires",
        responses: {
          200: {
            description: "Scheduled automation Fire history",
            content: { "application/json": { schema: resolver(z.array(AutomationFireHistoryViewSchema)) } },
          },
          ...errors(400, 404),
        },
      }),
      (c) => c.json(AutomationService.completeHistory(c.req.param("id"), AutomationService.listFireHistory, fire => fire.fireId)),
    )
    .get(
      "/automations/:id/runs",
      describeRoute({
        summary: "List scheduled automation target executions",
        operationId: "global.automations.runs",
        responses: {
          200: {
            description: "Scheduled automation target-execution history; use /fires for logical occurrence history",
            content: { "application/json": { schema: resolver(z.array(AutomationRunViewSchema)) } },
          },
          ...errors(400, 404),
        },
      }),
      (c) => c.json(AutomationService.completeHistory(c.req.param("id"), AutomationService.listRuns, run => run.id)),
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
      validator("query", z.object({
        expectedRevisionId: z.string().min(1),
        requestID: z.string().trim().min(1).max(200).optional(),
      })),
      (c) => {
        const { expectedRevisionId, requestID } = c.req.valid("query")
        return c.json(AutomationService.remove(c.req.param("id"), expectedRevisionId, requestID))
      },
    )
}
