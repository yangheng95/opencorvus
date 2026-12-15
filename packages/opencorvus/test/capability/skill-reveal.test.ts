import { afterEach, describe, expect, test } from "bun:test"
import { Config } from "../../src/config/config"
import { Identifier } from "../../src/id/id"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { SessionProcessor } from "../../src/session/processor"
import { PrimaryAssistantRegistry } from "../../src/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "../../src/agent/session-agent-runtime"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { resolveTestCapabilityTools, workRoutineNames } from "../fixture/capability-occurrence"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("search-native Skill reveal", () => {
  test("materializes exact selected Skills and reconstructs an expanded loader from receipts", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          primary_assistant_capabilities: {
            work: {
              skills: { policy: "explicit", enabled: ["work-artifacts", "research-report"] },
              mcp_servers: { policy: "explicit", enabled: [] },
            },
          },
        })
        const config = await Config.get()
        const model = {
          id: "skill-reveal-model",
          providerID: "skill-reveal-provider",
          name: "Skill reveal",
          limit: { context: 1_000_000, input: 900_000, output: 4_096 },
          cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
          capabilities: {
            toolcall: true,
            attachment: false,
            reasoning: false,
            temperature: true,
            input: { text: true, image: false, audio: false, video: false },
            output: { text: true, image: false, audio: false, video: false },
          },
          api: { id: "skill-reveal", npm: "@ai-sdk/anthropic" },
          options: {},
        } as any
        const session = await Session.create({ kind: "assistant", title: "Exact Skill reveal" })
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "work",
          agent: "work",
          time: { created: Date.now() },
          model: { providerID: model.providerID, modelID: model.id },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: user.id,
          type: "text",
          text: 'Use the configured work-artifacts Skill to prepare the report.',
          source: "user",
          kind: "user_content",
        })
        const assistant = {
          id: Identifier.ascending("message"),
          parentID: user.id,
          sessionID: session.id,
          role: "assistant" as const,
          author: "work",
          agent: "work",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          modelID: model.id,
          providerID: model.providerID,
          time: { created: Date.now() },
        }
        const processor = SessionProcessor.create({
          assistantMessage: assistant,
          sessionID: session.id,
          model,
          abort: new AbortController().signal,
        })
        const common = {
          config,
          model,
          session,
          assistant,
          processor,
          agent: sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("work", { config })),
          agentID: "work",
          messages: await Session.messages({ sessionID: session.id }),
        }
        const initial = await resolveTestCapabilityTools(common)
        expect(Object.keys(initial.tools)).toEqual(workRoutineNames)
        const loaderRef = initial.occurrence.ref("skill")
        expect(
          initial.occurrence.grants.grants.find((grant) => grant.ref.kind === "tool" && grant.ref.local_ref === "skill")
            ?.access,
        ).toBe("execute")
        await expect(
          initial.tools.capability_search!.execute!(
            { queries: ["skill"], exact_refs: [loaderRef], limit: 5 },
            { toolCallId: "call_reveal_direct_skill_loader", messages: [], abortSignal: new AbortController().signal },
          ),
        ).rejects.toThrow("not discoverable")

        const skill = initial.tools.skill
        if (!skill?.execute) throw new Error("Explicit Skill loader is unavailable in the permanent base")
        expect(skill.description).toStartWith("Load an exact")
        expect(skill.description).toContain("missing or changed instructions or an explicit directive")
        expect(skill.description).toContain("exact Skill name is already visible in the request")
        expect(skill.description).toEndWith("Top-level calls only. Unavailable inside run_script.")
        expect(initial.tools.bash!.description).toEndWith("Top-level calls only. Unavailable inside run_script.")
        expect(initial.tools.edit!.description).toEndWith("Inside run_script, requires allow_mutations: true.")
        const loaded = (await skill.execute(
          { name: "work-artifacts" },
          { toolCallId: "call_load_exact_work_artifacts", messages: [], abortSignal: new AbortController().signal },
        )) as Parameters<typeof processor.completeRecoveredToolPart>[0]["output"]
        expect(loaded.output).toContain("Work Artifacts")
        await processor.completeRecoveredToolPart({
          toolCallID: "call_load_exact_work_artifacts",
          toolInput: { name: "work-artifacts" },
          output: loaded,
        })
        const expanded = await resolveTestCapabilityTools({
          ...common,
          messages: await Session.messages({ sessionID: session.id }),
          activeLocalRefs: ["research-report"],
        })
        const expandedList = (await expanded.tools.skill!.execute!(
          {},
          { toolCallId: "call_list_expanded_skills", messages: [], abortSignal: new AbortController().signal },
        )) as Parameters<typeof processor.completeRecoveredToolPart>[0]["output"] & { metadata: { names: string[] } }
        expect(expandedList.metadata.names.sort()).toEqual(["research-report", "work-artifacts"])
        await processor.completeRecoveredToolPart({
          toolCallID: "call_list_expanded_skills",
          toolInput: {},
          output: expandedList,
        })
        const reconstructed = await resolveTestCapabilityTools(common)
        expect(reconstructed.tools.skill!.description).toBe(skill.description)
        const report = (await reconstructed.tools.skill!.execute!(
          { name: "research-report" },
          { toolCallId: "call_load_reconstructed_report", messages: [], abortSignal: new AbortController().signal },
        )) as Parameters<typeof processor.completeRecoveredToolPart>[0]["output"]
        expect(report.metadata.name).toBe("research-report")
        expect(report.output).toContain('<skill_content name="research-report">')
        await processor.completeRecoveredToolPart({
          toolCallID: "call_load_reconstructed_report",
          toolInput: { name: "research-report" },
          output: report,
        })
        const switchedOff = await resolveTestCapabilityTools({ ...common, tools: { skill: false } })
        expect(Object.keys(switchedOff.tools)).toEqual(workRoutineNames.filter((name) => name !== "skill"))
        await Session.setPermission({
          sessionID: session.id,
          permission: [{ permission: "skill", pattern: "research-report", action: "deny" }],
        })
        const afterDeny = await resolveTestCapabilityTools({
          ...common,
          session: await Session.get(session.id),
        })
        const afterDenyList = (await afterDeny.tools.skill!.execute!(
          {},
          { toolCallId: "call_list_after_live_deny", messages: [], abortSignal: new AbortController().signal },
        )) as { metadata: { names: string[] } }
        expect(afterDenyList.metadata.names).toEqual(["work-artifacts"])

        const deniedSession = await Session.create({ kind: "assistant", title: "Denied explicit Skill reveal" })
        await Session.setPermission({
          sessionID: deniedSession.id,
          permission: [{ permission: "skill", pattern: "work-artifacts", action: "deny" }],
        })
        const deniedUser = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: deniedSession.id,
          role: "user",
          author: "work",
          agent: "work",
          time: { created: Date.now() },
          model: { providerID: model.providerID, modelID: model.id },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: deniedSession.id,
          messageID: deniedUser.id,
          type: "text",
          text: 'Use the configured work-artifacts Skill, or another applicable configured Skill.',
          source: "user",
          kind: "user_content",
        })
        const deniedAssistant = {
          ...assistant,
          id: Identifier.ascending("message"),
          parentID: deniedUser.id,
          sessionID: deniedSession.id,
        }
        const deniedProcessor = SessionProcessor.create({
          assistantMessage: deniedAssistant,
          sessionID: deniedSession.id,
          model,
          abort: new AbortController().signal,
        })
        const deniedCommon = {
          ...common,
          session: await Session.get(deniedSession.id),
          assistant: deniedAssistant,
          processor: deniedProcessor,
          messages: await Session.messages({ sessionID: deniedSession.id }),
        }
        const deniedInitial = await resolveTestCapabilityTools(deniedCommon)
        const deniedList = (await deniedInitial.tools.skill!.execute!(
          {},
          { toolCallId: "call_list_denied_explicit_skill", messages: [], abortSignal: new AbortController().signal },
        )) as Parameters<typeof deniedProcessor.completeRecoveredToolPart>[0]["output"] & {
          metadata: { names: string[] }
        }
        expect({ description: deniedInitial.tools.skill!.description, names: deniedList.metadata.names }).toEqual({
          description: expect.stringContaining("Current agent: work"),
          names: ["research-report"],
        })
        await deniedProcessor.completeRecoveredToolPart({
          toolCallID: "call_list_denied_explicit_skill",
          toolInput: {},
          output: deniedList,
        })
        const allowedExpansion = await resolveTestCapabilityTools({
          ...deniedCommon,
          messages: await Session.messages({ sessionID: deniedSession.id }),
          activeLocalRefs: ["research-report"],
        })
        const allowedList = (await allowedExpansion.tools.skill!.execute!(
          {},
          { toolCallId: "call_list_allowed_expansion", messages: [], abortSignal: new AbortController().signal },
        )) as Parameters<typeof deniedProcessor.completeRecoveredToolPart>[0]["output"] & {
          metadata: { names: string[] }
        }
        expect(allowedList.metadata.names).toEqual(["research-report"])
        await deniedProcessor.completeRecoveredToolPart({
          toolCallID: "call_list_allowed_expansion",
          toolInput: {},
          output: allowedList,
        })
      },
    })
  }, 30_000)
})
