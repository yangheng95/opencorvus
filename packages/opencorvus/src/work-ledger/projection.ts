import z from "zod"
import {
  WorkLedgerArchiveList,
  WorkLedgerArchiveRow,
  WorkLedgerChatRow,
  WorkLedgerList,
  WorkLedgerMissionRow,
  WorkLedgerProjectRow,
  WorkLedgerTaskRow,
} from "@opencorvus-ai/transport-protocol"
import { findTask, listTaskRows, missionTaskBinding, pendingInteractionCounts } from "@/engine/store"
import { missionStopRevision, taskStopRevision } from "@/engine/durable-activity"
import { missionRecord, type MissionTaskProjectionValue } from "@/mission/projection"
import { missionSessionFromInfo } from "@/mission/session"
import { ProjectTable } from "@/project/project.sql"
import { Project } from "@/project/project"
import { Instance } from "@/project/instance"
import { NotFoundError } from "@/storage/db"
import { Session, SessionStatus } from "@/session"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { pendingSessionInteractionCount, pendingSessionInteractionCounts } from "@/session/pending-interactions"
import { resolveSessionActivityStatus } from "@/session/lifecycle"
import { MessageTable, SessionTable } from "@/session/session.sql"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { Database, and, eq, inArray, isNull, sql } from "@/storage/db"
import { rightSidebarConversationExperience } from "@/chat/identity"
import { sideChatIdentity } from "@/chat/side-chat-identity"
import { sessionForkLineage } from "@/session/fork-lineage"
import { basenameOfPath } from "@/artifact-space/classify"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import {
  type WorkLedgerTopRowCandidate,
  type WorkLedgerListInput,
  type WorkLedgerDisambiguatorMaps,
  topRowCandidates,
  workLedgerDisambiguatorMapsInTransaction,
} from "./candidate-query"
export { canonicalForkSearchPattern } from "./candidate-query"

type WorkLedgerListValue = z.infer<typeof WorkLedgerList>
type WorkLedgerArchiveRowValue = z.infer<typeof WorkLedgerArchiveRow>
type WorkLedgerArchiveListValue = z.infer<typeof WorkLedgerArchiveList>

const TASK_SETTLED_EVENT_TYPES = ["task.settled", "task.stop.settled"] as const

function maxSettledAt(values: readonly (number | undefined)[]): number | undefined {
  let latest: number | undefined
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      latest = latest === undefined ? value : Math.max(latest, value)
    }
  }
  return latest
}

function latestSessionSettledAtMap(db: Database.TxOrDb, sessionIDs: readonly string[]): ReadonlyMap<string, number> {
  const unique = [...new Set(sessionIDs.filter((id) => id.length > 0))]
  if (unique.length === 0) return new Map()
  const rows = db
    .select({
      sessionID: MessageTable.session_id,
      settledAt: sql<number | null>`MAX(CAST(json_extract(${MessageTable.data}, '$.time.completed') AS INTEGER))`,
    })
    .from(MessageTable)
    .where(
      and(
        inArray(MessageTable.session_id, unique),
        sql`json_extract(${MessageTable.data}, '$.role') = 'assistant'`,
        sql`json_extract(${MessageTable.data}, '$.time.completed') IS NOT NULL`,
        sql`json_extract(${MessageTable.data}, '$.summary') IS NOT 1`,
      ),
    )
    .groupBy(MessageTable.session_id)
    .all()
  const settled = new Map<string, number>()
  for (const row of rows) {
    if (typeof row.settledAt === "number" && Number.isFinite(row.settledAt) && row.settledAt > 0) {
      settled.set(row.sessionID, row.settledAt)
    }
  }
  return settled
}

function latestTaskSettledAtMap(db: Database.TxOrDb, taskIDs: readonly string[]): ReadonlyMap<string, number> {
  const unique = [...new Set(taskIDs.filter((id) => id.length > 0))]
  if (unique.length === 0) return new Map()
  const rows = db
    .select({
      taskID: ProtocolEventTable.aggregate_id,
      settledAt: sql<number | null>`MAX(${ProtocolEventTable.emitted_at})`,
    })
    .from(ProtocolEventTable)
    .where(
      and(
        eq(ProtocolEventTable.aggregate_type, "task"),
        inArray(ProtocolEventTable.aggregate_id, unique),
        inArray(ProtocolEventTable.type, [...TASK_SETTLED_EVENT_TYPES]),
      ),
    )
    .groupBy(ProtocolEventTable.aggregate_id)
    .all()
  const settled = new Map<string, number>()
  for (const row of rows) {
    if (row.taskID && typeof row.settledAt === "number" && Number.isFinite(row.settledAt) && row.settledAt > 0) {
      settled.set(row.taskID, row.settledAt)
    }
  }
  return settled
}

type ChatForkProjectionContext = {
  projectWorktrees: ReadonlyMap<string, string>
  forkSources: ReadonlyMap<
    string,
    {
      title: string
      directory: string
      experience?: "chat" | "work"
      available: boolean
    }
  >
  forkCounts: ReadonlyMap<string, number>
}

function buildChatForkProjectionContext(
  db: Database.TxOrDb,
  chatSessions: readonly Session.Info[],
): ChatForkProjectionContext {
  if (chatSessions.length === 0) {
    return {
      projectWorktrees: new Map(),
      forkSources: new Map(),
      forkCounts: new Map(),
    }
  }
  const projectIDs = [...new Set(chatSessions.map((s) => s.projectID).filter(Boolean))]
  const projectWorktrees = new Map<string, string>()
  if (projectIDs.length > 0) {
    const projectRows = db
      .select({ id: ProjectTable.id, worktree: ProjectTable.worktree })
      .from(ProjectTable)
      .where(inArray(ProjectTable.id, projectIDs))
      .all()
    for (const row of projectRows) {
      projectWorktrees.set(row.id, row.worktree)
    }
  }

  const sourceIDs = [
    ...new Set(
      chatSessions
        .map((s) => sessionForkLineage(s.metadata)?.sourceSessionID)
        .filter((id): id is string => Boolean(id)),
    ),
  ]
  const forkSources = new Map<
    string,
    {
      title: string
      directory: string
      experience?: "chat" | "work"
      available: boolean
    }
  >()
  if (sourceIDs.length > 0) {
    const sourceRows = db
      .select({
        id: SessionTable.id,
        title: SessionTable.title,
        directory: SessionTable.directory,
        kind: SessionTable.kind,
        metadata: SessionTable.metadata,
        timeArchived: SessionTable.time_archived,
      })
      .from(SessionTable)
      .where(and(inArray(SessionTable.id, sourceIDs), sessionNotDeletedSql(SessionTable.id)))
      .all()
    for (const row of sourceRows) {
      const experience = rightSidebarConversationExperience({
        kind: row.kind,
        metadata: row.metadata ?? undefined,
      })
      forkSources.set(row.id, {
        title: row.title,
        directory: row.directory,
        ...(experience ? { experience } : {}),
        available: row.timeArchived === null,
      })
    }
  }

  const chatIDs = [...new Set(chatSessions.map((s) => s.id))]
  const forkCounts = new Map<string, number>()
  if (chatIDs.length > 0 && projectIDs.length > 0) {
    const chatIDJson = JSON.stringify(chatIDs)
    const countRows = db
      .select({
        sourceID: sql<string | null>`json_extract(${SessionTable.metadata}, '$.fork.sourceSessionID')`,
        count: sql<number>`COUNT(*)`,
      })
      .from(SessionTable)
      .where(
        and(
          inArray(SessionTable.project_id, projectIDs),
          isNull(SessionTable.time_archived),
          sessionNotDeletedSql(SessionTable.id),
          sql`json_extract(${SessionTable.metadata}, '$.fork.sourceSessionID') IN (SELECT value FROM json_each(${chatIDJson}))`,
        ),
      )
      .groupBy(sql`json_extract(${SessionTable.metadata}, '$.fork.sourceSessionID')`)
      .all()
    for (const row of countRows) {
      if (row.sourceID && typeof row.count === "number" && row.count > 0) {
        forkCounts.set(row.sourceID, row.count)
      }
    }
  }

  return {
    projectWorktrees,
    forkSources,
    forkCounts,
  }
}

function orphanedSideChatProjection(
  db: Database.TxOrDb,
  session: Session.Info,
): { sourceSessionID: string; sourceAvailable: false; experience: "chat" | "work" } | undefined {
  const sideChat = sideChatIdentity(session.metadata)
  if (!sideChat) return undefined
  const liveSource = db
    .select({ id: SessionTable.id })
    .from(SessionTable)
    .where(
      and(
        eq(SessionTable.id, sideChat.sourceSessionID),
        eq(SessionTable.project_id, session.projectID),
        sessionNotDeletedSql(SessionTable.id),
      ),
    )
    .get()
  if (liveSource) return undefined
  const sourceRow = db
    .select({ metadata: SessionTable.metadata })
    .from(SessionTable)
    .where(and(eq(SessionTable.id, sideChat.sourceSessionID), eq(SessionTable.project_id, session.projectID)))
    .get()
  const rawExperience = (sourceRow?.metadata as { conversation?: { experience?: unknown } } | null | undefined)
    ?.conversation?.experience
  const experience = rawExperience === "work" ? "work" : "chat"
  return { sourceSessionID: sideChat.sourceSessionID, sourceAvailable: false, experience }
}

/** The selected reader has its own identity; active sidebar membership is not ownership. */
export async function readWorkLedgerSelection(input: { kind: "task" | "session"; id: string; directory: string }): Promise<WorkLedgerArchiveRowValue> {
  const unavailable = () => new NotFoundError({ message: "Selected Work Ledger item is unavailable in this Project and directory." })
  return Database.transaction((db) => {
    if (Project.isReplay(Instance.project.id)) throw unavailable()
    if (input.kind === "task") {
      const task = findTask(input.id)
      if (!task || task.project_id !== Instance.project.id) throw unavailable()
      let effectivelyArchived = task.time_archived !== null
      if (!effectivelyArchived && task.source === "mission") {
        const meta = task.metadata as { actor?: unknown; mission?: { id?: unknown; session_id?: unknown } } | null | undefined
        const missionSessionID =
          meta?.actor === "mission" && typeof meta.mission?.session_id === "string" ? meta.mission.session_id : undefined
        if (missionSessionID) {
          const parentMission = db
            .select({ time_archived: SessionTable.time_archived })
            .from(SessionTable)
            .where(and(eq(SessionTable.id, missionSessionID), eq(SessionTable.project_id, task.project_id)))
            .get()
          if (parentMission?.time_archived !== null && parentMission?.time_archived !== undefined) {
            effectivelyArchived = true
          }
        }
      }
      const disambiguators = workLedgerDisambiguatorMapsInTransaction(db, effectivelyArchived)
      const row = workLedgerTaskFromTaskID(
        task.id,
        pendingInteractionCounts([task.id]),
        latestTaskSettledAtMap(db, [task.id]),
        disambiguators.tasks,
      )
      if (!Project.samePath(row.directory, input.directory)) throw unavailable()
      return row
    }
    const session = Session.readLiveInTransaction(db, { sessionID: input.id, projectID: Instance.project.id })
    if (!Project.samePath(session.directory, input.directory)) throw unavailable()
    if (session.kind === "mission") {
      const record = missionRecord(missionSessionFromInfo(session))
      const disambiguators = workLedgerDisambiguatorMapsInTransaction(db, session.time.archived !== undefined)
      return workLedgerMissionFromRecord(
        session,
        record,
        pendingInteractionCounts(record.tasks.map(task => task.id)),
        latestSessionSettledAtMap(db, [record.sessionID]),
        latestTaskSettledAtMap(db, record.tasks.map((task) => task.id)),
        disambiguators,
      )
    }
    const orphanedSideChat = rightSidebarConversationExperience(session)
      ? undefined
      : orphanedSideChatProjection(db, session)
    if (rightSidebarConversationExperience(session) || orphanedSideChat) {
      return workLedgerChatFromSession(
        session,
        latestSessionSettledAtMap(db, [session.id]),
        buildChatForkProjectionContext(db, [session]),
        pendingSessionInteractionCount(session),
        orphanedSideChat,
      )
    }
    throw unavailable()
  })
}

function chatExecution(sessionID: string) {
  const status = resolveSessionActivityStatus(sessionID)
  if (status !== "active") return { status }
  const local = SessionStatus.executionOccurrence(sessionID)
  const inputMessageID = local?.status && SessionStatus.isExecuting(local.status)
    ? local.inputMessageID
    : SessionPromptOwner.activeExecution(sessionID)?.inputMessageID
  return { status, ...(inputMessageID ? { inputMessageID } : {}) }
}

export function workLedgerProjectDisplayTitle(name: string | null | undefined, directory: string, id: string): string {
  return name?.trim() || basenameOfPath(directory) || id
}

function workLedgerProjectFromCandidate(candidate: WorkLedgerTopRowCandidate) {
  return WorkLedgerProjectRow.parse({
    kind: "project",
    id: candidate.id,
    title: workLedgerProjectDisplayTitle(candidate.title, candidate.directory, candidate.id),
    directory: candidate.directory,
    created: candidate.created,
    updated: candidate.updated,
    pinned: candidate.pinned === 1,
  })
}

function workLedgerTaskFromMissionTask(
  task: MissionTaskProjectionValue,
  mission: { missionID: string; sessionID: string },
  pendingInteractions: ReadonlyMap<string, number>,
  taskSettledAt: ReadonlyMap<string, number>,
  taskDisambiguators?: ReadonlyMap<string, string>,
) {
  const lastSettledAt = taskSettledAt.get(task.id)
  const disambiguator = taskDisambiguators?.get(task.id)
  return WorkLedgerTaskRow.parse({
    kind: "task",
    id: task.id,
    title: task.title,
    ...(disambiguator ? { disambiguator } : {}),
    description: task.description,
    directory: task.directory,
    created: task.created,
    started: task.started,
    updated: task.updated,
    ...(lastSettledAt !== undefined ? { lastSettledAt } : {}),
    pinned: task.pinned,
    cancellationStatus: task.cancellationStatus,
    activityStatus: task.activityStatus,
    stopRevision: task.activityStatus === "running" || task.cancellationStatus === "cancelling"
      ? Database.use(db => taskStopRevision(db, task.id)) : undefined,
    priority: task.priority,
    source: task.source,
    productPillar: task.productPillar,
    pendingInteractions: pendingInteractions.get(task.id) ?? 0,
    missionID: mission.missionID,
    missionSessionID: mission.sessionID,
  })
}

function workLedgerTaskFromTaskID(
  taskID: string,
  pendingInteractions: ReadonlyMap<string, number>,
  taskSettledAt: ReadonlyMap<string, number>,
  taskDisambiguators?: ReadonlyMap<string, string>,
) {
  const task = findTask(taskID)
  if (!task) throw new Error(`Work Ledger task candidate missing task row: ${taskID}`)
  const item = listTaskRows([task])[0]
  if (!item) throw new Error(`Work Ledger task candidate missing task projection: ${taskID}`)
  const binding = missionTaskBinding(task)
  const lastSettledAt = taskSettledAt.get(task.id)
  const disambiguator = taskDisambiguators?.get(task.id)
  return WorkLedgerTaskRow.parse({
    kind: "task",
    id: task.id,
    title: task.title,
    ...(disambiguator ? { disambiguator } : {}),
    description: task.request,
    directory: item.directory,
    created: task.time_created,
    started: task.time_started,
    updated: task.time_updated,
    ...(lastSettledAt !== undefined ? { lastSettledAt } : {}),
    pinned: task.time_pinned !== null,
    cancellationStatus: task.stopping ? "cancelling" : "none",
    activityStatus: task.activity_status,
    stopRevision: task.activity_status === "running" || task.stopping
      ? Database.use(db => taskStopRevision(db, task.id)) : undefined,
    priority: task.priority,
    source: task.source,
    productPillar: task.product_pillar,
    pendingInteractions: pendingInteractions.get(task.id) ?? 0,
    archived: task.time_archived ?? undefined,
    ...(binding
      ? {
          missionID: binding.missionID,
          missionSessionID: binding.missionSessionID,
        }
      : {}),
  })
}

function workLedgerMissionFromRecord(
  session: Session.Info,
  record: ReturnType<typeof missionRecord>,
  pendingInteractions: ReadonlyMap<string, number>,
  sessionSettledAt: ReadonlyMap<string, number>,
  taskSettledAt: ReadonlyMap<string, number>,
  disambiguators?: WorkLedgerDisambiguatorMaps,
) {
  const tasks = record.tasks.map((task) =>
    workLedgerTaskFromMissionTask(
      task,
      { missionID: record.missionID, sessionID: record.sessionID },
      pendingInteractions,
      taskSettledAt,
      disambiguators?.tasks,
    ),
  )
  const lastSettledAt = maxSettledAt([
    sessionSettledAt.get(record.sessionID),
    ...tasks.map((task) => task.lastSettledAt),
  ])
  const disambiguator = disambiguators?.missions.get(record.missionID)
  return WorkLedgerMissionRow.parse({
    kind: "mission",
    id: record.missionID,
    missionID: record.missionID,
    sessionID: record.sessionID,
    title: record.title,
    ...(disambiguator ? { disambiguator } : {}),
    pendingPromptText: record.pendingPrompt?.text,
    directory: record.directory,
    created: record.created,
    started: record.created,
    updated: record.updated,
    ...(lastSettledAt !== undefined ? { lastSettledAt } : {}),
    pinned: session.time.pinned !== undefined,
    archived: record.archived,
    interruptible: record.interruptible,
    stopRevision: record.interruptible || record.taskStats.running > 0
      ? Database.use(db => missionStopRevision(db, { projectID: session.projectID, missionID: record.missionID, sessionID: session.id }))
      : undefined,
    outcome: record.outcome?.kind ?? null,
    productPillar: record.productPillar,
    taskStats: record.taskStats,
    pendingInteractions: record.pendingInteractions,
    tasks,
  })
}

function workLedgerChatFromSession(
  session: Session.Info,
  sessionSettledAt: ReadonlyMap<string, number>,
  forkContext: ChatForkProjectionContext,
  pendingInteractions: number,
  orphanedSideChat?: { sourceSessionID: string; sourceAvailable: false; experience: "chat" | "work" },
) {
  const experience = rightSidebarConversationExperience(session) ?? orphanedSideChat?.experience
  if (!experience) throw new Error(`Work Ledger conversation candidate ${session.id} is missing its experience`)
  const lastSettledAt = sessionSettledAt.get(session.id)
  const owningWorktree = forkContext.projectWorktrees.get(session.projectID)
  const projectDirectory =
    owningWorktree && !Project.samePath(owningWorktree, session.directory) ? owningWorktree : undefined
  const lineage = sessionForkLineage(session.metadata)
  const sourceMeta = lineage ? forkContext.forkSources.get(lineage.sourceSessionID) : undefined
  const forkCount = forkContext.forkCounts.get(session.id)
  return WorkLedgerChatRow.parse({
    kind: "chat",
    experience,
    pendingInteractions,
    id: session.id,
    sessionID: session.id,
    title: session.title,
    directory: session.directory,
    ...(projectDirectory ? { projectDirectory } : {}),
    created: session.time.created,
    started: session.time.created,
    updated: session.time.updated,
    ...(lastSettledAt !== undefined ? { lastSettledAt } : {}),
    pinned: session.time.pinned !== undefined,
    archived: session.time.archived,
    ...chatExecution(session.id),
    ...(lineage
      ? {
          fork: {
            sourceSessionID: lineage.sourceSessionID,
            ...(sourceMeta?.title ? { sourceTitle: sourceMeta.title } : {}),
            ...(sourceMeta?.directory ? { sourceDirectory: sourceMeta.directory } : {}),
            ...(sourceMeta?.experience ? { sourceExperience: sourceMeta.experience } : {}),
            sourceAvailable: sourceMeta?.available ?? false,
            rootSessionID: lineage.rootSessionID,
            forkedAt: lineage.forkedAt,
            ...(lineage.forkPointMessageID ? { forkPointMessageID: lineage.forkPointMessageID } : {}),
            boundaryMode: lineage.boundaryMode,
            inheritedMessageCount: lineage.inheritedMessageCount,
            isolation: lineage.isolation,
            ...(lineage.worktreeBranch ? { worktreeBranch: lineage.worktreeBranch } : {}),
          },
        }
      : {}),
    ...(forkCount !== undefined && forkCount > 0 ? { forkCount } : {}),
    ...(orphanedSideChat
      ? {
          sideChat: {
            sourceSessionID: orphanedSideChat.sourceSessionID,
            sourceAvailable: orphanedSideChat.sourceAvailable,
          },
        }
      : {}),
  })
}

function listWorkLedgerProjection(input: WorkLedgerListInput) {
  return Database.transaction((db) => {
    const limit = input.limit ?? 50
    const disambiguators = workLedgerDisambiguatorMapsInTransaction(db, input.archivedOnly === true)
    const candidates = topRowCandidates({ ...input, limit }, disambiguators)
    const page = candidates.slice(0, limit)
    const resolvedSessions = new Map<string, Session.Info>()
    const resolvedMissions = new Map<string, ReturnType<typeof missionRecord>>()
    const sessionIDs: string[] = []
    const taskIDs: string[] = []
    const chatSessions: Session.Info[] = []
    for (const candidate of page) {
      if (candidate.kind === "mission") {
        if (!candidate.sessionID) throw new Error(`Work Ledger Mission ${candidate.id} has no Session identity`)
        const session = Session.readLiveInTransaction(db, { sessionID: candidate.sessionID })
        const record = missionRecord(missionSessionFromInfo(session))
        resolvedSessions.set(candidate.sessionID, session)
        resolvedMissions.set(candidate.sessionID, record)
        sessionIDs.push(record.sessionID)
        for (const task of record.tasks) taskIDs.push(task.id)
      } else if (candidate.kind === "chat") {
        const session = Session.readLiveInTransaction(db, { sessionID: candidate.id })
        resolvedSessions.set(candidate.id, session)
        chatSessions.push(session)
        sessionIDs.push(session.id)
      } else if (candidate.kind === "task") {
        taskIDs.push(candidate.id)
      }
    }
    const sessionSettledAt = latestSessionSettledAtMap(db, sessionIDs)
    const interactionCounts = pendingInteractionCounts(taskIDs)
    const taskSettledAt = latestTaskSettledAtMap(db, taskIDs)
    const chatForkContext = buildChatForkProjectionContext(db, chatSessions)
    const pendingChats = pendingSessionInteractionCounts(chatSessions)
    const rows = page.map((candidate) => {
      // Exhaustive on purpose. The `task` arm used to be an unconditional fallback
      // after three `if`s, so a fifth candidate kind added to the UNION query would
      // have compiled and then been read as a Task — surfacing as a missing Task
      // projection error about something else entirely. `kind` here is a plain
      // literal union rather than a zod union, so `never` is what makes the compiler
      // ask.
      switch (candidate.kind) {
        case "project":
          return workLedgerProjectFromCandidate(candidate)
        case "mission": {
          const sessionID = candidate.sessionID!
          return workLedgerMissionFromRecord(
            resolvedSessions.get(sessionID)!,
            resolvedMissions.get(sessionID)!,
            interactionCounts,
            sessionSettledAt,
            taskSettledAt,
            disambiguators,
          )
        }
        case "chat": {
          const session = resolvedSessions.get(candidate.id)!
          const orphanedSideChat = rightSidebarConversationExperience(session)
            ? undefined
            : orphanedSideChatProjection(db, session)
          return workLedgerChatFromSession(session, sessionSettledAt, chatForkContext, pendingChats.get(session.id) ?? 0, orphanedSideChat)
        }
        case "task":
          return workLedgerTaskFromTaskID(candidate.id, interactionCounts, taskSettledAt, disambiguators.tasks)
        default: {
          const unhandled: never = candidate.kind
          throw new Error(`Unhandled Work Ledger candidate kind: ${String(unhandled)}`)
        }
      }
    })
    const last = page.at(-1)
    return {
      rows,
      nextCursor: candidates.length > limit && last
        ? { updated: last.updated, pinned: last.pinned === 1, rowKey: last.rowKey }
        : null,
    }
  })
}

export async function listWorkLedger(input: WorkLedgerListInput = {}): Promise<WorkLedgerListValue> {
  return WorkLedgerList.parse(listWorkLedgerProjection({ ...input, archivedOnly: false }))
}

export async function listArchivedWorkLedger(
  input: Omit<WorkLedgerListInput, "archivedOnly"> = {},
): Promise<WorkLedgerArchiveListValue> {
  return WorkLedgerArchiveList.parse(listWorkLedgerProjection({ ...input, archivedOnly: true }))
}
