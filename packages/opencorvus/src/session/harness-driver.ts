import { randomUUID } from "node:crypto"
import { clearRewindCursorForSession } from "@/engine/rewind"
import { PermissionAuthority } from "@/permission/authority"
import { provideInitializedProjectExecution } from "@/project/independent-project-owner"
import { RuntimeExecutionSettlement } from "@/runtime/execution-settlement"
import {
  createHarnessEventStream,
  HarnessOpSchema,
  type HarnessEvent,
  type HarnessEventStreamOptions,
  type HarnessOp,
  type HarnessPort,
  type HarnessSessionSnapshot,
  type HarnessSubmissionReceipt,
} from "@/runtime/harness-protocol"
import { SubagentRuntime } from "@/runtime/subagent-runtime"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import { Log } from "@/util/log"
import { Session } from "."
import { SessionCompaction } from "./compaction"
import { CompactionHandoff } from "./compaction-handoff"
import { SessionContext } from "./context"
import { SessionEventLog } from "./event-log"
import { SessionInbox } from "./inbox"
import { SessionInboxRunner } from "./inbox-runner"
import type { Message } from "./message"
import { SessionPrompt } from "./prompt"
import { createExecutionCancellationOrigin, isExecutionCancellationError } from "./prompt/cancellation"
import {
  assertOwnedChildSession,
  cancelManagedSubagent,
  discardManagedSubagent,
  inspectSubagentWorktree,
  type SubagentWorktreeSummary,
} from "./subagent-worktree"
import { SessionWakeHub } from "./wake-hub"

const log = Log.create({ service: "session.harness-driver" })
const activeAsyncUserTurns = new Map<string, number>()
const asyncTurnWakeListeners = new Map<string, Set<() => void>>()

function hasActiveAsyncUserTurn(sessionID: string): boolean {
  return (activeAsyncUserTurns.get(sessionID) ?? 0) > 0
}

function notifyAsyncTurnWake(sessionID: string): void {
  const listeners = asyncTurnWakeListeners.get(sessionID)
  if (!listeners) return
  for (const listener of [...listeners]) {
    listener()
  }
}

function subscribeAsyncTurnWake(sessionID: string, listener: () => void): () => void {
  let listeners = asyncTurnWakeListeners.get(sessionID)
  if (!listeners) {
    listeners = new Set()
    asyncTurnWakeListeners.set(sessionID, listeners)
  }
  listeners.add(listener)
  return () => {
    listeners?.delete(listener)
    if (listeners && listeners.size === 0) {
      asyncTurnWakeListeners.delete(sessionID)
    }
  }
}

/**
 * Transport-agnostic bidirectional Harness Session Driver implementing
 * `HarnessPort` (`submit(op)` -> `events(options)` stream) over OpenCorvus's
 * authoritative single-source session, inbox, compaction, subagent, shell, and
 * append-only `SessionEventLog` primitives.
 */
export namespace SessionHarnessDriver {
  export function open(sessionID: string): HarnessPort {
    return {
      sessionID,
      async submit(rawOp: HarnessOp, options?: { signal?: AbortSignal }): Promise<HarnessSubmissionReceipt> {
        const op = HarnessOpSchema.parse(rawOp)
        const submissionID = op.submissionID ?? randomUUID()
        const acceptedAt = Date.now()

        switch (op.type) {
          case "user_turn": {
            const session = await Session.get(sessionID)
            const parts = (
              op.parts && op.parts.length > 0 ? op.parts : [{ type: "text", text: op.text! }]
            ) as SessionPrompt.PromptInput["parts"]
            const promptInput: SessionPrompt.PromptInput = {
              sessionID,
              ...(op.messageID ? { messageID: op.messageID } : {}),
              author: op.author ?? "user",
              ...(op.agent ? { agent: op.agent } : {}),
              ...(op.model ? { model: op.model } : {}),
              ...(op.variant ? { variant: op.variant } : {}),
              ...(op.tools ? { tools: op.tools } : {}),
              ...(op.includeMcpTools !== undefined ? { includeMcpTools: op.includeMcpTools } : {}),
              ...(op.format ? { format: op.format as SessionPrompt.PromptInput["format"] } : {}),
              ...(op.extra ? { extra: op.extra } : {}),
              ...(op.byteMaterializationProjectID
                ? { byteMaterializationProjectID: op.byteMaterializationProjectID }
                : {}),
              ...(op.noReply !== undefined ? { noReply: op.noReply } : {}),
              parts,
            }
            if (op.wait === false && op.noReply !== true) {
              const persisted = await SessionPrompt.prompt(
                {
                  ...promptInput,
                  noReply: true,
                },
                options?.signal ? { signal: options.signal } : undefined,
              )
              const reservation = RuntimeExecutionSettlement.reserve(
                "session_wake_loop",
                `harness-user-turn:${sessionID}`,
              )
              let promptOwner: AbortSignal | undefined
              reservation.onCancel((reason) => {
                if (!promptOwner) return
                try {
                  SessionPrompt.cancelOwned(sessionID, session.directory, promptOwner, {
                    origin: isExecutionCancellationError(reason)
                      ? reason.origin
                      : createExecutionCancellationOrigin({
                          actor: "runtime",
                          source: "process.shutdown",
                          surface: "harness-user-turn",
                          reason: reason instanceof Error ? reason.message : String(reason),
                          targetSessionID: sessionID,
                        }),
                  })
                } catch (error) {
                  log.warn("async harness user_turn cancellation failed", {
                    sessionID,
                    error: error instanceof Error ? error.message : String(error),
                  })
                }
              })
              const turnSignal = options?.signal
                ? AbortSignal.any([options.signal, reservation.signal])
                : reservation.signal

              activeAsyncUserTurns.set(sessionID, (activeAsyncUserTurns.get(sessionID) ?? 0) + 1)
              notifyAsyncTurnWake(sessionID)
              const turnRun = SessionContext.provide(session, () =>
                provideInitializedProjectExecution({
                  directory: session.directory,
                  signal: turnSignal,
                  fn: () =>
                    SessionPrompt.withPromptOwnerCapture(
                      sessionID,
                      (owner) => {
                        promptOwner = owner
                      },
                      () =>
                        SessionPrompt.loop({
                          sessionID,
                          reply_to_message_id: persisted.info.id,
                        }),
                    ),
                }),
              )
                .catch((error) => {
                  if (isExecutionCancellationError(error) || isExecutionCancellationError(reservation.signal.reason)) {
                    log.info("async harness user_turn cancelled", {
                      sessionID,
                      messageID: persisted.info.id,
                    })
                    return
                  }
                  log.warn("async harness user_turn failed", {
                    sessionID,
                    messageID: persisted.info.id,
                    error: error instanceof Error ? error.message : String(error),
                  })
                })
                .finally(() => {
                  const remaining = (activeAsyncUserTurns.get(sessionID) ?? 1) - 1
                  if (remaining <= 0) activeAsyncUserTurns.delete(sessionID)
                  else activeAsyncUserTurns.set(sessionID, remaining)
                  notifyAsyncTurnWake(sessionID)
                })
              reservation.settleWith(turnRun)
              return {
                submissionID,
                sessionID,
                opType: op.type,
                acceptedAt,
                latestSeq: SessionEventLog.latestSeq(sessionID),
                detail: {
                  messageID: persisted.info.id,
                  role: persisted.info.role,
                  pending: true,
                },
              }
            }
            const reply = await SessionPrompt.prompt(
              promptInput,
              options?.signal ? { signal: options.signal } : undefined,
            )
            return {
              submissionID,
              sessionID,
              opType: op.type,
              acceptedAt,
              latestSeq: SessionEventLog.latestSeq(sessionID),
              detail: {
                messageID: reply.info.id,
                role: reply.info.role,
                reply,
              },
            }
          }

          case "steer": {
            const session = await Session.get(sessionID)
            const parts = (
              op.parts && op.parts.length > 0 ? op.parts : [{ type: "text", text: op.text! }]
            ) as Parameters<typeof SessionInboxRunner.enqueueAndWake>[0]["parts"]
            const explicitRequestID = op.requestID ?? op.submissionID
            const enqueued = SessionInboxRunner.enqueueAndWake({
              sessionID,
              directory: session.directory,
              ...(explicitRequestID ? { requestID: explicitRequestID } : {}),
              lane: op.lane ?? "next_step",
              sourceKind: op.sourceKind ?? "user",
              author: op.author ?? "user",
              agent: op.agent ?? "coding",
              ...(op.model ? { model: op.model } : {}),
              parts,
              ...(op.metadata ? { metadata: op.metadata } : {}),
              wakeup: op.wakeup === true,
            })
            return {
              submissionID,
              sessionID,
              opType: op.type,
              acceptedAt,
              latestSeq: SessionEventLog.latestSeq(sessionID),
              detail: {
                itemID: enqueued.item.id,
                lane: enqueued.item.lane,
                revision: enqueued.view.revision,
                deduplicated: enqueued.deduplicated,
                position: enqueued.position,
                item: enqueued.item,
                view: enqueued.view,
              },
            }
          }

          case "interrupt": {
            const session = await Session.get(sessionID)
            const wasActive =
              SessionPrompt.hasOwnedPrompt(sessionID, session.directory) || SessionInbox.isSessionActive(sessionID)
            const origin = createExecutionCancellationOrigin({
              actor: "user",
              source: "session.abort",
              surface: op.surface ?? "harness-protocol",
              requestID: submissionID,
              reason: op.reason ?? "Session interrupted via HarnessProtocol",
              targetSessionID: session.id,
            })
            const aborted = await SessionInboxRunner.abortSession({
              session,
              origin,
              clearInbox: op.clearInbox === true,
            })
            return {
              submissionID,
              sessionID,
              opType: op.type,
              acceptedAt,
              latestSeq: SessionEventLog.latestSeq(sessionID),
              detail: {
                interrupted: wasActive,
                aborted: aborted.aborted,
                inboxRevision: aborted.view.revision,
              },
            }
          }

          case "compact": {
            const session = await Session.get(sessionID)
            await clearRewindCursorForSession(sessionID)
            const msgs = await Session.messages({ sessionID })
            const lastUser = msgs.findLast(
              (item): item is Message.WithParts & { info: Message.User } => item.info.role === "user",
            )
            if (!lastUser) {
              throw new Error(`Cannot compact session ${sessionID}: no real user message found`)
            }
            const control = await SessionCompaction.create({
              sessionID,
              source: lastUser.info,
              auto: op.auto ?? false,
              overflow: false,
              ...(op.focus ? { focus: op.focus } : {}),
              ...(op.model ? { model: op.model } : {}),
            })
            let settledMessageID: string | undefined
            let validSummary: boolean | undefined
            const shouldSettle =
              op.wait === true || (op.wait !== false && !SessionPrompt.hasOwnedPrompt(sessionID, session.directory))
            if (shouldSettle) {
              const settled = await SessionPrompt.loop({
                sessionID,
                result_mode: "summary",
                summary_source_message_id: lastUser.info.id,
                summary_control_id: control.id,
              })
              settledMessageID = settled.info.id
              validSummary =
                settled.info.role === "assistant" && CompactionHandoff.isValidSummaryMessage(settled.info)
            }
            return {
              submissionID,
              sessionID,
              opType: op.type,
              acceptedAt,
              latestSeq: SessionEventLog.latestSeq(sessionID),
              detail: {
                controlID: control.id,
                kind: control.kind,
                ...(settledMessageID ? { summaryMessageID: settledMessageID } : {}),
                ...(validSummary !== undefined ? { validSummary } : {}),
              },
            }
          }

          case "permission_reply": {
            const target = PermissionAuthority.getRequest(op.requestID)
            if (!target) {
              throw new Error(`Permission request not found: ${op.requestID}`)
            }
            if (target.sessionID !== sessionID) {
              throw new Error(
                `Permission request ${op.requestID} belongs to session ${target.sessionID}, not ${sessionID}`,
              )
            }
            const resolution = op.userInput
              ? await PermissionAuthority.replyUser({
                  requestID: op.requestID,
                  decision: op.decision,
                  actorID: op.actorID ?? "local-operator",
                  ...(op.message ? { message: op.message } : {}),
                  userInput: op.userInput,
                })
              : await PermissionAuthority.reply({
                  requestID: op.requestID,
                  decision: op.decision,
                  actorID: op.actorID ?? "local-operator",
                  autoReply: op.autoReply === true,
                  ...(op.message ? { message: op.message } : {}),
                })
            return {
              submissionID,
              sessionID,
              opType: op.type,
              acceptedAt,
              latestSeq: SessionEventLog.latestSeq(sessionID),
              detail: {
                requestID: resolution.request.id,
                decision: resolution.decision,
                eventID: resolution.eventID,
                tool: resolution.request.toolName,
                resolution,
              },
            }
          }

          case "fork": {
            const forked = await Session.fork({
              sessionID,
              ...(op.messageID ? { messageID: op.messageID } : {}),
              ...(op.purpose ? { purpose: op.purpose } : {}),
              ...(op.directory ? { directory: op.directory } : {}),
            })
            return {
              submissionID,
              sessionID,
              opType: op.type,
              acceptedAt,
              latestSeq: SessionEventLog.latestSeq(sessionID),
              detail: {
                forkedSessionID: forked.id,
                session: forked,
              },
            }
          }

          case "subagent": {
            await Session.get(sessionID)
            if (op.action === "list") {
              const runs = SubagentRuntime.listManagedRuns(sessionID)
              return {
                submissionID,
                sessionID,
                opType: op.type,
                acceptedAt,
                latestSeq: SessionEventLog.latestSeq(sessionID),
                detail: { count: runs.length, runs },
              }
            }
            if (op.action === "wait") {
              const targets = op.sessionIDs ?? (op.sessionID ? [op.sessionID] : [])
              if (targets.length === 0) {
                throw new Error("HarnessOp 'subagent' with action='wait' requires sessionID or sessionIDs")
              }
              const waited = await SubagentRuntime.waitManagedRuns({
                parentSessionID: sessionID,
                sessionIDs: targets,
                waitMs: op.waitMs,
                signal: options?.signal,
              })
              const worktrees: Record<string, SubagentWorktreeSummary> = {}
              for (const snap of waited.snapshots) {
                if (snap.status === "running") continue
                const owned = await assertOwnedChildSession(sessionID, snap.sessionID).catch(() => undefined)
                if (!owned) continue
                const summary = await inspectSubagentWorktree(owned.delegation)
                if (summary) worktrees[snap.sessionID] = summary
              }
              return {
                submissionID,
                sessionID,
                opType: op.type,
                acceptedAt,
                latestSeq: SessionEventLog.latestSeq(sessionID),
                detail: {
                  allSettled: waited.allSettled,
                  timedOut: waited.timedOut,
                  snapshots: waited.snapshots,
                  ...(Object.keys(worktrees).length > 0 ? { worktrees } : {}),
                },
              }
            }
            if (op.action === "discard") {
              if (!op.sessionID) {
                throw new Error("HarnessOp 'subagent' with action='discard' requires sessionID")
              }
              const discarded = await discardManagedSubagent({
                parentSessionID: sessionID,
                sessionID: op.sessionID,
                reason: `Discarded via HarnessProtocol subagent(action="discard") by parent session ${sessionID}`,
              })
              return {
                submissionID,
                sessionID,
                opType: op.type,
                acceptedAt,
                latestSeq: SessionEventLog.latestSeq(sessionID),
                detail: {
                  snapshot: discarded.snapshot,
                  hadWorktree: discarded.had_worktree,
                  worktreeCleanedUp: discarded.worktree_cleaned_up,
                  worktreePath: discarded.worktree_path,
                  discardedCommits: discarded.discarded_commits,
                  discardedFiles: discarded.discarded_files,
                },
              }
            }
            if (!op.sessionID) {
              throw new Error("HarnessOp 'subagent' with action='cancel' requires sessionID")
            }
            const cancelled = await cancelManagedSubagent({
              parentSessionID: sessionID,
              sessionID: op.sessionID,
              reason: `Interrupted via HarnessProtocol subagent(action="cancel") by parent session ${sessionID}`,
            })
            return {
              submissionID,
              sessionID,
              opType: op.type,
              acceptedAt,
              latestSeq: SessionEventLog.latestSeq(sessionID),
              detail: {
                snapshot: cancelled.snapshot,
                cancelled: cancelled.cancelled,
                alreadySettled: cancelled.already_settled,
                ...(cancelled.worktree ? { worktree: cancelled.worktree } : {}),
              },
            }
          }
        }
      },

      events(options?: HarnessEventStreamOptions): AsyncIterable<HarnessEvent> {
        return createHarnessEventStream(
          {
            listAfter: (afterSeq, kinds) =>
              SessionEventLog.list(sessionID, {
                afterSeq,
                ...(kinds && kinds.length > 0 ? { kinds } : {}),
              }),
            subscribeWake: (listener) => {
              const unsubHub = SessionWakeHub.subscribe({
                sessionID,
                sources: ["event_log", "status"],
                onWake: () => listener(),
              })
              const unsubAsync = subscribeAsyncTurnWake(sessionID, listener)
              return () => {
                unsubHub()
                unsubAsync()
              }
            },
            subscribeExternalWake: (listener) => SessionWakeHub.subscribeExternalDatabase(listener),
            isBusy: () => SessionInbox.isSessionActive(sessionID) || hasActiveAsyncUserTurn(sessionID),
          },
          options,
        )
      },

      async snapshot(): Promise<HarnessSessionSnapshot> {
        const session = await Session.get(sessionID)
        const inbox = SessionInbox.view(sessionID)
        const activeBackgroundProcesses = BackgroundProcessRegistry.list(sessionID).filter(
          (item) => item.status === "running",
        ).length
        const activePersistentShells = PersistentShellRegistry.list(sessionID).length
        const managedSubagents = SubagentRuntime.listManagedRuns(sessionID).length
        return {
          sessionID,
          title: session.title,
          directory: session.directory,
          latestSeq: SessionEventLog.latestSeq(sessionID),
          busy: SessionInbox.isSessionActive(sessionID) || hasActiveAsyncUserTurn(sessionID),
          pendingInboxCount: inbox.nextStep.length + inbox.nextTurn.length,
          activeBackgroundProcesses,
          activePersistentShells,
          managedSubagents,
        }
      },
    }
  }
}
