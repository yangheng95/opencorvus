import { Hono } from "hono"
import { describeRoute } from "hono-openapi"
import { validateOptionalJsonRequestBody, validator } from "@/server/validator"
import { resolver } from "hono-openapi"
import { Question } from "../../question"
import z from "zod"
import { BAD_REQUEST_SCHEMA, errors } from "../error"
import { HttpEmptyQuery } from "../query-schema"
import { lazy } from "@opencorvus-ai/util/lazy"

const QuestionRejectBody = z.object({}).strict()

export const QuestionRoutes = lazy(() =>
  new Hono()
    .get(
      "/",
      describeRoute({
        summary: "List pending questions",
        description:
          "Get all pending question requests across sessions in the selected project directory. Standalone pending question tool requests survive server restart and resume upon reply or rejection; cancelled, deleted-session, non-tool, or already-failed requests are abandoned (question.abandoned).",
        operationId: "question.list",
        responses: {
          200: {
            description: "List of pending questions",
            content: {
              "application/json": {
                schema: resolver(Question.Request.array()),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("query", HttpEmptyQuery),
      async (c) => {
        const questions = await Question.list()
        return c.json(questions)
      },
    )
    .post(
      "/:requestID/reply",
      describeRoute({
        summary: "Reply to question request",
        description:
          "Provide answers to a pending question request from the AI assistant (including standalone tool questions restored after server restart). Returns 410 QuestionRequestAbandonedError if the request was abandoned by infrastructure (such as session termination, abort, or failed-tool cleanup).",
        operationId: "question.reply",
        responses: {
          200: {
            description: "Question answered successfully",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(404),
          400: {
            description: "Invalid request or answer for the numbered question",
            content: { "application/json": { schema: resolver(z.union([BAD_REQUEST_SCHEMA, Question.AnswerValidationError.Schema])) } },
          },
          409: {
            description: "Question request was already resolved with a conflicting decision",
            content: { "application/json": { schema: resolver(Question.AlreadyResolvedError.Schema) } },
          },
          410: {
            description: "Question request was abandoned by infrastructure and can no longer be answered",
            content: { "application/json": { schema: resolver(Question.RequestAbandonedError.Schema) } },
          },
        },
      }),
      validator(
        "param",
        z.object({
          requestID: Question.Request.shape.id,
        }),
      ),
      validator("query", HttpEmptyQuery),
      validator("json", Question.Reply),
      async (c) => {
        const params = c.req.valid("param")
        const json = c.req.valid("json")
        await Question.reply({
          requestID: params.requestID,
          answers: json.answers,
          userInput: {
            surface: "http.question",
            text: JSON.stringify(json.answers),
            structured: { answers: json.answers },
          },
        })
        return c.json(true)
      },
    )
    .post(
      "/:requestID/reject",
      describeRoute({
        summary: "Reject question request",
        description:
          "Reject a pending question request from the AI assistant (including standalone tool questions restored after server restart). Returns 410 QuestionRequestAbandonedError if the request was abandoned by infrastructure (such as session termination, abort, or failed-tool cleanup).",
        operationId: "question.reject",
        responses: {
          200: {
            description: "Question rejected successfully",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(404),
          400: {
            description: "Invalid request or expired question decision",
            content: { "application/json": { schema: resolver(z.union([BAD_REQUEST_SCHEMA, Question.AnswerValidationError.Schema])) } },
          },
          409: {
            description: "Question request was already resolved with a conflicting decision",
            content: { "application/json": { schema: resolver(Question.AlreadyResolvedError.Schema) } },
          },
          410: {
            description: "Question request was abandoned by infrastructure and can no longer be rejected",
            content: { "application/json": { schema: resolver(Question.RequestAbandonedError.Schema) } },
          },
        },
      }),
      validator(
        "param",
        z.object({
          requestID: Question.Request.shape.id,
        }),
      ),
      validator("query", HttpEmptyQuery),
      async (c) => {
        const params = c.req.valid("param")
        await validateOptionalJsonRequestBody(c.req.raw, QuestionRejectBody, {
          invalidMessage: "Question reject does not accept request parameters",
        })
        await Question.reject(params.requestID, { surface: "http.question", text: "Question rejected" })
        return c.json(true)
      },
    ),
)
