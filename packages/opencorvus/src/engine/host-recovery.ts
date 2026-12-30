import { projectControlReentry, runWithIndependentProjectIdentity } from "@/project/independent-project-identity"
import { projectExecution, sessionExecution } from "@/application/execution"
import {
  runWithInitializedIndependentProject,
  tryRunWithInitializedIndependentProject,
} from "@/project/independent-project-execution"
import { Instance } from "@/project/instance"
import { createInstanceState } from "@/project/instance-state"
import { Project } from "@/project/project"
import { EngineTaskTable } from "./engine.sql"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { pendingTaskStop } from "./task-scope"
import { findTask, listRecoverableTaskIDs } from "./store"
import { taskRootDirectory } from "./task-directory"
import { listGlobalMissionProcessRecoveryCandidates } from "@/mission/session"
import { recoverMissionProcessSession } from "@/mission/process-recovery"
import { currentMissionExecutionClosure, MissionExecutionClosingError, resumeMissionExecutionClosure } from "@/mission/execution-closure"
import { currentControlLease } from "./control-lease"
import { resumeMissionDeleteRetention } from "@/mission/retention"
import { currentMissionDeleteRetentionIntent } from "@/mission/retention-facts"
import { listPendingSchedulerProjectIDs } from "@/protocol/delivery"
import { drainSchedulerMessagesForProject } from "@/protocol/scheduler-message"
import { TaskControlDriver, type TaskControlScanResult } from "./task-control-driver"
import { Scheduler } from "@/scheduler"
import { EventService } from "@/scheduler/event-service"
import { unresolvedEventProjectIDs } from "@/scheduler/event-projection"
import { joinAll, mapBounded, settledWork } from "@/util/queue"
import { Database, and, asc, desc, eq, gt, isNotNull, isNull, ne } from "@/storage/db"
import {
  MessageTable,
  SessionInboxEventTable,
  SessionPromptOwnerTable,
  SessionTable,
  unfinishedLocalAssistantSql,
} from "@/session/session.sql"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { findStrandedAdmittedInputInTransaction, isStrandedDirectInputInTransaction } from "@/session/inbox-replay"
import { SessionInboxRunner } from "@/session/inbox-runner"
import { operatorInputStop } from "@/session/completed-reply"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionPromptState } from "@/session/prompt/state"
import { Session } from "@/session"
import { Question } from "@/question"
import { failedToolQuestions } from "@/question/publication"
import { terminalizeRecoveredIncompleteAssistant } from "@/session/interrupted-assistant-recovery"
import { PluginInitializationUnavailableError } from "@/config/candidate-error"
import { taskIDForSession } from "./task-session-lineage"
import { Log } from "@/util/log"

const log = Log.create({ service: "engine.host-recovery" })

const MISSION_RECOVERY_CONCURRENCY = 4
const MISSION_RECOVERY_PAGE_SIZE = MISSION_RECOVERY_CONCURRENCY
const MISSION_RECOVERY_DISCOVERY_PAGE_SIZE = 64
const MISSION_LIVENESS_RECHECK_MS = 1_000

type StartedTaskProjectRecoveryFailure = {
  directory: string
  error: string
}

export type StartedTaskProjectRecoveryResult = {
  attempted: number
  initialized: number
  missionAttempted: number
  missionWoken: number
  missionCompleted: number
  missionCoalesced: number
  missionDeferred: number
  failures: StartedTaskProjectRecoveryFailure[]
}

export function assertStartedTaskProjectRecoverySucceeded(
  result: StartedTaskProjectRecoveryResult,
): StartedTaskProjectRecoveryResult {
  if (result.failures.length === 0) return result
  throw new AggregateError(
    result.failures.map((failure) => new Error(`${failure.directory || "<unresolved>"}: ${failure.error}`)),
    `Failed to recover ${result.failures.length} started Task project(s)`,
  )
}

type StartedTaskDirectoryDiscovery = {
  directories: string[]
  failures: Array<StartedTaskProjectRecoveryFailure & { taskID: string }>
}

function discoverStartedTaskExecutionDirectories(input?: {
  scopeProjectWorktree?: string
}): StartedTaskDirectoryDiscovery {
  const directories: string[] = []
  const failures: StartedTaskDirectoryDiscovery["failures"] = []

  Database.readSnapshot(db => {
    const discover = (taskID: string) => {
      const task = findTask(taskID)
      if (!task) {
        failures.push({
          taskID,
          directory: "",
          error: `Started incomplete Task ${taskID} disappeared during host recovery discovery`,
        })
        return
      }
      const project = Project.get(task.project_id)
      if (!project) {
        failures.push({
          taskID,
          directory: "",
          error: `Started incomplete Task ${taskID} belongs to missing project ${task.project_id}`,
        })
        return
      }
      if (input?.scopeProjectWorktree && !Project.samePath(project.worktree, input.scopeProjectWorktree)) return
      try {
        const directory = taskRootDirectory(task)
        if (!directories.some((candidate) => Project.samePath(candidate, directory))) directories.push(directory)
      } catch (error) {
        failures.push({
          taskID,
          directory: project.worktree,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    const active = new Set(listRecoverableTaskIDs())
    for (const id of active) discover(id)
    const id = EngineTaskTable.id
    let after: string | undefined
    for (;;) {
      const cleanup = db.selectDistinct({ id }).from(ProtocolEventTable).innerJoin(EngineTaskTable, pendingTaskStop)
        .where(after === undefined ? undefined : gt(id, after)).orderBy(asc(id)).limit(128).all()
      for (const row of cleanup) if (!active.has(row.id)) discover(row.id)
      if (cleanup.length < 128) break
      after = cleanup.at(-1)!.id
    }
  })

  directories.sort((left, right) => left.localeCompare(right))
  return { directories, failures }
}

async function reconcileMissionRetention(sessionID: string): Promise<TaskControlScanResult | undefined> {
  const deleteIntent = currentMissionDeleteRetentionIntent(sessionID)
  if (deleteIntent) {
    try {
      await resumeMissionDeleteRetention({ sessionID, projectID: Instance.project.id })
    } catch (error) {
      if (MissionExecutionClosingError.isInstance(error)) {
        const ownerExpiresAt = currentControlLease("lifecycle", `mission:${sessionID}`)?.expires_at
        log.debug("mission delete retention deferred to live lifecycle owner", {
          sessionID,
          missionID: error.data.missionID,
          operationID: error.data.operationID,
          closureEventID: error.data.closureEventID,
        })
        return { activated: 0, ...(ownerExpiresAt !== undefined ? { wakeAt: ownerExpiresAt } : {}) }
      }
      throw error
    }
    return { activated: 0 }
  }
  const closure = currentMissionExecutionClosure(sessionID)
  if (closure?.state === "closing") {
    try {
      await resumeMissionExecutionClosure({ sessionID })
    } catch (error) {
      if (MissionExecutionClosingError.isInstance(error)) {
        const ownerExpiresAt = currentControlLease("lifecycle", `mission:${sessionID}`)?.expires_at
        log.debug("mission closure deferred to live lifecycle owner", {
          sessionID,
          missionID: error.data.missionID,
          operationID: error.data.operationID,
          closureEventID: error.data.closureEventID,
        })
        return { activated: 0, ...(ownerExpiresAt !== undefined ? { wakeAt: ownerExpiresAt } : {}) }
      }
      throw error
    }
    return { activated: 0 }
  }
  return closure?.state === "closed" ? { activated: 0 } : undefined
}

async function scanMissionExecution(sessionID: string): Promise<TaskControlScanResult> {
  const retention = await reconcileMissionRetention(sessionID)
  if (retention) return retention

  const recovered = await Database.runOutsideContext(() => Instance.tryProvideActive({
    directory: Instance.directory,
    fn: () => recoverMissionProcessSession(sessionID),
  }))
  if (!recovered) return { activated: 0 }
  if (recovered.status === "woken") {
    log.info("mission process recovery woken", {
      sessionID,
      occurrenceID: recovered.occurrenceID,
      wakeMessageID: recovered.wakeMessageID,
      attempt: recovered.attempt,
    })
    return { activated: 1 }
  }
  if (recovered.status === "owned" || recovered.status === "live") {
    log.debug("mission process recovery deferred to live owner", {
      sessionID,
      status: recovered.status,
    })
    return {
      activated: 0,
      ...(recovered.status === "owned" ? { wakeAt: recovered.ownerExpiresAt } : {}),
    }
  }
  if (recovered.status === "closure_settled") {
    log.info("mission process recovery closure settled", {
      sessionID,
      closureEventID: recovered.closureEventID,
    })
    return { activated: 0 }
  }
  return { activated: 0 }
}

const missionProjectReconciliationState = createInstanceState(
  () => {
    const directory = Instance.directory
    const projectID = Instance.project.id
    let heartbeatCursor: string | undefined
    return new TaskControlDriver({
      inputRevision: (sessionID) => {
        const message = Database.use((db) =>
          db
            .select({ id: MessageTable.id })
            .from(MessageTable)
            .where(eq(MessageTable.session_id, sessionID))
            .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
            .limit(1)
            .get(),
        )
        return `${message?.id ?? ""}:${currentMissionExecutionClosure(sessionID)?.eventID ?? ""}`
      },
      scan: (sessionID) => scanMissionExecution(sessionID),
      maximumConcurrentScans: MISSION_RECOVERY_CONCURRENCY,
      maximumPendingScans: MISSION_RECOVERY_CONCURRENCY,
      retireSettledEntries: true,
      liveTasks: () => {
        const page = listGlobalMissionProcessRecoveryCandidates({
          scopeProjectID: projectID,
          directory,
          afterSessionID: heartbeatCursor,
          limit: MISSION_RECOVERY_PAGE_SIZE,
        })
        const hasMore = page.length === MISSION_RECOVERY_PAGE_SIZE
        const nextCursor = hasMore ? page.at(-1)?.sessionID : undefined
        return {
          taskIDs: page.map((candidate) => candidate.sessionID),
          hasMore,
          commit() {
            heartbeatCursor = nextCursor
          },
        }
      },
      heartbeatMilliseconds: MISSION_LIVENESS_RECHECK_MS,
      minimumWakeDelayMilliseconds: 25,
      maximumWakeDelayMilliseconds: MISSION_LIVENESS_RECHECK_MS,
      reenter: projectControlReentry(directory),
    })
  },
  async (driver) => driver.dispose(),
  "mission-project-reconciliation-driver",
)

export function initializeMissionProjectReconciliation(): void {
  missionProjectReconciliationState()
}

async function requestMissionProjectReconciliation(input: {
  projectID: string
  directory: string
  failures: StartedTaskProjectRecoveryFailure[]
}): Promise<{ attempted: number; woken: number; completed: number; coalesced: number; deferred: number }> {
  const driver = missionProjectReconciliationState()
  let attempted = 0
  let woken = 0
  let completed = 0
  let coalesced = 0
  let deferred = 0
  let afterSessionID: string | undefined
  function* candidates() {
    while (true) {
      const page = listGlobalMissionProcessRecoveryCandidates({
        scopeProjectID: input.projectID,
        directory: input.directory,
        afterSessionID,
        limit: MISSION_RECOVERY_PAGE_SIZE,
      })
      if (page.length === 0) break
      afterSessionID = page.at(-1)!.sessionID
      yield* page
    }
  }
  await settledWork({
    concurrency: MISSION_RECOVERY_CONCURRENCY,
    items: candidates(),
    run: async (candidate) => {
      attempted += 1
      try {
        const admission = await driver.requestWithAdmission(candidate.sessionID, { propagateFailure: true })
        if (admission.status === "coalesced") coalesced += 1
        const activated = admission.status === "admitted" ? admission.activated : 0
        woken += activated
        // Completion is derived from the exact candidate, not from its
        // position in a page after independently completing siblings vanish.
        const current = listGlobalMissionProcessRecoveryCandidates({
          scopeProjectID: input.projectID,
          directory: input.directory,
          sessionID: candidate.sessionID,
          limit: 1,
        })
        if (current.length === 0) completed += 1
        else deferred += 1
      } catch (error) {
        input.failures.push({
          directory: input.directory,
          error: `Mission Session ${candidate.sessionID}: ${error instanceof Error ? error.message : String(error)}`,
        })
      }
    },
  })
  return { attempted, woken, completed, coalesced, deferred }
}

export async function recoverStartedTaskProjects(input: {
  directories: string[]
  initializeProject: (directory: string) => Promise<void>
}): Promise<StartedTaskProjectRecoveryResult> {
  const outcomes = await mapBounded(
    input.directories, MISSION_RECOVERY_CONCURRENCY, async (directory) => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          await input.initializeProject(directory)
          return { initialized: true as const, directory }
        } catch (error) {
          if (attempt === 0 && PluginInitializationUnavailableError.isInstance(error)) {
            log.warn("retrying project recovery after transient plugin initialization timeout", {
              directory,
              error: error.data.message,
            })
            continue
          }
          return {
            initialized: false as const,
            directory,
            error: error instanceof Error ? error.message : String(error),
          }
        }
      }
      return {
        initialized: false as const,
        directory,
        error: "Project recovery failed",
      }
    },
  )
  return {
    attempted: input.directories.length,
    initialized: outcomes.filter((outcome) => outcome.initialized).length,
    missionAttempted: 0,
    missionWoken: 0,
    missionCompleted: 0,
    missionCoalesced: 0,
    missionDeferred: 0,
    failures: outcomes.flatMap((outcome) =>
      outcome.initialized ? [] : [{ directory: outcome.directory, error: outcome.error }],
    ),
  }
}

function* unresolvedEventProjects(scopeProjectWorktree?: string) {
  for (const id of unresolvedEventProjectIDs()) {
    const project = Project.get(id)
    if (project && (!scopeProjectWorktree || Project.samePath(project.worktree, scopeProjectWorktree))) yield project
  }
}

// A Project-local timer dies with its Instance. Revisit durable heads even
// when there is no Task, Mission or scheduler inbox keeping that Instance hot.
export function initializeEventProjectRecovery(scopeProjectWorktree?: string, runAtStart = true) {
  Scheduler.register({
    id: "event-project-recovery:" + (scopeProjectWorktree ?? "*"),
    interval: MISSION_LIVENESS_RECHECK_MS,
    runAtStart,
    async run(signal) {
      const failures: unknown[] = []
      await settledWork({
        items: unresolvedEventProjects(scopeProjectWorktree),
        concurrency: MISSION_RECOVERY_CONCURRENCY,
        signal,
        run: async project => {
          const outcome = await tryRunWithInitializedIndependentProject({
            directory: project.worktree,
            signal,
            fn: async () => {
              signal.throwIfAborted()
              if (Instance.project.id !== project.id) throw new Error("Event recovery Project changed: " + project.id)
              EventService.recoverProjectFires()
            },
          })
          if (!outcome.admitted) return
        },
        onSettled(result) {
          if (result.status === "rejected") failures.push(result.reason)
        },
      })
      if (failures.length) throw new AggregateError(failures, "Event Project rediscovery failed")
    },
  })
}

export async function recoverStartedTaskExecutions(input?: {
  scopeProjectWorktree?: string
}): Promise<StartedTaskProjectRecoveryResult> {
  // Accepted stops and retention are cleanup, even when execution-model
  // admission is unavailable. Re-discover execution from their settled facts.
  const stopRecovery = await settleInterruptedExecutionStops(input)
  const discovery = discoverStartedTaskExecutionDirectories(input)
  const directories = [...discovery.directories]
  initializeEventProjectRecovery(input?.scopeProjectWorktree, false)
  for (const project of unresolvedEventProjects(input?.scopeProjectWorktree)) {
    if (!directories.some(directory => Project.samePath(directory, project.worktree))) directories.push(project.worktree)
  }
  let schedulerProjectCursor: string | undefined
  while (true) {
    const projectIDs = listPendingSchedulerProjectIDs({
      afterProjectID: schedulerProjectCursor,
      limit: MISSION_RECOVERY_DISCOVERY_PAGE_SIZE,
    })
    if (projectIDs.length === 0) break
    for (const projectID of projectIDs) {
      const project = Project.get(projectID)
      if (!project) continue
      if (input?.scopeProjectWorktree && !Project.samePath(project.worktree, input.scopeProjectWorktree)) continue
      if (!directories.some((directory) => Project.samePath(directory, project.worktree)))
        directories.push(project.worktree)
    }
    schedulerProjectCursor = projectIDs.at(-1)
  }
  let missionDiscoveryCursor: string | undefined
  while (true) {
    const page = listGlobalMissionProcessRecoveryCandidates({
      afterSessionID: missionDiscoveryCursor,
      limit: MISSION_RECOVERY_DISCOVERY_PAGE_SIZE,
    })
    if (page.length === 0) break
    for (const candidate of page) {
      if (
        projectInRecoveryScope(candidate.projectID, input?.scopeProjectWorktree) &&
        !directories.some((directory) => Project.samePath(directory, candidate.directory))
      ) {
        directories.push(candidate.directory)
      }
    }
    missionDiscoveryCursor = page.at(-1)!.sessionID
  }
  const standalone = discoverInterruptedStandaloneSessions(input?.scopeProjectWorktree)
  for (const session of standalone) {
    if (!directories.some(directory => Project.samePath(directory, session.directory))) directories.push(session.directory)
  }
  const unreconciledSubagents = (
    await sessionExecution.get().listUnreconciledSettledBackgroundSubagents()
  ).filter((candidate) => projectInRecoveryScope(candidate.projectID, input?.scopeProjectWorktree))
  for (const candidate of unreconciledSubagents) {
    if (!directories.some(directory => Project.samePath(directory, candidate.directory))) directories.push(candidate.directory)
  }
  directories.sort((left, right) => left.localeCompare(right))
  let missionWoken = 0
  let missionCompleted = stopRecovery.missionCompleted
  let missionAttempted = stopRecovery.missionAttempted
  let missionCoalesced = 0
  let missionDeferred = 0
  const missionFailures: StartedTaskProjectRecoveryFailure[] = []
  const result = await recoverStartedTaskProjects({
    directories,
    initializeProject: (directory) =>
      runWithInitializedIndependentProject({
        directory,
        fn: async () => {
          const projectID = Instance.project.id
          EventService.recoverProjectFires()
          await joinAll([
            requestMissionProjectReconciliation({ projectID, directory, failures: missionFailures }).then((mission) => {
              missionAttempted += mission.attempted
              missionWoken += mission.woken
              missionCompleted += mission.completed
              missionCoalesced += mission.coalesced
              missionDeferred += mission.deferred
            }),
            reconcileInterruptedStandaloneSessions(standalone.filter(session =>
              session.projectID === projectID && Project.samePath(session.directory, directory),
            ), missionFailures).then(async () => {
              await Question.recoverToolQuestions()
              await sessionExecution.get().reconcileProjectSettledBackgroundSubagents(projectID)
            }),
            drainSchedulerMessagesForProject(),
          ])
        },
      }),
  })
  // Reconcile any cross-directory (e.g. worktree-isolated) background subagent
  // settlements whose child session was terminalized above while the parent's
  // project directory was not yet initialized during the first pass.
  const newlySettledSubagents = (
    await sessionExecution.get().listUnreconciledSettledBackgroundSubagents()
  ).filter((candidate) => projectInRecoveryScope(candidate.projectID, input?.scopeProjectWorktree))
  const parentWakeDirectories: string[] = []
  for (const candidate of newlySettledSubagents) {
    if (!parentWakeDirectories.some((directory) => Project.samePath(directory, candidate.directory))) {
      parentWakeDirectories.push(candidate.directory)
    }
  }
  parentWakeDirectories.sort((left, right) => left.localeCompare(right))
  if (parentWakeDirectories.length > 0) {
    await recoverStartedTaskProjects({
      directories: parentWakeDirectories,
      initializeProject: (directory) =>
        runWithInitializedIndependentProject({
          directory,
          fn: () => sessionExecution.get().reconcileProjectSettledBackgroundSubagents(Instance.project.id),
        }),
    })
  }
  reclaimDeadStandbyPromptOwners(input?.scopeProjectWorktree)
  return {
    attempted: result.attempted + discovery.failures.length,
    initialized: result.initialized,
    missionAttempted,
    missionWoken,
    missionCompleted,
    missionCoalesced,
    missionDeferred,
    failures: [
      ...stopRecovery.failures,
      ...discovery.failures.map(({ directory, error }) => ({ directory, error })),
      ...missionFailures,
      ...result.failures,
    ],
  }
}

async function settleInterruptedExecutionStops(input?: { scopeProjectWorktree?: string }): Promise<{
  failures: StartedTaskProjectRecoveryFailure[]
  missionAttempted: number
  missionCompleted: number
}> {
  const directories = [...discoverStartedTaskExecutionDirectories(input).directories]
  let afterSessionID: string | undefined
  while (true) {
    const page = listGlobalMissionProcessRecoveryCandidates({ afterSessionID, limit: MISSION_RECOVERY_DISCOVERY_PAGE_SIZE })
    if (page.length === 0) break
    for (const candidate of page) {
      if (!projectInRecoveryScope(candidate.projectID, input?.scopeProjectWorktree)) continue
      if (!directories.some(directory => Project.samePath(directory, candidate.directory))) directories.push(candidate.directory)
    }
    afterSessionID = page.at(-1)!.sessionID
  }
  const result = { failures: [] as StartedTaskProjectRecoveryFailure[], missionAttempted: 0, missionCompleted: 0 }
  const { EngineService } = await import("@/task-api")
  await Promise.all(directories.map(async directory => {
    try {
      await runWithIndependentProjectIdentity({ directory, fn: async () => {
        await projectExecution.get().cleanup()
        const cancellations = await EngineService.reconcilePendingTaskCancellations()
        for (const failure of cancellations.failures) {
          result.failures.push({
            directory,
            error: `Task ${failure.taskID} stop ${failure.requestEventID}: ${failure.error}`,
          })
        }
        const projectID = Instance.project.id
        let cursor: string | undefined
        while (true) {
          const page = listGlobalMissionProcessRecoveryCandidates({ scopeProjectID: projectID, directory, afterSessionID: cursor, limit: MISSION_RECOVERY_PAGE_SIZE })
          if (page.length === 0) break
          cursor = page.at(-1)!.sessionID
          await settledWork({ concurrency: MISSION_RECOVERY_CONCURRENCY, items: page, run: async candidate => {
            try {
              if (!await reconcileMissionRetention(candidate.sessionID)) return
              result.missionAttempted += 1
              if (listGlobalMissionProcessRecoveryCandidates({ scopeProjectID: projectID, directory, sessionID: candidate.sessionID, limit: 1 }).length === 0)
                result.missionCompleted += 1
            } catch (error) {
              result.missionAttempted += 1
              result.failures.push({ directory, error: `Mission Session ${candidate.sessionID}: ${error instanceof Error ? error.message : String(error)}` })
            }
          } })
        }
      } })
    } catch (error) {
      result.failures.push({ directory, error: error instanceof Error ? error.message : String(error) })
    }
  }))
  return result
}

type InterruptedSession = {
  projectID: string
  sessionID: string
  directory: string
  messages: { messageID: string; completedAt: number }[]
  questions: Question.Request[]
  strandedInboxMessageID?: string
  strandedDirectInputMessageID?: string
}

function projectInRecoveryScope(projectID: string, worktree?: string) {
  const project = Project.get(projectID)
  return Boolean(project && (!worktree || Project.samePath(project.worktree, worktree)))
}

/** Freeze the frontier before initializing projects or starting competing wakes. */
function discoverInterruptedStandaloneSessions(scopeProjectWorktree?: string) {
  return Database.readSnapshot(db => {
    const sessions = new Map<string, InterruptedSession>()
    function include(row: Pick<InterruptedSession, "projectID" | "sessionID" | "directory">) {
      const existing = sessions.get(row.sessionID)
      if (existing) return existing
      if (!projectInRecoveryScope(row.projectID, scopeProjectWorktree)) return
      if (taskIDForSession(row.sessionID)) return
      const session: InterruptedSession = { ...row, messages: [], questions: [] }
      sessions.set(row.sessionID, session)
      return session
    }
    const completedAt = Date.now()
    const unfinished = db.select({
      projectID: SessionTable.project_id, sessionID: SessionTable.id, directory: SessionTable.directory,
      messageID: MessageTable.id,
    }).from(MessageTable)
      .innerJoin(SessionTable, eq(SessionTable.id, MessageTable.session_id))
      .where(and(unfinishedLocalAssistantSql(), sessionNotDeletedSql(SessionTable.id), ne(SessionTable.kind, "mission")))
      .orderBy(desc(MessageTable.time_created), desc(MessageTable.id)).all()
    for (const { messageID, ...row } of unfinished) include(row)?.messages.push({ messageID, completedAt })
    for (const { request, kind, ...row } of failedToolQuestions(db)) {
      if (kind !== "mission") include(row)?.questions.push(request)
    }
    const admittedSessions = db
      .selectDistinct({
        projectID: SessionTable.project_id,
        sessionID: SessionTable.id,
        directory: SessionTable.directory,
      })
      .from(SessionInboxEventTable)
      .innerJoin(SessionTable, eq(SessionTable.id, SessionInboxEventTable.session_id))
      .where(
        and(
          eq(SessionInboxEventTable.kind, "admitted"),
          sessionNotDeletedSql(SessionTable.id),
          ne(SessionTable.kind, "mission"),
        ),
      )
      .all()
    for (const row of admittedSessions) {
      const stranded = findStrandedAdmittedInputInTransaction(db, row.sessionID)
      if (!stranded) continue
      const entry = include(row)
      if (entry) entry.strandedInboxMessageID = stranded.messageID
    }
    const ownedDirectInputs = db
      .select({
        projectID: SessionTable.project_id,
        sessionID: SessionTable.id,
        directory: SessionTable.directory,
        activeInputMessageID: SessionPromptOwnerTable.active_input_message_id,
      })
      .from(SessionPromptOwnerTable)
      .innerJoin(SessionTable, eq(SessionTable.id, SessionPromptOwnerTable.session_id))
      .where(
        and(
          isNotNull(SessionPromptOwnerTable.active_input_message_id),
          sessionNotDeletedSql(SessionTable.id),
          isNull(SessionTable.time_archived),
          ne(SessionTable.kind, "mission"),
        ),
      )
      .all()
    for (const row of ownedDirectInputs) {
      const messageID = row.activeInputMessageID
      if (!messageID) continue
      if (!isStrandedDirectInputInTransaction(db, row.sessionID, messageID)) continue
      const entry = include(row)
      if (entry && !entry.strandedInboxMessageID) {
        entry.strandedDirectInputMessageID = messageID
      }
    }
    return [...sessions.values()]
  })
}

function reclaimDeadStandbyPromptOwners(scopeProjectWorktree?: string): void {
  const BATCH_LIMIT = 128
  let afterSessionID = ""
  while (true) {
    const candidates = Database.readSnapshot((db) =>
      db
        .select({
          sessionID: SessionPromptOwnerTable.session_id,
          projectID: SessionTable.project_id,
        })
        .from(SessionPromptOwnerTable)
        .leftJoin(SessionTable, eq(SessionTable.id, SessionPromptOwnerTable.session_id))
        .where(
          and(
            isNull(SessionPromptOwnerTable.active_input_message_id),
            afterSessionID ? gt(SessionPromptOwnerTable.session_id, afterSessionID) : undefined,
          ),
        )
        .orderBy(asc(SessionPromptOwnerTable.session_id))
        .limit(BATCH_LIMIT)
        .all(),
    )
    if (candidates.length === 0) break
    afterSessionID = candidates.at(-1)!.sessionID
    for (const candidate of candidates) {
      if (candidate.projectID && !projectInRecoveryScope(candidate.projectID, scopeProjectWorktree)) continue
      const observed = SessionPromptOwner.observeCurrent(candidate.sessionID)
      if (!observed || observed.observation !== "dead_or_reused") continue
      Database.immediateTransaction((db) => {
        const current = SessionPromptOwner.currentInTransaction(db, candidate.sessionID)
        if (!current) return
        SessionPromptOwner.releaseDeadStandbyOrSettledInTransaction(db, current, observed)
      })
    }
    if (candidates.length < BATCH_LIMIT) break
  }
}

async function reconcileInterruptedStandaloneSessions(sessions: InterruptedSession[], failures: StartedTaskProjectRecoveryFailure[]) {
  for (const { sessionID, directory, messages, questions, strandedInboxMessageID, strandedDirectInputMessageID } of sessions) {
    const changed = new Error(`Session ${sessionID} recovery frontier changed`)
    try {
      const observed = SessionPromptOwner.observeCurrent(sessionID)
      if (observed && observed.observation !== "dead_or_reused") continue
      if (messages.length > 0 || questions.length > 0) {
        // start() acquires SessionPromptOwner in an immediate transaction. Its
        // preflight runs before takeover and the local owner protects tool writes.
        let generation: string | undefined
        const owner = SessionPromptState.withPromptOwnerCapture(sessionID,
          (_owner, _started, id) => { generation = id },
          () => SessionPromptState.start(sessionID, directory),
          db => {
            const prior = SessionPromptOwner.currentInTransaction(db, sessionID)
            const ids = SessionPromptOwner.unfinishedAssistantMessageIDs(sessionID)
            if (!SessionPromptOwner.sameAuthority(prior, observed?.authority) || taskIDForSession(sessionID) ||
              ids.length !== messages.length || ids.some((id, index) => messages[index]?.messageID !== id)) throw changed
          },
        )
        if (!owner) continue
        try {
          if (!generation) throw new SessionPromptOwner.GenerationLostError(sessionID)
          const recoveryGeneration = generation
          await Session.processorWrites(sessionID, owner)(async () => {
            for (const request of questions) {
              owner.throwIfAborted()
              await Question.abandon({ request, error: new Error("Question tool failed before restart") })
            }
            await terminalizeRecoveredIncompleteAssistant(sessionID, owner, messages, db => {
              SessionPromptOwner.requireGenerationInTransaction(db, sessionID, recoveryGeneration)
            })
          })
        } finally {
          await SessionPromptState.finish(sessionID, owner, directory)
        }
      }
      if (strandedInboxMessageID && !operatorInputStop(sessionID, strandedInboxMessageID)) {
        SessionInboxRunner.recoverStrandedAdmittedInput({
          sessionID,
          directory,
          messageID: strandedInboxMessageID,
        })
      } else if (
        strandedDirectInputMessageID &&
        observed?.observation === "dead_or_reused" &&
        !operatorInputStop(sessionID, strandedDirectInputMessageID)
      ) {
        SessionInboxRunner.recoverStrandedDirectInput({
          sessionID,
          directory,
          messageID: strandedDirectInputMessageID,
          expectedAuthority: observed.authority,
        })
      }
    } catch (error) {
      if (error === changed) continue
      failures.push({
        directory,
        error: `Standalone Session ${sessionID}: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  }
}
