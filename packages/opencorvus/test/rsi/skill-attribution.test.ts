import { test, expect } from "bun:test"
import { SkillAttribution } from "../../src/rsi/skill-attribution"
import { EffectiveGenome } from "../../src/rsi/effective-genome"
import { FactoryGenomeAssets } from "../../src/rsi/factory-assets"
test("the same skill name binds the complete winning project bundle", () => {
  const tree = (body: string) =>
    new Map([["skills/demo/SKILL.md", "---\nname: demo\ndescription: Example\n---\n" + body]])
  const pin = {
    globalCommit: "g",
    projectCommit: "p",
    modelFamily: "general",
    factoryRevision: FactoryGenomeAssets.revision(),
    projectID: "p",
  }
  const selected = EffectiveGenome.compile(tree("global"), tree("project"), pin).skills.get("demo")
  const expected = EffectiveGenome.compile(new Map(), tree("project"), pin).skills.get("demo")
  expect(selected).toMatchObject({ source: "project", bundleKey: expected!.bundleKey })
})
test("paired contribution reports its exact samples", () => {
  expect(
    SkillAttribution.paired([
      { pair: "a", withSkill: true, withoutSkill: false },
      { pair: "b", withSkill: true, withoutSkill: true },
    ]),
  ).toEqual({ samples: ["a", "b"], delta: 0.5 })
})

import { rsiProject } from "./project"
import { Session } from "../../src/session"
import { Instance } from "../../src/project/instance"
import { Identifier } from "../../src/id/id"
import { Database, sql } from "../../src/storage/db"
import { GenomeRepository } from "../../src/rsi/genome-repo"
import { ensureSessionGenomePin } from "../../src/rsi/session-pin"
import type { Message } from "../../src/session/message"

test("the committed tool receipt is the unique activation-bound load and settles with the exact reply", async () => {
  await using project = await rsiProject("attribution")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectID = Instance.project.id
      const ptr = await GenomeRepository.ensureInitialized({ scope: "project", projectID })
      const { id: sessionID } = await Session.create({ kind: "assistant" })
      ensureSessionGenomePin({ sessionID, projectID, providerID: "openai", modelID: "alias", apiModelID: "gpt-5" })
      const now = Date.now()
      const parentID = Identifier.ascending("message"),
        id = Identifier.ascending("message")
      await Session.updateMessage({
        sessionID,
        id: parentID,
        role: "user",
        author: "user",
        agent: "coding",
        time: { created: now },
        model: { providerID: "openai", modelID: "alias" },
      })
      const assistant = {
        id,
        sessionID,
        role: "assistant" as const,
        author: "agent" as const,
        parentID,
        agent: "coding",
        modelID: "alias",
        providerID: "openai",
        path: { cwd: Instance.directory, root: Instance.worktree },
        cost: 0,
        tokens: { total: 2, input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: now + 1 },
      }
      await Session.updateMessage(assistant)
      const partID = Identifier.ascending("part")
      const tool = {
        id: partID,
        sessionID,
        messageID: id,
        type: "tool",
        tool: "skill",
        callID: "skill_one",
        state: {
          status: "completed",
          input: { name: "demo" },
          title: "Loaded demo",
          output: "Inspect the source",
          metadata: {
            name: "demo",
            genomeBundle: "demo-bundle",
            genomeSource: "project",
            genomeRequirements: ["read"],
          },
          time: { start: now + 2, end: now + 3 },
        },
      } as Message.ToolPart
      await Session.persistCompletedToolResult({ tool })
      await Session.persistCompletedToolResult({ tool })
      await Session.updateMessage({ ...assistant, time: { created: now + 1, completed: now + 4 }, finish: "stop" })
      const loads = Database.use((db) =>
        db.all<{ activation_id: string; bundle_oid: string; request: string }>(
          sql`SELECT u.activation_id,u.bundle_oid,o.request FROM rsi_skill_usage_event u JOIN rsi_operation o ON o.idem=u.occurrence_id WHERE u.session_id=${sessionID}`,
        ),
      )
      expect(loads).toHaveLength(1)
      expect(loads[0]).toMatchObject({ activation_id: ptr.deployment.activationID, bundle_oid: "demo-bundle" })
      expect(JSON.parse(String(loads[0]!.request))).toMatchObject({
        userMessageID: parentID,
        terminalAssistantMessageID: id,
      })
    },
  })
}, 30000)

test("paired removal drops the bundle, its exclusive dependency and matching hook together", () => {
  const global = new Map([
    ["skills/demo/SKILL.md", "---\nname: demo\ndescription: Example\nrequired_tools: [doc_probe]\n---\nRun a probe"],
    ["skills/demo/guide.txt", "Guide"],
    ["micro-tools/doc_probe.json", '{"id":"doc_probe","description":"Inspect"}'],
    ["micro-tools/doc_probe.ts", "return args"],
    [
      "hooks/hooks.json",
      '{"hooks":{"PreToolUse":[{"name":"probe","matcher":"doc_probe","command":"check"},{"name":"read","matcher":"read","command":"check"}]}}',
    ],
    ["prompts/system.txt", "Assistant"],
  ])
  const genome = EffectiveGenome.compile(global, new Map(), {
    globalCommit: "g",
    projectCommit: "factory",
    projectID: null,
    modelFamily: "general",
    factoryRevision: FactoryGenomeAssets.revision(),
  })
  const { tree, bundleOID } = EffectiveGenome.ablate(genome, "demo", "global")
  expect([...tree.keys()]).toEqual(["hooks/hooks.json", "prompts/system.txt"])
  expect(JSON.parse(tree.get("hooks/hooks.json")!).hooks.PreToolUse.map((h: { name: string }) => h.name)).toEqual([
    "read",
  ])
  expect(bundleOID).toBe(genome.skills.get("demo")!.bundleKey)
})
