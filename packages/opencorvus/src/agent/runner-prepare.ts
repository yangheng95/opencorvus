import { resolveProjectedWorkerModel, resolveProjectedWorkerModelRef } from "@/agent/model"
import { Database, sql } from "@/storage/db"
import { AgentToolPool } from "@/agent/tool-pool-contract"
import { DispatchAdapterContractRegistry } from "@/agent/dispatch-adapter-contract"
import { ProjectedAgentWorkScopeSchema } from "@/agent/projected-agent-work-scope"
import { RuntimeTemplateRegistry } from "@/agent/runtime-template-registry"
import { sessionRuntimeWithResolvedModel } from "@/agent/session-agent-runtime"
import type { RuntimeTemplateID } from "@/agent/runtime-template-id"
import { textSHA256 } from "@/expert-squad/projection-hash"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { sameExpertSquadPackageRevision } from "@/expert-squad/package-revision"
import { Provider } from "@/provider/provider"
import { EffectiveConfig } from "@/config/effective"
import { selectedDispatchReportPrompt } from "@/tool/read-agent-message"
import { renderTeamCharterPrompt } from "@/engine/dispatch-collection-contract"
import { renderTeamMessagesForContinuation } from "@/engine/team-collaboration"
import type { PromptInput as SessionPromptInput } from "@/session/prompt/schema"
import { WorkerTurnDescriptor } from "./worker-turn-descriptor"
import { Identifier } from "@/id/id"
import { AgentRunError } from "@/runtime/run-error"
import { coordinationHandoffPrompt } from "@/prompt/fragments/coordination-handoff"
import { requireTask } from "@/engine/store"
import {
  DispatchTurnSchema,
  renderDispatchContinuationTurn,
  renderDispatchOriginEvidence,
  taskRequestSHA256,
} from "@/orchestrator/dispatch-turn-projection"
import { resolvedPackageRevisionFromBinding } from "@/engine/workflow-binding"
import { composeProjectedWorkerSystemPrompt } from "@/agent/projected-worker-system-prompt"
import { attachmentPromptSection } from "./prompt-projection"
import { projectExecutionToolIDs } from "@/tool/surface-resolver"
import { harnessGrantedRefs } from "@/capability/harness-projection"
import { type RunAgentSessionInput, type RunAgentSessionOutput } from "./worker-settlement"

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

export async function prepareWorker<C>(input: RunAgentSessionInput<C>) {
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
    input.model ?? (input.teamCharter?.member.model ? Provider.parseModel(input.teamCharter.member.model) : undefined)
  if (requestedModel) {
    model = await Provider.getModel(requestedModel.providerID, requestedModel.modelID, {
      config: effectiveConfig,
    }).catch((err) => {
      modelResolutionError = err
      return undefined
    })
  } else {
    const dispatchRootModel = dispatchTurn?.current_dispatch_id
      ? Database.use((db) => {
          const row = db.get<{ model: string | null }>(sql`
            SELECT json_extract(root_msg.data, '$.model') AS model
            FROM engine_artifact lineage
            JOIN message creator ON creator.id = json_extract(lineage.payload, '$.orchestrator_message_id')
            JOIN engine_control_activation_lease activation
              ON activation.id = json_extract(creator.data, '$.activationID')
             AND activation.target = 'task_root_ingress'
            JOIN engine_task_root_ingress ingress
              ON ingress.id = activation.target_id
             AND ingress.task_id = ${input.taskID}
             AND ingress.source = 'root_message'
            JOIN message root_msg ON root_msg.id = ingress.source_id
            WHERE lineage.task_id = ${input.taskID}
              AND lineage.kind = 'dispatch_lineage'
              AND json_extract(lineage.payload, '$.dispatch_id') = ${dispatchTurn.current_dispatch_id}
            ORDER BY lineage.time_created DESC, lineage.id DESC
            LIMIT 1
          `)
          if (!row?.model) return undefined
          try {
            const parsed = JSON.parse(row.model) as { providerID?: unknown; modelID?: unknown }
            if (
              typeof parsed.providerID === "string" &&
              parsed.providerID.length > 0 &&
              typeof parsed.modelID === "string" &&
              parsed.modelID.length > 0
            ) {
              return { providerID: parsed.providerID, modelID: parsed.modelID }
            }
          } catch {}
          return undefined
        })
      : undefined
    const workerEffectiveConfig = dispatchRootModel
      ? { ...effectiveConfig, model: `${dispatchRootModel.providerID}/${dispatchRootModel.modelID}` }
      : effectiveConfig
    model = await (dispatchRootModel
      ? resolveProjectedWorkerModelRef(
          {
            expertSquadID: workerCapability.expertSquadID,
            agentID: capabilityIdentity.agentID,
            baseRole: capabilityIdentity.baseRole,
            capabilityOwner: workerCapability.capabilityOwner,
          },
          { config: workerEffectiveConfig },
        ).then((ref) => Provider.getModel(ref.providerID, ref.modelID, { config: workerEffectiveConfig }))
      : resolveProjectedWorkerModel(
          {
            expertSquadID: workerCapability.expertSquadID,
            agentID: capabilityIdentity.agentID,
            baseRole: capabilityIdentity.baseRole,
            capabilityOwner: workerCapability.capabilityOwner,
          },
          configScope,
        )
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
  const charter = input.teamCharter
    ? renderTeamCharterPrompt(input.teamCharter, {
        hasTeamCollab: workerCapability.builtInToolIDs.includes("team_collab"),
      })
    : undefined
  const continuationText = continuationGuidance
    ? [
        continuationGuidance,
        selectedReportPrompt,
        continuationTeamMessages,
        charter,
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
  const userText =
    continuationText ??
    (await input.buildUserPrompt(
      new Set(
        await projectExecutionToolIDs({
          agent: executionRuntime,
          config: effectiveConfig,
          grants: occurrenceHarnessGrants,
          model,
          permission: executionRuntime.permission ?? [],
          switches: enableMap,
        }),
      ),
    ))
  let parts: SessionPromptInput["parts"]
  if (continuationText) {
    parts = [{ type: "text", text: continuationText }]
  } else if (input.buildUserParts) {
    parts = await input.buildUserParts()
  } else {
    parts = [{ type: "text", text: userText }]
  }
  if (charter && !continuationText) parts.push({ type: "text", text: charter })
  if (dispatchTurn?.kind === "initial") {
    const obligation = renderDispatchContinuationTurn({ turn: dispatchTurn, guidance: "" })
    parts.push({ type: "text", text: obligation ?? renderDispatchOriginEvidence(dispatchTurn) })
  }
  // Keep every input in its original position. The model receiving this turn
  // can change on replay, so only Message projection selects the transport.
  parts = parts.map((p) => ({ ...p, id: Identifier.ascending("part") }))
  const userMessageID = Identifier.ascending("message")
  return {
    agentID,
    workScope,
    existingSessionID,
    dispatchTurn,
    effectiveConfig,
    projectDirectory,
    workerCapability,
    skillProjection,
    capabilityIdentity,
    kind,
    coordinationHandoffToolID,
    model,
    resolvedModelRef,
    executionRuntime,
    systemPrompt,
    systemPromptHash,
    continuationText,
    projectedToolIDs,
    occurrenceHarnessGrants,
    occurrenceToolIDs,
    enableMap,
    parts,
    userMessageID,
  }
}
