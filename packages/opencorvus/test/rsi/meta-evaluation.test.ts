import { expect, test } from "bun:test"
import { sealMetaPlan, pairedSuccessors } from "../../src/rsi/meta-evaluation"
import { evolutionPolicy, assertPolicyNarrowing } from "../../src/rsi/operator-policy"
import { DEFAULT_META_POLICY } from "../../src/rsi/factory-assets"
import { prepareCandidate } from "../../src/rsi/generation-basis"

test("the activated meta limits intersect operator modules, evidence and cost", () => {
  const policy = {
    ...DEFAULT_META_POLICY,
    max_cost_micro_usd: 120,
    min_evidence: 4,
    allowed_modules: ["skill", "prompt"] as ("skill" | "prompt")[],
  }
  const limits = evolutionPolicy(
    {
      autoEvolveEnabled: true,
      revision: 1,
      operationLimitMicro: 100,
      minEvidence: 3,
      allowedModules: ["skill", "meta"],
    },
    200,
    policy,
  )
  expect(limits).toEqual({
    maxCost: 100,
    minEvidence: 20,
    allowedModules: ["skill"],
    minProjects: 5,
    allowBuiltinToolEvolution: false,
  })
  expect(() => assertPolicyNarrowing(policy, { ...policy, allowed_modules: ["meta"] }, limits)).toThrow(
    "policy_self_expansion",
  )
  const active = new Map([["meta/policy.json", JSON.stringify({ schema_version: 1, max_cost_micro_usd: 100 })]])
  expect(() =>
    prepareCandidate({
      scope: { scope: "global", projectID: null },
      deployment: { scopeKey: "global", activationID: "a", commitSha: "factory", revision: 1 },
      active,
      global: active,
      search: active,
      modelFamily: "general",
      proposal: {
        kind: "propose",
        origin: "slow_evolve",
        edits: [{ path: "meta/policy.json", content: JSON.stringify({ schema_version: 1, max_cost_micro_usd: 101 }) }],
        searchParent: "factory",
        evidenceRefs: [],
        maxTier: 4,
        targetModules: ["meta"],
        title: "Budget",
        hypothesis: "Raise own cap",
      },
    }),
  ).toThrow("policy_self_expansion")
})
test("two successor generations keep both arms and the independent holdout sealed", async () => {
  const identity = {
    projectID: null,
    treeOID: "old",
    factoryRevision: "rev",
    globalCommit: "g",
    projectCommit: "factory",
    modelID: "alias",
    apiModelID: "wire",
    modelFamily: "openai",
  }
  const input = {
    operationID: "op",
    metaBase: identity,
    metaCandidate: { ...identity, treeOID: "new" },
    sealedTrainingFamilyIDs: ["development"],
    sealedEvaluationFamilyIDs: ["private"],
    perArmCostMicroUsd: 99,
    allowedModules: ["skill" as const],
  }
  const plan = sealMetaPlan(input)
  const pairs: unknown[] = []
  expect(
    await pairedSuccessors(
      plan,
      { base: "M0", candidate: "M1" },
      async (_, parent, depth) => parent + (depth === 1 ? "C" : "D"),
      async (pair) => {
        pairs.push(pair)
        return true
      },
    ),
  ).toBe("passed")
  expect(pairs).toEqual([
    { base: "M0C", candidate: "M1C" },
    { base: "M0CD", candidate: "M1CD" },
  ])
  const proposals: string[] = []
  const compared: string[][] = []
  expect(
    await pairedSuccessors(
      plan,
      { base: "M0", candidate: "M1" },
      async (arm, parent, depth) => {
        proposals.push(arm + depth)
        return arm === "base" && depth === 1 ? null : parent + depth
      },
      async (pair) => {
        compared.push([pair.base, pair.candidate])
        return true
      },
    ),
  ).toBe("insufficient")
  expect(proposals).toEqual(["base1", "candidate1", "base2", "candidate2"])
  expect(compared).toEqual([
    ["M0", "M11"],
    ["M02", "M112"],
  ])
  expect(() => sealMetaPlan({ ...input, sealedEvaluationFamilyIDs: ["development"] })).toThrow("holdout_family_exposed")
  expect(() => sealMetaPlan({ ...input, metaCandidate: { ...identity, apiModelID: "other" } })).toThrow(
    "model_identity_mismatch",
  )
})
