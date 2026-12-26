import { afterEach, beforeEach, expect, test } from "bun:test"
import { reflectiveLessons } from "../../src/rsi/reflective-lessons"
import { RsiOperationStore as Store } from "../../src/rsi/operation-store"
import { RsiActivationTable, RsiGenomeGenerationTable, RsiOperationTable } from "../../src/rsi/rsi.sql"
import { Database } from "../../src/storage/db"
import { resetMemoryDatabase } from "../fixture/memory"

beforeEach(resetMemoryDatabase)
afterEach(resetMemoryDatabase)
const day = 86400000
function event(id: string, reason: string, kind = "evolve", age = 0) {
  const now = Date.now() - age * day
  Database.immediateTransaction((db) => {
    const op = db
      .insert(RsiOperationTable)
      .values({
        id,
        correlation_id: id,
        kind,
        scope_key: "global",
        idem: id,
        request: { qualification: { secret: "private" } },
        result: { proposal: "private" },
        state: "queued",
        phase: "queued",
        created_ms: now,
        updated_ms: now,
        due_ms: now,
      })
      .returning()
      .get()
    if (kind !== "evolve")
      db.insert(RsiActivationTable)
        .values({
          id,
          scope_key: "global",
          commit_sha: "factory",
          prior_id: "withdrawn",
        })
        .run()
    Store.finish(db, op, kind === "evolve" ? "rejected" : "activated", reason, {
      event: kind === "evolve" ? "audit" : kind === "rollback" ? "rollback" : "breaker",
      audit: { now, title: "private", summary: "private", modules: ["prompt"] },
      details: { review: "private" },
    })
  })
}

test("categorical lessons merge equivalent outcomes in the lookback window and exclude the active correlation", () => {
  event("old", "invalid_genome", "evolve", 31)
  event("yesterday", "invalid_genome", "evolve", 1)
  event("today", "invalid_genome")
  event("active", "tier_exceeded")
  event("unknown", "free-form reason")
  expect(reflectiveLessons("global", "active")).toEqual([
    {
      kind: "rejected",
      reasonCode: "rejected",
      modules: ["prompt"],
      tier: null,
      origin: null,
      criticVerdict: null,
      count: 1,
      ageDays: 0,
    },
    {
      kind: "rejected",
      reasonCode: "invalid_genome",
      modules: ["prompt"],
      tier: null,
      origin: null,
      criticVerdict: null,
      count: 2,
      ageDays: 0,
    },
  ])
})

test("rollback and breaker lessons describe the prior activation's withdrawn generation", () => {
  Database.immediateTransaction((db) => {
    const now = Date.now()
    db.insert(RsiOperationTable)
      .values({
        id: "withdrawn",
        correlation_id: "first",
        idem: "prior",
        kind: "import",
        request: {},
        scope_key: "global",
        state: "activated",
        phase: "activated",
        created_ms: now,
        updated_ms: now,
        due_ms: now,
      })
      .run()
    db.insert(RsiActivationTable).values({ id: "withdrawn", scope_key: "global", commit_sha: "previous" }).run()
    db.insert(RsiGenomeGenerationTable)
      .values({
        scope_key: "global",
        commit_sha: "previous",
        scope: "global",
        parent_commits: [],
        tier: 2,
        origin: "slow_evolve",
        title: "private",
        hypothesis: "private",
        status: "active",
        critic_verdict: "approved",
        holdout_pass_rate: 0.9,
        changed_assets: [{ kind: "skill", key: "private", action: "added", bytesDelta: 42 }],
      })
      .run()
  })
  event("undo", "rolled_back", "rollback")
  event("break", "circuit_breaker_rollback", "circuit_break")
  const facts: Omit<ReturnType<typeof reflectiveLessons>[number], "reasonCode" | "kind"> = { modules: ["skill"], tier: 2, origin: "slow_evolve", criticVerdict: "approved", count: 1, ageDays: 0 }
  expect(reflectiveLessons("global", "active")).toEqual([
    { kind: "circuit_break", reasonCode: "circuit_breaker_rollback", ...facts },
    { kind: "rollback", reasonCode: "rolled_back", ...facts },
  ])
})

test("the latest 128 receipts compress to at most eight categorical groups", () => {
  Database.immediateTransaction(() => {
    for (let i = 0; i < 130; i++) event("event-" + i, "invalid_genome")
  })
  expect(reflectiveLessons("global", "active")[0]?.count).toBe(128)
  for (const code of [
    "no_proposal",
    "no_changes",
    "tier_exceeded",
    "critic_rejected",
    "critic_inconclusive",
    "insufficient_evidence",
    "evaluation_incomplete",
    "module_scope_exceeded",
  ])
    event(code, code)
  expect(reflectiveLessons("global", "active")).toHaveLength(8)
})
