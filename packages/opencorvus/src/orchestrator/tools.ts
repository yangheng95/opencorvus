import { buildAgentContextSections, FactCheckStageInputSchema, resolveFactCheckTargetScope, stageDispatchBinding } from "./stage-authority"
import { createDispatchMaterializer, type AfterDispatchLineageClaim } from "./dispatch-materializer"
/**
 * Orchestrator tools — AI SDK tool() definitions wrapping existing services.
 *
 * Created per-task via createExactOrchestratorTool({ taskID, toolID, ... }).
 * The taskID is captured in the closure — no global registry needed.
 */
import { Config } from "@/config/config"
import { createPublishInteractiveArtifactAiTool } from "@/tool/publish-interactive-artifact"
import {
  createArtifactReadAiTool,
  createArtifactSearchAiTool,
  createArtifactSelectAiTool,
  createArtifactSnapshotAiTool,
} from "@/tool/artifact-catalog"
import {
  agentCoordinationQuestionID,
  agentCoordinationQuestionAskedOccurrenceID,
  assertActiveAgentCoordinationActionInTransaction,
  completeAgentCoordinationAction,
  createAgentCoordinationResponse,
  failAgentCoordinationAction,
  findAgentCoordinationAction, type AgentCoordinationDecision
} from "@/engine/agent-coordination"
import { findInteractionByExternal, requireTask } from "@/engine/store"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { Instance } from "@/project/instance"
import { owningMissionSchedulerEndpoint, taskSchedulerEndpoint } from "@/protocol/delivery"
import type { sendSchedulerMessage as sendSchedulerMessageContract } from "@/protocol/scheduler-message"
import { taskPrimaryProjectRoot } from "@/project/task-runtime-root"
import { Session } from "@/session"
import type { TaskRootMessageKind } from "@/protocol/task-root-message-schema"
import { CONTINUOUS_GOAL_TOOL_IDS } from "@/continuous-goal/schema"
import { createContinuousGoalAiTool } from "@/tool/continuous-goal"
import { bindNativeTaskTool, nativeTaskToolProviderKind } from "@/tool/native-task-tool-binding"
import { SessionRuntimeContractStore } from "@/session/runtime-contract"
import { bindToolDecisionDeclaration, bindToolExecutionMode } from "@/tool/execution-mode"
import { NotFoundError } from "@/storage/db"
import { executeWait } from "@/tool/wait"
import { WaitToolDescription, WaitToolParameters } from "@/tool/wait-contract"
import { Log } from "@/util/log"
import { tool, type Tool as AITool } from "ai"
import z from "zod"
import { AgentCoordinationActionSupersededError } from "@/engine/agent-coordination-errors"
import { Question } from "@/question"
import { createAnalyzeIntentTool } from "./analyze-intent-tool"
import { createArchitectStageDispatcher } from "./architect-stage"
import { createBuildTool } from "./build-tool"
import { createDeepResearchStageDispatcher } from "./deep-research-stage"
import { requireDispatchAdapterExecutionContext } from "./dispatch-adapter-execution-context"
import {
  dispatchAgentExecutionContract,
  type OpenDispatchAgentLineage
} from "./dispatch-agent-tool"
import { createDispatchAgentsTool } from "./dispatch-agents-tool"
import { createExploreTool } from "./explore-tool"
import { createDelegatedWorkerTool } from "./delegated-worker-tool"
import { createFactCheckTool } from "./fact-check-tool"
import { createFrontendDesignTool } from "./frontend-design-tool"
import { createFrontendResearchStageDispatcher } from "./frontend-research-stage"
import { createMulticaImportTools } from "./multica-import-tools"
import { createExpertSquadAuthorAiTool } from "@/tool/expert-squad-author"
import { createDeliverySliceContractTools } from "./delivery-slice-contract-tools"
import { createIntegrityReviewStage } from "./integrity-review-stage"
import { createIntegrityReviewRunner, createIntegrityTool } from "./integrity-tool"
import { authorizedTaskRootMessagesForWake, createOrchestratorInteractionTools } from "./interaction-tools"
import { createReadContextTool } from "./read-context-tool"
import { createReadAgentMessageTool } from "@/tool/read-agent-message"
import { createRequirementsStageDispatcher } from "./requirements-stage"
import { cancelDispatchedSession } from "./subagent-cancellation-runtime"
import { createSubagentCancellationTool } from "./subagent-cancellation-tool"
import {
  assertTaskRootSessionLineageForConfig,
  optionsWithVisibleOrchestratorToolName,
  requireOrchestratorToolExecutionContext,
  requireTaskOrchestratorToolExecutionContext,
  type TaskWithRootSession,
} from "./tool-execution-context"
import { createVisualQaStageDispatcher } from "./visual-qa-stage"
import { createWorkloadAnalysisTool } from "./workload-analysis-tool"
import {
  isOrchestratorDecisionToolName,
  orchestratorDecisionToolAllowsMultiple,
  orchestratorDecisionToolCompletionEffect,
  orchestratorDecisionToolResultCommits,
} from "@/engine/decision-tool-names"
import {
  assertDirectReplySessionLineage,
  assertAgentCoordinationRequestSessionLineage,
  requireAgentCoordinationRequestForResponse,
  redispatchBindingFromActionResult, requireAgentCoordinationWorkerWorkScope,
  requireInstalledAgentCoordinationWorkerBinding,
  replayedAgentCoordinationActionResult,
  requireAgentCoordinationQuestionInteraction,
  answersFromInteraction,
  expiryFromInteraction,
  operatorRejectionFromInteraction,
  renderAgentCoordinationAskUserTerminal,
  waitForQuestionInteraction,
  agentCoordinationResponseInputSchema
} from "./coordination-actions"
import {
  RequirementsInputSchema,
  ArchitectInputSchema,
  WorkloadAnalysisInputSchema,
  AnalyzeIntentInputSchema,
  FrontendDesignInputSchema,
  FrontendResearchInputSchema,
  DeepResearchInputSchema,
  VisualQaInputSchema,
  FactCheckInputSchema,
  IntegrityInputSchema,
  BuildInputSchema,
  architectDispatchReason,
  MANAGE_TASK_ACTION_NAMES,
  MANAGE_TASK_ACTION_FIELDS,
  ManageTaskInputSchema,
  INTERNAL_ONLY_TOOL_IDS,
} from "./orchestrator-tool-schemas"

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
let afterDispatchLineageClaimForTest: AfterDispatchLineageClaim
let toolFactoryObserverForTest: ((toolID: string) => void) | undefined

export const OrchestratorToolsTestHooks = Object.freeze({
  openDispatchLineage(surface: { tools: Record<string, unknown> }): OpenDispatchAgentLineage {
    const tool = surface.tools.dispatch_agent
    if (!tool || typeof tool !== "object") throw new Error("Orchestrator dispatch tool is unavailable")
    return dispatchAgentExecutionContract(tool).openLineage
  },
  replaceAfterDispatchLineageClaim(callback: typeof afterDispatchLineageClaimForTest): Disposable {
    const prior = afterDispatchLineageClaimForTest
    afterDispatchLineageClaimForTest = callback
    return {
      [Symbol.dispose]() {
        afterDispatchLineageClaimForTest = prior
      },
    }
  },
  replaceToolFactoryObserver(callback: typeof toolFactoryObserverForTest): Disposable {
    const prior = toolFactoryObserverForTest
    toolFactoryObserverForTest = callback
    return {
      [Symbol.dispose]() {
        toolFactoryObserverForTest = prior
      },
    }
  },
})

const log = Log.create({ service: "task-tools" })

export function createExactOrchestratorTool(input: {
  taskID: string
  agentSessionID: string
  sendSchedulerMessage: typeof sendSchedulerMessageContract
  signal?: AbortSignal
  dispatchAgents: readonly PromptProfileResolver.ResolvedProjectedAgent[]
  rootMessage?: {
    messageID: string
    kind: TaskRootMessageKind
  }
  missionAcceptanceRepair?: {
    mode?: "resume" | "extension"
    messageID: string
  }
  /** Materialize one exact public scheduler leaf without constructing the rest of the surface. */
  toolID: string
}): AITool {
  if (!Array.isArray(input.dispatchAgents)) {
    throw new Error("createExactOrchestratorTool requires the exact turn-owned dynamic-agent projection.")
  }
  const { taskID } = input
  const taskProjectDirectory = taskPrimaryProjectRoot(taskID, { activeProjectID: Instance.project.id })

  async function requireCurrentTaskRootSessionLineage(): Promise<TaskWithRootSession> {
    const task = requireTask(taskID)
    return assertTaskRootSessionLineageForConfig(task)
  }

  async function requireCurrentTaskAndAgentSessionLineage(): Promise<TaskWithRootSession> {
    const task = await requireCurrentTaskRootSessionLineage()
    await Session.assertLineageInProject({
      sessionID: input.agentSessionID,
      projectID: task.project_id,
    })
    return task
  }

  const runIntegrityReviewOnce = createIntegrityReviewStage({
    taskID,
    parentSessionID: input.agentSessionID,
    signal: input.signal,
  })

  const runIntegrityReview = createIntegrityReviewRunner({
    taskID,
    requireTask: () => requireTask(taskID),
    runReviewOnce: runIntegrityReviewOnce,
  })

  // Agents that need to ask the user a question do so directly via
  // `Question.ask`. Workflow steps never pause for input here.

  const dispatchArchitectStage = createArchitectStageDispatcher({
    taskID,
    parentSessionID: input.agentSessionID,
    signal: input.signal,
  })

  const dispatchVisualQaStage = createVisualQaStageDispatcher({
    taskID,
    parentSessionID: input.agentSessionID,
  })

  const dispatchRequirementsStage = createRequirementsStageDispatcher({
    taskID,
    parentSessionID: input.agentSessionID,
    signal: input.signal,
  })
  const dispatchDeepResearchStage = createDeepResearchStageDispatcher({
    taskID,
    parentSessionID: input.agentSessionID,
    signal: input.signal,
  })
  const dispatchFrontendResearchStage = createFrontendResearchStageDispatcher({
    taskID,
    parentSessionID: input.agentSessionID,
    signal: input.signal,
  })

  const toolFactories = {
    scheduler_message: () =>
      tool({
      description:
        "Send one durable scheduler message. Use request for a question/directive, reply with the exact request event_id, and notification for a one-way update. The target may be this Task's owning Mission or a sibling Task owned by the same Mission. Replies preserve the original route and thread automatically. A reply contains kind, reply_to, subject and message only; omit target because the exact request supplies its destination.",
      inputSchema: z
        .object({
          kind: z.enum(["request", "reply", "notification"]),
          target: z
            .discriminatedUnion("kind", [
              z.object({ kind: z.literal("mission") }).strict(),
              z.object({ kind: z.literal("task"), task_id: z.string().min(1) }).strict(),
            ])
              .optional()
              .describe(
                "Required for request or notification. Omit for reply: reply_to determines the original sender.",
              ),
            reply_to: z
              .string()
              .startsWith("pev")
              .optional()
              .describe(
                "Required only for reply: copy the exact received request event_id and omit target. Omit reply_to for request or notification.",
              ),
          subject: z.string().min(1).max(500),
          message: z.string().min(1),
        })
        .strict()
        .superRefine((value, context) => {
          if (value.kind === "reply") {
            if (!value.reply_to) context.addIssue({ code: "custom", message: "reply requires reply_to" })
            if (value.target) context.addIssue({ code: "custom", message: "reply target is derived from reply_to" })
          } else {
            if (!value.target) context.addIssue({ code: "custom", message: `${value.kind} requires target` })
            if (value.reply_to) context.addIssue({ code: "custom", message: "only reply may set reply_to" })
          }
        }),
      execute: async (messageInput, options) => {
        const execution = await requireTaskOrchestratorToolExecutionContext(options, "scheduler_message", {
          taskID,
          agentSessionID: input.agentSessionID,
        })
        const source = taskSchedulerEndpoint(taskID)
        const target =
          messageInput.target?.kind === "mission"
            ? owningMissionSchedulerEndpoint(taskID)
            : messageInput.target?.kind === "task"
              ? taskSchedulerEndpoint(messageInput.target.task_id)
              : undefined
        return input.sendSchedulerMessage({
          invocationID: `scheduler-message:${execution.orchestratorSessionID}:${execution.orchestratorMessageID}:${execution.toolCallID}`,
          kind: messageInput.kind,
          source,
          target,
          replyTo: messageInput.reply_to,
          subject: messageInput.subject,
          sourceMessageID: execution.orchestratorMessageID,
          sourcePartID: execution.toolPartID,
        })
      },
    }),
    skill: () =>
      tool({
      description:
        "Search granted skills by query or load one by its exact mounted name.",
      inputSchema: z
        .object({
          query: z
            .string()
            .optional()
            .describe("Fuzzy search terms for mounted Orchestrator expert-squad skill titles and SKILL.md content."),
          name: z
            .string()
            .optional()
            .describe("Exact mounted Orchestrator expert-squad skill name to load."),
        })
        .strict(),
      execute: async (_input): Promise<string> => {
        throw new Error("Orchestrator production SkillTool was not rebound for this projected scheduler turn.")
      },
    }),
    requirements: () =>
      tool({
      description:
        "Requirements typed-adapter executor for one exact projected agent. It parses the user's task into REQ-N requirements plus " +
        "foundational technical decisions (runtime, framework, test strategy, " +
        "package_manager, communication_protocol). Delivery Slice decomposition, acceptance_specs, " +
        "requirement-derived Slice acceptance coverage, source/reference coverage, and cross-Slice contracts are outside " +
        "this adapter output. A successful run persists its exact spec facts for projected consumers. " +
        "The active expert-squad scheduler decides whether and when to invoke or reinvoke this adapter; " +
        "the adapter does not choose a successor, infer team membership, or define a workflow order.",
      inputSchema: RequirementsInputSchema,
      execute: async ({ reason }, executionInput) => {
        const execution = requireDispatchAdapterExecutionContext(executionInput)
        const task = requireTask(taskID)
        const dispatch = await dispatchRequirementsStage({
          task,
          reason,
          ...stageDispatchBinding(execution),
        })
        return dispatch
      },
    }),

    // -----------------------------------------------------------------------
    // Frontend Design typed-adapter executor.
    // -----------------------------------------------------------------------

    frontend_design: () =>
      createFrontendDesignTool({
      inputSchema: FrontendDesignInputSchema,
      taskID,
      parentSessionID: input.agentSessionID,
      signal: input.signal,
      requireCurrentTaskAndAgentSessionLineage,
    }).frontend_design,

    // -----------------------------------------------------------------------
    // Architect typed-adapter executor.
    // -----------------------------------------------------------------------

    architect: () =>
      tool({
      description:
        "Architect typed-adapter executor for one exact projected agent. The consumer searches the same-Task Artifact catalog, completely reads the exact RequirementSet and evidence versions it uses, " +
        "then registers a ContractGraph and Goals with verified RequirementSet references, source/reference coverage, and cross-goal contracts. " +
        "No scheduler-selected Artifact locator or semantic body crosses the dispatch boundary. Missing optional evidence remains visible specialist input rather than a Host admission failure. " +
        "The single Task-scoped Architect occurrence keeps missing and contradictory facts visible to the specialist. " +
        "The adapter does not choose its predecessor, implementation consumer, reviewer, or next dispatch; those decisions belong to the active expert-squad scheduler.",
      inputSchema: ArchitectInputSchema,
      execute: async (input, executionInput) => {
        const execution = requireDispatchAdapterExecutionContext(executionInput)
        const task = requireTask(taskID)
        const dispatch = await dispatchArchitectStage({
          task,
          reason: architectDispatchReason(input),
          ...stageDispatchBinding(execution),
        })
        return dispatch
      },
    }),

    // -----------------------------------------------------------------------
    // Goal Workload Analyst typed-adapter executor.
    //
    // It receives exact Delivery Slice revision refs as evidence subjects,
    // discovers and selects its own Artifact
    // sources through the Task catalog, and produces a
    // compact per-Slice brief: countable work
    // surface + why_not_smaller + underestimation_traps + verification_inventory
    // + a decomposition_concern when a Slice is too broad or under-specified
    // as a delivery contract. It only references existing surfaces/contracts by
    // id and never changes the graph. The brief is
    // persisted as one immutable `goal_workload` artifact bound to the exact
    // consumer-selected source Artifact refs. The active package decides
    // which projected consumers use concern findings and the resulting brief.
    // -----------------------------------------------------------------------

    workload_analysis: () =>
      createWorkloadAnalysisTool({
      inputSchema: WorkloadAnalysisInputSchema,
      taskID,
      agentSessionID: input.agentSessionID,
      signal: input.signal,
    }).workload_analysis,

    // -----------------------------------------------------------------------
    // Visual QA — frontend GUI product review evidence
    // -----------------------------------------------------------------------

    visual_qa: () =>
      tool({
      description:
        "Dedicated frontend visual GUI and functional product review agent. GUI means Graphical User Interface. " +
        "It can perform screenshot comparison, screen-by-screen desktop screenshots, explicitly requested non-desktop screenshots, " +
        "interaction-state checks, console/network review, and evidence-backed localization of visual or functional defects. " +
        "It discovers and reads its own Task artifacts, uses the supplied preview context and reviews coarse-to-fine: component truth and visible functionality first, layout/composition second, micro-style polish last. " +
        "It reviews from a picky professional design QA perspective, lists production_blockers when the product cannot generate or ship, and does not use visual scores, one-shot whole-page screenshots, or judge verdicts as the verdict. " +
          "Its blocking product findings identify actual same-Task repair needs; advisory-only findings remain residual-risk evidence. The scheduler inspects real dispatch lineage and assigns a capable package-owned producer or continues its existing responsibility. Repair consumes existing canonical evidence and preserves independent verification. Moving HEAD, extra commits, and commit count mismatch require repository/runtime inspection and are not product failures by themselves. " +
        "It may use skills and task-scoped browser_preview evidence, but it is review-only and does not edit files or run shell repair commands. " +
        "It does NOT acquire new source evidence and is NOT the final acceptance authority. " +
        "The active expert-squad scheduler decides when to invoke this adapter and which projected consumers use its evidence.",
      inputSchema: VisualQaInputSchema,
      execute: async ({ reason, focus, app_url, preview_command, reference_artifact_locator, goal_ids }: z.infer<typeof VisualQaInputSchema>, executionInput) => {
        const execution = requireDispatchAdapterExecutionContext(executionInput)
        const task = requireTask(taskID)
        const dispatch = await dispatchVisualQaStage({
          task,
          reason,
          focus,
          appUrl: app_url,
          previewCommand: preview_command,
          referenceArtifactLocator: reference_artifact_locator,
          ...stageDispatchBinding(execution),
          goalIDs: goal_ids,
        })
        return dispatch
      },
    }),

    // -----------------------------------------------------------------------
    // Integrity review adapter. It reads persisted task evidence, records
    // incremental IntegrityReview facts, and never rewrites requirements or goals.
    // -----------------------------------------------------------------------

    integrity: () =>
      createIntegrityTool({
      inputSchema: IntegrityInputSchema,
      requireExecutionContext: (executionInput) => {
        const execution = requireDispatchAdapterExecutionContext(executionInput)
        return {
          ...requireOrchestratorToolExecutionContext(execution.toolOptions, "integrity"),
          ...stageDispatchBinding(execution),
          dispatch: execution.dispatch,
        }
      },
      runReview: runIntegrityReview,
    }),

    // -----------------------------------------------------------------------
    // Fact checks target the exact visible assistant message selected by the scheduler.
    fact_check: () =>
      createFactCheckTool({
      inputSchema: FactCheckInputSchema,
      stageInputSchema: FactCheckStageInputSchema,
      taskID,
      orchestratorSessionID: input.agentSessionID,
      signal: input.signal,
      requireTask: () => requireTask(taskID),
      resolveTargetScope: resolveFactCheckTargetScope,
    }),

    // -----------------------------------------------------------------------
    // Analyze intent adapter — request disambiguation when the active package
    // projects a worker for this capability. Scheduling order remains owned by
    // the active package and the Orchestrator's current evidence.
    // -----------------------------------------------------------------------

    analyze_intent: () =>
      createAnalyzeIntentTool({
      inputSchema: AnalyzeIntentInputSchema,
      taskID,
      agentSessionID: input.agentSessionID,
      signal: input.signal,
      requireTask: () => requireTask(taskID),
    }).analyze_intent,

    frontend_research: () =>
      tool({
      description:
          "OPTIONAL interface investigation publisher. Name the primary_source_url among authorized source_urls when multiple pages supply evidence; the active expert-squad projection decides how its dynamic worker acquires and partitions evidence through visible tools. Persist one structured brief Artifact built from small update_* result tools, not a giant terminal payload. Partition independent investigations or continue the exact existing responsibility according to actual source needs and capability authority. Consume existing frontend_research and frontend_design Artifacts through exact catalog locators. It does not own the frontend implementation template, route selection, implementation, or final acceptance; projected consumers use its Artifact only when their declared contracts require it.",
      inputSchema: FrontendResearchInputSchema,
      execute: async ({ reason, source_urls, primary_source_url, focus, goal_ids }: z.infer<typeof FrontendResearchInputSchema>, executionInput) => {
        const execution = requireDispatchAdapterExecutionContext(executionInput)
        const task = requireTask(taskID)
        const dispatch = await dispatchFrontendResearchStage({
          task,
          reason,
          sourceUrls: source_urls,
          primarySourceUrl: primary_source_url,
          focus,
          deliverySliceRevisionIDs: goal_ids,
          ...stageDispatchBinding(execution),
        })
        return dispatch
      },
    }),

    deep_research: () =>
      tool({
      description:
        "OPTIONAL deep evidence agent. Use when the task depends on multi-source external facts, current documentation, competitor/industry/API research, source maps, or PRD/SPEC/report source material that should become a durable citation bundle. For supplied URLs that need functional/visual frontend analysis, `frontend_research` is a separate capability; for implementation-template/source evidence, `frontend_design` is a separate capability. The result is a compact research_brief Artifact plus bundle paths and may include subpage_research_tasks for independent follow-up deep research. It does not select routes or replace requirements, architecture, implementation, or acceptance evidence.",
      inputSchema: DeepResearchInputSchema,
      execute: async ({ reason, target_deliverable, source_urls, focus }: z.infer<typeof DeepResearchInputSchema>, executionInput) => {
        const execution = requireDispatchAdapterExecutionContext(executionInput)
        const task = requireTask(taskID)
        const dispatch = await dispatchDeepResearchStage({
          task,
          reason,
          targetDeliverable: target_deliverable,
          sourceUrls: source_urls,
          focus,
          ...stageDispatchBinding(execution),
        })
        return dispatch
      },
    }),

    explore: () =>
      createExploreTool({
      taskID,
      agentSessionID: input.agentSessionID,
      signal: input.signal,
      requireCurrentTaskAndAgentSessionLineage,
    }).explore,

    delegated_worker: () =>
      createDelegatedWorkerTool({
      taskID,
      agentSessionID: input.agentSessionID,
      signal: input.signal,
      requireCurrentTaskAndAgentSessionLineage,
    }).delegated_worker,

    // -----------------------------------------------------------------------
    // Delivery Slice contract tools — Orchestrator decides when to call each
    // -----------------------------------------------------------------------

    read_task_message: () =>
      createOrchestratorInteractionTools({
      taskID,
      agentSessionID: input.agentSessionID,
      allowedRootMessages: authorizedTaskRootMessagesForWake(input),
    }).read_task_message,
    question: () =>
      createOrchestratorInteractionTools({
      taskID,
      agentSessionID: input.agentSessionID,
      allowedRootMessages: authorizedTaskRootMessagesForWake(input),
    }).question,

    add_goal: () =>
      createDeliverySliceContractTools({
      taskID,
      agentSessionID: input.agentSessionID,
    }).add_goal,
    modify_goal: () =>
      createDeliverySliceContractTools({
      taskID,
      agentSessionID: input.agentSessionID,
    }).modify_goal,
    delete_goal: () =>
      createDeliverySliceContractTools({
      taskID,
      agentSessionID: input.agentSessionID,
    }).delete_goal,

    cancel_subagent: () =>
      createSubagentCancellationTool({
      taskID,
      assertDirectReplySessionLineage,
    }).cancel_subagent,

    read_context: () => createReadContextTool({ taskID }).read_context,
    read_agent_message: () => createReadAgentMessageTool({ taskID }).read_agent_message,

    respond_agent_coordination: () =>
      bindToolExecutionMode(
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
    ),

    build: () =>
      createBuildTool({
      inputSchema: BuildInputSchema,
      taskID,
      parentSessionID: input.agentSessionID,
      signal: input.signal,
      buildAgentContextSections,
    }).build,

    wait: () =>
      bindToolExecutionMode(
      tool({
        description:
          WaitToolDescription +
          " In orchestrator context, wait is NOT a substitute for `question` (operator input required) or answering the user directly. Never use wait to poll child-agent completion or peer Delivery Slice reviews. After wait returns, decide from the refreshed task snapshot before the next dispatch.",
        inputSchema: WaitToolParameters,
        execute: async ({ duration_ms, reason }, executionInput) => {
          const execution = requireOrchestratorToolExecutionContext(executionInput, "wait")
          const signal = executionInput.abortSignal
          return executeWait({
            duration_ms,
            reason,
            signal: signal && input.signal ? AbortSignal.any([signal, input.signal]) : signal ?? input.signal,
            sessionID: input.agentSessionID,
            taskID: input.taskID,
            logPhase: "orchestrator",
            occurrence: {
              sessionID: execution.orchestratorSessionID,
              messageID: execution.orchestratorMessageID,
              toolPartID: execution.toolPartID,
              toolCallID: execution.toolCallID,
            },
          })
        },
      }),
      "turn_control_exclusive",
    ),
  }

  type InternalToolID = keyof typeof toolFactories
  type InternalTool = ReturnType<(typeof toolFactories)[InternalToolID]>
  const internalTools = new Map<InternalToolID, InternalTool>()
  function internalTool(id: InternalToolID) {
    const existing = internalTools.get(id)
    if (existing) return existing
    toolFactoryObserverForTest?.(id)
    const tool = toolFactories[id]()
    internalTools.set(id, tool)
    return tool
  }

  const materializeDispatchAgentTool = createDispatchMaterializer({
    input, taskProjectDirectory, internalTool, log,
    afterClaim: () => afterDispatchLineageClaimForTest,
  })

  const materializeManageTaskTool = () =>
    bindToolExecutionMode(
      tool({
        description:
          "Delivery Slice goal-contract management tool. Use action to add, modify, or delete a Delivery Slice goal (`add_goal`, `modify_goal`, `delete_goal`), then provide action-specific fields. Goal mutations never create, retry, cancel, or complete workers, worktrees, or workflow nodes. " +
          `Exact action fields: ${MANAGE_TASK_ACTION_NAMES.map(
            (action) => `${action}(${MANAGE_TASK_ACTION_FIELDS[action].join(", ")})`,
          ).join("; ")}. Do not copy non-null fields from another action. ` +
          "When you have finished answering or reporting to the user with no further worker work needed, simply send your normal reply — there is no separate task completion tool.",
        inputSchema: ManageTaskInputSchema,
        execute: async (toolInput, options) => {
          const { action, ...actionInput } = ManageTaskInputSchema.parse(toolInput)
          const actionTool = internalTool(action) as { execute?: (args: unknown, options: unknown) => unknown }
          if (typeof actionTool?.execute !== "function") {
            throw new Error(`manage_task action ${action} is not backed by an internal scheduler tool`)
          }
          return actionTool.execute(
            actionInput,
            optionsWithVisibleOrchestratorToolName(options, "manage_task"),
          )
        },
      }),
      "turn_control_exclusive",
    )

  function isPublicFactory(id: string): id is InternalToolID {
    return Object.hasOwn(toolFactories, id) && !INTERNAL_ONLY_TOOL_IDS.has(id)
  }
  const materializePublicTool = (toolID: string): unknown => {
    const goalToolID = CONTINUOUS_GOAL_TOOL_IDS.find((id) => id === toolID)
    if (goalToolID) return createContinuousGoalAiTool(goalToolID, { taskID, sessionID: input.agentSessionID })
    if (isPublicFactory(toolID)) return internalTool(toolID)
    if (toolID === "dispatch_agent") return materializeDispatchAgentTool()
    if (toolID === "dispatch_agents") return createDispatchAgentsTool(materializeDispatchAgentTool())
    if (toolID === "manage_task") return materializeManageTaskTool()
    if (toolID === "expert_squad_author") {
      return createExpertSquadAuthorAiTool({ taskID: input.taskID, sessionID: input.agentSessionID })
    }
    if (toolID === "artifact_search") return createArtifactSearchAiTool(input.taskID)
    if (toolID === "artifact_read") return createArtifactReadAiTool(input.taskID)
    if (toolID === "artifact_select") return createArtifactSelectAiTool(input.taskID)
    if (toolID === "artifact_snapshot") return createArtifactSnapshotAiTool(input.taskID)
    if (toolID === "publish_interactive_artifact") return createPublishInteractiveArtifactAiTool()
    if (toolID === "multica_catalog" || toolID === "multica_preview" || toolID === "multica_import") {
      return createMulticaImportTools({ taskID: input.taskID, sessionID: input.agentSessionID })[toolID]
    }
    return undefined
  }

  const toolName = input.toolID
  const selected = materializePublicTool(toolName)
  if (!selected || typeof selected !== "object") {
    throw new Error(`Orchestrator public Tool ${JSON.stringify(toolName)} is unavailable.`)
  }
  const providerKind = nativeTaskToolProviderKind(toolName)
  if (providerKind) {
    bindNativeTaskTool(selected, { taskID, sessionID: input.agentSessionID, toolName, providerKind })
  }
  if (isOrchestratorDecisionToolName(toolName)) {
    bindToolDecisionDeclaration(selected, {
      command: toolName,
      allowMultipleSameCommand: orchestratorDecisionToolAllowsMultiple(toolName),
      completionCommits: (args, result) => orchestratorDecisionToolResultCommits(toolName, args, result),
      commits: (args) => {
        try {
          return (
            orchestratorDecisionToolCompletionEffect({ tool: toolName, stateInput: args }) !==
            "requires_followup_decision"
          )
        } catch {
          return false
        }
      },
    })
  }

  return selected as AITool
}
