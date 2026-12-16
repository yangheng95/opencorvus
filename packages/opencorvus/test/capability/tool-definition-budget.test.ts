import { afterAll, describe, expect, spyOn, test } from "bun:test"
import { tool as aiTool } from "ai"
import path from "node:path"
import { DispatchAdapterContractRegistry, type AgentDispatchAdapterID } from "../../src/agent/dispatch-adapter-contract"
import { AgentToolPool } from "../../src/agent/tool-pool-contract"
import { PrimaryAssistantRegistry } from "../../src/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "../../src/agent/session-agent-runtime"
import { normalizedProviderToolDefinition } from "../../src/capability/reveal-owner"
import { Config } from "../../src/config/config"
import { EffectiveConfig } from "../../src/config/effective"
import { ExpertSquadPackageManager } from "../../src/expert-squad/manager"
import { PromptProfileResolver } from "../../src/expert-squad/prompt-profile-resolver"
import { Identifier } from "../../src/id/id"
import { createDispatchAgentTool, type DispatchAdapterExecutors } from "../../src/orchestrator/dispatch-agent-tool"
import { createDispatchAgentsTool } from "../../src/orchestrator/dispatch-agents-tool"
import { Instance } from "../../src/project/instance"
import type { Provider } from "../../src/provider/provider"
import { Session } from "../../src/session"
import { ensureMissionSession } from "../../src/mission/session"
import { SessionProcessor } from "../../src/session/processor"
import { SessionLoop } from "../../src/session/loop"
import { MessageStore } from "../../src/session/message-store"
import { CapabilitySearchTool } from "../../src/tool/capability-search"
import { createAiSdkToolFromInfo } from "../../src/tool/ai-sdk-adapter"
import { ToolRegistry } from "../../src/tool/registry"
import { NATIVE_MISSION_TRANSPORT_TOOL_IDS } from "../../src/tool/tool-id-catalog"
import {
  CAPABILITY_SEARCH_INITIAL_MAX_CHARS,
  CAPABILITY_SEARCH_INITIAL_MAX_TOKENS,
  CAPABILITY_REVEAL_RECEIPT_METADATA_KEY,
  capabilityRevealBaseDefinitions,
  providerToolDefinitionChars,
  providerToolDefinitionTokens,
} from "../../src/capability/reveal-receipt"
import { Token } from "../../src/util/token"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { resolveTestCapabilityTools } from "../fixture/capability-occurrence"

const lightPackageRoot = path.resolve(import.meta.dir, "../../../../expert-squads/builtin/light")

function providerModels(): Provider.Model[] {
  const common = {
    limit: { context: 1_000_000, input: 900_000, output: 4_096 },
    cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
    capabilities: {
      toolcall: true,
      attachment: false,
      reasoning: true,
      temperature: false,
      input: { text: true, image: false, audio: false, video: false },
      output: { text: true, image: false, audio: false, video: false },
    },
    options: {},
  }
  return [
    {
      ...common,
      id: "claude-light-budget",
      providerID: "anthropic",
      name: "Anthropic Light budget",
      api: { id: "claude-light-budget", npm: "@ai-sdk/anthropic" },
    },
    {
      ...common,
      id: "gpt-light-budget",
      providerID: "openai",
      name: "OpenAI strict Light budget",
      api: { id: "gpt-light-budget", npm: "@ai-sdk/openai" },
    },
  ] as Provider.Model[]
}

function fiveMemberLightFrontier() {
  const targets = ["light-planner", "light-investigator", "light-planner", "light-investigator", "light-planner"]
  return {
    team: targets.map((target, index) => ({
      name: `budget-member-${index + 1}`,
      target,
      responsibility: `Own budget partition ${index + 1}`,
      boundary: `Use only budget partition ${index + 1}`,
      expected_result: `Return budget result ${index + 1}`,
      depends_on: [],
    })),
    dispatches: targets.map((target, index) => ({
      dispatch: {
        target,
        work_scope: { kind: "task" as const },
        turn:
          index < 2
            ? {
                kind: "initial" as const,
                workflow_subject: { kind: "direct" as const },
                use_worktree: false,
                input: {
                  goal_ids: [],
                  instruction: `Inspect budget partition ${index + 1}`,
                  reason: `Verify the complete Light collection contract ${index + 1}`,
                },
              }
            : {
                kind: "continuation" as const,
                authority: {
                  kind: "prior_dispatch" as const,
                  continuation_dispatch_id: `dsp_light_budget_prior_${index + 1}`,
                },
                guidance: `Continue budget partition ${index + 1}`,
                evidence_locators: [],
              },
      },
    })),
  }
}

afterAll(async () => {
  await resetMemoryDatabase()
})

describe("Provider Tool definition accounting", () => {
  test("normalizes discovery within its initial allowance for Anthropic and strict OpenAI", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const config = await Config.get()
        const runtime = sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("coding", { config }))
        for (const model of providerModels()) {
          const tools = await ToolRegistry.exactRuntimeTools(
            { providerID: model.providerID, modelID: model.id },
            runtime,
            "coding",
            config,
            ["capability_search"],
          )
          expect(tools.map((tool) => tool.id)).toEqual(["capability_search"])
          const info = tools[0]!
          const definition = normalizedProviderToolDefinition(
            "capability_search",
            SessionLoop.prepareProviderTool({
              name: info.id,
              source: "registry",
              model,
              tool: aiTool({ description: info.description, inputSchema: info.parameters }),
            }),
          )
          expect(providerToolDefinitionChars(definition)).toBeLessThanOrEqual(CAPABILITY_SEARCH_INITIAL_MAX_CHARS)
          expect(providerToolDefinitionTokens(definition)).toBeLessThanOrEqual(CAPABILITY_SEARCH_INITIAL_MAX_TOKENS)
        }
      },
    })
  })

  test("accounts for the routine Light collection and accepts its complete five-member input", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await ExpertSquadPackageManager.importDirectory({
          projectDirectory: project.path,
          sourceDirectory: lightPackageRoot,
          replace: false,
          installationScope: "project",
        })
        const config = Config.mergeOverlay(await EffectiveConfig.snapshotCurrent(), {
          prompt_profile: { active: "light" },
        })
        const packageRevision = await PromptProfileResolver.resolveActivePackageRevision({
          projectDirectory: project.path,
          config,
        })
        const projection = await PromptProfileResolver.resolveSkillProjection({
          projectDirectory: project.path,
          config,
          packageRevision,
        })
        const projectedAgents = [...projection.schedulerOnlyAgents, ...projection.projectedAgents]
        expect(projectedAgents.map((agent) => agent.identity.agentID).sort()).toEqual([
          "light-investigator",
          "light-planner",
          "universal-build",
        ])
        const executors = Object.fromEntries(
          DispatchAdapterContractRegistry.ids.map((id) => [
            id,
            async () => {
              throw new Error(`budget validation must not execute ${id}`)
            },
          ]),
        ) as Record<AgentDispatchAdapterID, DispatchAdapterExecutors[AgentDispatchAdapterID]>
        const dispatchAgent = createDispatchAgentTool({
          taskID: "tsk_light_tool_budget",
          projectedAgents,
          executors,
          runDetached: async (run) => run(),
          runDetachedRecovery: async (run) => run(),
          runInWorktree: async ({ run }) => run(),
          openLineage() {
            throw new Error("budget validation stops before lineage creation")
          },
        })
        const dispatchAgents = createDispatchAgentsTool(dispatchAgent)
        const capabilitySearch = await createAiSdkToolFromInfo({
          info: CapabilitySearchTool,
          agent: "orchestrator",
          taskID: "tsk_light_tool_budget",
        })
        const collectionInput = fiveMemberLightFrontier()
        expect(collectionInput.dispatches.map((member) => member.dispatch.turn.kind)).toEqual([
          "initial",
          "initial",
          "continuation",
          "continuation",
          "continuation",
        ])
        const measurements: Array<{ provider: string; chars: number; tokens: number }> = []
        for (const model of providerModels()) {
          const preparedSearch = SessionLoop.prepareProviderTool({
            name: "capability_search",
            source: "registry",
            model,
            tool: capabilitySearch,
          })
          const preparedCollection = SessionLoop.prepareProviderTool({
            name: "dispatch_agents",
            source: "registry",
            model,
            tool: dispatchAgents,
          })
          const searchDefinition = normalizedProviderToolDefinition("capability_search", preparedSearch)
          const collectionDefinition = normalizedProviderToolDefinition("dispatch_agents", preparedCollection)
          const base = capabilityRevealBaseDefinitions([searchDefinition, collectionDefinition])
          expect(base.providerNames).toEqual(["capability_search", "dispatch_agents"])
          expect(base.payloadChars).toBe(
            providerToolDefinitionChars(searchDefinition) + providerToolDefinitionChars(collectionDefinition),
          )
          expect(base.payloadTokens).toBeLessThanOrEqual(model.limit.input!)
          measurements.push({ provider: model.providerID, chars: base.payloadChars, tokens: base.payloadTokens })

          const session = await Session.create({ kind: "orchestrator", title: `${model.providerID} Light budget` })
          const user = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "orchestrator",
            model: { providerID: model.providerID, modelID: model.id },
            time: { created: Date.now() },
          })
          const assistantID = Identifier.ascending("message")
          await Session.updateMessage({
            id: assistantID,
            parentID: user.id,
            sessionID: session.id,
            role: "assistant",
            author: "orchestrator",
            agent: "orchestrator",
            providerID: model.providerID,
            modelID: model.id,
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
            time: { created: Date.now() },
          })
          const partID = Identifier.ascending("part")
          const callID = Identifier.ascending("call")
          await Session.updatePart({
            id: partID,
            sessionID: session.id,
            messageID: assistantID,
            type: "tool",
            callID,
            tool: "dispatch_agents",
            state: { status: "running", input: collectionInput, time: { start: Date.now() } },
          })
          const result = await preparedCollection.execute!(
            collectionInput as never,
            {
              toolCallId: callID,
              messages: [],
              abortSignal: new AbortController().signal,
              opencorvus: {
                sessionID: session.id,
                messageID: assistantID,
                toolCallID: callID,
                toolPartID: partID,
                visibleToolName: "dispatch_agents",
              },
            } as never,
          )
          expect((result as { metadata: { frontier_size: number } }).metadata.frontier_size).toBe(5)
          expect((await MessageStore.parts(assistantID))[0]).toMatchObject({
            id: partID,
            type: "tool",
            tool: "dispatch_agents",
          })
        }
        expect(measurements.map((entry) => entry.provider).sort()).toEqual(["anthropic", "openai"])
      },
    })
  })

  test("accounts for the complete Mission routine base through initial projection and exact re-reveal", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const config = await Config.get()
        const runtime = sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("mission", { config }))
        const expectedNames = [...AgentToolPool.visibleToolIDs(runtime.tools)].sort()
        const requiredNames = [
          ...NATIVE_MISSION_TRANSPORT_TOOL_IDS,
          "capability_search",
          "panel_query_task",
          "panel_query_task_artifacts",
          "panel_read_task_artifact",
          "panel_read_task_dispatch_evidence",
          "panel_read_task_message",
          "panel_complete_mission",
          "panel_block_mission",
          "publish_interactive_artifact",
        ]
        expect(expectedNames).toEqual(expect.arrayContaining(requiredNames))
        for (const model of providerModels()) {
          const session = await ensureMissionSession({
            missionID: "mission-tool-accounting-" + model.providerID,
            defaultCwd: project.path,
            productPillar: "work",
            heldExpertSquadIDs: ["base"],
          })
          const user = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "mission",
            model: { providerID: model.providerID, modelID: model.id },
            time: { created: Date.now() },
          })
          const assistant = {
            id: Identifier.ascending("message"),
            parentID: user.id,
            sessionID: session.id,
            role: "assistant" as const,
            author: "mission",
            agent: "mission",
            providerID: model.providerID,
            modelID: model.id,
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: Date.now() + 1 },
          }
          const processor = SessionProcessor.create({
            assistantMessage: assistant,
            sessionID: session.id,
            model,
            abort: new AbortController().signal,
          })
          const occurrenceInput = {
            config,
            model,
            session,
            assistant,
            processor,
            agent: runtime,
            agentID: "mission",
            messages: await Session.messages({ sessionID: session.id }),
            includeMcpTools: false,
          }
          using estimated = spyOn(Token, "estimate")
          const resolved = await resolveTestCapabilityTools(occurrenceInput)
          expect(Object.keys(resolved.tools)[0]).toBe("capability_search")
          const names = Object.keys(resolved.tools).sort()
          // Each definition charges its exact name, description and schema.
          const measuredNames = estimated.mock.calls.flatMap(([value]) => Object.hasOwn(resolved.tools, value) ? [value] : [])
          expect(measuredNames.sort()).toEqual(names)
          const definitions = Object.entries(resolved.tools).map(([name, tool]) =>
            normalizedProviderToolDefinition(name, tool),
          )
          const chars = definitions.reduce((total, definition) => total + providerToolDefinitionChars(definition), 0)
          const tokens = definitions.reduce((total, definition) => total + providerToolDefinitionTokens(definition), 0)
          const projection = SessionLoop.capabilityProjectionForResolvedTools(resolved.tools)!
          expect({
            names,
            activeNames: projection.active_refs.map((ref) => ref.local_ref).sort(),
            revision: projection.revision,
            chars: projection.active_payload_chars,
            tokens: projection.active_payload_tokens,
          }).toEqual({
            names: expectedNames,
            activeNames: expectedNames,
            revision: 0,
            chars,
            tokens,
          })
          for (const name of requiredNames) expect(typeof resolved.tools[name]!.execute).toBe("function")
          expect(tokens).toBeLessThanOrEqual(model.limit.input!)
          const publication = definitions.find((definition) => definition.name === "publish_interactive_artifact")!
          console.info(
            "Mission initial Provider Tool accounting",
            JSON.stringify({
              provider: model.providerID,
              routineToolCount: names.length,
              chars,
              tokens,
              publicationChars: providerToolDefinitionChars(publication),
              publicationTokens: providerToolDefinitionTokens(publication),
              strict: publication.strict,
              revision: projection.revision,
            }),
          )
          const publicationRef = resolved.occurrence.ref("publish_interactive_artifact")
          const result = (await resolved.tools.capability_search!.execute!(
            { queries: [""], kinds: ["tool"], exact_refs: [publicationRef], limit: 1 },
            {
              toolCallId: "reveal-permanent-publication-" + model.providerID,
              messages: [],
              abortSignal: new AbortController().signal,
            },
          )) as { metadata: Record<string, any> }
          const receipt = result.metadata[CAPABILITY_REVEAL_RECEIPT_METADATA_KEY]
          expect({
            revision: receipt.revision,
            refs: receipt.active_refs,
            chars: receipt.active_payload_chars,
            tokens: receipt.active_payload_tokens,
          }).toEqual({ revision: 1, refs: [publicationRef], chars, tokens })
          const replayed = await resolveTestCapabilityTools(occurrenceInput)
          const replay = SessionLoop.capabilityProjectionForResolvedTools(replayed.tools)!
          expect({
            names: Object.keys(replayed.tools).sort(),
            revision: replay.revision,
            chars: replay.active_payload_chars,
            tokens: replay.active_payload_tokens,
          }).toEqual({ names: expectedNames, revision: 1, chars, tokens })
        }
      },
    })
  })
})
