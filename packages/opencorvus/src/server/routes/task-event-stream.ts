import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import { HttpEventCursor, HttpTaskEventQuery } from "../query-schema"
import { sseEncodingResponses, createSerializedSSEWriter, streamGlobalSSE, sseDataFrameBytes, type SSEMetadata } from "../sse"
import { HTTPException } from "hono/http-exception"
import z from "zod"
import { TaskEvent, Task } from "@/engine/model"
import { isTaskDeleted, requireTaskInCurrentProject } from "@/engine/task-project-read"
import { ProtocolStore } from "@/protocol/store"
import { SessionWakeHub } from "@/session/wake-hub"
import { errors, TaskProjectConflict } from "../error"
import { Log } from "@/util/log"
import { sessionBelongsToTask, taskSession } from "@/engine/task-session-lineage"
import { bridgePeerPart } from "@/orchestrator/protocol/message-bridge"
import { Project } from "@/project/project"
import { GlobalBus } from "@/bus/global"
import { taskRootDirectory } from "@/engine/task-directory"
import { timelineOrderKey } from "@/timeline/order"
import { conversationTransportEventDisposition } from "@/conversation/transport"
import { protocolTaskEvent } from "./task-event-codec"

const log = Log.create({ service: "server.routes.orchestrator" })

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

type TaskEvent = ReturnType<typeof ProtocolStore.listTaskEventsAfter>[number]
type TaskFrame = {
  sequence: number
  liveSequence: number
  liveEpoch?: number
  terminal: boolean
  data?: string
  metadata?: SSEMetadata
}

/** Omitted frames are ordered markers. They must wait behind visible frames. */
export function taskEventReplay(
  cursor: number,
  liveCursor: number,
  write: (data: string, metadata?: SSEMetadata) => Promise<void>,
  liveEpoch?: number,
  onTerminal?: (delivery?: Promise<void>) => void,
) {
  const buffered: TaskFrame[] = []
  let bytes = 0
  let terminated = false
  function project(event: TaskEvent): TaskFrame {
    return {
      sequence: event.sequence,
      metadata: event.sequence > 0 ? { id: String(event.sequence) } : undefined,
      liveSequence: event.liveSequence ?? 0,
      liveEpoch: event.liveEpoch,
      terminal: event.type === "task.deleted",
      data: conversationTransportEventDisposition(event.type, event.payload) === "omit"
        ? undefined : JSON.stringify(protocolTaskEvent(event)),
    }
  }
  function deliver(frame: TaskFrame) {
    if (terminated) return
    if (frame.sequence > 0) {
      if (frame.sequence <= cursor) return
      cursor = frame.sequence
    } else {
      if (frame.liveEpoch !== undefined) {
        if (liveEpoch !== undefined && frame.liveEpoch < liveEpoch) return
        if (liveEpoch !== undefined && frame.liveEpoch > liveEpoch) liveCursor = 0
        liveEpoch = frame.liveEpoch
      }
      if (frame.liveSequence <= liveCursor) return
      liveCursor = frame.liveSequence
    }
    const delivery = frame.data !== undefined ? write(frame.data, frame.metadata) : undefined
    if (frame.terminal) {
      terminated = true
      onTerminal?.(delivery)
    }
    return delivery
  }
  return {
    get cursor() { return cursor },
    get terminated() { return terminated },
    deliver(event: TaskEvent) { return deliver(project(event)) },
    buffer(event: TaskEvent, withinCapacity: (count: number, bytes: number) => boolean) {
      const frame = project(event)
      if (frame.data !== undefined) bytes += sseDataFrameBytes(frame.data, frame.metadata)
      if (withinCapacity(buffered.length + 1, bytes)) buffered.push(frame)
    },
    drain() {
      for (const frame of buffered) {
        if (terminated) break
        void deliver(frame)
      }
      buffered.length = bytes = 0
    },
  }
}

const TaskStreamControlFrame = z
  .object({
    event_id: z.string().min(1),
    task_id: Task.shape.id,
    orderKey: z.string().min(1),
    type: z.enum(["task.connected", "task.heartbeat"]),
    source: z.literal("task.event_stream"),
    emittedAt: z.number(),
    timestamp: z.number(),
    sequence: z.literal(0),
    summary: z.string(),
    payload: z.object({
      taskID: Task.shape.id,
      summary: z.string(),
    }),
  })
  .meta({ ref: "TaskStreamControlFrame" })

const TaskStreamFrame = z.union([TaskEvent, TaskStreamControlFrame]).meta({ ref: "TaskStreamFrame" })

export function TaskEventStreamRoutes() {
  return new Hono()
    .get(
      "/task/:taskID/events",
      describeRoute({
        summary: "Subscribe to task events",
        operationId: "task.events",
        responses: {
          ...sseEncodingResponses,
          200: {
            description: "Task event stream",
            content: {
              "text/event-stream": {
                schema: resolver(TaskStreamFrame),
              },
            },
          },
          ...errors(400, 404),
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ taskID: Task.shape.id })),
      validator("query", HttpTaskEventQuery),
      validator("header", z.object({ "last-event-id": HttpEventCursor.optional() })),
      async (c) => {
        const taskID = c.req.valid("param").taskID
        // Task record reads are independent of a live Project instance.
        const task = requireTaskInCurrentProject(taskID)
        taskRootDirectory(task)
        const occurrence = Project.occurrence(task.project_id)
        if (!occurrence) throw new HTTPException(404, { message: `Task not found: ${taskID}` })
        const cursors = c.req.valid("query")
        const { after_live: afterLive = 0, after_live_epoch: afterLiveEpoch } = cursors
        const after = Math.max(cursors.after ?? 0, c.req.valid("header")["last-event-id"] ?? 0)
        const actualLatestSequence = ProtocolStore.latestTaskSequence(taskID)
        if (after > actualLatestSequence) {
          throw new HTTPException(400, {
            message: `Task event stream cursor after=${after} exceeds latest durable sequence ${actualLatestSequence} for Task ${taskID}`,
          })
        }
        const shouldReplayLive = cursors.after_live !== undefined
        c.header("X-Accel-Buffering", "no")
        c.header("X-Content-Type-Options", "nosniff")
        return streamGlobalSSE(c, async (stream, bind) => {
          const sessionID = taskSession(taskID)
          // No registry to reseed: session role and Task ownership read
          // directly from session.kind and the Session parent chain in the
          // database, so reconnecting observes the durable execution lineage.
          let ready = false
          let peerChanged = false
          let heartbeat: ReturnType<typeof setInterval> | undefined
          let stop = () => {}
          let stopPeer = () => {}
          let stopProject = () => {}
          let finishStream = () => {}
          let closed = false
          const isProjectGenerationActive = () =>
            Project.occurrence(task.project_id)?.generation === occurrence.generation && !isTaskDeleted(taskID)
          const cleanup = (input?: { closeStream?: boolean; error?: unknown }) => {
            if (closed) return
            closed = true
            if (heartbeat) clearInterval(heartbeat)
            stopProject()
            stopPeer()
            stop()
            if (input?.error) {
              log.warn("task event stream write failed", {
                taskID,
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
          const writer = createSerializedSSEWriter(stream, (error) => cleanup({ error }))
          const writeData = (data: string, metadata?: SSEMetadata) =>
            closed ? writer.idle() : writer.write(data, metadata)
          let closingAfterTerminal = false
          const closeAfterTerminal = (delivery?: Promise<void>) => {
            if (closingAfterTerminal || closed) return
            closingAfterTerminal = true
            void Promise.resolve(delivery)
              .catch(() => undefined)
              .finally(() => {
                void writer.idle().finally(() => cleanup({ closeStream: true }))
              })
          }
          const terminateIfRetired = () => {
            if (closed || closingAfterTerminal || isProjectGenerationActive()) return false
            if (ready) catchUp()
            closeAfterTerminal()
            return true
          }
          const replay = taskEventReplay(after, afterLive, writeData, afterLiveEpoch, closeAfterTerminal)
          const expireForPeer = async () => {
            const event = ProtocolStore.expireTaskLiveReplayForPeer(taskID)
            await writeData(JSON.stringify(protocolTaskEvent(event)))
            cleanup()
          }
          const forwardEvent = (event: ReturnType<typeof ProtocolStore.listTaskEventsAfter>[number]) => {
            if (peerChanged || closed) return
            if (!event.taskID || event.taskID !== taskID) return
            if (ready) void replay.deliver(event)
            else replay.buffer(event, writer.withinCapacity)
          }
          const catchUp = (until?: number) => {
            if (!ready || closed || peerChanged) return
            for (const event of ProtocolStore.iterateTaskEvents(taskID, replay.cursor, until)) forwardEvent(event)
          }
          const enqueueProtocolEvent = bind((event: Parameters<typeof forwardEvent>[0]) => {
            // A local notification can overtake an external commit signal.
            // Fill the durable gap before advancing this connection's cursor.
            if (event.sequence > replay.cursor + 1) catchUp(event.sequence - 1)
            forwardEvent(event)
          })
          try {
            stop = ProtocolStore.subscribeEvents(enqueueProtocolEvent, {
              aggregate: "task",
              taskID,
            })
            const onGlobalEvent = bind((event: import("@/bus/global").GlobalEvent) => {
              if (event.payload?.type !== Project.Event.Deleted.type) return
              const props = event.payload.properties as { id?: unknown } | undefined
              if (props?.id === occurrence.project.id) {
                terminateIfRetired()
              }
            })
            GlobalBus.on("event", onGlobalEvent)
            stopProject = () => GlobalBus.off("event", onGlobalEvent)
            const fail = (error: unknown) => cleanup({ closeStream: true, error })
            stopPeer = SessionWakeHub.subscribePeerConversation({
              onPart: bridgePeerPart,
              projectID: occurrence.project.id,
              projectGeneration: occurrence.generation,
              ownsSession: (candidate) => sessionBelongsToTask(candidate, taskID),
              onExternalCommit: bind(() => {
                if (terminateIfRetired()) return
                catchUp()
              }),
              onWake: bind(() => {
                if (closed || peerChanged) return
                peerChanged = true
                if (ready) void expireForPeer().catch(fail)
              }),
              onError: fail,
            })
            if (closed) {
              stopProject()
              stopPeer()
            }
            stream.onAbort(() => cleanup())
          // Fence the live cursor while subscribing. Durable replay can take
          // long enough for a future cursor to become deceptively current.
          const liveReplay = shouldReplayLive
            ? ProtocolStore.listTaskLiveEventsAfter(taskID, afterLive, { liveEpoch: afterLiveEpoch })
            : undefined
          const replayed = ProtocolStore.iterateTaskEvents(taskID, after)
          for (const event of replayed) {
            if (closed || replay.terminated) break
            await replay.deliver(event)
          }
          if (replay.terminated) {
            await writer.idle()
            cleanup({ closeStream: true })
            return
          }
          if (liveReplay) {
            if (liveReplay.expired) {
              await writeData(JSON.stringify(protocolTaskEvent(liveReplay.event)))
              cleanup()
              return
            }
            for (const event of liveReplay.events) {
              if (closed || replay.terminated) break
              await replay.deliver(event)
            }
          }
          if (closed || replay.terminated) {
            await writer.idle()
            if (replay.terminated) cleanup({ closeStream: true })
            return
          }
          if (peerChanged) {
            await expireForPeer()
            return
          }
          ready = true
          catchUp()
          replay.drain()
          if (replay.terminated || !isProjectGenerationActive()) {
            catchUp()
            await writer.idle()
            cleanup({ closeStream: true })
            return
          }
          const connData = JSON.stringify(
            taskEvent(taskID, {
              type: "task.connected",
              properties: {
                taskID,
                summary: "Task event stream connected",
              },
            }),
          )
          await writeData(connData)
          if (closed || terminateIfRetired()) {
            await writer.idle()
            return
          }
            heartbeat = setInterval(
              bind(() => {
                if (terminateIfRetired()) return
                const data = JSON.stringify(
                  taskEvent(taskID, {
                    type: "task.heartbeat",
                    properties: {
                      taskID,
                      summary: "Task event stream heartbeat",
                    },
                  }),
                )
                void writeData(data)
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

function taskEvent(
  taskID: string,
  event: { type: "task.connected" | "task.heartbeat"; properties: { taskID: string; summary: string } },
): z.infer<typeof TaskStreamControlFrame> {
  const now = Date.now()
  const eventID = `${now}-${Math.random().toString(36).slice(2, 10)}`
  return {
    event_id: eventID,
    task_id: taskID,
    orderKey: timelineOrderKey({ domain: "protocol", time: now, sequence: 0, id: eventID }),
    type: event.type,
    source: "task.event_stream",
    emittedAt: now,
    timestamp: now,
    sequence: 0,
    summary: event.properties.summary,
    payload: event.properties,
  }
}
