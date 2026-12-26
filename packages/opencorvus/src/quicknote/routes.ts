import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import { createNote } from "./service"
import { MAX_CONTENT_LENGTH } from "./text-processor"
import { lazy } from "@opencorvus-ai/util/lazy"
import z from "zod"
import { errors } from "@/server/error"

const CreateQuickNoteRequest = z
  .object({
    content: z
      .string()
      .min(1)
      .max(MAX_CONTENT_LENGTH)
      .refine((value) => value.trim().length > 0, "Content must contain non-whitespace text"),
  })
  .meta({ ref: "CreateQuickNoteRequest" })

const CreateQuickNoteResponse = z
  .object({
    code: z.literal(200),
    data: z.object({
      note_id: z.string(),
      summary: z.string(),
    }),
  })
  .meta({ ref: "CreateQuickNoteResponse" })

export const QuickNoteRoutes = lazy(() =>
  new Hono().post(
    "/notes",
    describeRoute({
      summary: "Create QuickNote",
      description: "Create a quick note from plain text content.",
      operationId: "quicknote.create",
      responses: {
        200: {
          description: "QuickNote created successfully",
          content: {
            "application/json": {
              schema: resolver(CreateQuickNoteResponse),
            },
          },
        },
        ...errors(400),
      },
    }),
    validator("json", CreateQuickNoteRequest),
    async (c) => {
      const { content } = c.req.valid("json")
      const result = createNote({ content })

      return c.json({ code: 200, data: result })
    },
  ),
)
