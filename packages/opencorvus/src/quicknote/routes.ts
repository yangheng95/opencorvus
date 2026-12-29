import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validator, validateEmptyOptionalJsonBody } from "@/server/validator"
import { createNote, deleteNote, getNote, listNotes, updateNote } from "./service"
import { QuickNoteContent } from "./text-processor"
import { lazy } from "@opencorvus-ai/util/lazy"
import z from "zod"
import { errors, namedErrorResponse } from "@/server/error"
import { decimalCursor, HttpOptionalDirectoryQuery } from "@/server/query-schema"
import { PersistedProjectContext } from "@/server/persisted-project-context"

const CreateQuickNoteRequest = z
  .object({
    content: QuickNoteContent,
  })
  .strict()
  .meta({ ref: "CreateQuickNoteRequest" })

const UpdateQuickNoteRequest = z
  .object({
    content: QuickNoteContent,
    expectedRevision: z
      .number()
      .int()
      .positive()
      .optional()
      .meta({
        description: "Optional optimistic concurrency revision; mismatches return 409 QuickNoteRevisionConflictError.",
      }),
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
    revision: z.number().int().positive(),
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
      revision: z.number().int().positive(),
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

const nonBlankQuickNoteParam = (message: string) =>
  z.string().min(1).regex(/\S/, message).trim()

const NoteParam = z.object({
  noteID: nonBlankQuickNoteParam("QuickNote ID must not be empty or whitespace-only"),
})

const QuickNoteItemQuery = z
  .object({
    directory: HttpOptionalDirectoryQuery,
  })
  .strict()

const DeleteQuickNoteQuery = z
  .object({
    directory: HttpOptionalDirectoryQuery,
    expectedRevision: decimalCursor(z.number().int().positive())
      .optional()
      .meta({
        description: "Optional optimistic concurrency revision; mismatches return 409 QuickNoteRevisionConflictError.",
      }),
  })
  .strict()

const QuickNoteRevisionConflictResponse = namedErrorResponse(
  "QuickNote was modified concurrently",
  "QuickNoteRevisionConflictError",
)

const ListQuickNotesQuery = z
  .object({
    query: nonBlankQuickNoteParam("QuickNote query must not be empty or whitespace-only")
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
          ...errors(400, 404),
        },
      }),
      validator("query", ListQuickNotesQuery),
      (c) => c.json({ code: 200, data: listNotes({ projectID: PersistedProjectContext.currentProject().id, query: c.req.valid("query").query }) }),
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
          ...errors(400, 404),
        },
      }),
      validator("query", QuickNoteItemQuery),
      validator("json", CreateQuickNoteRequest),
      async (c) => {
        const { content } = c.req.valid("json")
        const result = createNote({ projectID: PersistedProjectContext.currentProject().id, content })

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
      (c) => c.json({ code: 200, data: getNote({ projectID: PersistedProjectContext.currentProject().id, noteID: c.req.valid("param").noteID }) }),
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
          409: QuickNoteRevisionConflictResponse,
        },
      }),
      validator("param", NoteParam),
      validator("query", QuickNoteItemQuery),
      validator("json", UpdateQuickNoteRequest),
      (c) => {
        const body = c.req.valid("json")
        return c.json({
          code: 200,
          data: updateNote({
            projectID: PersistedProjectContext.currentProject().id,
            noteID: c.req.valid("param").noteID,
            content: body.content,
            expectedRevision: body.expectedRevision,
          }),
        })
      },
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
          409: QuickNoteRevisionConflictResponse,
        },
      }),
      validator("param", NoteParam),
      validator("query", DeleteQuickNoteQuery),
      validateEmptyOptionalJsonBody,
      (c) =>
        c.json({
          code: 200,
          data: deleteNote({
            projectID: PersistedProjectContext.currentProject().id,
            noteID: c.req.valid("param").noteID,
            expectedRevision: c.req.valid("query").expectedRevision,
          }),
        }),
    ),
)
