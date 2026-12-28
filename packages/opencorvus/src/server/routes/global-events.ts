import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { sseEncodingResponses, createSerializedSSEWriter, streamGlobalSSE } from "../sse"
import z from "zod"
import { BusEvent } from "@/bus/bus-event"
import { GlobalBus } from "@/bus/global"
import { Session } from "@/session"
import {
  readLatestSessionDeletionRowID,
  readSessionDeletionBoundariesSince,
} from "@/task-api/retention-boundaries"
import { toolProgressSuperseded } from "@/session/tool-part-facts"
import { Event as ServerEvent, globalEnvelope } from "../event"
import { log, errorMessage } from "./global-route-common"

const EXTERNAL_DELETION_POLL_MS = 250
const MAX_LOCAL_DELETED_CACHE = 512

const localDeletedSessionIDs = new Set<string>()
let activeGlobalStreamCount = 0
let lastDeletionRowID = 0
let deletionPollTimer: ReturnType<typeof setInterval> | undefined

function rememberLocalDeletedSession(sessionID: string): void {
  localDeletedSessionIDs.add(sessionID)
  if (localDeletedSessionIDs.size > MAX_LOCAL_DELETED_CACHE) {
    const oldest = localDeletedSessionIDs.values().next().value
    if (oldest) localDeletedSessionIDs.delete(oldest)
  }
}

function reconcileExternalSessionDeletions(): void {
  try {
    const rows = readSessionDeletionBoundariesSince(lastDeletionRowID)
    if (rows.length === 0) return
    for (const row of rows) {
      lastDeletionRowID = Math.max(lastDeletionRowID, row.rowid)
      if (localDeletedSessionIDs.has(row.sessionID)) continue
      if (!row.info) continue
      rememberLocalDeletedSession(row.info.id)
      GlobalBus.emit("event", {
        directory: row.info.directory || "global",
        payload: {
          type: Session.Event.Deleted.type,
          properties: { info: row.info },
        },
      })
    }
  } catch (error) {
    log.warn("external session deletion reconciliation failed", { error: errorMessage(error) })
  }
}

function acquireExternalDeletionWatcher(): () => void {
  activeGlobalStreamCount += 1
  if (activeGlobalStreamCount === 1) {
    try {
      lastDeletionRowID = readLatestSessionDeletionRowID()
    } catch {
      lastDeletionRowID = 0
    }
    deletionPollTimer = setInterval(reconcileExternalSessionDeletions, EXTERNAL_DELETION_POLL_MS)
    deletionPollTimer.unref?.()
  }
  let released = false
  return () => {
    if (released) return
    released = true
    activeGlobalStreamCount = Math.max(0, activeGlobalStreamCount - 1)
    if (activeGlobalStreamCount === 0 && deletionPollTimer) {
      clearInterval(deletionPollTimer)
      deletionPollTimer = undefined
    }
  }
}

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
          const releaseWatcher = acquireExternalDeletionWatcher()
          const cleanup = (input?: { closeStream?: boolean; error?: unknown }) => {
            if (closed) return
            closed = true
            if (heartbeat) clearInterval(heartbeat)
            releaseWatcher()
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
            if (event.payload?.type === Session.Event.Deleted.type) {
              const deletedID = (event.payload as { properties?: { info?: { id?: unknown } } }).properties?.info?.id
              if (typeof deletedID === "string" && deletedID) rememberLocalDeletedSession(deletedID)
            }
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
