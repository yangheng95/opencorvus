import {
  awaitSessionMessageBridgeIdle,
  ensureTaskMessageProtocolBridge,
  provideTaskMessageProtocolBridgeProjectDeletionAdmission,
} from "@/orchestrator/protocol/message-bridge"
import { Instance, type ProjectDeletionAdmission } from "@/project/instance"
import { runWithIndependentProjectIdentity, runWithProjectDeletionIdentity } from "@/project/independent-project-identity"
import type { Session } from "@/session"
import { SessionStatus } from "@/session/status"
import { readSessionTerminalReceipt } from "./terminal-receipt"
import { awaitWithAbort } from "@/util/abort"

type SettledSessionTerminalStatusInput = {
  session: Pick<Session.Info, "id" | "directory" | "projectID">
  taskID?: string
  inputMessageID: string
  status: Extract<SessionStatus.Info, { type: "terminal" }>
  signal?: AbortSignal
}

/**
 * Publish lifecycle state from the session's own project directory and wait
 * for the local Bus subscribers to finish. Worker completion can outlive the
 * caller's Instance lease, so inheriting that lease can either reject the
 * publish or let the lease close before the durable protocol bridge settles.
 */
export async function publishSessionStatus(
  session: Pick<Session.Info, "id" | "directory">,
  status: SessionStatus.Info,
  options?: {
    promptGenerationOwner?: AbortSignal
    inputMessageID?: string
    taskID?: string
    signal?: AbortSignal
    projectDeletionAdmission?: ProjectDeletionAdmission
  },
): Promise<void> {
  options?.signal?.throwIfAborted()
  const publishStatus = () => {
    options?.signal?.throwIfAborted()
    ensureTaskMessageProtocolBridge()
    return SessionStatus.set(session.id, status, options)
  }
  const publish = () =>
    options?.projectDeletionAdmission
      ? provideTaskMessageProtocolBridgeProjectDeletionAdmission(options.projectDeletionAdmission, publishStatus)
      : publishStatus()
  const publication = options?.projectDeletionAdmission
    ? runWithProjectDeletionIdentity({
        directory: session.directory,
        projectDeletionAdmission: options.projectDeletionAdmission,
        fn: publish,
      })
    : runWithIndependentProjectIdentity({ directory: session.directory, fn: publish })
  await awaitWithAbort(publication, options?.signal)
  options?.signal?.throwIfAborted()
  if (options?.taskID) await awaitWithAbort(awaitSessionMessageBridgeIdle(session.id), options.signal)
}

/**
 * Close one exact occurrence after its physical execution and durable owning
 * facts have settled: the Task ledger or the fenced standalone shell result.
 * This is the restart-safe complement to publishSessionStatus; process-local
 * state can be empty while durable history still ends in streaming/retry.
 * Join an in-flight publication or restore its committed receipt. Only a
 * missing terminal travels through the normal Bus and protocol bridge.
 */
async function persistSettledSessionTerminalStatus(
  input: SettledSessionTerminalStatusInput,
): Promise<Extract<SessionStatus.Info, { type: "terminal" }>> {
  input.signal?.throwIfAborted()
  ensureTaskMessageProtocolBridge()
  const terminal = await SessionStatus.settle(
    input.session.id,
    input.status,
    { taskID: input.taskID, inputMessageID: input.inputMessageID },
    () => readSessionTerminalReceipt(input.session.id, input.inputMessageID, input.taskID)?.status,
  )
  input.signal?.throwIfAborted()
  await awaitWithAbort(awaitSessionMessageBridgeIdle(input.session.id), input.signal)
  input.signal?.throwIfAborted()
  return terminal
}

export async function publishSettledSessionTerminalStatus(
  input: SettledSessionTerminalStatusInput,
): Promise<Extract<SessionStatus.Info, { type: "terminal" }>> {
  input.signal?.throwIfAborted()
  return await awaitWithAbort(
    runWithIndependentProjectIdentity({
      directory: input.session.directory,
      fn: () => {
        input.signal?.throwIfAborted()
        return persistSettledSessionTerminalStatus(input)
      },
    }),
    input.signal,
  )
}

/**
 * Publish from recovery that already owns the Session's exact project
 * initialization context. Re-acquiring that identity would recursively enter
 * an unfinished Instance lifecycle; lease-independent callers must use
 * publishSettledSessionTerminalStatus instead.
 */
export async function publishSettledSessionTerminalStatusInCurrentProject(
  input: SettledSessionTerminalStatusInput,
): Promise<Extract<SessionStatus.Info, { type: "terminal" }>> {
  const current = Instance.current()
  if (!current) {
    throw new Error(`settled Session ${input.session.id} requires an active project context`)
  }
  if (input.session.projectID !== current.project.id) {
    throw new Error(
      `settled Session ${input.session.id} belongs to project ${input.session.projectID}, ` +
        `not active project ${current.project.id}`,
    )
  }
  return persistSettledSessionTerminalStatus(input)
}
