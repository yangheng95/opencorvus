import { expect, test } from "bun:test"
import { EffectiveGenome } from "../../src/rsi/effective-genome"
import { FactoryGenomeAssets } from "../../src/rsi/factory-assets"

const pin = {
  projectID: "p",
  globalCommit: "factory",
  projectCommit: "factory",
  modelFamily: "openai",
  factoryRevision: FactoryGenomeAssets.revision(),
}
test("project policy inherits the two-asset global ceiling and model slice", () => {
  const g = EffectiveGenome.compile(
    new Map([
      ["meta/policy.json", '{"schema_version":1,"max_changed_assets_per_cycle":2}'],
      ["overrides/models/openai/prompts/system.txt", "slice"],
    ]),
    new Map([["meta/policy.json", '{"schema_version":1,"skill_prune_unused_days":10}']]),
    pin,
  )
  expect(g.policy).toMatchObject({ max_changed_assets_per_cycle: 2, skill_prune_unused_days: 10 })
  expect(g.files.get("prompts/system.txt")).toBe("slice")
  expect(g.policySources.get("max_changed_assets_per_cycle")).toBe("global")
})
test("a corrupt policy has an explicit contract error", () => {
  expect(() => EffectiveGenome.compile(new Map([["meta/policy.json", "{"]]), new Map(), pin)).toThrow(
    "invalid_meta_policy",
  )
})
test("higher layer replaces a complete skill and its matching hook", () => {
  const prompt = "---\nname: audit\ndescription: Audit\n---\nReview"
  const hook = (command: string) =>
    JSON.stringify({ hooks: { PreToolUse: [{ name: "same", matcher: "read", command }] } })
  const g = EffectiveGenome.compile(
    new Map([
      ["skills/audit/SKILL.md", prompt],
      ["skills/audit/other.md", "old"],
      ["hooks/hooks.json", hook("one")],
    ]),
    new Map([
      ["skills/audit/SKILL.md", prompt],
      ["hooks/hooks.json", hook("two")],
    ]),
    pin,
  )
  expect(g.skills.get("audit")).toMatchObject({ source: "project", supportingFiles: {} })
  expect(g.hooks.map((h) => h.entry.command)).toEqual(["two"])
})
