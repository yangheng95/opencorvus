// Project-bound Pseudo Terminal route surface.
import { Hono } from "hono"
import { HTTPException } from "hono/http-exception"
import { describeRoute, resolver } from "hono-openapi"
import { decimalCursor } from "../query-schema"
import { validateEmptyOptionalJsonBody, validator } from "@/server/validator"
import { Identifier } from "@/id/id"
import z from "zod"
import { Pty } from "@/pty"
import { TerminalProfile } from "@/system-terminal/profile"
import { NotFoundError } from "../../storage/db"
import { badRequestOrNamedErrorResponse, errors, StoredConfigConflictResponse } from "../error"
import { lazy } from "@opencorvus-ai/util/lazy"
import { sseEncodingResponses, createSerializedSSEWriter, streamGlobalSSE, type SerializedSSEStream } from "../sse"
import { Log } from "../../util/log"
import { PtyOutputStreamEvent, type PtyStreamEnd } from "@opencorvus-ai/transport-protocol"

// -1 is the resume-at-tail sentinel. All other wire cursors are unsigned decimals.
const PtyCursor = z.preprocess((value) => (value === "-1" ? -1 : value), decimalCursor(z.number().int().min(-1)))

const log = Log.create({ service: "server.pty" })

type PtyOutputStream = SerializedSSEStream & {
  onAbort(listener: () => void): void
}

async function streamPtyOutput(stream: PtyOutputStream, preparedConnection: ReturnType<typeof Pty.prepareConnect>) {
  let closed = false
  let closing = false
  let handler: ReturnType<typeof preparedConnection.attach> | undefined
  let finish!: () => void
  const finished = new Promise<void>((resolve) => {
    finish = resolve
  })
  const cleanup = (error?: unknown) => {
    if (closed) return
    closed = true
    writer.stop()
    try {
      handler?.onClose()
    } catch (cause) {
      log.warn("PTY output stream cleanup failed", {
        error: cause instanceof Error ? cause.message : String(cause),
      })
    } finally {
      if (error) {
        log.warn("PTY output stream write failed", {
          error: error instanceof Error ? error.message : String(error),
        })
      }
      finish()
    }
  }
  const writer = createSerializedSSEWriter(stream, (error) => cleanup(error))
  const write = (event: PtyOutputStreamEvent) => writer.write(JSON.stringify(event))
  const close = (event: PtyStreamEnd) => {
    if (closed || closing) return
    closing = true
    const exit = write(event)
    writer.stop()
    void exit.then(() => cleanup())
  }

  handler = preparedConnection.attach({
    send: (chunk) => {
      if (closing || closed) return
      if (typeof chunk === "string") {
        void write({ type: "data", data: chunk })
        return
      }
      const bytes = chunk instanceof ArrayBuffer ? new Uint8Array(chunk) : chunk
      if (bytes[0] !== 0) return
      const meta = JSON.parse(new TextDecoder().decode(bytes.slice(1))) as {
        cursor: number
        from: number
        truncated: boolean
      }
      void write({ type: "cursor", cursor: meta.cursor, from: meta.from, truncated: meta.truncated })
    },
    close,
  })
  stream.onAbort(() => cleanup())
  await finished
  await writer.idle()
}

export const PtyRoutes = lazy(() =>
  new Hono()
    .get(
      "/",
      describeRoute({
        summary: "List PTY sessions",
        description: "Get active Pseudo Terminal (PTY) sessions managed by OpenCorvus.",
        operationId: "pty.list",
        responses: {
          200: {
            description: "List of sessions",
            content: {
              "application/json": {
                schema: resolver(Pty.Info.array()),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("query", z.object({}).strict()),
      async (c) => c.json(Pty.list()),
    )
    .post(
      "/",
      describeRoute({
        summary: "Create PTY session",
        description: "Create a project-bound Pseudo Terminal (PTY) session from a configured terminal profile.",
        operationId: "pty.create",
        responses: {
          200: {
            description: "Created session",
            content: {
              "application/json": {
                schema: resolver(Pty.Info),
              },
            },
          },
          400: badRequestOrNamedErrorResponse(
            "Invalid PTY input, project directory mismatch, unknown terminal profile, or PTY launch failure",
            TerminalProfile.ConfigError.Schema,
            Pty.CreateFailedError.Schema,
          ),
          409: StoredConfigConflictResponse,
        },
      }),
      validator("query", z.object({}).strict()),
      validator("json", Pty.CreateInput),
      async (c) => {
        try {
          const input = c.req.valid("json")
          const info = await Pty.create(input)
          return c.json(info)
        } catch (error) {
          if (error instanceof Error && error.message === "PTY cwd must match current project directory") {
            throw new HTTPException(400, { message: error.message })
          }
          throw error
        }
      },
    )
    .get(
      "/:ptyID",
      describeRoute({
        summary: "Get PTY session",
        description: "Retrieve a specific Pseudo Terminal (PTY) session.",
        operationId: "pty.get",
        responses: {
          200: {
            description: "Session info",
            content: {
              "application/json": {
                schema: resolver(Pty.Info),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ ptyID: Identifier.schema("pty") })),
      validator("query", z.object({}).strict()),
      async (c) => {
        const info = Pty.get(c.req.valid("param").ptyID)
        if (!info) throw new NotFoundError({ message: "PTY session not found" })
        return c.json(info)
      },
    )
    .put(
      "/:ptyID",
      describeRoute({
        summary: "Update PTY session",
        description: "Update title or size for a Pseudo Terminal (PTY) session.",
        operationId: "pty.update",
        responses: {
          200: {
            description: "Updated session",
            content: {
              "application/json": {
                schema: resolver(Pty.Info),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ ptyID: Identifier.schema("pty") })),
      validator("query", z.object({}).strict()),
      validator("json", Pty.UpdateInput),
      async (c) => {
        const info = await Pty.update(c.req.valid("param").ptyID, c.req.valid("json"))
        if (!info) throw new NotFoundError({ message: "PTY session not found" })
        return c.json(info)
      },
    )
    .delete(
      "/:ptyID",
      describeRoute({
        summary: "Remove PTY session",
        description: "Remove and terminate a Pseudo Terminal (PTY) session.",
        operationId: "pty.remove",
        responses: {
          200: {
            description: "Session removed",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ ptyID: Identifier.schema("pty") })),
      validator("query", z.object({}).strict()),
      validateEmptyOptionalJsonBody,
      async (c) => {
        const id = c.req.valid("param").ptyID
        const removed = await Pty.remove(id)
        if (!removed) throw new NotFoundError({ message: "PTY session not found" })
        return c.json(true)
      },
    )
    .get(
      "/:ptyID/output",
      describeRoute({
        summary: "Stream PTY output",
        description: "Stream buffered and live Pseudo Terminal (PTY) output through Server-Sent Events (SSE).",
        operationId: "pty.output",
        responses: {
          ...sseEncodingResponses,
          200: {
            description: "PTY output stream",
            content: {
              "text/event-stream": {
                schema: resolver(PtyOutputStreamEvent),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ ptyID: Identifier.schema("pty") })),
      validator("query", z.object({ cursor: PtyCursor.optional() }).strict()),
      async (c) => {
        const id = c.req.valid("param").ptyID
        if (!Pty.get(id)) throw new NotFoundError({ message: "PTY session not found" })
        const preparedConnection = Pty.prepareConnect(id, c.req.valid("query").cursor)
        c.header("X-Accel-Buffering", "no")
        c.header("X-Content-Type-Options", "nosniff")
        return streamGlobalSSE(c, async (stream) => {
          await streamPtyOutput(stream, preparedConnection)
        })
      },
    )
    .post(
      "/:ptyID/input",
      describeRoute({
        summary: "Write PTY input",
        description: "Write user input to a running Pseudo Terminal (PTY) session.",
        operationId: "pty.input",
        responses: {
          200: {
            description: "Input accepted",
            content: { "application/json": { schema: resolver(z.boolean()) } },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ ptyID: Identifier.schema("pty") })),
      validator("query", z.object({}).strict()),
      validator("json", Pty.Input),
      async (c) => {
        const id = c.req.valid("param").ptyID
        const accepted = Pty.input(id, c.req.valid("json").data)
        if (!accepted) throw new NotFoundError({ message: "PTY session not found" })
        return c.json(true)
      },
    ),
)
