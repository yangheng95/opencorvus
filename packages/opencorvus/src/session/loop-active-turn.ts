import { NamedError } from "@opencorvus-ai/util/error"
// Executable callers enter through session/prompt, which installs the application bindings.
import { canonicalWireSha256 } from "@/util/canonical-digest"
import { Message } from "./message"
import { MessageStore } from "./message-store"
import { hasUndecidedStandalonePermissionWait } from "@/permission/authority-continuations"
import { completedControllerFrontier } from "@/continuous-goal/store"

import { Session } from "."
import { SessionCompaction } from "./compaction"
import { SessionControl } from "./control"
import { SessionEventLog } from "./event-log"

import { SystemPrompt } from "./system"
import { EffectiveConfig } from "@/config/effective"
import { ConfigCandidateValidationError } from "@/config/candidate-validation"
import { MissingModelConfigError } from "@/config/model-resolution-error"
import { Provider } from "@/provider/provider"
import { ConversationCapability } from "@/conversation/capability"
import { Bus } from "@/bus"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"

import { SessionProcessor } from "./processor"
import { SessionStatus, sessionLifecycleOrderKey } from "./status"
import { ensureTitle } from "./prompt/title"
import { automationWakeIdentity } from "@/scheduler/automation/target-identity"
import { Database, sql } from "@/storage/db"
import { SessionPromptLoopFinishedError, SessionPromptState } from "./prompt/state"
import { SessionPromptOwner } from "./prompt/owner"
import { isExecutionCancellationError } from "./prompt/cancellation"
import { RsiRuntimeHealth } from "@/rsi/runtime-health"
import { ensureSessionGenomePin } from "@/rsi/session-pin"
import { GenomeTreeCache } from "@/rsi/tree-cache"
import { SessionRuntimeContractStore, type SessionRuntimeContract as RuntimeContract } from "./runtime-contract"
import { createTurnToolSurfaceCache } from "@/tool/surface-resolver"
import { timelineMessageOrderKey } from "@/timeline/order"
import {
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
} from "./completed-reply"
import {
  AgentLoop,
  collectLoopState,
  currentUnacceptedInputBatch,
  failedAcceptedInputBatch,
  partitionPendingDelivery,
  pendingToolInputs,
  type TurnCycleAdapter,
} from "@/runtime/agent-loop"
import {
  assertOrchestratorWakeInputBinding,
  createTaskRootTurnCoordinator,
} from "@/orchestrator/task-root-turn-adapter"
import { resolveSessionTurnModel } from "@/agent/worker-turn-adapter"
import {
  hasPendingConversationInbox,
  isPriorConversationWake,
  tryAdmitNextStepInbox,
  tryAdmitNextTurnInbox,
} from "./conversation-turn-adapter"
import * as compactionControl from "./loop-compaction-control"
import * as stepHooks from "./loop-step-hooks"
import * as turn from "./loop-turn"
import { prepareTurnCompletion } from "./turn-completion"
import { shouldRunRuntimeContractTurn, beginStandby } from "./loop-wait"
const {
  completedCompactionForSource,
  actionableControlKinds,
  summaryControlFailure,
  executeCompactionControl,
  completedCompactionControlDisposition,
} = compactionControl
const { log, touch, state, flushCallbacks, attachedReplyTargets, fireStepHook } = stepHooks
const { processTurn, validateSessionRuntimeContractForContinuation, sessionKindRequiresRuntimeContract } = turn

type SummaryTarget = compactionControl.SummaryTarget

export type Standby = {
  type: "standby"
  waitForWake: Promise<void>
  summary?: SummaryTarget
}
export type ActiveTurnOutcome = Standby | { type: "stop"; finalized: boolean }
interface ActiveTurnContext {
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
export async function executeActiveTurn({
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
}: ActiveTurnContext): Promise<ActiveTurnOutcome> {
  const { id: sessionID, directory } = session
  const toolLoop = SessionProcessor.createToolLoopState(sessionID)
  const surfaceCache = createTurnToolSurfaceCache()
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
      const {
        messages: durableMessages,
        inputHistory,
        newest,
      } = await Message.compactedHistory(MessageStore.stream(sessionID))
      const attachedTargets = new Set(attachedReplyTargets(sessionID, directory))
      const { visible: msgs, deliver } = partitionPendingDelivery(
        durableMessages,
        attachedTargets,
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
      activeRunRuntimeContractTurn = runRuntimeContractTurn ? currentRuntimeContract : undefined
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
      // A standalone session waiting on an undecided durable permission must
      // neither generate a second reply for the blocked input nor drain queued
      // inbox entries ahead of the human decision or cancellation.
      if (
        turn &&
        !compaction &&
        !runRuntimeContractTurn &&
        session.kind !== "mission" &&
        hasUndecidedStandalonePermissionWait({ projectID: session.projectID, sessionID })
      ) {
        return { kind: "break", result: { type: "stop", finalized: false } }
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
      if (
        acceptedInputMessageIDs &&
        previousOccurrence?.owner === abort &&
        previousOccurrence.inputMessageID !== lastUser.id
      ) {
        const stepID = SessionPromptState.latestMessageID(sessionID, abort)
        const earlier = stepID && inputHistory.findLast((message) => message.info.id === stepID)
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
          acceptedInputMessageIDs = undefined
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
          acceptedInputMessageIDs = undefined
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
              acceptedInputMessageIDs = undefined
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
              acceptedInputMessageIDs = undefined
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
      const { scheduler, activationID, taskRootAssistant, openAssistant } = await taskRootCoordinator.resolveActivation(
        {
          sessionID,
          lastUser: stepInput.lastUser,
          runtimeContract: activeValidatedRuntimeContract,
        },
      )
      let model: Provider.Model
      try {
        model = await resolveSessionTurnModel({
          sessionID,
          lastUser: stepInput.lastUser,
          runtimeContract: activeValidatedRuntimeContract,
          schedulerBaseRole: scheduler?.baseRole,
          openAssistant,
        })
      } catch (error) {
        await settleModelResolutionFailure({
          sessionID, lastUser: stepInput.lastUser, acceptedInputMessageIDs: stepInput.acceptedInputMessageIDs,
          activationID, openAssistant, error,
        })
        return "stop"
      }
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
      let turnAdmitted = Boolean(openAssistant)
      return await GenomeTreeCache.providePin(genomePin, async () => {
        try {
          if (
            !genomePin.replayRunID &&
            config.snapshot === true &&
            !SessionEventLog.list(sessionID, {
              kinds: ["session_control"],
              controlKind: "rsi_workspace",
              refID: stepInput.lastUser.id,
              limit: 1,
            }).length
          ) {
            const { Snapshot } = await import("@/snapshot")
            const tree = await Snapshot.track()
            if (tree) {
              const { freezeTree } = await import("@/snapshot/materialize")
              const workspace = await freezeTree(tree, stepInput.lastUser.id)
              stepInput.abort.throwIfAborted()
              SessionEventLog.append({
                sessionID,
                kind: "session_control",
                refID: stepInput.lastUser.id,
                payload: { control_kind: "rsi_workspace", workspace },
              })
            }
          }
          const health: { receipt: "verified" | "provider" | "task" | "unattributed" } = { receipt: "unattributed" }
          const outcome = await processTurn(
            { resolveTools, prepareTurnCompletion },
            {
              onReceipt: (result) => {
                health.receipt = result
              },
              onAdmitted: () => {
                turnAdmitted = true
              },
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
            },
          )
          if (!genomePin.replayRunID && (stepInput.abort.aborted || health.receipt !== "verified")) {
            await RsiRuntimeHealth.turn(
              genomePin,
              turnOccurrenceID,
              undefined,
              stepInput.abort.aborted ? "cancel" : health.receipt,
            )
          }
          return outcome
        } catch (error) {
          if (!genomePin.replayRunID)
            await RsiRuntimeHealth.turn(
              genomePin,
              turnOccurrenceID,
              error,
              isExecutionCancellationError(error) ? "cancel" : "unattributed",
            )
          if (
            !turnAdmitted &&
            !stepInput.abort.aborted &&
            !isExecutionCancellationError(error) &&
            isPermanentPreAdmissionSetupError(error)
          ) {
            await settleTurnPreparationFailure({
              sessionID,
              lastUser: stepInput.lastUser,
              acceptedInputMessageIDs: stepInput.acceptedInputMessageIDs,
              activationID,
              openAssistant,
              model,
              error,
            })
            return "stop"
          }
          throw error
        }
      })
    },
    async afterStep({ step: completedStep, turn, lastUser }) {
      const pendingCompaction =
        turn === "continue" && SessionControl.hasPending(sessionID, { kinds: ["compaction_request"] })
      if (activeRunRuntimeContractTurn && !pendingCompaction)
        SessionRuntimeContractStore.consumeWake(sessionID, activeRunRuntimeContractTurn)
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

function isPermanentPreAdmissionSetupError(error: unknown): boolean {
  return (
    Provider.ModelNotFoundError.isInstance(error) ||
    Provider.InitError.isInstance(error) ||
    MissingModelConfigError.isInstance(error) ||
    ConfigCandidateValidationError.isInstance(error) ||
    ConversationCapability.InvalidAssignmentError.isInstance(error)
  )
}

/** The active Turn owns both the durable assistant and its subsequent error publication. */
export async function settleTurnPreparationFailure({
  sessionID, lastUser, acceptedInputMessageIDs, activationID, openAssistant, model, error,
}: {
  sessionID: string
  lastUser: Message.User
  acceptedInputMessageIDs: readonly string[]
  activationID?: string
  openAssistant?: Message.Assistant
  model?: Pick<Provider.Model, "id" | "providerID" | "api">
  error: unknown
}) {
  if (!isPermanentPreAdmissionSetupError(error)) throw error
  const now = Date.now()
  const replyError = Provider.ModelNotFoundError.isInstance(error)
    ? new NamedError.Unknown({
        message: `Model not found: ${error.data.providerID}/${error.data.modelID}.` +
          (error.data.suggestions?.length ? ` Did you mean: ${error.data.suggestions.join(", ")}?` : ""),
      }).toObject()
    : Message.fromError(error, { providerID: openAssistant?.providerID ?? model?.providerID ?? lastUser.model.providerID })
  const assistant = openAssistant ?? {
    id: activationID
      ? Identifier.deterministic("message", `task-root-assistant-v1\0${lastUser.id}`)
      : Identifier.ascending("message"),
    parentID: lastUser.id,
    acceptedInputMessageIDs: [...acceptedInputMessageIDs],
    role: "assistant" as const,
    author: lastUser.agent,
    agent: lastUser.agent,
    variant: lastUser.variant,
    path: {
      cwd: Instance.directory,
      root: Instance.worktree,
    },
    cost: 0,
    tokens: {
      total: 0,
      input: 0,
      output: 0,
      reasoning: 0,
      cache: { read: 0, write: 0 },
    },
    modelID: model?.id ?? lastUser.model.modelID,
    providerID: model?.providerID ?? lastUser.model.providerID,
    ...(model?.api.protocol ? { protocol: model.api.protocol } : {}),
    ...(activationID ? { activationID } : {}),
    sessionID,
    time: { created: now },
  }
  const failedReply = Message.Assistant.parse({
    ...assistant,
    finish: "error",
    error: replyError,
    time: { ...assistant.time, completed: now },
  })
  if (openAssistant) await Session.updateMessage(failedReply)
  else await Session.beginAssistantReply(failedReply)
  await Bus.publish(Session.Event.Error, {
    sessionID,
    orderKey: sessionLifecycleOrderKey(sessionID),
    error: replyError,
  })
}

export async function settleModelResolutionFailure(input: {
  sessionID: string
  lastUser: Message.User
  acceptedInputMessageIDs: readonly string[]
  activationID?: string
  openAssistant?: Message.Assistant
  error: unknown
}) {
  return settleTurnPreparationFailure(input)
}
