import { conversationAuthority } from "./fixture/conversation-authority"
import { afterEach, describe, expect, test } from "bun:test"
import { jsonSchema } from "ai"
import { Database } from "../src/storage/db"
import fs from "node:fs/promises"
import path from "node:path"
import type { SessionAgentRuntime } from "../src/agent/session-agent-runtime"
import { CapabilityRules } from "../src/capability/rules"
import { CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS } from "../src/capability/routine-tools"
import { Identifier } from "../src/id/id"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { analyzeMessages } from "../src/session/context-diagnostics"
import { SessionEventLog } from "../src/session/event-log"
import type { Message } from "../src/session/message"
import { RequestBudget } from "../src/session/request-budget"
import { SessionRuntimeContext } from "../src/session/runtime-context"
import { SystemPrompt } from "../src/session/system"
import type { ResolvedSkillSurface } from "../src/skill/surface"
import { ReadTool } from "../src/tool/read"
import { ApplyPatchTool } from "../src/tool/apply_patch"
import { ListTool, renderDirectoryTree } from "../src/tool/ls"
import { MAX_PTC_RPC_RESPONSE_CHARS, RunScriptTool, serializePtcRpcResponse } from "../src/tool/run-script"
import { Tool } from "../src/tool/tool"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function makeToolCtx(sessionID: string, toolIDs: readonly string[] = CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS): Promise<Tool.Context> {
  return {
    sessionID,
    messageID: Identifier.ascending("message"),
    agent: "coding",
    abort: new AbortController().signal,
    callID: Identifier.ascending("part"),
    messages: [],
    executionAuthority: await conversationAuthority(sessionID),
    executionSurface: Tool.executionSurface(
      [...toolIDs],
      CapabilityRules.fromConfig({ "*": "allow" }),
    ),
    metadata: () => {},
  }
}

function makeSkillSurface(skills: Array<{ name: string; description: string; enabled?: boolean }>, family: "standard" | "mission" = "standard"): ResolvedSkillSurface {
  return {
    agent: "coding",
    family,
    tool_id: family === "mission" ? "mission_skill" : "skill",
    tool_available: true,
    skills: skills.map((s) => ({
      name: s.name,
      description: s.description,
      location: `/skills/${s.name}/SKILL.md`,
      enabled: s.enabled ?? true,
      source: "workspace" as const,
    })),
  } as unknown as ResolvedSkillSurface
}

describe("Harness Round 14: RunScriptTool Caching & Bounded IPC, ListTool Windows POSIX Tree, SQL Skill Baseline Pushdown, SystemPrompt True LRU & Slim Policy, ApplyPatchTool Windows Path & Zero-Alloc Diagnostics", () => {
  test("R14-1: RunScriptTool coerces timeout_ms, safely bounds BigInt/circular RPC responses, and executes repeated bridged RPC calls cleanly", async () => {
    expect(MAX_PTC_RPC_RESPONSE_CHARS).toBe(512 * 1024)

    const circular: Record<string, unknown> = { count: 99n }
    circular.self = circular
    const safeSmall = serializePtcRpcResponse({
      title: "test",
      output: "ok",
      metadata: circular,
    })
    const parsedSmall = JSON.parse(safeSmall) as { title: string; output: string; metadata: { count: string; self: string } }
    expect(parsedSmall.title).toBe("test")
    expect(parsedSmall.output).toBe("ok")
    expect(parsedSmall.metadata.count).toBe("99n")
    expect(parsedSmall.metadata.self).toBe("[Circular]")

    const oversized = serializePtcRpcResponse(
      {
        title: "large",
        output: "x".repeat(4000),
        metadata: { blob: "m".repeat(3000) },
      },
      1024,
    )
    const parsedLarge = JSON.parse(oversized) as {
      title: string
      output: string
      metadata: { _ptcMetadataTruncated?: boolean; originalMetadataChars?: number }
    }
    expect(parsedLarge.metadata._ptcMetadataTruncated).toBe(true)
    expect(parsedLarge.metadata.originalMetadataChars).toBeGreaterThan(3000)
    expect(parsedLarge.output).toContain("chars truncated from PTC tool RPC response")

    await using project = await memoryProject("r14-run-script")
    await fs.writeFile(path.join(project.path, "one.txt"), "alpha-1\n", "utf8")
    await fs.writeFile(path.join(project.path, "two.txt"), "beta-2\n", "utf8")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "R14 RunScript" })
        const runScript = await RunScriptTool.init()
        const coerced = runScript.parameters.parse({
          code: "return 1",
          timeout_ms: "15000",
        })
        expect(coerced.timeout_ms).toBe(15000)

        const result = await runScript.execute(
          {
            timeout_ms: coerced.timeout_ms,
            code: `
              const r1 = await tools.read({ filePath: "one.txt" })
              const r2 = await tools.read({ filePath: "two.txt" })
              const r3 = await tools.read({ filePath: "one.txt" })
              return {
                hasAlpha: r1.output.includes("alpha-1") && r3.output.includes("alpha-1"),
                hasBeta: r2.output.includes("beta-2"),
              }
            `,
          },
          await makeToolCtx(session.id),
        )
        expect(result.output).toContain('"hasAlpha": true')
        expect(result.output).toContain('"hasBeta": true')
      },
    })
  })

  test("R14-2: ListTool renderDirectoryTree normalizes Windows backslashes into hierarchical POSIX tree in O(D) and executes on real nested directories", async () => {
    const rendered = renderDirectoryTree("C:\\repo", [
      "src\\nested\\b.ts",
      "src\\nested\\a.ts",
      "src\\top.ts",
      "README.md",
      "docs/guide/intro.md",
    ])
    expect(rendered).toBe(
      [
        "C:\\repo/",
        "  docs/",
        "    guide/",
        "      intro.md",
        "  src/",
        "    nested/",
        "      a.ts",
        "      b.ts",
        "    top.ts",
        "  README.md",
        "",
      ].join("\n"),
    )

    await using project = await memoryProject("r14-list-tree")
    await fs.mkdir(path.join(project.path, "pkg", "sub"), { recursive: true })
    await fs.writeFile(path.join(project.path, "pkg", "sub", "leaf.ts"), "export const x = 1\n", "utf8")
    await fs.writeFile(path.join(project.path, "root.txt"), "root\n", "utf8")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "R14 List" })
        const listTool = await ListTool.init()
        const result = await listTool.execute({ path: path.join(project.path, "pkg") }, await makeToolCtx(session.id))
        expect(result.metadata.count).toBe(1)
        expect(result.output).toContain("  sub/\n    leaf.ts\n")
        const rootResult = await listTool.execute({}, await makeToolCtx(session.id))
        expect(rootResult.metadata.count).toBeGreaterThanOrEqual(2)
        expect(rootResult.output).toContain("  pkg/\n    sub/\n      leaf.ts\n")
        expect(rootResult.output).toContain("  root.txt\n")
      },
    })
  })

  test("R14-3: SessionRuntimeContext.loadSkillSurfaceBaseline reads only post-compaction_checkpoint skill baselines via SQL pushdown", async () => {
    await using project = await memoryProject("r14-skill-baseline")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "R14 Baseline Pushdown" })

        const savedPre = SessionRuntimeContext.saveSkillSurfaceBaseline({
          sessionID: session.id,
          agent: "coding",
          toolID: "skill",
          baselineNames: ["pre-skill"],
          baselineEntries: [{ name: "pre-skill", description: "Before compaction" }],
          stableSection: "## Skill Policy\n- pre-skill: Before compaction",
        })
        expect(savedPre).toBe(true)

        SessionEventLog.append({
          sessionID: session.id,
          kind: "compaction_checkpoint",
          refID: Identifier.ascending("message"),
          payload: { summary: "compacted" },
        })

        const savedPost = SessionRuntimeContext.saveSkillSurfaceBaseline({
          sessionID: session.id,
          agent: "coding",
          toolID: "skill",
          baselineNames: ["post-skill"],
          baselineEntries: [{ name: "post-skill", description: "After compaction" }],
          stableSection: "## Skill Policy\n- post-skill: After compaction",
        })
        expect(savedPost).toBe(true)

        const loaded = SessionRuntimeContext.loadSkillSurfaceBaseline(session.id, "coding", "skill")
        expect(loaded?.baselineEntries).toEqual([{ name: "post-skill", description: "After compaction" }])
        expect(loaded?.stableSection).toBe("## Skill Policy\n- post-skill: After compaction")
      },
    })
  })

  test("active prefixes follow committed transitions, including rollback and a new compaction window", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { id } = await Session.create({ kind: "assistant", title: "Prefix transitions" })
        const record = (system0: string) => SystemPrompt.recordActivePrefix(id, {
          providerID: "p", modelID: "m", system0,
          tools: { read: { inputSchema: jsonSchema({ type: "object" }), description: "Read a file", strict: false } },
        })
        const history = () => SessionEventLog.list(id, { kinds: ["session_control"] }).map((event) => event.payload.system0)
        record("A")
        SystemPrompt.clearSession(id)
        record("A")
        expect(history()).toEqual(["A"])
        expect(() => Database.immediateTransaction(() => {
          record("uncommitted")
          throw new Error("roll back prefix")
        })).toThrow("roll back prefix")
        expect(SystemPrompt.activePrefix(id)).toMatchObject({
          system0: "A", tools: { read: { description: "Read a file", strict: false } },
        })
        record("B")
        record("A")
        SessionEventLog.append({ sessionID: id, kind: "compaction_checkpoint", refID: "checkpoint", payload: {} })
        record("A")
        expect(history()).toEqual(["A", "B", "A", "A"])
        SessionEventLog.append({ sessionID: id, kind: "session_control", refID: "other", payload: { control_kind: "other" } })
        expect(SystemPrompt.activePrefix(id)?.system0).toBe("A")
      },
    })
  })

  test("R14-4: SystemPrompt renders compact sorted skills policy and refreshes the sessionSkills cache on hits", async () => {
    await using project = await memoryProject("r14-system-lru")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const dummyAgent = { name: "coding" } as unknown as SessionAgentRuntime
        const standardText = await SystemPrompt.skills(dummyAgent, {
          surface: makeSkillSurface([
            { name: "zeta", description: "Zeta flow" },
            { name: "alpha", description: "Alpha flow" },
          ]),
        })
        expect(standardText).toBeDefined()
        expect(standardText!).toContain("## Skill Policy")
        expect(standardText!).toContain('@skill("<exact-name>")')
        expect(standardText!).toContain("<available_skills>\n- alpha: Alpha flow\n- zeta: Zeta flow\n</available_skills>")
        expect(standardText!.length).toBeLessThan(900)

        const missionText = await SystemPrompt.skills(dummyAgent, {
          surface: makeSkillSurface([{ name: "brief", description: "Mission brief" }], "mission"),
        })
        expect(missionText).toBeDefined()
        expect(missionText!).toContain("## Mission Skill Policy")
        expect(missionText!).toContain('@mission("<exact-name>")')
        expect(missionText!).toContain("<available_skills>\n- brief: Mission brief\n</available_skills>")

        // Verify true LRU refresh on sessionSkills: hit s0 before inserting s256 so s0 retains frozen baseline.
        const initialSurface = makeSkillSurface([{ name: "pinned-zero", description: "Zero baseline" }])
        const changedSurface = makeSkillSurface([{ name: "changed-zero", description: "Updated catalog" }])
        await SystemPrompt.sessionSkills(dummyAgent, { sessionID: "skills-lru-0", surface: initialSurface })
        for (let i = 1; i < 256; i += 1) {
          await SystemPrompt.sessionSkills(dummyAgent, {
            sessionID: `skills-lru-${i}`,
            surface: makeSkillSurface([{ name: `skill-${i}`, description: `Desc ${i}` }]),
          })
        }
        // Hit skills-lru-0 to promote it to MRU
        const refreshedHit = await SystemPrompt.sessionSkills(dummyAgent, {
          sessionID: "skills-lru-0",
          surface: changedSurface,
        })
        expect(refreshedHit.baselineEntries.map((e) => e.name)).toEqual(["pinned-zero"])

        // Insert 257th session to trigger eviction of skills-lru-1 (not skills-lru-0)
        await SystemPrompt.sessionSkills(dummyAgent, {
          sessionID: "skills-lru-256",
          surface: makeSkillSurface([{ name: "skill-256", description: "Desc 256" }]),
        })
        const survived = await SystemPrompt.sessionSkills(dummyAgent, {
          sessionID: "skills-lru-0",
          surface: changedSurface,
        })
        expect(survived.baselineEntries.map((e) => e.name)).toEqual(["pinned-zero"])
        expect(survived.newlyMounted.map((e) => e.name)).toEqual(["changed-zero"])
      },
    })
  })

  test("R14-5: ApplyPatchTool updates and moves files cleanly, normalizing POSIX-style drive paths on Windows", async () => {
    await using project = await memoryProject("r14-apply-patch")
    const srcFile = path.join(project.path, "source.ts")
    await fs.writeFile(srcFile, "export const value = 1\n", "utf8")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "R14 ApplyPatch" })
        const reader = await ReadTool.init()
        const observed = await reader.execute({ filePath: srcFile }, await makeToolCtx(session.id))
        expect(observed.output).toContain("export const value = 1")
        const applyPatch = await ApplyPatchTool.init()

        const toPatchPath = (absPath: string) => {
          if (process.platform === "win32") {
            const match = /^([A-Za-z]):[\\/](.*)$/.exec(absPath)
            if (match) {
              return `/${match[1]!.toLowerCase()}/${match[2]!.replaceAll("\\", "/")}`
            }
          }
          return absPath
        }

        const targetFile = path.join(project.path, "moved.ts")
        const patchText = [
          "*** Begin Patch",
          `*** Update File: ${toPatchPath(srcFile)}`,
          `*** Move to: ${toPatchPath(targetFile)}`,
          "@@",
          "-export const value = 1",
          "+export const value = 42",
          "*** End Patch",
        ].join("\n")

        const result = await applyPatch.execute({ patchText }, await makeToolCtx(session.id))
        expect(result.output).toContain("Success. Updated the following files:")
        const movedContent = await fs.readFile(targetFile, "utf8")
        expect(movedContent).toBe("export const value = 42\n")
      },
    })
  })

  test("R14-6: RequestBudget.estimateJsonValueChars matches JSON.stringify length without allocation and powers SessionContextDiagnostics toolInputChars", () => {
    const complexPayload = {
      path: "src/app.ts",
      lines: [1, 2, 300],
      flags: { strict: true, dryRun: false, empty: null },
      snippet: 'const msg = "hello\\n世界"\n',
    }
    expect(RequestBudget.estimateJsonValueChars(complexPayload)).toBe(JSON.stringify(complexPayload).length)

    const circular: Record<string, unknown> = { big: 12345678901234567890n }
    circular.loop = circular
    const circularChars = RequestBudget.estimateJsonValueChars(circular)
    expect(circularChars).toBeGreaterThan(20)
    expect(Number.isInteger(circularChars)).toBe(true)

    const secondInput = { query: "renderDirectoryTree", limit: 25 }
    const messages: Message.WithParts[] = [
      {
        info: {
          id: "msg_a1",
          sessionID: "ses_diag_14",
          role: "assistant",
          parentID: "msg_u1",
          modelID: "m",
          providerID: "p",
          mode: "coding",
          agent: "coding",
          path: { cwd: ".", root: "." },
          cost: 0,
          tokens: { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: 1, completed: 2 },
        },
        parts: [
          {
            id: "prt_1",
            sessionID: "ses_diag_14",
            messageID: "msg_a1",
            type: "tool",
            callID: "call_1",
            tool: "read",
            state: {
              status: "completed",
              input: complexPayload,
              output: "file contents",
              title: "src/app.ts",
              metadata: {},
              time: { start: 1, end: 2 },
            },
          },
          {
            id: "prt_2",
            sessionID: "ses_diag_14",
            messageID: "msg_a1",
            type: "tool",
            callID: "call_2",
            tool: "search_code",
            state: {
              status: "error",
              input: secondInput,
              error: "timeout",
              time: { start: 2, end: 3 },
            },
          },
        ],
      },
    ]

    const report = analyzeMessages("ses_diag_14", messages)
    expect(report.payloadChars.totalToolCalls).toBe(2)
    expect(report.payloadChars.failedToolCalls).toBe(1)
    expect(report.payloadChars.toolInputChars).toBe(
      JSON.stringify(complexPayload).length + JSON.stringify(secondInput).length,
    )
    expect(report.payloadChars.toolOutputChars).toBe("file contents".length)
  })
})
