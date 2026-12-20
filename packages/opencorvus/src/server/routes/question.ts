import { Hono } from "hono"
import { describeRoute } from "hono-openapi"
import { validator } from "@/server/validator"
import { resolver } from "hono-openapi"
import { Question } from "../../question"
import z from "zod"
import { BAD_REQUEST_SCHEMA, errors } from "../error"
import { lazy } from "@opencorvus-ai/util/lazy"

export const QuestionRoutes = lazy(() =>
  new Hono()
    .get(
      "/",
      describeRoute({
        summary: "List pending questions",
        description: "Get all pending question requests across all sessions.",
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
        },
      }),
      async (c) => {
        const questions = await Question.list()
        return c.json(questions)
      },
    )
    .post(
      "/:requestID/reply",
      describeRoute({
        summary: "Reply to question request",
        description: "Provide answers to a question request from the AI assistant.",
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
        },
      }),
      validator(
        "param",
        z.object({
          requestID: z.string(),
        }),
      ),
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
        description: "Reject a question request from the AI assistant.",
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
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          requestID: z.string(),
        }),
      ),
      async (c) => {
        const params = c.req.valid("param")
        await Question.reject(params.requestID, { surface: "http.question", text: "Question rejected" })
        return c.json(true)
      },
    ),
)
