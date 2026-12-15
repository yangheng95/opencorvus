import { afterAll, describe, expect, test } from "bun:test"
import { AgentToolPool } from "../src/agent/tool-pool-contract"
import { BROWSER_USE_TOOL_IDS, COMPUTER_USE_TOOL_IDS, WORK_ARTIFACT_TOOL_IDS } from "../src/tool/tool-id-catalog"
import { permissionDescriptor } from "../src/permission/invocation"
import { Instance } from "../src/project/instance"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import {
  MISSION_PANEL_LEAF_TOOL_IDS,
  PANEL_LEAF_TOOL_IDS,
  RIGHT_SIDEBAR_PANEL_LEAF_TOOL_IDS,
} from "../src/panel/action-ids"
import { PrimaryAssistantRegistry } from "../src/agent/primary-assistant-registry"
import { renderCapabilityBoundGuidance } from "../src/prompt/capability-guidance"
import { renderControlSystemPrompt } from "../src/control/prompt"
import { builtinMissionSkillSources } from "../src/mission-skill/builtin-payload"
import { ConfigMarkdown } from "../src/config/markdown"
import { Skill } from "../src/skill/skill"

afterAll(async () => {
  await resetMemoryDatabase()
})

const conversationEffects = [
  "capability_search",
  "question",
  "bash",
  "process",
  "code_intel",
  "run_script",
  "publish_interactive_artifact",
  "read",
  "glob",
  "search_code",
  "list",
  "edit",
  "write",
  "webfetch",
  "todo",
  "websearch",
  "external_code_search",
  "skill",
  "apply_patch",
  "memory",
  "schedule",
  "mission_state",
] as const

const continuousGoalTools = ["create_continuous_goal", "get_continuous_goal", "update_continuous_goal"] as const

const primaryTools = [
  "delegate_agent", "skill_market", ...continuousGoalTools,
  ...BROWSER_USE_TOOL_IDS, ...COMPUTER_USE_TOOL_IDS, ...conversationEffects,
]

describe("execution authority Tool surfaces", () => {
  test("binds the source and generated general Mission Skill to the ordered Mission Panel leaf contract", async () => {
    const generated = builtinMissionSkillSources.find((item) => item.name === "general")
    if (!generated) throw new Error("Built-in general Mission Skill source is missing.")
    const sourceText = await Bun.file(new URL("../src/mission-skill/builtin/general/SKILL.md", import.meta.url)).text()
    const parseRequiredTools = (value: string, label: string) => {
      const markdown = ConfigMarkdown.parseText(value, label)
      return Skill.parseDefinition(markdown.data, label).required_tools
    }
    const missionTools = AgentToolPool.assignment("mission").global
    const firstMissionPanelLeaf = missionTools.indexOf(MISSION_PANEL_LEAF_TOOL_IDS[0])

    expect({
      source: parseRequiredTools(sourceText, "source mission skill general"),
      generated: parseRequiredTools(generated.skill, "generated mission skill general"),
      role: missionTools.slice(firstMissionPanelLeaf, firstMissionPanelLeaf + MISSION_PANEL_LEAF_TOOL_IDS.length),
    }).toEqual({
      source: MISSION_PANEL_LEAF_TOOL_IDS,
      generated: MISSION_PANEL_LEAF_TOOL_IDS,
      role: MISSION_PANEL_LEAF_TOOL_IDS,
    })
  })

  test("projects the complete standalone and Task-owned Tool contracts", () => {
    expect({
      coding: AgentToolPool.assignment("coding"),
      chat: AgentToolPool.assignment("chat"),
      work: AgentToolPool.assignment("work"),
      control: AgentToolPool.assignment("control"),
      mission: AgentToolPool.assignment("mission"),
      taskBuild: AgentToolPool.runtimeTemplateAssignment("build"),
    }).toEqual({
      coding: {
        global: primaryTools,
        private: [],
      },
      chat: {
        global: [...primaryTools, ...RIGHT_SIDEBAR_PANEL_LEAF_TOOL_IDS],
        private: [],
      },
      work: {
        global: [
          ...primaryTools,
          ...RIGHT_SIDEBAR_PANEL_LEAF_TOOL_IDS,
          ...WORK_ARTIFACT_TOOL_IDS,
        ],
        private: [],
      },
      control: {
        global: ["capability_search", ...PANEL_LEAF_TOOL_IDS],
        private: [],
      },
      mission: {
        global: [
          ...continuousGoalTools,
          "skill_market",
          ...conversationEffects.filter((toolID) => toolID !== "mission_state" && toolID !== "skill"),
          "mission_skill",
          ...MISSION_PANEL_LEAF_TOOL_IDS,
          "mission_state",
          "scheduler_message",
          "wait",
        ],
        private: [],
      },
      taskBuild: {
        global: [
          ...conversationEffects,
          "browser_preview",
          "browser_preview_capture",
          "request_orchestrator_decision",
          "send_mailbox_message",
        ],
        private: [],
        defaultRuntimeToolSwitches: {
          skill: true,
          webfetch: false,
          websearch: false,
          external_code_search: false,
          memory: false,
        },
      },
    })
  })

  test("directly calls available Control leaves and the Mission handoff capability", () => {
    const control = renderControlSystemPrompt({ surface: "panel", allowCreate: true })
    expect(control).toContain("panel_create_task")
    expect(PrimaryAssistantRegistry.nativeDefaultPrompt("control")).toContain(
      "Call the available exact `panel_<action>` tool required by the current request directly",
    )
    expect(
      renderCapabilityBoundGuidance({ agentID: "chat", permanentToolIDs: ["panel_wake_mission"] }),
    ).toContain("directly available `panel_wake_mission`")
    expect(
      renderCapabilityBoundGuidance({ agentID: "work", permanentToolIDs: ["panel_wake_mission"] }),
    ).toContain("directly available `panel_wake_mission`")
    expect(
      renderCapabilityBoundGuidance({
        agentID: "chat",
        permanentToolIDs: ["panel_wake_mission"],
        hasConversationContinuousGoal: true,
      }),
    ).toContain(
      "This conversation already owns an unresolved Continuous Goal, so execute long-running, multi-step, and benchmark/debug work directly in this conversation rather than proactively recommending Mission. Call the directly available `panel_wake_mission` only when the user explicitly asks to use, start, or route the request to Mission, keeping its visible confirmation.",
    )
    expect(
      renderCapabilityBoundGuidance({
        agentID: "work",
        permanentToolIDs: ["panel_wake_mission"],
        hasConversationContinuousGoal: true,
      }),
    ).toContain(
      "This conversation already owns an unresolved Continuous Goal, so execute long-running, multi-step, and benchmark/debug work directly in this conversation rather than proactively recommending Mission.",
    )
  })

  test("projects durable scheduler communication to both scheduler roles", () => {
    expect({
      mission: AgentToolPool.assignment("mission").global.includes("scheduler_message"),
      orchestrator: AgentToolPool.assignment("orchestrator").private.includes("scheduler_message"),
    }).toEqual({
      mission: true,
      orchestrator: true,
    })
  })

  test("classifies validation as a local-write lifecycle because it persists renders and a receipt", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const descriptor = await permissionDescriptor({
          providerKind: "builtin",
          providerID: "builtin",
          toolName: "work_artifact_validate",
          args: { profile: "office.presentation@1", source_url: "attachment://project/source.pptx" },
        })
        expect({ effectClass: descriptor?.effectClass, resource: descriptor?.scope.resource }).toEqual({
          effectClass: "write_local",
          resource: {
            scope_type: "provider",
            operation: "work_artifact_validate",
            arguments: { profile: "office.presentation@1", source_url: "attachment://project/source.pptx" },
            arguments_sha256: expect.any(String),
          },
        })
      },
    })
  })

  test("classifies Skill Market inspection and exact installation as distinct network-read and local-write effects", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const inspected = await permissionDescriptor({
          providerKind: "builtin",
          providerID: "builtin",
          toolName: "skill_market",
          args: { action: "inspect", id: "openai/skills/pdfs" },
        })
        const installed = await permissionDescriptor({
          providerKind: "builtin",
          providerID: "builtin",
          toolName: "skill_market",
          args: {
            action: "install",
            id: "openai/skills/pdfs",
            expected_hash: "a".repeat(64),
            policy: "deny",
          },
        })
        expect({
          inspect: { effectClass: inspected?.effectClass, resource: inspected?.scope.resource },
          install: { effectClass: installed?.effectClass, resource: installed?.scope.resource },
        }).toEqual({
          inspect: {
            effectClass: "network_read",
            resource: {
              scope_type: "skill_market",
              operation: "inspect",
              endpoint: {
                scheme: "https",
                hostname: "skills.sh",
                port: "443",
                pathname: "/",
                query_sha256: undefined,
                fragment_present: false,
              },
              query_sha256: undefined,
              candidate_id: "openai/skills/pdfs",
              expected_hash: undefined,
              policy: undefined,
              request_sha256: expect.any(String),
            },
          },
          install: {
            effectClass: "write_local",
            resource: {
              scope_type: "skill_market",
              operation: "install",
              endpoint: {
                scheme: "https",
                hostname: "skills.sh",
                port: "443",
                pathname: "/",
                query_sha256: undefined,
                fragment_present: false,
              },
              query_sha256: undefined,
              candidate_id: "openai/skills/pdfs",
              expected_hash: "a".repeat(64),
              policy: "deny",
              request_sha256: expect.any(String),
            },
          },
        })
      },
    })
  })
})
