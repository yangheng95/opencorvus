import z from "zod"
import { isProjectedWorkerRuntimeContract, type SessionRuntimeContract } from "@/session/runtime-contract"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import { DispatchAdapterContractRegistry } from "@/agent/dispatch-adapter-contract"
import type { CapabilityCatalogSnapshot as CapabilityCatalogSnapshotValue } from "./catalog"
import { capabilityRef, CapabilityRef, CapabilityRefCodec } from "@opencorvus-ai/util/capability-ref"
import { canonicalDigestSource, canonicalJSONValue, compareCanonicalStrings } from "@/util/canonical-digest"

const SHA256 = /^[a-f0-9]{64}$/

const EffectfulStageToolBindingV2 = z
  .object({
    ref: CapabilityRef,
    materializer_binding_digest: z.string().regex(SHA256),
  })
  .strict()

const CollectorStageToolBindingV2 = z
  .object({
    ref: CapabilityRef,
    reducer_version: z.number().int().positive(),
    toolkit_input_refs: z.array(z.string().min(1)),
    toolkit_input_digest: z.string().regex(SHA256),
  })
  .strict()

export const DispatchStageOccurrenceBindingV2 = z
  .object({
    kind: z.literal("dispatch_stage"),
    adapter_id: z.string().min(1),
    adapter_abi_version: z.number().int().positive(),
    dispatch_turn_digest: z.string().regex(SHA256),
    effectful_tools: z.array(EffectfulStageToolBindingV2),
    collector_tools: z.array(CollectorStageToolBindingV2),
  })
  .strict()
  .superRefine((binding, context) => {
    if (!DispatchAdapterContractRegistry.isID(binding.adapter_id)) {
      context.addIssue({ code: "custom", path: ["adapter_id"], message: "Unknown dispatch adapter." })
      return
    }
    const adapter = DispatchAdapterContractRegistry.get(binding.adapter_id)
    if (binding.adapter_abi_version !== adapter.abiVersion) {
      context.addIssue({
        code: "custom",
        path: ["adapter_abi_version"],
        message: `Dispatch adapter ABI must equal ${adapter.abiVersion}.`,
      })
    }
    const refs = new Set<string>()
    for (const [group, tools] of [
      ["effectful_tools", binding.effectful_tools],
      ["collector_tools", binding.collector_tools],
    ] as const) {
      for (const [index, tool] of tools.entries()) {
        if (tool.ref.kind !== "tool" || tool.ref.owner_ref !== `dispatch-stage:${binding.adapter_id}`) {
          context.addIssue({
            code: "custom",
            path: [group, index, "ref"],
            message: "Dispatch-stage occurrence bindings require an exact stage-owned Tool ref.",
          })
        }
        const encoded = CapabilityRefCodec.encode(tool.ref)
        if (refs.has(encoded)) {
          context.addIssue({ code: "custom", path: [group, index, "ref"], message: `Duplicate stage Tool ${encoded}.` })
        }
        refs.add(encoded)
        if (
          group === "collector_tools" &&
          "reducer_version" in tool &&
          tool.reducer_version !== DispatchAdapterContractRegistry.collectorReducerVersion(binding.adapter_id)
        ) {
          context.addIssue({
            code: "custom",
            path: [group, index, "reducer_version"],
            message: "Collector reducer version does not match the dispatch adapter contract.",
          })
        }
      }
    }
  })
export type DispatchStageOccurrenceBindingV2 = z.infer<typeof DispatchStageOccurrenceBindingV2>

export const McpToolParentBindingV2 = z
  .object({
    tool_ref: CapabilityRef,
    server_ref: CapabilityRef,
  })
  .strict()
  .superRefine((binding, context) => {
    if (binding.tool_ref.kind !== "mcp_tool") {
      context.addIssue({ code: "custom", path: ["tool_ref"], message: "MCP child binding requires mcp_tool." })
    }
    if (binding.server_ref.kind !== "mcp_server") {
      context.addIssue({ code: "custom", path: ["server_ref"], message: "MCP child binding requires mcp_server." })
    }
  })
export type McpToolParentBindingV2 = z.infer<typeof McpToolParentBindingV2>

export type LiveCapabilityCatalog = Readonly<{
  snapshot: CapabilityCatalogSnapshotValue
  mcpToolParentBindings: readonly McpToolParentBindingV2[]
}>

export function durableToolkitInputRefs(payload: WorkerTurnDescriptor.Payload): string[] {
  const refs = [
    `task:${payload.lifecycle.taskID}`,
    `message:${payload.messageAuthority.user_message_id}`,
    ...(payload.lifecycle.attemptID ? [`attempt:${payload.lifecycle.attemptID}`] : []),
  ]
  const turn = payload.dispatchTurn
  if (turn) {
    refs.push(
      `dispatch:${turn.current_dispatch_id}`,
      `workflow-occurrence:${turn.workflow_occurrence_id}`,
      ...(turn.workflow_node_id ? [`workflow-node:${turn.workflow_node_id}`] : []),
      ...turn.delivery_slice_revision_ids.map((id) => `delivery-slice:${id}`),
      ...turn.evidence_locators.map((locator) => `evidence:${canonicalJSONValue(locator)}`),
    )
  }
  return [...new Set(refs)].sort(compareCanonicalStrings)
}

export function deriveDispatchStageOccurrenceBindings(
  contract: SessionRuntimeContract | undefined,
): DispatchStageOccurrenceBindingV2[] {
  if (!contract || !isProjectedWorkerRuntimeContract(contract)) return []
  const descriptor = WorkerTurnDescriptor.get({
    id: contract.identity.workerTurnDescriptorID,
    sessionID: contract.identity.sessionID,
  })
  if (!descriptor || descriptor.hash !== contract.identity.workerTurnDescriptorHash) {
    throw new Error(
      `Catalog occurrence cannot resolve exact Worker Turn descriptor ${contract.identity.workerTurnDescriptorID}`,
    )
  }
  return deriveDispatchStageOccurrenceBindingsFromPayload(descriptor.payload)
}

export function deriveDispatchStageOccurrenceBindingsFromPayload(
  payload: WorkerTurnDescriptor.Payload,
): DispatchStageOccurrenceBindingV2[] {
  const adapterID = payload.identity.dispatchAdapterID
  const ownerRef = `dispatch-stage:${adapterID}`
  const stageRef = (toolID: string) =>
    capabilityRef({ kind: "tool", source: "platform", owner_ref: ownerRef, local_ref: toolID })
  const materializers = payload.tools.stageMaterializers
  const effectful = Object.keys(materializers).sort(compareCanonicalStrings)
  const effectfulSet = new Set(effectful)
  const stageOwnedSet = new Set(payload.tools.stageOwned)
  if (stageOwnedSet.size !== payload.tools.stageOwned.length) {
    throw new Error(`Catalog dispatch stage ${adapterID} repeats a stage-owned Tool ID`)
  }
  for (const toolID of effectful) {
    if (!stageOwnedSet.has(toolID)) {
      throw new Error(`Catalog dispatch stage materializer ${toolID} is outside its stage-owned Tool set`)
    }
  }
  const collectors = payload.tools.stageOwned
    .filter((toolID) => !effectfulSet.has(toolID))
    .sort(compareCanonicalStrings)
  const toolkitInputRefs = durableToolkitInputRefs(payload)
  const dispatchTurnDigest = canonicalDigestSource("dispatch-stage-turn-v1", payload.dispatchTurn ?? null).sha256
  const reducerVersion = DispatchAdapterContractRegistry.collectorReducerVersion(adapterID)
  return [
    DispatchStageOccurrenceBindingV2.parse({
      kind: "dispatch_stage",
      adapter_id: adapterID,
      adapter_abi_version: payload.identity.dispatchAdapterABIVersion,
      dispatch_turn_digest: dispatchTurnDigest,
      effectful_tools: effectful.map((toolID) => ({
        ref: stageRef(toolID),
        materializer_binding_digest: canonicalDigestSource(
          "dispatch-stage-effectful-materializer-v1",
          materializers[toolID],
        ).sha256,
      })),
      collector_tools: collectors.map((toolID) => ({
        ref: stageRef(toolID),
        reducer_version: reducerVersion,
        toolkit_input_refs: toolkitInputRefs,
        toolkit_input_digest: canonicalDigestSource("dispatch-stage-toolkit-input-v1", {
          tool_id: toolID,
          reducer_version: reducerVersion,
          refs: toolkitInputRefs,
          dispatch_turn: payload.dispatchTurn ?? null,
        }).sha256,
      })),
    }),
  ]
}
