import { deleteSettledSessionTreeRows, appendTaskDeletedBoundaryInTransaction, appendSessionDeletedBoundaryInTransaction, publishSessionDeletionInTransaction, assertTasksRemainIdle, type TaskCleanupTarget, taskCleanupTarget, settleTaskCleanupOwners, removeTombstonedTaskProjections, RETAINED_SESSION_DELETION_MAX_TERMINAL_ROUNDS, RETAINED_SESSION_DELETION_RETRY_INTERVAL_MS, physicalTaskCancellationOrigin } from "./retention-boundaries"
import { setTimeout as sleep } from "node:timers/promises"
import { joinAll } from "@/util/queue"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import { Bus } from "@/bus"
import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"
import { PermissionAuthority } from "@/permission/authority"
import { ProtocolStore } from "@/protocol/store"
import {
  deadLetterSchedulerTaskDeliveriesInTransaction,
  deadLetterSchedulerSourceDeliveriesInTransaction,
  deadLetterSchedulerSessionDeliveriesInTransaction,
} from "@/protocol/delivery"
import { Instance } from "@/project/instance"
import { Worktree } from "@/worktree"
import { Question } from "@/question"
import { Session } from "@/session"
import { assertArchiveTarget, assertSessionArchiveTarget } from "@/session/archive-target"
import { SessionTable } from "@/session/session.sql"
import {
  assertSessionDeletionAuthorityInTransaction,
  assertSessionDeletionPromptOwnersSettledInTransaction,
  claimSessionDeletionCleanup,
  closeSessionDeletionAuthority,
  cleanupCommittedSessionDeletion,
  cleanupSessionWorktrees,
  sessionDeletionWorktrees,
  createSessionDeletionCleanupPlan,
  releaseSessionDeletionAuthorityInTransaction,
  resumeSessionDeletionCleanup,
  rollbackSessionDeletionCleanup,
  runBeforeRetainedSessionDeletionBoundaryCommitForTest,
  retainedSessionDeletionSettlementTimeoutForTest,
  SessionDeletionRuntimeNotSettledError,
  stageSessionDeletionCleanup,
} from "@/session/deletion-cleanup"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { rightSidebarConversationExperience } from "@/chat/identity"
import { missionTaskConditions } from "@/engine/task-scope"
import { Database, NotFoundError, and, eq, inArray, or, sql } from "@/storage/db"
import { MissionSessionAuthorityError } from "@/mission/public-session-authority"
import { EngineTaskTable } from "@/engine/engine.sql"
import { assertBuildObservationCleanupsCompleteInTransaction, BuildObservationCleanupPendingError } from "@/engine/build-observation-cleanup"
import { setEngineTaskArchived } from "@/engine/task"
import { Event } from "@/engine/model"
import { assertTaskProjectBinding, requireTaskInCurrentProject } from "@/engine/task-project-read"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionPromptState } from "@/session/prompt/state"
import { assertSessionPromptSubtreeFinished, requestSessionPromptSubtreeCancellation } from "@/engine/cancellation-scope"
import { type TaskCancellationOrigin as TaskCancellationOriginValue } from "@/engine/cancellation-origin"
import { type TaskRow, projectTaskRowsInTransaction, taskDeletedInTransaction } from "@/engine/store"
import { SessionDeleteResult, SessionDeletionInProgressError, TaskBoundSessionDeletionError, type DestructiveTaskOptions, type CancelTaskOptions } from "./contracts"
import {
  awaitTaskRootIngressSettled,
  settleTaskSessionWork,
  CANCEL_INGRESS_SETTLE_INACTIVITY_MS,
} from "./cancellation"

export function createTaskRetentionService(cancelTask: (taskID: string, options: CancelTaskOptions) => Promise<boolean>) {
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
          const rows = db
            .select({ id: SessionTable.id })
            .from(SessionTable)
            .where(and(eq(SessionTable.project_id, deleted.project_id), or(eq(SessionTable.id, deleted.session_id!), eq(SessionTable.parent_id, deleted.session_id!))))
            .all()
          for (const row of rows) appendSessionDeletedBoundaryInTransaction(db, row.id)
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
            assertSessionDeletionPromptOwnersSettledInTransaction(db, settledSessionIDs)
            assertTasksRemainIdle(db, [task])
            assertBuildObservationCleanupsCompleteInTransaction(db, [task.id])
            deadLetterSchedulerSessionDeliveriesInTransaction(db, {
              sessionIDs: settledSessionIDs,
              errorName: "SchedulerRecipientDeletedError",
              message: `Recipient Session tree for tombstoned Task ${task.id} was tombstoned.`,
            })
            deadLetterSchedulerTaskDeliveriesInTransaction(db, {
              taskIDs: [task.id],
              errorName: "SchedulerRecipientDeletedError",
              message: `Recipient Task ${task.id} was tombstoned.`,
            })
            deadLetterSchedulerSourceDeliveriesInTransaction(db, {
              sessionIDs: settledSessionIDs,
              errorName: "SchedulerSourceDeletedError",
              message: `Source Session tree for tombstoned Task ${task.id} no longer admits scheduler work.`,
            })
            appendTaskDeletedBoundaryInTransaction(db, task)
            for (const id of settledSessionIDs) appendSessionDeletedBoundaryInTransaction(db, id)
            const rootRow = db.select().from(SessionTable).where(eq(SessionTable.id, task.session_id!)).get()
            if (rootRow) publishSessionDeletionInTransaction(db, Session.fromRow(rootRow))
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
        await settleTaskSessionWork(
          task,
          {
            reason: "task archived",
            handle: "EngineService.setTaskArchived",
            origin: executionCancellationOrigin,
          },
          options,
        )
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

  function hasIndependentSideHistoryReference(
    db: Database.TxOrDb,
    projectID: string,
    deletingSessionIDs: readonly string[],
  ): boolean {
    const deleting = JSON.stringify(deletingSessionIDs)
    return (
      db.select({ id: SessionTable.id })
        .from(SessionTable)
        .where(and(
          eq(SessionTable.project_id, projectID),
          sessionNotDeletedSql(SessionTable.id),
          sql`(
            json_extract(${SessionTable.metadata}, '$.sideChat.sourceSessionID') IN (SELECT value FROM json_each(${deleting}))
            OR json_extract(${SessionTable.metadata}, '$.fork.sourceSessionID') IN (SELECT value FROM json_each(${deleting}))
            OR (
              json_type(${SessionTable.metadata}, '$.fork.ancestorSessionIDs') = 'array'
              AND EXISTS (
                SELECT 1
                FROM json_each(${SessionTable.metadata}, '$.fork.ancestorSessionIDs') AS ancestor_entry
                WHERE ancestor_entry.value IN (SELECT value FROM json_each(${deleting}))
              )
            )
          )`,
          sql`${SessionTable.id} NOT IN (SELECT value FROM json_each(${deleting}))`,
        ))
        .limit(1)
        .get() !== undefined
    )
  }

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
    let physicalOwners: RuntimeOwner[] = []
    const resumedCleanup = await resumeSessionDeletionCleanup(sessionID, (manifest) => {
      if (
        (input.projectID && input.projectID !== manifest.projectID) ||
        (current && current.project.id !== manifest.projectID)
      ) {
        throw new NotFoundError({ message: `Session not found: ${sessionID}` })
      }
      assertSessionDeletionReplayAuthority(sessionID, manifest.rootIdentity, input.authority)
      physicalOwners = manifest.targets.map(({ sessionID: id, directory }) => ({ id, directory }))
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
      const residue = [...await disposeSessionRuntimes(physicalOwners, input.signal), ...resumedCleanup.residue]
      return SessionDeleteResult.parse({
        ok: true,
        status: residue.length > 0 ? "physically_deleted_with_residue" : "physically_deleted",
        sessionID,
        sessionHistoryRetained: false,
        authorizationAuditRetained: true,
        cleanupOperationID: resumedCleanup.operationID,
        residue,
      })
    }
    const retainedRetry = Database.use((db) => {
      const retainedRoot = db.select().from(SessionTable).where(eq(SessionTable.id, sessionID)).get()
      if (!retainedRoot || !Session.deletedInTransaction(db, sessionID)) return undefined
      if (input.projectID && retainedRoot.project_id !== input.projectID) return undefined
      if (current && retainedRoot.project_id !== current.project.id) return undefined
      const rootInfo = Session.fromRow(retainedRoot)
      assertSessionDeletionReplayAuthority(sessionID, sessionDeletionRootIdentity(rootInfo), input.authority)
      const sessionIDs = Session.treeInProjectInTransaction(db, {
        sessionID,
        projectID: retainedRoot.project_id,
        includeDeletedRoot: true,
      })
      const tasks = boundTaskRowsForSessionsInTransaction(db, retainedRoot.project_id, sessionIDs)
      const active = tasks.filter((task) => !taskDeletedInTransaction(db, task.id))
      if (active.length > 0) {
        throw new TaskBoundSessionDeletionError({
          message: `Tombstoned Session ${sessionID} still owns active Task${active.length === 1 ? "" : "s"} ${active.map((task) => task.id).join(", ")}`,
          sessionID,
          taskIDs: active.map((task) => task.id),
        })
      }
      // Prompt selection excludes tombstones. Retained rows still identify every runtime owner.
      const owners: RuntimeOwner[] = []
      for (let offset = 0; offset < sessionIDs.length; offset += 64) {
        owners.push(...db.select({ id: SessionTable.id, directory: SessionTable.directory })
          .from(SessionTable)
          .where(and(eq(SessionTable.project_id, retainedRoot.project_id), inArray(SessionTable.id, sessionIDs.slice(offset, offset + 64))))
          .all())
      }
      return { owners, tasks: tasks.map(taskCleanupTarget), worktrees: sessionDeletionWorktrees(db, retainedRoot.project_id, sessionIDs) }
    })
    if (!retainedRetry) return
    const runtimeResidue = await disposeSessionRuntimes(retainedRetry.owners, input.signal)
    await removeTombstonedTaskProjections(retainedRetry.tasks)
    return SessionDeleteResult.parse({
      ok: true,
      status: "tombstoned",
      sessionID,
      sessionHistoryRetained: true,
      authorizationAuditRetained: true,
      residue: [...runtimeResidue, ...await cleanupSessionWorktrees(retainedRetry.worktrees.values())],
    })
  }

  async function deleteSession(
    sessionID: string,
    input?: {
      signal?: AbortSignal
      assertDeletionOwner?: (db: Database.TxOrDb) => void
      expectedArchivedAt?: number
      deleteTasks?: boolean
      projectID?: string
      cancellationOrigin?: TaskCancellationOriginValue
    },
  ): Promise<SessionDeleteResult> {
    const signal = input?.signal
    const admit = (db: Database.TxOrDb) => {
      signal?.throwIfAborted()
      input?.assertDeletionOwner?.(db)
      if (input?.expectedArchivedAt !== undefined && !Session.deletedInTransaction(db, sessionID)) {
        assertSessionArchiveTarget(db, sessionID, input.expectedArchivedAt)
      }
    }
    signal?.throwIfAborted()
    const current = Instance.current()
    const replay = await replaySessionDeletion(sessionID, {
      signal,
      projectID: input?.projectID,
      authority: { surface: "internal" },
    })
    if (replay) return replay
    const root = input?.projectID
      ? await Session.getInProject({ sessionID, projectID: input.projectID })
      : current
        ? await Session.getInProject({ sessionID, projectID: current.project.id })
        : await Session.get(sessionID)
    const sessionIDs = await Session.treeInProject({ sessionID, projectID: root.projectID })
    const readBindings = (db: Database.TxOrDb) => boundTaskRowsForSessionsInTransaction(db, root.projectID, sessionIDs)
    const bindingConflict = (tasks: readonly { id: string }[], reason?: string) => {
      const taskIDs = tasks.map((task) => task.id)
      return new TaskBoundSessionDeletionError({
        message:
          reason ??
          `Session ${sessionID} is the root execution Session for Task${taskIDs.length === 1 ? "" : "s"} ` +
            `${taskIDs.join(", ")}; delete the bound Task${taskIDs.length === 1 ? "" : "s"} explicitly.`,
        sessionID,
        taskIDs,
      })
    }
    const { bindings: initialBindings, boundTasks } = Database.readSnapshot(db => {
      const bindings = readBindings(db)
      return { bindings, boundTasks: projectTaskRowsInTransaction(db, bindings) }
    })
    if (!input?.deleteTasks && boundTasks.length > 0) {
      throw bindingConflict(boundTasks)
    }
    const executionCancellationOrigin = physicalTaskCancellationOrigin({
      origin: input?.cancellationOrigin,
      defaultSource: "session.delete",
      defaultSurface: "session-api",
      defaultReason: "session deleted",
      targetSessionID: sessionID,
    })
    const requested = await requestSessionPromptSubtreeCancellation({
      sessionID,
      projectID: root.projectID,
      handle: "EngineService.deleteSession",
      admission: admit,
      origin: executionCancellationOrigin,
    })
    let ids = requested.sessionIDs
    const deletionSessions = requested.promptSessions
    const runtimeResidue = new Map<string, { path: string; message: string }>()
    const settleRuntime = async (options: { allowTreeExpansion?: boolean; deadline?: number } = {}) => {
      const cancellation = await requestSessionPromptSubtreeCancellation({
        sessionID,
        projectID: root.projectID,
        handle: "EngineService.deleteSession",
        admission: admit,
        origin: executionCancellationOrigin,
      })
      if (cancellation.sessionIDs.length !== ids.length || cancellation.sessionIDs.some((id) => !ids.includes(id))) {
        if (!options.allowTreeExpansion) throw new Error(`Session tree ${sessionID} changed during deletion settlement`)
        ids = cancellation.sessionIDs
      }
      if (!options.allowTreeExpansion && cancellation.promptSessions.length !== ids.length) {
        throw new SessionDeletionRuntimeNotSettledError(`Session tree ${sessionID} gained retained history before physical deletion`)
      }
      const reason = `Session tree ${sessionID} deleted before the Tool invocation ran`
      signal?.throwIfAborted()
      await PermissionAuthority.cancelPendingForSessions(ids, reason, "system", {
        ...(options.deadline === undefined ? {} : { deadline: options.deadline }),
        ...(options.allowTreeExpansion ? { maxBatchesPerPage: 1 } : {}),
      })
      signal?.throwIfAborted()
      await assertSessionPromptSubtreeFinished({
        sessions: cancellation.cancelledSessions,
        failures: cancellation.failures,
        handle: "EngineService.deleteSession",
        signal,
        publishTerminalStatus: false,
      })
      // Registry cleanup uses the exact directory, even after the Instance lease closes.
      signal?.throwIfAborted()
      await joinAll(cancellation.promptSessions.map(async ({ id, directory }) => {
        const stops = await Promise.allSettled([
          BackgroundProcessRegistry.disposeSession(id, directory),
          PersistentShellRegistry.disposeSession(id, "session deleted", directory),
        ])
        const failures = stops.flatMap(stop => stop.status === "rejected" ? [stop.reason] : [])
        if (failures.length) throw new AggregateError(failures, "Session shell retirement failed for " + id)
      }))
      // Prompt settlement is the closed producer boundary. A second fixed-page
      // reduction catches requests admitted before cancellation was observed;
      // the physical deletion fence rejects every later requested row.
      signal?.throwIfAborted()
      await Question.cancelPendingForSessions({ projectID: root.projectID, sessionIDs: ids, reason })
      signal?.throwIfAborted()
      await PermissionAuthority.cancelPendingForSessions(ids, reason, "system", {
        ...(options.deadline === undefined ? {} : { deadline: options.deadline }),
        ...(options.allowTreeExpansion ? { maxBatchesPerPage: 1 } : {}),
      })
      signal?.throwIfAborted()
      await disposeSessionRuntimes(cancellation.promptSessions, signal, runtimeResidue)
    }
    const rootMetadata = root.metadata as Record<string, unknown> | undefined
    if (
      deletionSessions.length !== ids.length ||
      initialBindings.length > 0 ||
      root.kind === "mission" ||
      rootMetadata?.panelCreation !== undefined ||
      rootMetadata?.globalChatStart !== undefined ||
      Database.use((db) => hasIndependentSideHistoryReference(db, root.projectID, ids))
    ) {
      const tasksForDelete: TaskRow[] = []
      if (input?.deleteTasks) {
        for (const item of boundTasks) {
          if (item.activity_status === "inactive" && !item.stopping) {
            tasksForDelete.push(item)
            continue
          }
          if (!input.cancellationOrigin) {
            throw new Error(`deleteSession requires cancellation origin while task ${item.id} is running.`)
          }
          signal?.throwIfAborted()
          await cancelTask(item.id, { origin: input.cancellationOrigin })
          tasksForDelete.push(requireTaskInCurrentProject(item.id))
        }
        for (const item of tasksForDelete) {
          await awaitTaskRootIngressSettled(item, CANCEL_INGRESS_SETTLE_INACTIVITY_MS, signal)
          signal?.throwIfAborted()
          await Worktree.releaseManagedWorktreeTaskOwners(item.id)
        }
      }
      let cleanupTargets: TaskCleanupTarget[]
      const settlementDeadline =
        Date.now() + retainedSessionDeletionSettlementTimeoutForTest(sessionID, CANCEL_INGRESS_SETTLE_INACTIVITY_MS)
      let worktrees: ReturnType<typeof sessionDeletionWorktrees>
      let terminalRounds = 0
      while (true) {
        terminalRounds += 1
        await settleRuntime({ allowTreeExpansion: true, deadline: settlementDeadline })
        cleanupTargets = initialBindings.map(taskCleanupTarget)
        await settleTaskCleanupOwners(cleanupTargets, signal)
        await runBeforeRetainedSessionDeletionBoundaryCommitForTest(sessionID)
        try {
          SessionPromptOwner.settleForDeletion(ids)
          worktrees = Database.immediateTransaction((db) => {
            admit(db)
            const terminalSessionIDs = Session.treeInProjectInTransaction(db, {
              sessionID,
              projectID: root.projectID,
            })
            if (terminalSessionIDs.length !== ids.length || terminalSessionIDs.some((id) => !ids.includes(id))) {
              throw new SessionDeletionRuntimeNotSettledError(
                `Session tree ${sessionID} changed before retained deletion committed`,
              )
            }
            assertSessionDeletionPromptOwnersSettledInTransaction(db, ids)
            PermissionAuthority.assertRequestsSettledForSessionsInTransaction(db, ids)
            const bindings = boundTaskRowsForSessionsInTransaction(db, root.projectID, ids)
            const expected = new Set(initialBindings.map(task => task.id))
            if (bindings.length !== expected.size || bindings.some(task => !expected.has(task.id))) {
              throw bindingConflict(bindings, "Task bindings changed during retained Session deletion")
            }
            assertTasksRemainIdle(db, tasksForDelete)
            assertBuildObservationCleanupsCompleteInTransaction(db, tasksForDelete.map(task => task.id))
            deadLetterSchedulerSessionDeliveriesInTransaction(db, {
              sessionIDs: ids,
              errorName: "SchedulerRecipientDeletedError",
              message: `Recipient Session tree ${sessionID} was tombstoned.`,
            })
            deadLetterSchedulerTaskDeliveriesInTransaction(db, {
              taskIDs: tasksForDelete.map((task) => task.id),
              errorName: "SchedulerRecipientDeletedError",
              message: `Recipient Task tree for Session ${sessionID} was tombstoned.`,
            })
            deadLetterSchedulerSourceDeliveriesInTransaction(db, {
              sessionIDs: ids,
              errorName: "SchedulerSourceDeletedError",
              message: `Source Session tree ${sessionID} was tombstoned.`,
            })
            const targets = sessionDeletionWorktrees(db, root.projectID, ids)
            for (const task of tasksForDelete) appendTaskDeletedBoundaryInTransaction(db, task)
            for (const id of ids) appendSessionDeletedBoundaryInTransaction(db, id)
            publishSessionDeletionInTransaction(db, root)
            return targets
          })
          break
        } catch (error) {
          if (
            !(error instanceof SessionDeletionRuntimeNotSettledError || error instanceof BuildObservationCleanupPendingError) ||
            Date.now() >= settlementDeadline
          ) throw error
          if (terminalRounds >= RETAINED_SESSION_DELETION_MAX_TERMINAL_ROUNDS) {
            throw new SessionDeletionRuntimeNotSettledError(
              `Session deletion ${sessionID} did not settle within ${terminalRounds} terminal rounds`,
            )
          }
          await sleep(
            Math.max(1, Math.min(RETAINED_SESSION_DELETION_RETRY_INTERVAL_MS, settlementDeadline - Date.now())),
            undefined, { signal },
          )
        }
      }
      await removeTombstonedTaskProjections(cleanupTargets)
      return SessionDeleteResult.parse({
        ok: true,
        status: "tombstoned",
        sessionID,
        sessionHistoryRetained: true,
        authorizationAuditRetained: true,
        residue: [...runtimeResidue.values(), ...await cleanupSessionWorktrees(worktrees.values())],
      })
    }
    signal?.throwIfAborted()
    let cleanupPlan = await createSessionDeletionCleanupPlan({
      projectID: root.projectID,
      rootSessionID: sessionID,
      rootIdentity: sessionDeletionRootIdentity(root),
      sessions: deletionSessions,
    })
    signal?.throwIfAborted()
    const claim = claimSessionDeletionCleanup(cleanupPlan)
    if (!claim.acquired) {
      const joined = await replaySessionDeletion(sessionID, {
        signal,
        projectID: root.projectID,
        authority: { surface: "internal" },
      })
      if (joined) return joined
      throw new SessionDeletionInProgressError({
        message: `Session deletion ${cleanupPlan.manifest.operationID} is owned by a live runtime occurrence`,
        sessionID,
        operationID: cleanupPlan.manifest.operationID,
        ownerOccurrenceID: claim.ownerOccurrenceID,
      })
    }
    let committed = false
    try {
      // A recovery owner may have removed a pre-claim manifest. Reassert the
      // exact immutable file only after this process owns every database
      // fence, but remain inside the sole rollback/liveness boundary.
      cleanupPlan = await createSessionDeletionCleanupPlan({
        projectID: root.projectID,
        rootSessionID: sessionID,
        rootIdentity: sessionDeletionRootIdentity(root),
        sessions: deletionSessions,
      })
      // A side conversation may have committed after the initial retention
      // decision but before this physical deletion acquired its admission fence.
      // Check before moving source bytes; the normal rollback preserves them.
      Database.use((db) => {
        assertSessionDeletionAuthorityInTransaction(db, claim.authority)
        if (hasIndependentSideHistoryReference(db, root.projectID, ids)) {
          throw new SessionDeletionRuntimeNotSettledError(
            `Session tree ${sessionID} gained an independent history reference before physical deletion`,
          )
        }
      })
      await settleRuntime()
      signal?.throwIfAborted()
      SessionPromptOwner.settleForDeletion(ids)
      await stageSessionDeletionCleanup(cleanupPlan)
      Database.immediateTransaction((db) => {
        assertSessionDeletionAuthorityInTransaction(db, claim.authority)
        admit(db)
        assertSessionDeletionPromptOwnersSettledInTransaction(db, ids)
        const currentBoundTasks = readBindings(db)
        if (currentBoundTasks.length) throw bindingConflict(currentBoundTasks)
        deadLetterSchedulerSessionDeliveriesInTransaction(db, {
          sessionIDs: ids,
          errorName: "SchedulerRecipientDeletedError",
          message: `Recipient Session tree ${sessionID} was deleted.`,
        })
        deadLetterSchedulerSourceDeliveriesInTransaction(db, {
          sessionIDs: ids,
          errorName: "SchedulerSourceDeletedError",
          message: `Source Session tree ${sessionID} was deleted.`,
        })
        const deletionBoundaries = claim.authority.leases.map((lease) =>
          ProtocolStore.authorizePhysicalSessionDeletionInTransaction({
            sessionID: lease.sessionID,
            cleanupOperationID: cleanupPlan.manifest.operationID,
            leaseID: lease.leaseID,
            ownerOccurrenceID: claim.authority.ownerOccurrenceID,
            now: Date.now(),
          }),
        )
        deleteSettledSessionTreeRows(db, {
          sessionID,
          projectID: root.projectID,
          expectedSessionIDs: ids,
        })
        for (const boundary of deletionBoundaries) {
          ProtocolStore.appendPhysicalSessionDeletedInTransaction(boundary)
        }
        publishSessionDeletionInTransaction(db, root)
        Database.effect(() => Database.incrementalVacuum())
      })
      committed = true
      const residue = [...runtimeResidue.values(), ...await cleanupCommittedSessionDeletion(cleanupPlan, claim.authority)]
      return SessionDeleteResult.parse({
        ok: true,
        status: residue.length > 0 ? "physically_deleted_with_residue" : "physically_deleted",
        sessionID,
        sessionHistoryRetained: false,
        authorizationAuditRetained: true,
        cleanupOperationID: cleanupPlan.manifest.operationID,
        residue,
      })
    } catch (error) {
      if (committed) throw error
      let winner: Awaited<ReturnType<typeof resumeSessionDeletionCleanup>>
      let reconciliationError: unknown
      try {
        winner = await resumeSessionDeletionCleanup(sessionID, (manifest) => {
          if (manifest.projectID !== root.projectID) {
            throw new NotFoundError({ message: `Session not found: ${sessionID}` })
          }
          assertSessionDeletionReplayAuthority(sessionID, manifest.rootIdentity, { surface: "internal" })
        })
      } catch (failure) {
        reconciliationError = failure
      }
      if (winner?.status === "committed") {
        await disposeSessionRuntimes(deletionSessions, signal, runtimeResidue)
        return SessionDeleteResult.parse({
          ok: true,
          status: runtimeResidue.size + winner.residue.length > 0 ? "physically_deleted_with_residue" : "physically_deleted",
          sessionID,
          sessionHistoryRetained: false,
          authorizationAuditRetained: true,
          cleanupOperationID: winner.operationID,
          residue: [...runtimeResidue.values(), ...winner.residue],
        })
      }
      if (winner?.status === "rolled_back") throw error
      try {
        await rollbackSessionDeletionCleanup(cleanupPlan, claim.authority)
      } catch (rollbackError) {
        throw new AggregateError(
          reconciliationError ? [error, reconciliationError, rollbackError] : [error, rollbackError],
          `Session ${sessionID} deletion failed and its runtime-root rollback was incomplete`,
        )
      }
      throw error
    } finally {
      try {
        if (committed) {
          Database.immediateTransaction((db) => releaseSessionDeletionAuthorityInTransaction(db, claim.authority))
        }
      } finally {
        closeSessionDeletionAuthority(claim.authority)
      }
    }
  }

  return { deleteTask, setTaskArchived, replaySessionDeletion, deleteSession }
}
