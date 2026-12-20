import { evidenceProjection } from "../../src/rsi/evidence-projection"
import { afterAll, expect, spyOn, test } from "bun:test"
import { ProjectTable } from "../../src/project/project.sql"
import { SessionTable } from "../../src/session/session.sql"
import { Database, sql } from "../../src/storage/db"
import { runtimeProfileID } from "../../src/snapshot/materialize"
import { EffectiveGenome } from "../../src/rsi/effective-genome"
import { EvalBank } from "../../src/rsi/eval-bank"
import { EvaluationPlan, verifierRevision, type FrozenPlan } from "../../src/rsi/evaluation-plan"
import { RsiEvaluator } from "../../src/rsi/evaluator"
import { RsiEvolutionEngine } from "../../src/rsi/evolution-engine"
import { FrictionCollector } from "../../src/rsi/friction-collector"
import { GatewayRsiDaemon as Daemon } from "../../src/rsi/gateway-daemon"
import { automaticProjectBenefit, generalization, lowerBound, projectBenefit } from "../../src/rsi/generalization"
import { GenomeRepository as Repo, createGitCommitPlumbing } from "../../src/rsi/genome-repo"
import { assessAutoEvolutionTrigger } from "../../src/rsi/learning-queue"
import { evaluateMeta } from "../../src/rsi/meta-evaluation"
import { BadCandidateRegressionSuite } from "../../src/rsi/meta-regression-suite"
import { RsiOperationStore as Store, withRsiLease } from "../../src/rsi/operation-store"
import { evolutionPolicy } from "../../src/rsi/operator-policy"
import { QualityDiversity, ucbScore } from "../../src/rsi/quality-diversity"
import { ReplayHarness } from "../../src/rsi/replay-harness"
import { recordReplayPrefixes } from "./project"
import { RsiActivationTable, RsiFrictionEventTable, RsiOperationTable as Ops } from "../../src/rsi/rsi.sql"
import { RsiRuntimeCurator } from "../../src/rsi/runtime-curator"
import { RsiRuntimeHealth as Health } from "../../src/rsi/runtime-health"
import { SkillAttribution, wilsonLowerBound } from "../../src/rsi/skill-attribution"
import { SkillCrystallizer } from "../../src/rsi/skill-crystallizer"
import { GenomeTreeCache } from "../../src/rsi/tree-cache"
import { resetMemoryDatabase } from "../fixture/memory"

const hour = 3_600_000
const globalScope = { scope: "global", projectID: null } as const
const projectID = "algorithm"
const scope = { scope: "project", projectID } as const
const key = "project:" + projectID
const prefixes = [{ totalPrefixTokens: 1000, usableContextTokens: 8000, systemTokens: 900, toolSchemaTokens: 100 }]

async function reset() {
  await Daemon.stop()
  await resetMemoryDatabase()
  Repo.clearCaches()
}
async function setupProject() {
  await reset()
  Store.start()
  Database.immediateTransaction((db) => {
    db.insert(ProjectTable).values({ id: projectID, worktree: process.cwd(), sandboxes: [] }).run()
  })
}
afterAll(reset)

function operation(id: string, scope_key: string, kind: string, state: string, at = 1) {
  return {
    id,
    scope_key,
    correlation_id: id,
    idem: id,
    kind,
    request: {},
    state,
    phase: state,
    due_ms: at,
    created_ms: at,
    updated_ms: at,
  }
}

function members(hot = 40, holdout = 30) {
  return Array.from({ length: hot + holdout }, (_, i) => ({
    familyID: "f" + i,
    bucket: i < hot ? ("hot" as const) : ("anchor_holdout" as const),
    base: 3,
    candidate: 3,
    repeats: 3,
    baseCost: 100,
    candidateCost: 100,
  }))
}

async function publication(rows: ReturnType<typeof members>) {
  await setupProject()
  const { deployment } = await Repo.ensureInitialized(scope)
  const model = { modelProviderID: "local", modelID: "catalog", apiModelID: "wire", priceRevision: "fixed" }
  const change = { kind: "hook", key: "hooks/hooks.json", action: "modified", bytesDelta: 1 } as const
  const operationID = crypto.randomUUID()
  const plan: FrozenPlan = {
    ...model,
    id: crypto.randomUUID(),
    operationID,
    purpose: "publication",
    baseTreeOID: "gen1",
    candidateTreeOID: "candidate",
    verifierRevision,
    runtimeProfileID: runtimeProfileID(),
    randomizationSeed: "paired",
    capsuleRevisionIDs: rows.map((r) => r.familyID),
    stepLimits: { regular: 20, long: 40 },
    deadlineMs: Date.now() + 60_000,
    costCapMicroUsd: 1000000,
    basis: {
      ...model,
      operationID,
      correlationID: operationID,
      scope,
      deploymentBase: deployment,
      globalBase: Repo.getPointerSync("global")!.deployment,
      projectBase: deployment,
      searchParent: "factory",
      gitParent: null,
      factoryRevision: GenomeTreeCache.factoryRevision(),
      modelFamily: "claude",
      configRevision: "config",
      operatorPolicyRevision: 1,
      limits: evolutionPolicy(
        { revision: 1, autoEvolveEnabled: false },
        1000000,
        EffectiveGenome.resolveMetaPolicy(scope),
      ),
      candidateTreeOID: "candidate",
      deploymentChangedAssets: [change],
      searchChangedAssets: [change],
      effectiveChangedAssets: [change],
      effectiveTier: 2,
      effectiveModules: ["hook"],
      logicalAssetCount: 1,
      netBytesDelta: 1,
    },
  }
  Database.immediateTransaction((db) => {
    for (const { familyID, bucket } of rows) {
      const spec = {
        scopeKey: key,
        familyID,
        modelFamily: plan.basis.modelFamily,
        evidenceProjection,
        sourceOccurrenceIDs: ["turn-" + familyID],
        workspace: { projectID, runtimeProfileID: plan.runtimeProfileID },
        agentID: "coding",
        turns: [{ text: "Review" }],
      }
      db.run(sql`INSERT INTO rsi_family VALUES(${familyID},${bucket})`)
      db.run(sql`INSERT INTO rsi_capsule_revision VALUES(${familyID},${key},${familyID},1,
        ${JSON.stringify(spec)},'{"kind":"workspace"}','eligible',${Date.now() + 24 * hour})`)
    }
  })
  return plan
}

function measure(db: Database.TxOrDb, source: FrozenPlan, rows: ReturnType<typeof members>, commit: string) {
  const plan = structuredClone(source)
  plan.id = crypto.randomUUID()
  plan.operationID = plan.basis.operationID = crypto.randomUUID()
  plan.candidateTreeOID = plan.basis.candidateTreeOID = commit
  db.insert(Ops)
    .values({
      ...operation(plan.operationID, key, "evolve", "activated"),
      commit_sha: commit,
      basis: { ...plan.basis },
      result: { evaluation: { critic: "approved" } },
    })
    .run()
  EvaluationPlan.seal(
    db,
    plan,
    plan.capsuleRevisionIDs.map((id) => EvalBank.read(db, id)),
  )
  for (const row of rows) {
    db.run(sql`UPDATE rsi_capsule_run SET ended_ms=1,
      state=CASE WHEN rep <= (CASE arm WHEN 'base' THEN ${row.base} ELSE ${row.candidate} END) THEN 'pass' ELSE 'fail' END,
      evidence_ref=json_object('executionSessionID',id,'verificationRef','checker','finalWorkspaceTreeOID','workspace',
        'prefixes',json(${JSON.stringify(prefixes)})) WHERE plan_id=${plan.id} AND pair_id=${row.familyID}`)
  }
  db.run(sql`INSERT INTO rsi_budget_reservation(call_id,op_id,run_id,step_key,attempt,day,cap_micro,quote,state,created_ms,updated_ms)
    SELECT id,${plan.operationID},id,id,1,'2026-12-19',10,'{}','settled',1,1 FROM rsi_capsule_run WHERE plan_id=${plan.id}`)
  db.run(sql`INSERT INTO provider_usage_event(id,occurred_at,provider_id,model_id,purpose,input_tokens,output_tokens,reasoning_tokens,
    cache_read_tokens,cache_write_tokens,total_tokens,cost_usd,billing_status)
    SELECT id,1,'local','catalog','session',1,1,0,0,0,2,0.000002,'priced' FROM rsi_capsule_run WHERE plan_id=${plan.id}`)
  db.run(sql`INSERT INTO rsi_usage_link SELECT id,id,2 FROM rsi_capsule_run WHERE plan_id=${plan.id}`)
  const outcome = EvaluationPlan.outcome(db, plan)
  db.run(sql`UPDATE rsi_evaluation_plan SET state=${outcome} WHERE id=${plan.id}`)
  return { plan, outcome }
}

test("crystallization advertises authorized decisions and optional exact tool dependencies", () => {
  const skills = SkillCrystallizer.decisionContract(["skill"])
  expect(skills.oneOf).toMatchObject([
    { properties: { action: { const: "noop" } } },
    {
      properties: {
        action: { enum: ["create", "refine"] },
        requiredTools: { type: "array", items: { type: "string", minLength: 1 }, maxItems: 8 },
      },
      required: ["action", "skillName", "description", "triggerSignature", "markdownBody", "hypothesis"],
    },
  ])
  expect(SkillCrystallizer.decisionContract(["micro_tool"]).oneOf).toMatchObject([
    { properties: { action: { const: "noop" } } },
    { properties: { action: { const: "crystallize_micro_tool" } } },
  ])
})

test("A1 six holdout fixes qualify with four unsolved families, one lost family regresses", async () => {
  const rows = members().map((m, i) => ({ ...m, base: i < 60 ? 3 : 0, candidate: i < 66 ? 3 : 0 }))
  const source = await publication(rows)
  Database.immediateTransaction((db) => {
    const { plan, outcome } = measure(db, source, rows, "improved")
    expect(outcome).toBe("passed")
    const families = new Set(plan.capsuleRevisionIDs)
    expect(RsiEvaluator.qualifiedFamilies(db, plan.operationID, plan.id, plan.basis)).toEqual(families)
    expect(projectBenefit(rows, families, plan.candidateTreeOID)).toBe("quality")
    expect(automaticProjectBenefit(db, plan.id, families)).toBe(true)
    rows[40]!.candidate = 0
    expect(measure(db, source, rows, "regression").outcome).toBe("regressed")
    expect(projectBenefit(rows, families)).toBe("insufficient")
    rows[40]!.candidate = 2
    expect(measure(db, source, rows, "mixed").outcome).toBe("flaky")
    expect(projectBenefit(rows, families)).toBe("insufficient")
  })
})

test("A2 calibration compares ten runs within the exact baseline and environment", async () => {
  const rows = members(1, 1)
  const source = await publication(rows)
  Database.immediateTransaction((db) => {
    const failed = rows.map((r) => ({ ...r, base: 0, candidate: 0 }))
    expect(measure(db, source, failed, "old").outcome).toBe("passed")
    const current = { ...source, baseTreeOID: "gen2" }
    for (const field of ["modelProviderID", "modelID", "apiModelID", "runtimeProfileID", "verifierRevision"]) {
      const historical = measure(db, source, failed, field).plan
      db.run(sql`UPDATE rsi_evaluation_plan SET frozen=json_set(frozen,'$.baseTreeOID','gen2',${"$." + field},'old')
        WHERE id=${historical.id}`)
    }
    expect(measure(db, current, rows, "fixed").outcome).toBe("passed")
    expect(EvalBank.read(db, "f0").state).toBe("eligible")
    expect(measure(db, current, failed, "unstable").outcome).toBe("flaky")
    expect(EvalBank.read(db, "f0").state).toBe("quarantined")
  })
})

test("A3 efficiency and quality each enforce their own holdout cost per success", () => {
  const rows = members()
  const families = new Set(rows.map((r) => r.familyID))
  const costs = (cost: number) => rows.map((r) => ({ ...r, candidateCost: r.bucket === "hot" ? 10 : cost }))
  expect(projectBenefit(costs(105), families)).toBe("insufficient")
  expect(projectBenefit(costs(90), families)).toBe("efficiency")
  const fixes = (cost: number) => costs(cost).map((r, i) => ({ ...r, base: i >= 60 ? 0 : 3 }))
  expect(projectBenefit(fixes(160), families)).toBe("insufficient")
  expect(projectBenefit(fixes(150), families)).toBe("quality")
  expect(
    projectBenefit(
      rows.map((r) => ({ ...r, base: 0, candidate: 0 })),
      families,
    ),
  ).toBe("insufficient")
})

test("A3 unseen projects must improve on average and each preserve quality", () => {
  const evaluate = (a: number, b: number) =>
    generalization(
      Array.from({ length: 50 }, (_, i) => ({
        projectID: "p" + Math.floor(i / 10),
        occurrenceID: "o" + i,
        familyID: "f" + (i % 5),
        bundleOID: "tree",
        authorized: true,
        training: i < 30,
        gain: i < 30 ? 0.8 : i < 40 ? a : b,
      })),
      "tree",
    )
  const mixed = evaluate(-0.1, 0.6)
  expect(mixed.gain).toBeGreaterThan(0)
  expect(mixed.lower99).toBeGreaterThan(0)
  expect(mixed.holdoutGain).toBeCloseTo(0.25)
  expect(mixed.qualified).toBe(false)
  expect(evaluate(0, 0)).toMatchObject({ qualified: false, holdoutGain: 0 })
  expect(evaluate(0, 0.5)).toMatchObject({ qualified: true, holdoutGain: 0.25 })
  expect(evaluate(0.25, 0.5)).toMatchObject({ qualified: true, holdoutGain: 0.375 })
})

test("A3 reproducible two-level bootstrap separates bundles and guards empty strata", () => {
  const groups = [
    [0.12, 0.55, 0.76],
    [0.07, 0.27, 0.31],
    [0.21, 0.45, 0.68],
    [0.02, 0.56, 0.72],
  ]
  const bounds = () => ["tree-A", "tree-B"].map((id) => lowerBound(groups, 99, id))
  const first = bounds()
  expect(bounds()).toEqual(first)
  expect(new Set(first).size).toBe(2)
  expect([lowerBound([], 95, "tree"), lowerBound([[]], 99, "tree")]).toEqual([0, 0])
})

test("A4 matching environments, cold ties and scoped operation visits govern parent selection", async () => {
  const rows = members(10, 10)
  const source = await publication(rows)
  Database.immediateTransaction((db) => {
    const env = {
      runtimeProfileID: source.runtimeProfileID,
      verifierRevision,
      factoryRevision: source.basis.factoryRevision,
    }
    const parent = (cycle: number) => QualityDiversity.parent(db, key, "claude", cycle, "deployed", env)
    expect(parent(0)).toBe("deployed")
    for (const commit of ["aaa", "bbb", "ccc", "ddd"]) {
      const plan = structuredClone(source)
      if (commit === "aaa") plan.verifierRevision = "obsolete"
      if (commit === "bbb") plan.runtimeProfileID = "obsolete"
      const measured = measure(db, source, rows, commit).plan
      db.run(sql`UPDATE rsi_evaluation_plan SET frozen=json_set(frozen,'$.runtimeProfileID',${plan.runtimeProfileID},
        '$.verifierRevision',${plan.verifierRevision},'$.basis.configRevision',${commit}) WHERE id=${measured.id}`)
    }
    expect([parent(0), parent(1), parent(2)]).toEqual(["ccc", "ddd", "ccc"])
    expect(QualityDiversity.parent(db, key, "claude", 0, "deployed", { modelID: "new" })).toBe("aaa")
    // A second comparison gives ccc a better gain and cost ratio. It still gets only one exploration count.
    const harder = rows.map((r, i) => ({ ...r, base: i < 6 ? 0 : 3 }))
    expect(measure(db, { ...source, baseTreeOID: "other-baseline" }, harder, "ccc").outcome).toBe("passed")
    expect(parent(1)).toBe("ccc")
    for (let i = 0; i < 12; i++) {
      db.insert(Ops)
        .values({
          ...operation("visit-" + i, key, "evolve", "rejected"),
          basis: { searchParent: "ccc" },
        })
        .run()
      db.insert(Ops)
        .values({
          ...operation("other-" + i, "global", "evolve", "rejected"),
          basis: { searchParent: "ddd" },
        })
        .run()
    }
    expect(ucbScore(0.8, 0, 12)).toBeCloseTo(0.8 + Math.sqrt(2 * Math.log(14)), 12)
    expect(ucbScore(0.8, 0, 12)).toBeGreaterThan(ucbScore(1, 12, 12))
    expect([parent(0), parent(1)]).toEqual(["ddd", "ddd"])
  })
})

async function activate(tree: Map<string, string>) {
  await reset()
  Store.start()
  const ptr = await Repo.ensureInitialized(globalScope)
  const sha = createGitCommitPlumbing({
    repoDir: ptr.repoPath,
    tree,
    parentCommits: [],
    message: "Measured deployment",
  })
  const id = crypto.randomUUID()
  Database.immediateTransaction((db) => {
    db.insert(Ops)
      .values({ ...operation(id, "global", "import", "activated"), commit_sha: sha })
      .run()
    db.insert(RsiActivationTable)
      .values({
        id,
        scope_key: "global",
        commit_sha: sha,
        prior_id: ptr.deployment.activationID,
        recovery_id: ptr.deployment.activationID,
      })
      .run()
  })
  const active = await Daemon.submit(
    "rollback",
    {
      ...globalScope,
      expected: ptr.deployment,
      idempotencyKey: "install",
      targetActivationID: id,
      reason: "Load history",
    },
    true,
  )
  expect(active).toMatchObject({ state: "activated", candidateCommit: sha })
  return Repo.getPointerSync("global")!.deployment
}

test("A5 guidance receipts, causal sample size and Wilson confidence determine skill lifecycle", async () => {
  const tree = new Map([
    ["meta/policy.json", JSON.stringify({ schema_version: 1, skill_promotion_min_invocations: 1 })],
  ])
  for (const name of ["guide", "trim"])
    tree.set(
      "skills/" + name + "/SKILL.md",
      "---\nname: " + name + "\ndescription: Review\nrequired_tools: []\n---\nReview findings.",
    )
  tree.set("skills/trim/report.md", "Report format")
  const active = await activate(tree)
  const item = (name: string) => SkillCrystallizer.listSkills().find((s) => s.skillName === name)!
  const guide = item("guide")
  function associate(i: number) {
    const id = "occurrence-" + i
    const load = "load-" + i
    const part = (seq: number, part: string, tool: string) => ({
      seq,
      part,
      tool,
      ok: true,
      target: "report",
      result: "ok",
    })
    return Database.immediateTransaction((db) => {
      db.run(sql`INSERT INTO rsi_skill_usage_event VALUES('session',${load},${id},'global',${active.activationID},
        ${guide.bundleOID},'guide',2,'{"required":[]}')`)
      const links = SkillAttribution.associate(db, "session", id, [
        { ...part(1, "prior", "check"), verification: "rejected" },
        part(2, load, "skill"),
        { ...part(3, "receipt", "check"), verification: "accepted" },
        { ...part(4, "later", "check"), verification: "rejected" },
      ])
      db.insert(Ops)
        .values({ ...operation(id, key, "observe", "done"), result: { links } })
        .run()
      return links
    })
  }
  function ablate(name: string, count: number, helps: boolean) {
    const { bundleOID } = item(name)
    Database.immediateTransaction((db) => {
      const id = crypto.randomUUID()
      const plan = {
        id,
        purpose: "ablation",
        bundleOID,
        basis: { effectiveChangedAssets: [{ kind: "skill", key: "skills/" + name + "/SKILL.md" }] },
      }
      db.insert(Ops)
        .values(operation(id, "global", "evolve", "done"))
        .run()
      db.run(sql`INSERT INTO rsi_family VALUES(${id},'hot')`)
      db.run(
        sql`INSERT INTO rsi_capsule_revision VALUES(${id},'global',${id},1,${JSON.stringify({ evidenceProjection })},'{}','eligible',${Date.now() + hour})`,
      )
      db.run(sql`INSERT INTO rsi_evaluation_plan VALUES(${id},${id},'ablation',${JSON.stringify(plan)},1,0,
        ${helps ? "regressed" : "passed"})`)
      db.run(sql`INSERT INTO rsi_plan_member VALUES(${id},${id},${id},'{}',${count})`)
      for (const arm of ["base", "candidate"]) {
        const receipt = { skills: [{ name, complete: true, bundle: arm === "base" ? bundleOID : null }] }
        const state = (arm === "base") === helps ? "pass" : "fail"
        for (let rep = 1; rep <= count; rep++)
          db.run(sql`INSERT INTO rsi_capsule_run(id,plan_id,pair_id,arm,rep,attempt,state,evidence_ref)
            VALUES(${crypto.randomUUID()},${id},${id},${arm},${rep},1,${state},${JSON.stringify(receipt)})`)
      }
    })
  }
  ablate("trim", 1, false)
  expect(item("trim")).toMatchObject({ pairedSamples: 1, contribution: -1, lifecycle: "experimental" })
  ablate("trim", 1, false)
  expect(item("trim")).toMatchObject({ pairedSamples: 2, contribution: -1, lifecycle: "experimental" })
  ablate("trim", 1, false)
  expect(item("trim")).toMatchObject({ pairedSamples: 3, contribution: -1, lifecycle: "prune_candidate" })
  const prune = await RsiEvolutionEngine.propose(
    { ...globalScope, expected: active, idempotencyKey: "prune", mode: "prune", maxTier: 1 },
    new AbortController().signal,
    "general",
  )
  expect(prune?.edits).toEqual([
    { path: "skills/trim/SKILL.md", content: null },
    { path: "skills/trim/report.md", content: null },
  ])
  ablate("guide", 3, true)
  expect(associate(0)).toEqual([
    { bundle: guide.bundleOID, load: "load-0", use: "load-0", verification: "receipt", accepted: true },
  ])
  expect(wilsonLowerBound(1, 1)).toBeLessThan(0.5)
  expect(item("guide")).toMatchObject({
    requiredTools: [],
    pairedSamples: 3,
    associations: 1,
    contribution: 1,
    winRate: 1,
    lifecycle: "experimental",
  })
  for (let i = 1; i < 5; i++) associate(i)
  expect(wilsonLowerBound(5, 5)).toBeCloseTo(5 / (5 + 1.96 ** 2), 12)
  expect(item("guide")).toMatchObject({ associations: 5, helpedCount: 5, winRate: 1, lifecycle: "active" })
})

async function recordHealth(classes: Parameters<typeof Health.record>[0]["class"][]) {
  const active = await activate(new Map([["prompts/system.txt", "Inspect project instructions before editing."]]))
  for (const [i, classification] of classes.entries())
    await Health.record({
      scopeKey: "global",
      activationID: active.activationID,
      class: classification,
      occurrenceID: "turn-" + i,
      evidenceRef: "receipt-" + i,
    })
  return { active, stats: Database.use((db) => Repo.healthStats(db, active.activationID)) }
}

test("A6 three intermittent structural faults restore the last known good deployment", async () => {
  const { active, stats } = await recordHealth(["boot", "verified", "boot", "verified", "boot"])
  expect(stats).toEqual({ verified: 2, failures: 1, windowTotal: 5, windowFailures: 3 })
  const restored = Repo.getPointerSync("global")!.deployment
  expect(restored).toMatchObject({ commitSha: "factory", revision: active.revision + 1 })
  expect(Store.get(restored.activationID)).toMatchObject({ state: "activated", reasonCode: "circuit_breaker_rollback" })
  expect(Database.use((db) => Store.row(db, restored.activationID))).toMatchObject({
    kind: "circuit_break",
    request: { failedActivationID: active.activationID, healthOccurrenceIDs: ["turn-4", "turn-2", "turn-0"] },
  })
})

test("A6 external errors leave the attributable window and healthy deployment intact", async () => {
  const { active, stats } = await recordHealth([
    "boot",
    "verified",
    "verified",
    "verified",
    "verified",
    "verified",
    "provider",
    "provider",
    "provider",
    "sandbox",
    "cancel",
  ])
  expect(stats).toEqual({ verified: 5, failures: 0, windowTotal: 6, windowFailures: 1 })
  expect(Database.use((db) => Repo.healthStats(db, active.activationID, 5))).toEqual({
    verified: 5,
    failures: 0,
    windowTotal: 5,
    windowFailures: 0,
  })
  expect(Repo.getPointerSync("global")!.deployment).toEqual(active)
})

test("A6 a verification resets the streak while three of four distinct turns trigger recovery", async () => {
  const { active, stats } = await recordHealth(["boot", "boot", "verified"])
  expect(stats).toEqual({ verified: 1, failures: 0, windowTotal: 3, windowFailures: 2 })
  const fault = { scopeKey: "global", activationID: active.activationID, class: "boot", evidenceRef: "boot" } as const
  await Health.record({ ...fault, occurrenceID: "turn-0" })
  expect(Repo.getPointerSync("global")!.deployment).toEqual(active)
  await Health.record({ ...fault, occurrenceID: "turn-3" })
  expect(Database.use((db) => Repo.healthStats(db, active.activationID))).toEqual({
    verified: 1,
    failures: 1,
    windowTotal: 4,
    windowFailures: 3,
  })
  expect(Repo.getPointerSync("global")!.deployment).toMatchObject({
    commitSha: "factory",
    revision: active.revision + 1,
  })
})

test("A7 chronological, robust cache detection uses the median prefix and scaled deviation", () => {
  const at = Date.now() + hour
  function detect(spread: number, drop: number) {
    const sample = (i: number, ratio: number, prefix: number) => ({
      at: at + i,
      key: "catalog",
      catalog: "model",
      ratio,
      prefix,
    })
    const stable = Array.from({ length: 30 }, (_, i) =>
      sample(i, 0.8 + (i % 2 ? spread : -spread), i === 29 ? 5000 : 1000),
    )
    return FrictionCollector.cacheRegression([
      sample(32, 0.8 - drop, 1012),
      sample(-15 * 24 * hour, 1, 0),
      ...stable.reverse(),
      sample(30, 0.8 - drop, 1010),
      sample(31, 0.8 - drop, 1011),
      { ...sample(31, 0, 200), key: "other" },
    ])
  }
  const exact = detect(0.01, 0.15)
  expect(exact).toMatchObject({ center: 0.8, samples: 30, actual: 0.65, prefixDelta: 12, catalog: "model" })
  expect(exact!.robustSigma).toBeCloseTo(1.4826 * 0.01, 12)
  const signals = [0.16, 0.18].map((drop) => detect(0.04, drop)).filter((s) => s !== undefined)
  expect(signals.map((s) => s.actual)).toEqual([0.8 - 0.18])
  expect(signals[0]!.mad).toBeCloseTo(0.04, 12)
  expect(signals[0]!.robustSigma).toBeCloseTo(1.4826 * 0.04, 12)
  const tied = Array.from({ length: 33 }, (_, i) => ({
    key: "model",
    catalog: "model",
    at,
    ratio: i < 30 ? 0.85 : 0.4,
    prefix: 1000 + i,
  }))
  expect(FrictionCollector.cacheRegression(tied)).toMatchObject({ robustSigma: 0, prefixDelta: 17.5, samples: 30 })
})

function observe(
  db: Database.TxOrDb,
  id: string,
  at: number,
  kind: "session" | "task" | "mission",
  fingerprint?: string,
) {
  const sessionID = "session-" + id
  db.insert(SessionTable)
    .values({
      id: sessionID,
      project_id: projectID,
      slug: id,
      directory: process.cwd(),
      title: id,
      version: "1",
      kind: "assistant",
    })
    .run()
  db.insert(Ops)
    .values({
      ...operation(id, key, "observe", "done", at),
      request: { kind, sessionID, projectID },
      result: { terminal: { session: "completed", task: "resolved", mission: "accepted" }[kind] },
    })
    .run()
  if (fingerprint)
    db.insert(RsiFrictionEventTable)
      .values({
        id: crypto.randomUUID(),
        project_id: projectID,
        session_id: sessionID,
        occurrence_id: id,
        fingerprint,
        kind: "repeat_execution",
        severity: "medium",
        summary: "repeat",
        evidence: {},
      })
      .run()
}

test("A8 readiness and digest share 24-hour buckets and rank equal bursts by half-life", async () => {
  await setupProject()
  const ptr = await Repo.ensureInitialized(scope)
  const start = Date.parse("2026-12-12T23:55:00Z")
  const now = start + 72 * hour
  Database.immediateTransaction((db) => {
    observe(db, "old-1", start, "session", "a-stale")
    observe(db, "old-2", start + 10 * 60_000, "task", "a-stale")
    observe(db, "next", start + 25 * hour, "mission")
    observe(db, "new-1", now, "task", "z-fresh")
    observe(db, "new-2", now, "mission", "z-fresh")
  })
  const digest = (now: number) =>
    RsiRuntimeCurator.buildWindowDigest({
      ...scope,
      activeActivationID: ptr.deployment.activationID,
      allowBuiltinToolEvolution: false,
      now,
    })
  for (const [at, days] of [
    [start + 10 * 60_000, 1],
    [start + 25 * hour, 2],
  ] as const) {
    expect(Database.use((db) => assessAutoEvolutionTrigger(db, key, { now: at })).activeDays).toBe(days)
    expect(digest(at).summary.activeDays).toBe(days)
  }
  expect(digest(now).clusters).toMatchObject([
    { fingerprint: "z-fresh", totalOccurrences: 2, recencyScore: 2, distinctSessions: 2 },
    { fingerprint: "a-stale", totalOccurrences: 2, recencyScore: 1.0008, distinctSessions: 2 },
  ])
})

test("A9 a rejected first successor consumes its opportunity and preserves both depths of telemetry", async () => {
  const source = await publication(members(1, 1))
  const { basis } = source
  const { op } = Store.enqueue("evolve", {
    ...scope,
    expected: basis.deploymentBase,
    idempotencyKey: "meta",
    mode: "evolve",
  })
  basis.operationID = op.id
  basis.correlationID = op.correlation_id
  basis.effectiveTier = 4
  basis.effectiveModules = ["meta"]
  basis.effectiveChangedAssets = [{ key: "meta/critic.md", kind: "meta", action: "modified", bytesDelta: 10 }]
  const critic = "Inspect all changed assets and require evidence of successful verification."
  const trees = {
    base: new Map<string, string>(),
    candidate: new Map([["meta/critic.md", critic]]),
    global: new Map<string, string>(),
    baseTreeOID: "base",
  }
  const answers = new Map(BadCandidateRegressionSuite.cases.map((c) => [c.input, c.expected]))
  const review = spyOn(RsiEvolutionEngine, "streamIndependentCritic").mockImplementation(async (input) => {
    if (input.regression) return { ...answers.get(input.unifiedDiff)!, notes: "Calibration" }
    const rejected = input.criticPrompt === critic && (input.aggregate as { depth: number }).depth === 1
    return { verdict: rejected ? "rejected" : "approved", notes: "Successor review" }
  })
  let version = 0
  const propose = spyOn(RsiEvolutionEngine, "streamMetaProposal").mockImplementation(async () => ({
    action: "propose",
    title: "Review artifacts",
    tier: 3,
    hypothesis: "Verify reports before delivery",
    edits: [{ path: "prompts/system.txt", content: "Review each artifact in reporting phase " + ++version }],
  }))
  const replay = spyOn(ReplayHarness, "run").mockImplementation(async (plan, row) => {
    Database.immediateTransaction((db) => recordReplayPrefixes(db, row.id, prefixes))
    return { result: plan.generation === 2 && row.arm === "base" ? "fail" : "pass" }
  })
  try {
    const report = await withRsiLease("operation", op.id, async (operationFence) => {
      Database.immediateTransaction((db) => {
        observe(db, "turn-f0", Date.now(), "session", "training")
        db.run(sql`UPDATE rsi_family SET bucket='meta_holdout' WHERE id='f1'`)
        db.run(
          sql`UPDATE rsi_operation SET state='running',lease_id=${operationFence.leaseID},result='{}' WHERE id=${op.id}`,
        )
      })
      return evaluateMeta(
        {
          operationID: op.id,
          correlationID: op.correlation_id,
          scopeKey: key,
          op,
          operationFence,
          signal: new AbortController().signal,
          maxCost: 1000000,
        },
        basis,
        trees,
        Repo.getPointerSync("project", projectID)!.repoPath,
        ["prompt", "meta"],
      )
    })
    expect(report).toMatchObject({
      state: "insufficient",
      changes: { base: 2, candidate: 1 },
      regression: { base: { state: "passed" }, candidate: { state: "passed" } },
    })
    const plans = Database.use((db) =>
      db.all<{ id: string; frozen: string }>(
        sql`SELECT id,frozen FROM rsi_evaluation_plan WHERE op_id=${op.id} ORDER BY rowid`,
      ),
    )
    expect(plans.map((p) => JSON.parse(p.frozen).generation)).toEqual([1, 2])
    expect(JSON.parse(plans[0]!.frozen).candidateTreeOID).toBe(basis.candidateTreeOID)
    expect(report.runs).toEqual(plans.map((p) => p.id))
    expect(
      propose.mock.calls
        .map(([input]) => input.conversation)
        .sort(
          (a, b) => a.research!.generation - b.research!.generation || a.research!.arm.localeCompare(b.research!.arm),
        ),
    ).toEqual(
      [1, 2].flatMap((generation) =>
        (["base", "candidate"] as const).map((arm) => ({
          operationID: op.id,
          correlationID: op.correlation_id,
          scopeKey: key,
          research: { generation, arm, purpose: "successor" as const },
        })),
      ),
    )
    expect(review.mock.calls.map(([input]) => input.conversation.research?.purpose)).toContain("critic_regression")
  } finally {
    review.mockRestore()
    propose.mockRestore()
    replay.mockRestore()
  }
})
