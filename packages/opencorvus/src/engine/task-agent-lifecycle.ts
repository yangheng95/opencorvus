import { Session } from "@/session"
import { publishSettledSessionTerminalStatusInCurrentProject } from "@/session/status-publication"
import { isAgentInvocationSession, listTaskConversationAgentSessions } from "@/orchestrator/task-event"
import type { TaskRow } from "./store"
import { cancelSessionPromptInScope, type TaskAgentPromptSession } from "./cancellation-scope"
import type { ExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { ProtocolStore } from "@/protocol/store"
import { SessionStatus } from "@/session/status"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import type { ProjectDeletionAdmission } from "@/project/instance"
import { MessageTable } from "@/session/session.sql"
import { Database, desc, eq } from "@/storage/db"

export type TaskAgentLifecycleReport = {
  taskID: string
  sessionIDs: string[]
  cancelledSessions: TaskAgentPromptSession[]
  cancellationFailures: unknown[]
}

export async function collectTaskAgentLifecycleHandles(
  task: Pick<TaskRow, "id" | "project_id" | "session_id">,
  signal?: AbortSignal,
): Promise<{
  taskID: string
  sessionIDs: string[]
  promptSessions: TaskAgentPromptSession[]
}> {
  signal?.throwIfAborted()
  if (!task.session_id) return { taskID: task.id, sessionIDs: [], promptSessions: [] }
  const tree = Session.promptTreeInProject({ sessionID: task.session_id, projectID: task.project_id })
  return { taskID: task.id, ...tree }
}

export async function requestTaskAgentLifecycleCancellation(input: {
  task: TaskRow
  reason: string
  handle?: string
  origin: Omit<ExecutionCancellationOrigin, "targetSessionID">
  signal?: AbortSignal
}): Promise<TaskAgentLifecycleReport> {
  const handles = await collectTaskAgentLifecycleHandles(input.task, input.signal)
  const cancelledSessions: TaskAgentPromptSession[] = []
  const cancellationFailures: unknown[] = []

  for (const session of handles.promptSessions.slice().reverse()) {
    input.signal?.throwIfAborted()
    try {
      if (
        cancelSessionPromptInScope({
          session,
          taskID: input.task.id,
          handle: input.handle ?? "task-agent-lifecycle.cancel",
          origin: { ...input.origin, targetSessionID: session.id },
          settleBeforeReuse: true,
        })
      ) {
        cancelledSessions.push(session)
      }
      input.signal?.throwIfAborted()
    } catch (error) {
      cancellationFailures.push(error)
    }
  }

  return {
    taskID: handles.taskID,
    sessionIDs: handles.sessionIDs,
    cancelledSessions,
    cancellationFailures,
  }
}

function latestAbortedAssistantForSession(sessionID: string, inputMessageID?: string): {
  id: string
  parentID: string
} | undefined {
  const rows = Database.use((db) =>
    db
      .select({ id: MessageTable.id, data: MessageTable.data })
      .from(MessageTable)
      .where(eq(MessageTable.session_id, sessionID))
      .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
      .limit(16)
      .all(),
  )
  for (const row of rows) {
    const data = row.data as {
      role?: unknown
      summary?: unknown
      parentID?: unknown
      error?: { name?: unknown }
    }
    if (data.role !== "assistant" || data.summary === true || typeof data.parentID !== "string") continue
    if (inputMessageID && data.parentID !== inputMessageID) continue
    if (data.error?.name === "MessageAbortedError" || data.error?.name === "ProcessExecutionInterruptedError") {
      return { id: row.id, parentID: data.parentID }
    }
    if (!inputMessageID) return undefined
  }
  return undefined
}

/**
 * Converge durable Agent lifecycle evidence only after physical prompt and
 * ingress ownership settlement has succeeded. Persisted streaming/retry is
 * historical evidence, never a liveness source.
 */
export async function publishTaskAgentCancellationStatusesAfterSettlement(input: {
  task: TaskRow
  reason: string
  signal?: AbortSignal
  projectDeletionAdmission?: ProjectDeletionAdmission
}): Promise<string[]> {
  input.signal?.throwIfAborted()
  const sessions = listTaskConversationAgentSessions(input.task.id).flatMap((session) => {
    if (!isAgentInvocationSession(session)) return []
    const descriptorInputMessageID = WorkerTurnDescriptor.latestForSession(session.sessionID)?.payload.messageAuthority
      .user_message_id
    const latestLifecycle = descriptorInputMessageID
      ? ProtocolStore.latestSessionOccurrenceEvent(
          session.sessionID,
          SessionStatus.Event.Status.type,
          descriptorInputMessageID,
        )
      : ProtocolStore.latestSessionEvent(session.sessionID, SessionStatus.Event.Status.type)
    const lifecycleInputMessageID =
      typeof latestLifecycle?.payload?.inputMessageID === "string"
        ? latestLifecycle.payload.inputMessageID
        : undefined
    const abortedReply = latestAbortedAssistantForSession(
      session.sessionID,
      descriptorInputMessageID ?? lifecycleInputMessageID,
    )
    const inputMessageID = descriptorInputMessageID ?? lifecycleInputMessageID ?? abortedReply?.parentID
    if (!inputMessageID) return []
    const sessionLifecycle = ProtocolStore.latestSessionOccurrenceEvent(
      session.sessionID,
      SessionStatus.Event.Status.type,
      inputMessageID,
    )
    if ((sessionLifecycle?.payload?.status as SessionStatus.Info | undefined)?.type === "terminal") return []
    return [{ session, inputMessageID, finalMessageID: abortedReply?.id }]
  })
  for (const row of sessions) {
    input.signal?.throwIfAborted()
    const session = await Session.getInProject({
      sessionID: row.session.sessionID,
      projectID: input.task.project_id,
    })
    input.signal?.throwIfAborted()
    await publishSettledSessionTerminalStatusInCurrentProject({
      session,
      taskID: input.task.id,
      inputMessageID: row.inputMessageID,
      status: {
        type: "terminal",
        reason: "aborted",
        error: input.reason,
        ...(row.finalMessageID ? { final_message_id: row.finalMessageID } : {}),
      },
      signal: input.signal,
      projectDeletionAdmission: input.projectDeletionAdmission,
    })
  }
  return sessions.map((row) => row.session.sessionID)
}
