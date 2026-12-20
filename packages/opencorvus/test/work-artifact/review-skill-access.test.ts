import { afterEach, expect, test } from "bun:test"
import { PrimaryAssistantRegistry } from "../../src/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "../../src/agent/session-agent-runtime"
import { AgentToolPool } from "../../src/agent/tool-pool-contract"
import { CapabilityRules } from "../../src/capability/rules"
import { Config } from "../../src/config/config"
import { ConversationCapability } from "../../src/conversation/capability"
import { Identifier } from "../../src/id/id"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { visibleExecutionToolIDs } from "../../src/tool/execution-surface"
import { SkillTool } from "../../src/tool/skill"
import { Tool } from "../../src/tool/tool"
import {
  WORK_ARTIFACT_PARENT_ONLY_TOOL_IDS,
  WORK_ARTIFACT_SKILL_REQUIRED_TOOL_IDS,
} from "../../src/work-artifact/profile-registry"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test.each(["parent", "review"] as const)(
  "%s Work loads the shared artifact Skill and security reference",
  async (role) => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const config = await Config.get()
        const native = await PrimaryAssistantRegistry.get("work", { config })
        const permission = CapabilityRules.merge(
          native.permission,
          role === "review"
            ? WORK_ARTIFACT_PARENT_ONLY_TOOL_IDS.map((permission) => ({
                permission,
                pattern: "*",
                action: "deny" as const,
              }))
            : [],
        )
        const runtime = sessionRuntimeFromNativeAgent({ ...native, permission })
        const toolIDs = visibleExecutionToolIDs({
          toolIDs: [...AgentToolPool.visibleToolIDs(runtime.tools)],
          permission,
        })
        const surface = await ConversationCapability.resolveSkillSurface({
          agentID: "work",
          config,
          runtime,
          availableToolNames: toolIDs,
          scope: "session",
        })
        expect(
          surface.skills.map(({ name, enabled, skill }) => ({ name, enabled, required: skill.required_tools })),
        ).toEqual(
          expect.arrayContaining([
            { name: "work-artifacts", enabled: true, required: [...WORK_ARTIFACT_SKILL_REQUIRED_TOOL_IDS] },
            { name: "design-taste-frontend", enabled: true, required: [] },
            { name: "web-artifacts-builder", enabled: true, required: [] },
            { name: "research-report", enabled: true, required: ["websearch", "webfetch"] },
          ]),
        )
        const session = await Session.create({ kind: "assistant", title: `${role} artifact review` })
        const context: Tool.Context = {
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          agent: "work",
          abort: new AbortController().signal,
          messages: [],
          executionSurface: Tool.executionSurface(toolIDs, permission),
          metadata() {},
        }
        const loader = await SkillTool.init({ agentID: "work", config, skillSurface: surface })
        const loaded = await loader.execute({ name: "work-artifacts" }, context)
        expect(loaded.metadata).toMatchObject({
          name: "work-artifacts",
          names: ["work-artifacts"],
          agent: "work",
          scope: "session",
        })
        const security = await loader.execute(
          { name: "work-artifacts", file: "references/security.md", offset: 1, limit: 5 },
          context,
        )
        expect(security.metadata).toMatchObject({
          name: "work-artifacts",
          file: "references/security.md",
          offset: 1,
          lines: 5,
        })
        expect(security.metadata.totalLines).toBeGreaterThanOrEqual(5)
        const document = await loader.execute(
          { name: "work-artifacts", file: "references/office-document.md" },
          context,
        )
        expect(document.metadata).toMatchObject({
          name: "work-artifacts",
          file: "references/office-document.md",
          agent: "work",
          scope: "session",
        })
        expect(document.output).toContain("# Qualified office.document@1 profile")
        expect(document.output).toContain(
          "`column_widths_twips` (1–31680 native twips, 1440/inch) so headers never split mid-word.",
        )
        expect(
          WORK_ARTIFACT_PARENT_ONLY_TOOL_IDS.map((id) => CapabilityRules.evaluate(id, "*", permission).action),
        ).toEqual(WORK_ARTIFACT_PARENT_ONLY_TOOL_IDS.map(() => (role === "review" ? "deny" : "allow")))
      },
    })
  },
  30_000,
)

test("an explicitly requested Work artifact Skill reports its missing inspection prerequisite", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const config = await Config.get()
      const native = await PrimaryAssistantRegistry.get("work", { config })
      const runtime = sessionRuntimeFromNativeAgent({
        ...native,
        permission: CapabilityRules.merge(native.permission, [
          { permission: "work_artifact_inspect", pattern: "*", action: "deny" },
        ]),
      })
      const surface = await ConversationCapability.resolveSkillSurface({
        agentID: "work",
        config,
        runtime,
        explicitSkillNames: ["work-artifacts"],
        scope: "session",
      })
      expect(surface.skills.map(({ name, enabled, reason }) => ({ name, enabled, reason }))).toEqual(
        expect.arrayContaining([
          { name: "work-artifacts", enabled: false, reason: "missing_required_tool" },
          { name: "design-taste-frontend", enabled: true, reason: undefined },
          { name: "web-artifacts-builder", enabled: true, reason: undefined },
          { name: "research-report", enabled: true, reason: undefined },
        ]),
      )
    },
  })
}, 30_000)
