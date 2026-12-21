import { Config } from "@/config/config"
import {
  agentCoordinationQuestionID,
  agentCoordinationQuestionAskedOccurrenceID,
  assertActiveAgentCoordinationActionInTransaction,
  completeAgentCoordinationAction,
  createAgentCoordinationResponse,
  failAgentCoordinationAction,
  findAgentCoordinationAction,
  type AgentCoordinationDecision,
} from "@/engine/agent-coordination"
import { findInteractionByExternal } from "@/engine/store"
import { SessionRuntimeContractStore } from "@/session/runtime-contract"
import { bindToolExecutionMode } from "@/tool/execution-mode"
import { NotFoundError } from "@/storage/db"
import { tool } from "ai"
import z from "zod"
import { AgentCoordinationActionSupersededError } from "@/engine/agent-coordination-errors"
import { Question } from "@/question"
import { cancelDispatchedSession } from "./subagent-cancellation-runtime"
import { requireTaskOrchestratorToolExecutionContext } from "./tool-execution-context"
import {
  assertAgentCoordinationRequestSessionLineage,
  requireAgentCoordinationRequestForResponse,
  redispatchBindingFromActionResult,
  requireAgentCoordinationWorkerWorkScope,
  requireInstalledAgentCoordinationWorkerBinding,
  replayedAgentCoordinationActionResult,
  requireAgentCoordinationQuestionInteraction,
  answersFromInteraction,
  expiryFromInteraction,
  operatorRejectionFromInteraction,
  renderAgentCoordinationAskUserTerminal,
  waitForQuestionInteraction,
  agentCoordinationResponseInputSchema,
} from "./coordination-actions"

type AgentCoordinationEffectAdmissionHook = (input: {
  taskID: string
  requestID: string
  responseID: string
  actionID: string
  decision: AgentCoordinationDecision
}) => void | Promise<void>
let agentCoordinationEffectAdmissionHookForTest: AgentCoordinationEffectAdmissionHook | undefined

export namespace AgentCoordinationToolTestHooks {
  export function replaceEffectAdmission(hook: AgentCoordinationEffectAdmissionHook): Disposable {
    if (agentCoordinationEffectAdmissionHookForTest) {
      throw new Error("Agent coordination effect-admission test hook is already installed")
    }
    agentCoordinationEffectAdmissionHookForTest = hook
    return {
      [Symbol.dispose]() {
        if (agentCoordinationEffectAdmissionHookForTest === hook) {
          agentCoordinationEffectAdmissionHookForTest = undefined
        }
      },
    }
  }
}

async function runAgentCoordinationEffectAdmissionHook(input: Parameters<AgentCoordinationEffectAdmissionHook>[0]) {
  await agentCoordinationEffectAdmissionHookForTest?.(input)
}

export function createCoordinationResponseTool(input: { taskID: string; agentSessionID: string }) {
  const { taskID } = input
  return bindToolExecutionMode(
  tool({
    description:
      "Answer one pending worker/operator-to-orchestrator coordination request. This is the only orchestrator path for scheduler guidance that continues/cancels a worker or asks the user through a real interaction; it requires request_id and writes visible request/response/action artifacts before executing the bound side effect.",
    inputSchema: agentCoordinationResponseInputSchema,
    execute: async ({ request_id, decision, message, questions, reason }: z.infer<typeof agentCoordinationResponseInputSchema>, options) => {
      const toolExecution = await requireTaskOrchestratorToolExecutionContext(
        options,
        "respond_agent_coordination",
        {
          taskID,
          agentSessionID: input.agentSessionID,
        },
      )
      const responseAudit = {
        orchestratorSessionID: toolExecution.orchestratorSessionID,
        orchestratorMessageID: toolExecution.orchestratorMessageID,
        orchestratorToolCallID: toolExecution.toolCallID,
        orchestratorToolPartID: toolExecution.toolPartID,
      }
      const request = requireAgentCoordinationRequestForResponse({ taskID, requestID: request_id })
      await assertAgentCoordinationRequestSessionLineage({
        taskID,
        sessionID: request.payload.session_id,
      })
      const guidance = message?.trim()
      if (request.payload.status === "responded") {
        const response = await createAgentCoordinationResponse({
          taskID,
          requestID: request.payload.request_id,
          ...responseAudit,
          decision,
          reason,
          ...(guidance ? { message: guidance } : {}),
        })
        const replayResult = replayedAgentCoordinationActionResult({ taskID, response })
        if (replayResult) return replayResult
      }

      if (decision === "redispatch") {
        const workScope = requireAgentCoordinationWorkerWorkScope({
          request,
          binding: request.payload.worker_binding,
        })
        const response = await createAgentCoordinationResponse({
          taskID,
          requestID: request.payload.request_id,
          ...responseAudit,
          decision,
          reason,
          ...(guidance ? { message: guidance } : {}),
        })
        const replayResult = replayedAgentCoordinationActionResult({ taskID, response })
        if (replayResult) return replayResult
        const action = findAgentCoordinationAction({ taskID, actionID: response.payload.action_id })
        if (!action || action.payload.status !== "pending") {
          throw new Error(
            `agent coordination redispatch action ${response.payload.action_id} is ${action?.payload.status ?? "missing"}`,
          )
        }
        const binding = redispatchBindingFromActionResult({
          actionID: action.payload.action_id,
          result: action.payload.result ?? {},
        })
        return JSON.stringify({
          status: "pending",
          request_id: request.payload.request_id,
          response_id: response.payload.response_id,
          continuation: {
            target: binding.identity.agentID,
            work_scope: workScope,
            turn: { kind: "continuation", authority: {
              kind: "coordination_action", coordination_action_id: response.payload.action_id,
            } },
          },
        })
      }
      if (decision === "cancel_worker") {
        const { session } = await assertAgentCoordinationRequestSessionLineage({
          taskID,
          sessionID: request.payload.session_id,
        })
        const kind = session.kind
        if (request.payload.worker_binding.identity.sessionKind !== kind) {
          throw new Error(
            `agent coordination cancellation session kind mismatch: session=${kind}, binding=${request.payload.worker_binding.identity.sessionKind}`,
          )
        }
        requireAgentCoordinationWorkerWorkScope({
          request,
          binding: request.payload.worker_binding,
        })
        const installedRuntimeContract = SessionRuntimeContractStore.get(request.payload.session_id)
        const runtimeContract = installedRuntimeContract
          ? requireInstalledAgentCoordinationWorkerBinding({
              sessionID: request.payload.session_id,
              binding: request.payload.worker_binding,
            }).runtimeContract
          : undefined
        using _cancelWorkerRuntimeOwnership = runtimeContract
          ? SessionRuntimeContractStore.claimOperation(
              request.payload.session_id,
              runtimeContract,
              "agent coordination worker cancellation",
            )
          : undefined
        const response = await createAgentCoordinationResponse({
          taskID,
          requestID: request.payload.request_id,
          ...responseAudit,
          decision,
          reason,
          ...(guidance ? { message: guidance } : {}),
        })
        const replayResult = replayedAgentCoordinationActionResult({ taskID, response })
        if (replayResult) return replayResult
        const action = findAgentCoordinationAction({
          taskID,
          actionID: response.payload.action_id,
        })
        if (!action) {
          throw new Error(`agent coordination response ${response.payload.response_id} has no action row`)
        }
        if (action.payload.status !== "pending") {
          throw new Error(`agent coordination action ${response.payload.action_id} is ${action.payload.status}`)
        }
        await runAgentCoordinationEffectAdmissionHook({
          taskID,
          requestID: request.payload.request_id,
          responseID: response.payload.response_id,
          actionID: action.payload.action_id,
          decision,
        })
        let cancellation: Awaited<ReturnType<typeof cancelDispatchedSession>> | undefined
        try {
          cancellation = await cancelDispatchedSession({
            taskID,
            sessionID: request.payload.session_id,
            reason,
            reasonPrefix: "respond_agent_coordination",
            requestID: response.payload.action_id,
            coordinationAction: {
              actionID: action.payload.action_id,
              executionEpoch: action.payload.execution_epoch,
            },
          })
        } catch (error) {
          if (AgentCoordinationActionSupersededError.isInstance(error as Error)) throw error
          await failAgentCoordinationAction({
            taskID,
            actionID: response.payload.action_id,
            error,
            result: { session_id: request.payload.session_id },
            summary: "cancel_worker failed",
          })
          throw error
        }
        await completeAgentCoordinationAction({
          taskID,
          actionID: response.payload.action_id,
          result: {
            session_id: request.payload.session_id,
            physical_cancelled: cancellation.cancelled,
            prompt_cancelled: cancellation.promptCancelled,
            summary: cancellation.summary,
          },
          summary: "cancel_worker completed",
        })
        return (
          `Responded to coordination request ${request.payload.request_id} with cancel_worker. ` +
          `response=${response.payload.response_id}; action=${response.payload.action_id}; session=${request.payload.session_id}; kind=${kind}.` +
          cancellation.summary
        )
      }

      if (decision === "ask_user") {
        const questionItems = questions?.length
          ? questions.map((question) => ({
              question: question.question,
              header: question.header,
              options: question.options ?? [],
              multiple: question.multiple,
              custom: question.custom,
            }))
          : [
              {
                question:
                  guidance && guidance.length > 0
                    ? guidance
                    : `${reason.trim()}\n\nWorker request: ${request.payload.summary}\n${request.payload.details}`,
                header: "A2A question",
                options: [],
                custom: true,
              },
            ]
        const questionToolBinding = {
          messageID: toolExecution.orchestratorMessageID,
          callID: toolExecution.toolCallID,
        }
        const response = await createAgentCoordinationResponse({
          taskID,
          requestID: request.payload.request_id,
          ...responseAudit,
          decision,
          reason,
          ...(guidance ? { message: guidance } : {}),
        })
        const replayResult = replayedAgentCoordinationActionResult({
          taskID,
          response,
          askUser: {
            sessionID: input.agentSessionID,
            questions: questionItems,
            tool: questionToolBinding,
          },
        })
        if (replayResult) return replayResult
        const action = findAgentCoordinationAction({
          taskID,
          actionID: response.payload.action_id,
        })
        if (!action) {
          throw new Error(`agent coordination response ${response.payload.response_id} has no action row`)
        }
        if (action.payload.status !== "pending") {
          throw new Error(`agent coordination action ${response.payload.action_id} is ${action.payload.status}`)
        }
        await runAgentCoordinationEffectAdmissionHook({
          taskID,
          requestID: request.payload.request_id,
          responseID: response.payload.response_id,
          actionID: action.payload.action_id,
          decision,
        })
        const questionID = agentCoordinationQuestionID(response.payload.action_id)
        let interaction = findInteractionByExternal(questionID)
        let interactionContract = interaction
          ? requireAgentCoordinationQuestionInteraction({
              action,
              actionID: response.payload.action_id,
              taskID,
              sessionID: input.agentSessionID,
              questions: questionItems,
              tool: questionToolBinding,
              interaction,
            })
          : undefined
        if (interaction && interaction.status !== "pending") {
          if (interaction.status === "answered") {
            answersFromInteraction(interaction)
            await completeAgentCoordinationAction({
              taskID,
              actionID: response.payload.action_id,
              result: {
                question_id: questionID,
                interaction_id: interaction.id,
                interaction_status: interaction.status,
              },
              summary: "ask_user interaction recovered answered",
            })
            return renderAgentCoordinationAskUserTerminal({
              requestID: request.payload.request_id,
              responseID: response.payload.response_id,
              actionID: response.payload.action_id,
              questionID,
              interaction,
              questions: questionItems,
            })
          }
          if (interaction.status === "expired") {
            expiryFromInteraction(interaction)
            await completeAgentCoordinationAction({
              taskID,
              actionID: response.payload.action_id,
              result: {
                question_id: questionID,
                interaction_id: interaction.id,
                interaction_status: "expired",
              },
              summary: "ask_user interaction recovered expired",
            })
            return renderAgentCoordinationAskUserTerminal({
              requestID: request.payload.request_id,
              responseID: response.payload.response_id,
              actionID: response.payload.action_id,
              questionID,
              interaction,
              questions: questionItems,
            })
          }
          operatorRejectionFromInteraction(interaction)
          await completeAgentCoordinationAction({
            taskID,
            actionID: response.payload.action_id,
            result: {
              question_id: questionID,
              interaction_id: interaction.id,
              interaction_status: interaction.status,
            },
            summary: "ask_user interaction recovered rejected",
          })
          return renderAgentCoordinationAskUserTerminal({
            requestID: request.payload.request_id,
            responseID: response.payload.response_id,
            actionID: response.payload.action_id,
            questionID,
            interaction,
            questions: questionItems,
          })
        }
        let questionPromise: Promise<Question.Answer[]> | undefined
        let setupCompleted = false
        try {
          questionPromise = Question.ask({
            sessionID: input.agentSessionID,
            signal: options.abortSignal,
            requestID: questionID,
            questions: questionItems,
            tool: questionToolBinding,
            acceptanceEffects: (db) =>
              assertActiveAgentCoordinationActionInTransaction(db, {
                taskID,
                actionID: action.payload.action_id,
                executionEpoch: action.payload.execution_epoch,
                action: "ask_user",
              }),
            acceptanceOccurrenceID: agentCoordinationQuestionAskedOccurrenceID(action.payload.action_id),
            ...(interactionContract
              ? {
                  expiry: interactionContract.payload.expiry ?? null,
                  timeCreated: interactionContract.interaction.time_created,
                }
              : { expireOnDeadline: (await Config.get()).experimental?.auto_question === true }),
          })
          // Admission can fail before any interaction exists. A dismissal
          // or expiry, by contrast, has a durable projection to consume.
          const admissionFailure = new AbortController()
          void questionPromise.catch((error) => {
            if (!(error instanceof Question.RejectedError || error instanceof Question.ExpiredError))
              admissionFailure.abort(error)
          })
          interaction ??= await waitForQuestionInteraction({
            questionID,
            taskID,
            signal: options.abortSignal
              ? AbortSignal.any([options.abortSignal, admissionFailure.signal])
              : admissionFailure.signal,
          })
          interactionContract = requireAgentCoordinationQuestionInteraction({
            action,
            actionID: response.payload.action_id,
            taskID,
            sessionID: input.agentSessionID,
            questions: questionItems,
            tool: questionToolBinding,
            interaction,
          })
          setupCompleted = true
          try {
            const answers = await questionPromise
            const resolvedInteraction = await waitForQuestionInteraction({ questionID, taskID, resolved: true })
            requireAgentCoordinationQuestionInteraction({
              action,
              actionID: response.payload.action_id,
              taskID,
              sessionID: input.agentSessionID,
              questions: questionItems,
              tool: questionToolBinding,
              interaction: resolvedInteraction,
            })
            if (resolvedInteraction.status !== "answered") {
              throw new Error(
                `A2A ask_user interaction ${resolvedInteraction.id} resolved as ${resolvedInteraction.status}, expected answered`,
              )
            }
            const durableAnswers = answersFromInteraction(resolvedInteraction)
            if (JSON.stringify(durableAnswers) !== JSON.stringify(answers)) {
              throw new Error(`A2A ask_user interaction ${resolvedInteraction.id} changed the answered payload`)
            }
            await completeAgentCoordinationAction({
              taskID,
              actionID: response.payload.action_id,
              result: {
                question_id: questionID,
                interaction_id: interaction!.id,
                interaction_status: resolvedInteraction.status,
              },
              summary: "ask_user interaction answered",
            })
            return renderAgentCoordinationAskUserTerminal({
              requestID: request.payload.request_id,
              responseID: response.payload.response_id,
              actionID: response.payload.action_id,
              questionID,
              interaction: resolvedInteraction,
              questions: questionItems,
            })
          } catch (error) {
            if (options.abortSignal?.aborted && error === options.abortSignal.reason) throw error
            if (error instanceof Question.ExpiredError) {
              const resolvedInteraction = await waitForQuestionInteraction({ questionID, taskID, resolved: true })
              requireAgentCoordinationQuestionInteraction({
                action,
                actionID: response.payload.action_id,
                taskID,
                sessionID: input.agentSessionID,
                questions: questionItems,
                tool: questionToolBinding,
                interaction: resolvedInteraction,
              })
              if (resolvedInteraction.status !== "expired") {
                throw new Error(
                  `A2A ask_user interaction ${resolvedInteraction.id} resolved as ${resolvedInteraction.status}, expected expired`,
                )
              }
              const durableExpiry = expiryFromInteraction(resolvedInteraction)
              if (
                durableExpiry.timeExpires !== error.timeExpires ||
                durableExpiry.timeResolved !== error.timeResolved
              ) {
                  throw new Error(
                    `A2A ask_user interaction ${resolvedInteraction.id} changed the expiry occurrence`,
                  )
              }
              await completeAgentCoordinationAction({
                taskID,
                actionID: response.payload.action_id,
                result: {
                  question_id: questionID,
                  interaction_id: interaction!.id,
                  interaction_status: resolvedInteraction.status,
                },
                summary: "ask_user interaction expired at its automatic deadline",
              })
              return renderAgentCoordinationAskUserTerminal({
                requestID: request.payload.request_id,
                responseID: response.payload.response_id,
                actionID: response.payload.action_id,
                questionID,
                interaction: resolvedInteraction,
                questions: questionItems,
              })
            }
            if (error instanceof Question.RejectedError) {
              const resolvedInteraction = await waitForQuestionInteraction({ questionID, taskID, resolved: true })
              requireAgentCoordinationQuestionInteraction({
                action,
                actionID: response.payload.action_id,
                taskID,
                sessionID: input.agentSessionID,
                questions: questionItems,
                tool: questionToolBinding,
                interaction: resolvedInteraction,
              })
              if (resolvedInteraction.status !== "rejected") {
                throw new Error(
                  `A2A ask_user interaction ${resolvedInteraction.id} resolved as ${resolvedInteraction.status}, expected rejected`,
                )
              }
              operatorRejectionFromInteraction(resolvedInteraction)
              const durableTimeResolved = z.number().int().positive().parse(resolvedInteraction.time_resolved)
              if (error.timeResolved !== durableTimeResolved) {
                throw new Error(
                  `A2A ask_user interaction ${resolvedInteraction.id} changed the rejection occurrence`,
                )
              }
              await completeAgentCoordinationAction({
                taskID,
                actionID: response.payload.action_id,
                result: {
                  question_id: questionID,
                  interaction_id: interaction!.id,
                  interaction_status: resolvedInteraction.status,
                },
                summary: "ask_user interaction rejected",
              })
              return renderAgentCoordinationAskUserTerminal({
                requestID: request.payload.request_id,
                responseID: response.payload.response_id,
                actionID: response.payload.action_id,
                questionID,
                interaction: resolvedInteraction,
                questions: questionItems,
              })
            }
            await failAgentCoordinationAction({
              taskID,
              actionID: response.payload.action_id,
              error,
              result: { question_id: questionID, ...(interaction ? { interaction_id: interaction.id } : {}) },
              summary: "ask_user interaction failed",
            })
            throw error
          }
        } catch (error) {
          if (setupCompleted) throw error
          if (options.abortSignal?.aborted && error === options.abortSignal.reason) throw error
          if (AgentCoordinationActionSupersededError.isInstance(error as Error)) throw error
          await Question.abandon({ requestID: questionID, error }).catch((abandoned) => {
            if (NotFoundError.isInstance(abandoned as Error)) return
            throw abandoned
          })
          if (questionPromise) {
            await questionPromise.catch((abandoned) => {
              if (abandoned === error) return
              throw abandoned
            })
          }
          await failAgentCoordinationAction({
            taskID,
            actionID: response.payload.action_id,
            error,
            result: { question_id: questionID },
            summary: "ask_user setup failed",
          })
          throw error
        }
      }
    },
  }),
  "turn_control_exclusive",
)
}
