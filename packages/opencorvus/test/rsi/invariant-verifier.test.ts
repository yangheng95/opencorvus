import { expect, test } from "bun:test"
import { manualAssetEdits, prepareCandidate, type GenomeEdit } from "../../src/rsi/generation-basis"
import { InvariantVerifier } from "../../src/rsi/invariant-verifier"
import { EffectiveGenome } from "../../src/rsi/effective-genome"
import { FactoryGenomeAssets } from "../../src/rsi/factory-assets"

function prepare(active: Map<string, string>, edits: GenomeEdit[]) {
  return prepareCandidate({
    active,
    search: active,
    global: new Map(),
    modelFamily: "general",
    scope: { scope: "global", projectID: null },
    deployment: { scopeKey: "global", activationID: "g", commitSha: "factory", revision: 1 },
    proposal: {
      kind: "propose",
      origin: "manual",
      edits,
      searchParent: "factory",
      evidenceRefs: [],
      maxTier: 4,
      targetModules: ["micro_tool", "skill", "hook", "prompt"],
      title: "Test",
      hypothesis: "Tool contract",
    },
  })
}
const tool = (readonly: boolean) => JSON.stringify({ id: "inspect_doc", description: "Inspect document", readonly })
const initial = new Map([
  ["micro-tools/inspect_doc.json", tool(false)],
  ["micro-tools/inspect_doc.ts", "return args"],
])
const skill = {
  path: "skills/audit/SKILL.md",
  content: "---\nname: audit\ndescription: Audit\nrequired_tools: [inspect_doc]\n---\nInspect",
}
test("a candidate skill resolves a newly declared micro-tool", () => {
  const result = prepare(new Map(), [...Array.from(initial, ([path, content]) => ({ path, content })), skill])
  const g = EffectiveGenome.compile(result.tree, new Map(), {
    projectID: null,
    globalCommit: "factory",
    projectCommit: "factory",
    modelFamily: "general",
    factoryRevision: FactoryGenomeAssets.revision(),
  })
  expect(g.dependencies).toContainEqual({ from: "skills/audit", to: "inspect_doc", tier: 1 })
})
test("risk includes the removed capability and excludes untouched tools", () => {
  expect(prepare(initial, [{ path: "micro-tools/inspect_doc.json", content: tool(true) }]).changes.effectiveTier).toBe(
    4,
  )
  expect(
    prepare(initial, [{ ...skill, content: skill.content.replace("inspect_doc", "read") }]).changes.effectiveTier,
  ).toBe(1)
})
for (const [matcher, count, code] of [
  ["inspect_doc", 1, "hook_target_unresolved"],
  ["missing_*", 1, "hook_matcher_empty"],
  ["read", 2, "duplicate_hook_identity"],
] as const) {
  test(code, () => {
    const content = JSON.stringify({
      hooks: { PreToolUse: Array(count).fill({ matcher, name: "audit", command: "check" }) },
    })
    const before = new Map(initial).set("hooks/hooks.json", content)
    let error
    try {
      prepare(
        before,
        Array.from(initial.keys(), (path) => ({ path, content: null })),
      )
    } catch (e) {
      error = e
    }
    expect(error).toMatchObject({ status: 422, code })
  })
}
test("long duplicated instructions and oversized final prefixes report typed errors", () => {
  const block = "Check the result. ".repeat(200)
  let code
  try {
    InvariantVerifier.checkInstructions(new Map(), new Map([["prompts/system.txt", block + "\n\n" + block]]))
  } catch (e) {
    code = (e as Error & { code: string }).code
  }
  expect(code).toBe("duplicate_instruction_block")
  const sample = { systemTokens: 950, toolSchemaTokens: 50, totalPrefixTokens: 1000, usableContextTokens: 8000 }
  expect(() => InvariantVerifier.prefix([sample], [{ ...sample, totalPrefixTokens: 1031 }], 1)).toThrow(
    "prefix_budget_exceeded",
  )
})

test("manual micro-tool creation supplies one complete compiled asset", () => {
  const edits = manualAssetEdits({
    path: "micro-tools/inspect_doc.json",
    content: tool(true),
    microToolSource: "return args",
  })
  const result = prepare(new Map(), edits)
  expect(result.changes.logicalAssetCount).toBe(1)
  expect(result.tree.get("micro-tools/inspect_doc.ts")).toBe("return args")
  expect(() => manualAssetEdits({ ...skill, microToolSource: "return args" })).toThrow("invalid_request")
})

test("the reviewer sees the enforced schema when just the implementation changes", () => {
  const spec = {
    id: "inspect_doc",
    description: "Inspect document",
    readonly: true,
    parameters: { type: "object", properties: { n: { type: "integer" } }, required: ["n"] },
  }
  const tree = new Map([
    ["micro-tools/inspect_doc.json", JSON.stringify(spec)],
    ["micro-tools/inspect_doc.ts", "return args.n*2"],
  ])
  const inspected = prepare(tree, [{ path: "micro-tools/inspect_doc.ts", content: "return args.n+args.n" }]).inspection
  expect(inspected.microTools).toMatchObject([
    { id: spec.id, before: { spec, code: "return args.n*2" }, after: { spec, code: "return args.n+args.n" } },
  ])
})
test("removing an override exposes the actual inherited source to review", () => {
  const key = "prompts/tools/bash.txt"
  const inspected = prepare(new Map([[key, "Check the saved artifact."]]), [{ path: key, content: null }]).inspection
  expect(inspected.layers).toEqual([{ key, before: "global", after: "factory" }])
  expect(inspected.effectiveDiff).toContain(FactoryGenomeAssets.get(key)!.split("\n")[0]!)
})

test("built-in system tool prompts require explicit operator opt-in while allowing non-tool prompts", () => {
  expect(() =>
    prepare(new Map(), [{ path: "prompts/tools/bash.txt", content: "Override bash guidance." }]),
  ).toThrow("builtin_tool_evolution_disabled")
  expect(() =>
    prepare(new Map(), [{ path: "overrides/models/openai/prompts/tools/read.txt", content: "Override read guidance." }]),
  ).toThrow("builtin_tool_evolution_disabled")
  expect(FactoryGenomeAssets.isBuiltinToolPromptPath("prompts/tools/bash.txt")).toBe(true)
  expect(FactoryGenomeAssets.isBuiltinToolPromptPath("overrides/models/claude/prompts/tools/edit.txt")).toBe(true)
  expect(FactoryGenomeAssets.isBuiltinToolPromptPath("prompts/tools/process.txt")).toBe(true)
  expect(FactoryGenomeAssets.isBuiltinToolPromptPath("prompts/modes/coding.txt")).toBe(false)
  expect(FactoryGenomeAssets.isBuiltinToolPromptPath("prompts/tools/custom_readonly_inspector.txt")).toBe(false)
})
