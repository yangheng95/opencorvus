/** Exact Session termination writers. */
import { MessageStore } from "@/session/message-store"
import { recoverCompletedToolResult } from "@/session/tool-result-recovery"
import { Message, Session } from "@/session"
import { SessionPromptState } from "@/session/prompt/state"
import { Instance } from "@/project/instance"
import { awaitSessionPromptFinishedInScope, cancelSessionPromptInScope } from "./cancellation-scope"
import { taskIDForSession } from "./task-session-lineage"
import { findTask, projectTaskRowInTransaction, taskDeletedInTransaction } from "./store"
import { persistProcessShutdownRecoveryHandoffs, shutdownFrontierInTransaction } from "./task-root-ingress-delivery"
import { Database, and, eq, inArray, isNull } from "@/storage/db"
import { EngineTaskTable } from "./engine.sql"
import { SessionTable } from "@/session/session.sql"
import { taskRootDirectory } from "./task-directory"
import { randomUUID } from "node:crypto"
import { createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { executionInterruptionFailure } from "./execution-interruption"

// ---------------------------------------------------------------------------
// Termination primitives for recovery and explicit Task repair.
// ---------------------------------------------------------------------------

export type TerminateOwnedExecutionResult = {
  sessions: number
  toolParts: number
  releaseHandoff(): void
}

async function settleOpenToolParts(sessionID: string, inputMessageID: string, reason: string) {
  const parts = MessageStore.openToolParts({ sessionID, inputMessageID })
  for (const part of parts) {
    if (await recoverCompletedToolResult(part)) continue
    await Session.updatePart({
      ...part,
      state: {
        status: "error",
        input: part.state.input,
        failure: executionInterruptionFailure({
          error: new Error(reason),
          originSite: "engine.writer.abort-open-tool-parts",
          sessionID,
          messageID: part.messageID,
          toolPartID: part.id,
          toolCallID: part.callID,
          toolName: part.tool,
        }),
        time: Message.completedToolTime(part.state.time.start),
      },
    })
  }
  return parts.length
}

/**
 * Graceful process shutdown settles only prompt controllers physically owned
 * by this process. It never infers ownership from Task contract rows and
 * never rewrites Task or Delivery Slice satisfaction.
 */
export async function terminateCurrentProcessOwnedExecution(input: {
  reason: string
}): Promise<TerminateOwnedExecutionResult> {
  const cancellationRequestID = randomUUID()
  const sessionIDs = SessionPromptState.ownedPromptSessionIDs()
  const owners = sessionIDs.length ? Database.transaction((db) => Session.promptSessionsInTransaction(db, sessionIDs)) : []

  const taskHandoffs = new Map<
    string,
    {
      rootDirectory: string
      frontierID: string | undefined
      ownedSessionIDs: string[]
    }
  >()
  for (const session of owners) {
    const binding = Database.readSnapshot((db) => {
      const taskID = taskIDForSession(session.id)
      if (!taskID) return
      const task = findTask(taskID)
      if (!task?.session_id) return
      return { taskID, rootDirectory: taskRootDirectory(task), frontierID: shutdownFrontierInTransaction(db, taskID) }
    })
    if (!binding) continue
    const existing = taskHandoffs.get(binding.taskID)
    if (existing) {
      existing.ownedSessionIDs.push(session.id)
      continue
    }
    taskHandoffs.set(binding.taskID, {
      rootDirectory: binding.rootDirectory,
      frontierID: binding.frontierID,
      ownedSessionIDs: [session.id],
    })
  }

  const affectedDirectories = [...new Set([...taskHandoffs.values()].map((handoff) => handoff.rootDirectory))]
  const affectedRootSessionIDs =
    affectedDirectories.length === 0
      ? []
      : Database.use((db) =>
          db
            .select({ sessionID: SessionTable.id, task: EngineTaskTable })
            .from(EngineTaskTable)
            .innerJoin(SessionTable, eq(SessionTable.id, EngineTaskTable.session_id))
            .where(
              and(
                inArray(SessionTable.directory, affectedDirectories),
                isNull(EngineTaskTable.time_archived),
              ),
            )
            .all()
            .filter((row) => !taskDeletedInTransaction(db, row.task.id))
            .filter((row) => projectTaskRowInTransaction(db, row.task).activity_status === "running")
            .map((row) => row.sessionID),
        )

  const handoffScopes: Array<{ close(): void }> = []
  let handoffSetupComplete = false
  let settlementComplete = false
  let handoffReleased = false
  const releaseHandoff = () => {
    if (handoffReleased) return
    handoffReleased = true
    for (const scope of handoffScopes.reverse()) scope.close()
  }
  const cancelled: typeof owners = []
  let toolParts = 0
  const failures: unknown[] = []

  try {
    // Freeze every Task root in each affected serialization directory before
    // persisting a recovery wake for each physically owned, still-active Task.
    // This closes both re-entry and concurrent-sibling launch races while the
    // current process settles its owners.
    for (const rootSessionID of new Set(affectedRootSessionIDs)) {
      const taskID = taskIDForSession(rootSessionID)
      handoffScopes.push(
        SessionPromptState.beginRootSessionProcessShutdownHandoff(
          rootSessionID,
          createExecutionCancellationOrigin({
            actor: "runtime",
            source: "process.shutdown",
            surface: "runtime",
            requestID: cancellationRequestID,
            reason: input.reason,
            ...(taskID ? { taskID } : {}),
          }),
        ),
      )
    }
    persistProcessShutdownRecoveryHandoffs({
      tasks: [...taskHandoffs].map(([taskID, handoff]) => ({
        taskID,
        ownedSessionIDs: handoff.ownedSessionIDs,
        frontierID: handoff.frontierID,
      })),
      reason: input.reason,
    })
    handoffSetupComplete = true

    // Cancellation is deliberately two-phase. Every physical owner receives
    // its abort request before shutdown waits for any one loop to finish.
    // Otherwise an idle root loop can block sibling worker cancellation while
    // it re-enters the same project to finalize.
    const cancellationResults = await Promise.allSettled(
      owners.map((session) =>
        Instance.provideProjectIdentity({
          directory: session.directory,
          fn: () => {
            const taskID = taskIDForSession(session.id)
            return cancelSessionPromptInScope({
              session,
              handle: "SessionPrompt.terminate",
              origin: createExecutionCancellationOrigin({
                actor: "runtime",
                source: "process.shutdown",
                surface: "runtime",
                requestID: cancellationRequestID,
                reason: input.reason,
                targetSessionID: session.id,
                ...(taskID ? { taskID } : {}),
              }),
              settleBeforeReuse: true,
            })
          },
        }),
      ),
    )
    for (let index = 0; index < cancellationResults.length; index++) {
      const result = cancellationResults[index]!
      if (result.status === "rejected") {
        failures.push(result.reason)
        continue
      }
      if (result.value) cancelled.push(owners[index]!)
    }

    const finishResults = await Promise.allSettled(
      cancelled.map((session) =>
        Instance.provideProjectIdentity({
          directory: session.directory,
          fn: () =>
            awaitSessionPromptFinishedInScope({
              session,
              handle: "SessionPrompt.terminate",
              async settleOpenTools(inputMessageID) {
                const settled = await settleOpenToolParts(session.id, inputMessageID, input.reason)
                toolParts += settled
              },
            }),
        }),
      ),
    )
    for (const result of finishResults) {
      if (result.status === "rejected") failures.push(result.reason)
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, `Failed to settle ${failures.length} process-owned prompt operation(s)`)
    }
    settlementComplete = true
    return { sessions: cancelled.length, toolParts, releaseHandoff }
  } finally {
    if (!handoffSetupComplete || !settlementComplete) releaseHandoff()
  }
}
