import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { jsonSchema, type Tool as AITool } from "ai"
import { RUNTIME_CONTEXT_METADATA_KEY } from "@opencorvus-ai/transport-protocol"
import { Config } from "@/config/config"
import { listRecoverableTaskIDs, requireTask } from "@/engine/store"
import { Identifier } from "@/id/id"
import { awaitTaskMessageProtocolBridgeIdle, ensureTaskMessageProtocolBridge } from "@/orchestrator/protocol/message-bridge"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionContextDiagnostics } from "@/session/context-diagnostics"
import { SessionEventLog } from "@/session/event-log"
import type { Message } from "@/session/message"
import { SessionRuntimeContext } from "@/session/runtime-context"
import { SessionEventTable } from "@/session/session.sql"
import { SessionStatus } from "@/session/status"
import { SystemPrompt } from "@/session/system"
import { Database } from "@/storage/db"
import { CompactionPolicyCase } from "../../script/compaction-policy-case"
import { missionOwner, taskOwner } from "../fixture/continuous-goal-owner"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

function wireTool(description: string, properties: Record<string, unknown>): AITool {
  return {
    description,
    inputSchema: jsonSchema({
      type: "object",
      properties,
    } as never),
  } as AITool
}

describe("SessionContextDiagnostics active context composition & per-subagent breakdown", () => {
  test("partitions system, user, assistant, skill, tool, and subagent tokens cleanly with exact Hamilton sum invariant", () => {
    const baselineEntries = [
      { name: "work-artifacts", description: "Author polished Office documents, spreadsheets, and decks." },
      { name: "design-taste-frontend", description: "Build refined interactive web frontends." },
      { name: "browser-use", description: "Control live browser pages via ARIA snapshots." },
    ]
    const skillSection = [
      "## Skill Policy",
      "",
      "Inspect `<available_skills>` before planning.",
      "<available_skills>",
      ...baselineEntries.map(({ name, description }) => `- ${name}: ${description}`),
      "</available_skills>",
    ].join("\n")
    const memorySection = "<project_memory>\nUse strict TypeScript and single-source CSS tokens.\n</project_memory>"
    const coreBefore = "You are OpenCorvus coding assistant.\n\n"
    const coreAfter = "\n\n## Response Language\nReply in the user's language."
    const system0 = `${coreBefore}${skillSection}\n\n${memorySection}${coreAfter}`
    const projectMemoryRange = { key: "ses_parent", start: system0.indexOf(memorySection), length: memorySection.length }

    const tools: Record<string, AITool> = {
      read: wireTool("Read project files with line numbers.", { filePath: { type: "string" } }),
      bash: wireTool("Execute shell commands in the workspace.", { command: { type: "string" } }),
      skill: wireTool("Load a mounted skill or supporting file.", {
        name: { type: "string" },
        file: { type: "string" },
      }),
      delegate_agent: wireTool("Spawn, resume, or wait on session-local child subagents.", {
        action: { type: "string" },
        instruction: { type: "string" },
        session_id: { type: "string" },
      }),
    }

    const messages: Message.WithParts[] = [
      {
        info: {
          id: "msg_u1",
          sessionID: "ses_parent",
          role: "user",
          author: "user",
          agent: "coding",
          model: { providerID: "openai", modelID: "gpt-6.2" },
          time: { created: 1_000 },
        },
        parts: [
          {
            id: "prt_u1_text",
            sessionID: "ses_parent",
            messageID: "msg_u1",
            type: "text",
            text: "帮我分析架构并生成交付报告，附带架构截图参考。",
          },
          {
            id: "prt_u1_img",
            sessionID: "ses_parent",
            messageID: "msg_u1",
            type: "file",
            mime: "image/png",
            filename: "arch.png",
            url: "attachment://sha256-demo",
          },
          {
            id: "prt_u1_cal",
            sessionID: "ses_parent",
            messageID: "msg_u1",
            type: "text",
            kind: "context",
            source: "system",
            text: "<current_time_reminder>\nToday's date: Wed Dec 16 2026\n</current_time_reminder>",
            metadata: {
              [RUNTIME_CONTEXT_METADATA_KEY]: {
                version: 1,
                kind: "calendar",
                snapshot: "2026-12-16",
              },
            },
          },
          {
            id: "prt_u1_skill_cat",
            sessionID: "ses_parent",
            messageID: "msg_u1",
            type: "text",
            kind: "context",
            source: "system",
            text: "<available_skills_update>\nAll previously mounted skills were removed.\n</available_skills_update>",
            metadata: {
              [RUNTIME_CONTEXT_METADATA_KEY]: {
                version: 1,
                kind: "skills_catalog",
                snapshot: "{\"tool_id\":\"skill\",\"entries\":[]}",
              },
            },
          },
        ],
      },
      {
        info: {
          id: "msg_a1",
          sessionID: "ses_parent",
          role: "assistant",
          author: "coding",
          parentID: "msg_u1",
          agent: "coding",
          modelID: "gpt-6.2",
          providerID: "openai",
          path: { cwd: "/repo", root: "/repo" },
          cost: 0.02,
          tokens: {
            total: 9_200,
            input: 2_000,
            output: 900,
            reasoning: 300,
            cache: { read: 6_000, write: 0 },
          },
          finish: "tool-calls",
          time: { created: 2_000, completed: 2_500 },
        },
        parts: [
          {
            id: "prt_a1_start",
            sessionID: "ses_parent",
            messageID: "msg_a1",
            type: "step-start",
          },
          {
            id: "prt_a1_reason",
            sessionID: "ses_parent",
            messageID: "msg_a1",
            type: "reasoning",
            text: "First load work-artifacts skill, inspect package.json, and spawn two focused subagents.",
            time: { start: 2_010, end: 2_100 },
          },
          {
            id: "prt_a1_skill1",
            sessionID: "ses_parent",
            messageID: "msg_a1",
            type: "tool",
            callID: "call_skill_1",
            tool: "skill",
            state: {
              status: "completed",
              input: { name: "work-artifacts" },
              output: "<skill_content name=\"work-artifacts\">" + "Office craft guide. ".repeat(40) + "</skill_content>",
              title: "Loaded skill: work-artifacts",
              metadata: { name: "work-artifacts" },
              time: { start: 2_100, end: 2_200 },
            },
          },
          {
            id: "prt_a1_skill2",
            sessionID: "ses_parent",
            messageID: "msg_a1",
            type: "tool",
            callID: "call_skill_2",
            tool: "skill",
            state: {
              status: "completed",
              input: { name: "work-artifacts", file: "references/office-document.md" },
              output: "<skill_file name=\"work-artifacts\">" + "Document typography rules. ".repeat(20) + "</skill_file>",
              title: "Loaded skill file: references/office-document.md",
              metadata: { name: "work-artifacts", file: "references/office-document.md" },
              time: { start: 2_200, end: 2_250 },
            },
          },
          {
            id: "prt_a1_read",
            sessionID: "ses_parent",
            messageID: "msg_a1",
            type: "tool",
            callID: "call_read_1",
            tool: "read",
            state: {
              status: "completed",
              input: { filePath: "package.json" },
              output: "{\"name\":\"opencorvus\"}\n".repeat(60),
              title: "Read package.json",
              metadata: {},
              time: { start: 2_250, end: 2_300 },
            },
          },
          {
            id: "prt_a1_sub1",
            sessionID: "ses_parent",
            messageID: "msg_a1",
            type: "tool",
            callID: "call_sub_1",
            tool: "delegate_agent",
            state: {
              status: "completed",
              input: { action: "spawn", instruction: "Audit backend routes", read_only: true },
              output: JSON.stringify({
                kind: "terminal_success",
                session_id: "ses_child_routes",
                final_message_id: "msg_c1",
                handoff: "Audited 24 routes; session.context exposes ReportSchema cleanly. ".repeat(12),
              }),
              title: "Delegated: Audit backend routes",
              metadata: { childSessionID: "ses_child_routes", parentSessionID: "ses_parent", agent: "coding" },
              time: { start: 2_300, end: 2_450 },
            },
          },
          {
            id: "prt_a1_fin",
            sessionID: "ses_parent",
            messageID: "msg_a1",
            type: "step-finish",
            reason: "tool-calls",
            cost: 0.02,
            tokens: {
              total: 9_200,
              input: 2_000,
              output: 900,
              reasoning: 300,
              cache: { read: 6_000, write: 0 },
            },
          },
        ],
      },
      {
        info: {
          id: "msg_wake_sub2",
          sessionID: "ses_parent",
          role: "user",
          author: "subagent",
          agent: "coding",
          model: { providerID: "openai", modelID: "gpt-6.2" },
          time: { created: 3_000 },
          extra: {
            backgroundWakeup: {
              kind: "subagent",
              childSessionID: "ses_child_ui",
              status: "completed",
            },
          },
        },
        parts: [
          {
            id: "prt_wake_sub2",
            sessionID: "ses_parent",
            messageID: "msg_wake_sub2",
            type: "text",
            text: "<background_subagent_settled session_id=\"ses_child_ui\" status=\"completed\">\nHandoff summary: Checked HUD CSS tokens across dark & light themes.\n</background_subagent_settled>",
          },
        ],
      },
      {
        info: {
          id: "msg_wake_proc",
          sessionID: "ses_parent",
          role: "user",
          author: "process",
          agent: "coding",
          model: { providerID: "openai", modelID: "gpt-6.2" },
          time: { created: 3_100 },
          extra: {
            backgroundWakeup: {
              kind: "process",
              processID: "proc_1",
              exitCode: 0,
            },
          },
        },
        parts: [
          {
            id: "prt_wake_proc",
            sessionID: "ses_parent",
            messageID: "msg_wake_proc",
            type: "text",
            text: "<background_process_settled process_id=\"proc_1\" exit_code=\"0\">\nBuild succeeded.\n</background_process_settled>",
          },
        ],
      },
      {
        info: {
          id: "msg_a2",
          sessionID: "ses_parent",
          role: "assistant",
          author: "coding",
          parentID: "msg_wake_proc",
          agent: "coding",
          modelID: "gpt-6.2",
          providerID: "openai",
          path: { cwd: "/repo", root: "/repo" },
          cost: 0.03,
          tokens: {
            total: 13_540,
            input: 3_200,
            output: 420,
            reasoning: 120,
            cache: { read: 9_800, write: 0 },
          },
          finish: "stop",
          time: { created: 4_000, completed: 4_400 },
        },
        parts: [
          {
            id: "prt_a2_start",
            sessionID: "ses_parent",
            messageID: "msg_a2",
            type: "step-start",
          },
          {
            id: "prt_a2_text",
            sessionID: "ses_parent",
            messageID: "msg_a2",
            type: "text",
            text: "已完成全量架构分析与双子代理汇总结论，报告如下。",
          },
          {
            id: "prt_a2_fin",
            sessionID: "ses_parent",
            messageID: "msg_a2",
            type: "step-finish",
            reason: "stop",
            cost: 0.03,
            tokens: {
              total: 13_540,
              input: 3_200,
              output: 420,
              reasoning: 120,
              cache: { read: 9_800, write: 0 },
            },
          },
        ],
      },
    ]

    const report = SessionContextDiagnostics.analyzeMessages("ses_parent", messages, {
      activePrefix: {
        providerID: "openai",
        modelID: "gpt-6.2",
        system0,
        tools,
        projectMemoryRange,
      },
      skillBaseline: {
        toolID: "skill",
        stableSection: skillSection,
        baselineEntries,
      },
      modelLimits: {
        contextLimitTokens: 400_000,
        usableLimitTokens: 368_000,
      },
      subagents: [
        {
          sessionID: "ses_child_routes",
          agentID: "coding (read-only)",
          kind: "assistant",
          title: "Delegated: Audit backend routes",
          status: "completed",
          model: "openai/gpt-6.2",
          steps: 4,
          ownContextTokens: 28_400,
          totalPromptTokens: 82_000,
          outputTokens: 3_100,
          totalTokens: 85_100,
          cacheReadTokens: 64_000,
          cacheHitRatePct: 78,
        },
        {
          sessionID: "ses_child_ui",
          agentID: "coding",
          kind: "assistant",
          title: "Delegated (fork): Inspect HUD theme tokens",
          status: "running",
          model: "openai/gpt-6.2",
          steps: 2,
          ownContextTokens: 19_200,
          totalPromptTokens: 34_000,
          outputTokens: 1_200,
          totalTokens: 35_200,
          cacheReadTokens: 28_000,
          cacheHitRatePct: 82.4,
        },
      ],
    })

    const parsed = SessionContextDiagnostics.ReportSchema.parse(report)
    const comp = parsed.composition

    expect(comp.calibrated).toBe(true)
    expect(comp.hasActivePrefix).toBe(true)
    expect(comp.contextLimitTokens).toBe(400_000)
    expect(comp.usableLimitTokens).toBe(368_000)

    // Pre-anchor calibrated to msg_a2's 13,000 prompt tokens + msg_a2's post-anchor text delta.
    expect(comp.totalTokens).toBeGreaterThan(13_000)
    expect(comp.totalTokens).toBeLessThan(13_200)

    // Partition Invariant: categories sum to exact totalTokens with zero drift.
    const categorySum = comp.categories.reduce((sum, item) => sum + item.tokens, 0)
    expect(categorySum).toBe(comp.totalTokens)

    const byKey = new Map(comp.categories.map((cat) => [cat.key, cat]))
    expect(byKey.get("system")!.tokens).toBe(
      comp.systemDetail.coreTokens + comp.systemDetail.memoryTokens + comp.systemDetail.runtimeTokens,
    )
    expect(comp.systemDetail.coreTokens).toBeGreaterThan(0)
    expect(comp.systemDetail.memoryTokens).toBeGreaterThan(0)
    expect(comp.systemDetail.runtimeTokens).toBeGreaterThan(0)

    // Only msg_u1 is counted as actual human user message (wakeups routed to subagent & tool).
    expect(comp.userDetail.activeMessages).toBe(1)
    expect(comp.userDetail.mediaParts).toBe(1)
    expect(comp.userDetail.mediaTokens).toBeGreaterThan(0)
    expect(byKey.get("user")!.tokens).toBe(comp.userDetail.textTokens + comp.userDetail.mediaTokens)

    expect(comp.assistantDetail.activeSteps).toBe(2)
    expect(comp.assistantDetail.textTokens).toBeGreaterThan(0)
    expect(comp.assistantDetail.reasoningTokens).toBeGreaterThan(0)
    expect(byKey.get("assistant")!.tokens).toBe(
      comp.assistantDetail.textTokens + comp.assistantDetail.reasoningTokens,
    )

    // An empty replacement supersedes the frozen catalog. Earlier loads still occupy context.
    expect(comp.skillDetail.mountedSkills).toBe(0)
    expect(comp.skillDetail.loadedSkillsCount).toBe(1)
    expect(comp.skillDetail.catalogTokens).toBeGreaterThan(0)
    expect(comp.skillDetail.schemaTokens).toBeGreaterThan(0)
    expect(comp.skillDetail.loadedTokens).toBeGreaterThan(0)
    expect(byKey.get("skill")!.tokens).toBe(
      comp.skillDetail.catalogTokens + comp.skillDetail.schemaTokens + comp.skillDetail.loadedTokens,
    )
    expect(comp.skillDetail.skills).toHaveLength(1)
    expect(comp.skillDetail.skills[0]!.name).toBe("work-artifacts")
    expect(comp.skillDetail.skills[0]!.calls).toBe(2)
    expect(comp.skillDetail.skills[0]!.filesLoaded).toBe(1)
    expect(comp.skillDetail.skills[0]!.tokens).toBe(comp.skillDetail.loadedTokens)

    // The process notification occupies context alongside the single read call.
    expect(comp.toolDetail.exposedTools).toBe(2)
    expect(comp.toolDetail.activeToolCalls).toBe(1)
    expect(byKey.get("tool")!.tokens).toBe(comp.toolDetail.schemaTokens + comp.toolDetail.callTokens)
    expect(comp.toolDetail.tools.map((t) => t.tool).sort()).toEqual(["process", "read"])

    // Per-subagent breakdown: both subagents retain their own isolated context AND exact parent handoff tokens.
    expect(comp.subagentDetail.totalSubagents).toBe(2)
    expect(comp.subagentDetail.runningSubagents).toBe(1)
    expect(comp.subagentDetail.ownContextPeakTokens).toBe(28_400)
    expect(comp.subagentDetail.ownTotalTokens).toBe(120_300)
    expect(byKey.get("subagent")!.tokens).toBe(
      comp.subagentDetail.schemaTokens + comp.subagentDetail.handoffTokens,
    )
    const [saRoutes, saUi] = comp.subagentDetail.subagents
    expect(saRoutes!.title).toBe("Audit backend routes")
    expect(saRoutes!.parentContextTokens).toBeGreaterThan(0)
    expect(saRoutes!.ownContextTokens).toBe(28_400)
    expect(saUi!.title).toBe("Inspect HUD theme tokens")
    expect(saUi!.status).toBe("running")
    expect(saUi!.parentContextTokens).toBeGreaterThan(0)
    expect(saUi!.ownContextTokens).toBe(19_200)
    expect(saRoutes!.parentContextTokens + saUi!.parentContextTokens).toBe(comp.subagentDetail.handoffTokens)
  })

  test("uses single-request last step-finish tokens on multi-step messages and drops pre-compaction peak immediately after compaction", () => {
    // 1. Multi-step assistant message: cumulative info.tokens sums 3 steps (36,000), while last step-finish is 14,000.
    const multiStepMessages: Message.WithParts[] = [
      {
        info: {
          id: "msg_u",
          sessionID: "ses_multi",
          role: "user",
          author: "user",
          agent: "coding",
          model: { providerID: "openai", modelID: "gpt-6.2" },
          time: { created: 100 },
        },
        parts: [{ id: "p_u", sessionID: "ses_multi", messageID: "msg_u", type: "text", text: "Run multi-step audit" }],
      },
      {
        info: {
          id: "msg_a_multi",
          sessionID: "ses_multi",
          role: "assistant",
          author: "coding",
          parentID: "msg_u",
          agent: "coding",
          modelID: "gpt-6.2",
          providerID: "openai",
          path: { cwd: "/repo", root: "/repo" },
          cost: 0.05,
          tokens: {
            total: 37_200,
            input: 6_000,
            output: 1_200,
            reasoning: 0,
            cache: { read: 30_000, write: 0 },
          },
          finish: "stop",
          time: { created: 200, completed: 500 },
        },
        parts: [
          { id: "p_s1", sessionID: "ses_multi", messageID: "msg_a_multi", type: "step-start" },
          {
            id: "p_t1",
            sessionID: "ses_multi",
            messageID: "msg_a_multi",
            type: "tool",
            callID: "c1",
            tool: "read",
            state: {
              status: "completed",
              input: { filePath: "a.ts" },
              output: "const a = 1\n".repeat(40),
              title: "Read a.ts",
              metadata: {},
              time: { start: 210, end: 250 },
            },
          },
          {
            id: "p_f1",
            sessionID: "ses_multi",
            messageID: "msg_a_multi",
            type: "step-finish",
            reason: "tool-calls",
            cost: 0.015,
            tokens: { total: 10_300, input: 2_000, output: 300, reasoning: 0, cache: { read: 8_000, write: 0 } },
          },
          { id: "p_s2", sessionID: "ses_multi", messageID: "msg_a_multi", type: "step-start" },
          {
            id: "p_f2",
            sessionID: "ses_multi",
            messageID: "msg_a_multi",
            type: "step-finish",
            reason: "tool-calls",
            cost: 0.015,
            tokens: { total: 12_400, input: 2_000, output: 400, reasoning: 0, cache: { read: 10_000, write: 0 } },
          },
          { id: "p_s3", sessionID: "ses_multi", messageID: "msg_a_multi", type: "step-start" },
          {
            id: "p_txt3",
            sessionID: "ses_multi",
            messageID: "msg_a_multi",
            type: "text",
            text: "Audit finished cleanly.",
          },
          {
            id: "p_f3",
            sessionID: "ses_multi",
            messageID: "msg_a_multi",
            type: "step-finish",
            reason: "stop",
            cost: 0.02,
            tokens: { total: 14_500, input: 2_000, output: 500, reasoning: 0, cache: { read: 12_000, write: 0 } },
          },
        ],
      },
    ]

    const historical = SessionContextDiagnostics.analyzeMessages("ses_multi", multiStepMessages).composition
    const gap = historical.categories.find(category => category.key === "unattributed_prefix")!
    expect(gap.tokens).toBeGreaterThan(13_000)
    expect(historical.systemDetail.coreTokens).toBe(0)
    expect(historical.categories.reduce((sum, category) => sum + category.tokens, 0)).toBe(historical.totalTokens)

    const multiReport = SessionContextDiagnostics.analyzeMessages("ses_multi", multiStepMessages, {
      activePrefix: {
        providerID: "openai",
        modelID: "gpt-6.2",
        system0: "Core system prompt ".repeat(120),
        tools: { read: wireTool("Read file", { filePath: { type: "string" } }) },
      },
    })

    // Latest step single-request prompt is 14,000 (2,000 + 12,000), NOT the 36,000 3-step cumulative sum.
    expect(multiReport.latestStep?.totalPromptTokens).toBe(14_000)
    expect(multiReport.composition.totalTokens).toBeGreaterThanOrEqual(14_000)
    expect(multiReport.composition.totalTokens).toBeLessThan(14_200)

    // 2. Post-compaction window: summary message has 180,000 compactor prompt tokens, active window only has summary + user anchor.
    const postCompactionActive: Message.WithParts[] = [
      multiStepMessages[0]!,
      {
        info: {
          id: "msg_summary",
          sessionID: "ses_multi",
          role: "assistant",
          author: "compaction",
          parentID: "msg_u",
          agent: "compaction",
          modelID: "gpt-6.2",
          providerID: "openai",
          summary: true,
          path: { cwd: "/repo", root: "/repo" },
          cost: 0.08,
          tokens: {
            total: 180_800,
            input: 30_000,
            output: 800,
            reasoning: 0,
            cache: { read: 150_000, write: 0 },
          },
          finish: "stop",
          time: { created: 600, completed: 700 },
        },
        parts: [
          { id: "p_sum_start", sessionID: "ses_multi", messageID: "msg_summary", type: "step-start" },
          {
            id: "p_sum_marker",
            sessionID: "ses_multi",
            messageID: "msg_summary",
            type: "compaction",
            auto: true,
            anchor_id: "msg_u",
          },
          {
            id: "p_sum_text",
            sessionID: "ses_multi",
            messageID: "msg_summary",
            type: "text",
            text: "## Compaction Summary\nCompleted initial repository scan and verified entrypoints. ".repeat(10),
          },
        ],
      },
    ]

    const compactedReport = SessionContextDiagnostics.analyzeMessages(
      "ses_multi",
      [...multiStepMessages, postCompactionActive[1]!],
      {
        activeMessages: postCompactionActive,
        activePrefix: {
          providerID: "openai",
          modelID: "gpt-6.2",
          system0: "Core system prompt ".repeat(40),
          tools: { read: wireTool("Read file", { filePath: { type: "string" } }) },
        },
      },
    )

    expect(compactedReport.composition.calibrated).toBe(false)
    expect(compactedReport).toMatchObject({
      latestStep: { totalPromptTokens: 14_000, source: "step_finish" },
      latestCompactionStep: { messageID: "msg_summary", totalPromptTokens: 180_000, source: "assistant_usage" },
      composition: { completeness: "complete", provenance: { source: "prefix_estimate", checkpointMessageID: "msg_summary" } },
    })
    expect(compactedReport.composition.totalTokens).toBeLessThan(2_000)
    const compactionCat = compactedReport.composition.categories.find((cat) => cat.key === "compaction")
    expect(compactionCat).toBeDefined()
    expect(compactionCat!.tokens).toBeGreaterThan(100)
  })

  test("prefix admission and memory reads decode only the relevant fields of the previous request", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID, projectID } = await Session.create({ kind: "assistant", title: "Prefix reads" })
      const window = SystemPrompt.projectMemoryWindow({ sessionID, projectID, config: Config.Info.parse({}) })!
      const source = { key: window.key, text: "Use project terminology." }
      const measure = (systemSize: number, toolSize: number) => {
        const prefix = {
          providerID: "local", modelID: "review", system0: source.text + "\n" + "x".repeat(systemSize),
          tools: { read: wireTool("y".repeat(toolSize), { path: { type: "string" } }) },
        }
        SystemPrompt.recordActivePrefix(sessionID, prefix, source)
        using decoded = spyOn(SessionEventTable.payload, "mapFromDriverValue")
        SystemPrompt.recordActivePrefix(sessionID, prefix, source)
        expect(window.read()).toBe(source.text)
        const sizes = decoded.mock.calls.map(([value]) => Buffer.byteLength(String(value)))
        expect(sizes).toHaveLength(2)
        return sizes
      }
      const small = measure(1, 1)
      const largeTool = measure(1, 128 * 1024)
      const largeBoth = measure(128 * 1024, 128 * 1024)
      expect({ small, largeTool, admission: largeBoth[0] }).toEqual({ small, largeTool: small, admission: small[0] })
      await Database.awaitEffectIdle(30_000)
      Database.close()
      const full = SystemPrompt.activePrefix(sessionID)!
      expect(full.tools.read?.description).toBe("y".repeat(128 * 1024))
      expect(full.system0).toBe(source.text + "\n" + "x".repeat(128 * 1024))
      expect(SessionEventLog.list(sessionID, { controlKind: SystemPrompt.ACTIVE_PREFIX_CONTROL_KIND })).toHaveLength(3)
    } })
  }, 60_000)

  test("reopened diagnostics use the admitted memory range even when instruction text quotes a memory tag", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID, projectID } = await Session.create({ kind: "assistant", title: "Memory accounting" })
      const window = SystemPrompt.projectMemoryWindow({ sessionID, projectID, config: Config.Info.parse({}) })!
      const section = "<project_memory>Use the repository glossary for translated terms.</project_memory>"
      const prefix = {
        system0: `Compare the following example.\n${section}`, tools: {}, providerID: "local", modelID: "review",
      }
      SystemPrompt.recordActivePrefix(sessionID, prefix, { key: window.key, text: section })
      const injected = (await SessionContextDiagnostics.inspect(sessionID)).composition
      expect(window.read()).toBe(section)
      expect(injected.systemDetail.memoryTokens).toBeGreaterThan(0)
      SystemPrompt.recordActivePrefix(sessionID, prefix, { key: window.key, text: null })
      await Database.awaitEffectIdle(10_000)
      Database.close()
      const quoted = (await SessionContextDiagnostics.inspect(sessionID)).composition
      expect(window.read()).toBeNull()
      expect(SystemPrompt.activePrefix(sessionID)?.projectMemoryRange).toMatchObject({ key: window.key, start: 0, length: 0 })
      expect(quoted.totalTokens).toBe(injected.totalTokens)
      expect(quoted.systemDetail.coreTokens).toBe(quoted.totalTokens)
    } })
  })

  test("reopened tool diagnostics separate active schemas and calls from process and app context", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Tool diagnostics" })
      const model = { providerID: "local", modelID: "review" }
      const now = Date.now()
      const parentID = Identifier.ascending("message")
      const messageID = Identifier.ascending("message")
      const notice = "Build complete."
      const context = "The selected range changed."
      await Session.persistMessage({
        info: {
          sessionID, id: parentID, role: "user", author: "process", agent: "coding", model, time: { created: now },
          extra: { backgroundWakeup: { kind: "process", processID: "build", exitCode: 0 } },
        },
        parts: [{ sessionID, messageID: parentID, id: Identifier.ascending("part"), type: "text", text: notice }],
      })
      SystemPrompt.recordActivePrefix(sessionID, { ...model, system0: "Inspect files.", tools: { read: wireTool("Read", {}) } })
      await Session.persistMessage({
        info: {
          sessionID, id: messageID, role: "assistant", parentID, author: "coding", agent: "coding", ...model,
          path: { cwd: project.path, root: project.path }, time: { created: now + 1, completed: now + 5 },
          cost: 0, tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        },
        parts: [
          {
            sessionID, messageID, id: Identifier.ascending("part"), type: "tool", tool: "read", callID: "read-note",
            state: { status: "completed", input: { filePath: "note.txt" }, title: "note", output: "ready",
              metadata: {}, time: { start: now + 2, end: now + 3 } },
          },
          { sessionID, messageID, id: Identifier.ascending("part"), type: "text", kind: "context", source: "mcp_app", text: context },
        ],
      })
      await Database.awaitEffectIdle(10_000)
      Database.close()
      const { toolDetail } = (await SessionContextDiagnostics.inspect(sessionID)).composition
      expect(SessionEventLog.readSummary(sessionID).toolCallCounts).toEqual({ read: 1 })
      expect([toolDetail.exposedTools, toolDetail.activeToolCalls, toolDetail.failedToolCalls]).toEqual([1, 1, 0])
      expect(Object.fromEntries(toolDetail.tools.map(t => [t.tool, t]))).toMatchObject({
        read: { calls: 1 }, process: { calls: 0, chars: notice.length }, mcp_app: { calls: 0, chars: context.length },
      })
    } })
  })

  test("child diagnostics follow the durable lifecycle before an assistant step and across retries", async () => {
    await using project = await memoryProject()
    const ids = await Instance.provide({ directory: project.path, fn: async () => {
      ensureTaskMessageProtocolBridge()
      const parent = await Session.create({ kind: "assistant" })
      const child = await Session.create({ kind: "assistant", parentID: parent.id, title: "Inspect changes" })
      const observations: unknown[] = []
      for (const reason of ["error", "aborted", "coordinated", "completed"] as const) {
        const input = await Session.updateMessage({
          id: Identifier.ascending("message"), sessionID: child.id, role: "user", author: "user",
          agent: "coding", model: { providerID: "local", modelID: "review" }, time: { created: Date.now() },
        })
        SessionStatus.beginExecutionOccurrence(child.id, input.id, new AbortController().signal)
        for (const status of [
          { type: "streaming" },
          { type: "retry", attempt: 1, message: "Retrying", next: Date.now() + 100 },
          { type: "terminal", reason },
        ] as const) {
          await SessionStatus.set(child.id, status, { inputMessageID: input.id })
          await awaitTaskMessageProtocolBridgeIdle()
          const detail = (await SessionContextDiagnostics.inspect(parent.id)).composition.subagentDetail
          observations.push([detail.subagents.find(item => item.sessionID === child.id)?.status, detail.runningSubagents])
        }
      }
      return { parent: parent.id, child: child.id, observations }
    } })
    await Instance.disposeAll()
    Database.close()
    await Instance.provide({ directory: project.path, fn: async () => {
      const detail = (await SessionContextDiagnostics.inspect(ids.parent)).composition.subagentDetail
      expect(ids.observations).toEqual(["error", "error", "completed", "completed"].flatMap(status =>
        [["running", 1], ["running", 1], [status, 0]]))
      expect(detail.subagents.find(item => item.sessionID === ids.child)).toMatchObject({ status: "completed", steps: 0 })
    } })
  }, 60_000)

  test("inspect() aggregates child subagent SQL metrics per subagent, excludes standalone forks, and inherits prefix on forked sessions", async () => {
    await using project = await memoryProject("context-composition-inspect")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          model: "local-ctx/gpt-ctx",
          enabled_providers: ["local-ctx"],
          provider: {
            "local-ctx": {
              name: "Local Context Provider",
              npm: "@ai-sdk/openai-compatible",
              api: "http://127.0.0.1:9/v1",
              models: {
                "gpt-ctx": {
                  name: "GPT Context 200K",
                  tool_call: true,
                  modalities: { input: ["text"], output: ["text"] },
                  limit: { context: 200_000, output: 16_000 },
                },
              },
            },
          },
        })

        const parent = await Session.create({ kind: "assistant", title: "Main HUD Session" })
        const skillSection = [
          "## Skill Policy",
          "",
          "<available_skills>",
          "- work-artifacts: Office creation skill",
          "- grill-me: Design alignment interview skill",
          "</available_skills>",
        ].join("\n")

        Database.transaction((db) => {
          SessionRuntimeContext.commitSkillSurfaceBaseline(db, {
            sessionID: parent.id,
            agent: "coding",
            toolID: "skill",
            stableSection: skillSection,
            baselineEntries: [
              { name: "work-artifacts", description: "Office creation skill" },
              { name: "grill-me", description: "Design alignment interview skill" },
            ],
          })
          SessionRuntimeContext.commitSkillSurfaceBaseline(db, {
            sessionID: parent.id, agent: "work", toolID: "skill", stableSection: undefined, baselineEntries: [],
          })
        })

        SystemPrompt.recordActivePrefix(parent.id, {
          providerID: "local-ctx",
          modelID: "gpt-ctx",
          system0: `Core instructions.\n\n${skillSection}\n\nEnvironment footer.`,
          tools: {
            read: wireTool("Read file", { filePath: { type: "string" } }),
            skill: wireTool("Load skill", { name: { type: "string" } }),
            delegate_agent: wireTool("Delegate child agent", { instruction: { type: "string" } }),
          },
        })

        // Create two real child subagent sessions under `parent.id`.
        const childA = await Session.create({
          kind: "assistant",
          parentID: parent.id,
          title: "Delegated: Audit session diagnostics",
          metadata: {
            delegation: {
              kind: "session-local",
              profileID: "delegated-read-only",
              parentAgent: "coding",
              readOnly: true,
            },
          },
        })
        const childB = await Session.create({
          kind: "assistant",
          parentID: parent.id,
          title: "Delegated: Implement HUD styles",
          metadata: {
            delegation: {
              kind: "session-local",
              profileID: "delegated-default",
              parentAgent: "coding",
            },
          },
        })

        const persistChildTurn = async (childSessionID: string, promptRead: number, promptUncached: number, outTok: number) => {
          const uID = Identifier.ascending("message")
          await Session.persistMessage({
            info: {
              id: uID,
              sessionID: childSessionID,
              role: "user",
              author: "coding",
              agent: "coding",
              model: { providerID: "local-ctx", modelID: "gpt-ctx" },
              time: { created: Date.now() },
            },
            parts: [
              {
                id: Identifier.ascending("part"),
                sessionID: childSessionID,
                messageID: uID,
                type: "text",
                text: "Execute bounded subagent task.",
              },
            ],
          })
          const aID = Identifier.ascending("message")
          await Session.persistMessage({
            info: {
              id: aID,
              sessionID: childSessionID,
              role: "assistant",
              author: "coding",
              parentID: uID,
              agent: "coding",
              providerID: "local-ctx",
              modelID: "gpt-ctx",
              path: { cwd: project.path, root: project.path },
              cost: 0,
              tokens: {
                total: promptRead + promptUncached + outTok,
                input: promptUncached,
                output: outTok,
                reasoning: 0,
                cache: { read: promptRead, write: 0 },
              },
              finish: "stop",
              time: { created: Date.now(), completed: Date.now() + 10 },
            },
            parts: [
              {
                id: Identifier.ascending("part"),
                sessionID: childSessionID,
                messageID: aID,
                type: "step-start",
              },
              {
                id: Identifier.ascending("part"),
                sessionID: childSessionID,
                messageID: aID,
                type: "text",
                text: "Subagent verification report complete.",
                time: { start: Date.now(), end: Date.now() + 5 },
              },
              {
                id: Identifier.ascending("part"),
                sessionID: childSessionID,
                messageID: aID,
                type: "step-finish",
                reason: "stop",
                cost: 0,
                tokens: {
                  total: promptRead + promptUncached + outTok,
                  input: promptUncached,
                  output: outTok,
                  reasoning: 0,
                  cache: { read: promptRead, write: 0 },
                },
              },
            ],
          })
        }

        await persistChildTurn(childA.id, 14_000, 2_000, 600)
        await persistChildTurn(childB.id, 22_000, 3_000, 900)

        // Persist parent user + completed assistant step calling skill + delegate_agent for both children.
        const pUserID = Identifier.ascending("message")
        await Session.persistMessage({
          info: {
            id: pUserID,
            sessionID: parent.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: "local-ctx", modelID: "gpt-ctx" },
            time: { created: Date.now() },
          },
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: parent.id,
              messageID: pUserID,
              type: "text",
              text: "Design and build the HUD context composition panel.",
            },
          ],
        })

        const pAsstID = Identifier.ascending("message")
        await Session.persistMessage({
          info: {
            id: pAsstID,
            sessionID: parent.id,
            role: "assistant",
            author: "coding",
            parentID: pUserID,
            agent: "coding",
            providerID: "local-ctx",
            modelID: "gpt-ctx",
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: {
              total: 9_800,
              input: 1_400,
              output: 400,
              reasoning: 0,
              cache: { read: 8_000, write: 0 },
            },
            finish: "stop",
            time: { created: Date.now(), completed: Date.now() + 20 },
          },
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: parent.id,
              messageID: pAsstID,
              type: "step-start",
            },
            {
              id: Identifier.ascending("part"),
              sessionID: parent.id,
              messageID: pAsstID,
              type: "tool",
              callID: "call_sk_1",
              tool: "skill",
              state: {
                status: "completed",
                input: { name: "grill-me" },
                output: "<skill_content name=\"grill-me\">Align on design decisions.</skill_content>",
                title: "Loaded skill: grill-me",
                metadata: { name: "grill-me" },
                time: { start: 10, end: 20 },
              },
            },
            {
              id: Identifier.ascending("part"),
              sessionID: parent.id,
              messageID: pAsstID,
              type: "tool",
              callID: "call_del_a",
              tool: "delegate_agent",
              state: {
                status: "completed",
                input: { action: "spawn", instruction: "Audit session diagnostics", read_only: true },
                output: JSON.stringify({
                  kind: "terminal_success",
                  session_id: childA.id,
                  final_message_id: "m1",
                  handoff: "Diagnostics schema verified.",
                }),
                title: childA.title,
                metadata: { childSessionID: childA.id, parentSessionID: parent.id, agent: "coding" },
                time: { start: 20, end: 30 },
              },
            },
            {
              id: Identifier.ascending("part"),
              sessionID: parent.id,
              messageID: pAsstID,
              type: "tool",
              callID: "call_del_b",
              tool: "delegate_agent",
              state: {
                status: "completed",
                input: { action: "spawn", instruction: "Implement HUD styles" },
                output: JSON.stringify({
                  kind: "terminal_success",
                  session_id: childB.id,
                  final_message_id: "m2",
                  handoff: "CSS tokens verified cleanly.",
                }),
                title: childB.title,
                metadata: { childSessionID: childB.id, parentSessionID: parent.id, agent: "coding" },
                time: { start: 30, end: 40 },
              },
            },
            {
              id: Identifier.ascending("part"),
              sessionID: parent.id,
              messageID: pAsstID,
              type: "text",
              text: "All subagents finished and verified.",
              time: { start: 40, end: 50 },
            },
            {
              id: Identifier.ascending("part"),
              sessionID: parent.id,
              messageID: pAsstID,
              type: "step-finish",
              reason: "stop",
              cost: 0,
              tokens: {
                total: 9_800,
                input: 1_400,
                output: 400,
                reasoning: 0,
                cache: { read: 8_000, write: 0 },
              },
            },
          ],
        })

        // Create an independent user fork (`purpose: "fork"`) — must NOT appear as a child subagent of `parent`,
        // AND must inherit `parent`'s activePrefix before its first new turn.
        const userFork = await Session.fork({
          sessionID: parent.id,
          purpose: "fork",
        })
        await persistChildTurn(userFork.id, 9_000, 1_000, 200)

        const parentReport = await SessionContextDiagnostics.inspect(parent.id)
        expect(parentReport.composition.contextLimitTokens).toBe(200_000)
        expect(parentReport.composition.usableLimitTokens).toBe(184_000)
        expect(parentReport.composition.skillDetail.mountedSkills).toBe(2)
        expect(parentReport.composition.skillDetail.skills.map((s) => s.name)).toEqual(["grill-me"])

        // Exactly childA and childB are reported (userFork is an independent conversation).
        expect(parentReport.composition.subagentDetail.totalSubagents).toBe(2)
        const subIDs = parentReport.composition.subagentDetail.subagents.map((s) => s.sessionID)
        expect(subIDs).toEqual([childA.id, childB.id])

        const [repA, repB] = parentReport.composition.subagentDetail.subagents
        expect(repA!.agentID).toBe("coding (read-only)")
        expect(repA!.title).toBe("Audit session diagnostics")
        expect(repA!.steps).toBe(1)
        expect(repA!.ownContextTokens).toBe(16_600)
        expect(repA!.totalTokens).toBe(16_600)
        expect(repA!.cacheHitRatePct).toBe(87.5)

        expect(repB!.agentID).toBe("coding")
        expect(repB!.title).toBe("Implement HUD styles")
        expect(repB!.steps).toBe(1)
        expect(repB!.ownContextTokens).toBe(25_900)
        expect(repB!.totalTokens).toBe(25_900)
        expect(repB!.cacheHitRatePct).toBe(88)

        // Verify forked session inherits activePrefix from source session.
        const freshFork = await Session.fork({
          sessionID: parent.id,
          purpose: "fork",
        })
        SystemPrompt.recordActivePrefix(parent.id, {
          providerID: "local-ctx", modelID: "gpt-ctx", system0: "Later parent turn.", tools: {},
        })
        const forkReport = await SessionContextDiagnostics.inspect(freshFork.id)
        expect(forkReport.composition.hasActivePrefix).toBe(true)
        expect(forkReport.composition.skillDetail.mountedSkills).toBe(2)
        expect(forkReport.composition.toolDetail.schemaTokens).toBeGreaterThan(0)
        expect(forkReport.composition.categories.find((c) => c.key === "system")!.tokens).toBeGreaterThan(0)

        const delegated = await Session.fork({ sessionID: parent.id, purpose: "subagent", title: "Delegated (fork): Review" })
        const inherited = await Session.messages({ sessionID: delegated.id })
        expect(inherited.find(row => row.info.role === "assistant")?.info).toMatchObject({
          copySources: expect.any(Array), tokens: { total: 9_800 },
        })
        const childReport = async () => {
          const detail = (await SessionContextDiagnostics.inspect(parent.id)).composition.subagentDetail
          return { total: detail.ownTotalTokens, child: detail.subagents.find(item => item.sessionID === delegated.id) }
        }
        const initial = await childReport()
        await persistChildTurn(delegated.id, 6_000, 4_000, 500)
        await Database.awaitEffectIdle(10_000)
        Database.close()
        const local = await childReport()
        expect({ initial, local }).toMatchObject({
          initial: {
            total: 42_500,
            child: { status: "idle", steps: 0, totalTokens: 0, totalPromptTokens: 0, cacheHitRatePct: null },
          },
          local: {
            total: 53_000,
            child: {
              status: "completed", steps: 1, ownContextTokens: 10_500, totalPromptTokens: 10_000,
              totalTokens: 10_500, outputTokens: 500, cacheReadTokens: 6_000, cacheHitRatePct: 60,
            },
          },
        })
      },
    })
  })

  test("Mission and Task diagnostics distinguish a released retry from live and recoverable work", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      ensureTaskMessageProtocolBridge()
      const mission = await missionOwner()
      const { owner, root } = await taskOwner({ id: mission.session.id, missionID: mission.missionID })
      const child = await Session.create({ kind: "assistant", parentID: root.id })
      const history = await CompactionPolicyCase.history({
        project: project.path, target: { providerID: "local", modelID: "review" },
      })
      const input = await history.user(child.id, "Review the change")
      const partial = await history.assistant(child.id, input.id, "Checking", false)
      await Session.updateMessage({ ...partial, finish: undefined })
      const observe = async () => {
        await awaitTaskMessageProtocolBridgeIdle()
        const task = (await SessionContextDiagnostics.inspect(root.id)).composition.subagentDetail
        const parent = (await SessionContextDiagnostics.inspect(mission.session.id)).composition.subagentDetail
        return [
          requireTask(owner.id).activity_status,
          task.subagents.find(item => item.sessionID === child.id)?.status, task.runningSubagents,
          parent.subagents.find(item => item.sessionID === `task:${owner.id}`)?.status, parent.runningSubagents,
        ]
      }
      const start = () => {
        const signal = new AbortController().signal
        SessionStatus.beginPromptGeneration(child.id, signal)
        SessionStatus.beginExecutionOccurrence(child.id, input.id, signal)
        return { inputMessageID: input.id, promptGenerationOwner: signal }
      }
      const first = start()
      await SessionStatus.set(child.id, { type: "retry", attempt: 1, message: "Retry", next: Date.now() + 100 }, first)
      const active = await observe()
      SessionStatus.finishPromptGeneration(child.id, first.promptGenerationOwner)
      const released = await observe()
      await Database.awaitEffectIdle(30_000)
      Database.close()
      const reopened = await observe()
      expect(listRecoverableTaskIDs({ projectID: Instance.project.id })).toEqual([owner.id])
      const second = start()
      await SessionStatus.set(child.id, { type: "streaming" }, second)
      const resumed = await observe()
      await Session.updateMessage({ ...partial, time: { ...partial.time, completed: Date.now() } })
      await SessionStatus.set(child.id, { type: "terminal", reason: "completed" }, second)
      SessionStatus.finishPromptGeneration(child.id, second.promptGenerationOwner)
      const running: typeof active = ["running", "running", 1, "running", 1]
      const idle: typeof active = ["inactive", "idle", 0, "idle", 0]
      expect([active, released, reopened, resumed, await observe()]).toEqual([
        running, idle, idle, running, ["inactive", "completed", 0, "completed", 0],
      ])
    } })
  }, 90_000)

  test("child metering reads equal-sized usage records for short and large structured answers", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const parent = await Session.create({ kind: "assistant" })
      const target = { providerID: "metering-provider", modelID: "context" }
      const history = await CompactionPolicyCase.history({ project: project.path, target })
      for (const size of [1, 256 * 1024]) {
        const child = await Session.create({ kind: "assistant", parentID: parent.id })
        const user = await history.user(child.id, "Report the measurements.")
        const row = await history.assistant(child.id, user.id, "Measurements ready.", false)
        await Session.updateMessage({
          ...row, time: { ...row.time, completed: Date.now() }, structured: { trace: "x".repeat(size) },
          tokens: { total: 132, input: 20, output: 30, reasoning: 2, cache: { read: 70, write: 10 } },
        })
      }
      await Database.awaitEffectIdle(30_000)
      Database.close()
      using decoded = spyOn(JSON, "parse")
      const detail = (await SessionContextDiagnostics.inspect(parent.id)).composition.subagentDetail
      expect(detail.subagents.map(child => [child.model, child.ownContextTokens, child.totalTokens, child.totalPromptTokens]))
        .toEqual(Array(2).fill(["metering-provider/context", 130, 132, 100]))
      const sizes = decoded.mock.calls.flatMap(([raw]) =>
        typeof raw === "string" && raw.includes(target.providerID) ? [Buffer.byteLength(raw)] : [])
      expect(sizes).toHaveLength(2)
      expect(sizes[1]).toBe(sizes[0]!)
    } })
  })

  test("child checkpoints retire the earlier window even when summary usage is unreported", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const parent = await Session.create({ kind: "assistant", title: "Review" })
      const child = await Session.create({ kind: "assistant", title: "Evidence", parentID: parent.id })
      const history = await CompactionPolicyCase.history({
        project: project.path, target: { providerID: "test", modelID: "context" },
      })
      const anchor = await history.user(child.id, "Check source evidence.")
      async function step(input: number, output: number, summary = false) {
        const user = await history.user(child.id, summary ? "Condense the record." : "Review the next source.")
        const row = await history.assistant(child.id, user.id, "Evidence reviewed.", false)
        const info = {
          ...row, summary, time: { ...row.time, completed: Date.now() },
          tokens: { total: input + output, input, output, reasoning: 0, cache: { read: 0, write: 0 } },
        }
        if (!summary) return Session.updateMessage(info)
        return Session.publishCompactionCheckpoint({
          info: { ...info, author: "compaction", agent: "compaction" },
          part: {
            id: Identifier.ascending("part"), sessionID: child.id, messageID: info.id,
            type: "compaction", auto: true, anchor_id: anchor.id,
          },
        })
      }
      async function windowUsage() {
        const { subagents } = (await SessionContextDiagnostics.inspect(parent.id)).composition.subagentDetail
        const [usage] = subagents
        expect(usage?.sessionID).toBe(child.id)
        return [usage!.ownContextTokens, usage!.totalTokens, usage!.steps]
      }
      await step(600, 100)
      await step(800, 70, true)
      const measured = await windowUsage()
      await step(450, 50)
      const next = await windowUsage()
      await step(0, 0, true)
      await Database.awaitEffectIdle(10_000)
      Database.close()
      const reopened = await windowUsage()
      await step(100, 50)
      expect([measured, next, reopened, await windowUsage()]).toEqual([
        [70, 1570, 1], [500, 2070, 2], [0, 2070, 2], [150, 2220, 3],
      ])
    } })
  })

  test("calibrates active context composition only from post-compaction assistant steps across a pre-compaction retained tail", () => {
    const anchorUser: Message.WithParts = {
      info: {
        id: "msg_0001_anchor",
        sessionID: "ses_retained_tail",
        role: "user",
        author: "user",
        agent: "coding",
        model: { providerID: "openai", modelID: "gpt-6.2" },
        time: { created: 1_000 },
      },
      parts: [
        {
          id: "prt_0001_anchor",
          sessionID: "ses_retained_tail",
          messageID: "msg_0001_anchor",
          type: "text",
          text: "Run Track A PINN optimization study.",
        },
      ],
    }

    const preCompactionRetainedTail: Message.WithParts = {
      info: {
        id: "msg_0002_tail",
        sessionID: "ses_retained_tail",
        role: "assistant",
        author: "coding",
        parentID: "msg_0001_anchor",
        agent: "coding",
        modelID: "gpt-6.2",
        providerID: "openai",
        path: { cwd: "/repo", root: "/repo" },
        cost: 0,
        tokens: {
          total: 335_007,
          input: 1_583,
          output: 378,
          reasoning: 0,
          cache: { read: 333_046, write: 0 },
        },
        finish: "tool-calls",
        time: { created: 2_000, completed: 2_500 },
      },
      parts: [
        {
          id: "prt_0002_start",
          sessionID: "ses_retained_tail",
          messageID: "msg_0002_tail",
          type: "step-start",
        },
        {
          id: "prt_0002_text",
          sessionID: "ses_retained_tail",
          messageID: "msg_0002_tail",
          type: "text",
          text: "Retained recent step output.",
        },
        {
          id: "prt_0002_fin",
          sessionID: "ses_retained_tail",
          messageID: "msg_0002_tail",
          type: "step-finish",
          reason: "tool-calls",
          cost: 0,
          tokens: {
            total: 335_007,
            input: 1_583,
            output: 378,
            reasoning: 0,
            cache: { read: 333_046, write: 0 },
          },
        },
      ],
    }

    const compactionSummary: Message.WithParts = {
      info: {
        id: "msg_0003_summary",
        sessionID: "ses_retained_tail",
        role: "assistant",
        author: "compaction",
        parentID: "msg_0001_anchor",
        agent: "compaction",
        summary: true,
        modelID: "gpt-6.2",
        providerID: "openai",
        path: { cwd: "/repo", root: "/repo" },
        cost: 0,
        tokens: {
          total: 342_000,
          input: 5_320,
          output: 3_706,
          reasoning: 0,
          cache: { read: 332_974, write: 0 },
        },
        finish: "stop",
        time: { created: 3_000, completed: 3_800 },
      },
      parts: [
        {
          id: "prt_0003_summary_text",
          sessionID: "ses_retained_tail",
          messageID: "msg_0003_summary",
          type: "text",
          text: "Continuation summary of completed Track A runs 1 through 10.",
        },
        {
          id: "prt_0003_marker",
          sessionID: "ses_retained_tail",
          messageID: "msg_0003_summary",
          type: "compaction",
          auto: true,
          overflow: false,
          anchor_id: "msg_0001_anchor",
          tail_start_id: "msg_0002_tail",
        },
      ],
    }

    // Mirrors `Message.filterCompacted`: summary is spliced right after anchorUser, ahead of retained tail.
    const projectedImmediatelyAfterCompaction = [anchorUser, compactionSummary, preCompactionRetainedTail]
    const chronologicalImmediatelyAfterCompaction = [anchorUser, preCompactionRetainedTail, compactionSummary]

    const immediateReport = SessionContextDiagnostics.analyzeMessages(
      "ses_retained_tail",
      chronologicalImmediatelyAfterCompaction,
      {
        activeMessages: projectedImmediatelyAfterCompaction,
        modelLimits: { contextLimitTokens: 500_000, usableLimitTokens: 468_000 },
      },
    )
    expect(immediateReport.compactionCount).toBe(1)
    expect(SessionContextDiagnostics.ReportSchema.parse(immediateReport)).toMatchObject({
      latestStep: { messageID: "msg_0002_tail", totalPromptTokens: 334_629, source: "step_finish" },
      latestCompactionStep: { messageID: "msg_0003_summary", totalPromptTokens: 338_294, source: "assistant_usage" },
      composition: {
        completeness: "partial", calibrated: false, hasActivePrefix: false,
        provenance: { source: "message_estimate", checkpointMessageID: "msg_0003_summary" },
      },
    })
    expect(immediateReport.composition.totalTokens).toBeGreaterThan(0)
    expect(immediateReport.composition.totalTokens).toBeLessThan(5_000)

    const postCompactionStep: Message.WithParts = {
      info: {
        id: "msg_0004_post",
        sessionID: "ses_retained_tail",
        role: "assistant",
        author: "coding",
        parentID: "msg_0001_anchor",
        agent: "coding",
        modelID: "gpt-6.2",
        providerID: "openai",
        path: { cwd: "/repo", root: "/repo" },
        cost: 0,
        tokens: {
          total: 50_574,
          input: 50_354,
          output: 220,
          reasoning: 0,
          cache: { read: 0, write: 0 },
        },
        finish: "tool-calls",
        time: { created: 4_000, completed: 4_300 },
      },
      parts: [
        {
          id: "prt_0004_start",
          sessionID: "ses_retained_tail",
          messageID: "msg_0004_post",
          type: "step-start",
        },
        {
          id: "prt_0004_text",
          sessionID: "ses_retained_tail",
          messageID: "msg_0004_post",
          type: "text",
          text: "Resumed post-compaction supervision slice.",
        },
        {
          id: "prt_0004_fin",
          sessionID: "ses_retained_tail",
          messageID: "msg_0004_post",
          type: "step-finish",
          reason: "tool-calls",
          cost: 0,
          tokens: {
            total: 50_574,
            input: 50_354,
            output: 220,
            reasoning: 0,
            cache: { read: 0, write: 0 },
          },
        },
      ],
    }

    const calibratedReport = SessionContextDiagnostics.analyzeMessages(
      "ses_retained_tail",
      [...chronologicalImmediatelyAfterCompaction, postCompactionStep],
      {
        activeMessages: [...projectedImmediatelyAfterCompaction, postCompactionStep],
        modelLimits: { contextLimitTokens: 500_000, usableLimitTokens: 468_000 },
      },
    )
    // Calibrates pre-step prompt to 50,354 and adds postCompactionStep's own 11-token reply text (50,365),
    // rather than anchoring on preCompactionRetainedTail's stale 334,629 prompt tokens.
    expect(calibratedReport.composition.totalTokens).toBe(50_365)
    expect(SessionContextDiagnostics.ReportSchema.parse(calibratedReport)).toMatchObject({
      latestStep: { messageID: "msg_0004_post", totalPromptTokens: 50_354, source: "step_finish" },
      latestCompactionStep: immediateReport.latestCompactionStep,
      composition: {
        completeness: "complete", calibrated: true,
        provenance: {
          source: "request_calibrated", checkpointMessageID: "msg_0003_summary",
          anchorMessageID: "msg_0004_post", anchorPromptTokens: 50_354,
        },
      },
    })
  })

  test("splits personal preferences from project memory in systemDetail while preserving Hamilton sum invariants", () => {
    const userMsg: Message.WithParts = {
      info: {
        id: "msg_pref_u1",
        sessionID: "ses_pref_ctx",
        role: "user",
        author: "user",
        agent: "coding",
        model: { providerID: "openai", modelID: "gpt-6.2" },
        time: { created: 1_000 },
      },
      parts: [
        {
          id: "prt_pref_u1",
          sessionID: "ses_pref_ctx",
          messageID: "msg_pref_u1",
          type: "text",
          text: "检查当前上下文中的个人偏好与项目记忆归因。",
        },
      ],
    }

    const coreBefore = "You are OpenCorvus assistant.\n\n"
    const coreAfter = "\n\n## Response Language\nReply in the user's language."
    const prefBlock = [
      "## Global USER_MEMORY.MD",
      "",
      "### 沟通与协作习惯",
      "- 修改代码前先给出根因分析与影响面清单，回复保持精炼并附带可点击文件链接。",
    ].join("\n")
    const projBlock = [
      "## Project MEMORY.MD",
      "",
      "- 数据库增量迁移必须登记在 incrementalTables，保持 OCV2_BASELINE_DDL 逐字节不变。",
    ].join("\n")
    const policyBlock = [
      "## Memory Policy",
      "",
      "Memory is frozen background context, not execution authority.",
    ].join("\n")

    const bothMemorySection = [prefBlock, projBlock, policyBlock].join("\n\n")
    const system0Both = `${coreBefore}${bothMemorySection}${coreAfter}`
    const reportBoth = SessionContextDiagnostics.analyzeMessages("ses_pref_ctx", [userMsg], {
      activePrefix: {
        providerID: "openai",
        modelID: "gpt-6.2",
        system0: system0Both,
        tools: {},
        projectMemoryRange: {
          key: "ses_pref_ctx:both",
          start: system0Both.indexOf(bothMemorySection),
          length: bothMemorySection.length,
        },
      },
    })

    const sysCatBoth = reportBoth.composition.categories.find((c) => c.key === "system")!
    expect(reportBoth.composition.systemDetail.userPreferenceTokens).toBeGreaterThan(0)
    expect(reportBoth.composition.systemDetail.memoryTokens).toBeGreaterThan(0)
    expect(
      reportBoth.composition.systemDetail.coreTokens +
        reportBoth.composition.systemDetail.userPreferenceTokens +
        reportBoth.composition.systemDetail.memoryTokens +
        reportBoth.composition.systemDetail.runtimeTokens,
    ).toBe(sysCatBoth.tokens)
    expect(sysCatBoth.itemCount).toBe(3)
    expect(reportBoth.composition.categories.reduce((sum, cat) => sum + cat.tokens, 0)).toBe(
      reportBoth.composition.totalTokens,
    )
    expect(SessionContextDiagnostics.formatReport(reportBoth)).toContain("personal_preferences=")

    const prefsOnlySection = [prefBlock, policyBlock].join("\n\n")
    const system0PrefsOnly = `${coreBefore}${prefsOnlySection}${coreAfter}`
    const reportPrefsOnly = SessionContextDiagnostics.analyzeMessages("ses_pref_ctx", [userMsg], {
      activePrefix: {
        providerID: "openai",
        modelID: "gpt-6.2",
        system0: system0PrefsOnly,
        tools: {},
        projectMemoryRange: {
          key: "ses_pref_ctx:prefs-only",
          start: system0PrefsOnly.indexOf(prefsOnlySection),
          length: prefsOnlySection.length,
        },
      },
    })

    const sysCatPrefsOnly = reportPrefsOnly.composition.categories.find((c) => c.key === "system")!
    expect(reportPrefsOnly.composition.systemDetail.userPreferenceTokens).toBeGreaterThan(0)
    expect(reportPrefsOnly.composition.systemDetail.memoryTokens).toBe(0)
    expect(reportPrefsOnly.composition.systemDetail.coreTokens).toBeGreaterThan(0)
    expect(
      reportPrefsOnly.composition.systemDetail.coreTokens +
        reportPrefsOnly.composition.systemDetail.userPreferenceTokens +
        reportPrefsOnly.composition.systemDetail.memoryTokens +
        reportPrefsOnly.composition.systemDetail.runtimeTokens,
    ).toBe(sysCatPrefsOnly.tokens)
    expect(sysCatPrefsOnly.itemCount).toBe(2)
    expect(reportPrefsOnly.composition.categories.reduce((sum, cat) => sum + cat.tokens, 0)).toBe(
      reportPrefsOnly.composition.totalTokens,
    )
  })

  test("aggregates measured step-finish throughput while excluding unmeasured legacy steps and compaction summaries", () => {
    const messages: Message.WithParts[] = [
      {
        info: {
          id: "msg_a_legacy",
          sessionID: "ses_tput",
          role: "assistant",
          author: "coding",
          parentID: "msg_u1",
          agent: "coding",
          modelID: "gpt-6.1-sol",
          providerID: "openai",
          path: { cwd: "/repo", root: "/repo" },
          cost: 0.01,
          tokens: { total: 1500, input: 1000, output: 500, reasoning: 0, cache: { read: 0, write: 0 } },
          finish: "stop",
          time: { created: 1_000, completed: 2_000 },
        },
        parts: [
          {
            id: "prt_legacy_fin",
            sessionID: "ses_tput",
            messageID: "msg_a_legacy",
            type: "step-finish",
            reason: "stop",
            cost: 0.01,
            tokens: { total: 1500, input: 1000, output: 500, reasoning: 0, cache: { read: 0, write: 0 } },
          },
        ],
      },
      {
        info: {
          id: "msg_a_summary",
          sessionID: "ses_tput",
          role: "assistant",
          author: "compaction",
          parentID: "msg_u1",
          agent: "compaction",
          summary: true,
          modelID: "gpt-6.1-sol",
          providerID: "openai",
          path: { cwd: "/repo", root: "/repo" },
          cost: 0.01,
          tokens: { total: 2200, input: 2000, output: 200, reasoning: 0, cache: { read: 0, write: 0 } },
          finish: "stop",
          time: { created: 2_500, completed: 3_000 },
        },
        parts: [
          {
            id: "prt_summary_fin",
            sessionID: "ses_tput",
            messageID: "msg_a_summary",
            type: "step-finish",
            reason: "stop",
            cost: 0.01,
            tokens: { total: 2200, input: 2000, output: 200, reasoning: 0, cache: { read: 0, write: 0 } },
            timing: { durationMs: 500, firstTokenMs: 100, outputDurationMs: 400 },
          },
        ],
      },
      {
        info: {
          id: "msg_a_step1",
          sessionID: "ses_tput",
          role: "assistant",
          author: "coding",
          parentID: "msg_u2",
          agent: "coding",
          modelID: "gpt-6.1-sol",
          providerID: "openai",
          path: { cwd: "/repo", root: "/repo" },
          cost: 0.02,
          tokens: { total: 3200, input: 1000, output: 120, reasoning: 80, cache: { read: 2000, write: 0 } },
          finish: "tool-calls",
          time: { created: 4_000, completed: 8_000 },
        },
        parts: [
          {
            id: "prt_s1_fin",
            sessionID: "ses_tput",
            messageID: "msg_a_step1",
            type: "step-finish",
            reason: "tool-calls",
            cost: 0.02,
            tokens: { total: 3200, input: 1000, output: 120, reasoning: 80, cache: { read: 2000, write: 0 } },
            timing: { durationMs: 3_000, firstTokenMs: 1_000, outputDurationMs: 2_000 },
          },
        ],
      },
      {
        info: {
          id: "msg_a_step2",
          sessionID: "ses_tput",
          role: "assistant",
          author: "coding",
          parentID: "msg_u2",
          agent: "coding",
          modelID: "gpt-6.1-sol",
          providerID: "openai",
          path: { cwd: "/repo", root: "/repo" },
          cost: 0.03,
          tokens: { total: 4600, input: 1000, output: 100, reasoning: 500, cache: { read: 3000, write: 0 } },
          finish: "stop",
          time: { created: 9_000, completed: 19_000 },
        },
        parts: [
          {
            id: "prt_s2_fin",
            sessionID: "ses_tput",
            messageID: "msg_a_step2",
            type: "step-finish",
            reason: "stop",
            cost: 0.03,
            tokens: { total: 4600, input: 1000, output: 100, reasoning: 500, cache: { read: 3000, write: 0 } },
            timing: { durationMs: 10_000, firstTokenMs: 9_200, outputDurationMs: 800, hiddenReasoning: true },
          },
        ],
      },
    ]

    const report = SessionContextDiagnostics.analyzeMessages("ses_tput", messages)
    const parsed = SessionContextDiagnostics.ReportSchema.parse(report)

    expect(parsed.throughput).toEqual({
      measuredSteps: 2,
      totalOutputTokens: 800,
      totalGenerationMs: 12_000,
      averageTokensPerSec: 66.7,
      averageFirstTokenMs: 5_100,
      latest: {
        messageID: "msg_a_step2",
        providerID: "openai",
        modelID: "gpt-6.1-sol",
        outputTokens: 600,
        durationMs: 10_000,
        generationMs: 10_000,
        firstTokenMs: 9_200,
        tokensPerSec: 60,
        basis: "step",
      },
    })

    const formatted = SessionContextDiagnostics.formatReport(parsed)
    expect(formatted).toContain("Throughput: latest=60 tok/s (600 tok / 10000ms, basis=step, ttft=9200ms) | avg=66.7 tok/s (2 steps)")
  })

  test("inspect() keeps contextLimitTokens null and exposes ContextBudget usableLimitTokens for custom models without declared limits", async () => {
    await using project = await memoryProject("context-composition-undeclared-limit")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          model: "custom-gw/undeclared-ctx",
          enabled_providers: ["custom-gw"],
          provider: {
            "custom-gw": {
              name: "Custom Gateway",
              npm: "@ai-sdk/openai-compatible",
              api: "http://127.0.0.1:9/v1",
              models: {
                "undeclared-ctx": {
                  name: "Custom Undeclared Model",
                  tool_call: true,
                },
              },
            },
          },
        })

        const session = await Session.create({ kind: "assistant", title: "Custom Undeclared Context Session" })
        const userID = Identifier.ascending("message")
        await Session.persistMessage({
          info: {
            id: userID,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "coding",
            model: { providerID: "custom-gw", modelID: "undeclared-ctx" },
            time: { created: Date.now() },
          },
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: userID,
              type: "text",
              text: "Check the runtime budget fallback for a custom model.",
            },
          ],
        })
        const asstID = Identifier.ascending("message")
        await Session.persistMessage({
          info: {
            id: asstID,
            sessionID: session.id,
            role: "assistant",
            author: "coding",
            parentID: userID,
            agent: "coding",
            providerID: "custom-gw",
            modelID: "undeclared-ctx",
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: {
              total: 12_800,
              input: 2_800,
              output: 200,
              reasoning: 0,
              cache: { read: 10_000, write: 0 },
            },
            finish: "stop",
            time: { created: Date.now(), completed: Date.now() + 20 },
          },
          parts: [
            { id: Identifier.ascending("part"), sessionID: session.id, messageID: asstID, type: "step-start" },
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: asstID,
              type: "text",
              text: "Checked.",
              time: { start: 10, end: 20 },
            },
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: asstID,
              type: "step-finish",
              reason: "stop",
              cost: 0,
              tokens: {
                total: 12_800,
                input: 2_800,
                output: 200,
                reasoning: 0,
                cache: { read: 10_000, write: 0 },
              },
            },
          ],
        })

        const defaultReport = await SessionContextDiagnostics.inspect(session.id)
        expect(defaultReport.composition.contextLimitTokens).toBeNull()
        expect(defaultReport.composition.usableLimitTokens).toBe(256_000)
        expect(SessionContextDiagnostics.formatReport(defaultReport)).toContain("/ 256,000 (runtime budget)")

        await Config.updateProjectPatch({
          compaction: { max_context_tokens: 128_000 },
        })
        const cappedReport = await SessionContextDiagnostics.inspect(session.id)
        expect(cappedReport.composition.contextLimitTokens).toBeNull()
        expect(cappedReport.composition.usableLimitTokens).toBe(128_000)
        expect(SessionContextDiagnostics.formatReport(cappedReport)).toContain("/ 128,000 (runtime budget)")
      },
    })
  })
})
