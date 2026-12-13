import { Hono, type Context } from "hono"
import { nativeControlPeer } from "../native-control-peer"
import { streamSSE } from "hono/streaming"
import { describeRoute, resolver } from "hono-openapi"
import { z } from "zod"
import { BrowserUseError, type BrowserScreencastFrameEvent } from "@/browser-use/protocol"
import { getBrowserUseService } from "@/browser-use/service"
import { badRequestBody, errors } from "../error"
import { validator } from "../validator"

const BrowserScope = z.object({
  sessionID: z.string().trim().min(1).optional().describe("Conversation owning the browser, including on another local service. Omit for this instance only."),
})

const BrowserOwnershipResponse = z
  .object({
    sessionId: z.string(),
    ownerSessionID: z.string(),
    ownership: z.enum(["agent", "human"]),
    freshObservationRequired: z.boolean().optional(),
    mode: z.string().optional(),
    url: z.string().optional(),
    title: z.string().optional(),
  })
  .strict()

const BrowserSessionListResponse = z
  .object({
    sessions: z.array(BrowserOwnershipResponse),
  })
  .strict()

async function control(c: Context, browserSessionID: string, action: "takeover" | "return" | "stream", sessionID?: string) {
  if (!sessionID) return
  const result = await nativeControlPeer(c.req.raw, { kind: "browser", action, sessionID, browserSessionID })
  if (result) return result
  if (getBrowserUseService().getOwnership(browserSessionID)?.ownerSessionID !== sessionID) {
    return c.json(badRequestBody("Browser session not found in this conversation."), 400)
  }
}

export function BrowserRoutes() {
  return new Hono()
    .get(
      "/sessions",
      describeRoute({
        summary: "List active native Browser Use sessions for a conversation",
        operationId: "browser.sessions",
        responses: {
          200: {
            description: "Active browser sessions",
            content: { "application/json": { schema: resolver(BrowserSessionListResponse) } },
          },
          ...errors(400, 500),
        },
      }),
      validator("query", BrowserScope),
      async (c) => {
        const { sessionID } = c.req.valid("query")
        if (sessionID) {
          const result = await nativeControlPeer(c.req.raw, { kind: "list", sessionID })
          if (result) return result
        }
        return c.json({
          sessions: sessionID
            ? getBrowserUseService().listSessionsForConversation(sessionID)
            : getBrowserUseService().listAllSessions(),
        })
      },
    )
    .post(
      "/:browserSessionID/takeover",
      describeRoute({
        summary: "Take over a Browser Use session for human co-browsing",
        operationId: "browser.takeover",
        responses: {
          200: {
            description: "Updated browser ownership",
            content: { "application/json": { schema: resolver(BrowserOwnershipResponse) } },
          },
          ...errors(400, 500),
        },
      }),
      validator("query", BrowserScope),
      async (c) => {
        const browserSessionID = c.req.param("browserSessionID")
        const result = await control(c, browserSessionID, "takeover", c.req.valid("query").sessionID)
        if (result) return result
        try {
          return c.json(await getBrowserUseService().takeover(browserSessionID))
        } catch (error) {
          if (error instanceof BrowserUseError) return c.json(badRequestBody(error.message), 400)
          throw error
        }
      },
    )
    .post(
      "/:browserSessionID/return",
      describeRoute({
        summary: "Return a Browser Use session to agent control",
        operationId: "browser.return",
        responses: {
          200: {
            description: "Updated browser ownership",
            content: { "application/json": { schema: resolver(BrowserOwnershipResponse) } },
          },
          ...errors(400, 500),
        },
      }),
      validator("query", BrowserScope),
      async (c) => {
        const browserSessionID = c.req.param("browserSessionID")
        const result = await control(c, browserSessionID, "return", c.req.valid("query").sessionID)
        if (result) return result
        try {
          return c.json(await getBrowserUseService().returnControl(browserSessionID))
        } catch (error) {
          if (error instanceof BrowserUseError) return c.json(badRequestBody(error.message), 400)
          throw error
        }
      },
    )
    .get(
      "/:browserSessionID/stream",
      describeRoute({
        summary: "Stream live CDP screencast frames for a Browser Use session over SSE",
        operationId: "browser.stream",
        responses: {
          200: {
            description: "Server-Sent Events screencast frame stream",
          },
          ...errors(400, 500),
        },
      }),
      validator("query", BrowserScope),
      async (c) => {
        const browserSessionID = c.req.param("browserSessionID")
        const result = await control(c, browserSessionID, "stream", c.req.valid("query").sessionID)
        if (result) return result
        const service = getBrowserUseService()
        const existing = service.getOwnership(browserSessionID)
        if (!existing) {
          return c.json(badRequestBody(`Browser session ${browserSessionID} not found`), 400)
        }
        return streamSSE(c, async (stream) => {
          const done = Promise.withResolvers<void>()
          let closed = false
          const finish = () => {
            closed = true
            done.resolve()
          }
          stream.onAbort(finish)
          // A late subscriber can receive the current frame immediately. Keep one
          // latest frame while writing ready or waiting on a slow connection.
          let pending: BrowserScreencastFrameEvent["payload"] | undefined
          let writing = true
          async function flush() {
            writing = true
            while (!closed && pending) {
              const frame = pending
              pending = undefined
              await stream.writeSSE({ event: "frame", data: JSON.stringify(frame) })
            }
            writing = false
          }
          const unsubscribe = await service.subscribeScreencast(
            browserSessionID,
            (frame) => {
              if (closed) return
              pending = frame
              if (!writing) void flush().catch(finish)
            },
            finish,
          )
          try {
            if (!closed) await stream.writeSSE({ event: "ready", data: JSON.stringify(existing) })
            void flush().catch(finish)
            await done.promise
          } finally {
            await unsubscribe()
          }
        })
      },
    )
}
