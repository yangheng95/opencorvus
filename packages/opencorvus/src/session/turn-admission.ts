import { Message } from "./message"
import { MessageStore } from "./message-store"
import { hasUndecidedStandalonePermissionWait } from "@/permission/authority-continuations"
import { hasUndecidedStandaloneQuestionWait } from "@/question/publication"
import { completedControllerFrontier } from "@/continuous-goal/store"
import { Session } from "."
import { SessionCompaction } from "./compaction"
import { SessionControl } from "./control"
import { SystemPrompt } from "./system"
import { EffectiveConfig } from "@/config/effective"
import { Provider } from "@/provider/provider"
import { SessionStatus } from "./status"
import { ensureTitle } from "./prompt/title"
import { automationWakeIdentity } from "@/scheduler/automation/target-identity"
import { Database, sql } from "@/storage/db"
import { SessionPromptLoopFinishedError, SessionPromptState } from "./prompt/state"
import { SessionPromptOwner } from "./prompt/owner"
import { SessionRuntimeContractStore, type SessionRuntimeContract as RuntimeContract } from "./runtime-contract"
import { createTurnToolSurfaceCache } from "@/tool/surface-resolver"
import { timelineMessageOrderKey } from "@/timeline/order"
import {
  continuationInputs, consumedTurnSteps, continuationSource, inputStopError,
  isCompletedReplyToUserMessage, isSettledReplyToUserMessage, operatorInputStop, operatorStoppedInputIDs,
  settledRecoveryReplyExistsInTransaction,
} from "./completed-reply"
import {
  collectLoopState, currentUnacceptedInputBatch, failedAcceptedInputBatch, partitionPendingDelivery,
  pendingToolInputs, type TurnCycleAdapter,
} from "@/runtime/agent-loop"
import {
  assertOrchestratorWakeInputBinding,
  createTaskRootTurnCoordinator,
} from "@/orchestrator/task-root-turn-adapter"
import {
  hasPendingConversationInbox,
  isPriorConversationWake,
  tryAdmitNextStepInbox,
  tryAdmitNextTurnInbox,
} from "./conversation-turn-adapter"
import * as compactionControl from "./loop-compaction-control"
import * as stepHooks from "./loop-step-hooks"
import * as turn from "./loop-turn"
import { shouldRunRuntimeContractTurn, beginStandby } from "./loop-wait"

const {
  completedCompactionForSource,
  actionableControlKinds,
  summaryControlFailure,
  executeCompactionControl,
  completedCompactionControlDisposition,
} = compactionControl
const { log, touch, state, flushCallbacks, attachedReplyTargets } = stepHooks
const { processTurn, validateSessionRuntimeContractForContinuation, sessionKindRequiresRuntimeContract } = turn

type SummaryTarget = compactionControl.SummaryTarget

export type Standby = {
  type: "standby"
  waitForWake: Promise<void>
  summary?: SummaryTarget
}
export type ActiveTurnOutcome = Standby | { type: "permission-wait" } | { type: "stop"; finalized: boolean }
export interface ActiveTurnContext {
  input: { resume_mission_from?: string; retry_failed_reply?: boolean; reply_to_message_id?: string }
  session: Session.Info
  abort: AbortSignal
  inboxWake?: SessionPromptOwner.InboxWake
  standby?: Standby
  acquireCompactionLease: Parameters<typeof executeCompactionControl>[1]
  taskRootCoordinator: ReturnType<typeof createTaskRootTurnCoordinator>
  resolveTools: Parameters<typeof processTurn>[0]["resolveTools"]
  deliverSummary(target: SummaryTarget): Promise<boolean>
  finalizePrompt(id?: string, summary?: { message: Message.WithParts; controlID: string }): Promise<boolean>
}

export type TurnState = {
  acceptedInputMessageIDs?: readonly string[]
  activeOwnerGeneration?: string
  activeRunRuntimeContractTurn?: RuntimeContract
  activeValidatedRuntimeContract?: RuntimeContract
  titleEnsuredForOccurrenceID?: string
}

export function createBeforeStep(
  { input, session, abort, inboxWake, standby, acquireCompactionLease, deliverSummary }: ActiveTurnContext,
  cycleState: TurnState,
  surfaceCache: ReturnType<typeof createTurnToolSurfaceCache>,
): TurnCycleAdapter<ActiveTurnOutcome>["beforeStep"] {
  const { id: sessionID, directory } = session
  const retiredInputs = (users: readonly Message.User[]) => {
    const retired = operatorStoppedInputIDs(
      sessionID,
      users.map((user) => user.id),
    )
    const wakeFires = new Map<string, string>()
    for (const user of users) {
      if (completedControllerFrontier(user) !== undefined || isPriorConversationWake(session, user)) {
        retired.add(user.id)
        continue
      }
      const wakeReason = user.extra?.wake_reason as { source?: string; fireID?: string } | undefined
      if (wakeReason?.source === "scheduler.automation" && typeof wakeReason.fireID === "string") {
        wakeFires.set(user.id, wakeReason.fireID)
      }
    }
    if (wakeFires.size) {
      // A single fire can contain successful and failed targets. Only retire
      // the input published by this Session's exact failed run.
      const failed = Database.use(db => db
        .select({ runID: sql<string>`r.id`, fireID: sql<string>`r.fire_id` })
        .from(sql`automation_run r`)
        .innerJoin(sql`automation_run_receipt rec`, sql`rec.run_id = r.id`)
        .where(sql`rec.outcome = 'failed' AND r.fire_id IN (
          SELECT value FROM json_each(${JSON.stringify([...new Set(wakeFires.values())])})
        )`)
        .all())
      for (const { fireID, runID } of failed) {
        const { messageID } = automationWakeIdentity({ fireID, runID, sessionID })
        if (wakeFires.get(messageID) === fireID) retired.add(messageID)
      }
    }
    return retired
  }
  return async ({ step: currentStep }) => {
    touch(sessionID, directory)
    log.info("loop", { step: currentStep, sessionID })
    if (abort.aborted) return { kind: "break", result: { type: "stop", finalized: false } }
    const {
      messages: durableMessages,
      inputHistory,
      newest,
    } = await Message.compactedHistory(MessageStore.stream(sessionID))
    const attachedTargets = new Set(attachedReplyTargets(sessionID, directory))
    const { visible: msgs, deliver } = partitionPendingDelivery(
      durableMessages,
      attachedTargets,
      cycleState.acceptedInputMessageIDs ?? pendingToolInputs(inputHistory, durableMessages, retiredInputs),
    )
    const promptOwner = state(directory)[sessionID]
    if (promptOwner?.abort.signal !== abort) throw new SessionPromptLoopFinishedError(sessionID)
    const ownerGeneration = promptOwner.durableOwner.generation
    cycleState.activeOwnerGeneration = ownerGeneration
    const pending = SessionControl.pending(sessionID)
    if (standby?.summary) {
      const target = standby.summary
      delete standby.summary
      // The releasing owner may have settled this control before reentry.
      if (!pending.some((control) => control.id === target.controlID)) {
        if (await deliverSummary(target)) return { kind: "continue" }
        return { kind: "break", result: { type: "stop", finalized: true } }
      }
    }
    let compaction: { control: SessionControl.Record; sourceUserMessageID: string } | undefined
    for (const control of pending) {
      const actionable = actionableControlKinds.includes(control.kind)
      if (actionable && compaction) continue
      const source = control.payload.source_user_message_id
      const message =
        actionable && typeof source === "string" ? durableMessages.find((item) => item.info.id === source) : undefined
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
          sessionID,
          summaryControlFailure(failed),
          directory,
          "summary",
          undefined,
          control.id,
        )
      }
    }
    const runRuntimeContractTurn = shouldRunRuntimeContractTurn(sessionID)
    const currentRuntimeContract = SessionRuntimeContractStore.get(sessionID)
    cycleState.activeRunRuntimeContractTurn = runRuntimeContractTurn ? currentRuntimeContract : undefined
    // A checkpoint can cover a settled reply or an unanswered direct input.
    // Use the actual turn for inbox admission, respecting deferred arrivals.
    const inboxTail = (msgs === durableMessages ? inputHistory : msgs).at(-1)
    const tail = inboxTail?.info
    const hasUser = tail?.role === "user" || msgs.some((message) => message.info.role === "user")
    const turn = hasUser
      ? collectLoopState(msgs, deliver, (messageID) =>
          Database.use((db) => settledRecoveryReplyExistsInTransaction(db, { sessionID, messageID })),
        )
      : undefined
    // A standalone session waiting on an undecided durable permission or
    // question must neither generate a second reply for the blocked input nor
    // drain queued inbox entries ahead of the human decision or cancellation.
    if (
      turn &&
      !compaction &&
      !runRuntimeContractTurn &&
      session.kind !== "mission" &&
      (hasUndecidedStandalonePermissionWait({ projectID: session.projectID, sessionID }) ||
        hasUndecidedStandaloneQuestionWait({ projectID: session.projectID, sessionID }))
    ) {
      return { kind: "break", result: { type: "permission-wait" } }
    }
    // A queue wake has no reply attachment. Advance to the next
    // real input instead of continuing an interrupted tool step or copied fork history.
    const stopped = turn && !compaction && currentStep === 0 && operatorInputStop(sessionID, turn.lastUser.id)
    const startingInbox =
      inboxWake && !standby && currentStep === 0 && !attachedTargets.size && !deliver.length
    const copiedForkTail = startingInbox && tail?.copySources !== undefined
    const priorWake =
      startingInbox &&
      tail?.role === "user" &&
      input.resume_mission_from &&
      !compaction &&
      isPriorConversationWake(session, tail)
    const startsWithQueuedInput =
      copiedForkTail ||
      (startingInbox &&
        tail?.role === "user" &&
        !tail.deliveryLane &&
        !tail.extra?.wake_reason &&
        !continuationSource(tail))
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
        cycleState.acceptedInputMessageIDs = undefined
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
    if (
      cycleState.acceptedInputMessageIDs &&
      previousOccurrence?.owner === abort &&
      previousOccurrence.inputMessageID !== lastUser.id
    ) {
      const stepID = SessionPromptState.latestMessageID(sessionID, abort)
      const earlier = stepID && inputHistory.findLast((message) => message.info.id === stepID)
      if (earlier && isCompletedReplyToUserMessage(earlier, previousOccurrence.inputMessageID)) {
        flushCallbacks(sessionID, earlier, directory, "reply")
        cycleState.acceptedInputMessageIDs = undefined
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
      !(
        input.retry_failed_reply &&
        input.reply_to_message_id &&
        isSettledReplyToUserMessage(inboxTail, input.reply_to_message_id) &&
        !isCompletedReplyToUserMessage(inboxTail, input.reply_to_message_id)
      ) &&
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
        cycleState.acceptedInputMessageIDs = undefined
        surfaceCache.clear()
        return { kind: "continue", resetStep: true }
      }
    }
    const completedReply =
      lastAssistant && isCompletedReplyToUserMessage(lastAssistant, lastUser.id)
        ? lastAssistant
        : inputHistory.findLast((message) => isCompletedReplyToUserMessage(message, lastUser.id))
    if (!runRuntimeContractTurn && completedReply) {
      if (compaction) {
        // Settle the completed reply before servicing a pending compaction so
        // its reply waiters do not remain attached and trigger a duplicate turn.
        flushCallbacks(sessionID, completedReply, directory, "reply")
        cycleState.acceptedInputMessageIDs = undefined
        surfaceCache.clear()
      } else {
        const hasQueuedFollowUp =
          !abort.aborted && (MessageStore.hasPendingInput(sessionID) || hasPendingConversationInbox(session))
        if (hasQueuedFollowUp) {
          SessionStatus.markContinuingPromptGeneration(sessionID, abort)
          if (SessionStatus.isExecuting(SessionStatus.get(sessionID))) {
            await SessionStatus.settleAcceptedExecutionOccurrence(sessionID, abort)
          }
        }
        flushCallbacks(sessionID, completedReply, directory, "reply")
        if (hasQueuedFollowUp) {
          if (MessageStore.hasPendingInput(sessionID)) {
            cycleState.acceptedInputMessageIDs = undefined
            surfaceCache.clear()
            return { kind: "continue", resetStep: true }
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
            cycleState.acceptedInputMessageIDs = undefined
            surfaceCache.clear()
            return { kind: "continue", resetStep: true }
          }
        }
        const { waitForWake } = await beginStandby({
          sessionID,
          abort,
          afterOrderKey: timelineMessageOrderKey(msgs.at(-1) ?? completedReply),
          ordinaryChat: session.kind === "assistant" && !session.parentID,
        })
        return { kind: "break", result: { type: "standby", waitForWake } }
      }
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
    if (compaction?.control.kind === "manual_summarize") {
      // Manual compaction is an independent operator control, not an
      // execution occurrence of the already-completed coding input.
      SessionPromptState.beginControlExecution(sessionID, compaction.control.id, abort)
    } else {
      SessionPromptState.beginExecutionOccurrence(sessionID, lastUser.id, abort)
    }
    // Keep process-local activity continuous while preparing the turn
    // without writing a durable execution lifecycle event before
    // Session.beginAssistantReplyWithCommit clears pendingDelivery.
    SessionStatus.markContinuingPromptGeneration(sessionID, abort)

    if (cycleState.titleEnsuredForOccurrenceID !== lastUser.id) {
      cycleState.titleEnsuredForOccurrenceID = lastUser.id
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
      const result = await executeCompactionControl(
        {
          control: compactionControl,
          sessionID,
          ownerGeneration,
          run: async (leaseSignal, controlAttempt) => {
            const auto = compactionControl.kind === "compaction_request"
            const requestedModel =
              compactionControl.payload.model &&
              typeof compactionControl.payload.model === "object" &&
              !Array.isArray(compactionControl.payload.model) &&
              typeof (compactionControl.payload.model as { providerID?: unknown }).providerID === "string" &&
              typeof (compactionControl.payload.model as { modelID?: unknown }).modelID === "string"
                ? {
                    providerID: (compactionControl.payload.model as { providerID: string }).providerID,
                    modelID: (compactionControl.payload.model as { modelID: string }).modelID,
                  }
                : undefined
            if (requestedModel) {
              const config = await EffectiveConfig.effective({ sessionID })
              await Provider.getModel(requestedModel.providerID, requestedModel.modelID, { config })
            }
            const summary = completedCompactionForSource(msgs, sourceUserMessageID)
            if (
              summary &&
              completedCompactionControlDisposition({ control: compactionControl, summary, messages: msgs }) ===
                "reuse"
            ) {
              return {
                status: "completed",
                disposition: auto ? "continue" : "stop",
                summaryMessageID: summary.info.id,
              }
            }
            return SessionCompaction.process({
              parentID: sourceUserMessageID,
              abort,
              leaseSignal,
              controlAttempt,
              sessionID,
              auto,
              overflow: compactionControl.payload.overflow === true,
              focus:
                typeof compactionControl.payload.focus === "string" ? compactionControl.payload.focus : undefined,
              model: requestedModel,
              prefixContext: SystemPrompt.activePrefix(sessionID),
            })
          },
        },
        acquireCompactionLease,
      )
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
        cycleState.acceptedInputMessageIDs = undefined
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
    cycleState.activeValidatedRuntimeContract = validatedRuntimeContract

    if (!cycleState.acceptedInputMessageIDs && !deliver.length) {
      cycleState.acceptedInputMessageIDs = failedAcceptedInputBatch(inputHistory, attachedTargets, lastUser.id)
    }
    cycleState.acceptedInputMessageIDs ??= continuationInputs(lastUser)
    // Retain older completed inputs in history, outside this reply's acceptance set.
    cycleState.acceptedInputMessageIDs ??= currentUnacceptedInputBatch(inputHistory, lastUser, deliver, retiredInputs)

    return {
      kind: "execute",
      consumedSteps: consumedTurnSteps(sessionID, cycleState.acceptedInputMessageIDs),
      msgs,
      lastUser,
      lastFinished,
      lastFinishedRequestTokens,
      acceptedInputMessageIDs: cycleState.acceptedInputMessageIDs,
    }
  }
}
