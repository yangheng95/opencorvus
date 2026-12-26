import { isDeepStrictEqual } from "node:util"
import { DispatchAdapterContractRegistry } from "@/agent/dispatch-adapter-contract"
import { ProjectedAgentWorkScope } from "@/agent/projected-agent-work-scope"
import {
  assertProjectedWorkerContinuationCompatible,
  ProjectedWorkerContinuationIncompatibleError,
} from "@/agent/projected-worker-identity"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { sameExpertSquadPackageRevision } from "@/expert-squad/package-revision"
import type { Session } from "@/session"
import { WorkerTurnDescriptor } from "./worker-turn-descriptor"
import type { Message } from "@/session/message"
import { AgentRunError } from "@/runtime/run-error"
import type { Tool as AITool } from "ai"
import { bindInternalStageTool, stageToolMaterializerBindingOf } from "@/agent/stage-tool-materializer"
import type { RunAgentSessionInput } from "./worker-settlement"
import type { prepareWorker } from "./runner-prepare"

import type { MaterializedUserMessage } from "@/session/prompt/parts"

type PreparedWorker = Awaited<ReturnType<typeof prepareWorker>>
type WorkerSession = Pick<Session.Info, "kind" | "directory" | "id" | "projectID">

export function assertWorkerContinuation<C>(
  input: RunAgentSessionInput<C>,
  session: WorkerSession,
  { kind, dispatchTurn, capabilityIdentity, workerCapability, workScope }: PreparedWorker,
  defaultDirectory: string,
) {
  if (session.kind !== kind) {
    throw new AgentRunError(kind, `existing session ${session.id} has kind=${session.kind}, expected ${kind}`)
  }
  const expectedDirectory = input.sessionDirectory ?? defaultDirectory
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

export function prepareWorkerTools<C>(
  input: RunAgentSessionInput<C>,
  session: WorkerSession,
  { workerCapability }: PreparedWorker,
) {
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
      const actual = stageToolMaterializerBindingOf(runtimeTool)
      const expected = input.toolKit.stageMaterializers?.[toolID]
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        throw new Error(
          `Permission-bearing stage Tool ${workerCapability.identity.dispatchAdapterID}:${toolID} changed its persistent materializer binding.`,
        )
      }
      return runtimeTool
    }
    return bindInternalStageTool(runtimeTool, {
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
      throw new Error(`Projected Tool factory ${providerName} requires unavailable runtime leaf ${runtimeName}.`)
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
  return { materializeStageExact, materializeProjectedExact, byteMaterializationProjectID }
}

export function validateWorkerMessage(
  materialized: MaterializedUserMessage,
  session: WorkerSession,
  expectedVariant: string | undefined,
  { kind, userMessageID, capabilityIdentity, resolvedModelRef, dispatchTurn, continuationText }: PreparedWorker,
) {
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
  const materializedTextParts = materialized.parts.filter((part): part is Message.TextPart => part.type === "text")
  if (dispatchTurn?.kind === "continuation") {
    if (
      materialized.parts.length !== 1 ||
      materializedTextParts.length !== 1 ||
      materializedTextParts[0]?.text !== continuationText
    ) {
      throw new AgentRunError(kind, "projected worker continuation must remain one exact visible text Part")
    }
  }
  return materializedTextParts
}
