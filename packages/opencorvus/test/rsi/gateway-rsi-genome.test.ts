import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { PrimaryAssistantRegistry } from "../../src/agent/primary-assistant-registry"
import { RuntimeTemplateRegistry } from "../../src/agent/runtime-template-registry"
import { CapabilityRules } from "../../src/capability/rules"
import { resolveSessionExecutionAuthority } from "../../src/engine/task-session-lineage"
import { DeclarativeHooks } from "../../src/hooks"
import { Plugin } from "../../src/plugin"
import { Instance } from "../../src/project/instance"
import { Provider } from "../../src/provider/provider"
import {
  FrictionCollector,
  GatewayRsiDaemon,
  GenomeOverlayResolver,
  GenomeRepository,
  RsiEvolutionEngine,
  SkillCrystallizer,
  TraceFilesystem,
} from "../../src/rsi"
import { RsiEvalCapsuleTable, RsiSkillTelemetryTable } from "../../src/rsi/rsi.sql"
import { Server } from "../../src/server/server"
import { Session } from "../../src/session"
import { LLM } from "../../src/session/llm"
import { Message } from "../../src/session/message"
import { toolFailureCauseFromUnknown } from "../../src/session/tool-failure-cause"
import { SystemPrompt } from "../../src/session/system"
import { Skill } from "../../src/skill/skill"
import { SkillManager } from "../../src/skill/manager"
import { Database, and, eq } from "../../src/storage/db"
import { ToolCapabilityInventory } from "../../src/tool/capability-inventory"
import { ReadTool } from "../../src/tool/read"
import { Tool } from "../../src/tool/tool"
import { ToolRegistry } from "../../src/tool/registry"
import { Identifier } from "../../src/id/id"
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

function createStreamingJsonReply(payload: unknown): LLM.StreamOutput {
  const serialized = JSON.stringify(payload)
  const midpoint = Math.max(1, Math.floor(serialized.length / 2))
  const firstHalf = serialized.slice(0, midpoint)
  const secondHalf = serialized.slice(midpoint)
  return {
    stream: (async function* () {
      yield { type: "start-step" }
      yield { type: "text-delta", text: firstHalf }
      yield { type: "text-delta", text: secondHalf }
      yield { type: "finish-step", finishReason: "stop" }
    })(),
  } as unknown as LLM.StreamOutput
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
      output: "Database migration check passed: OCV2 target version 14",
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

describe("Gateway Global RSI Harness Genome & Automatic Skill Crystallization", () => {
  test("initializes Git Genome repositories, resolves 4-layer overlays, and pins active sessions for KV-cache prefix stability", async () => {
    await using project = await memoryProject("rsi-overlay-pinning")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectID = Instance.project.id
        const globalPtr = await GenomeRepository.ensureInitialized({ scope: "global" })
        const projectPtr = await GenomeRepository.ensureInitialized({ scope: "project", projectID })
        expect(globalPtr.activeCommit).toMatch(/^[a-f0-9]{40}$/)
        expect(projectPtr.activeCommit).toMatch(/^[a-f0-9]{40}$/)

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
          tier: 3,
          origin: "manual",
          title: "Project coding mode & read tool guidance",
          hypothesis: "Specialize project coding prompt and read tool description without altering schema",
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
                    SessionStart: [{ name: "genome-start-hook", command: "echo ok", async: true }],
                  },
                },
                null,
                2,
              ),
            )
          },
        })

        PrimaryAssistantRegistry.resetAll()
        const sessionGpt = await Session.create({ kind: "assistant", title: "Pinned GPT Session" })
        const sessionClaude = await Session.create({ kind: "assistant", title: "Pinned Claude Session" })

        const gptModel = fakeProviderModel("openai", "gpt-5.4")
        const claudeModel = fakeProviderModel("anthropic", "claude-sonnet-4-5")

        const [gptSys1] = await SystemPrompt.provider(gptModel, { sessionID: sessionGpt.id })
        const [claudeSys1] = await SystemPrompt.provider(claudeModel, { sessionID: sessionClaude.id })
        expect(gptSys1).toBe("GLOBAL-GENOME-SYSTEM-V1")
        expect(claudeSys1).toBe("CLAUDE-SLICE-SYSTEM-V1")

        const codingAgent = await PrimaryAssistantRegistry.get("coding")
        expect(codingAgent.prompt).toContain("PROJECT-CODING-PROMPT-V1")
        expect(RuntimeTemplateRegistry.get("build").corePromptSeed).toContain("PROJECT-BUILD-CORE-V1")

        const initializedRead = await ToolRegistry.initialize(ReadTool, {})
        expect(initializedRead.description).toBe("PROJECT-READ-TOOL-GUIDANCE-V1")

        const loadedHooks = await DeclarativeHooks.loadHooksForDirectory(project.path, "SessionStart")
        expect(loadedHooks.entries.some((e) => e.entry.name === "genome-start-hook")).toBe(true)

        // Advance Global Genome to V2; existing pinned sessionGpt must retain V1 prefix while new session sees V2!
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

        const [gptSysPinnedAfterCommit] = await SystemPrompt.provider(gptModel, { sessionID: sessionGpt.id })
        expect(gptSysPinnedAfterCommit).toBe("GLOBAL-GENOME-SYSTEM-V1")

        const sessionNew = await Session.create({ kind: "assistant", title: "Fresh Session After Evolution" })
        const [gptSysFresh] = await SystemPrompt.provider(gptModel, { sessionID: sessionNew.id })
        expect(gptSysFresh).toBe("GLOBAL-GENOME-SYSTEM-V2")
      },
    })
  })

  test("enforces Smoke Boot validation, Global path sanitization, and circuit-breaker auto-rollback", async () => {
    await using project = await memoryProject("rsi-smoke-boot-and-circuit-breaker")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const baseline = await GenomeRepository.ensureInitialized({ scope: "global" })

        // 1. Invalid QuickJS TypeScript syntax is rejected by Smoke Boot
        await expect(
          GenomeRepository.commitCandidate({
            scope: "project",
            projectID: Instance.project.id,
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
        ).rejects.toMatchObject({ name: "GenomeSmokeBootError" })

        // 2. Leaking project-local absolute path into Global Genome is rejected by Global sanitization gate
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
        ).rejects.toMatchObject({ name: "GenomeSmokeBootError" })

        // 3. Commit a valid new Global generation, then simulate 2 consecutive runtime boot failures -> auto-rollback!
        const evolved = await GenomeRepository.commitCandidate({
          scope: "global",
          tier: 1,
          origin: "fast_compile",
          title: "Experimental global skill before boot fault",
          hypothesis: "Test circuit-breaker rollback to lastKnownGoodCommit",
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

        const firstFail = GenomeRepository.recordRuntimeHealthOutcome({ scope: "global", healthy: false })
        expect(firstFail.rolledBack).toBe(false)

        const secondFail = GenomeRepository.recordRuntimeHealthOutcome({ scope: "global", healthy: false })
        expect(secondFail.rolledBack).toBe(false)

        const thirdFail = GenomeRepository.recordRuntimeHealthOutcome({ scope: "global", healthy: false })
        expect(thirdFail.rolledBack).toBe(true)
        expect(thirdFail.activeCommit).toBe(baseline.activeCommit)
      },
    })
  })

  test("mounts and executes Genome QuickJS WASM micro-tools through ExtensionHost and ToolRegistry", async () => {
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
                      pattern: { type: "string", description: "Glob pattern to count" },
                    },
                    required: ["pattern"],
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

        const inventory = ToolCapabilityInventory.snapshot()
        expect(inventory.toolIDs).toContain("count_project_txt")

        const allTools = await ToolRegistry.all()
        const microToolInfo = allTools.find((t) => t.id === "count_project_txt")
        expect(microToolInfo).toBeDefined()

        const initialized = await ToolRegistry.initialize(microToolInfo!, { agentID: "coding" })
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
            ask: async () => {},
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
      },
    })
  })

  test("collects zero-cost friction signals, masks Holdout capsules from .rsi-view, and streams online Skill crystallization", async () => {
    await using project = await memoryProject("rsi-crystallization-and-holdout")
    await fs.mkdir(path.join(project.path, ".opencorvus"), { recursive: true })
    await fs.writeFile(path.join(project.path, ".opencorvus", "opencorvus.jsonc"), JSON.stringify({ model: "openai/gpt-5.4" }))
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectID = Instance.project.id
        await GenomeRepository.ensureInitialized({ scope: "global" })
        await GenomeRepository.ensureInitialized({ scope: "project", projectID })

        // Stream LLM output via LLM.stream spy to verify streaming contract end-to-end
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

        // Verify the newly crystallized skill is immediately discoverable & materializable in Skill & SkillManager!
        const loadedSkill = await Skill.get("ocv2-incremental-migration")
        expect(loadedSkill).toBeDefined()
        expect(loadedSkill?.name).toBe("ocv2-incremental-migration")
        const materializedPath = await Skill.materialize(loadedSkill!)
        const diskText = await fs.readFile(materializedPath, "utf8")
        expect(diskText).toContain("OCV2_BASELINE_DDL")

        const installedSnapshot = await SkillManager.installedCatalogSnapshot()
        expect(installedSnapshot.skills.some((s) => s.name === "ocv2-incremental-migration")).toBe(true)

        // Record invocation & positive outcome in a second session + insert an anchor_holdout capsule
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

        // Explicitly insert one anchor_holdout capsule and verify .rsi-view physically excludes it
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
              oracle: { kind: "rubric", criterion: "Must preserve baseline immutability via incrementalTables." },
              source_session_id: s1.id,
              pass_streak: 1,
              last_run_passed: 1,
              time_created: Date.now(),
              time_updated: Date.now(),
            })
            .run()
        })

        const bankSummary = FrictionCollector.evalBankSummary({ scope: "project", projectID })
        expect(bankSummary.anchorHoldout).toBeGreaterThanOrEqual(1)
        expect(bankSummary.hot).toBeGreaterThanOrEqual(1)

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
          expect(view.devCapsuleCount).toBe(bankSummary.hot)
          expect(devFiles).toEqual(expectedHotFiles)
        } finally {
          await view.dispose()
        }

        // Promote sanitized crystallized skill from Project Genome to Global Genome
        const promotedGlobal = await SkillCrystallizer.applySkillAction({
          scope: "project",
          projectID,
          skillName: "ocv2-incremental-migration",
          action: "promote_global",
        })
        expect(promotedGlobal?.scope).toBe("global")
        expect(promotedGlobal?.lifecycle).toBe("active")
      },
    })
  })

  test("executes slow-loop L1/L2 evolution, Ablation Pruner, and /global/rsi + /gateway/rsi control-plane routes", async () => {
    await using project = await memoryProject("rsi-slow-loop-and-http-routes")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectID = Instance.project.id
        await GenomeRepository.ensureInitialized({ scope: "global" })
        await GenomeRepository.ensureInitialized({ scope: "project", projectID })

        // 1. Tier 3 core prompt evolution stages as `staged_l2` without silently mutating activeCommit
        const baselinePtr = GenomeRepository.getPointerSync("global")!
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
        expect(l2Cycle.pointer.activeCommit).toBe(baselinePtr.activeCommit)
        expect(l2Cycle.pointer.stagedCommit).toBe(l2Cycle.generation!.commitSha)

        const app = Server.App()

        // 2. GET /global/rsi/overview & GET /global/rsi/generation/diff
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

        // 3. Approve & promote staged L2 via POST /global/rsi/promote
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

        // 4. Create an unused stale experimental skill and run Ablation Pruner via POST /gateway/rsi/evolve (mode: "prune")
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
        const pruneJson = (await pruneRes.json()) as { action: string; generation: { tokenDeltaPct: number } }
        expect(pruneJson.action).toBe("pruned")
        expect(pruneJson.generation.tokenDeltaPct).toBeLessThan(0)

        // 5. One-click atomic rollback of Global Genome via POST /gateway/rsi/rollback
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
        expect(rollbackJson.pointer.activeCommit).toBe(baselinePtr.activeCommit)
      },
    })
  })
})
