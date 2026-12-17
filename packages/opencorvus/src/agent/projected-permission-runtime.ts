import type { Tool as AITool } from "ai"
import { createAgentContextToolFactory } from "@/agent/context-tools"
import { DispatchAdapterContractRegistry } from "@/agent/dispatch-adapter-contract"
import { createRecoveredDispatchStageToolFactory } from "@/agent/dispatch-stage-tool-factory"
import { resolveAgentModel } from "@/agent/model"
import { composeProjectedWorkerSystemPrompt } from "@/agent/projected-worker-system-prompt"
import { RuntimeTemplateID } from "@/agent/runtime-template-id"
import { RuntimeTemplateRegistry } from "@/agent/runtime-template-registry"
import { sessionRuntimeWithResolvedModel } from "@/agent/session-agent-runtime"
import { bindInternalStageTool, materializeBoundStageTool } from "@/agent/stage-tool-materializer"
import { workerReplyBindings } from "@/agent/persisted-execution-identity"
import { deriveDispatchStageOccurrenceBindingsFromPayload } from "@/capability/catalog-binding"
import { harnessGrantedRefs } from "@/capability/harness-projection"
import type { Config } from "@/config/config"
import { EffectiveConfig } from "@/config/effective"
import { requireTask } from "@/engine/store"
import { resolvePinnedTaskSchedulerTurnProjection } from "@/engine/task-package-projection"
import { taskIDForSession } from "@/engine/task-session-lineage"
import { sameExpertSquadPackageRevision } from "@/expert-squad/package-revision"
import { textSHA256 } from "@/expert-squad/projection-hash"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { MCP } from "@/mcp"
import { createExactOrchestratorTool } from "@/orchestrator/tools"
import { PermissionAuthority } from "@/permission/authority"
import { coordinationHandoffPrompt } from "@/prompt/fragments/coordination-handoff"
import { sendSchedulerMessage } from "@/protocol/scheduler-message"
import { Provider } from "@/provider/provider"
import type { Session } from "@/session"
import type { PermissionRuntime } from "@/session/permission-continuation"
import type { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { SessionRuntimeContractBusyError, SessionRuntimeContractStore, type SessionRuntimeContract } from "@/session/runtime-contract"
import { bindRuntimeToolFactories, createRuntimeToolOwner } from "@/session/runtime-tool-owner"

function installPermissionRuntime(sessionID: string, runtime: SessionRuntimeContract) {
  const contract = SessionRuntimeContractStore.set(sessionID, runtime)
  return {
    contract,
    [Symbol.asyncDispose]: () => SessionRuntimeContractStore.dispose(sessionID, contract),
  }
}

type ProjectedPermissionRuntimeInput = {
  session: Session.Info
  request: Pick<PermissionAuthority.Request, "id" | "toolName">
  assistant: Message.Assistant
}

/** Reconstruct a detached runtime only when an approved Tool still needs execution. */
export async function prepareProjectedPermissionRuntime(input: ProjectedPermissionRuntimeInput): Promise<PermissionRuntime> {
  const installed = await SessionRuntimeContractStore.prepareForUse(input.session.id)
  if (installed) {
    if (installed.identity.identityKind === "projected-worker") {
      const descriptor = permissionWorkerDescriptor(input)
      const { workerTurnDescriptorID, workerTurnDescriptorHash } = installed.identity
      if (workerTurnDescriptorID !== descriptor.id || workerTurnDescriptorHash !== descriptor.hash) {
        throw new SessionRuntimeContractBusyError(input.session.id, `Session ${input.session.id} is serving another worker turn`)
      }
    }
    return { contract: installed }
  }
  if (input.session.kind === "orchestrator" && input.assistant.agent === "orchestrator") {
    return { reconstruct: config => reconstructProjectedSchedulerPermissionRuntime({ ...input, config }) }
  }
  if (RuntimeTemplateRegistry.isWorkerSessionKind(input.session.kind)) {
    return { reconstruct: config => reconstructWorkerRuntime({ ...input, config }) }
  }
  return {}
}

function permissionWorkerDescriptor(input: ProjectedPermissionRuntimeInput) {
  const binding = workerReplyBindings([input.assistant])[0]!
  if ("reason" in binding) {
    throw new PermissionAuthority.StaleContinuationError(
      input.request.id,
      `Worker input for ${input.assistant.id} has no unique dispatch descriptor (${binding.reason})`,
    )
  }
  const { descriptor } = binding
  if (descriptor.sessionID !== input.session.id || descriptor.payload.lifecycle.taskID !== taskIDForSession(input.session.id)) {
    throw new PermissionAuthority.StaleContinuationError(input.request.id, "Worker input belongs to another Session or Task")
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
  return descriptor
}

async function reconstructWorkerRuntime(input: ProjectedPermissionRuntimeInput & { config: Config.Info }) {
  const descriptor = permissionWorkerDescriptor(input)
  const payload = descriptor.payload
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
  const { providerID, modelID } = input.assistant
  await Provider.getModel(providerID, modelID, { config: input.config })
  const runtime = sessionRuntimeWithResolvedModel(capability.runtime, { providerID, modelID })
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
  const owner = MCP.createScopedConnectionOwner(`worker:${payload.lifecycle.taskID}:${input.session.id}`)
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
      historyParts: MessageStore.occurrenceToolParts({
        sessionID: input.session.id,
        inputMessageID: input.assistant.parentID,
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
    return installPermissionRuntime(input.session.id, {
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
  } catch (error) {
    await owner.close()
    throw error
  }
}

async function reconstructProjectedSchedulerPermissionRuntime(
  input: ProjectedPermissionRuntimeInput & { config: Config.Info },
): Promise<ReturnType<typeof installPermissionRuntime>> {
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
  const owner = MCP.createScopedConnectionOwner(`orchestrator:${taskID}:${input.session.id}`)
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
    return installPermissionRuntime(input.session.id, {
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
  } catch (error) {
    await owner.close()
    throw error
  }
}
