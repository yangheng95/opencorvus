import { randomUUID } from "node:crypto"
import { clearRewindCursorForSession } from "@/engine/rewind"
import { PermissionAuthority } from "@/permission/authority"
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
import { Session } from "."
import { SessionCompaction } from "./compaction"
import { CompactionHandoff } from "./compaction-handoff"
import { SessionEventLog } from "./event-log"
import { SessionInbox } from "./inbox"
import { SessionInboxRunner } from "./inbox-runner"
import type { Message } from "./message"
import { SessionPrompt } from "./prompt"
import { createExecutionCancellationOrigin } from "./prompt/cancellation"
import { SessionWakeHub } from "./wake-hub"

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
        const session = await Session.get(sessionID)

        switch (op.type) {
          case "user_turn": {
            const reply = await SessionPrompt.prompt(
              {
                sessionID,
                author: "user",
                ...(op.agent ? { agent: op.agent } : {}),
                ...(op.model ? { model: op.model } : {}),
                ...(op.variant ? { variant: op.variant } : {}),
                ...(op.system ? { system: op.system } : {}),
                ...(op.tools ? { tools: op.tools } : {}),
                ...(op.noReply !== undefined ? { noReply: op.noReply } : {}),
                parts: [{ type: "text", text: op.text }],
              },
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
              },
            }
          }

          case "steer": {
            const enqueued = SessionInboxRunner.enqueueAndWake({
              sessionID,
              directory: session.directory,
              requestID: submissionID,
              lane: op.lane ?? "next_step",
              sourceKind: "user",
              author: "user",
              agent: op.agent ?? "coding",
              ...(op.model ? { model: op.model } : {}),
              parts: [{ type: "text", text: op.text }],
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
              },
            }
          }

          case "interrupt": {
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
            const resolution = await PermissionAuthority.reply({
              requestID: op.requestID,
              decision: op.decision,
              actorID: op.actorID ?? "local-operator",
              autoReply: false,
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
              },
            }
          }

          case "fork": {
            const forked = await Session.fork({
              sessionID,
              ...(op.messageID ? { messageID: op.messageID } : {}),
              ...(op.purpose ? { purpose: op.purpose } : {}),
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
                },
              }
            }
            if (!op.sessionID) {
              throw new Error("HarnessOp 'subagent' with action='cancel' requires sessionID")
            }
            const cancelled = await SubagentRuntime.cancelManagedRun({
              parentSessionID: sessionID,
              sessionID: op.sessionID,
            })
            return {
              submissionID,
              sessionID,
              opType: op.type,
              acceptedAt,
              latestSeq: SessionEventLog.latestSeq(sessionID),
              detail: { snapshot: cancelled },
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
            subscribeWake: (listener) =>
              SessionWakeHub.subscribe({
                sessionID,
                sources: ["event_log", "status"],
                onWake: () => listener(),
              }),
            subscribeExternalWake: (listener) => SessionWakeHub.subscribeExternalDatabase(listener),
            isBusy: () => SessionInbox.isSessionActive(sessionID),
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
          busy: SessionInbox.isSessionActive(sessionID),
          pendingInboxCount: inbox.nextStep.length + inbox.nextTurn.length,
          activeBackgroundProcesses,
          activePersistentShells,
          managedSubagents,
        }
      },
    }
  }
}
