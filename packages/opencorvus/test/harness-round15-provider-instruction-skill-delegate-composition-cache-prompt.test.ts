import { afterEach, describe, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Config } from "../src/config/config"
import { Identifier } from "../src/id/id"
import { MemoryInjection } from "../src/memory/injection"
import { Instance } from "../src/project/instance"
import { OBSERVABLE_WORK_NARRATIVE } from "../src/prompt/fragments/observable-work-narrative"
import { SOFTWARE_ENGINEERING_DISCIPLINE } from "../src/prompt/fragments/software-engineering-discipline"
import { Provider } from "../src/provider/provider"
import { Session } from "../src/session"
import { SessionEventLog } from "../src/session/event-log"
import { InstructionPrompt } from "../src/session/instruction"
import { fingerprintPromptComposition } from "../src/session/prompt-composition"
import { MemoryTool } from "../src/tool/memory"
import { MAX_SAMPLED_SKILL_SCAN_LIMIT, sampledSkillSupportingFilePaths } from "../src/tool/skill"
import { CanonicalCache } from "../src/util/canonical-cache"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Provider.resetAll()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Harness Round 15: Provider Single-Parse & Instance State, Single-Readdir InstructionPrompt, Bounded Skill Sampler, SQL Delegate Progress, True-LRU CanonicalCache, Media-Aware PromptComposition & Prompt Slimming", () => {
  test("R15-1: Provider parses config once per stateFor, dedupes load issues in O(N), and disposes scoped state with Instance", async () => {
    const deduped = Provider.dedupeLoadIssues([
      { phase: "provider.load", providerID: "p1", message: "m1" },
      { phase: "provider.load", providerID: "p1", message: "m1" },
      { phase: "provider.model", providerID: "p1", modelID: "mod1", message: "m2" },
      { phase: "provider.model", providerID: "p1", modelID: "mod1", message: "m2" },
      { phase: "provider.load", providerID: "p2", message: "m1" },
    ])
    expect(deduped).toEqual([
      { phase: "provider.load", providerID: "p1", message: "m1" },
      { phase: "provider.model", providerID: "p1", modelID: "mod1", message: "m2" },
      { phase: "provider.load", providerID: "p2", message: "m1" },
    ])

    await using project = await memoryProject("r15-provider-parse")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const cfg = Config.Info.parse({
          provider: {
            "r15-mock": {
              name: "R15 Mock",
              npm: "@ai-sdk/openai-compatible",
              api: "http://127.0.0.1:9999/v1",
              options: { baseURL: "http://127.0.0.1:9999/v1", apiKey: "k" },
              models: {
                m1: { id: "m1", name: "M1", tool_call: true, limit: { context: 64_000, output: 4_096 } },
              },
            },
          },
        })
        // Warm cold build once so project Plugin/Config initialization settles, then verify hot stateFor parses once.
        const initial = await Provider.list({ config: cfg })
        expect(initial["r15-mock"]?.id).toBe("r15-mock")
        const parseSpy = spyOn(Config.Info, "parse")
        try {
          const providers = await Provider.list({ config: cfg })
          expect(providers["r15-mock"]?.id).toBe("r15-mock")
          expect(parseSpy).toHaveBeenCalledTimes(1)
        } finally {
          parseSpy.mockRestore()
        }
      },
    })
  })

  test("R15-2: InstructionPrompt discovers candidate files in one readdir, respects sessionID effective config, and bounds claims LRU", async () => {
    await using project = await memoryProject("r15-instruction-single-readdir")
    const subA = path.join(project.path, "pkg", "a")
    const subB = path.join(project.path, "pkg", "b")
    await fs.mkdir(subA, { recursive: true })
    await fs.mkdir(subB, { recursive: true })
    await fs.writeFile(path.join(project.path, "AGENTS.md"), "# Root rules\n", "utf8")
    await fs.writeFile(path.join(subA, "CLAUDE.md"), "# Claude fallback\n", "utf8")
    await fs.writeFile(path.join(subA, "AGENTS.md"), "# Agents primary\n", "utf8")
    await fs.writeFile(path.join(subB, "AGENT.md"), "# Agent secondary\n", "utf8")
    await fs.writeFile(path.join(subA, "index.ts"), "export const a = 1\n", "utf8")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const foundA = await InstructionPrompt.find(subA)
        const foundB = await InstructionPrompt.find(subB)
        expect(foundA).toBe(path.resolve(path.join(subA, "AGENTS.md")))
        if (!foundA) throw new Error("Expected AGENTS.md in " + subA)
        expect(foundB).toBe(path.resolve(path.join(subB, "AGENT.md")))

        const session = await Session.create({ kind: "assistant", title: "R15 Instruction Session" })
        const rendered = await InstructionPrompt.sessionSystem(session.id)
        expect(rendered.some((entry) => entry.includes("# Root rules"))).toBe(true)

        // Exercise >256 message IDs to confirm bounded LRU claims map remains healthy and deduplicates active IDs.
        for (let i = 0; i < 260; i += 1) {
          const context = { sessionID: session.id, messageID: `msg-claim-${i}`, messages: [] }
          const first = await InstructionPrompt.resolve(context, path.join(subA, "index.ts"))
          const second = await InstructionPrompt.resolve(context, path.join(subA, "index.ts"))
          expect([...first, ...second].map((item) => item.filepath)).toEqual([foundA])
        }
      },
    })
  })

  test("R15-3: sampledSkillSupportingFilePaths ignores .git/node_modules/.opencorvus and bounds large skill directories", async () => {
    expect(MAX_SAMPLED_SKILL_SCAN_LIMIT).toBe(200)
    await using project = await memoryProject("r15-skill-sample")
    const skillDir = path.join(project.path, "skill-bundle")
    await fs.mkdir(path.join(skillDir, ".git", "objects"), { recursive: true })
    await fs.mkdir(path.join(skillDir, "node_modules", "pkg"), { recursive: true })
    await fs.mkdir(path.join(skillDir, ".opencorvus"), { recursive: true })
    await fs.mkdir(path.join(skillDir, "refs"), { recursive: true })

    await fs.writeFile(path.join(skillDir, "SKILL.md"), "# Skill\n", "utf8")
    await fs.writeFile(path.join(skillDir, ".git", "objects", "abc"), "git-obj", "utf8")
    await fs.writeFile(path.join(skillDir, "node_modules", "pkg", "index.js"), "nm", "utf8")
    await fs.writeFile(path.join(skillDir, ".opencorvus", "meta.json"), "{}", "utf8")
    await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        fs.writeFile(path.join(skillDir, "refs", `doc-${String(i).padStart(2, "0")}.md`), `# Doc ${i}\n`, "utf8"),
      ),
    )

    const sampled = await sampledSkillSupportingFilePaths(skillDir)
    expect(sampled.length).toBe(10)
    expect(sampled.every((entry) => entry.startsWith("refs/doc-"))).toBe(true)
    const sorted = [...sampled].sort((a, b) => a.localeCompare(b))
    expect(sampled).toEqual(sorted)
  })

  test("R15-4: SessionEventLog SQL kind pushdown returns strictly tool_call rows after cursorSeq", async () => {
    await using project = await memoryProject("r15-delegate-sql-pushdown")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "R15 Child Progress" })
        const baselineSeq = SessionEventLog.latestSeq(session.id)
        SessionEventLog.append({
          sessionID: session.id,
          kind: "tool_call",
          refID: "call_1",
          payload: { tool: "read" },
        })
        SessionEventLog.append({
          sessionID: session.id,
          kind: "tool_result",
          refID: "call_1",
          payload: { output: "x".repeat(16_000) },
        })
        SessionEventLog.append({
          sessionID: session.id,
          kind: "tool_call",
          refID: "call_2",
          payload: { tool: "edit" },
        })

        const calls = SessionEventLog.list(session.id, {
          afterSeq: baselineSeq,
          kinds: ["tool_call"],
        })
        expect(calls.map((e) => e.payload.tool)).toEqual(["read", "edit"])
      },
    })
  })

  test("R15-5: CanonicalCache enforces O(1) true-LRU bounds & collision isolation; PromptComposition hashes BigInt/circular safely with media-aware tokens", () => {
    expect(() => new CanonicalCache<string>(0)).toThrow(RangeError)

    const cache = new CanonicalCache<string>(2)
    const k1 = { sha256: "a".repeat(64), bytes: "left" }
    const k2 = { sha256: "a".repeat(64), bytes: "right" }
    const k3 = { sha256: "b".repeat(64), bytes: "third" }
    cache.set(k1, "v1")
    cache.set(k2, "v2")
    // Promote k1 to MRU, then insert k3 to evict k2 while preserving k1 and k3.
    expect(cache.get(k1)).toBe("v1")
    cache.set(k3, "v3")
    expect(cache.size).toBe(2)
    expect(cache.get(k1)).toBe("v1")
    expect(cache.get(k3)).toBe("v3")

    const circularA: Record<string, unknown> = { role: "user", content: "alpha", id: 1n }
    circularA.self = circularA
    const circularB: Record<string, unknown> = { role: "user", content: "beta", id: 2n }
    circularB.self = circularB

    const fpA = fingerprintPromptComposition({ system: ["sys"], messages: [circularA], toolPayloads: [] })
    const fpB = fingerprintPromptComposition({ system: ["sys"], messages: [circularB], toolPayloads: [] })
    const msgBlockA = fpA.blocks.find((b) => b.kind === "message")!
    const msgBlockB = fpB.blocks.find((b) => b.kind === "message")!
    expect(msgBlockA.sha256).toMatch(/^[a-f0-9]{16}$/)
    expect(msgBlockB.sha256).toMatch(/^[a-f0-9]{16}$/)
    expect(new Set([msgBlockA.sha256, msgBlockB.sha256]).size).toBe(2)

    const base64ImageMsg = {
      role: "user",
      content: [
        { type: "text", text: "Inspect screenshot" },
        { type: "image", image: `data:image/png;base64,${"A".repeat(40_000)}` },
      ],
    }
    const fpMedia = fingerprintPromptComposition({ system: ["sys"], messages: [base64ImageMsg], toolPayloads: [] })
    const mediaBlock = fpMedia.blocks.find((b) => b.kind === "message")!
    // Fixed image budget is 1,600 tokens + tiny text, never inflated by raw 40k base64 chars (~10,000+ tokens).
    expect(mediaBlock.tokensEst).toBeGreaterThanOrEqual(1_600)
    expect(mediaBlock.tokensEst).toBeLessThan(2_200)
  })

  test("R15-6 & R15-7: MemoryTool coerces project_read numbers, MemoryInjection truncates multibyte UTF-8 cleanly via decodeUtf8Prefix, and slim fragments preserve contracts", async () => {
    const memoryTool = await MemoryTool.init()
    const parsed = memoryTool.parameters.parse({
      action: "project_read",
      recoveryListOffset: "2",
      offset: "100",
      limit: "500",
    })
    expect(parsed).toEqual({
      action: "project_read",
      recoveryListOffset: 2,
      offset: 100,
      limit: 500,
    })

    await using project = await memoryProject("r15-memory-utf8")
    const ocDir = path.join(project.path, ".opencorvus")
    await fs.mkdir(ocDir, { recursive: true })
    // 10,000 CJK chars = 30,000 UTF-8 bytes (> 25 KiB cap) on 10 lines (< 200 line cap).
    const cjkLine = "中文测试记忆内容".repeat(125)
    await fs.writeFile(path.join(ocDir, "MEMORY.md"), Array.from({ length: 10 }, () => cjkLine).join("\n"), "utf8")
    const rendered = await MemoryInjection.readWorkspaceMemoryMarkdown(project.path)
    expect(rendered).toBeDefined()
    expect(rendered!).toContain("## Workspace .opencorvus/MEMORY.md")
    expect(rendered!).toContain("[Truncated to first 200 lines / 25600 bytes")
    const bodyMatch = /^## Workspace \.opencorvus\/MEMORY\.md\n\n([\s\S]+?)\n\n\[Truncated/.exec(rendered!)
    expect(bodyMatch?.[1]).toMatch(/^[\u4e00-\u9fff\n]+$/)
    expect(Buffer.byteLength(bodyMatch![1]!, "utf8")).toBeLessThanOrEqual(25 * 1024)

    expect(SOFTWARE_ENGINEERING_DISCIPLINE.length).toBeLessThan(1_200)
    expect(OBSERVABLE_WORK_NARRATIVE.length).toBeLessThan(800)
  })
})
