import { randomUUID } from "node:crypto"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"
import { GlobalBus } from "@/bus/global"
import { PermissionAuthority } from "@/permission/authority"
import { Question } from "@/question"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { provideInitializedProjectExecution } from "@/project/independent-project-execution"
import { RuntimeExecutionSettlement } from "@/runtime/execution-settlement"
import {
  createHarnessEventStream,
  createHarnessLiveEventStream,
  HarnessOpSchema,
  type HarnessEvent,
  type HarnessEventStreamOptions,
  type HarnessEventStreamSource,
  type HarnessLiveEvent,
  type HarnessLiveStreamOptions,
  type HarnessOp,
  type HarnessPort,
  type HarnessSessionSnapshot,
  type HarnessSubmissionReceipt,
  type HarnessTransientLiveEvent,
} from "@/runtime/harness-protocol"
import { SubagentRuntime } from "@/runtime/subagent-runtime"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import { awaitWithAbort } from "@/util/abort"
import { Log } from "@/util/log"
import { sliceUtf16 } from "@/util/utf8"
import { Database } from "@/storage/db"
import {
  assertSessionExecutionNotArchived,
  assertSessionExecutionNotArchivedInTransaction,
} from "./archive-target"
import { Session } from "."
import { SessionCompaction } from "./compaction"
import { CompactionHandoff } from "./compaction-handoff"
import { SessionControl } from "./control"
import { SessionContext } from "./context"
import { SessionEventLog } from "./event-log"
import { SessionInbox } from "./inbox"
import { SessionInboxRunner } from "./inbox-runner"
import { settleOwnerlessCancelledSessions } from "./ownerless-cancellation"
import { pauseChatContinuousGoalOnAbort } from "@/continuous-goal/store"
import { CompactionCancelledError, findCompactionCancelledError } from "./loop-compaction-control"
import { Message } from "./message"
import { EffectiveConfig } from "@/config/effective"
import { Provider } from "@/provider/provider"
import { preflightInboxSelection } from "./inbox-admission"
import { MessageStore } from "./message-store"
import { SessionPrompt } from "./prompt/execution"
import { SessionPromptState } from "./prompt/state"
import { sessionDeletionEventID, sessionExistsInProjectGeneration } from "./retention-read"
import { SessionStatus } from "./status"
import { createExecutionCancellationOrigin, isExecutionCancellationError } from "./prompt/cancellation"
import { waitManagedSubagents } from "./subagent-wait"
import { cancelManagedSubagent, discardManagedSubagent } from "./subagent-worktree"
import { SessionWakeHub } from "./wake-hub"

const log = Log.create({ service: "session.harness-driver" })
const REPLAY_PAGE_SIZE = 128
const EmptySessionCompactionError = SessionCompaction.EmptySessionCompactionError

/**
 * Transport-agnostic bidirectional Harness Session Driver implementing
 * `HarnessPort` (`submit(op)` -> `events(options)` stream) over OpenCorvus's
 * authoritative single-source session, inbox, compaction, subagent, shell, and
 * append-only `SessionEventLog` primitives.
 */
export namespace SessionHarnessDriver {
  const LIVE_HARNESS_EVENT_TYPES = new Set<string>([
    Message.Event.PartRemoved.type,
    Message.Event.AttemptCleanup.type,
    Message.Event.PartDelta.type,
    Message.Event.PartUpdated.type,
    PermissionAuthority.Event.Asked.type,
    SessionStatus.Event.Status.type,
    Session.Event.Error.type,
  ])

  export function open(sessionID: string): HarnessPort {
    const projectID = Instance.project.id
    const projectGeneration = Instance.projectGeneration
    const directory = Instance.directory

    function currentSession() {
      return Database.use((db) => Session.readLiveInTransaction(db, { sessionID, projectID }))
    }

    function busy() {
      return (
        SessionInboxRunner.isDraining(sessionID) ||
        SessionInbox.isSessionActive(sessionID) ||
        SessionPromptState.hasPendingCancellationSettlement(sessionID)
      )
    }

    function eventSource(): HarnessEventStreamSource {
      currentSession()
      return {
        *listAfter(afterSeq, kinds, remaining) {
          // A finite replay ends at the same sequence even if a writer appends
          // while the consumer is suspended between pages.
          const throughSeq = remaining > REPLAY_PAGE_SIZE ? SessionEventLog.latestSeq(sessionID) : undefined
          while (throughSeq === undefined || afterSeq < throughSeq) {
            const limit = Math.min(remaining, REPLAY_PAGE_SIZE)
            const rows = SessionEventLog.list(sessionID, { afterSeq, throughSeq, kinds, limit })
            yield* rows
            if (rows.length < limit || remaining <= limit) return
            afterSeq = rows.at(-1)!.seq
            remaining -= rows.length
          }
        },
        subscribeWake: (listener) => {
          const stopHub = SessionWakeHub.subscribe({
            sessionID,
            projectID,
            directory,
            sources: ["event_log", "status", "inbox", "deleted"],
            onWake: () => listener(),
          })
          const stopCancellation = SessionPromptState.subscribeCancellationSettled(sessionID, () => listener())
          return () => {
            stopCancellation()
            stopHub()
          }
        },
        subscribeExternalWake: (listener) => SessionWakeHub.subscribeExternalDatabase(listener),
        isTerminal: () =>
          sessionDeletionEventID(sessionID) !== undefined ||
          !sessionExistsInProjectGeneration(sessionID, projectID, projectGeneration),
        isBusy: busy,
      }
    }

    return {
      sessionID,
      async submit(rawOp: HarnessOp, options?: { signal?: AbortSignal }): Promise<HarnessSubmissionReceipt> {
        const op = HarnessOpSchema.parse(rawOp)
        options?.signal?.throwIfAborted()
        // Keep interrupt admission and physical cancellation in the same synchronous pass.
        const session = currentSession()
        const submissionID = op.submissionID ?? randomUUID()
        const acceptedAt = Date.now()

        switch (op.type) {
          case "steer":
          case "user_turn": {
            const input = {
              author: op.author ?? "user",
              ...(op.model ? { model: op.model } : {}),
              ...(op.variant !== undefined ? { variant: op.variant } : {}),
              parts: (op.parts?.length ? op.parts : [{ type: "text", text: op.text! }]) as SessionPrompt.PromptInput["parts"],
            }
            // A caller-provided key must select the same durable receipt across idle and restart.
            if (
              op.type === "steer" ||
              (op.wait === false && !op.noReply && !op.messageID && !op.tools && op.includeMcpTools === undefined &&
                !op.format && !op.byteMaterializationProjectID &&
                (op.submissionID !== undefined || busy() || SessionStatus.isActive(sessionID)))
            ) {
              const withdraw = new AbortController()
              using preparation = SessionInboxRunner.preparing(session, reason => withdraw.abort(reason))
              const owner = SessionPromptState.promptPhase(sessionID, session.directory) === "open"
                ? SessionPromptState.promptOwner(sessionID)
                : undefined
              const reqID = op.type === "steer" ? op.requestID ?? op.submissionID : submissionID
              const signals = [withdraw.signal, ...(owner ? [owner] : []), ...(options?.signal ? [options.signal] : [])]
              const identity = await preflightInboxSelection(session, {
                requestID: reqID,
                parts: input.parts,
                agent: op.agent,
                model: op.model,
                variant: op.variant,
                wakeup: op.type === "steer" ? op.wakeup === true : true,
              }, AbortSignal.any(signals))
              const { agentID } = identity
              // A stop or withdrawal during role resolution precedes this admission.
              options?.signal?.throwIfAborted()
              withdraw.signal.throwIfAborted()
              owner?.throwIfAborted()
              const { item, view, position, deduplicated } = SessionInboxRunner.enqueueAndWake({
                ...input,
                sessionID,
                directory: session.directory,
                agent: agentID,
                admitNew: db => Session.readLiveInTransaction(db, { sessionID, projectID: session.projectID }),
                ...(op.type === "steer" ? {
                  requestID: op.requestID ?? op.submissionID,
                  lane: op.lane ?? "next_step",
                  sourceKind: op.sourceKind,
                  metadata: op.metadata,
                  wakeup: op.wakeup === true,
                } : {
                  requestID: submissionID,
                  metadata: op.extra,
                  wakeup: true,
                }),
              })
              return {
                submissionID, sessionID, opType: op.type, acceptedAt,
                latestSeq: SessionEventLog.latestSeq(sessionID),
                detail: {
                  itemID: item.id, lane: item.lane, revision: view.revision, position, deduplicated,
                  ...(op.type === "steer" ? { item, view } : { queuedInInbox: true, pending: position >= 0 }),
                },
              }
            }
            assertSessionExecutionNotArchived(session, op.messageID ?? submissionID)
            const promptInput: SessionPrompt.PromptInput = {
              sessionID,
              noReply: true,
              ...(op.messageID ? { messageID: op.messageID } : {}),
              ...input,
              ...(op.agent ? { agent: op.agent } : {}),
              ...(op.tools ? { tools: op.tools } : {}),
              ...(op.includeMcpTools !== undefined ? { includeMcpTools: op.includeMcpTools } : {}),
              ...(op.format ? { format: op.format as SessionPrompt.PromptInput["format"] } : {}),
              ...(op.extra ? { extra: op.extra } : {}),
              ...(op.byteMaterializationProjectID
                ? { byteMaterializationProjectID: op.byteMaterializationProjectID }
                : {}),
            }
            const receipt = (message: Message.WithParts, pending = false): HarnessSubmissionReceipt => ({
              submissionID, sessionID, opType: op.type, acceptedAt,
              latestSeq: SessionEventLog.latestSeq(sessionID),
              detail: {
                messageID: message.info.id, role: message.info.role,
                ...(pending ? { pending: true } : { reply: message }),
              },
            })
            const preflightNotArchived = (message: Message.User) =>
              Database.use((db) => assertSessionExecutionNotArchivedInTransaction(db, sessionID, message.id))
            if (op.noReply) {
              return receipt(await SessionPrompt.prompt(promptInput, {
                signal: options?.signal,
                preflightBundle: preflightNotArchived,
              }))
            }
            const reservation = RuntimeExecutionSettlement.reserve(
              "session_wake_loop", `harness-user-turn:${sessionID}`,
            )
            try {
              let persisted: Message.WithParts
              {
                using preparation = SessionInboxRunner.preparing(session, reservation.cancel, op.messageID)
                const signal = options?.signal ? AbortSignal.any([reservation.signal, options.signal]) : reservation.signal
                persisted = await SessionPrompt.prompt(promptInput, {
                  signal,
                  preflightBundle: preflightNotArchived,
                })
              }

              // Transfer to the executing turn without yielding to another stop.
              const messageID = persisted.info.id
              const cancellation = SessionPromptState.bindWakeCancellation({
                reservation, sessionID, messageID, directory: session.directory,
                surface: "harness-user-turn", signal: options?.signal,
              })
              const run = SessionContext.provide(session, () =>
                provideInitializedProjectExecution({
                  directory: session.directory,
                  signal: reservation.signal,
                  fn: () => SessionPrompt.withPromptOwnerCapture(
                    sessionID,
                    cancellation.captureSubmittedTurn,
                    () => SessionPrompt.loop({
                      sessionID, reply_to_message_id: messageID, peer_wait_signal: reservation.signal,
                    }),
                    () => reservation.signal.throwIfAborted(),
                  ),
                }),
              ).finally(cancellation.finish)
              const done = op.wait !== false ? run : run.catch(error => {
                if (isExecutionCancellationError(error) || isExecutionCancellationError(reservation.signal.reason)) {
                  log.info("async harness user_turn cancelled", { sessionID, messageID })
                  return
                }
                log.warn("async harness user_turn failed", {
                  sessionID, messageID, error: error instanceof Error ? error.message : String(error),
                })
              })
              SessionInboxRunner.trackTurn(sessionID, {
                kind: "user_turn", directory: session.directory, messageID, reservation, done,
              })
              if (op.wait === false) return receipt(persisted, true)
              // A caller attached behind a different input may withdraw its
              // wait while the already accepted turn continues to completion.
              try {
                return receipt(await awaitWithAbort(run, options?.signal))
              } catch (error) {
                if (reservation.signal.aborted) await Promise.allSettled([run])
                throw error
              }
            } finally {
              // Release an unassigned reservation if admission failed.
              reservation.settle()
            }
          }

          case "interrupt": {
            const wasActive =
              SessionPrompt.hasOwnedPrompt(sessionID, session.directory) || busy()
            const origin = createExecutionCancellationOrigin({
              actor: "user",
              source: "session.abort",
              surface: op.surface ?? "harness-protocol",
              requestID: submissionID,
              reason: op.reason ?? "Session interrupted via HarnessProtocol",
              targetSessionID: session.id,
            })
            if (!op.expectedInputMessageID && !SessionPromptState.localOwnerGeneration(sessionID, session.directory)) {
              Database.immediateTransaction((db) => {
                const controlIDs = SessionControl.pending(sessionID)
                  .filter(
                    (control) =>
                      control.kind === "manual_summarize" ||
                      (op.expectedControlID !== undefined &&
                        control.id === op.expectedControlID &&
                        control.kind === "compaction_request"),
                  )
                  .map((control) => control.id)
                const cancelMessage = origin.reason || "Compaction cancelled"
                SessionControl.cancelPendingUnleasedInTransaction(db, {
                  sessionID,
                  controlIDs,
                  error: `CompactionCancelledError: ${cancelMessage}`,
                  payload: {
                    error_name: "CompactionCancelledError",
                    error_reason: "cancelled",
                    error_message: cancelMessage,
                    error_data: {
                      sessionID,
                      message: cancelMessage,
                      source: origin.source,
                      ...(origin.requestID ? { requestID: origin.requestID } : {}),
                    },
                  },
                })
              })
            }
            if (!op.expectedInputMessageID && !op.expectedControlID) {
              // Persist the owner-control pause before awaiting bounded physical
              // cleanup so a 5s cancellation-wait timeout or crash cannot leave
              // an aborted chat session's Continuous Goal active across restarts.
              pauseChatContinuousGoalOnAbort(session.id)
            }
            const aborted = await SessionInboxRunner.abortSession({
              session,
              origin,
              clearInbox: op.clearInbox === true,
              stopBackground: op.stopBackground === true,
              expectedInputMessageID: op.expectedInputMessageID,
            })
            let settledOwnerless = 0
            if (aborted.aborted && !op.expectedControlID) {
              settledOwnerless = await settleOwnerlessCancelledSessions([session], {
                reason: origin.reason,
                cancellation: origin,
                expectedInputMessageID: op.expectedInputMessageID,
              })
            }
            let cancelledPermissions = 0
            if (aborted.aborted && !op.expectedInputMessageID && !op.expectedControlID) {
              pauseChatContinuousGoalOnAbort(session.id)
              await Question.cancelPendingForSessions({
                projectID: session.projectID,
                sessionIDs: [session.id],
                reason: origin.reason,
              })
              cancelledPermissions = await PermissionAuthority.cancelPendingForSessions(
                [session.id],
                origin.reason,
                "user",
              )
            }
            return {
              submissionID,
              sessionID,
              opType: op.type,
              acceptedAt,
              latestSeq: SessionEventLog.latestSeq(sessionID),
              detail: {
                interrupted:
                  (!op.expectedInputMessageID && wasActive) ||
                  aborted.interrupted ||
                  settledOwnerless > 0 ||
                  cancelledPermissions > 0,
                aborted: aborted.aborted,
                inboxRevision: aborted.view.revision,
              },
            }
          }

          case "compact": {
            assertSessionExecutionNotArchived(session, submissionID)
            const msgs = await Session.messages({ sessionID })
            const lastUser = msgs.findLast(
              (item): item is Message.WithParts & { info: Message.User } => item.info.role === "user",
            )
            if (!lastUser) {
              throw new EmptySessionCompactionError({
                sessionID,
                message: `Cannot compact session ${sessionID}: no real user message found`,
              })
            }
            if (op.model) {
              const config = await EffectiveConfig.effective({ sessionID })
              await Provider.getModel(op.model.providerID, op.model.modelID, { config })
            }
            options?.signal?.throwIfAborted()
            const control = await SessionCompaction.create({
              ...(op.controlID ? { id: op.controlID } : {}),
              sessionID,
              source: lastUser.info,
              explicit: true,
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
              try {
                const settled = await SessionPrompt.loop({
                  sessionID,
                  result_mode: "summary",
                  summary_source_message_id: lastUser.info.id,
                  summary_control_id: control.id,
                  peer_wait_signal: options?.signal,
                })
                settledMessageID = settled.info.id
                validSummary = CompactionHandoff.isCheckpoint(settled)
              } catch (error) {
                const cancelled = findCompactionCancelledError(error, { sessionID, controlID: control.id })
                if (!cancelled) throw error
                let persisted = SessionControl.get(control.id)
                if (persisted?.status === "pending") {
                  SessionControl.cancelPendingUnleased({
                    sessionID,
                    controlIDs: [control.id],
                    error: `CompactionCancelledError: ${cancelled.data.message}`,
                    payload: {
                      error_name: CompactionCancelledError.name,
                      error_reason: "cancelled",
                      error_message: cancelled.data.message,
                      error_data: cancelled.data,
                    },
                  })
                  persisted = SessionControl.get(control.id)
                }
                if (persisted?.status === "consumed") {
                  const committedID = persisted.payload.result_summary_message_id
                  if (typeof committedID === "string") {
                    const committed = await MessageStore.get({ sessionID, messageID: committedID }).catch(() => undefined)
                    if (committed) {
                      settledMessageID = committed.info.id
                      validSummary = CompactionHandoff.isCheckpoint(committed)
                    }
                  }
                }
                if (settledMessageID === undefined) throw cancelled
              }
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
            const target = PermissionAuthority.requireRequest(op.requestID)
            if (target.sessionID !== sessionID) {
              throw new Error(
                `Permission request ${op.requestID} belongs to session ${target.sessionID}, not ${sessionID}`,
              )
            }
            const { resolution, won } = op.userInput
              ? await PermissionAuthority.replyUserWithOutcome({
                  requestID: op.requestID,
                  decision: op.decision,
                  actorID: op.actorID ?? "local-operator",
                  ...(op.message ? { message: op.message } : {}),
                  userInput: op.userInput,
                })
              : await PermissionAuthority.replyWithOutcome({
                  requestID: op.requestID,
                  decision: op.decision,
                  actorID: op.actorID ?? "local-operator",
                  autoReply: op.autoReply === true,
                  ...(op.message ? { message: op.message } : {}),
                })
            const disposition = PermissionAuthority.classifyPermissionReplyDisposition(op.decision, resolution, won)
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
                disposition,
                resolution,
              },
            }
          }

          case "fork": {
            const forked = await Session.fork({
              sessionID,
              signal: options?.signal,
              ...(op.requestID ? { requestID: op.requestID } : {}),
              ...(op.messageID ? { messageID: op.messageID } : {}),
              ...(op.throughMessageID ? { throughMessageID: op.throughMessageID } : {}),
              ...(op.purpose ? { purpose: op.purpose } : {}),
              ...(op.directory ? { directory: op.directory } : {}),
              ...(op.isolation ? { isolation: op.isolation } : {}),
              ...(op.settledOnly !== undefined ? { settledOnly: op.settledOnly } : {}),
              ...(op.title !== undefined ? { title: op.title } : {}),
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
              const page = SubagentRuntime.listManagedRunPage(sessionID)
              return {
                submissionID,
                sessionID,
                opType: op.type,
                acceptedAt,
                latestSeq: SessionEventLog.latestSeq(sessionID),
                detail: { count: page.total, ...page },
              }
            }
            if (op.action === "wait") {
              const { worktrees, ...waited } = await waitManagedSubagents({
                parentSessionID: sessionID,
                sessionIDs: op.sessionIDs ?? [op.sessionID!],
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
                  ...waited,
                  ...(Object.keys(worktrees).length > 0 ? { worktrees } : {}),
                },
              }
            }
            if (op.action === "discard") {
              const discarded = await discardManagedSubagent({
                parentSessionID: sessionID,
                sessionID: op.sessionID!,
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
            const cancelled = await cancelManagedSubagent({
              parentSessionID: sessionID,
              sessionID: op.sessionID!,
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

      async *events(options?: HarnessEventStreamOptions): AsyncIterable<HarnessEvent> {
        yield* createHarnessEventStream(eventSource(), options)
      },

      async *stream(options?: HarnessLiveStreamOptions): AsyncIterable<HarnessLiveEvent> {
        yield* createHarnessLiveEventStream(
          {
            ...eventSource(),
            subscribeLive: (listener: (event: HarnessTransientLiveEvent) => void) => {
              const onGlobalEvent = (envelope: import("@/bus/global").GlobalEvent) => {
                const payload = envelope.payload
                if (!payload || typeof payload.type !== "string") return
                switch (payload.type) {
                  case Message.Event.PartRemoved.type: {
                    const properties = payload.properties as z.output<typeof Message.Event.PartRemoved.properties>
                    if (properties.sessionID !== sessionID) return
                    listener({ version: 1, type: "part_removed", ...properties, timestamp: Date.now() })
                    return
                  }
                  case Message.Event.AttemptCleanup.type: {
                    const properties = payload.properties as z.output<typeof Message.Event.AttemptCleanup.properties>
                    if (properties.sessionID !== sessionID) return
                    listener({ version: 1, type: "attempt_cleanup", ...properties, timestamp: Date.now() })
                    return
                  }
                  case Message.Event.PartDelta.type: {
                    const props = payload.properties as z.output<typeof Message.Event.PartDelta.properties>
                    if (props.sessionID !== sessionID) return
                    if (props.partType !== "text" && props.partType !== "reasoning") return
                    listener({
                      version: 1,
                      type: props.partType === "reasoning" ? "reasoning_delta" : "text_delta",
                      sessionID,
                      messageID: props.messageID,
                      partID: props.partID,
                      delta: props.delta,
                      value: props.value,
                      timestamp: Date.now(),
                    })
                    return
                  }
                  case Message.Event.PartUpdated.type: {
                    const props = payload.properties as z.output<typeof Message.Event.PartUpdated.properties>
                    const part = props.part
                    if (part.sessionID !== sessionID || part.type !== "tool") return
                    const state = part.state
                    listener({
                      version: 1,
                      type: "tool_progress",
                      sessionID,
                      messageID: part.messageID,
                      partID: part.id,
                      callID: part.callID,
                      tool: part.tool,
                      status: state.status,
                      ...(state.status === "running" || state.status === "completed"
                        ? {
                            ...(state.title ? { title: state.title } : {}),
                            ...(state.metadata ? { metadata: state.metadata } : {}),
                          }
                        : {}),
                      ...(state.status === "completed" ? { outputPreview: sliceUtf16(state.output, 0, 512) } : {}),
                      ...(state.status === "error"
                        ? {
                            error: state.failure.message,
                            ...(state.metadata ? { metadata: state.metadata } : {}),
                          }
                        : {}),
                      timestamp: Date.now(),
                    })
                    return
                  }
                  case PermissionAuthority.Event.Asked.type: {
                    const req = payload.properties as z.output<typeof PermissionAuthority.Event.Asked.properties>
                    if (req.sessionID !== sessionID) return
                    listener({
                      version: 1,
                      type: "permission_asked",
                      sessionID,
                      requestID: req.id,
                      messageID: req.messageID,
                      toolCallID: req.toolCallID,
                      toolName: req.toolName,
                      effectClass: req.effectClass,
                      summary: req.summary,
                      choices: [...req.choices],
                      projectGrantEligible: req.projectGrantEligible,
                      timestamp: req.timeCreated,
                    })
                    return
                  }
                  case SessionStatus.Event.Status.type: {
                    const props = payload.properties as z.output<typeof SessionStatus.Event.Status.properties>
                    if (props.sessionID !== sessionID) return
                    const status = props.status
                    listener({
                      version: 1,
                      type: "status",
                      sessionID,
                      inputMessageID: props.inputMessageID,
                      status:
                        status.type === "terminal"
                          ? {
                              type: "terminal",
                              reason: status.reason,
                              ...(status.error !== undefined ? { error: status.error } : {}),
                              ...(status.final_message_id !== undefined ? { finalMessageID: status.final_message_id } : {}),
                            }
                          : status.type === "retry"
                            ? {
                                type: "retry",
                                attempt: status.attempt,
                                message: status.message,
                                next: status.next,
                              }
                            : { type: status.type },
                      timestamp: Date.now(),
                    })
                    return
                  }
                  case Session.Event.Error.type: {
                    const props = payload.properties as z.output<typeof Session.Event.Error.properties>
                    if (props.sessionID !== sessionID) return
                    const err = props.error as { name?: string; data?: { message?: unknown } }
                    const message =
                      typeof err.data?.message === "string"
                        ? err.data.message
                        : (props.summary ?? err.name ?? "Unknown session error")
                    listener({
                      version: 1,
                      type: "error",
                      sessionID,
                      name: err.name ?? "SessionError",
                      message,
                      ...(props.summary ? { summary: props.summary } : {}),
                      timestamp: Date.now(),
                    })
                    return
                  }
                }
              }
              GlobalBus.on("event", onGlobalEvent, {
                matches: (envelope) =>
                  typeof envelope.payload?.type === "string" &&
                  LIVE_HARNESS_EVENT_TYPES.has(envelope.payload.type) &&
                  typeof envelope.directory === "string" &&
                  (envelope.directory === directory || Project.samePath(envelope.directory, directory)),
              })
              return () => {
                GlobalBus.off("event", onGlobalEvent)
              }
            },
          },
          options,
        )
      },

      async snapshot(): Promise<HarnessSessionSnapshot> {
        const session = currentSession()
        return {
          sessionID,
          title: session.title,
          directory: session.directory,
          latestSeq: SessionEventLog.latestSeq(sessionID),
          busy: busy(),
          pendingInboxCount: SessionInbox.pendingCount(sessionID, { includeClaim: true }),
          pendingDirectMessageCount: MessageStore.pendingInputCount(sessionID),
          activeBackgroundProcesses: BackgroundProcessRegistry.runningCount(sessionID),
          activePersistentShells: PersistentShellRegistry.openCount(sessionID),
          managedSubagents: SubagentRuntime.observeManagedRuns(sessionID).length,
        }
      },
    }
  }
}
