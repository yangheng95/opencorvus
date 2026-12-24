import { sessionExecution } from "@/application/execution"
/**
 * runAgentSession — the single entry point every OpenCorvus WORKER agent runs through.
 *
 * Position in the architecture: agents have one shape. Each agent module
 * (architect / requirements / build / integrity / intent-analysis /
 * frontend-design / orchestrator-children…) contributes only what is
 * genuinely agent-specific:
 *
 *   - `kind`: session.kind for routing/persistence/overlay attribution.
 *   - `core`: the agent's `prompt/core/<kind>-core.txt` contents (loaded by
 *     the caller via `import CORE from "@/prompt/core/<kind>-core.txt"`).
 *   - `buildUserPrompt`: stage-specific user message constructor.
 *   - `tools`: an `AgentToolKit` returning Zod-validated `ai.tool()` extras
 *     plus a getCollector() function. Pure stage-specific output surface.
 *
 * Everything else — model resolution, child session creation, resumable
 * session-runtime wiring, SessionPrompt invocation, abort propagation,
 * stream-error capture, `config.agent.<kind>.prompt_append` user-append
 * — is centralised here.
 *
 * Per CLAUDE.md rule 24, this is the deliberate abstraction of a repeating
 * pattern. Per rule 22, no worker agent owns its own copy of this loop. Per
 * rule 1 there is no alternate default path: a missing model, an aborted
 * signal, or a real provider/runtime failure throws. Domain collectors expose
 * whatever facts their tools actually recorded; they are not completion
 * gates.
 *
 * ── NON-GOAL: the orchestrator agent does NOT use this entry point ─────────
 *
 * `src/orchestrator/agent.ts::Orchestrator.processTask` is the HOST of the
 * worker-session pattern this runner abstracts, not one of its users. It
 * deliberately bypasses runAgentSession because three of its concerns
 * cannot collapse into the worker shape without forcing `if (kind ===
 * "orchestrator")` branches into the runner body — which would violate
 * rule 22 (no double source) and rule 26 (no over-engineering):
 *
 *   1. Two-part system prompt (cacheable static + dynamic per-wake context
 *      from describe / iteration history / latest verdict). The runner takes
 *      a single composed string; the orchestrator's static / dynamic split
 *      is a 1h-cache optimisation that has no analog for worker agents.
 *
 *   2. Orchestrator tools return facts to the same reasoning turn. Worker
 *      agents expose bounded tool surfaces and return the facts collected
 *      during their turn, while the orchestrator owns the next decision.
 *
 *   3. Orchestrator stream errors are persisted as `engine_artifact
 *      kind="orchestrator-stream-error"` and consumed by the next wake's LLM
 *      via describe. Worker turns instead return their final message and
 *      observed stream errors to the caller; only actual provider/runtime
 *      failures throw.
 *
 * The orchestrator additionally owns concurrency state (`running.set(taskID,
 * ctrl)`) and process-local wake admission — neither of which the runner
 * models, by design.
 *
 * Anyone considering "consolidating orchestrator onto runAgentSession":
 * stop. The orchestrator is the worker abstraction's HOST, not a worker.
 * If the runner ever needs to gain features for the orchestrator, you are
 * almost certainly looking at a missing capability that should be added to
 * the orchestrator's own shape (orchestrator/agent.ts), not pushed through
 * this entry point.
 * ───────────────────────────────────────────────────────────────────────────
 */
import type { LanguageModel } from "ai"
import { isDeepStrictEqual } from "node:util"
import { resolveProjectedWorkerModel } from "@/agent/model"
import { AgentToolPool } from "@/agent/tool-pool-contract"
import { DispatchAdapterContractRegistry } from "@/agent/dispatch-adapter-contract"
import { ProjectedAgentWorkScope, ProjectedAgentWorkScopeSchema } from "@/agent/projected-agent-work-scope"
import { RuntimeTemplateRegistry } from "@/agent/runtime-template-registry"
import {
  assertProjectedWorkerContinuationCompatible,
  ProjectedWorkerContinuationIncompatibleError,
} from "@/agent/projected-worker-identity"
import { sessionRuntimeWithResolvedModel } from "@/agent/session-agent-runtime"
import type { RuntimeTemplateID } from "@/agent/runtime-template-id"
import { textSHA256 } from "@/expert-squad/projection-hash"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { sameExpertSquadPackageRevision } from "@/expert-squad/package-revision"
import { Provider } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import { EffectiveConfig } from "@/config/effective"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { deriveTitle } from "@/title/derive"
import { MessageStore } from "@/session/message-store"
import { selectedDispatchReportPrompt } from "@/tool/read-agent-message"
import { renderTeamCharterPrompt, sessionDynamicMemberMetadataFromCharter } from "@/engine/dispatch-collection-contract"
import { renderTeamMessagesForContinuation } from "@/engine/team-collaboration"
import type { PromptInput as SessionPromptInput } from "@/session/prompt/schema"
import {
  materializeUserMessage,
  persistMaterializedUserMessageInTransaction,
  preparedUserMessageFromPreflight,
  promptInputFingerprint,
  installAndClaimPreparedUserMessageRuntime,
  bindMaterializedUserMessagePersistenceAuthority,
  rebindPreparedUserMessageInput,
} from "@/session/prompt/parts"
import { WorkerTurnDescriptor } from "./worker-turn-descriptor"
import { SessionStatus } from "@/session/status"
import { ExecutionCancellationError } from "@/session/prompt/cancellation"
import { Identifier } from "@/id/id"
import type { Message } from "@/session/message"
import { AgentRunError } from "@/runtime/run-error"
import type { SessionKind } from "@/session/session.sql"
import type { Tool as AITool } from "ai"
import { SubagentRuntime, type SubagentAbortBridge } from "@/runtime/subagent-runtime"
import { recordTaskInfrastructureError } from "@/engine/persist"
import { cancelSessionPromptInScope } from "@/engine/cancellation-scope"
import { completedReplyToUserMessage } from "@/session/completed-reply"
import { SessionRuntimeContractStore, type SessionRuntimeContract } from "@/session/runtime-contract"
import { MCP } from "@/mcp"
import { ProtocolStore } from "@/protocol/store"
import { Database } from "@/storage/db"
import { coordinationHandoffPrompt } from "@/prompt/fragments/coordination-handoff"
import { requireTask } from "@/engine/store"
import {
  DispatchTurnSchema,
  renderDispatchContinuationTurn,
  renderDispatchOriginEvidence,
  controlTextSHA256,
  taskRequestSHA256,
} from "@/orchestrator/dispatch-turn-projection"
import { resolvedPackageRevisionFromBinding } from "@/engine/workflow-binding"
import { composeProjectedWorkerSystemPrompt } from "@/agent/projected-worker-system-prompt"
import { bindInternalStageTool, stageToolMaterializerBindingOf } from "@/agent/stage-tool-materializer"
import { runProjectedWorkerTurnExclusive } from "./projected-worker-turn-owner"
import { attachmentPromptSection } from "./prompt-projection"
import { createAcceptanceEpochCheckpoint } from "@/mission/acceptance-checkpoint"
import { readTaskAcceptanceLedgerArtifact } from "@/mission/acceptance-ledger"
import { projectExecutionToolIDs } from "@/tool/surface-resolver"
import { harnessGrantedRefs } from "@/capability/harness-projection"
import { bindRuntimeToolFactories, createRuntimeToolOwner } from "@/session/runtime-tool-owner"
import {
  log,
  type AgentSessionObserverDisposable,
  type RunAgentSessionInput,
  type RunAgentSessionOutput,
  coordinationHandoffFromMessage,
  completeProjectedWorkerTurn,
  failProjectedWorkerTurn,
  type WorkerTurnSettlementEvidence,
  WorkerTurnSettlementError,
  settlePhysicalWorkerTurn,
} from "./worker-settlement"
export {
  type RunAgentSessionInput,
  type RunAgentSessionOutput,
  WorkerTurnSettlementError,
  recordToolExecuteErrorsForFinalMessage,
} from "./worker-settlement"

export type AgentDispatchAuthorityCommit = (sessionID: string, descriptor: WorkerTurnDescriptor.Info) => void

export interface AgentCoordinationHandoffResult {
  outcome: "coordination_handoff"
  requestID: string
  dispatchLineageID: string
  sessionID: string
}

export function isAgentCoordinationHandoffResult(value: unknown): value is AgentCoordinationHandoffResult {
  return (
    !!value &&
    typeof value === "object" &&
    (value as { outcome?: unknown }).outcome === "coordination_handoff" &&
    typeof (value as { requestID?: unknown }).requestID === "string" &&
    typeof (value as { dispatchLineageID?: unknown }).dispatchLineageID === "string" &&
    typeof (value as { sessionID?: unknown }).sessionID === "string"
  )
}

export function agentCoordinationHandoffResult<C>(output: {
  session: { id: string }
  coordinationHandoff?: RunAgentSessionOutput<C>["coordinationHandoff"]
}): AgentCoordinationHandoffResult | undefined {
  if (!output.coordinationHandoff) return undefined
  return {
    outcome: "coordination_handoff",
    requestID: output.coordinationHandoff.requestID,
    dispatchLineageID: output.coordinationHandoff.dispatchLineageID,
    sessionID: output.session.id,
  }
}

export function promptToolSwitchesForAgentRun(input: {
  extraToolNames: string[]
  explicitProjectedToolNames?: readonly string[]
  role: RuntimeTemplateID
}): Record<string, boolean> {
  const switches: Record<string, boolean> = Object.fromEntries(input.extraToolNames.map((name) => [name, true]))
  Object.assign(switches, AgentToolPool.defaultRuntimeToolSwitchesForRuntimeTemplate(input.role))
  // A package declaration is more specific than its runtime-template default.
  // The caller's per-run switches are merged after this helper and remain final.
  for (const toolID of input.explicitProjectedToolNames ?? []) {
    if (Object.hasOwn(switches, toolID)) switches[toolID] = true
  }
  return switches
}

function recordDispatchPreparationError(input: {
  taskID?: string
  attemptedSessionID: string
  agentName: string
  kind: SessionKind
  error: unknown
}) {
  if (!input.taskID) return
  try {
    recordTaskInfrastructureError({
      taskID: input.taskID,
      component: "agent-dispatch",
      operation: "prepare-worker-turn",
      reason: input.error instanceof Error ? `${input.error.name}: ${input.error.message}` : String(input.error),
      errorName: input.error instanceof Error ? input.error.name : undefined,
      context: {
        attempted_session_id: input.attemptedSessionID,
        agent: input.agentName,
        session_kind: input.kind,
      },
      now: Date.now(),
    })
  } catch (observationError) {
    log.error("dispatch preparation failure observation persistence failed", {
      taskID: input.taskID,
      attemptedSessionID: input.attemptedSessionID,
      agentID: input.agentName,
      error: observationError instanceof Error ? observationError.message : String(observationError),
    })
  }
}

// ---------------------------------------------------------------------------
// Core runner
// ---------------------------------------------------------------------------

async function runAgentSessionInner<C>(input: RunAgentSessionInput<C>): Promise<RunAgentSessionOutput<C>> {
  const agentID = input.agentID
  const workScope = ProjectedAgentWorkScopeSchema.parse(input.workScope)
  const existingSessionID = input.existingSessionID
  const dispatchTurn = input.dispatchTurn ? DispatchTurnSchema.parse(input.dispatchTurn) : undefined
  const configScope = { taskID: input.taskID }

  const [effectiveConfig, projectDirectory, capabilityProjectDirectory] = await Promise.all([
    EffectiveConfig.effective(configScope),
    EffectiveConfig.directory(configScope),
    EffectiveConfig.capabilityProjectDirectory(configScope),
  ])

  // Resolve the exact projected worker before model selection. The dynamic
  // agent ID is the runtime identity; its base role selects only the core
  // runtime, session-kind, tool-pool, and dispatch-adapter template.
  const { workerCapability, skillProjection } = await PromptProfileResolver.resolveWorkerTurnProjection({
    config: effectiveConfig,
    projectDirectory: capabilityProjectDirectory,
    agentID,
    packageRevision: input.packageRevision,
  })
  const capabilityIdentity = workerCapability.identity
  const role = capabilityIdentity.baseRole
  const kind = capabilityIdentity.sessionKind
  if (dispatchTurn) {
    const task = requireTask(input.taskID)
    if (
      dispatchTurn.task_authority.task_id !== task.id ||
      dispatchTurn.task_authority.root_session_id !== task.session_id ||
      dispatchTurn.task_authority.request_sha256 !== taskRequestSHA256(task.request)
    ) {
      throw new AgentRunError(kind, `dispatch Turn Task authority does not match durable Task ${input.taskID}`)
    }
    if (
      !sameExpertSquadPackageRevision(
        resolvedPackageRevisionFromBinding(dispatchTurn.workflow_binding),
        input.packageRevision,
      )
    ) {
      throw new AgentRunError(kind, `dispatch Turn workflow package does not match ${input.packageRevision.id}`)
    }
    if (dispatchTurn.workflow_binding.kind === "virtual_workflow") {
      const node = dispatchTurn.workflow_binding.nodes.find(
        (candidate) => candidate.node_id === dispatchTurn.workflow_node_id,
      )
      if (!node || node.agent_id !== agentID) {
        throw new AgentRunError(kind, `dispatch Turn workflow node does not target projected worker ${agentID}`)
      }
    } else if (dispatchTurn.workflow_node_id !== null) {
      throw new AgentRunError(kind, "direct dispatch Turn cannot claim a workflow node")
    }
  }
  const runtimeTemplate = RuntimeTemplateRegistry.get(role)
  const coordinationHandoffToolID = DispatchAdapterContractRegistry.coordinationHandoffToolID(
    runtimeTemplate.dispatchAdapterID,
  )
  if (input.signal?.aborted) {
    throw new AgentRunError(kind, "aborted before model resolution")
  }

  // ── 1. Resolve model ─────────────────────────────────────────────────
  let model: Awaited<ReturnType<typeof resolveProjectedWorkerModel>> | undefined
  let modelResolutionError: unknown
  const requestedModel =
    input.model ??
    (input.teamCharter?.member.model ? Provider.parseModel(input.teamCharter.member.model) : undefined)
  if (requestedModel) {
    model = await Provider.getModel(requestedModel.providerID, requestedModel.modelID, { config: effectiveConfig }).catch(
      (err) => {
        modelResolutionError = err
        return undefined
      },
    )
  } else {
    model = await resolveProjectedWorkerModel(
      {
        expertSquadID: workerCapability.expertSquadID,
        agentID: capabilityIdentity.agentID,
        baseRole: capabilityIdentity.baseRole,
        capabilityOwner: workerCapability.capabilityOwner,
      },
      configScope,
    ).catch((err) => {
      modelResolutionError = err
      return undefined
    })
  }
  if (!model) {
    const detail =
      modelResolutionError instanceof Error
        ? modelResolutionError.message
        : modelResolutionError !== undefined
          ? String(modelResolutionError)
          : requestedModel
            ? `${requestedModel.providerID}/${requestedModel.modelID} did not resolve`
            : `projected agent "${capabilityIdentity.agentID}" did not resolve a default model from runtime template "${capabilityIdentity.baseRole}"`
    throw new AgentRunError(
      kind,
      `no LLM model available: ${detail}`,
      modelResolutionError instanceof Error ? { cause: modelResolutionError } : undefined,
    )
  }
  const resolvedModelRef = { providerID: model.providerID, modelID: model.id }
  const effectiveMaxSteps = input.maxSteps ?? input.teamCharter?.member.max_steps
  const executionRuntime = sessionRuntimeWithResolvedModel(
    workerCapability.runtime,
    resolvedModelRef,
    effectiveMaxSteps !== undefined ? { maxSteps: effectiveMaxSteps } : undefined,
  )

  if (input.signal?.aborted) {
    throw new AgentRunError(kind, "aborted after model resolution")
  }
  // ── 2. Compose the stable system prompt ───────────────────────────────
  // Task and continuation context belongs to visible user messages. Keeping
  // mutable task state out of the system prompt makes its descriptor hash a
  // stable execution-contract digest rather than a snapshot of workflow data.
  const composed = await composeProjectedWorkerSystemPrompt({
    taskID: input.taskID,
    baseRole: role,
    core: coordinationHandoffToolID
      ? `${runtimeTemplate.corePromptSeed}\n\n${coordinationHandoffPrompt(coordinationHandoffToolID)}`
      : runtimeTemplate.corePromptSeed,
    projectDirectory,
    capability: workerCapability,
  })
  const systemPrompt = composed.prompt
  const systemPromptHash = textSHA256(systemPrompt)

  // ── 3. Build user prompt parts ───────────────────────────────────────
  const continuationGuidance = input.continuationPrompt?.trim()
  const selectedReportPrompt =
    continuationGuidance && dispatchTurn?.kind === "continuation"
      ? await selectedDispatchReportPrompt(input.taskID, dispatchTurn.evidence_locators)
      : undefined
  const continuationTeamMessages =
    continuationGuidance && existingSessionID
      ? renderTeamMessagesForContinuation({
          taskID: input.taskID,
          sessionID: existingSessionID,
          agentID: capabilityIdentity.agentID,
        })
      : undefined
  // Materialization, the visible Part and its authority digest must consume
  // the same text, including attachments added since the preceding Turn.
  const continuationText = continuationGuidance
    ? [
        continuationGuidance,
        selectedReportPrompt,
        continuationTeamMessages,
        attachmentPromptSection(requireTask(input.taskID).attachments ?? undefined),
      ]
        .filter(Boolean)
        .join("\n\n")
    : undefined
  if (existingSessionID && !continuationText) {
    throw new AgentRunError(kind, `existing session ${existingSessionID} requires an incremental continuation prompt`)
  }
  if (!existingSessionID && continuationText) {
    throw new AgentRunError(kind, "a fresh Session cannot receive a continuation prompt")
  }
  if (!existingSessionID && dispatchTurn?.kind === "continuation") {
    throw new AgentRunError(kind, "a fresh Session cannot receive continuation dispatch authority")
  }
  const projectedToolIDs = workerCapability.defaultTools.map((entry) => entry.providerName)
  const occurrenceHarnessGrants = PromptProfileResolver.workerHarnessGrants({
    taskID: input.taskID,
    capability: workerCapability,
    projectedToolIDs,
    stageToolIDs: input.toolKit.stageOwnedToolIDs,
  })
  const occurrenceToolIDs = harnessGrantedRefs(occurrenceHarnessGrants, "execute")
    .filter((ref) => ref.kind === "tool" || ref.kind === "mcp_tool")
    .map((ref) => ref.local_ref)
  const enableMap = {
    ...promptToolSwitchesForAgentRun({
      extraToolNames: occurrenceToolIDs,
      explicitProjectedToolNames: workerCapability.grants.explicitBuiltInToolIDs,
      role,
    }),
    ...(input.toolSwitches ?? {}),
  }
  const userText = continuationText ?? await input.buildUserPrompt(
    new Set(await projectExecutionToolIDs({
      agent: executionRuntime,
      config: effectiveConfig,
      grants: occurrenceHarnessGrants,
      model,
      permission: executionRuntime.permission ?? [],
      switches: enableMap,
    })),
  )
  let parts: SessionPromptInput["parts"]
  if (continuationText) {
    parts = [{ type: "text", text: continuationText }]
  } else if (input.buildUserParts) {
    parts = await input.buildUserParts()
  } else {
    parts = [{ type: "text", text: userText }]
  }
  if (!existingSessionID && input.teamCharter) {
    parts.push({
      type: "text",
      text: renderTeamCharterPrompt(input.teamCharter, {
        hasTeamCollab: workerCapability.builtInToolIDs.includes("team_collab"),
      }),
    })
  }
  if (dispatchTurn?.kind === "initial") {
    const obligation = renderDispatchContinuationTurn({ turn: dispatchTurn, guidance: "" })
    parts.push({ type: "text", text: obligation ?? renderDispatchOriginEvidence(dispatchTurn) })
  }
  // Keep every input in its original position. The model receiving this turn
  // can change on replay, so only Message projection selects the transport.
  parts = parts.map((p) => ({ ...p, id: Identifier.ascending("part") }))
  const userMessageID = Identifier.ascending("message")
  let descriptorDispatchTurn = dispatchTurn

  // ── 4. Create or reopen child session ────────────────────────────────
  await input.onStatus?.(`${kind} starting`)
  const lifecycleDisposables: AgentSessionObserverDisposable[] = []
  let lifecycleDisposed = false
  const registerLifecycle = (disposable: AgentSessionObserverDisposable | void) => {
    if (!disposable) return
    if (typeof disposable !== "object" || typeof disposable.dispose !== "function") {
      throw new Error(`Agent ${agentID} observer returned an invalid lifecycle disposer`)
    }
    lifecycleDisposables.push(disposable)
  }
  if (existingSessionID && input.newSessionID) {
    throw new AgentRunError(kind, "existingSessionID and newSessionID are mutually exclusive")
  }
  const dynamicMemberMetadata = input.teamCharter
    ? sessionDynamicMemberMetadataFromCharter(input.teamCharter)
    : undefined
  const session = existingSessionID
    ? await Session.get(existingSessionID)
    : await Session.prepareNext({
        id: input.newSessionID,
        kind,
        parentID: input.parentSessionID,
        title: deriveTitle(input.sessionSubject, `${agentID} (${kind}): `),
        directory: input.sessionDirectory ?? Instance.directory,
        ...(dynamicMemberMetadata ? { metadata: { dynamicMember: dynamicMemberMetadata } } : {}),
      })
  const disposeLifecycle = () => {
    if (lifecycleDisposed) return
    lifecycleDisposed = true
    for (const disposable of lifecycleDisposables.reverse()) {
      try {
        disposable.dispose()
      } catch (err) {
        log.error("agent observer lifecycle cleanup failed", { agentID, sessionID: session.id, err })
      }
    }
  }
  const streamErrors: Array<{ reason: string; name?: string }> = []
  let finalMessage: Message.WithParts | undefined
  let promptGenerationOwner: AbortSignal | undefined
  let promptPhysicallySettled = false
  let physicalSettlementReservation: Disposable | undefined
  let committedTurn: WorkerTurnSettlementEvidence | undefined
  let untransferredMcpOwner: MCP.ScopedConnectionOwner | undefined
  let installedRuntimeContract: SessionRuntimeContract | undefined
  try {
    if (existingSessionID) {
      if (session.kind !== kind) {
        throw new AgentRunError(kind, `existing session ${session.id} has kind=${session.kind}, expected ${kind}`)
      }
      const expectedDirectory = input.sessionDirectory ?? Instance.directory
      if (session.directory !== expectedDirectory) {
        throw new AgentRunError(
          kind,
          `existing session ${session.id} has directory=${session.directory}, expected ${expectedDirectory}`,
        )
      }
      const priorDescriptor = WorkerTurnDescriptor.latestForSession(session.id)
      if (priorDescriptor) {
        try {
          assertProjectedWorkerContinuationCompatible({
            previous: priorDescriptor.payload.identity,
            current: capabilityIdentity,
            subject: `existing session ${session.id}`,
          })
        } catch (error) {
          if (error instanceof ProjectedWorkerContinuationIncompatibleError) {
            throw new AgentRunError(kind, error.message, { cause: error })
          }
          throw error
        }
      }
      if (
        priorDescriptor &&
        (priorDescriptor.payload.expertSquadID !== workerCapability.expertSquadID ||
          !sameExpertSquadPackageRevision(priorDescriptor.payload.packageRevision, workerCapability.packageRevision) ||
          priorDescriptor.payload.lifecycle.taskID !== input.taskID ||
          !ProjectedAgentWorkScope.equals(priorDescriptor.payload.lifecycle.workScope, workScope))
      ) {
        throw new AgentRunError(
          kind,
          `existing session ${session.id} continuation authority is stale: ` +
            `expected ${workerCapability.expertSquadID}/${capabilityIdentity.agentID}/${input.taskID}, ` +
            `found ${priorDescriptor.payload.expertSquadID}/${priorDescriptor.payload.identity.agentID}/${priorDescriptor.payload.lifecycle.taskID}`,
        )
      }
      if (dispatchTurn?.kind !== "continuation") {
        throw new AgentRunError(kind, `existing session ${session.id} requires continuation dispatch authority`)
      }
      const priorTurn = priorDescriptor?.payload.dispatchTurn
      if (!priorTurn || priorTurn.workflow_occurrence_id !== dispatchTurn.workflow_occurrence_id) {
        throw new AgentRunError(
          kind,
          `existing session ${session.id} continuation occurrence does not match its descriptor: ` +
            `expected ${priorTurn?.workflow_occurrence_id ?? "a recorded descriptor"}, ` +
            `received ${dispatchTurn.workflow_occurrence_id}`,
        )
      }
      if (dispatchTurn.child_session_id !== session.id) {
        throw new AgentRunError(
          kind,
          `existing session ${session.id} continuation child authority does not match: ` +
            `expected ${session.id}, received ${dispatchTurn.child_session_id}`,
        )
      }
      // Naming both identities is load-bearing: the caller chooses this source
      // and cannot correct a stale choice from a bare mismatch, so an opaque
      // message turns one wrong continuation into an unbounded retry loop.
      if (dispatchTurn.source_dispatch_id !== priorTurn.current_dispatch_id) {
        throw new AgentRunError(
          kind,
          `existing session ${session.id} continuation source dispatch does not match: ` +
            `expected ${priorTurn.current_dispatch_id}, received ${dispatchTurn.source_dispatch_id}`,
        )
      }
      if (JSON.stringify(priorTurn.workflow_binding) !== JSON.stringify(dispatchTurn.workflow_binding)) {
        throw new AgentRunError(kind, `existing session ${session.id} continuation workflow binding does not match`)
      }
      if (priorTurn.workflow_node_id !== dispatchTurn.workflow_node_id) {
        throw new AgentRunError(
          kind,
          `existing session ${session.id} continuation workflow node does not match: ` +
            `expected ${priorTurn.workflow_node_id}, received ${dispatchTurn.workflow_node_id}`,
        )
      }
      if (JSON.stringify(priorTurn.task_authority) !== JSON.stringify(dispatchTurn.task_authority)) {
        throw new AgentRunError(
          kind,
          `existing session ${session.id} continuation Task authority does not match its descriptor`,
        )
      }
      // Subjects belong to this physical Turn's immutable lineage. Admission
      // validates the explicit selection and descriptor commit checks it
      // against that lineage; the predecessor's selection is historical.
    }

    // ── 5. Stream-error capture + abort propagation (via shared SubagentRuntime) ──
    const parentSignalOrigin = SubagentRuntime.createCancellationOriginResolver({
      signal: input.signal,
      targetSessionID: session.id,
      fallback: {
        actor: "runtime",
        source: "agent.parent_signal",
        surface: "agent",
        requestID: dispatchTurn?.current_dispatch_id ?? session.id,
        reason: "parent Agent signal aborted",
        taskID: input.taskID,
      },
    })
    let errorUnsub: (() => void) | undefined
    let abortBridge: SubagentAbortBridge | undefined

    await SessionRuntimeContractStore.prepareForUse(session.id)
    const mcpOwner = MCP.createScopedConnectionOwner(`worker:${input.taskID}:${session.id}`)
    untransferredMcpOwner = mcpOwner
    // ── 6. Admit exact Tool factories without constructing Tool objects ──
    const permissionBearingStageToolIDs = DispatchAdapterContractRegistry.permissionBearingStageToolIDSet(
      workerCapability.identity.dispatchAdapterID,
    )
    for (const toolID of permissionBearingStageToolIDs) {
      if (!input.toolKit.stageOwnedToolIDs.includes(toolID)) continue
      if (!input.toolKit.stageMaterializers?.[toolID]) {
        throw new Error(
          `Permission-bearing stage Tool ${workerCapability.identity.dispatchAdapterID}:${toolID} has no persistent materializer binding`,
        )
      }
    }
    const materializeStageExact = async (toolID: string): Promise<AITool> => {
      const runtimeTool = await input.toolKit.materializeExact(toolID)
      if (!runtimeTool) {
        throw new Error(
          `Stage Tool factory ${workerCapability.identity.dispatchAdapterID}:${toolID} did not publish its exact leaf.`,
        )
      }
      if (permissionBearingStageToolIDs.has(toolID)) {
        const actual = stageToolMaterializerBindingOf(runtimeTool as object)
        const expected = input.toolKit.stageMaterializers?.[toolID]
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          throw new Error(
            `Permission-bearing stage Tool ${workerCapability.identity.dispatchAdapterID}:${toolID} changed its persistent materializer binding.`,
          )
        }
        return runtimeTool
      }
      return bindInternalStageTool(runtimeTool as object as AITool, {
        adapterID: workerCapability.identity.dispatchAdapterID,
        toolName: toolID,
      })
    }
    const materializeProjectedExact = async (providerName: string): Promise<AITool> => {
      const entry = workerCapability.defaultTools.find((candidate) => candidate.providerName === providerName)
      if (!entry) throw new Error(`Projected Tool factory ${providerName} has no immutable default Tool binding.`)
      const runtimeName = PromptProfileResolver.defaultToolRuntimeName(entry.ref)
      const runtimeTool = await input.toolKit.materializeExact(runtimeName)
      if (!runtimeTool) {
        throw new Error(
          `Projected Tool factory ${providerName} requires unavailable runtime leaf ${runtimeName}.`,
        )
      }
      return runtimeTool
    }
    let byteMaterializationProjectID = session.projectID
    if (input.byteMaterializationProjectID) {
      if (input.byteMaterializationProjectID !== session.projectID) {
        throw new Error(
          `runAgentSession byteMaterializationProjectID ${input.byteMaterializationProjectID} does not match session project ${session.projectID}`,
        )
      }
      byteMaterializationProjectID = input.byteMaterializationProjectID
    }
    const SessionPrompt = await sessionExecution.get().prompt()
    try {
      errorUnsub = SubagentRuntime.subscribeSessionStreamErrors({
        sessionID: session.id,
        agentID: capabilityIdentity.agentID,
        onError: (err) => streamErrors.push(err),
      })
      log.info(`${agentID} agent starting`, {
        kind,
        sessionID: session.id,
        parentSessionID: input.parentSessionID,
        taskID: input.taskID,
        modelID: model.id,
        toolNames: occurrenceToolIDs,
        harnessRegistryToolIDs: workerCapability.builtInToolIDs,
        expertSquadID: workerCapability.expertSquadID,
        projectionHash: capabilityIdentity.projectionHash,
      })

      const promptArgs: Parameters<typeof SessionPrompt.prompt>[0] = {
        sessionID: session.id,
        messageID: userMessageID,
        author: "orchestrator",
        model: resolvedModelRef,
        agent: capabilityIdentity.agentID,
        byteMaterializationProjectID,
        extra: {
          // Projected workers expose Panel's task-scoped status surface. The
          // exact durable descriptor reference is attached after canonical
          // message materialization and before the atomic bundle commit.
          surface: "panel",
        },
        parts: parts as Parameters<typeof SessionPrompt.prompt>[0]["parts"],
      }
      const materializationIdentity = {
        agentID: capabilityIdentity.agentID,
        baseRole: capabilityIdentity.baseRole,
        runtime: executionRuntime,
      }
      const modelPreflight = {
        model: resolvedModelRef,
        variant:
          executionRuntime.variant && model.variants?.[executionRuntime.variant] ? executionRuntime.variant : undefined,
      }
      const materializationPrepared = preparedUserMessageFromPreflight({
        prompt: promptArgs,
        config: effectiveConfig,
        session,
        identity: materializationIdentity,
        modelPreflight,
      })
      const messageWriteClaim = SessionRuntimeContractStore.claimMessageWrite(session.id, undefined)
      let authorityBundle: {
        descriptor: WorkerTurnDescriptor.Info
        persistedUserMessageCompletion: ReturnType<typeof persistMaterializedUserMessageInTransaction>
        continuationPrepared: ReturnType<typeof rebindPreparedUserMessageInput>
        continuationPromptArgs: Parameters<typeof SessionPrompt.prompt>[0]
      }
      try {
        authorityBundle = await (async () => {
          const materialized = await materializeUserMessage(promptArgs, {
            prepared: materializationPrepared,
            signal: input.signal,
            executionAuthorityResolution: {
              expected: { kind: "task", taskID: input.taskID },
              ...(!existingSessionID ? { pendingSession: session } : {}),
            },
          })
          const expectedVariant = modelPreflight.variant
          if (
            materialized.info.role !== "user" ||
            materialized.info.id !== userMessageID ||
            materialized.info.sessionID !== session.id ||
            materialized.info.author !== "orchestrator" ||
            materialized.info.agent !== capabilityIdentity.agentID ||
            !isDeepStrictEqual(materialized.info.model, resolvedModelRef) ||
            materialized.info.variant !== expectedVariant ||
            materialized.info.extra?.surface !== "panel" ||
            new Set(materialized.parts.map((part) => part.id)).size !== materialized.parts.length ||
            materialized.parts.some((part) => part.messageID !== userMessageID || part.sessionID !== session.id)
          ) {
            throw new AgentRunError(kind, "projected worker message ownership changed during canonical materialization")
          }
          const materializedTextParts = materialized.parts.filter(
            (part): part is Message.TextPart => part.type === "text",
          )
          if (dispatchTurn?.kind === "continuation") {
            if (
              materialized.parts.length !== 1 ||
              materializedTextParts.length !== 1 ||
              materializedTextParts[0]?.text !== continuationText
            ) {
              throw new AgentRunError(kind, "projected worker continuation must remain one exact visible text Part")
            }
          }
          const messageAuthority = {
            user_message_id: materialized.info.id,
            control_text_parts: materializedTextParts.map((part) => ({
              part_id: part.id,
              text_sha256: controlTextSHA256(part.text),
            })),
          }
          descriptorDispatchTurn = dispatchTurn
            ? DispatchTurnSchema.parse(
                dispatchTurn.kind === "initial"
                  ? {
                      ...dispatchTurn,
                      task_authority: {
                        ...dispatchTurn.task_authority,
                        initial_user_message_id: materialized.info.id,
                        initial_control_text_parts: messageAuthority.control_text_parts,
                      },
                    }
                  : dispatchTurn,
              )
            : undefined
          let descriptor!: WorkerTurnDescriptor.Info
          let persistedUserMessageCompletion!: ReturnType<typeof persistMaterializedUserMessageInTransaction>
          let continuationPrepared!: ReturnType<typeof rebindPreparedUserMessageInput>
          let continuationPromptArgs!: Parameters<typeof SessionPrompt.prompt>[0]
          Database.immediateTransaction(() => {
            if (input.signal?.aborted) {
              throw new AgentRunError(kind, "aborted before initial dispatch authority commit")
            }
            if (!existingSessionID) Session.persistPreparedNext(session)
            const priorLifecycleEventID = ProtocolStore.latestSessionEvent(
              session.id,
              SessionStatus.Event.Status.type,
            )?.id
            descriptor = WorkerTurnDescriptor.prepare({
              sessionID: session.id,
              payload: {
                identity: capabilityIdentity,
                expertSquadID: workerCapability.expertSquadID,
                packageRevision: workerCapability.packageRevision,
                model: { selection: "explicit", ...resolvedModelRef },
                prompt: {
                  systemMode: "complete",
                  systemSha256: systemPromptHash,
                },
                tools: {
                  enabled: [...occurrenceToolIDs].sort(),
                  switches: enableMap,
                  stageOwned: [...input.toolKit.stageOwnedToolIDs].sort(),
                  stageMaterializers: { ...(input.toolKit.stageMaterializers ?? {}) },
                  ...(coordinationHandoffToolID ? { coordinationHandoff: coordinationHandoffToolID } : {}),
                },
                output: {
                  format: "text",
                  resultMode: "reply",
                },
                lifecycle: {
                  taskID: input.taskID,
                  workScope,
                  attemptID: input.runtimeContract?.attemptID,
                  priorLifecycleEventID,
                },
                messageAuthority,
                dispatchTurn: descriptorDispatchTurn,
              },
            })
            const descriptorMessageExtra = {
              ...materialized.info.extra,
              workerTurnDescriptor: { id: descriptor.id, hash: descriptor.hash },
            }
            continuationPromptArgs = SessionPrompt.PromptInput.parse({
              ...promptArgs,
              extra: descriptorMessageExtra,
            })
            continuationPrepared = rebindPreparedUserMessageInput(materializationPrepared, continuationPromptArgs)
            const authorityBoundMaterialized = bindMaterializedUserMessagePersistenceAuthority(materialized, {
              extra: descriptorMessageExtra,
              inputFingerprint: promptInputFingerprint(continuationPromptArgs),
            })
            persistedUserMessageCompletion = persistMaterializedUserMessageInTransaction(authorityBoundMaterialized, {
              commitBundle: () => {
                WorkerTurnDescriptor.persistPrepared({
                  descriptor,
                  onPersisted: input.onDispatchAuthorityCommit
                    ? (persistedDescriptor) => input.onDispatchAuthorityCommit!(session, persistedDescriptor)
                    : undefined,
                })
              },
            })
            if (input.signal?.aborted) {
              throw new AgentRunError(kind, "aborted during initial dispatch authority commit")
            }
          })
          return { descriptor, persistedUserMessageCompletion, continuationPrepared, continuationPromptArgs }
        })()
      } catch (error) {
        messageWriteClaim[Symbol.dispose]()
        throw error
      }
      const { descriptor, persistedUserMessageCompletion, continuationPrepared, continuationPromptArgs } =
        authorityBundle
      committedTurn = WorkerTurnDescriptor.settlementEvidence(descriptor)
      messageWriteClaim[Symbol.dispose]()
      const installed = installAndClaimPreparedUserMessageRuntime(continuationPrepared, {
        identity: {
          identityKind: "projected-worker",
          sessionID: session.id,
          ...capabilityIdentity,
          expertSquadID: workerCapability.expertSquadID,
          packageRevision: workerCapability.packageRevision,
          workerTurnDescriptorID: descriptor.id,
          workerTurnDescriptorHash: descriptor.hash,
          taskID: input.taskID,
          workScope,
          attemptID: input.runtimeContract?.attemptID,
          contractKind: "stage-attempt",
          installedAt: Date.now(),
        },
        runtime: executionRuntime,
        system: [systemPrompt],
        systemMode: "complete",
        stream: input.stream,
        includeMcpTools: workerCapability.includeMcpTools,
        skillProjection,
        harnessGrants: occurrenceHarnessGrants,
        projectDirectory,
        resources: {
          mcp: mcpOwner,
          tools: createRuntimeToolOwner({
            leaves: [
              ...bindRuntimeToolFactories({
                toolIDs: projectedToolIDs,
                kind: "projected",
                factoryInput: (toolID) => ({
                  source: "worker-projection",
                  tool_id: toolID,
                  worker_turn_descriptor_hash: descriptor.hash,
                  projection_hash: workerCapability.identity.projectionHash,
                }),
                materialize: materializeProjectedExact,
              }),
              ...bindRuntimeToolFactories({
                toolIDs: input.toolKit.stageOwnedToolIDs,
                kind: "stage",
                factoryInput: (toolID) => ({
                  source: "worker-stage",
                  tool_id: toolID,
                  worker_turn_descriptor_hash: descriptor.hash,
                  materializer: input.toolKit.stageMaterializers?.[toolID] ?? null,
                }),
                materialize: materializeStageExact,
              }),
            ],
          }),
        },
      })
      using promptRuntimeClaim = installed.claim
      installedRuntimeContract = installed.contract
      untransferredMcpOwner = undefined
      if (input.signal) {
        abortBridge = SubagentRuntime.bridgeAbortSignal({
          signal: input.signal,
          session,
          cascadePolicy: "never",
          resolveOrigin: parentSignalOrigin,
          cancelSession: ({ session: target, origin }) => {
            cancelSessionPromptInScope({
              session: target,
              taskID: input.taskID,
              handle: `${kind}.agent.signal`,
              origin,
              settleBeforeReuse: true,
            })
          },
        })
        if (input.signal.aborted) {
          void abortBridge.trigger()
          throw new ExecutionCancellationError({
            source: "session_prompt",
            message: "aborted after initial dispatch authority commit",
            sessionID: session.id,
            origin: parentSignalOrigin(),
          })
        }
      }
      if (!existingSessionID && input.onSessionCreated) {
        registerLifecycle(await input.onSessionCreated(session))
      }
      const persistedUserMessage = await persistedUserMessageCompletion.complete()
      if (descriptorDispatchTurn?.acceptance_repair) {
        const repair = descriptorDispatchTurn.acceptance_repair
        const ledger = readTaskAcceptanceLedgerArtifact(input.taskID, repair.ledger_revision_artifact_id)
        if (
          ledger.revision.revision !== repair.ledger_revision ||
          ledger.revision.gap.gap_id !== repair.gap_id
        ) {
          throw new AgentRunError(kind, `acceptance repair checkpoint does not match its ledger revision`)
        }
        if (repair.checkpoint_required) {
          const checkpointSource = await MessageStore.get({
            sessionID: session.id,
            messageID: descriptor.payload.messageAuthority.user_message_id,
          })
          if (checkpointSource.info.role !== "user") {
            throw new AgentRunError(kind, `acceptance repair checkpoint source must be a user Message`)
          }
          await createAcceptanceEpochCheckpoint({
            sessionID: session.id,
            source: checkpointSource.info,
            taskID: input.taskID,
            ledgerRevisionArtifactID: ledger.artifactID,
            gap: ledger.revision.gap,
            ledgerRevision: repair.ledger_revision,
            workflowNodeID: descriptorDispatchTurn.workflow_node_id,
          })
        }
      }
      if (input.signal?.aborted) {
        throw new AgentRunError(kind, "aborted before runtime-ready notification")
      }
      if (input.onRuntimeReady) {
        registerLifecycle(await input.onRuntimeReady(session))
      }
      if (input.signal?.aborted) {
        throw new AgentRunError(kind, "aborted before prompt")
      }
      finalMessage = (await SessionPrompt.withPromptOwnerCapture(
        session.id,
        (owner) => {
          if (promptGenerationOwner && promptGenerationOwner !== owner) {
            throw new Error(`Session ${session.id} worker Turn captured multiple prompt generation owners`)
          }
          promptGenerationOwner = owner
        },
        () => {
          SessionPrompt.capturePromptOwner(session.id, session.directory)
          return SessionPrompt.continuePersistedPrompt(continuationPromptArgs, persistedUserMessage, {
            prepared: continuationPrepared,
            runtimeClaim: promptRuntimeClaim,
          })
        },
      )) as Message.WithParts
    } finally {
      try {
        errorUnsub?.()
      } catch (err) {
        log.warn("agent runner error subscription cleanup failed", { agentID, sessionID: session.id, err })
      }
      abortBridge?.dispose()
      abortBridge = undefined
      disposeLifecycle()
    }

    if (input.signal?.aborted) {
      throw new AgentRunError(kind, "aborted during prompt")
    }
    if (!finalMessage) {
      throw new AgentRunError(kind, "SessionPrompt.prompt returned no message")
    }
    if (!promptGenerationOwner) {
      throw new AgentRunError(kind, `Session ${session.id} worker Turn has no prompt generation owner`)
    }
    const initialCoordinationHandoff = coordinationHandoffFromMessage({
      taskID: input.taskID,
      sessionID: session.id,
      finalMessage,
      declaredToolID: coordinationHandoffToolID,
    })
    physicalSettlementReservation = await settlePhysicalWorkerTurn({
      session,
      evidence: committedTurn,
      agentID,
      taskID: input.taskID,
      outcome: initialCoordinationHandoff ? "coordinated" : "completed",
      finalMessageID: finalMessage.info.id,
      promptGenerationOwner,
    }, installedRuntimeContract)
    promptPhysicallySettled = true
    const canonicalFinalMessage = await completedReplyToUserMessage(
      session.id,
      committedTurn.inputMessageID,
      true,
    )
    if (!canonicalFinalMessage) {
      throw new AgentRunError(kind, `Session ${session.id} physically settled without a canonical completed reply`)
    }
    finalMessage = canonicalFinalMessage
    return await completeProjectedWorkerTurn({
      run: input,
      session,
      finalMessage,
      streamErrors,
      model: resolvedModelRef,
      effectiveOutputLimit: ProviderTransform.maxOutputTokens(model, effectiveConfig),
      agentID,
      kind,
      coordinationHandoffToolID,
      evidence: committedTurn,
      promptGenerationOwner,
      signal: input.signal,
    })
  } catch (err) {
    await untransferredMcpOwner?.close()
    disposeLifecycle()
    if (err instanceof WorkerTurnSettlementError) throw err
    if (!committedTurn) {
      recordDispatchPreparationError({
        taskID: input.taskID,
        attemptedSessionID: session.id,
        agentName: agentID,
        kind,
        error: err,
      })
      throw err
    }
    return await failProjectedWorkerTurn({
      run: input,
      session,
      finalMessage,
      streamErrors,
      agentID,
      kind,
      signal: input.signal,
      error: err,
      evidence: committedTurn,
      promptGenerationOwner,
      physicallySettled: promptPhysicallySettled,
      runtimeContract: installedRuntimeContract,
    })
  } finally {
    physicalSettlementReservation?.[Symbol.dispose]()
  }
}

export async function runAgentSession<C>(input: RunAgentSessionInput<C>): Promise<RunAgentSessionOutput<C>> {
  if (input.existingSessionID && input.newSessionID) {
    throw new Error("existingSessionID and newSessionID are mutually exclusive")
  }
  const sessionID = input.existingSessionID ?? input.newSessionID ?? Identifier.descending("session")
  return await runProjectedWorkerTurnExclusive({
    sessionID,
    signal: input.signal,
    run: () =>
      runAgentSessionInner({
        ...input,
        ...(input.existingSessionID ? {} : { newSessionID: sessionID }),
      }),
  })
}

// ---------------------------------------------------------------------------
// System-prompt composition — single source of truth.
//
// Order:
//   1. runtime-template core prompt
//   2. runtime-template operator append
//   3. active package prompt overlay
//   4. exact projected-agent operator append
//
// Per rule 22 / rule 25 this is the only path. Agents do not roll their
// own composition.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Re-export — agents may need the LanguageModel type when accepting an
// optional model override at the call site. Keeping this here so agent
// modules import a single place for runner+model types.
// ---------------------------------------------------------------------------

export type { LanguageModel }
