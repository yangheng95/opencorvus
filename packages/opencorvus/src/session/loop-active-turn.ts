import { NamedError } from "@opencorvus-ai/util/error"
import { Log } from "@/util/log"
import { canonicalWireSha256 } from "@/util/canonical-digest"
import { Message } from "./message"
import { Session } from "."
import { SessionControl } from "./control"
import { SessionEventLog } from "./event-log"
import { EffectiveConfig } from "@/config/effective"
import { ConfigCandidateValidationError } from "@/config/candidate-validation"
import { MissingModelConfigError } from "@/config/model-resolution-error"
import {
  CatalogBindingStaleError,
  HostSessionMcpCatalogPreparationError,
  McpRuntimeNameCollisionError,
} from "@/mcp/contracts"
import { Provider } from "@/provider/provider"
import { ConversationCapability } from "@/conversation/capability"
import { Bus } from "@/bus"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { SessionProcessor } from "./processor"
import { SessionStatus, sessionLifecycleOrderKey } from "./status"
import { isExecutionCancellationError } from "./prompt/cancellation"
import { RsiRuntimeHealth } from "@/rsi/runtime-health"
import { ensureSessionGenomePin } from "@/rsi/session-pin"
import { GenomeTreeCache } from "@/rsi/tree-cache"
import { SessionRuntimeContractStore } from "./runtime-contract"
import { createTurnToolSurfaceCache } from "@/tool/surface-resolver"
import { completedReplyToUserMessage } from "./completed-reply"
import { AgentLoop, type TurnCycleAdapter } from "@/runtime/agent-loop"
import { resolveSessionTurnModel } from "@/agent/worker-turn-adapter"
import { tryAdmitNextStepInbox } from "./conversation-turn-adapter"
import * as stepHooks from "./loop-step-hooks"
import * as turn from "./loop-turn"
import { prepareTurnCompletion } from "./turn-completion"
import { createBeforeStep, type ActiveTurnContext, type ActiveTurnOutcome, type TurnState } from "./turn-admission"
export type { Standby, ActiveTurnOutcome } from "./turn-admission"

const { flushCallbacks, fireStepHook } = stepHooks
const { processTurn } = turn
const log = Log.create({ service: "session.loop" })

export async function executeActiveTurn(context: ActiveTurnContext): Promise<ActiveTurnOutcome> {
  const { session, abort, taskRootCoordinator, resolveTools, finalizePrompt } = context
  const { id: sessionID, directory } = session
  const toolLoop = SessionProcessor.createToolLoopState(sessionID)
  const surfaceCache = createTurnToolSurfaceCache()
  const cycleState: TurnState = {}

  const cycleAdapter: TurnCycleAdapter<ActiveTurnOutcome> = {
    beforeStep: createBeforeStep(context, cycleState, surfaceCache),
    async executeStep(stepInput) {
      using _runtimeTurnOwnership = SessionRuntimeContractStore.claimOperation(
        sessionID,
        cycleState.activeValidatedRuntimeContract,
        "session model turn",
      )
      const { scheduler, activationID, taskRootAssistant, openAssistant } = await taskRootCoordinator.resolveActivation(
        {
          sessionID,
          lastUser: stepInput.lastUser,
          runtimeContract: cycleState.activeValidatedRuntimeContract,
        },
      )
      let model: Provider.Model
      try {
        model = await resolveSessionTurnModel({
          sessionID,
          lastUser: stepInput.lastUser,
          runtimeContract: cycleState.activeValidatedRuntimeContract,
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
      const turnOccurrenceID = `${sessionID}:${activationID ?? cycleState.activeOwnerGeneration}:${stepInput.step}:${stepInput.lastUser.id}`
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
            try {
              const { Snapshot } = await import("@/snapshot")
              const tree = await Snapshot.track(stepInput.abort)
              if (tree) {
                const { freezeTree } = await import("@/snapshot/materialize")
                const workspace = await freezeTree(
                  tree,
                  stepInput.lastUser.id,
                  AbortSignal.any([stepInput.abort, AbortSignal.timeout(10_000)]),
                )
                stepInput.abort.throwIfAborted()
                SessionEventLog.append({
                  sessionID,
                  kind: "session_control",
                  refID: stepInput.lastUser.id,
                  payload: { control_kind: "rsi_workspace", workspace },
                })
              }
            } catch (snapshotError) {
              if (stepInput.abort.aborted || isExecutionCancellationError(snapshotError)) {
                throw snapshotError
              }
              log.warn("failed to capture initial rsi workspace snapshot; continuing user turn without qualification evidence", {
                sessionID,
                userMessageID: stepInput.lastUser.id,
                error: snapshotError instanceof Error ? snapshotError.message : String(snapshotError),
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
              validatedRuntimeContract: cycleState.activeValidatedRuntimeContract,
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
      if (cycleState.activeRunRuntimeContractTurn && !pendingCompaction)
        SessionRuntimeContractStore.consumeWake(sessionID, cycleState.activeRunRuntimeContractTurn)
      await fireStepHook(sessionID, { step: completedStep, turn })
      if (turn === "restart") {
        SessionStatus.markContinuingPromptGeneration(sessionID, abort)
        cycleState.acceptedInputMessageIDs = undefined
        surfaceCache.clear()
        return { kind: "continue" }
      }
      if (
        await tryAdmitNextStepInbox({
          session,
          ownerGeneration: cycleState.activeOwnerGeneration,
          abort,
          pendingCompaction,
        })
      ) {
        // A correction can arrive as the final answer streams. Settle
        // that answer's callers before beginning the newly admitted input.
        const reply = await completedReplyToUserMessage(sessionID, lastUser.id, true)
        if (reply) flushCallbacks(sessionID, reply, directory, "reply")
        cycleState.acceptedInputMessageIDs = undefined
        surfaceCache.clear()
        return { kind: "continue" }
      }
      if (turn === "continue") return { kind: "continue" }

      if (await finalizePrompt(lastUser.id, undefined)) {
        cycleState.acceptedInputMessageIDs = undefined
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
    ConversationCapability.InvalidAssignmentError.isInstance(error) ||
    error instanceof CatalogBindingStaleError ||
    error instanceof HostSessionMcpCatalogPreparationError ||
    error instanceof McpRuntimeNameCollisionError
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
