import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validator, validateEmptyOptionalJsonBody } from "@/server/validator"
import { createNote, deleteNote, getNote, listNotes, updateNote } from "./service"
import { QuickNoteContent } from "./text-processor"
import { lazy } from "@opencorvus-ai/util/lazy"
import z from "zod"
import { errors } from "@/server/error"
import { HttpOptionalDirectoryQuery } from "@/server/query-schema"

const CreateQuickNoteRequest = z
  .object({
    content: QuickNoteContent,
  })
  .strict()
  .meta({ ref: "CreateQuickNoteRequest" })

const UpdateQuickNoteRequest = z
  .object({
    content: QuickNoteContent,
  })
  .strict()
  .meta({ ref: "UpdateQuickNoteRequest" })

const QuickNoteItemSchema = z
  .object({
    id: z.string(),
    project_id: z.string().nullable(),
    content: z.string(),
    summary: z.string(),
    status: z.string(),
    time_created: z.number().int(),
    time_updated: z.number().int(),
  })
  .meta({ ref: "QuickNoteItem" })

const CreateQuickNoteResponse = z
  .object({
    code: z.literal(200),
    data: z.object({
      note_id: z.string(),
      summary: z.string(),
    }),
  })
  .meta({ ref: "CreateQuickNoteResponse" })

const ListQuickNotesResponse = z
  .object({
    code: z.literal(200),
    data: QuickNoteItemSchema.array(),
  })
  .meta({ ref: "ListQuickNotesResponse" })

const QuickNoteDetailResponse = z
  .object({
    code: z.literal(200),
    data: QuickNoteItemSchema,
  })
  .meta({ ref: "QuickNoteDetailResponse" })

const DeleteQuickNoteResponse = z
  .object({
    code: z.literal(200),
    data: z.object({
      note_id: z.string(),
      deleted: z.literal(true),
    }),
  })
  .meta({ ref: "DeleteQuickNoteResponse" })

const NoteParam = z.object({
  noteID: z.string().trim().min(1),
})

const QuickNoteItemQuery = z
  .object({
    directory: HttpOptionalDirectoryQuery,
  })
  .strict()

const ListQuickNotesQuery = z
  .object({
    query: z
      .string()
      .superRefine((value, ctx) => {
        if (value.trim().length === 0) {
          ctx.addIssue({
            code: "custom",
            message: "QuickNote query must not be empty or whitespace-only",
          })
        }
      })
      .transform((value) => value.trim())
      .optional()
      .meta({
        description: "Optional case-insensitive substring filter matched against QuickNote content and summary.",
      }),
    directory: HttpOptionalDirectoryQuery,
  })
  .strict()

export const QuickNoteRoutes = lazy(() =>
  new Hono()
    .get(
      "/notes",
      describeRoute({
        summary: "List QuickNotes",
        description:
          "List QuickNote drafts owned by the active project in creation order, optionally filtered by a case-insensitive substring query.",
        operationId: "quicknote.list",
        responses: {
          200: {
            description: "QuickNote list",
            content: {
              "application/json": {
                schema: resolver(ListQuickNotesResponse),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("query", ListQuickNotesQuery),
      (c) => c.json({ code: 200, data: listNotes({ query: c.req.valid("query").query }) }),
    )
    .post(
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
      validator("query", QuickNoteItemQuery),
      validator("json", CreateQuickNoteRequest),
      async (c) => {
        const { content } = c.req.valid("json")
        const result = createNote({ content })

        return c.json({ code: 200, data: result })
      },
    )
    .get(
      "/notes/:noteID",
      describeRoute({
        summary: "Get QuickNote",
        description: "Retrieve a single QuickNote owned by the active project.",
        operationId: "quicknote.get",
        responses: {
          200: {
            description: "QuickNote detail",
            content: {
              "application/json": {
                schema: resolver(QuickNoteDetailResponse),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", NoteParam),
      validator("query", QuickNoteItemQuery),
      (c) => c.json({ code: 200, data: getNote({ noteID: c.req.valid("param").noteID }) }),
    )
    .patch(
      "/notes/:noteID",
      describeRoute({
        summary: "Update QuickNote",
        description: "Update the content and summary of a QuickNote owned by the active project.",
        operationId: "quicknote.update",
        responses: {
          200: {
            description: "QuickNote updated successfully",
            content: {
              "application/json": {
                schema: resolver(QuickNoteDetailResponse),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", NoteParam),
      validator("query", QuickNoteItemQuery),
      validator("json", UpdateQuickNoteRequest),
      (c) =>
        c.json({
          code: 200,
          data: updateNote({
            noteID: c.req.valid("param").noteID,
            content: c.req.valid("json").content,
          }),
        }),
    )
    .delete(
      "/notes/:noteID",
      describeRoute({
        summary: "Delete QuickNote",
        description: "Delete a single QuickNote owned by the active project.",
        operationId: "quicknote.delete",
        responses: {
          200: {
            description: "QuickNote deleted successfully",
            content: {
              "application/json": {
                schema: resolver(DeleteQuickNoteResponse),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", NoteParam),
      validator("query", QuickNoteItemQuery),
      validateEmptyOptionalJsonBody,
      (c) => c.json({ code: 200, data: deleteNote({ noteID: c.req.valid("param").noteID }) }),
    ),
)
