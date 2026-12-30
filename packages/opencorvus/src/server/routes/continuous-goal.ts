import { Hono } from "hono"
import { HTTPException } from "hono/http-exception"
import { describeRoute, resolver } from "hono-openapi"
import z from "zod"
import { validator } from "@/server/validator"
import { ContinuousGoalOwnerBoundary } from "@/continuous-goal/projection"
import {
  ContinuousGoalCreate,
  ContinuousGoalOwnerID,
  ContinuousGoalUpdate,
  ContinuousGoalView,
} from "@/continuous-goal/schema"
import {
  createContinuousGoal,
  goalOwnerBoundary,
  readContinuousGoal,
  updateContinuousGoal,
  resolveGoalOwner,
} from "@/continuous-goal/store"
import { errors, namedErrorResponse } from "@/server/error"
import { resolveIdempotentRequestID } from "@/server/error-handler"
import { HttpEmptyQuery } from "@/server/query-schema"

const ContinuousGoalCreateHttp = ContinuousGoalCreate.extend({
  requestID: ContinuousGoalCreate.shape.requestID.optional(),
})

const ContinuousGoalUpdateHttp = ContinuousGoalUpdate.extend({
  requestID: ContinuousGoalUpdate.shape.requestID.optional(),
})

function requireContinuousGoalRequestID(c: Parameters<typeof resolveIdempotentRequestID>[0], bodyRequestID?: string): string {
  const resolved = resolveIdempotentRequestID(c, bodyRequestID)
  if (resolved) return resolved
  throw new HTTPException(400, {
    message: "requestID is required in the JSON body or via Idempotency-Key / X-Request-Id header",
  })
}

const OwnerParams = z.object({
  kind: z.enum(["chat", "task", "mission"]).describe("Use chat for standalone Chat and Work conversations, task for a Task, or mission for a Mission Session."),
  ownerID: ContinuousGoalOwnerID.describe("Session ID for chat and mission, Task ID for task."),
})
const continuation = "Pausing stops new automatic turns until resumed. Completion ends the goal. In both cases already accepted work can finish and consume tokens."
const ownerBoundaryHeader = "x-opencorvus-goal-owner-boundary"
const response = {
  description: "Current Continuous Goal. Reaching a budget stops new automatic turns. Already accepted work can finish.",
  content: { "application/json": { schema: resolver(ContinuousGoalView.nullable()) } },
}
export function ContinuousGoalRoutes() {
  return new Hono()
    .get(
      "/:kind/:ownerID",
      describeRoute({
        summary: "Read continuous goal",
        operationId: "continuousGoal.get",
        description:
          "Read the Continuous Goal for Chat or Work (kind chat), a Task or a Mission Session, including archived owners. Reading leaves the owner unchanged. Delivery Slices belong to the Task plan.",
        responses: {
          200: {
            ...response,
            headers: {
              [ownerBoundaryHeader]: {
                description:
                  "Present only while the owner is currently unavailable, archived, cancelled, or a closed Mission. A reopened Mission clears this header while retaining the historical pause reason in the goal body until explicitly resumed.",
                required: false,
                schema: { type: "string", enum: ContinuousGoalOwnerBoundary.options },
              },
            },
          },
          ...errors(400),
          409: namedErrorResponse("Goal owner or revision conflict.", "ContinuousGoalError"),
        },
      }),
      validator("param", OwnerParams),
      validator("query", HttpEmptyQuery),
      async (c) => {
        const { kind, ownerID: id } = c.req.valid("param")
        const owner = resolveGoalOwner({ kind, id }, { includeArchived: true })
        const boundary = goalOwnerBoundary(owner)
        if (boundary) c.header(ownerBoundaryHeader, boundary)
        return c.json(readContinuousGoal(owner) ?? null)
      },
    )
    .post(
      "/:kind/:ownerID",
      describeRoute({
        summary: "Create an active Continuous Goal and start automatic continuation",
        operationId: "continuousGoal.create",
        description:
          "Use kind chat for standalone Chat and Work conversations. As with create_continuous_goal, creation requires explicit user authorization. " +
          "The goal starts active and immediately triggers automatic continuation when eligible. Accepted automatic turns consume the turn budget. " +
          "Token usage includes descendants. " + continuation + " Only one unresolved goal is allowed per execution scope. Reuse requestID (in JSON body or Idempotency-Key / X-Request-Id header) for idempotent retries.",
        responses: {
          200: response,
          409: namedErrorResponse("Goal owner or request conflict.", "ContinuousGoalError"),
          ...errors(400),
        },
      }),
      validator("param", OwnerParams),
      validator("query", HttpEmptyQuery),
      validator("json", ContinuousGoalCreateHttp),
      async (c) => {
        const { kind, ownerID: id } = c.req.valid("param")
        const input = c.req.valid("json")
        const requestID = requireContinuousGoalRequestID(c, input.requestID)
        return c.json(createContinuousGoal({ kind, id }, { ...input, requestID }, "user"))
      },
    )
    .patch(
      "/:kind/:ownerID",
      describeRoute({
        summary: "Update continuous goal",
        operationId: "continuousGoal.update",
        description:
          "Pause, explicitly resume, block, complete or change budgets using the current Continuous Goal ID and revision. Usage remains cumulative. Supply requestID in JSON body or via Idempotency-Key / X-Request-Id header. " + continuation,
        responses: {
          200: response,
          409: namedErrorResponse("Goal owner, state or revision conflict.", "ContinuousGoalError"),
          ...errors(400),
        },
      }),
      validator("param", OwnerParams),
      validator("query", HttpEmptyQuery),
      validator("json", ContinuousGoalUpdateHttp),
      async (c) => {
        const { kind, ownerID: id } = c.req.valid("param")
        const input = c.req.valid("json")
        const requestID = requireContinuousGoalRequestID(c, input.requestID)
        return c.json(updateContinuousGoal({ kind, id }, { ...input, requestID }, "user"))
      },
    )
}
