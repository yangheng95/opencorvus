import { describe, expect, test } from "bun:test"
import { ExpertSquadManifestV2Schema } from "@opencorvus-ai/sdk/expert-squad-manifest-v2"
import { Config } from "../src/config/config"
import { Instance } from "../src/project/instance"
import { ProjectTable } from "../src/project/project.sql"
import { RsiEventFeed } from "../src/rsi/event-feed"
import { RsiOperationStore } from "../src/rsi/operation-store"
import { activation as lookupActiveRsiActivation } from "../src/rsi/publication-commit"
import { RsiActivationTable, RsiAuditLogTable, RsiEventTable, RsiOperationTable } from "../src/rsi/rsi.sql"
import { domainError, GenomeGitError, RsiDomainError } from "../src/rsi/types"
import { Server } from "../src/server/server"
import { Database, eq } from "../src/storage/db"
import { UsageLedger } from "../src/usage"
import { tmpdir } from "./fixture/fixture"

describe("Harness Slices K–L real-machine audit positive contract regressions", () => {
  test("K-01: deleting a project retires its RSI scope_key under the deleted generation so recreated projects start clean", async () => {
    await using dir = await tmpdir({ git: true })
    const projectID = await Instance.provide({
      directory: dir.path,
      fn: () => Instance.project.id,
    })
    const liveScopeKey = `project:${projectID}`
    const oldGeneration = Database.use((db) =>
      db.select({ generation: ProjectTable.generation }).from(ProjectTable).where(eq(ProjectTable.id, projectID)).get(),
    )!.generation

    const opID = crypto.randomUUID()
    const activationID = opID
    const auditID = crypto.randomUUID()
    const now = Date.now()
    Database.immediateTransaction((db) => {
      db.insert(RsiOperationTable)
        .values({
          id: opID,
          scope_key: liveScopeKey,
          correlation_id: opID,
          idem: "k01-policy-idem",
          kind: "policy",
          request: { scope: "project", projectID, idempotencyKey: "k01-policy-idem" },
          state: "done",
          phase: "done",
          due_ms: now,
          created_ms: now,
          updated_ms: now,
        })
        .run()
      db.insert(RsiActivationTable)
        .values({
          id: activationID,
          scope_key: liveScopeKey,
          commit_sha: "factory",
        })
        .run()
      db.insert(RsiAuditLogTable)
        .values({
          id: auditID,
          scope_key: liveScopeKey,
          scope: "project",
          project_id: projectID,
          actor: "user",
          action: "policy_update",
          title: "policy",
          summary: "updated",
          modules: [],
          details: {},
          status: "ok",
          cost_usd: 0,
          time_created: now,
          time_updated: now,
        })
        .run()
      RsiOperationStore.settleUnavailableScopes(db, projectID)
    })

    const retiredOp = Database.use((db) =>
      db
        .select({ scope_key: RsiOperationTable.scope_key, idem: RsiOperationTable.idem, result: RsiOperationTable.result })
        .from(RsiOperationTable)
        .where(eq(RsiOperationTable.id, opID))
        .get(),
    )
    const retiredAudit = Database.use((db) =>
      db
        .select({ scope_key: RsiAuditLogTable.scope_key, project_id: RsiAuditLogTable.project_id })
        .from(RsiAuditLogTable)
        .where(eq(RsiAuditLogTable.id, auditID))
        .get(),
    )

    expect(retiredOp?.scope_key).toBe(liveScopeKey)
    expect(retiredOp?.idem).toBe(`retired:${oldGeneration}:k01-policy-idem`)
    expect((retiredOp?.result as { retiredProjectGeneration?: string } | null)?.retiredProjectGeneration).toBe(
      oldGeneration,
    )
    expect(retiredAudit).toEqual({ scope_key: liveScopeKey, project_id: null })
    expect(() => Database.use((db) => lookupActiveRsiActivation(db, liveScopeKey, activationID))).toThrow(
      RsiDomainError,
    )
  })

  test("K-02: global-memory purpose records tokens in global usage with null session attribution leaving empty sessions at zero", async () => {
    await using dir = await tmpdir({ git: true })
    const app = Server.App()
    const dirQ = encodeURIComponent(dir.path)

    const draftRes = await app.request(`/mission/draft?directory=${dirQ}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        productPillar: "work",
        title: "K-02 empty draft",
        request: "Idle draft",
      }),
    })
    expect(draftRes.status).toBe(200)
    const draft = (await draftRes.json()) as { sessionID: string }

    const beforeRes = await app.request("/global/usage?period=day&timeZone=UTC")
    expect(beforeRes.status).toBe(200)
    const beforeGlobal = (await beforeRes.json()) as { current: { summary: { tokens: { total: number } } } }
    UsageLedger.record({
      providerID: "deepseek",
      modelID: "deepseek-flash",
      purpose: "global-memory",
      tokens: { input: 300, output: 120, reasoning: 0, cache: { read: 0, write: 0 }, total: 420 },
      costUSD: 0.0001,
      billing: { status: "priced", costUSD: 0.0001 },
    })
    const afterRes = await app.request("/global/usage?period=day&timeZone=UTC")
    expect(afterRes.status).toBe(200)
    const afterGlobal = (await afterRes.json()) as { current: { summary: { tokens: { total: number } } } }
    const draftUsageRes = await app.request(`/session/${encodeURIComponent(draft.sessionID)}/usage?directory=${dirQ}`)
    expect(draftUsageRes.status).toBe(200)
    const draftUsage = (await draftUsageRes.json()) as { calls: number; tokens: { total: number } }

    expect(afterGlobal.current.summary.tokens.total - beforeGlobal.current.summary.tokens.total).toBe(420)
    expect(draftUsage.calls).toBe(0)
    expect(draftUsage.tokens.total).toBe(0)
  })

  test("K-03: GenomeGitError maps to genome_corrupt domain error with diagnostic message instead of provider_unavailable", () => {
    const err = new GenomeGitError({
      repoPath: "C:\\tmp\\genome",
      command: "update-ref",
      message: "Genome git update-ref failed: cannot lock ref",
    })
    const mapped = domainError(err)
    expect(mapped).toBeInstanceOf(RsiDomainError)
    expect(mapped.code).toBe("genome_corrupt")
    expect(mapped.message).toBe("Genome git update-ref failed: cannot lock ref")
  })

  test("K-04: PATCH /mission/:missionID/archive with archived=false on an unarchived Mission draft returns 200 idempotently", async () => {
    await using dir = await tmpdir({ git: true })
    const app = Server.App()
    const dirQ = encodeURIComponent(dir.path)

    const created = await app.request(`/mission/draft?directory=${dirQ}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        productPillar: "work",
        title: "K-04 unarchived draft",
        request: "Verify restore idempotency",
      }),
    })
    expect(created.status).toBe(200)
    const draft = (await created.json()) as { missionID: string; archivedAt?: number | null }

    const restored = await app.request(`/mission/${encodeURIComponent(draft.missionID)}/archive?directory=${dirQ}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ archived: false }),
    })
    expect(restored.status).toBe(200)
    const restoredBody = (await restored.json()) as { missionID: string; archivedAt?: number | null }
    expect(restoredBody.missionID).toBe(draft.missionID)
    expect(restoredBody.archivedAt ?? null).toBeNull()
  })

  test("K-05: Config.Info rejects malformed habit_guard.model and accepts valid provider/model references", () => {
    const invalid = Config.Info.safeParse({ habit_guard: { model: "no-slash" } })
    expect(invalid.success).toBe(false)
    if (!invalid.success) {
      expect(invalid.error.issues[0]?.message).toBe('Model must be in the format "provider/model".')
    }

    const valid = Config.Info.safeParse({ habit_guard: { model: "deepseek/deepseek-flash" } })
    expect(valid.success).toBe(true)
  })

  test("K-07: RsiEventFeed projects incremented deploymentAfter revision on policy_update events", () => {
    const scopeKey = `project:k07-${crypto.randomUUID()}`
    const opID = crypto.randomUUID()
    const auditID = crypto.randomUUID()
    const activationID = crypto.randomUUID()
    const now = Date.now()
    const expected = { scopeKey, activationID, commitSha: "factory", revision: 1 }

    Database.immediateTransaction((db) => {
      db.insert(RsiOperationTable)
        .values({
          id: opID,
          scope_key: scopeKey,
          correlation_id: opID,
          idem: `k07-${opID}`,
          kind: "policy",
          request: { scope: "project", projectID: scopeKey.slice(8), expected, idempotencyKey: `k07-${opID}` },
          state: "done",
          phase: "done",
          due_ms: now,
          created_ms: now,
          updated_ms: now,
        })
        .run()
      db.insert(RsiAuditLogTable)
        .values({
          id: auditID,
          scope_key: scopeKey,
          scope: "project",
          project_id: null,
          actor: "user",
          action: "policy_update",
          title: "policy",
          summary: "Policy updated",
          modules: [],
          details: { reasonCode: "policy_updated" },
          status: "ok",
          cost_usd: 0,
          time_created: now,
          time_updated: now,
        })
        .run()
      db.insert(RsiEventTable)
        .values({
          audit_id: auditID,
          op_id: opID,
          kind: "audit",
        })
        .run()
    })

    const page = RsiEventFeed.page({ scope: "project", projectID: scopeKey.slice(8), after: 0, limit: 50 })
    const event = page.events.find((item) => item.auditID === auditID)
    expect(event?.deploymentBefore).toEqual(expected)
    expect(event?.deploymentAfter).toEqual({ ...expected, revision: 2 })
  })

  test("K-08: malformed JSON to /global/rsi/policy returns the declared RSI domain-error object envelope", async () => {
    const app = Server.App()
    const res = await app.request("/global/rsi/policy", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: "{bad-json",
    })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error?: { code?: string; retryable?: boolean; correlationID?: string } }
    expect(body.error?.code).toBe("invalid_request")
    expect(body.error?.retryable).toBe(false)
    expect(typeof body.error?.correlationID).toBe("string")
  })

  test("K-10: ExpertSquadManifestV2Schema rejects whitespace-only labels and accepts trimmed nonblank labels", () => {
    const base = {
      schema_version: 2 as const,
      namespace: "local-audit",
      id: "slice-k-review",
      label: "   ",
      version: "2026.12.26.1",
      product_pillars: ["work" as const],
      readme: "README.md" as const,
      selector: {
        summary: "Review ledger outputs",
        selection_guidance: "Use when checking quarterly ledgers",
        instructions: "selector.md" as const,
      },
      capability_sets: {},
      capability_projection: {
        scheduler: { base_role: "orchestrator" as const, capability_refs: [] },
        agents: {
          analyst: { label: "Analyst", base_role: "build", capability_refs: [] },
        },
        virtual_workflows: {},
      },
    }

    const whitespaceLabel = ExpertSquadManifestV2Schema.safeParse(base)
    expect(whitespaceLabel.success).toBe(false)

    const validManifest = ExpertSquadManifestV2Schema.safeParse({ ...base, label: "Slice K Review" })
    expect(validManifest.success).toBe(true)
  })

  test("L-06 backend: PUT /global/user-memory returns structured global_user_memory_capacity_exceeded issue when over budget", async () => {
    const app = Server.App()
    const currentRes = await app.request("/global/user-memory")
    expect(currentRes.status).toBe(200)
    const current = (await currentRes.json()) as { revision: number }
    const oversized = "季度报表需留存。".repeat(800)

    const res = await app.request("/global/user-memory", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: oversized, expectedRevision: current.revision }),
    })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error?: Array<{ code?: string; message?: string }> }
    const capacityIssue = body.error?.find((issue) => issue.code === "global_user_memory_capacity_exceeded")
    expect(capacityIssue?.code).toBe("global_user_memory_capacity_exceeded")
    expect(capacityIssue?.message).toContain("Personal preferences exceed token budget")
  })
})
