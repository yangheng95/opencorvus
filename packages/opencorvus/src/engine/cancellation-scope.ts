import { Session } from "@/session"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionStatus } from "@/session/status"
import { publishSessionStatus } from "@/session/status-publication"
import { AwaitTimeoutError } from "@/util/await-with-timeout"
import { createTaskCancellationIncomplete } from "./cancellation-error"
import type { ExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import type { ProjectDeletionAdmission } from "@/project/instance"
import { Database } from "@/storage/db"
import { Log } from "@/util/log"

type SessionInfo = Awaited<ReturnType<typeof Session.get>>
type PromptSession = Pick<SessionInfo, "id" | "directory">
export type TaskAgentPromptSession = PromptSession
export type ProjectDeletionAdmissionSource = ProjectDeletionAdmission | (() => ProjectDeletionAdmission | undefined)

function resolveProjectDeletionAdmission(
  source: ProjectDeletionAdmissionSource | undefined,
): ProjectDeletionAdmission | undefined {
  return typeof source === "function" ? source() : source
}

const DEFAULT_PROMPT_SETTLE_INACTIVITY_MS = 5_000
const log = Log.create({ service: "execution.cancellation" })

async function publishCancelledInputOccurrence(input: {
  session: PromptSession
  receipt: SessionPromptState.CancellationReceipt
  projectDeletionAdmission?: ProjectDeletionAdmissionSource
}): Promise<void> {
  const inputMessageID = input.receipt.inputMessageID
  if (inputMessageID === undefined) return
  await publishSessionStatus(
    input.session,
    { type: "terminal", reason: "aborted", error: input.receipt.error.message },
    {
      inputMessageID,
      promptGenerationOwner: input.receipt.owner,
      projectDeletionAdmission: resolveProjectDeletionAdmission(input.projectDeletionAdmission),
    },
  )
}

/** An admitted cancellation belongs to its physical owner, not to a request's wait budget. */
function completeCancelledPrompt(input: {
  session: PromptSession
  receipt: SessionPromptState.CancellationReceipt
  projectDeletionAdmission?: ProjectDeletionAdmissionSource
  publishTerminalStatus?: boolean
  settleOpenTools?: (inputMessageID: string) => Promise<void>
}): Promise<void> {
  const completion = input.receipt.finished.then(async () => {
    if (input.settleOpenTools && input.receipt.inputMessageID) {
      await input.settleOpenTools(input.receipt.inputMessageID)
    }
    if (input.publishTerminalStatus !== false) await publishCancelledInputOccurrence(input)
    SessionPromptState.clearCancellationReceipt(input.session.id, input.receipt.owner)
  })
  // The bounded waiter can finish first. Keep observing errors from the original
  // completion without turning a failed publication into successful reuse.
  void completion.catch((error: unknown) => {
    log.error("admitted prompt cancellation could not settle", {
      sessionID: input.session.id,
      inputMessageID: input.receipt.inputMessageID,
      errorName: error instanceof Error ? error.name : typeof error,
    })
  })
  return completion
}

export function cancelSessionPromptInScope(input: {
  session: Pick<SessionInfo, "id" | "directory">
  taskID?: string
  handle?: string
  origin: ExecutionCancellationOrigin
  settleBeforeReuse: boolean
}): SessionPromptState.CancellationReceipt | undefined {
  const handle = input.handle ?? "SessionPrompt.cancel"
  const retained = SessionPromptState.joinCancellationSettlement({
    sessionID: input.session.id,
    directory: input.session.directory,
    settlementRequired: input.settleBeforeReuse,
  })
  if (retained.status === "mismatch") {
    throw createTaskCancellationIncomplete({
      taskID: input.taskID,
      handle,
      cause: new Error(`Session ${input.session.id} has retained cancellation outside its exact directory`),
    })
  }
  if (retained.status === "joined") return retained.receipt
  const cancelled = SessionPromptState.cancel(input.session.id, input.session.directory, {
    origin: input.origin,
    settlementRequired: input.settleBeforeReuse,
  })
  if (!cancelled && SessionPromptState.hasOwnedPromptInAnyDirectory(input.session.id)) {
    throw createTaskCancellationIncomplete({
      taskID: input.taskID,
      handle,
      cause: new Error(
        `Session ${input.session.id} has an exact prompt controller outside its persisted directory ${input.session.directory}`,
      ),
    })
  }
  return cancelled
}

export async function awaitSessionPromptFinishedInScope(input: {
  session: Pick<SessionInfo, "id" | "directory">
  taskID?: string
  handle?: string
  inactivityTimeoutMs?: number
  signal?: AbortSignal
  projectDeletionAdmission?: ProjectDeletionAdmissionSource
  /** Run after the physical owner has finished and before the cancellation receipt releases reuse. */
  settleOpenTools?: (inputMessageID: string) => Promise<void>
  /** Retention controls preserve historical lifecycle facts instead of making status publication a veto. */
  publishTerminalStatus?: boolean
}): Promise<boolean> {
  const handle = input.handle ?? "SessionPrompt.finish"
  const receipt = SessionPromptState.cancellationReceipt(input.session.id, input.session.directory)
  if (!receipt && !SessionPromptState.hasOwnedPrompt(input.session.id, input.session.directory)) {
    input.signal?.throwIfAborted()
    return false
  }
  const completion = receipt ? completeCancelledPrompt({ ...input, receipt }) : undefined
  try {
    await waitForPromptFinishAfterInactivity({
      sessionID: input.session.id,
      directory: input.session.directory,
      promptFinished: completion,
      inactivityTimeoutMs: input.inactivityTimeoutMs ?? DEFAULT_PROMPT_SETTLE_INACTIVITY_MS,
      label: handle,
      signal: input.signal,
    })
    return true
  } catch (cause) {
    throw createTaskCancellationIncomplete({
      taskID: input.taskID,
      handle,
      cause,
    })
  }
}

export async function cancelSessionPromptSubtreeInScope(input: {
  sessionID: string
  projectID: string
  taskID?: string
  handle?: string
  origin: Omit<ExecutionCancellationOrigin, "targetSessionID">
  inactivityTimeoutMs?: number
}): Promise<{ sessionIDs: string[]; cancelledSessionIDs: string[] }> {
  const requested = await requestSessionPromptSubtreeCancellation(input)
  await assertSessionPromptSubtreeFinished({
    sessions: requested.cancelledSessions,
    failures: requested.failures,
    taskID: input.taskID,
    handle: input.handle,
    inactivityTimeoutMs: input.inactivityTimeoutMs,
  })
  return {
    sessionIDs: requested.sessionIDs,
    cancelledSessionIDs: requested.cancelledSessions.map((session) => session.id),
  }
}

export async function requestSessionPromptSubtreeCancellation(input: {
  sessionID: string
  projectID: string
  taskID?: string
  handle?: string
  origin: Omit<ExecutionCancellationOrigin, "targetSessionID">
  /** Optional durable owner assertion held under the same immediate write
   * transaction that admits the in-memory prompt cancellations. */
  admission?: (db: Database.TxOrDb) => void
}) {
  const handle = input.handle ?? "SessionPrompt.cancel"
  const tree = Session.promptTreeInProject(input)
  const cancelledSessions: PromptSession[] = []
  const failures: unknown[] = []

  const admit = () => {
    for (const session of tree.promptSessions.toReversed()) {
      try {
        const cancelled = cancelSessionPromptInScope({
          session,
          taskID: input.taskID,
          handle,
          origin: { ...input.origin, targetSessionID: session.id },
          settleBeforeReuse: true,
        })
        if (cancelled) {
          cancelledSessions.push(session)
        }
      } catch (error) {
        failures.push(error)
      }
    }
  }
  if (input.admission) {
    Database.immediateTransaction((db) => {
      input.admission!(db)
      admit()
    })
  } else {
    admit()
  }

  return { ...tree, cancelledSessions, failures }
}

export async function assertSessionPromptSubtreeFinished(input: {
  sessions: PromptSession[]
  failures?: unknown[]
  taskID?: string
  handle?: string
  inactivityTimeoutMs?: number
  signal?: AbortSignal
  projectDeletionAdmission?: ProjectDeletionAdmissionSource
  publishTerminalStatus?: boolean
}): Promise<void> {
  const handle = input.handle ?? "SessionPrompt.cancel"
  const failures = [...(input.failures ?? [])]
  const settlement = Promise.allSettled(
    input.sessions.map((session) =>
      awaitSessionPromptFinishedInScope({
        session,
        taskID: input.taskID,
        handle: `${handle}.finish`,
        inactivityTimeoutMs: input.inactivityTimeoutMs,
        signal: input.signal,
        projectDeletionAdmission: input.projectDeletionAdmission,
        publishTerminalStatus: input.publishTerminalStatus,
      }),
    ),
  )
  input.signal?.throwIfAborted()
  const settled = await settlement
  for (const result of settled) {
    if (result.status === "rejected") failures.push(result.reason)
  }

  if (failures.length > 0) {
    throw createTaskCancellationIncomplete({
      taskID: input.taskID,
      handle,
      cause: new Error(failures.map(cancellationFailureMessage).join("; ")),
    })
  }
}

export async function terminateSessionPromptInScope(input: {
  session: Pick<SessionInfo, "id" | "directory">
  origin: ExecutionCancellationOrigin
}): Promise<boolean> {
  const settlement = cancelSessionPromptInScope({
    session: input.session,
    origin: input.origin,
    handle: "SessionPrompt.terminate",
    settleBeforeReuse: true,
  })
  if (settlement) {
    await awaitSessionPromptFinishedInScope({
      session: input.session,
      handle: "SessionPrompt.terminate",
    })
  }
  return Boolean(settlement)
}

export async function terminateOwnedSessionPromptInScope(input: {
  session: Pick<SessionInfo, "id" | "directory">
  owner: AbortSignal
  origin: ExecutionCancellationOrigin
  handle?: string
  inactivityTimeoutMs?: number
}): Promise<boolean> {
  const handle = input.handle ?? "SessionPrompt.terminateOwned"
  try {
    const retained = SessionPromptState.joinCancellationSettlement({
      sessionID: input.session.id,
      directory: input.session.directory,
      owner: input.owner,
      settlementRequired: true,
    })
    if (retained.status === "mismatch") {
      throw new Error(`Session ${input.session.id} retained cancellation does not match its exact owner and directory`)
    }
    let receipt = retained.status === "joined" ? retained.receipt : undefined
    if (!receipt) {
      const cancelled = SessionPromptState.cancelOwned(input.session.id, input.session.directory, input.owner, {
        origin: input.origin,
        settlementRequired: true,
      })
      if (!cancelled) return false
      receipt = SessionPromptState.cancellationReceipt(input.session.id, input.session.directory)
      if (!receipt || receipt.owner !== input.owner) {
        throw new Error(`Session ${input.session.id} cancelled without its exact prompt-owner receipt`)
      }
    }
    await waitForPromptFinishAfterInactivity({
      sessionID: input.session.id,
      directory: input.session.directory,
      promptFinished: completeCancelledPrompt({ session: input.session, receipt }),
      inactivityTimeoutMs: input.inactivityTimeoutMs ?? DEFAULT_PROMPT_SETTLE_INACTIVITY_MS,
      label: handle,
    })
    return true
  } catch (cause) {
    throw createTaskCancellationIncomplete({ handle, cause })
  }
}

export async function cancelSessionPromptByID(input: {
  sessionID: string
  taskID?: string
  handle?: string
  origin: ExecutionCancellationOrigin
}): Promise<boolean> {
  return Boolean(
    cancelSessionPromptInScope({
      session: await Session.get(input.sessionID),
      taskID: input.taskID,
      handle: input.handle,
      origin: input.origin,
      settleBeforeReuse: false,
    }),
  )
}

function waitForPromptFinishAfterInactivity(input: {
  sessionID: string
  directory: string
  promptFinished?: Promise<void>
  inactivityTimeoutMs: number
  label: string
  signal?: AbortSignal
}): Promise<void> {
  input.signal?.throwIfAborted()
  if (!input.promptFinished && !SessionPromptState.hasOwnedPrompt(input.sessionID, input.directory))
    return Promise.resolve()

  const promptFinished = input.promptFinished ?? SessionPromptState.waitForFinish(input.sessionID, input.directory)
  const pollMs = Math.min(250, Math.max(25, Math.floor(input.inactivityTimeoutMs / 10)))
  let lastSignature = ""
  let idleDeadline = Date.now() + input.inactivityTimeoutMs

  const observeActivity = () => {
    const status = SessionStatus.get(input.sessionID)
    const activity = SessionStatus.getActivity(input.sessionID)
    const signature = `${status.type}:${status.type === "terminal" ? status.reason : ""}:${
      activity?.last_activity_at ?? 0
    }`
    if (signature !== lastSignature) {
      lastSignature = signature
      idleDeadline = Date.now() + input.inactivityTimeoutMs
    }
  }

  return new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let settled = false

    const complete = (fn: () => void) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      input.signal?.removeEventListener("abort", abort)
      fn()
    }
    const abort = () => complete(() => reject(input.signal?.reason))
    const tick = () => {
      if (settled) return
      observeActivity()
      if (Date.now() > idleDeadline) {
        complete(() =>
          reject(new AwaitTimeoutError(`${input.label} ${input.sessionID} inactive`, input.inactivityTimeoutMs)),
        )
        return
      }
      timer = setTimeout(tick, pollMs)
    }

    observeActivity()
    input.signal?.addEventListener("abort", abort, { once: true })
    if (input.signal?.aborted) abort()
    if (!settled) timer = setTimeout(tick, pollMs)
    promptFinished.then(
      () => complete(() => resolve()),
      (error) => complete(() => reject(error)),
    )
  })
}

function cancellationFailureMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}
