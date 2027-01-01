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
import { routineSurfaceForResolvedTools } from "../../src/tool/surface-resolver"
import type { ProviderToolNameOwner } from "../../src/tool/provider-name-authority"
import { jsonSchema, tool, type Tool as AITool } from "ai"
import { CAPABILITY_REVEAL_RECEIPT_METADATA_KEY } from "../../src/capability/reveal-receipt"

export const missionRoutineNames = [
  "apply_patch",
  "bash",
  "capability_search",
  "code_intel",
  "create_continuous_goal",
  "edit",
  "external_code_search",
  "get_continuous_goal",
  "glob",
  "list",
  "memory",
  "mission_skill",
  "mission_state",
  "panel_block_mission",
  "panel_cancel_task",
  "panel_complete_mission",
  "panel_create_task",
  "panel_expert_squad_inspect",
  "panel_extend_task_acceptance",
  "panel_multica_catalog",
  "panel_query_task",
  "panel_query_task_artifacts",
  "panel_read_task_artifact",
  "panel_read_task_dispatch_evidence",
  "panel_read_task_message",
  "panel_respond_interaction",
  "panel_resume_task",
  "process",
  "publish_interactive_artifact",
  "question",
  "read",
  "run_script",
  "schedule",
  "scheduler_message",
  "search_code",
  "skill_market",
  "todo",
  "update_continuous_goal",
  "wait",
  "webfetch",
  "websearch",
  "work_artifact_inspect",
  "write",
].sort()

export const workRoutineNames = [
  "capability_search",
  "apply_patch",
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
}) {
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
  await Session.beginAssistantReply({ ...input.assistant, acceptedInputMessageIDs: [input.assistant.parentID] })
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
      harnessGrants: grants,
      occurrenceID: input.assistant.parentID,
      reservedProviderTools,
    })
  let tools = await resolve()
  const { catalog: liveCatalog } = routineSurfaceForResolvedTools(tools)
  const occurrence = {
    grants,
    liveCatalog,
    harnessProjection: bindHarnessProjection(grants, { catalogRevision: liveCatalog.snapshot.catalog_revision }),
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
  const projection = SessionLoop.capabilityProjectionForResolvedTools(tools)!
  const active = new Set(projection.active_refs.map(CapabilityRefCodec.encode))
  const activeRefs = [...new Set(input.activeLocalRefs ?? [])]
    .map((localRef) => occurrence.ref(localRef))
    .filter((ref) => !active.has(CapabilityRefCodec.encode(ref)))
  for (let offset = 0; offset < activeRefs.length; offset += CAPABILITY_SEARCH_MAX_ITEMS) {
    const exactRefs = activeRefs.slice(offset, offset + CAPABILITY_SEARCH_MAX_ITEMS)
    const search = tools.capability_search
    if (!search?.execute) throw new Error("Test occurrence has no capability_search Tool.")
    const revealResult = (await search.execute(
      { queries: [""], exact_refs: exactRefs, limit: CAPABILITY_SEARCH_MAX_ITEMS },
      {
        toolCallId: `call_test_reveal_${offset}_${Identifier.ascending("part")}`,
        context: {},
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
