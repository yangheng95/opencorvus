import { type ExecutionTarget } from "./targets"
import { automationWakeIdentity, automationTargetSessionID, automationTargetIdentity } from "./target-identity"
import { deterministicAutomationID } from "../automation-identity"
import { Session } from "@/session"
import { admitMissionExecutionWake, type MissionExecutionWakeAdmission } from "@/mission/execution-closure"
import { Database, NotFoundError, and, eq, sql } from "@/storage/db"
import { AutomationRunTable, AutomationTable } from "../automation.sql"
import { runtimeState, requireGlobalConversationCreator } from "./runtime-state"
import { requireMissionSession } from "@/mission/session"
import { isInteractivePublicSessionKind } from "@/mission/public-session-authority"
import { assertMissionSchedulerOccurrenceAdmission } from "@/protocol/delivery"
import type { SchedulerExecutionInactivityFence } from "../execution-inactivity"
import { projectAutomationRunInTransaction, type AutomationRunRow, type AutomationRow } from "../automation-projection"
import { SessionWake } from "@/session/wake"
import { SessionRuntimeContractStore } from "@/session/runtime-contract"
import { SessionRuntimeContractMissingError } from "@/session/runtime-contract-error"
import { sessionKindRequiresRuntimeContract } from "@/session/runtime-contract-validation"
import {
  ExecutionCancellationError,
  isExecutionCancellationError,
  isOperatorSessionStop,
} from "@/session/prompt/cancellation"
import { MessageTable, SessionTable } from "@/session/session.sql"
import { Worktree } from "@/worktree"
import { Instance } from "@/project/instance"
import { createRightSidebarConversationSession } from "@/chat/session"
import { currentControlLeaseInTransaction } from "@/engine/control-lease"
import { AutomationRunningConflictError } from "./contracts"
import { assertSchedulerProjectOwner } from "../project-owner"
import { ProjectTable } from "@/project/project.sql"
import { ProjectInstanceContext } from "@/project/instance-context"
import { Filesystem } from "@/util/filesystem"
import { runWithInitializedIndependentProject } from "@/project/independent-project-execution"
import { PanelSurface } from "@/panel/capability"

export function findAutomationWake(
  jobID: string,
  fireID: string,
  target: ExecutionTarget,
): { sessionID: string; messageID: string } | undefined {
  const runID = deterministicAutomationID("atr", fireID, automationTargetIdentity(target))
  const sessionID = automationTargetSessionID(target, runID)
  const { messageID } = automationWakeIdentity({ fireID, runID, sessionID })
  return findExactAutomationWake({ jobID, fireID, sessionID, messageID })
}

async function admitAutomationSessionWake<Receipt extends { activation: Promise<unknown> }>(
  session: Session.Info,
  runID: string | undefined,
  wake: (admission?: MissionExecutionWakeAdmission) => Receipt | Promise<Receipt>,
): Promise<Receipt> {
  if (session.kind !== "mission") return wake()
  if (!runID) throw new Error(`Mission Automation wake for Session ${session.id} has no exact run identity`)
  const run = Database.use((db) => db.select().from(AutomationRunTable).where(eq(AutomationRunTable.id, runID)).get())
  if (!run?.mission_opened_event_id || run.mission_disposition !== null || run.mission_closure_event_id !== null) {
    throw new Error(`Automation run ${runID} has no exact Mission opened occurrence binding`)
  }
  await runtimeState.beforeMissionSessionAdmissionForTest?.()
  const mission = await requireMissionSession(session.id)
  return admitMissionExecutionWake({
    missionID: mission.missionID,
    sessionID: mission.id,
    wake: (admission) => {
      assertMissionSchedulerOccurrenceAdmission({
        sessionID: mission.id,
        openedEventID: run.mission_opened_event_id!,
        admissionOpenedEventID: admission.closureEventID,
      })
      return wake(admission)
    },
  })
}

export async function resumeAutomationWake(
  existing: { sessionID: string; messageID: string },
  inactivityFence: SchedulerExecutionInactivityFence,
  runID: string,
  automationID: string,
  fireID: string,
  owner: string,
): Promise<string> {
  Database.use((db) => {
    const row = db.select().from(AutomationRunTable).where(eq(AutomationRunTable.id, runID)).get()
    if (!row) throw new Error(`Automation Run ${runID} is missing`)
    assertAutomationRunProjectOwner(db, projectAutomationRunInTransaction(db, row), false)
  })
  const session = await Session.get(existing.sessionID)
  const receipt = await admitAutomationSessionWake(session, runID, (missionAdmission) =>
    SessionWake.resumePersistedWakeWithReceipt({
      sessionID: existing.sessionID,
      messageID: existing.messageID,
      directory: session.directory,
      signal: inactivityFence.signal,
      retryFailedReply: true,
      ownerPreflight: (db) => {
        assertAutomationWakeOwnerInTransaction(db, { automationID, fireID, runID, owner, sessionID: existing.sessionID })
        missionAdmission?.ownerPreflight?.(db)
      },
      ownerLifecycle: missionAdmission?.ownerLifecycle,
    }),
  )
  await receipt.activation
  const completion = await inactivityFence.runDelegated("Session owner reply completion", () => receipt.completion)
  assertWakeCompleted(completion, session)
  return existing.sessionID
}

export function operatorStoppedTarget(error: unknown, sessionID: string | null): boolean {
  return !!sessionID && isExecutionCancellationError(error) && isOperatorSessionStop(error.origin, sessionID)
}

export function automationSessionRequiresRuntimeContract(kind: Session.Info["kind"]): boolean {
  // Public Session authority covers worker adapters and fixed roles such as the orchestrator.
  // Root containers and Mission occurrences have separate admission rules.
  if (kind === "root" || kind === "mission") return false
  return sessionKindRequiresRuntimeContract(kind) || !isInteractivePublicSessionKind(kind)
}

class AutomationWakeFailure extends Error {
  readonly permanent: boolean

  constructor(completion: Extract<SessionWake.WakeCompletion, { ok: false }>, session: Session.Info) {
    super(`Scheduled Automation Session wake failed: ${completion.error}`)
    // After activation SessionWake retains only the diagnostic and optional retryability.
    // Check the actual binding for an undecided failure, preserving explicit provider decisions.
    this.permanent =
      completion.retryable === false ||
      (completion.retryable === undefined &&
        automationSessionRequiresRuntimeContract(session.kind) &&
        !SessionRuntimeContractStore.get(session.id))
  }
}

export function isPermanentWakeFailure(error: unknown): boolean {
  if (Worktree.NotGitError.isInstance(error) || SessionRuntimeContractMissingError.isInstance(error)) return true
  return error instanceof AutomationWakeFailure ? error.permanent : SessionWake.failureRetryability(error) === false
}

function assertWakeCompleted(completion: SessionWake.WakeCompletion, session: Session.Info): void {
  if (completion.ok) return
  if (completion.cancellation) {
    throw new ExecutionCancellationError({
      source: "session_prompt",
      sessionID: completion.cancellation.targetSessionID,
      message: completion.error,
      origin: completion.cancellation,
    })
  }
  throw new AutomationWakeFailure(completion, session)
}

function findExactAutomationWake(input: {
  jobID: string
  fireID: string
  sessionID: string
  messageID: string
}): { sessionID: string; messageID: string } | undefined {
  const row = Database.use((db) =>
    db
      .select({ id: MessageTable.id, sessionID: MessageTable.session_id })
      .from(MessageTable)
      .where(
        and(
          eq(MessageTable.id, input.messageID),
          eq(MessageTable.session_id, input.sessionID),
          sql`json_extract(${MessageTable.data}, ${SessionWake.reasonJSONPath("source")}) = 'scheduler.automation'`,
          sql`json_extract(${MessageTable.data}, ${SessionWake.reasonJSONPath("jobID")}) = ${input.jobID}`,
          sql`json_extract(${MessageTable.data}, ${SessionWake.reasonJSONPath("fireID")}) = ${input.fireID}`,
        ),
      )
      .get(),
  )
  return row ? { sessionID: row.sessionID, messageID: row.id } : undefined
}

export async function executePublicWake(
  job: AutomationRow,
  target: ExecutionTarget,
  fireID: string,
  runID: string,
  owner: string,
  signal: AbortSignal,
  inactivityFence: SchedulerExecutionInactivityFence,
): Promise<{ sessionID: string }> {
  const targetSessionID = automationTargetSessionID(target, runID)
  const readOwner = () =>
    Database.use((db) => {
      const row = db.select().from(AutomationRunTable).where(eq(AutomationRunTable.id, runID)).get()
      if (!row) throw new Error(`Automation Run ${runID} is missing`)
      return projectAutomationRunInTransaction(db, row)
    })
  Database.use((db) => assertAutomationRunProjectOwner(db, readOwner(), false))
  if (target.scope === "global") {
    let globalSession = await Session.get(targetSessionID).catch((error) => {
      if (error instanceof NotFoundError) return undefined
      throw error
    })
    if (!globalSession) {
      if (!target.allocation) throw new Error(`Global Automation Run ${runID} has no allocated Project`)
      try {
        const created = await requireGlobalConversationCreator()({
          experience: "chat",
          model: job.model_provider_id && job.model_id ? `${job.model_provider_id}/${job.model_id}` : undefined,
          title: job.name,
          sessionID: targetSessionID,
          creationAllocation: target.allocation,
        })
        globalSession = created.session
      } catch (error) {
        globalSession = await Session.get(targetSessionID).catch(() => {
          throw error
        })
      }
    }
    return await runInTargetProject({
      signal,
      directory: globalSession.directory,
      fn: async () => {
        Database.use((db) => assertAutomationRunProjectOwner(db, readOwner()))
        return {
          sessionID: await wakeSession(job, fireID, globalSession.id, runID, owner, signal, inactivityFence),
        }
      },
    })
  }
  if (!target.directory) throw new Error(`Automation target ${target.projectID ?? target.scope} has no directory`)
  return await runInTargetProject({
    signal,
    directory: target.directory,
    fn: async () => {
      Database.use((db) => assertAutomationRunProjectOwner(db, readOwner()))
      if (target.scope === "session") {
        if (!target.sessionID) throw new Error(`Session automation ${job.id} has no session target`)
        return {
          sessionID: await wakeSession(job, fireID, target.sessionID, runID, owner, signal, inactivityFence),
        }
      }
      if (job.execution_mode === "worktree") {
        const worktree = await Worktree.create({ name: `automation-${job.id}`, reuseIfValid: true, signal })
        Worktree.assertReady(worktree)
        return await Instance.provide({
          directory: worktree.directory,
          signal,
          fn: async () => {
            signal.throwIfAborted()
            await ensureAutomationTargetSession(targetSessionID, job.name)
            return {
              sessionID: await wakeSession(job, fireID, targetSessionID, runID, owner, signal, inactivityFence),
            }
          },
        })
      }
      await ensureAutomationTargetSession(targetSessionID, job.name)
      return {
        sessionID: await wakeSession(job, fireID, targetSessionID, runID, owner, signal, inactivityFence),
      }
    },
  })
}

async function ensureAutomationTargetSession(sessionID: string, title: string): Promise<void> {
  const existing = await Session.getInProject({ sessionID, projectID: Instance.project.id }).catch((error) => {
    if (error instanceof NotFoundError) return undefined
    throw error
  })
  if (existing) return
  try {
    await createRightSidebarConversationSession("work", {
      id: sessionID,
      title,
    })
  } catch (error) {
    const converged = await Session.getInProject({ sessionID, projectID: Instance.project.id }).catch(() => undefined)
    if (!converged) throw error
  }
}

async function wakeSession(
  job: AutomationRow,
  fireID: string,
  sessionID: string,
  runID: string,
  owner: string,
  signal: AbortSignal,
  inactivityFence: SchedulerExecutionInactivityFence,
): Promise<string> {
  const scope = job.kind === "delay" ? "session" : job.scope
  if (!scope) throw new Error(`Automation ${job.id} has no execution scope`)
  const { messageID, textPartID } = automationWakeIdentity({
    fireID, runID, sessionID,
  })
  const session = await Session.get(sessionID)
  const receipt = await admitAutomationSessionWake(session, runID, (missionAdmission) =>
    (runtimeState.wakeSessionForTest ?? SessionWake.wakeWithReceipt)({
      sessionID,
      messageID,
      textPartID,
      signal,
      prompt: job.prompt,
      author: "orchestrator",
      agent: job.agent === "default" ? undefined : job.agent,
      model:
        job.model_provider_id && job.model_id
          ? { providerID: job.model_provider_id, modelID: job.model_id }
          : undefined,
      variant: job.reasoning_effort ?? undefined,
      surface: persistedSurface(job.surface),
      commitBundle: (message, parts) => {
        if (message.id !== messageID || !parts.some((part) => part.id === textPartID)) {
          throw new Error(`Automation ${job.id} wake materialized identities outside fire ${fireID}`)
        }
        Database.use(db => assertAutomationWakeOwnerInTransaction(db, { automationID: job.id, fireID, runID, owner, sessionID: message.sessionID }))
      },
      preflightBundle: missionAdmission?.preflightBundle,
      ownerPreflight: (db) => {
        assertAutomationWakeOwnerInTransaction(db, { automationID: job.id, fireID, runID, owner, sessionID })
        missionAdmission?.ownerPreflight?.(db)
      },
      ownerLifecycle: missionAdmission?.ownerLifecycle,
      reason: {
        source: "scheduler.automation",
        jobID: job.id,
        jobName: job.name,
        fireID,
        scope,
        recurrence: job.recurrence,
      },
    }),
  )
  await receipt.activation
  const completion = await inactivityFence.runDelegated("Session owner reply completion", () => receipt.completion)
  assertWakeCompleted(completion, session)
  return receipt.sessionID
}

function assertAutomationWakeOwnerInTransaction(db: Database.TxOrDb, input: {
  automationID: string
  fireID: string
  runID: string
  owner: string
  sessionID: string
}): void {
  Database.requireActiveTransaction("assertAutomationWakeOwnerInTransaction")
  const lease = currentControlLeaseInTransaction(db, "automation", input.automationID)
  if (!lease || lease.owner_occurrence_id !== input.owner || lease.expires_at <= Date.now()) {
    throw new AutomationRunningConflictError({
      message: `Automation ${input.automationID} lost its lease before wake admission`,
      automationID: input.automationID,
    })
  }
  const persisted = db.select().from(AutomationRunTable).where(eq(AutomationRunTable.id, input.runID)).get()
  const definition = persisted
    ? db
        .select({ definitionID: AutomationTable.definition_id })
        .from(AutomationTable)
        .where(eq(AutomationTable.id, persisted.automation_revision_id))
        .get()
    : undefined
  if (definition?.definitionID !== input.automationID)
    throw new AutomationRunningConflictError({
      message: `Automation run ${input.runID} belongs to another definition`,
      automationID: input.automationID,
    })
  const run = persisted ? projectAutomationRunInTransaction(db, persisted) : undefined
  if (run) assertAutomationRunProjectOwner(db, run)
  if (!run || run.fire_id !== input.fireID || run.outcome !== "running" || run.session_id !== input.sessionID) {
    throw new AutomationRunningConflictError({
      message: `Automation run ${input.runID} lost ownership before wake admission`,
      automationID: input.automationID,
    })
  }
}

export function assertAutomationRunProjectOwner(
  db: Database.TxOrDb,
  run: AutomationRunRow,
  requireInstance = true,
): void {
  assertSchedulerProjectOwner(
    db,
    { occurrenceID: run.id, projectID: run.project_id, generation: run.target_project_generation },
    requireInstance,
  )
  if (run.session_id) {
    const session = db
      .select({ projectID: SessionTable.project_id })
      .from(SessionTable)
      .where(eq(SessionTable.id, run.session_id))
      .get()
    if (session && session.projectID !== run.project_id)
      throw new Error(`Automation Run ${run.id} Session has another Project owner`)
  }
}

export async function executeDelayedWake(
  job: AutomationRow,
  fireID: string,
  runID: string,
  owner: string,
  signal: AbortSignal,
  inactivityFence: SchedulerExecutionInactivityFence,
): Promise<{
  sessionID?: string
  taskID?: string
  wakeID?: string
  dispatchResult?: string
  dispatchError?: string
}> {
  if (!job.project_id) throw new Error(`Delayed session wake ${job.id} has no project owner`)
  const session = job.session_id
    ? await Session.assertLineageInProject({ sessionID: job.session_id, projectID: job.project_id })
    : undefined
  if (!session) throw new Error(`Delayed session wake ${job.id} has no Session target`)
  const { messageID } = automationWakeIdentity({ fireID, runID, sessionID: session.id })
  const existing = findExactAutomationWake({
    jobID: job.id,
    fireID,
    sessionID: session.id,
    messageID,
  })
  if (existing) return { sessionID: await resumeAutomationWake(existing, inactivityFence, runID, job.id, fireID, owner) }
  const project = Database.use((db) =>
    db.select({ worktree: ProjectTable.worktree }).from(ProjectTable).where(eq(ProjectTable.id, job.project_id!)).get(),
  )
  if (!project) throw new NotFoundError({ message: `Delayed wake project not found: ${job.project_id}` })
  const sessionID = await runInTargetProject({
    signal,
    directory: session.directory ?? project.worktree,
    fn: () => wakeSession(job, fireID, session.id, runID, owner, signal, inactivityFence),
  })
  return { sessionID }
}

export async function runInTargetProject<R>(input: {
  directory: string
  signal?: AbortSignal
  fn: () => R
}): Promise<Awaited<R>> {
  input.signal?.throwIfAborted()
  const current = ProjectInstanceContext.tryUse()
  if (current && Filesystem.resolve(current.directory) === Filesystem.resolve(input.directory)) {
    return await input.fn()
  }
  return await runWithInitializedIndependentProject(input)
}

function persistedSurface(value: string | null) {
  if (!value) return undefined
  return PanelSurface.parse(value)
}
