import { afterEach, describe, expect, test } from "bun:test"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { Config } from "@/config/config"
import { PromptCatalog } from "@/config/prompt-catalog"
import { createContinuousGoal, readContinuousGoal, resolveGoalOwner, updateContinuousGoal } from "@/continuous-goal/store"
import { activeCapabilityGuidanceSectionIDs, renderCapabilityBoundGuidance } from "@/prompt/capability-guidance"
import { SOFTWARE_ENGINEERING_DISCIPLINE } from "@/prompt/fragments/software-engineering-discipline"
import { Instance } from "@/project/instance"
import type { Provider } from "@/provider/provider"
import { Session } from "@/session"
import { SessionPrompt } from "@/session/prompt"
import { composeSystemPrompt } from "@/session/prompt-assembler"
import PROMPT_SYSTEM from "@/session/prompt/system.txt"
import { factoryPrompt } from "@/config/prompt-resolution"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"

const testModel = {
  id: "claude-sonnet-4",
  providerID: "anthropic",
  name: "Test Model",
  api: { id: "claude-sonnet-4", url: "https://api.example.invalid", npm: "@ai-sdk/anthropic" },
  limit: { context: 200_000, input: 180_000, output: 8_192 },
  capabilities: {
    toolcall: true,
    attachment: false,
    reasoning: false,
    temperature: true,
    input: { text: true, image: false, audio: false, video: false, pdf: false },
    output: { text: true, image: false, audio: false, video: false, pdf: false },
  },
  cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
  options: {},
  headers: {},
  status: "active",
  release_date: "2026-12-01",
} as unknown as Provider.Model

const savedRuntimeProfile = process.env.OPENCORVUS_RUNTIME_PROFILE

afterEach(async () => {
  if (savedRuntimeProfile === undefined) delete process.env.OPENCORVUS_RUNTIME_PROFILE
  else process.env.OPENCORVUS_RUNTIME_PROFILE = savedRuntimeProfile
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Phase 3: 3-layer prompt assembly, exclusive role identities, and capability-bound guidance", () => {
  test("assigns mutually exclusive Layer 2 identities to coding, chat, work, mission, and control with clean PromptCatalog inheritance", async () => {
    const codingPrompt = PrimaryAssistantRegistry.nativeDefaultPrompt("coding")
    const chatPrompt = PrimaryAssistantRegistry.nativeDefaultPrompt("chat")
    const workPrompt = PrimaryAssistantRegistry.nativeDefaultPrompt("work")
    const missionPrompt = PrimaryAssistantRegistry.nativeDefaultPrompt("mission")
    const controlPrompt = PrimaryAssistantRegistry.nativeDefaultPrompt("control")

    expect(codingPrompt.split("\n")[0]).toBe("You are the `coding` agent — the direct interactive coding assistant in OpenCorvus.")
    expect(chatPrompt.split("\n")[0]).toBe("You are the project-bound `chat` assistant in the OpenCorvus right sidebar.")
    expect(workPrompt.split("\n").filter((line) => line.startsWith("# "))).toEqual(["# Work"])
    expect(workPrompt).toBe(factoryPrompt({ path: "prompts/modes/work.txt" }))
    expect(codingPrompt).toContain(SOFTWARE_ENGINEERING_DISCIPLINE)
    expect(chatPrompt).toContain(SOFTWARE_ENGINEERING_DISCIPLINE)
    expect(missionPrompt).toContain("Mission")
    expect(controlPrompt).toContain("OpenCorvus control-plane agent")

    expect({
      coding: PrimaryAssistantRegistry.usesUniversalCore("coding"),
      chat: PrimaryAssistantRegistry.usesUniversalCore("chat"),
      work: PrimaryAssistantRegistry.usesUniversalCore("work"),
      mission: PrimaryAssistantRegistry.usesUniversalCore("mission"),
      control: PrimaryAssistantRegistry.usesUniversalCore("control"),
    }).toEqual({
      coding: true,
      chat: true,
      work: true,
      mission: false,
      control: false,
    })

    const catalogEntries = await PromptCatalog.list({ config: Config.Info.parse({}) })
    const core = catalogEntries.find((entry) => entry.scope === "system" && entry.key === "core_header")
    expect(core?.default_prompt).toBe(PROMPT_SYSTEM)
    const codingEntry = catalogEntries.find((entry) => entry.scope === "agent" && entry.key === "coding")
    expect(codingEntry?.inherits_core).toBe(true)
    expect(codingEntry?.default_prompt).toBe(codingPrompt)
  })

  test("renders Layer 3 capability guidance strictly from the declared Revision-0 tool surface", () => {
    // 1. Minimal edit surface (Claude / DeepSeek / Gemini)
    const minimalEditInput = {
      agentID: "coding",
      permanentToolIDs: ["bash", "edit", "glob", "list", "process", "read", "search_code", "write"],
      deferredToolIDs: [],
    }
    expect(activeCapabilityGuidanceSectionIDs(minimalEditInput)).toEqual([
      "file-tools",
      "shell-tools",
      "parallel-reads",
    ])
    const minimalEditRendered = renderCapabilityBoundGuidance(minimalEditInput)
    expect(minimalEditRendered.split("\n").filter((line) => line.startsWith("# "))).toEqual([
      "# File tools",
      "# Shell and process execution",
      "# Parallel read-only calls",
    ])
    expect(minimalEditRendered).toContain("Use `edit` for file modifications")
    expect(minimalEditRendered).toContain("`list` (directory tree)")
    expect(minimalEditRendered).toContain("Issue independent read-only calls (`read`, `glob`, `search_code`, `list`)")
    expect(renderCapabilityBoundGuidance({ agentID: "coding", permanentToolIDs: ["list"] }))
      .toBe("# File tools\n- Use `list` (directory tree).")

    // 2. Minimal apply_patch surface (GPT-5 / Codex)
    const minimalPatchRendered = renderCapabilityBoundGuidance({
      agentID: "coding",
      permanentToolIDs: ["apply_patch", "bash", "glob", "list", "process", "read", "search_code", "write"],
      deferredToolIDs: [],
    })
    expect(minimalPatchRendered).toContain("Use `apply_patch` for file modifications")

    // 3. Full Work surface activates work-artifacts, interactive-artifacts, delegation, web-evidence, todo, mission-handoff, task-request-scope
    const fullWorkSections = activeCapabilityGuidanceSectionIDs({
      agentID: "work",
      permanentToolIDs: [
        "bash",
        "capability_search",
        "delegate_agent",
        "edit",
        "glob",
        "panel_wake_mission",
        "process",
        "read",
        "search_code",
        "todo",
        "webfetch",
        "websearch",
        "work_artifact_inspect",
        "write",
      ],
      deferredToolIDs: ["panel_create_task", "publish_interactive_artifact", "work_artifact_author"],
    })
    expect(fullWorkSections).toEqual([
      "file-tools",
      "shell-tools",
      "parallel-reads",
      "web-evidence",
      "todo-management",
      "delegation",
      "work-artifacts",
      "interactive-artifacts",
      "mission-handoff",
      "task-request-scope",
    ])
  })

  test("applies config.prompt.core_header across coding, chat, and work and preserves Layer 3 when agent prompt is overridden", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          prompt: {
            core_header: "CUSTOM_UNIVERSAL_CORE_HEADER_V1",
          },
          agent: {
            coding: {
              prompt: "CUSTOM_CODING_ROLE_IDENTITY_V1",
            },
          },
        })
        const config = await Config.get()
        const minimalSurface = {
          permanentToolIDs: ["bash", "edit", "glob", "list", "process", "read", "search_code", "write"],
          deferredToolIDs: [],
        }
        for (const role of ["coding", "chat", "work"] as const) {
          const nativeAgent = await PrimaryAssistantRegistry.get(role, { config })
          const [system0] = await composeSystemPrompt({
            agentID: role,
            agent: sessionRuntimeFromNativeAgent(nativeAgent),
            model: testModel,
            system: [],
            capabilitySurface: minimalSurface,
          })
          expect(system0).toContain("CUSTOM_UNIVERSAL_CORE_HEADER_V1")
          expect(system0).toContain("# File tools")
          if (role === "coding") {
            expect(system0).toContain("CUSTOM_CODING_ROLE_IDENTITY_V1")
          } else if (role === "chat") {
            expect(system0).toContain("You are the project-bound `chat` assistant")
          } else {
            expect(system0).toContain("You are the project-bound Work agent")
          }
        }
      },
    })
  }, 60_000)

  test("delivers slim, tool-accurate prompts to a real local streaming provider for both cli-minimal and work", async () => {
    await using project = await memoryDirectory()
    const captured: Array<{ label: string; system: string; tools: string[]; updateGoal?: string }> = []
    let currentLabel = "cli-minimal"

    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const body = (await req.json()) as {
          messages?: Array<{ role: string; content: unknown }>
          tools?: Array<{ function?: { name?: string; description?: string }; name?: string }>
        }
        const system = (body.messages ?? [])
          .filter((msg) => msg.role === "system")
          .map((msg) => (typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content)))
          .join("\n\n")
        const tools = (body.tools ?? []).map((t) => t.function?.name ?? t.name ?? "").filter(Boolean).sort()
        const updateGoal = body.tools?.find(t => t.function?.name === "update_continuous_goal")?.function?.description
        captured.push({ label: currentLabel, system, tools, updateGoal })
        return new Response(
          [
            `data: ${JSON.stringify({
              id: "cmpl_prompt_check",
              object: "chat.completion.chunk",
              choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }],
            })}\n\n`,
            `data: ${JSON.stringify({
              id: "cmpl_prompt_check",
              object: "chat.completion.chunk",
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
              usage: { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105 },
            })}\n\n`,
            "data: [DONE]\n\n",
          ].join(""),
          { headers: { "content-type": "text/event-stream; charset=utf-8" } },
        )
      },
    })

    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Config.updateProjectPatch({
            provider: {
              "local-p3": {
                name: "Local Phase 3 Provider",
                npm: "@ai-sdk/openai-compatible",
                api: `http://127.0.0.1:${server.port}/v1`,
                options: { apiKey: "test-key", baseURL: `http://127.0.0.1:${server.port}/v1` },
                models: {
                  "test-coder": {
                    id: "test-coder",
                    name: "Test Coder",
                    attachment: false,
                    reasoning: false,
                    temperature: true,
                    tool_call: true,
                    release_date: "2026-12-13",
                    cost: { input: 0, output: 0 },
                    limit: { context: 128000, output: 4096 },
                    modalities: { input: ["text"], output: ["text"] },
                  },
                },
              },
            },
            model: "local-p3/test-coder",
            browser: { enabled: false },
            computer: { enabled: false },
          })
        },
      })

      // A profile is bound when the project instance mounts its extensions.
      await Instance.disposeAll()
      process.env.OPENCORVUS_RUNTIME_PROFILE = "cli-minimal"
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const minimalSession = await Session.create({ kind: "assistant", title: "CLI minimal check" })
          await SessionPrompt.prompt({
            sessionID: minimalSession.id,
            author: "user",
            agent: "coding",
            model: { providerID: "local-p3", modelID: "test-coder" },
            parts: [{ type: "text", text: "Say ok." }],
          })
        },
      })
      await Instance.disposeAll()
      process.env.OPENCORVUS_RUNTIME_PROFILE = "studio-full"
      currentLabel = "work"
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const workSession = await Session.create({ kind: "assistant", title: "Work prompt check" })
          const owner = resolveGoalOwner({ kind: "chat", id: workSession.id })
          const goal = createContinuousGoal(owner, { requestID: "create", objective: "Reconcile weekly sales" }, "user")
          const paused = updateContinuousGoal(owner, {
            requestID: "pause", goalID: goal.id, expectedRevision: goal.revision, status: "paused", reason: "user_paused",
          }, "user")
          await SessionPrompt.prompt({
            sessionID: workSession.id,
            author: "user",
            agent: "work",
            tools: { get_continuous_goal: false },
            model: { providerID: "local-p3", modelID: "test-coder" },
            parts: [{ type: "text", text: "Say ok." }],
          })

          const minimalReq = captured.find((c) => c.label === "cli-minimal")!
          const workReq = captured.find((c) => c.label === "work")!
          expect(readContinuousGoal(owner)).toMatchObject({ status: "paused", revision: paused.revision, turnsAccepted: 0 })
          expect(workReq.system).toContain("Paused. Keep this objective as background only.")
          expect({
            goalTools: workReq.tools.filter(name => name.endsWith("_continuous_goal")),
            update: workReq.updateGoal?.split(". ")[0],
            handoff: workReq.system.split("# Mission handoff\n\n")[1]?.split("\n")[0],
          }).toEqual({
            goalTools: ["create_continuous_goal", "update_continuous_goal"],
            update: "Use the current goal ID and revision",
            handoff: "Call the directly available `panel_wake_mission` only when the user explicitly requests Mission. Keep the visible confirmation.",
          })

          expect(minimalReq.tools).toEqual(["apply_patch", "bash", "edit", "glob", "list", "process", "read", "search_code", "write"])
          expect(minimalReq.system).toContain("`list` (directory tree)")
          expect(minimalReq.system.length).toBeLessThan(17_000)
          const minimalHeadings = minimalReq.system.split("\n").filter((line) => line.startsWith("# "))
          expect(minimalHeadings).toEqual([
            "# Evidence and honesty",
            "# Autonomy and scope",
            "# Tone and style",
            "# Professional objectivity",
            "# Doing tasks",
            "# Direct assistant boundary",
            "# Software engineering conventions",
            "# Code quality",
            "# Git and workspace",
            "# Code references",
            "# File tools",
            "# Shell and process execution",
            "# Parallel read-only calls",
            "# Available routine capabilities",
            "# Capability and permission recovery",
          ])

          const workHeadings = workReq.system.split("\n").filter((line) => line.startsWith("# "))
          expect(workHeadings).toEqual([
            "# Evidence and honesty",
            "# Autonomy and scope",
            "# Tone and style",
            "# Professional objectivity",
            "# Doing tasks",
            "# Work",
            "# File tools",
            "# Shell and process execution",
            "# Parallel read-only calls",
            "# External evidence",
            "# Turn task tracking",
            "# Session-local delegation",
            "# Work Office artifacts",
            "# Interactive artifacts",
            "# Mission handoff",
            "# Available routine capabilities",
            "# Capability and permission recovery",
          ])
        },
      })
    } finally {
      await server.stop(true)
    }
  }, 90_000)
})
