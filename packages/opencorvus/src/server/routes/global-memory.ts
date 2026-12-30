import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validateEmptyOptionalJsonBody, validator, validateOptionalJsonRequestBody } from "@/server/validator"
import z from "zod"
import { badRequestBody, errors, namedErrorResponse } from "../error"
import { compoundCursor, compoundCursorDescription, HttpCursorTime, HttpEmptyQuery, HttpQueryLimit } from "../query-schema"
import { GlobalUserMemory } from "@/memory/global-user-memory"

async function settleOrganizer(abort: AbortSignal, changed = true) {
  abort.throwIfAborted()
  if (changed) {
    try {
      const result = await GlobalUserMemory.organize({ abort })
      abort.throwIfAborted()
      return result
    } catch {
      abort.throwIfAborted()
      // The organizer persists the actual lease settlement even when streaming fails.
    }
  }
  const { status, revision } = GlobalUserMemory.read()
  return { status, revision }
}

const GlobalUserMemoryNoteSchema = z
  .object({
    id: z.string(),
    content: z.string(),
    sourceProjectID: z.string().nullable(),
    sourceSessionID: z.string().nullable(),
    timeCreated: z.number(),
    timeUpdated: z.number(),
  })
  .strict()

const GlobalUserMemoryNoteID = z
  .string()
  .min(1, "Note ID must not be empty")
  .regex(/^\S+$/, "Note ID must not contain whitespace")

const GlobalUserMemoryNotesCursorSchema = z
  .object({
    timeCreated: z.number(),
    noteID: GlobalUserMemoryNoteID,
  })
  .strict()

const GlobalUserMemoryReadQuery = z
  .strictObject({
    limit: HttpQueryLimit.optional().meta({ description: "Maximum number of preference notes to return (1-200, default 100)." }),
    cursorTimeCreated: HttpCursorTime.optional().meta({
      description: compoundCursorDescription("Compound cursor note creation timestamp (milliseconds since epoch)", [
        "cursorTimeCreated",
        "cursorNoteID",
      ]),
    }),
    cursorNoteID: GlobalUserMemoryNoteID.optional().meta({
      description: compoundCursorDescription("Compound cursor note ID", ["cursorTimeCreated", "cursorNoteID"]),
    }),
    search: z
      .string()
      .max(200)
      .optional()
      .meta({ description: "Optional NFC-normalized, case-insensitive substring filter over note content." }),
  })
  .superRefine(compoundCursor("cursorTimeCreated", "cursorNoteID"))

const GlobalUserMemoryDocumentSchema = z
  .object({
    filename: z.literal("USER_MEMORY.MD"),
    scope: z.literal("global"),
    content: z.string(),
    revision: z.number().int().nonnegative(),
    tokenCount: z.number().int().nonnegative(),
    tokenLimit: z.number().int().positive(),
    status: z.string(),
    pendingChanges: z.number().int().nonnegative(),
    notes: z.array(GlobalUserMemoryNoteSchema),
    notesTotal: z.number().int().nonnegative(),
    notesNextCursor: GlobalUserMemoryNotesCursorSchema.nullable(),
    timeCreated: z.number(),
    timeUpdated: z.number(),
  })
  .strict()

export function GlobalMemoryRoutes() {
  return new Hono()
    .get(
      "/user-memory",
      describeRoute({
        summary: "Get personal preferences (Global USER_MEMORY.MD) and explicit preference notes",
        operationId: "global.userMemory.get",
        responses: {
          200: {
            description: "Personal preferences document and paginated explicit notes",
            content: {
              "application/json": {
                schema: resolver(GlobalUserMemoryDocumentSchema),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("query", GlobalUserMemoryReadQuery),
      async (c) => {
        const query = c.req.valid("query")
        const policy = await GlobalUserMemory.policy()
        return c.json(GlobalUserMemory.read({ ...policy, ...query }))
      },
    )
    .put(
      "/user-memory",
      describeRoute({
        summary: "Directly update personal preferences Markdown with optimistic revision check",
        operationId: "global.userMemory.update",
        responses: {
          200: {
            description: "Updated personal preferences document",
            content: {
              "application/json": {
                schema: resolver(
                  z
                    .object({
                      document: GlobalUserMemoryDocumentSchema,
                    })
                    .strict(),
                ),
              },
            },
          },
          ...errors(400),
          409: namedErrorResponse(
            "Personal preferences were modified concurrently",
            "GlobalUserMemoryUpdateConflictError",
          ),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator(
        "json",
        z
          .object({
            content: GlobalUserMemory.globalDocumentContent,
            expectedRevision: z.number().int().nonnegative(),
          })
          .strict(),
      ),
      async (c) => {
        const { content, expectedRevision } = c.req.valid("json")
        const { tokenLimit } = await GlobalUserMemory.policy()
        try {
          const document = GlobalUserMemory.updateContent({
            content,
            expectedRevision,
            tokenLimit,
          })
          return c.json({ document })
        } catch (error) {
          if (error instanceof GlobalUserMemory.UpdateConflictError) {
            return c.json(
              {
                name: "GlobalUserMemoryUpdateConflictError" as const,
                data: {
                  message: error.message,
                  expectedRevision: error.expectedRevision,
                  actualRevision: error.actualRevision,
                },
              },
              409,
            )
          }
          if (error instanceof GlobalUserMemory.CapacityExceededError) {
            return c.json(
              badRequestBody(error.message, [
                {
                  code: "global_user_memory_capacity_exceeded",
                  path: ["content"],
                  message: error.message,
                },
              ]),
              400,
            )
          }
          throw error
        }
      },
    )
    .post(
      "/user-memory/notes",
      describeRoute({
        summary: "Add an explicit cross-project user preference note to Global USER_MEMORY.MD",
        operationId: "global.userMemory.addNote",
        responses: {
          200: {
            description: "Created global preference note and updated document",
            content: {
              "application/json": {
                schema: resolver(
                  z
                    .object({
                      note: GlobalUserMemoryNoteSchema,
                      organize: z.object({ status: z.string(), revision: z.number().int().nonnegative() }),
                      document: GlobalUserMemoryDocumentSchema,
                    })
                    .strict(),
                ),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("query", z.object({}).strict()),
      validator("json", z.object({ content: GlobalUserMemory.globalNoteContent }).strict()),
      async (c) => {
        const { content } = c.req.valid("json")
        c.req.raw.signal.throwIfAborted()
        const note = GlobalUserMemory.addNote({ content })
        const organize = await settleOrganizer(c.req.raw.signal)
        return c.json({
          note,
          organize,
          document: GlobalUserMemory.read(await GlobalUserMemory.policy()),
        })
      },
    )
    .delete(
      "/user-memory/notes/:noteID",
      describeRoute({
        summary: "Delete an explicit cross-project user preference note and reconcile Global USER_MEMORY.MD",
        operationId: "global.userMemory.deleteNote",
        responses: {
          200: {
            description: "Deletion receipt and updated Global USER_MEMORY.MD",
            content: {
              "application/json": {
                schema: resolver(
                  z
                    .object({
                      deleted: z.boolean(),
                      organize: z.object({ status: z.string(), revision: z.number().int().nonnegative() }),
                      document: GlobalUserMemoryDocumentSchema,
                    })
                    .strict(),
                ),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("param", z.object({ noteID: GlobalUserMemoryNoteID })),
      validator("query", z.object({}).strict()),
      validateEmptyOptionalJsonBody,
      async (c) => {
        const { noteID } = c.req.valid("param")
        c.req.raw.signal.throwIfAborted()
        const deleted = GlobalUserMemory.removeNote(noteID)
        const organize = await settleOrganizer(c.req.raw.signal, deleted)
        return c.json({
          deleted,
          organize,
          document: GlobalUserMemory.read(await GlobalUserMemory.policy()),
        })
      },
    )
    .post(
      "/user-memory/organize",
      describeRoute({
        summary: "Consolidate Global USER_MEMORY.MD from active cross-project preference signals and notes",
        operationId: "global.userMemory.organize",
        responses: {
          200: {
            description: "Global USER_MEMORY.MD consolidation receipt",
            content: {
              "application/json": {
                schema: resolver(
                  z
                    .object({
                      result: z.object({ status: z.string(), revision: z.number().int().nonnegative() }),
                      document: GlobalUserMemoryDocumentSchema,
                    })
                    .strict(),
                ),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("query", z.object({}).strict()),
      async (c) => {
        await validateOptionalJsonRequestBody(c.req.raw, z.object({}).strict())
        const result = await settleOrganizer(c.req.raw.signal)
        return c.json({
          result,
          document: GlobalUserMemory.read(await GlobalUserMemory.policy()),
        })
      },
    )
}
