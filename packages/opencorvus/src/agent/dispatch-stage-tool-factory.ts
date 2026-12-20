import { Instance } from "@/project/instance"
import { DispatchAdapterInputSchemas, resolveFrontendResearchPrimarySource } from "./dispatch-adapter-input"
import type { Tool as AITool } from "ai"
import type { WorkerTurnDescriptor } from "./worker-turn-descriptor"
import { lazy } from "@opencorvus-ai/util/lazy"
import { DispatchAdapterContractRegistry } from "./dispatch-adapter-contract"
import type { DispatchStageOccurrenceBindingV2 } from "@/capability/catalog-binding"
import { durableToolkitInputRefs } from "@/capability/catalog-binding"
import { canonicalDigestSource, canonicalJSONValue, compareCanonicalStrings } from "@/util/canonical-digest"
import { CapabilityRefCodec } from "@opencorvus-ai/util/capability-ref"
import type { Message } from "@/session/message"
import { normalizeToolResult, rawToolResultOutput } from "@/session/tool-result-normalization"
import { compareTimelineOrderKeys } from "@/timeline/order"
import { PermissionAuthority } from "@/permission/authority"

type CollectorHistoryOrder = Pick<Message.ToolPart, "id" | "orderKey">

export class DispatchStageRecoveryAuthorityError extends PermissionAuthority.StaleContinuationError {
  constructor(requestID: string, message: string) {
    super(requestID, message)
    this.name = "DispatchStageRecoveryAuthorityError"
  }
}

/** Canonical total order for durable collector replay, including legacy Parts without timeline keys. */
export function compareDispatchStageCollectorHistory(
  left: CollectorHistoryOrder,
  right: CollectorHistoryOrder,
): number {
  const leftOrderKey = typeof left.orderKey === "string" && left.orderKey.trim() ? left.orderKey : undefined
  const rightOrderKey = typeof right.orderKey === "string" && right.orderKey.trim() ? right.orderKey : undefined
  if (leftOrderKey && !rightOrderKey) return -1
  if (!leftOrderKey && rightOrderKey) return 1
  if (leftOrderKey && rightOrderKey) {
    const timelineComparison = compareTimelineOrderKeys(leftOrderKey, rightOrderKey)
    if (timelineComparison !== 0) return timelineComparison
  }
  return compareCanonicalStrings(left.id, right.id)
}

export function createRecoveredDispatchStageToolFactory(input: {
  continuationRequestID: string
  sessionID?: string
  signal?: AbortSignal
  payload: WorkerTurnDescriptor.Payload
  occurrenceBinding: DispatchStageOccurrenceBindingV2
  historyParts: readonly Message.Part[]
}) {
  const recoveryAuthorityError = (message: string): never => {
    throw new DispatchStageRecoveryAuthorityError(input.continuationRequestID, message)
  }
  const adapterID = input.payload.identity.dispatchAdapterID
  if (
    input.occurrenceBinding.adapter_id !== adapterID ||
    input.occurrenceBinding.adapter_abi_version !== input.payload.identity.dispatchAdapterABIVersion
  ) {
    recoveryAuthorityError(`Recovered dispatch-stage factory authority changed for ${adapterID}.`)
  }
  const expectedDispatchDigest = canonicalDigestSource(
    "dispatch-stage-turn-v1",
    input.payload.dispatchTurn ?? null,
  ).sha256
  if (input.occurrenceBinding.dispatch_turn_digest !== expectedDispatchDigest) {
    recoveryAuthorityError(`Recovered dispatch-stage ${adapterID} dispatch Turn digest changed.`)
  }
  const effectfulBindings = new Map<string, (typeof input.occurrenceBinding.effectful_tools)[number]>()
  for (const entry of input.occurrenceBinding.effectful_tools) {
    const toolID = entry.ref.local_ref
    if (effectfulBindings.has(toolID)) {
      recoveryAuthorityError(`Recovered dispatch-stage ${adapterID} repeats effectful Tool ${toolID}.`)
    }
    effectfulBindings.set(toolID, entry)
  }
  const descriptorEffectfulToolIDs = Object.keys(input.payload.tools.stageMaterializers).sort(compareCanonicalStrings)
  const catalogEffectfulToolIDs = [...effectfulBindings.keys()].sort(compareCanonicalStrings)
  if (canonicalJSONValue(descriptorEffectfulToolIDs) !== canonicalJSONValue(catalogEffectfulToolIDs)) {
    recoveryAuthorityError(`Recovered dispatch-stage ${adapterID} effectful Tool set changed.`)
  }
  for (const toolID of descriptorEffectfulToolIDs) {
    const entry = effectfulBindings.get(toolID)!
    if (
      entry.ref.kind !== "tool" ||
      entry.ref.source !== "platform" ||
      entry.ref.owner_ref !== `dispatch-stage:${adapterID}` ||
      entry.ref.local_ref !== toolID
    ) {
      recoveryAuthorityError(
        `Recovered dispatch-stage ${adapterID}:${toolID} has mismatched effectful ref ${CapabilityRefCodec.encode(entry.ref)}.`,
      )
    }
    const expectedDigest = canonicalDigestSource(
      "dispatch-stage-effectful-materializer-v1",
      input.payload.tools.stageMaterializers[toolID],
    ).sha256
    if (entry.materializer_binding_digest !== expectedDigest) {
      recoveryAuthorityError(`Recovered dispatch-stage ${adapterID}:${toolID} materializer binding changed.`)
    }
  }
  const toolkitInputRefs = durableToolkitInputRefs(input.payload)
  const collectorByToolID = new Map(
    input.occurrenceBinding.collector_tools.map((entry) => [entry.ref.local_ref, entry]),
  )

  const collectorHistory = input.historyParts
    .filter(
      (part): part is Message.ToolPart & { state: Extract<Message.ToolPart["state"], { status: "completed" }> } =>
        part.type === "tool" &&
        part.state.status === "completed" &&
        (collectorByToolID.has(part.tool) ||
          (adapterID === "frontend_design" &&
            part.tool === "capture_frontend_visual_evidence" &&
            effectfulBindings.has(part.tool))),
    )
    .sort(compareDispatchStageCollectorHistory)

  const replayCollectorHistory = async (
    resolve: (toolID: string) => AITool | undefined | Promise<AITool | undefined>,
    restoreCapture?: (output: string) => void,
  ) => {
    for (const part of collectorHistory) {
      input.signal?.throwIfAborted()
      if (part.tool === "capture_frontend_visual_evidence") {
        if (!restoreCapture) return recoveryAuthorityError("Capture receipt has no frontend design collector.")
        restoreCapture(rawToolResultOutput(part.state.output, part.state.metadata))
        continue
      }
      const exact = await resolve(part.tool)
      const execute = exact?.execute
      if (!execute) {
        return recoveryAuthorityError(`Dispatch-stage collector ${adapterID}:${part.tool} has no reducer execution.`)
      }
      const replayed = await execute(part.state.input, {
        ...(adapterID === "architect" && {
          opencorvus: {
            projectID: Instance.project.id,
            sessionID: part.sessionID,
            messageID: part.messageID,
            toolPartID: part.id,
            toolCallID: part.callID,
            providerName: part.tool,
          },
        }),
        toolCallId: part.callID,
        messages: [],
        context: {},
        abortSignal: input.signal,
      })
      const output = normalizeToolResult(replayed)
      if (output.output !== rawToolResultOutput(part.state.output, part.state.metadata)) {
        recoveryAuthorityError(
          `Dispatch-stage collector ${adapterID}:${part.tool} reducer output changed for ${part.callID}.`,
        )
      }
    }
  }

  const assertCollectorBinding = (toolID: string) => {
    const binding = collectorByToolID.get(toolID)
    if (!binding) {
      return recoveryAuthorityError(`Dispatch-stage collector ${adapterID}:${toolID} has no occurrence binding.`)
    }
    const expectedOwner = `dispatch-stage:${adapterID}`
    if (binding.ref.kind !== "tool" || binding.ref.owner_ref !== expectedOwner || binding.ref.local_ref !== toolID) {
      recoveryAuthorityError(
        `Dispatch-stage collector ${adapterID}:${toolID} has mismatched ref ${CapabilityRefCodec.encode(binding.ref)}.`,
      )
    }
    const reducerVersion = DispatchAdapterContractRegistry.collectorReducerVersion(adapterID)
    const digest = canonicalDigestSource("dispatch-stage-toolkit-input-v1", {
      tool_id: toolID,
      reducer_version: reducerVersion,
      refs: toolkitInputRefs,
      dispatch_turn: input.payload.dispatchTurn ?? null,
    }).sha256
    if (
      binding.reducer_version !== reducerVersion ||
      canonicalJSONValue(binding.toolkit_input_refs) !== canonicalJSONValue(toolkitInputRefs) ||
      binding.toolkit_input_digest !== digest
    ) {
      recoveryAuthorityError(`Dispatch-stage collector ${adapterID}:${toolID} toolkit input binding changed.`)
    }
  }

  const effectfulInput = (toolID: string): Record<string, unknown> | undefined =>
    input.payload.tools.stageMaterializers[toolID]?.input

  const { taskID } = input.payload.lifecycle
  const lineage = async () => {
    const dispatchID = input.payload.dispatchTurn?.current_dispatch_id
    if (!dispatchID) return
    const { findDispatchLineageByDispatchID } = await import("@/engine/dispatch-lineage")
    const row = findDispatchLineageByDispatchID({ taskID, dispatchID })?.payload
    if (
      !row ||
      (input.sessionID && row.child_session_id !== input.sessionID) ||
      row.target_agent_id !== input.payload.identity.agentID ||
      row.projected_worker_identity.dispatchAdapterID !== adapterID
    )
      return recoveryAuthorityError(`Dispatch-stage ${adapterID} no longer owns dispatch ${dispatchID}.`)
    return row
  }

  const createCollector = async () => {
    input.signal?.throwIfAborted()
    switch (adapterID) {
      case "architect":
        return (await import("@/architect/agent")).ArchitectAgent.createTurnOutputTools(taskID).outputToolKit
      case "analyze_intent":
        return (await import("@/intent-analysis/output-tools")).createIntentOutputTools()
      case "fact_check":
        return (await import("@/fact-check/tools")).createFactCheckOutputTools()
      case "workload_analysis":
        return (await import("@/goal-workload-analyst/output-tools")).createGoalWorkloadOutputTools({
          knownGoalIDs: input.payload.dispatchTurn?.delivery_slice_revision_ids ?? [],
        })
      case "frontend_research":
      case "deep_research": {
        const row = adapterID === "frontend_research" ? await lineage() : undefined
        if (adapterID === "frontend_research" && !row) {
          return recoveryAuthorityError(
            "Frontend research recovery requires a dispatch lineage with primary source authority.",
          )
        }
        const expectedWebpageSourceUrl = row
          ? resolveFrontendResearchPrimarySource(DispatchAdapterInputSchemas.frontend_research.parse(row.adapter_input))
          : undefined
        return (await import("@/research/output-tools")).createResearchOutputTools({ expectedWebpageSourceUrl })
      }
      case "requirements": {
        const { createRequirementsOutputToolFactory } = await import("@/requirements/output-tools")
        return createRequirementsOutputToolFactory({ taskID: input.payload.lifecycle.taskID })
      }
      case "frontend_design": {
        const options = effectfulInput("capture_frontend_visual_evidence")
        if (!options) return
        const { createFrontendDesignToolKit } = await import("@/frontend-design/agent")
        return createFrontendDesignToolKit(options as Parameters<typeof createFrontendDesignToolKit>[0])
      }
      case "visual_qa": {
        const options = effectfulInput("register_visual_qa_problem_dom_region")
        if (!options) return
        const { createVisualQaOutputTools } = await import("@/visual-qa/output-tools")
        return createVisualQaOutputTools(options)
      }
      case "integrity": {
        const team = await import("@/integrity/team-agent")
        const { completeArtifactReadLocatorsForSession } = await import("./artifact-read-facts")
        const { projectIntegrityPromptFacts } = await import("@/integrity/fact-projection")
        const row = await lineage()
        const args = row && DispatchAdapterInputSchemas.integrity.parse(row.adapter_input)
        const sessionID = row?.child_session_id ?? input.sessionID
        const factRefs = () => ({
          taskID,
          instruction: args?.reason ?? "Review the selected Integrity facts.",
          goalIDs: args?.goal_ids ?? [],
          attachmentRefs: args?.attachment_refs ?? [],
          artifactLocators: sessionID ? completeArtifactReadLocatorsForSession(sessionID) : [],
        })
        return team.createSingleSessionIntegrityToolKit({
          factRefs,
          requirements: () => projectIntegrityPromptFacts(factRefs()).requirements,
          signal: input.signal,
          agentID: input.payload.identity.agentID,
          collector: team.emptyConsensusCollector(),
        })
      }
    }
  }

  // Concurrent leaf requests must share the entire replay, including its failure.
  const collector = lazy(async () => {
    const factory = await createCollector()
    if (factory)
      await replayCollectorHistory(
        factory.materializeExact,
        "restoreCaptureReceipt" in factory ? factory.restoreCaptureReceipt : undefined,
      )
    return factory
  })

  const materializeCollectorExact = async (toolID: string): Promise<AITool> => {
    assertCollectorBinding(toolID)
    const exact = await (await collector())?.materializeExact(toolID)
    if (exact) return exact
    return recoveryAuthorityError(`Dispatch-stage collector ${adapterID}:${toolID} has no exact recovery factory.`)
  }

  const materializeProjectedRuntimeExact = async (toolID: string): Promise<AITool | undefined> => {
    if (adapterID === "frontend_design") {
      return (await collector())?.materializeExact(toolID)
    }
    if (adapterID === "visual_qa") {
      return (await import("@/visual-qa/agent")).createVisualQaEvidenceToolExact(toolID, {
        agentID: input.payload.identity.agentID,
        taskID,
        signal: input.signal,
      })
    }
    if (adapterID === "frontend_research") {
      return (await import("@/research/agent")).createResearchWebpageEvidenceToolExact(
        toolID,
        input.payload.identity.agentID,
        { taskID, signal: input.signal },
      )
    }
    return undefined
  }

  return { materializeCollectorExact, materializeProjectedRuntimeExact }
}
