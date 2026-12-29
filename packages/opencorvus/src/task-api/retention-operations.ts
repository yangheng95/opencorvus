import {
  appendTaskDeletedBoundaryInTransaction,
  appendSessionDeletedBoundaryInTransaction,
  publishSessionDeletionInTransaction,
  assertTasksRemainIdle,
  taskCleanupTarget,
  settleTaskCleanupOwners,
  removeTombstonedTaskProjections,
  RETAINED_SESSION_DELETION_MAX_TERMINAL_ROUNDS,
  RETAINED_SESSION_DELETION_RETRY_INTERVAL_MS,
  physicalTaskCancellationOrigin,
} from "./retention-boundaries"
import { setTimeout as sleep } from "node:timers/promises"
import { joinAll } from "@/util/queue"
import { Bus } from "@/bus"
import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"
import {
  deadLetterSchedulerTaskDeliveriesInTransaction,
  deadLetterSchedulerSourceDeliveriesInTransaction,
  deadLetterSchedulerSessionDeliveriesInTransaction,
} from "@/protocol/delivery"
import { Instance } from "@/project/instance"
import { inboxRows } from "@/memory/project/inbox"
import { Worktree } from "@/worktree"
import { Session } from "@/session"
import { assertArchiveTarget } from "@/session/archive-target"
import { SessionTable } from "@/session/session.sql"
import {
  assertSessionDeletionPromptOwnersSettledInTransaction,
  cleanupSessionWorktrees,
  sessionDeletionRetainedWorktrees,
  sessionDeletionWorktrees,
  resumeSessionDeletionCleanup,
  type SessionDeletionCleanupManifest,
  type SessionDeletionCleanupResidue,
  SessionDeletionRuntimeNotSettledError,
} from "@/session/deletion-cleanup"
import { rightSidebarConversationExperience } from "@/chat/identity"
import { missionTaskConditions } from "@/engine/task-scope"
import { Database, NotFoundError, and, eq, inArray, or } from "@/storage/db"
import { MissionSessionAuthorityError } from "@/mission/public-session-authority"
import { EngineTaskTable } from "@/engine/engine.sql"
import { assertBuildObservationCleanupsCompleteInTransaction, BuildObservationCleanupPendingError } from "@/engine/build-observation-cleanup"
import { setEngineTaskArchived } from "@/engine/task"
import { Event } from "@/engine/model"
import { assertTaskProjectBinding, requireTaskInCurrentProject } from "@/engine/task-project-read"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionPromptState } from "@/session/prompt/state"
import { taskDeletedInTransaction } from "@/engine/store"
import {
  SessionDeleteResult,
  SessionDeletionInProgressError,
  TaskBoundSessionDeletionError,
  type DestructiveTaskOptions,
  type CancelTaskOptions,
} from "./contracts"
import { awaitTaskRootIngressSettled, settleTaskSessionWork, CANCEL_INGRESS_SETTLE_INACTIVITY_MS } from "./cancellation"

function countRetainedProjectMemoryEntries(db: Database.TxOrDb, projectID: string, sessionIDs: readonly string[]) {
  const ids = new Set(sessionIDs)
  return inboxRows(db, projectID).filter(({ entry, unresolved }) => unresolved && (
    (entry.ownerKind === "conversation" && ids.has(entry.ownerID)) ||
    (entry.sessionID !== undefined && ids.has(entry.sessionID))
  )).length
}

export function tombstonedSessionResult(
  sessionID: string,
  projectID: string,
  sessionIDs: readonly string[],
  residue: SessionDeletionCleanupResidue[],
) {
  return SessionDeleteResult.parse({
    ok: true,
    status: "tombstoned",
    sessionID,
    sessionHistoryRetained: true,
    authorizationAuditRetained: true,
    retainedProjectMemoryEntries: Database.readSnapshot(db => countRetainedProjectMemoryEntries(db, projectID, sessionIDs)),
    residue,
  })
}

export function physicalSessionDeletionResult(
  manifest: SessionDeletionCleanupManifest,
  residue: SessionDeletionCleanupResidue[],
) {
  const { projectID, sessionIDs, targets } = manifest
  return Database.readSnapshot(db => {
    const retainedWorktrees = sessionDeletionRetainedWorktrees(
      db,
      projectID,
      targets.map(target => target.directory),
      targets.flatMap(target => target.worktree ? [target.worktree.directory] : []),
    )
    return SessionDeleteResult.parse({
      ok: true,
      status: residue.length > 0 ? "physically_deleted_with_residue" : "physically_deleted",
      sessionID: manifest.rootSessionID,
      sessionHistoryRetained: false,
      authorizationAuditRetained: true,
      retainedProjectMemoryEntries: countRetainedProjectMemoryEntries(db, projectID, sessionIDs),
      cleanupOperationID: manifest.operationID,
      residue,
      ...(retainedWorktrees.length > 0 ? { retainedWorktrees } : {}),
    })
  })
}

export function createRetentionOperations(cancelTask: (taskID: string, options: CancelTaskOptions) => Promise<boolean>) {
  function deletionSessionIDsForTreesInTransaction(
    db: Database.TxOrDb,
    input: { rootSessionIDs: readonly string[]; projectID: string; includeDeletedRoot?: boolean },
  ): string[] {
    const merged: string[] = []
    const seen = new Set<string>()
    for (const rootSessionID of input.rootSessionIDs) {
      if (!rootSessionID || seen.has(rootSessionID)) continue
      for (const id of Session.treeInProjectInTransaction(db, {
        sessionID: rootSessionID,
        projectID: input.projectID,
        includeDeletedRoot: input.includeDeletedRoot,
      })) {
        if (seen.has(id)) continue
        seen.add(id)
        merged.push(id)
      }
    }
    return merged
  }

  function assertDeletionTree(
    db: Database.TxOrDb,
    sessionID: string,
    projectID: string,
    ids: readonly string[],
    extraRootSessionIDs: readonly string[] = [],
  ) {
    const terminal = deletionSessionIDsForTreesInTransaction(db, {
      rootSessionIDs: [sessionID, ...extraRootSessionIDs],
      projectID,
    })
    const settled = new Set(ids)
    if (terminal.length !== settled.size || terminal.some(id => !settled.has(id))) {
      throw new SessionDeletionRuntimeNotSettledError(`Session tree ${sessionID} changed before retained deletion committed`)
    }
  }

  function settleDeletionDeliveries(db: Database.TxOrDb, taskID: string, sessionIDs: string[]) {
  deadLetterSchedulerSessionDeliveriesInTransaction(db, {
    sessionIDs,
    errorName: "SchedulerRecipientDeletedError",
    message: `Recipient Session tree for tombstoned Task ${taskID} was tombstoned.`,
  })
  deadLetterSchedulerTaskDeliveriesInTransaction(db, {
    taskIDs: [taskID],
    errorName: "SchedulerRecipientDeletedError",
    message: `Recipient Task ${taskID} was tombstoned.`,
  })
  deadLetterSchedulerSourceDeliveriesInTransaction(db, {
    sessionIDs,
    errorName: "SchedulerSourceDeletedError",
    message: `Source Session tree for tombstoned Task ${taskID} no longer admits scheduler work.`,
  })
  }

  async function deleteTask(taskID: string, options?: DestructiveTaskOptions & { expectedArchivedAt?: number }) {
    const deleted = Database.use((db) => {
      const row = db.select().from(EngineTaskTable).where(eq(EngineTaskTable.id, taskID)).get()
      return row && taskDeletedInTransaction(db, taskID) ? row : undefined
    })
    if (deleted) {
      assertTaskProjectBinding(deleted, options?.projectID)
      // Reconcile any historical task-only deletion whose owned session tree was not yet retired.
      if (deleted.session_id) {
        Database.immediateTransaction((db) => {
          const ids = Session.treeInProjectInTransaction(db, {
            sessionID: deleted.session_id!, projectID: deleted.project_id, includeDeletedRoot: true,
          })
          settleDeletionDeliveries(db, deleted.id, ids)
          for (const id of ids) appendSessionDeletedBoundaryInTransaction(db, id)
        })
      }
      // The tombstone is the durable owner. A prior post-commit filesystem
      // failure must converge when the operator repeats the same deletion.
      await removeTombstonedTaskProjections([taskCleanupTarget(deleted)])
      return true
    }
    let task = requireTaskInCurrentProject(taskID, options?.projectID)
    assertArchiveTarget(options?.expectedArchivedAt, task.time_archived)
    if (!task.session_id) throw new Error(`Task ${taskID} has no root Session`)
    const executionCancellationOrigin = physicalTaskCancellationOrigin({
      origin: options?.origin,
      defaultSource: "task.delete",
      defaultSurface: "task-api",
      defaultReason: "task deleted",
      taskID,
    })
    const destructiveScope = SessionPromptState.beginRootSessionDestructiveScope(
      task.session_id,
      executionCancellationOrigin,
    )
    try {
      // Ingress facts are immutable: explicit Task deletion cascades them, and
      // ordinary wave stops never rewrite or delete accepted history.
      if (task.activity_status === "running" || task.stopping) {
        if (!options?.origin) {
          throw new Error(`deleteTask requires cancellation origin while task ${taskID} is running.`)
        }
        await cancelTask(taskID, { ...options, origin: options.origin })
        task = requireTaskInCurrentProject(taskID, options.projectID)
      }
      await awaitTaskRootIngressSettled(task, options?.ingressSettleInactivityMs ?? CANCEL_INGRESS_SETTLE_INACTIVITY_MS)
      const settledSessionIDs = await settleTaskSessionWork(
        task,
        {
          reason: "task deleted",
          handle: "EngineService.deleteTask",
          origin: executionCancellationOrigin,
        },
        options,
      )
      SessionPromptOwner.settleForDeletion(settledSessionIDs)
      await Worktree.releaseManagedWorktreeTaskOwners(task.id)
      const deadline = Date.now() + (options?.ingressSettleInactivityMs ?? CANCEL_INGRESS_SETTLE_INACTIVITY_MS)
      const { pauseContinuousGoalForArchive } = await import("@/continuous-goal/store")
      for (let round = 1; ; round++) {
        const cleanupTarget = taskCleanupTarget(task)
        await settleTaskCleanupOwners([cleanupTarget])
        if (options?.projectDeletionAdmission) return true
        try {
          Database.immediateTransaction((db) => {
            if (taskDeletedInTransaction(db, task.id)) return
            const live = db.select({ archived: EngineTaskTable.time_archived }).from(EngineTaskTable)
              .where(eq(EngineTaskTable.id, task.id)).get()
            assertArchiveTarget(options?.expectedArchivedAt, live?.archived)
            assertDeletionTree(db, task.session_id!, task.project_id, settledSessionIDs)
            assertSessionDeletionPromptOwnersSettledInTransaction(db, settledSessionIDs)
            assertTasksRemainIdle(db, [task])
            assertBuildObservationCleanupsCompleteInTransaction(db, [task.id])
            settleDeletionDeliveries(db, task.id, settledSessionIDs)
            pauseContinuousGoalForArchive({ taskID: task.id })
            appendTaskDeletedBoundaryInTransaction(db, task)
            const rootRow = db.select().from(SessionTable).where(eq(SessionTable.id, task.session_id!)).get()
            const rootPublication = rootRow ? publishSessionDeletionInTransaction(db, Session.fromRow(rootRow)) : undefined
            for (const id of settledSessionIDs) {
              appendSessionDeletedBoundaryInTransaction(
                db,
                id,
                id === task.session_id ? rootPublication?.occurrenceID : undefined,
              )
            }
          })
        } catch (error) {
          if (!(error instanceof BuildObservationCleanupPendingError) ||
              Date.now() >= deadline || round >= RETAINED_SESSION_DELETION_MAX_TERMINAL_ROUNDS) throw error
          await sleep(Math.min(RETAINED_SESSION_DELETION_RETRY_INTERVAL_MS, Math.max(1, deadline - Date.now())))
          continue
        }
        await removeTombstonedTaskProjections([cleanupTarget])
        break
      }
      return true
    } finally {
      destructiveScope.close()
    }
  }

  async function setTaskArchived(taskID: string, archived: boolean, options?: DestructiveTaskOptions) {
    let task = requireTaskInCurrentProject(taskID, options?.projectID)
    if ((task.time_archived !== null) === archived) return true
    let publication: Bus.Publication | undefined
    if (archived) {
      if (!task.session_id) throw new Error(`Task ${taskID} has no root Session`)
      const executionCancellationOrigin = physicalTaskCancellationOrigin({
        origin: options?.origin,
        defaultSource: "task.archive",
        defaultSurface: "task-api",
        defaultReason: "task archived",
        taskID,
      })
      const destructiveScope = SessionPromptState.beginRootSessionDestructiveScope(
        task.session_id,
        executionCancellationOrigin,
      )
      try {
        // Ingress facts are immutable: explicit Task archive settles any live wave
        // without rewriting accepted history.
        if (task.activity_status === "running" || task.stopping) {
          if (!options?.origin) {
            throw new Error(`setTaskArchived requires cancellation origin while task ${taskID} is running.`)
          }
          await cancelTask(taskID, { ...options, origin: options.origin })
          task = requireTaskInCurrentProject(taskID, options?.projectID)
        }
        await awaitTaskRootIngressSettled(
          task,
          options?.ingressSettleInactivityMs ?? CANCEL_INGRESS_SETTLE_INACTIVITY_MS,
        )
        const settledSessionIDs = await settleTaskSessionWork(
          task,
          {
            reason: "task archived",
            handle: "EngineService.setTaskArchived",
            origin: executionCancellationOrigin,
          },
          options,
        )
        const runtimeOwners = Database.use((db) =>
          settledSessionIDs.length
            ? db
                .select({ id: SessionTable.id, directory: SessionTable.directory })
                .from(SessionTable)
                .where(inArray(SessionTable.id, settledSessionIDs))
                .all()
            : [],
        )
        const { retireSessionExecutionRuntimes } = await import("@/session/runtime-retirement")
        await retireSessionExecutionRuntimes(runtimeOwners, {
          reason: "task archived",
          cancellation: executionCancellationOrigin,
        })
        await Worktree.releaseManagedWorktreeTaskOwners(task.id)
        const timeUpdated = Date.now()
        const { pauseContinuousGoalForArchive } = await import("@/continuous-goal/store")
        Database.immediateTransaction((db) => {
          requireTaskInCurrentProject(taskID, options?.projectID ?? task.project_id)
          assertTasksRemainIdle(db, [task], "Task archive")
          pauseContinuousGoalForArchive({ taskID })
          setEngineTaskArchived(db, {
            taskID,
            timeArchived: timeUpdated,
            timeUpdated,
          })
          publication = Bus.publishOwnedInTransaction(Event.TaskUpdated, {
            taskID,
            summary: "Task archived",
            archiveUpdated: true,
          })
        })
      } finally {
        destructiveScope.close()
      }
    } else {
      const timeUpdated = Date.now()
      Database.immediateTransaction((db) => {
        requireTaskInCurrentProject(taskID, options?.projectID ?? task.project_id)
        setEngineTaskArchived(db, {
          taskID,
          timeArchived: null,
          timeUpdated,
        })
        publication = Bus.publishOwnedInTransaction(Event.TaskUpdated, {
          taskID,
          summary: "Task restored",
          archiveUpdated: true,
        })
      })
    }
    await publication
    return true
  }

  function boundTaskRowsForSessionsInTransaction(
    db: Database.TxOrDb,
    projectID: string,
    sessionIDs: readonly string[],
  ): Array<typeof EngineTaskTable.$inferSelect> {
    const byID = new Map<string, typeof EngineTaskTable.$inferSelect>()
    for (let offset = 0; offset < sessionIDs.length; offset += 64) {
      const slice = sessionIDs.slice(offset, offset + 64)
      for (const row of db
        .select()
        .from(EngineTaskTable)
        .where(and(eq(EngineTaskTable.project_id, projectID), inArray(EngineTaskTable.session_id, slice)))
        .all()) {
        byID.set(row.id, row)
      }
      const bindings = db
        .select({ sessionID: SessionTable.id, metadata: SessionTable.metadata })
        .from(SessionTable)
        .where(and(eq(SessionTable.project_id, projectID), eq(SessionTable.kind, "mission"), inArray(SessionTable.id, slice)))
        .all()
        .flatMap(({ sessionID, metadata }) => {
          const missionID = (metadata as { mission?: { id?: unknown } } | null)?.mission?.id
          return typeof missionID === "string" && missionID
            ? [and(...missionTaskConditions({ projectID, sessionID, missionID }))]
            : []
        })
      if (bindings.length) {
        for (const row of db.select().from(EngineTaskTable).where(or(...bindings)).all()) byID.set(row.id, row)
      }
    }
    return [...byID.values()]
  }

  type SessionDeletionReplayAuthority =
    | { surface: "internal" }
    | { surface: "public_session" | "panel" }
    | { surface: "right_sidebar"; experience: "chat" | "work" }

  function sessionDeletionRootIdentity(session: Pick<Session.Info, "kind" | "metadata">): {
    kind: string
    conversationExperience: "chat" | "work" | null
  } {
    return {
      kind: session.kind,
      conversationExperience: rightSidebarConversationExperience(session) ?? null,
    }
  }

  function assertSessionDeletionReplayAuthority(
    sessionID: string,
    identity: { kind: string; conversationExperience: "chat" | "work" | null },
    authority: SessionDeletionReplayAuthority,
  ): void {
    if (authority.surface === "internal") return
    if (authority.surface === "right_sidebar") {
      if (identity.kind === "assistant" && identity.conversationExperience === authority.experience) return
      throw new NotFoundError({
        message: `${authority.experience === "work" ? "Work" : "Chat"} session not found: ${sessionID}`,
      })
    }
    if (identity.kind === "mission") {
      throw new MissionSessionAuthorityError({
        message: `session.delete cannot control a Mission Session; use mission.delete.`,
        operation: "session.delete",
        canonicalOperation: "mission.delete",
        sessionID,
      })
    }
  }

  type RuntimeOwner = Pick<Session.Info, "id" | "directory">

  async function disposeSessionRuntimes(
    owners: RuntimeOwner[],
    signal?: AbortSignal,
    residue = new Map<string, { path: string; message: string }>(),
  ) {
    signal?.throwIfAborted()
    await joinAll([...Map.groupBy(owners, owner => owner.directory)].map(([directory, sessions]) =>
      Instance.tryProvideActive({
        directory,
        signal,
        fn: async () => {
          const [{ getBrowserUseService }, { getComputerUseService }] = await Promise.all([
            import("@/browser-use/service"),
            import("@/computer-use/service"),
          ])
          signal?.throwIfAborted()
          await joinAll(sessions.map(async ({ id }) => {
            const releases = [
              ["mcp", () => HostSessionMcpRuntime.dispose(id)],
              ["browser", () => getBrowserUseService().disposeConversation(id)],
              ["computer", () => getComputerUseService().disposeConversation(id)],
            ] as const
            const results = await Promise.allSettled(releases.map(async ([, dispose]) => dispose()))
            for (const [index, result] of results.entries()) {
              const path = `session/${id}/${releases[index]![0]}`
              if (result.status === "fulfilled") residue.delete(path)
              else residue.set(path, { path, message: String(result.reason) || "Resource release failed" })
            }
          }))
        },
      }),
    ))
    return [...residue.values()]
  }

  async function replaySessionDeletion(
    sessionID: string,
    input: {
      projectID?: string
      signal?: AbortSignal
      authority: SessionDeletionReplayAuthority
    },
  ): Promise<SessionDeleteResult | undefined> {
    const current = Instance.current()
    let physicalManifest: SessionDeletionCleanupManifest | undefined
    const resumedCleanup = await resumeSessionDeletionCleanup(sessionID, (manifest) => {
      if (
        (input.projectID && input.projectID !== manifest.projectID) ||
        (current && current.project.id !== manifest.projectID)
      ) {
        throw new NotFoundError({ message: `Session not found: ${sessionID}` })
      }
      assertSessionDeletionReplayAuthority(sessionID, manifest.rootIdentity, input.authority)
      physicalManifest = manifest
    })
    if (resumedCleanup?.status === "in_progress") {
      throw new SessionDeletionInProgressError({
        message: `Session deletion ${resumedCleanup.operationID} is owned by a live runtime occurrence`,
        sessionID,
        operationID: resumedCleanup.operationID,
        ownerOccurrenceID: resumedCleanup.ownerOccurrenceID,
      })
    }
    if (resumedCleanup?.status === "committed") {
      if (!physicalManifest) throw new Error(`Missing authorized deletion manifest for ${sessionID}`)
      const physicalOwners = physicalManifest.targets.map(({ sessionID: id, directory }) => ({ id, directory }))
      const residue = [...await disposeSessionRuntimes(physicalOwners, input.signal), ...resumedCleanup.residue]
      return physicalSessionDeletionResult(physicalManifest, residue)
    }
    const retainedRetry = Database.use((db) => {
      const retainedRoot = db.select().from(SessionTable).where(eq(SessionTable.id, sessionID)).get()
      if (!retainedRoot || !Session.deletedInTransaction(db, sessionID)) return undefined
      if (input.projectID && retainedRoot.project_id !== input.projectID) return undefined
      if (current && retainedRoot.project_id !== current.project.id) return undefined
      const rootInfo = Session.fromRow(retainedRoot)
      assertSessionDeletionReplayAuthority(sessionID, sessionDeletionRootIdentity(rootInfo), input.authority)
      const rootTreeIDs = Session.treeInProjectInTransaction(db, {
        sessionID,
        projectID: retainedRoot.project_id,
        includeDeletedRoot: true,
      })
      const tasks = boundTaskRowsForSessionsInTransaction(db, retainedRoot.project_id, rootTreeIDs)
      const active = tasks.filter((task) => !taskDeletedInTransaction(db, task.id))
      if (active.length > 0) {
        throw new TaskBoundSessionDeletionError({
          message: `Tombstoned Session ${sessionID} still owns active Task${active.length === 1 ? "" : "s"} ${active.map((task) => task.id).join(", ")}`,
          sessionID,
          taskIDs: active.map((task) => task.id),
        })
      }
      const sessionIDs = deletionSessionIDsForTreesInTransaction(db, {
        rootSessionIDs: [sessionID, ...tasks.flatMap((task) => (task.session_id ? [task.session_id] : []))],
        projectID: retainedRoot.project_id,
        includeDeletedRoot: true,
      })
      const missingTombstoneIDs = sessionIDs.filter((id) => !Session.deletedInTransaction(db, id))
      // Prompt selection excludes tombstones. Retained rows still identify every runtime owner.
      const owners: RuntimeOwner[] = []
      for (let offset = 0; offset < sessionIDs.length; offset += 64) {
        owners.push(...db.select({ id: SessionTable.id, directory: SessionTable.directory })
          .from(SessionTable)
          .where(and(eq(SessionTable.project_id, retainedRoot.project_id), inArray(SessionTable.id, sessionIDs.slice(offset, offset + 64))))
          .all())
      }
      return {
        projectID: retainedRoot.project_id,
        sessionIDs,
        missingTombstoneIDs,
        owners,
        tasks: tasks.map(taskCleanupTarget),
        worktrees: sessionDeletionWorktrees(db, retainedRoot.project_id, sessionIDs),
      }
    })
    if (!retainedRetry) return
    if (retainedRetry.missingTombstoneIDs.length > 0) {
      Database.immediateTransaction((db) => {
        const missing = retainedRetry.missingTombstoneIDs.filter((id) => !Session.deletedInTransaction(db, id))
        if (missing.length === 0) return
        deadLetterSchedulerSessionDeliveriesInTransaction(db, {
          sessionIDs: missing,
          errorName: "SchedulerRecipientDeletedError",
          message: `Recipient Session tree ${sessionID} was tombstoned.`,
        })
        deadLetterSchedulerSourceDeliveriesInTransaction(db, {
          sessionIDs: missing,
          errorName: "SchedulerSourceDeletedError",
          message: `Source Session tree ${sessionID} was tombstoned.`,
        })
        const deletedSessionInfos: Session.Info[] = []
        for (let offset = 0; offset < missing.length; offset += 64) {
          deletedSessionInfos.push(
            ...db
              .select()
              .from(SessionTable)
              .where(and(eq(SessionTable.project_id, retainedRetry.projectID), inArray(SessionTable.id, missing.slice(offset, offset + 64))))
              .all()
              .map(Session.fromRow),
          )
        }
        const occurrenceBySessionID = new Map<string, string>()
        for (const deletedSession of deletedSessionInfos) {
          const publication = publishSessionDeletionInTransaction(db, deletedSession)
          occurrenceBySessionID.set(deletedSession.id, publication.occurrenceID)
        }
        for (const id of missing) {
          appendSessionDeletedBoundaryInTransaction(db, id, occurrenceBySessionID.get(id))
        }
      })
    }
    const runtimeResidue = await disposeSessionRuntimes(retainedRetry.owners, input.signal)
    await removeTombstonedTaskProjections(retainedRetry.tasks)
    return tombstonedSessionResult(sessionID, retainedRetry.projectID, retainedRetry.sessionIDs, [
      ...runtimeResidue, ...await cleanupSessionWorktrees(retainedRetry.worktrees.values()),
    ])
  }

  return {
    deleteTask, setTaskArchived, replaySessionDeletion, assertDeletionTree,
    deletionSessionIDsForTreesInTransaction,
    boundTaskRowsForSessionsInTransaction, disposeSessionRuntimes,
    sessionDeletionRootIdentity, assertSessionDeletionReplayAuthority,
  }
}
