import z from "zod"
import Ajv2020 from "ajv/dist/2020"
import type { AnySchema, ErrorObject } from "ajv"
import { Identifier } from "../id/id"
import { Message } from "./message"
import { normalizeToolResult } from "./tool-result-normalization"
import { recoverCompletedToolResult } from "./tool-result-recovery"
import { MessageStore } from "./message-store"
import { settleAbandonedProviderActivity } from "./provider-activity-facts"
import { NotFoundError } from "@/storage/db"
import { CompactionCoverage } from "./compaction-coverage"
import { Session } from "."
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import { Provider } from "../provider/provider"
import {
  type Tool as AITool,
  tool,
  jsonSchema,
  type ToolExecutionOptions,
  asSchema,
  type ModelMessage,
  InvalidToolInputError,
} from "ai"
import { SessionCompaction } from "./compaction"
import { CompactionHandoff } from "./compaction-handoff"
import { SessionControl } from "./control"
import { SessionInbox } from "./inbox"
import { claimAndAdmitSessionInbox } from "./inbox-admission"
import { acquireControlLease, currentControlLease, releaseControlLeaseOnErrorPath, renewControlLease } from "@/engine/control-lease"
import { controlPromptProjection, controlToolContext } from "@/control/prompt"
import { resolveSessionExecutionAuthority, taskIDForSession } from "@/engine/task-session-lineage"
import { findDispatchLineageByToolExecution } from "@/engine/dispatch-lineage"
import { ContextBudget } from "./context-budget"
import { RequestBudget } from "./request-budget"
import { Instance } from "../project/instance"
import { InstanceLifecycleContext } from "../project/instance-lifecycle-context"
import { AttachmentStore } from "@/storage/attachment-store"
import { materializeMcpToolResult, materializedMcpAttachmentsToFileParts } from "@/mcp/materialize"
import { Bus } from "../bus"
import { ProviderTransform } from "../provider/transform"
import { ProviderSchema } from "../provider/schema"
import { artifactSnapshotSourceForRuntimeContract } from "@/build/merge-back-publication-authority"
import { SystemPrompt } from "./system"
import { EffectiveConfig } from "@/config/effective"
import { ConversationCapability } from "@/conversation/capability"
import { resolveAgentModel, resolveProjectedWorkerModel } from "@/agent/model"
import { InstructionPrompt } from "./instruction"
import { Plugin } from "../plugin"
import { dispatchRuntimeDeclarativeHook } from "@/hooks/runtime"
import MAX_STEPS from "../session/prompt/max-steps.txt"
import { defer } from "../util/defer"
import { ToolRegistry } from "../tool/registry"
import { Env } from "../env"
import { MCP } from "../mcp"
import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"
import { createComputerRuntimeConnectionOwner } from "@/mcp/computer/runtime-owner"
import { browserMcpPermissionKeyOf } from "@/mcp/browser/permission-plan"
import { computerMcpPermissionKeyOf } from "@/mcp/computer/permission-plan"
import { mcpToolProviderKind } from "@/mcp/provider-kind"
import { NamedError } from "@opencorvus-ai/util/error"
import { fn } from "@/util/fn"
import { SessionProcessor } from "./processor"
import { TaskRootIngressIntegrityError } from "@/engine/task-root-ingress-integrity"
import { MissionSkillTool, SkillTool } from "@/tool/skill"
import { Tool } from "@/tool/tool"
import {
  admitProviderToolName,
  ProviderToolNameCollisionError,
  type ProviderToolNameOwner,
} from "@/tool/provider-name-authority"
import { withTaskToolInvocation } from "@/tool/task-tool-invocation"
import { assertNativeTaskToolBinding, nativeTaskToolBindingOf } from "@/tool/native-task-tool-binding"
import { bindProjectedTaskToolRuntime, projectedTaskToolRuntimeBindingOf } from "@/tool/task-tool-execution-scope"
import { projectedMcpToolMetadata } from "@/tool/projected-task-tool-runtime-binding"
import type { ResolvedSkillSurface } from "@/skill/surface"
import { skillLoaderAvailable } from "@/skill/eligibility"
import { AgentToolPool } from "@/agent/tool-pool-contract"
import { CapabilityRules } from "@/capability/rules"
import { capabilityRef, CapabilityRefCodec, type CapabilityRef } from "@opencorvus-ai/util/capability-ref"
import { SessionStatus, sessionLifecycleOrderKey } from "./status"
import { ensureTitle } from "./prompt/title"
import { Truncate } from "@/tool/truncation"
import {
  createToolExecutionSurface,
  applyToolExecutionPolicy,
  visibleExecutionToolIDs,
  toolSwitchAllows as executionToolSwitchAllows,
  type ToolExecutionSurface,
} from "@/tool/execution-surface"
import { MemoryInjection } from "@/memory/injection"
import { resolveSessionMessageIdentity } from "./message-identity"
import type { SessionAgentRuntime } from "@/agent/session-agent-runtime"
import { RuntimeTemplateID } from "@/agent/runtime-template-id"
import { RuntimeTemplateRegistry } from "@/agent/runtime-template-registry"
import { TaskPlan } from "@/memory/task-plan"
import { SessionSummary } from "./summary"
import { SessionPromptLoopFinishedError, SessionPromptReplyError, SessionPromptState } from "./prompt/state"
import { SessionPromptOwner } from "./prompt/owner"
import { isExecutionCancellationError } from "./prompt/cancellation"
import { toolFailureCauseFromUnknown } from "./tool-failure-cause"
import {
  cloneToolInputForPersistence,
  materializeToolResultInlineAttachments,
  redactToolDiagnosticValue,
} from "@/tool/result-attachment-materialization"
import { ToolLiveMetadataSink } from "@/tool/live-metadata-sink"
import { assertToolExecutionDeadline, type ToolExecutionDeadline } from "@/tool/execution-deadline"
import { runSessionPrompt } from "./prompt/run"
import { muteAISdkWarnings } from "@/runtime/shims"
import { Config } from "@/config/config"
import { Token } from "@/util/token"
import { decodeDataUrlBase64Bytes } from "./text-mime"
import { normalizeToolInput } from "./tool-input-norm"
import { configureSessionShellResume } from "./shell-exec"
import { bindMissionClosingAssistantTerminalizer } from "@/mission/execution-close-effects"
import { missionVisibleExpertSquadIDs, requireMissionSession } from "@/mission/session"
import { AgentCoordinationActionSupersededError } from "@/engine/agent-coordination-errors"
import {
  assertSessionLoopRuntimeContract,
  isProjectedSchedulerRuntimeContract,
  isSessionRuntimeSystemProjection,
  sessionRuntimeToolOwner,
  SessionRuntimeContractStore,
  type SessionRuntimeContract as RuntimeContract,
  type SessionRuntimeContractIdentity as RuntimeContractIdentity,
  type SessionRuntimeContractKind as RuntimeContractKind,
} from "./runtime-contract"
import {
  sessionKindRequiresRuntimeContract as sessionKindRequiresRuntimeContractImpl,
  validateSessionRuntimeContractForContinuation as validateSessionRuntimeContractForContinuationImpl,
} from "./runtime-contract-validation"
import {
  McpAppToolLifecycleOwnerConflictError,
  createMcpAppToolLifecycle,
  mcpAppAuthorityForRuntimeTool,
  type McpAppToolLifecycleController,
} from "@/interactive-artifact/mcp-app-lifecycle"
import { visibleMentionDirectiveRanges } from "@opencorvus-ai/transport-protocol"
import {
  createHarnessGrantSet,
  harnessGrantedRefs,
  harnessLeafAccess,
  type HarnessGrantSet,
} from "@/capability/harness-projection"
import {
  deriveDispatchStageOccurrenceBindingsFromPayload,
  type LiveCapabilityCatalog,
} from "@/capability/catalog-binding"
import { capabilityRevealOccurrenceParts } from "@/capability/reveal-owner"
import { routineToolPrompt, routineToolRefs } from "@/capability/routine-tools"
import { canonicalDigestSource } from "@/util/canonical-digest"
import {
  bindReservedProviderTool,
  capabilityProjectionForResolvedTools as capabilityProjectionForResolvedToolsImpl,
  coordinateResolvedToolExecutionSurface as coordinateResolvedToolExecutionSurfaceImpl,
  executionCoordinatorForResolvedTools as executionCoordinatorForResolvedToolsImpl,
  finalizeResolvedToolSkillSurface as finalizeResolvedToolSkillSurfaceImpl,
  materializeToolResultAttachments as materializeToolResultAttachmentsImpl,
  prepareProviderTool as prepareProviderToolImpl,
  providerBoundInputSchema as providerBoundInputSchemaImpl,
  resolveToolSurface,
  skillSurfaceForResolvedTools as skillSurfaceForResolvedToolsImpl,
  toolExecutionExtra as toolExecutionExtraImpl,
  ToolInputSchemaError as ToolInputSchemaErrorImpl,
  visibleChatSkillNames,
  type ProviderToolSource as SurfaceProviderToolSource,
} from "@/tool/surface-resolver"
import { compareTimelineOrderKeys, timelineMessageOrderKey } from "@/timeline/order"
import { PermissionAuthority } from "@/permission/authority"
import { composeProjectedWorkerSystemPrompt } from "@/agent/projected-worker-system-prompt"
import { createRecoveredDispatchStageToolFactory } from "@/agent/dispatch-stage-tool-factory"
import { sessionRuntimeWithResolvedModel } from "@/agent/session-agent-runtime"
import { textSHA256 } from "@/expert-squad/projection-hash"
import { sameExpertSquadPackageRevision } from "@/expert-squad/package-revision"
import { createAgentContextToolFactory } from "@/agent/context-tools"
import { computerRuntimeScopeIdentity } from "@/mcp/computer/runtime-scope"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { DispatchAdapterContractRegistry } from "@/agent/dispatch-adapter-contract"
import { coordinationHandoffPrompt } from "@/prompt/fragments/coordination-handoff"
import { resolvePinnedTaskSchedulerTurnProjection } from "@/engine/task-package-projection"
import { taskRootIngressSemanticTurnLimit } from "@/engine/task-root-ingress-policy-read"
import { requireTask } from "@/engine/store"
import { bindRuntimeToolFactories, createRuntimeToolOwner } from "./runtime-tool-owner"
import { createExactOrchestratorTool } from "@/orchestrator/tools"
import {
  recoverInterruptedDispatchAgentsPart,
  type DispatchAgentsRecoveryTool,
} from "@/orchestrator/dispatch-agents-recovery"
import { recoverScheduledToolPart } from "@/scheduler/tool-recovery"
import { requireControlPlaneToolLoaders } from "@/tool/control-plane-tool-provider"
import { settleSessionDelaysAtAssistantAcceptanceInTransaction } from "@/scheduler/session-delay-admission"
import { sendSchedulerMessage } from "@/protocol/scheduler-message"
import { findAgentCoordinationRequest } from "@/engine/agent-coordination"
import { listTaskRootIngresses } from "@/engine/task-root-fact-store"
import { createTerminalConversationAuthority } from "@/orchestrator/terminal-conversation-authority"
import {
  orchestratorCommittedDecisionInParts,
  type OrchestratorDecisionToolName,
} from "@/orchestrator/decision-tool-names"
import { assertToolResultControlPreserved, toolResultControl } from "./tool-result-control"
import {
  completedReplyToUserMessage,
  isCompletedReplyToUserMessage,
  isSettledReplyToUserMessage,
} from "./completed-reply"
import {
  bindToolExecutionMode,
  copyToolCoordinationBindings,
  ToolTurnExecutionCoordinator,
  toolDecisionDeclarationOf,
  toolExecutionModeOf,
  type ToolExecutionModeDeclaration,
} from "@/tool/execution-mode"
import {
  bindInternalStageTool,
  materializeBoundStageTool,
  internalStageToolBindingOf,
  stageToolMaterializerBindingOf,
} from "@/agent/stage-tool-materializer"

muteAISdkWarnings()

const STRUCTURED_OUTPUT_DESCRIPTION =
  "Record structured data matching the requested schema when it is useful; also summarize the turn in the visible assistant message."

function taskRootDecisionGapStepIDs(message: Message.WithParts): string[] {
  return message.parts
    .filter((part): part is Message.StepFinishPart => part.type === "step-finish" && part.reason !== "tool-calls")
    .map((part) => part.id)
}

function taskRootAssistantCommittedDecision(message: Message.WithParts): OrchestratorDecisionToolName | undefined {
  return orchestratorCommittedDecisionInParts(message.parts)
}

function taskRootAssistantHasDecisionReceipt(message: Message.WithParts): boolean {
  return taskRootAssistantCommittedDecision(message) !== undefined
}

function taskRootDecisionRepairPrompt(input: { attempt: number; limit: number }): string {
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

  async function resolveToolExecutionAuthority(input: {
    sessionID: string
    projectID: string
    runtimeIdentity?: { taskID: string }
  }) {
    return resolveSessionExecutionAuthority({
      sessionID: input.sessionID,
      projectID: input.projectID,
      expected: input.runtimeIdentity
        ? { kind: "task", taskID: input.runtimeIdentity.taskID }
        : { kind: "conversation" },
    })
  }

  export const toolExecutionExtra = toolExecutionExtraImpl

  const { log, state, cancel, finish, flushCallbacks, enterLoop, touch, attachedReplyTargets } =
    SessionPromptState

  type StrictAITool = AITool & { strict?: boolean }

  function strictTool(input: AITool): AITool {
    return { ...(input as StrictAITool), strict: true } as AITool
  }

  export const finalizeResolvedToolSkillSurface = finalizeResolvedToolSkillSurfaceImpl
  export const skillSurfaceForResolvedTools = skillSurfaceForResolvedToolsImpl
  export const capabilityProjectionForResolvedTools = capabilityProjectionForResolvedToolsImpl
  export const executionCoordinatorForResolvedTools = executionCoordinatorForResolvedToolsImpl
  export const coordinateResolvedToolExecutionSurface = coordinateResolvedToolExecutionSurfaceImpl

  function structuredOutputReservation(input: {
    format: Message.OutputFormat | undefined
    model: Provider.Model
    assistantMessageID: string
    onSuccess: (output: unknown) => void
  }): { name: "StructuredOutput"; owner: ProviderToolNameOwner; tool: AITool } | undefined {
    if (input.format?.type !== "json_schema") return undefined
    return {
      name: "StructuredOutput",
      owner: { source: "structured", ref: `assistant:${input.assistantMessageID}:response-encoder` },
      tool: prepareProviderTool({
        name: "StructuredOutput",
        source: "structured",
        model: input.model,
        tool: createStructuredOutputTool({
          schema: input.format.schema,
          onSuccess: input.onSuccess,
        }),
      }),
    }
  }

  export type SessionRuntimeContractKind = RuntimeContractKind
  export type SessionRuntimeContractIdentity = RuntimeContractIdentity
  export type SessionRuntimeContract = RuntimeContract

  // ---------------------------------------------------------------------------
  // Session-scoped runtime contract
  //
  // A runtime contract contains only process-local execution resources for one
  // model turn: instantiated tools, stream hooks, cancellation ownership, and
  // scoped MCP (Model Context Protocol) connections. It is disposable cache,
  // not proof that the durable Session is alive or eligible for coordination.
  //
  // A fresh Turn reconstructs this cache from the persisted
  // WorkerTurnDescriptor. Losing the cache on process restart therefore changes
  // only how the next Turn is executed; it never invalidates the Session or
  // prevents a durable operator coordination request from being accepted.
  // ---------------------------------------------------------------------------
  export function setSessionRuntimeContract(
    sessionID: string,
    contract: SessionRuntimeContract | undefined,
    options: { armWake?: boolean; notifyWake?: boolean } = {},
  ): SessionRuntimeContract | undefined {
    if (!contract) {
      SessionRuntimeContractStore.clear(sessionID)
      return
    }
    return SessionRuntimeContractStore.set(sessionID, contract, options)
  }

  export function armSessionRuntimeContractWake(sessionID: string, expected: SessionRuntimeContract): void {
    SessionRuntimeContractStore.armPendingWake(sessionID, expected)
  }

  export function waitForSessionRuntimeContractWakeSettlement(
    sessionID: string,
    expected: SessionRuntimeContract,
  ): Promise<void> {
    return SessionRuntimeContractStore.waitForWakeConsumed(sessionID, expected)
  }

  export function getSessionRuntimeContract(sessionID: string): SessionRuntimeContract | undefined {
    return SessionRuntimeContractStore.get(sessionID)
  }

  export function clearSessionRuntimeContract(sessionID: string): SessionRuntimeContract["resources"] | undefined {
    return SessionRuntimeContractStore.clear(sessionID)
  }

  export async function disposeSessionRuntimeContract(sessionID: string): Promise<void> {
    await SessionRuntimeContractStore.dispose(sessionID)
  }

  function shouldRunRuntimeContractTurn(sessionID: string): boolean {
    return SessionRuntimeContractStore.hasPendingWake(sessionID)
  }

  function consumeRuntimeContractTurn(sessionID: string): void {
    SessionRuntimeContractStore.consumeWake(sessionID)
  }

  function isActionableSessionControl(control: SessionControl.Record): boolean {
    return control.kind === "compaction_request" || control.kind === "manual_summarize"
  }

  function hasPendingAutomaticCompactionControl(sessionID: string): boolean {
    return SessionControl.pending(sessionID).some((control) => control.kind === "compaction_request")
  }

  function compactionControlErrorText(error: unknown): string {
    if (error && typeof error === "object") {
      const value = error as { name?: unknown; data?: { message?: unknown } }
      if (typeof value.name === "string" && typeof value.data?.message === "string") {
        return `${value.name}: ${value.data.message}`
      }
    }
    if (error instanceof Error) return `${error.name}: ${error.message}`
    return String(error)
  }

  function compactionControlThrowable(error: unknown): Error {
    if (error instanceof Error) return error
    const value = error as { name?: unknown; data?: { message?: unknown } } | undefined
    const result = new Error(
      typeof value?.data?.message === "string" ? value.data.message : compactionControlErrorText(error),
      { cause: error },
    )
    if (typeof value?.name === "string") result.name = value.name
    return result
  }

  function compactionControlSettlementConflict(input: {
    control: SessionControl.Record
    intendedStatus: "consumed" | "failed"
    cause?: unknown
  }): Error {
    return new Error(
      `Compaction control ${input.control.id} was no longer pending while settling ${input.intendedStatus}.`,
      input.cause === undefined ? undefined : { cause: input.cause },
    )
  }

  async function executeCompactionControl(input: {
    control: SessionControl.Record
    sessionID: string
    run: (leaseSignal: AbortSignal) => Promise<SessionCompaction.ProcessResult>
  }): Promise<"continue" | "stop" | { status: "leased"; expiresAt: number }> {
    const ownerOccurrenceID = Identifier.ascending("call")
    const leaseMilliseconds = 120_000
    const acquired = acquireControlLease({
      target: "session_control",
      targetID: input.control.id,
      ownerOccurrenceID,
      now: Date.now(),
      leaseMilliseconds,
    })
    if (!acquired.acquired) return { status: "leased", expiresAt: acquired.lease.expires_at }
    let renewalFailure: unknown
    const leaseAbort = new AbortController()
    const heartbeat = setInterval(() => {
      try {
        const now = Date.now()
        renewControlLease({
          target: "session_control",
          targetID: input.control.id,
          leaseID: acquired.lease.id,
          ownerOccurrenceID,
          now,
          expiresAt: now + leaseMilliseconds,
        })
      } catch (error) {
        renewalFailure = error
        leaseAbort.abort(error)
      }
    }, 30_000)
    heartbeat.unref?.()
    const settlementLease = () => ({ leaseID: acquired.lease.id, ownerOccurrenceID, now: Date.now() })
    // A renewal failure means this owner is gone while the control is still
    // pending. Settlement cannot record that, so ownership goes back directly;
    // otherwise the next attempt waits out the remaining lease for nothing.
    const abandonControlLease = () => {
      releaseControlLeaseOnErrorPath({
        target: "session_control",
        targetID: input.control.id,
        leaseID: acquired.lease.id,
        ownerOccurrenceID,
        now: Date.now(),
      })
    }
    let result: SessionCompaction.ProcessResult
    try {
      // A Task recovery can append a new input before normal Prompt recovery
      // reaches the old helper. Only this control's exclusive owner may settle
      // its abandoned compaction attempts across that input boundary.
      const abandoned = (await Session.messages({ sessionID: input.sessionID })).flatMap((message) =>
        message.info.role === "assistant" &&
        message.info.author === "compaction" &&
        message.info.parentID === input.control.payload.source_user_message_id &&
        message.info.time.completed === undefined
          ? [{ messageID: message.info.id, completedAt: Math.max(Date.now(), message.info.time.created + 1) }]
          : [],
      )
      if (abandoned.length > 0) {
        await terminalizeRecoveredIncompleteAssistant(input.sessionID, leaseAbort.signal, abandoned)
      }
      result = await input.run(leaseAbort.signal)
    } catch (error) {
      if (renewalFailure) {
        abandonControlLease()
        throw renewalFailure
      }
      const settled = SessionControl.fail({
        id: input.control.id,
        sessionID: input.sessionID,
        error: compactionControlErrorText(error),
        lease: settlementLease(),
      })
      // `settle()` hands the lease back inside the transaction that observed
      // the conflict, so there is nothing left to abandon here.
      if (!settled) {
        throw compactionControlSettlementConflict({ control: input.control, intendedStatus: "failed", cause: error })
      }
      throw error
    } finally {
      clearInterval(heartbeat)
    }
    if (renewalFailure) {
      abandonControlLease()
      throw renewalFailure
    }
    if (result.status === "failed") {
      const throwable = compactionControlThrowable(result.error)
      const settled = SessionControl.fail({
        id: input.control.id,
        sessionID: input.sessionID,
        error: compactionControlErrorText(result.error),
        lease: settlementLease(),
      })
      if (!settled) {
        throw compactionControlSettlementConflict({
          control: input.control,
          intendedStatus: "failed",
          cause: throwable,
        })
      }
      throw throwable
    }
    const settled = SessionControl.consume({
      id: input.control.id,
      sessionID: input.sessionID,
      payload: { ...input.control.payload, result_summary_message_id: result.summaryMessageID },
      lease: settlementLease(),
    })
    if (!settled) {
      throw compactionControlSettlementConflict({ control: input.control, intendedStatus: "consumed" })
    }
    return result.disposition
  }

  export const sessionKindRequiresRuntimeContract = sessionKindRequiresRuntimeContractImpl
  export const validateSessionRuntimeContractForContinuation = validateSessionRuntimeContractForContinuationImpl

  function workerTurnDescriptorPayloadForRuntimeContract(
    contract: SessionRuntimeContract | undefined,
    sessionID: string,
  ): WorkerTurnDescriptor.Payload | undefined {
    const descriptorID = contract?.identity.workerTurnDescriptorID
    if (!descriptorID) return undefined
    return WorkerTurnDescriptor.get({ id: descriptorID, sessionID })?.payload
  }

  function toolSwitchesFromWorkerTurnDescriptor(
    descriptor: WorkerTurnDescriptor.Payload | undefined,
  ): Record<string, boolean> | undefined {
    if (!descriptor) return undefined
    if (descriptor.tools.switches) return descriptor.tools.switches
    return Object.fromEntries(descriptor.tools.enabled.map((name) => [name, true]))
  }

  // ---------------------------------------------------------------------------
  // Ephemeral per-session step-finish hook (phase 3-a-4 of specs/current/architecture/16-unified-teardown.md)
  //
  // Agents that dispatch work via a tool and then want to stop the LLM
  // generation once the tool has acknowledged the dispatch (the orchestrator
  // pattern: `dispatch_agent` fires, the signal aborts the active turn) need
  // a hook that runs after every LLM turn inside the session loop. AI SDK's
  // `onStepEnd` gives this at the stream level; SessionLoop does not
  // expose it natively, so callers register a process-local callback the
  // loop fires after each `processTurn` returns.
  //
  // Scope rules mirror the runtime contract: in-memory only, one entry per
  // sessionID, replaced wholesale on repeat calls, cleared on sentinel/
  // callback completion, and NOT persisted across process restart.
  // ---------------------------------------------------------------------------
  export interface StepHookEvent {
    /** 1-indexed turn number within this session's current prompt cycle. */
    step: number
    /** Outcome of the turn processTurn just completed. */
    turn: "stop" | "continue"
  }
  export type StepHook = (event: StepHookEvent) => void | Promise<void>

  const ephemeralStepHooks = new Map<string, StepHook>()

  /** Register a step-finish hook for a session. Passing `undefined` clears. */
  export function setStepHook(sessionID: string, hook: StepHook | undefined): void {
    if (!hook) {
      ephemeralStepHooks.delete(sessionID)
      return
    }
    ephemeralStepHooks.set(sessionID, hook)
  }

  /** Internal: fire the registered step hook, swallowing errors. */
  async function fireStepHook(sessionID: string, event: StepHookEvent): Promise<void> {
    const hook = ephemeralStepHooks.get(sessionID)
    if (!hook) return
    try {
      await hook(event)
    } catch (err) {
      log.warn("step-hook threw; loop continues", {
        sessionID,
        step: event.step,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  /** Convenience wrapper: set the hook, run `fn`, always clear afterwards
   *  regardless of whether `fn` resolved or threw. */
  export async function withStepHook<T>(sessionID: string, hook: StepHook, fn: () => Promise<T>): Promise<T> {
    setStepHook(sessionID, hook)
    try {
      return await fn()
    } finally {
      setStepHook(sessionID, undefined)
    }
  }

  // ---------------------------------------------------------------------------
  // Structured-output validation
  //
  // Some typed output facts need semantic validation that JSON Schema cannot
  // express. The validator belongs to the disposable Turn runtime because it
  // may close over Turn-local facts; it validates output shape and meaning but
  // does not decide scheduling, acceptance, or Session liveness.
  // ---------------------------------------------------------------------------

  const structuredOutputAjv = new Ajv2020({ allErrors: true, strict: false })

  type StructuredOutputPayloadValidator = (
    value: Record<string, unknown>,
  ) => { success: true } | { success: false; error: string }

  function isStructuredOutputPayload(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value)
  }

  function structuredOutputPayloadType(value: unknown): string {
    if (value === undefined) return "undefined"
    if (value === null) return "null"
    if (Array.isArray(value)) return "array"
    return typeof value
  }

  function formatJsonSchemaErrors(errors: ErrorObject[] | null | undefined): string {
    if (!errors?.length) return "schema validator rejected the payload"
    return errors.map((error) => `${error.instancePath || "<root>"} ${error.message ?? "is invalid"}`).join("; ")
  }

  function compileStructuredOutputPayloadValidator(schema: unknown): StructuredOutputPayloadValidator {
    const validate = structuredOutputAjv.compile(schema as AnySchema)
    return (value) => {
      if (validate(value)) return { success: true }
      return { success: false, error: formatJsonSchemaErrors(validate.errors) }
    }
  }

  export function validateStructuredOutputPayload(
    payload: unknown,
    validator: StructuredOutputPayloadValidator,
  ): { ok: true; value: Record<string, unknown> } | { ok: false; reason: string } {
    if (!isStructuredOutputPayload(payload)) {
      return {
        ok: false,
        reason: `StructuredOutput payload must be a JSON object; received ${structuredOutputPayloadType(payload)}`,
      }
    }

    const validation = validator(payload)
    if (!validation.success) {
      return {
        ok: false,
        reason: `StructuredOutput payload did not match the registered JSON schema: ${validation.error}`,
      }
    }

    return { ok: true, value: payload }
  }

  /**
   * Predictive-compaction decision constants (Phase C).
   *
   * `TOOL_SCHEMA_BUDGET_RATIO_DEFAULT` — fraction of usable budget that
   * tool schemas alone must NOT exceed. Compaction never touches tool
   * definitions, so this is a structural guard: when an agent's tool
   * surface alone overruns the model, we fail fast rather than retry an
   * impossible turn. Override via env `OPENCORVUS_TOOL_SCHEMA_BUDGET_RATIO`.
   *
   * `COMPACTION_MIN_RESIDUE_TOKENS` — even after a perfect compaction the
   * request still carries the active user message + a minimum-viable
   * summary in the message body. Expressed in tokens rather than characters
   * because the summary is written in the conversation's own language, and a
   * character floor would silently mean three different things across scripts.
   * Deliberately a low estimate: this floor only ever pushes the decision
   * toward the unrecoverable `fail-prompt-budget` exit, so erring small keeps
   * a doomed request on the recoverable path (attempt compaction, let the
   * provider reject) instead of terminating the turn on an estimate.
   */
  const TOOL_SCHEMA_BUDGET_RATIO_DEFAULT = 0.5
  const COMPACTION_MIN_RESIDUE_TOKENS = 1_500

  function toolSchemaBudgetRatio(): number {
    const raw = Number(Env.get("OPENCORVUS_TOOL_SCHEMA_BUDGET_RATIO") ?? "")
    return Number.isFinite(raw) && raw > 0 && raw <= 1 ? raw : TOOL_SCHEMA_BUDGET_RATIO_DEFAULT
  }

  export type PredictiveCompactionDecision =
    | { kind: "skip" }
    | { kind: "compact" }
    | { kind: "fail-tool-schema" }
    | { kind: "fail-prompt-budget"; reason: "post-compaction-still-over" | "nothing-to-compress" }

  /**
   * Pure decision: given the budget metrics for the next turn, should we
   * predictively compact, fail fast, or just send the request?
   *
   * Per structured-output systemic fix record §C the
   * old behaviour ("totalTokens > limit → always compact") spun forever on
   * context-cold sessions whose overflow came entirely from the
   * non-compressible prompt face (system + tool schemas). The new logic:
   *
   *   1. tool schemas alone over `toolSchemaBudgetRatio` of budget →
   *      `fail-tool-schema` (rule 22 — there is no recovery, raise).
   *   2. estimate the residue after a perfect compaction: system + tool
   *      schemas + a minimum-viable summary + last user message. If that
   *      already exceeds the budget, compaction cannot rescue this call;
   *      fail with `post-compaction-still-over`.
   *   3. compute overflow vs the compressible message body. If the
   *      compressible content is smaller than the overflow we need to
   *      eject, compaction has nothing meaningful to fold up; fail with
   *      `nothing-to-compress`.
   *   4. otherwise → `compact`.
   *
   * `assistantMsgCount === 0` is NOT a hard fail-fast trigger on its own;
   * a jumbo first user message can still be compactable. The decision is
   * driven purely by whether compaction can reach the budget.
   */
  export function predictiveCompactionDecision(input: {
    totalTokensEst: number
    limit: number
    usableBudget: number
    systemTokensEst: number
    toolSchemaTokensEst: number
    messagePayloadTokensEst: number
    mediaTokensEst: number
    toolSchemaBudgetRatio: number
    minResidueTokens?: number
  }): PredictiveCompactionDecision {
    if (input.usableBudget === 0) return { kind: "fail-prompt-budget", reason: "post-compaction-still-over" }
    if (input.totalTokensEst <= input.limit) return { kind: "skip" }

    if (input.toolSchemaTokensEst > input.usableBudget * input.toolSchemaBudgetRatio) {
      return { kind: "fail-tool-schema" }
    }

    const minResidueTokens = input.minResidueTokens ?? COMPACTION_MIN_RESIDUE_TOKENS
    const nonCompressibleTokens = input.systemTokensEst + input.toolSchemaTokensEst
    // Historical media can leave the next request with the summarized head.
    // Only the fixed envelope is an unconditional lower bound here.
    const postCompactionMinTokens = nonCompressibleTokens + minResidueTokens
    if (postCompactionMinTokens > input.limit) {
      return { kind: "fail-prompt-budget", reason: "post-compaction-still-over" }
    }

    const overflowTokens = input.totalTokensEst - input.limit
    if (input.messagePayloadTokensEst + input.mediaTokensEst < overflowTokens + minResidueTokens) {
      return { kind: "fail-prompt-budget", reason: "nothing-to-compress" }
    }

    return { kind: "compact" }
  }

  async function stopTurnWithPredictiveBudgetError(input: {
    processor: SessionProcessor.Info
    sessionID: string
    error: NonNullable<Message.Assistant["error"]>
  }) {
    const message = typeof input.error?.data?.message === "string" ? input.error.data.message : input.error?.name
    input.processor.message.error = input.error
    input.processor.message.finish = "error"
    input.processor.message.time.completed = Date.now()
    await Session.updatePart({
      id: Identifier.ascending("part"),
      sessionID: input.sessionID,
      messageID: input.processor.message.id,
      type: "text",
      text: `Predictive compaction budget error: ${input.error?.name}${message ? `: ${message}` : ""}`,
      time: {
        start: Date.now(),
        end: Date.now(),
      },
    } satisfies Message.TextPart)
    await Session.updateMessage(input.processor.message)
    await Bus.publish(Session.Event.Error, {
      sessionID: input.sessionID,
      orderKey: sessionLifecycleOrderKey(input.sessionID),
      error: input.error,
    })
    return "stop" as const
  }

  function alreadyCompactedPromptBudgetError(input: {
    sourceUserID: string
    reason: string
    systemTokensEst: number
    messagePayloadChars: number
    toolSchemaChars: number
    systemChars: number
    usableBudget: number
    limit: number
    toolNames: string
  }) {
    return new Message.PromptBudgetOverflowError({
      message:
        `${input.reason} after source user ${input.sourceUserID} already had ` +
        `a valid structured compaction summary. Recording another same-source ` +
        `compaction cannot reduce the remaining filtered prompt.`,
      systemTokensEst: input.systemTokensEst,
      messagePayloadChars: input.messagePayloadChars,
      toolSchemaChars: input.toolSchemaChars,
      compressibleMessageChars: input.messagePayloadChars,
      nonCompressiblePromptChars: input.systemChars + input.toolSchemaChars,
      usableBudget: input.usableBudget,
      limit: input.limit,
      toolNames: input.toolNames,
    }).toObject()
  }

  /**
   * Compatibility wrapper for tests and estimator contracts that need the
   * provider-bound JSON Schema shape. The implementation lives in
   * ProviderSchema so tool inputs and structured outputs cannot drift.
   */
  export function normalizeToolSchemaForProvider<T>(
    model: Provider.Model,
    rawJsonSchema: T,
  ): ReturnType<typeof ProviderTransform.schema> {
    return ProviderSchema.normalize(model, rawJsonSchema as never)
  }

  export type ProviderToolSource = SurfaceProviderToolSource
  export const ToolInputSchemaError = ToolInputSchemaErrorImpl
  export const providerBoundInputSchema = providerBoundInputSchemaImpl
  export const prepareProviderTool = prepareProviderToolImpl

  export function providerToolResultToModelOutput(args: unknown) {
    const output = unwrapAIToolModelOutputArgs(args)
    if (typeof output === "string") return { type: "text", value: output }
    if (isProjectToolResult(output)) return { type: "text", value: output.output }
    return { type: "json", value: output as never }
  }

  function unwrapAIToolModelOutputArgs(args: unknown): unknown {
    if (!args || typeof args !== "object") return args
    const record = args as Record<string, unknown>
    if ("toolCallId" in record && "output" in record) return record.output
    return args
  }

  function isProjectToolResult(output: unknown): output is { output: string } {
    return !!output && typeof output === "object" && typeof (output as Record<string, unknown>).output === "string"
  }

  export function summarizeModelMessagePayloads(messages: ModelMessage[], limit = 8) {
    const rows: Array<{
      messageIndex: number
      partIndex: number
      role: string
      type: string
      chars: number
      toolName?: string
      toolCallId?: string
      mediaType?: string
    }> = []
    messages.forEach((message, messageIndex) => {
      const content = Array.isArray(message.content) ? message.content : [{ type: "text", text: message.content }]
      content.forEach((part, partIndex) => {
        const p = part as Record<string, unknown>
        rows.push({
          messageIndex,
          partIndex,
          role: message.role,
          type: typeof p.type === "string" ? p.type : "unknown",
          chars: JSON.stringify(part).length,
          toolName: typeof p.toolName === "string" ? p.toolName : undefined,
          toolCallId: typeof p.toolCallId === "string" ? p.toolCallId : undefined,
          mediaType: typeof p.mediaType === "string" ? p.mediaType : undefined,
        })
      })
    })
    return rows.sort((a, b) => b.chars - a.chars).slice(0, limit)
  }

  export const materializeToolResultAttachments = materializeToolResultAttachmentsImpl

  /**
   * The context the *next* request will actually carry, read from the last
   * finished turn's final provider step.
   *
   * The assistant Message's own `tokens` accumulate across every step and
   * retry of the turn — that is deliberate, it is the billing record — so a
   * six-step turn reports ~6× its real context and a retry storm reports
   * physically impossible totals (a 6.9M-token "usage" was observed on a 1M
   * model). Judging the compaction threshold against that number compacts
   * Sessions whose real context is nowhere near the line, and multi-step
   * Orchestrator turns triggered it constantly. The final `step-finish` part
   * carries the last single request's usage, which is the number the
   * threshold is defined over.
   */
  export function lastRequestTokenUsage(message: Message.WithParts): Message.Assistant["tokens"] | undefined {
    for (let i = message.parts.length - 1; i >= 0; i--) {
      const part = message.parts[i]
      if (part.type === "step-finish") return part.tokens
    }
    return undefined
  }

  function collectLoopState(msgs: Message.WithParts[]) {
    let lastUser: Message.User | undefined
    let lastAssistant: Message.Assistant | undefined
    let lastFinished: Message.Assistant | undefined
    let lastFinishedRequestTokens: Message.Assistant["tokens"] | undefined
    for (let i = msgs.length - 1; i >= 0; i--) {
      const msg = msgs[i]
      if (!lastUser && msg.info.role === "user") lastUser = msg.info as Message.User
      if (!lastAssistant && msg.info.role === "assistant") lastAssistant = msg.info as Message.Assistant
      if (!lastFinished && msg.info.role === "assistant" && msg.info.finish) {
        lastFinished = msg.info as Message.Assistant
        lastFinishedRequestTokens = lastRequestTokenUsage(msg)
      }
      if (lastUser && lastFinished) break
    }
    if (!lastUser) throw new Error("No user message found in stream. This should never happen.")
    return { lastUser, lastAssistant, lastFinished, lastFinishedRequestTokens }
  }

  function isPendingDeliveryUserMessage(message: Message.WithParts): boolean {
    return message.info.role === "user" && message.info.pendingDelivery === true
  }

  /**
   * Split the durable history into the conversation the model sees and the
   * user Messages still queued for delivery.
   *
   * A user Message persisted while another Turn was in flight carries
   * `pendingDelivery` (set at write time in prompt/parts.ts). While a
   * delivered reply target is being answered, queued Messages stay out of the
   * prompt; once no delivered target is in flight — the Turn boundary — every
   * queued Message is delivered at once. The prompt is otherwise the durable
   * history verbatim, so within a Turn it only ever grows and the model always
   * sees its own work. (The predecessor sliced the history around the reply
   * target at read time; one mid-Turn arrival then cut the Turn's own Messages
   * out of the prompt, freezing it byte-identical and looping the model on one
   * Tool call forever — Mission ses_-zUXWiACkzzlEtt8eqES, 2026-08-17.)
   */
  function partitionPendingDelivery(
    msgs: Message.WithParts[],
    attachedTargets: ReadonlySet<string>,
  ): { visible: Message.WithParts[]; deliver: Message.WithParts[] } {
    const pending = msgs.filter(isPendingDeliveryUserMessage)
    if (pending.length === 0) return { visible: msgs, deliver: [] }
    const answeringDeliveredTarget = msgs.some(
      (message) =>
        message.info.role === "user" && !isPendingDeliveryUserMessage(message) && attachedTargets.has(message.info.id),
    )
    if (answeringDeliveredTarget) {
      return { visible: msgs.filter((message) => !isPendingDeliveryUserMessage(message)), deliver: [] }
    }
    return { visible: msgs, deliver: pending }
  }

  function failedAcceptedInputBatch(
    msgs: Message.WithParts[],
    attachedTargets: ReadonlySet<string>,
    tailMessageID: string,
  ): readonly string[] | undefined {
    for (let index = msgs.length - 1; index >= 0; index--) {
      const message = msgs[index]!
      if (
        message.info.role !== "assistant" ||
        message.info.summary === true ||
        message.info.parentID !== tailMessageID ||
        message.info.time.completed === undefined ||
        (message.info.finish !== "error" && message.info.error === undefined)
      ) {
        continue
      }
      const accepted = Message.acceptedInputMessageIDs(message.info)
      if (accepted.some((messageID) => attachedTargets.has(messageID))) return accepted
    }
  }

  /** Released queued inputs and all user inputs after the newest assistant form
   * one ordered admission batch. A newly visible input may be unmarked (for
   * example, a participant moved into this Session before a queued control). */
  function currentUnacceptedInputBatch(
    msgs: Message.WithParts[],
    lastUser: Message.User,
    deliver: readonly Message.WithParts[],
  ): readonly string[] {
    let newestAssistantIndex = -1
    for (let index = msgs.length - 1; index >= 0; index--) {
      if (msgs[index]?.info.role === "assistant") {
        newestAssistantIndex = index
        break
      }
    }
    const deliveredIDs = new Set(deliver.map((message) => message.info.id))
    const ids = msgs
      .filter(
        (message, index): message is Message.WithParts & { info: Message.User } =>
          message.info.role === "user" && (index > newestAssistantIndex || deliveredIDs.has(message.info.id)),
      )
      .map((message) => message.info.id)
    return ids.length > 0 ? ids : [lastUser.id]
  }

  async function advancedFailedReplyForAttachedInput(
    sessionID: string,
    messageID: string,
  ): Promise<(Message.WithParts & { info: Message.Assistant }) | undefined> {
    const newerMessages: Message.WithParts[] = []
    for await (const candidate of MessageStore.stream(sessionID)) {
      if (
        candidate.info.role === "assistant" &&
        Message.acceptsInputMessage(candidate.info, messageID) &&
        candidate.info.time.completed !== undefined &&
        candidate.info.summary !== true &&
        (candidate.info.finish === "error" || candidate.info.error !== undefined)
      ) {
        if (!newerMessages.some((message) => message.info.role === "user")) {
          return
        }
        return candidate as Message.WithParts & { info: Message.Assistant }
      }
      newerMessages.push(candidate)
    }
  }

  function shouldEnterStandby(input: { lastUser: Message.User; lastAssistant: Message.Assistant | undefined }) {
    return !!(
      input.lastAssistant && isCompletedReplyToUserMessage({ info: input.lastAssistant, parts: [] }, input.lastUser.id)
    )
  }

  async function waitForPeerPromptOwner(input: {
    sessionID: string
    resultMode: "reply" | "summary"
    replyToMessageID?: string
    summarySourceMessageID?: string
    summaryControlID?: string
    retryFailedReply: boolean
    authority: SessionPromptOwner.Authority
  }): Promise<{ type: "result"; message: Message.WithParts } | { type: "retry" }> {
    while (true) {
      if (input.resultMode === "summary" && input.summarySourceMessageID && input.summaryControlID) {
        const summary = await settledSummaryForControl({
          sessionID: input.sessionID,
          sourceMessageID: input.summarySourceMessageID,
          controlID: input.summaryControlID,
        })
        if (summary) return { type: "result", message: summary }
      } else if (input.replyToMessageID) {
        const settled = await completedReplyToUserMessage(input.sessionID, input.replyToMessageID, true)
        if (settled) {
          if (
            settled.info.role === "assistant" &&
            (settled.info.finish === "error" || settled.info.error !== undefined)
          ) {
            if (!input.retryFailedReply) {
              throw new SessionPromptReplyError(input.sessionID, settled.info.id, settled.info.error)
            }
            const advanced = await advancedFailedReplyForAttachedInput(input.sessionID, input.replyToMessageID)
            if (advanced) {
              throw new FailedReplyReplayAdvancedError({
                sessionID: input.sessionID,
                messageID: input.replyToMessageID,
                failedAssistantMessageID: advanced.info.id,
              })
            }
          } else {
            return { type: "result", message: settled }
          }
        }
      }
      const current = SessionPromptOwner.current(input.sessionID)
      if (
        !current ||
        current.generation !== input.authority.generation ||
        SessionPromptOwner.observation(current) === "dead_or_reused"
      ) {
        return { type: "retry" }
      }
      await Bun.sleep(25)
    }
  }

  export function completedCompactionForSource(
    messages: Message.WithParts[],
    sourceUserMessageID: string,
  ): Message.WithParts | undefined {
    return messages.findLast(
      (msg) =>
        msg.info.role === "assistant" &&
        msg.info.parentID === sourceUserMessageID &&
        CompactionHandoff.isValidSummaryMessage(msg.info) &&
        msg.parts.some((part) => part.type === "compaction"),
    )
  }

  async function settledSummaryForControl(input: {
    sessionID: string
    sourceMessageID: string
    controlID: string
  }): Promise<Message.WithParts | undefined> {
    const control = SessionControl.get(input.controlID)
    if (!control || control.sessionID !== input.sessionID) {
      throw new Error(`Session ${input.sessionID} summary control ${input.controlID} is missing`)
    }
    if (
      (control.kind !== "manual_summarize" && control.kind !== "compaction_request") ||
      control.payload.source_user_message_id !== input.sourceMessageID
    ) {
      throw new Error(
        `Session ${input.sessionID} summary control ${input.controlID} does not belong to source ${input.sourceMessageID}`,
      )
    }
    if (control.status === "pending") return undefined
    if (control.status === "failed") {
      const detail = typeof control.payload.error === "string" ? `: ${control.payload.error}` : ""
      const error = new Error(`Session ${input.sessionID} summary control ${input.controlID} failed${detail}`)
      error.name = "SessionPromptSummaryControlError"
      throw error
    }
    const summaryMessageID = control.payload.result_summary_message_id
    if (typeof summaryMessageID !== "string") {
      throw new Error(`Session ${input.sessionID} summary control ${input.controlID} has no durable result binding`)
    }
    const summary = await MessageStore.get({ sessionID: input.sessionID, messageID: summaryMessageID })
    if (
      summary.info.role !== "assistant" ||
      summary.info.parentID !== input.sourceMessageID ||
      !CompactionHandoff.isValidSummaryMessage(summary.info) ||
      !summary.parts.some((part) => part.type === "compaction")
    ) {
      throw new Error(
        `Session ${input.sessionID} summary control ${input.controlID} result ${summaryMessageID} is not its valid summary`,
      )
    }
    return summary
  }

  export function hasCompletedCompactionForSource(messages: Message.WithParts[], sourceUserMessageID: string): boolean {
    return completedCompactionForSource(messages, sourceUserMessageID) !== undefined
  }

  function consumeCompletedCompactionControl(input: {
    control: SessionControl.Record
    summary: Message.WithParts
    sessionID: string
    directory: string
  }): "stop" | "continue" {
    const consumed = SessionControl.consume({
      id: input.control.id,
      sessionID: input.sessionID,
      payload: { ...input.control.payload, result_summary_message_id: input.summary.info.id },
    })
    if (!consumed || consumed.payload.result_summary_message_id !== input.summary.info.id) {
      throw new Error(`Session ${input.sessionID} summary control ${input.control.id} result binding failed`)
    }
    if (input.control.kind !== "manual_summarize") {
      flushCallbacks(input.sessionID, input.summary, input.directory, "summary", input.control.id)
    }
    return input.control.kind === "manual_summarize" ? "stop" : "continue"
  }

  const COMPACTION_THRASHING_MIN_HEADROOM_RATIO = 0.15
  const COMPACTION_THRASHING_OVERFLOW_REPEAT_CAP = 3

  export type CompactionThrashingCheck = {
    thrashing: boolean
    reason?: string
    completedAutoCount: number
    completedOverflowCount: number
    postCompactionBaseTokens?: number
    overflowLimit: number
  }

  /** Detect same-source compaction thrashing where non-compressible overhead
   *  (system + tool schemas) leaves insufficient headroom after compaction,
   *  so each single tool call immediately re-triggers overflow compaction. */
  export function compactionThrashingOverflow(input: {
    messages: Message.WithParts[]
    sourceUserMessageID: string
    overflowLimit: number
    nonCompressibleTokensEst?: number
  }): CompactionThrashingCheck {
    const autoSummaries = input.messages.filter((msg) => {
      if (msg.info.role !== "assistant") return false
      if (msg.info.parentID !== input.sourceUserMessageID) return false
      if (!CompactionHandoff.isValidSummaryMessage(msg.info)) return false
      const marker = msg.parts.find((part): part is Message.CompactionPart => part.type === "compaction")
      return marker?.auto === true
    })
    const completedAutoCount = autoSummaries.length
    const completedOverflowCount = autoSummaries.filter((msg) =>
      msg.parts.some((part) => part.type === "compaction" && part.overflow === true),
    ).length
    if (completedAutoCount < 2 || input.overflowLimit <= 0) {
      return {
        thrashing: false,
        completedAutoCount,
        completedOverflowCount,
        overflowLimit: input.overflowLimit,
      }
    }

    // Measure the first assistant step-finish token reading after the latest
    // completed auto-compaction (i.e. post-compaction base prompt usage).
    const latestSummary = autoSummaries.at(-1)!
    const latestSummaryOrderKey = timelineMessageOrderKey(latestSummary)
    const latestMarker = latestSummary.parts.find((part): part is Message.CompactionPart => part.type === "compaction")
    const coverage = new Map(latestMarker?.covered_parts?.map((entry) => [entry.messageID, entry]))
    let postCompactionBaseTokens: number | undefined
    let postCompactionToolCalls = 0
    for (const msg of input.messages) {
      if (msg.info.role !== "assistant" || CompactionHandoff.isValidSummaryMessage(msg.info)) continue
      const entry = coverage.get(msg.info.id)
      const matched = entry ? CompactionCoverage.matchingPartIDs(entry, msg) : undefined
      const isOpenForSource =
        msg.info.parentID === input.sourceUserMessageID && msg.info.time.completed === undefined
      if (!entry && !isOpenForSource && compareTimelineOrderKeys(timelineMessageOrderKey(msg), latestSummaryOrderKey) <= 0) {
        continue
      }
      for (const part of msg.parts) {
        if (matched?.has(part.id)) continue
        if (part.type === "tool") postCompactionToolCalls += 1
        if (part.type === "step-finish" && postCompactionBaseTokens === undefined) {
          const count = ContextBudget.usageCount(part.tokens)
          if (count > 0) postCompactionBaseTokens = count
        }
      }
    }

    const effectiveBaseTokens = Math.max(postCompactionBaseTokens ?? 0, input.nonCompressibleTokensEst ?? 0)
    const headroom = Math.max(0, input.overflowLimit - effectiveBaseTokens)
    const minRequiredHeadroom = Math.floor(input.overflowLimit * COMPACTION_THRASHING_MIN_HEADROOM_RATIO)
    if (effectiveBaseTokens > 0 && headroom < minRequiredHeadroom) {
      return {
        thrashing: true,
        reason:
          `Compaction thrashing detected after ${completedAutoCount} auto-compactions for source ` +
          `${input.sourceUserMessageID}: post-compaction base prompt (${effectiveBaseTokens} tokens) ` +
          `leaves only ${headroom} tokens below limit=${input.overflowLimit} (<${minRequiredHeadroom} minimum headroom).`,
        completedAutoCount,
        completedOverflowCount,
        postCompactionBaseTokens,
        overflowLimit: input.overflowLimit,
      }
    }

    if (completedOverflowCount >= COMPACTION_THRASHING_OVERFLOW_REPEAT_CAP && postCompactionToolCalls <= 2) {
      return {
        thrashing: true,
        reason:
          `Compaction thrashing detected after ${completedOverflowCount} overflow compactions for source ` +
          `${input.sourceUserMessageID} with only ${postCompactionToolCalls} tool call(s) in the latest epoch.`,
        completedAutoCount,
        completedOverflowCount,
        postCompactionBaseTokens,
        overflowLimit: input.overflowLimit,
      }
    }

    return {
      thrashing: false,
      completedAutoCount,
      completedOverflowCount,
      postCompactionBaseTokens,
      overflowLimit: input.overflowLimit,
    }
  }

  export function hasPostCompactionMaterialForSource(
    messages: Message.WithParts[],
    sourceUserMessageID: string,
  ): boolean {
    const latestSummaryIndex = messages.findLastIndex(
      (msg) =>
        msg.info.role === "assistant" &&
        msg.info.parentID === sourceUserMessageID &&
        CompactionHandoff.isValidSummaryMessage(msg.info),
    )
    if (latestSummaryIndex < 0) return false
    const summaryOrderKey = timelineMessageOrderKey(messages[latestSummaryIndex]!)
    const marker = messages[latestSummaryIndex]!.parts.find((part) => part.type === "compaction")
    const coverage = new Map(marker?.covered_parts?.map((entry) => [entry.messageID, entry]))
    return messages.some((msg) => {
      if (msg.info.role === "assistant" && CompactionHandoff.isValidSummaryMessage(msg.info)) return false
      const entry = coverage.get(msg.info.id)
      const matched = entry ? CompactionCoverage.matchingPartIDs(entry, msg) : undefined
      if (
        entry && msg.info.role === "assistant" &&
        CompactionCoverage.diagnosticsDigest(msg.info) !== entry.diagnostics_sha256
      ) return true
      // Model history moves the checkpoint beside its original anchor. The
      // retained tail can follow it there while preceding it in durable time.
      if (!entry && compareTimelineOrderKeys(timelineMessageOrderKey(msg), summaryOrderKey) <= 0) return false
      return msg.parts.some(
        (part) =>
          !matched?.has(part.id) && (
            part.type === "text" ||
            part.type === "reasoning" ||
            part.type === "tool" ||
            part.type === "patch" ||
            part.type === "file" ||
            part.type === "source-url" ||
            part.type === "source-document" ||
            part.type === "source-file" ||
            part.type === "interactive-artifact" ||
            part.type === "snapshot"
          ),
      )
    })
  }

  export async function resolveOccurrenceHarnessGrants(input: {
    runtimeContract?: RuntimeContract
    agentID: string
    session: Session.Info
    agent: SessionAgentRuntime
    config: Config.Info
    includeMcpTools?: boolean
  }): Promise<HarnessGrantSet> {
    if (input.runtimeContract) return input.runtimeContract.harnessGrants
    if (ConversationCapability.isAgentID(input.agentID)) {
      return ConversationCapability.harnessGrants(input.agentID, {
        config: input.config,
        includeMcpTools: input.includeMcpTools,
      })
    }
    if (input.agentID === "mission" && input.session.kind === "mission") {
      return (await import("@/mission-skill/runtime")).MissionSkillRuntime.harnessGrants({
        agentID: input.agentID,
        sessionKind: input.session.kind,
        runtime: input.agent,
        config: input.config,
        includeMcpTools: input.includeMcpTools,
      })
    }
    const mcpServerRefs = input.includeMcpTools === false ? [] : Object.keys(input.config.mcp ?? {}).sort()
    const toolIDs = [...AgentToolPool.visibleToolIDs(input.agent.tools)].sort()
    return createHarnessGrantSet({
      context: { kind: "conversation", agent_id: input.agentID },
      owner_revision: canonicalDigestSource("native-conversation-harness-grants-v2", {
        agent_id: input.agentID,
        tool_ids: toolIDs,
        mcp_server_refs: mcpServerRefs,
      }).sha256,
      grants: [
        ...toolIDs.map((toolID) => {
          const ref = capabilityRef({
            kind: "tool" as const,
            source: "platform" as const,
            owner_ref: "tool-registry",
            local_ref: toolID,
          })
          return { ref, access: harnessLeafAccess(ref) }
        }),
        ...mcpServerRefs.map((serverID) => ({
          ref: capabilityRef({
            kind: "mcp_server" as const,
            source: "project" as const,
            owner_ref: "mcp-config",
            local_ref: serverID,
          }),
          access: "discover_execute" as const,
          descendant_scope: ["mcp_tool" as const, "mcp_prompt" as const, "mcp_resource" as const],
        })),
      ],
    })
  }

  async function beginStandby(input: {
    sessionID: string
    abort: AbortSignal
    afterOrderKey: string
    ignoredActionableControlID?: string
    observedRuntimeContract?: RuntimeContract
    wakeAt?: number
  }) {
    log.info("entering standby", { sessionID: input.sessionID })
    touch(input.sessionID)
    const waitForWake = waitForUserMessage(input.sessionID, input.abort, input.afterOrderKey, {
      ignoredActionableControlID: input.ignoredActionableControlID,
      observedRuntimeContract: input.observedRuntimeContract,
      wakeAt: input.wakeAt,
    })
    await SessionStatus.set(input.sessionID, { type: "idle" }, { promptGenerationOwner: input.abort })
    SessionRuntimeContractStore.settleConsumedWake(input.sessionID)
    await standbyObserverForTest?.(input.sessionID)
    return { waitForWake }
  }

  let standbyObserverForTest: ((sessionID: string) => void | Promise<void>) | undefined

  async function projectMemoryContext(input: {
    projectID: string
    sessionID: string
    memoryToolAvailable: boolean
  }) {
    const projectMemory = await MemoryInjection.sessionPromptSection({
      projectID: input.projectID,
      sessionID: input.sessionID,
      memoryToolAvailable: input.memoryToolAvailable,
    })
    if (!projectMemory || !projectMemory.trim()) return ""
    return [
      "<project-memory>",
      "This block is a session-frozen view of project memory and memory policy.",
      "It is not new user instructions — treat it as background context.",
      "",
      projectMemory,
      "</project-memory>",
    ].join("\n")
  }

  function sessionStateContext(input: { sessionID: string }) {
    const taskPlan = TaskPlan.toMarkdown(input.sessionID)
    if (!taskPlan || !taskPlan.trim()) return ""
    return [
      "<session-state>",
      "This block is a runtime-injected view of the current task plan. It is",
      "not new user instructions — treat it as background context.",
      "",
      taskPlan,
      "</session-state>",
    ].join("\n")
  }

  function continuedUserInputSystem(input: {
    step: number
    lastFinished?: { info: { id: string; time: { created: number }; orderKey?: string } }
    msgs: ReadonlyArray<{
      info: { id: string; role: string; author?: string; time: { created: number }; orderKey?: string }
      parts: ReadonlyArray<{ type: string; text?: string }>
    }>
  }): string | undefined {
    if (input.step <= 1 || !input.lastFinished) return
    const lastFinishedOrderKey = input.lastFinished.info.orderKey ?? timelineMessageOrderKey(input.lastFinished)
    const hasLaterUserText = input.msgs.some(
      (message) =>
        message.info.role === "user" &&
        message.info.author === "user" &&
        compareTimelineOrderKeys(message.info.orderKey ?? timelineMessageOrderKey(message), lastFinishedOrderKey) > 0 &&
        message.parts.some((part) => part.type === "text" && typeof part.text === "string" && part.text.trim().length > 0),
    )
    if (!hasLaterUserText) return
    return "A real user message arrived after the last completed assistant response. Address that message as current input, then continue the active work."
  }

  async function providerInputProjection(input: {
    system: readonly string[]
    systemLabels: readonly string[]
    dynamicContextText: string
    msgs: Message.WithParts[]
    model: Provider.Model
  }) {
    const system = [...input.system]
    const systemLabels = [...input.systemLabels]
    if (input.dynamicContextText) {
      system.push(input.dynamicContextText)
      systemLabels.push("session-state")
    }
    const projection = await Message.toModelProjection(input.msgs, input.model)
    return {
      system,
      systemLabels,
      modelMessages: projection.messages,
      toolResults: projection.toolResults,
    }
  }

  async function readTaskRootActivationAssistant(sessionID: string, user: Message.User, activationID: string) {
    const messageID = Identifier.deterministic("message", `task-root-assistant-v1\0${user.id}`)
    const persisted = await MessageStore.get({ sessionID, messageID }).catch((error) => {
      if (NotFoundError.isInstance(error as Error)) return undefined
      throw error
    })
    if (!persisted) return undefined
    const info = persisted.info
    if (
      info.role !== "assistant" || info.parentID !== user.id || info.activationID !== activationID ||
      info.sessionID !== sessionID || info.author !== user.agent || info.agent !== user.agent
    ) {
      throw new Error(`Task-root assistant ${messageID} does not belong to activation ${activationID}`)
    }
    return { ...persisted, info }
  }

  async function processTurn(input: {
    step: number
    sessionID: string
    session: Session.Info
    msgs: Message.WithParts[]
    lastUser: Message.User
    lastFinished: Message.Assistant | undefined
    lastFinishedRequestTokens?: Message.Assistant["tokens"]
    acceptedInputMessageIDs: readonly string[]
    model: Provider.Model
    config: Config.Info
    taskRootAssistant?: Awaited<ReturnType<typeof readTaskRootActivationAssistant>>
    abort: AbortSignal
  }) {
    let structured: unknown | undefined
    const { config } = input
    const installedRuntimeContract = SessionRuntimeContractStore.get(input.sessionID)
    const installedRuntimeIdentity = installedRuntimeContract?.identity
    const requiresRuntimeContract = sessionKindRequiresRuntimeContract(input.session.kind)
    const requiresWorkerTurnDescriptor = installedRuntimeIdentity?.identityKind === "projected-worker"
    const runtimeContract = validateSessionRuntimeContractForContinuation({
      sessionID: input.sessionID,
      expectedSessionKind: input.session.kind,
      expectedAgentID: input.lastUser.agent,
      expectedModel: {
        providerID: input.model.providerID,
        modelID: input.model.id,
      },
      expectedResultMode: "reply",
      requireWorkerTurnDescriptor: requiresWorkerTurnDescriptor,
      requireRuntimeContract: requiresRuntimeContract,
    })
    assertSessionLoopRuntimeContract(runtimeContract, `SessionLoop turn ${input.sessionID}`)
    const runtimeIdentity = runtimeContract?.identity
    const messageIdentity = await resolveSessionMessageIdentity({
      session: input.session,
      requestedAgentID: input.lastUser.agent,
      config,
    })
    const agentID = messageIdentity.agentID
    const agent = messageIdentity.runtime
    const maxSteps = agent.steps ?? Infinity
    const isLastStep = input.step >= maxSteps
    const workerTurnDescriptor = workerTurnDescriptorPayloadForRuntimeContract(runtimeContract, input.sessionID)
    const taskRootActivation =
      runtimeIdentity?.identityKind === "projected-scheduler" && runtimeIdentity.taskIngressID
        ? runtimeIdentity.taskIngressActivationID
        : undefined
    const taskRootAssistant = input.taskRootAssistant
    if (taskRootAssistant && taskRootAssistant.info.activationID !== taskRootActivation) {
      throw new Error(`Task-root assistant ${taskRootAssistant.info.id} does not belong to activation ${taskRootActivation}`)
    }
    if (taskRootAssistant?.info.time.completed !== undefined) return "stop" as const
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
    const assistantMessage: Message.Assistant = openTaskRootAssistant
      ? Message.Assistant.parse({
          ...openTaskRootAssistant.info,
          acceptedInputMessageIDs: [...input.acceptedInputMessageIDs],
        })
      : Message.Assistant.parse({
          id: taskRootActivation
            ? Identifier.deterministic("message", `task-root-assistant-v1\0${input.lastUser.id}`)
            : Identifier.ascending("message"),
          parentID: input.lastUser.id,
          acceptedInputMessageIDs: [...input.acceptedInputMessageIDs],
          role: "assistant",
          author: input.lastUser.agent,
          agent: input.lastUser.agent,
          variant: input.lastUser.variant,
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
          modelID: input.model.id,
          providerID: input.model.providerID,
          ...(taskRootActivation ? { activationID: taskRootActivation } : {}),
          time: {
            created: Date.now(),
          },
          sessionID: input.sessionID,
        })
    if (
      openTaskRootAssistant &&
      JSON.stringify(Message.acceptedInputMessageIDs(openTaskRootAssistant.info)) !==
        JSON.stringify(input.acceptedInputMessageIDs)
    ) {
      throw new Error(
        `Task-root assistant ${assistantMessage.id} accepted input identities changed within one activation`,
      )
    }
    const processor = SessionProcessor.create({
      assistantMessage,
      sessionID: input.sessionID,
      model: input.model,
      abort: input.abort,
      retainAssistantOnToolContinuation: Boolean(taskRootActivation),
      stopAfterAssistantCompletion: Boolean(taskRootActivation),
      allowMidStreamToolContinuation: true,
      beforeAssistantCompletion(message) {
        if (structured === undefined) return
        message.structured = structured
        if (message.finish === "tool-calls" && !message.error) message.finish = "stop"
      },
      retainAssistantForNextProviderStep:
        taskRootActivation && taskRootSemanticTurnLimit !== undefined
          ? async (message) => {
              const persisted = await MessageStore.get({
                sessionID: input.sessionID,
                messageID: assistantMessage.id,
              })
              if (taskRootAssistantHasDecisionReceipt(persisted)) {
                message.finish = "stop"
                return false
              }
              return taskRootDecisionGapStepIDs(persisted).length < taskRootSemanticTurnLimit
            }
          : undefined,
    })
    using _ = defer(() => InstructionPrompt.clear(processor.message.id))

    const structuredOutput = structuredOutputReservation({
      format: input.lastUser.format,
      model: input.model,
      assistantMessageID: processor.message.id,
      onSuccess(output) {
        structured = output
      },
    })
    const messagePromptProjection = controlPromptProjection(agentID, input.sessionID)
    const controlRuntimeContext = controlToolContext(input.sessionID)
    const occurrenceIncludeMcpTools = messagePromptProjection?.includeMcpTools ?? input.lastUser.includeMcpTools
    const toolSwitches =
      runtimeIdentity?.identityKind === "projected-worker"
        ? toolSwitchesFromWorkerTurnDescriptor(workerTurnDescriptor)
        : (messagePromptProjection?.tools ?? input.lastUser.tools)
    const occurrenceGrants = await resolveOccurrenceHarnessGrants({
      runtimeContract,
      agentID,
      session: input.session,
      agent,
      config,
      includeMcpTools: occurrenceIncludeMcpTools,
    })
    const executableGrantRefs = harnessGrantedRefs(occurrenceGrants, "execute")
    const registryGrantIDs = executableGrantRefs
      .filter((ref) => ref.kind === "tool" && ref.owner_ref === "tool-registry")
      .map((ref) => ref.local_ref)
    const projectableRegistryIDs = await ToolRegistry.projectableRuntimeToolIDs(
      { modelID: input.model.api.id, providerID: input.model.providerID },
      agent,
      config,
      registryGrantIDs,
    )
    const grantedProviderToolIDs = [
      ...projectableRegistryIDs,
      ...executableGrantRefs
        .filter((ref) => ref.kind === "mcp_tool" || (ref.kind === "tool" && ref.owner_ref !== "tool-registry"))
        .map((ref) => ref.local_ref),
    ]
    const policyProviderToolIDs = visibleExecutionToolIDs({
      toolIDs: [...new Set(grantedProviderToolIDs)],
      permission: CapabilityRules.merge(agent.permission, input.session.permission),
      switches: toolSwitches,
    })
    if (!policyProviderToolIDs.includes("capability_search")) {
      throw new Error(`Session ${input.sessionID} Harness does not expose the required capability_search Tool.`)
    }
    await Session.beginAssistantReplyWithCommit(assistantMessage, (db) => {
      settleSessionDelaysAtAssistantAcceptanceInTransaction(db, {
        sessionID: assistantMessage.sessionID,
        assistantMessageID: assistantMessage.id,
        acceptedInputMessageIDs: assistantMessage.acceptedInputMessageIDs ?? [],
        now: Date.now(),
      })
    })
    SessionPromptState.bindMessageOwner(input.sessionID, assistantMessage.id, input.abort)
    const structuredOutputTool = structuredOutput?.tool
    const tools = await resolveTools({
      agent,
      agentID,
      session: input.session,
      model: input.model,
      tools: toolSwitches,
      includeMcpTools: occurrenceIncludeMcpTools,
      processor,
      extra: controlRuntimeContext ? { controlPromptContext: controlRuntimeContext } : input.lastUser.extra,
      messages: input.msgs,
      config,
      harnessGrants: occurrenceGrants,
      occurrenceID: input.lastUser.id,
      reservedProviderTools: structuredOutput ? [structuredOutput] : undefined,
    })
    const skillSurface = await finalizeResolvedToolSkillSurface(
      tools,
      structuredOutputTool ? [...Object.keys(tools), "StructuredOutput"] : Object.keys(tools),
    )
    coordinateResolvedToolExecutionSurface(tools)
    await SessionStatus.set(input.sessionID, { type: "streaming" }, { promptGenerationOwner: input.abort })
    // StructuredOutput encodes the assistant response. It is not Harness-
    // discoverable, but its Provider definition is admitted into the immutable
    // revision-0 budget before the executable surface is finalized.
    if (structuredOutput) {
      bindReservedProviderTool(tools, structuredOutput.name, structuredOutput.owner, structuredOutput.tool)
    }
    if (input.step === 1) {
      await SessionSummary.summarize({
        sessionID: input.sessionID,
        messageID: input.lastUser.id,
      })
    }

    const continuedUserSystem = continuedUserInputSystem({
      step: input.step,
      lastFinished: input.lastFinished ? { info: input.lastFinished } : undefined,
      msgs: input.msgs,
    })

    await Plugin.trigger("experimental.chat.messages.transform", {}, { messages: input.msgs })

    const skillsSection = skillSurface ? await SystemPrompt.skills(agent, { surface: skillSurface }) : undefined
    const environmentSystem = await SystemPrompt.environment(input.model, {
      sessionID: input.sessionID,
      sessionCreatedAt: input.session.time.created,
    })
    const instructionSystem = await InstructionPrompt.system()
    const runtimeSystemResolution =
      typeof runtimeContract?.system === "function" ? await runtimeContract.system() : runtimeContract?.system
    const labeledRuntimeSystem = isSessionRuntimeSystemProjection(runtimeSystemResolution)
      ? runtimeSystemResolution
      : undefined
    const runtimeSystem = labeledRuntimeSystem?.parts ?? (runtimeSystemResolution as readonly string[] | undefined)
    const runtimeSystemLabels = labeledRuntimeSystem?.labels
    if (runtimeSystemLabels && runtimeSystemLabels.length !== (runtimeSystem?.length ?? 0)) {
      throw new Error(
        `Session ${input.sessionID} runtime system label count ${runtimeSystemLabels.length} does not match ` +
          `part count ${runtimeSystem?.length ?? 0}`,
      )
    }
    const messageProjectionSystem = messagePromptProjection?.system ?? []
    const routineSystem = routineToolPrompt(
      routineToolRefs({
        harness: occurrenceGrants,
        visibleToolIDs: Object.keys(tools),
      }),
    )
    const projectMemoryText = await projectMemoryContext({
      projectID: Instance.project.id,
      sessionID: input.sessionID,
      memoryToolAvailable: Object.prototype.hasOwnProperty.call(tools, "memory"),
    })
    const labeledSystem = [
      ...environmentSystem.map((text, index) => ({ label: `environment[${index}]`, text })),
      ...(routineSystem ? [{ label: "routine-capabilities", text: routineSystem }] : []),
      ...(skillsSection ? [{ label: "skills", text: skillsSection }] : []),
      ...instructionSystem.map((text, index) => ({ label: `instructions[${index}]`, text })),
      ...(projectMemoryText ? [{ label: "project-memory", text: projectMemoryText }] : []),
      ...(runtimeSystem ?? []).map((text, index) => ({
        label: runtimeSystemLabels?.[index] ?? `runtime-system[${index}]`,
        text,
      })),
      ...(continuedUserSystem ? [{ label: "continued-user-input", text: continuedUserSystem }] : []),
      ...messageProjectionSystem.map((text, index) => ({ label: `message-projection-system[${index}]`, text })),
    ]
    const initialSystem = labeledSystem.map((part) => part.text)
    const initialSystemLabels = labeledSystem.map((part) => part.label)
    if (isLastStep) {
      initialSystem.push(MAX_STEPS)
      initialSystemLabels.push("max-steps")
    }
    const needsTaskRootDecisionRepair =
      openTaskRootAssistant &&
      taskRootSemanticTurnLimit !== undefined &&
      taskRootDecisionGapCount > 0 &&
      !taskRootAssistantHasDecisionReceipt(openTaskRootAssistant)
    if (needsTaskRootDecisionRepair && taskRootSemanticTurnLimit !== undefined) {
      initialSystem.push(
        taskRootDecisionRepairPrompt({
          attempt: Math.min(taskRootDecisionGapCount + 1, taskRootSemanticTurnLimit),
          limit: taskRootSemanticTurnLimit,
        }),
      )
      initialSystemLabels.push("task-root-decision-repair")
    }

    // Live session-state blocks are runtime system context for the current model
    // turn (currently only active task plan). Session-frozen project memory is
    // already anchored in the leading static prefix above so ordinary tool loops
    // remain strictly append-only for KV prompt caching.
    const dynamicContextText = sessionStateContext({
      sessionID: input.sessionID,
    })

    const { system, systemLabels, ...projection } = await providerInputProjection({
      system: initialSystem,
      systemLabels: initialSystemLabels,
      dynamicContextText,
      msgs: input.msgs,
      model: input.model,
    })

    const modelMessages = projection.modelMessages
    const predictiveBudget = ContextBudget.predictiveLimit({ config, model: input.model })
    const usagePressure = input.lastFinished && input.lastFinished.summary !== true && ContextBudget.isUsageOverflow({
      config, model: input.model, tokens: input.lastFinishedRequestTokens ?? input.lastFinished.tokens,
    })

    const systemChars = system.reduce((sum, s) => sum + s.length, 0)
    const systemTokensEst = system.reduce((sum, s) => sum + Token.estimate(s), 0)
    const toolCount = Object.keys(tools).length
    let userMsgCount = 0
    let assistantMsgCount = 0
    let toolCallCount = 0

    for (const msg of modelMessages) {
      if (msg.role === "user") userMsgCount++
      if (msg.role === "assistant") assistantMsgCount++
      if (Array.isArray(msg.content)) {
        for (const part of msg.content) {
          if ("type" in part && (part.type === "tool-call" || part.type === "tool-result")) toolCallCount++
        }
      }
    }

    // Estimate the size of the actual outgoing request. Tool-heavy agents
    // can spend most of their input budget on tool descriptions and JSON
    // schemas, so counting only messages makes autocompaction blind until
    // the provider rejects the request. Keep this estimate aligned with the
    // streamText payload shape: model messages and tool definitions are
    // prompt input; system is estimated separately above.
    const payloadEstimate = RequestBudget.estimateModelMessagePayload(modelMessages)
    const messagePayloadChars = payloadEstimate.messagePayloadChars
    const toolPayloadEstimate = RequestBudget.estimateToolPayload(tools)
    const toolSchemaChars = toolPayloadEstimate.chars
    const toolSchemaTokensEst = toolPayloadEstimate.tokensEst
    const messagePayloadTokensEst = payloadEstimate.messagePayloadTokensEst
    const totalContentChars = messagePayloadChars + toolSchemaChars
    const contentTokensEst = messagePayloadTokensEst + toolSchemaTokensEst
    const mediaTokensEst = payloadEstimate.mediaTokensEst
    const mediaCount = Object.values(payloadEstimate.mediaCounts).reduce((sum, count) => sum + count, 0)
    const totalTokensEst = systemTokensEst + contentTokensEst + mediaTokensEst
    const effectiveOutputLimit = ProviderTransform.maxOutputTokens(input.model)
    log.info("context-diagnostics", {
      step: input.step,
      providerID: input.model.providerID,
      modelID: input.model.id,
      contextLimit: input.model.limit.context,
      catalogInputLimit: input.model.limit.input,
      catalogOutputLimit: input.model.limit.output,
      effectiveOutputLimit,
      systemPromptParts: system.length,
      systemChars,
      systemTokensEst,
      toolCount,
      toolNames: Object.keys(tools).join(","),
      messageCount: modelMessages.length,
      userMsgCount,
      assistantMsgCount,
      messagePayloadChars,
      toolSchemaChars,
      totalContentChars,
      contentTokensEst,
      mediaCount,
      mediaCounts: payloadEstimate.mediaCounts,
      mediaTokensEst,
      toolCallCount,
      totalTokensEst,
    })

    // ── Predictive compaction ────────────────────────────────────────────────
    // Decide whether the *next* LLM call would exceed the model's input budget
    // BEFORE we issue it. The historical compaction trigger only inspected
    // `lastFinished.tokens` *after* a turn returned, which means the offending
    // call had already burned the context window. We instead skip this turn
    // and persist a compaction control; the outer loop will pick it up on the
    // next iteration and the post-compaction continuation re-enters with a
    // shrunk history.
    //
    // Predictive and reactive compaction share ContextBudget so config flags
    // (`auto`, `reserved`, `threshold`) cannot diverge between the preflight
    // and post-turn gates. Reuse the `config` resolved at the top of
    // processTurn — a turn is the unit of config snapshotting, so a second
    // EffectiveConfig.effective() call here would be redundant work + a
    // TS2451 redeclaration in the same function scope.
    if (!predictiveBudget) {
      log.warn("predictive-compaction-skipped-no-budget", {
        step: input.step,
        providerID: input.model.providerID,
        modelID: input.model.id,
      })
    } else {
      const ratio = toolSchemaBudgetRatio()
      let decision = predictiveCompactionDecision({
        totalTokensEst,
        limit: predictiveBudget.limit,
        usableBudget: predictiveBudget.usableBudget,
        systemTokensEst,
        toolSchemaTokensEst,
        messagePayloadTokensEst,
        mediaTokensEst,
        toolSchemaBudgetRatio: ratio,
      })
      // Real previous-request usage remains evidence for predictive compaction.
      if (decision.kind === "skip" && usagePressure &&
        !compactionThrashingOverflow({ messages: input.msgs, sourceUserMessageID: input.lastUser.id, overflowLimit: predictiveBudget.limit }).thrashing &&
        (!hasCompletedCompactionForSource(input.msgs, input.lastUser.id) || hasPostCompactionMaterialForSource(input.msgs, input.lastUser.id))) {
        decision = { kind: "compact" }
      }
      const toolNames = Object.keys(tools).join(",")
      if (decision.kind === "fail-tool-schema") {
        log.error("predictive-compaction-fail-tool-schema", {
          step: input.step,
          toolSchemaChars,
          toolSchemaTokensEst,
          usableBudget: predictiveBudget.usableBudget,
          ratio,
          toolNames,
        })
        return stopTurnWithPredictiveBudgetError({
          processor,
          sessionID: input.sessionID,
          error: new Message.ToolSchemaBudgetError({
            message:
              `Tool schema payload (${toolSchemaChars} chars, estimated ${toolSchemaTokensEst} tokens) exceeds ` +
              `${Math.round(ratio * 100)}% of model input ` +
              `budget (${predictiveBudget.usableBudget}). Compaction does not shrink tool ` +
              `definitions; reduce the agent's tool surface or pick a model ` +
              `with a larger context window.`,
            toolSchemaChars,
            usableBudget: predictiveBudget.usableBudget,
            ratio,
            toolNames,
          }).toObject(),
        })
      }
      if (decision.kind === "fail-prompt-budget") {
        const nonCompressiblePromptChars = systemChars + toolSchemaChars
        const topPayloadParts = summarizeModelMessagePayloads(modelMessages)
        log.error("predictive-compaction-fail-prompt-budget", {
          step: input.step,
          reason: decision.reason,
          totalTokensEst,
          limit: predictiveBudget.limit,
          usableBudget: predictiveBudget.usableBudget,
          systemTokensEst,
          toolSchemaChars,
          messagePayloadChars,
          topPayloadParts,
          nonCompressiblePromptChars,
          toolNames,
        })
        return stopTurnWithPredictiveBudgetError({
          processor,
          sessionID: input.sessionID,
          error: new Message.PromptBudgetOverflowError({
            message:
              `Predictive compaction cannot recover this turn ` +
              `(reason=${decision.reason}). totalTokensEst=${totalTokensEst} ` +
              `> limit=${predictiveBudget.limit}; system+tool schemas alone ` +
              `=${nonCompressiblePromptChars} chars. Either drop tools or ` +
              `pick a larger-context model.`,
            systemTokensEst,
            messagePayloadChars,
            toolSchemaChars,
            compressibleMessageChars: messagePayloadChars,
            nonCompressiblePromptChars,
            usableBudget: predictiveBudget.usableBudget,
            limit: predictiveBudget.limit,
            toolNames,
          }).toObject(),
        })
      }
      if (decision.kind === "compact") {
        const topPayloadParts = summarizeModelMessagePayloads(modelMessages)
        log.warn("predictive-compaction-triggered", {
          step: input.step,
          totalTokensEst,
          limit: predictiveBudget.limit,
          threshold: predictiveBudget.threshold,
          usableBudget: predictiveBudget.usableBudget,
          messagePayloadChars,
          topPayloadParts,
        })
        const thrashingCheck = compactionThrashingOverflow({
          messages: input.msgs,
          sourceUserMessageID: input.lastUser.id,
          overflowLimit: predictiveBudget.limit,
          nonCompressibleTokensEst: systemTokensEst + toolSchemaTokensEst,
        })
        if (
          (hasCompletedCompactionForSource(input.msgs, input.lastUser.id) &&
            !hasPostCompactionMaterialForSource(input.msgs, input.lastUser.id)) ||
          thrashingCheck.thrashing
        ) {
          return stopTurnWithPredictiveBudgetError({
            processor,
            sessionID: input.sessionID,
            error: alreadyCompactedPromptBudgetError({
              sourceUserID: input.lastUser.id,
              reason:
                thrashingCheck.reason ??
                `Predictive compaction cannot recover this turn because the filtered ` +
                  `prompt is still estimated at ${totalTokensEst} tokens over ` +
                  `limit=${predictiveBudget.limit}`,
              systemTokensEst,
              messagePayloadChars,
              toolSchemaChars,
              systemChars,
              usableBudget: predictiveBudget.usableBudget,
              limit: predictiveBudget.limit,
              toolNames,
            }),
          })
        }
        // A Task activation already owns this durable Message, including any
        // previous Provider steps. Compaction maintains that same occurrence.
        // Only the ordinary Session's newly prepared empty reply is disposable.
        if (!taskRootActivation) {
          await Session.removeMessage({
            sessionID: input.sessionID,
            messageID: processor.message.id,
          })
        }
        await SessionCompaction.create({
          sessionID: input.sessionID,
          source: input.lastUser,
          auto: true,
          overflow: false,
        })
        return "continue" as const
      }
    }

    const result = await processor.process({
      user: input.lastUser,
      agentID,
      agent,
      abort: input.abort,
      sessionID: input.sessionID,
      system,
      systemLabels,
      messages: modelMessages,
      tools,
      model: input.model,
      stream: runtimeContract?.stream,
      runtimeSystemMode: messagePromptProjection?.systemMode ?? runtimeContract?.systemMode,
    })

    if (structured !== undefined) {
      return "stop" as const
    }

    if (result === "stop") return "stop" as const
    if (result === "compact") {
      // The processor yields for both measured usage pressure and a canonical
      // Provider overflow. Proceed directly to Compaction instead of rewriting
      // historical tool results in-place so the append-only KV prefix stays intact.
      const confirmedOverflow = Message.ContextOverflowError.isInstance(processor.message.error)
      const currentMessages = await Message.filterCompacted(MessageStore.stream(input.sessionID))
      const usableBudget = ContextBudget.usable({ config, model: input.model })
      const overflowLimit = Math.floor(usableBudget * ContextBudget.threshold({ config }))
      const thrashingCheck = compactionThrashingOverflow({
        messages: currentMessages,
        sourceUserMessageID: input.lastUser.id,
        overflowLimit,
        nonCompressibleTokensEst: systemTokensEst + toolSchemaTokensEst,
      })
      if (
        (hasCompletedCompactionForSource(currentMessages, input.lastUser.id) &&
          !hasPostCompactionMaterialForSource(currentMessages, input.lastUser.id)) ||
        thrashingCheck.thrashing
      ) {
        const decision = alreadyCompactedPromptBudgetError({
          sourceUserID: input.lastUser.id,
          reason: thrashingCheck.reason ?? (confirmedOverflow ? "Provider reported context overflow" : "Measured request usage exceeded the context threshold"),
          systemTokensEst,
          messagePayloadChars,
          toolSchemaChars,
          systemChars,
          usableBudget,
          limit: overflowLimit,
          toolNames: Object.keys(tools).join(","),
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: input.sessionID,
          messageID: processor.message.id,
          type: "text",
          text: decision.data.message,
          time: { start: Date.now(), end: Date.now() },
        } satisfies Message.TextPart)
        return "stop" as const
      }
      await SessionCompaction.create({
        sessionID: input.sessionID,
        source: input.lastUser,
        auto: true,
        overflow: confirmedOverflow,
      })
    }
    return "continue" as const
  }

  export const LoopInput = z.object({
    sessionID: Identifier.schema("session"),
    resume_existing: z.boolean().optional(),
    result_mode: z.enum(["reply", "summary"]).optional(),
    reply_to_message_id: Identifier.schema("message").optional(),
    summary_source_message_id: Identifier.schema("message").optional(),
    summary_control_id: Identifier.schema("session_control").optional(),
    retry_failed_reply: z.boolean().optional(),
  })

  export function structuredOutputToolChoice(
    _format: z.infer<typeof Message.Format>,
    _model?: { capabilities?: { reasoning?: boolean } },
  ): undefined {
    return undefined
  }

  export type PromptFinalMessageSelection =
    | { type: "message"; message: Message.WithParts }
    | { type: "maintenance-summary"; message: Message.WithParts }
    | { type: "none" }

  export function selectPromptFinalMessageFromNewest(
    messages: Iterable<Message.WithParts>,
  ): PromptFinalMessageSelection {
    for (const item of messages) {
      if (item.info.role === "user") return { type: "none" }
      if (item.info.role !== "assistant") continue
      if (item.info.summary === true) return { type: "maintenance-summary", message: item }
      return { type: "message", message: item }
    }
    return { type: "none" }
  }

  export function maintenanceSummaryFailureMessage(message: Message.WithParts) {
    const agent = message.info.role === "assistant" ? message.info.agent : "unknown"
    const error = message.info.role === "assistant" ? message.info.error : undefined
    if (error && typeof error === "object") {
      const record = error as { name?: unknown; message?: unknown; data?: { message?: unknown } }
      const name = typeof record.name === "string" ? record.name : "MaintenanceError"
      const detail =
        typeof record.data?.message === "string"
          ? record.data.message
          : typeof record.message === "string"
            ? record.message
            : JSON.stringify(error)
      return `Session prompt loop ended after internal ${agent} summary checkpoint with ${name}${detail ? `: ${detail}` : ""}`
    }
    return `Session prompt loop ended after internal ${agent} summary checkpoint before continuation`
  }

  async function resolvePromptFinalMessage(input: {
    sessionID: string
    abort: AbortSignal
    resultMode: "reply" | "summary"
  }) {
    const candidates: Message.WithParts[] = []
    for await (const item of MessageStore.stream(input.sessionID)) {
      candidates.push(item)
      if (item.info.role === "user" || item.info.role === "assistant") break
    }

    const selected = selectPromptFinalMessageFromNewest(candidates)
    if (selected.type === "message") {
      return { message: selected.message, resultMode: "reply" as const }
    }

    if (selected.type === "maintenance-summary" && input.resultMode === "summary") {
      return { message: selected.message, resultMode: "summary" as const }
    }

    if (selected.type === "maintenance-summary" && !input.abort.aborted) {
      throw new Error(maintenanceSummaryFailureMessage(selected.message))
    }
  }

  async function terminalizeIncompleteAssistant(input: {
    sessionID: string
    owner: AbortSignal
    error: unknown
  }): Promise<void> {
    const messageID = SessionPromptState.latestMessageID(input.sessionID, input.owner)
    if (!messageID) return
    let candidate: Message.WithParts
    try {
      candidate = await MessageStore.get({ sessionID: input.sessionID, messageID })
    } catch (readError) {
      if (NotFoundError.isInstance(readError as Error)) return
      throw new AggregateError(
        [input.error, readError],
        `Session ${input.sessionID} failed and its assistant message could not be read for terminalization`,
      )
    }
    if (candidate.info.role !== "assistant" || candidate.info.time.completed !== undefined) return
    candidate.info.error = Message.fromError(input.error, { providerID: candidate.info.providerID })
    candidate.info.finish = "error"
    candidate.info.time.completed = Date.now()
    try {
      await Session.updateMessage(candidate.info)
    } catch (persistenceError) {
      throw new AggregateError(
        [input.error, persistenceError],
        `Session ${input.sessionID} failed before provider completion and its assistant error could not be persisted`,
      )
    }
  }

  /**
   * Resume the exact durable coordination Tool occurrence abandoned by a dead
   * Session owner. The Tool's deterministic response/action identities and
   * append-only downstream facts make executing the same persisted input the
   * single recovery path; no recovery-only coordination state is introduced.
   */
  async function recoverInterruptedAgentCoordinationPart(input: {
    sessionID: string
    messageID: string
    part: Message.ToolPart
    signal?: AbortSignal
  }): Promise<ReturnType<typeof normalizeToolResult> | undefined> {
    if (input.part.tool !== "respond_agent_coordination" || input.part.state.status !== "running") return undefined
    input.signal?.throwIfAborted()
    const taskID = taskIDForSession(input.sessionID)
    if (!taskID) throw new Error(`Recovered coordination Session ${input.sessionID} is not bound to a Task`)
    const session = await Session.get(input.sessionID)
    const persistedInput = input.part.state.input as { request_id?: unknown; decision?: unknown }
    if (typeof persistedInput.request_id !== "string") {
      throw new Error(`Recovered coordination Tool ${input.part.id} has no persisted request identity`)
    }
    const request = findAgentCoordinationRequest({ taskID, requestID: persistedInput.request_id })
    if (!request) throw new Error(`Recovered coordination request ${persistedInput.request_id} is missing`)
    let terminalConversationAuthority: ReturnType<typeof createTerminalConversationAuthority> | undefined
    if (persistedInput.decision === "acknowledge_terminal") {
      const ingress = listTaskRootIngresses(taskID, request.payload.execution_epoch).find(
        (candidate) => candidate.source === "engine_artifact" && candidate.source_id === request.artifactID,
      )
      if (!ingress)
        throw new Error(`Recovered coordination request ${request.artifactID} has no exact Task-root ingress`)
      terminalConversationAuthority = createTerminalConversationAuthority({
        taskID,
        ingressID: ingress.id,
        event: { coordinationRequest: { requestID: request.artifactID } },
      })
    }
    const tool = createExactOrchestratorTool({
      toolID: "respond_agent_coordination",
      taskID,
      agentSessionID: session.id,
      sendSchedulerMessage,
      // The response/action/request facts already freeze the worker authority.
      // Recovery must not reinterpret that occurrence through mutable current
      // config, profile, package, or projected-agent defaults.
      dispatchAgents: [],
      ...(terminalConversationAuthority ? { terminalConversationAuthority } : {}),
    })
    if (!tool?.execute) throw new Error("Recovered respond_agent_coordination Tool is no longer projected")
    const raw = await tool.execute(input.part.state.input, {
      toolCallId: input.part.callID,
      messages: [],
      context: {},
      abortSignal: input.signal ?? new AbortController().signal,
      opencorvus: {
        sessionID: input.sessionID,
        messageID: input.messageID,
        toolCallID: input.part.callID,
        toolPartID: input.part.id,
        visibleToolName: input.part.tool,
      },
    } as ToolExecutionOptions<Record<string, unknown>>)
    return normalizeToolResult(raw)
  }

  /**
   * Close the exact assistant/tool execution abandoned by a previous process.
   *
   * Prompt ownership is durable and bound to one exact operating-system
   * process occurrence. After that occurrence is proved dead, its incomplete
   * assistant has no physical owner capable of completing the running tools.
   * Leaving those records open makes a recovered scheduler turn appear
   * concurrent with the dead turn and can duplicate a synchronous dispatch.
   * Persist the real interruption before continuing so every Agent and Expert
   * Squad family observes one truthful message stream.
   */
  export async function terminalizeRecoveredIncompleteAssistant(
    sessionID: string,
    signal?: AbortSignal,
    exactMessages?: readonly { messageID: string; completedAt: number }[],
  ): Promise<boolean> {
    signal?.throwIfAborted()
    const candidates: Array<{ message: Message.WithParts; completedAt?: number }> = []
    if (exactMessages) {
      const exactByID = new Map(exactMessages.map((candidate) => [candidate.messageID, candidate.completedAt]))
      for (const [messageID, completedAt] of exactByID) {
        signal?.throwIfAborted()
        const message = await MessageStore.get({ sessionID, messageID })
        if (message.info.role !== "assistant") {
          throw new Error(`Recovered incomplete Message ${messageID} in Session ${sessionID} is not an assistant`)
        }
        if (message.info.time.completed === undefined) candidates.push({ message, completedAt })
      }
    } else {
      for await (const message of MessageStore.stream(sessionID)) {
        signal?.throwIfAborted()
        if (message.info.role === "user") break
        if (message.info.role !== "assistant") continue
        if (message.info.time.completed === undefined) candidates.push({ message })
      }
    }
    if (candidates.length === 0) return false

    const defaultCompletedAt = Date.now()
    for (const { message: recoveredCandidate, completedAt } of candidates) {
      signal?.throwIfAborted()
      let candidate = recoveredCandidate
      let recoveredCoordinationPart = false
      if (candidate.info.role !== "assistant") continue
      const now = completedAt ?? defaultCompletedAt
      const interruption = new Error(
        `Previous execution ended before Session ${sessionID} completed assistant message ${candidate.info.id}`,
      )
      interruption.name = "ProcessExecutionInterruptedError"
      const interruptedFrontiers = candidate.parts.filter(
        (part): part is Message.ToolPart =>
          part.type === "tool" && part.tool === "dispatch_agents" && part.state.status === "running",
      )
      for (const frontier of interruptedFrontiers) {
        signal?.throwIfAborted()
        await recoverInterruptedDispatchAgentsPart({
          sessionID,
          messageID: candidate.info.id,
          part: frontier,
          createFrontierTool: (frontierInput) =>
            createExactOrchestratorTool({
              ...frontierInput,
              toolID: "dispatch_agents",
              sendSchedulerMessage,
            }) as DispatchAgentsRecoveryTool | undefined,
          signal,
        })
      }
      if (interruptedFrontiers.length > 0) {
        candidate = await MessageStore.get({ sessionID, messageID: candidate.info.id })
        if (candidate.info.role !== "assistant") {
          throw new Error(`Recovered frontier Message ${candidate.info.id} changed participant role`)
        }
      }
      for (const part of candidate.parts) {
        signal?.throwIfAborted()
        if (part.type !== "tool" || (part.state.status !== "pending" && part.state.status !== "running")) continue
        let recoveredCoordination: Awaited<ReturnType<typeof recoverInterruptedAgentCoordinationPart>>
        try {
          recoveredCoordination = await recoverInterruptedAgentCoordinationPart({
            sessionID,
            messageID: candidate.info.id,
            part,
            signal,
          })
        } catch (error) {
          if (!AgentCoordinationActionSupersededError.isInstance(error)) throw error
          recoveredCoordinationPart = true
          const recoveryCompletedAt = Date.now()
          const failure = toolFailureCauseFromUnknown({
            error,
            originSite: "SessionLoop.recoverInterruptedAgentCoordinationPart",
            classification: "tool-execution",
            kind: "agent-coordination-action-superseded",
            data: {
              sessionID,
              messageID: candidate.info.id,
              toolPartID: part.id,
              toolCallID: part.callID,
              taskID: error.data.taskID,
              actionID: error.data.actionID,
              expectedExecutionEpoch: error.data.expectedExecutionEpoch,
              currentExecutionEpoch: error.data.currentExecutionEpoch,
              currentTaskStatus: error.data.currentTaskStatus,
            },
          })
          await Session.updatePart({
            ...part,
            state: {
              status: "error",
              input: part.state.input,
              failure,
              time: {
                start: part.state.time.start,
                end: Math.max(recoveryCompletedAt, part.state.time.start + 1),
              },
            },
          })
          continue
        }
        if (recoveredCoordination) {
          recoveredCoordinationPart = true
          const recoveryCompletedAt = Date.now()
          await Session.updatePart({
            ...part,
            state: {
              status: "completed",
              input: part.state.input,
              title: recoveredCoordination.title,
              output: recoveredCoordination.output,
              metadata: recoveredCoordination.metadata,
              ...(Array.isArray(recoveredCoordination.attachments)
                ? { attachments: recoveredCoordination.attachments as Message.FilePart[] }
                : {}),
              time: {
                start: part.state.time.start,
                end: Math.max(recoveryCompletedAt, part.state.time.start + 1),
              },
            },
          })
          continue
        }
        if (await recoverCompletedToolResult(part)) continue
        const recoveredPanelCreation = await requireControlPlaneToolLoaders().recoverPanelCreation({
          sessionID,
          messageID: candidate.info.id,
          agent: candidate.info.agent,
          part,
        })
        if (recoveredPanelCreation) {
          await Session.updatePart({
            ...part,
            state: {
              status: "completed",
              input: part.state.input,
              title: recoveredPanelCreation.title,
              output: recoveredPanelCreation.output,
              metadata: recoveredPanelCreation.metadata,
              time: { start: part.state.time.start, end: Math.max(now, part.state.time.start + 1) },
            },
          })
          continue
        }
        const recoveredScheduledEffect = await recoverScheduledToolPart(part)
        if (recoveredScheduledEffect) {
          await Session.updatePart({
            ...part,
            state: {
              status: "completed",
              input: part.state.input,
              title: recoveredScheduledEffect.title,
              output: recoveredScheduledEffect.output,
              metadata: recoveredScheduledEffect.metadata,
              time: {
                start: part.state.time.start,
                end: Math.max(now, part.state.time.start + 1),
              },
            },
          })
          continue
        }
        const taskID = taskIDForSession(sessionID)
        const lineage =
          part.tool === "dispatch_agent" && taskID
            ? findDispatchLineageByToolExecution({
                taskID,
                toolPartID: part.id,
                toolCallID: part.callID,
              })
            : undefined
        const failure = toolFailureCauseFromUnknown({
          error: interruption,
          originSite: "SessionLoop.terminalizeRecoveredIncompleteAssistant",
          classification: "llm-activity",
          kind: "process-execution-interrupted",
          data: {
            sessionID,
            messageID: candidate.info.id,
            ...(lineage
              ? {
                  taskID: lineage.taskID,
                  dispatchLineageID: lineage.artifactID,
                  dispatchID: lineage.dispatchID,
                  childSessionID: lineage.payload.child_session_id,
                  workflowNodeID: lineage.payload.workflow_node_id,
                  workflowOccurrenceID: lineage.payload.workflow_occurrence_id,
                  occurrenceFact:
                    "This logical dispatch occurrence already exists; do not issue another initial dispatch for it.",
                }
              : {}),
          },
        })
        await Session.updatePart({
          ...part,
          state: {
            status: "error",
            input: part.state.input,
            failure,
            time: {
              start: part.state.time.start,
              end: Math.max(now, part.state.time.start + 1),
            },
          },
        })
        signal?.throwIfAborted()
      }
      // The Provider half of the same abandonment. Without it the settlement
      // fence refuses the completion below forever, and the Task stops
      // accepting operator Messages entirely.
      const abandonedProviderActivity = settleAbandonedProviderActivity({
        assistantMessageID: candidate.info.id,
        now,
        reason: interruption.message,
      })
      if (abandonedProviderActivity.length > 0) {
        log.warn("settled Provider activity abandoned by a previous process", {
          sessionID,
          messageID: candidate.info.id,
          requestIDs: abandonedProviderActivity,
        })
      }
      candidate.info.error = recoveredCoordinationPart
        ? undefined
        : Message.fromError(interruption, { providerID: candidate.info.providerID })
      candidate.info.finish = recoveredCoordinationPart ? "tool-calls" : "error"
      candidate.info.time.completed = now
      await Session.updateMessage(candidate.info)
      signal?.throwIfAborted()
    }
    return true
  }

  export const loop = fn(LoopInput, async (input) => {
    const { sessionID, resume_existing } = input
    const resultMode = input.result_mode ?? "reply"
    if (resultMode === "summary" && (!input.summary_source_message_id || !input.summary_control_id)) {
      throw new Error(`Session ${sessionID} summary result requires its exact source Message and control identities`)
    }
    const session = await Session.get(sessionID)
    const directory = session.directory
    assertSessionLoopRuntimeContract(SessionRuntimeContractStore.get(sessionID), `SessionLoop session ${sessionID}`)

    let admitted: Exclude<Awaited<ReturnType<typeof enterLoop>>, { peerOwner: SessionPromptOwner.Authority }>
    while (true) {
      const candidate = await enterLoop({
        sessionID,
        directory,
        resumeExisting: resume_existing === true,
        resultMode,
        replyToMessageID: input.reply_to_message_id,
        summaryControlID: input.summary_control_id,
      })
      if (!("peerOwner" in candidate)) {
        admitted = candidate
        break
      }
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
        authority: candidate.peerOwner,
      })
      if (joined.type === "result") return joined.message
    }
    const { abort, startedOwner, firstResult } = admitted
    const publishTerminalResult = (
      result: Message.WithParts,
      mode: "reply" | "summary",
      summaryControlID?: string,
    ): boolean => {
      if (!abort || state(directory)[sessionID]?.abort.signal !== abort) return false
      const continueWork =
        !abort.aborted &&
        (SessionPromptState.hasCallbacksBeyondResult(sessionID, result, directory, mode, summaryControlID) ||
          SessionControl.pending(sessionID).some(isActionableSessionControl) ||
          SessionRuntimeContractStore.hasPendingWake(sessionID) ||
          ((session.kind === "assistant" || session.kind === "mission") && SessionInbox.hasPending(sessionID)))
      // This decision and callback publication are synchronous. A caller that
      // immediately continues after its result either joins retained work or
      // waits for this exact owner's existing reusable receipt.
      if (!continueWork) SessionPromptState.beginTermination(sessionID, abort, directory)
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
        const persistedReply = await completedReplyToUserMessage(
          sessionID,
          input.reply_to_message_id,
          startedOwner && input.retry_failed_reply !== true,
        )
        if (persistedReply) {
          consumeRuntimeContractTurn(sessionID)
          if (startedOwner) {
            if (!publishTerminalResult(persistedReply, "reply")) {
              await finish(sessionID, abort, directory)
              SessionRuntimeContractStore.settleConsumedWake(sessionID)
              return firstResult
            }
          } else {
            flushCallbacks(sessionID, persistedReply, directory, "reply")
          }
        }
        if (input.retry_failed_reply === true) {
          const advancedFailure = await advancedFailedReplyForAttachedInput(sessionID, input.reply_to_message_id)
          if (advancedFailure) {
            const replayError = new FailedReplyReplayAdvancedError({
              sessionID,
              messageID: input.reply_to_message_id,
              failedAssistantMessageID: advancedFailure.info.id,
            })
            SessionPromptState.rejectAttachedCallbacks(
              sessionID,
              replayError,
              directory,
              resultMode,
              input.reply_to_message_id,
              input.summary_control_id,
            )
            // An attached stale caller exits without crossing the owner's
            // runtime-contract failure path. If the stale retry itself won
            // ownership between N's input commit and owner admission, retain
            // that owner to serve the already-accepted newer Turn.
            if (!startedOwner) return firstResult
          }
        }
      }
      if (!abort) return firstResult
      if (!resume_existing) {
        await terminalizeRecoveredIncompleteAssistant(sessionID)
        if (session.kind === "assistant" || session.kind === "mission") {
          SessionInbox.recoverDeadOwnerClaim(sessionID)
        }
      }
    } catch (error) {
      if (abort && !resume_existing) SessionPromptState.beginTermination(sessionID, abort, directory)
      SessionRuntimeContractStore.failConsumedWake(sessionID, error)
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
      await firstResult.catch(() => undefined)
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

    let lastStopHookMessageID: string | undefined
    const emitTurnStopHook = async (message: Message.WithParts | undefined): Promise<void> => {
      if (!message || message.info.role !== "assistant" || message.info.summary === true) return
      if (lastStopHookMessageID === message.info.id) return
      lastStopHookMessageID = message.info.id
      const text = message.parts
        .filter((part): part is Message.TextPart => part.type === "text")
        .map((part) => part.text)
        .join("\n")
        .trim()
      await dispatchRuntimeDeclarativeHook({
        name: "session.stop",
        projectDir: directory,
        input: {
          sessionID,
          messageID: message.info.id,
          finish: message.info.finish,
        },
        output: { text },
      })
    }

    const finalizePrompt = async (
      replyToMessageID?: string,
      summary?: { message: Message.WithParts; controlID: string },
      emitStopHook = false,
    ): Promise<boolean> => {
      await SessionStatus.settleAcceptedExecutionOccurrence(sessionID, abort)
      if (summary) return publishTerminalResult(summary.message, "summary", summary.controlID)
      if (replyToMessageID) {
        const reply = await completedReplyToUserMessage(sessionID, replyToMessageID, true)
        if (!reply) {
          const identity = SessionRuntimeContractStore.get(sessionID)?.identity
          if (identity?.identityKind === "projected-scheduler" && identity.taskIngressID) {
            const assistant = await MessageStore.get({
              sessionID,
              messageID: Identifier.deterministic("message", `task-root-assistant-v1\0${replyToMessageID}`),
            }).catch((error) => {
              if (NotFoundError.isInstance(error as Error)) return undefined
              throw error
            })
            if (
              assistant?.info.role === "assistant" &&
              assistant.info.activationID === identity.taskIngressActivationID &&
              assistant.info.parentID === replyToMessageID &&
              assistant.info.time.completed !== undefined &&
              !isSettledReplyToUserMessage(assistant, replyToMessageID)
            ) {
              throw new TaskRootIngressIntegrityError(
                identity.taskIngressID,
                `Completed Task-root assistant ${assistant.info.id} has no durable reply to ${replyToMessageID}`,
              )
            }
          }
          throw new Error(`Session ${sessionID} completed without a durable reply to ${replyToMessageID}`)
        }
        if (emitStopHook) await emitTurnStopHook(reply)
        return publishTerminalResult(reply, "reply")
      }
      const selected = await resolvePromptFinalMessage({ sessionID, abort, resultMode })
      if (selected) return publishTerminalResult(selected.message, selected.resultMode, input.summary_control_id)
      SessionPromptState.beginTermination(sessionID, abort, directory)
      return false
    }

    const rejectCallbacks = (error: unknown) => {
      const current = state(directory)[sessionID]
      if (!current) return
      for (const callback of current.callbacks) callback.reject(error)
      current.callbacks = []
    }

    const publishTerminal = async (error: unknown) => {
      if (isExecutionCancellationError(error) || isExecutionCancellationError(abort.reason)) return true
      if (!abort.aborted) {
        SessionStatus.set(
          sessionID,
          {
            type: "terminal",
            reason: "error",
            error: error instanceof Error ? error.message : String(error),
          },
          { promptGenerationOwner: abort },
        )
      } else if (SessionStatus.get(sessionID).type !== "terminal") {
        SessionStatus.set(
          sessionID,
          {
            type: "terminal",
            reason: "aborted",
            error: error instanceof Error ? error.message : String(error),
          },
          { promptGenerationOwner: abort },
        )
      }
      return true
    }

    void (async () => {
      let needsReentry = false
      try {
        let step = 0
        let taskRootTurnSelection: {
          activationID: string
          apply: ReturnType<typeof EffectiveConfig.bindTurnModelSelection>
        } | undefined
        while (true) {
          const runActiveTurn = async () => {
            let finalizedTerminalTurn = false
            let acceptedInputMessageIDs: readonly string[] | undefined
            while (true) {
              touch(sessionID, directory)
              log.info("loop", { step, sessionID })
              if (abort.aborted) break
              const durableMessages = await Message.filterCompacted(MessageStore.stream(sessionID))
              const attachedTargets = new Set(attachedReplyTargets(sessionID, directory))
              const { visible, deliver } = partitionPendingDelivery(durableMessages, attachedTargets)
              const msgs = visible
              const ownerGeneration = state(directory)[sessionID]?.durableOwner.generation
              const inboxEligibleSession = session.kind === "assistant" || session.kind === "mission"
              const pendingControls = SessionControl.pending(sessionID)
              for (const control of pendingControls) {
                if (isActionableSessionControl(control)) continue
                SessionControl.fail({
                  id: control.id,
                  sessionID,
                  error: `Unsupported pending session control kind: ${control.kind}`,
                })
              }
              const controls = pendingControls.filter(isActionableSessionControl)
              const runRuntimeContractTurn = shouldRunRuntimeContractTurn(sessionID)
              const currentRuntimeContract = SessionRuntimeContractStore.get(sessionID)
              if (!msgs.some((message) => message.info.role === "user")) {
                if (
                  inboxEligibleSession &&
                  !abort.aborted &&
                  ownerGeneration &&
                  controls.length === 0 &&
                  !runRuntimeContractTurn &&
                  SessionInbox.hasPending(sessionID)
                ) {
                  const admittedBatch = await claimAndAdmitSessionInbox({
                    session,
                    target: "next_turn",
                    ownerGeneration,
                    abort,
                  })
                  if (admittedBatch) {
                    acceptedInputMessageIDs = undefined
                    step = 0
                    continue
                  }
                }
                break
              }
              const { lastUser, lastAssistant, lastFinished, lastFinishedRequestTokens } = collectLoopState(msgs)
              if (
                runRuntimeContractTurn &&
                currentRuntimeContract?.identity.identityKind === "projected-scheduler" &&
                currentRuntimeContract.identity.inputMessageID &&
                lastUser.id !== currentRuntimeContract.identity.inputMessageID
              ) {
                throw new Error(
                  `Orchestrator wake ${currentRuntimeContract.identity.taskIngressID ?? "<unknown>"} is bound to input ` +
                    `${currentRuntimeContract.identity.inputMessageID}, but Session ${sessionID} current input is ${lastUser.id}`,
                )
              }
              const lastAssistantWithParts = lastAssistant
                ? msgs.find((message) => message.info.id === lastAssistant.id)
                : undefined
              const lastUserAlreadySettled =
                lastAssistantWithParts !== undefined &&
                isSettledReplyToUserMessage(lastAssistantWithParts, lastUser.id)
              if (
                inboxEligibleSession &&
                !abort.aborted &&
                ownerGeneration &&
                !runRuntimeContractTurn &&
                controls.length === 0 &&
                lastUserAlreadySettled &&
                input.retry_failed_reply !== true &&
                !attachedTargets.has(lastUser.id) &&
                SessionInbox.hasPending(sessionID)
              ) {
                const admittedBatch = await claimAndAdmitSessionInbox({
                  session,
                  target: "next_turn",
                  ownerGeneration,
                  abort,
                })
                if (admittedBatch) {
                  acceptedInputMessageIDs = undefined
                  step = 0
                  continue
                }
              }
              if (!runRuntimeContractTurn && controls.length === 0 && shouldEnterStandby({ lastUser, lastAssistant })) {
                if (!lastAssistant) break
                const lastResult = msgs.find((m) => m.info.id === lastAssistant.id)
                if (lastResult) {
                  if (step > 0) await emitTurnStopHook(lastResult)
                  flushCallbacks(sessionID, lastResult, directory, "reply")
                }
                const { waitForWake } = await beginStandby({
                  sessionID,
                  abort,
                  afterOrderKey: timelineMessageOrderKey({ info: lastAssistant }),
                })
                return { type: "standby" as const, waitForWake }
              }

              SessionStatus.beginExecutionOccurrence(sessionID, lastUser.id, abort)

              step++
              if (step === 1) {
                await ensureTitle({
                  session,
                  history: msgs,
                  abort,
                }).catch((err) => log.error("failed to ensure session title", { error: String(err) }))
              }

              const compactionControl = controls.find(
                (item) => item.kind === "compaction_request" || item.kind === "manual_summarize",
              )

              if (compactionControl) {
                const sourceUserMessageID = compactionControl.payload.source_user_message_id
                if (typeof sourceUserMessageID !== "string") {
                  SessionControl.fail({
                    id: compactionControl.id,
                    sessionID,
                    error: "compaction control missing source_user_message_id",
                  })
                  continue
                }
                const sourceUserMessage = msgs.find((message) => message.info.id === sourceUserMessageID)?.info
                if (!sourceUserMessage || sourceUserMessage.role !== "user") {
                  SessionControl.fail({
                    id: compactionControl.id,
                    sessionID,
                    error: `compaction control source_user_message_id ${sourceUserMessageID} is not a user message`,
                  })
                  continue
                }
                const completedSummary = completedCompactionForSource(msgs, sourceUserMessageID)
                if (completedSummary && !hasPostCompactionMaterialForSource(msgs, sourceUserMessageID)) {
                  const disposition = consumeCompletedCompactionControl({
                    control: compactionControl,
                    summary: completedSummary,
                    sessionID,
                    directory,
                  })
                  if (disposition === "stop") {
                    if (await finalizePrompt(undefined, { message: completedSummary, controlID: compactionControl.id }))
                      continue
                    finalizedTerminalTurn = true
                    break
                  }
                  if (
                    inboxEligibleSession &&
                    !abort.aborted &&
                    ownerGeneration &&
                    SessionInbox.hasPendingNextStep(sessionID)
                  ) {
                    const steeredBatch = await claimAndAdmitSessionInbox({
                      session,
                      target: "next_step",
                      ownerGeneration,
                      abort,
                    })
                    if (steeredBatch) acceptedInputMessageIDs = undefined
                  }
                  continue
                }
                const result = await executeCompactionControl({
                  control: compactionControl,
                  sessionID,
                  run: async (leaseSignal) =>
                    SessionCompaction.process({
                      messages: await Message.filterCompacted(MessageStore.stream(sessionID)),
                      parentID: sourceUserMessageID,
                      abort: AbortSignal.any([abort, leaseSignal]),
                      sessionID,
                      auto: compactionControl.kind === "compaction_request",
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
                    }),
                })
                if (typeof result === "object") {
                  const observedOrderKey = msgs.reduce((latest, message) => {
                    const key = timelineMessageOrderKey(message)
                    return compareTimelineOrderKeys(key, latest) > 0 ? key : latest
                  }, timelineMessageOrderKey({ info: lastUser }))
                  const { waitForWake } = await beginStandby({
                    sessionID,
                    abort,
                    afterOrderKey: observedOrderKey,
                    ignoredActionableControlID: compactionControl.id,
                    observedRuntimeContract: runRuntimeContractTurn ? currentRuntimeContract : undefined,
                    wakeAt: result.expiresAt,
                  })
                  return { type: "standby" as const, waitForWake }
                }
                if (result === "stop") {
                  const completedSummary = await settledSummaryForControl({
                    sessionID,
                    sourceMessageID: sourceUserMessageID,
                    controlID: compactionControl.id,
                  })
                  if (!completedSummary) {
                    throw new Error(
                      `Manual summary for source ${sourceUserMessageID} completed without a durable summary message`,
                    )
                  }
                  if (await finalizePrompt(undefined, { message: completedSummary, controlID: compactionControl.id }))
                    continue
                  finalizedTerminalTurn = true
                  break
                }
                // A summary waiter can join an ordinary reply owner. Publish
                // the control just consumed without ending that owner's turn.
                const publishedSummary = await settledSummaryForControl({
                  sessionID,
                  sourceMessageID: sourceUserMessageID,
                  controlID: compactionControl.id,
                })
                if (!publishedSummary) {
                  throw new Error(
                    `Session ${sessionID} completed compaction without a durable summary for ${sourceUserMessageID}`,
                  )
                }
                flushCallbacks(sessionID, publishedSummary, directory, "summary", compactionControl.id)
                if (
                  inboxEligibleSession &&
                  !abort.aborted &&
                  ownerGeneration &&
                  SessionInbox.hasPendingNextStep(sessionID)
                ) {
                  const steeredBatch = await claimAndAdmitSessionInbox({
                    session,
                    target: "next_step",
                    ownerGeneration,
                    abort,
                  })
                  if (steeredBatch) acceptedInputMessageIDs = undefined
                }
                continue
              }

              const installedRuntimeContract = SessionRuntimeContractStore.get(sessionID)
              const validatedRuntimeContract = validateSessionRuntimeContractForContinuation({
                sessionID,
                expectedSessionKind: session.kind,
                expectedAgentID: lastUser.agent,
                requireWorkerTurnDescriptor: installedRuntimeContract?.identity.identityKind === "projected-worker",
                requireRuntimeContract: sessionKindRequiresRuntimeContract(session.kind),
              })
              assertSessionLoopRuntimeContract(validatedRuntimeContract, `SessionLoop session ${sessionID}`)
              let turn: "continue" | "stop"
              {
                using _runtimeTurnOwnership = SessionRuntimeContractStore.claimOperation(
                  sessionID,
                  validatedRuntimeContract,
                  "session model turn",
                )
                const scheduler = validatedRuntimeContract && isProjectedSchedulerRuntimeContract(validatedRuntimeContract)
                  ? validatedRuntimeContract.identity
                  : undefined
                const activationID = scheduler?.taskIngressID ? scheduler.taskIngressActivationID : undefined
                const taskRootAssistant = activationID
                  ? await readTaskRootActivationAssistant(sessionID, lastUser, activationID)
                  : undefined
                // A new physical Turn uses the Task-root selection. Its open
                // assistant is the exact model authority for subsequent steps.
                const openAssistant = taskRootAssistant?.info.time.completed === undefined
                  ? taskRootAssistant?.info
                  : undefined
                const model = await (
                  validatedRuntimeContract?.identity.identityKind === "projected-worker"
                    ? resolveProjectedWorkerModel(
                        {
                          expertSquadID: validatedRuntimeContract.identity.expertSquadID,
                          agentID: validatedRuntimeContract.identity.agentID,
                          baseRole: validatedRuntimeContract.identity.baseRole,
                        },
                        { sessionID, explicitModel: lastUser.model },
                      )
                    : scheduler
                      ? resolveAgentModel(scheduler.baseRole, {
                          sessionID,
                          explicitModel: openAssistant && { providerID: openAssistant.providerID, modelID: openAssistant.modelID },
                        })
                      : resolveAgentModel(validatedRuntimeContract?.identity.baseRole ?? lastUser.agent, {
                          sessionID,
                          explicitModel: lastUser.model,
                        })
                ).catch(async (e) => {
                  if (Provider.ModelNotFoundError.isInstance(e)) {
                    const hint = e.data.suggestions?.length ? ` Did you mean: ${e.data.suggestions.join(", ")}?` : ""
                    await Bus.publish(Session.Event.Error, {
                      sessionID,
                      orderKey: sessionLifecycleOrderKey(sessionID),
                      error: new NamedError.Unknown({
                        message: `Model not found: ${e.data.providerID}/${e.data.modelID}.${hint}`,
                      }).toObject(),
                    })
                  }
                  throw e
                })

                acceptedInputMessageIDs ??=
                  deliver.length > 0
                    ? currentUnacceptedInputBatch(msgs, lastUser, deliver)
                    : (failedAcceptedInputBatch(msgs, attachedTargets, lastUser.id) ??
                      currentUnacceptedInputBatch(msgs, lastUser, deliver))
                const currentConfig = await EffectiveConfig.effective({ sessionID })
                if (!activationID) {
                  taskRootTurnSelection = undefined
                } else if (taskRootTurnSelection?.activationID !== activationID) {
                  if (openAssistant) {
                    throw new Error(`Task-root activation ${activationID} lost its open assistant's model selection`)
                  }
                  taskRootTurnSelection = { activationID, apply: EffectiveConfig.bindTurnModelSelection(currentConfig) }
                }
                const config = taskRootTurnSelection?.apply(currentConfig) ?? currentConfig
                turn = await processTurn({
                  step,
                  sessionID,
                  session,
                  msgs,
                  lastUser,
                  lastFinished,
                  lastFinishedRequestTokens,
                  acceptedInputMessageIDs,
                  model,
                  config,
                  taskRootAssistant,
                  abort,
                })
              }
              const pendingCompaction = turn === "continue" && hasPendingAutomaticCompactionControl(sessionID)
              if (runRuntimeContractTurn && !pendingCompaction) consumeRuntimeContractTurn(sessionID)
              // Fire the registered step hook (phase 3-a-4) — agents that
              // dispatch via a tool and want to abort the active generation
              // once the tool landed use this hook to fire their deferred-stop
              // signal.
              await fireStepHook(sessionID, { step, turn })
              if (
                inboxEligibleSession &&
                !abort.aborted &&
                ownerGeneration &&
                !pendingCompaction &&
                SessionInbox.hasPendingNextStep(sessionID)
              ) {
                const steeredBatch = await claimAndAdmitSessionInbox({
                  session,
                  target: "next_step",
                  ownerGeneration,
                  abort,
                })
                if (steeredBatch) {
                  acceptedInputMessageIDs = undefined
                  continue
                }
              }
              if (turn === "stop") {
                if (await finalizePrompt(lastUser.id, undefined, step > 0)) {
                  acceptedInputMessageIDs = undefined
                  step = 0
                  continue
                }
                finalizedTerminalTurn = true
                break
              }
              continue
            }
            return { type: "stop" as const, finalized: finalizedTerminalTurn }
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
                await publishTerminal(error)
              } finally {
                rejectCallbacks(error)
              }
              throw error
            }
          }
          const outcome = needsReentry
            ? await runInActiveInstance(runAcceptedTurn)
            : await lifecycle.runAsActivity(runAcceptedTurn)

          if (outcome.type === "stop") break
          needsReentry = true
          await lifecycle.runOutside(async () => outcome.waitForWake)
          if (abort.aborted) {
            await runInActiveInstance(finalizePrompt)
            break
          }
          step = 0
        }
      } catch (e) {
        SessionPromptState.beginTermination(sessionID, abort, directory)
        SessionRuntimeContractStore.failConsumedWake(sessionID, e)
        const executionCancelled = isExecutionCancellationError(e) || isExecutionCancellationError(abort.reason)
        let terminalPublished = executionCancelled || SessionStatus.get(sessionID).type === "terminal"
        if (!terminalPublished) {
          try {
            terminalPublished = (await lifecycle.reenter({ directory, fn: () => publishTerminal(e) })) === true
          } catch (publicationError) {
            SessionRuntimeContractStore.failConsumedWake(sessionID, publicationError)
            log.error("session prompt terminal status publication failed during loop settlement", {
              sessionID,
              directory,
              error: publicationError instanceof Error ? publicationError.message : String(publicationError),
              originalError: e instanceof Error ? e.message : String(e),
            })
          }
        }
        rejectCallbacks(e)
        if (terminalPublished !== true) {
          log.error("session prompt terminal status could not re-enter released instance", {
            sessionID,
            directory,
            error: e instanceof Error ? e.message : String(e),
          })
        }
      } finally {
        const s = state(directory)[sessionID]
        try {
          if (s?.abort.signal === abort) await finish(sessionID, abort, directory)
          SessionRuntimeContractStore.settleConsumedWake(sessionID)
          if (session.kind === "assistant" || session.kind === "mission") {
            SessionInbox.recoverDeadOwnerClaim(sessionID)
            const replayed = SessionInbox.replayPostCancelWakeIfLatched(sessionID, directory)
            if (!replayed && SessionInbox.hasPending(sessionID)) {
              SessionInbox.publishCurrentView(sessionID, { activeExecution: false })
            }
          }
        } catch (error) {
          SessionRuntimeContractStore.failConsumedWake(sessionID, error)
          log.error("session prompt resources failed to settle", {
            sessionID,
            directory,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      }
    })().catch((error) => {
      SessionRuntimeContractStore.failConsumedWake(sessionID, error)
      log.error("detached session prompt loop failed to converge", {
        sessionID,
        directory,
        error: error instanceof Error ? error.message : String(error),
      })
    })

    return firstResult
  })

  function waitForUserMessage(
    sessionID: string,
    abort: AbortSignal,
    afterOrderKey: string,
    options?: { ignoredActionableControlID?: string; observedRuntimeContract?: RuntimeContract; wakeAt?: number },
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (abort.aborted) {
        resolve()
        return
      }

      let settled = false
      let unsubscribeMessage = () => {}
      let unsubscribeRuntimeWake = () => {}
      let unsubscribeControlWake = () => {}
      let unsubscribeInboxWake = () => {}
      let wakeTimer: ReturnType<typeof setTimeout> | undefined
      let durablePollTimer: ReturnType<typeof setTimeout> | undefined
      const observedRuntimeWake =
        shouldRunRuntimeContractTurn(sessionID) &&
        SessionRuntimeContractStore.get(sessionID) === options?.observedRuntimeContract
          ? options?.observedRuntimeContract
          : undefined
      const onAbort = () => settle()
      const settle = (error?: unknown) => {
        if (settled) return
        settled = true
        unsubscribeMessage()
        unsubscribeRuntimeWake()
        unsubscribeControlWake()
        unsubscribeInboxWake()
        if (wakeTimer !== undefined) clearTimeout(wakeTimer)
        if (durablePollTimer !== undefined) clearTimeout(durablePollTimer)
        abort.removeEventListener("abort", onAbort)
        if (error === undefined) resolve()
        else reject(error)
      }

      unsubscribeMessage = Bus.subscribe(Message.Event.Updated, (event) => {
        if (
          event.properties.info.role === "user" &&
          event.properties.info.sessionID === sessionID &&
          compareTimelineOrderKeys(event.properties.info.orderKey, afterOrderKey) > 0
        ) {
          settle()
        }
      })
      const hasUnobservedRuntimeWake = () =>
        shouldRunRuntimeContractTurn(sessionID) &&
        SessionRuntimeContractStore.get(sessionID) !== observedRuntimeWake
      unsubscribeRuntimeWake = SessionRuntimeContractStore.subscribeWake(sessionID, () => {
        if (hasUnobservedRuntimeWake()) settle()
      })
      unsubscribeControlWake = SessionControl.subscribeWake(sessionID, settle)
      unsubscribeInboxWake = SessionInbox.subscribeWake(sessionID, settle)
      abort.addEventListener("abort", onAbort, { once: true })
      if (options?.wakeAt !== undefined) {
        wakeTimer = setTimeout(settle, Math.max(0, options.wakeAt - Date.now()))
      }

      const pollDurableWake = async () => {
        if (settled) return
        try {
          if (
            hasUnobservedRuntimeWake() ||
            (options?.ignoredActionableControlID !== undefined &&
              (SessionControl.get(options.ignoredActionableControlID)?.status !== "pending" ||
                (currentControlLease("session_control", options.ignoredActionableControlID)?.expires_at ?? 0) <= Date.now())) ||
            (options?.ignoredActionableControlID === undefined &&
              (MessageStore.hasPendingInput(sessionID) || SessionInbox.hasPending(sessionID))) ||
            SessionControl.pending(sessionID).some(
              (control) => isActionableSessionControl(control) && control.id !== options?.ignoredActionableControlID,
            )
          ) {
            settle()
            return
          }
          for await (const item of MessageStore.stream(sessionID)) {
            if (compareTimelineOrderKeys(timelineMessageOrderKey(item), afterOrderKey) <= 0) break
            if (item.info.role === "user") {
              settle()
              return
            }
          }
          if (!settled) {
            durablePollTimer = setTimeout(() => void pollDurableWake(), 100)
            durablePollTimer.unref()
          }
        } catch (error) {
          settle(error)
        }
      }

      // Local subscriptions provide low-latency wake-up. The repeating
      // durable read is the cross-process authority and also closes commits
      // that occur after the initial post-subscription observation.
      void pollDurableWake()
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
    liveCatalog?: LiveCapabilityCatalog
    occurrenceID: string
    reservedProviderTools?: readonly {
      name: string
      owner: ProviderToolNameOwner
      tool: AITool
    }[]
  }) {
    const retainedAssistant = input.messages.find((message) => message.info.id === input.processor.message.id)
    return resolveToolSurface({
      ...input,
      committedDecision: retainedAssistant ? taskRootAssistantCommittedDecision(retainedAssistant) : undefined,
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
      async resolveMissionSearchAuthority(sessionID) {
        const mission = await requireMissionSession(sessionID)
        return {
          productPillar: mission.productPillar,
          heldExpertSquadCount: missionVisibleExpertSquadIDs(mission).length,
        }
      },
    })
  }

  /**
   * `resumed` means the continuation was carried to its persisted conclusion.
   * `unresumable` means the persisted ToolPart already holds a terminal fact
   * that no continuation can advance, so the ledger request must be retired
   * rather than replayed again.
   * `live` means the assistant Message is owned by a prompt Turn running in
   * this process right now, so there is nothing to recover: the owning Turn
   * is the sole writer and the request must stay open, untouched, for a scan
   * that runs after the Turn has released ownership.
   */
  export type PermissionContinuationOutcome = "resumed" | "unresumable" | "live"

  /**
   * Resume the exact persisted Tool invocation after an Ask-me decision was
   * committed in a later process. This deliberately rebuilds the ordinary
   * SessionLoop Tool surface; it does not call a registry or MCP executor
   * directly.
   */
  export async function resumePermissionContinuation(
    request: PermissionAuthority.Request,
  ): Promise<PermissionContinuationOutcome> {
    const session = await Session.get(request.sessionID)
    if (request.projectID !== Instance.project.id || session.projectID !== request.projectID) {
      throw new Error(`Permission continuation ${request.id} belongs to a different Project`)
    }
    const initial = await permissionInvocation(request)
    if (initial.assistant.time.completed !== undefined &&
      (initial.toolPart.state.status === "completed" || initial.toolPart.state.status === "error")) {
      return PermissionAuthority.resumeExactContinuation(request, async () =>
        initial.toolPart.state.status === "completed" ? "resumed" : "unresumable")
    }
    if (session.kind === "mission") {
      // Mission owns its interrupted frontier and recovery wake. Claiming a
      // generic Prompt here would consume its sole dead-owner evidence.
      const { recoverMissionProcessSession } = await import("@/mission/process-recovery")
      const recovery = await recoverMissionProcessSession(session.id)
      if (recovery.status === "live" || recovery.status === "owned") return "live"
      const recovered = await permissionInvocation(request)
      return PermissionAuthority.resumeExactContinuation(request, async () => {
        if (recovered.toolPart.state.status === "completed") return "resumed"
        if (recovered.toolPart.state.status === "error") return "unresumable"
        throw new PermissionAuthority.StaleContinuationError(request.id,
          "Mission no longer owns a recoverable permission invocation")
      })
    }
    const visited = new Set<string>()
    const nextReady = () => PermissionAuthority.approvedMessageContinuations(request)
      .find((candidate) => !visited.has(candidate.id))
    let next: PermissionAuthority.Request | undefined = request
    let primary: PermissionContinuationOutcome | undefined
    let primaryFailure: { error: unknown } | undefined
    let recoveredAny = false
    while (next) {
      if (SessionPromptState.hasOwnedPromptInAnyDirectory(session.id)) {
        if (primaryFailure) throw primaryFailure.error
        return primary ?? "live"
      }
      const abort = SessionPromptState.start(session.id, session.directory)
      if (!abort) {
        if (primaryFailure) throw primaryFailure.error
        return primary ?? "live"
      }
      try {
        const owner = SessionPromptOwner.current(session.id)
        if (!owner) throw new Error(`Session ${session.id} recovered Prompt has no durable owner`)
        SessionPromptState.bindMessageOwner(session.id, request.messageID, abort)
        while (next) {
          abort.throwIfAborted()
          const current = next
          visited.add(current.id)
          try {
            const outcome = await PermissionAuthority.resumeExactContinuation(current,
              () => resumeOwnedPermissionInvocation(current, session, abort))
            if (current.id === request.id) primary = outcome
            if (outcome === "resumed") recoveredAny = true
          } catch (error) {
            if (current.id === request.id) primaryFailure = { error }
            else log.error("peer permission continuation recovery failed", {
              requestID: current.id, sessionID: session.id, messageID: current.messageID,
              error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
            })
          }
          next = nextReady()
        }
        abort.throwIfAborted()
        const settled = Session.completeRecoveredToolMessage({ sessionID: session.id, messageID: request.messageID, owner })
        if (settled.status !== "waiting") PermissionAuthority.retireMessageContinuations(request)
        if (recoveredAny && !primaryFailure && settled.status === "completed" && settled.disposition === "continue") {
          const config = await EffectiveConfig.effective({ sessionID: session.id })
          const recoveredRuntime = SessionRuntimeContractStore.get(session.id) ? undefined
            : await reconstructProjectedPermissionRuntime({ session, request, assistant: settled.info, config })
          await using _recoveredRuntime = recoveredRuntime
          if (!recoveredRuntime) await loop({ sessionID: session.id, resume_existing: true })
        }
      } catch (error) {
        primaryFailure ??= { error }
      } finally {
        await SessionPromptState.finish(session.id, abort, session.directory)
      }
      // An approval may commit after the last owned scan but before physical
      // owner release. Re-read durable facts here; later approvals can acquire
      // the now-free Prompt themselves. The visited set only bounds faults in
      // this attempt, never retires a request or serves as a recovery queue.
      next = nextReady()
    }
    if (primaryFailure) throw primaryFailure.error
    return primary ?? "live"
  }

  async function permissionInvocation(request: PermissionAuthority.Request) {
    const persistedAssistant = await MessageStore.get({
      sessionID: request.sessionID,
      messageID: request.messageID,
    })
    if (persistedAssistant.info.role !== "assistant") {
      throw new Error(`Permission continuation ${request.id} message ${request.messageID} is not an assistant message`)
    }
    const assistant = persistedAssistant.info
    const toolPart = persistedAssistant.parts.find(
      (part): part is Message.ToolPart => part.type === "tool" && part.callID === request.toolCallID,
    )
    if (!toolPart) {
      throw new Error(`Permission continuation ${request.id} has no persisted ToolPart ${request.toolCallID}`)
    }
    if (toolPart.tool !== request.toolName) {
      throw new Error(`Permission continuation ${request.id} Tool changed from ${request.toolName} to ${toolPart.tool}`)
    }
    return { assistant, toolPart }
  }

  async function resumeOwnedPermissionInvocation(
    request: PermissionAuthority.Request,
    session: Session.Info,
    abort: AbortSignal,
  ): Promise<PermissionContinuationOutcome> {
    const { assistant, toolPart } = await permissionInvocation(request)
    // A terminal Tool error is a legitimate persisted conclusion, not a broken
    // invariant. The invocation can never continue from here, so recovery
    // reports it as unresumable and the caller retires the ledger request.
    if (toolPart.state.status === "error") return "unresumable"
    if (!assistant.parentID) {
      throw new Error(`Permission continuation ${request.id} assistant has no parent user message`)
    }
    if (toolPart.state.status === "completed") return "resumed"
    if (await recoverCompletedToolResult(toolPart)) return "resumed"
    const persistedUser = await MessageStore.get({ sessionID: request.sessionID, messageID: assistant.parentID })
    if (persistedUser.info.role !== "user") {
      throw new Error(`Permission continuation ${request.id} parent ${assistant.parentID} is not a user message`)
    }
    const config = await EffectiveConfig.effective({ sessionID: request.sessionID })
    const installedRuntimeContract = SessionRuntimeContractStore.get(request.sessionID)
    const recoveredRuntimeContract = installedRuntimeContract
      ? undefined
      : await reconstructProjectedPermissionRuntime({ session, request, assistant, config })
    await using _recoveredRuntime = recoveredRuntimeContract
    const model = await Provider.getModel(assistant.providerID, assistant.modelID, { config })
    const messageIdentity = await resolveSessionMessageIdentity({
      session,
      requestedAgentID: assistant.agent,
      config,
    })
    const processor = SessionProcessor.create({
      assistantMessage: assistant,
      sessionID: request.sessionID,
      model,
      abort,
    })
    const messages = await Session.messages({ sessionID: request.sessionID })
    const recoveredStructuredOutput = structuredOutputReservation({
      format: persistedUser.info.format,
      model,
      assistantMessageID: assistant.id,
      onSuccess(output) {
        assistant.structured = output
      },
    })
    const staleRecoveredSurface = async (error: Error): Promise<never> => {
      const stale =
        error instanceof PermissionAuthority.StaleContinuationError
          ? error
          : new PermissionAuthority.StaleContinuationError(request.id, error.message)
      await processor.failRecoveredToolPart(
        request.toolCallID,
        toolFailureCauseFromUnknown({
          error: stale,
          originSite: "SessionLoop.resumePermissionContinuation",
          classification: "tool-execution",
          kind: "stale-permission-tool-surface",
          data: { requestID: request.id, toolCallID: request.toolCallID },
        }),
      )
      throw stale
    }
    const continuationRuntimeContract = getSessionRuntimeContract(request.sessionID)
    const continuationGrants = await resolveOccurrenceHarnessGrants({
      runtimeContract: continuationRuntimeContract,
      agentID: messageIdentity.agentID,
      session,
      agent: messageIdentity.runtime,
      config,
      includeMcpTools: persistedUser.info.includeMcpTools,
    })
    const tools = await resolveTools({
      agent: messageIdentity.runtime,
      agentID: messageIdentity.agentID,
      model,
      session,
      tools: persistedUser.info.tools,
      includeMcpTools: persistedUser.info.includeMcpTools,
      processor,
      extra: persistedUser.info.extra,
      messages,
      config,
      harnessGrants: continuationGrants,
      occurrenceID: persistedUser.info.id,
      reservedProviderTools: recoveredStructuredOutput ? [recoveredStructuredOutput] : undefined,
    })
    const recoveredTool = tools[request.toolName]
    if (!recoveredTool?.execute) {
      return await staleRecoveredSurface(
        new PermissionAuthority.StaleContinuationError(
          request.id,
          `Permission continuation Tool ${request.toolName} is no longer projected`,
        ),
      )
    }
    let raw: unknown
    try {
      raw = await recoveredTool.execute(toolPart.state.input, {
        toolCallId: request.toolCallID,
        messages: [],
        context: {},
        abortSignal: abort,
      })
    } catch (error) {
      const recoveredFailure =
        error instanceof PermissionAuthority.ExecutionAlreadySucceededError
          ? toolFailureCauseFromUnknown({
              error,
              originSite: "SessionLoop.resumePermissionContinuation",
              classification: "tool-execution",
              kind: "recovered-permission-result-unavailable",
              data: {
                requestID: request.id,
                toolCallID: request.toolCallID,
                attemptID: error.attemptID,
                effectOutcome: "execution_succeeded",
              },
            })
          : toolFailureCauseFromUnknown({
              error,
              originSite: "SessionLoop.resumePermissionContinuation",
              classification: "tool-execution",
              kind: "recovered-permission-tool-execution",
              data: { requestID: request.id, toolCallID: request.toolCallID },
            })
      await processor.failRecoveredToolPart(request.toolCallID, recoveredFailure)
      throw error
    }
    // ToolPart persistence is deliberately outside the execution catch. Once
    // the authority has recorded execution_succeeded, a local persistence
    // failure must leave the ToolPart open so startup recovery can replay the
    // durable result; it must not rewrite the completed effect as a Tool error.
    const output = normalizeToolResult(raw)
    await processor.completeRecoveredToolPart({
      toolCallID: request.toolCallID,
      toolInput: toolPart.state.input,
      output: {
        output: output.output,
        title: output.title,
        metadata: output.metadata as Record<string, unknown>,
        ...(Array.isArray(output.attachments) ? { attachments: output.attachments as Message.FilePart[] } : {}),
        ...(output.display !== undefined ? { display: output.display } : {}),
        ...((raw as { sources?: unknown } | undefined)?.sources !== undefined
          ? { sources: (raw as { sources: unknown }).sources }
          : {}),
      },
    })
    if (assistant.structured !== undefined && assistant.time.completed === undefined) await Session.updateMessage(assistant)
    return "resumed"
  }

  async function reconstructProjectedPermissionRuntime(input: {
    session: Session.Info
    request: PermissionAuthority.Request
    assistant: Message.Assistant
    config: Config.Info
  }): Promise<AsyncDisposable | undefined> {
    if (input.session.kind === "orchestrator" && input.assistant.agent === "orchestrator") {
      return reconstructProjectedSchedulerPermissionRuntime(input)
    }
    if (!RuntimeTemplateRegistry.isWorkerSessionKind(input.session.kind)) return undefined
    const descriptor = WorkerTurnDescriptor.latestForSession(input.session.id)
    if (!descriptor) {
      throw new Error(`Permission continuation ${input.request.id} has no persisted Worker Turn descriptor`)
    }
    const payload = descriptor.payload
    if (
      payload.identity.agentID !== input.assistant.agent ||
      payload.identity.sessionKind !== input.session.kind ||
      payload.model.selection !== "explicit" ||
      payload.model.providerID !== input.assistant.providerID ||
      payload.model.modelID !== input.assistant.modelID
    ) {
      throw new PermissionAuthority.StaleContinuationError(
        input.request.id,
        "The persisted projected worker identity or model changed after restart",
      )
    }
    const projectDirectory = await EffectiveConfig.directory({ sessionID: input.session.id })
    const capabilityProjectDirectory = await EffectiveConfig.capabilityProjectDirectory({ sessionID: input.session.id })
    const projection = await PromptProfileResolver.resolveWorkerTurnProjection({
      config: input.config,
      projectDirectory: capabilityProjectDirectory,
      agentID: payload.identity.agentID,
      packageRevision: payload.packageRevision,
    })
    const capability = projection.workerCapability
    if (
      !sameExpertSquadPackageRevision(capability.packageRevision, payload.packageRevision) ||
      JSON.stringify(capability.identity) !== JSON.stringify(payload.identity)
    ) {
      throw new PermissionAuthority.StaleContinuationError(
        input.request.id,
        "The projected worker capability changed after restart",
      )
    }
    const model = await Provider.getModel(payload.model.providerID, payload.model.modelID, { config: input.config })
    const runtime = sessionRuntimeWithResolvedModel(capability.runtime, {
      providerID: payload.model.providerID,
      modelID: payload.model.modelID,
    })
    const coordinationToolID = DispatchAdapterContractRegistry.coordinationHandoffToolID(
      payload.identity.dispatchAdapterID,
    )
    const system = await composeProjectedWorkerSystemPrompt({
      taskID: payload.lifecycle.taskID,
      baseRole: RuntimeTemplateID.get(payload.identity.baseRole),
      core: coordinationToolID
        ? `${RuntimeTemplateRegistry.get(payload.identity.baseRole).corePromptSeed}\n\n${coordinationHandoffPrompt(coordinationToolID)}`
        : RuntimeTemplateRegistry.get(payload.identity.baseRole).corePromptSeed,
      projectDirectory,
      capability,
    })
    if (textSHA256(system.prompt) !== payload.prompt.systemSha256) {
      throw new PermissionAuthority.StaleContinuationError(
        input.request.id,
        "The projected worker system contract changed after restart",
      )
    }
    const contextToolFactory = createAgentContextToolFactory(input.session.directory)
    const owner = createComputerRuntimeConnectionOwner(
      computerRuntimeScopeIdentity({
        ownerKind: "worker",
        taskID: payload.lifecycle.taskID,
        sessionID: input.session.id,
      }),
    )
    try {
      const stageBindings = deriveDispatchStageOccurrenceBindingsFromPayload(payload)
      if (stageBindings.length !== 1) {
        throw new PermissionAuthority.StaleContinuationError(
          input.request.id,
          `Permission continuation has ${stageBindings.length} exact dispatch-stage occurrence bindings`,
        )
      }
      const recoveredStageFactory = createRecoveredDispatchStageToolFactory({
        continuationRequestID: input.request.id,
        payload,
        occurrenceBinding: stageBindings[0]!,
        projectDirectory,
        toolDirectory: input.session.directory,
        historyParts: await capabilityRevealOccurrenceParts({
          sessionID: input.session.id,
          occurrenceID: input.assistant.parentID,
        }),
      })
      const persistedStageIDs = [...payload.tools.stageOwned].sort()
      const materializedStageIDs = Object.keys(payload.tools.stageMaterializers).sort()
      const enabled = new Set(payload.tools.enabled)
      if (
        persistedStageIDs.some((toolID) => !enabled.has(toolID)) ||
        materializedStageIDs.some((toolID) => !persistedStageIDs.includes(toolID))
      ) {
        throw new PermissionAuthority.StaleContinuationError(
          input.request.id,
          "A persisted stage Tool factory is outside the enabled Tool surface",
        )
      }
      if (
        persistedStageIDs.includes(input.request.toolName) &&
        !payload.tools.stageMaterializers[input.request.toolName]
      ) {
        throw new PermissionAuthority.StaleContinuationError(
          input.request.id,
          "The requested permission-bearing stage Tool has no exact persisted materializer",
        )
      }
      const projectedToolIDs = capability.defaultTools.map((entry) => entry.providerName)
      const materializeProjectedTool = async (toolID: string) => {
        const exact = await PromptProfileResolver.exactProjectedExtensionTool({
          capability,
          providerName: toolID,
          runtimeTool: async (runtimeToolID) =>
            contextToolFactory.materializeExact(runtimeToolID) ??
            (await recoveredStageFactory.materializeProjectedRuntimeExact(runtimeToolID)),
          taskID: payload.lifecycle.taskID,
          projectDirectory,
          toolDirectory: input.session.directory,
          connectionOwner: owner,
        })
        if (!exact) throw new Error(`Recovered projected Tool factory ${toolID} is unavailable.`)
        return exact
      }
      const materializeRecoveredStageTool = async (toolID: string): Promise<AITool> => {
        const binding = payload.tools.stageMaterializers[toolID]
        if (binding) {
          return materializeBoundStageTool({
            adapterID: payload.identity.dispatchAdapterID,
            toolName: toolID,
            binding,
            authority: {
              taskID: payload.lifecycle.taskID,
              projectDirectory,
              toolDirectory: input.session.directory,
            },
          })
        }
        const exact = await recoveredStageFactory.materializeCollectorExact(toolID)
        return bindInternalStageTool(exact as object as AITool, {
          adapterID: payload.identity.dispatchAdapterID,
          toolName: toolID,
        })
      }
      const recoveredHarnessGrants = PromptProfileResolver.workerHarnessGrants({
        taskID: payload.lifecycle.taskID,
        capability,
        projectedToolIDs,
        // The Harness grant set is occurrence authority, not the subset of
        // stage Tools needed to resume this one permission-bearing call.
        // Rebuild it from the immutable Worker Turn descriptor so its hash
        // is byte-for-byte identical to the original occurrence while the
        // runtime still materializes only the requested exact leaf.
        stageToolIDs: persistedStageIDs,
      })
      const recoveredProviderIDs = harnessGrantedRefs(recoveredHarnessGrants, "execute")
        .filter((ref) => ref.kind === "tool" || ref.kind === "mcp_tool")
        .map((ref) => ref.local_ref)
        .sort()
      const persistedProviderIDs = [...payload.tools.enabled].sort()
      if (JSON.stringify(recoveredProviderIDs) !== JSON.stringify(persistedProviderIDs)) {
        throw new PermissionAuthority.StaleContinuationError(
          input.request.id,
          "The projected worker Tool surface changed after restart",
        )
      }
      SessionRuntimeContractStore.set(input.session.id, {
        identity: {
          identityKind: "projected-worker",
          sessionID: input.session.id,
          ...payload.identity,
          expertSquadID: payload.expertSquadID,
          packageRevision: payload.packageRevision,
          workerTurnDescriptorID: descriptor.id,
          workerTurnDescriptorHash: descriptor.hash,
          taskID: payload.lifecycle.taskID,
          workScope: payload.lifecycle.workScope,
          attemptID: payload.lifecycle.attemptID,
          contractKind: "stage-attempt",
          installedAt: Date.now(),
        },
        runtime,
        permissionContinuation: { requestID: input.request.id, toolName: input.request.toolName },
        system: [system.prompt],
        systemMode: "complete",
        includeMcpTools: capability.includeMcpTools,
        skillProjection: projection.skillProjection,
        harnessGrants: recoveredHarnessGrants,
        projectDirectory,
        resources: {
          mcp: owner,
          tools: createRuntimeToolOwner({
            leaves: [
              ...bindRuntimeToolFactories({
                toolIDs: projectedToolIDs,
                kind: "projected",
                factoryInput: (toolID) => ({
                  source: "worker-projection",
                  tool_id: toolID,
                  worker_turn_descriptor_hash: descriptor.hash,
                  projection_hash: capability.identity.projectionHash,
                }),
                materialize: materializeProjectedTool,
              }),
              ...bindRuntimeToolFactories({
                toolIDs: persistedStageIDs,
                kind: "stage",
                factoryInput: (toolID) => ({
                  source: "worker-stage",
                  tool_id: toolID,
                  worker_turn_descriptor_hash: descriptor.hash,
                  materializer: payload.tools.stageMaterializers[toolID] ?? null,
                }),
                materialize: materializeRecoveredStageTool,
              }),
            ],
          }),
        },
      })
      return {
        async [Symbol.asyncDispose]() {
          await SessionRuntimeContractStore.dispose(input.session.id)
        },
      }
    } catch (error) {
      await owner.close()
      throw error
    }
  }

  async function reconstructProjectedSchedulerPermissionRuntime(input: {
    session: Session.Info
    request: PermissionAuthority.Request
    assistant: Message.Assistant
    config: Config.Info
  }): Promise<AsyncDisposable> {
    const taskID = taskIDForSession(input.session.id)
    if (!taskID) {
      throw new PermissionAuthority.StaleContinuationError(
        input.request.id,
        "The Orchestrator Session is no longer bound to a Task",
      )
    }
    const task = requireTask(taskID)
    if (task.project_id !== input.session.projectID) {
      throw new PermissionAuthority.StaleContinuationError(
        input.request.id,
        "The Orchestrator Session project changed after restart",
      )
    }
    const projectDirectory = await EffectiveConfig.directory({ sessionID: input.session.id })
    const capabilityProjectDirectory = await EffectiveConfig.capabilityProjectDirectory({ sessionID: input.session.id })
    const { schedulerCapability, skillProjection } = await resolvePinnedTaskSchedulerTurnProjection({
      taskID,
      projectDirectory: capabilityProjectDirectory,
      config: input.config,
    })
    if (
      schedulerCapability.identity.agentID !== input.assistant.agent ||
      schedulerCapability.identity.sessionKind !== input.session.kind
    ) {
      throw new PermissionAuthority.StaleContinuationError(
        input.request.id,
        "The projected scheduler identity changed after restart",
      )
    }
    const selectedModel = await resolveAgentModel("orchestrator", { sessionID: task.session_id ?? undefined })
    if (selectedModel.providerID !== input.assistant.providerID || selectedModel.id !== input.assistant.modelID) {
      throw new PermissionAuthority.StaleContinuationError(
        input.request.id,
        "The projected scheduler model changed after restart",
      )
    }
    const owner = createComputerRuntimeConnectionOwner(
      computerRuntimeScopeIdentity({ ownerKind: "orchestrator", taskID, sessionID: input.session.id }),
    )
    try {
      const projectedToolIDs = PromptProfileResolver.schedulerRuntimeToolIDs(schedulerCapability)
      if (!PromptProfileResolver.activeProjectedSchedulerToolIDs(schedulerCapability).includes(input.request.toolName)) {
        throw new PermissionAuthority.StaleContinuationError(
          input.request.id,
          `The projected scheduler Tool ${input.request.toolName} changed after restart`,
        )
      }
      const dispatchAgents = [...skillProjection.schedulerOnlyAgents, ...skillProjection.projectedAgents]
      const builtInToolIDs = new Set(schedulerCapability.builtInToolIDs)
      const materializeBuiltInTool = (toolID: string) =>
        createExactOrchestratorTool({
          toolID,
          taskID,
          agentSessionID: input.session.id,
          sendSchedulerMessage,
          dispatchAgents,
        })
      const materializeProjectedTool = async (toolID: string) => {
        if (builtInToolIDs.has(toolID)) return materializeBuiltInTool(toolID)
        const exact = await PromptProfileResolver.exactProjectedExtensionTool({
          capability: schedulerCapability,
          providerName: toolID,
          runtimeTool: materializeBuiltInTool,
          taskID,
          projectDirectory,
          toolDirectory: projectDirectory,
          connectionOwner: owner,
        })
        if (!exact) {
          throw new PermissionAuthority.StaleContinuationError(
            input.request.id,
            `The projected scheduler Tool ${toolID} changed after restart`,
          )
        }
        return exact
      }
      SessionRuntimeContractStore.set(input.session.id, {
        identity: {
          identityKind: "projected-scheduler",
          sessionID: input.session.id,
          ...schedulerCapability.identity,
          expertSquadID: schedulerCapability.expertSquadID,
          packageRevision: schedulerCapability.packageRevision,
          taskID,
          contractKind: "orchestrator-wake",
          installedAt: Date.now(),
        },
        skillProjection,
        harnessGrants: PromptProfileResolver.schedulerHarnessGrants({
          taskID,
          capability: schedulerCapability,
          projectedToolIDs,
        }),
        projectDirectory,
        includeMcpTools: false,
        system: [],
        systemMode: "complete",
        resources: {
          mcp: owner,
          tools: createRuntimeToolOwner({
            leaves: bindRuntimeToolFactories({
              toolIDs: projectedToolIDs,
              kind: "projected",
              factoryInput: (toolID) => ({ source: "scheduler-projection", tool_id: toolID }),
              materialize: materializeProjectedTool,
            }),
          }),
        },
      })
      return {
        async [Symbol.asyncDispose]() {
          await SessionRuntimeContractStore.dispose(input.session.id)
        },
      }
    } catch (error) {
      await owner.close()
      throw error
    }
  }

  export function applyToolSwitches(
    tools: Record<string, AITool>,
    switches: Record<string, boolean> | undefined,
  ): void {
    applyToolExecutionPolicy({ tools, permission: [], switches })
  }

  export function toolSwitchAllows(name: string, switches: Record<string, boolean> | undefined): boolean {
    return executionToolSwitchAllows(name, switches)
  }

  export function createStructuredOutputTool(input: {
    schema: Record<string, any>
    onSuccess: (output: unknown) => void
  }): AITool {
    const { $schema, ...toolSchema } = input.schema
    const inputSchema = jsonSchema(toolSchema as any)
    const payloadValidator = compileStructuredOutputPayloadValidator(toolSchema)
    return strictTool(
      tool({
        id: "StructuredOutput" as any,
        description: STRUCTURED_OUTPUT_DESCRIPTION,
        inputSchema,
        async execute(args) {
          const payload = validateStructuredOutputPayload(args, payloadValidator)
          if (!payload.ok) {
            throw new Message.StructuredOutputPayloadError({
              message: payload.reason,
              reason: payload.reason,
            })
          }
          input.onSuccess(payload.value)
          return {
            output: "Structured output captured successfully.",
            title: "Structured Output",
            metadata: { valid: true },
          }
        },
        toModelOutput(result) {
          return {
            type: "text",
            value: providerToolResultToModelOutput(result).value,
          }
        },
      }),
    )
  }

  export const TestHooks = {
    collectLoopState,
    partitionPendingDelivery,
    currentUnacceptedInputBatch,
    failedAcceptedInputBatch,
    consumeCompletedCompactionControl,
    executeCompactionControl,
    isSettledReplyToUserMessage,
    projectMemoryContext,
    sessionStateContext,
    continuedUserInputSystem,
    providerInputProjection,
    waitForUserMessage,
    beginStandby,
    resolveToolExecutionAuthority,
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

configureSessionShellResume((input) => SessionLoop.loop(input))
bindMissionClosingAssistantTerminalizer((sessionID, signal, exactMessages) =>
  SessionLoop.terminalizeRecoveredIncompleteAssistant(sessionID, signal, exactMessages),
)
