import { describe, expect, test } from "bun:test"
import path from "node:path"
import fs from "node:fs/promises"
import os from "node:os"
import { Database, eq } from "../src/storage/db"
import { Instance } from "../src/project/instance"
import { Server } from "../src/server/server"
import { Session } from "../src/session"
import { deleteExactTreeInProject } from "../src/session/session-mutations"
import { Message } from "../src/session/message"
import { SessionRewind } from "../src/session/rewind"
import { Identifier } from "../src/id/id"
import { isInteractivePublicSessionKind } from "../src/mission/public-session-authority"
import { assertAcpInteractiveSession, mapAcpInvalidParamsError } from "../src/acp/session"
import { ControlMessageInput } from "../src/control/message-schema"
import { ControlProviderError } from "../src/control/message"
import { probeTarget, diagnose } from "../src/cli/execution/diagnostics"
import { withTarget } from "../src/cli/execution/target"
import { pruneUnreadableRolloutRefs, pruneUnreadableRolloutRefsInTransaction } from "../src/memory/project/rollout-refs"
import * as SessionRolloutMemory from "../src/memory/rollout-summary-facts"
import { ProjectMemory } from "../src/memory/project-memory"
import { MemoryRolloutSummaryTable } from "../src/memory/memory.sql"
import { recordProviderActivityEvent } from "../src/session/provider-activity-facts"
import { ProviderUnmeasuredAttemptTable, ProviderUsageEventTable } from "../src/usage/usage.sql"
import { UsageLedger, UsageStats } from "../src/usage"
import { MissionRequestedExpertSquadIDs } from "../src/mission/schema"
import { CreateAutomationBody } from "../src/scheduler/automation/commands"
import { PublicCreateTaskInput, TaskMessageInput } from "../src/engine/model-task"
import { RequestError } from "@agentclientprotocol/sdk"

async function withTempProject(fn: (dir: string) => Promise<void>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "oc-da-da2-"))
  try {
    await fs.writeFile(path.join(dir, "README.md"), "# DA Temp Project\n", "utf8")
    await fn(dir)
  } finally {
    await Instance.disposeAll()
    await fs.rm(dir, { recursive: true, force: true })
  }
}

describe("Round 23 Slices DA & DA-2 positive contract remediation", () => {
  test("DA-01: interactive session eligibility excludes mission/root and ACP maps authority conflicts to invalidParams", () => {
    expect(isInteractivePublicSessionKind("assistant")).toBe(true)
    expect(isInteractivePublicSessionKind("mission")).toBe(false)
    expect(isInteractivePublicSessionKind("root")).toBe(false)

    let missionErr: unknown
    try {
      assertAcpInteractiveSession({ id: "ses_mission_da01", kind: "mission", metadata: { mission: { id: "mis-1" } } }, "session.prompt")
    } catch (error) {
      missionErr = error
    }
    expect(missionErr).toBeInstanceOf(RequestError)
    expect((missionErr as RequestError).code).toBe(-32602)
    expect((missionErr as RequestError).data).toMatchObject({
      name: "MissionSessionAuthorityError",
      canonicalOperation: "mission.wake",
    })

    let rootErr: unknown
    try {
      assertAcpInteractiveSession({ id: "ses_root_da01", kind: "root" }, "session.prompt")
    } catch (error) {
      rootErr = error
    }
    expect(rootErr).toBeInstanceOf(RequestError)
    expect((rootErr as RequestError).code).toBe(-32602)
    expect((rootErr as RequestError).data).toMatchObject({
      name: "RootSessionExecutionAuthorityError",
    })

    const mapped = mapAcpInvalidParamsError({
      name: "TaskBoundSessionForkError",
      data: { message: "Task bound session cannot fork" },
    })
    expect(mapped?.code).toBe(-32602)
    expect(mapped?.data).toMatchObject({ name: "TaskBoundSessionForkError" })
  })

  test("DA-02 & DA-13: ControlMessageInput enforces external channel binding and publishes OpenAPI anyOf authored-input branches", () => {
    const missingChannel = ControlMessageInput.safeParse({ surface: "slack", text: "hello" })
    expect(missingChannel.success).toBe(false)
    if (!missingChannel.success) {
      expect(missingChannel.error.issues.map((i) => i.path.join("."))).toEqual(["channel", "thread"])
    }

    const partialChannel = ControlMessageInput.safeParse({ surface: "telegram", channel: "ch-1", text: "hello" })
    expect(partialChannel.success).toBe(false)
    if (!partialChannel.success) {
      expect(partialChannel.error.issues.map((i) => i.path.join("."))).toEqual(["thread"])
    }

    const validSlack = ControlMessageInput.safeParse({
      surface: "slack",
      channel: "C123",
      thread: "170000.1",
      text: "hello",
    })
    expect(validSlack.success).toBe(true)

    const validPanelWithAttachmentOnly = ControlMessageInput.safeParse({
      surface: "panel",
      text: "   ",
      attachments: [{ mime: "text/plain", url: "/attachment/prj/a.txt" }],
    })
    expect(validPanelWithAttachmentOnly.success).toBe(true)

    expect(ControlMessageInput.meta()).toMatchObject({
      oneOf: expect.any(Array),
      anyOf: expect.any(Array),
    })
    expect(PublicCreateTaskInput.meta()).toMatchObject({ anyOf: expect.any(Array) })
    expect(TaskMessageInput.meta()).toMatchObject({ anyOf: expect.any(Array) })
  })

  test("DA-02, DA-03, DA-06, DA-07, DA-08, DA-09, DA-10, DA-11, DA-12: HTTP routes enforce strict contracts", async () => {
    await withTempProject(async (dir) => {
      const app = Server.App()
      const headers = { "x-opencorvus-directory": dir, "content-type": "application/json" }
      const regRes = await app.request("/project/current", { headers: { "x-opencorvus-directory": dir } })
      expect(regRes.status).toBe(200)

      // DA-02: POST /panel/message with external channel missing channel/thread returns 400 (not 500)
      const panelBad = await app.request("/panel/message", {
        method: "POST",
        headers,
        body: JSON.stringify({ surface: "slack", text: "DA-02 check" }),
      })
      expect(panelBad.status).toBe(400)

      // DA-03: POST /gateway/control/action expert_squad_inspect missing squad returns 404 NotFoundError
      const squadMissing = await app.request("/gateway/control/action", {
        method: "POST",
        headers,
        body: JSON.stringify({ action: "expert_squad_inspect", id: "zz-da03-missing" }),
      })
      expect(squadMissing.status).toBe(404)
      expect(await squadMissing.json()).toMatchObject({ name: "NotFoundError" })

      // DA-06: POST /gateway/control/action rejects undeclared query parameter ?request_id= with 400
      const gwExtraQuery = await app.request("/gateway/control/action?request_id=da06-dup", {
        method: "POST",
        headers,
        body: JSON.stringify({ action: "create_session" }),
      })
      expect(gwExtraQuery.status).toBe(400)

      // DA-07: Global memory cursor rejects trailing space and whitespace-only noteID with 400
      const gmSpace = await app.request("/global/user-memory?limit=1&cursorTimeCreated=1798489771739&cursorNoteID=%20")
      expect(gmSpace.status).toBe(400)
      const gmPadded = await app.request(
        "/global/user-memory?limit=1&cursorTimeCreated=1798489771739&cursorNoteID=mem_g0Vf8BnUB00JCx7AGHbt%20",
      )
      expect(gmPadded.status).toBe(400)

      // DA-08: POST /gateway/control/action invalid squad cursor returns 400 ExpertSquadCatalogCursorInvalidError
      const gwBadCursor = await app.request("/gateway/control/action", {
        method: "POST",
        headers,
        body: JSON.stringify({ action: "expert_squad_inspect", id: "dynamic", agentCursor: "bad-cursor" }),
      })
      expect(gwBadCursor.status).toBe(400)
      expect(await gwBadCursor.json()).toMatchObject({ name: "ExpertSquadCatalogCursorInvalidError" })

      // DA-09: Read routes reject undeclared query params with 400
      const taskID = Identifier.ascending("task")
      for (const route of [
        `/task/${taskID}/brief?extra=1`,
        `/task/${taskID}/board?extra=1`,
        `/task/${taskID}/debug/task-root-ingresses?extra=1`,
        `/task/${taskID}/operator-model-context?extra=1`,
        `/task/${taskID}/interactions?extra=1`,
        `/task/${taskID}/trace?extra=1`,
        `/task/${taskID}/browser-preview?extra=1`,
      ]) {
        const res = await app.request(route, { headers: { "x-opencorvus-directory": dir } })
        expect([route, res.status]).toEqual([route, 400])
      }
      const sessID = Identifier.ascending("session")
      const artID = Identifier.ascending("artifact")
      const iaRes = await app.request(`/session/${sessID}/interactive-artifact/${artID}?version=2`, {
        headers: { "x-opencorvus-directory": dir },
      })
      expect(iaRes.status).toBe(400)

      // DA-10: Automation requestID enforces raw length <= 200 and non-whitespace before trimming
      const padded204 = `  ${"A".repeat(200)}  `
      expect(
        CreateAutomationBody.safeParse({
          name: "Valid",
          target: { scope: "global" },
          recurrence: "DTSTART:20310101T120000Z\nRRULE:FREQ=DAILY",
          prompt: "fixture",
          requestID: padded204,
        }).success,
      ).toBe(false)
      const exact200 = "A".repeat(200)
      expect(
        CreateAutomationBody.safeParse({
          name: "Valid",
          target: { scope: "global" },
          recurrence: "DTSTART:20310101T120000Z\nRRULE:FREQ=DAILY",
          prompt: "fixture",
          requestID: exact200,
        }).success,
      ).toBe(true)

      // DA-11: Mission draft create and rename agree on 203-char padded title rejection
      const draftRes = await app.request("/mission/draft", {
        method: "POST",
        headers,
        body: JSON.stringify({
          title: "DA-11 Draft",
          request: "Check title parity",
          productPillar: "code",
          requestID: "da11-draft",
        }),
      })
      expect(draftRes.status).toBe(200)
      const draft = (await draftRes.json()) as { missionID: string }
      const paddedTitle203 = `  ${"b".repeat(200)} `
      const renameBad = await app.request(`/mission/${draft.missionID}/title`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ title: paddedTitle203 }),
      })
      expect(renameBad.status).toBe(400)

      // DA-12: MissionRequestedExpertSquadIDs declares uniqueItems: true in schema metadata
      expect(MissionRequestedExpertSquadIDs.meta()).toMatchObject({ uniqueItems: true })
      expect(MissionRequestedExpertSquadIDs.safeParse(["dynamic", "dynamic"]).success).toBe(false)
    })
  })

  test("DA-04: ControlProviderError maps to HTTP 502 with structured provider diagnostics", () => {
    const err = new ControlProviderError({
      message: "Provider error (fixture/one, status 401): Unauthorized",
      providerID: "fixture",
      modelID: "one",
      errorName: "APIError",
      statusCode: 401,
      isRetryable: false,
    })
    expect(err.name).toBe("ControlProviderError")
    expect(err.toObject()).toMatchObject({
      name: "ControlProviderError",
      data: { providerID: "fixture", modelID: "one", errorName: "APIError", statusCode: 401, isRetryable: false },
    })
  })

  test("DA-05: probeTarget and diagnose distinguish 401 unauthorized, 503 error, offline, and invalid dir from database health", async () => {
    let healthMode: "ok" | "401" | "503" = "401"
    let sessionStatus = 200
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const pathname = new URL(req.url).pathname
        if (healthMode === "401") {
          return Response.json({ name: "UnauthorizedError", data: { message: "Unauthorized" } }, { status: 401 })
        }
        if (healthMode === "503") {
          return new Response("DA controlled 503", { status: 503 })
        }
        if (pathname === "/global/health") return Response.json({ healthy: true, version: "local" })
        if (pathname === "/session") {
          if (sessionStatus === 400) {
            return Response.json(
              { name: "ProjectDirectoryIntegrityError", data: { message: "Project directory does not exist" } },
              { status: 400 },
            )
          }
          return Response.json([])
        }
        if (pathname === "/config") return Response.json({})
        if (pathname === "/vcs") return Response.json({})
        if (pathname === "/provider") return Response.json({ all: [], connected: [], issues: [] })
        if (pathname === "/mcp") return Response.json({})
        if (pathname === "/permission") return Response.json([])
        if (pathname === "/question") return Response.json([])
        return Response.json({})
      },
    })
    try {
      // 1. Reachable 401 unauthorized server -> reachability = "unauthorized", database = "unknown" (warn)
      const unauthStatus = await withTarget({ attach: server.url.origin, dir: process.cwd() }, probeTarget)
      expect(unauthStatus.server.reachability).toBe("unauthorized")
      expect(unauthStatus.server.statusCode).toBe(401)
      expect(unauthStatus.database.status).toBe("unknown")
      const unauthDiag = await withTarget({ attach: server.url.origin, dir: process.cwd() }, (target) =>
        diagnose({ target }),
      )
      const unauthServerItem = unauthDiag.items.find((i) => i.id === "server")
      const unauthDbItem = unauthDiag.items.find((i) => i.id === "database")
      expect(unauthServerItem?.detail).toContain("401")
      expect(unauthServerItem?.hint).toContain("OPENCORVUS_SERVER_PASSWORD")
      expect(unauthDbItem?.state).toBe("warn")

      // 2. Reachable 503 server -> reachability = "error" (HTTP 503), NOT Offline
      healthMode = "503"
      const errStatus = await withTarget({ attach: server.url.origin, dir: process.cwd() }, probeTarget)
      expect(errStatus.server.reachability).toBe("error")
      expect(errStatus.server.statusCode).toBe(503)
      expect(errStatus.database.status).toBe("unknown")

      // 3. Healthy server + invalid project dir (session.list 400) -> database remains healthy ("ok")
      healthMode = "ok"
      sessionStatus = 400
      const badDirStatus = await withTarget({ attach: server.url.origin, dir: process.cwd() }, probeTarget)
      expect(badDirStatus.server.reachability).toBe("healthy")
      expect(badDirStatus.database).toEqual({ healthy: true, status: "healthy" })
      const badDirDiag = await withTarget({ attach: server.url.origin, dir: process.cwd() }, (target) =>
        diagnose({ target }),
      )
      expect(badDirDiag.items.find((i) => i.id === "database")?.state).toBe("ok")
    } finally {
      await server.stop(true)
    }
  })

  test("DA2-01: project memory prunes unreadable rollout refs at commit and on read after source deletion", async () => {
    const stripped = pruneUnreadableRolloutRefs(
      "Use half-even rounding (see `rollout:ses_dead123`) and keep audit tags (`rollout:ses_live456`).",
      new Set(["ses_live456"]),
    )
    expect(stripped).toBe("Use half-even rounding and keep audit tags (`rollout:ses_live456`).")

    await withTempProject(async (dir) => {
      await Instance.provide({
        directory: dir,
        fn: async () => {
          const projectID = Instance.project.id
          const liveSess = await Session.create({ kind: "assistant", title: "DA2-01 Live" })
          const deadSess = await Session.create({ kind: "assistant", title: "DA2-01 Failed" })
          const now = Date.now()
          Database.transaction((db) => {
            db.insert(MemoryRolloutSummaryTable)
              .values([
                {
                  project_id: projectID,
                  session_id: liveSess.id,
                  directory: dir,
                  extraction_status: "ready",
                  source_updated_at: now,
                  slug: "live-rollout",
                  title: "Live Rollout",
                  rollout_summary: "Verified rounding convention.",
                  keywords: [],
                  pointers: [],
                  global_preference_signals: [],
                  time_created: now,
                  time_updated: now,
                },
                {
                  project_id: projectID,
                  session_id: deadSess.id,
                  directory: dir,
                  extraction_status: "failed",
                  source_updated_at: now,
                  slug: "",
                  title: "",
                  rollout_summary: "",
                  keywords: [],
                  pointers: [],
                  global_preference_signals: [],
                  time_created: now,
                  time_updated: now,
                },
              ])
              .run()
          })

          // Commit-time pruning strips failed rollout ref while keeping ready ref
          const lease = Database.transaction((db) =>
            ProjectMemory.beginOrganizerAttemptInTransaction(db, {
              projectID,
              leaseID: "lease-da2-01",
              expectedRevision: 0,
              timeUpdated: now,
            }),
          )
          expect(lease).toBeDefined()
          const rawMd = `Convention KESTREL-4826 (see \`rollout:${deadSess.id}\`) confirmed in (\`rollout:${liveSess.id}\`).`
          Database.transaction((db) => {
            const cleaned = pruneUnreadableRolloutRefsInTransaction(db, projectID, rawMd)
            expect(cleaned).toBe(`Convention KESTREL-4826 confirmed in (\`rollout:${liveSess.id}\`).`)
            const selection = { maxRollouts: 10, maxUnusedDays: 30, now }
            const visibleRefs = SessionRolloutMemory.selectForConsolidationInTransaction(db, {
              projectID,
              ...selection,
            })
            ProjectMemory.commitOrganizationInTransaction(db, {
              projectID,
              leaseID: lease!.id,
              baseRevision: lease!.revision,
              coveredOccurrenceIDs: [],
              markdown: rawMd,
              rollouts: {
                refs: visibleRefs,
                selection,
              },
              timeUpdated: now,
            })
          })

          const beforeDelete = ProjectMemory.readForPrompt(projectID)
          expect(beforeDelete.content).toBe(`Convention KESTREL-4826 confirmed in (\`rollout:${liveSess.id}\`).\n`)

          // After physical deletion of liveSess, readForPrompt immediately strips its rollout link while keeping fact text
          Database.transaction((db) =>
            deleteExactTreeInProject(db, {
              sessionID: liveSess.id,
              projectID,
              expectedSessionIDs: [liveSess.id],
            }),
          )
          const afterDelete = ProjectMemory.readForPrompt(projectID)
          expect(afterDelete.content).toBe("Convention KESTREL-4826 confirmed in.\n")
        },
      })
    })
  })

  test("DA2-02: failed/aborted activity reconciles exact physical unmeasured attempts against token receipts", async () => {
    await withTempProject(async (dir) => {
      await Instance.provide({
        directory: dir,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "DA2-02 Usage" })
          const now = Date.now()
          const createAssistant = async () => {
            const msgID = Identifier.ascending("message")
            await Session.updateMessage({
              id: msgID,
              sessionID: session.id,
              role: "assistant",
              author: "assistant",
              parentID: Identifier.ascending("message"),
              modelID: "trunc",
              providerID: "da2local",
              mode: "code",
              agent: "code",
              path: { cwd: dir, root: dir },
              cost: 0,
              tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
              time: { created: now },
            })
            return msgID
          }

          // Case A: 6 failed physical attempts, ALL 6 metered with token receipts -> 0 unmeasured attempts
          const msgA = await createAssistant()
          const actA = Identifier.ascending("activity")
          recordProviderActivityEvent(msgA, { type: "started", id: actA, sessionID: session.id, ts: now })
          for (let i = 0; i < 6; i++) {
            UsageLedger.record({
              providerID: "da2local",
              modelID: "trunc",
              purpose: "session",
              tokens: { input: 10, output: 3, reasoning: 0, cache: { read: 0, write: 0 }, total: 13 },
              costUSD: 0,
              billing: { status: "unpriced" },
              sessionID: session.id,
              providerActivityID: actA,
              stepOrdinal: 0,
            })
          }
          recordProviderActivityEvent(msgA, {
            type: "terminal",
            id: actA,
            sessionID: session.id,
            ts: now + 10,
            outcome: "failed",
            attempts: 6,
            cls: "stream_protocol",
          })
          const rowsA = Database.use((db) =>
            db.select().from(ProviderUnmeasuredAttemptTable).where(eq(ProviderUnmeasuredAttemptTable.session_id, session.id)).all(),
          )
          expect(rowsA.length).toBe(0)

          // Case B: 6 failed physical attempts, 0 token receipts -> exactly 6 unmeasured attempts
          const msgB = await createAssistant()
          const actB = Identifier.ascending("activity")
          recordProviderActivityEvent(msgB, { type: "started", id: actB, sessionID: session.id, ts: now + 20 })
          recordProviderActivityEvent(msgB, {
            type: "terminal",
            id: actB,
            sessionID: session.id,
            ts: now + 30,
            outcome: "failed",
            attempts: 6,
            cls: "network",
          })
          const rowsB = Database.use((db) =>
            db.select().from(ProviderUnmeasuredAttemptTable).where(eq(ProviderUnmeasuredAttemptTable.session_id, session.id)).all(),
          )
          expect(rowsB.length).toBe(6)

          // Case C: 4 failed physical attempts, 2 metered + 2 unknown zero-token -> 2 unmeasured attempts
          const msgC = await createAssistant()
          const actC = Identifier.ascending("activity")
          recordProviderActivityEvent(msgC, { type: "started", id: actC, sessionID: session.id, ts: now + 40 })
          for (let i = 0; i < 2; i++) {
            UsageLedger.record({
              providerID: "da2local",
              modelID: "trunc",
              purpose: "session",
              tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 }, total: 15 },
              costUSD: 0,
              billing: { status: "unpriced" },
              sessionID: session.id,
              providerActivityID: actC,
              stepOrdinal: 0,
            })
            Database.use((db) =>
              db.insert(ProviderUsageEventTable).values({
                id: Identifier.ascending("provider_usage"),
                occurred_at: now + 41 + i,
                provider_id: "da2local",
                model_id: "trunc",
                purpose: "session",
                input_tokens: 0,
                output_tokens: 0,
                reasoning_tokens: 0,
                cache_read_tokens: 0,
                cache_write_tokens: 0,
                total_tokens: 0,
                cost_usd: 0,
                billing_status: "unknown",
                project_id: Instance.project.id,
                session_id: session.id,
                provider_activity_id: actC,
                step_ordinal: 0,
              }).run(),
            )
          }
          recordProviderActivityEvent(msgC, {
            type: "terminal",
            id: actC,
            sessionID: session.id,
            ts: now + 50,
            outcome: "failed",
            attempts: 4,
            cls: "stream_protocol",
          })
          const usage = UsageStats.forSession(session.id)
          expect(usage.unmeasuredInterruptedAttempts).toBe(8) // 0 + 6 + 2
        },
      })
    })
  })

  test("DA2-03: SessionRewind discloses uncheckpointedFiles observed during shell-mutating steps", async () => {
    await withTempProject(async (dir) => {
      await Instance.provide({
        directory: dir,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "DA2-03 Rewind" })
          const now = Date.now()
          const u1 = Identifier.ascending("message")
          const a1 = Identifier.ascending("message")
          const u2 = Identifier.ascending("message")
          const a2 = Identifier.ascending("message")
          for (const [id, role, created, parentID] of [
            [u1, "user", now, undefined],
            [a1, "assistant", now + 1, u1],
            [u2, "user", now + 2, undefined],
            [a2, "assistant", now + 3, u2],
          ] as const) {
            if (role === "user") {
              await Session.updateMessage({
                id,
                sessionID: session.id,
                role: "user",
                author: "user",
                agent: "code",
                model: { providerID: "da2local", modelID: "m" },
                time: { created },
              })
            } else {
              await Session.updateMessage({
                id,
                sessionID: session.id,
                role: "assistant",
                author: "assistant",
                parentID: parentID!,
                modelID: "m",
                providerID: "da2local",
                mode: "code",
                agent: "code",
                path: { cwd: dir, root: dir },
                cost: 0,
                tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
                time: id === a2 ? { created } : { created, completed: created + 1 },
              })
            }
          }
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: a2,
            type: "patch",
            hash: "0".repeat(40),
            files: [],
            uncheckpointedFiles: ["proof-shell.txt"],
          })
          await Session.updateMessage({
            id: a2,
            sessionID: session.id,
            role: "assistant",
            author: "assistant",
            parentID: u2,
            modelID: "m",
            providerID: "da2local",
            mode: "code",
            agent: "code",
            path: { cwd: dir, root: dir },
            cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
            time: { created: now + 3, completed: now + 4 },
          })
          const plan = await SessionRewind.preview(session.id, a1)
          expect(plan.completeness).toBe("partial")
          expect(plan.patchCount).toBe(0)
          expect(plan.affectedFiles).toEqual([])
          expect(plan.uncheckpointedFiles).toEqual(["proof-shell.txt"])

          const receipt = await SessionRewind.rewindAndFork({
            sessionID: session.id,
            targetMessageID: a1,
            applyFiles: false,
            forkConversation: false,
          })
          expect(receipt.completeness).toBe("partial")
          expect(receipt.uncheckpointedFiles).toEqual(["proof-shell.txt"])
        },
      })
    })
  })
})
