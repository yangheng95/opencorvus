import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { PrimaryAssistantRegistry } from "../../src/agent/primary-assistant-registry"
import { RuntimeTemplateRegistry } from "../../src/agent/runtime-template-registry"
import { CapabilityRules } from "../../src/capability/rules"
import { resolveSessionExecutionAuthority } from "../../src/engine/task-session-lineage"
import { DeclarativeHooks } from "../../src/hooks"
import { Identifier } from "../../src/id/id"
import { Plugin } from "../../src/plugin"
import { Instance } from "../../src/project/instance"
import { Provider } from "../../src/provider/provider"
import {
  FrictionCollector,
  GatewayRsiDaemon,
  GenomeBudgetExhaustedError,
  GenomeConflictError,
  GenomeOverlayResolver,
  GenomeRepository,
  GenomeSmokeBootError,
  GenomeTreeCache,
  RsiEvaluator,
  RsiEvolutionEngine,
  SkillCrystallizer,
  TraceFilesystem,
  ensureSessionGenomePin,
  readSessionGenomePin,
} from "../../src/rsi"
import { RsiEvalCapsuleTable, RsiSkillTelemetryTable } from "../../src/rsi/rsi.sql"
import { Server } from "../../src/server/server"
import { Session } from "../../src/session"
import { LLM } from "../../src/session/llm"
import { Message } from "../../src/session/message"
import { SystemPrompt } from "../../src/session/system"
import { toolFailureCauseFromUnknown } from "../../src/session/tool-failure-cause"
import { SkillManager } from "../../src/skill/manager"
import { Skill } from "../../src/skill/skill"
import { Database, and, eq } from "../../src/storage/db"
import { ToolCapabilityInventory } from "../../src/tool/capability-inventory"
import { ReadTool } from "../../src/tool/read"
import { ToolRegistry } from "../../src/tool/registry"
import { Tool } from "../../src/tool/tool"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterAll(async () => {
  GatewayRsiDaemon.stop()
  await resetMemoryDatabase()
})

beforeEach(async () => {
  GatewayRsiDaemon.stop()
  GenomeRepository.clearCaches()
  await resetMemoryDatabase()
})

function fakeProviderModel(providerID: string, modelID: string): Provider.Model {
  return {
    id: modelID,
    providerID,
    name: modelID,
    family: modelID,
    api: {
      id: modelID,
      url: "https://example.invalid/v1",
      npm: "@ai-sdk/openai",
    },
    status: "active",
    headers: {},
    options: {},
    cost: {
      input: 0,
      output: 0,
      cache: { read: 0, write: 0 },
    },
    limit: {
      context: 128_000,
      output: 16_384,
    },
    capabilities: {
      temperature: true,
      reasoning: true,
      attachment: true,
      toolcall: true,
      input: { text: true, audio: false, image: true, video: false, pdf: true },
      output: { text: true, audio: false, image: false, video: false },
      interleaved: true,
    },
    release_date: "2026-01-01",
    variants: {},
  } as Provider.Model
}

function createStreamingJsonReply(payload: unknown): LLM.StreamResult {
  const serialized = JSON.stringify(payload)
  const midpoint = Math.max(1, Math.floor(serialized.length / 2))
  const firstHalf = serialized.slice(0, midpoint)
  const secondHalf = serialized.slice(midpoint)
  return {
    fullStream: (async function* () {
      yield { type: "start-step" }
      yield { type: "text-delta", text: firstHalf }
      yield { type: "text-delta", text: secondHalf }
      yield { type: "finish-step", finishReason: "stop" }
    })(),
    stream: (async function* () {
      yield { type: "start-step" }
      yield { type: "text-delta", text: firstHalf }
      yield { type: "text-delta", text: secondHalf }
      yield { type: "finish-step", finishReason: "stop" }
    })(),
  } as unknown as LLM.StreamResult
}

async function seedSettledTroubleshootingSession(input: {
  title: string
  loadedSkillName?: string
}) {
  const session = await Session.create({ kind: "assistant", title: input.title })
  const now = Date.now()
  const user1ID = Identifier.ascending("message")
  await Session.updateMessage({
    id: user1ID,
    sessionID: session.id,
    role: "user",
    author: "user",
    time: { created: now - 8_000 },
    agent: "coding",
    model: { providerID: "openai", modelID: "gpt-5" },
  })
  await Session.updatePart({
    id: Identifier.ascending("part"),
    messageID: user1ID,
    sessionID: session.id,
    type: "text",
    text: "Run database migration check and fix any schema drift.",
  } as Message.Part)

  const assistant1ID = Identifier.ascending("message")
  const assistant1Base = {
    id: assistant1ID,
    sessionID: session.id,
    role: "assistant" as const,
    author: "agent" as const,
    parentID: user1ID,
    agent: "coding",
    modelID: "gpt-5",
    providerID: "openai",
    path: { cwd: Instance.directory, root: Instance.worktree },
    cost: 0.01,
    tokens: { total: 620, input: 500, output: 120, reasoning: 0, cache: { read: 200, write: 0 } },
    finish: "tool-calls",
    time: { created: now - 7_000 },
  }
  await Session.updateMessage(assistant1Base)

  if (input.loadedSkillName) {
    // Primary skill load (counted)
    await Session.updatePart({
      id: Identifier.ascending("part"),
      messageID: assistant1ID,
      sessionID: session.id,
      type: "tool",
      callID: "call_skill_1",
      tool: "skill",
      state: {
        status: "completed",
        input: { name: input.loadedSkillName },
        output: `<skill_content name="${input.loadedSkillName}">Loaded</skill_content>`,
        title: `Loaded Skill: ${input.loadedSkillName}`,
        metadata: { name: input.loadedSkillName },
        time: { start: now - 6_950, end: now - 6_900 },
      },
    } as Message.Part)
    // Supporting file load (must NOT double-count as a primary skill invocation)
    await Session.updatePart({
      id: Identifier.ascending("part"),
      messageID: assistant1ID,
      sessionID: session.id,
      type: "tool",
      callID: "call_skill_file_1",
      tool: "skill",
      state: {
        status: "completed",
        input: { name: input.loadedSkillName, file: "reference.md" },
        output: "reference content",
        title: `Loaded Skill File: ${input.loadedSkillName}/reference.md`,
        metadata: { name: input.loadedSkillName, file: "reference.md" },
        time: { start: now - 6_890, end: now - 6_870 },
      },
    } as Message.Part)
  }

  for (let i = 0; i < 3; i++) {
    await Session.updatePart({
      id: Identifier.ascending("part"),
      messageID: assistant1ID,
      sessionID: session.id,
      type: "tool",
      callID: `call_err_${i}`,
      tool: "bash",
      state: {
        status: "error",
        input: { command: "bun run check:database-migrations" },
        failure: toolFailureCauseFromUnknown({
          error: new Error("OCV2_BASELINE_DDL mismatch: baseline v1 DDL is immutable"),
          originSite: "tool:bash",
          classification: "tool-execution",
        }),
        time: { start: now - 6_800 + i * 50, end: now - 6_760 + i * 50 },
      },
    } as Message.Part)
  }
  await Session.updateMessage({
    ...assistant1Base,
    time: { created: now - 7_000, completed: now - 6_500 },
  })

  const user2ID = Identifier.ascending("message")
  await Session.updateMessage({
    id: user2ID,
    sessionID: session.id,
    role: "user",
    author: "user",
    time: { created: now - 5_000 },
    agent: "coding",
    model: { providerID: "openai", modelID: "gpt-5" },
  })
  await Session.updatePart({
    id: Identifier.ascending("part"),
    messageID: user2ID,
    sessionID: session.id,
    type: "text",
    text: "不对，不要修改 OCV2_BASELINE_DDL；以后必须把新表登记到 incrementalTables 并追加增量 migration 版本。",
  } as Message.Part)

  const assistant2ID = Identifier.ascending("message")
  const assistant2Base = {
    id: assistant2ID,
    sessionID: session.id,
    role: "assistant" as const,
    author: "agent" as const,
    parentID: user2ID,
    agent: "coding",
    modelID: "gpt-5",
    providerID: "openai",
    path: { cwd: Instance.directory, root: Instance.worktree },
    cost: 0.01,
    tokens: { total: 880, input: 700, output: 180, reasoning: 0, cache: { read: 450, write: 0 } },
    finish: "stop",
    time: { created: now - 4_000 },
  }
  await Session.updateMessage(assistant2Base)
  await Session.updatePart({
    id: Identifier.ascending("part"),
    messageID: assistant2ID,
    sessionID: session.id,
    type: "tool",
    callID: "call_ok_1",
    tool: "bash",
    state: {
      status: "completed",
      input: { command: "bun run check:database-migrations" },
      output: "Database migration check passed: OCV2 target version 15",
      title: "Check database migrations",
      metadata: {},
      time: { start: now - 3_800, end: now - 3_500 },
    },
  } as Message.Part)
  await Session.updatePart({
    id: Identifier.ascending("part"),
    messageID: assistant2ID,
    sessionID: session.id,
    type: "text",
    text: "Registered the new tables in incrementalTables and verified OCV2 migration replay passes.",
  } as Message.Part)
  await Session.updateMessage({
    ...assistant2Base,
    time: { created: now - 4_000, completed: now - 3_000 },
  })

  return session
}

async function appendFollowupCorrectionTurn(sessionID: string) {
  const now = Date.now()
  const userID = Identifier.ascending("message")
  await Session.updateMessage({
    id: userID,
    sessionID,
    role: "user",
    author: "user",
    time: { created: now - 1_500 },
    agent: "coding",
    model: { providerID: "openai", modelID: "gpt-5" },
  })
  await Session.updatePart({
    id: Identifier.ascending("part"),
    messageID: userID,
    sessionID,
    type: "text",
    text: "Actually no, please also run api:routes-check before finalizing.",
  } as Message.Part)

  const assistantID = Identifier.ascending("message")
  const base = {
    id: assistantID,
    sessionID,
    role: "assistant" as const,
    author: "agent" as const,
    parentID: userID,
    agent: "coding",
    modelID: "gpt-5",
    providerID: "openai",
    path: { cwd: Instance.directory, root: Instance.worktree },
    cost: 0.005,
    tokens: { total: 400, input: 320, output: 80, reasoning: 0, cache: { read: 200, write: 0 } },
    finish: "stop",
    time: { created: now - 1_000 },
  }
  await Session.updateMessage(base)
  await Session.updatePart({
    id: Identifier.ascending("part"),
    messageID: assistantID,
    sessionID,
    type: "text",
    text: "Verified api:routes-check passes cleanly.",
  } as Message.Part)
  await Session.updateMessage({
    ...base,
    time: { created: now - 1_000, completed: now - 500 },
  })
}

describe("Gateway Global RSI Harness Genome & Automatic Skill Crystallization", () => {
  test("resolves 4-layer Git Genome overlays, enforces full-surface session pin isolation, and inherits pins on Session.fork", async () => {
    await using project = await memoryProject("rsi-overlay-pinning")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectID = Instance.project.id
        const globalPtr = await GenomeRepository.ensureInitialized({ scope: "global" })
        const projectPtr = await GenomeRepository.ensureInitialized({ scope: "project", projectID })
        expect(globalPtr.activeCommit).toMatch(/^[a-f0-9]{40}$/)
        expect(projectPtr.activeCommit).toMatch(/^[a-f0-9]{40}$/)

        // Seed generation starts honestly unevaluated with null passRate
        const seedGens = await GenomeRepository.listGenerations({ scope: "global", limit: 5 })
        expect(seedGens[0]?.evaluationStatus).toBe("unevaluated")
        expect(seedGens[0]?.passRate).toBeNull()

        await GenomeRepository.commitCandidate({
          scope: "global",
          tier: 3,
          origin: "manual",
          title: "Global core header & Claude model slice",
          hypothesis: "Layer global prompt and model-family slice",
          allowManualBudgetBypass: true,
          autoActivate: true,
          mutate(draft) {
            draft.set("prompts/system.txt", "GLOBAL-GENOME-SYSTEM-V1")
            draft.set("overrides/models/claude/prompts/system.txt", "CLAUDE-SLICE-SYSTEM-V1")
          },
        })

        await GenomeRepository.commitCandidate({
          scope: "project",
          projectID,
          tier: 4,
          origin: "manual",
          title: "Project coding mode, read tool guidance, and async hook",
          hypothesis: "Specialize project coding prompt, build core, read tool description, and async hook",
          allowManualBudgetBypass: true,
          autoActivate: true,
          mutate(draft) {
            draft.set("prompts/modes/coding.txt", "PROJECT-CODING-PROMPT-V1")
            draft.set("prompts/tools/read.txt", "PROJECT-READ-TOOL-GUIDANCE-V1")
            draft.set("prompts/core/build-core.txt", "PROJECT-BUILD-CORE-V1")
            draft.set(
              "hooks/hooks.json",
              JSON.stringify(
                {
                  hooks: {
                    SessionStart: [{ name: "genome-start-hook-v1", command: "echo ok", async: true }],
                  },
                },
                null,
                2,
              ),
            )
          },
        })

        const sessionGpt = await Session.create({ kind: "assistant", title: "Pinned GPT Session" })
        const sessionClaude = await Session.create({ kind: "assistant", title: "Pinned Claude Session" })
        const gptModel = fakeProviderModel("openai", "gpt-5.4")
        const claudeModel = fakeProviderModel("anthropic", "claude-sonnet-4-5")

        const gptPin = await ensureSessionGenomePin({
          sessionID: sessionGpt.id,
          projectID,
          providerID: gptModel.providerID,
          modelID: gptModel.id,
        })
        const claudePin = await ensureSessionGenomePin({
          sessionID: sessionClaude.id,
          projectID,
          providerID: claudeModel.providerID,
          modelID: claudeModel.id,
        })
        expect(gptPin.factoryRevision).toMatch(/^[a-f0-9]{64}$/)

        await GenomeTreeCache.providePin(gptPin, async () => {
          const [gptSys1] = await SystemPrompt.provider(gptModel, { sessionID: sessionGpt.id })
          expect(gptSys1).toBe("GLOBAL-GENOME-SYSTEM-V1")
          expect((await PrimaryAssistantRegistry.get("coding")).prompt).toContain("PROJECT-CODING-PROMPT-V1")
          expect(RuntimeTemplateRegistry.get("build").corePromptSeed).toContain("PROJECT-BUILD-CORE-V1")
          expect((await ToolRegistry.initialize(ReadTool, {})).description).toBe("PROJECT-READ-TOOL-GUIDANCE-V1")
          const loadedHooks = await DeclarativeHooks.loadHooksForDirectory(project.path, "SessionStart")
          expect(loadedHooks.entries.some((e) => e.entry.name === "genome-start-hook-v1")).toBe(true)
        })

        await GenomeTreeCache.providePin(claudePin, async () => {
          const [claudeSys1] = await SystemPrompt.provider(claudeModel, { sessionID: sessionClaude.id })
          expect(claudeSys1).toBe("CLAUDE-SLICE-SYSTEM-V1")
        })

        // Advance BOTH Global and Project Genomes to V2
        await GenomeRepository.commitCandidate({
          scope: "global",
          tier: 3,
          origin: "manual",
          title: "Global core header V2",
          hypothesis: "Advance global system header without breaking in-flight session KV cache",
          allowManualBudgetBypass: true,
          autoActivate: true,
          mutate(draft) {
            draft.set("prompts/system.txt", "GLOBAL-GENOME-SYSTEM-V2")
          },
        })
        await GenomeRepository.commitCandidate({
          scope: "project",
          projectID,
          tier: 4,
          origin: "manual",
          title: "Project prompt, tool, and hook V2",
          hypothesis: "Advance project assets while pinned session stays immutable on V1",
          allowManualBudgetBypass: true,
          autoActivate: true,
          mutate(draft) {
            draft.set("prompts/modes/coding.txt", "PROJECT-CODING-PROMPT-V2")
            draft.set("prompts/tools/read.txt", "PROJECT-READ-TOOL-GUIDANCE-V2")
            draft.set("prompts/core/build-core.txt", "PROJECT-BUILD-CORE-V2")
            draft.set(
              "hooks/hooks.json",
              JSON.stringify(
                {
                  hooks: {
                    SessionStart: [{ name: "genome-start-hook-v2", command: "echo v2", async: true }],
                  },
                },
                null,
                2,
              ),
            )
          },
        })

        // Pinned GPT session MUST still see V1 across EVERY overlay consumer
        await GenomeTreeCache.providePin(gptPin, async () => {
          const [gptSysPinned] = await SystemPrompt.provider(gptModel, { sessionID: sessionGpt.id })
          expect(gptSysPinned).toBe("GLOBAL-GENOME-SYSTEM-V1")
          expect((await PrimaryAssistantRegistry.get("coding")).prompt).toContain("PROJECT-CODING-PROMPT-V1")
          expect(RuntimeTemplateRegistry.get("build").corePromptSeed).toContain("PROJECT-BUILD-CORE-V1")
          expect((await ToolRegistry.initialize(ReadTool, {})).description).toBe("PROJECT-READ-TOOL-GUIDANCE-V1")
          const pinnedHooks = await DeclarativeHooks.loadHooksForDirectory(project.path, "SessionStart")
          expect(pinnedHooks.entries.some((e) => e.entry.name === "genome-start-hook-v1")).toBe(true)
        })

        // Fresh session sees V2 across every consumer
        const sessionNew = await Session.create({ kind: "assistant", title: "Fresh Session After Evolution" })
        const freshPin = await ensureSessionGenomePin({
          sessionID: sessionNew.id,
          projectID,
          providerID: gptModel.providerID,
          modelID: gptModel.id,
        })
        await GenomeTreeCache.providePin(freshPin, async () => {
          const [gptSysFresh] = await SystemPrompt.provider(gptModel, { sessionID: sessionNew.id })
          expect(gptSysFresh).toBe("GLOBAL-GENOME-SYSTEM-V2")
          expect((await PrimaryAssistantRegistry.get("coding")).prompt).toContain("PROJECT-CODING-PROMPT-V2")
          expect((await ToolRegistry.initialize(ReadTool, {})).description).toBe("PROJECT-READ-TOOL-GUIDANCE-V2")
        })

        // Session.fork inherits exact genome_pin from parent session
        const forked = await Session.fork({ sessionID: sessionGpt.id })
        const forkedPin = readSessionGenomePin(forked.id)
        expect(forkedPin).toEqual(gptPin)
      },
    })
  })

  test("isolates NativeAgentRegistryCache and Skill catalog across projects sharing identical config files", async () => {
    await using projectA = await memoryProject("rsi-iso-project-a")
    await using projectB = await memoryProject("rsi-iso-project-b")
    const sharedConfig = JSON.stringify({ model: "openai/gpt-5.4" })
    for (const dir of [projectA.path, projectB.path]) {
      await fs.mkdir(path.join(dir, ".opencorvus"), { recursive: true })
      await fs.writeFile(path.join(dir, ".opencorvus", "opencorvus.jsonc"), sharedConfig)
    }

    await Instance.provide({
      directory: projectA.path,
      fn: async () => {
        await GenomeRepository.ensureInitialized({ scope: "project", projectID: Instance.project.id })
        await GenomeRepository.commitCandidate({
          scope: "project",
          projectID: Instance.project.id,
          tier: 3,
          origin: "manual",
          title: "Project A coding prompt & skill",
          hypothesis: "Isolate Project A agent registry cache from Project B",
          allowManualBudgetBypass: true,
          autoActivate: true,
          mutate(draft) {
            draft.set("prompts/modes/coding.txt", "PROJECT-A-ISOLATED-CODING-PROMPT")
            draft.set(
              "skills/project-a-only/SKILL.md",
              "---\nname: project-a-only\ndescription: Skill belonging strictly to project A\n---\nProject A steps.",
            )
          },
        })
      },
    })

    await Instance.provide({
      directory: projectB.path,
      fn: async () => {
        await GenomeRepository.ensureInitialized({ scope: "project", projectID: Instance.project.id })
        await GenomeRepository.commitCandidate({
          scope: "project",
          projectID: Instance.project.id,
          tier: 3,
          origin: "manual",
          title: "Project B coding prompt & skill",
          hypothesis: "Isolate Project B agent registry cache from Project A",
          allowManualBudgetBypass: true,
          autoActivate: true,
          mutate(draft) {
            draft.set("prompts/modes/coding.txt", "PROJECT-B-ISOLATED-CODING-PROMPT")
            draft.set(
              "skills/project-b-only/SKILL.md",
              "---\nname: project-b-only\ndescription: Skill belonging strictly to project B\n---\nProject B steps.",
            )
          },
        })
      },
    })

    // Query A, then B, then A again without resetting registries: each project resolves its exact isolated Genome
    const codingA1 = await Instance.provide({
      directory: projectA.path,
      fn: async () => ({
        prompt: (await PrimaryAssistantRegistry.get("coding")).prompt,
        skillA: await Skill.get("project-a-only"),
      }),
    })
    const codingB = await Instance.provide({
      directory: projectB.path,
      fn: async () => ({
        prompt: (await PrimaryAssistantRegistry.get("coding")).prompt,
        skillB: await Skill.get("project-b-only"),
      }),
    })
    const codingA2 = await Instance.provide({
      directory: projectA.path,
      fn: async () => (await PrimaryAssistantRegistry.get("coding")).prompt,
    })

    expect(codingA1.prompt).toContain("PROJECT-A-ISOLATED-CODING-PROMPT")
    expect(codingA1.skillA?.name).toBe("project-a-only")
    expect(codingB.prompt).toContain("PROJECT-B-ISOLATED-CODING-PROMPT")
    expect(codingB.skillB?.name).toBe("project-b-only")
    expect(codingA2).toContain("PROJECT-A-ISOLATED-CODING-PROMPT")
  })

  test("enforces canonical Smoke Boot, Tier-4 escalation, CAS conflict, persistent factory rollback, and commit-bound circuit breaker", async () => {
    await using project = await memoryProject("rsi-smoke-boot-and-circuit-breaker")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const baseline = await GenomeRepository.ensureInitialized({ scope: "global" })
        const projectID = Instance.project.id
        await GenomeRepository.ensureInitialized({ scope: "project", projectID })

        // 1. Invalid QuickJS TypeScript syntax is rejected by Smoke Boot
        await expect(
          GenomeRepository.commitCandidate({
            scope: "project",
            projectID,
            tier: 1,
            origin: "manual",
            title: "Broken micro-tool syntax",
            hypothesis: "Should fail sucrase compilation gate",
            allowManualBudgetBypass: true,
            autoActivate: true,
            mutate(draft) {
              draft.set(
                "micro-tools/bad_syntax.json",
                JSON.stringify({
                  id: "bad_syntax",
                  description: "Invalid TS micro-tool test",
                  readonly: true,
                  timeout_ms: 5000,
                  parameters: { type: "object", properties: {} },
                }),
              )
              draft.set("micro-tools/bad_syntax.ts", "const x = {{{ invalid syntax ;;;")
            },
          }),
        ).rejects.toBeInstanceOf(GenomeSmokeBootError)

        // 2. Executable hooks/hooks.json requires Tier 4 (declaring tier 2 is rejected)
        await expect(
          GenomeRepository.commitCandidate({
            scope: "project",
            projectID,
            tier: 2,
            origin: "manual",
            title: "Under-tiered executable hook",
            hypothesis: "Executable hooks must require Tier 4",
            allowManualBudgetBypass: true,
            autoActivate: true,
            mutate(draft) {
              draft.set(
                "hooks/hooks.json",
                JSON.stringify({
                  hooks: {
                    PreToolUse: [{ name: "blocking-guard", command: "echo guard" }],
                  },
                }),
              )
            },
          }),
        ).rejects.toBeInstanceOf(GenomeSmokeBootError)

        // 3. Leaking project-local absolute path into Global Genome is rejected by Global sanitization gate
        await expect(
          GenomeRepository.commitCandidate({
            scope: "global",
            tier: 1,
            origin: "manual",
            title: "Unsanitized global skill",
            hypothesis: "Should fail global path leakage check",
            allowManualBudgetBypass: true,
            autoActivate: true,
            mutate(draft) {
              draft.set(
                "skills/leaked-path/SKILL.md",
                [
                  "---",
                  "name: leaked-path",
                  "description: Leaked workspace path test skill",
                  "---",
                  `Always inspect ${project.path}/secret.ts first.`,
                ].join("\n"),
              )
            },
          }),
        ).rejects.toBeInstanceOf(GenomeSmokeBootError)

        // 4. Commit a valid new Global skill, verify optimistic CAS conflict on stale expectedActiveCommit
        const evolved = await GenomeRepository.commitCandidate({
          scope: "global",
          tier: 1,
          origin: "fast_compile",
          title: "Experimental global skill before boot fault",
          hypothesis: "Test CAS conflict and commit-bound circuit-breaker rollback",
          autoActivate: true,
          mutate(draft) {
            draft.set(
              "skills/circuit-test/SKILL.md",
              [
                "---",
                "name: circuit-test",
                "description: Clean sanitized skill for circuit breaker verification",
                "---",
                "## Trigger Signature\nWhen verifying circuit breaker health.\n\n## Procedure\nRun deterministic check.",
              ].join("\n"),
            )
          },
        })
        expect(evolved.pointer.activeCommit).toBe(evolved.generation.commitSha)
        expect(evolved.pointer.lastKnownGoodCommit).toBe(baseline.activeCommit)

        // Seed telemetry row for circuit-test so we can verify reverted_count increments on circuit-breaker rollback
        const now = Date.now()
        Database.use((db) => {
          db.insert(RsiSkillTelemetryTable)
            .values({
              scope_key: "global",
              skill_name: "circuit-test",
              scope: "global",
              project_id: null,
              origin: "crystallized",
              lifecycle: "experimental",
              trigger_signature: "Circuit check",
              verification_check: null,
              source_session_ids: [],
              invocations: 1,
              helped_count: 0,
              failed_count: 0,
              reverted_count: 0,
              avg_token_overhead: 40,
              last_used_at: now,
              time_created: now,
              time_updated: now,
            })
            .run()
        })

        await expect(
          GenomeRepository.commitCandidate({
            scope: "global",
            tier: 1,
            origin: "manual",
            title: "Stale writer mutation",
            hypothesis: "Must reject stale expectedActiveCommit with GenomeConflictError",
            expectedActiveCommit: baseline.activeCommit,
            allowManualBudgetBypass: true,
            autoActivate: true,
            mutate(draft) {
              draft.set("prompts/tools/read.txt", "STALE-WRITE")
            },
          }),
        ).rejects.toBeInstanceOf(GenomeConflictError)

        // 5. Stale pinned-session failure report is ignored without incrementing active commit failures
        const staleReport = GenomeRepository.recordRuntimeHealthOutcome({
          scope: "global",
          commitSha: baseline.activeCommit,
          healthy: false,
          reason: "Old pinned session error",
        })
        expect(staleReport).toEqual({
          rolledBack: false,
          ignoredStaleCommit: true,
          activeCommit: evolved.generation.commitSha,
        })

        // 6. 3 consecutive failures on the ACTIVE commit trigger atomic rollback & increment reverted_count
        const firstFail = GenomeRepository.recordRuntimeHealthOutcome({
          scope: "global",
          commitSha: evolved.generation.commitSha,
          healthy: false,
        })
        expect(firstFail.rolledBack).toBe(false)
        const secondFail = GenomeRepository.recordRuntimeHealthOutcome({
          scope: "global",
          commitSha: evolved.generation.commitSha,
          healthy: false,
        })
        expect(secondFail.rolledBack).toBe(false)
        const thirdFail = GenomeRepository.recordRuntimeHealthOutcome({
          scope: "global",
          commitSha: evolved.generation.commitSha,
          healthy: false,
        })
        expect(thirdFail.rolledBack).toBe(true)
        expect(thirdFail.activeCommit).toBe(baseline.activeCommit)

        const telemetryAfterRollback = Database.use((db) =>
          db
            .select()
            .from(RsiSkillTelemetryTable)
            .where(and(eq(RsiSkillTelemetryTable.scope_key, "global"), eq(RsiSkillTelemetryTable.skill_name, "circuit-test")))
            .get(),
        )
        expect(telemetryAfterRollback?.reverted_count).toBe(1)

        // 7. Explicit rollback to "factory" persists across ensureInitialized()
        const factoryPtr = await GenomeRepository.rollback({ scope: "global", target: "factory" })
        expect(factoryPtr.activeCommit).toBe("factory")
        const reloadedPtr = await GenomeRepository.ensureInitialized({ scope: "global" })
        expect(reloadedPtr.activeCommit).toBe("factory")
      },
    })
  })

  test("mounts QuickJS WASM micro-tools, enforces Ajv schema validation, and advances ToolCapabilityInventory revision on updates", async () => {
    await using project = await memoryProject("rsi-quickjs-micro-tool")
    await fs.writeFile(path.join(project.path, "alpha.txt"), "hello-alpha\n")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Plugin.init()
        const projectID = Instance.project.id
        await GenomeRepository.ensureInitialized({ scope: "project", projectID })

        await GenomeRepository.commitCandidate({
          scope: "project",
          projectID,
          tier: 1,
          origin: "fast_compile",
          title: "Add workspace file counter micro-tool",
          hypothesis: "Collapse multi-call glob counting into one read-only QuickJS micro-tool",
          autoActivate: true,
          mutate(draft) {
            draft.set(
              "micro-tools/count_project_txt.json",
              JSON.stringify(
                {
                  id: "count_project_txt",
                  description: "Count matching text files in workspace using read-only QuickJS sandbox.",
                  readonly: true,
                  timeout_ms: 15000,
                  parameters: {
                    type: "object",
                    properties: {
                      pattern: { type: "string", minLength: 1, description: "Glob pattern to count" },
                    },
                    required: ["pattern"],
                    additionalProperties: false,
                  },
                },
                null,
                2,
              ),
            )
            draft.set(
              "micro-tools/count_project_txt.ts",
              [
                'const res = await tools.glob({ pattern: String(args.pattern || "*.txt") });',
                'return { requestedPattern: args.pattern, raw: typeof res === "string" ? res : String(res?.output ?? JSON.stringify(res)) };',
              ].join("\n"),
            )
          },
        })

        const inventoryV1 = ToolCapabilityInventory.snapshot()
        expect(inventoryV1.toolIDs).toContain("count_project_txt")

        const allTools = await ToolRegistry.all()
        const microToolInfo = allTools.find((t) => t.id === "count_project_txt")
        expect(microToolInfo).toBeDefined()

        const initialized = await ToolRegistry.initialize(microToolInfo!, { agentID: "coding" })
        // Authoritative Ajv validation rejects missing required property
        expect(initialized.parameters.safeParse({}).success).toBe(false)
        expect(initialized.parameters.safeParse({ pattern: "*.txt" }).success).toBe(true)

        const session = await Session.create({ kind: "assistant", title: "Micro-tool execution session" })
        const execResult = await initialized.execute(
          { pattern: "*.txt" },
          {
            sessionID: session.id,
            messageID: Identifier.ascending("message"),
            callID: Identifier.ascending("call"),
            agent: "coding",
            abort: new AbortController().signal,
            messages: [],
            executionAuthority: await resolveSessionExecutionAuthority({
              sessionID: session.id,
              projectID: Instance.project.id,
              expected: { kind: "conversation" },
            }),
            executionSurface: Tool.executionSurface(
              ["glob", "read", "run_script"],
              CapabilityRules.fromConfig({ glob: "allow", read: "allow" }),
            ),
            metadata: () => {},
          },
        )
        expect(execResult.output).toContain("alpha.txt")
        expect(execResult.metadata).toMatchObject({
          genomeMicroTool: {
            id: "count_project_txt",
            source: "project",
            readonly: true,
          },
        })

        // Mutating micro-tool description advances ToolCapabilityInventory.snapshot().revision
        await GenomeRepository.commitCandidate({
          scope: "project",
          projectID,
          tier: 1,
          origin: "manual",
          title: "Update micro-tool description",
          hypothesis: "Ensure dynamic capability revision reflects micro-tool descriptor changes",
          allowManualBudgetBypass: true,
          autoActivate: true,
          mutate(draft) {
            const raw = JSON.parse(draft.get("micro-tools/count_project_txt.json")!) as Record<string, unknown>
            raw.description = "Count matching text files (v2 updated description)."
            draft.set("micro-tools/count_project_txt.json", JSON.stringify(raw, null, 2))
          },
        })
        const inventoryV2 = ToolCapabilityInventory.snapshot()
        expect(inventoryV2.revision).not.toBe(inventoryV1.revision)
      },
    })
  })

  test("tracks exact occurrence-idempotent friction, isolates Holdout capsules + raw_messages.jsonl, and streams Skill crystallization", async () => {
    await using project = await memoryProject("rsi-crystallization-and-holdout")
    await fs.mkdir(path.join(project.path, ".opencorvus"), { recursive: true })
    await fs.writeFile(
      path.join(project.path, ".opencorvus", "opencorvus.jsonc"),
      JSON.stringify({ model: "openai/gpt-5.4" }),
    )
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectID = Instance.project.id
        await GenomeRepository.ensureInitialized({ scope: "global" })
        await GenomeRepository.ensureInitialized({ scope: "project", projectID })

        const fakeModel = fakeProviderModel("openai", "gpt-5.4")
        using getModelSpy = spyOn(Provider, "getModel").mockResolvedValue(fakeModel)
        let streamCallCount = 0
        using streamSpy = spyOn(LLM, "stream").mockImplementation(async () => {
          streamCallCount++
          return createStreamingJsonReply({
            action: "create",
            skillName: "ocv2-incremental-migration",
            description: "Safely add OCV2 SQLite tables using incrementalTables without mutating OCV2_BASELINE_DDL.",
            triggerSignature: "When adding or evolving SQLite tables under packages/opencorvus/src/storage/.",
            verificationCheck: "Run bun run check:database-migrations and verify replay matches SCHEMA_DDL.",
            requiredTools: ["read", "bash"],
            requestTextAny: ["migration", "OCV2"],
            markdownBody: [
              "## Trigger Signature",
              "When adding or evolving SQLite tables under `src/storage/`.",
              "",
              "## Procedure",
              "1. Keep `OCV2_BASELINE_DDL` byte-identical.",
              "2. Register new table names in `incrementalTables` and append a new versioned migration.",
              "",
              "## Known Pitfalls",
              "Editing `OCV2_BASELINE_DDL` breaks baseline immutability checks.",
              "",
              "## Verification Check",
              "Run `bun run check:database-migrations`.",
            ].join("\n"),
            hypothesis: "Prevent repeated OCV2_BASELINE_DDL edits during schema evolution tasks.",
          })
        })

        const s1 = await seedSettledTroubleshootingSession({ title: "Migration attempt 1" })
        const obs1 = FrictionCollector.observeSettledSession({ projectID, sessionID: s1.id })
        expect(obs1.overcameFriction).toBe(true)
        expect(obs1.hasExplicitCorrection).toBe(true)
        expect(obs1.frictionEventsRecorded).toBeGreaterThanOrEqual(2)

        // Exact occurrence cursor idempotency: re-observing unchanged settled session records 0 duplicate events
        const obs1Repeat = FrictionCollector.observeSettledSession({ projectID, sessionID: s1.id })
        expect(obs1Repeat.frictionEventsRecorded).toBe(0)

        // Session continuation: appending a new turn observes ONLY the newly added turn
        await appendFollowupCorrectionTurn(s1.id)
        const obs1Continued = FrictionCollector.observeSettledSession({ projectID, sessionID: s1.id })
        expect(obs1Continued.hasExplicitCorrection).toBe(true)
        expect(obs1Continued.frictionEventsRecorded).toBe(1)

        const crystallized = await SkillCrystallizer.crystallizeFromSession({
          projectID,
          sessionID: s1.id,
        })
        expect(streamCallCount).toBe(1)
        expect(getModelSpy).toHaveBeenCalled()
        expect(streamSpy).toHaveBeenCalled()
        expect(crystallized.action).toBe("create")
        expect(crystallized.generation?.tier).toBe(1)
        expect(crystallized.generation?.commitSha).toMatch(/^[a-f0-9]{40}$/)

        // Discoverable in Skill & SkillManager with explicit source_type: "genome"
        const loadedSkill = await Skill.get("ocv2-incremental-migration")
        expect(loadedSkill).toBeDefined()
        expect(loadedSkill?.name).toBe("ocv2-incremental-migration")
        const materializedPath = await Skill.materialize(loadedSkill!)
        const diskText = await fs.readFile(materializedPath, "utf8")
        expect(diskText).toContain("OCV2_BASELINE_DDL")

        const installedSnapshot = await SkillManager.installedCatalogSnapshot()
        const genomeSkillEntry = installedSnapshot.skills.find((s) => s.name === "ocv2-incremental-migration")
        expect(genomeSkillEntry?.source_type).toBe("genome")

        // Record invocation & observe session with primary skill load + supporting file load (no double count)
        FrictionCollector.recordSkillInvocation({
          skillName: "ocv2-incremental-migration",
          projectID,
          tokenOverhead: 180,
        })
        const s2 = await seedSettledTroubleshootingSession({
          title: "Migration attempt 2 with skill",
          loadedSkillName: "ocv2-incremental-migration",
        })
        FrictionCollector.observeSettledSession({ projectID, sessionID: s2.id })
        const projectSkillRow = Database.use((db) =>
          db
            .select()
            .from(RsiSkillTelemetryTable)
            .where(
              and(
                eq(RsiSkillTelemetryTable.scope_key, `project:${projectID}`),
                eq(RsiSkillTelemetryTable.skill_name, "ocv2-incremental-migration"),
              ),
            )
            .get(),
        )
        expect(projectSkillRow).toBeDefined()
        expect(projectSkillRow!.invocations).toBeGreaterThanOrEqual(
          projectSkillRow!.helped_count + projectSkillRow!.failed_count,
        )

        // Insert anchor_holdout capsule and verify .rsi-view includes raw_messages.jsonl & strictly masks Holdout
        Database.use((db) => {
          db.insert(RsiEvalCapsuleTable)
            .values({
              id: "cap_anchor_secret_holdout",
              scope_key: `project:${projectID}`,
              scope: "project",
              project_id: projectID,
              bucket: "anchor_holdout",
              fingerprint: "fp_secret_anchor",
              title: "Anchor holdout test capsule",
              task_prompt: "SECRET_ANCHOR_HOLDOUT_PROMPT_DO_NOT_LEAK",
              oracle: { kind: "rubric", rubric: "Must preserve baseline immutability via incrementalTables." },
              source_session_id: s1.id,
              pass_streak: 1,
              last_run_passed: 1,
              time_created: Date.now(),
              time_updated: Date.now(),
            })
            .run()
        })

        const projectBank = FrictionCollector.evalBankSummary({ scope: "project", projectID })
        expect(projectBank.anchorHoldout).toBeGreaterThanOrEqual(1)
        expect(projectBank.hot).toBeGreaterThanOrEqual(1)

        // Global evalBankSummary filters strictly to scope_key === "global"
        const globalBank = FrictionCollector.evalBankSummary({ scope: "global" })
        expect(globalBank.anchorHoldout).toBe(0)

        const expectedHotFiles = Database.use((db) =>
          db
            .select({ id: RsiEvalCapsuleTable.id })
            .from(RsiEvalCapsuleTable)
            .where(and(eq(RsiEvalCapsuleTable.scope_key, `project:${projectID}`), eq(RsiEvalCapsuleTable.bucket, "hot")))
            .all()
            .map((row) => `${row.id}.json`)
            .sort(),
        )
        const view = await TraceFilesystem.materialize({ scope: "project", projectID })
        try {
          const devFiles = (await fs.readdir(path.join(view.rootDir, "eval_bank", "dev"))).sort()
          expect(view.devCapsuleCount).toBe(projectBank.hot)
          expect(devFiles).toEqual(expectedHotFiles)
          const rawJsonl = await fs.readFile(path.join(view.rootDir, "traces", s1.id, "raw_messages.jsonl"), "utf8")
          expect(rawJsonl).toContain("OCV2_BASELINE_DDL")
        } finally {
          await view.dispose()
        }

        // Promote sanitized skill to Global Genome -> global telemetry counters start fresh at 0
        const promotedGlobal = await SkillCrystallizer.applySkillAction({
          scope: "project",
          projectID,
          skillName: "ocv2-incremental-migration",
          action: "promote_global",
        })
        expect(promotedGlobal?.scope).toBe("global")
        expect(promotedGlobal?.lifecycle).toBe("active")
        expect(promotedGlobal?.invocations).toBe(0)
        expect(promotedGlobal?.helpedCount).toBe(0)
      },
    })
  })

  test("executes real RsiEvaluator capsules, enforces fail-closed Critic & unevaluated L2 staging, atomic budgets, and HTTP control-plane routes", async () => {
    await using project = await memoryProject("rsi-slow-loop-and-http-routes")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectID = Instance.project.id
        await GenomeRepository.ensureInitialized({ scope: "global" })
        await GenomeRepository.ensureInitialized({ scope: "project", projectID })

        // 1. Direct real RsiEvaluator execution: command oracle + micro_tool_check oracle
        const evalCmdNow = Date.now()
        Database.use((db) => {
          db.insert(RsiEvalCapsuleTable)
            .values([
              {
                id: "cap_cmd_real_check",
                scope_key: `project:${projectID}`,
                scope: "project",
                project_id: projectID,
                bucket: "hot",
                fingerprint: "fp_cmd_check",
                title: "Deterministic shell oracle check",
                task_prompt: "Verify deterministic command oracle runs in isolated sandbox.",
                oracle: {
                  kind: "command",
                  command: 'echo "RSI_EVAL_REAL_OK"',
                  expected_substrings: ["RSI_EVAL_REAL_OK"],
                },
                source_session_id: null,
                pass_streak: 0,
                last_run_passed: null,
                time_created: evalCmdNow,
                time_updated: evalCmdNow,
              },
              {
                id: "cap_micro_real_check",
                scope_key: `project:${projectID}`,
                scope: "project",
                project_id: projectID,
                bucket: "hot",
                fingerprint: "fp_micro_check",
                title: "Real QuickJS micro-tool check",
                task_prompt: "Verify candidate micro-tool executes inside QuickJS sandbox.",
                oracle: {
                  kind: "micro_tool_check",
                  tool_id: "echo_probe",
                  tool_args: { label: "eval-ok" },
                  expected_substrings: ["eval-ok"],
                },
                source_session_id: null,
                pass_streak: 0,
                last_run_passed: null,
                time_created: evalCmdNow,
                time_updated: evalCmdNow,
              },
            ])
            .run()
        })

        const probeTree = new Map<string, string>([
          [
            "micro-tools/echo_probe.json",
            JSON.stringify({
              id: "echo_probe",
              description: "Echo probe for real evaluator verification.",
              readonly: true,
              timeout_ms: 5000,
              parameters: {
                type: "object",
                properties: { label: { type: "string" } },
                required: ["label"],
              },
            }),
          ],
          ["micro-tools/echo_probe.ts", 'return { echoed: String(args.label) };'],
        ])
        const realEvalReport = await RsiEvaluator.evaluateGeneration({
          scope: "project",
          projectID,
          tree: probeTree,
          commitTag: "probe-candidate",
          buckets: ["hot"],
        })
        expect(realEvalReport.evaluationStatus).toBe("evaluated")
        expect(realEvalReport.total).toBe(2)
        expect(realEvalReport.passed).toBe(2)
        expect(realEvalReport.rate).toBe(1)

        // 2. Empty Global eval bank -> Tier 1 proposal is honestly staged as unevaluated (NEVER auto-activated)
        const globalBaseline = GenomeRepository.getPointerSync("global")!
        const unevaluatedCycle = await RsiEvolutionEngine.runEvolutionCycle({
          scope: "global",
          maxTier: 2,
          force: true,
          proposer: async () => ({
            action: "propose",
            tier: 1,
            title: "Add unevaluated global guidance skill",
            hypothesis: "Verify empty eval bank stages for L2 review instead of fabricating passRate=1",
            edits: [
              {
                path: "skills/uneval-staged-skill/SKILL.md",
                content:
                  "---\nname: uneval-staged-skill\ndescription: Skill proposed against empty eval bank\n---\n## Procedure\nStep 1.\n",
              },
            ],
          }),
          critic: async () => ({
            verdict: "approved",
            notes: "Clean generalizable guidance.",
          }),
        })
        expect(unevaluatedCycle.outcome).toBe("unevaluated")
        expect(unevaluatedCycle.action).toBe("staged_l2")
        expect(unevaluatedCycle.generation?.evaluationStatus).toBe("unevaluated")
        expect(unevaluatedCycle.generation?.passRate).toBeNull()
        expect(unevaluatedCycle.pointer.activeCommit).toBe(globalBaseline.activeCommit)
        expect(unevaluatedCycle.pointer.stagedCommit).toBe(unevaluatedCycle.generation!.commitSha)

        // 3. Fail-closed Critic (`inconclusive`) -> rejected generation, excluded from Pareto, activeCommit unchanged
        const inconclusiveCycle = await RsiEvolutionEngine.runEvolutionCycle({
          scope: "global",
          maxTier: 2,
          force: true,
          proposer: async () => ({
            action: "propose",
            tier: 1,
            title: "Proposal facing inconclusive critic",
            hypothesis: "Must fail closed when critic cannot certify patch",
            edits: [
              {
                path: "skills/inconclusive-skill/SKILL.md",
                content:
                  "---\nname: inconclusive-skill\ndescription: Skill rejected by inconclusive critic\n---\n## Procedure\nStep 1.\n",
              },
            ],
          }),
          critic: async () => ({
            verdict: "inconclusive",
            notes: "Critic response failed strict schema validation",
          }),
        })
        expect(inconclusiveCycle.ok).toBe(false)
        expect(inconclusiveCycle.outcome).toBe("critic_inconclusive")
        expect(inconclusiveCycle.generation?.status).toBe("rejected")
        expect(inconclusiveCycle.generation?.criticVerdict).toBe("inconclusive")
        expect(inconclusiveCycle.pointer.activeCommit).toBe(globalBaseline.activeCommit)
        expect(inconclusiveCycle.pointer.paretoCommits.includes(inconclusiveCycle.generation!.commitSha)).toBe(false)

        // 4. Evaluated Project L1 cycle -> real command + micro_tool_check capsule passes, Critic approves -> auto-activated!
        const l1Evaluated = await RsiEvolutionEngine.runEvolutionCycle({
          scope: "project",
          projectID,
          maxTier: 2,
          force: true,
          proposer: async () => ({
            action: "propose",
            tier: 1,
            title: "Activate verified echo_probe micro-tool",
            hypothesis: "Satisfy both hot command and micro_tool_check capsules to qualify for L1 activation",
            edits: [
              {
                path: "micro-tools/echo_probe.json",
                content: probeTree.get("micro-tools/echo_probe.json")!,
              },
              {
                path: "micro-tools/echo_probe.ts",
                content: probeTree.get("micro-tools/echo_probe.ts")!,
              },
            ],
          }),
          critic: async () => ({
            verdict: "approved",
            notes: "Deterministic read-only micro-tool improves hot eval bank from 0.5 to 1.0.",
          }),
        })
        expect(l1Evaluated.ok).toBe(true)
        expect(l1Evaluated.outcome).toBe("activated_l1")
        expect(l1Evaluated.generation?.evaluationStatus).toBe("evaluated")
        expect(l1Evaluated.generation?.passRate).toBe(1)
        expect(l1Evaluated.pointer.activeCommit).toBe(l1Evaluated.generation!.commitSha)
        expect(l1Evaluated.pointer.paretoCommits).toContain(l1Evaluated.generation!.commitSha)

        // 5. Tier 3 Global proposal stages L2 + zero-LLM noop spends $0.00
        const spendBeforeNoop = GenomeRepository.getPointerSync("global")!.spentTodayUsd
        const noopCycle = await RsiEvolutionEngine.runEvolutionCycle({
          scope: "global",
          maxTier: 2,
          force: true,
          proposer: async () => ({ action: "noop", reason: "No actionable friction" }),
        })
        expect(noopCycle.outcome).toBe("noop")
        expect(noopCycle.pointer.spentTodayUsd).toBe(spendBeforeNoop)

        const l2Cycle = await RsiEvolutionEngine.runEvolutionCycle({
          scope: "global",
          maxTier: 3,
          force: true,
          proposer: async () => ({
            action: "propose",
            tier: 3,
            title: "Refine compaction prompt clarity",
            hypothesis: "Preserve exact verification commands during session compaction.",
            edits: [
              {
                path: "prompts/modes/compaction.txt",
                content: "EVOLVED-COMPACTION-PROMPT-V2: Always retain exact failing & passing verification commands.\n",
              },
            ],
          }),
          critic: async () => ({
            verdict: "approved",
            notes: "Clean generalizable compaction improvement with zero benchmark memorization.",
          }),
        })
        expect(l2Cycle.action).toBe("staged_l2")
        expect(l2Cycle.pointer.stagedCommit).toBe(l2Cycle.generation!.commitSha)

        const app = Server.App()

        // 6. GET /global/rsi/overview, /generation/diff, and scope-bound /asset returning baseCommit
        const overviewRes = await app.request(
          `/global/rsi/overview?scope=global&directory=${encodeURIComponent(project.path)}`,
        )
        expect(overviewRes.status).toBe(200)
        const overviewJson = (await overviewRes.json()) as { global: { stagedCommit: string | null } }
        expect(overviewJson.global.stagedCommit).toBe(l2Cycle.generation!.commitSha)

        const diffRes = await app.request(
          `/global/rsi/generation/diff?scope=global&commitSha=${l2Cycle.generation!.commitSha}`,
        )
        expect(diffRes.status).toBe(200)
        const diffJson = (await diffRes.json()) as { diffText: string }
        expect(diffJson.diffText).toContain("EVOLVED-COMPACTION-PROMPT-V2")

        const assetRes = await app.request(
          `/global/rsi/asset?scope=global&path=${encodeURIComponent("meta/policy.json")}`,
        )
        expect(assetRes.status).toBe(200)
        const assetJson = (await assetRes.json()) as { scope: string; baseCommit: string; content: string }
        expect(assetJson.scope).toBe("global")
        expect(assetJson.baseCommit).toBe(globalBaseline.activeCommit)

        // 7. PATCH /global/rsi/policy returns { pointer } and rejects stale baseCommit with HTTP 409
        const policyPatchRes = await app.request("/global/rsi/policy", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            scope: "global",
            dailyBudgetUsd: 3.5,
          }),
        })
        expect(policyPatchRes.status).toBe(200)
        const policyPatchJson = (await policyPatchRes.json()) as { pointer: { dailyBudgetUsd: number } }
        expect(policyPatchJson.pointer.dailyBudgetUsd).toBe(3.5)

        const stalePolicyEditRes = await app.request("/global/rsi/policy", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            scope: "global",
            assetEdit: {
              path: "prompts/tools/read.txt",
              content: "STALE-ASSET-EDIT",
              baseCommit: "0000000000000000000000000000000000000000",
            },
          }),
        })
        expect(stalePolicyEditRes.status).toBe(409)

        // 8. Approve & promote staged L2 via POST /global/rsi/promote
        const promoteRes = await app.request("/global/rsi/promote", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            scope: "global",
            commitSha: l2Cycle.generation!.commitSha,
          }),
        })
        expect(promoteRes.status).toBe(200)
        const promoteJson = (await promoteRes.json()) as { pointer: { activeCommit: string; stagedCommit: string | null } }
        expect(promoteJson.pointer.activeCommit).toBe(l2Cycle.generation!.commitSha)
        expect(promoteJson.pointer.stagedCommit).toBeNull()

        // 9. Ablation Pruner via POST /gateway/rsi/evolve (mode: "prune")
        await GenomeRepository.commitCandidate({
          scope: "project",
          projectID,
          tier: 1,
          origin: "fast_compile",
          title: "Stale unused experimental skill",
          hypothesis: "Candidate to verify RRSI subtraction pruner",
          autoActivate: true,
          mutate(draft) {
            draft.set(
              "skills/stale-unused-skill/SKILL.md",
              [
                "---",
                "name: stale-unused-skill",
                "description: Stale experimental skill with zero invocations",
                "---",
                "## Trigger Signature\nUnused.\n\n## Procedure\nNo-op.",
              ].join("\n"),
            )
          },
        })
        const staleTime = Date.now() - 30 * 86_400_000
        Database.use((db) => {
          db.insert(RsiSkillTelemetryTable)
            .values({
              scope_key: `project:${projectID}`,
              skill_name: "stale-unused-skill",
              scope: "project",
              project_id: projectID,
              origin: "crystallized",
              lifecycle: "experimental",
              trigger_signature: "Unused",
              verification_check: null,
              source_session_ids: [],
              invocations: 0,
              helped_count: 0,
              failed_count: 0,
              reverted_count: 0,
              avg_token_overhead: 45,
              last_used_at: staleTime,
              time_created: staleTime,
              time_updated: staleTime,
            })
            .run()
        })

        const pruneRes = await app.request(`/gateway/rsi/evolve?directory=${encodeURIComponent(project.path)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            scope: "project",
            directory: project.path,
            mode: "prune",
          }),
        })
        expect(pruneRes.status).toBe(200)
        const pruneJson = (await pruneRes.json()) as {
          outcome: string
          action: string
          generation: { tokenDeltaPct: number }
        }
        expect(pruneJson.action).toBe("pruned")
        expect(pruneJson.outcome).toBe("pruned")
        expect(pruneJson.generation.tokenDeltaPct).toBeLessThan(0)

        // 10. Atomic daily budget exhaustion returns GenomeBudgetExhaustedError / HTTP 429
        await GenomeRepository.updateSettings({ scope: "global", dailyBudgetUsd: 0.01 })
        await expect(
          GenomeRepository.reserveBudget({ scope: "global", estimatedUsd: 0.05 }),
        ).rejects.toBeInstanceOf(GenomeBudgetExhaustedError)

        const budgetExhaustedRes = await app.request("/global/rsi/evolve", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            scope: "global",
            mode: "evolve",
            force: true,
          }),
        })
        expect(budgetExhaustedRes.status).toBe(429)

        // 11. One-click atomic rollback of Global Genome via POST /gateway/rsi/rollback
        const rollbackRes = await app.request(`/gateway/rsi/rollback?directory=${encodeURIComponent(project.path)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            scope: "global",
            target: "last_known_good",
          }),
        })
        expect(rollbackRes.status).toBe(200)
        const rollbackJson = (await rollbackRes.json()) as { pointer: { activeCommit: string } }
        expect(rollbackJson.pointer.activeCommit).toBe(globalBaseline.activeCommit)
      },
    })
  })
})
