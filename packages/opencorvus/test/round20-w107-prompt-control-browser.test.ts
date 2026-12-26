import { afterAll, expect, spyOn, test } from "bun:test"
import { writeFile } from "node:fs/promises"
import path from "node:path"
import { AgentToolPool } from "@/agent/tool-pool-contract"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { RuntimeTemplateRegistry } from "@/agent/runtime-template-registry"
import { renderCapabilityBoundGuidance } from "@/prompt/capability-guidance"
import { WORK_ARTIFACT_TOOL_IDS } from "@/work-artifact/profile-registry"
import { NATIVE_MISSION_TRANSPORT_TOOL_IDS } from "@/tool/tool-id-catalog"
import { getBuiltinToolManifest } from "@/tool/tool-manifest"
import { MissionStateTool } from "@/tool/mission-state"
import { MemoryTool } from "@/tool/memory"
import { permissionDescriptor, isWorkspaceSerializedBuiltin } from "@/permission/invocation"
import { Config } from "@/config/config"
import { ControlMessage } from "@/control/message"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import {
  configurePermissionProject,
  controlledProviderDefinition,
  startControlledStreamingProvider,
} from "./fixture/controlled-streaming-provider"
import { streamingModelMetadata, streamingTextModel } from "./fixture/streaming-language"
import { ProviderLLM } from "@/provider/llm"
import { ProviderTransform } from "@/provider/transform"
import { streamCommitMessage } from "@/project/vcs-commit-message"
import { createMetricJudgeRunnerWithDependencies } from "@/tool/metric-judge-runner"
import { streamText } from "@/llm/api"
import type { TaskToolExecutionScope } from "@/tool/task-tool-execution-scope"
import { WebpageExtractTool } from "@/frontend-design/tools/webpage-extract"
import { WebpageRuntimeStateTool } from "@/frontend-design/tools/webpage-runtime-state"
import { resolveWebResearchBrowserProxy } from "@/browser/proxy"
import { BrowserRuntime } from "@/browser/runtime"
import { sidecarLaunchOptions } from "@/browser/runtime/sidecar-launch"
import { readImageStream } from "@/browser/webpage/image-stream"
import * as capsule from "@/execution-capsule/runtime"
import * as binding from "@/engine/task-execution-capsule-binding"

afterAll(async () => {
  await resetMemoryDatabase()
})

test("Office guidance follows the reachable operation set, including discoverable lifecycle tools", () => {
  const inspect = { agentID: "work", permanentToolIDs: ["work_artifact_inspect"] }
  const inspection =
    "# Work Office artifacts\n\nUse `work_artifact_inspect` for read-only Office checks (DOCX, XLSX, PPTX). Report findings with evidence from the inspected file."
  expect(renderCapabilityBoundGuidance({ ...inspect, deferredToolIDs: WORK_ARTIFACT_TOOL_IDS })).toBe(inspection)
  const review = renderCapabilityBoundGuidance({
    agentID: "work",
    permanentToolIDs: ["work_artifact_inspect", "work_artifact_validate"],
  })
  expect(review).toBe(
    inspection +
      "\n\nUse only the available typed Work Artifact tools for Office operations. Never invoke an underlying binary, install a runtime, or invent a path. Validate each revision with `work_artifact_validate` and inspect every fresh render.",
  )
  const production = renderCapabilityBoundGuidance({
    agentID: "work",
    permanentToolIDs: ["capability_search", "work_artifact_inspect", "skill"],
    deferredToolIDs: WORK_ARTIFACT_TOOL_IDS,
  })
  expect(production).toContain(
    "Author Office files with `work_artifact_author`. To repair a file, correct the plan and author a new revision.",
  )
  expect(production).toContain("Validate each revision with `work_artifact_validate` and inspect every fresh render.")
  expect(production).toContain(
    "Publish only reviewed, validated work from this parent Work conversation with `work_artifact_deliver`.",
  )
})

test("restricted task creators preserve scope and use the exact selected Squad", () => {
  for (const agentID of ["work", "chat"]) {
    const guidance = renderCapabilityBoundGuidance({ agentID, permanentToolIDs: ["panel_create_task"] })
    expect(guidance).toContain("Use the operator’s selection or an already verified exact Squad ID as promptProfile.")
    expect(guidance).toContain("Leave repository investigation to the Task")
    expect([...new Set([...guidance.matchAll(/`([\w.]+)`/g)].map((match) => match[1]?.split(".")[0]))]).toEqual([
      "panel_create_task",
    ])
  }
  const full = renderCapabilityBoundGuidance({
    agentID: "chat",
    permanentToolIDs: AgentToolPool.assignment("chat").global,
  })
  expect(full).toContain('capability_search kinds=["expert_squad"]')
  expect(full).toContain("Inspect promising exact returned candidates with panel_expert_squad_inspect")
})

test("Mission owns its native transport and serializes durable commits", async () => {
  const owners = ["coding", "chat", "work", "mission", "build"] as const
  const grants = owners.flatMap((owner) => {
    const pool = owner === "build" ? AgentToolPool.runtimeTemplateAssignment(owner) : AgentToolPool.assignment(owner)
    return NATIVE_MISSION_TRANSPORT_TOOL_IDS.filter((id) => pool.global.includes(id)).map((id) => [owner, id])
  })
  expect(grants).toEqual([
    ["mission", "mission_state"],
    ["mission", "scheduler_message"],
  ])
  expect(getBuiltinToolManifest("mission_state")).toEqual({
    observationOnly: false,
    observationOnlyActions: ["snapshot"],
    effectClass: "write_local",
    workspaceReadOnly: false,
    ptcAccess: "none",
  })
  const args = {
    action: "commit" as const,
    base_revision: "a".repeat(64),
    updates: [{ file: "handoff.md" as const, content: "Next review" }],
  }
  expect((await MissionStateTool.init()).parameters.parse(args)).toEqual(args)
  expect(isWorkspaceSerializedBuiltin("mission_state", args)).toBe(true)
  expect(
    await permissionDescriptor({ providerKind: "builtin", providerID: "builtin", toolName: "mission_state", args }),
  ).toMatchObject({ effectClass: "write_local", scope: { resource: { operation: "mission_state" } } })
})

test("Explore and Mission prompts name the actions provided by their registries", async () => {
  const explore = RuntimeTemplateRegistry.get("explore")
  expect(explore.baseToolPool.global).toEqual(
    expect.arrayContaining(["list", "read", "glob", "search_code", MemoryTool.id]),
  )
  expect(explore.corePromptSeed).toContain("Use `list` on key directories and `read`")
  expect(explore.corePromptSeed).toContain('Use `memory` with `action: "write"`')
  const note = { action: "write", title: "Entry point", content: "The entry point is src/main.ts." }
  expect((await MemoryTool.init()).parameters.parse(note)).toMatchObject(note)
  expect(AgentToolPool.assignment("mission").global).toEqual(
    expect.arrayContaining(["panel_create_task", "panel_query_task"]),
  )
  expect(PrimaryAssistantRegistry.nativeDefaultPrompt("mission")).toContain("Every `panel_create_task` call supplies")
  expect((await MissionStateTool.init()).description).toContain("Call `panel_query_task` directly")
})

test("Control streams the reused Session's role model and applies an explicit model only to its own request", async () => {
  await using project = await memoryProject("control-model")
  const service = startControlledStreamingProvider({ autoRelease: true })
  const providerID = "local-control"
  try {
    await configurePermissionProject(project.path, { providerID, modelID: "project" }, service.apiURL)
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          provider: {
            [providerID]: {
              models: {
                ...controlledProviderDefinition("session", service.apiURL).models,
                ...controlledProviderDefinition("explicit", service.apiURL).models,
              },
            },
          },
        })
        const session = await Session.create({
          kind: "assistant",
          title: "Control model",
          metadata: { configOverlay: { agent: { control: { model: "local-control/session" } } } },
        })
        const submit = (text: string, model?: string) =>
          ControlMessage.handleStream(
            {
              sessionID: session.id,
              surface: "panel",
              text,
              model,
            },
            () => {},
            { signal: new AbortController().signal },
          )
        const first = await submit("Summarize the current request")
        const second = await submit("Explain the next step", "local-control/explicit")
        const third = await submit("Recap the discussion")
        const replies = await Session.messages({ sessionID: session.id })
        expect(
          [first, second, third].map((result) => replies.find((row) => row.info.id === result?.message_id)?.info),
        ).toMatchObject(
          ["session", "explicit", "session"].map((modelID) => ({
            role: "assistant",
            sessionID: session.id,
            agent: "control",
            modelID,
            providerID,
          })),
        )
        expect(service.promptRequests().map((request) => request.body)).toMatchObject(
          ["session", "explicit", "session"].map((model) => ({ model, stream: true })),
        )
      },
    })
  } finally {
    await service.server.stop(true)
  }
}, 120_000)

test("both webpage tools accept the capture boundaries and require public web addresses", async () => {
  const url = "https://example.com/collection"
  const [extract, runtime] = await Promise.all([WebpageExtractTool.init(), WebpageRuntimeStateTool.init()])
  for (const { parameters } of [extract, runtime]) {
    for (const [viewport_width, viewport_height] of [
      [240, 180],
      [10_000, 10_000],
    ]) {
      const input = { url, viewport_width, viewport_height }
      expect(parameters.parse(input)).toEqual(input)
    }
    expect(parameters.safeParse({ url: "file:///project" }).error?.issues[0]).toMatchObject({
      path: ["url"],
      code: "custom",
      message: "A public HTTP(S) webpage is required",
    })
  }
  expect(
    extract.parameters.safeParse({ url, viewport_width: 239, viewport_height: 10_001 }).error?.issues,
  ).toMatchObject([
    { path: ["viewport_width"], code: "too_small" },
    { path: ["viewport_height"], code: "too_big" },
  ])
})

test("a bound Capsule selects its own Chrome with host discovery unavailable and rejects proxy credentials", async () => {
  const identity = { taskID: "task-capture", cwd: "/workspace" }
  using execution = spyOn(binding, "resolveTaskProcessExecution").mockResolvedValue({
    kind: "task_capsule",
    capsule: { ...identity, root: identity.cwd, network: "none" },
  })
  using runtime = spyOn(capsule, "activeExecutionCapsuleRuntimeFact").mockResolvedValue({
    descriptorSHA256: "a".repeat(64),
    runtimeIdentitySHA256: "b".repeat(64),
    network: "none",
    resources: {
      memory_max_bytes: 1073741824,
      tasks_max: 64,
      nofile_max: 256,
      tmpfs_max_bytes: 1048576,
      cpu_quota_percent: 100,
    },
    outerVisibleRoot: identity.cwd,
    nodePath: "/usr/bin/node",
    ripgrepPath: "/usr/bin/rg",
    browserPlaywrightRequirePath: "/opt/opencorvus-browser/node_modules/playwright/index.js",
    browserExecutablePath: "/opt/opencorvus-browser/chromium/chrome-headless-shell",
    packageToolInactivityMs: 30_000,
  })
  using _host = spyOn(BrowserRuntime, "findBrowserExecutable").mockRejectedValue(new Error("host browser missing"))
  const launch = await sidecarLaunchOptions(identity, 7_500)
  expect(launch).toMatchObject({
    executablePath: "/opt/opencorvus-browser/chromium/chrome-headless-shell",
    headless: true,
    timeout: 7_500,
  })
  expect(execution.mock.calls).toEqual([[identity]])
  expect(runtime.mock.results).toHaveLength(1)
  using _config = spyOn(Config, "get").mockResolvedValue(
    Config.Info.parse({
      network: { proxy: { url: "http://proxy.example:8888", webResearch: true, username: "research" } },
    }),
  )
  const proxy = await resolveWebResearchBrowserProxy()
  expect(proxy).toMatchObject({ server: "http://proxy.example:8888", username: "research" })
  await expect(sidecarLaunchOptions(identity, 7_500, { proxy })).rejects.toBeInstanceOf(
    capsule.ExecutionCapsuleRuntimeUnavailableError,
  )
})

test("image streaming cancels an oversized body on the crossing chunk and shares the aggregate limit", async () => {
  const imageLimit = 2 * 1024 * 1024
  const total = 20 * 1024 * 1024
  const fullImage = new Uint8Array(imageLimit)
  async function crossing(budget: { remaining: number }, expected: string) {
    const controller = new AbortController()
    let pulls = 0
    let cancellation: unknown
    const body = new ReadableStream<Uint8Array>(
      {
        pull(output) {
          pulls++
          output.enqueue(pulls === 1 ? fullImage : Uint8Array.of(1))
        },
        cancel(reason) {
          cancellation = reason
        },
      },
      { highWaterMark: 0 },
    )
    await expect(readImageStream(new Response(body), imageLimit, budget, controller)).rejects.toThrow(expected)
    expect({ pulls, cancellation }).toEqual({ pulls: 2, cancellation: new RangeError(expected) })
    expect(controller.signal.reason).toBe(cancellation)
  }
  await crossing({ remaining: total }, "image exceeds per-image budget")
  const budget = { remaining: total }
  for (let i = 0; i < 9; i++) {
    const bytes = await readImageStream(new Response(fullImage), imageLimit, budget, new AbortController())
    expect(bytes.byteLength).toBe(imageLimit)
  }
  expect(budget.remaining).toBe(imageLimit)
  await crossing(budget, "image exceeds aggregate budget")
  expect(budget.remaining).toBe(0)
})

test("streaming helpers split Bedrock reasoning from the configured total and preserve their options", async () => {
  const model = {
    ...streamingModelMetadata,
    providerID: "amazon-bedrock",
    api: { ...streamingModelMetadata.api, npm: "@ai-sdk/amazon-bedrock", protocol: "bedrock-converse" as const },
    options: { reasoningConfig: { type: "enabled", budgetTokens: 4096 }, trace: true },
  }
  const config = Config.Info.parse({
    provider: { [model.providerID]: { models: { [model.id]: { limit: { context: 100_000, output: 3072 } } } } },
  })
  const request = { model, config, options: model.options }
  const expected = {
    maxOutputTokens: 1024,
    providerOptions: { bedrock: { reasoningConfig: { type: "enabled", budgetTokens: 2048 }, trace: true } },
  }
  expect(ProviderTransform.finalizeStreamingRequestOptions(request)).toEqual(expected)
  expect(ProviderTransform.finalizeStreamingRequestOptions({ ...request, outputCap: 64 })).toEqual({
    maxOutputTokens: 64,
    providerOptions: { bedrock: { trace: true } },
  })

  const language = streamingTextModel(["The evidence meets the criterion.\n", "FINAL_SCORE=1"])
  const runner = createMetricJudgeRunnerWithDependencies(
    { taskID: "task-review", sessionID: "session-review", owner: { agentID: "reviewer" } } as TaskToolExecutionScope,
    {
      effectiveConfig: async () => config,
      getModel: async () => model,
      getLanguage: async () => language,
      getProvider: async (id) => ({
        id,
        name: id,
        source: "custom",
        env: [],
        options: {},
        models: { [model.id]: model },
      }),
      getAuth: async () => undefined,
      wrapModel: ProviderLLM.wrapModel,
      streamText,
    },
  )
  const criteria = "Assess completeness"
  const rubric = [{ score: 1, label: "complete", anchor: "Evidence is complete", passes: true }]
  const events = await Array.fromAsync(
    runner({
      criteria,
      rubric,
      selectedEvidence: [],
      spec: {
        id: "metric-review",
        task_id: "task-review",
        scope: "global",
        goal_id: null,
        name: "completeness",
        description: criteria,
        unit: "ordinal",
        direction: "higher_better",
        target: 1,
        floor: 0,
        weight: 1,
        observation_class: "quality",
        evaluator_kind: "judge",
        evaluator_config: {
          scorer_revision: "d".repeat(64),
          provider_id: model.providerID,
          model_id: model.id,
          inactivity_timeout_ms: 30_000,
          max_evidence_bytes: 1024,
          criteria,
          rubric,
        },
        source: "baseline",
        frozen_at: 1,
        created_by: "architect",
      },
    }),
  )
  expect(events).toEqual([
    { type: "rationale_delta", text: "The evidence meets the criterion.\n" },
    { type: "rationale_delta", text: "FINAL_SCORE=1" },
    { type: "result", score: 1 },
  ])
  expect(language.doStreamCalls[0]).toMatchObject(expected)
})

test("commit subject deltas use the configured output ceiling on the streaming wire", async () => {
  await using project = await memoryProject("subject-budget")
  const service = startControlledStreamingProvider({
    autoRelease: true,
    promptDeltas: [{ content: "Align " }, { content: "tool guidance" }],
  })
  try {
    const model = { providerID: "local-subject", modelID: "session-prompt-owner-model" }
    await configurePermissionProject(project.path, model, service.apiURL)
    await writeFile(path.join(project.path, ".opencorvus-test-project-identity"), "updated guidance")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const deltas: string[] = []
        const subject = await streamCommitMessage({
          onDelta(text) {
            deltas.push(text)
          },
        })
        expect({ subject, deltas }).toEqual({ subject: "Align tool guidance", deltas: ["Align ", "tool guidance"] })
        expect(service.promptRequests().map((request) => request.body)).toMatchObject([
          { model: model.modelID, stream: true, max_tokens: 4096 },
        ])
      },
    })
  } finally {
    await service.server.stop(true)
  }
}, 120_000)
