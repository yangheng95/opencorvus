import { GenomeRepository, createGitCommitPlumbing } from "../../src/rsi/genome-repo"
import { RsiOperationStore } from "../../src/rsi/operation-store"
import { RsiOperationTable, RsiActivationTable } from "../../src/rsi/rsi.sql"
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
  GenomeOverlayResolver,
  GenomeTreeCache,
  RsiEvaluator,
  SkillCrystallizer,
  TraceFilesystem,
  ensureSessionGenomePin,
  readSessionGenomePin,
} from "../../src/rsi"
import { RsiEvalCapsuleTable } from "../../src/rsi/rsi.sql"
import { Server } from "../../src/server/server"
import { Session } from "../../src/session"
import { LLM } from "../../src/session/llm"
import { Message } from "../../src/session/message"
import { SystemPrompt } from "../../src/session/system"
import { toolFailureCauseFromUnknown } from "../../src/session/tool-failure-cause"
import { Skill } from "../../src/skill/skill"
import { Database, and, eq } from "../../src/storage/db"
import { ToolCapabilityInventory } from "../../src/tool/capability-inventory"
import { ReadTool } from "../../src/tool/read"
import { ToolRegistry } from "../../src/tool/registry"
import { Tool } from "../../src/tool/tool"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterAll(async () => {
  await GatewayRsiDaemon.stop()
  await resetMemoryDatabase()
})

beforeEach(async () => {
  await GatewayRsiDaemon.stop()
  RsiOperationStore.start()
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

async function seedSettledTroubleshootingSession(input: { title: string; loadedSkillName?: string }) {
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

// Materialize imported history for overlay tests. Only the public rollback operation changes the live deployment.
async function loadHistory(input: {
  scope: "project" | "global"
  projectID?: string
  title: string
  mutate: (tree: Map<string, string>) => void
}) {
  const ptr = await GenomeRepository.ensureInitialized(input)
  const draft = new Map(GenomeRepository.readTreeSync({ ...input, commitSha: ptr.activeCommit }))
  input.mutate(draft)
  const sha = createGitCommitPlumbing({
    repoDir: ptr.repoPath,
    tree: draft,
    parentCommits: [ptr.activeCommit],
    message: input.title,
  })
  const id = crypto.randomUUID(),
    now = Date.now()
  Database.immediateTransaction((db) => {
    db.insert(RsiOperationTable)
      .values({
        id,
        scope_key: ptr.scopeKey,
        correlation_id: id,
        idem: id,
        kind: "import",
        request: {},
        state: "activated",
        phase: "import",
        commit_sha: sha,
        due_ms: now,
        created_ms: now,
        updated_ms: now,
      })
      .run()
    db.insert(RsiActivationTable)
      .values({ id, scope_key: ptr.scopeKey, commit_sha: sha, prior_id: ptr.deployment.activationID })
      .run()
  })
  await GatewayRsiDaemon.submit(
    "rollback",
    {
      scope: input.scope,
      projectID: input.projectID ?? null,
      expected: ptr.deployment,
      idempotencyKey: crypto.randomUUID(),
      targetActivationID: id,
      reason: input.title,
    },
    true,
  )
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
        expect(globalPtr.deployment).toMatchObject({ commitSha: "factory", revision: 1 })
        expect(projectPtr.deployment.scopeKey).toBe("project:" + projectID)
        await loadHistory({
          scope: "global",
          title: "Global core header & Claude model slice",
          mutate(draft) {
            draft.set("prompts/system.txt", "GLOBAL-GENOME-SYSTEM-V1")
            draft.set("overrides/models/claude/prompts/system.txt", "CLAUDE-SLICE-SYSTEM-V1")
          },
        })

        await loadHistory({
          scope: "project",
          projectID,
          title: "Project coding mode, read tool guidance, and async hook",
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
        expect(gptPin.factoryRevision).toMatch(/^[a-f0-9]{16}$/)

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
        await loadHistory({
          scope: "global",
          title: "Global core header V2",
          mutate(draft) {
            draft.set("prompts/system.txt", "GLOBAL-GENOME-SYSTEM-V2")
          },
        })
        await loadHistory({
          scope: "project",
          projectID,
          title: "Project prompt, tool, and hook V2",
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
        await loadHistory({
          scope: "project",
          projectID: Instance.project.id,
          title: "Project A coding prompt & skill",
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
        await loadHistory({
          scope: "project",
          projectID: Instance.project.id,
          title: "Project B coding prompt & skill",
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

  test("mounts QuickJS WASM micro-tools, enforces Ajv schema validation, and advances ToolCapabilityInventory revision on updates", async () => {
    await using project = await memoryProject("rsi-quickjs-micro-tool")
    await fs.writeFile(path.join(project.path, "alpha.txt"), "hello-alpha\n")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Plugin.init()
        const projectID = Instance.project.id
        await GenomeRepository.ensureInitialized({ scope: "project", projectID })

        await loadHistory({
          scope: "project",
          projectID,
          title: "Add workspace file counter micro-tool",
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
        expect(initialized.parameters.safeParse({}).error?.issues[0].path).toEqual(["pattern"])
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
        await loadHistory({
          scope: "project",
          projectID,
          title: "Update micro-tool description",
          mutate(draft) {
            const raw = JSON.parse(draft.get("micro-tools/count_project_txt.json")!) as Record<string, unknown>
            raw.description = "Count matching text files (v2 updated description)."
            draft.set("micro-tools/count_project_txt.json", JSON.stringify(raw, null, 2))
          },
        })
        const inventoryV2 = ToolCapabilityInventory.snapshot()
        expect(inventoryV2.toolIDs).toContain("count_project_txt")
        expect(inventoryV2.descriptions.count_project_txt).toBe("Count matching text files (v2 updated description).")
        expect(
          GenomeOverlayResolver.resolveMicroTools().find((t) => t.spec.id === "count_project_txt")?.spec.description,
        ).toBe(inventoryV2.descriptions.count_project_txt)
        const updated = (await ToolRegistry.all()).find((t) => t.id === "count_project_txt")!
        expect((await ToolRegistry.initialize(updated, { agentID: "coding" })).description).toContain(
          inventoryV2.descriptions.count_project_txt,
        )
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

        const proposal = await SkillCrystallizer.propose({
          projectID,
          sessionID: s1.id,
          abort: new AbortController().signal,
        })
        expect(streamCallCount).toBe(1)
        expect(proposal?.edits[0].path).toBe("skills/ocv2-incremental-migration/SKILL.md")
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
            .where(
              and(eq(RsiEvalCapsuleTable.scope_key, `project:${projectID}`), eq(RsiEvalCapsuleTable.bucket, "hot")),
            )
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
      },
    })
  })

  test("executes command and micro tool capsules through RsiEvaluator", async () => {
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
          ["micro-tools/echo_probe.ts", "return { echoed: String(args.label) };"],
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
      },
    })
  })

  test("dual routes enforce explicit deployment and idempotent policy updates", async () => {
    await using project = await memoryProject("rsi-http-v17")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const app = Server.App()
        const ref = (await GenomeRepository.ensureInitialized({ scope: "global" })).deployment
        const send = (path: string, data: object, method = "POST") =>
          app.request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(data) })
        const request = {
          scope: "global",
          projectID: null,
          expected: ref,
          idempotencyKey: crypto.randomUUID(),
          dailyBudgetUsd: 0,
        }
        const update = await send("/global/rsi/policy", request, "PATCH")
        expect(update.status).toBe(200)
        const result = await update.json()
        expect(result).toMatchObject({ state: "done", reasonCode: "policy_updated" })
        const retry = await send("/gateway/rsi/policy", request, "PATCH")
        expect(await retry.json()).toEqual(result)
        const stale = await send("/global/rsi/policy", { ...request, idempotencyKey: crypto.randomUUID() }, "PATCH")
        expect(stale.status).toBe(409)
        expect(await stale.json()).toMatchObject({ error: { code: "genome_conflict", actual: { revision: 2 } } })
        const missing = await send("/global/rsi/rollback", { scope: "global", projectID: null })
        expect(missing.status).toBe(428)
        const events = await app.request("/gateway/rsi/events")
        expect(events.status).toBe(200)
        expect(await events.json()).toMatchObject({ events: [{ kind: "audit", audit: { action: "policy_update" } }] })
      },
    })
  })
})
