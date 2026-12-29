import { STREAM_EVENT_MAX_BYTES } from "@opencorvus-ai/transport-protocol"
import { Hono } from "hono"
import { Identifier } from "@/id/id"
import {
  createSerializedSSEWriter,
  flushSSEHeaders,
  sseDataFrameBytes,
  sseEncodingResponses,
  streamAbortSignal,
  streamGlobalSSE,
  streamProjectSSE,
} from "@/server/sse"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import z from "zod"
import { Plugin } from "@/plugin"
import { HarnessLiveEventSchema } from "@/runtime/harness-protocol"
import { HttpEventCursor } from "@/server/query-schema"
import { SessionInbox } from "@/session/inbox"
import { SessionWakeHub } from "@/session/wake-hub"
import { SessionEventLog } from "@/session/event-log"
import { Instance } from "@/project/instance"
import { SessionSummary } from "@/session/summary"
import { errors } from "@/server/error"
import { ProtocolStore, type ProtocolEventView } from "@/protocol/store"
import { appendConversationLiveEvent } from "@/protocol/conversation-live-buffer"
import { mirrorSessionBusEvent, standaloneQuestionSnapshot } from "@/protocol/session-mirror"
import {
  SessionResolvedQuestion,
  SessionConnectedEvent,
  SessionProtocolEvent,
  SessionProtocolEventType,
  SessionStreamEvent,
} from "@/engine/model"
import { timelineOrderKey } from "@/timeline/order"
import { assertActiveProjectSession } from "@/server/active-project-session"
import { Question } from "@/question"
import { bridgePeerMessage, bridgePeerPart } from "@/orchestrator/protocol/message-bridge"
import { CONVERSATION_TAIL_MESSAGE_LIMIT } from "@/conversation/history-window"
import { sessionLineageIdentity } from "@/engine/task-session-lineage"
import { GlobalBus } from "@/bus/global"
import { sessionDeletionEventID, sessionExistsInProjectGeneration } from "@/session/retention-read"
import { conversationTransportEventDisposition, projectConversationTransportTranscript } from "@/conversation/transport"
import { log } from "./shared"
import { sessionConversationTailProjection, protocolSessionEvent, pendingPermissionsForConversation } from "./projection"

const SessionMetadataEvent = SessionProtocolEvent.extend({
  type: z.literal("session.updated"),
  payload: z.object({
    sessionID: z.string(),
    orderKey: z.string(),
    info: z.object({ id: z.string(), metadata: z.record(z.string(), z.unknown()).optional() }),
  }),
})

const SnapshotOverflow = z.object({
  type: z.literal("session.snapshot.overflow"),
  bytes: z.number().int().positive(),
  maxBytes: z.literal(STREAM_EVENT_MAX_BYTES),
})

export function boundedSessionSnapshot(data: string) {
  const bytes = sseDataFrameBytes(data)
  if (bytes <= STREAM_EVENT_MAX_BYTES) return { data, overflow: false }
  const overflow = SnapshotOverflow.parse({ type: "session.snapshot.overflow", bytes, maxBytes: STREAM_EVENT_MAX_BYTES })
  return { data: JSON.stringify(overflow), overflow: true }
}

function selectedSessionEvent(event: ProtocolEventView, options?: { historicalReconnect?: boolean }) {
  if (event.type !== SessionMetadataEvent.shape.type.value) {
    const projected = protocolSessionEvent(event)
    if (options?.historicalReconnect && event.type === "session.error" && projected.notify && projected.notify.tier < 3) {
      return { ...projected, notify: { tier: 3 as const } }
    }
    return projected
  }
  return SessionMetadataEvent.parse({
    event_id: event.id,
    session_id: event.sessionID,
    type: event.type,
    orderKey: event.orderKey,
    emittedAt: event.time.emitted,
    timestamp: event.time.emitted,
    sequence: event.sequence,
    summary: event.summary,
    payload: event.payload,
  })
}

function isHistoricalSessionErrorSuperseded(
  treeSessionID: string,
  error: ProtocolEventView,
  transcript: readonly { info: { sessionID: string; role: string; time: { created: number; completed?: number }; error?: unknown } }[],
): boolean {
  const errorAt = error.time.emitted
  // Any subsequent settled non-error assistant reply in the same session supersedes an older error.
  for (const entry of transcript) {
    if (entry.info.sessionID !== treeSessionID || entry.info.role !== "assistant") continue
    const completedAt = entry.info.time.completed
    if (completedAt !== undefined && completedAt > errorAt && !entry.info.error) return true
  }
  // Any subsequent successful session control (e.g. a later compaction that succeeded after an earlier not_smaller error)
  // or settled non-error assistant_turn in SessionEventLog supersedes the older error.
  const recentEvents = SessionEventLog.list(treeSessionID, { limit: 64 })
  for (const row of recentEvents) {
    if (row.time_created <= errorAt) continue
    if (row.kind === "assistant_turn") {
      const completedAt = row.payload?.completed_at
      const hasError = Boolean(row.payload?.error)
      if (typeof completedAt === "number" && completedAt > errorAt && !hasError) return true
    }
    if (row.kind === "session_control") {
      const status = row.payload?.status
      if (status === "succeeded" || status === "completed") return true
    }
  }
  return false
}

function includeSessionTreeEvent(
  input: {
    sessionTreeIDs: Set<string>
    selectedSessionID: string
    projectID: string
  },
  event: { sessionID?: string },
): boolean {
  const eventSessionID = event.sessionID
  if (!eventSessionID) return false
  const lineage = sessionLineageIdentity(eventSessionID)
  if (!lineage || lineage.projectID !== input.projectID) return false
  const selectedIndex = lineage.sessionIDs.indexOf(input.selectedSessionID)
  if (selectedIndex < 0) return false
  for (const sessionID of lineage.sessionIDs.slice(0, selectedIndex + 1)) input.sessionTreeIDs.add(sessionID)
  return true
}

export const SessionEventStreamTestHooks: {
  afterConversationSnapshotRead?: (input: { sessionID: string }) => void | Promise<void>
} = {}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

export function SessionEventRoutes() {
  return new Hono()
    .get(
      "/:sessionID/native-control-events",
      describeRoute({
        summary: "Subscribe to browser and desktop control changes for a session",
        operationId: "session.nativeControlEvents",
        responses: {
          ...errors(400, 404),
          ...sseEncodingResponses,
          200: {
            description: "Refresh the indicated ownership records, including on connection",
            content: { "text/event-stream": { schema: resolver(z.object({ browser: z.boolean(), computer: z.boolean() })) } },
          },
        },
      }),
      validator("param", z.object({ sessionID: Identifier.schema("session") })),
      validator("query", z.strictObject({})),
      async (c) => {
        const { sessionID } = c.req.valid("param")
        const session = await assertActiveProjectSession(sessionID)
        const projectID = session.projectID
        const projectGeneration = Instance.projectGeneration
        return streamGlobalSSE(c, async (stream, bind) => {
          const done = Promise.withResolvers<void>()
          let closed = false
          let writing = false
          // A new subscriber can have a status read in flight. Refresh once
          // after subscribing, then only for committed ownership changes.
          let browser = true
          let computer = true
          let keepalive = false
          let cursor: number | undefined
          let closeAfterFlush = false
          const finish = (error?: unknown) => {
            closed = true
            if (error) done.reject(error)
            else done.resolve()
          }
          async function flush() {
            if (writing) return
            writing = true
            try {
              while (!closed && (browser || computer || keepalive)) {
                if (browser || computer) {
                  const data = JSON.stringify({ browser, computer })
                  browser = computer = false
                  keepalive = false
                  await stream.writeSSE({ data })
                } else if (keepalive) {
                  keepalive = false
                  await stream.write(": keepalive\n\n")
                }
              }
              if (closeAfterFlush && !closed) finish()
            } finally {
              writing = false
            }
          }
          const check = bind(() => {
            if (closed || closeAfterFlush) return
            try {
              closeAfterFlush = !sessionExistsInProjectGeneration(sessionID, projectID, projectGeneration)
              const latest = SessionEventLog.latestSeq(sessionID)
              if (cursor !== undefined && latest > cursor) {
                for (const row of SessionEventLog.list(sessionID, { afterSeq: cursor, throughSeq: latest, kinds: ["session_control"] })) {
                  if (row.payload.control === "browser_ownership_changed") browser = true
                  if (row.payload.control === "computer_ownership_changed") computer = true
                }
              }
              cursor = latest
              if (browser || computer || closeAfterFlush) void flush().catch(finish)
            } catch (error) {
              finish(error)
            }
          })
          const unsubscribe = SessionWakeHub.subscribe({
            sessionID,
            projectID,
            sources: ["event_log", "deleted", "external_db"],
            onWake: check,
          })
          const heartbeat = setInterval(
            bind(() => {
              if (closed || closeAfterFlush) return
              keepalive = true
              void flush().catch(finish)
            }),
            10_000,
          )
          heartbeat.unref?.()
          try {
            stream.onAbort(() => finish())
            check()
            await done.promise
          } finally {
            clearInterval(heartbeat)
            unsubscribe()
          }
        })
      },
    )
    .get(
      "/:sessionID/events",
      describeRoute({
        summary: "Subscribe to session events",
        operationId: "session.events",
        responses: {
          ...errors(400, 404),
          ...sseEncodingResponses,
          200: {
            description: "Session event stream",
            content: {
              "text/event-stream": {
                schema: resolver(z.union([SessionStreamEvent, SessionMetadataEvent, SnapshotOverflow])),
              },
            },
          },
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Identifier.schema("session").meta({ description: "Session ID" }),
        }),
      ),
      validator("query", z.strictObject({})),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const session = await assertActiveProjectSession(sessionID)
        const directory = Instance.directory
        const projectGeneration = Instance.projectGeneration
        const readPendingQuestions = await Question.pendingSnapshotReader()
        c.header("X-Accel-Buffering", "no")
        c.header("X-Content-Type-Options", "nosniff")
        return streamGlobalSSE(c, async (stream, bind) => {
          let heartbeat: ReturnType<typeof setInterval> | undefined
          let stopProtocol = () => {}
          let stopPeer = () => {}
          let finishStream = () => {}
          let closed = false
          const cleanup = (input?: { closeStream?: boolean; error?: unknown }) => {
            if (closed) return
            closed = true
            if (heartbeat) clearInterval(heartbeat)
            stopPeer()
            stopProtocol()
            if (input?.error) {
              log.warn("session event stream write failed", {
                sessionID,
                error: errorMessage(input.error),
              })
            }
            if (input?.closeStream) stream.close()
            finishStream()
          }
          const finished = new Promise<void>((resolve) => {
            finishStream = resolve
          })
          let bufferingProtocolEvents = true
          let bufferedProtocolEvents: ProtocolEventView[] = []
          // Retained frames keep their identities. Only superseded events need a rolling replay window.
          const seenProtocolEventIDs = new Set<string>()
          const supersededIDs = new Set<string>()
          const replayWindow = 2048
          const writer = createSerializedSSEWriter(stream, (error) => cleanup({ error }))
          const writeData = (data: string) => closed ? writer.idle() : writer.write(data)
          let bufferedBytes = 0
          const sessionTreeIDs = new Set([sessionID])
          const ownsSession = (candidate: string) => includeSessionTreeEvent(
            { sessionTreeIDs, selectedSessionID: sessionID, projectID: session.projectID },
            { sessionID: candidate },
          )
          let inboxCursor: SessionInbox.ViewCursor | undefined
          const captureInboxCursor = (candidate: unknown) => {
            if (!candidate || typeof candidate !== "object") return
            const parsed = SessionInbox.View.safeParse(candidate)
            if (!parsed.success || (inboxCursor && parsed.data.revision < inboxCursor.revision)) return
            inboxCursor = SessionInbox.cursorForView(parsed.data)
          }
          const receiveProtocolEvent = bind((event: ProtocolEventView) => {
            if (closed) return
            if (event.type === "session.deleted") {
              const deletedSessionID = event.sessionID ?? event.aggregateID
              if (deletedSessionID !== sessionID) return
              void writeData(JSON.stringify(selectedSessionEvent(event))).finally(() => cleanup({ closeStream: true }))
              return
            }
            if (!event.sessionID || !ownsSession(event.sessionID)) return
            if (conversationTransportEventDisposition(event.type, event.payload) === "omit") return
            if (event.sessionID === sessionID && event.type === SessionInbox.Event.Updated.type) {
              captureInboxCursor(event.payload?.view)
            }
            if (bufferingProtocolEvents) {
              if (seenProtocolEventIDs.has(event.id) || supersededIDs.has(event.id)) return
              seenProtocolEventIDs.add(event.id)
              bufferedBytes += Buffer.byteLength(JSON.stringify(event))
              appendConversationLiveEvent(bufferedProtocolEvents, event, (previous) => {
                bufferedBytes -= Buffer.byteLength(JSON.stringify(previous))
                seenProtocolEventIDs.delete(previous.id)
                supersededIDs.add(previous.id)
                if (supersededIDs.size > replayWindow) supersededIDs.delete(supersededIDs.values().next().value!)
              })
              writer.withinCapacity(bufferedProtocolEvents.length, bufferedBytes)
              return
            }
            void writeData(JSON.stringify(selectedSessionEvent(event)))
          })
          try {
            // Local notifications may overtake a peer commit. Advance a single
            // cursor for both, preserving the original ID and sequence.
            const readExecution = ProtocolStore.createSessionExecutionReader(ownsSession)
            const fail = (error: unknown) => cleanup({ closeStream: true, error })
            const deliverExecution = () => {
              readExecution.drain(receiveProtocolEvent)
            }
            const receiveLive = bind((event: ProtocolEventView) => {
              if (closed) return
              if (event.sequence === 0 || !ProtocolStore.sessionExecutionEventTypes.has(event.type)) {
                return receiveProtocolEvent(event)
              }
              try {
                if (event.sessionID && ownsSession(event.sessionID)) deliverExecution()
              } catch (error) {
                fail(error)
              }
            })
            const stopSessionProtocol = ProtocolStore.subscribeEvents(receiveLive, {
              aggregate: "session",
              types: [...SessionProtocolEventType.options, SessionMetadataEvent.shape.type.value],
            })
            const stopTaskLifecycleProtocol = ProtocolStore.subscribeEvents(receiveLive, {
              aggregate: "task",
              types: [...ProtocolStore.sessionExecutionEventTypes],
            })
            const closeIfProjectDeleted = bind(() => {
              if (closed) return
              if (sessionExistsInProjectGeneration(sessionID, session.projectID, projectGeneration)) return
              void writer.idle().finally(() => cleanup({ closeStream: true }))
            })
            const onGlobalProjectEvent = bind((event: import("@/bus/global").GlobalEvent) => {
              if (closed || event.payload?.type !== "project.deleted") return
              const props = event.payload.properties as { id?: unknown } | undefined
              if (props?.id !== session.projectID) return
              closeIfProjectDeleted()
            })
            GlobalBus.on("event", onGlobalProjectEvent)
            stopProtocol = () => {
              GlobalBus.off("event", onGlobalProjectEvent)
              stopSessionProtocol()
              stopTaskLifecycleProtocol()
            }
            const publishSnapshot = async (initial: boolean) => {
              bufferingProtocolEvents = true
              // The message and part tables are the canonical Session transcript.
              // Subscribe first, then read their bounded tail: a message committed
              // before this subscription is in the snapshot. Later local changes
              // and peer updates use the same live bridge. Structural changes
              // invalidate the snapshot.
              // Stable message/part IDs
              // are buffered until the snapshot is sent. Complete values supersede
              // older snapshots and their deltas in that buffer, so replay cannot
              // take a persisted Part back through its historical empty prefix.
              const connectionConversation = await sessionConversationTailProjection(
                session,
                CONVERSATION_TAIL_MESSAGE_LIMIT,
              )
              const changes = await Instance.provideProjectIdentity({
                directory,
                fn: () => SessionSummary.diff({ sessionID }),
              })
              if (initial) await SessionEventStreamTestHooks.afterConversationSnapshotRead?.({ sessionID })
              for (const treeSessionID of connectionConversation.sessionIDs) sessionTreeIDs.add(treeSessionID)
              const pendingPermissions = await pendingPermissionsForConversation(session.projectID, sessionTreeIDs)
              const questionSnapshot = standaloneQuestionSnapshot(session.projectID, sessionTreeIDs, readPendingQuestions())
              const { pendingQuestions } = questionSnapshot
              const resolvedQuestions = questionSnapshot.resolvedQuestions.map((question) =>
                SessionResolvedQuestion.parse(question),
              )
              if (initial) SessionInbox.recoverDeadOwnerClaim(sessionID)
              const inbox = SessionInbox.view(sessionID)
              captureInboxCursor(inbox)
              const conversationSnapshot = {
                changes,
                transcript: projectConversationTransportTranscript(connectionConversation.transcript),
                view: connectionConversation.view,
                agentView: connectionConversation.agentView,
                history: connectionConversation.history,
                pendingPermissions,
                pendingQuestions,
                resolvedQuestions,
                inbox,
              }
              await Promise.all([stopSessionProtocol.drain(), stopTaskLifecycleProtocol.drain()])
              const connectedAt = Date.now()
              const snapshot = boundedSessionSnapshot(
                JSON.stringify(
                  SessionConnectedEvent.parse({
                    event_id: `session-connected-${connectedAt}`,
                    session_id: sessionID,
                    orderKey: timelineOrderKey({
                      domain: "session",
                      time: session.time.created,
                      id: sessionID,
                    }),
                    type: "session.connected",
                    emittedAt: connectedAt,
                    timestamp: connectedAt,
                    sequence: 0,
                    summary: "Session event stream connected",
                    payload: { sessionID, conversationSnapshot },
                  }),
                ),
              )
              await writeData(snapshot.data)
              if (snapshot.overflow) {
                cleanup()
                return
              }
              const historicalReconnectIDs = new Set<string>()
              if (initial) {
                const reconnectEvents = [
                  ...connectionConversation.executionEvents,
                  ...[...sessionTreeIDs].flatMap((treeSessionID) => {
                    const error = ProtocolStore.latestSessionEvent(treeSessionID, "session.error")
                    if (!error) return []
                    if (isHistoricalSessionErrorSuperseded(treeSessionID, error, connectionConversation.transcript)) {
                      return []
                    }
                    historicalReconnectIDs.add(error.id)
                    return [error]
                  }),
                ].sort((left, right) => left.time.emitted - right.time.emitted || left.id.localeCompare(right.id))
                deliverExecution()
                // Only historical events outside the live prefix belong ahead
                // of it. A newer live idle must win over a snapshot's retry.
                const liveEvents = bufferedProtocolEvents
                bufferedProtocolEvents = []
                for (const event of reconnectEvents) receiveProtocolEvent(event)
                bufferedProtocolEvents = bufferedProtocolEvents.concat(liveEvents)
                writer.withinCapacity(bufferedProtocolEvents.length, bufferedBytes)
              }
              bufferingProtocolEvents = false
              const releaseWrites = bufferedProtocolEvents
                .splice(0)
                .map((event) =>
                  writeData(
                    JSON.stringify(
                      selectedSessionEvent(event, {
                        historicalReconnect: historicalReconnectIDs.has(event.id),
                      }),
                    ),
                  ),
                )
              bufferedBytes = 0
              seenProtocolEventIDs.clear()
              supersededIDs.clear()
              if (releaseWrites.length > 0) await releaseWrites[releaseWrites.length - 1]
            }
            // One writer per connection. A peer commit during a read or
            // backpressured write requires one more read after it settles.
            let refreshing = true
            let dirty = false
            const refresh = async (initial: boolean) => {
              refreshing = true
              try {
                do {
                  dirty = false
                  await publishSnapshot(initial)
                  initial = false
                } while (dirty && !closed)
              } finally {
                refreshing = false
              }
            }
            stopPeer = SessionWakeHub.subscribePeerConversation({
              onMessage: bridgePeerMessage,
              onPart: bridgePeerPart,
              projectID: session.projectID,
              projectGeneration,
              ownsSession,
              onExternalCommit: bind(() => {
                if (closed) return
                if (!sessionExistsInProjectGeneration(sessionID, session.projectID, projectGeneration)) {
                  void writer.idle().finally(() => cleanup({ closeStream: true }))
                  return
                }
                deliverExecution()
                // Pending inputs have no Message/Part receipt. Mirror just the
                // committed inbox projection through the normal live buffer.
                if (!inboxCursor) return
                const properties = SessionInbox.updateAfter(sessionID, inboxCursor)
                if (!properties) return
                captureInboxCursor(properties.view)
                void mirrorSessionBusEvent({ type: SessionInbox.Event.Updated.type, properties }, sessionID).catch(fail)
              }),
              onWake: bind(() => {
                if (closed) return
                if (!sessionExistsInProjectGeneration(sessionID, session.projectID, projectGeneration)) {
                  void writer.idle().finally(() => cleanup({ closeStream: true }))
                  return
                }
                if (refreshing) dirty = true
                else void refresh(false).catch(fail)
              }),
              onError: fail,
            })
            // A subscription check can fail synchronously, before stopPeer
            // is assigned. Also observe aborts during the initial snapshot.
            if (closed) stopPeer()
            stream.onAbort(() => cleanup())
            if (!closed) await refresh(true)
            if (!closed) {
              const deletedEventID = sessionDeletionEventID(sessionID)
              if (deletedEventID) {
                const now = Date.now()
                await writeData(
                  JSON.stringify(
                    SessionProtocolEvent.parse({
                      event_id: deletedEventID,
                      session_id: sessionID,
                      orderKey: timelineOrderKey({
                        domain: "session",
                        time: session.time.created,
                        id: sessionID,
                      }),
                      type: "session.deleted",
                      emittedAt: now,
                      timestamp: now,
                      sequence: 0,
                      summary: "Session deleted",
                      payload: { sessionID },
                    }),
                  ),
                )
                cleanup({ closeStream: true })
              } else if (!sessionExistsInProjectGeneration(sessionID, session.projectID, projectGeneration)) {
                cleanup({ closeStream: true })
              }
            }
            if (closed) {
              await writer.idle()
              return
            }
            heartbeat = setInterval(
              bind(() => {
                const now = Date.now()
                const eventID = `session-heartbeat-${now}`
                void writeData(
                  JSON.stringify(
                    SessionProtocolEvent.parse({
                      event_id: eventID,
                      session_id: sessionID,
                      orderKey: timelineOrderKey({
                        domain: "session",
                        time: session.time.created,
                        id: sessionID,
                      }),
                      type: "session.heartbeat",
                      emittedAt: now,
                      timestamp: now,
                      sequence: 0,
                      summary: "Session event stream heartbeat",
                      payload: { sessionID },
                    }),
                  ),
                )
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
    .get(
      "/:sessionID/harness/stream",
      describeRoute({
        summary: "Stream live HarnessPort events",
        description:
          "Cursor-resumable SSE stream of unified HarnessPort live frames (durable SessionEventLog events plus transient text_delta, reasoning_delta, tool_progress, permission_asked, status, and error frames).",
        tags: ["Session"],
        operationId: "session.harnessStream",
        responses: {
          ...sseEncodingResponses,
          200: {
            description: "Unified HarnessPort live event stream",
            content: {
              "text/event-stream": {
                schema: resolver(HarnessLiveEventSchema),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      validator(
        "query",
        z.strictObject({
          afterSeq: HttpEventCursor.optional(),
          follow: z.enum(["true", "false"]).optional(),
          stopWhenIdle: z.enum(["true", "false"]).optional(),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const query = c.req.valid("query")
        await assertActiveProjectSession(sessionID)
        const directory = Instance.directory
        const port = await Plugin.openHarnessPort(sessionID)
        const follow = query.follow !== "false"
        const stopWhenIdle = query.stopWhenIdle === "true"
        c.header("X-Accel-Buffering", "no")
        c.header("X-Content-Type-Options", "nosniff")
        return streamProjectSSE(c, directory, async (stream) => {
          const signal = streamAbortSignal(stream)
          try {
            if (follow) await flushSSEHeaders(stream)
            for await (const frame of port.stream({
              afterSeq: query.afterSeq ?? 0,
              follow,
              stopWhenIdle,
              signal,
            })) {
              if (signal.aborted) break
              await stream.writeSSE({
                event: frame.type,
                data: JSON.stringify(frame),
              })
            }
          } catch (error) {
            if (!signal.aborted) {
              log.warn("harness live event stream failed", {
                sessionID,
                error: errorMessage(error),
              })
            }
          }
        })
      },
    )
}
