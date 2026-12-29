import { permissionAttemptIdentity as attemptID } from "./ledger-facts"
import { type ProjectDeletionAdmission } from "@/project/instance"
import { Database, and, asc, eq, inArray, sql } from "@/storage/db"
import { PermissionLedgerTable } from "./permission.sql"
import { SessionDeletionRuntimeNotSettledError } from "@/session/deletion-cleanup"
import { afterSessionDeletionBatchSelectedForTest, awaitWithinSessionDeletionDeadline, permissionSessionOwner, settlePendingTermination, releaseDecisionWaiters, resumeRequest } from "./authority-execution"
import { requestFromRow } from "./authority-ledger"
import { assertSessionDeletionDeadline, awaitExecutionSettlement } from "./authority-effects"
import * as AuthorityContracts from "./authority-contracts"
import * as AuthorityPolicy from "./authority-policy"
import * as AuthorityEffects from "./authority-effects"
import * as AuthorityExecution from "./authority-execution"

export namespace PermissionAuthority {
  export const Identity = AuthorityContracts.Identity
  export const Mode = AuthorityContracts.Mode
  export type Mode = AuthorityContracts.Mode
  export const Decision = AuthorityContracts.Decision
  export type Decision = AuthorityContracts.Decision
  export const Request = AuthorityContracts.Request
  export type Request = AuthorityContracts.Request
  export const LedgerEvent = AuthorityContracts.LedgerEvent
  export const Reply = AuthorityContracts.Reply
  export type Reply = AuthorityContracts.Reply
  export const UserReply = AuthorityContracts.UserReply
  export type UserReply = AuthorityContracts.UserReply
  export const Resolution = AuthorityContracts.Resolution
  export type Resolution = AuthorityContracts.Resolution
  export const Reconciliation = AuthorityContracts.Reconciliation
  export type Reconciliation = AuthorityContracts.Reconciliation
  export const Event = AuthorityContracts.Event
  export const isWorkspaceAutoAdmitted = AuthorityPolicy.isWorkspaceAutoAdmitted
  export type InvocationIdentity = AuthorityContracts.InvocationIdentity
  export const McpTask = AuthorityContracts.McpTask
  export type McpTask = AuthorityContracts.McpTask
  export const requireMcpExecutionContext = AuthorityEffects.requireMcpExecutionContext
  export const markMcpTaskResultReceived = AuthorityEffects.markMcpTaskResultReceived
  export const recordMcpTask = AuthorityEffects.recordMcpTask
  export const authorizeAndExecute = AuthorityExecution.authorizeAndExecute
  export const reply = AuthorityExecution.reply
  export const replyUser = AuthorityExecution.replyUser
  export const replyWithOutcome = AuthorityExecution.replyWithOutcome
  export const replyUserWithOutcome = AuthorityExecution.replyUserWithOutcome
  export const ReplyDisposition = AuthorityContracts.ReplyDisposition
  export type ReplyDisposition = AuthorityContracts.ReplyDisposition
  export const classifyPermissionReplyDisposition = AuthorityContracts.classifyPermissionReplyDisposition
  export const requireRequest = AuthorityExecution.requireRequest
  export const list = AuthorityExecution.list
  export const resumeExactContinuation = AuthorityExecution.resumeExactContinuation
  export const retireMessageContinuations = AuthorityExecution.retireMessageContinuations
  export const approvedMessageContinuations = AuthorityExecution.approvedMessageContinuations
  export const resumeApprovedContinuations = AuthorityExecution.resumeApprovedContinuations
  export const history = AuthorityExecution.history
  export const grants = AuthorityExecution.grants
  export const revoke = AuthorityExecution.revoke
  export const expire = AuthorityExecution.expire
  export const settleStale = AuthorityExecution.settleStale
  export const reconcileExecution = AuthorityExecution.reconcileExecution
  export const assertRequestsSettledForSessionsInTransaction = AuthorityExecution.assertRequestsSettledForSessionsInTransaction
  export const TestHooks = AuthorityExecution.TestHooks
  export const reconcileInterruptedAttempts = AuthorityExecution.reconcileInterruptedAttempts
  export const RejectedError = AuthorityContracts.RejectedError
  export type RejectedError = AuthorityContracts.RejectedError
  export const PermissionIdentityCollisionError = AuthorityContracts.PermissionIdentityCollisionError
  export type PermissionIdentityCollisionError = AuthorityContracts.PermissionIdentityCollisionError
  export const PermissionPausedError = AuthorityContracts.PermissionPausedError
  export type PermissionPausedError = AuthorityContracts.PermissionPausedError
  export const OutcomeUnknownError = AuthorityContracts.OutcomeUnknownError
  export type OutcomeUnknownError = AuthorityContracts.OutcomeUnknownError
  export const ExecutionAlreadySucceededError = AuthorityContracts.ExecutionAlreadySucceededError
  export type ExecutionAlreadySucceededError = AuthorityContracts.ExecutionAlreadySucceededError
  export const StaleContinuationError = AuthorityContracts.StaleContinuationError
  export type StaleContinuationError = AuthorityContracts.StaleContinuationError


  export async function cancelPendingForSession(
    sessionID: string,
    reason: string,
    actorID = "system",
  ): Promise<number> {
    return cancelPendingForSessions([sessionID], reason, actorID)
  }

  export async function cancelPendingForSessions(
    sessionIDs: readonly string[],
    reason: string,
    actorID = "system",
    options: {
      maxBatchesPerPage?: number
      deadline?: number
      requestIDs?: readonly string[]
      projectDeletionAdmission?: ProjectDeletionAdmission
      skipOrphanSettlement?: boolean
    } = {},
  ): Promise<number> {
    const uniqueSessionIDs = [...new Set(sessionIDs)]
    let cancelled = 0
    for (let offset = 0; offset < uniqueSessionIDs.length; offset += 64) {
      const sessionPage = uniqueSessionIDs.slice(offset, offset + 64)
      const maxBatches = options.maxBatchesPerPage ?? Number.POSITIVE_INFINITY
      for (let batch = 0; batch < maxBatches; batch++) {
        if (options.deadline !== undefined && Date.now() >= options.deadline) {
          throw new SessionDeletionRuntimeNotSettledError(
            `Session deletion Permission settlement exceeded its deadline for ${sessionPage[0]}`,
          )
        }
        const pending = Database.use((db) =>
          db
            .select()
            .from(PermissionLedgerTable)
            .where(
              and(
                eq(PermissionLedgerTable.event_type, "requested"),
                inArray(PermissionLedgerTable.session_id, sessionPage),
                options.requestIDs === undefined ? undefined : sql`${PermissionLedgerTable.request_id}
                  IN (SELECT value FROM json_each(${JSON.stringify(options.requestIDs)}))`,
                sql`NOT EXISTS (
                  SELECT 1
                  FROM permission_ledger AS decision
                  WHERE decision.decision_slot = ${PermissionLedgerTable.request_id}
                )`,
              ),
            )
            .orderBy(asc(sql`rowid`))
            .limit(64)
            .all(),
        )
        if (pending.length === 0) break
        if (afterSessionDeletionBatchSelectedForTest) {
          await awaitWithinSessionDeletionDeadline(
            Promise.resolve(
              afterSessionDeletionBatchSelectedForTest({
                sessionIDs: sessionPage,
                requestIDs: pending.map((row) => row.request_id),
              }),
            ),
            options.deadline,
            `preparing Permission settlement for ${sessionPage[0]}`,
          )
        }
        for (const row of pending) {
          assertSessionDeletionDeadline(options.deadline, `settling Permission request ${row.request_id}`)
          const request = requestFromRow(row)
          const owner = permissionSessionOwner(request)
          if (!owner) throw new Error(`Permission ${request.id} has no owning Session in Project ${request.projectID}`)
          const { settled, won } = await settlePendingTermination(request, "cancelled", {
            decision_scope: "invocation",
            actor_id: actorID,
            reason,
          }, owner)
          const waiterCount = await awaitWithinSessionDeletionDeadline(
            releaseDecisionWaiters(request, owner, options.projectDeletionAdmission),
            options.deadline,
            `releasing Permission waiters for ${request.id}`,
          )
          if (won) {
            cancelled += 1
            if (!waiterCount && !options.projectDeletionAdmission && !options.skipOrphanSettlement) {
              // No live in-process tool waiter owns this cancelled invocation anymore
              // (e.g. cold-recovered standalone permission wait). Settle the tool
              // outcome and unfinished assistant message through the single
              // permission-continuation authority so transcripts converge immediately.
              const { runWithInitializedIndependentProject } = await import("@/project/independent-project-execution")
              await awaitWithinSessionDeletionDeadline(
                runWithInitializedIndependentProject({ directory: owner.directory, fn: () => resumeRequest(request) }),
                options.deadline,
                `settling cancelled Permission request ${request.id}`,
              )
            }
            continue
          }
          if (["denied", "cancelled", "stale"].includes(settled.event_type)) continue
          if (!waiterCount) {
            // An approval that committed during cancellation still owns its
            // execution. Resume that exact invocation under its own Project.
            const { runWithInitializedIndependentProject } = await import("@/project/independent-project-execution")
            await awaitWithinSessionDeletionDeadline(
              runWithInitializedIndependentProject({ directory: owner.directory, fn: () => resumeRequest(request) }),
              options.deadline,
              `resuming Permission request ${request.id}`,
            )
          }
          await awaitExecutionSettlement(attemptID(request.id), { deletionDeadline: options.deadline })
        }
      }
    }
    return cancelled
  }
}
