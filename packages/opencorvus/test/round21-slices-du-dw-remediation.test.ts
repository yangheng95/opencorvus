import "@/application/composition"
import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "./fixture/fixture"
import { Server } from "@/server/server"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { Session } from "@/session"
import { Database, eq } from "@/storage/db"
import { ControlMessageInput } from "@/control/message-schema"
import { ChannelIngressInput } from "@/channel/ingress/schema"
import { GlobalUserMemory } from "@/memory/global-user-memory"
import {
  ensureEnvelopeInTransaction,
  readStoredEnvelope,
  writeGlobalEnvelope,
} from "@/memory/global-user-memory-facts"
import { ProjectMemory } from "@/memory/project-memory"
import { envelopeInTransaction, storedEnvelope, writeEnvelope } from "@/memory/project/document-store"
import { Ownership } from "@/engine/ownership"
import { Global } from "@/global"
import { removeSubagentWorktree } from "@/session/subagent-worktree-cleanup"
import {
  serverHealth,
  setStartupRecoveryHealth,
  markStartupRecoveryDirectoryConverged,
} from "@/server/health"
import { EngineGit, ensureGitProjectMetadata, GitCheckpointInputConflictError } from "@/engine/git"
import { createEngineGitCheckpointTask } from "./fixture/engine-git"
import { requireTask } from "@/engine/store"
import { compileBoard } from "@/workbench/board"
import { SessionStatus } from "@/session/status"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionPromptOwnerTable } from "@/session/session.sql"
import { Ripgrep } from "@/file/ripgrep"
import { readSessionStats } from "@/usage/session-stats"
import { ProviderUnmeasuredAttemptTable } from "@/usage/usage.sql"
import { Identifier } from "@/id/id"
import { assertCanonicalCliSessionID, CliValidationTypeError } from "@/cli/error"
import { truncateDocumentSummary } from "@/artifact-space/classify"
import { ProviderInUseByAutomationError, removeProvider } from "@/provider/removal"
import { AutomationService } from "@/scheduler/automation-service"
import { AutomationTable } from "@/scheduler/automation.sql"
import { ensureScheduledAutomationFireFrontierInTransaction } from "@/scheduler/automation-fire-frontier"
import { ProjectTable } from "@/project/project.sql"
import { EngineControlActivationLeaseTable } from "@/engine/engine.sql"
import { hostGit } from "@/util/git"

async function jsonRequest(
  directory: string | undefined,
  method: string,
  urlPath: string,
  body?: unknown,
  headers?: Record<string, string>,
) {
  const init: RequestInit = {
    method,
    headers: {
      ...(directory ? { "x-opencorvus-directory": directory } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  }
  return Server.App().request(urlPath, init)
}

describe("Round 21 Slices DU–DW + DX-08 positive contracts", () => {
  test("DU-01, DU-02, DU-05, DU-06: Gateway session validation, create_session idempotency, lone surrogate rejection, and 410 OpenAPI parity", async () => {
    await using projectA = await tmpdir({ git: true })
    await using projectB = await tmpdir({ git: true })

    // DU-05: Lone UTF-16 surrogates rejected by both ControlMessageInput and ChannelIngressInput, valid surrogate pairs accepted
    expect(ControlMessageInput.safeParse({ surface: "gateway", text: "ok \ud800" }).success).toBe(false)
    expect(ControlMessageInput.safeParse({ surface: "panel", text: "ok", user_id: "u\ud800" }).success).toBe(false)
    expect(ControlMessageInput.safeParse({ surface: "panel", text: "hello 🚀" }).success).toBe(true)
    expect(
      ControlMessageInput.safeParse({ surface: "gateway", text: "hi", taskID: "tsk_1", sessionID: "ses_1" }).success,
    ).toBe(false)
    expect(
      ChannelIngressInput.safeParse({
        platform: "slack",
        channel: "C1",
        thread: "T1",
        request_id: "req-1",
        text: "bad \ud800",
      }).success,
    ).toBe(false)
    expect(
      ChannelIngressInput.safeParse({
        platform: "slack",
        channel: "C1",
        thread: "T1",
        request_id: "req-1",
        text: "good 🚀",
      }).success,
    ).toBe(true)

    // DU-01: Gateway control message with nonexistent / archived / cross-project sessionID rejects explicitly instead of creating a new session
    const otherSession = await Instance.provide({
      directory: projectB.path,
      fn: () => Session.create({ kind: "assistant", title: "Project B session" }),
    })
    const archivedSession = await Instance.provide({
      directory: projectA.path,
      fn: async () => {
        const s = await Session.create({ kind: "assistant", title: "Archived session" })
        await Session.setArchived({ sessionID: s.id, time: Date.now() })
        return s
      },
    })
    const beforeCountA = await Instance.provide({
      directory: projectA.path,
      fn: async () => (await Array.fromAsync(Session.list())).length,
    })

    const missingRes = await jsonRequest(projectA.path, "POST", "/gateway/control/message", {
      text: "hello",
      sessionID: Identifier.ascending("session"),
    })
    expect(missingRes.status).toBe(404)

    const crossProjectRes = await jsonRequest(projectA.path, "POST", "/gateway/control/message", {
      text: "hello",
      sessionID: otherSession.id,
    })
    expect(crossProjectRes.status).toBe(404)

    const archivedRes = await jsonRequest(projectA.path, "POST", "/gateway/control/message", {
      text: "hello",
      sessionID: archivedSession.id,
    })
    expect(archivedRes.status).toBe(400)
    expect((await archivedRes.json()).name).toBe("SessionInboxEditUnsupportedError")

    const afterCountA = await Instance.provide({
      directory: projectA.path,
      fn: async () => (await Array.fromAsync(Session.list())).length,
    })
    expect(afterCountA).toBe(beforeCountA)

    // DU-02: POST /gateway/control/action create_session honors Idempotency-Key / X-Request-Id
    const idempKey = `r21-create-session-${crypto.randomUUID()}`
    const firstCreate = await jsonRequest(
      projectA.path,
      "POST",
      "/gateway/control/action",
      { action: "create_session" },
      { "Idempotency-Key": idempKey },
    )
    expect(firstCreate.status).toBe(200)
    const firstPayload = JSON.parse((await firstCreate.json()).output) as { session_id: string }

    const secondCreate = await jsonRequest(
      projectA.path,
      "POST",
      "/gateway/control/action",
      { action: "create_session" },
      { "X-Request-Id": idempKey },
    )
    expect(secondCreate.status).toBe(200)
    const secondPayload = JSON.parse((await secondCreate.json()).output) as { session_id: string }
    expect(secondPayload.session_id).toBe(firstPayload.session_id)

    // DU-06: OpenAPI spec declares 410 on /gateway/control/message and 409 on /expert-squad/inspect + /settings/detail
    const openapi = (await Server.openapi()) as {
      paths: Record<string, Record<string, { responses?: Record<string, unknown> }>>
    }
    expect(openapi.paths["/gateway/control/message"]?.post?.responses?.["410"]).toBeDefined()
    expect(openapi.paths["/expert-squad/inspect"]?.get?.responses?.["409"]).toBeDefined()
    expect(openapi.paths["/expert-squad/settings/detail"]?.get?.responses?.["409"]).toBeDefined()
  })

  test("DU-03: Global and Project memory organizer leases reclaim dead process owners while preserving live owners", async () => {
    await using project = await tmpdir({ git: true })
    const projectID = await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Instance.ensureRegistered()
        return Instance.project.id
      },
    })

    const deadOccurrenceID = `dead-proc-${crypto.randomUUID()}`
    const now = Date.now()
    const futureExpiry = now + 10 * 60_000

    // Seed a durable runtime_process receipt for the dead prior process + global organizer lease owned by deadOccurrenceID
    Database.immediateTransaction((db) => {
      db.insert(EngineControlActivationLeaseTable)
        .values({
          id: Identifier.ascending("activity"),
          target: "runtime_process",
          target_id: deadOccurrenceID,
          owner_occurrence_id: JSON.stringify({
            pid: 999_999,
            processInstanceID: `dead-instance-${deadOccurrenceID}`,
            occurrenceID: deadOccurrenceID,
          }),
          time_activated: now - 60_000,
          expires_at: Number.MAX_SAFE_INTEGER,
        })
        .run()
      const env = ensureEnvelopeInTransaction(db)
      writeGlobalEnvelope(db, {
        ...env,
        status: "organizing",
        organizerLease: {
          id: "lease-dead-global",
          revision: env.revision,
          expiresAt: futureExpiry,
          ownerOccurrenceID: deadOccurrenceID,
        },
      })
    })
    // Live observation keeps the lease intact
    const liveCheck = GlobalUserMemory.reclaimDeadLease(() => "exact_live")
    expect(liveCheck.reclaimed).toBe(false)
    expect(Database.use((db) => readStoredEnvelope(db)?.status)).toBe("organizing")

    // Dead observation reclaims the lease immediately
    const deadCheck = GlobalUserMemory.reclaimDeadLease(() => "dead_or_reused")
    expect(deadCheck.reclaimed).toBe(true)
    expect(Database.use((db) => readStoredEnvelope(db)?.organizerLease)).toBeUndefined()

    // Horizontal: Project memory organizer lease follows the exact same process-liveness reclaim
    Database.immediateTransaction((db) => {
      const env = envelopeInTransaction(db, projectID)
      writeEnvelope(db, projectID, {
        ...env,
        status: "organizing",
        organizerLease: {
          id: "lease-dead-project",
          availabilityGeneration: env.availabilityGeneration,
          revision: env.revision,
          expiresAt: futureExpiry,
          ownerOccurrenceID: deadOccurrenceID,
        },
      })
    })
    expect(ProjectMemory.reclaimDeadOrganizerLeases(() => "exact_live").reclaimed).toEqual([])
    expect(ProjectMemory.reclaimDeadOrganizerLeases(() => "dead_or_reused").reclaimed).toContain(projectID)
    expect(Database.use((db) => storedEnvelope(db, projectID)?.organizerLease)).toBeUndefined()
  })

  test("DU-04: Project memory HTTP routes enforce strict query parameters and reject malformed JSON bodies with 400", async () => {
    await using project = await tmpdir({ git: true })
    await Instance.provide({ directory: project.path, fn: () => Instance.ensureRegistered() })

    const badGet = await jsonRequest(project.path, "GET", "/experimental/project-memory?duUnknown=1")
    expect(badGet.status).toBe(400)

    const badOrgQuery = await jsonRequest(project.path, "POST", "/experimental/project-memory/organize?duUnknown=1")
    expect(badOrgQuery.status).toBe(400)

    const badOrgJson = await jsonRequest(project.path, "POST", "/experimental/project-memory/organize", '{"bad":')
    expect(badOrgJson.status).toBe(400)

    const badRollouts = await jsonRequest(project.path, "GET", "/experimental/project-memory/rollouts?duUnknown=1")
    expect(badRollouts.status).toBe(400)

    const badDelete = await jsonRequest(
      project.path,
      "DELETE",
      "/experimental/project-memory/rollouts/ses_nonexistent?duUnknown=1",
    )
    expect(badDelete.status).toBe(400)

    const badAck = await jsonRequest(project.path, "POST", "/experimental/project-memory/notice/acknowledge", {
      generation: "g1",
      extra: true,
    })
    expect(badAck.status).toBe(400)
  })

  test("DV-01: Subagent worktree cleanup removes sandbox registration and Ownership resolves missing nested temp paths", async () => {
    await using project = await tmpdir({ git: true })
    const projectID = await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Instance.ensureRegistered()
        return Instance.project.id
      },
    })

    const tempRoot = await Global.createTemporaryDirectory("subagent-worktree-")
    const wtDir = path.join(tempRoot, "wt")
    await fs.mkdir(wtDir, { recursive: true })
    await Project.addSandbox(projectID, wtDir)
    expect(Project.get(projectID)?.sandboxes.some((s) => Project.samePath(s, wtDir))).toBe(true)

    await removeSubagentWorktree(project.path, wtDir, { projectID })
    expect(Project.get(projectID)?.sandboxes.some((s) => Project.samePath(s, wtDir))).toBe(false)

    // Even when both wtDir AND its parent tempRoot are gone, Ownership.Worktree.compareIdentity returns "different" (not ENOENT 503)
    const presentIdentity = await Ownership.Worktree.observeIdentity(project.path, "test-present")
    const comparison = await Ownership.Worktree.compareIdentity(presentIdentity, wtDir, "test-missing-parent")
    expect(comparison).toBe("different")
  })

  test("DV-02: Startup recovery degradation surfaces on serverHealth and dead prompt owner projects Recovery pending on Task board", async () => {
    await using project = await tmpdir({ git: true })
    try {
      setStartupRecoveryHealth({
        status: "degraded",
        attempted: 2,
        initialized: 1,
        failures: [{ directory: project.path, error: "plugin init timeout" }],
      })
      const degraded = await serverHealth()
      expect(degraded.healthy).toBe(false)
      expect(degraded.startupRecovery?.status).toBe("degraded")
      expect(degraded.startupRecovery?.failures).toHaveLength(1)

      markStartupRecoveryDirectoryConverged(project.path)
      const converged = await serverHealth()
      expect(converged.healthy).toBe(true)
      expect(converged.startupRecovery).toBeUndefined()
    } finally {
      setStartupRecoveryHealth(undefined)
    }

    // Dead PID prompt owner on running Task projects Recovery pending
    const board = await Instance.provide({
      directory: project.path,
      fn: async () => {
        await ensureGitProjectMetadata(project.path)
        const taskID = await createEngineGitCheckpointTask({
          projectPath: project.path,
          title: "DV02 recovery task",
        })
        const task = requireTask(taskID)
        const deadPid = 999_999
        Database.immediateTransaction((db) => {
          db.insert(SessionPromptOwnerTable)
            .values({
              session_id: task.session_id!,
              project_id: Instance.project.id,
              directory: project.path,
              owner_pid: deadPid,
              owner_process_instance_id: "dead-instance",
              owner_occurrence_id: "dead-occ",
              generation: "gen-dead",
              active_input_message_id: Identifier.ascending("message"),
              time_acquired: Date.now() - 10_000,
            })
            .onConflictDoNothing()
            .run()
        })
        using _obs = SessionPromptOwner.TestHooks.installOwnerObservation(() => "dead_or_reused")
        SessionStatus.set(task.session_id!, { type: "streaming" })
        try {
          return compileBoard({ taskID: task.id })
        } finally {
          SessionStatus.set(task.session_id!, { type: "idle" })
        }
      },
    })
    expect(board.overview.headline).toBe("Recovery pending")
  })

  test("DV-04: EngineGit.commitAcceptanceRound replays identical verdict and throws GitCheckpointInputConflictError on conflicting verdict", async () => {
    await using project = await tmpdir({ git: true })
    await fs.writeFile(path.join(project.path, "base.txt"), "base\n")
    await hostGit(["add", "base.txt"], { cwd: project.path })
    await hostGit(["commit", "-m", "add base"], { cwd: project.path })

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await ensureGitProjectMetadata(project.path)
        const taskID = await createEngineGitCheckpointTask({
          projectPath: project.path,
          title: "DV04 acceptance task",
        })
        await EngineGit.prepare(requireTask(taskID))
        const task = requireTask(taskID)
        const first = await EngineGit.commitAcceptanceRound({
          task,
          iteration: 1,
          verdict: { verdict: "rejected", summary: "Missing check", rejection_count: 1 },
          declaredChangedFiles: ["base.txt"],
        })
        expect(first.mode).toBe("created_commit")
        expect(first.commit).toBeTruthy()

        const exactReplay = await EngineGit.commitAcceptanceRound({
          task,
          iteration: 1,
          verdict: { verdict: "rejected", summary: "Missing check", rejection_count: 1 },
          declaredChangedFiles: ["base.txt"],
        })
        expect(exactReplay.mode).toBe("created_commit")
        expect(exactReplay.commit).toBe(first.commit)

        await fs.writeFile(path.join(project.path, "edit.txt"), "edited\n")
        await expect(
          EngineGit.commitAcceptanceRound({
            task,
            iteration: 1,
            verdict: { verdict: "accepted", summary: "Looks good", rejection_count: 0 },
            declaredChangedFiles: ["edit.txt"],
          }),
        ).rejects.toBeInstanceOf(GitCheckpointInputConflictError)
      },
    })
  })

  test("DW-01 & DW-02: Provider removal blocks active automation bindings with 409 and failed global automation preflight leaks zero projects", async () => {
    const providerID = `r21auto_${crypto.randomUUID().slice(0, 8)}`
    const automationID = Identifier.ascending("automation")
    const now = Date.now()
    Database.immediateTransaction((db) => {
      const row = {
        id: automationID,
        definition_id: automationID,
        revision: 1,
        project_id: null,
        session_id: null,
        name: "R21 active provider binding",
        kind: "recurring" as const,
        scope: "global" as const,
        status: "active" as const,
        prompt: "Reply ok",
        recurrence: "DTSTART:20301230T000000Z\nRRULE:FREQ=DAILY",
        agent: "default",
        model_provider_id: providerID,
        model_id: "m",
        reasoning_effort: null,
        execution_mode: "worktree" as const,
        time_created: now,
        time_updated: now,
      }
      db.insert(AutomationTable).values(row).run()
      const inserted = db.select().from(AutomationTable).where(eq(AutomationTable.id, automationID)).get()!
      ensureScheduledAutomationFireFrontierInTransaction(db, inserted, Date.UTC(2030, 11, 30, 0, 0, 0), now)
    })

    try {
      // DW-01: Deleting provider globally is rejected with ProviderInUseByAutomationError (409)
      await expect(removeProvider({ providerID, scope: "global" })).rejects.toBeInstanceOf(ProviderInUseByAutomationError)
      const httpRes = await jsonRequest(undefined, "DELETE", `/global/providers/${providerID}`)
      expect(httpRes.status).toBe(409)
      expect((await httpRes.json()).name).toBe("ProviderInUseByAutomationError")

      // DW-02: Running the global automation with unresolvable model records failed run without creating a ghost project
      const projectsBefore = Database.use((db) => db.select({ id: ProjectTable.id }).from(ProjectTable).all()).length
      const runs = await AutomationService.runNow(automationID)
      expect(runs).toHaveLength(1)
      expect(runs[0]?.outcome).toBe("failed")
      expect(runs[0]?.targetProjectId).toBeNull()
      const projectsAfter = Database.use((db) => db.select({ id: ProjectTable.id }).from(ProjectTable).all()).length
      expect(projectsAfter).toBe(projectsBefore)
    } finally {
      await AutomationService.remove(automationID, automationID)
    }
  })

  test("DW-04: Ripgrep host search and candidate walk respect .gitignore even with positive glob=*.txt", async () => {
    await using project = await tmpdir({ git: true })
    await fs.writeFile(path.join(project.path, ".gitignore"), "ignored.txt\n")
    await fs.writeFile(path.join(project.path, "ignored.txt"), "DWNEEDLE ignored\n")
    await fs.writeFile(path.join(project.path, "plain.txt"), "DWNEEDLE plain\n")

    const matches = await Ripgrep.searchHost({
      cwd: project.path,
      pattern: "DWNEEDLE",
      glob: ["*.txt"],
    })
    expect(matches.map((m) => m.path.text)).toEqual(["plain.txt"])

    const candidates = await Array.fromAsync(
      Ripgrep.hostCandidates({
        cwd: project.path,
        pattern: "DWNEEDLE",
        glob: ["*.txt"],
      }),
    )
    expect(candidates).toEqual(["plain.txt"])
  })

  test("DW-05: PATCH /config distinguishes stored ConfigInvalidError (409) from invalid incoming patch (400)", async () => {
    await using project = await tmpdir({ git: true })
    const cfgPath = path.join(project.path, ".opencorvus", "opencorvus.jsonc")
    await fs.mkdir(path.dirname(cfgPath), { recursive: true })
    await fs.writeFile(cfgPath, '{"model": 234}\n')

    const storedInvalidRes = await jsonRequest(project.path, "PATCH", "/config", {
      share: "manual",
    })
    expect(storedInvalidRes.status).toBe(409)
    expect((await storedInvalidRes.json()).name).toBe("ConfigInvalidError")

    await fs.writeFile(cfgPath, "{}\n")
    const badPatchRes = await jsonRequest(project.path, "PATCH", "/config", {
      model: 234,
    })
    expect(badPatchRes.status).toBe(400)
  })

  test("DW-06 & DW-07: RSI policy classifies present malformed expected as 400 and unknown projectID on logs/events as 404", async () => {
    await using project = await tmpdir({ git: true })
    const projectID = await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Instance.ensureRegistered()
        return Instance.project.id
      },
    })

    // Missing expected -> 428
    const missingRes = await jsonRequest(undefined, "PATCH", "/global/rsi/policy", {
      scope: "project",
      projectID,
      idempotencyKey: "dw06-missing",
      autoEvolveEnabled: false,
    })
    expect(missingRes.status).toBe(428)

    // Present malformed falsy & truthy expected -> all 400 invalid_request
    for (const badExpected of [false, 0, "", null, [], {}, "invalid"]) {
      const res = await jsonRequest(undefined, "PATCH", "/global/rsi/policy", {
        scope: "project",
        projectID,
        expected: badExpected,
        idempotencyKey: `dw06-${String(badExpected)}`,
        autoEvolveEnabled: false,
      })
      expect(res.status).toBe(400)
      expect((await res.json()).error.code).toBe("invalid_request")
    }

    // DW-07: Unknown projectID returns 404 project_not_found on logs and events
    const unknownID = `prj_unknown_${crypto.randomUUID().slice(0, 8)}`
    for (const route of [`/global/rsi/logs?projectID=${unknownID}`, `/global/rsi/events?projectID=${unknownID}`]) {
      const res = await jsonRequest(undefined, "GET", route)
      expect(res.status).toBe(404)
      expect((await res.json()).error.code).toBe("project_not_found")
    }
    const conflictScope = await jsonRequest(undefined, "GET", `/global/rsi/logs?scope=global&projectID=${unknownID}`)
    expect(conflictScope.status).toBe(400)
    expect((await conflictScope.json()).error.code).toBe("invalid_request")
  })

  test("DW-08, DW-09 & DX-08: Session stats surface unmeasured attempts, CLI session validation throws CliValidationTypeError, and document summary trims cleanly", async () => {
    await using project = await tmpdir({ git: true })
    const { projectID, sessionID } = await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Instance.ensureRegistered()
        const s = await Session.create({ kind: "assistant", title: "DW08 stats session" })
        return { projectID: Instance.project.id, sessionID: s.id }
      },
    })

    const now = Date.now()
    Database.immediateTransaction((db) => {
      db.insert(ProviderUnmeasuredAttemptTable)
        .values({
          request_id: Identifier.ascending("activity"),
          occurred_at: now,
          project_id: projectID,
          session_id: sessionID,
          outcome: "failed",
          provider_id: "r21prov",
          model_id: "r21mod",
          agent_id: null,
        })
        .run()
    })

    const stats = readSessionStats({ projectID, now: now + 1_000 })
    expect(stats.summary.unmeasuredInterruptedAttempts).toBe(1)
    expect(stats.models.find((m) => m.providerID === "r21prov" && m.modelID === "r21mod")?.summary.unmeasuredInterruptedAttempts).toBe(1)

    // DW-09: Unified CliValidationTypeError
    expect(() => assertCanonicalCliSessionID("bad", "sessionID")).toThrow(CliValidationTypeError)
    expect(assertCanonicalCliSessionID(sessionID, "sessionID")).toBe(sessionID)

    // DX-08: Surrogate-safe word-boundary document summary truncation with ellipsis
    const sample =
      "Aurora release plan Key priorities Quality before scale. Keep the keyboard path visible. - Review the launch phases - Check East and North Metrics North rose by 15 percent."
    const truncated = truncateDocumentSummary(sample, 140)
    expect(truncated.endsWith("…")).toBe(true)
    expect(truncated.length).toBeLessThanOrEqual(140)
    expect(truncated).toContain("Check East and North…")
    expect(truncated.isWellFormed()).toBe(true)
  })
})
