// Executable callers enter through session/prompt, which installs the application bindings.
import z from "zod"
import { Identifier } from "../id/id"
import { Message } from "./message"
import { MessageStore } from "./message-store"

import { Session } from "."
import { SessionContext } from "./context"
import type { Provider } from "../provider/provider"
import type { Tool as AITool } from "ai"
import { SessionControl } from "./control"

import { Instance } from "../project/instance"
import { InstanceLifecycleContext } from "../project/instance-lifecycle-context"
import { EffectiveConfig } from "@/config/effective"

import { fn } from "@opencorvus-ai/util/fn"

import { SessionProcessor } from "./processor"
import type { ProviderToolNameOwner } from "@/tool/provider-name-authority"
import { SessionStatus } from "./status"
import type { SessionAgentRuntime } from "@/agent/session-agent-runtime"
import { SessionPromptLoopFinishedError, SessionPromptState } from "./prompt/state"
import { SessionPromptOwner } from "./prompt/owner"
import { isExecutionCancellationError, type ExecutionCancellationError } from "./prompt/cancellation"
import { runSessionPrompt } from "./prompt/run"
import { muteAISdkWarnings } from "@/runtime/ai-sdk-warnings"
import type { Config } from "@/config/config"
import { SessionRuntimeContractStore, type SessionRuntimeContract as RuntimeContract } from "./runtime-contract"
import type { HarnessGrantSet } from "@/capability/harness-projection"
import {
  prepareProviderTool as prepareProviderToolImpl,
  resolveToolSurface,
  visibleChatSkillNames,
  type TurnToolSurfaceCache,
} from "@/tool/surface-resolver"
import type { PermissionAuthority } from "@/permission/authority"
import type { Question } from "@/question"
import {
  createPermissionContinuationRunner,
  type PermissionLoopHandoff,
  type PermissionContinuationOutcome as SessionPermissionContinuationOutcome,
} from "./permission-continuation"
import {
  createQuestionContinuationRunner,
  type QuestionContinuationOutcome as SessionQuestionContinuationOutcome,
} from "./question-continuation"
import { prepareProjectedPermissionRuntime } from "@/agent/projected-permission-runtime"
import {
  readReplyForAdmission,
  completedReplyToUserMessage,
  isCompletedReplyToUserMessage,
  isSettledReplyToUserMessage,
  throwIfOperatorStoppedInput,
} from "./completed-reply"
import {
  collectLoopState,
  createStructuredOutputTool as createStructuredOutputToolImpl,
  currentUnacceptedInputBatch,
  failedAcceptedInputBatch,
  lastRequestTokenUsage as lastRequestTokenUsageImpl,
  partitionPendingDelivery,
  structuredOutputReservation,
  summarizeModelMessagePayloads as summarizeModelMessagePayloadsImpl,
} from "@/runtime/agent-loop"
import {
  assertTaskRootCompletedReplyIntegrity,
  createTaskRootTurnCoordinator,
  taskRootAssistantCommittedDecision,
} from "@/orchestrator/task-root-turn-adapter"
import { orchestratorDecisionToolAllowsMultiple } from "@/engine/decision-tool-names"
import {
  hasPendingConversationInbox,
  recoverDeadInboxOwnerOnStart,
  resolveMissionSearchAuthority,
  settleInboxOnLoopExit,
} from "./conversation-turn-adapter"
import * as compactionControl from "./loop-compaction-control"
import * as stepHooks from "./loop-step-hooks"
import * as turn from "./loop-turn"
import {
  FailedReplyReplayAdvancedError as replyAdvancedError,
  waitForPeerPromptOwner,
  beginStandby,
  resolvePromptFinalMessage,
  terminalizeIncompleteAssistant,
  waitForUserMessage,
  installStandbyObserver,
} from "./loop-wait"
import { acquireControlLease } from "@/engine/control-lease"
import { executeActiveTurn, type Standby } from "./loop-active-turn"

function acquireCompactionLease(targetID: string, ownerOccurrenceID: string, leaseMilliseconds: number) {
  return acquireControlLease({
    target: "session_control",
    targetID,
    ownerOccurrenceID,
    now: Date.now(),
    leaseMilliseconds,
  })
}

const {
  actionableControlKinds,
  settledSummaryForControl,
  summaryControl,
  summaryControlFailure,
  executeCompactionControl,
  completedCompactionControlDisposition,
} = compactionControl
const { log, enterLoop, state, flushCallbacks, finish, fireStepHook } = stepHooks
const { projectMemoryContext } = turn
type SummaryTarget = compactionControl.SummaryTarget

muteAISdkWarnings()

// An attempt to close an incomplete assistant can itself hit the stop
// fence. Preserve that request even when publication joins both failures.
function activationCancellation(error: unknown): ExecutionCancellationError | undefined {
  if (isExecutionCancellationError(error) && error.source === "dispatch_preparation" &&
    error.origin.causationEventID && error.origin.wakeID) return error
  if (error instanceof AggregateError) {
    for (const cause of error.errors) {
      const stop = activationCancellation(cause)
      if (stop) return stop
    }
  }
}

export { visibleChatSkillNames }

export namespace SessionLoop {
  export const FailedReplyReplayAdvancedError = replyAdvancedError

  export const finalizeResolvedToolSkillSurface = turn.finalizeResolvedToolSkillSurface
  export const skillSurfaceForResolvedTools = turn.skillSurfaceForResolvedTools
  export const capabilityProjectionForResolvedTools = turn.capabilityProjectionForResolvedTools
  export const executionCoordinatorForResolvedTools = turn.executionCoordinatorForResolvedTools
  export const coordinateResolvedToolExecutionSurface = turn.coordinateResolvedToolExecutionSurface

  export type SessionRuntimeContract = RuntimeContract

  export function getSessionRuntimeContract(sessionID: string): SessionRuntimeContract | undefined {
    return SessionRuntimeContractStore.get(sessionID)
  }

  export const sessionKindRequiresRuntimeContract = turn.sessionKindRequiresRuntimeContract
  export const validateSessionRuntimeContractForContinuation = turn.validateSessionRuntimeContractForContinuation

  export type StepHookEvent = stepHooks.StepHookEvent
  export type StepHook = stepHooks.StepHook
  export const setStepHook = stepHooks.setStepHook
  export const withStepHook = stepHooks.withStepHook

  export const predictiveCompactionDecision = turn.predictiveCompactionDecision

  export const prepareProviderTool = prepareProviderToolImpl
  export const summarizeModelMessagePayloads = summarizeModelMessagePayloadsImpl
  export const lastRequestTokenUsage = lastRequestTokenUsageImpl
  export const completedCompactionForSource = compactionControl.completedCompactionForSource
  export const compactionMaterial = compactionControl.compactionMaterial
  export const resolveOccurrenceHarnessGrants = turn.resolveOccurrenceHarnessGrants
  export const terminalizeRecoveredIncompleteAssistant = compactionControl.terminalizeRecoveredIncompleteAssistant
  export const createStructuredOutputTool = createStructuredOutputToolImpl

  export const LoopInput = z.object({
    sessionID: Identifier.schema("session"),
    resume_existing: z.boolean().optional(),
    resume_mission_from: Identifier.schema("protocol_event").optional(),
    result_mode: z.enum(["reply", "summary"]).optional(),
    reply_to_message_id: Identifier.schema("message").optional(),
    summary_source_message_id: Identifier.schema("message").optional(),
    summary_control_id: Identifier.schema("session_control").optional(),
    retry_failed_reply: z.boolean().optional(),
    // A caller may leave admission or a reply wait without cancelling another execution.
    peer_wait_signal: z.instanceof(AbortSignal).optional(),
  })

  export const loop = fn(LoopInput, (input) => runLoop(input))

  /** Queue drivers need one owner to execute the work, not a reply attachment. */
  export function drainInbox(
    sessionID: string,
    inboxWake: SessionPromptOwner.InboxWake,
    options?: { signal: AbortSignal; resumeFrom?: string },
  ) {
    return runLoop(
      { sessionID, resume_mission_from: options?.resumeFrom, peer_wait_signal: options?.signal },
      inboxWake,
    )
  }

  type LoopRequest = z.infer<typeof LoopInput> & {
    permissionHandoff?: PermissionLoopHandoff
  }
  function runLoop(input: LoopRequest): Promise<Message.WithParts>
  function runLoop(
    input: LoopRequest,
    inboxWake: SessionPromptOwner.InboxWake,
  ): Promise<Message.WithParts | "handed_off">
  async function runLoop(input: LoopRequest, inboxWake?: SessionPromptOwner.InboxWake) {
    const { sessionID } = input
    const resultMode = input.result_mode ?? "reply"
    if (resultMode === "summary" && (!input.summary_source_message_id || !input.summary_control_id)) {
      throw new Error(`Session ${sessionID} summary result requires its exact source Message and control identities`)
    }
    const session = await Session.getInProject({ sessionID, projectID: Instance.project.id })
    return Session.withoutProcessorWrites(() =>
      SessionContext.provide(session, () => runLoopWithSession(session, input, inboxWake)),
    )
  }

  async function runLoopWithSession(
    session: Session.Info,
    input: LoopRequest,
    inboxWake?: SessionPromptOwner.InboxWake,
  ) {
    const { sessionID, resume_existing } = input
    const admissionContract = SessionRuntimeContractStore.get(sessionID)
    const resultMode = input.result_mode ?? "reply"
    const directory = session.directory

    let admitted: Exclude<Awaited<ReturnType<typeof enterLoop>>, { existingOwner: SessionPromptOwner.Authority }>
    while (true) {
      const candidate = await enterLoop({
        sessionID,
        directory,
        resumeExisting: resume_existing === true,
        waitSignal: input.permissionHandoff?.owner ?? input.peer_wait_signal,
        inboxWake,
        resultMode,
        replyToMessageID: input.reply_to_message_id,
        summaryControlID: input.summary_control_id,
      })
      if (!("existingOwner" in candidate)) {
        admitted = candidate
        break
      }
      if (inboxWake) return "handed_off" as const
      if (resume_existing) {
        throw new SessionPromptLoopFinishedError(sessionID)
      }
      const joined = await waitForPeerPromptOwner({
        sessionID,
        resultMode,
        replyToMessageID: input.reply_to_message_id,
        summarySourceMessageID: input.summary_source_message_id,
        summaryControlID: input.summary_control_id,
        retryFailedReply: input.retry_failed_reply === true,
        authority: candidate.existingOwner,
        signal: input.peer_wait_signal,
      })
      if (joined.type === "result") {
        if (input.reply_to_message_id)
          SessionRuntimeContractStore.replayWake(sessionID, admissionContract, input.reply_to_message_id)
        return joined.message
      }
    }
    const { abort, startedOwner, firstResult } = admitted
    // Replay and cancellation can reject the attachment while admission is
    // still awaiting cleanup. Callers receive the original promise or error.
    void firstResult.catch(() => undefined)
    if (input.permissionHandoff && input.permissionHandoff.owner !== abort) {
      // A stale admission cannot reject callbacks attached to a newer owner.
      throw new SessionPromptLoopFinishedError(sessionID)
    }
    const hasContinuationWork = (
      result?: Message.WithParts,
      mode: "reply" | "summary" = "reply",
      summaryControlID?: string,
    ): boolean =>
      Boolean(
        abort &&
          !abort.aborted &&
          ((result !== undefined &&
            SessionPromptState.hasCallbacksBeyondResult(sessionID, result, directory, mode, summaryControlID)) ||
            (result === undefined &&
              mode === "summary" &&
              summaryControlID !== undefined &&
              (SessionPromptState.hasCallbacksBeyondSummaryControl(sessionID, directory, summaryControlID) ||
                MessageStore.hasPendingInput(sessionID))) ||
            SessionControl.hasPending(sessionID, { kinds: actionableControlKinds }) ||
            SessionRuntimeContractStore.hasPendingWake(sessionID) ||
            hasPendingConversationInbox(session)),
      )

    const publishTerminalResult = (
      result: Message.WithParts,
      mode: "reply" | "summary",
      summaryControlID?: string,
    ): boolean => {
      if (!abort || state(directory)[sessionID]?.abort.signal !== abort) return false
      const continueWork = hasContinuationWork(result, mode, summaryControlID)
      if (continueWork) SessionStatus.markContinuingPromptGeneration(sessionID, abort)
      else {
        SessionStatus.clearContinuingPromptGeneration(sessionID, abort)
        SessionPromptState.beginTermination(sessionID, abort, directory)
      }
      flushCallbacks(sessionID, result, directory, mode, summaryControlID)
      return continueWork
    }
    try {
      if (resultMode === "summary" && input.summary_source_message_id && input.summary_control_id) {
        const persistedSummary = await settledSummaryForControl({
          sessionID,
          sourceMessageID: input.summary_source_message_id,
          controlID: input.summary_control_id,
        })
        if (persistedSummary) {
          if (!startedOwner) {
            flushCallbacks(sessionID, persistedSummary, directory, "summary", input.summary_control_id)
            return persistedSummary
          }
          if (!publishTerminalResult(persistedSummary, "summary", input.summary_control_id)) {
            await finish(sessionID, abort, directory)
            return persistedSummary
          }
        }
      }
      if (input.reply_to_message_id) {
        const retry = input.retry_failed_reply === true
        const { reply: persistedReply, advancedFailureID } = readReplyForAdmission(
          sessionID,
          input.reply_to_message_id,
          retry ? "retry" : startedOwner ? "settled" : "success",
        )
        // The prior owner can finish between the peer's last read and local admission.
        if (retry || !persistedReply) throwIfOperatorStoppedInput(sessionID, input.reply_to_message_id, persistedReply)
        if (persistedReply && (!retry || isCompletedReplyToUserMessage(persistedReply, input.reply_to_message_id))) {
          SessionRuntimeContractStore.replayWake(sessionID, admissionContract, input.reply_to_message_id)
          if (startedOwner) {
            if (!publishTerminalResult(persistedReply, "reply")) {
              await finish(sessionID, abort, directory)
              return firstResult
            }
          } else {
            flushCallbacks(sessionID, persistedReply, directory, "reply")
          }
        }
        if (advancedFailureID) {
          const replayError = new FailedReplyReplayAdvancedError({
            sessionID,
            messageID: input.reply_to_message_id,
            failedAssistantMessageID: advancedFailureID,
          })
          SessionPromptState.rejectAttachedCallbacks(
            sessionID,
            replayError,
            directory,
            resultMode,
            input.reply_to_message_id,
            input.summary_control_id,
          )
          if (!startedOwner) return firstResult
        }
      }
      if (!abort) return firstResult
      if (!resume_existing) {
        await terminalizeRecoveredIncompleteAssistant(sessionID)
        recoverDeadInboxOwnerOnStart(session)
      }
    } catch (error) {
      if (abort && !resume_existing) SessionPromptState.beginTermination(sessionID, abort, directory)
      if (admissionContract) SessionRuntimeContractStore.failConsumedWake(sessionID, error, admissionContract)
      if (abort && !resume_existing) {
        await finish(sessionID, abort, directory, error)
      } else {
        SessionPromptState.rejectAttachedCallbacks(
          sessionID,
          error,
          directory,
          resultMode,
          input.reply_to_message_id,
          input.summary_control_id,
        )
      }
      throw error
    }

    const lifecycle = InstanceLifecycleContext.use()

    const runInActiveInstance = async <Result>(fn: () => Promise<Result>): Promise<Result> => {
      const active = await lifecycle.reenter({
        directory,
        fn: async () => ({ value: await fn() }),
      })
      if (!active) {
        throw new Error(`Session ${sessionID} prompt turn cannot re-enter released instance ${directory}`)
      }
      return active.value
    }

    const finalizePrompt = async (
      replyToMessageID?: string,
      summary?: { message: Message.WithParts; controlID: string },
    ): Promise<boolean> => {
      const updateContinuingBeforeSettlement = (
        result?: Message.WithParts,
        mode: "reply" | "summary" = "reply",
        summaryControlID?: string,
      ) => {
        if (hasContinuationWork(result, mode, summaryControlID)) {
          SessionStatus.markContinuingPromptGeneration(sessionID, abort)
        } else {
          SessionStatus.clearContinuingPromptGeneration(sessionID, abort)
        }
      }
      if (summary) {
        updateContinuingBeforeSettlement(summary.message, "summary", summary.controlID)
        await SessionStatus.settleAcceptedExecutionOccurrence(sessionID, abort)
        return publishTerminalResult(summary.message, "summary", summary.controlID)
      }
      if (replyToMessageID) {
        const reply = await completedReplyToUserMessage(sessionID, replyToMessageID, true)
        if (!reply) {
          SessionStatus.clearContinuingPromptGeneration(sessionID, abort)
          await SessionStatus.settleAcceptedExecutionOccurrence(sessionID, abort)
          await assertTaskRootCompletedReplyIntegrity({ sessionID, replyToMessageID })
          throw new Error(`Session ${sessionID} completed without a durable reply to ${replyToMessageID}`)
        }
        updateContinuingBeforeSettlement(reply, "reply")
        await SessionStatus.settleAcceptedExecutionOccurrence(sessionID, abort)
        return publishTerminalResult(reply, "reply")
      }
      const selected = await resolvePromptFinalMessage({ sessionID, abort, resultMode })
      if (selected) {
        updateContinuingBeforeSettlement(selected.message, selected.resultMode, input.summary_control_id)
        await SessionStatus.settleAcceptedExecutionOccurrence(sessionID, abort)
        return publishTerminalResult(selected.message, selected.resultMode, input.summary_control_id)
      }
      SessionStatus.clearContinuingPromptGeneration(sessionID, abort)
      await SessionStatus.settleAcceptedExecutionOccurrence(sessionID, abort)
      SessionPromptState.beginTermination(sessionID, abort, directory)
      return false
    }

    const rejectCallbacks = (error: unknown) => {
      const current = state(directory)[sessionID]
      if (current?.abort.signal !== abort) return
      for (const callback of current.callbacks) callback.reject(error)
      current.callbacks = []
    }

    let terminalPublished = false
    let failureStatus: Extract<SessionStatus.Info, { type: "terminal" }> | undefined
    const publishTerminal = async (error: unknown) => {
      // A locally cancelled prompt already has a receipt and a settlement owner.
      if (isExecutionCancellationError(abort.reason)) return true
      const stop = activationCancellation(error)
      if (isExecutionCancellationError(error) && !stop) return true
      if (stop) {
        const occurrence = SessionStatus.executionOccurrence(sessionID)
        if (occurrence?.owner !== abort) return true
        log.info("Task stop fenced active execution", { sessionID, diagnostic: stop.diagnostic })
        await SessionStatus.set(sessionID, { type: "terminal", reason: "aborted", error: stop.origin.reason }, {
          promptGenerationOwner: abort, inputMessageID: occurrence.inputMessageID, taskID: stop.origin.taskID,
        })
        return true
      }
      failureStatus ??= {
        type: "terminal",
        reason: abort.aborted ? "aborted" : "error",
        error: error instanceof Error ? error.message : String(error),
      }
      await SessionStatus.set(sessionID, failureStatus, { promptGenerationOwner: abort })
      return true
    }

    const deliverSummary = async (target: SummaryTarget) => {
      const control = summaryControl(target)
      if (control.status === "failed") {
        const continueWork = hasContinuationWork(undefined, "summary", control.id)
        if (continueWork) {
          SessionStatus.markContinuingPromptGeneration(sessionID, abort)
        } else {
          SessionStatus.clearContinuingPromptGeneration(sessionID, abort)
        }
        await SessionStatus.settleAcceptedExecutionOccurrence(sessionID, abort)
        if (!continueWork) {
          SessionPromptState.beginTermination(sessionID, abort, directory)
        }
        SessionPromptState.rejectAttachedCallbacks(
          sessionID,
          summaryControlFailure(control),
          directory,
          "summary",
          undefined,
          control.id,
        )
        return continueWork
      }
      const message = await settledSummaryForControl(target, control)
      if (!message)
        throw new Error(
          `Session ${sessionID} completed compaction without a durable summary for ${target.sourceMessageID}`,
        )
      if (control.kind === "manual_summarize") {
        return finalizePrompt(undefined, { message, controlID: target.controlID })
      }
      flushCallbacks(sessionID, message, directory, "summary", target.controlID)
      return true
    }

    void (async () => {
      let standby: Standby | undefined
      let permissionWait = false
      try {
        input.permissionHandoff?.started()
        const taskRootCoordinator = createTaskRootTurnCoordinator()
        while (true) {
          const runActiveTurn = () =>
            executeActiveTurn({
              input,
              session,
              abort,
              inboxWake,
              standby,
              taskRootCoordinator,
              acquireCompactionLease,
              resolveTools,
              deliverSummary,
              finalizePrompt,
            })
          const runAcceptedTurn = async () => {
            try {
              while (true) {
                const outcome = await runActiveTurn()
                if (outcome.type === "stop" && !outcome.finalized && (await finalizePrompt())) continue
                return outcome
              }
            } catch (caught) {
              let error = activationCancellation(caught) ?? caught
              SessionPromptState.beginTermination(sessionID, abort, directory)
              try {
                await terminalizeIncompleteAssistant({
                  sessionID,
                  owner: abort,
                  error,
                }).catch(failure => {
                  const stop = activationCancellation(failure)
                  if (!stop) throw failure
                  error = stop
                })
                try {
                  terminalPublished = await publishTerminal(error)
                } catch (publicationError) {
                  // Re-enter with the original execution error. A subscriber's
                  // failure must not become the next terminal's cause.
                  log.warn("retrying session terminal publication during settlement", {
                    sessionID,
                    error: publicationError instanceof Error ? publicationError.message : String(publicationError),
                  })
                }
              } finally {
                rejectCallbacks(error)
              }
              throw error
            }
          }
          const outcome = standby
            ? await runInActiveInstance(runAcceptedTurn)
            : await lifecycle.runAsActivity(runAcceptedTurn)

          if (outcome.type === "permission-wait") {
            // The permission continuation owns the next turn. Closing transfers
            // the durable inbox revision without publishing a terminal reply.
            permissionWait = true
            SessionPromptState.beginTermination(sessionID, abort, directory)
            break
          }
          if (outcome.type === "stop") break
          standby = outcome
          await lifecycle.runOutside(async () => outcome.waitForWake)
          if (SessionPromptState.leaveStandby(sessionID, abort)) break
          if (abort.aborted) {
            if (SessionStatus.isActive(sessionID)) {
              await runInActiveInstance(finalizePrompt)
            }
            break
          }
        }
      } catch (caught) {
        const e = activationCancellation(caught) ?? caught
        SessionPromptState.beginTermination(sessionID, abort, directory)
        if (state(directory)[sessionID]?.abort.signal === abort)
          SessionRuntimeContractStore.failConsumedWake(sessionID, e)
        if (!terminalPublished) {
          try {
            if (!(await lifecycle.reenter({ directory, fn: () => publishTerminal(e) }))) {
              log.error("session prompt terminal status could not re-enter released instance", {
                sessionID,
                directory,
                error: e instanceof Error ? e.message : String(e),
              })
            }
          } catch (publicationError) {
            log.error("session prompt terminal status publication failed during loop settlement", {
              sessionID,
              directory,
              error: publicationError instanceof Error ? publicationError.message : String(publicationError),
              originalError: e instanceof Error ? e.message : String(e),
            })
          }
        }
        rejectCallbacks(e)
      } finally {
        const s = state(directory)[sessionID]
        const closing = s?.abort.signal === abort ? SessionRuntimeContractStore.get(sessionID) : undefined
        try {
          const resumed = s?.abort.signal === abort && (await finish(sessionID, abort, directory))
          if (closing) {
            if (abort.aborted) SessionRuntimeContractStore.failConsumedWake(sessionID, abort.reason, closing)
            else SessionRuntimeContractStore.settleConsumedWake(sessionID, closing)
          }
          if (!resumed && !permissionWait) await settleInboxOnLoopExit({ session, directory })
        } catch (error) {
          if (closing) SessionRuntimeContractStore.failConsumedWake(sessionID, error, closing)
          log.error("session prompt resources failed to settle", {
            sessionID,
            directory,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      }
    })().catch((error) => {
      if (admissionContract) SessionRuntimeContractStore.failConsumedWake(sessionID, error, admissionContract)
      log.error("detached session prompt loop failed to converge", {
        sessionID,
        directory,
        error: error instanceof Error ? error.message : String(error),
      })
    })

    return firstResult
  }

  export async function resolveTools(input: {
    agent: SessionAgentRuntime
    agentID: string
    model: Provider.Model
    session: Session.Info
    tools?: Record<string, boolean>
    includeMcpTools?: boolean
    processor: SessionProcessor.Info
    extra?: Record<string, unknown>
    messages: Message.WithParts[]
    config: Config.Info
    harnessGrants: HarnessGrantSet
    occurrenceID: string
    reservedProviderTools?: readonly {
      name: string
      owner: ProviderToolNameOwner
      tool: AITool
    }[]
    surfaceCache?: TurnToolSurfaceCache
  }) {
    const retainedAssistant = input.messages.find((message) => message.info.id === input.processor.message.id)
    const committedDecision = retainedAssistant ? taskRootAssistantCommittedDecision(retainedAssistant) : undefined
    return resolveToolSurface({
      ...input,
      committedDecision,
      committedDecisionAllowsMultiple: committedDecision
        ? orchestratorDecisionToolAllowsMultiple(committedDecision)
        : undefined,
      prompt: (promptInput) => runSessionPrompt(promptInput, { loop }),
      resolveLiveGrants: async () => {
        const liveConfig = await EffectiveConfig.effective({ sessionID: input.session.id })
        const liveGrants = await resolveOccurrenceHarnessGrants({
          runtimeContract: getSessionRuntimeContract(input.session.id),
          agentID: input.agentID,
          session: input.session,
          agent: input.agent,
          config: liveConfig,
          includeMcpTools: input.includeMcpTools,
        })
        return { grants: liveGrants, config: liveConfig }
      },
      resolveMissionSearchAuthority,
    })
  }

  export type PermissionContinuationOutcome = SessionPermissionContinuationOutcome
  export type QuestionContinuationOutcome = SessionQuestionContinuationOutcome

  const runPermissionContinuation = createPermissionContinuationRunner({
    resolveOccurrenceHarnessGrants,
    resolveTools,
    structuredOutputReservation,
    prepareProjectedPermissionRuntime,
    resumeLoop: (input, permissionHandoff) => runLoop({ ...input, permissionHandoff }),
  })

  const runQuestionContinuation = createQuestionContinuationRunner({
    resumeLoop: (input, permissionHandoff) => runLoop({ ...input, permissionHandoff }),
  })

  export function resumePermissionContinuation(
    request: PermissionAuthority.Request,
    options?: import("./permission-continuation").PermissionContinuationOptions,
  ): Promise<PermissionContinuationOutcome> {
    return runPermissionContinuation(request, options)
  }

  export function resumeQuestionContinuation(
    request: Question.Request,
    terminal: Exclude<Question.TerminalPublication, { type: "question.abandoned" }>,
    options?: import("./question-continuation").QuestionContinuationOptions,
  ): Promise<QuestionContinuationOutcome> {
    return runQuestionContinuation(request, terminal, options)
  }

  export const TestHooks = {
    fireStepHook,
    collectLoopState,
    partitionPendingDelivery,
    currentUnacceptedInputBatch,
    failedAcceptedInputBatch,
    completedCompactionControlDisposition,
    executeCompactionControl: (input: {
      sessionID: string
      control: SessionControl.Record
      run: (leaseSignal: AbortSignal) => Promise<import("./compaction").SessionCompaction.ProcessResult>
    }) => executeCompactionControl({ ...input, ownerGeneration: Identifier.ascending("call") }, acquireCompactionLease),
    isSettledReplyToUserMessage,
    projectMemoryContext,
    waitForUserMessage,
    beginStandby,
    installStandbyObserver,
  }
}
