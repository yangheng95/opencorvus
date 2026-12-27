import { describe, expect, test } from "bun:test"
import { accumulateTaskActiveElapsedFromEvents } from "../src/services/task-runtime-activity"
import { latestTranscriptRunTiming } from "../src/services/conversation-projection"
import {
  commandPaletteMatchTier,
  presentCommandPaletteEntries,
  type PaletteCommandEntry,
} from "../src/components/command-palette-grouping"
import { permissionGrantScopeHint, permissionGrantScopeSummary } from "../src/utils/permission-grant-scope"
import { setLocale } from "../src/utils/i18n"

describe("Slices AG-AH overlay coherence contracts", () => {
  test("AH-02: event-stream active elapsed preserves 40s+ stopped Task runs, excludes idle gaps, and resists mid-run guidance messages", () => {
    const events = [
      { type: "task.created", emittedAt: 1798335529422, payload: { taskID: "tsk_1" } },
      { type: "agent.execution.lifecycle", emittedAt: 1798335534930, payload: { taskID: "tsk_1", status: { type: "streaming" } } },
      { type: "task.settled", emittedAt: 1798335537725, payload: { taskID: "tsk_1" } },
      // ~49s idle gap — must NOT be counted
      { type: "task.message", emittedAt: 1798335586439, payload: { taskID: "tsk_1" } },
      { type: "agent.execution.lifecycle", emittedAt: 1798335587253, payload: { taskID: "tsk_1", status: { type: "streaming" } } },
      { type: "task.settled", emittedAt: 1798335591045, payload: { taskID: "tsk_1" } },
      // ~26s idle gap — must NOT be counted
      { type: "task.message", emittedAt: 1798335617563, payload: { taskID: "tsk_1" } },
      { type: "agent.execution.lifecycle", emittedAt: 1798335618410, payload: { taskID: "tsk_1", status: { type: "streaming" } } },
      { type: "interaction.requested", emittedAt: 1798335618835, payload: { taskID: "tsk_1" } },
      { type: "artifact.persisted", emittedAt: 1798335627050, payload: { taskID: "tsk_1" } },
      { type: "agent.coordination.requested", emittedAt: 1798335655829, payload: { taskID: "tsk_1" } },
      { type: "task.stop.requested", emittedAt: 1798335657146, payload: { taskID: "tsk_1" } },
      { type: "task.stop.settled", emittedAt: 1798335657449, payload: { taskID: "tsk_1" } },
      // Foreign task event must be ignored
      { type: "task.message", emittedAt: 1798335700000, payload: { taskID: "tsk_other" } },
    ]
    const result = accumulateTaskActiveElapsedFromEvents({ taskID: "tsk_1", events })
    const expectedMs =
      (1798335537725 - 1798335529422) +
      (1798335591045 - 1798335586439) +
      (1798335657449 - 1798335617563)
    expect(result.elapsedMs).toBe(expectedMs)
    expect(result.active).toBe(false)
    expect(result.observedAt).toBe(1798335657449)

    // Transcript fallback must ignore child-session guidance user messages when computing settled run duration
    const transcript = [
      { info: { id: "m1", role: "user", sessionID: "ses_root", time: { created: 1798335618059 } }, parts: [] },
      { info: { id: "m2", role: "assistant", sessionID: "ses_worker", time: { created: 1798335627561, completed: 1798335657241 } }, parts: [] },
      { info: { id: "m3", role: "user", sessionID: "ses_worker", time: { created: 1798335656078 } }, parts: [] },
      { info: { id: "m4", role: "assistant", sessionID: "ses_root", time: { created: 1798335656130, completed: 1798335656763 } }, parts: [] },
    ] as unknown as Parameters<typeof latestTranscriptRunTiming>[0]
    const fallback = latestTranscriptRunTiming(transcript, "ses_root")
    expect(fallback.runStartedAt).toBe(1798335618059)
    expect(fallback.settledDurationMs).toBeGreaterThanOrEqual(29_680)
  })

  test("AH-07: non-empty command palette queries rank visible word/prefix hits ahead of hidden metadata substrings", () => {
    const enEntries: PaletteCommandEntry[] = [
      {
        id: "project:browse",
        label: "Directory path",
        group: "Suggested",
        keywords: "open folder project workspace directory path",
      },
      {
        id: "files:browse",
        label: "Browse files",
        hint: "Browse and edit files in the selected project.",
        group: "Commands",
        keywords: "files explorer workspace tree",
      },
      {
        id: "space:open",
        label: "Open Artifact Space",
        hint: "Browse, search, and inspect all generated artifacts",
        group: "Commands",
        keywords: "artifact space deliverables",
      },
    ]

    // Empty query preserves Suggested group ahead of Commands
    const emptyPresented = presentCommandPaletteEntries(enEntries, {
      groupOrder: ["Work", "Suggested", "Commands"],
      recentLimit: 9,
      query: "",
    })
    expect(emptyPresented.map((entry) => entry.id)).toEqual(["project:browse", "files:browse", "space:open"])

    // Query "space" puts visible word match "Open Artifact Space" first ahead of hidden "workspace" substring
    expect(commandPaletteMatchTier(enEntries[2]!, "space")).toBe(1)
    expect(commandPaletteMatchTier(enEntries[0]!, "space")).toBe(6)
    const spacePresented = presentCommandPaletteEntries(enEntries, {
      groupOrder: ["Work", "Suggested", "Commands"],
      recentLimit: 9,
      query: "space",
    })
    expect(spacePresented[0]!.id).toBe("space:open")
    expect(spacePresented[0]!.groupStart).toBe(true)

    // Chinese query "MCP" ranks visible "MCP 连接" ahead of keyword-only matches "编程" and "通用工作"
    const zhEntries: PaletteCommandEntry[] = [
      { id: "settings:code", label: "编程", hint: "设置", group: "命令", keywords: "code mcp cli" },
      { id: "settings:work", label: "通用工作", hint: "设置", group: "命令", keywords: "work mcp" },
      { id: "settings:mcp", label: "MCP 连接", hint: "设置", group: "命令", keywords: "mcp servers connections" },
    ]
    const mcpPresented = presentCommandPaletteEntries(zhEntries, {
      groupOrder: ["工作", "推荐", "命令"],
      recentLimit: 9,
      query: "MCP",
    })
    expect(mcpPresented.map((entry) => entry.id)).toEqual(["settings:mcp", "settings:code", "settings:work"])
  })

  test("AH-10: built-in provider_tool with identical tool and provider names omits redundant provider qualifier in both locales", async () => {
    const builtinScope = {
      grant_pattern: {
        kind: "provider_tool",
        tool_name: "dispatch_agents",
        provider_kind: "builtin",
        provider_id: "dispatch_agents",
      },
    }
    const mcpScope = {
      grant_pattern: {
        kind: "provider_tool",
        tool_name: "create_issue",
        provider_kind: "mcp",
        provider_id: "github",
      },
    }

    await setLocale("en-US")
    const enBuiltinHint = permissionGrantScopeHint(builtinScope, ["allow_task"])
    const enBuiltinSummary = permissionGrantScopeSummary(builtinScope)
    const enMcpHint = permissionGrantScopeHint(mcpScope, ["allow_task"])
    expect(enBuiltinHint).toBe(
      "Choosing “Allow for Task” approves future dispatch_agents calls (including different arguments). Choose “Allow Once” to approve only this exact request.",
    )
    expect(enBuiltinSummary).toBe("All dispatch_agents calls")
    expect(enMcpHint).toContain("future create_issue calls via github")

    await setLocale("zh-CN")
    const zhBuiltinHint = permissionGrantScopeHint(builtinScope, ["allow_task"])
    const zhBuiltinSummary = permissionGrantScopeSummary(builtinScope)
    const zhMcpHint = permissionGrantScopeHint(mcpScope, ["allow_task"])
    expect(zhBuiltinHint).toBe(
      "选择“本任务允许”将放行后续 dispatch_agents 调用（含不同参数）。若仅批准当前这一次请求，请选择“本次允许”。",
    )
    expect(zhBuiltinSummary).toBe("全部 dispatch_agents 调用")
    expect(zhMcpHint).toContain("通过 github 执行的后续 create_issue 调用")
    await setLocale("en-US")
  })
})
