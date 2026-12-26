import { afterEach, describe, expect, test } from "bun:test"
import { randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { Snapshot } from "../src/snapshot"
import { isBrowserPreviewTargetVisible } from "../src/browser-preview/liveness"
import { BrowserPreviewViewport } from "../src/browser-preview/viewport"
import { MAX_VISION_IMAGE_DIMENSION } from "../src/vision-toolkit/protocol"
import { executeWebFetch } from "../src/tool/webfetch"
import { Tool } from "../src/tool/tool"
import { resolveSessionExecutionAuthority } from "../src/engine/task-session-lineage"
import { AutomationService as Automation } from "../src/scheduler/automation-service"
import { create as createEventJob } from "../src/scheduler/event-definitions"
import { acceptOccurrence } from "../src/scheduler/event-acceptance"
import { EventJobTable } from "../src/scheduler/event.sql"
import { schedulerMissionReservationReader } from "../src/scheduler/mission-reservation"
import { Recurrence, InvalidAutomationRecurrenceError } from "../src/scheduler/recurrence"
import { TaskCancellationRequestSurface } from "@opencorvus-ai/transport-protocol"
import { appendMissionExecutionClosureInTransaction } from "../src/mission/execution-closure-transactions"
import { commitMissionArchiveRetention } from "../src/mission/retention"
import { createMissionDraft } from "../src/mission/session"
import { ProductPillarSchema } from "../src/mission/schema"
import { RsiEventFeed } from "../src/rsi/event-feed"
import { RsiAuditLogTable, RsiEventTable } from "../src/rsi/rsi.sql"
import { DeclarativeHookEntrySchema, changedHookRisk } from "../src/hooks/matcher"
import { Server } from "../src/server/server"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { SessionTable } from "../src/session/session.sql"
import { Database, eq } from "../src/storage/db"
import { Identifier } from "../src/id/id"
import { hostGit } from "../src/util/git"
import { tmpdir } from "./fixture/fixture"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
})

async function git(cwd: string, args: string[]) {
  const result = await hostGit(args, { cwd, timeoutProfile: "default" })
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`)
  }
  return Buffer.from(result.stdout).toString("utf8").trim()
}

async function initGitProject(dir: string) {
  await fs.writeFile(path.join(dir, "README.md"), "# Round 8 Slices Y-AB Fixture\n")
  await git(dir, ["init", "-b", "main"])
  await git(dir, ["config", "user.email", "test@example.com"])
  await git(dir, ["config", "user.name", "Test"])
  await git(dir, ["add", "."])
  await git(dir, ["commit", "-m", "init"])
}

describe("Round 8 Slices Y-AB Backend Remediation Contracts", () => {
  test("Y-01 & Y-03: Snapshot.restore preserves files across Windows case-only renames and refuses silent symlink corruption", async () => {
    await using dir = await tmpdir()
    await initGitProject(dir.path)

    await Instance.provide({
      directory: dir.path,
      fn: async () => {
        const lowPath = path.join(dir.path, "low.txt")
        await fs.writeFile(lowPath, "original-low-content\n", "utf8")
        const snap = await Snapshot.trackRequired()
        expect(snap).toBeTruthy()

        // Case-only rename via intermediate path so Windows filesystem updates on-disk spelling.
        const tempPath = path.join(dir.path, "low.case-swap.tmp")
        const upperPath = path.join(dir.path, "Low.txt")
        await fs.rename(lowPath, tempPath)
        await fs.rename(tempPath, upperPath)
        await fs.writeFile(upperPath, "renamed-upper-content\n", "utf8")

        await Snapshot.restore(snap)

        const entries = await fs.readdir(dir.path)
        expect(entries).toContain("low.txt")
        const restored = await fs.readFile(lowPath, "utf8")
        expect(restored).toBe("original-low-content\n")

        // Y-03: Symbolic link restoration either recreates a genuine symlink or rejects explicitly instead of writing plain text.
        const targetFile = path.join(dir.path, "target.txt")
        const linkPath = path.join(dir.path, "link.txt")
        await fs.writeFile(targetFile, "symlink-target-body\n", "utf8")
        let canCreateSymlink = true
        try {
          await fs.symlink("target.txt", linkPath, process.platform === "win32" ? "file" : undefined)
        } catch {
          canCreateSymlink = false
        }

        if (canCreateSymlink) {
          const symlinkSnap = await Snapshot.trackRequired()
          expect(symlinkSnap).toBeTruthy()
          await fs.unlink(linkPath)
          await fs.writeFile(linkPath, "corrupted-regular-file\n", "utf8")
          await Snapshot.restore(symlinkSnap)
          const stat = await fs.lstat(linkPath)
          expect(stat.isSymbolicLink()).toBe(true)
          expect(await fs.readlink(linkPath)).toBe("target.txt")
        }
      },
    })
  })

  test("Y-02: isBrowserPreviewTargetVisible follows same-origin redirects and blocks cross-origin redirects", async () => {
    let serverBHits = 0
    const serverB = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch() {
        serverBHits += 1
        return new Response("secret-b", { status: 200 })
      },
    })
    const serverA = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === "/same-origin") {
          return new Response(null, { status: 302, headers: { location: "/ok" } })
        }
        if (url.pathname === "/ok") {
          return new Response("ok", { status: 200 })
        }
        if (url.pathname === "/cross-origin") {
          return new Response(null, {
            status: 302,
            headers: { location: `http://127.0.0.1:${serverB.port}/secret` },
          })
        }
        return new Response("not-found", { status: 404 })
      },
    })

    try {
      const sameOrigin = await isBrowserPreviewTargetVisible({
        url: `http://127.0.0.1:${serverA.port}/same-origin`,
      })
      expect(sameOrigin).toBe(true)

      const crossOrigin = await isBrowserPreviewTargetVisible({
        url: `http://127.0.0.1:${serverA.port}/cross-origin`,
      })
      expect(crossOrigin).toBe(false)
      expect(serverBHits).toBe(0)
    } finally {
      serverA.stop(true)
      serverB.stop(true)
    }
  })

  test("Y-05 & Y-07: WebFetch rejects corrupted raster image bytes and BrowserPreviewViewport enforces pixel limits", async () => {
    expect(
      BrowserPreviewViewport.safeParse({ id: "desktop", labelKey: "desktop", width: 1280, height: 800 }).success,
    ).toBe(true)
    const oversizedDim = BrowserPreviewViewport.safeParse({
      id: "desktop",
      labelKey: "desktop",
      width: MAX_VISION_IMAGE_DIMENSION + 1,
      height: 800,
    })
    expect(oversizedDim.success).toBe(false)
    if (!oversizedDim.success) {
      expect(oversizedDim.error.issues[0]?.message).toContain("Preview viewport exceeds raster limits")
    }
    const oversizedPixels = BrowserPreviewViewport.safeParse({
      id: "desktop",
      labelKey: "desktop",
      width: 10_000,
      height: 10_000,
    })
    expect(oversizedPixels.success).toBe(false)
    if (!oversizedPixels.success) {
      expect(oversizedPixels.error.issues[0]?.message).toContain("Preview viewport exceeds raster limits")
    }

    const imgServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch() {
        return new Response("this-is-not-a-valid-png", {
          status: 200,
          headers: { "content-type": "image/png" },
        })
      },
    })

    try {
      await using dir = await tmpdir()
      await initGitProject(dir.path)
      await fs.mkdir(path.join(dir.path, ".opencorvus"), { recursive: true })
      await fs.writeFile(
        path.join(dir.path, ".opencorvus", "opencorvus.jsonc"),
        JSON.stringify({
          sandbox: {
            mode: "full-access",
            allow_network: true,
            allowed_domains: ["127.0.0.1"],
          },
        }),
        "utf8",
      )

      await Instance.provide({
        directory: dir.path,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "Y-05 WebFetch Image Validation" })
          const executionAuthority = await resolveSessionExecutionAuthority({
            sessionID: session.id,
            projectID: Instance.project.id,
            expected: { kind: "conversation" },
          })
          const ctx: Tool.Context = {
            sessionID: session.id,
            messageID: Identifier.ascending("message"),
            callID: Identifier.ascending("call"),
            agent: "coding",
            abort: new AbortController().signal,
            messages: [],
            executionAuthority,
            executionSurface: Tool.executionSurface(["webfetch"], []),
            metadata() {},
          }
          await expect(
            executeWebFetch({ url: `${imgServer.url}corrupt.png`, format: "markdown", timeout: 10 }, ctx),
          ).rejects.toThrow(/image|png|invalid|decode/i)
        },
      })
    } finally {
      imgServer.stop(true)
    }
  })

  test("Z-01, Z-02, Z-04 & Z-06: scheduler rejects undispatched Mission drafts, preserves sibling event fires, pauses deleted-target automations, keeps archive idempotent, and survives project deletion", async () => {
    await using dirA = await tmpdir()
    await using dirB = await tmpdir()
    await initGitProject(dirA.path)
    await initGitProject(dirB.path)

    const app = Server.App()

    await Instance.provide({
      directory: dirA.path,
      fn: async () => {
        const projectA = Instance.project.id
        const missionDraft = await createMissionDraft({
          title: "Round 8 Draft Mission",
          request: "Verify scheduler draft guard and archive idempotency",
          productPillar: ProductPillarSchema.options[0]!,
          resolveExpertSquadIDs: async () => ["coding"],
        })
        const mission = { id: missionDraft.missionID, sessionID: missionDraft.id }

        // Z-02 (create boundary): both Automation.create and EventJob create reject undispatched Mission draft.
        await expect(
          Automation.create({
            name: "Draft Mission Cron",
            prompt: "ping draft",
            recurrence: "DTSTART:20261227T000000Z\nRRULE:FREQ=HOURLY;INTERVAL=1",
            target: { scope: "session", sessionId: mission.sessionID },
          }),
        ).rejects.toThrow(/Mission draft must be started/)

        await expect(
          createEventJob({
            projectId: projectA,
            sessionId: mission.sessionID,
            name: "Draft Mission Event",
            eventType: "custom.round8.signal",
            prompt: "react to draft",
          }),
        ).rejects.toThrow(/Mission draft must be started/)

        // Z-02 (batch acceptance): if a legacy/direct draft subscription row exists alongside a healthy sibling,
        // acceptOccurrence skips the undispatched draft without rolling back the valid sibling fire.
        const healthySession = await Session.create({ kind: "assistant", title: "Healthy Event Sibling" })
        const siblingJob = await createEventJob({
          projectId: projectA,
          sessionId: healthySession.id,
          name: "Healthy Sibling Event",
          eventType: "custom.round8.batch",
          prompt: "process sibling",
        })
        const now = Date.now()
        const draftDefID = Identifier.ascending("event_job")
        Database.use((db) => {
          db.insert(EventJobTable)
            .values({
              id: draftDefID,
              definition_id: draftDefID,
              revision: 1,
              project_id: projectA,
              session_id: mission.sessionID,
              name: "Legacy Draft Subscription",
              event_type: "custom.round8.batch",
              match_json: {},
              prompt: "draft reaction",
              enabled: true,
              one_shot: false,
              cooldown_ms: 0,
              time_created: now,
              time_updated: now,
            })
            .run()
        })

        const occurrenceID = Identifier.ascending("call")
        const accepted = acceptOccurrence(
          {
            occurrenceID,
            type: "custom.round8.batch",
            properties: { step: "verify-sibling" },
            timestamp: now,
          },
          () => {},
        )
        expect(accepted.fires.map((fire) => fire.definition_id)).toEqual([siblingJob.id])

        // Z-04: Pausing a session-scoped automation whose target session was deleted succeeds cleanly.
        const ephemeralSession = await Session.create({ kind: "assistant", title: "Ephemeral Target" })
        const ephemeralAuto = await Automation.create({
          name: "Pause After Session Delete",
          prompt: "hello",
          recurrence: "DTSTART:20261227T000000Z\nRRULE:FREQ=DAILY;INTERVAL=1",
          target: { scope: "session", sessionId: ephemeralSession.id },
        })
        Database.immediateTransaction((db) => {
          Session.deleteExactTreeInProject(db, {
            sessionID: ephemeralSession.id,
            projectID: projectA,
            expectedSessionIDs: [ephemeralSession.id],
          })
        })
        const paused = await Automation.update({
          id: ephemeralAuto.id,
          expectedRevisionId: ephemeralAuto.revisionId,
          status: "paused",
        })
        expect(paused.status).toBe("paused")

        // Z-06: Open + close Mission, then archive twice -> idempotent timestamp.
        const opID = randomUUID()
        const closedEvent = Database.immediateTransaction((db) => {
          appendMissionExecutionClosureInTransaction({
            sessionID: mission.sessionID,
            operationID: opID,
            state: "opened",
            source: "mission.dispatch",
            missionID: mission.id,
            requestID: opID,
            requestFingerprint: "a".repeat(64),
          })
          return appendMissionExecutionClosureInTransaction({
            sessionID: mission.sessionID,
            operationID: opID,
            state: "closed",
            source: "mission.abort",
            missionID: mission.id,
            requestID: opID,
            provenance: {
              kind: "request",
              surface: TaskCancellationRequestSurface.options[0]!,
              reason: "round8-archive-test",
            },
          })
        })
        const firstArchive = await commitMissionArchiveRetention({
          missionID: mission.id,
          sessionID: mission.sessionID,
          expectedClosureEventID: closedEvent.eventID,
          archived: true,
        })
        expect(firstArchive.status).toBe("committed")
        await Bun.sleep(15)
        const secondArchive = await commitMissionArchiveRetention({
          missionID: mission.id,
          sessionID: mission.sessionID,
          expectedClosureEventID: closedEvent.eventID,
          archived: true,
        })
        expect(secondArchive.status).toBe("committed")
        if (firstArchive.status === "committed" && secondArchive.status === "committed") {
          expect(secondArchive.value.time.archived).toBe(firstArchive.value.time.archived)
        }

        // Z-01 (historical mission reservation reader survives session deletion via immutable ProtocolEventTable):
        const survivingReader = Database.use((db) => {
          db.delete(SessionTable).where(eq(SessionTable.id, mission.sessionID)).run()
          const reader = schedulerMissionReservationReader(
            db,
            [mission.sessionID],
            [
              {
                mission_opened_event_id: null,
                mission_disposition: "mission_closed",
                mission_closure_event_id: closedEvent.eventID,
              },
            ],
          )
          return reader(mission.sessionID, {
            mission_opened_event_id: null,
            mission_disposition: "mission_closed",
            mission_closure_event_id: closedEvent.eventID,
          })
        })
        expect(survivingReader).toEqual({
          kind: "mission_closed",
          openedEventID: null,
          disposition: "mission_closed",
          closureEventID: closedEvent.eventID,
        })

        // Create a live session-scoped automation in Project A before deleting Project A.
        const projASessionAuto = await Automation.create({
          name: "Project A Session Auto",
          prompt: "project a",
          recurrence: "DTSTART:20261227T000000Z\nRRULE:FREQ=DAILY;INTERVAL=1",
          target: { scope: "session", sessionId: healthySession.id },
        })
        expect(projASessionAuto.id).toBeTruthy()
      },
    })

    // Create a live automation in Project B.
    let projectAID = ""
    await Instance.provide({
      directory: dirA.path,
      fn: async () => {
        projectAID = Instance.project.id
      },
    })
    let projectBAutoID = ""
    await Instance.provide({
      directory: dirB.path,
      fn: async () => {
        const sessionB = await Session.create({ kind: "assistant", title: "Project B Survivor" })
        const autoB = await Automation.create({
          name: "Project B Survivor Auto",
          prompt: "project b",
          recurrence: "DTSTART:20261227T000000Z\nRRULE:FREQ=DAILY;INTERVAL=1",
          target: { scope: "session", sessionId: sessionB.id },
        })
        projectBAutoID = autoB.id
      },
    })

    // Delete Project A via HTTP and confirm GET /global/automations succeeds and retires Project A's session automations.
    const deleteRes = await app.request(`/project/current?directory=${encodeURIComponent(dirA.path)}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        surface: TaskCancellationRequestSurface.options[0]!,
        reason: "round8-delete-project-a",
      }),
    })
    expect(deleteRes.status).toBe(200)

    const listRes = await app.request("/global/automations")
    expect(listRes.status).toBe(200)
    const listed = (await listRes.json()) as Array<{ id: string; name: string }>
    expect(listed.some((item) => item.id === projectBAutoID)).toBe(true)
    expect(listed.some((item) => item.name === "Project A Session Auto")).toBe(false)
  })

  test("Z-07, Z-08, AA-03 & AA-15: Recurrence validates WKST, RSI logs isolate active generation, and hooks reject empty pipes & flag reordering", async () => {
    // Z-07: WKST strict weekday validation
    expect(Recurrence.normalize("DTSTART:20261227T000000Z\nRRULE:FREQ=WEEKLY;WKST=MO")).toBe(
      "DTSTART:20261227T000000Z\nRRULE:FREQ=WEEKLY;WKST=MO",
    )
    expect(() => Recurrence.normalize("DTSTART:20261227T000000Z\nRRULE:FREQ=WEEKLY;WKST=XX")).toThrow(
      InvalidAutomationRecurrenceError,
    )

    // AA-15: Separator-only matcher rejected
    const badMatcher = DeclarativeHookEntrySchema.safeParse({
      type: "command",
      command: "echo ok",
      matcher: " | | ",
    })
    expect(badMatcher.success).toBe(false)
    if (!badMatcher.success) {
      expect(badMatcher.error.issues[0]?.message).toContain("at least one non-empty tool pattern")
    }

    // AA-03: Reordering blocking/executable hooks relative to sibling hooks is flagged as risk change
    const before = {
      hooks: {
        PreToolUse: [
          { name: "observer", type: "http" as const, url: "https://example.com/obs", async: true },
          { name: "guard", type: "command" as const, command: "echo guard" },
        ],
      },
    }
    const reordered = {
      hooks: {
        PreToolUse: [
          { name: "guard", type: "command" as const, command: "echo guard" },
          { name: "observer", type: "http" as const, url: "https://example.com/obs", async: true },
        ],
      },
    }
    expect(changedHookRisk(before, reordered)).toBe(true)

    // Z-08: activeGenerationOnly filters out orphaned prior-generation RSI audit rows sharing scope_key
    await using dir = await tmpdir()
    await initGitProject(dir.path)
    await Instance.provide({
      directory: dir.path,
      fn: async () => {
        const projectID = Instance.project.id
        const scopeKey = `project:${projectID}`
        const now = Date.now()
        const orphanAuditID = Identifier.ascending("call")
        const activeAuditID = Identifier.ascending("call")
        Database.immediateTransaction((db) => {
          db.insert(RsiAuditLogTable)
            .values([
              {
                id: orphanAuditID,
                scope_key: scopeKey,
                scope: "project",
                project_id: null,
                action: "policy_update",
                actor: "system",
                status: "ok",
                modules: [],
                title: "Orphan Prior Generation Log",
                summary: "from deleted project generation",
                details: {},
                cost_usd: 0,
                time_created: now - 1000,
              },
              {
                id: activeAuditID,
                scope_key: scopeKey,
                scope: "project",
                project_id: projectID,
                action: "policy_update",
                actor: "user",
                status: "ok",
                modules: [],
                title: "Current Active Generation Log",
                summary: "from active project generation",
                details: {},
                cost_usd: 0,
                time_created: now,
              },
            ])
            .run()
          db.insert(RsiEventTable)
            .values([
              { audit_id: orphanAuditID, kind: "history", time_created: now - 1000 },
              { audit_id: activeAuditID, kind: "history", time_created: now },
            ])
            .run()
        })

        const activeOnly = RsiEventFeed.logs({
          scope: "project",
          projectID,
          limit: 10,
          activeGenerationOnly: true,
        })
        expect(activeOnly.logs.map((entry) => entry.id)).toEqual([activeAuditID])

        const fullHistory = RsiEventFeed.logs({
          scope: "project",
          projectID,
          limit: 10,
        })
        expect(fullHistory.logs.map((entry) => entry.id)).toContain(orphanAuditID)
        expect(fullHistory.logs.map((entry) => entry.id)).toContain(activeAuditID)
      },
    })
  })

  test("AA-08: CLI config --json errors emit canonical redacted JSON envelope to stdout", async () => {
    await using home = await tmpdir()
    const absentDir = path.join(home.path, "definitely-missing-workspace-dir")
    const proc = Bun.spawn(
      [process.execPath, "run", "src/index.ts", "config", "get", "model", "--dir", absentDir, "--json"],
      {
        cwd: path.resolve(import.meta.dir, ".."),
        env: {
          ...process.env,
          OPENCORVUS_HOME: home.path,
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    const [stdout, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
    expect(exitCode).not.toBe(0)
    const parsed = JSON.parse(stdout.trim()) as { type: string; error?: { name?: string; data?: { message?: string } } }
    expect(parsed.type).toBe("error")
    expect(typeof parsed.error?.name).toBe("string")
    expect(typeof parsed.error?.data?.message).toBe("string")
    expect(parsed.error!.data!.message!.length).toBeGreaterThan(0)
  })
})
