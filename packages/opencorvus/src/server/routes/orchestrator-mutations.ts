import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validateEmptyOptionalJsonBody, validator } from "@/server/validator"
import z from "zod"
import {
  Budget,
  GoalMutationResult,
  Interaction,
  UserRejectInteractionInput,
  UserReplyInteractionInput,
  Task,
  UpdateGoalTitleInput,
} from "@/engine/model"
import { EngineService } from "@/task-api"
import { TaskArtifactDeletionCommittedError, TaskDeleteResult } from "@/task-api/contracts"
import { hasRetainedBrowserPreviewEvidence } from "@/browser-preview/retention"
import {
  badRequestBody,
  errors,
  namedErrorResponse,
  BAD_REQUEST_SCHEMA,
  TaskCancellationConflict,
  TaskMutationConflict,
  TaskProjectConflict,
} from "../error"
import { requestID as resolveRequestID, resolveIdempotentRequestID } from "../error-handler"
import { PersistedProjectContext } from "@/server/persisted-project-context"
import { ArchiveDeleteQuery, ArchiveDeleteBody, HttpEmptyQuery } from "../query-schema"
import { TaskArchiveRequestBody } from "@opencorvus-ai/transport-protocol"
import { TaskGlobalProjectBindingError } from "@/engine/task-project-error"
import { Question } from "@/question"
import { PermissionDecisionIneligibleError } from "@/permission/authority-contracts"
import { ConfigCandidateValidationError } from "@/config/candidate-error"

const interactionDecisionResponses = {
  409: {
    description: "Task project binding or prior question decision conflicts with this request",
    content: {
      "application/json": {
        schema: resolver(z.union([TaskGlobalProjectBindingError.Schema, Question.AlreadyResolvedError.Schema])),
      },
    },
  },
  410: {
    description: "Question abandoned by infrastructure",
    content: { "application/json": { schema: resolver(Question.RequestAbandonedError.Schema) } },
  },
}

const interactionBadRequest = [
  BAD_REQUEST_SCHEMA,
  Question.AnswerValidationError.Schema,
  PermissionDecisionIneligibleError.Schema,
] as const

export function orchestratorMutations() {
  return new Hono()
    .post(
      "/interaction/:interactionID/reply",
      describeRoute({
        summary: "Reply to interaction",
        operationId: "interaction.reply",
        responses: {
          200: {
            description: "Interaction resolved",
            content: {
              "application/json": {
                schema: resolver(Interaction),
              },
            },
          },
          ...errors(404),
          400: {
            description: "Invalid interaction reply, answer or permission decision",
            content: {
              "application/json": {
                schema: resolver(z.union([...interactionBadRequest, ConfigCandidateValidationError.Schema])),
              },
            },
          },
          ...interactionDecisionResponses,
        },
      }),
      validator("param", z.object({ interactionID: Interaction.shape.id })),
      validator("query", HttpEmptyQuery),
      validator("json", UserReplyInteractionInput.omit({ userInput: true })),
      async (c) => {
        const interactionID = c.req.valid("param").interactionID
        const input = c.req.valid("json")
        return c.json(
          await EngineService.replyUserInteraction(interactionID, {
            ...input,
            userInput: {
              surface: "http.interaction",
              text:
                input.message?.trim() ||
                (input.answers !== undefined
                  ? JSON.stringify(input.answers)
                  : input.decision !== undefined
                    ? JSON.stringify(input.decision)
                    : ""),
              structured: {
                ...(input.decision ? { decision: input.decision } : {}),
                ...(input.answers ? { answers: input.answers } : {}),
              },
            },
          }),
        )
      },
    )
    .post(
      "/interaction/:interactionID/reject",
      describeRoute({
        summary: "Reject interaction",
        operationId: "interaction.reject",
        responses: {
          200: {
            description: "Interaction rejected",
            content: {
              "application/json": {
                schema: resolver(Interaction),
              },
            },
          },
          ...errors(404),
          400: {
            description: "Invalid rejection, expired question or ineligible permission decision",
            content: { "application/json": { schema: resolver(z.union(interactionBadRequest)) } },
          },
          ...interactionDecisionResponses,
        },
      }),
      validator("param", z.object({ interactionID: Interaction.shape.id })),
      validator("query", HttpEmptyQuery),
      validator("json", UserRejectInteractionInput.omit({ userInput: true }).optional()),
      async (c) => {
        const interactionID = c.req.valid("param").interactionID
        const input = c.req.valid("json") ?? {}
        return c.json(
          await EngineService.rejectUserInteraction(interactionID, {
            ...input,
            userInput: {
              surface: "http.interaction",
              text: input.message?.trim() || "Interaction rejected",
            },
          }),
        )
      },
    )
    .patch(
      "/goal/:goalID",
      describeRoute({
        summary: "Update a Delivery Slice title",
        description: "Use the Task's Delivery Slice goalID to revise its title. Its acceptance contract and any Continuous Goal remain unchanged.",
        operationId: "goal.updateTitle",
        responses: {
          200: {
            description: "Delivery Slice title updated",
            content: { "application/json": { schema: resolver(GoalMutationResult) } },
          },
          ...errors(400, 404),
          409: namedErrorResponse(
            "Task project or stale Delivery Slice revision conflict",
            "TaskGlobalProjectBindingError",
            "GoalRevisionConflictError",
          ),
        },
      }),
      validator("param", z.object({ goalID: z.string() })),
      validator("query", HttpEmptyQuery),
      validator("json", UpdateGoalTitleInput),
      async (c) => {
        return c.json(await EngineService.updateGoalTitle(c.req.valid("param").goalID, c.req.valid("json")))
      },
    )
    .delete(
      "/goal/:goalID",
      describeRoute({
        summary: "Delete a Delivery Slice",
        description: "Use the Delivery Slice goalID to remove it from the Task plan. Any Continuous Goal and its automatic continuation remain unchanged.",
        operationId: "goal.delete",
        responses: {
          200: {
            description: "Delivery Slice removed from the Task plan",
            content: { "application/json": { schema: resolver(GoalMutationResult) } },
          },
          ...errors(400, 404),
          409: namedErrorResponse(
            "Task project or stale Delivery Slice revision conflict",
            "TaskGlobalProjectBindingError",
            "GoalRevisionConflictError",
          ),
        },
      }),
      validator("param", z.object({ goalID: z.string() })),
      validator("query", HttpEmptyQuery),
      validateEmptyOptionalJsonBody,
      async (c) => {
        return c.json(
          await EngineService.deleteGoal(c.req.valid("param").goalID, {
            projectID: PersistedProjectContext.currentProject().id,
          }),
        )
      },
    )
    .delete(
      "/task/:taskID",
      describeRoute({
        summary: "Delete task",
        description:
          "Irreversibly tombstone the Task and retain its replayable audit graph. The receipt reports whether Browser Preview targets or evidence remain stored. Repeat the same deletion to retry cleanup of reported residue.",
        operationId: "task.delete",
        responses: {
          200: {
            description: "Task tombstone committed, with retention disclosures and any remaining cleanup paths",
            content: { "application/json": { schema: resolver(TaskDeleteResult) } },
          },
          ...errors(400, 404),
          409: namedErrorResponse(
            "Task project binding, cancellation or archive conflict",
            "TaskGlobalProjectBindingError",
            "TaskCancellationIncompleteError",
            "ArchiveTargetChangedError",
          ),
          500: namedErrorResponse("Task deletion failed before commitment", "UnknownError"),
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", ArchiveDeleteQuery),
      validator("json", ArchiveDeleteBody),
      async (c) => {
        const body = c.req.valid("json")
        const { expectedArchivedAt } = c.req.valid("query")
        if (
          expectedArchivedAt !== undefined &&
          body.expectedArchivedAt !== undefined &&
          expectedArchivedAt !== body.expectedArchivedAt
        ) {
          return c.json(badRequestBody("Conflicting archive timestamps"), 400)
        }
        const { taskID } = c.req.valid("param")
        const idempotentRequestID = resolveIdempotentRequestID(c)
        const projectID = PersistedProjectContext.currentProject().id
        let residue: { message: string; residuePaths: string[] } | undefined
        try {
          await EngineService.deleteTask(taskID, {
            expectedArchivedAt: expectedArchivedAt ?? body.expectedArchivedAt,
            projectID,
            origin: {
              actor: "user",
              source: "task.delete",
              surface: body.surface,
              requestID: idempotentRequestID ?? resolveRequestID(c),
              reason: body.reason,
            },
          })
        } catch (error) {
          // Session tree retention also uses this cleanup boundary. Only the
          // exact single-Task receipt belongs to this request or its replay.
          if (!TaskArtifactDeletionCommittedError.isInstance(error) ||
              error.data.taskIDs.length !== 1 || error.data.taskIDs[0] !== taskID) throw error
          const { message, residuePaths } = error.data
          residue = { message, residuePaths }
        }
        return c.json({
          taskID,
          committed: true,
          disposition: "tombstoned",
          auditGraphRetained: true,
          browserPreviewEvidenceRetained: hasRetainedBrowserPreviewEvidence(projectID, taskID),
          ...(residue ? { outcome: "deleted_with_residue", ...residue } : { outcome: "deleted" }),
        } satisfies TaskDeleteResult)
      },
    )
    .patch(
      "/task/:taskID/archive",
      describeRoute({
        summary: "Archive or restore task",
        description: "Stop and archive a task, or restore an archived task without restarting it.",
        operationId: "task.setArchived",
        responses: {
          200: {
            description: "Task archive state updated",
            content: { "application/json": { schema: resolver(z.literal(true)) } },
          },
          ...errors(400, 404),
          409: TaskCancellationConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", HttpEmptyQuery),
      validator("json", TaskArchiveRequestBody),
      async (c) => {
        const body = c.req.valid("json")
        const idempotentRequestID = resolveIdempotentRequestID(c)
        return c.json(
          await EngineService.setTaskArchived(
            c.req.valid("param").taskID,
            body.archived,
            body.archived
              ? {
                  origin: {
                    actor: "user",
                    source: "task.archive",
                    surface: body.surface,
                    requestID: idempotentRequestID ?? resolveRequestID(c),
                    reason: body.reason,
                  },
                }
              : undefined,
          ),
        )
      },
    )
    .patch(
      "/task/:taskID/budget",
      describeRoute({
        summary: "Update task budget",
        operationId: "task.updateBudget",
        responses: {
          200: {
            description: "Budget updated",
            content: { "application/json": { schema: resolver(z.literal(true)) } },
          },
          ...errors(400, 404),
          409: TaskMutationConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", HttpEmptyQuery),
      validator("json", z.object({ budget: Budget.nullable() }).strict()),
      async (c) => {
        const { budget } = c.req.valid("json")
        return c.json(await EngineService.updateTaskBudget(c.req.valid("param").taskID, budget))
      },
    )
    .patch(
      "/task/:taskID/title",
      describeRoute({
        summary: "Update task title",
        operationId: "task.updateTitle",
        responses: {
          200: { description: "Title updated", content: { "application/json": { schema: resolver(z.literal(true)) } } },
          ...errors(400, 404),
          409: TaskMutationConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", HttpEmptyQuery),
      validator(
        "json",
        z
          .object({
            title: z
              .string()
              .regex(/^\s*\S(?:[\s\S]{0,198}\S)?\s*$/, "Title must be 1 to 200 non-blank trimmed characters")
              .transform((value) => value.trim()),
          })
          .strict(),
      ),
      async (c) => {
        const { title } = c.req.valid("json")
        return c.json(await EngineService.updateTaskTitle(c.req.valid("param").taskID, title))
      },
    )
}
