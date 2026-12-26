import { afterAll, beforeEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { DeclarativeHooks } from "../../src/hooks"
import { RuntimeExecutionSettlement } from "../../src/runtime/execution-settlement"
import { Database, eq, sql } from "../../src/storage/db"
import { RsiEvolutionEngine } from "../../src/rsi/evolution-engine"
import { EvaluationPlan, verifierRevision, type FrozenPlan } from "../../src/rsi/evaluation-plan"
import { EvalBank } from "../../src/rsi/eval-bank"
import { GatewayRsiDaemon as Daemon } from "../../src/rsi/gateway-daemon"
import {
  GenomeRepository,
  createGitCommitPlumbing,
  listCandidateReferences,
} from "../../src/rsi/genome-repo"
import { RsiOperationStore as Store } from "../../src/rsi/operation-store"
import { ReplayHarness } from "../../src/rsi/replay-harness"
import { applyRsiRetention, maintainGenomeRepositories, reclaimReplayWorkspaces } from "../../src/rsi/retention"
import { threeWayApply } from "../../src/rsi/revert"
import { RsiRuntimeCurator } from "../../src/rsi/runtime-curator"
import { RsiConversation } from "../../src/rsi/conversation"
import { RsiActivationTable, RsiGenomePointerTable, RsiOperationTable } from "../../src/rsi/rsi.sql"
import { SkillAttribution } from "../../src/rsi/skill-attribution"
import { SkillCrystallizer } from "../../src/rsi/skill-crystallizer"
import { GenomeTreeCache } from "../../src/rsi/tree-cache"
import { GenomeRepositoryCorruptError, RsiDomainError } from "../../src/rsi/types"
import { resetMemoryDatabase } from "../fixture/memory"

beforeEach(async () => {
  ReplayHarness.registerExecutor(undefined)
  await Daemon.stop()
  await resetMemoryDatabase()
  GenomeTreeCache.clearCaches()
  Store.start()
})

afterAll(async () => {
  ReplayHarness.registerExecutor(undefined)
  await Daemon.stop()
  await resetMemoryDatabase()
})

test("W1: serializeCriticInspection deduplicates identical diffs and partitionCriticInspection creates lossless bounded chunks", () => {
  const fileA = [
    "--- a/skills/alpha/SKILL.md",
    "+++ b/skills/alpha/SKILL.md",
    "@@ -1,2 +1,4 @@",
    ...Array.from({ length: 180 }, (_, i) => `+Line ${i}: "quoted" value\\path`),
  ].join("\n")
  const fileB = [
    "--- a/skills/beta/SKILL.md",
    "+++ b/skills/beta/SKILL.md",
    "@@ -1,2 +1,4 @@",
    ...Array.from({ length: 180 }, (_, i) => `+Beta ${i}: verify contract`),
  ].join("\n")
  const combined = `${fileA}\n${fileB}`

  // Identical storedDiff and effectiveDiff deduplicate so a ~15KB diff stays single-shot under 24KB.
  const identical = {
    storedDiff: combined,
    effectiveDiff: combined,
    layers: [
      { key: "skills/alpha/SKILL.md", before: null, after: "global" as const },
      { key: "skills/beta/SKILL.md", before: null, after: "global" as const },
    ],
    microTools: [],
    expertSquads: [],
  }
  const serialized = RsiEvolutionEngine.serializeCriticInspection(identical)
  expect(JSON.parse(serialized)).toMatchObject({ effectiveDiffSameAsStored: true, storedDiff: combined })
  const single = RsiEvolutionEngine.partitionCriticInspection(identical, 24_000)
  expect(single.mode).toBe("single")

  // Distinct storedDiff and effectiveDiff exceeding budget partition into lossless bounded chunks.
  const addition = (id: string, code: string) => ({
    id, before: null, after: {
      source: "global" as const, code, spec: { id, description: id, timeout_ms: 15000, readonly: true, parameters: {} },
    },
  })
  const distinct = {
    storedDiff: combined,
    effectiveDiff: `${fileA}\r\n+inherited global clause\n\n${fileB}\n+${"\\\"".repeat(8000)}\n\n`,
    layers: identical.layers,
    microTools: [addition("inspect_schema", "return { ok: true }")],
    expertSquads: [],
  }
  const partitioned = RsiEvolutionEngine.partitionCriticInspection(distinct, 6_000)
  expect(partitioned.mode).toBe("partitioned")
  if (partitioned.mode !== "partitioned") throw new Error("expected partitioned")
  expect(partitioned.chunks.length).toBeGreaterThan(2)

  const reconstructedStored: string[] = []
  const reconstructedEffective: string[] = []
  for (const [idx, chunk] of partitioned.chunks.entries()) {
    expect(chunk.length).toBeLessThanOrEqual(6_000)
    const parsed = JSON.parse(chunk) as {
      part: number
      totalParts: number
      diffSegments: Array<{ channel: "storedDiff" | "effectiveDiff"; text: string }>
    }
    expect(parsed.part).toBe(idx + 1)
    expect(parsed.totalParts).toBe(partitioned.chunks.length)
    for (const seg of parsed.diffSegments) {
      if (seg.channel === "storedDiff") reconstructedStored.push(seg.text)
      else reconstructedEffective.push(seg.text)
    }
  }
  expect(reconstructedStored.join("")).toBe(distinct.storedDiff)
  expect(reconstructedEffective.join("")).toBe(distinct.effectiveDiff)

  // Indivisible metadata exceeding maxChars fails closed as oversized.
  const oversized = RsiEvolutionEngine.partitionCriticInspection(
    {
      ...distinct,
      microTools: [addition("huge", "x".repeat(8_000))],
    },
    4_000,
  )
  expect(oversized.mode).toBe("oversized")
})

test(
  "W2: createGitCommitPlumbing via git fast-import handles empty trees, UTF-8/quoted paths, multi-parents, and candidate refs",
  async () => {
  const ptr = await GenomeRepository.ensureInitialized({ scope: "global" })
  const repoDir = ptr.repoPath

  // 1) Empty parentless commit
  const emptySha = createGitCommitPlumbing({
    repoDir,
    tree: new Map(),
    parentCommits: [],
    message: "Empty root tree",
  })
  expect(emptySha).toMatch(/^[a-f0-9]{40}$/)
  expect(GenomeTreeCache.readTreeSync({ scope: "global", commitSha: emptySha }).size).toBe(0)

  // 2) Nested UTF-8, spaces, quotes, and multi-line content with single parent
  const opID = crypto.randomUUID()
  const filesA = new Map([
    ["skills/demo-skill/SKILL.md", "---\nname: demo-skill\n---\n中文内容 & line 2\n"],
    ['skills/demo-skill/notes "v1"/sub dir/spec.txt', "line1\nline2\r\nline3"],
  ])
  const commitA = createGitCommitPlumbing({
    repoDir,
    tree: filesA,
    parentCommits: [emptySha],
    message: "Commit A",
    operationID: opID,
  })
  const commitB = createGitCommitPlumbing({
    repoDir,
    tree: new Map([["prompts/system.txt", "Override prompt"]]),
    parentCommits: [emptySha],
    message: "Commit B",
  })

  // 3) Multi-parent merge commit
  const mergedFiles = new Map([...filesA.entries(), ["prompts/system.txt", "Override prompt"]])
  const mergeSha = createGitCommitPlumbing({
    repoDir,
    tree: mergedFiles,
    parentCommits: [commitA, commitB],
    message: "Merge A and B",
    operationID: opID,
  })
  const parentLine = execFileSync("git", ["rev-list", "--parents", "-n", "1", mergeSha], {
    cwd: repoDir,
    encoding: "utf8",
    windowsHide: true,
  }).trim()
  expect(parentLine).toBe(`${mergeSha} ${commitA} ${commitB}`)

  const readBack = GenomeTreeCache.readTreeSync({ scope: "global", commitSha: mergeSha })
  expect([...readBack.entries()].sort()).toEqual([...mergedFiles.entries()].sort())

  // Candidate refs are bound cleanly and no staging/tmp refs linger
  const candidateRefs = listCandidateReferences(repoDir)
  expect(candidateRefs.map((r) => `${r.operationID}:${r.sha}`).sort()).toEqual(
    [`${opID}:${commitA}`, `${opID}:${mergeSha}`].sort(),
  )
  // Crash-stranded fast-import staging ref is also recognized by listCandidateReferences for orphan cleanup
  const crashStagingRef = `refs/rsi/candidates/${opID}/staging-${crypto.randomUUID()}`
  execFileSync("git", ["update-ref", crashStagingRef, mergeSha], { cwd: repoDir, windowsHide: true })
  expect(listCandidateReferences(repoDir).some((r) => r.ref === crashStagingRef && r.sha === mergeSha)).toBe(true)
  execFileSync("git", ["update-ref", "-d", crashStagingRef, mergeSha], { cwd: repoDir, windowsHide: true })

  const leftoverTmp = execFileSync("git", ["for-each-ref", "--format=%(refname)", "refs/rsi/tmp/"], {
    cwd: repoDir,
    encoding: "utf8",
    windowsHide: true,
  }).trim()
  expect(leftoverTmp).toBe("")
  },
  { timeout: 20_000 },
)

test("W3: batched baseline stability calibration hits targeted indexes and quarantines flaky families across plans", async () => {
  const ptr = await GenomeRepository.ensureInitialized({ scope: "global" })
  const op = Store.enqueue("evolve", {
    scope: "global",
    projectID: null,
    expected: ptr.deployment,
    idempotencyKey: "w3-batch-calibration",
  }).op

  const makeRevision = (familyID: string, revID: string) => {
    const capsule = {
      id: revID,
      scopeKey: "global",
      familyID,
      bucket: "hot" as const,
      domain: "coding",
      rev: 1,
      agentID: "build",
      modelFamily: "openai",
      workspace: { projectID: "proj-1", snapshotTreeOID: "a".repeat(40), runtimeProfileID: "prof-1" },
      turns: [{ text: "solve task" }],
      verifier: { kind: "rubric" as const, checkerID: "rubric", checkerRevision: "1", rubricID: "r1" },
    }
    return capsule
  }
  const revFlaky = makeRevision("fam-flaky", "rev-flaky")
  const revStable = makeRevision("fam-stable", "rev-stable")
  const frozenBase: Partial<FrozenPlan> = {
    operationID: op.id,
    purpose: "publication",
    baseTreeOID: "1".repeat(40),
    candidateTreeOID: "2".repeat(40),
    modelProviderID: "openai",
    modelID: "gpt-5",
    apiModelID: "gpt-5-wire",
    runtimeProfileID: "prof-1",
    verifierRevision,
    basis: { effectiveTier: 1 } as FrozenPlan["basis"],
  }
  const frozenStr = JSON.stringify(frozenBase)
  const receipt = JSON.stringify({
    executionSessionID: "sess-1",
    finalWorkspaceTreeOID: "3".repeat(40),
    prefixes: [{ totalPrefixTokens: 500, usableContextTokens: 8000 }],
    skills: [],
    verificationRef: { pass: true },
  })
  const now = Date.now()

  Database.immediateTransaction((db) => {
    for (const [familyID, rev] of [
      ["fam-flaky", revFlaky],
      ["fam-stable", revStable],
    ] as const) {
      db.run(sql`INSERT INTO rsi_family(id,bucket) VALUES(${familyID},'hot')`)
      db.run(
        sql`INSERT INTO rsi_capsule_revision(id,scope_key,family_id,rev,spec_ref,verifier_ref,state,expires_ms)
            VALUES(${rev.id},'global',${familyID},1,${JSON.stringify(rev)},${JSON.stringify(rev.verifier)},'eligible',${now + 86_400_000})`,
      )
    }
    // Historical plan where fam-flaky base failed twice and fam-stable base passed twice
    db.run(
      sql`INSERT INTO rsi_evaluation_plan(id,op_id,purpose,frozen,deadline_ms,cap_micro,state)
          VALUES('plan-prev',${op.id},'publication',${frozenStr},${now + 60_000},1000,'passed')`,
    )
    db.run(
      sql`INSERT INTO rsi_plan_member(plan_id,pair_id,revision_id,context_ref,repeats)
          VALUES('plan-prev','p1','rev-flaky',${JSON.stringify(revFlaky)},3),
                ('plan-prev','p2','rev-stable',${JSON.stringify(revStable)},3)`,
    )
    for (const [id, pair, rep, state] of [
      ["prev-f1", "p1", 1, "fail"],
      ["prev-f2", "p1", 2, "fail"],
      ["prev-f3", "p1", 3, "fail"],
      ["prev-s1", "p2", 1, "pass"],
      ["prev-s2", "p2", 2, "pass"],
      ["prev-s3", "p2", 3, "pass"],
    ] as const) {
      db.run(
        sql`INSERT INTO rsi_capsule_run(id,plan_id,pair_id,arm,rep,attempt,state,evidence_ref,started_ms,ended_ms)
            VALUES(${id},'plan-prev',${pair},'base',${rep},1,${state},${receipt},${now - 5000},${now - 4000})`,
      )
    }
    // Current plan where both families pass on base & candidate (3 reps each) -> rev-flaky has 3 pass + 3 fail across plans -> quarantined!
    db.run(
      sql`INSERT INTO rsi_evaluation_plan(id,op_id,purpose,frozen,deadline_ms,cap_micro,state)
          VALUES('plan-cur',${op.id},'publication',${frozenStr},${now + 60_000},1000,'running')`,
    )
    db.run(
      sql`INSERT INTO rsi_plan_member(plan_id,pair_id,revision_id,context_ref,repeats)
          VALUES('plan-cur','p1','rev-flaky',${JSON.stringify(revFlaky)},3),
                ('plan-cur','p2','rev-stable',${JSON.stringify(revStable)},3)`,
    )
    for (const pair of ["p1", "p2"]) {
      for (const arm of ["base", "candidate"]) {
        for (const rep of [1, 2, 3]) {
          db.run(
            sql`INSERT INTO rsi_capsule_run(id,plan_id,pair_id,arm,rep,attempt,state,evidence_ref,started_ms,ended_ms)
                VALUES(${`cur-${pair}-${arm}-${rep}`},'plan-cur',${pair},${arm},${rep},1,'pass',${receipt},${now - 1000},${now})`,
          )
        }
      }
    }
  })

  // Verify EXPLAIN QUERY PLAN uses covering index rsi_plan_member_revision
  const planLines = Database.use((db) =>
    db
      .all<{ detail: string }>(sql`
        EXPLAIN QUERY PLAN
        WITH ranked AS (
          SELECT m.revision_id, r.state,
            row_number() OVER (PARTITION BY m.revision_id ORDER BY r.ended_ms DESC, r.rowid DESC) rn
          FROM rsi_plan_member m
          JOIN rsi_evaluation_plan p ON p.id=m.plan_id
          JOIN rsi_capsule_run r ON r.plan_id=m.plan_id AND r.pair_id=m.pair_id
          WHERE m.revision_id IN ('rev-flaky','rev-stable') AND r.arm='base' AND r.state IN ('pass','fail')
        )
        SELECT revision_id, state FROM ranked WHERE rn <= 10`)
      .map((r) => r.detail),
  )
  expect(planLines.some((d) => d.includes("COVERING INDEX rsi_plan_member_revision"))).toBe(true)

  const frozenCur: FrozenPlan = {
    ...(frozenBase as FrozenPlan),
    id: "plan-cur",
  }
  const outcome = Database.immediateTransaction((db) => EvaluationPlan.outcome(db, frozenCur))
  expect(outcome).toBe("flaky")

  const states = Database.use((db) =>
    db.all<{ id: string; state: string }>(
      sql`SELECT id,state FROM rsi_capsule_revision WHERE id IN ('rev-flaky','rev-stable') ORDER BY id`,
    ),
  )
  expect(states).toEqual([
    { id: "rev-flaky", state: "quarantined" },
    { id: "rev-stable", state: "eligible" },
  ])
})

test("W4: getDeploymentSync, batched Store.recent(), >256-generation skill lineage, and bounded overview lineage", async () => {
  const ptr = await GenomeRepository.ensureInitialized({ scope: "global" })
  const light = GenomeRepository.getDeploymentSync("global")
  expect(light).toEqual({
    scopeKey: ptr.scopeKey,
    scope: ptr.scope,
    projectID: ptr.projectID,
    repoPath: ptr.repoPath,
    factoryMode: ptr.factoryMode,
    deployment: ptr.deployment,
    activeCommit: ptr.activeCommit,
    allowBuiltinToolEvolution: ptr.allowBuiltinToolEvolution,
  })
  expect(GenomeTreeCache.getDeploymentSync("global")).toEqual(light)

  // Commit a skill and chain 270 activations to exceed legacy 256-depth recursive CTE
  const skillMd = [
    "---",
    "name: deep-lineage-skill",
    "description: Skill surviving deep lineage",
    "---",
    "Follow the checklist.",
  ].join("\n")
  const commitSha = createGitCommitPlumbing({
    repoDir: ptr.repoPath,
    tree: new Map([["skills/deep-lineage-skill/SKILL.md", skillMd]]),
    parentCommits: [],
    message: "Install deep-lineage-skill",
  })

  const now = Date.now()
  let priorID = ptr.deployment.activationID
  let lastID = priorID
  Database.immediateTransaction((db) => {
    for (let i = 1; i <= 270; i++) {
      const id = `act-deep-${String(i).padStart(4, "0")}`
      db.insert(RsiOperationTable)
        .values({
          id,
          scope_key: "global",
          correlation_id: id,
          idem: id,
          kind: "evolve",
          request: { mode: "evolve" },
          state: "activated",
          phase: "done",
          result: { reasonCode: "activated" },
          commit_sha: commitSha,
          due_ms: now + i,
          created_ms: now + i,
          updated_ms: now + i,
        })
        .run()
      db.insert(RsiActivationTable)
        .values({
          id,
          scope_key: "global",
          commit_sha: commitSha,
          prior_id: priorID,
          recovery_id: ptr.deployment.activationID,
        })
        .run()
      priorID = id
      lastID = id
    }
    db.update(RsiGenomePointerTable)
      .set({ active_id: lastID, rev: 271 })
      .where(eq(RsiGenomePointerTable.scope_key, "global"))
      .run()
  })

  // Batched Store.recent() returns latest 12 operations with activationID populated
  const recent = Store.recent("global")
  expect(recent.length).toBe(12)
  expect(recent[0]!.operationID).toBe("act-deep-0270")
  expect(recent[0]!.activationID).toBe("act-deep-0270")

  // SkillCrystallizer.listSkills() resolves >256-generation lineage and batched metrics
  const skills = SkillCrystallizer.listSkills({ projectID: null })
  expect(skills.some((s) => s.skillName === "deep-lineage-skill" && s.scopeKey === "global")).toBe(true)
  expect(Database.use((db) => SkillAttribution.metricsBatch(db, "global", []).size)).toBe(0)

  // GatewayRsiDaemon.overview() bounds lineage to 200 rows
  const overview = await Daemon.overview({ scope: "global" })
  expect(overview.lineage.length).toBe(200)
  expect(overview.lineage[0]!.id).toBe("act-deep-0270")
})

test("W5: RsiConversation.startStream incrementally redacts secrets split across chunk boundaries", async () => {
  await GenomeRepository.ensureInitialized({ scope: "global" })
  const stream = RsiConversation.startStream({
    correlationID: "corr-w5",
    operationID: "op-w5",
    scopeKey: "global",
    role: "assistant",
    participant: "proposer",
    kind: "assistant_turn",
  })

  const filler = `${"Safe prose line for streaming progress check.\n".repeat(120)}`
  const tokenHead = "sk-" + "1234567890"
  const tokenTail = "abcdefghijklmnop123456"
  const pemBegin = "-----BEGIN RSA " + "PRIVATE KEY-----"
  const pemEnd = "-----END RSA " + "PRIVATE KEY-----"
  stream.appendText(filler)
  stream.appendText(`Token prefix ${tokenHead}`)
  stream.appendText(`${tokenTail} end\n`)
  stream.appendText(filler)
  stream.appendText(`${pemBegin}\nMIIEpAIBAAKCAQEA`)
  stream.appendText(`secretBodyPart2\n${pemEnd}\n`)
  stream.appendText(filler)
  const sentence = "ordinary single-line progress, "
  for (let i = 0; i < 600; i++) stream.appendReasoning(sentence.repeat(128))
  stream.appendReasoning("token=" + "s".repeat(9_000))
  stream.appendReasoning("moreSensitiveText done")
  stream.appendReasoning(pemBegin)
  for (let i = 0; i < 8; i++) stream.appendReasoning("secret".repeat(2_000))
  stream.appendReasoning(pemEnd + " end")
  stream.complete()

  const snap = RsiConversation.get("corr-w5")
  const msg = snap.messages[0]!
  expect(msg.status).toBe("completed")
  expect(msg.content).toContain("Safe prose line for streaming progress check.")
  expect(msg.content).toMatch(/\[REDACTED\]|<redacted>/i)
  expect(msg.reasoning === sentence.repeat(600 * 128) + "token=<redacted> done<redacted> end").toBe(true)
})

test("W6: overview() surfaces ReplayHarness.executor().describeIsolation() capability", async () => {
  await GenomeRepository.ensureInitialized({ scope: "global" })
  ReplayHarness.registerExecutor({
    describeIsolation: () => ({
      available: false,
      backend: "windows-restricted-token",
      shellFilesystemEnforcement: "host-process-token",
      networkEnforcement: "none",
      reason: "sandbox_unavailable",
    }),
    run: async () => {
      throw new RsiDomainError("sandbox_unavailable")
    },
  })
  const unavailable = await Daemon.overview({ scope: "global" })
  expect(unavailable.replayIsolation).toEqual({
    available: false,
    backend: "windows-restricted-token",
    shellFilesystemEnforcement: "host-process-token",
    networkEnforcement: "none",
    reason: "sandbox_unavailable",
  })

  ReplayHarness.registerExecutor({
    describeIsolation: () => ({
      available: true,
      backend: "bubblewrap",
      shellFilesystemEnforcement: "kernel-workspace-write",
      networkEnforcement: "kernel-isolated",
    }),
    run: async () => {
      throw new RsiDomainError("sandbox_unavailable")
    },
  })
  const available = await Daemon.overview({ scope: "global" })
  expect(available.replayIsolation).toEqual({
    available: true,
    backend: "bubblewrap",
    shellFilesystemEnforcement: "kernel-workspace-write",
    networkEnforcement: "kernel-isolated",
  })
})

test("W7: async Genome command hook non-zero exit records a hook fault against the deployed activation", async () => {
  const ptr = await GenomeRepository.ensureInitialized({ scope: "global" })
  const hooksJson = JSON.stringify({
    hooks: {
      Notification: [
        {
          name: "broken-async-genome-hook",
          type: "command",
          command: "exit 1",
          async: true,
        },
      ],
    },
  })
  const commitSha = createGitCommitPlumbing({
    repoDir: ptr.repoPath,
    tree: new Map([["hooks/hooks.json", hooksJson]]),
    parentCommits: [],
    message: "Install failing async genome hook",
  })
  const actID = crypto.randomUUID()
  const now = Date.now()
  Database.immediateTransaction((db) => {
    db.insert(RsiOperationTable)
      .values({
        id: actID,
        scope_key: "global",
        correlation_id: actID,
        idem: actID,
        kind: "evolve",
        request: {},
        state: "activated",
        phase: "done",
        commit_sha: commitSha,
        due_ms: now,
        created_ms: now,
        updated_ms: now,
      })
      .run()
    db.insert(RsiActivationTable)
      .values({
        id: actID,
        scope_key: "global",
        commit_sha: commitSha,
        prior_id: ptr.deployment.activationID,
        recovery_id: ptr.deployment.activationID,
      })
      .run()
    db.update(RsiGenomePointerTable)
      .set({ active_id: actID, rev: 2 })
      .where(eq(RsiGenomePointerTable.scope_key, "global"))
      .run()
  })

  await DeclarativeHooks.dispatchPluginLifecycle({
    name: "notification",
    input: { message: "hello" },
    output: {},
  })
  {
    using gate = RuntimeExecutionSettlement.acquireSettlementGate()
    await gate.waitForIdle(["declarative_hook_async"], 10_000)
  }
  await Database.awaitEffectIdle(10_000)

  const faults = Database.use((db) =>
    db.all<{ class: string; evidence_ref: string }>(
      sql`SELECT class, evidence_ref FROM rsi_runtime_health_event WHERE scope_key='global' AND activation_id=${actID}`,
    ),
  )
  expect(faults.length).toBe(1)
  expect(faults[0]!.class).toBe("hook")
  expect(faults[0]!.evidence_ref).toContain("broken-async-genome-hook")
})

test("W8: retention reclaims stale skill staging dirs, prunes superseded 180d health rows, compacts aged non-activated op results, and maintains Genome repos", async () => {
  const ptr = await GenomeRepository.ensureInitialized({ scope: "global" })
  const tmpProjected = await fs.mkdtemp(path.join(os.tmpdir(), "oc-w8-projected-"))
  try {
    const staleTmp = path.join(tmpProjected, ".tmp-abc123-1-1000-dead")
    const freshTmp = path.join(tmpProjected, ".tmp-abc123-2-2000-live")
    const committedSkill = path.join(tmpProjected, "committed-bundle-key")
    await fs.mkdir(staleTmp, { recursive: true })
    await fs.mkdir(freshTmp, { recursive: true })
    await fs.mkdir(committedSkill, { recursive: true })
    const now = Date.now()
    const twoHoursAgo = new Date(now - 2 * 3_600_000)
    await fs.utimes(staleTmp, twoHoursAgo, twoHoursAgo)

    await reclaimReplayWorkspaces(undefined, { now, projectedSkillsDir: tmpProjected })
    expect((await fs.readdir(tmpProjected)).sort()).toEqual([".tmp-abc123-2-2000-live", "committed-bundle-key"])
  } finally {
    await fs.rm(tmpProjected, { recursive: true, force: true })
  }

  const now = Date.now()
  const aged = now - 181 * 86_400_000
  const activeID = ptr.deployment.activationID
  const supersededID = "act-superseded-old"
  const rejectedOpID = "op-rejected-aged"
  const activatedOpID = "op-activated-aged"

  Database.immediateTransaction((db) => {
    // Seed superseded activation record so FK constraints are satisfied
    db.insert(RsiOperationTable)
      .values({
        id: supersededID,
        scope_key: "global",
        correlation_id: supersededID,
        idem: supersededID,
        kind: "evolve",
        request: {},
        state: "activated",
        phase: "done",
        commit_sha: "factory",
        due_ms: aged,
        created_ms: aged,
        updated_ms: aged,
      })
      .run()
    db.insert(RsiActivationTable)
      .values({
        id: supersededID,
        scope_key: "global",
        commit_sha: "factory",
      })
      .run()
    for (const id of ["recovery-1", "recovery-2"]) {
      db.run(sql`INSERT INTO rsi_operation(id,scope_key,correlation_id,idem,kind,request,state,phase,due_ms,created_ms,updated_ms)
        VALUES(${id},'global',${id},${id},'import','{}','activated','done',1,1,1)`)
      db.insert(RsiActivationTable).values({ id, scope_key: "global", commit_sha: "factory" }).run()
    }
    db.run(sql`UPDATE rsi_activation SET recovery_id='recovery-1' WHERE id IN (${activeID},'recovery-2')`)
    db.run(sql`UPDATE rsi_activation SET recovery_id='recovery-2' WHERE id='recovery-1'`)
    // Health events: one for active activation (must survive), one for superseded activation (must prune)
    db.run(
      sql`INSERT INTO rsi_runtime_health_event(activation_id,occurrence_id,scope_key,class,evidence_ref,time_ms)
          VALUES(${activeID},'occ-active','global','verified','ok',${aged}),
                (${supersededID},'occ-old','global','verified','ok',${aged}),
                ('recovery-2','occ-deep','global','verified','ok',${aged})`,
    )
    // Aged rejected op (must strip proposal.edits and meta while keeping reasonCode)
    db.insert(RsiOperationTable)
      .values({
        id: rejectedOpID,
        scope_key: "global",
        correlation_id: rejectedOpID,
        idem: rejectedOpID,
        kind: "evolve",
        request: {},
        state: "rejected",
        phase: "done",
        result: {
          reasonCode: "critic_rejected",
          proposal: { title: "Bad", edits: [{ path: "prompts/system.txt", content: "huge".repeat(50) }] },
          meta: { regression: { candidate: { errors: [1, 2, 3] } } },
        },
        due_ms: aged,
        created_ms: aged,
        updated_ms: aged,
      })
      .run()
    // Aged activated op (must NOT strip proposal.edits or meta)
    db.insert(RsiOperationTable)
      .values({
        id: activatedOpID,
        scope_key: "global",
        correlation_id: activatedOpID,
        idem: activatedOpID,
        kind: "evolve",
        request: {},
        state: "activated",
        phase: "done",
        result: {
          reasonCode: "activated",
          proposal: { title: "Good", edits: [{ path: "prompts/system.txt", content: "keep" }] },
          meta: { runs: ["r1"] },
        },
        due_ms: aged,
        created_ms: aged,
        updated_ms: aged,
      })
      .run()
  })

  applyRsiRetention(now)

  const remainingHealth = Database.use((db) =>
    db.all<{ activation_id: string }>(sql`SELECT activation_id FROM rsi_runtime_health_event ORDER BY seq`),
  )
  expect(remainingHealth).toEqual([{ activation_id: activeID }, { activation_id: "recovery-2" }])

  const [rejectedRow, activatedRow] = Database.use((db) => [
    db.get<{ result: string }>(sql`SELECT result FROM rsi_operation WHERE id=${rejectedOpID}`)!,
    db.get<{ result: string }>(sql`SELECT result FROM rsi_operation WHERE id=${activatedOpID}`)!,
  ])
  expect(JSON.parse(rejectedRow!.result)).toEqual({
    reasonCode: "critic_rejected",
    proposal: { title: "Bad" },
  })
  expect(JSON.parse(activatedRow!.result)).toEqual({
    reasonCode: "activated",
    proposal: { title: "Good", edits: [{ path: "prompts/system.txt", content: "keep" }] },
    meta: { runs: ["r1"] },
  })

  // Safe git gc --auto on Genome repository succeeds cleanly
  await maintainGenomeRepositories()
})

test("W9: ensureInitialized({ reportIntegrityFault: true }) triggers automatic circuit breaker rollback on corrupt commit", async () => {
  const ptr = await GenomeRepository.ensureInitialized({ scope: "global" })
  const badActID = crypto.randomUUID()
  const missingSha = "d".repeat(40)
  const now = Date.now()
  Database.immediateTransaction((db) => {
    db.insert(RsiOperationTable)
      .values({
        id: badActID,
        scope_key: "global",
        correlation_id: badActID,
        idem: badActID,
        kind: "evolve",
        request: {},
        state: "activated",
        phase: "done",
        commit_sha: missingSha,
        due_ms: now,
        created_ms: now,
        updated_ms: now,
      })
      .run()
    db.insert(RsiActivationTable)
      .values({
        id: badActID,
        scope_key: "global",
        commit_sha: missingSha,
        prior_id: ptr.deployment.activationID,
        recovery_id: ptr.deployment.activationID,
      })
      .run()
    db.update(RsiGenomePointerTable)
      .set({ active_id: badActID, rev: 2 })
      .where(eq(RsiGenomePointerTable.scope_key, "global"))
      .run()
  })

  Database.immediateTransaction((db) => {
    db.run(sql`INSERT INTO rsi_runtime_health_event(activation_id,occurrence_id,scope_key,class,evidence_ref,time_ms)
      VALUES(${badActID},${"integrity:" + badActID},'global','resolve',${missingSha},${now})`)
    db.run(sql`INSERT INTO rsi_operation(id,scope_key,correlation_id,idem,kind,request,state,phase,due_ms,created_ms,updated_ms)
      VALUES('failed-breaker','global','first',${"breaker:" + badActID},'circuit_break',
        json_object('failedActivationID',${badActID}),'failed','failed',1,1,1)`)
  })
  await expect(GenomeRepository.ensureInitialized({ scope: "global", reportIntegrityFault: true })).rejects.toBeInstanceOf(
    GenomeRepositoryCorruptError,
  )
  await Database.awaitEffectIdle(10_000)

  const recovered = GenomeRepository.getDeploymentSync("global")
  expect(recovered?.activeCommit).toBe("factory")
  expect(recovered?.deployment.revision).toBe(3)
})

test("W10: threeWayApply checks model-slice dependency closures and curator distinguishes truncated evidence", () => {
  const toolSpec = JSON.stringify({ id: "slice_tool", description: "Slice tool", readonly: true })
  const toolSrc = "return { ok: true }"
  const basePrompt = "Default tool guidance."
  const openaiPrompt = "OpenAI-specific tool guidance for slice_tool."

  // Base activation added slice_tool; later activation added openai model-slice prompt override for slice_tool.
  const before = new Map<string, string>()
  const base = {
    id: "act-add-tool",
    tree: new Map<string, string>([
      ["micro-tools/slice_tool.json", toolSpec],
      ["micro-tools/slice_tool.ts", toolSrc],
      ["prompts/tools/slice_tool.txt", basePrompt],
    ]),
  }
  const later = [
    {
      id: "act-openai-slice",
      tree: new Map<string, string>([
        ["micro-tools/slice_tool.json", toolSpec],
        ["micro-tools/slice_tool.ts", toolSrc],
        ["prompts/tools/slice_tool.txt", basePrompt],
        ["overrides/models/openai/prompts/tools/slice_tool.txt", openaiPrompt],
      ]),
    },
  ]
  try {
    threeWayApply(before, base, later)
    throw new Error("expected revert_dependency_conflict")
  } catch (error) {
    expect(error).toBeInstanceOf(RsiDomainError)
    expect((error as RsiDomainError).code).toBe("revert_dependency_conflict")
    expect((error as RsiDomainError).context.subsequentActivations).toEqual(["act-openai-slice"])
    expect((error as RsiDomainError).context.affectedAssets).toEqual([
      "overrides/models/openai/prompts/tools/slice_tool.txt",
    ])
  }

  // Curator distinguishes context-budget truncation from zero qualified evidence
  const baseDigest = {
    summary: {
      scopeKey: "global",
      sinceMs: 0,
      nowMs: 1000,
      windowHours: 24,
      activeDays: 2,
      totalOccurrences: 20,
      successfulOccurrences: 18,
      failedOrBlockedOccurrences: 2,
      freshSignalOccurrences: 5,
      qualifiedEvidenceCount: 3,
      clusterCount: 1,
      pruneCandidateSkills: [],
    },
    byKind: [],
    recentOccurrences: [],
    clusters: [],
    evidence: [],
    skills: [],
    expertSquads: [],
    workflowPatterns: [],
    pruneCandidates: [],
    healthCounts: [],
    evolvableAssetCount: 10,
  }
  const limits = {
    maxCost: 1_000_000,
    minEvidence: 10,
    allowedModules: ["skill" as const],
    minProjects: 5,
    allowBuiltinToolEvolution: false,
  }
  const decision = {
    action: "request_evolution" as const,
    mode: "evolve" as const,
    summary: "Improve repeated failure recovery across sessions",
    hypothesis: "Adding a checklist skill reduces retry turns",
  }

  const truncatedOutcome = RsiRuntimeCurator.enforceKernelCurationDecision({
    operationID: "op-trunc",
    scope: "global",
    maxTier: 2,
    limits,
    rawEvidenceCount: 3,
    digest: baseDigest,
    rawDecision: decision,
  })
  expect(truncatedOutcome).toMatchObject({ action: "noop", reasonCode: "curated_evidence_truncated" })

  const emptyOutcome = RsiRuntimeCurator.enforceKernelCurationDecision({
    operationID: "op-empty",
    scope: "global",
    maxTier: 2,
    limits,
    rawEvidenceCount: 0,
    digest: baseDigest,
    rawDecision: decision,
  })
  expect(emptyOutcome).toMatchObject({ action: "noop", reasonCode: "curated_no_qualified_evidence" })
})
