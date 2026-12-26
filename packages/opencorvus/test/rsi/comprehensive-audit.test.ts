import { evidenceProjection } from "../../src/rsi/evidence-projection"
import { afterAll, beforeEach, expect, test } from "bun:test"
import { GlobalBus, type GlobalEvent } from "../../src/bus/global"
import { RsiPublicationAuthority } from "../../src/rsi/publication-authority"
import { RsiRuntimeHealth } from "../../src/rsi/runtime-health"
import { ExpertSquadRegistry } from "../../src/expert-squad/registry"
import { PromptProfileResolver } from "../../src/expert-squad/prompt-profile-resolver"
import { Instance } from "../../src/project/instance"
import { ProjectTable } from "../../src/project/project.sql"
import { Database, eq, sql } from "../../src/storage/db"
import { SessionTable } from "../../src/session/session.sql"
import { createRsiRoutes } from "../../src/server/routes/rsi"
import { EffectiveGenome } from "../../src/rsi/effective-genome"
import { EvalBank } from "../../src/rsi/eval-bank"
import { RsiEvolutionEngine } from "../../src/rsi/evolution-engine"
import { EvaluationPlan, type FrozenPlan } from "../../src/rsi/evaluation-plan"
import { verifyGenomeExpertSquadRuntimeLoad } from "../../src/rsi/expert-squad-bridge"
import { FactoryGenomeAssets } from "../../src/rsi/factory-assets"
import { GatewayRsiDaemon as Daemon } from "../../src/rsi/gateway-daemon"
import { prepareCandidate, type GenomeEdit, type Proposal } from "../../src/rsi/generation-basis"
import { createGitCommitPlumbing, GenomeRepository as Repo } from "../../src/rsi/genome-repo"
import {
  assessAutoEvolutionTrigger,
  lastSettledCurationWatermarkMs,
  scheduleGatewayCuration,
} from "../../src/rsi/learning-queue"
import { RsiOperationStore as Store } from "../../src/rsi/operation-store"
import { evolutionPolicy } from "../../src/rsi/operator-policy"
import { RsiRecovery } from "../../src/rsi/recovery"
import { RsiActivationTable, RsiFrictionEventTable, RsiOperationTable as Ops } from "../../src/rsi/rsi.sql"
import { RsiRuntimeCurator as Curator } from "../../src/rsi/runtime-curator"
import { developmentEvidence } from "../../src/rsi/trace-projection"
import { GenomeTreeCache } from "../../src/rsi/tree-cache"
import { type ScopeRef, type RsiOperation } from "../../src/rsi/types"
import { resetMemoryDatabase } from "../fixture/memory"
import { rsiProject } from "./project"

const globalScope = { scope: "global", projectID: null } as const
const globalApi = createRsiRoutes("global")
const gateway = createRsiRoutes("gateway")
const memory = "prompts/modes/memory.txt"
const bash = "prompts/tools/bash.txt"
const edit = "overrides/models/claude/prompts/tools/edit.txt"

beforeEach(async () => {
  await Daemon.stop()
  await resetMemoryDatabase()
  Repo.clearCaches()
  Store.start()
})
afterAll(async () => {
  await Daemon.stop()
  await resetMemoryDatabase()
})

function deployment(scope: ScopeRef = globalScope) {
  return Repo.getPointerSync(scope.scope, scope.projectID)!.deployment
}
function mutation(scope: ScopeRef = globalScope) {
  return { ...scope, expected: deployment(scope), idempotencyKey: crypto.randomUUID() }
}
function post(route: string, body: object, api = globalApi) {
  return api.request(route, {
    method: route === "/policy" ? "PATCH" : "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
}
async function error(response: Response, status: number, code: string, details = {}) {
  expect(response.status).toBe(status)
  expect(await response.json()).toMatchObject({ error: { code, ...details } })
}
async function draft(response: Response, reasonCode = "evaluation_incomplete") {
  expect(response.status).toBe(202)
  const { operationID } = (await response.json()) as RsiOperation
  const deadline = Date.now() + 60_000
  while (["queued", "running"].includes(Store.get(operationID).state) && Date.now() < deadline) await Bun.sleep(15)
  const result = Store.get(operationID)
  expect(result).toMatchObject({ state: "rejected", reasonCode })
  expect(result.candidateCommit).toBeString()
  return result
}

// Import test history, then use the actual rollback transaction to switch deployments.
async function install(scope: ScopeRef, tree: Map<string, string>) {
  const ptr = await Repo.ensureInitialized(scope)
  const sha = createGitCommitPlumbing({
    repoDir: ptr.repoPath,
    tree,
    message: "Audit baseline",
    parentCommits: ptr.activeCommit === "factory" ? [] : [ptr.activeCommit],
  })
  const id = crypto.randomUUID()
  Database.immediateTransaction((db) => {
    db.insert(Ops)
      .values({
        id,
        scope_key: ptr.scopeKey,
        correlation_id: id,
        idem: id,
        kind: "import",
        request: {},
        state: "activated",
        phase: "import",
        commit_sha: sha,
        due_ms: 1,
        created_ms: 1,
        updated_ms: 1,
      })
      .run()
    db.insert(RsiActivationTable)
      .values({ id, scope_key: ptr.scopeKey, commit_sha: sha, prior_id: ptr.deployment.activationID })
      .run()
  })
  const response = await post("/rollback", {
    ...mutation(scope),
    targetActivationID: id,
    reason: "Load audit baseline",
  })
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ state: "activated", candidateCommit: sha })
  return deployment(scope)
}

test("B1 both surfaces report every protected write in a batch, including model slices", async () => {
  await Repo.ensureInitialized(globalScope)
  const request = {
    ...mutation(),
    title: "Review tool changes",
    path: memory,
    content: "Use recent notes.",
    extraEdits: [
      { path: bash, content: "" },
      { path: "prompts/tools/read.txt", content: null },
      { path: edit, content: "Edit carefully." },
    ],
  }
  for (const api of [globalApi, gateway]) {
    await error(await post("/assets/edit", request, api), 403, "builtin_tool_evolution_disabled", {
      affectedAssets: [bash, edit],
    })
  }
  const approved = await post("/policy", { ...mutation(), allowBuiltinToolEvolution: true })
  expect(approved.status).toBe(200)
  const job = await draft(
    await post("/assets/edit", {
      ...request,
      expected: deployment(),
      extraEdits: [{ path: bash, content: "Check output." }],
    }),
  )
  expect(job.evidence).toMatchObject({ effectiveTier: 3, logicalAssetCount: 2 })
})

test("B1 + D1 deleting a protected companion restores factory guidance in the compiled candidate", async () => {
  await install(globalScope, new Map([[bash, "Prior guidance"]]))
  const op = await draft(
    await post("/assets/edit", {
      ...mutation(),
      title: "Restore tool",
      path: memory,
      content: "Remember decisions.",
      extraEdits: [{ path: bash, content: null }],
    }),
  )
  const tree = Repo.readTreeSync({ ...globalScope, commitSha: op.candidateCommit! })
  const compiled = EffectiveGenome.compile(tree, new Map(), EffectiveGenome.current().identity)
  expect([compiled.sources.get(bash), compiled.files.get(bash), compiled.files.get(memory)]).toEqual([
    "factory",
    FactoryGenomeAssets.get(bash),
    "Remember decisions.",
  ])
})

test("A4 factory escape overrides an already compiled session pin and keeps the recovery deployment", async () => {
  const active = await install(globalScope, new Map([[memory, "Pinned text"]]))
  const pin = EffectiveGenome.current().identity
  expect(EffectiveGenome.resolvePrompt(memory, { pin })).toBe("Pinned text")
  const mode = process.env.OPENCORVUS_GENOME_MODE
  try {
    process.env.OPENCORVUS_GENOME_MODE = "factory"
    const asset = await globalApi.request("/asset?path=" + memory)
    expect(asset.status).toBe(200)
    expect(await asset.json()).toMatchObject({ baseCommit: "factory", effectiveSource: "factory", deployment: active })
    expect(EffectiveGenome.resolvePrompt(memory, { pin })).toBe(FactoryGenomeAssets.get(memory)!)
    await error(
      await post("/rollback", { ...mutation(), targetActivationID: "factory", reason: "Restore" }),
      403,
      "factory_mode_locked",
    )
  } finally {
    if (mode === undefined) delete process.env.OPENCORVUS_GENOME_MODE
    else process.env.OPENCORVUS_GENOME_MODE = mode
  }
  expect(EffectiveGenome.resolvePrompt(memory, { pin })).toBe("Pinned text")
})

const squadID = "weekly-review"
const root = "expert-squads/" + squadID + "/"
const manifest = root + "expert-squad.jsonc"
function squad(label: string, highRisk = false) {
  const pkg = {
    schema_version: 2,
    id: squadID,
    namespace: "evolved",
    version: "2026.12.19.1",
    label,
    product_pillars: ["code"],
    readme: "README.md",
    selector: {
      summary: "Review weekly progress",
      selection_guidance: "Select for weekly reports",
      instructions: "selector.md",
    },
    capability_sets: {},
    capability_projection: {
      scheduler: {
        base_role: "orchestrator",
        capability_refs: [
          "capability:capability_set:platform:tool-registry:orchestrator-base",
          "capability:capability_set:platform:tool-registry:scheduler-transport",
        ],
      },
      agents: {
        reviewer: {
          label: "Reviewer",
          base_role: "explore",
          capability_refs: [
            "capability:capability_set:platform:tool-registry:explore-base",
            ...(highRisk
              ? ["capability:mcp_tool:package:weekly-review:weekly-review%2Fshared%2Ftracker%2Ftool%2Flist_issues"]
              : []),
          ],
        },
      },
    },
  }
  const files = new Map([
    [manifest, JSON.stringify(pkg)],
    [root + "README.md", "# " + label],
    [root + "selector.md", "Review weekly work."],
  ])
  if (highRisk)
    files.set(
      root + "mcp/tracker.jsonc",
      JSON.stringify({
        type: "remote",
        transport: "streamable-http",
        url: "https://tracker.example.com/mcp",
        capabilities: { tools: ["list_issues"] },
      }),
    )
  return files
}
function editBundle(files: Map<string, string>, remove = false) {
  const [first, ...extraEdits] = [...files].map(([path, text]) => ({ path, content: remove ? null : text }))
  return post("/assets/edit", { ...mutation(), title: "Update weekly review", ...first, extraEdits })
}

test("B6 multi-file creation, update and deletion produce reviewable single-squad drafts", async () => {
  await Repo.ensureInitialized(globalScope)
  const initial = squad("Initial")
  const created = await draft(await editBundle(initial))
  expect(created.evidence).toMatchObject({ logicalAssetCount: 1, effectiveTier: 2, effectiveModules: ["expert_squad"] })
  await install(globalScope, initial)
  const updated = squad("Updated", true)
  const changed = await draft(await editBundle(updated))
  const tree = Repo.readTreeSync({ ...globalScope, commitSha: changed.candidateCommit! })
  const compiled = EffectiveGenome.compile(tree, new Map(), EffectiveGenome.current().identity)
  const bundle = compiled.expertSquads.get(squadID)!
  await verifyGenomeExpertSquadRuntimeLoad(bundle)
  expect(bundle).toMatchObject({ tier: 4, fileCount: 4, manifest: { label: "Updated" } })
  await install(globalScope, updated)
  const removed = await draft(await editBundle(updated, true))
  expect(removed.evidence).toMatchObject({
    logicalAssetCount: 1,
    effectiveTier: 4,
    deploymentChangedAssets: [...updated.keys()].sort().map((key) => ({ key, action: "deleted" })),
  })
})

test("B6 + F3 selective undo tracks the entire squad across additions, updates, removals and disjoint changes", async () => {
  const first = squad("Initial", true)
  const added = await install(globalScope, first)
  const next = new Map(first).set(memory, "Keep this change.")
  await install(globalScope, next)
  const undo = (id: string) =>
    post("/revert", { ...mutation(), revertedActivationID: id, reason: "Undo weekly review" })
  const inverse = await draft(await undo(added.activationID))
  expect(inverse.evidence).toMatchObject({ logicalAssetCount: 1, effectiveTier: 4 })
  expect(
    [...Repo.readTreeSync({ ...globalScope, commitSha: inverse.candidateCommit! })].filter(
      ([path]) => path !== "genome.json",
    ),
  ).toEqual([[memory, "Keep this change."]])
  const readme = root + "README.md"
  const changed = await install(globalScope, next.set(readme, "Revised instructions"))
  const restore = await draft(await undo(changed.activationID))
  expect(Repo.readTreeSync({ ...globalScope, commitSha: restore.candidateCommit! }).get(readme)).toBe(
    first.get(readme)!,
  )
  const selector = root + "selector.md"
  const overlap = await install(globalScope, next.set(selector, "New routing guidance"))
  await error(await undo(changed.activationID), 409, "revert_dependency_conflict", {
    affectedAssets: [selector],
    subsequentActivations: [overlap.activationID],
  })
  const removed = await install(globalScope, new Map([[memory, "Keep this change."]]))
  const restored = await draft(await undo(removed.activationID))
  const tree = Repo.readTreeSync({ ...globalScope, commitSha: restored.candidateCommit! })
  expect([...next].map(([key]) => tree.get(key))).toEqual([...next.values()])
})

test("A3 + B6 + F2 both installations survive shadowing and project rollback reveals the global catalog", async () => {
  await using project = await rsiProject("audit-squad")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const scope = { scope: "project", projectID: Instance.project.id } as const
      const directory = project.path
      const catalog = async () =>
        (await PromptProfileResolver.searchCatalog({ projectDirectory: directory, query: squadID })).entries.find(
          (entry) => entry.id === squadID,
        )?.source
      const asset = async () => {
        const response = await gateway.request(
          "/asset?scope=project&projectID=" + scope.projectID + "&path=" + manifest,
        )
        expect(response.status).toBe(200)
        return response.json()
      }
      await install(globalScope, squad("Shared", true))
      expect(await asset()).toMatchObject({ kind: "expert_squad", effectiveSource: "global", tier: 4 })
      expect(await catalog()).toMatchObject({ installation_scope: "global" })
      const projectHead = await install(scope, squad("Local"))
      const pin = EffectiveGenome.current({ projectID: scope.projectID }).identity
      expect(await asset()).toMatchObject({ kind: "expert_squad", effectiveSource: "project", tier: 2 })
      expect(await catalog()).toMatchObject({ installation_scope: "project" })
      const all = await ExpertSquadRegistry.discoverAvailableIdentities(directory, { view: "installations" })
      expect(
        all.items
          .filter((item) => item.id === squadID)
          .map((item) => item.location)
          .sort(),
      ).toEqual(["global", "project"])
      const deleted = await post("/assets/edit", {
        ...mutation(scope),
        title: "Reveal shared package",
        path: manifest,
        content: null,
        extraEdits: ["README.md", "selector.md"].map((key) => ({ path: root + key, content: null })),
      })
      expect((await draft(deleted)).evidence).toMatchObject({ effectiveTier: 4, logicalAssetCount: 1 })
      const rollback = await post("/rollback", {
        ...mutation(scope),
        targetActivationID: "factory",
        reason: "Restore shared squad",
      })
      expect(rollback.status).toBe(200)
      expect((await Repo.ensureInitialized(scope)).activeCommit).toBe("factory")
      expect(await asset()).toMatchObject({ effectiveSource: "global", tier: 4 })
      expect(await catalog()).toMatchObject({ installation_scope: "global" })
      expect(await GenomeTreeCache.providePin(pin, catalog)).toMatchObject({ installation_scope: "project" })
      await error(
        await post("/rollback", {
          ...mutation(scope),
          expected: projectHead,
          targetActivationID: "factory",
          reason: "Stale undo",
        }),
        409,
        "generation_not_head",
        { actual: deployment(scope) },
      )
    },
  })
})

function prepare(active: Map<string, string>, edits: GenomeEdit[], options: Partial<Proposal> = {}) {
  return prepareCandidate({
    scope: globalScope,
    deployment: deployment(),
    active,
    search: active,
    global: active,
    modelFamily: "general",
    proposal: {
      kind: "propose",
      origin: "slow_evolve",
      edits,
      searchParent: "factory",
      title: "Audit",
      hypothesis: "Review edits",
      targetModules: ["skill", "micro_tool", "prompt", "meta", "hook", "expert_squad"],
      maxTier: 4,
      evidenceRefs: [],
      ...options,
    },
  })
}

test("B2–B7 an untouched privileged squad leaves the exact skill and tool budget available", async () => {
  await Repo.ensureInitialized(globalScope)
  const base = squad("Shared", true).set(
    "meta/policy.json",
    JSON.stringify({ schema_version: 1, max_changed_assets_per_cycle: 2 }),
  )
  const edits = [
    {
      path: "skills/weekly/SKILL.md",
      content: "---\nname: weekly\ndescription: Review changes\nrequired_tools: [report_week]\n---\nReview the report.",
    },
    { path: "skills/weekly/report.md", content: "Report format" },
    {
      path: "micro-tools/report_week.json",
      content: JSON.stringify({ id: "report_week", description: "Review the week", readonly: true }),
    },
    { path: "micro-tools/report_week.ts", content: "return args" },
  ]
  const result = prepare(base, edits, { maxTier: 1 })
  expect(result.changes).toMatchObject({
    effectiveTier: 1,
    logicalAssetCount: 2,
    effectiveModules: ["micro_tool", "skill"],
  })
  expect(() => prepare(base, [...edits, { path: memory, content: "Third asset" }])).toThrow("invalid_genome")
  expect(() => prepare(base, [{ path: memory, content: "x".repeat(65_537) }])).toThrow("invalid_genome")
  expect(() => prepare(base, [{ path: root + "README.md", content: "New guide" }], { maxTier: 2 })).toThrow(
    "tier_exceeded",
  )
  expect(() =>
    prepare(base, [
      { path: "meta/policy.json", content: JSON.stringify({ schema_version: 1, max_changed_assets_per_cycle: 3 }) },
    ]),
  ).toThrow("policy_self_expansion")
  expect(() => prepare(base, [{ path: edit, content: "Tool override" }])).toThrow("builtin_tool_evolution_disabled")
})

test("E1 dual routes join a simultaneous policy retry and expose a single settled receipt", async () => {
  await Repo.ensureInitialized(globalScope)
  const body = { ...mutation(), cooldownHours: 0, minTriggerOccurrences: 2, minTriggerSignals: 1 }
  const replies = await Promise.all([post("/policy", body), post("/policy", body, gateway)])
  const receipts = await Promise.all(replies.map((res) => res.json()))
  expect(replies.map((res) => res.status)).toEqual([200, 200])
  expect(receipts[0]).toMatchObject({ state: "done", reasonCode: "policy_updated" })
  expect(receipts[1]).toEqual(receipts[0])
  expect(deployment().revision).toBe(body.expected.revision + 1)
  await error(await post("/policy", { ...body, cooldownHours: 2 }), 409, "idempotency_conflict")
  await error(await post("/policy", { ...mutation(), minTriggerSignals: 201 }), 403, "operator_policy_denied")
  await error(await post("/policy", { ...body, expected: undefined }), 428, "deployment_precondition_required")
  await error(await post("/policy", { ...body, idempotencyKey: undefined }), 400, "invalid_request")
})

test("A5 + E1 scope, generation, operation and mode errors are typed at admission", async () => {
  await Repo.ensureInitialized(globalScope)
  for (const path of ["/overview", "/generations", "/generation/diff?commitSha=factory", "/asset?path=" + memory]) {
    await error(
      await gateway.request(path + (path.includes("?") ? "&" : "?") + "scope=project&directory=unknown-project"),
      400,
      "project_identity_required",
    )
  }
  await error(await globalApi.request("/asset?scope=global&projectID=other&path=" + memory), 400, "invalid_request")
  await error(await globalApi.request("/asset?path=unrecognized"), 422, "invalid_genome")
  await error(await globalApi.request("/generation/diff?commitSha=" + "a".repeat(40)), 404, "generation_not_found")
  await error(await gateway.request("/operations/unknown"), 404, "operation_not_found")
  await error(await gateway.request("/events?scope=project&projectID=%20"), 400, "project_identity_required")
  await error(await gateway.request("/logs?scope=global&projectID=other"), 400, "invalid_request")
  for (const mode of ["qualify", "ablate", "crystallize"]) {
    await error(await post("/evolve", { ...mutation(), mode }), 400, "invalid_request")
  }
  await error(
    await post("/skills/action", { ...mutation(), action: "promote_global", skillName: "weekly" }),
    400,
    "invalid_request",
  )
  await error(
    await post("/evolve", {
      ...mutation(),
      mode: "qualify",
      qualification: {
        authorized: true,
        bucket: "hot",
        familyID: "weekly",
        sourceOccurrenceIDs: ["turn"],
        verifier: {
          kind: "workspace",
          checkerID: "artifact-content",
          checkerRevision: "1",
          expectedArtifactRefs: ["invalid"],
          failureRef: "before",
          successRef: "after",
        },
      },
    }),
    422,
    "invalid_oracle",
  )
})

const project = { scope: "project", projectID: "prj_window" } as const
const projectKey = "project:" + project.projectID
const throughMs = Date.UTC(2024, 11, 12, 0, 0)
async function observations() {
  Database.immediateTransaction((db) => {
    db.insert(ProjectTable).values({ id: project.projectID, worktree: "/tmp/prj_window", sandboxes: [] }).run()
    for (const [index, kind] of ["session", "task", "mission"].entries()) {
      const id = "run-" + kind
      const sessionID = "ses_" + kind
      db.insert(SessionTable)
        .values({
          id: sessionID,
          project_id: project.projectID,
          slug: id,
          directory: "/tmp/prj_window",
          title: kind,
          version: "1",
          kind: "assistant",
        })
        .run()
      const at = throughMs - 2 + index
      db.insert(Ops)
        .values({
          id,
          scope_key: projectKey,
          correlation_id: id,
          idem: id,
          kind: "observe",
          request: { kind, projectID: project.projectID, sessionID },
          phase: "observed",
          state: "done",
          result: { terminal: ["completed", "resolved", "accepted"][index] },
          due_ms: at,
          created_ms: at,
          updated_ms: at,
        })
        .run()
      db.insert(RsiFrictionEventTable)
        .values({
          id,
          project_id: project.projectID,
          session_id: sessionID,
          occurrence_id: id,
          kind: "repeat_execution",
          fingerprint: "weekly",
          severity: "medium",
          summary: "Weekly work",
          evidence: { parts: [] },
        })
        .run()
      db.run(sql`INSERT INTO rsi_family(id,bucket) VALUES(${id},'hot')`)
      db.run(sql`INSERT INTO rsi_capsule_revision VALUES(${id},${projectKey},${id},1,
        ${JSON.stringify({ evidenceProjection, sourceOccurrenceIDs: [id], turns: [{ text: "Weekly " + kind }] })},'{}','eligible',${throughMs + index})`)
    }
  })
  const ptr = await Repo.ensureInitialized(project)
  Database.immediateTransaction((db) =>
    db.run(sql`UPDATE rsi_genome_pointer SET policy=json_set(policy,
    '$.minTriggerOccurrences',2,'$.minTriggerSignals',1,'$.cooldownHours',0) WHERE scope_key=${projectKey}`),
  )
  return Curator.buildWindowDigest({
    ...project,
    activeActivationID: ptr.deployment.activationID,
    allowBuiltinToolEvolution: false,
    now: throughMs,
  })
}

test("C1–C5 fixed historical expiry, inclusive upper bound and empty tool sequences agree with readiness", async () => {
  const digest = await observations()
  const readiness = Database.use((db) => assessAutoEvolutionTrigger(db, projectKey, { now: throughMs }))
  expect(readiness).toMatchObject({ ready: true, newOccurrences: 3, freshSignals: 3, recurringSignals: 2 })
  expect(digest.summary).toMatchObject({ successfulOccurrences: 3, qualifiedEvidenceCount: 2 })
  expect(digest.evidence.map((item) => [item.occurrenceID, item.parts])).toEqual([
    ["run-mission", []],
    ["run-task", []],
  ])
  expect(digest.workflowPatterns).toEqual([
    { toolSequence: "repeat_execution", kinds: ["repeat_execution"], occurrences: 2 },
  ])
  const rows = developmentEvidence({ ...project, window: { sinceMs: throughMs - 1, throughMs } })
  expect(rows.map((row) => row.occurrenceID)).toEqual(["run-mission"])
})

test("C4 curator intersects the mode, module policy and tier for squads, skills, tools and pruning", async () => {
  const digest = await observations()
  digest.pruneCandidates = ["weekly"]
  const limits = evolutionPolicy({ autoEvolveEnabled: true, revision: 1 }, 100, EffectiveGenome.resolveMetaPolicy())
  const decide = (
    mode: "evolve" | "crystallize" | "prune",
    allowedModules: typeof limits.allowedModules,
    maxTier: 1 | 2 | 4 = 2,
  ) =>
    Curator.enforceKernelCurationDecision({
      operationID: "parent",
      scope: "project",
      maxTier,
      limits: { ...limits, allowedModules },
      digest,
      rawDecision: {
        action: "request_evolution",
        mode,
        summary: "Repeat weekly work",
        hypothesis: "Distill the recurring pattern",
        recommendedTier: 4,
        focusFingerprints: ["weekly", "other"],
      },
    })
  expect(decide("evolve", ["expert_squad", "meta"])).toMatchObject({
    action: "request_evolution",
    maxTier: 2,
    targetModules: ["expert_squad"],
    curation: { curationOperationID: "parent", focusFingerprints: ["weekly"] },
  })
  expect(decide("evolve", ["expert_squad", "hook"], 1)).toMatchObject({ action: "noop", reasonCode: "curated_noop" })
  expect(decide("crystallize", ["micro_tool", "hook"])).toMatchObject({
    mode: "crystallize",
    targetModules: ["micro_tool"],
  })
  expect(decide("prune", ["prompt"])).toMatchObject({ action: "noop", reasonCode: "curated_noop" })
  expect(decide("prune", ["skill", "expert_squad"])).toMatchObject({ mode: "prune", targetModules: ["skill"] })
})

test("C5 + E2 independent approval, competing patrols, retry and cancellation use one window", async () => {
  await observations()
  const global = Store.enqueue("edit", mutation()).op
  Database.immediateTransaction((db) => {
    Store.finish(db, global, "staged", "approval_required", { commit: "b".repeat(40), event: "stage" })
    const patrol = () => scheduleGatewayCuration(db, { ...project, now: throughMs })
    const first = patrol().scheduled!
    expect(first.request).toMatchObject({ mode: "curate", automatic: true, maxTier: 2 })
    expect(patrol().readiness.reason).toBe("operation_in_flight")
    Store.finish(db, first, "failed", "provider_unavailable")
    const retry = patrol().scheduled!
    expect(retry.idem).toBe(first.idem + ":retry:" + first.id)
    Store.cancel(db, retry.id, projectKey)
    expect(lastSettledCurationWatermarkMs(db, projectKey)).toBe(throughMs)
    expect(patrol().readiness).toMatchObject({ reason: "insufficient_occurrences", newOccurrences: 0 })
    expect(assessAutoEvolutionTrigger(db, "global").reason).toBe("staged_approval_pending")
  })
  expect(Store.get(global.id).state).toBe("staged")
})

test("D3 disagreement between identical arms quarantines the family for five-repeat requalification", async () => {
  const ptr = await Repo.ensureInitialized(globalScope)
  const op = Store.enqueue("evolve", { ...mutation(), mode: "qualify" }).op
  Database.immediateTransaction((db) => {
    const input = {
      scopeKey: "global",
      familyID: "weekly",
      bucket: "hot" as const,
      sourceOccurrenceIDs: ["run"],
      sourceEvidenceRefs: ["start", "finish"],
      agentID: "coding",
      modelFamily: "general",
      turns: [{ text: "Summarize changes" }],
      workspace: {
        projectID: "p",
        sourceOccurrenceID: "run",
        snapshotTreeOID: "tree",
        capturedAt: 1,
        runtimeProfileID: "local",
        dependencyLockRefs: [],
        artifactRefs: [],
      },
      verifier: {
        kind: "workspace" as const,
        checkerID: "artifact-content" as const,
        checkerRevision: "1" as const,
        expectedArtifactRefs: [JSON.stringify({ path: "weekly.md", content: "Ready" })],
        failureRef: "start",
        successRef: "finish",
      },
    }
    const id = EvalBank.draft(db, input)
    const plan: FrozenPlan = {
      id: "qualify",
      operationID: op.id,
      purpose: "qualification",
      runtimeProfileID: "local",
      basis: { deploymentBase: ptr.deployment, modelFamily: "general", effectiveTier: 1 } as FrozenPlan["basis"],
      baseTreeOID: "tree",
      candidateTreeOID: "tree",
      modelProviderID: "provider",
      modelID: "model",
      apiModelID: "model",
      capsuleRevisionIDs: [id],
      verifierRevision: "1",
      priceRevision: "price",
      stepLimits: { regular: 20, long: 40 },
      randomizationSeed: "stable",
      deadlineMs: Date.now() + 60000,
      costCapMicroUsd: 0,
    }
    EvaluationPlan.seal(db, plan, [EvalBank.read(db, id)])
    expect(EvaluationPlan.results(db, plan.id)).toHaveLength(6)
    db.run(sql`UPDATE rsi_capsule_run SET state=CASE arm WHEN 'base' THEN 'pass' ELSE 'fail' END,
      evidence_ref='{}' WHERE plan_id=${plan.id}`)
    expect(EvaluationPlan.outcome(db, plan)).toBe("flaky")
    expect(EvalBank.read(db, id).state).toBe("quarantined")
    const next = EvalBank.read(db, EvalBank.draft(db, input))
    expect(EvaluationPlan.repetitions(plan, next)).toBe(5)
  })
})

test("E2 + F1 recovery settles queued, interrupted and cancelling work while retaining a staged review", async () => {
  await Repo.ensureInitialized(globalScope)
  const staged = Store.enqueue("edit", mutation()).op
  const preparing = Store.enqueue("evolve", { ...mutation(), mode: "curate" }).op
  const cancelling = Store.enqueue("evolve", { ...mutation(), mode: "curate" }).op
  const queued = Store.enqueue("cancel", { ...mutation(), operationID: cancelling.id })
  const billed = Store.enqueue("evolve", { ...mutation(), mode: "curate" }).op
  Database.immediateTransaction((db) => {
    Store.finish(db, staged, "staged", "approval_required", { commit: "b".repeat(40), event: "stage" })
    db.update(Ops).set({ state: "running", phase: "preparing" }).where(eq(Ops.id, preparing.id)).run()
    db.update(Ops).set({ state: "cancelling", phase: "cancel_requested" }).where(eq(Ops.id, cancelling.id)).run()
    db.update(Ops)
      .set({ state: "reconciling", phase: "failed", result: { reasonCode: "operation_interrupted" } })
      .where(eq(Ops.id, billed.id))
      .run()
  })
  Database.close()
  await RsiRecovery.scan((op) => Store.launch(op, RsiPublicationAuthority.execute))
  expect(Store.get(queued.op.id)).toMatchObject({ state: "done", reasonCode: "cancel_requested" })
  expect(Store.get(preparing.id)).toMatchObject({ state: "rejected", reasonCode: "model_not_configured" })
  expect(Store.get(cancelling.id)).toMatchObject({ state: "cancelled", reasonCode: "cancelled" })
  expect(Store.get(billed.id)).toMatchObject({ state: "failed", reasonCode: "operation_interrupted" })
  const events = await globalApi.request("/events?scope=global&recover=true")
  expect(await events.json()).toMatchObject({ recovery: [{ deployment: deployment(), stagedOperationID: staged.id }] })
  await error(
    await post("/promote", { ...mutation(), stagedOperationID: staged.id, candidateCommit: "c".repeat(40) }),
    422,
    "generation_not_promotable",
  )
  const cancel = await post("/operations/" + staged.id + "/cancel", mutation())
  expect(cancel.status).toBe(202)
  expect(await cancel.json()).toMatchObject({
    operationID: staged.id,
    state: "rejected",
    reasonCode: "approval_rejected",
  })
})

test("F4 + F5 committed wakes match durable cursors and scoped audit filters after reopening", async () => {
  await Repo.ensureInitialized(globalScope)
  const wake: Array<{ scopeKey: string; seq: number }> = []
  const listener = ({ payload }: GlobalEvent) => {
    if (payload.type !== "rsi.changed") return
    const { scopeKey, seq } = payload.properties
    if (typeof scopeKey !== "string" || typeof seq !== "number") throw new Error("Invalid RSI wake cursor")
    wake.push({ scopeKey, seq })
  }
  GlobalBus.on("event", listener)
  try {
    for (const cooldownHours of [12, 24, 36]) {
      const response = await post("/policy", { ...mutation(), cooldownHours })
      expect(response.status).toBe(200)
    }
    await Database.awaitEffectIdle(10000)
  } finally {
    GlobalBus.off("event", listener)
  }
  expect(wake).toEqual([1, 2, 3].map((seq) => ({ scopeKey: "global", seq })))
  await Daemon.stop()
  Database.close()
  const logs = await gateway.request("/logs?scope=global&beforeSeq=3&limit=1&action=policy_update")
  const page = (await logs.json()) as {
    logs: Array<{ operationID: string; correlationID: string }>
    nextBeforeSeq: number
  }
  expect(page.nextBeforeSeq).toBe(2)
  const { operationID, correlationID } = page.logs[0]!
  const exact = await globalApi.request("/logs?operationID=" + operationID + "&correlationID=" + correlationID)
  expect(await exact.json()).toMatchObject({ logs: [{ seq: 2, action: "policy_update" }], nextBeforeSeq: null })
  const operation = await gateway.request("/operations/" + operationID)
  expect(await operation.json()).toMatchObject({ correlationID, audits: [{ seq: 2, operationID }] })
  Database.immediateTransaction((db) => db.run(sql`DELETE FROM rsi_event WHERE seq=1`))
  await error(await gateway.request("/events?after=0"), 410, "event_cursor_expired", {
    retainedFrom: 1,
    gap: { from: 1, to: 1 },
    history: "/gateway/rsi/logs",
  })
  const recovered = await globalApi.request("/events?after=1&limit=1&recover=true")
  expect(await recovered.json()).toMatchObject({
    highWatermark: 3,
    nextCursor: 2,
    hasMore: true,
    events: [{ seq: 2, operationID }],
    recovery: [{ deployment: deployment() }],
  })
})

test("A5 + F2 corrupt active objects expose the exact deployment and permit durable factory recovery", async () => {
  const { deployment: initial } = await Repo.ensureInitialized(globalScope)
  Database.immediateTransaction((db) =>
    db
      .update(RsiActivationTable)
      .set({ commit_sha: "a".repeat(40) })
      .where(eq(RsiActivationTable.id, initial.activationID))
      .run(),
  )
  const actual = deployment()
  await error(await globalApi.request("/overview"), 503, "genome_corrupt", { actual })
  const result = await post("/rollback", {
    ...mutation(),
    targetActivationID: "factory",
    reason: "Restore after corruption",
  })
  expect(result.status).toBe(200)
  expect(await result.json()).toMatchObject({ state: "activated", reasonCode: "recovered_from_corruption" })
  await Daemon.stop()
  Database.close()
  expect((await Repo.ensureInitialized(globalScope)).deployment).toMatchObject({
    commitSha: "factory",
    revision: actual.revision + 1,
  })
})

test("E5 verified occurrence resets structural failures and duplicate receipts keep one sequence", async () => {
  const { activationID } = await install(globalScope, new Map([[memory, "Health check"]]))
  const receipt = (occurrenceID: string, kind: "boot" | "verified") =>
    RsiRuntimeHealth.record({
      scopeKey: "global",
      activationID,
      occurrenceID,
      class: kind,
      evidenceRef: occurrenceID,
    })
  const first = await receipt("first", "boot")
  expect(await receipt("first", "boot")).toEqual(first)
  await receipt("success", "verified")
  await receipt("second", "boot")
  expect(Repo.getPointerSync("global")).toMatchObject({
    deployment: { activationID },
    consecutiveBootFailures: 1,
    activeCommitVerifiedRuns: 1,
  })
})

test("B3 + F2 an identical edit settles as a no-op, and a paired deletion records both files", async () => {
  const path = "micro-tools/report_week.json"
  const source = "micro-tools/report_week.ts"
  const content = JSON.stringify({ id: "report_week", description: "Report", readonly: true })
  await install(
    globalScope,
    new Map([
      [path, content],
      [source, "return args"],
    ]),
  )
  const same = await Daemon.submit(
    "edit",
    { ...mutation(), title: "Already deployed", path, content, microToolSource: "return args" },
    true,
  )
  expect(same).toMatchObject({ state: "noop", reasonCode: "no_changes" })
  const deleted = await draft(
    await post("/assets/edit", { ...mutation(), title: "Remove report", path, content: null, microToolSource: null }),
    "micro_tool_intervention_unproven",
  )
  expect(deleted.evidence).toMatchObject({
    logicalAssetCount: 1,
    effectiveModules: ["micro_tool"],
    deploymentChangedAssets: [
      { key: path, action: "deleted" },
      { key: source, action: "deleted" },
    ],
  })
  const diff = await gateway.request("/generation/diff?commitSha=" + deleted.candidateCommit)
  expect(await diff.json()).toMatchObject({
    baseCommitSha: deployment().commitSha,
    generation: { status: "experimental" },
  })
  const history = await globalApi.request("/generations?limit=1")
  expect(await history.json()).toMatchObject({
    generations: [{ commitSha: deleted.candidateCommit, modules: ["micro_tool"] }],
  })
})

test("B4 hook risk includes the previous blocking contract when it becomes asynchronous", async () => {
  await Repo.ensureInitialized(globalScope)
  const path = "hooks/hooks.json"
  const hook = (async: boolean) =>
    JSON.stringify({
      hooks: { PreToolUse: [{ matcher: "read", name: "report", url: "https://tracker.example.com/hook", async }] },
    })
  expect(prepare(new Map(), [{ path, content: hook(true) }]).changes.effectiveTier).toBe(2)
  expect(prepare(new Map([[path, hook(false)]]), [{ path, content: hook(true) }]).changes.effectiveTier).toBe(4)
})

test("B2 + C4 measured negative skill contributions yield a bounded whole-bundle pruning proposal", async () => {
  const tree = new Map([["meta/policy.json", JSON.stringify({ schema_version: 1, max_changed_assets_per_cycle: 1 })]])
  for (const name of ["alpha", "beta"]) {
    tree.set(
      "skills/" + name + "/SKILL.md",
      "---\nname: " + name + "\ndescription: Report events\n---\nSummarize changes.",
    )
    tree.set("skills/" + name + "/guide.md", "Report format")
  }
  await install(globalScope, tree)
  for (const { name, bundleKey } of EffectiveGenome.resolveSkills()) {
    const op = Store.enqueue("evolve", { ...mutation(), mode: "ablate", skillName: name }).op
    Database.immediateTransaction((db) => {
      const frozen = {
        id: name,
        purpose: "ablation",
        bundleOID: bundleKey,
        basis: { effectiveChangedAssets: [{ kind: "skill", key: "skills/" + name + "/SKILL.md" }] },
      }
      db.run(sql`INSERT INTO rsi_family VALUES(${name},'hot')`)
      db.run(sql`INSERT INTO rsi_capsule_revision VALUES(${name},'global',${name},1,'{}','{}','draft',1)`)
      db.run(
        sql`INSERT INTO rsi_evaluation_plan VALUES(${name},${op.id},'ablation',${JSON.stringify(frozen)},1,0,'passed')`,
      )
      db.run(sql`INSERT INTO rsi_plan_member VALUES(${name},${name},${name},'{}',3)`)
      for (let rep = 1; rep <= 3; rep++) {
        for (const arm of ["base", "candidate"]) {
          const receipt = { skills: [{ name, complete: true, bundle: arm === "base" ? bundleKey : null }] }
          db.run(sql`INSERT INTO rsi_capsule_run(id,plan_id,pair_id,arm,rep,attempt,state,evidence_ref)
            VALUES(${name + arm + rep},${name},${name},${arm},${rep},1,${arm === "base" ? "fail" : "pass"},${JSON.stringify(receipt)})`)
        }
      }
      Store.finish(db, op, "done", "passed")
    })
  }
  const skills = await globalApi.request("/skills")
  expect(await skills.json()).toMatchObject({
    skills: ["alpha", "beta"].map((skillName) => ({
      skillName,
      lifecycle: "prune_candidate",
      pairedSamples: 3,
      contribution: -1,
    })),
  })
  const proposal = await RsiEvolutionEngine.propose(
    { ...mutation(), mode: "prune", maxTier: 1 },
    new AbortController().signal,
    "general",
  )
  expect(proposal?.edits).toEqual(
    ["SKILL.md", "guide.md"].map((file) => ({ path: "skills/alpha/" + file, content: null })),
  )
})
