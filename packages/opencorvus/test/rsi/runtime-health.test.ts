import fs from "node:fs/promises"
import path from "node:path"
import { EffectiveGenome } from "../../src/rsi/effective-genome"
import { GenomeTreeCache } from "../../src/rsi/tree-cache"
import { rsiProject } from "./project"
import { test, expect, beforeEach, afterAll } from "bun:test"
import { GenomeRepository as Repo, createGitCommitPlumbing } from "../../src/rsi/genome-repo"
import { RsiRuntimeHealth as Health } from "../../src/rsi/runtime-health"
import { GatewayRsiDaemon as Daemon } from "../../src/rsi/gateway-daemon"
import { RsiEventFeed } from "../../src/rsi/event-feed"
import { RsiOperationStore as Store } from "../../src/rsi/operation-store"
import { RsiActivationTable as Activation, RsiOperationTable as Ops } from "../../src/rsi/rsi.sql"
import { Database, sql } from "../../src/storage/db"
import { Instance } from "../../src/project/instance"
import { resetMemoryDatabase } from "../fixture/memory"
beforeEach(async () => {
  await Daemon.stop()
  await resetMemoryDatabase()
  Store.start()
})
afterAll(async () => {
  await Daemon.stop()
  await resetMemoryDatabase()
})
test("A to B to A keeps stale outcomes separate across reopen", async () => {
  const initial = await Repo.ensureInitialized({ scope: "global" })
  const input = {
    activationID: initial.deployment.activationID,
    scopeKey: "global",
    class: "verified" as const,
    occurrenceID: "first",
    evidenceRef: "turn",
  }
  const first = await Health.record(input)
  Database.close()
  expect(await Health.record(input)).toEqual(first)
  expect(Database.use((db) => db.get<{ n: number }>(sql`SELECT count(*) n FROM rsi_runtime_health_event`))).toEqual({ n: 1 })
  const sha = createGitCommitPlumbing({
    repoDir: initial.repoPath,
    tree: new Map([["prompts/system.txt", "Historical B"]]),
    parentCommits: [],
    message: "B",
  })
  const now = Date.now()
  Database.immediateTransaction((db) => {
    db.insert(Ops)
      .values({
        id: "B",
        scope_key: "global",
        correlation_id: "B",
        idem: "import-B",
        kind: "import",
        request: {},
        state: "activated",
        phase: "import",
        commit_sha: sha,
        due_ms: now,
        created_ms: now,
        updated_ms: now,
      })
      .run()
    db.insert(Activation)
      .values({ id: "B", scope_key: "global", commit_sha: sha, prior_id: initial.deployment.activationID })
      .run()
  })
  for (const id of ["B", "A"]) {
    await Daemon.submit(
      "rollback",
      {
        scope: "global",
        projectID: null,
        expected: Repo.getPointerSync("global")!.deployment,
        idempotencyKey: id,
        targetActivationID: id === "B" ? "B" : "factory",
        reason: id,
      },
      true,
    )
  }
  expect(await Health.record({ ...input, occurrenceID: "late", class: "boot" })).toMatchObject({ class: "stale" })
})
for (const scenario of ["boot", "integrity"])
  test(scenario + " creates one project recovery activation and breaker audit", async () => {
    await using project = await rsiProject("rsi-health")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectID = Instance.project.id,
          scope = "project" as const
        const ptr = await Repo.ensureInitialized({ scope, projectID })
        const sha = createGitCommitPlumbing({
          repoDir: ptr.repoPath,
          tree: new Map([["prompts/system.txt", "Imported project"]]),
          parentCommits: [],
          message: "import",
        })
        const id = crypto.randomUUID(),
          now = Date.now()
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
              due_ms: now,
              created_ms: now,
              updated_ms: now,
            })
            .run()
          db.insert(Activation)
            .values({
              id,
              scope_key: ptr.scopeKey,
              commit_sha: sha,
              prior_id: ptr.deployment.activationID,
              recovery_id: ptr.deployment.activationID,
            })
            .run()
        })
        const active = await Daemon.submit(
          "rollback",
          {
            scope,
            projectID,
            expected: ptr.deployment,
            idempotencyKey: "load",
            targetActivationID: id,
            reason: "Load history",
          },
          true,
        )
        if (scenario === "integrity") {
          const object = path.join(ptr.repoPath, ".git", "objects", sha.slice(0, 2), sha.slice(2))
          await fs.rename(object, object + ".unavailable")
          GenomeTreeCache.clearCaches()
          expect(() => Database.immediateTransaction(() => EffectiveGenome.current({ projectID }))).toThrow()
          await Database.awaitEffectIdle(15000)
          expect(
            Database.use((db) =>
              db.get<{ class: string; evidence_ref: string }>(
                sql`SELECT class,evidence_ref FROM rsi_runtime_health_event WHERE activation_id=${active.activationID}`,
              ),
            ),
          ).toEqual({ class: "resolve", evidence_ref: sha })
        } else
          for (const occurrenceID of ["1", "2", "3", "3"])
            await Health.record({
              scopeKey: ptr.scopeKey,
              activationID: active.activationID!,
              occurrenceID,
              class: "boot",
              evidenceRef: "boot-" + occurrenceID,
            })
        expect(Repo.getPointerSync(scope, projectID)?.deployment).toMatchObject({ commitSha: "factory", revision: 3 })
        expect(RsiEventFeed.page({ after: 0, limit: 10 }).events.map((e) => e.kind)).toEqual(["rollback", "breaker"])
      },
    })
  })
