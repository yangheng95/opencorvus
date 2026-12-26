import { expect, test } from "bun:test"
import { Config } from "../../src/config/config"
import { PromptProfileResolver } from "../../src/expert-squad/prompt-profile-resolver"
import { BROWSER_USE_TOOL_IDS } from "../../src/browser-use/protocol"
import { Instance } from "../../src/project/instance"
import { memoryProject } from "../fixture/memory"

test("Advanced browser responsibilities resolve exact native Browser execution grants on their own worker turns", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const config = Config.Info.parse({
        prompt_profile: { active: "advanced" },
      })
      const expectedBrowserTools: string[] = [...BROWSER_USE_TOOL_IDS].sort()
      for (const agentID of [
        "implementation-engineer",
        "test-engineer",
        "interface-integrity-reviewer",
        "visual-reviewer",
        "interface-investigator",
      ]) {
        const { workerCapability: capability } = await PromptProfileResolver.resolveWorkerTurnProjection({
          projectDirectory: project.path,
          config,
          agentID,
        })
        for (const toolID of expectedBrowserTools) {
          expect(capability.builtInToolIDs).toContain(toolID)
        }
        const harness = PromptProfileResolver.workerHarnessGrants({
          taskID: "tsk_browser-grants",
          capability,
          projectedToolIDs: capability.defaultTools.map((entry) => entry.providerName),
          stageToolIDs: [],
        })
        const grantedBrowserTools = harness.grants
          .filter((grant) => grant.ref.kind === "tool" && expectedBrowserTools.includes(grant.ref.local_ref))
          .map(({ ref, access }) => ({ name: ref.local_ref, owner: ref.owner_ref, source: ref.source, access }))
          .sort((a, b) => a.name.localeCompare(b.name))
        expect(grantedBrowserTools).toEqual(
          expectedBrowserTools.map((name) => ({ name, owner: "tool-registry", source: "platform", access: "discover_execute" })),
        )
      }
    },
  })
}, 120_000)
