import { Hono } from "hono"
import { HTTPException } from "hono/http-exception"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import { compoundCursor, HttpCursorTime, HttpQueryBoolean, HttpQueryLimit } from "../query-schema"
import path from "node:path"
import z from "zod"
import {
  WorkLedgerArchiveList,
  WorkLedgerArchiveRow,
  WorkLedgerEvent,
  WorkLedgerList,
  WorkLedgerConversationHandoffEvent,
  WorkLedgerMissionHandoffEvent,
  type WorkLedgerEvent as WorkLedgerEventValue,
} from "@opencorvus-ai/transport-protocol"
import { GlobalBus } from "@/bus/global"
import { isRightSidebarConversationSession, rightSidebarConversationExperience } from "@/chat/session"
import { ConversationHandoffEvent } from "@/chat/handoff"
import { SideChatDeleted, SideChatIdentity } from "@/chat/side-chat-identity"
import { MissionHandoffEvent } from "@/mission/caller-receipt"
import { Config } from "@/config/config"
import { Project } from "@/project/project"
import { Instance } from "@/project/instance"
import { Vcs } from "@/project/vcs"
import { File } from "@/file"
import { FileWatcher } from "@/file/watcher"
import { ProtocolStore, type ProtocolEventView } from "@/protocol/store"
import { AutomationDefinitionChanged, AutomationExecutionChanged } from "@/scheduler/automation-service"
import { Session, SessionStatus } from "@/session"
import { Message } from "@/session/message"
import { SessionWakeHub } from "@/session/wake-hub"
import { EngineService } from "@/task-api"
import { Event as EngineEvent } from "@/engine/model"
import { isMailboxChangeEventType } from "@/engine/mailbox"
import { sessionLineageIdentity } from "@/engine/task-session-lineage"
import { ProjectMemory } from "@/memory/project-memory"
import { PermissionAuthority } from "@/permission/authority"
import { Question } from "@/question"
import { Database, NotFoundError, sql } from "@/storage/db"
import { Filesystem } from "@/util/filesystem"
import { listArchivedWorkLedger, listWorkLedger, readWorkLedgerSelection } from "@/work-ledger/projection"
import { createSpaceChangeReader } from "@/artifact-space/events"
import { ArtifactSpace } from "@/artifact-space"
import { errors, TaskProjectConflict } from "../error"
import { Event as ServerEvent } from "../event"
import { sseEncodingResponses, createSerializedSSEWriter, streamGlobalSSE } from "../sse"
import { isTaskListProjectionEventType, taskListProtocolEvent } from "@/task-api/list-projection"

// Definitions, attempts and receipts are append-only. A rowid fence on each
// table follows commit order even when peer clocks or generated IDs disagree.
function automationHeads(db: Database.TxOrDb) {
  return db.get<{
    definitions: number; deletions: number; fires: number; attempts: number
    attemptReceipts: number; runs: number; receipts: number; delays: number
  }>(sql`SELECT
    (SELECT coalesce(max(rowid),0) FROM automation) AS definitions,
    (SELECT coalesce(max(rowid),0) FROM automation_definition_tombstone) AS deletions,
    (SELECT coalesce(max(rowid),0) FROM automation_fire) AS fires,
    (SELECT coalesce(max(rowid),0) FROM automation_fire_attempt) AS attempts,
    (SELECT coalesce(max(rowid),0) FROM automation_fire_attempt_receipt) AS attemptReceipts,
    (SELECT coalesce(max(rowid),0) FROM automation_run) AS runs,
    (SELECT coalesce(max(rowid),0) FROM automation_run_receipt) AS receipts,
    (SELECT coalesce(max(rowid),0) FROM automation_delay_settlement) AS delays`)!
}

function createAutomationChangeReader() {
  let cursor = Database.use(automationHeads)
  return () => Database.readSnapshot(db => {
    const next = automationHeads(db)
    const definition = next.definitions !== cursor.definitions || next.deletions !== cursor.deletions
    const page = 64
    const count = next.fires - cursor.fires + next.attempts - cursor.attempts +
      next.attemptReceipts - cursor.attemptReceipts + next.runs - cursor.runs +
      next.receipts - cursor.receipts + next.delays - cursor.delays
    // Coalesce a burst into one global invalidation. Never scan a backlog
    // or retain an unbounded per-automation map for a slow ledger subscriber.
    const executions = new Set<string | undefined>()
    if (count > page || count < 0) executions.add(undefined)
    else if (count > 0) {
      const changes = db.all<{ id: string }>(sql`
        SELECT a.definition_id id FROM automation_fire f JOIN automation a ON a.id=f.automation_revision_id
          WHERE f.rowid > ${cursor.fires}
        UNION ALL SELECT a.definition_id FROM automation_fire_attempt t JOIN automation_fire f ON f.id=t.fire_id
          JOIN automation a ON a.id=f.automation_revision_id WHERE t.rowid > ${cursor.attempts}
        UNION ALL SELECT a.definition_id FROM automation_fire_attempt_receipt p
          JOIN automation_fire_attempt t ON t.id=p.attempt_id JOIN automation_fire f ON f.id=t.fire_id
          JOIN automation a ON a.id=f.automation_revision_id WHERE p.rowid > ${cursor.attemptReceipts}
        UNION ALL SELECT a.definition_id FROM automation_run r JOIN automation a ON a.id=r.automation_revision_id
          WHERE r.rowid > ${cursor.runs}
        UNION ALL SELECT a.definition_id FROM automation_run_receipt p JOIN automation_run r ON r.id=p.run_id
          JOIN automation a ON a.id=r.automation_revision_id WHERE p.rowid > ${cursor.receipts}
        UNION ALL SELECT definition_id FROM automation_delay_settlement WHERE rowid > ${cursor.delays}
        LIMIT ${page}`)
      for (const change of changes) executions.add(change.id)
    }
    cursor = next
    return { definition, executions }
  })
}

const WorkLedgerListQuery = z
  .object({
    directory: z.string().optional(),
    search: z.string().optional(),
    limit: HttpQueryLimit.optional(),
    cursorUpdated: HttpCursorTime.optional(),
    cursorPinned: HttpQueryBoolean.optional(),
    cursorRowKey: z.string().refine(key => key.trim().length > 0, "Expected a work ledger row key").optional(),
  })
  .superRefine(compoundCursor("cursorPinned", "cursorUpdated", "cursorRowKey"))

const WorkLedgerPinInput = z.object({ pinned: z.boolean() })
const WorkLedgerItemPinKind = z.enum(["mission", "task", "chat"])
const WorkLedgerPinResult = z.object({ pinned: z.boolean() })

function isMissionWorkLedgerSession(info: Session.Info): boolean {
  return (
    info.kind === "mission" &&
    !!info.metadata &&
    typeof info.metadata.mission === "object" &&
    info.metadata.mission !== null
  )
}

function workLedgerSessionChangedEvent(
  sourceType: string,
  info: Session.Info,
  { sequence = Number(info.time.updated) || 0, titleChanged, archiveUpdated }: {
    sequence?: number
    titleChanged?: boolean
    archiveUpdated?: boolean
  } = {},
): WorkLedgerEventValue | null {
  if (sourceType === Session.Event.Created.type ||
    (sourceType === Session.Event.Updated.type && archiveUpdated)) {
    const sideChat = SideChatIdentity.safeParse(info.metadata?.sideChat)
    if (sideChat.success) return {
      type: "work-ledger.side-chat-changed",
      sourceType,
      projectID: info.projectID,
      directory: info.directory,
      sourceSessionID: sideChat.data.sourceSessionID,
      sessionID: info.id,
      sequence: 0,
    }
  }
  const mission =
    info.kind === "mission" &&
    info.metadata &&
    typeof info.metadata === "object" &&
    typeof (info.metadata as Record<string, unknown>).mission === "object"
  const conversationExperience = rightSidebarConversationExperience(info)
  if (!titleChanged && !mission && !conversationExperience) return null
  return {
    type: "work-ledger.changed",
    sourceType,
    sessionID: info.id,
    ...(conversationExperience ? { conversationExperience } : {}),
    ...(titleChanged ? { titleChanged: true } : {}),
    ...(archiveUpdated ? { archiveUpdated: true } : {}),
    ...(sourceType === Session.Event.Updated.type && info.time.archived !== undefined ? { sessionArchived: true } : {}),
    sequence,
  }
}

function workLedgerProjectChangedEvent(
  sourceType: string,
  info: Project.Info,
  sequence = Number(info.time.updated) || 0,
): WorkLedgerEventValue {
  return {
    type: "work-ledger.changed",
    sourceType,
    projectID: info.id,
    directory: info.worktree,
    sequence,
  }
}

function writeWorkLedgerEventData(writeData: (data: string) => void, event: WorkLedgerEventValue): void {
  writeData(JSON.stringify(WorkLedgerEvent.parse(event)))
}

export function projectTaskEvent(event: ProtocolEventView): WorkLedgerEventValue {
  const task = taskListProtocolEvent(event)
  return {
    type: "work-ledger.changed",
    sourceType: task.type,
    source: task.source,
    taskID: task.taskID,
    sequence: task.sequence,
  }
}

function mailboxNotificationEvent(event: ProtocolEventView): WorkLedgerEventValue {
  const payload = event.payload ?? {}
  const acknowledgedMessageID = typeof payload.messageID === "string" ? payload.messageID : undefined
  return {
    type: "mailbox.changed",
    sourceType: event.type,
    messageID: acknowledgedMessageID ?? event.id,
    taskID: event.taskID ?? null,
    sequence: event.sequence,
  }
}

function workLedgerGlobalBusEvent(input: { payload?: unknown }) {
  const payload = input.payload
  if (!payload || typeof payload !== "object") return null
  const envelope = payload as { type?: unknown; properties?: unknown }
  const sourceType = typeof envelope.type === "string" ? envelope.type : ""
  if (
    sourceType !== Session.Event.Created.type &&
    sourceType !== Session.Event.Updated.type &&
    sourceType !== Session.Event.Deleted.type
  ) {
    return null
  }
  const properties = envelope.properties && typeof envelope.properties === "object"
    ? envelope.properties as { info?: unknown; titleChanged?: unknown; archiveUpdated?: unknown }
    : undefined
  const parsed = Session.Info.safeParse(properties?.info)
  if (!parsed.success) return null
  return {
    sourceType,
    info: parsed.data,
    titleChanged: sourceType === Session.Event.Updated.type && properties?.titleChanged === true,
    archiveUpdated: sourceType === Session.Event.Updated.type && properties?.archiveUpdated === true,
  }
}

function workLedgerGlobalBusProjectEvent(input: {
  payload?: unknown
}): { sourceType: string; info: Project.Info } | null {
  const payload = input.payload
  if (!payload || typeof payload !== "object") return null
  const envelope = payload as { type?: unknown; properties?: unknown }
  const sourceType = typeof envelope.type === "string" ? envelope.type : ""
  if (sourceType !== Project.Event.Updated.type) return null
  const parsed = Project.Info.safeParse(envelope.properties)
  if (!parsed.success) return null
  return { sourceType, info: parsed.data }
}

function workLedgerGlobalBusProjectDeletedEvent(input: {
  payload?: unknown
}): z.output<typeof Project.Event.Deleted.properties> | null {
  const payload = input.payload
  if (!payload || typeof payload !== "object") return null
  const envelope = payload as { type?: unknown; properties?: unknown }
  if (envelope.type !== Project.Event.Deleted.type) return null
  const parsed = Project.Event.Deleted.properties.safeParse(envelope.properties)
  return parsed.success ? parsed.data : null
}

const WORK_LEDGER_SESSION_EVENT_TYPES = new Set<string>([
  SessionStatus.Event.Status.type,
  PermissionAuthority.Event.Asked.type,
  PermissionAuthority.Event.Replied.type,
  PermissionAuthority.Event.Terminated.type,
  Question.Event.Asked.type,
  Question.Event.Replied.type,
  Question.Event.Rejected.type,
  Question.Event.Expired.type,
  Question.Event.Abandoned.type,
])

function workLedgerGlobalBusStatusEvent(input: {
  payload?: unknown
}): { sourceType: string; sessionID: string; sequence: number } | null {
  const payload = input.payload
  if (!payload || typeof payload !== "object") return null
  const envelope = payload as { type?: unknown; properties?: unknown }
  const sourceType = typeof envelope.type === "string" ? envelope.type : ""
  if (!WORK_LEDGER_SESSION_EVENT_TYPES.has(sourceType)) return null
  const parsed = z.object({ sessionID: z.string().min(1) }).safeParse(envelope.properties)
  if (!parsed.success) return null
  return { sourceType, sessionID: parsed.data.sessionID, sequence: Date.now() }
}

function workLedgerGlobalBusMissionHandoffEvent(input: {
  payload?: unknown
}): z.output<typeof WorkLedgerMissionHandoffEvent> | null {
  const payload = input.payload
  if (!payload || typeof payload !== "object") return null
  const envelope = payload as { type?: unknown; properties?: unknown }
  if (envelope.type !== MissionHandoffEvent.type) return null
  const parsed = MissionHandoffEvent.properties.safeParse(envelope.properties)
  if (!parsed.success) return null
  return WorkLedgerMissionHandoffEvent.parse({
    type: "work-ledger.mission-handoff",
    sourceType: MissionHandoffEvent.type,
    projectID: parsed.data.projectID,
    directory: parsed.data.directory,
    missionID: parsed.data.missionID,
    sessionID: parsed.data.missionSessionID,
    callerSessionID: parsed.data.callerSessionID,
    callerExperience: parsed.data.callerExperience,
    callerMessageID: parsed.data.callerMessageID,
    sequence: parsed.data.timeCreated,
  })
}

function workLedgerGlobalBusConversationHandoffEvent(input: {
  payload?: unknown
}): z.output<typeof WorkLedgerConversationHandoffEvent> | null {
  const payload = input.payload
  if (!payload || typeof payload !== "object") return null
  const envelope = payload as { type?: unknown; properties?: unknown }
  if (envelope.type !== ConversationHandoffEvent.type) return null
  const parsed = ConversationHandoffEvent.properties.safeParse(envelope.properties)
  if (!parsed.success) return null
  return WorkLedgerConversationHandoffEvent.parse({
    type: "work-ledger.conversation-handoff",
    sourceType: ConversationHandoffEvent.type,
    projectID: parsed.data.projectID,
    directory: parsed.data.directory,
    sessionID: parsed.data.targetSessionID,
    experience: parsed.data.targetExperience,
    callerSessionID: parsed.data.callerSessionID,
    callerExperience: parsed.data.callerExperience,
    callerMessageID: parsed.data.callerMessageID,
    sequence: parsed.data.timeCreated,
  })
}

export function WorkLedgerRoutes() {
  return new Hono()
    .get(
      "/selection/:kind/:id",
      describeRoute({
        summary: "Read the exact selected Work Ledger item",
        description: "Read current metadata for a Task or canonical Chat, Work, or Mission Session, including archived items. Reading does not restore or execute the owner.",
        operationId: "workLedger.selection",
        responses: {
          200: { description: "Selected item", content: { "application/json": { schema: resolver(WorkLedgerArchiveRow) } } },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ kind: z.enum(["task", "session"]), id: z.string().min(1) })),
      validator("query", z.object({ directory: z.string().min(1) })),
      async (c) => c.json(await readWorkLedgerSelection({ ...c.req.valid("param"), ...c.req.valid("query") })),
    )
    .patch(
      "/project/:projectID/pin",
      describeRoute({
        summary: "Pin or unpin a Work Ledger project",
        description: "Persist pin state for a Project shown by the Work Ledger.",
        operationId: "workLedger.setProjectPinned",
        responses: {
          200: { description: "Updated project", content: { "application/json": { schema: resolver(Project.Info) } } },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ projectID: z.string().min(1) })),
      validator("json", WorkLedgerPinInput),
      async (c) => {
        const { projectID } = c.req.valid("param")
        return c.json(await Project.setPinned({ projectID, pinned: c.req.valid("json").pinned }))
      },
    )
    .patch(
      "/item/:kind/:itemID/pin",
      describeRoute({
        summary: "Pin or unpin a Work Ledger item",
        description: "Persist pin state for a Mission, Task, or Chat shown by the Work Ledger.",
        operationId: "workLedger.setItemPinned",
        responses: {
          200: {
            description: "Updated pin state",
            content: { "application/json": { schema: resolver(WorkLedgerPinResult) } },
          },
          ...errors(400, 404),
          409: TaskProjectConflict,
        },
      }),
      validator("param", z.object({ kind: WorkLedgerItemPinKind, itemID: z.string().min(1) })),
      validator("json", WorkLedgerPinInput),
      async (c) => {
        const { kind, itemID } = c.req.valid("param")
        const { pinned } = c.req.valid("json")
        if (kind === "task") {
          await EngineService.setTaskPinned(itemID, pinned)
          return c.json({ pinned })
        }
        const session = await Session.getInProject({ sessionID: itemID, projectID: Instance.project.id })
        const matchesKind =
          kind === "mission" ? isMissionWorkLedgerSession(session) : isRightSidebarConversationSession(session)
        if (!matchesKind) {
          throw new HTTPException(400, {
            message: `Session ${itemID} is not a Work Ledger ${kind}`,
          })
        }
        const updated = await Session.setPinned({
          sessionID: itemID,
          time: pinned ? Date.now() : null,
        })
        return c.json({ pinned: updated.time.pinned !== undefined })
      },
    )
    .get(
      "/events",
      describeRoute({
        summary: "Subscribe to Work Ledger change notifications",
        description:
          "Unified Work Ledger Server-Sent Events (SSE) stream. Generic Mission, Chat, Work, Task, and Project changes tell clients to refetch /work-ledger. Conversation handoffs carry exact caller and target lineage. Side chat membership changes identify the source whose list needs to refresh.",
        operationId: "workLedger.events",
        responses: {
          ...sseEncodingResponses,
          200: {
            description: "Work Ledger change stream",
            content: {
              "text/event-stream": {
                schema: resolver(WorkLedgerEvent),
              },
            },
          },
        },
      }),
      async (c) => {
        c.header("X-Accel-Buffering", "no")
        c.header("X-Content-Type-Options", "nosniff")
        return streamGlobalSSE(c, async (stream, bind) => {
          let heartbeat: ReturnType<typeof setInterval> | undefined
          let stop = () => {}
          let finishStream = () => {}
          let closed = false
          const cleanup = (input?: { closeStream?: boolean }) => {
            if (closed) return
            closed = true
            if (heartbeat) clearInterval(heartbeat)
            stop()
            if (input?.closeStream) stream.close()
            finishStream()
          }
          const finished = new Promise<void>((resolve) => {
            finishStream = resolve
          })
          const writer = createSerializedSSEWriter(stream, () => cleanup())
          const writeData = (data: string) => closed ? writer.idle() : writer.write(data)
          const readSpaceChanges = createSpaceChangeReader()
          const deliverSpaceChanges = () => {
            for (const change of readSpaceChanges()) {
              writeWorkLedgerEventData(writeData, {
                type: "space.artifact-changed",
                sourceType: ArtifactSpace.Event.Changed.type,
                ...change,
              })
            }
          }
          const readMemoryNotices = ProjectMemory.createNoticeReader()
          const deliverMemoryNotices = () => {
            for (const change of readMemoryNotices()) {
              writeWorkLedgerEventData(writeData, {
                type: "work-ledger.changed",
                sourceType: ProjectMemory.Event.NoticeChanged.type,
                ...change,
              })
            }
          }
          const readAutomationChanges = createAutomationChangeReader()
          const deliverAutomationChanges = () => {
            const { definition, executions } = readAutomationChanges()
            if (definition) writeWorkLedgerEventData(writeData, {
              type: "work-ledger.changed", sourceType: AutomationDefinitionChanged.type, sequence: 0,
            })
            for (const automationID of executions) writeWorkLedgerEventData(writeData, {
              type: "work-ledger.changed", sourceType: AutomationExecutionChanged.type, automationID, sequence: 0,
            })
          }
          const globalBusListener = bind((event: { directory?: string; payload?: unknown }) => {
            const envelope = event.payload as { type?: unknown; properties?: unknown } | undefined
            if (envelope?.type === ArtifactSpace.Event.Changed.type) {
              try {
                deliverSpaceChanges()
              } catch {
                cleanup({ closeStream: true })
              }
              return
            }
            if (envelope?.type === SideChatDeleted.type) {
              writeWorkLedgerEventData(writeData, {
                type: "work-ledger.side-chat-changed",
                sourceType: Session.Event.Deleted.type,
                ...SideChatDeleted.properties.parse(envelope.properties),
                sequence: 0,
              })
              return
            }
            if (event.directory === "global" &&
              (envelope?.type === AutomationExecutionChanged.type || envelope?.type === AutomationDefinitionChanged.type)) {
              try {
                deliverAutomationChanges()
              } catch {
                cleanup({ closeStream: true })
              }
              return
            }
            if (event.directory === "global" && envelope?.type === ServerEvent.Disposed.type) {
              writeWorkLedgerEventData(writeData, {
                type: "work-ledger.changed",
                sourceType: envelope.type,
                sequence: 0,
              })
              return
            }
            if (envelope?.type === File.Event.Edited.type && event.directory) {
              const { file, processAuthority, resourceID } = File.Event.Edited.properties.parse(envelope.properties)
              if (processAuthority.kind !== "host") return
              const relativePath = path.relative(event.directory, path.resolve(processAuthority.cwd, file))
              if (!relativePath || relativePath.split(path.sep)[0] === ".." || path.isAbsolute(relativePath)) return
              writeWorkLedgerEventData(writeData, {
                type: "work-ledger.file-changed",
                sourceType: File.Event.Edited.type,
                directory: event.directory,
                path: relativePath.split(path.sep).join("/"),
                ...(resourceID ? { resourceID } : {}),
                sequence: 0,
              })
              return
            }
            if (event.directory && envelope?.type === FileWatcher.Event.Updated.type) {
              const { file, event: change, hostEditOccurrenceID } = FileWatcher.Event.Updated.properties.parse(envelope.properties)
              // The corresponding host edit already supplied this path. Native observations are independent.
              if (hostEditOccurrenceID) return
              if (!path.isAbsolute(file) || !Filesystem.contains(event.directory, file) ||
                Filesystem.contains(path.join(event.directory, ".git"), file)) return
              const relativePath = path.relative(event.directory, file)
              if (path.isAbsolute(relativePath) || relativePath.split(path.sep)[0] === "..") return
              writeWorkLedgerEventData(writeData, {
                type: "work-ledger.file-changed",
                sourceType: FileWatcher.Event.Updated.type,
                directory: event.directory,
                path: relativePath.split(path.sep).join("/") || ".",
                ...(change === "add" || change === "unlink" ? { membershipChanged: true } : {}),
                sequence: 0,
              })
              return
            }
            if (event.directory &&
              (envelope?.type === Vcs.Event.BranchUpdated.type || envelope?.type === Config.Event.ProjectChanged.type)) {
              writeWorkLedgerEventData(writeData, {
                type: "work-ledger.changed",
                sourceType: envelope.type,
                directory: event.directory,
                sequence: 0,
              })
              return
            }
            if (envelope?.type === EngineEvent.TaskUpdated.type) {
              const task = EngineEvent.TaskUpdated.properties.parse(envelope.properties)
              writeWorkLedgerEventData(writeData, {
                type: "work-ledger.changed",
                sourceType: EngineEvent.TaskUpdated.type,
                taskID: task.taskID,
                directory: event.directory,
                ...(task.archiveUpdated ? { archiveUpdated: true } : {}),
                // Metadata publications invalidate current reads without advancing a Protocol cursor.
                sequence: 0,
              })
              return
            }
            const missionHandoffEvent = workLedgerGlobalBusMissionHandoffEvent(event)
            if (missionHandoffEvent) {
              writeWorkLedgerEventData(writeData, missionHandoffEvent)
              return
            }
            const conversationHandoffEvent = workLedgerGlobalBusConversationHandoffEvent(event)
            if (conversationHandoffEvent) {
              writeWorkLedgerEventData(writeData, conversationHandoffEvent)
              return
            }
            const projectDeleted = workLedgerGlobalBusProjectDeletedEvent(event)
            if (projectDeleted) {
              writeWorkLedgerEventData(writeData, {
                type: "work-ledger.changed",
                sourceType: Project.Event.Deleted.type,
                projectID: projectDeleted.id,
                directory: projectDeleted.worktree,
                sequence: projectDeleted.time.deleted,
              })
              writeWorkLedgerEventData(writeData, {
                type: "space.artifact-changed",
                sourceType: Project.Event.Deleted.type,
                projectID: projectDeleted.id,
                directory: projectDeleted.worktree,
                action: "removed",
                sequence: 0,
              })
              return
            }
            const projectEvent = workLedgerGlobalBusProjectEvent(event)
            if (projectEvent) {
              writeWorkLedgerEventData(
                writeData,
                workLedgerProjectChangedEvent(projectEvent.sourceType, projectEvent.info),
              )
              return
            }
            const sessionEvent = workLedgerGlobalBusEvent(event)
            if (sessionEvent) {
              const changed = workLedgerSessionChangedEvent(sessionEvent.sourceType, sessionEvent.info, {
                titleChanged: sessionEvent.titleChanged,
                archiveUpdated: sessionEvent.archiveUpdated,
              })
              if (changed) writeWorkLedgerEventData(writeData, changed)
              return
            }
            if (envelope?.type === ProjectMemory.Event.NoticeChanged.type) {
              try {
                deliverMemoryNotices()
              } catch {
                cleanup({ closeStream: true })
              }
              return
            }
            const statusEvent = workLedgerGlobalBusStatusEvent(event)
            if (!statusEvent) return
            const targetSessionID =
              sessionLineageIdentity(statusEvent.sessionID)?.rootSessionID ?? statusEvent.sessionID
            void Session.get(targetSessionID)
              .then((info) => {
                const changed = workLedgerSessionChangedEvent(statusEvent.sourceType, info, { sequence: statusEvent.sequence })
                if (changed) writeWorkLedgerEventData(writeData, changed)
              })
              .catch((error) => {
                if (error instanceof NotFoundError) return
                cleanup({ closeStream: true })
              })
          })
          try {
            const readTaskEvents = ProtocolStore.createTaskEventReader()
            const readPeerActivity = SessionWakeHub.createPeerMessageReader("assistant")
            const publishTaskEvent = (event: ProtocolEventView) => {
              if (isMailboxChangeEventType(event.type, event.payload)) {
                writeWorkLedgerEventData(writeData, mailboxNotificationEvent(event))
              }
              // A durable event can invalidate both projections (for example Task completion).
              if (!isTaskListProjectionEventType(event.type)) return
              writeWorkLedgerEventData(writeData, projectTaskEvent(event))
            }
            const deliverCommitted = bind(() => {
              if (closed) return
              try {
                deliverSpaceChanges()
                deliverMemoryNotices()
                deliverAutomationChanges()
                readTaskEvents.drain(publishTaskEvent)
                for (const { sessionID } of readPeerActivity()) {
                  if (!sessionID) continue
                  void Session.get(sessionID).then((info) => {
                    const changed = workLedgerSessionChangedEvent(Message.Event.Updated.type, info)
                    if (!closed && changed) writeWorkLedgerEventData(writeData, changed)
                  }).catch(() => cleanup({ closeStream: true }))
                }
              } catch {
                cleanup({ closeStream: true })
              }
            })
            GlobalBus.on("event", globalBusListener)
            const protocolSubscription = ProtocolStore.subscribeEvents(
              bind((event) => event.sequence === 0 ? publishTaskEvent(event) : deliverCommitted()),
              { aggregate: "task" },
            )
            const stopExternal = SessionWakeHub.subscribeExternalDatabase(deliverCommitted)
            stop = () => {
              stopExternal()
              GlobalBus.off("event", globalBusListener)
              protocolSubscription()
            }
            writeWorkLedgerEventData(writeData, {
              type: "work-ledger.connected",
              sourceType: "work-ledger.connected",
              sequence: 0,
            })
            deliverCommitted()
            if (!closed) {
              heartbeat = setInterval(
                bind(() => {
                  writeWorkLedgerEventData(writeData, {
                    type: "work-ledger.heartbeat",
                    sourceType: "work-ledger.heartbeat",
                    sequence: 0,
                  })
                }),
                10_000,
              )
              heartbeat.unref?.()
            }
            stream.onAbort(() => {
              cleanup()
            })
            await finished
            await writer.idle()
          } finally {
            cleanup()
          }
        })
      },
    )
    .get(
      "/archive",
      describeRoute({
        summary: "List archived Work Ledger rows",
        description: "Return archived Mission, Task, and Chat/Work records for the Settings archive surface.",
        operationId: "workLedger.listArchived",
        responses: {
          200: {
            description: "Archived Work Ledger rows",
            content: { "application/json": { schema: resolver(WorkLedgerArchiveList) } },
          },
          ...errors(400),
        },
      }),
      validator("query", WorkLedgerListQuery),
      async (c) => c.json(await listArchivedWorkLedger(c.req.valid("query"))),
    )
    .get(
      "/",
      describeRoute({
        summary: "List Work Ledger rows",
        description:
          "Return one unified Mission, Task, and Chat/Work ledger projection. Tasks with an exact Mission root are nested inside that Mission; unarchived Tasks without a resolvable Mission root are returned as top-level rows.",
        operationId: "workLedger.list",
        responses: {
          200: {
            description: "Work Ledger rows",
            content: { "application/json": { schema: resolver(WorkLedgerList) } },
          },
          ...errors(400),
        },
      }),
      validator("query", WorkLedgerListQuery),
      async (c) => c.json(await listWorkLedger(c.req.valid("query"))),
    )
}
