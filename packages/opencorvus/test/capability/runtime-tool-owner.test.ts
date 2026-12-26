import { textSHA256 } from "@/expert-squad/projection-hash"
import { createStageToolMaterializerBinding } from "@/agent/stage-tool-materializer"
import { describe, expect, spyOn, test } from "bun:test"
import * as Runner from "@/agent/runner"
import { VisualQaAgent } from "@/visual-qa/agent"
import { tool, type Tool as AITool } from "ai"
import { Identifier } from "@/id/id"
import { requireTask } from "@/engine/store"
import { Session } from "@/session"
import { MessageStore } from "@/session/message-store"
import { Database } from "@/storage/db"
import { createEngineGitCheckpointTask, prepareDirectoryTaskBinding } from "../fixture/engine-git"
import { createRequirementsOutputToolFactory } from "@/requirements/output-tools"
import type { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import z from "zod"
import {
  bindRuntimeToolFactories,
  createRuntimeToolOwner,
} from "../../src/session/runtime-tool-owner"
import {
  compareDispatchStageCollectorHistory,
  createRecoveredDispatchStageToolFactory,
  DispatchStageRecoveryAuthorityError,
} from "../../src/agent/dispatch-stage-tool-factory"
import { DispatchAdapterContractRegistry } from "../../src/agent/dispatch-adapter-contract"
import { deriveDispatchStageOccurrenceBindingsFromPayload, durableToolkitInputRefs } from "../../src/capability/catalog-binding"
import { canonicalDigestSource } from "../../src/util/canonical-digest"
import { compareCanonicalStrings } from "../../src/util/canonical-digest"
import { capabilityRef } from "@opencorvus-ai/util/capability-ref"
import { createFrontendDesignOutputTools } from "../../src/frontend-design/output-tools"
import { createVisualQaOutputTools } from "../../src/visual-qa/output-tools"
import {
  createSingleSessionIntegrityToolKit,
  emptyConsensusCollector,
} from "../../src/integrity/team-agent"
import { ToolRegistry } from "@/tool/registry"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { Config } from "@/config/config"
import { createResearchOutputTools } from "@/research/output-tools"
import { Instance } from "../../src/project/instance"
import { memoryDirectory } from "../fixture/memory"
import { PermissionAuthority } from "../../src/permission/authority"

describe("exact Runtime Tool factory owner", () => {
  test("orders keyed and legacy collector history by one canonical total order", () => {
    const legacyIDs = ["é", "a\0tail", "中", "a", "A"]
    const forward = legacyIDs
      .map((id) => ({ id }))
      .sort(compareDispatchStageCollectorHistory)
      .map((part) => part.id)
    const reversed = [...legacyIDs]
      .reverse()
      .map((id) => ({ id }))
      .sort(compareDispatchStageCollectorHistory)
      .map((part) => part.id)
    expect(forward).toEqual([...legacyIDs].sort(compareCanonicalStrings))
    expect(reversed).toEqual(forward)

    const keyed = {
      id: "z",
      orderKey: "v1:0000000000000001:0000000000000031:0000000000000000:part:z",
    }
    expect([legacyIDs[0] ? { id: legacyIDs[0] } : { id: "legacy" }, keyed].sort(compareDispatchStageCollectorHistory)[0]).toEqual(keyed)
  })

  test("materializes only the selected leaf and rebuilds only the active leaf on the next owner", async () => {
    const materialized: string[] = []
    const owner = () =>
      createRuntimeToolOwner({
        leaves: bindRuntimeToolFactories({
          toolIDs: ["alpha", "beta"],
          kind: "stage",
          factoryInput: (toolID) => ({ reducer_version: 1, tool_id: toolID }),
          materialize: (toolID) => {
            materialized.push(toolID)
            return tool({
              description: toolID,
              inputSchema: z.object({}).strict(),
              execute: async () => toolID,
            })
          },
        }),
      })

    const first = owner()
    expect((await first.exact("alpha"))?.description).toBe("alpha")
    expect(materialized).toEqual(["alpha"])

    const nextStep = owner()
    expect((await nextStep.exact("alpha"))?.description).toBe("alpha")
    expect(materialized).toEqual(["alpha", "alpha"])
  })

  test("constructs only the requested Frontend, Visual QA, and Integrity collector leaf", async () => {
    const frontendMaterialized: string[] = []
    const frontend = createFrontendDesignOutputTools(
      { mode: "greenfield_original", taskID: "task_frontend_exact" },
      (toolID) => {
        frontendMaterialized.push(toolID)
      },
    )
    expect(frontend.materializeExact("update_frontend_basics")?.description).toContain("frontend result basics")
    expect(frontendMaterialized).toEqual(["update_frontend_basics"])

    const visualMaterialized: string[] = []
    const visual = createVisualQaOutputTools({}, (toolID) => {
      visualMaterialized.push(toolID)
    })
    expect(visual.materializeExact("register_visual_qa_check_item")?.description).toContain("Visual QA check item")
    expect(visualMaterialized).toEqual(["register_visual_qa_check_item"])

    const integrityMaterialized: string[] = []
    const integrity = await createSingleSessionIntegrityToolKit({
      agentID: "integrity-exact",
      collector: emptyConsensusCollector(),
      onToolMaterialized: (toolID) => {
        integrityMaterialized.push(toolID)
      },
    })
    expect((await integrity.materializeExact("register_integrity_check_item"))?.description).toContain(
      "Integrity check item",
    )
    expect(integrityMaterialized).toEqual(["register_integrity_check_item"])
  })

  test("visual review guidance follows the enabled tools of each dispatch", async () => {
    const boundary = new Error("Captured worker prompt")
    const prompts: string[] = []
    using runner = spyOn(Runner, "runAgentSession").mockImplementation(async run => {
      const stage = DispatchAdapterContractRegistry.privateStageToolIDs("visual_qa")
      expect(run.toolKit.stageOwnedToolIDs).toEqual(stage)
      const tools = new Set([...stage, "browser_preview", "browser_preview_capture"])
      prompts.push(await run.buildUserPrompt(tools))
      tools.add("browser_preview_layout_geometry")
      prompts.push(await run.buildUserPrompt(tools))
      throw boundary
    })
    await expect(VisualQaAgent.analyze({
      taskID: "task_visual_prompt", agentID: "reviewer", workScope: { kind: "task" },
      taskTitle: "Inspect navigation", taskRequest: "Check spacing", reason: "Review layout",
      packageRevision: {
        scope: "built_in", projectID: null, namespace: "builtin", id: "advanced",
        version: "2026.12.19.1", packageDigest: "a".repeat(64),
      },
    })).rejects.toBe(boundary)
    const [basic, measured] = prompts.map(prompt => prompt.split("\n\n"))
    const task = basic!.findIndex(section => section === "# Task")
    expect(basic![task - 1]).toStartWith("Tool result acceptance discipline")
    expect(measured).toEqual([
      ...basic!.slice(0, task),
      expect.stringContaining("`browser_preview_layout_geometry`"),
      ...basic!.slice(task),
    ])
  })

  test("research adapters project the shared collector surface", () => {
    const tools = createResearchOutputTools({})
    for (const id of ["frontend_research", "deep_research"]) {
      const names = DispatchAdapterContractRegistry.privateStageToolIDs(id)
      expect(names).toContain("update_research_evidence")
      expect(names).toContain("inspect_research_result_status")
      for (const name of names) expect(tools.materializeExact(name)?.execute).toBeFunction()
    }
  })

  test("the registry materializes the requested read leaf", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const config = await Config.get()
        const runtime = sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("coding", { config }))
        const leaves = await ToolRegistry.exactRuntimeTools(
          { providerID: "test", modelID: "test" }, runtime, "coding", config, ["read"],
        )
        expect(leaves.map(leaf => leaf.id)).toEqual(["read"])
        expect(leaves[0]!.parameters.parse({ filePath: "notes.txt" })).toMatchObject({ filePath: "notes.txt" })
      },
    })
  })

  test("reconstructs a non-requirements mixed adapter collector from its occurrence binding", async () => {
    const toolID = "register_visual_qa_check_item"
    const taskID = "task_visual_recovery"
    const stageOwned = [toolID, "register_visual_qa_problem_dom_region"]
    const payload: WorkerTurnDescriptor.Payload = {
      identity: {
        agentID: "visual-reviewer", baseRole: "visual-qa", sessionKind: "visual-qa",
        dispatchAdapterID: "visual_qa", runtimeTemplateABIVersion: 1, dispatchAdapterABIVersion: 1,
        projectionHash: textSHA256("visual-reviewer"),
      },
      expertSquadID: "advanced",
      packageRevision: {
        scope: "built_in", projectID: null, namespace: "builtin", id: "advanced",
        version: "2026.12.19.1", packageDigest: "a".repeat(64),
      },
      model: { selection: "explicit", providerID: "test", modelID: "visual-review" },
      prompt: { systemMode: "complete", systemSha256: textSHA256("Review the supplied visual evidence.") },
      output: { format: "text", resultMode: "reply" },
      lifecycle: { taskID, workScope: { kind: "task" } },
      messageAuthority: {
        user_message_id: Identifier.ascending("message"),
        control_text_parts: [{ part_id: Identifier.ascending("part"), text_sha256: textSHA256("Inspect navigation") }],
      },
      tools: {
        enabled: stageOwned, stageOwned,
        stageMaterializers: {
          register_visual_qa_problem_dom_region: createStageToolMaterializerBinding({
            id: "visual-qa.problem-dom-region", input: { taskID, projectRoot: "C:/visual-recovery" },
          }),
        },
      },
    }
    const reducerVersion = DispatchAdapterContractRegistry.collectorReducerVersion("visual_qa")
    const refs = durableToolkitInputRefs(payload)
    const effectfulToolID = "register_visual_qa_problem_dom_region"
    const effectfulBinding = payload.tools.stageMaterializers[effectfulToolID]
    const occurrenceBinding = {
      kind: "dispatch_stage" as const,
      adapter_id: "visual_qa",
      adapter_abi_version: 1,
      dispatch_turn_digest: canonicalDigestSource("dispatch-stage-turn-v1", null).sha256,
      effectful_tools: [
        {
          ref: capabilityRef({
            kind: "tool",
            source: "platform",
            owner_ref: "dispatch-stage:visual_qa",
            local_ref: effectfulToolID,
          }),
          materializer_binding_digest: canonicalDigestSource(
            "dispatch-stage-effectful-materializer-v1",
            effectfulBinding,
          ).sha256,
        },
      ],
      collector_tools: [
        {
          ref: capabilityRef({
            kind: "tool",
            source: "platform",
            owner_ref: "dispatch-stage:visual_qa",
            local_ref: toolID,
          }),
          reducer_version: reducerVersion,
          toolkit_input_refs: refs,
          toolkit_input_digest: canonicalDigestSource("dispatch-stage-toolkit-input-v1", {
            tool_id: toolID,
            reducer_version: reducerVersion,
            refs,
            dispatch_turn: null,
          }).sha256,
        },
      ],
    }
    const recovered = createRecoveredDispatchStageToolFactory({
      continuationRequestID: "permission_visual_recovery",
      payload,
      occurrenceBinding,
      historyParts: [],
    })
    expect((await recovered.materializeCollectorExact(toolID)).description).toContain("Visual QA check item")

    expect(() =>
      createRecoveredDispatchStageToolFactory({
        continuationRequestID: "permission_visual_recovery_mismatch",
        payload,
        occurrenceBinding: {
          ...occurrenceBinding,
          effectful_tools: [{ ...occurrenceBinding.effectful_tools[0]!, materializer_binding_digest: "0".repeat(64) }],
        },
        historyParts: [],
      }),
    ).toThrow(DispatchStageRecoveryAuthorityError)
    expect(() =>
      createRecoveredDispatchStageToolFactory({
        continuationRequestID: "permission_visual_recovery_stale",
        payload,
        occurrenceBinding: { ...occurrenceBinding, effectful_tools: [] },
        historyParts: [],
      }),
    ).toThrow(PermissionAuthority.StaleContinuationError)
  })

  test("reduces completed collector ToolParts once for concurrent recovery and isolates failed replay", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const taskID = await createEngineGitCheckpointTask({ projectPath: project.path, title: "Recover requirements" }, prepareDirectoryTaskBinding)
        const child = await Session.create({ kind: "requirements", parentID: requireTask(taskID).session_id!, title: "Requirements" })
        const sessionID = child.id
        const agent = "requirements"
        const now = Date.now()
        const parent = await Session.updateMessage({
          id: Identifier.ascending("message"), sessionID, role: "user", author: "orchestrator", time: { created: now },
          agent, model: { providerID: "test", modelID: "test-model" },
        })
        const toolID = "register_requirement"
        const payload = {
          identity: { dispatchAdapterID: "requirements", dispatchAdapterABIVersion: 1, agentID: agent },
          lifecycle: { taskID }, messageAuthority: { user_message_id: parent.id },
          tools: { stageMaterializers: {}, stageOwned: [toolID] },
        } as WorkerTurnDescriptor.Payload
        const occurrenceBinding = deriveDispatchStageOccurrenceBindingsFromPayload(payload)[0]!
        const request = (id: number) => ({
          id: `REQ-${id}`, type: "explicit", description: `Requirement ${id}`,
          acceptance: "Keep registered requirements", non_goals: "Other changes", evidence_refs: [],
        })
        const register = (leaf: AITool, id: number, toolCallId = Identifier.ascending("tool")) =>
          leaf.execute!(request(id), { toolCallId, messages: [], context: {} })
        const live = createRequirementsOutputToolFactory({ taskID }).materializeExact(toolID)!
        for (const id of [1, 2]) {
          const created = now + id
          const message = await Session.updateMessage({
            id: Identifier.ascending("message"), sessionID, role: "assistant", author: agent, agent,
            parentID: parent.id, time: { created }, providerID: "test", modelID: "test-model",
            path: { cwd: project.path, root: project.path },
            cost: 0, tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
          })
          if (message.role !== "assistant") throw new Error("Expected a requirement producer")
          const callID = Identifier.ascending("tool")
          const output = await register(live, id, callID)
          await Session.updatePart({
            id: Identifier.ascending("part"), sessionID, messageID: message.id, callID, type: "tool", tool: toolID,
            state: { status: "completed", input: request(id), output: String(output), title: toolID, metadata: {},
              time: { start: created, end: created + 1 } },
          })
          await Session.updateMessage({ ...message, time: { created, completed: created + 1 }, finish: "tool-calls" })
        }
        await Database.awaitEffectIdle(10_000)
        Database.close()
        const history = MessageStore.occurrenceToolParts({ sessionID, inputMessageID: parent.id })
        expect(history.map(part => part.state.status === "completed" && part.state.output)).toEqual([
          "OK: REQ-1 registered (1 total)", "OK: REQ-2 registered (2 total)",
        ])
        const recover = (historyParts = [...history].reverse()) => createRecoveredDispatchStageToolFactory({
          continuationRequestID: "permission_requirements_reducer", payload, occurrenceBinding, historyParts,
        })
        const recovered = recover()
        const [one, two] = await Promise.all([recovered.materializeCollectorExact(toolID), recovered.materializeCollectorExact(toolID)])
        expect(await register(one, 3)).toBe("OK: REQ-3 registered (3 total)")
        expect(await register(two, 4)).toBe("OK: REQ-4 registered (4 total)")
        expect(await register(await recover().materializeCollectorExact(toolID), 3)).toBe("OK: REQ-3 registered (3 total)")
        const broken = recover(history.slice(1))
        for (const attempt of [1, 2]) {
          await expect(broken.materializeCollectorExact(toolID), `incomplete replay ${attempt}`)
            .rejects.toThrow(DispatchStageRecoveryAuthorityError)
        }
      },
    })
  })
})
