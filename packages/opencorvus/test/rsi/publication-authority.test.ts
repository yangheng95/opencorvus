import { rsiProject } from "./project"
import { Instance } from "../../src/project/instance"
import { test, expect, beforeEach, afterAll } from "bun:test"
import { prepareCandidate, type Proposal } from "../../src/rsi/generation-basis"
import { EffectiveGenome } from "../../src/rsi/effective-genome"
import { FactoryGenomeAssets } from "../../src/rsi/factory-assets"
import { GenomeRepository } from "../../src/rsi/genome-repo"
import { GatewayRsiDaemon as Daemon } from "../../src/rsi/gateway-daemon"
import { RsiOperationStore as Store } from "../../src/rsi/operation-store"
import { RsiEventFeed } from "../../src/rsi/event-feed"
import { Database, eq } from "../../src/storage/db"
import { RsiOperationTable as Ops } from "../../src/rsi/rsi.sql"
import { resetMemoryDatabase } from "../fixture/memory"
import { RsiDomainError } from "../../src/rsi/types"

beforeEach(async () => {
  await Daemon.stop()
  await resetMemoryDatabase()
  Store.start()
})
afterAll(async () => {
  await Daemon.stop()
  await resetMemoryDatabase()
})
const scope = { scope: "global", projectID: null } as const
test("deployment diff incorporates search-only assets and checks the complete module set", async () => {
  const ptr = await GenomeRepository.ensureInitialized(scope)
  const proposal: Proposal = {
    kind: "propose",
    origin: "slow_evolve",
    title: "Search",
    hypothesis: "Search across modules",
    edits: [
      {
        path: "skills/inspect/SKILL.md",
        content: "---\nname: inspect\ndescription: Inspect project details\n---\nRead project details.",
      },
    ],
    searchParent: "B",
    targetModules: ["prompt", "skill"],
    maxTier: 3,
    evidenceRefs: [],
  }
  const params = {
    scope,
    proposal,
    deployment: ptr.deployment,
    active: new Map(),
    global: new Map(),
    search: new Map([["prompts/system.txt", "Search prompt"]]),
    modelFamily: "general",
  }
  const prepared = prepareCandidate(params)
  expect(prepared.manifest.changed_assets.map((x) => x.kind)).toEqual(["prompt", "skill"])
  expect(prepared.manifest.tier).toBe(3)
  expect(prepared.changes.searchChangedAssets.map((x) => x.kind)).toEqual(["skill"])
  let failure: unknown
  try {
    prepareCandidate({ ...params, proposal: { ...proposal, targetModules: ["skill"] } })
  } catch (e) {
    failure = e
  }
  expect(failure).toBeInstanceOf(RsiDomainError)
  expect(failure).toMatchObject({ status: 422, code: "module_scope_exceeded" })
})
test("policy revision atomically supersedes a staged approval", async () => {
  const expected = (await GenomeRepository.ensureInitialized(scope)).deployment
  const { op } = Store.enqueue("edit", { ...scope, expected, idempotencyKey: "historical" })
  const sha = "a".repeat(40)
  Database.immediateTransaction((db) =>
    db.update(Ops).set({ state: "staged", commit_sha: sha }).where(eq(Ops.id, op.id)).run(),
  )
  const result = await Daemon.submit(
    "policy",
    { ...scope, expected, idempotencyKey: "policy", dailyBudgetUsd: 1 },
    true,
  )
  expect(result.state).toBe("done")
  expect(Store.get(op.id).state).toBe("superseded")
  await expect(
    Daemon.submit(
      "approve",
      { ...scope, expected, idempotencyKey: "approve", stagedOperationID: op.id, candidateCommit: sha },
      true,
    ),
  ).rejects.toMatchObject({ status: 409, code: "staged_superseded" })
})
test("replacing a global review preserves project reviews until the global deployment changes", async () => {
  const global = await GenomeRepository.ensureInitialized(scope)
  await using project = await rsiProject("independent project approval")
  const local = await Instance.provide({
    directory: project.path,
    fn: () => GenomeRepository.ensureInitialized({ scope: "project", projectID: Instance.project.id }),
  })
  const stage = (target: typeof global, key: string) => {
    const { op } = Store.enqueue("edit", {
      scope: target.scope,
      projectID: target.projectID,
      expected: target.deployment,
      idempotencyKey: key,
    })
    Database.immediateTransaction((db) => {
      Store.supersede(db, target.scopeKey, "stage")
      Store.finish(db, op, "staged", "approval_required", { event: "stage" })
    })
    return op.id
  }
  const projectID = stage(local, "project-review")
  const priorID = stage(global, "prior-review")
  const nextID = stage(global, "next-review")
  expect([priorID, nextID, projectID].map((id) => Store.get(id).state)).toEqual(["superseded", "staged", "staged"])
  await Daemon.submit("rollback", {
    ...scope, expected: global.deployment, idempotencyKey: "restore", targetActivationID: "factory", reason: "Restore",
  }, true)
  expect([nextID, projectID].map((id) => Store.get(id).reasonCode)).toEqual(["staged_superseded", "staged_superseded"])
}, 30000)

test("global skill promotion follows the source project revision across restart", async () => {
  const { deployment: expected } = await GenomeRepository.ensureInitialized(scope)
  await using project = await rsiProject("skill source")
  await using sibling = await rsiProject("independent sibling")
  const open = (directory: string) =>
    Instance.provide({
      directory,
      fn: () => GenomeRepository.ensureInitialized({ scope: "project", projectID: Instance.project.id }),
    })
  const source = await open(project.path)
  const other = await open(sibling.path)
  const { op } = Store.enqueue("skill", {
    ...scope, expected, idempotencyKey: "promote", action: "promote_global", skillName: "inspect", source: source.deployment,
  })
  Database.immediateTransaction((db) => Store.finish(db, op, "staged", "approval_required", { event: "stage" }))
  const revise = (target: typeof source) =>
    Daemon.submit("policy", {
      scope: "project", projectID: target.projectID, expected: target.deployment,
      idempotencyKey: "revise", dailyBudgetUsd: 1,
    }, true)
  await revise(other)
  expect(GenomeRepository.getPointerSync("global")?.stagedOperationID).toBe(op.id)
  await revise(source)
  await Daemon.stop()
  Database.close()
  expect(Store.get(op.id)).toMatchObject({ state: "superseded", reasonCode: "staged_superseded" })
  const filter = { scope: "global", operationID: op.id, limit: 10 } as const
  expect(RsiEventFeed.page(filter).events.map((e) => e.kind))
    .toEqual(["stage", "supersede"])
}, 30000)

test("manual asset without replay evidence is a reviewable draft", async () => {
  const expected = (await GenomeRepository.ensureInitialized(scope)).deployment
  const request = {
    ...scope,
    expected,
    idempotencyKey: "manual",
    title: "Test prompt draft",
    path: "prompts/system.txt",
    content: "Use precise examples.",
  }
  const job = await Daemon.submit("edit", request)
  const deadline = Date.now() + 15000
  while (["queued", "running"].includes(Store.get(job.operationID).state) && Date.now() < deadline) await Bun.sleep(25)
  const result = Store.get(job.operationID)
  expect(result).toMatchObject({
    state: "rejected",
    reasonCode: "evaluation_incomplete",
    candidateCommit: expect.stringMatching(/^[a-f0-9]{40}$/),
  })
  expect(GenomeRepository.getPointerSync("global")?.deployment).toEqual(expected)
  expect((await GenomeRepository.listGenerations(scope))[0]).toMatchObject({
    status: "experimental",
    tier: 3,
    modules: ["prompt"],
  })
})

test("a global policy update returns a typed scope error for project activation authority", async () => {
  const expected = (await GenomeRepository.ensureInitialized(scope)).deployment
  await expect(
    Daemon.submit(
      "policy",
      { ...scope, expected, idempotencyKey: "global-activation", projectAutoActivation: true },
      true,
    ),
  ).rejects.toMatchObject({ status: 403, code: "operator_policy_denied" })
})

test("a project operator grants low risk activation independently and revokes it by stopping learning", async () => {
  await using project = await rsiProject("publication consent")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const target = { scope: "project" as const, projectID: Instance.project.id }
      const first = await GenomeRepository.ensureInitialized(target)
      expect(first).toMatchObject({ autoEvolveEnabled: true, projectAutoActivation: false })
      await Daemon.submit(
        "policy",
        { ...target, expected: first.deployment, idempotencyKey: "grant", projectAutoActivation: true },
        true,
      )
      const approved = GenomeRepository.getPointerSync(target.scope, target.projectID)!
      expect(approved).toMatchObject({ projectAutoActivation: true, autoEvolveEnabled: true })
      await Daemon.submit(
        "policy",
        { ...target, expected: approved.deployment, idempotencyKey: "pause", autoEvolveEnabled: false },
        true,
      )
      expect(GenomeRepository.getPointerSync(target.scope, target.projectID)).toMatchObject({
        autoEvolveEnabled: false,
        projectAutoActivation: false,
      })
    },
  })
}, 30000)

test("built-in system tools are excluded by default and honor explicit operator opt-in", async () => {
  const initial = await GenomeRepository.ensureInitialized(scope)
  expect(initial.allowBuiltinToolEvolution).toBe(false)
  const defaultAssets = EffectiveGenome.listEffectiveAssetFiles({ scope: "global" })
  const expectedDefaultPaths = FactoryGenomeAssets.keys()
    .filter((key) => !FactoryGenomeAssets.isBuiltinToolPromptPath(key))
    .sort()
  expect(defaultAssets.map((entry) => entry.path)).toEqual(expectedDefaultPaths)

  await expect(
    Daemon.submit(
      "edit",
      {
        ...scope,
        expected: initial.deployment,
        idempotencyKey: "blocked-bash-edit",
        title: "Attempt bash prompt override",
        path: "prompts/tools/bash.txt",
        content: "Modified bash prompt.",
      },
      false,
    ),
  ).rejects.toMatchObject({
    status: 403,
    code: "builtin_tool_evolution_disabled",
    context: { affectedAssets: ["prompts/tools/bash.txt"] },
  })

  await Daemon.submit(
    "policy",
    {
      ...scope,
      expected: initial.deployment,
      idempotencyKey: "enable-builtin-tools",
      allowBuiltinToolEvolution: true,
    },
    true,
  )
  const enabled = GenomeRepository.getPointerSync("global")!
  expect(enabled.allowBuiltinToolEvolution).toBe(true)
  const expandedAssets = EffectiveGenome.listEffectiveAssetFiles({ scope: "global" })
  expect(expandedAssets.map((entry) => entry.path)).toEqual([...FactoryGenomeAssets.keys()].sort())

  const job = await Daemon.submit("edit", {
    ...scope,
    expected: enabled.deployment,
    idempotencyKey: "allowed-bash-edit",
    title: "Opt-in bash guidance draft",
    path: "prompts/tools/bash.txt",
    content: "Prefer structured verification output.",
  })
  const deadline = Date.now() + 15000
  while (["queued", "running"].includes(Store.get(job.operationID).state) && Date.now() < deadline) await Bun.sleep(25)
  expect(Store.get(job.operationID)).toMatchObject({
    state: "rejected",
    reasonCode: "evaluation_incomplete",
    candidateCommit: expect.stringMatching(/^[a-f0-9]{40}$/),
  })
})
