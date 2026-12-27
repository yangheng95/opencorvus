import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import z from "zod"
import { badRequestBody, errors, namedErrorResponse } from "../error"
import { GlobalUserMemory } from "@/memory/global-user-memory"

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
            description: "Personal preferences document and explicit notes",
            content: {
              "application/json": {
                schema: resolver(GlobalUserMemoryDocumentSchema),
              },
            },
          },
        },
      }),
      async (c) => {
        return c.json(GlobalUserMemory.read(await GlobalUserMemory.policy()))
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
      validator("json", z.object({ content: GlobalUserMemory.globalNoteContent }).strict()),
      async (c) => {
        const { content } = c.req.valid("json")
        const note = GlobalUserMemory.addNote({ content })
        let organize: { status: string; revision: number }
        try {
          organize = await GlobalUserMemory.organize()
        } catch {
          const settled = GlobalUserMemory.read()
          organize = { status: settled.status, revision: settled.revision }
        }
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
        },
      }),
      validator("param", z.object({ noteID: z.string().trim().min(1) })),
      async (c) => {
        const { noteID } = c.req.valid("param")
        const deleted = GlobalUserMemory.removeNote(noteID)
        let organize: { status: string; revision: number }
        if (deleted) {
          try {
            organize = await GlobalUserMemory.organize()
          } catch {
            const settled = GlobalUserMemory.read()
            organize = { status: settled.status, revision: settled.revision }
          }
        } else {
          const current = GlobalUserMemory.read()
          organize = { status: current.status, revision: current.revision }
        }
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
        },
      }),
      async (c) => {
        let result: { status: string; revision: number }
        try {
          result = await GlobalUserMemory.organize({ abort: c.req.raw.signal })
        } catch (error) {
          if (c.req.raw.signal.aborted) throw error
          const settled = GlobalUserMemory.read()
          result = { status: settled.status, revision: settled.revision }
        }
        return c.json({
          result,
          document: GlobalUserMemory.read(await GlobalUserMemory.policy()),
        })
      },
    )
}
