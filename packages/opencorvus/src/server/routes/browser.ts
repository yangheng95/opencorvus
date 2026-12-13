import { Hono } from "hono"
import { streamSSE } from "hono/streaming"
import { describeRoute, resolver } from "hono-openapi"
import { z } from "zod"
import { BrowserUseError } from "@/browser-use/protocol"
import { getBrowserUseService } from "@/browser-use/service"
import { badRequestBody, errors } from "../error"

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
      async (c) => {
        const sessionID = c.req.query("sessionID")?.trim() ?? ""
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
      async (c) => {
        const browserSessionID = c.req.param("browserSessionID")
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
      async (c) => {
        const browserSessionID = c.req.param("browserSessionID")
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
      async (c) => {
        const browserSessionID = c.req.param("browserSessionID")
        const service = getBrowserUseService()
        const existing = service.getOwnership(browserSessionID)
        if (!existing) {
          return c.json(badRequestBody(`Browser session ${browserSessionID} not found`), 400)
        }
        return streamSSE(c, async (stream) => {
          let closed = false
          let finish!: () => void
          const done = new Promise<void>((resolve) => {
            finish = () => {
              closed = true
              resolve()
            }
          })
          stream.onAbort(finish)
          const unsubscribe = await service.subscribeScreencast(browserSessionID, (frame) => {
            if (closed) return
            void stream.writeSSE({ event: "frame", data: JSON.stringify(frame) }).catch(finish)
          }, finish)
          try {
            if (!closed) await stream.writeSSE({ event: "ready", data: JSON.stringify(existing) })
            await done
          } finally {
            await unsubscribe()
          }
        })
      },
    )
}
