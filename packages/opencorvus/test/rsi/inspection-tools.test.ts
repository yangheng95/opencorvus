import { expect, test } from "bun:test"
import { inspectionSnapshot, inspectionTools } from "../../src/rsi/inspection-tools"
import { RequestBudget } from "../../src/session/request-budget"

const options = { toolCallId: "inspection", messages: [], context: {} }
const path = "skills/report/SKILL.md"
function fixture(text = "Review findings") {
  const searchParent = new Map([
    [path, "prior\nversion"],
    ["prompts/tools/bash.txt", "built-in"],
    ["meta/policy.json", "{}"],
  ])
  const item = {
    projectID: "one",
    sessionID: "s",
    id: "development",
    occurrenceID: "run",
    kind: "repeat_execution",
    fingerprint: "repeat",
    turns: [{ text }],
    parts: [],
  }
  const snapshot = inspectionSnapshot({
    scope: "project",
    projectID: "one",
    searchParent,
    allowedModules: ["skill", "prompt"],
    allowBuiltinToolEvolution: false,
    deployed: {
      files: new Map([
        [path, "active"],
        ["prompts/system.txt", "base"],
      ]),
      sources: new Map([
        [path, "project"],
        ["prompts/system.txt", "factory"],
      ]),
    },
    evidence: [item, { ...item, projectID: "two", id: "outside" }],
  })
  searchParent.set(path, "new head")
  item.turns[0]!.text = "changed"
  return inspectionTools(snapshot)
}

test("parallel reads consume one shared quota and preserve scope, revision and view identity", async () => {
  const tools = fixture()
  const results = await Promise.all([
    tools.list_genome_assets.execute!({ view: "search_parent" }, options),
    tools.read_genome_asset.execute!({ ref: "search_parent:" + path, startLine: 2 }, options),
    tools.read_genome_asset.execute!({ ref: "deployed_effective:" + path }, options),
    tools.inspect_evidence.execute!({ refs: ["run"] }, options),
  ])
  expect(results[0]).toEqual({ items: [{ ref: "search_parent:" + path, path, kind: "skill" }], nextCursor: null })
  expect(results[1]).toMatchObject({ lines: ["version"] })
  expect(results[2]).toMatchObject({ lines: ["active"] })
  expect(results[3]).toMatchObject([{ turns: [{ text: "Review findings" }] }])
  await expect(tools.inspect_evidence.execute!({ refs: ["run"] }, options)).rejects.toMatchObject({
    code: "replay_step_limit",
  })
})

test("out-of-scope evidence and protected assets return typed denials", async () => {
  const tools = fixture()
  await expect(tools.inspect_evidence.execute!({ refs: ["outside"] }, options)).rejects.toMatchObject({
    code: "insufficient_evidence",
  })
  for (const ref of [
    "search_parent:prompts/tools/bash.txt",
    "search_parent:meta/policy.json",
    "deployed_effective:prompts/system.txt",
  ])
    await expect(tools.read_genome_asset.execute!({ ref }, options)).rejects.toMatchObject({
      code: "module_scope_exceeded",
    })
})

test("single and cumulative token budgets charge the complete returned objects", async () => {
  const inspect = (text: string) => {
    const tools = fixture(text)
    return () => tools.inspect_evidence.execute!({ refs: ["development"] }, options)
  }
  const read = inspect("x".repeat(5400))
  const [first, second] = await Promise.all([read(), read()])
  for (const value of [first, second]) expect(RequestBudget.estimateJsonValueTokens(value)).toBeWithin(1334, 1500)
  await expect(read()).rejects.toMatchObject({ code: "prefix_budget_exceeded" })
  await expect(inspect("界".repeat(3000))()).rejects.toMatchObject({ code: "prefix_budget_exceeded" })
})
