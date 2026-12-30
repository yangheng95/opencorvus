import { missionExecution, sessionExecution } from "@/application/execution"
import { awaitSessionPromptFinishedInScope, cancelSessionPromptInScope } from "@/engine/cancellation-scope"
import { createTaskCancellationIncomplete } from "@/engine/cancellation-error"
import type { TaskCancellationOrigin } from "@/engine/cancellation-origin"
import { listActiveMissionTaskIDsPageInTransaction } from "@/engine/store"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionPromptState } from "@/session/prompt/state"
import { createExecutionCancellationOrigin, type ExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { unfinishedSchedulerRepliesInTransaction } from "@/protocol/session-wake-state"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { Database, and, desc, eq, lt } from "@/storage/db"
import { Identifier } from "@/id/id"
import { Session } from "@/session"
import { Question } from "@/question"
import { SubagentRuntime } from "@/runtime/subagent-runtime"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import { awaitWithAbort } from "@/util/abort"
import { requireMissionSession, type MissionSession } from "./session"
import { unansweredMissionSchedulerWakeInTransaction } from "./execution-closure-transactions"
import type { MissionExecutionClosure } from "./execution-closure"
import {
  readActionableMissionProcessRecoveryWake,
  readIncompleteMissionAssistantMessageIDs,
} from "./process-recovery-facts"

const MISSION_CHILD_CANCELLATION_CONCURRENCY = 4
let beforeChildTaskCancellationForTest: ((taskID: string) => void | Promise<void>) | undefined
type ClosingInput = {
  closure: Extract<MissionExecutionClosure, { state: "closing" }>
  signal: AbortSignal
  assertOwner(db: Database.TxOrDb): void
}

type ClosingSession = ClosingInput & {
  session: MissionSession
  origin: ExecutionCancellationOrigin
}

async function settleMissionPrompt(input: ClosingSession): Promise<void> {
  const { session, origin } = input
  const local = cancelSessionPromptInScope({
    session,
    handle: input.closure.source,
    origin,
    settleBeforeReuse: true,
  })
  await awaitSessionPromptFinishedInScope({
    session,
    handle: input.closure.source,
    publishTerminalStatus: input.closure.source === "mission.abort",
    signal: input.signal,
  })

  while (true) {
    input.signal.throwIfAborted()
    const owner = SessionPromptOwner.current(session.id)
    if (!owner) {
      if (SessionPromptOwner.unfinishedAssistantMessageIDs(session.id).length > 0) {
        await sessionExecution.get().terminalize(session.id, input.signal, undefined, undefined, {
          cancelled: {
            reason: input.origin.reason,
            cancellation: input.origin,
          },
        })
      }
      await Question.cancelPendingForSessions({
        projectID: session.projectID,
        sessionIDs: [session.id],
        reason: input.origin.reason,
      })
      // A local cancellation has already retired its own wake range.
      if (!local) SessionPromptOwner.stopHandoff(session.id, undefined, input.assertOwner)
      return
    }
    const observation = SessionPromptOwner.observation(owner)
    if (observation === "dead_or_reused") {
      await sessionExecution.get().terminalize(session.id, input.signal, undefined, undefined, {
        cancelled: {
          reason: input.origin.reason,
          cancellation: input.origin,
        },
      })
      await Question.cancelPendingForSessions({
        projectID: session.projectID,
        sessionIDs: [session.id],
        reason: input.origin.reason,
      })
      input.signal.throwIfAborted()
      if (!SessionPromptOwner.stopHandoff(session.id, { authority: owner, observation }, input.assertOwner)) {
        throw createTaskCancellationIncomplete({
          handle: input.closure.source,
          cause: new Error(`Mission ${input.closure.missionID} Prompt owner changed during dead-owner settlement`),
        })
      }
      return
    }
    if (SessionPromptState.hasOwnedPrompt(session.id, session.directory)) {
      await awaitSessionPromptFinishedInScope({
        session,
        handle: input.closure.source,
        publishTerminalStatus: input.closure.source === "mission.abort",
        signal: input.signal,
      })
      continue
    }
    await awaitWithAbort(new Promise<void>((resolve) => setTimeout(resolve, 100)), input.signal)
  }
}

async function settleMissionProcessRecoveryWake(input: ClosingSession): Promise<void> {
  input.signal.throwIfAborted()
  const occurrence = Database.use((db) => {
    const closing = db
      .select({ seq: ProtocolEventTable.seq, emittedAt: ProtocolEventTable.emitted_at })
      .from(ProtocolEventTable)
      .where(eq(ProtocolEventTable.id, input.closure.eventID))
      .get()
    if (!closing) throw new Error(`Mission closing event ${input.closure.eventID} disappeared before recovery settlement`)
    const opened = db
      .select({ id: ProtocolEventTable.id })
      .from(ProtocolEventTable)
      .where(
        and(
          eq(ProtocolEventTable.aggregate_type, "session"),
          eq(ProtocolEventTable.aggregate_id, input.closure.sessionID),
          eq(ProtocolEventTable.type, "mission.execution.opened"),
          lt(ProtocolEventTable.seq, closing.seq),
        ),
      )
      .orderBy(desc(ProtocolEventTable.seq), desc(ProtocolEventTable.id))
      .limit(1)
      .get()
    return { openedEventID: opened?.id, terminalAt: closing.emittedAt }
  })
  if (!occurrence.openedEventID) return
  const recovery = readActionableMissionProcessRecoveryWake({
    sessionID: input.closure.sessionID,
    missionID: input.closure.missionID,
    openedEventID: occurrence.openedEventID,
  })
  if (!recovery) return

  const incompleteFrontier = readIncompleteMissionAssistantMessageIDs(
    input.closure.sessionID,
    recovery.reason.interruptedAssistantMessageIDs,
  )
  if (incompleteFrontier.length > 0) {
    await sessionExecution.get().terminalize(
      input.closure.sessionID,
      input.signal,
      incompleteFrontier.map((messageID) => ({ messageID, completedAt: occurrence.terminalAt })),
      undefined,
      {
        cancelled: {
          reason: input.origin.reason,
          cancellation: input.origin,
        },
      },
    )
  }
  if (
    readIncompleteMissionAssistantMessageIDs(
      input.closure.sessionID,
      recovery.reason.interruptedAssistantMessageIDs,
    ).length > 0
  ) {
    throw new Error(
      `Mission ${input.closure.missionID} recovery frontier remained incomplete during close ${input.closure.eventID}`,
    )
  }

  await cancelMissionWake(input, "recovery", recovery.messageID, occurrence.terminalAt)
}

async function cancelMissionWake(input: ClosingSession, kind: "scheduler" | "recovery", messageID: string, terminalAt: number) {
  const persisted = await MessageStore.get({
    sessionID: input.closure.sessionID,
    messageID,
  })
  if (persisted.info.role !== "user") {
    throw new Error(`Mission wake Message ${messageID} changed participant role during close`)
  }
  input.signal.throwIfAborted()
  const { session } = input
  const error = new Message.AbortedError({
    message: `Mission ${input.closure.missionID} wake ${messageID} was settled by close ${input.closure.eventID}`,
    cancellation: createExecutionCancellationOrigin({ ...input.origin, messageID }),
  }).toObject()
  await Session.beginAssistantReplyWithCommit({
    id: Identifier.deterministic(
      "message",
      `mission-${kind}-close-settlement-v1\0${messageID}\0${input.closure.eventID}`,
    ),
    sessionID: session.id,
    role: "assistant",
    author: persisted.info.agent,
    agent: persisted.info.agent,
    parentID: messageID,
    acceptedInputMessageIDs: [messageID],
    providerID: persisted.info.model.providerID,
    modelID: persisted.info.model.modelID,
    ...(persisted.info.variant ? { variant: persisted.info.variant } : {}),
    path: { cwd: session.directory, root: session.directory },
    time: { created: terminalAt, completed: terminalAt },
    finish: "error",
    error,
    cost: 0,
    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  }, (db) => {
    input.signal.throwIfAborted()
    input.assertOwner(db)
  })
}

async function settleSchedulerWakes(input: ClosingSession) {
  while (true) {
    input.signal.throwIfAborted()
    const wake = Database.immediateTransaction((db) => {
      input.assertOwner(db)
      const pending = unansweredMissionSchedulerWakeInTransaction(db, input.closure)
      if (!pending) return
      const replies = unfinishedSchedulerRepliesInTransaction(db, input.session.id, pending.messageID)
      return { ...pending, replies }
    })
    if (!wake) return
    if (wake.replies.length) {
      await sessionExecution.get().terminalize(
        input.session.id,
        input.signal,
        wake.replies.map(reply => ({ ...reply, completedAt: wake.terminalAt })),
        undefined,
        {
          cancelled: {
            reason: input.origin.reason,
            cancellation: input.origin,
          },
        },
      )
      // Re-read the shared settlement predicate after recovering any interrupted Tool effects.
      continue
    }
    await cancelMissionWake(input, "scheduler", wake.messageID, wake.terminalAt)
  }
}

export async function executeMissionClosingEffects(input: ClosingInput): Promise<void> {
  input.signal.throwIfAborted()
  const session = await requireMissionSession(input.closure.sessionID)
  input.signal.throwIfAborted()
  const { closure } = input
  const cause = {
    actor: "user",
    source: closure.source,
    surface: closure.provenance.surface,
    requestID: closure.requestID,
    reason: closure.provenance.reason,
    missionID: closure.missionID,
  } as const
  const scope = { ...input, session, origin: createExecutionCancellationOrigin({ ...cause, targetSessionID: session.id }) }
  await settleMissionPrompt(scope)
  const runtimeSettlement = await Promise.allSettled([
    awaitWithAbort(BackgroundProcessRegistry.disposeSession(session.id, session.directory), input.signal),
    awaitWithAbort(
      PersistentShellRegistry.disposeSession(session.id, closure.provenance.reason, session.directory),
      input.signal,
    ),
    awaitWithAbort(
      SubagentRuntime.cancelRunningManagedRunsForParent({
        parentSessionID: session.id,
        reason: scope.origin.reason,
        cancellation: scope.origin,
      }),
      input.signal,
    ),
  ])
  const runtimeFailures = runtimeSettlement.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : [],
  )
  if (runtimeFailures.length > 0) {
    throw createTaskCancellationIncomplete({
      handle: input.closure.source,
      cause: new AggregateError(
        runtimeFailures,
        `Mission ${input.closure.missionID} background runtime disposal did not converge`,
      ),
    })
  }
  await settleSchedulerWakes(scope)
  await settleMissionProcessRecoveryWake(scope)

  const origin: TaskCancellationOrigin = { ...cause, sessionID: session.id }
  let afterTaskID: string | undefined
  while (true) {
    input.signal.throwIfAborted()
    const childTaskIDs: string[] = []
    do {
      input.signal.throwIfAborted()
      const page = Database.use((db) =>
        listActiveMissionTaskIDsPageInTransaction(db, {
          projectID: session.projectID,
          missionID: session.missionID,
          sessionID: session.id,
          afterTaskID,
          limit: MISSION_CHILD_CANCELLATION_CONCURRENCY - childTaskIDs.length,
        }),
      )
      childTaskIDs.push(...page.taskIDs)
      afterTaskID = page.next
    } while (afterTaskID && childTaskIDs.length < MISSION_CHILD_CANCELLATION_CONCURRENCY)
    const settled = await Promise.allSettled(
      childTaskIDs.map(async (taskID) => {
        if (beforeChildTaskCancellationForTest) await beforeChildTaskCancellationForTest(taskID)
        input.signal.throwIfAborted()
        await awaitWithAbort(missionExecution.get().cancelChild(taskID, origin), input.signal)
      }),
    )
    const failures = settled.flatMap((result) => (result.status === "rejected" ? [result.reason] : []))
    if (failures.length > 0) {
      throw createTaskCancellationIncomplete({
        handle: input.closure.source,
        cause: new AggregateError(
          failures,
          `Mission ${input.closure.missionID} child Task cancellation did not converge`,
        ),
      })
    }
    if (!afterTaskID) return
  }
}

export const MissionClosingEffectsTestHooks = {
  installBeforeChildTaskCancellation(hook: (taskID: string) => void | Promise<void>): Disposable {
    if (beforeChildTaskCancellationForTest) {
      throw new Error("Mission child Task cancellation hook is already installed")
    }
    beforeChildTaskCancellationForTest = hook
    return {
      [Symbol.dispose]() {
        if (beforeChildTaskCancellationForTest === hook) beforeChildTaskCancellationForTest = undefined
      },
    }
  },
}
