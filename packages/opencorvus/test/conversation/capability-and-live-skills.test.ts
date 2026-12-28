import { afterEach, describe, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Hono } from "hono"
import { ConversationCapabilityRoutes } from "@/server/routes/conversation-capability"
import { RUNTIME_CONTEXT_METADATA_KEY, RuntimeContextMetadataSchema } from "@opencorvus-ai/transport-protocol"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { ConfigPaths } from "@/config/paths"
import { ConversationCapability } from "@/conversation/capability"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionContextDiagnostics } from "@/session/context-diagnostics"
import { Database, sql } from "@/storage/db"
import { Message } from "@/session/message"
import { SessionPrompt } from "@/session/prompt"
import { SessionRuntimeContext } from "@/session/runtime-context"
import { Skill } from "@/skill/skill"
import * as SkillSummary from "@/skill/catalog-summary"
import { SkillManager } from "@/skill/manager"
import { withTimeout } from "@/util/await-with-timeout"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { controlledProviderRequestKind, startControlledStreamingProvider, writeControlledProject } from "../fixture/controlled-streaming-provider"

interface CapturedChatRequest {
  system: string
  messages: Array<{ role: string; content: unknown }>
  toolNames: string[]
}

function createLocalStreamingProviderServer(
  onRequest: (index: number, captured: CapturedChatRequest) => { text?: string; toolCalls?: { id: string; name: string; args: Record<string, unknown> }[] },
) {
  const requests: CapturedChatRequest[] = []
  let requestIndex = 0

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const body = (await req.json()) as {
        messages?: Array<{ role: string; content: unknown }>
        tools?: Array<{ function?: { name?: string }; name?: string }>
      }
      const messages = body.messages ?? []
      const system = messages
        .filter((msg) => msg.role === "system")
        .map((msg) => (typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content)))
        .join("\n\n")
      const toolNames = (body.tools ?? [])
        .map((entry) => entry.function?.name ?? entry.name ?? "")
        .filter(Boolean)
      const captured: CapturedChatRequest = { system, messages, toolNames }
      requests.push(captured)
      const plan = onRequest(requestIndex++, captured)
      const id = `chatcmpl_live_skills_${requestIndex}`
      const chunks: string[] = []
      if (plan.toolCalls) {
        chunks.push(
          `data: ${JSON.stringify({
            id,
            object: "chat.completion.chunk",
            choices: [
              {
                index: 0,
                delta: {
                  role: "assistant",
                  tool_calls: plan.toolCalls.map((call, index) => ({
                    index, id: call.id, type: "function",
                    function: { name: call.name, arguments: JSON.stringify(call.args) },
                  })),
                },
                finish_reason: null,
              },
            ],
          })}\n\n`,
          `data: ${JSON.stringify({
            id,
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
            usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
          })}\n\n`,
          "data: [DONE]\n\n",
        )
      } else {
        chunks.push(
          `data: ${JSON.stringify({
            id,
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: plan.text ?? "ok" }, finish_reason: null }],
          })}\n\n`,
          `data: ${JSON.stringify({
            id,
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
          })}\n\n`,
          "data: [DONE]\n\n",
        )
      }
      return new Response(chunks.join(""), {
        headers: { "content-type": "text/event-stream; charset=utf-8" },
      })
    },
  })

  return { server, requests }
}

afterEach(async () => {
  await Instance.disposeAll()
  await Skill.state.resetAll()
  await resetMemoryDatabase()
})

describe("Phase 2: independent capability configuration & live replacement skill catalog", () => {
  test.each(["chat", "work"] as const)("explicit %s mentions follow the accepted batch after reopen", async agent => {
    await using project = await memoryProject("turn-skill-" + agent)
    const directory = project.path
    const model = { providerID: "mention-history", modelID: "reference" }
    const provider = startControlledStreamingProvider({
      autoRelease: true,
      promptToolCalls: [{ name: "skill", arguments: { name: "turn-audit" } }],
    })
    try {
      await writeControlledProject(directory, model, provider.apiURL)
      const root = path.join(directory, ".opencorvus", "skills", "turn-audit")
      await fs.mkdir(root, { recursive: true })
      const file = path.join(root, "SKILL.md")
      await fs.writeFile(file, "---\nname: turn-audit\ndescription: Check this batch.\n---\nReview the submitted records.\n")
      const sessionID = await Instance.provide({ directory, fn: async () => {
        await ConversationCapability.update(agent, { kind: "policy", domain: "skills", policy: "explicit" })
        const { id } = await Session.create({ kind: "assistant", title: "Review the batch" })
        await SessionPrompt.persistNoReplySequence(
          ['Use @skill("turn-audit") for this batch.', "Start with record two."].map(text => ({
            input: { sessionID: id, author: "user", agent, model, noReply: true, parts: [{ type: "text" as const, text }] },
          })),
        )
        const inputs = await Session.messages({ sessionID: id })
        const first = await SessionPrompt.loop({ sessionID: id, reply_to_message_id: inputs[1]!.info.id })
        expect(first.info).toMatchObject({ finish: "stop", acceptedInputMessageIDs: inputs.map(row => row.info.id) })
        const step = provider.promptRequests()[1]!.body as { messages: { role: string; content: unknown }[] }
        expect(JSON.stringify(step.messages.findLast(m => m.role === "tool")?.content)).toContain("Review the submitted records.")
        await SessionPrompt.release(id, directory)
        return id
      } })
      await Instance.disposeAll()
      Database.close()
      if (agent === "work") await fs.rename(file, path.join(root, "retired.md"))
      await Instance.provide({ directory, fn: async () => {
        await SkillManager.refreshDiscoveryState()
        const next = await SessionPrompt.prompt({
          sessionID, agent, author: "user", model, parts: [{ type: "text", text: "Check the next batch." }],
        })
        expect(next.info).toMatchObject({ finish: "stop" })
        const systems = provider.promptRequests().map(({ body }) =>
          (body as { messages: { role: string; content: string }[] }).messages.find(m => m.role === "system")?.content)
        expect(systems[0]).toContain("Check this batch.")
        expect(systems).toEqual([systems[0], systems[0], systems[0]])
        expect(JSON.stringify(provider.promptRequests()[2]!.body)).toContain("No enabled skills are currently mounted")
        const history = await Session.messages({ sessionID })
        const updates = history.flatMap(row => row.parts.filter(p =>
          p.type === "text" && SessionRuntimeContext.readMetadata(p.metadata)?.kind === "skills_catalog"))
        expect(updates).toMatchObject([{ text: expect.stringContaining("removed: turn-audit") }])
        if (agent === "chat") {
          await SessionPrompt.prompt({
            sessionID, agent, author: "user", model, parts: [{ type: "text", text: 'Repeat @skill("turn-audit").' }],
          })
          expect(JSON.stringify(provider.promptRequests()[3]!.body)).toContain("added: turn-audit")
        }
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 120_000)

  test("native settings use one installed catalog to validate and project explicit references", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({
        primary_assistant_capabilities: { chat: { skills: { enabled: ["research-report"] } } },
      })
      using inventory = spyOn(SkillManager, "installed")
      const result = await ConversationCapability.settings("chat")
      expect(result.skills.items.find((item) => item.ref === "research-report")).toMatchObject({
        override: "enabled", effective: true, source: "explicit_enabled",
      })
      expect(inventory.mock.calls).toEqual([[]])
    } })
  }, 60_000)

  test("overlapping capability requests return their own policy and retain both explicit skill lists", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const assignments = { enabled: ["research-report"], disabled: ["design-taste-frontend"] }
      await Config.updateProjectPatch({
        primary_assistant_capabilities: { work: { skills: assignments }, chat: { skills: { policy: "explicit" } } },
      })
      const app = new Hono().route("/work", ConversationCapabilityRoutes("work"))
      const write = (policy: "explicit" | "auto") => app.request("/work/capability", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "policy", domain: "skills", policy }),
      })
      const update = Config.updateProjectPatchAtomic
      const saved: unknown[] = []
      let second!: Response
      using overlap = spyOn(Config, "updateProjectPatchAtomic").mockImplementation(update).mockImplementationOnce(async (...args) => {
        const first = await update(...args)
        saved.push((await Config.getProject()).primary_assistant_capabilities?.work?.skills)
        second = await write("auto")
        saved.push((await Config.getProject()).primary_assistant_capabilities?.work?.skills)
        return first
      })
      const first = await write("explicit")
      expect([first.status, second.status]).toEqual([200, 200])
      expect(saved).toEqual([{ ...assignments, policy: "explicit" }, { ...assignments, policy: "auto" }])
      expect((await Config.getProject()).primary_assistant_capabilities?.chat).toEqual({ skills: { policy: "explicit" } })
      const latest = ConversationCapability.Settings.parse(await second.json())
      expect(latest.skills.policy).toBe("auto")
      const { grants } = await ConversationCapability.harnessGrants("work")
      expect(latest.skills.effective_refs).toEqual(
        grants.filter(({ ref }) => ref.kind === "skill").map(({ ref }) => ref.local_ref).sort(),
      )
      const earlier = ConversationCapability.Settings.parse(await first.json())
      expect({ policy: earlier.skills.policy, refs: earlier.skills.effective_refs }).toEqual({
        policy: "explicit",
        refs: ["research-report"],
      })
    } })
  }, 90_000)

  test("toggling a single skill under default auto policy modifies only that skill, keeps all other skills and MCP servers intact, and matches settings 1:1 with runtime grants", async () => {
    await using project = await memoryProject("p0-3-single-skill-isolation")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          permission_mode: "full_access",
          mcp: {
            local_ready: { type: "local", command: ["echo", "ready"] },
          },
        })
        const grants = async () => {
          const settings = await ConversationCapability.settings("work")
          const { grants } = await ConversationCapability.harnessGrants("work", { config: await Config.get() })
          const refs = (kind: "skill" | "mcp_server" | "tool") =>
            grants.filter((grant) => grant.ref.kind === kind).map((grant) => grant.ref.local_ref).sort()
          const skills = refs("skill")
          expect(settings.skills.policy).toBe("auto")
          expect([...settings.skills.effective_refs].sort()).toEqual(skills)
          expect(settings.mcp).toMatchObject({ policy: "auto", effective_server_refs: ["local_ready"] })
          expect(refs("mcp_server")).toEqual(["local_ready"])
          expect(refs("tool")).toEqual(expect.arrayContaining(["browser_observe", "computer_observe"]))
          return skills
        }
        const initial = await grants()
        expect(initial).toContain("research-report")
        await ConversationCapability.update("work", { kind: "skill", ref: "research-report", state: "disabled" })
        expect(await grants()).toEqual(initial.filter((name) => name !== "research-report"))
        await ConversationCapability.update("work", { kind: "skill", ref: "research-report", state: "enabled" })
        expect(await grants()).toEqual(initial)
      },
    })
  }, 60_000)

  test("auto-migrates legacy { skill_refs, mcp_server_refs } JSONC without losing user comments or explicit grants", async () => {
    await using project = await memoryProject("p0-3-legacy-migration")
    const configPath = path.join(project.path, ".opencorvus", ConfigPaths.CANONICAL_FILE_NAME)
    await fs.mkdir(path.dirname(configPath), { recursive: true })
    await fs.writeFile(
      configPath,
      [
        "{",
        "  // User comment preserved across migration",
        '  "mcp": { "computer": { "type": "local", "command": ["custom-desktop"], "enabled": false } },',
        '  "primary_assistant_capabilities": {',
        '    "work": {',
        '      "skill_refs": ["work-artifacts", "research-report"],',
        '      "mcp_server_refs": ["computer"]',
        "    }",
        "  }",
        "}",
        "",
      ].join("\n"),
      "utf8",
    )

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const config = await Config.get()
        const declared = ConversationCapability.declared(config, "work")
        expect(declared).toEqual({
          skills: { policy: "explicit", enabled: ["work-artifacts", "research-report"], disabled: [] },
          mcp_servers: { policy: "explicit", enabled: ["computer"], disabled: [] },
        })

        // Trigger a single project mutation and verify canonical file migration retains comments & explicit semantics
        await ConversationCapability.update("work", {
          kind: "skill",
          ref: "research-report",
          state: "disabled",
        })
        const rewritten = await fs.readFile(configPath, "utf8")
        expect(rewritten).toContain("// User comment preserved across migration")
        const migratedDeclared = ConversationCapability.declared(await Config.get(), "work")
        expect(migratedDeclared).toEqual({
          skills: { policy: "explicit", enabled: ["work-artifacts"], disabled: ["research-report"] },
          mcp_servers: { policy: "explicit", enabled: ["computer"], disabled: [] },
        })
      },
    })
  }, 60_000)

  test("a previously delivered catalog retains its exact visible boundary after reopening", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Stored skill catalog" })
      const descriptor = { name: "audit", description: "a".repeat(238) + "🪶x" }
      const baselineEntries = [descriptor]
      const stableSection = "- audit: " + descriptor.description
      Database.immediateTransaction(db => SessionRuntimeContext.commitSkillSurfaceBaseline(db, {
        sessionID, agent: "work", toolID: "skill", baselineEntries, stableSection,
      }))
      await Database.awaitEffectIdle(30_000)
      Database.close()
      const stored = SessionRuntimeContext.loadSkillSurfaceBaseline(sessionID, "work", "skill")!
      expect(stored).toEqual({ stableSection, baselineEntries })
      const { skills: previous } = SessionRuntimeContext.visibleContext([], {
        toolID: "skill", baselineEntries: stored.baselineEntries,
      })
      const current = SessionRuntimeContext.normalizeSkillCatalogEntries(baselineEntries)
      expect(previous).toEqual(baselineEntries)
      expect(SessionRuntimeContext.parseSkillCatalogSnapshot(JSON.stringify({
        tool_id: "skill", entries: baselineEntries,
      }))).toEqual({ toolID: "skill", entries: baselineEntries })
      expect(current).toEqual([{ name: "audit", description: "a".repeat(238) + "…" }])
      expect(SessionRuntimeContext.diffSkillCatalog(previous, current))
        .toEqual({ changed: true, added: [], removed: [], updated: ["audit"] })
    } })
  })

  test("preserves byte-identical system[0] while persisting full-replacement <available_skills_update> across disable, no-op, description update, empty, re-enable, and mid-turn updates", async () => {
    await using project = await memoryProject("p0-4-live-skills-streaming")
    const customSkillDir = path.join(project.path, ".opencorvus", "skills", "custom-audit")
    await fs.mkdir(customSkillDir, { recursive: true })
    const customSkillFile = path.join(customSkillDir, "SKILL.md")
    const externalDir = path.join(project.path, ".codex", "skills", "worker-audit")
    const externalDescription = "Use `read_agent_message` on ~/.reports/**/check_*.json and [worker_ids](refs/worker_ids.md)"
    await fs.mkdir(externalDir, { recursive: true })
    await fs.writeFile(path.join(externalDir, "SKILL.md"), [
      "---", "name: worker-audit", "description: " + JSON.stringify(externalDescription), "---", "Review worker reports.",
    ].join("\n"))
    await fs.writeFile(
      customSkillFile,
      "---\nname: custom-audit\ndescription: Custom audit version one.\n---\n\nAudit instructions v1.\n",
      "utf8",
    )

    const inferredDir = path.join(project.path, ".codex", "skills", "ledger-review")
    const inferredDescription = "Check `ledger_id` against [records](./ledger_files.md)."
    await fs.mkdir(inferredDir, { recursive: true })
    await fs.writeFile(path.join(inferredDir, "SKILL.md"), [
      "# Review", "", "````md", "```sh", "print_sample --all", "```", "````", "", inferredDescription,
    ].join("\n"))

    const boundary = "b".repeat(238)
    const pair = [[".codex", "external-boundary"], [".opencorvus", "native-boundary"]] as const
    for (const [root, name] of pair) {
      const dir = path.join(project.path, root, "skills", name)
      await fs.mkdir(dir, { recursive: true })
      await fs.writeFile(path.join(dir, "SKILL.md"), [
        "---", "name: " + name, "description: " + boundary + "🪶x", "---", "Review the report.",
      ].join("\n"))
    }

    let requestCounter = 0
    const providerServer = createLocalStreamingProviderServer(() => {
      requestCounter += 1
      return { text: `turn-${requestCounter}-complete` }
    })

    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          // Configure real local streaming provider & disable built-in MCP servers in this focused skill streaming test.
          await Config.updateProjectPatch({
            skill_policy: { "worker-audit": "allow", "ledger-review": "allow", "external-boundary": "allow" },
            provider: {
              "local-live-skills": {
                name: "Local Live Skills Provider",
                npm: "@ai-sdk/openai-compatible",
                api: `http://127.0.0.1:${providerServer.server.port}/v1`,
                options: { apiKey: "test-local-key", baseURL: `http://127.0.0.1:${providerServer.server.port}/v1` },
                models: {
                  "live-skills-model": {
                    id: "live-skills-model",
                    name: "Local Live Skills Model",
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
            model: "local-live-skills/live-skills-model",
            mcp: {
              browser: { enabled: false },
              computer: { enabled: false },
            },
          })

          const session = await Session.create({ kind: "assistant", title: "Live skills streaming test" })
          const modelRef = { providerID: "local-live-skills", modelID: "live-skills-model" }

          // Turn 1: initial baseline in system[0] includes research-report and custom-audit
          const initialEffectiveSkills = (await ConversationCapability.settings("work")).skills.effective_refs
          await SessionPrompt.prompt({
            sessionID: session.id,
            author: "user",
            agent: "work",
            model: modelRef,
            parts: [{ type: "text", text: "Turn 1 baseline" }],
          })
          // Compare the authorized Skill catalog on conversation requests only.
          const turns = () => providerServer.requests.filter(request => controlledProviderRequestKind(request.messages) === "prompt")
          const turn1System = turns()[0]!.system
          expect(turn1System).toContain("- research-report:")
          expect(turn1System).toContain("- custom-audit: Custom audit version one.")
          expect(turn1System).toContain(`- worker-audit: ${externalDescription}`)
          expect(turn1System.split("\n").find(line => line.startsWith("- ledger-review: ")))
            .toBe(`- ledger-review: ${inferredDescription}`)
          for (const [, name] of pair) {
            expect(turn1System.split("\n").find(line => line.startsWith(`- ${name}: `))).toBe(`- ${name}: ${boundary}…`)
          }

          // Disable research-report before Turn 2
          await ConversationCapability.update("work", {
            kind: "skill",
            ref: "research-report",
            state: "disabled",
          })

          await SessionPrompt.prompt({
            sessionID: session.id,
            author: "user",
            agent: "work",
            model: modelRef,
            parts: [{ type: "text", text: "Turn 2 after disabling research-report" }],
          })
          const turn2Req = turns()[1]!
          expect(turn2Req.system).toBe(turn1System)

          const messagesAfterTurn2 = await Session.messages({ sessionID: session.id })
          const catalogPartsTurn2 = messagesAfterTurn2
            .flatMap((m) => m.parts)
            .filter(
              (p) =>
                p.type === "text" &&
                SessionRuntimeContext.readMetadata(p.metadata)?.kind === "skills_catalog",
            )
          expect(catalogPartsTurn2).toHaveLength(1)
          const turn2UpdatePart = catalogPartsTurn2[0]!
          expect(turn2UpdatePart.type === "text" ? turn2UpdatePart.text : "").toContain("<available_skills_update>")
          expect(turn2UpdatePart.type === "text" ? turn2UpdatePart.text : "").toContain("removed: research-report")
          const turn2Snap = SessionRuntimeContext.parseSkillCatalogSnapshot(
            RuntimeContextMetadataSchema.parse(
              turn2UpdatePart.type === "text" ? turn2UpdatePart.metadata?.[RUNTIME_CONTEXT_METADATA_KEY] : undefined,
            ).snapshot,
          )
          expect(turn2Snap?.entries.find(entry => entry.name === "worker-audit")?.description).toBe(externalDescription)
          expect(turn2Snap?.entries.find(entry => entry.name === "ledger-review")?.description).toBe(inferredDescription)
          for (const [, name] of pair) {
            expect(turn2Snap?.entries.find(entry => entry.name === name)?.description).toBe(boundary + "…")
          }
          expect(turn2Snap?.entries.map((entry) => entry.name)).toEqual(
            initialEffectiveSkills.filter((name) => name !== "research-report").sort(),
          )

          // Turn 3: unchanged catalog -> zero new skills_catalog parts, system[0] still byte-identical
          await SessionPrompt.prompt({
            sessionID: session.id,
            author: "user",
            agent: "work",
            model: modelRef,
            parts: [{ type: "text", text: "Turn 3 unchanged" }],
          })
          expect(turns()[2]!.system).toBe(turn1System)
          const catalogPartsTurn3 = (await Session.messages({ sessionID: session.id }))
            .flatMap((m) => m.parts)
            .filter(
              (p) =>
                p.type === "text" &&
                SessionRuntimeContext.readMetadata(p.metadata)?.kind === "skills_catalog",
            )
          expect(catalogPartsTurn3).toHaveLength(1)

          // Turn 4: update custom-audit description -> emits updated catalog
          using summaries = spyOn(SkillSummary, "skillCatalogSummary")
          await fs.writeFile(
            customSkillFile,
            "---\nname: custom-audit\ndescription: Custom audit version two.\n---\n\nAudit instructions v2.\n",
            "utf8",
          )
          await SkillManager.refreshDiscoveryState()
          await SessionPrompt.prompt({
            sessionID: session.id,
            author: "user",
            agent: "work",
            model: modelRef,
            parts: [{ type: "text", text: "Turn 4 description updated" }],
          })
          expect(turns()[3]!.system).toBe(turn1System)
          const catalogPartsTurn4 = (await Session.messages({ sessionID: session.id }))
            .flatMap((m) => m.parts)
            .filter(
              (p) =>
                p.type === "text" &&
                SessionRuntimeContext.readMetadata(p.metadata)?.kind === "skills_catalog",
            )
          expect(catalogPartsTurn4).toHaveLength(2)
          const turn4UpdateText = catalogPartsTurn4[1]!.type === "text" ? catalogPartsTurn4[1]!.text : ""
          expect(turn4UpdateText).toContain("updated: custom-audit")
          expect(turn4UpdateText).toContain("- custom-audit: Custom audit version two.")
          expect(summaries.mock.calls.filter(([text]) => text === "Custom audit version two."))
            .toEqual([["Custom audit version two."]])

          // Turn 5: switch skills policy to explicit with empty enabled list -> publishes empty replacement catalog
          await ConversationCapability.update("work", {
            kind: "policy",
            domain: "skills",
            policy: "explicit",
          })
          await SessionPrompt.prompt({
            sessionID: session.id,
            author: "user",
            agent: "work",
            model: modelRef,
            parts: [{ type: "text", text: "Turn 5 empty skill catalog" }],
          })
          expect(turns()[4]!.system).toBe(turn1System)
          const catalogPartsTurn5 = (await Session.messages({ sessionID: session.id }))
            .flatMap((m) => m.parts)
            .filter(
              (p) =>
                p.type === "text" &&
                SessionRuntimeContext.readMetadata(p.metadata)?.kind === "skills_catalog",
            )
          expect(catalogPartsTurn5).toHaveLength(3)
          const turn5UpdateText = catalogPartsTurn5[2]!.type === "text" ? catalogPartsTurn5[2]!.text : ""
          expect(turn5UpdateText).toContain("- none: No enabled skills are currently mounted for this agent.")
          const mounted = async () => (await SessionContextDiagnostics.inspect(session.id)).composition.skillDetail.mountedSkills
          const empty = await mounted()

          // Turn 6: explicitly re-enable research-report -> restores research-report
          await ConversationCapability.update("work", {
            kind: "skill",
            ref: "research-report",
            state: "enabled",
          })
          await SessionPrompt.prompt({
            sessionID: session.id,
            author: "user",
            agent: "work",
            model: modelRef,
            parts: [{ type: "text", text: "Turn 6 re-enable research-report" }],
          })
          expect(turns()[5]!.system).toBe(turn1System)
          const catalogPartsTurn6 = (await Session.messages({ sessionID: session.id }))
            .flatMap((m) => m.parts)
            .filter(
              (p) =>
                p.type === "text" &&
                SessionRuntimeContext.readMetadata(p.metadata)?.kind === "skills_catalog",
            )
          expect(catalogPartsTurn6).toHaveLength(4)
          const turn6Snap = SessionRuntimeContext.parseSkillCatalogSnapshot(
            RuntimeContextMetadataSchema.parse(
              catalogPartsTurn6[3]!.type === "text" ? catalogPartsTurn6[3]!.metadata?.[RUNTIME_CONTEXT_METADATA_KEY] : undefined,
            ).snapshot,
          )
          expect(turn6Snap?.entries.map((entry) => entry.name)).toEqual(["research-report"])
          await Database.awaitEffectIdle(10_000)
          Database.close()
          expect([empty, await mounted()]).toEqual([0, 1])
        },
      })
    } finally {
      await providerServer.server.stop(true)
    }
  }, 90_000)

  test.each(["together", "after first commit", "after rollback", "after uninstall", "after expiry", "after explicit disable"] as const)("attaches <available_skills_update> once when reads settle %s", async timing => {
    await using project = await memoryProject("p0-4-mid-turn-skill-update")
    const uninstall = timing === "after uninstall"
    const expires = timing === "after expiry" ? Date.now() + 60_000 : undefined
    const changedName = uninstall || expires ? "temporary-audit" : "research-report"
    const mention = uninstall || expires || timing === "after explicit disable" ? `@skill("${changedName}") ` : ""
    const skillFile = path.join(project.path, ".opencorvus", "skills", changedName, "SKILL.md")
    if (uninstall || expires) {
      await fs.mkdir(path.dirname(skillFile), { recursive: true })
      const deadline = expires ? `expires_at: ${expires}\n` : ""
      await fs.writeFile(skillFile, `---\nname: ${changedName}\ndescription: Check this batch.\n${deadline}---\nInspect the records.\n`)
    }
    const noteFile = path.join(project.path, "note.txt")
    await fs.writeFile(noteFile, "hello mid-turn\n", "utf8")

    const nextFile = path.join(project.path, "next.txt")
    await fs.writeFile(nextFile, "next note\n")
    const providerServer = createLocalStreamingProviderServer(index => index === 0 ? {
      toolCalls: [
        { id: "call_read_note", name: "read", args: { filePath: noteFile } },
        { id: "call_read_next", name: "read", args: { filePath: nextFile } },
      ],
    } : { text: "mid-turn-complete" })

    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Config.updateProjectPatch({
            provider: {
              "local-mid-turn": {
                name: "Local Mid Turn Provider",
                npm: "@ai-sdk/openai-compatible",
                api: `http://127.0.0.1:${providerServer.server.port}/v1`,
                options: { apiKey: "test-local-key", baseURL: `http://127.0.0.1:${providerServer.server.port}/v1` },
                models: {
                  "mid-turn-model": {
                    id: "mid-turn-model",
                    name: "Mid Turn Model",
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
            model: "local-mid-turn/mid-turn-model",
            mcp: {
              browser: { enabled: false },
              computer: { enabled: false },
            },
          })

          const first = Promise.withResolvers<void>()
          const stop = Bus.subscribe(Message.Event.PartUpdated, ({ properties: { part } }) => {
            if (part.type === "tool" && part.callID === "call_read_note" &&
              (part.state.status === "completed" || part.state.status === "error")) first.resolve()
          })
          const rollback = timing === "after rollback"
          const previousZone = process.env.TZ
          using restoreZone = { [Symbol.dispose]() {
            if (previousZone === undefined) delete process.env.TZ
            else process.env.TZ = previousZone
          } }
          const changeZone = rollback || timing === "after first commit"
          if (changeZone) process.env.TZ = "Asia/Shanghai"
          let changedCalendar: string | undefined
          if (rollback) {
            Database.use(db => db.run(sql`
              CREATE TEMP TRIGGER reject_first_notice BEFORE INSERT ON tool_part_outcome
              WHEN json_extract(NEW.data, '$.metadata.runtime_context.kind') = 'calendar'
                AND (SELECT json_extract(data, '$.callID') FROM tool_part_request WHERE id = NEW.request_part_id) = 'call_read_note'
              BEGIN SELECT RAISE(ABORT, 'first catalog result rejected'); END
            `))
          }
          using clock = expires ? spyOn(Date, "now") : undefined
          const changeCatalog = async () => {
            if (changeZone) {
              process.env.TZ = "Europe/Paris"
              changedCalendar = SessionRuntimeContext.formatCalendar()
            }
            if (expires) clock!.mockReturnValue(expires)
            else if (uninstall) {
              await fs.rename(skillFile, path.join(path.dirname(skillFile), "retired.md"))
              await SkillManager.refreshDiscoveryState()
            } else {
              await ConversationCapability.update("work", { kind: "skill", ref: changedName, state: "disabled" })
            }
          }
          let change: Promise<void> | undefined
          using checks = spyOn(SessionRuntimeContext, "skillCatalogUpdate")
          const { ReadTool } = await import("@/tool/read")
          const origInit = ReadTool.init
          const initSpy = spyOn(ReadTool, "init").mockImplementation(async (ctx) => {
            const initialized = await origInit(ctx)
            const origExecute = initialized.execute
            return {
              ...initialized,
              async execute(args, execCtx) {
                const res = await origExecute(args, execCtx)
                if (timing !== "together") {
                  if ("filePath" in args && args.filePath === noteFile) {
                    if (!rollback) return res
                  } else await withTimeout(first.promise, 30_000, "first read settlement")
                }
                await (change ??= changeCatalog())
                return res
              },
            }
          })

          try {
            const session = await Session.create({ kind: "assistant", title: "Mid-turn skill update" })
            await SessionPrompt.prompt({
              sessionID: session.id,
              author: "user",
              agent: "work",
              model: { providerID: "local-mid-turn", modelID: "mid-turn-model" },
              parts: [{ type: "text", text: `${mention}Read note.txt and next.txt and finish.` }],
            })

            expect(providerServer.requests).toHaveLength(2)
            expect(providerServer.requests[1]!.system).toBe(providerServer.requests[0]!.system)

            if (timing === "after explicit disable") {
              const current = await ConversationCapability.settings("work")
              expect(current.skills.items.find(item => item.ref === changedName)).toMatchObject({
                source: "explicit_disabled", override: "disabled", effective: false,
              })
            }
            if (rollback || timing === "after explicit disable") {
              await Database.awaitEffectIdle(30_000)
              Database.close()
            }
            const messages = await Session.messages({ sessionID: session.id })
            const results = messages.flatMap(msg => msg.parts).filter(part => part.type === "tool")
            expect(results.map(part => [part.callID, part.state.status])).toEqual([
              ["call_read_note", rollback ? "error" : "completed"], ["call_read_next", "completed"],
            ])
            if (rollback) expect(results[0]?.state).toMatchObject({
              status: "error", failure: { message: expect.stringContaining("first catalog result rejected") },
            })
            const notices = results.flatMap(part => part.state.status === "completed" &&
              SessionRuntimeContext.readAllMetadata(part.state.metadata).some(entry => entry.kind === "skills_catalog")
              ? [part.state.output] : [])
            expect(notices).toEqual([expect.stringContaining(`removed: ${changedName}`)])
            if (mention) expect(notices[0]).toContain("next note")
            const wire = JSON.stringify(providerServer.requests[1]!.messages)
            expect(wire.match(/<available_skills_update>/g)).toHaveLength(1)
            if (changeZone) {
              expect(results[1]?.state).toMatchObject({
                status: "completed", metadata: { runtime_context: { kind: "calendar", snapshot: changedCalendar } },
              })
              expect(notices[0]).toContain(SessionRuntimeContext.formatCalendarUpdateText(changedCalendar!))
              expect(wire.match(/<current_time_reminder>/g)).toHaveLength(1)
              const detail = (await SessionContextDiagnostics.inspect(session.id)).composition.skillDetail
              expect(detail.mountedSkills).toBe(checks.mock.calls.at(-1)![0].entries.length)
            }
            expect(checks.mock.calls.map(([input]) => [
              input.previous.some(entry => entry.name === changedName),
              input.entries.some(entry => entry.name === changedName),
            ])).toEqual(timing === "together"
              ? [[true, true], [true, false]]
              : [[true, true], [true, !rollback], [true, false]])
          } finally {
            stop()
            initSpy.mockRestore()
          }
        },
      })
    } finally {
      await providerServer.server.stop(true)
    }
  }, 90_000)
})
