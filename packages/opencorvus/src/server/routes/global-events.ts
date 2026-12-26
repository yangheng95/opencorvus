import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { sseEncodingResponses, createSerializedSSEWriter, streamGlobalSSE } from "../sse"
import z from "zod"
import { BusEvent } from "@/bus/bus-event"
import { GlobalBus } from "@/bus/global"
import { toolProgressSuperseded } from "@/session/tool-part-facts"
import { Event as ServerEvent, globalEnvelope } from "../event"
import { log, errorMessage } from "./global-route-common"

export function GlobalEventRoutes() {
  return new Hono()
    .get(
      "/event",
      describeRoute({
        summary: "Get global events",
        description: "Subscribe to global events from the OpenCorvus system using server-sent events.",
        operationId: "global.event",
        responses: {
          ...sseEncodingResponses,
          200: {
            description: "Event stream",
            content: {
              "text/event-stream": {
                schema: resolver(
                  z
                    .object({
                      directory: z.string(),
                      payload: BusEvent.payloads(),
                    })
                    .meta({
                      ref: "GlobalEvent",
                    }),
                ),
              },
            },
          },
        },
      }),
      async (c) => {
        log.info("global event connected")
        c.header("X-Accel-Buffering", "no")
        c.header("X-Content-Type-Options", "nosniff")
        return streamGlobalSSE(c, async (stream, bind) => {
          let heartbeat: ReturnType<typeof setInterval> | undefined
          let finishStream = () => {}
          let closed = false
          const cleanup = (input?: { closeStream?: boolean; error?: unknown }) => {
            if (closed) return
            closed = true
            if (heartbeat) clearInterval(heartbeat)
            GlobalBus.off("event", handler)
            if (input?.error) {
              log.warn("global event stream write failed", { error: errorMessage(input.error) })
            }
            if (input?.closeStream) stream.close()
            finishStream()
          }
          const finished = new Promise<void>((resolve) => {
            finishStream = resolve
          })
          let handler = (_event: import("@/bus/global").GlobalEvent) => {}
          const writer = createSerializedSSEWriter(stream, (error) => cleanup({ error }))
          const writeData = (data: string) => closed ? writer.idle() : writer.write(data)
          handler = bind((event: import("@/bus/global").GlobalEvent) => {
            if (toolProgressSuperseded(event.payload)) return
            const envelope = {
              directory: typeof event.directory === "string" && event.directory.length > 0 ? event.directory : "global",
              payload: event.payload,
            }
            void writeData(JSON.stringify(envelope))
          })
          try {
            GlobalBus.on("event", handler)
            stream.onAbort(() => {
              cleanup()
              log.info("global event disconnected")
            })
            await writeData(JSON.stringify(globalEnvelope("global", ServerEvent.Connected, {})))
            if (closed) return

            // Send heartbeat every 10s to prevent stalled proxy streams.
            heartbeat = setInterval(
              bind(() => {
                void writeData(JSON.stringify(globalEnvelope("global", ServerEvent.Heartbeat, {})))
              }),
              10_000,
            )
            heartbeat.unref?.()

            await finished
            await writer.idle()
          } finally {
            cleanup()
          }
        })
      },
    )
}
