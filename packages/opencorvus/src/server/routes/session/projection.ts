import { Session, SessionStatus } from "@/session"
import {
  executionProjectionLifecycleEvents,
  projectConversationAgentView,
  projectConversationView,
} from "@/conversation/view"
import { MessageStore } from "@/session/message-store"
import { TodoStore } from "@/session/todo-store"
import { ProtocolStore } from "@/protocol/store"
import { enrichStandaloneSessionTranscript, standalonePendingPermission } from "@/protocol/session-mirror"
import { PermissionAuthority } from "@/permission/authority"
import { listConversationAgentSessionsForSessionTree, taskExecutionProjectionForTask } from "@/orchestrator/task-event"
import { BusEvent } from "@/bus/bus-event"
import { SessionProtocolEvent } from "@/engine/model"
import { isRightSidebarConversationSession } from "@/chat/session"
import { requireTimelineOrderKeyDomain } from "@/timeline/order"
import { resolveSessionLifecycleSnapshot } from "@/session/lifecycle"
import { getActiveProjectSession } from "@/server/active-project-session"
import { conversationExecutionWindow, conversationHistoryBoundary } from "@/conversation/history-window"
import { projectConversationTransportEventPayload } from "@/conversation/transport"
import { validatedRightSidebarConversationTaskID } from "./shared"

type ActiveProjectSession = Awaited<ReturnType<typeof getActiveProjectSession>>

export function sessionConversationExecutionEvents(view: ReturnType<typeof projectConversationView>) {
  const sessions = Map.groupBy(view.messages, (message) => message.sessionID)
  return [...sessions]
    .flatMap(([sessionID, messages]) =>
      ProtocolStore.latestSessionOccurrenceEvents(
        sessionID,
        SessionStatus.Event.Status.type,
        messages.map((message) => message.inputMessageID),
      ).filter((event) => {
        const status = SessionStatus.Info.parse(event.payload?.status)
        // Only a live prompt can own historical standalone transport activity.
        if (event.aggregate !== "session" || !SessionStatus.isExecuting(status)) return true
        return SessionStatus.executionOccurrence(sessionID)?.inputMessageID === event.payload?.inputMessageID &&
          SessionStatus.isExecuting(resolveSessionLifecycleSnapshot(sessionID).status)
      }),
    )
    .sort(
      (left, right) =>
        left.time.emitted - right.time.emitted || left.sequence - right.sequence || left.id.localeCompare(right.id),
    )
}

export async function sessionConversationPage(sessionIDs: string[], limit: number, before?: { timeCreated: number; id: string }) {
  const { messages, hasMore } = await MessageStore.pageAcrossSessions({ sessionIDs, limit, before })
  const transcript = enrichStandaloneSessionTranscript(messages)
  return { transcript, history: conversationHistoryBoundary(transcript[0], hasMore, limit) }
}

export async function sessionConversationTailProjection(session: ActiveProjectSession, tailLimit: number) {
  const sessionID = session.id
  const sessionIDs = await Session.treeInProject({ sessionID, projectID: session.projectID })
  const { transcript, history } = await sessionConversationPage(sessionIDs, tailLimit)
  const agentSessions = listConversationAgentSessionsForSessionTree({
    sessionID,
    projectID: session.projectID,
  })
  // Physical ownership is process-local for every Session in the tree, not
  // only the selected root. Historical streaming/retry cannot prove an owner
  // survived restart; a durable terminal can still restore the last exact
  // input occurrence after the process-local latch is gone.
  const hydratedAgentSessions = agentSessions.map((entry) => {
    const physical = resolveSessionLifecycleSnapshot(entry.sessionID)
    const durableTerminal =
      entry.latestStatus?.type === "terminal" ? SessionStatus.Info.parse(entry.latestStatus) : undefined
    const lifecycle =
      physical.status.type === "idle" && durableTerminal
        ? {
            status: durableTerminal,
            observedAt: entry.latestStatusEmittedAt!,
          }
        : physical
    return {
      ...entry,
      latestStatus: lifecycle.status,
      latestStatusEmittedAt: lifecycle.observedAt,
    }
  })
  const view = projectConversationView({
    transcript,
    ledgerSessions: hydratedAgentSessions,
  })
  const executionEvents = sessionConversationExecutionEvents(view)
  const selectedTaskID = isRightSidebarConversationSession(session)
    ? await validatedRightSidebarConversationTaskID(session)
    : undefined
  const executionProjection = selectedTaskID ? taskExecutionProjectionForTask(selectedTaskID) : undefined
  const occurrences = conversationExecutionWindow(executionProjection?.occurrences ?? [], transcript)
  const occurrenceEventIDs = new Set(executionEvents.map((event) => event.id))
  const agentView = projectConversationAgentView(
    transcript,
    [
      ...(executionProjection
        ? executionProjectionLifecycleEvents({ occurrences }).filter(
            (event) => !occurrenceEventIDs.has(String(event.payload?.eventID)),
          )
        : []),
      ...executionEvents.map(protocolSessionEvent),
    ],
    hydratedAgentSessions,
    new Map(),
    TodoStore.getBySessionIDs(hydratedAgentSessions.map((entry) => entry.sessionID)),
    occurrences,
  )
  return {
    sessionIDs,
    transcript,
    history,
    view,
    selectedTaskID,
    agentView,
    executionEvents,
  }
}

export function protocolSessionEvent(event: ReturnType<typeof ProtocolStore.listTaskEventsAfter>[number]) {
  const timestamp = event.time.emitted
  if (!(typeof timestamp === "number" && timestamp > 0)) {
    throw new Error(`protocolSessionEvent: event ${event.id} missing time.emitted (schema-invariant violated)`)
  }
  const notify = BusEvent.resolveNotify(event.type, event.payload ?? {})
  const payload = projectConversationTransportEventPayload(event.type, event.payload || {})
  const orderKey = typeof event.orderKey === "string" && event.orderKey.length > 0 ? event.orderKey : undefined
  if (!orderKey) {
    throw new Error(`protocolSessionEvent: event ${event.id} (${event.type}) missing orderKey`)
  }
  if (event.type === "agent.execution.lifecycle" || event.type === "session.error") {
    requireTimelineOrderKeyDomain(
      orderKey,
      `protocolSessionEvent: event ${event.id} (${event.type}) envelope`,
      "session",
    )
  }
  return SessionProtocolEvent.parse({
    event_id: event.id,
    session_id: event.sessionID,
    orderKey,
    type: event.type.replace("engine.", ""),
    emittedAt: timestamp,
    timestamp,
    sequence: event.sequence,
    summary: event.summary,
    payload,
    ...(notify ? { notify } : {}),
  })
}

export async function pendingPermissionsForConversation(projectID: string, sessionIDs: ReadonlySet<string>) {
  // The event stream outlives the admission context. Use the admitted Session's
  // Project for both hydration and every subsequent snapshot.
  return (await PermissionAuthority.list(projectID)).flatMap((request) => {
    if (!sessionIDs.has(request.sessionID)) return []
    const projected = standalonePendingPermission(request, projectID)
    return projected ? [projected] : []
  })
}
