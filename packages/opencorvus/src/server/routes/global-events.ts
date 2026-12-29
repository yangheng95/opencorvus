import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import { errors } from "../error"
import { HttpEmptyQuery } from "../query-schema"
import { sseEncodingResponses, createSerializedSSEWriter, streamGlobalSSE } from "../sse"
import z from "zod"
import { BusEvent } from "@/bus/bus-event"
import { GlobalBus } from "@/bus/global"
import { Session } from "@/session"
import {
  isLocalSessionDeletionPublished,
  markLocalSessionDeletionPublished,
  readLatestSessionDeletionRowID,
  readSessionDeletionBoundariesSince,
} from "@/task-api/retention-boundaries"
import { toolProgressSuperseded } from "@/session/tool-part-facts"
import { Event as ServerEvent, globalEnvelope } from "../event"
import { log, errorMessage } from "./global-route-common"

const EXTERNAL_DELETION_POLL_MS = 250
const MAX_DELIVERED_DELETION_KEYS = 512

let activeEventStreamCount = 0
let lastDeletionRowID = 0
let deletionPollTimer: ReturnType<typeof setInterval> | undefined

function sessionDeletionDedupeKey(payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object") return undefined
  const record = payload as {
    type?: unknown
    occurrenceID?: unknown
    properties?: { info?: { id?: unknown } }
  }
  if (record.type !== Session.Event.Deleted.type) return undefined
  const sessionID = typeof record.properties?.info?.id === "string" ? record.properties.info.id : ""
  if (!sessionID) return undefined
  const occurrenceID = typeof record.occurrenceID === "string" && record.occurrenceID.length > 0 ? record.occurrenceID : ""
  return occurrenceID ? `${sessionID}:${occurrenceID}` : sessionID
}

export function createSessionDeletionDeduplicator(): (payload: unknown) => boolean {
  const seenKeys = new Set<string>()
  const seenSessions = new Set<string>()
  return (payload: unknown) => {
    const key = sessionDeletionDedupeKey(payload)
    if (!key) return true
    const sessionID = (payload as { properties?: { info?: { id?: string } } }).properties?.info?.id ?? ""
    if (seenKeys.has(key) || (sessionID && seenSessions.has(sessionID))) return false
    seenKeys.add(key)
    if (sessionID) seenSessions.add(sessionID)
    if (seenKeys.size > MAX_DELIVERED_DELETION_KEYS) {
      const oldest = seenKeys.values().next().value
      if (oldest !== undefined) seenKeys.delete(oldest)
    }
    if (seenSessions.size > MAX_DELIVERED_DELETION_KEYS) {
      const oldest = seenSessions.values().next().value
      if (oldest !== undefined) seenSessions.delete(oldest)
    }
    return true
  }
}

function reconcileExternalSessionDeletions(): void {
  try {
    const rows = readSessionDeletionBoundariesSince(lastDeletionRowID)
    if (rows.length === 0) return
    for (const row of rows) {
      lastDeletionRowID = Math.max(lastDeletionRowID, row.rowid)
      if (isLocalSessionDeletionPublished(row.sessionID, row.occurrenceID)) continue
      if (!row.info) continue
      markLocalSessionDeletionPublished(row.info.id, row.occurrenceID)
      GlobalBus.emit("event", {
        directory: row.info.directory || "global",
        payload: {
          occurrenceID: row.occurrenceID,
          type: Session.Event.Deleted.type,
          properties: { info: row.info },
        },
      })
    }
  } catch (error) {
    log.warn("external session deletion reconciliation failed", { error: errorMessage(error) })
  }
}

export function acquireExternalDeletionWatcher(): () => void {
  activeEventStreamCount += 1
  if (activeEventStreamCount === 1) {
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
    activeEventStreamCount = Math.max(0, activeEventStreamCount - 1)
    if (activeEventStreamCount === 0 && deletionPollTimer) {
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
          ...errors(400),
        },
      }),
      validator("query", HttpEmptyQuery),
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
          const acceptSessionDeletion = createSessionDeletionDeduplicator()
          const writer = createSerializedSSEWriter(stream, (error) => cleanup({ error }))
          const writeData = (data: string) => closed ? writer.idle() : writer.write(data)
          handler = bind((event: import("@/bus/global").GlobalEvent) => {
            if (!acceptSessionDeletion(event.payload)) return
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
