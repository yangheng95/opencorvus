import { EffectiveConfig } from "@/config/effective"
import type { Config } from "@/config/config"
import {
  orchestratorCommittedDecisionInParts,
  type OrchestratorDecisionToolName,
} from "@/orchestrator/decision-tool-names"
import { TaskRootIngressIntegrityError } from "@/engine/task-root-ingress-integrity"
import { taskRootIngressSemanticTurnLimit } from "@/engine/task-root-ingress-policy-read"
import { Identifier } from "@/id/id"
import type { Provider } from "@/provider/provider"
import { isSettledReplyToUserMessage } from "@/session/completed-reply"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import {
  isProjectedSchedulerRuntimeContract,
  SessionRuntimeContractStore,
  type SessionRuntimeContract,
} from "@/session/runtime-contract"
import { NotFoundError } from "@/storage/db"

export function taskRootDecisionGapStepIDs(message: Message.WithParts): string[] {
  return message.parts
    .filter((part): part is Message.StepFinishPart => part.type === "step-finish" && part.reason !== "tool-calls")
    .map((part) => part.id)
}

export function taskRootAssistantCommittedDecision(
  message: Message.WithParts,
): OrchestratorDecisionToolName | undefined {
  return orchestratorCommittedDecisionInParts(message.parts)
}

export function taskRootAssistantHasDecisionReceipt(message: Message.WithParts): boolean {
  return taskRootAssistantCommittedDecision(message) !== undefined
}

export function taskRootDecisionRepairPrompt(input: { attempt: number; limit: number }): string {
  return [
    "<task-root-decision-repair>",
    `The previous streamed Provider step ended without a valid Task-root decision receipt (attempt ${input.attempt} of ${input.limit}).`,
    "Any text you already streamed is visible to the operator and remains part of this same assistant response. Do not repeat or paraphrase that answer.",
    "Continue the same visible assistant Turn and now call exactly one valid current decision Tool, using the active frontier dispatch Tool when the decision contains parallel workers.",
    "Complete the missing control receipt using the callable Tool's exact argument schema and current Task facts. A restriction on product work does not waive this protocol receipt; it does prohibit unrequested commands, edits, research or delegation. Do not resume historical work merely to finish the receipt.",
    "Inspect facts only when the decision still requires them. Add visible prose only for a material correction or new information. The Host will not infer or choose the decision for you.",
    "</task-root-decision-repair>",
  ].join("\n")
}

export type TaskRootActivationAssistant = Message.WithParts & { info: Message.Assistant }

export async function readTaskRootActivationAssistant(
  sessionID: string,
  user: Message.User,
  activationID: string,
): Promise<TaskRootActivationAssistant | undefined> {
  const messageID = Identifier.deterministic("message", `task-root-assistant-v1\0${user.id}`)
  const persisted = await MessageStore.get({ sessionID, messageID }).catch((error) => {
    if (NotFoundError.isInstance(error as Error)) return undefined
    throw error
  })
  if (!persisted) return undefined
  const info = persisted.info
  if (
    info.role !== "assistant" ||
    info.parentID !== user.id ||
    info.activationID !== activationID ||
    info.sessionID !== sessionID ||
    info.author !== user.agent ||
    info.agent !== user.agent
  ) {
    throw new Error(`Task-root assistant ${messageID} does not belong to activation ${activationID}`)
  }
  return { ...persisted, info }
}

export function assertOrchestratorWakeInputBinding(input: {
  sessionID: string
  runRuntimeContractTurn: boolean
  runtimeContract: SessionRuntimeContract | undefined
  lastUserID: string
}): void {
  if (
    input.runRuntimeContractTurn &&
    input.runtimeContract?.identity.identityKind === "projected-scheduler" &&
    input.runtimeContract.identity.inputMessageID &&
    input.lastUserID !== input.runtimeContract.identity.inputMessageID
  ) {
    throw new Error(
      `Orchestrator wake ${input.runtimeContract.identity.taskIngressID ?? "<unknown>"} is bound to input ` +
        `${input.runtimeContract.identity.inputMessageID}, but Session ${input.sessionID} current input is ${input.lastUserID}`,
    )
  }
}

export async function assertTaskRootCompletedReplyIntegrity(input: {
  sessionID: string
  replyToMessageID: string
}): Promise<void> {
  const identity = SessionRuntimeContractStore.get(input.sessionID)?.identity
  if (identity?.identityKind !== "projected-scheduler" || !identity.taskIngressID) return
  const assistant = await MessageStore.get({
    sessionID: input.sessionID,
    messageID: Identifier.deterministic("message", `task-root-assistant-v1\0${input.replyToMessageID}`),
  }).catch((error) => {
    if (NotFoundError.isInstance(error as Error)) return undefined
    throw error
  })
  if (
    assistant?.info.role === "assistant" &&
    assistant.info.activationID === identity.taskIngressActivationID &&
    assistant.info.parentID === input.replyToMessageID &&
    assistant.info.time.completed !== undefined &&
    !isSettledReplyToUserMessage(assistant, input.replyToMessageID)
  ) {
    throw new TaskRootIngressIntegrityError(
      identity.taskIngressID,
      `Completed Task-root assistant ${assistant.info.id} has no durable reply to ${input.replyToMessageID}`,
    )
  }
}

export type TaskRootPreparedTurn =
  | { kind: "already-completed" }
  | {
      kind: "active"
      taskRootActivation: string | undefined
      openTaskRootAssistant: TaskRootActivationAssistant | undefined
      retainAssistantOnToolContinuation: boolean
      stopAfterAssistantCompletion: boolean
      retainAssistantForNextProviderStep?: (message: Message.Assistant) => Promise<boolean>
      extraSystemBlocks: Array<{ label: string; text: string }>
    }

export function prepareTaskRootTurnStep(input: {
  sessionID: string
  runtimeContract: SessionRuntimeContract | undefined
  taskRootAssistant: TaskRootActivationAssistant | undefined
  model: Provider.Model
  acceptedInputMessageIDs: readonly string[]
}): TaskRootPreparedTurn {
  const runtimeIdentity = input.runtimeContract?.identity
  const taskRootActivation =
    runtimeIdentity?.identityKind === "projected-scheduler" && runtimeIdentity.taskIngressID
      ? runtimeIdentity.taskIngressActivationID
      : undefined
  const taskRootAssistant = input.taskRootAssistant
  if (taskRootAssistant && taskRootAssistant.info.activationID !== taskRootActivation) {
    throw new Error(
      `Task-root assistant ${taskRootAssistant.info.id} does not belong to activation ${taskRootActivation}`,
    )
  }
  if (taskRootAssistant?.info.time.completed !== undefined) {
    return { kind: "already-completed" }
  }
  const openTaskRootAssistant = taskRootAssistant
  const taskRootDecisionGapCount = openTaskRootAssistant
    ? taskRootDecisionGapStepIDs(openTaskRootAssistant).length
    : 0
  const taskRootSemanticTurnLimit =
    taskRootActivation && runtimeIdentity?.identityKind === "projected-scheduler" && runtimeIdentity.taskIngressID
      ? taskRootIngressSemanticTurnLimit(runtimeIdentity.taskIngressID)
      : undefined
  if (
    openTaskRootAssistant &&
    (openTaskRootAssistant.info.modelID !== input.model.id ||
      openTaskRootAssistant.info.providerID !== input.model.providerID)
  ) {
    throw new Error(
      `Task-root activation ${taskRootActivation} open assistant ${openTaskRootAssistant.info.id} identity changed before its next Provider step`,
    )
  }
  if (
    openTaskRootAssistant &&
    JSON.stringify(Message.acceptedInputMessageIDs(openTaskRootAssistant.info)) !==
      JSON.stringify(input.acceptedInputMessageIDs)
  ) {
    throw new Error(
      `Task-root assistant ${openTaskRootAssistant.info.id} accepted input identities changed within one activation`,
    )
  }

  const extraSystemBlocks: Array<{ label: string; text: string }> = []
  const needsTaskRootDecisionRepair =
    openTaskRootAssistant &&
    taskRootSemanticTurnLimit !== undefined &&
    taskRootDecisionGapCount > 0 &&
    !taskRootAssistantHasDecisionReceipt(openTaskRootAssistant)
  if (needsTaskRootDecisionRepair && taskRootSemanticTurnLimit !== undefined) {
    extraSystemBlocks.push({
      label: "task-root-decision-repair",
      text: taskRootDecisionRepairPrompt({
        attempt: Math.min(taskRootDecisionGapCount + 1, taskRootSemanticTurnLimit),
        limit: taskRootSemanticTurnLimit,
      }),
    })
  }

  return {
    kind: "active",
    taskRootActivation,
    openTaskRootAssistant,
    retainAssistantOnToolContinuation: Boolean(taskRootActivation),
    stopAfterAssistantCompletion: Boolean(taskRootActivation),
    retainAssistantForNextProviderStep:
      taskRootActivation && taskRootSemanticTurnLimit !== undefined
        ? async (message) => {
            const persisted = await MessageStore.get({
              sessionID: input.sessionID,
              messageID: message.id,
            })
            if (taskRootAssistantHasDecisionReceipt(persisted)) {
              message.finish = "stop"
              return false
            }
            return taskRootDecisionGapStepIDs(persisted).length < taskRootSemanticTurnLimit
          }
        : undefined,
    extraSystemBlocks,
  }
}

export function createTaskRootTurnCoordinator() {
  let turnSelection:
    | {
        activationID: string
        apply: ReturnType<typeof EffectiveConfig.bindTurnModelSelection>
      }
    | undefined

  return {
    async resolveActivation(input: {
      sessionID: string
      lastUser: Message.User
      runtimeContract: SessionRuntimeContract | undefined
    }) {
      const scheduler =
        input.runtimeContract && isProjectedSchedulerRuntimeContract(input.runtimeContract)
          ? input.runtimeContract.identity
          : undefined
      const activationID = scheduler?.taskIngressID ? scheduler.taskIngressActivationID : undefined
      const taskRootAssistant = activationID
        ? await readTaskRootActivationAssistant(input.sessionID, input.lastUser, activationID)
        : undefined
      const openAssistant =
        taskRootAssistant?.info.time.completed === undefined ? taskRootAssistant?.info : undefined
      return { scheduler, activationID, taskRootAssistant, openAssistant }
    },

    bindTurnConfig(input: {
      activationID: string | undefined
      openAssistant: Message.Assistant | undefined
      currentConfig: Config.Info
    }): Config.Info {
      if (!input.activationID) {
        turnSelection = undefined
        return input.currentConfig
      }
      if (turnSelection?.activationID !== input.activationID) {
        if (input.openAssistant) {
          throw new Error(
            `Task-root activation ${input.activationID} lost its open assistant's model selection`,
          )
        }
        turnSelection = {
          activationID: input.activationID,
          apply: EffectiveConfig.bindTurnModelSelection(input.currentConfig),
        }
      }
      return turnSelection.apply(input.currentConfig)
    },
  }
}
