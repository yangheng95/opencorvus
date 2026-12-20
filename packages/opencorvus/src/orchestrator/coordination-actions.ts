import { materializeProjectedWorkerBinding, sameProjectedWorkerBinding, type ProjectedWorkerBinding } from "@/agent/projected-worker-binding"
import { sameProjectedWorkerIdentity } from "@/agent/projected-worker-identity"
import { RuntimeTemplateRegistry } from "@/agent/runtime-template-registry"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import { AGENT_COORDINATION_DECISIONS } from "@/engine/agent-coordination-decision"
import {
  agentCoordinationQuestionID,
  createAgentCoordinationResponse,
  findAgentCoordinationAction,
  findAgentCoordinationRequest,
  findAgentCoordinationResponse,
  resolveAgentCoordinationSessionLineage,
  AgentCoordinationRedispatchBindingSchema,
  type AgentCoordinationRedispatchBinding,
  type AgentCoordinationDecision,
  type AgentCoordinationRequestRow,
  type AgentCoordinationSessionLineageSource,
} from "@/engine/agent-coordination"
import { findInteractionByExternal, requireTask } from "@/engine/store"
import { sessionRole } from "@/engine/task-session-lineage"
import { Identifier } from "@/id/id"
import { Session } from "@/session"
import {
  isProjectedWorkerRuntimeContract,
  SessionRuntimeContractStore,
  type ProjectedWorkerRuntimeContract,
} from "@/session/runtime-contract"
import { validateSessionRuntimeContractForContinuation } from "@/session/runtime-contract-validation"
import z from "zod"
import { Question } from "@/question"
import { assertTaskRootSessionLineageForConfig, type TaskWithRootSession } from "./tool-execution-context"

function projectedCoordinationActor(binding: ProjectedWorkerBinding): string {
  return `Projected agent "${binding.identity.agentID}" via the "${binding.identity.dispatchAdapterID}" typed adapter`
}

function assertDirectReplySessionKind(input: { taskID: string; sessionID: string }): {
  kind: string
  baseRole: string
  runtimeContract: ProjectedWorkerRuntimeContract
} {
  const kind = sessionRole(input.sessionID)
  if (!kind) {
    throw new Error(`Session ${input.sessionID} has no task agent kind`)
  }
  const installed = SessionRuntimeContractStore.get(input.sessionID)
  if (!installed || installed.identity.identityKind !== "projected-worker") {
    throw new Error(`Session ${input.sessionID} has no projected worker runtime identity for agent control`)
  }
  const runtimeContract = validateSessionRuntimeContractForContinuation({
    sessionID: input.sessionID,
    expectedSessionKind: kind,
    expectedTaskID: input.taskID,
    expectedAgentID: installed.identity.agentID,
    expectedWorkerTurnDescriptor: {
      id: installed.identity.workerTurnDescriptorID,
      hash: installed.identity.workerTurnDescriptorHash,
    },
    requireWorkerTurnDescriptor: true,
    requireRuntimeContract: true,
  })
  if (!runtimeContract || !isProjectedWorkerRuntimeContract(runtimeContract)) {
    throw new Error(`Session ${input.sessionID} projected worker runtime identity disappeared during agent control`)
  }
  RuntimeTemplateRegistry.get(runtimeContract.identity.baseRole)
  return { kind, baseRole: runtimeContract.identity.baseRole, runtimeContract }
}

export function assertDirectReplySessionLineage(input: { taskID: string; sessionID: string }): {
  kind: string
  baseRole: string
  runtimeContract: ProjectedWorkerRuntimeContract
  lineageSource: AgentCoordinationSessionLineageSource
} {
  const lineage = resolveAgentCoordinationSessionLineage(input)
  const { kind, baseRole, runtimeContract } = assertDirectReplySessionKind(input)
  return { kind, baseRole, runtimeContract, lineageSource: lineage.source }
}

export async function assertAgentCoordinationRequestSessionLineage(input: {
  taskID: string
  sessionID: string
}): Promise<{ task: TaskWithRootSession; session: Session.Info }> {
  const task = await assertTaskRootSessionLineageForConfig(requireTask(input.taskID))
  const session = await Session.assertLineageInProject({
    sessionID: input.sessionID,
    projectID: task.project_id,
  })
  return { task, session }
}

export function requireAgentCoordinationRequestForResponse(input: {
  taskID: string
  requestID: string
}): AgentCoordinationRequestRow {
  const request = findAgentCoordinationRequest({
    taskID: input.taskID,
    requestID: input.requestID,
  })
  if (!request) {
    throw new Error(`agent coordination request ${input.requestID} does not belong to task ${input.taskID}`)
  }
  return request
}

function persistedRedispatchBindingForRespondedRequest(input: {
  taskID: string
  request: AgentCoordinationRequestRow
}): AgentCoordinationRedispatchBinding | undefined {
  const response = input.request.payload.response_id
    ? findAgentCoordinationResponse({
        taskID: input.taskID,
        responseID: input.request.payload.response_id,
      })
    : undefined
  const responseAction = response
    ? findAgentCoordinationAction({
        taskID: input.taskID,
        actionID: response.payload.action_id,
      })
    : undefined
  const action = responseAction?.payload.action === "redispatch_worker" ? responseAction : undefined
  if (!action) return undefined
  const binding = redispatchBindingFromActionResult({
    actionID: action.payload.action_id,
    result: action.payload.result ?? {},
  })
  if (!sameProjectedWorkerBinding(binding, input.request.payload.worker_binding)) {
    throw new Error(
      `agent coordination redispatch action ${action.payload.action_id} binding does not match the frozen request worker binding`,
    )
  }
  return binding
}

export function redispatchBindingFromActionResult(input: {
  actionID: string
  result: Record<string, unknown>
}): AgentCoordinationRedispatchBinding {
  const rawBinding = input.result.redispatch_binding
  const parsed = AgentCoordinationRedispatchBindingSchema.safeParse(rawBinding)
  if (!parsed.success) {
    throw new Error(`agent coordination redispatch action ${input.actionID} has malformed redispatch_binding`)
  }
  return parsed.data
}

export function requireAgentCoordinationRedispatchBindingForRequest(input: {
  taskID: string
  request: AgentCoordinationRequestRow
}): AgentCoordinationRedispatchBinding {
  if (input.request.payload.status !== "responded") {
    throw new Error(
      `agent coordination request ${input.request.payload.request_id} has no persisted redispatch decision`,
    )
  }
  const persisted = persistedRedispatchBindingForRespondedRequest(input)
  if (!persisted) {
    throw new Error(
      `responded agent coordination request ${input.request.payload.request_id} has no persisted redispatch binding`,
    )
  }
  return persisted
}

export function requireAgentCoordinationWorkerWorkScope(input: {
  request: AgentCoordinationRequestRow
  binding: ProjectedWorkerBinding
}) {
  const descriptor = WorkerTurnDescriptor.get({
    id: input.binding.workerTurnDescriptorID,
    sessionID: input.request.payload.session_id,
  })
  if (!descriptor || descriptor.hash !== input.binding.workerTurnDescriptorHash) {
    throw new Error(
      `agent coordination redispatch worker descriptor ${input.binding.workerTurnDescriptorID} does not match the frozen request binding`,
    )
  }
  if (
    !sameProjectedWorkerIdentity(descriptor.payload.identity, input.binding.identity) ||
    descriptor.payload.expertSquadID !== input.binding.expertSquadID
  ) {
    throw new Error(
      `agent coordination redispatch worker descriptor ${input.binding.workerTurnDescriptorID} identity does not match the frozen request binding`,
    )
  }
  return descriptor.payload.lifecycle.workScope
}

export function requireInstalledAgentCoordinationWorkerBinding(input: {
  sessionID: string
  binding: ProjectedWorkerBinding
}): { binding: ProjectedWorkerBinding; runtimeContract: ProjectedWorkerRuntimeContract } {
  const runtimeContract = SessionRuntimeContractStore.get(input.sessionID)
  if (!runtimeContract || !isProjectedWorkerRuntimeContract(runtimeContract)) {
    throw new Error(`agent coordination session ${input.sessionID} has no projected worker runtime binding`)
  }
  const installed = materializeProjectedWorkerBinding({
    identity: runtimeContract.identity,
    expertSquadID: runtimeContract.identity.expertSquadID,
    workerTurnDescriptorID: runtimeContract.identity.workerTurnDescriptorID,
    workerTurnDescriptorHash: runtimeContract.identity.workerTurnDescriptorHash,
  })
  if (!sameProjectedWorkerBinding(input.binding, installed)) {
    throw new Error(
      `agent coordination session ${input.sessionID} installed worker binding does not match the frozen request worker binding`,
    )
  }
  return { binding: installed, runtimeContract }
}

export function replayedAgentCoordinationActionResult(input: {
  taskID: string
  response: Awaited<ReturnType<typeof createAgentCoordinationResponse>>
  askUser?: {
    sessionID: string
    questions: Question.Info[]
    tool: { messageID: string; callID: string }
  }
}): string | undefined {
  if (input.response.createdNow !== false) return undefined
  const action = findAgentCoordinationAction({
    taskID: input.taskID,
    actionID: input.response.payload.action_id,
  })
  if (!action) {
    throw new Error(
      `agent coordination replay response ${input.response.payload.response_id} points to missing action ${input.response.payload.action_id}`,
    )
  }
  const request = findAgentCoordinationRequest({
    taskID: input.taskID,
    requestID: input.response.payload.request_id,
  })
  if (!request) {
    throw new Error(
      `agent coordination replay response ${input.response.payload.response_id} points to missing request ${input.response.payload.request_id}`,
    )
  }
  const actor = projectedCoordinationActor(request.payload.worker_binding)
  if (action.payload.status === "completed") {
    if (action.payload.action === "ask_user") {
      if (!input.askUser) return undefined
      const result = z
        .object({
          question_id: z.string().min(1),
          interaction_id: Identifier.schema("interaction"),
          interaction_status: z.enum(["answered", "rejected", "expired"]),
        })
        .strict()
        .parse(action.payload.result)
      const expectedQuestionID = agentCoordinationQuestionID(action.payload.action_id)
      if (result.question_id !== expectedQuestionID) {
        throw new Error(
          `Completed A2A ask_user action ${action.payload.action_id} points to question ${result.question_id}, expected ${expectedQuestionID}`,
        )
      }
      const interaction = findInteractionByExternal(expectedQuestionID)
      if (!interaction || interaction.id !== result.interaction_id) {
        throw new Error(
          `Completed A2A ask_user action ${action.payload.action_id} points to missing interaction ${result.interaction_id}`,
        )
      }
      requireAgentCoordinationQuestionInteraction({
        action,
        actionID: action.payload.action_id,
        taskID: input.taskID,
        sessionID: input.askUser.sessionID,
        questions: input.askUser.questions,
        tool: input.askUser.tool,
        interaction,
      })
      if (interaction.status !== result.interaction_status) {
        throw new Error(
          `Completed A2A ask_user action ${action.payload.action_id} settled as ${result.interaction_status}, but interaction ${interaction.id} is ${interaction.status}`,
        )
      }
      return renderAgentCoordinationAskUserTerminal({
        requestID: request.payload.request_id,
        responseID: input.response.payload.response_id,
        actionID: action.payload.action_id,
        questionID: expectedQuestionID,
        interaction,
        questions: input.askUser.questions,
        replayed: true,
      })
    }
    return (
      `${actor} replayed coordination response ${input.response.payload.response_id}; ` +
      `action=${action.payload.action_id} already completed as ${action.payload.action}.`
    )
  }
  if (action.payload.status === "failed") {
    return (
      `${actor} replayed coordination response ${input.response.payload.response_id}; ` +
      `action=${action.payload.action_id} already failed and the request remains pending for a new response.`
    )
  }
  return undefined
}

export function requireAgentCoordinationQuestionInteraction(input: {
  action: NonNullable<ReturnType<typeof findAgentCoordinationAction>>
  actionID: string
  taskID: string
  sessionID: string
  questions: Question.Info[]
  tool: { messageID: string; callID: string }
  interaction: NonNullable<ReturnType<typeof findInteractionByExternal>>
}) {
  const questionID = agentCoordinationQuestionID(input.actionID)
  if (input.interaction.external_id !== questionID) {
    throw new Error(
      `A2A ask_user interaction ${input.interaction.id} has question ${input.interaction.external_id}, expected ${questionID}`,
    )
  }
  if (input.interaction.task_id !== input.taskID) {
    throw new Error(
      `A2A ask_user interaction ${input.interaction.id} belongs to task ${input.interaction.task_id}, not ${input.taskID}`,
    )
  }
  if (input.interaction.session_id !== input.sessionID) {
    throw new Error(
      `A2A ask_user interaction ${input.interaction.id} belongs to session ${input.interaction.session_id}, not ${input.sessionID}`,
    )
  }
  if (input.interaction.request_type !== "question") {
    throw new Error(
      `A2A ask_user interaction ${input.interaction.id} has type ${input.interaction.request_type}, expected question`,
    )
  }
  const payload = z
    .object({
      questions: z.array(Question.Info),
      tool: z.object({ messageID: z.string(), callID: z.string() }),
      expiry: Question.Expiry.optional(),
    })
    .parse(input.interaction.payload)
  if (JSON.stringify(payload.questions) !== JSON.stringify(input.questions)) {
    throw new Error(`A2A ask_user interaction ${input.interaction.id} changed the question payload`)
  }
  if (payload.tool.messageID !== input.tool.messageID || payload.tool.callID !== input.tool.callID) {
    throw new Error(`A2A ask_user interaction ${input.interaction.id} changed the persisted Tool binding`)
  }
  return { interaction: input.interaction, payload, questionID }
}

export function answersFromInteraction(
  interaction: NonNullable<ReturnType<typeof findInteractionByExternal>>,
): Question.Answer[] {
  return z.array(Question.Answer).parse(interaction.response?.answers)
}

export function expiryFromInteraction(interaction: NonNullable<ReturnType<typeof findInteractionByExternal>>) {
  const response = z
    .object({
      origin: z.literal("deadline"),
      time_expires: z.number().int().positive(),
    })
    .parse(interaction.response)
  const requestExpiry = z.object({ expiry: Question.Expiry }).parse(interaction.payload).expiry
  if (requestExpiry.timeExpires !== response.time_expires) {
    throw new Error(`A2A ask_user interaction ${interaction.id} resolved against a different deadline`)
  }
  const timeResolved = z.number().int().positive().parse(interaction.time_resolved)
  return { timeExpires: response.time_expires, timeResolved, timeoutMs: requestExpiry.timeoutMs }
}

export function operatorRejectionFromInteraction(interaction: NonNullable<ReturnType<typeof findInteractionByExternal>>) {
  return z.object({ origin: z.literal("operator") }).parse(interaction.response)
}

export function renderAgentCoordinationAskUserTerminal(input: {
  requestID: string
  responseID: string
  actionID: string
  questionID: string
  interaction: NonNullable<ReturnType<typeof findInteractionByExternal>>
  questions: Question.Info[]
  replayed?: boolean
}): string {
  const prefix =
    `Responded to coordination request ${input.requestID} with ask_user. ` +
    `response=${input.responseID}; action=${input.actionID}; ` +
    `interaction=${input.interaction.id}; question=${input.questionID}`
  const replay = input.replayed ? " recovered from the completed durable action" : ""
  if (input.interaction.status === "answered") {
    const answers = answersFromInteraction(input.interaction)
    const renderedAnswers = input.questions
      .map((question, index) => `"${question.question}" -> ${(answers[index] ?? []).join(", ") || "(no answer)"}`)
      .join("\n")
    return `${prefix}${replay}.\nUser answered:\n${renderedAnswers}`
  }
  if (input.interaction.status === "expired") {
    expiryFromInteraction(input.interaction)
    return (
      `${prefix}${replay}; automatic deadline elapsed without an operator decision. ` +
      "Choose a concrete same-Task repair action or an explicitly named wait from the available evidence."
    )
  }
  if (input.interaction.status === "rejected") {
    operatorRejectionFromInteraction(input.interaction)
    return `${prefix}${replay}; user rejected the question.`
  }
  throw new Error(
    `Completed A2A ask_user interaction ${input.interaction.id} is ${input.interaction.status}, expected a terminal status`,
  )
}

export async function waitForQuestionInteraction(input: { questionID: string; taskID: string; resolved?: boolean; signal?: AbortSignal }) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    input.signal?.throwIfAborted()
    const interaction = findInteractionByExternal(input.questionID)
    if (interaction) {
      if (interaction.task_id !== input.taskID) {
        throw new Error(
          `A2A ask_user question ${input.questionID} projected to task ${interaction.task_id}, not ${input.taskID}`,
        )
      }
      if (input.resolved !== true || interaction.status !== "pending") return interaction
    }
    await Bun.sleep(25)
  }
  throw new Error(
    input.resolved === true
      ? `A2A ask_user question ${input.questionID} interaction did not resolve`
      : `A2A ask_user question ${input.questionID} did not project to an engine interaction`,
  )
}

export const agentCoordinationResponseInputSchema = z
  .object({
    request_id: z.string().min(1).describe("Pending agent_coordination_request artifact id."),
    decision: z
      .enum(AGENT_COORDINATION_DECISIONS)
      .describe(
        "redispatch records the only continuation authority and is applied by an explicit call to the currently projected dispatch Tool, using its exact schema with turn.kind=continuation and the returned coordination action authority; cancel_worker aborts a real requesting worker Runtime; ask_user opens a real task interaction.",
      ) as z.ZodType<AgentCoordinationDecision>,
    message: z
      .string()
      .optional()
      .describe("Visible incremental guidance for redispatch, or question text for ask_user when questions is omitted."),
    questions: z
      .array(
        z.object({
          question: z.string().min(1).describe("The complete question text to show the user."),
          header: z.string().min(1).describe("Short label used as a chip/title."),
          options: z
            .array(
              z.object({
                value: z.string().min(1).describe("Stable machine-facing value returned when selected."),
                label: z.string().min(1).describe("Display text."),
                description: z.string().min(1).describe("Explanation of this choice."),
              }),
            )
            .default([]),
          multiple: z.boolean().optional(),
          custom: z.boolean().optional(),
        }),
      )
      .min(1)
      .max(4)
      .optional()
      .describe(
        "Concrete user questions for decision=ask_user. Omit to ask one free-text question from message or reason.",
      ),
    reason: z.string().min(1).describe("Why this is the correct scheduling decision."),
  })
  .strict()
