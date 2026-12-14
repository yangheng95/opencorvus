import { capabilityRef, CapabilityRefCodec, type CapabilityRef } from "@opencorvus-ai/util/capability-ref"
import { bindHarnessProjection, harnessGrantedRefs } from "../../src/capability/harness-projection"
import { CAPABILITY_SEARCH_MAX_ITEMS } from "../../src/capability/descriptor"
import type { Config } from "../../src/config/config"
import { Identifier } from "../../src/id/id"
import type { Provider } from "../../src/provider/provider"
import { Message, Session } from "../../src/session"
import { SessionLoop } from "../../src/session/loop"
import { MessageStore } from "../../src/session/message-store"
import type { SessionProcessor } from "../../src/session/processor"
import { SessionRuntimeContractStore } from "../../src/session/runtime-contract"
import type { SessionAgentRuntime } from "../../src/agent/session-agent-runtime"
import { RuntimeCapabilityCatalog } from "../../src/tool/capability-runtime-catalog"
import { ToolRegistry } from "../../src/tool/registry"
import { CapabilityRules } from "../../src/capability/rules"
import { visibleExecutionToolIDs } from "../../src/tool/execution-surface"
import type { ProviderToolNameOwner } from "../../src/tool/provider-name-authority"
import { jsonSchema, tool, type Tool as AITool } from "ai"
import { capabilityRevealOccurrenceParts, normalizedProviderToolDefinition } from "../../src/capability/reveal-owner"
import {
  CAPABILITY_REVEAL_RECEIPT_METADATA_KEY,
  capabilityRevealBaseDefinitions,
  foldCapabilityRevealReceipts,
} from "../../src/capability/reveal-receipt"
import { routineToolRefs } from "../../src/capability/routine-tools"

export const workRoutineNames = [
  "capability_search",
  "bash",
  "code_intel",
  "create_continuous_goal",
  "delegate_agent",
  "edit",
  "get_continuous_goal",
  "glob",
  "list",
  "memory",
  "panel_wake_mission",
  "process",
  "question",
  "read",
  "run_script",
  "search_code",
  "todo",
  "update_continuous_goal",
  "webfetch",
  "websearch",
  "work_artifact_inspect",
  "write",
  "skill",
]

export async function bindTestCapabilityOccurrence(input: {
  config: Config.Info
  model: Provider.Model
  session: Session.Info
  assistant: Message.Assistant
  agent: SessionAgentRuntime
  agentID: string
  messages: Message.WithParts[]
  includeMcpTools?: boolean
  tools?: Record<string, boolean>
  reservedProviderTools?: readonly { name: string; owner: ProviderToolNameOwner; tool: AITool }[]
}) {
  const parent = await MessageStore.get({ sessionID: input.session.id, messageID: input.assistant.parentID })
  if (!parent.parts.some((part) => part.type === "text")) {
    await Session.updatePart({
      id: Identifier.ascending("part"),
      sessionID: input.session.id,
      messageID: parent.info.id,
      type: "text",
      text: "Test capability occurrence.",
      kind: "user_content",
    })
  }
  const runtimeContract = SessionRuntimeContractStore.get(input.session.id)
  const grants = await SessionLoop.resolveOccurrenceHarnessGrants({
    runtimeContract,
    agentID: input.agentID,
    session: input.session,
    agent: input.agent,
    config: input.config,
    includeMcpTools: input.includeMcpTools,
  })
  const executableRefs = harnessGrantedRefs(grants, "execute")
  const registryIDs = executableRefs
    .filter((ref) => ref.kind === "tool" && ref.owner_ref === "tool-registry")
    .map((ref) => ref.local_ref)
  const projectableRegistryIDs = await ToolRegistry.projectableRuntimeToolIDs(
    { providerID: input.model.providerID, modelID: input.model.api.id },
    input.agent,
    input.config,
    registryIDs,
  )
  const permission = CapabilityRules.merge(input.agent.permission, input.session.permission)
  const executionToolIDs = visibleExecutionToolIDs({
    toolIDs: [
      ...projectableRegistryIDs,
      ...executableRefs
        .filter((ref) => ref.kind === "mcp_tool" || (ref.kind === "tool" && ref.owner_ref !== "tool-registry"))
        .map((ref) => ref.local_ref),
    ],
    permission,
    switches: input.tools,
  })
  const occurrenceAssistant = {
    ...input.assistant,
    acceptedInputMessageIDs: [input.assistant.parentID],
  }
  await Session.beginAssistantReply(occurrenceAssistant)
  const liveCatalog = await RuntimeCapabilityCatalog.snapshot({
    config: input.config,
    sessionID: input.session.id,
    agentID: input.agentID,
    executionToolIDs,
    harnessGrants: grants,
    permission,
    toolSwitches: input.tools,
  })
  const permanentRefs = routineToolRefs({
    harness: grants,
    visibleToolIDs: executionToolIDs,
  })
  const harnessProjection = bindHarnessProjection(grants, {
    catalogRevision: liveCatalog.snapshot.catalog_revision,
  })
  return {
    grants,
    liveCatalog,
    permanentRefs,
    harnessProjection,
    ref(localRef: string): CapabilityRef {
      const matches = harnessGrantedRefs(grants, "execute").filter(
        (ref) => ref.kind !== "capability_set" && ref.local_ref === localRef,
      )
      if (matches.length !== 1) {
        throw new Error(`Test Harness grants ${matches.length} exact refs for ${JSON.stringify(localRef)}.`)
      }
      return matches[0]!
    },
  }
}

export async function resolveTestCapabilityTools(input: {
  config: Config.Info
  model: Provider.Model
  session: Session.Info
  assistant: Message.Assistant
  processor: SessionProcessor.Info
  agent: SessionAgentRuntime
  agentID: string
  messages: Message.WithParts[]
  activeLocalRefs?: readonly string[]
  tools?: Record<string, boolean>
  includeMcpTools?: boolean
  extra?: Record<string, unknown>
  reservedProviderToolNames?: readonly { name: string; owner: ProviderToolNameOwner }[]
  reservedProviderTools?: readonly { name: string; owner: ProviderToolNameOwner; tool: AITool }[]
}): Promise<{ tools: Record<string, AITool>; occurrence: Awaited<ReturnType<typeof bindTestCapabilityOccurrence>> }> {
  const reservedProviderTools =
    input.reservedProviderTools ??
    (input.reservedProviderToolNames ?? []).map((reservation) => ({
      ...reservation,
      tool: tool({
        description: `Reserved Provider Tool ${reservation.name}.`,
        inputSchema: jsonSchema({ type: "object", additionalProperties: false }),
        async execute() {
          return { output: "reserved", title: reservation.name, metadata: {} }
        },
      }),
    }))
  const occurrence = await bindTestCapabilityOccurrence({ ...input, reservedProviderTools })
  const resolve = () =>
    SessionLoop.resolveTools({
      agent: input.agent,
      agentID: input.agentID,
      model: input.model,
      session: input.session,
      processor: input.processor,
      messages: input.messages,
      config: input.config,
      tools: input.tools,
      includeMcpTools: input.includeMcpTools,
      extra: input.extra,
      harnessGrants: occurrence.grants,
      liveCatalog: occurrence.liveCatalog,
      occurrenceID: input.assistant.parentID,
      reservedProviderTools,
    })
  let tools = await resolve()
  const searchTool = tools.capability_search
  if (!searchTool) throw new Error("Test occurrence has no capability_search Tool.")
  const permanentNameSet = new Set([
    "capability_search",
    ...occurrence.permanentRefs.map((ref) => ref.local_ref),
  ])
  const baseProviderNames = Object.keys(tools).filter(
    (name) =>
      permanentNameSet.has(name) && !reservedProviderTools.some((reservation) => reservation.name === name),
  )
  const baseDefinition = capabilityRevealBaseDefinitions([
    ...baseProviderNames.map((name) => normalizedProviderToolDefinition(name, tools[name]!)),
    ...reservedProviderTools.map((reservation) => normalizedProviderToolDefinition(reservation.name, reservation.tool)),
  ])
  const prior = foldCapabilityRevealReceipts({
    occurrenceID: input.assistant.parentID,
    parts: await capabilityRevealOccurrenceParts({
      sessionID: input.session.id,
      occurrenceID: input.assistant.parentID,
    }),
    baseDefinition,
  })
  const activeRefs = [...new Set(input.activeLocalRefs ?? [])]
    .filter((localRef) => !baseProviderNames.includes(localRef))
    .map((localRef) => occurrence.ref(localRef))
    .filter((ref) => !prior.active.has(CapabilityRefCodec.encode(ref)))
  for (let offset = 0; offset < activeRefs.length; offset += CAPABILITY_SEARCH_MAX_ITEMS) {
    const exactRefs = activeRefs.slice(offset, offset + CAPABILITY_SEARCH_MAX_ITEMS)
    const search = tools.capability_search
    if (!search?.execute) throw new Error("Test occurrence has no capability_search Tool.")
    const revealResult = (await search.execute(
      { queries: [""], exact_refs: exactRefs, limit: CAPABILITY_SEARCH_MAX_ITEMS },
      {
        toolCallId: `call_test_reveal_${offset}_${Identifier.ascending("part")}`,
        messages: [],
        abortSignal: new AbortController().signal,
      },
    )) as { metadata?: Record<string, unknown> }
    const receipt = revealResult.metadata?.[CAPABILITY_REVEAL_RECEIPT_METADATA_KEY] as
      | { occurrence_id?: unknown }
      | undefined
    if (receipt?.occurrence_id !== input.assistant.parentID) {
      throw new Error(
        `Test reveal occurrence mismatch: ${String(receipt?.occurrence_id)} != ${input.assistant.parentID}.`,
      )
    }
    tools = await resolve()
  }
  return { tools, occurrence }
}

export function platformToolRef(localRef: string): CapabilityRef {
  return capabilityRef({ kind: "tool", source: "platform", owner_ref: "tool-registry", local_ref: localRef })
}
