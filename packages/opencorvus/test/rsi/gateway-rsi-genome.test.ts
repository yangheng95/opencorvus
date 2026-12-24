import { rsiProject } from "./project"
import { GenomeRepository, createGitCommitPlumbing } from "../../src/rsi/genome-repo"
import { RsiOperationStore } from "../../src/rsi/operation-store"
import { RsiOperationTable, RsiActivationTable } from "../../src/rsi/rsi.sql"
import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { PrimaryAssistantRegistry } from "../../src/agent/primary-assistant-registry"
import { RuntimeTemplateRegistry } from "../../src/agent/runtime-template-registry"
import { CapabilityRules } from "../../src/capability/rules"
import { searchCapabilityCatalog } from "../../src/capability/catalog"
import { Config } from "../../src/config/config"
import { resolveSessionExecutionAuthority } from "../../src/engine/task-session-lineage"
import { DeclarativeHooks } from "../../src/hooks"
import { Identifier } from "../../src/id/id"
import { Plugin } from "../../src/plugin"
import { Instance } from "../../src/project/instance"
import { Provider } from "../../src/provider/provider"
import { GatewayRsiDaemon } from "../../src/rsi/gateway-daemon"
import { EffectiveGenome } from "../../src/rsi/effective-genome"
import { GenomeTreeCache } from "../../src/rsi/tree-cache"
import { SkillCrystallizer } from "../../src/rsi/skill-crystallizer"
import { ensureSessionGenomePin, readSessionGenomePin } from "../../src/rsi/session-pin"
import { RuntimeExecutionSettlement } from "../../src/runtime/execution-settlement"
import { Server } from "../../src/server/server"
import { Session } from "../../src/session"
import { LLM } from "../../src/session/llm"
import { Message } from "../../src/session/message"
import { SystemPrompt } from "../../src/session/system"
import { toolFailureCauseFromUnknown } from "../../src/session/tool-failure-cause"
import { Skill } from "../../src/skill/skill"
import { Database, and, eq } from "../../src/storage/db"
import { ToolCapabilityInventory } from "../../src/tool/capability-inventory"
import { RuntimeCapabilityCatalog } from "../../src/tool/capability-runtime-catalog"
import { ReadTool } from "../../src/tool/read"
import { ToolRegistry } from "../../src/tool/registry"
import { Tool } from "../../src/tool/tool"
import { resetMemoryDatabase } from "../fixture/memory"

async function settleAsyncHooks() {
  using gate = RuntimeExecutionSettlement.acquireSettlementGate()
  gate.closeAdmission(["declarative_hook_async"])
  gate.requestCancellation(["declarative_hook_async"], "test_cleanup")
  await gate.waitForIdle(["declarative_hook_async"], 10_000)
  gate.commit()
}

afterAll(async () => {
  await settleAsyncHooks()
  await GatewayRsiDaemon.stop()
  await resetMemoryDatabase()
})

beforeEach(async () => {
  await settleAsyncHooks()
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
  test("overview reads one deployment after activation races initialization", async () => {
    await using project = await rsiProject("overview-read")
    await Instance.provide({ directory: project.path, fn: async () => {
      const init = GenomeRepository.ensureInitialized
      const initialized = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      const pending = spyOn(GenomeRepository, "ensureInitialized").mockImplementationOnce(async input => {
        const pointer = await init(input)
        initialized.resolve()
        await resume.promise
        return pointer
      })
      try {
        const reading = GatewayRsiDaemon.overview({ scope: "project", projectID: Instance.project.id })
        await initialized.promise
        const content = "New deployment overview evidence"
        await loadHistory({ scope: "global", title: "Change system prompt during initialization",
          mutate: tree => { tree.set("prompts/system.txt", content) } })
        resume.resolve()
        const view = await reading
        expect(view.global.deployment).toEqual(GenomeRepository.getPointerSync("global")!.deployment)
        expect(view.assets.find(a => a.path === "prompts/system.txt")).toMatchObject({
          effectiveSource: "global", bytes: Buffer.byteLength(content),
        })
        expect(view.gatewayInstanceID).toBe(Database.Identity())
      } finally {
        resume.resolve()
        pending.mockRestore()
      }
    } })
  }, 60000)

  test("overview uses the deployed global project minimum even in a project with its own meta policy", async () => {
    await using project = await rsiProject("global-trigger-policy")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        for (const [scope, count] of [["global", 7], ["project", 9]] as const) {
          await loadHistory({
            scope,
            projectID: scope === "project" ? Instance.project.id : undefined,
            title: "Require more projects for global decisions",
            mutate(draft) {
              draft.set("meta/policy.json", JSON.stringify({ schema_version: 1, min_cross_project_count_for_global: count }))
            },
          })
        }
        const view = await GatewayRsiDaemon.overview({ scope: "project", projectID: Instance.project.id })
        expect(view.global.triggerReadiness.requiredProjects).toBe(7)
        expect(view.project?.triggerReadiness.requiredProjects).toBe(1)
      },
    })
  }, 30000)

  test("resolves 4-layer Git Genome overlays, enforces full-surface session pin isolation, and inherits pins on Session.fork", async () => {
    await using project = await rsiProject("rsi-overlay-pinning")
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
          catalogFamily: gptModel.family,
        })
        const claudePin = await ensureSessionGenomePin({
          sessionID: sessionClaude.id,
          projectID,
          providerID: claudeModel.providerID,
          modelID: claudeModel.id,
          catalogFamily: claudeModel.family,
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
          catalogFamily: gptModel.family,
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
        await settleAsyncHooks()
      },
    })
  })

  test("isolates NativeAgentRegistryCache and Skill catalog across projects sharing identical config files", async () => {
    await using projectA = await rsiProject("rsi-iso-project-a")
    await using projectB = await rsiProject("rsi-iso-project-b")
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
    await using project = await rsiProject("rsi-quickjs-micro-tool")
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
        const { snapshot, caller } = await RuntimeCapabilityCatalog.snapshot({
          config: await Config.get(),
          sessionID: session.id,
          agentID: "coding",
          executionToolIDs: ["capability_search", microToolInfo!.id],
          permission: [],
        })
        const queries = [microToolInfo!.id]
        for (const input of [{ queries }, { queries, kinds: ["tool" as const] }]) {
          expect(searchCapabilityCatalog(snapshot, caller, input)[0]?.ref).toMatchObject({
            kind: "tool",
            owner_ref: "tool-registry",
            local_ref: "count_project_txt",
          })
        }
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
          EffectiveGenome.resolveMicroTools().find((t) => t.spec.id === "count_project_txt")?.spec.description,
        ).toBe(inventoryV2.descriptions.count_project_txt)
        const updated = (await ToolRegistry.all()).find((t) => t.id === "count_project_txt")!
        expect((await ToolRegistry.initialize(updated, { agentID: "coding" })).description).toContain(
          inventoryV2.descriptions.count_project_txt,
        )
      },
    })
  })

  test("dual routes enforce explicit deployment and idempotent policy updates", async () => {
    await using project = await rsiProject("rsi-http-v17")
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
        expect(await events.json()).toMatchObject({ events: [{ kind: "audit", reasonCode: "policy_updated" }] })
      },
    })
  })
})
