import {
  withSessionBridgePublication,
  ensureTaskMessageProtocolBridge,
  provideTaskMessageProtocolBridgeProjectDeletionAdmission,
} from "@/orchestrator/protocol/message-bridge"
import { Instance, type ProjectDeletionAdmission } from "@/project/instance"
import { runWithIndependentProjectIdentity, runWithProjectDeletionIdentity } from "@/project/independent-project-identity"
import { Project } from "@/project/project"
import { ProjectTable } from "@/project/project.sql"
import type { Session } from "@/session"
import { SessionTable } from "@/session/session.sql"
import { SessionStatus } from "@/session/status"
import { Database, eq } from "@/storage/db"
import { readSessionTerminalReceipt } from "./terminal-receipt"
import { awaitWithAbort } from "@/util/abort"

type SettledSessionTerminalStatusInput = {
  session: Pick<Session.Info, "id" | "directory" | "projectID">
  taskID?: string
  inputMessageID: string
  status: Extract<SessionStatus.Info, { type: "terminal" }>
  signal?: AbortSignal
  projectDeletionAdmission?: ProjectDeletionAdmission
}

function owningProjectWorktreeForVanishedChildDirectory(
  session: Pick<Session.Info, "id" | "directory"> & { projectID?: string },
): string | undefined {
  const row = Database.use((db) =>
    db
      .select({ projectID: SessionTable.project_id, worktree: ProjectTable.worktree })
      .from(SessionTable)
      .innerJoin(ProjectTable, eq(ProjectTable.id, SessionTable.project_id))
      .where(eq(SessionTable.id, session.id))
      .get(),
  )
  if (!row) return undefined
  if (session.projectID && row.projectID !== session.projectID) return undefined
  return Project.samePath(row.worktree, session.directory) ? undefined : row.worktree
}

async function runTerminalPublicationWithValidatedProject<R>(
  session: Pick<Session.Info, "id" | "directory"> & { projectID?: string },
  fn: () => Promise<R>,
): Promise<R> {
  try {
    return await runWithIndependentProjectIdentity({ directory: session.directory, fn })
  } catch (error) {
    if (
      Project.DirectoryIntegrityError.isInstance(error) &&
      (error.data.reason === "missing" || error.data.reason === "not-directory")
    ) {
      const owningWorktree = owningProjectWorktreeForVanishedChildDirectory(session)
      if (owningWorktree) {
        return await runWithIndependentProjectIdentity({ directory: owningWorktree, fn })
      }
    }
    throw error
  }
}

/**
 * Publish lifecycle state from the session's own project directory and wait
 * for the local Bus subscribers to finish. Worker completion can outlive the
 * caller's Instance lease, so inheriting that lease can either reject the
 * publish or let the lease close before the durable protocol bridge settles.
 */
export async function publishSessionStatus(
  session: Pick<Session.Info, "id" | "directory"> & { projectID?: string },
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
    return withSessionBridgePublication(session.id, () => SessionStatus.set(session.id, status, options))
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
    : status.type === "terminal"
      ? runTerminalPublicationWithValidatedProject(session, publish)
      : runWithIndependentProjectIdentity({ directory: session.directory, fn: publish })
  await awaitWithAbort(publication, options?.signal)
  options?.signal?.throwIfAborted()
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
  const terminal = await withSessionBridgePublication(input.session.id, () => SessionStatus.settle(
    input.session.id,
    input.status,
    { taskID: input.taskID, inputMessageID: input.inputMessageID },
    () => readSessionTerminalReceipt(input.session.id, input.inputMessageID, input.taskID)?.status,
  ))
  input.signal?.throwIfAborted()
  return terminal
}

export async function publishSettledSessionTerminalStatus(
  input: SettledSessionTerminalStatusInput,
): Promise<Extract<SessionStatus.Info, { type: "terminal" }>> {
  input.signal?.throwIfAborted()
  return await awaitWithAbort(
    runTerminalPublicationWithValidatedProject(input.session, () => {
      input.signal?.throwIfAborted()
      return persistSettledSessionTerminalStatus(input)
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
  return input.projectDeletionAdmission
    ? provideTaskMessageProtocolBridgeProjectDeletionAdmission(input.projectDeletionAdmission, () =>
        persistSettledSessionTerminalStatus(input),
      )
    : persistSettledSessionTerminalStatus(input)
}
