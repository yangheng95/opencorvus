import { resolveAgentModel, resolveProjectedWorkerModel } from "@/agent/model"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import type { Provider } from "@/provider/provider"
import type { Message } from "@/session/message"
import type { SessionRuntimeContract } from "@/session/runtime-contract"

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

export function resolveTurnToolSwitches(input: {
  sessionID: string
  runtimeContract: SessionRuntimeContract | undefined
  fallbackSwitches: Record<string, boolean> | undefined
}): Record<string, boolean> | undefined {
  if (input.runtimeContract?.identity.identityKind === "projected-worker") {
    const descriptor = workerTurnDescriptorPayloadForRuntimeContract(input.runtimeContract, input.sessionID)
    return toolSwitchesFromWorkerTurnDescriptor(descriptor)
  }
  return input.fallbackSwitches
}

export async function resolveSessionTurnModel(input: {
  sessionID: string
  lastUser: Message.User
  runtimeContract: SessionRuntimeContract | undefined
  schedulerBaseRole?: string
  openAssistant?: Message.Assistant
}): Promise<Provider.Model> {
  return (
    input.runtimeContract?.identity.identityKind === "projected-worker"
      ? resolveProjectedWorkerModel(
          {
            expertSquadID: input.runtimeContract.identity.expertSquadID,
            agentID: input.runtimeContract.identity.agentID,
            baseRole: input.runtimeContract.identity.baseRole,
          },
          { sessionID: input.sessionID, explicitModel: input.lastUser.model },
        )
      : input.schedulerBaseRole
        ? resolveAgentModel(input.schedulerBaseRole, {
            sessionID: input.sessionID,
            explicitModel: input.openAssistant && {
              providerID: input.openAssistant.providerID,
              modelID: input.openAssistant.modelID,
            },
          })
        : resolveAgentModel(input.runtimeContract?.identity.baseRole ?? input.lastUser.agent, {
            sessionID: input.sessionID,
            explicitModel: input.lastUser.model,
          })
  )
}
