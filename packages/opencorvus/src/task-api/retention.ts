import {
  deleteSettledSessionTreeRows,
  appendTaskDeletedBoundaryInTransaction,
  appendSessionDeletedBoundaryInTransaction,
  publishSessionDeletionInTransaction,
  assertTasksRemainIdle,
  type TaskCleanupTarget,
  taskCleanupTarget,
  settleTaskCleanupOwners,
  removeTombstonedTaskProjections,
  RETAINED_SESSION_DELETION_MAX_TERMINAL_ROUNDS,
  RETAINED_SESSION_DELETION_RETRY_INTERVAL_MS,
  physicalTaskCancellationOrigin,
} from "./retention-boundaries"
import { setTimeout as sleep } from "node:timers/promises"
import { joinAll } from "@/util/queue"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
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
import { fromRow as sessionFromRow } from "@/session/session-model"
import { assertSessionArchiveTarget } from "@/session/archive-target"
import { SessionTable } from "@/session/session.sql"
import {
  assertSessionDeletionAuthorityInTransaction,
  assertSessionDeletionPromptOwnersSettledInTransaction,
  claimSessionDeletionCleanup,
  closeSessionDeletionAuthority,
  cleanupCommittedSessionDeletion,
  cleanupSessionWorktrees,
  sessionDeletionRetainedWorktrees,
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
import { Database, NotFoundError, and, eq, inArray, sql } from "@/storage/db"
import { assertBuildObservationCleanupsCompleteInTransaction, BuildObservationCleanupPendingError } from "@/engine/build-observation-cleanup"
import { requireTaskInCurrentProject } from "@/engine/task-project-read"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { assertSessionPromptSubtreeFinished, requestSessionPromptSubtreeCancellation } from "@/engine/cancellation-scope"
import { type TaskCancellationOrigin as TaskCancellationOriginValue } from "@/engine/cancellation-origin"
import { type TaskRow, projectTaskRowsInTransaction } from "@/engine/store"
import {
  SessionDeleteResult,
  SessionDeletionInProgressError,
  TaskBoundSessionDeletionError,
  type CancelTaskOptions,
} from "./contracts"
import { awaitTaskRootIngressSettled, CANCEL_INGRESS_SETTLE_INACTIVITY_MS } from "./cancellation"
import { createRetentionOperations } from "./retention-operations"

export function createTaskRetentionService(cancelTask: (taskID: string, options: CancelTaskOptions) => Promise<boolean>) {
  const {
    deleteTask, setTaskArchived, replaySessionDeletion, assertDeletionTree,
    boundTaskRowsForSessionsInTransaction, disposeSessionRuntimes,
    sessionDeletionRootIdentity, assertSessionDeletionReplayAuthority,
  } = createRetentionOperations(cancelTask)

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
    const requestUnionSubtreeCancellation = async (extraRootSessionIDs: readonly string[] = []) => {
      const rootSessionIDs = [sessionID, ...new Set(extraRootSessionIDs.filter((id) => id && id !== sessionID))]
      const mergedSessionIDs: string[] = []
      const seenSessionIDs = new Set<string>()
      const mergedPromptSessions: typeof requested.promptSessions = []
      const seenPromptSessions = new Set<string>()
      const mergedCancelledSessions: typeof requested.cancelledSessions = []
      const seenCancelledSessions = new Set<string>()
      const mergedFailures: unknown[] = []
      for (const rootSessionID of rootSessionIDs) {
        const part = await requestSessionPromptSubtreeCancellation({
          sessionID: rootSessionID,
          projectID: root.projectID,
          handle: "EngineService.deleteSession",
          admission: admit,
          origin: executionCancellationOrigin,
        })
        for (const id of part.sessionIDs) {
          if (seenSessionIDs.has(id)) continue
          seenSessionIDs.add(id)
          mergedSessionIDs.push(id)
        }
        for (const promptSession of part.promptSessions) {
          if (seenPromptSessions.has(promptSession.id)) continue
          seenPromptSessions.add(promptSession.id)
          mergedPromptSessions.push(promptSession)
        }
        for (const cancelledSession of part.cancelledSessions) {
          if (seenCancelledSessions.has(cancelledSession.id)) continue
          seenCancelledSessions.add(cancelledSession.id)
          mergedCancelledSessions.push(cancelledSession)
        }
        mergedFailures.push(...part.failures)
      }
      return {
        sessionIDs: mergedSessionIDs,
        promptSessions: mergedPromptSessions,
        cancelledSessions: mergedCancelledSessions,
        failures: mergedFailures,
      }
    }
    const settleRuntime = async (
      options: { allowTreeExpansion?: boolean; deadline?: number; extraRootSessionIDs?: readonly string[] } = {},
    ) => {
      const cancellation = await requestUnionSubtreeCancellation(options.extraRootSessionIDs)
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
        skipOrphanSettlement: true,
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
        skipOrphanSettlement: true,
      })
      signal?.throwIfAborted()
      await disposeSessionRuntimes(cancellation.promptSessions, signal, runtimeResidue)
    }
    const rootMetadata = root.metadata as Record<string, unknown> | undefined
function isGlobalChatOwnedSession(metadata: Record<string, unknown> | undefined): boolean {
  return metadata?.globalChatStart !== undefined || metadata?.globalConversationCreation !== undefined
}

    if (
      deletionSessions.length !== ids.length ||
      initialBindings.length > 0 ||
      root.kind === "mission" ||
      rootMetadata?.panelCreation !== undefined ||
      isGlobalChatOwnedSession(rootMetadata) ||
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
      const boundTaskRootSessionIDs = input?.deleteTasks
        ? [...new Set(tasksForDelete.flatMap((task) => (task.session_id && task.session_id !== sessionID ? [task.session_id] : [])))]
        : []
      let cleanupTargets: TaskCleanupTarget[]
      const settlementDeadline =
        Date.now() + retainedSessionDeletionSettlementTimeoutForTest(sessionID, CANCEL_INGRESS_SETTLE_INACTIVITY_MS)
      let worktrees: ReturnType<typeof sessionDeletionWorktrees>
      let terminalRounds = 0
      while (true) {
        terminalRounds += 1
        await settleRuntime({
          allowTreeExpansion: true,
          deadline: settlementDeadline,
          extraRootSessionIDs: boundTaskRootSessionIDs,
        })
        cleanupTargets = initialBindings.map(taskCleanupTarget)
        await settleTaskCleanupOwners(cleanupTargets, signal)
        await runBeforeRetainedSessionDeletionBoundaryCommitForTest(sessionID)
        try {
          SessionPromptOwner.settleForDeletion(ids)
          worktrees = Database.immediateTransaction((db) => {
            admit(db)
            assertDeletionTree(db, sessionID, root.projectID, ids, boundTaskRootSessionIDs)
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
            const deletedSessionInfos = db
              .select()
              .from(SessionTable)
              .where(and(eq(SessionTable.project_id, root.projectID), inArray(SessionTable.id, ids)))
              .all()
              .map(sessionFromRow)
            const targets = sessionDeletionWorktrees(db, root.projectID, ids)
            for (const task of tasksForDelete) appendTaskDeletedBoundaryInTransaction(db, task)
            const toPublish = deletedSessionInfos.length > 0 ? deletedSessionInfos : [root]
            const occurrenceBySessionID = new Map<string, string>()
            for (const deletedSession of toPublish) {
              const publication = publishSessionDeletionInTransaction(db, deletedSession)
              occurrenceBySessionID.set(deletedSession.id, publication.occurrenceID)
            }
            for (const id of ids) {
              appendSessionDeletedBoundaryInTransaction(db, id, occurrenceBySessionID.get(id))
            }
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
        const deletedSessionInfos = db
          .select()
          .from(SessionTable)
          .where(and(eq(SessionTable.project_id, root.projectID), inArray(SessionTable.id, ids)))
          .all()
          .map(sessionFromRow)
        const deletedInfoByID = new Map(deletedSessionInfos.map((info) => [info.id, info]))
        const deletionBoundaries = claim.authority.leases.map((lease) =>
          ProtocolStore.authorizePhysicalSessionDeletionInTransaction({
            sessionID: lease.sessionID,
            cleanupOperationID: cleanupPlan.manifest.operationID,
            leaseID: lease.leaseID,
            ownerOccurrenceID: claim.authority.ownerOccurrenceID,
            now: Date.now(),
            info: deletedInfoByID.get(lease.sessionID),
          }),
        )
        deleteSettledSessionTreeRows(db, {
          sessionID,
          projectID: root.projectID,
          expectedSessionIDs: ids,
        })
        const toPublish = deletedSessionInfos.length > 0 ? deletedSessionInfos : [root]
        const occurrenceBySessionID = new Map<string, string>()
        for (const deletedSession of toPublish) {
          const publication = publishSessionDeletionInTransaction(db, deletedSession)
          occurrenceBySessionID.set(deletedSession.id, publication.occurrenceID)
        }
        for (const boundary of deletionBoundaries) {
          ProtocolStore.appendPhysicalSessionDeletedInTransaction(boundary, {
            occurrenceID: occurrenceBySessionID.get(boundary.sessionID),
          })
        }
        Database.effect(() => Database.incrementalVacuum())
      })
      committed = true
      const residue = [...runtimeResidue.values(), ...await cleanupCommittedSessionDeletion(cleanupPlan, claim.authority)]
      const retainedWorktrees = Database.use((db) =>
        sessionDeletionRetainedWorktrees(
          db,
          root.projectID,
          deletionSessions.map((session) => session.directory),
          cleanupPlan.manifest.targets.flatMap((target) => (target.worktree ? [target.worktree.directory] : [])),
        ),
      )
      return SessionDeleteResult.parse({
        ok: true,
        status: residue.length > 0 ? "physically_deleted_with_residue" : "physically_deleted",
        sessionID,
        sessionHistoryRetained: false,
        authorizationAuditRetained: true,
        cleanupOperationID: cleanupPlan.manifest.operationID,
        residue,
        ...(retainedWorktrees.length > 0 ? { retainedWorktrees } : {}),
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
        const retainedWorktrees = Database.use((db) =>
          sessionDeletionRetainedWorktrees(
            db,
            root.projectID,
            deletionSessions.map((session) => session.directory),
            cleanupPlan.manifest.targets.flatMap((target) => (target.worktree ? [target.worktree.directory] : [])),
          ),
        )
        return SessionDeleteResult.parse({
          ok: true,
          status: runtimeResidue.size + winner.residue.length > 0 ? "physically_deleted_with_residue" : "physically_deleted",
          sessionID,
          sessionHistoryRetained: false,
          authorizationAuditRetained: true,
          cleanupOperationID: winner.operationID,
          residue: [...runtimeResidue.values(), ...winner.residue],
          ...(retainedWorktrees.length > 0 ? { retainedWorktrees } : {}),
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
