// Executable callers enter through session/prompt, which installs the application bindings.
import { canonicalWireSha256 } from "@/util/canonical-digest"
import z from "zod"
import { Identifier } from "../id/id"
import { Message } from "./message"
import { MessageStore } from "./message-store"
import { completedControllerFrontier } from "@/continuous-goal/store"
import { NotFoundError } from "@/storage/db"
import { Session } from "."
import { SessionContext } from "./context"
import type { Provider } from "../provider/provider"
import type { Tool as AITool } from "ai"
import { SessionCompaction } from "./compaction"
import { SessionControl } from "./control"
import { SessionEventLog } from "./event-log"
import { SessionInbox } from "./inbox"
import { SessionWakeHub } from "./wake-hub"
import { acquireControlLease, activeControlLeaseInTransaction } from "@/engine/control-lease"
import { Instance } from "../project/instance"
import { InstanceLifecycleContext } from "../project/instance-lifecycle-context"
import { SystemPrompt } from "./system"
import { EffectiveConfig } from "@/config/effective"
import { NamedError } from "@opencorvus-ai/util/error"
import { fn } from "@opencorvus-ai/util/fn"
import { awaitWithAbort } from "@/util/abort"
import { SessionProcessor } from "./processor"
import type { ProviderToolNameOwner } from "@/tool/provider-name-authority"
import { SessionStatus } from "./status"
import { ensureTitle } from "./prompt/title"
import { Database } from "@/storage/db"
import type { SessionAgentRuntime } from "@/agent/session-agent-runtime"
import { SessionPromptLoopFinishedError, SessionPromptReplyError, SessionPromptState } from "./prompt/state"
import { SessionPromptOwner } from "./prompt/owner"
import { isExecutionCancellationError } from "./prompt/cancellation"
import { runSessionPrompt } from "./prompt/run"
import { muteAISdkWarnings } from "@/runtime/ai-sdk-warnings"
import type { Config } from "@/config/config"
import { RsiRuntimeHealth } from "@/rsi/runtime-health"
import { ensureSessionGenomePin } from "@/rsi/session-pin"
import { GenomeTreeCache } from "@/rsi/tree-cache"
import { SessionRuntimeContractStore, type SessionRuntimeContract as RuntimeContract } from "./runtime-contract"
import type { HarnessGrantSet } from "@/capability/harness-projection"
import {
  createTurnToolSurfaceCache,
  prepareProviderTool as prepareProviderToolImpl,
  resolveToolSurface,
  visibleChatSkillNames,
  type TurnToolSurfaceCache,
} from "@/tool/surface-resolver"
import { timelineMessageOrderKey } from "@/timeline/order"
import type { PermissionAuthority } from "@/permission/authority"
import {
  createPermissionContinuationRunner,
  type PermissionContinuationOutcome as SessionPermissionContinuationOutcome,
} from "./permission-continuation"
import { prepareProjectedPermissionRuntime } from "@/agent/projected-permission-runtime"
import {
  readReplyForAdmission,
  continuationInputs,
  consumedTurnSteps,
  continuationSource,
  completedReplyToUserMessage,
  inputStopError,
  isCompletedReplyToUserMessage,
  isSettledReplyToUserMessage,
  operatorInputStop,
  operatorStoppedInputIDs,
  settledRecoveryReplyExistsInTransaction,
  throwIfOperatorStoppedInput,
} from "./completed-reply"
import {
  AgentLoop,
  collectLoopState,
  createStructuredOutputTool as createStructuredOutputToolImpl,
  currentUnacceptedInputBatch,
  failedAcceptedInputBatch,
  lastRequestTokenUsage as lastRequestTokenUsageImpl,
  maintenanceSummaryFailureMessage,
  partitionPendingDelivery,
  pendingToolInputs,
  structuredOutputReservation,
  summarizeModelMessagePayloads as summarizeModelMessagePayloadsImpl,
  type TurnCycleAdapter,
} from "@/runtime/agent-loop"
import {
  assertOrchestratorWakeInputBinding,
  assertTaskRootCompletedReplyIntegrity,
  createTaskRootTurnCoordinator,
  taskRootAssistantCommittedDecision,
} from "@/orchestrator/task-root-turn-adapter"
import { orchestratorDecisionToolAllowsMultiple } from "@/engine/decision-tool-names"
import { resolveSessionTurnModel } from "@/agent/worker-turn-adapter"
import {
  hasPendingConversationInbox,
  isPriorConversationWake,
  recoverDeadInboxOwnerOnStart,
  resolveMissionSearchAuthority,
  settleInboxOnLoopExit,
  tryAdmitNextStepInbox,
  tryAdmitNextTurnInbox,
} from "./conversation-turn-adapter"
import * as compactionControl from "./loop-compaction-control"
import * as stepHooks from "./loop-step-hooks"
import * as turn from "./loop-turn"
import { prepareTurnCompletion } from "./turn-completion"

const {
  settledSummaryForControl,
  actionableControlKinds,
  summaryControl,
  summaryControlFailure,
  executeCompactionControl,
  completedCompactionControlDisposition,
} = compactionControl
type SummaryTarget = compactionControl.SummaryTarget
const { log, touch, enterLoop, state, flushCallbacks, finish, attachedReplyTargets, fireStepHook } = stepHooks
const { processTurn, projectMemoryContext } = turn

muteAISdkWarnings()

export { visibleChatSkillNames }

export namespace SessionLoop {
  export const FailedReplyReplayAdvancedError = NamedError.create(
    "FailedReplyReplayAdvancedError",
    z.object({
      sessionID: z.string(),
      messageID: z.string(),
      failedAssistantMessageID: z.string(),
    }),
  )

  export const finalizeResolvedToolSkillSurface = turn.finalizeResolvedToolSkillSurface
  export const skillSurfaceForResolvedTools = turn.skillSurfaceForResolvedTools
  export const capabilityProjectionForResolvedTools = turn.capabilityProjectionForResolvedTools
  export const executionCoordinatorForResolvedTools = turn.executionCoordinatorForResolvedTools
  export const coordinateResolvedToolExecutionSurface = turn.coordinateResolvedToolExecutionSurface

  export type SessionRuntimeContract = RuntimeContract

  export function getSessionRuntimeContract(sessionID: string): SessionRuntimeContract | undefined {
    return SessionRuntimeContractStore.get(sessionID)
  }

  function shouldRunRuntimeContractTurn(sessionID: string): boolean {
    return SessionRuntimeContractStore.hasPendingWake(sessionID)
  }

  function acquireCompactionLease(targetID: string, ownerOccurrenceID: string, leaseMilliseconds: number) {
    return acquireControlLease({ target: "session_control", targetID, ownerOccurrenceID, now: Date.now(), leaseMilliseconds })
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

  async function waitForPeerPromptOwner(input: {
    sessionID: string
    resultMode: "reply" | "summary"
    replyToMessageID?: string
    summarySourceMessageID?: string
    summaryControlID?: string
    retryFailedReply: boolean
    authority: SessionPromptOwner.Authority
    signal?: AbortSignal
  }): Promise<{ type: "result"; message: Message.WithParts } | { type: "retry" }> {
    const waiter = SessionWakeHub.createSignalWaiter({
      sessionID: input.sessionID,
      sources: ["event_log", "external_db", "status", "message_updated"],
      fallbackIntervalMs: SessionWakeHub.PEER_LIVENESS_INTERVAL_MS,
    })
    try {
      while (true) {
        input.signal?.throwIfAborted()
        // A retiring owner publishes its reply before release. Read that reply
        // after observing turnover, before deciding whether to acquire locally.
        const current = SessionPromptOwner.current(input.sessionID)
        const peerActive = current && current.generation === input.authority.generation &&
          SessionPromptOwner.observation(current) !== "dead_or_reused"
        if (input.resultMode === "summary" && input.summarySourceMessageID && input.summaryControlID) {
          const summary = await settledSummaryForControl({
            sessionID: input.sessionID,
            sourceMessageID: input.summarySourceMessageID,
            controlID: input.summaryControlID,
          })
          if (summary) return { type: "result", message: summary }
        } else if (input.replyToMessageID) {
          const { reply: settled, advancedFailureID } = readReplyForAdmission(
            input.sessionID, input.replyToMessageID, input.retryFailedReply ? "retry" : "settled",
          )
          // A later owner can stay in standby indefinitely. Only the closing
          // owner may still be committing an aborted assistant for this stop.
          if (!peerActive || (!current.inbox_closing && !current.active_input_message_id) || settled) {
            throwIfOperatorStoppedInput(input.sessionID, input.replyToMessageID, settled)
          }
          if (settled) {
            if (
              settled.info.role === "assistant" &&
              (settled.info.finish === "error" || settled.info.error !== undefined)
            ) {
              if (!input.retryFailedReply) {
                throw new SessionPromptReplyError(input.sessionID, settled.info.id, settled.info.error)
              }
              if (advancedFailureID) {
                throw new FailedReplyReplayAdvancedError({
                  sessionID: input.sessionID,
                  messageID: input.replyToMessageID,
                  failedAssistantMessageID: advancedFailureID,
                })
              }
            } else {
              return { type: "result", message: settled }
            }
          }
        }
        if (!peerActive) return { type: "retry" }
        await awaitWithAbort(waiter.waitNext(), input.signal)
      }
    } finally {
      waiter.dispose()
    }
  }

  type StandbyInput = {
    sessionID: string
    abort: AbortSignal
    afterOrderKey: string
    ordinaryChat?: boolean
    waitingControlID?: string
    observedRuntimeContract?: RuntimeContract
    wakeAt?: number
  }

  async function beginStandby(input: StandbyInput) {
    log.info("entering standby", { sessionID: input.sessionID })
    touch(input.sessionID)
    const contract = SessionRuntimeContractStore.get(input.sessionID)
    let pending: SessionWakeHub.IdleWait | undefined
    const waitForWake = waitForUserMessage(input, wait => { pending = wait })
    // A wake can fail before admission has returned a consumer for it.
    void waitForWake.catch(() => undefined)
    try {
      await SessionPromptState.enterStandby(input.sessionID, input.abort, {
        idle: input.waitingControlID === undefined,
      })
      if (contract) SessionRuntimeContractStore.settleConsumedWake(input.sessionID, contract)
      if (pending && input.ordinaryChat && !contract && !input.waitingControlID) {
        SessionPromptState.retainIdleChat(input.sessionID, input.abort, pending)
      }
      await standbyObserverForTest?.(input.sessionID)
      return { waitForWake }
    } catch (error) {
      pending?.finish()
      SessionPromptState.leaveStandby(input.sessionID, input.abort)
      throw error
    }
  }

  let standbyObserverForTest: ((sessionID: string) => void | Promise<void>) | undefined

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

  async function resolvePromptFinalMessage(input: {
    sessionID: string
    abort: AbortSignal
    resultMode: "reply" | "summary"
  }) {
    const { messages: [message] } = await MessageStore.pageAcrossSessions({
      sessionIDs: [input.sessionID], limit: 1,
    })
    if (message?.info.role !== "assistant") return
    if (message.info.summary !== true) return { message, resultMode: "reply" as const }
    if (input.resultMode === "summary") return { message, resultMode: "summary" as const }
    if (!input.abort.aborted) throw new Error(maintenanceSummaryFailureMessage(message))
  }

  async function terminalizeIncompleteAssistant(input: {
    sessionID: string
    owner: AbortSignal
    error: unknown
  }): Promise<void> {
    const messageID = SessionPromptState.latestMessageID(input.sessionID, input.owner)
    if (!messageID) return
    let candidate: Message.Info
    try {
      candidate = MessageStore.info({ sessionID: input.sessionID, messageID })
    } catch (readError) {
      if (NotFoundError.isInstance(readError as Error)) return
      throw new AggregateError(
        [input.error, readError],
        `Session ${input.sessionID} failed and its assistant message could not be read for terminalization`,
      )
    }
    if (candidate.role !== "assistant" || candidate.time.completed !== undefined) return
    candidate.error = Message.fromError(input.error, { providerID: candidate.providerID })
    candidate.finish = "error"
    candidate.time.completed = Date.now()
    try {
      await Session.updateMessage(candidate)
    } catch (persistenceError) {
      throw new AggregateError(
        [input.error, persistenceError],
        `Session ${input.sessionID} failed before provider completion and its assistant error could not be persisted`,
      )
    }
  }

  export const loop = fn(LoopInput, (input) => runLoop(input))

  /** Queue drivers need one owner to execute the work, not a reply attachment. */
  export function drainInbox(
    sessionID: string, inboxWake: SessionPromptOwner.InboxWake, options?: { signal: AbortSignal; resumeFrom?: string },
  ) {
    return runLoop({ sessionID, resume_mission_from: options?.resumeFrom, peer_wait_signal: options?.signal }, inboxWake)
  }

  type LoopRequest = z.infer<typeof LoopInput>
  function runLoop(input: LoopRequest): Promise<Message.WithParts>
  function runLoop(input: LoopRequest, inboxWake: SessionPromptOwner.InboxWake): Promise<Message.WithParts | "handed_off">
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
        waitSignal: input.peer_wait_signal,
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
        if (input.reply_to_message_id) SessionRuntimeContractStore.replayWake(sessionID, admissionContract, input.reply_to_message_id)
        return joined.message
      }
    }
    const { abort, startedOwner, firstResult } = admitted
    // Replay and cancellation can reject the attachment while admission is
    // still awaiting cleanup. Callers receive the original promise or error.
    void firstResult.catch(() => undefined)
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
          sessionID, input.reply_to_message_id, retry ? "retry" : startedOwner ? "settled" : "success",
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
            sessionID, replayError, directory, resultMode, input.reply_to_message_id, input.summary_control_id,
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
      if (isExecutionCancellationError(error) || isExecutionCancellationError(abort.reason)) return true
      failureStatus ??= {
        type: "terminal",
        reason: abort.aborted ? "aborted" : "error",
        error: error instanceof Error ? error.message : String(error),
      }
      await SessionStatus.set(sessionID, failureStatus, { promptGenerationOwner: abort })
      return true
    }

    type Standby = {
      type: "standby"
      waitForWake: Promise<void>
      summary?: SummaryTarget
    }
    type ActiveTurnOutcome = Standby | { type: "stop"; finalized: boolean }

    const deliverSummary = async (target: SummaryTarget) => {
      const control = summaryControl(target)
      if (control.status === "failed") {
        SessionPromptState.rejectAttachedCallbacks(
          sessionID, summaryControlFailure(control), directory, "summary", undefined, control.id,
        )
        return true
      }
      const message = await settledSummaryForControl(target, control)
      if (!message) throw new Error(`Session ${sessionID} completed compaction without a durable summary for ${target.sourceMessageID}`)
      if (control.kind === "manual_summarize") {
        return finalizePrompt(undefined, { message, controlID: target.controlID })
      }
      flushCallbacks(sessionID, message, directory, "summary", target.controlID)
      return true
    }

    void (async () => {
      let standby: Standby | undefined
      const taskRootCoordinator = createTaskRootTurnCoordinator()
      try {
        while (true) {
          const runActiveTurn = async (): Promise<ActiveTurnOutcome> => {
            const toolLoop = SessionProcessor.createToolLoopState(sessionID)
            const surfaceCache = createTurnToolSurfaceCache()
            const retiredInputs = (users: readonly Message.User[]) => {
              const retired = operatorStoppedInputIDs(sessionID, users.map(user => user.id))
              for (const user of users) {
                if (completedControllerFrontier(user) !== undefined || isPriorConversationWake(session, user)) retired.add(user.id)
              }
              return retired
            }
            let acceptedInputMessageIDs: readonly string[] | undefined
            let activeOwnerGeneration: string | undefined
            let activeRunRuntimeContractTurn: RuntimeContract | undefined
            let activeValidatedRuntimeContract: RuntimeContract | undefined
            let titleEnsuredForOccurrenceID: string | undefined

            const cycleAdapter: TurnCycleAdapter<ActiveTurnOutcome> = {
              async beforeStep({ step: currentStep }) {
                touch(sessionID, directory)
                log.info("loop", { step: currentStep, sessionID })
                if (abort.aborted) return { kind: "break", result: { type: "stop", finalized: false } }
                const { messages: durableMessages, inputHistory, newest } = await Message.compactedHistory(MessageStore.stream(sessionID))
                const attachedTargets = new Set(attachedReplyTargets(sessionID, directory))
                const { visible: msgs, deliver } = partitionPendingDelivery(
                  durableMessages, attachedTargets,
                  acceptedInputMessageIDs ?? pendingToolInputs(inputHistory, durableMessages, retiredInputs),
                )
                const promptOwner = state(directory)[sessionID]
                if (promptOwner?.abort.signal !== abort) throw new SessionPromptLoopFinishedError(sessionID)
                const ownerGeneration = promptOwner.durableOwner.generation
                activeOwnerGeneration = ownerGeneration
                const pending = SessionControl.pending(sessionID)
                if (standby?.summary) {
                  const target = standby.summary
                  delete standby.summary
                  // The releasing owner may have settled this control before reentry.
                  if (!pending.some(control => control.id === target.controlID)) {
                    if (await deliverSummary(target)) return { kind: "continue" }
                    return { kind: "break", result: { type: "stop", finalized: true } }
                  }
                }
                let compaction: { control: SessionControl.Record; sourceUserMessageID: string } | undefined
                for (const control of pending) {
                  const actionable = actionableControlKinds.includes(control.kind)
                  if (actionable && compaction) continue
                  const source = control.payload.source_user_message_id
                  const message = actionable && typeof source === "string"
                    ? durableMessages.find((item) => item.info.id === source)
                    : undefined
                  if (message?.info.role === "user") {
                    // The source may belong to the next turn. Its control stays
                    // pending until the same delivery partition admits it.
                    if (msgs !== durableMessages && !msgs.includes(message)) continue
                    compaction = { control, sourceUserMessageID: message.info.id }
                    continue
                  }
                  const failed = SessionControl.fail({
                    id: control.id,
                    sessionID,
                    error: !actionable
                      ? `Unsupported pending session control kind: ${control.kind}`
                      : typeof source !== "string"
                        ? "compaction control missing source_user_message_id"
                        : `compaction control source_user_message_id ${source} is not a user message`,
                  })
                  if (failed) {
                    SessionPromptState.rejectAttachedCallbacks(
                      sessionID, summaryControlFailure(failed), directory, "summary", undefined, control.id,
                    )
                  }
                }
                const runRuntimeContractTurn = shouldRunRuntimeContractTurn(sessionID)
                const currentRuntimeContract = SessionRuntimeContractStore.get(sessionID)
                activeRunRuntimeContractTurn = runRuntimeContractTurn ? currentRuntimeContract : undefined
                // A checkpoint can cover a settled reply or an unanswered direct input.
                // Use the actual turn for inbox admission, respecting deferred arrivals.
                const inboxTail = (msgs === durableMessages ? inputHistory : msgs).at(-1)
                const tail = inboxTail?.info
                const hasUser = tail?.role === "user" || msgs.some((message) => message.info.role === "user")
                const turn = hasUser ? collectLoopState(msgs, deliver, messageID =>
                  Database.use(db => settledRecoveryReplyExistsInTransaction(db, { sessionID, messageID })),
                ) : undefined
                // A queue wake has no reply attachment. Advance to the next
                // real input instead of continuing an interrupted tool step.
                const stopped = turn && !compaction && currentStep === 0 && operatorInputStop(sessionID, turn.lastUser.id)
                const startingInbox =
                  inboxWake && !standby && currentStep === 0 && !attachedTargets.size && !deliver.length &&
                  tail?.role === "user"
                const priorWake = startingInbox && input.resume_mission_from && !compaction && isPriorConversationWake(session, tail)
                const startsWithQueuedInput = startingInbox && !tail.deliveryLane && !tail.extra?.wake_reason && !continuationSource(tail)
                if (!turn || startsWithQueuedInput || priorWake || stopped) {
                  if (
                    await tryAdmitNextTurnInbox({
                      session,
                      resumeMissionFrom: input.resume_mission_from,
                      ownerGeneration,
                      abort,
                      hasPendingControls: compaction !== undefined,
                      runRuntimeContractTurn,
                    })
                  ) {
                    acceptedInputMessageIDs = undefined
                    surfaceCache.clear()
                    return { kind: "continue", resetStep: true }
                  }
                  if (!turn || priorWake) return { kind: "break", result: { type: "stop", finalized: false } }
                  if (stopped) throw inputStopError(stopped)
                }
                const { lastUser, lastAssistant, lastFinished, lastFinishedRequestTokens } = turn
                const previousOccurrence = SessionStatus.executionOccurrence(sessionID)
                // A later input can settle before the step that was already streaming.
                // Deliver that exact step before the newer reply can send this loop to standby.
                if (acceptedInputMessageIDs && previousOccurrence?.owner === abort && previousOccurrence.inputMessageID !== lastUser.id) {
                  const stepID = SessionPromptState.latestMessageID(sessionID, abort)
                  const earlier = stepID && inputHistory.findLast(message => message.info.id === stepID)
                  if (earlier && isCompletedReplyToUserMessage(earlier, previousOccurrence.inputMessageID)) {
                    flushCallbacks(sessionID, earlier, directory, "reply")
                    acceptedInputMessageIDs = undefined
                    surfaceCache.clear()
                  }
                }
                assertOrchestratorWakeInputBinding({
                  sessionID,
                  runRuntimeContractTurn,
                  runtimeContract: currentRuntimeContract,
                  lastUserID: lastUser.id,
                })
                if (
                  inboxTail &&
                  input.retry_failed_reply !== true &&
                  !runRuntimeContractTurn &&
                  !compaction &&
                  isSettledReplyToUserMessage(inboxTail, lastUser.id) &&
                  !Message.acceptedInputMessageIDs(inboxTail.info).some((id) => attachedTargets.has(id)) &&
                  hasPendingConversationInbox(session)
                ) {
                  SessionStatus.markContinuingPromptGeneration(sessionID, abort)
                  if (SessionStatus.isExecuting(SessionStatus.get(sessionID))) {
                    await SessionStatus.settleAcceptedExecutionOccurrence(sessionID, abort)
                  }
                  if (
                    await tryAdmitNextTurnInbox({
                      session,
                      resumeMissionFrom: input.resume_mission_from,
                      ownerGeneration,
                      abort,
                      hasPendingControls: false,
                      runRuntimeContractTurn: false,
                    })
                  ) {
                    acceptedInputMessageIDs = undefined
                    surfaceCache.clear()
                    return { kind: "continue", resetStep: true }
                  }
                }
                if (
                  !runRuntimeContractTurn &&
                  !compaction &&
                  lastAssistant &&
                  isCompletedReplyToUserMessage(lastAssistant, lastUser.id)
                ) {
                  const hasQueuedFollowUp =
                    !abort.aborted &&
                    (MessageStore.hasPendingInput(sessionID) ||
                      (input.retry_failed_reply !== true && hasPendingConversationInbox(session)))
                  if (hasQueuedFollowUp) {
                    SessionStatus.markContinuingPromptGeneration(sessionID, abort)
                    if (SessionStatus.isExecuting(SessionStatus.get(sessionID))) {
                      await SessionStatus.settleAcceptedExecutionOccurrence(sessionID, abort)
                    }
                  }
                  flushCallbacks(sessionID, lastAssistant, directory, "reply")
                  if (hasQueuedFollowUp) {
                    if (MessageStore.hasPendingInput(sessionID)) {
                      acceptedInputMessageIDs = undefined
                      surfaceCache.clear()
                      return { kind: "continue", resetStep: true }
                    }
                    if (
                      input.retry_failed_reply !== true &&
                      (await tryAdmitNextTurnInbox({
                        session,
                        resumeMissionFrom: input.resume_mission_from,
                        ownerGeneration,
                        abort,
                        hasPendingControls: false,
                        runRuntimeContractTurn: false,
                      }))
                    ) {
                      acceptedInputMessageIDs = undefined
                      surfaceCache.clear()
                      return { kind: "continue", resetStep: true }
                    }
                  }
                  const { waitForWake } = await beginStandby({
                    sessionID,
                    abort,
                    afterOrderKey: timelineMessageOrderKey(lastAssistant),
                    ordinaryChat: session.kind === "assistant" && !session.parentID,
                  })
                  return { kind: "break", result: { type: "standby", waitForWake } }
                }

                if (
                  previousOccurrence?.owner === abort &&
                  previousOccurrence.inputMessageID !== lastUser.id &&
                  previousOccurrence.status &&
                  SessionStatus.isExecuting(previousOccurrence.status)
                ) {
                  // A steered input owns the next step. Close the previous
                  // occurrence before replacing it so live observers retire it.
                  SessionStatus.markContinuingPromptGeneration(sessionID, abort)
                  await SessionStatus.settleAcceptedExecutionOccurrence(sessionID, abort)
                  abort.throwIfAborted()
                }
                SessionPromptState.beginExecutionOccurrence(sessionID, lastUser.id, abort)
                // Keep process-local activity continuous while preparing the turn
                // without writing a durable execution lifecycle event before
                // Session.beginAssistantReplyWithCommit clears pendingDelivery.
                SessionStatus.markContinuingPromptGeneration(sessionID, abort)

                if (titleEnsuredForOccurrenceID !== lastUser.id) {
                  titleEnsuredForOccurrenceID = lastUser.id
                  await ensureTitle({
                    session,
                    history: msgs,
                    abort,
                  }).catch((err) => log.error("failed to ensure session title", { error: String(err) }))
                }

                if (compaction) {
                  const { control: compactionControl, sourceUserMessageID } = compaction
                  if (state(directory)[sessionID]?.abort.signal !== abort) {
                    throw new SessionPromptLoopFinishedError(sessionID)
                  }
                  const result = await executeCompactionControl({
                    control: compactionControl,
                    sessionID,
                    ownerGeneration,
                    run: async (leaseSignal) => {
                      const auto = compactionControl.kind === "compaction_request"
                      const summary = completedCompactionForSource(msgs, sourceUserMessageID)
                      if (
                        summary &&
                        completedCompactionControlDisposition({ control: compactionControl, summary, messages: msgs }) === "reuse"
                      ) {
                        return { status: "completed", disposition: auto ? "continue" : "stop", summaryMessageID: summary.info.id }
                      }
                      return SessionCompaction.process({
                        parentID: sourceUserMessageID,
                        abort,
                        leaseSignal,
                        sessionID,
                        auto,
                        overflow: compactionControl.payload.overflow === true,
                        focus:
                          typeof compactionControl.payload.focus === "string"
                            ? compactionControl.payload.focus
                            : undefined,
                        model:
                          compactionControl.payload.model &&
                          typeof compactionControl.payload.model === "object" &&
                          !Array.isArray(compactionControl.payload.model) &&
                          typeof (compactionControl.payload.model as { providerID?: unknown }).providerID ===
                            "string" &&
                          typeof (compactionControl.payload.model as { modelID?: unknown }).modelID === "string"
                            ? {
                                providerID: (compactionControl.payload.model as { providerID: string }).providerID,
                                modelID: (compactionControl.payload.model as { modelID: string }).modelID,
                              }
                            : undefined,
                        prefixContext: SystemPrompt.activePrefix(sessionID),
                      })
                    },
                  }, acquireCompactionLease)
                  const target = { sessionID, sourceMessageID: sourceUserMessageID, controlID: compactionControl.id }
                  if (typeof result === "object") {
                    // Deferred input was observed even though it belongs to the next turn.
                    const { waitForWake } = await beginStandby({
                      sessionID,
                      abort,
                      afterOrderKey: timelineMessageOrderKey({ info: newest }),
                      waitingControlID: compactionControl.id,
                      observedRuntimeContract: runRuntimeContractTurn ? currentRuntimeContract : undefined,
                      wakeAt: result.expiresAt,
                    })
                    return { kind: "break", result: { type: "standby", waitForWake, summary: target } }
                  }
                  if (!(await deliverSummary(target))) {
                    return { kind: "break", result: { type: "stop", finalized: true } }
                  }
                  if (result === "stop") return { kind: "continue" }
                  if (await tryAdmitNextStepInbox({ session, ownerGeneration, abort })) {
                    acceptedInputMessageIDs = undefined
                  }
                  return { kind: "continue" }
                }

                const installedRuntimeContract = SessionRuntimeContractStore.get(sessionID)
                const validatedRuntimeContract = validateSessionRuntimeContractForContinuation({
                  sessionID,
                  expectedSessionKind: session.kind,
                  expectedAgentID: lastUser.agent,
                  requireWorkerTurnDescriptor: installedRuntimeContract?.identity.identityKind === "projected-worker",
                  requireRuntimeContract: sessionKindRequiresRuntimeContract(session.kind),
                })
                activeValidatedRuntimeContract = validatedRuntimeContract

                if (!acceptedInputMessageIDs && !deliver.length) {
                  acceptedInputMessageIDs = failedAcceptedInputBatch(inputHistory, attachedTargets, lastUser.id)
                }
                acceptedInputMessageIDs ??= continuationInputs(lastUser)
                // Retain older completed inputs in history, outside this reply's acceptance set.
                acceptedInputMessageIDs ??= currentUnacceptedInputBatch(inputHistory, lastUser, deliver, retiredInputs)

                return {
                  kind: "execute",
                  consumedSteps: consumedTurnSteps(sessionID, acceptedInputMessageIDs),
                  msgs,
                  lastUser,
                  lastFinished,
                  lastFinishedRequestTokens,
                  acceptedInputMessageIDs,
                }
              },
              async executeStep(stepInput) {
                using _runtimeTurnOwnership = SessionRuntimeContractStore.claimOperation(
                  sessionID,
                  activeValidatedRuntimeContract,
                  "session model turn",
                )
                const { scheduler, activationID, taskRootAssistant, openAssistant } =
                  await taskRootCoordinator.resolveActivation({
                    sessionID,
                    lastUser: stepInput.lastUser,
                    runtimeContract: activeValidatedRuntimeContract,
                  })
                const model = await resolveSessionTurnModel({
                  sessionID,
                  lastUser: stepInput.lastUser,
                  runtimeContract: activeValidatedRuntimeContract,
                  schedulerBaseRole: scheduler?.baseRole,
                  openAssistant,
                })
                const currentConfig = await EffectiveConfig.effective({ sessionID })
                const config = taskRootCoordinator.bindTurnConfig({
                  activationID,
                  openAssistant,
                  currentConfig,
                })
                // Pin and bind one immutable SessionGenomePin for the entire turn so
                // SystemPrompt, AgentRegistries, ToolRegistry, Skills, Hooks, and MicroTools
                // observe one identical generation without mid-session KV-cache drift.
                const genomePin = ensureSessionGenomePin({
                  sessionID,
                  projectID: session.projectID,
                  providerID: model.providerID,
                  modelID: model.id,
                  apiModelID: model.api.id,
                  catalogFamily: model.family,
                  configRevision: canonicalWireSha256("rsi-config", config),
                })
                const turnOccurrenceID = `${sessionID}:${activationID ?? activeOwnerGeneration}:${stepInput.step}:${stepInput.lastUser.id}`
                // Keep the contract claim through streaming and tool execution.
                return await GenomeTreeCache.providePin(genomePin, async () => {
                  try {
                    if (!genomePin.replayRunID && config.snapshot===true && !SessionEventLog.list(sessionID,{
                      kinds:["session_control"],controlKind:"rsi_workspace",refID:stepInput.lastUser.id,limit:1
                    }).length) {
                      const {Snapshot}=await import("@/snapshot")
                      const tree=await Snapshot.track()
                      if(tree) {
                        const {freezeTree}=await import("@/snapshot/materialize")
                        const workspace=await freezeTree(tree,stepInput.lastUser.id)
                        stepInput.abort.throwIfAborted()
                        SessionEventLog.append({
                          sessionID,kind:"session_control",refID:stepInput.lastUser.id,
                          payload:{control_kind:"rsi_workspace",workspace},
                        })
                      }
                    }
                    const health: { receipt:"verified" | "provider" | "task" | "unattributed" }={receipt:"unattributed"}
                    const outcome = await processTurn({ resolveTools, prepareTurnCompletion }, {
                      onReceipt: (result) => { health.receipt = result },
                      step: stepInput.step,
                      toolLoop,
                      sessionID,
                      // An idle loop can admit another input after its session permissions change.
                      session: await Session.getInProject({ sessionID, projectID: session.projectID }),
                      msgs: stepInput.msgs,
                      lastUser: stepInput.lastUser,
                      lastFinished: stepInput.lastFinished,
                      lastFinishedRequestTokens: stepInput.lastFinishedRequestTokens,
                      acceptedInputMessageIDs: stepInput.acceptedInputMessageIDs,
                      model,
                      config,
                      taskRootAssistant,
                      validatedRuntimeContract: activeValidatedRuntimeContract,
                      hasValidatedRuntimeContract: true,
                      surfaceCache,
                      abort: stepInput.abort,
                    })
                    if (!genomePin.replayRunID && (stepInput.abort.aborted || health.receipt !== "verified")) {
                      await RsiRuntimeHealth.turn(genomePin, turnOccurrenceID, undefined, stepInput.abort.aborted ? "cancel" : health.receipt)
                    }
                    return outcome
                  } catch (error) {
                    if (!genomePin.replayRunID) await RsiRuntimeHealth.turn(genomePin, turnOccurrenceID, error, isExecutionCancellationError(error) ? "cancel" : "unattributed")
                    throw error
                  }
                })
              },
              async afterStep({ step: completedStep, turn, lastUser }) {
                const pendingCompaction = turn === "continue" && SessionControl.hasPending(sessionID, { kinds: ["compaction_request"] })
                if (activeRunRuntimeContractTurn && !pendingCompaction) SessionRuntimeContractStore.consumeWake(sessionID, activeRunRuntimeContractTurn)
                await fireStepHook(sessionID, { step: completedStep, turn })
                if (turn === "restart") {
                  SessionStatus.markContinuingPromptGeneration(sessionID, abort)
                  acceptedInputMessageIDs = undefined
                  surfaceCache.clear()
                  return { kind: "continue" }
                }
                if (
                  await tryAdmitNextStepInbox({
                    session,
                    ownerGeneration: activeOwnerGeneration,
                    abort,
                    pendingCompaction,
                  })
                ) {
                  // A correction can arrive as the final answer streams. Settle
                  // that answer's callers before beginning the newly admitted input.
                  const reply = await completedReplyToUserMessage(sessionID, lastUser.id, true)
                  if (reply) flushCallbacks(sessionID, reply, directory, "reply")
                  acceptedInputMessageIDs = undefined
                  surfaceCache.clear()
                  return { kind: "continue" }
                }
                if (turn === "continue") return { kind: "continue" }

                if (await finalizePrompt(lastUser.id, undefined)) {
                  acceptedInputMessageIDs = undefined
                  surfaceCache.clear()
                  return { kind: "continue", resetStep: true }
                }
                return { kind: "stop", result: { type: "stop", finalized: true } }
              },
            }

            try {
              const cycle = await AgentLoop.runTurnCycle<ActiveTurnOutcome>({
                sessionID,
                abort,
                adapter: cycleAdapter,
              })
              return cycle.result ?? { type: "stop", finalized: false }
            } finally {
              surfaceCache.clear()
            }
          }
          const runAcceptedTurn = async () => {
            try {
              while (true) {
                const outcome = await runActiveTurn()
                if (outcome.type === "stop" && !outcome.finalized && (await finalizePrompt())) continue
                return outcome
              }
            } catch (error) {
              SessionPromptState.beginTermination(sessionID, abort, directory)
              try {
                await terminalizeIncompleteAssistant({
                  sessionID,
                  owner: abort,
                  error,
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

          if (outcome.type === "stop") break
          standby = outcome
          await lifecycle.runOutside(async () => outcome.waitForWake)
          if (SessionPromptState.leaveStandby(sessionID, abort)) break
          if (abort.aborted) {
            await runInActiveInstance(finalizePrompt)
            break
          }
        }
      } catch (e) {
        SessionPromptState.beginTermination(sessionID, abort, directory)
        if (state(directory)[sessionID]?.abort.signal === abort) SessionRuntimeContractStore.failConsumedWake(sessionID, e)
        if (!terminalPublished && !isExecutionCancellationError(e) && !isExecutionCancellationError(abort.reason)) {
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
          const resumed = s?.abort.signal === abort && await finish(sessionID, abort, directory)
          if (closing) {
            if (abort.aborted) SessionRuntimeContractStore.failConsumedWake(sessionID, abort.reason, closing)
            else SessionRuntimeContractStore.settleConsumedWake(sessionID, closing)
          }
          if (!resumed) await settleInboxOnLoopExit({ session, directory })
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

  function waitForUserMessage(input: StandbyInput, onIdle?: (wait: SessionWakeHub.IdleWait) => void): Promise<void> {
    const { sessionID, abort, afterOrderKey, waitingControlID, observedRuntimeContract } = input
    const observedRuntimeWake =
      shouldRunRuntimeContractTurn(sessionID) && SessionRuntimeContractStore.get(sessionID) === observedRuntimeContract
        ? observedRuntimeContract
        : undefined
    const hasUnobservedRuntimeWake = () =>
      shouldRunRuntimeContractTurn(sessionID) && SessionRuntimeContractStore.get(sessionID) !== observedRuntimeWake

    return SessionWakeHub.waitUntil({
      sessionID,
      onIdle,
      abort,
      wakeAt: input.wakeAt,
      waitingControlID,
      sources: [
        "message_updated",
        "event_log",
        "runtime_contract",
        waitingControlID === undefined ? "inbox" : "control_lease_release",
        "external_db",
      ],
      isReady(notification) {
        if (hasUnobservedRuntimeWake()) return true
        if (notification?.source === "runtime_contract") return false
        if (MessageStore.hasUserMessageAfter(sessionID, afterOrderKey)) return true
        // Later controls cannot pass the control holding this turn.
        if (waitingControlID !== undefined) {
          return !SessionControl.hasPending(sessionID, { id: waitingControlID }) ||
            !Database.use(db => activeControlLeaseInTransaction(db, "session_control", waitingControlID, Date.now()))
        }
        return MessageStore.hasPendingInput(sessionID) ||
          SessionInbox.shouldWakeFromStandby(sessionID, abort) ||
          SessionControl.hasPending(sessionID, { kinds: actionableControlKinds })
      },
    })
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

  const runPermissionContinuation = createPermissionContinuationRunner({
    resolveOccurrenceHarnessGrants,
    resolveTools,
    structuredOutputReservation,
    prepareProjectedPermissionRuntime,
    resumeLoop: (input) => loop(input),
  })

  export function resumePermissionContinuation(
    request: PermissionAuthority.Request,
  ): Promise<PermissionContinuationOutcome> {
    return runPermissionContinuation(request)
  }

  export const TestHooks = {
    fireStepHook,
    collectLoopState,
    partitionPendingDelivery,
    currentUnacceptedInputBatch,
    failedAcceptedInputBatch,
    completedCompactionControlDisposition,
    executeCompactionControl: (input: Omit<Parameters<typeof executeCompactionControl>[0], "ownerGeneration">) =>
      executeCompactionControl({ ...input, ownerGeneration: Identifier.ascending("call") }, acquireCompactionLease),
    isSettledReplyToUserMessage,
    projectMemoryContext,
    waitForUserMessage,
    beginStandby,
    installStandbyObserver(observer: (sessionID: string) => void | Promise<void>): Disposable {
      if (standbyObserverForTest) throw new Error("Session standby test observer is already installed")
      standbyObserverForTest = observer
      return {
        [Symbol.dispose]() {
          if (standbyObserverForTest === observer) standbyObserverForTest = undefined
        },
      }
    },
  }
}
