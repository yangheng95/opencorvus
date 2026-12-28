import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Hono } from "hono"
import z from "zod"
import { mapAcpInvalidParamsError } from "@/acp/session"
import { inProcessRunClientOptions } from "@/cli/cmd/run-client"
import { validateExecutionSubmissionPreflight } from "@/cli/execution/run"
import { selectSession } from "@/cli/execution/session"
import { Config } from "@/config/config"
import { ConfigPaths } from "@/config/paths"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { HarnessOpSchema } from "@/runtime/harness-protocol"
import { serverErrorResponse } from "@/server/error-handler"
import { createInProcessFetch } from "@/server/in-process-client"
import { AppRoutes } from "@/server/routes/app"
import { AttachmentRoutes } from "@/server/routes/attachment"
import { createRsiRoutes } from "@/server/routes/rsi"
import { SessionLifecycleRoutes } from "@/server/routes/session/lifecycle"
import { SessionMessageRoutes } from "@/server/routes/session/messages"
import {
  compactionRequestControlID,
  compactionRequestKey,
  compactionRequests,
} from "@/server/routes/session/shared"
import { validateJsonRequestBody, validator } from "@/server/validator"
import { Session } from "@/session"
import { SessionControl } from "@/session/control"
import { PartTable, SessionTable } from "@/session/session.sql"
import { Database, eq } from "@/storage/db"
import { listProjectWorktreeOwnerDirectories } from "@/worktree/owners"
import { assertNoDurableDirectoryOwner, hasExternalDurableDirectoryOwner } from "@/worktree/reclaim"
import { createOpenCorvusClient } from "@opencorvus-ai/sdk"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

const tempDirs: string[] = []

afterEach(async () => {
  compactionRequests.clear()
  await Instance.disposeAll()
  await resetMemoryDatabase()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

describe("Round 20 Slices CC & CD positive backend remediation contracts", () => {
  test("CC-01: tombstoned sessions with session.deleted events release worktree ownership while live and archived sessions remain protected", async () => {
    const project = await memoryProject("r20-cc01")
    const wtDeleted = path.join(project.path, ".opencorvus", ".r", "project", "worktrees", "deleted-owner")
    const wtArchived = path.join(project.path, ".opencorvus", ".r", "project", "worktrees", "archived-owner")
    await fs.mkdir(wtDeleted, { recursive: true })
    await fs.mkdir(wtArchived, { recursive: true })

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectID = Instance.project.id
        const deletedSession = await Session.createNext({
          kind: "assistant",
          directory: wtDeleted,
          title: "Task worktree owner to be tombstoned",
        })
        const archivedSession = await Session.createNext({
          kind: "assistant",
          directory: wtArchived,
          title: "Archived non-deleted worktree owner",
        })
        await Session.setArchived({ sessionID: archivedSession.id, time: Date.now() })

        // Before tombstoning, both worktrees are durably owned.
        const beforeOwners = listProjectWorktreeOwnerDirectories({
          projectID,
          primaryWorktreeDir: project.path,
        })
        expect(beforeOwners.sessions).toContain(wtDeleted)
        expect(beforeOwners.sessions).toContain(wtArchived)
        expect(hasExternalDurableDirectoryOwner(wtDeleted)).toBe(true)
        expect(hasExternalDurableDirectoryOwner(wtArchived)).toBe(true)

        // Append canonical session.deleted tombstone event (retaining the SessionTable row).
        Database.immediateTransaction((db) => {
          db.insert(ProtocolEventTable)
            .values({
              id: Identifier.ascending("protocol_event"),
              kind: "event",
              type: "session.deleted",
              aggregate_type: "session",
              aggregate_id: deletedSession.id,
              project_id: projectID,
              source: "test",
              seq: 1,
              emitted_at: Date.now(),
              payload: { reason: "task_deleted_tombstone" },
            })
            .run()
        })

        // Tombstoned session releases worktree ownership; archived non-deleted session keeps ownership.
        const afterOwners = listProjectWorktreeOwnerDirectories({
          projectID,
          primaryWorktreeDir: project.path,
        })
        expect(afterOwners.sessions).toEqual([wtArchived])
        expect(hasExternalDurableDirectoryOwner(wtDeleted)).toBe(false)
        expect(() => assertNoDurableDirectoryOwner(wtDeleted)).not.toThrow()
        expect(hasExternalDurableDirectoryOwner(wtArchived)).toBe(true)
      },
    })
  })

  test("CC-02 (BY-06): ACP invalid-params classifier maps HTTP 422 AttachmentInvalidImageError and HTTP 400 malformed MIME to JSON-RPC -32602", async () => {
    const project = await memoryProject("r20-cc02")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const app = new Hono().onError(serverErrorResponse).route("/attachment", AttachmentRoutes())

        const badImageRes = await app.request("/attachment?filename=broken.png", {
          method: "POST",
          headers: {
            "content-type": "image/png",
            "x-opencorvus-directory": project.path,
          },
          body: Buffer.from("abc"),
        })
        expect(badImageRes.status).toBe(422)
        const badImageBody = await badImageRes.json()
        const mappedImage = mapAcpInvalidParamsError(
          badImageBody,
          { sessionID: "ses_r20cc02", index: 0, field: "blob", mime: "image/png" },
          badImageRes.status,
        )
        expect(mappedImage).toBeDefined()
        expect(mappedImage?.code).toBe(-32602)
        expect(mappedImage?.data).toMatchObject({
          sessionID: "ses_r20cc02",
          index: 0,
          field: "blob",
          name: "AttachmentInvalidImageError",
        })

        const badMimeRes = await app.request("/attachment?filename=broken.bin", {
          method: "POST",
          headers: {
            "content-type": "not-a-mime",
            "x-opencorvus-directory": project.path,
          },
          body: Buffer.from("abc"),
        })
        expect(badMimeRes.status).toBe(400)
        const badMimeBody = await badMimeRes.json()
        const mappedMime = mapAcpInvalidParamsError(
          badMimeBody,
          { sessionID: "ses_r20cc02", index: 1, field: "blob", mime: "not-a-mime" },
          badMimeRes.status,
        )
        expect(mappedMime).toBeDefined()
        expect(mappedMime?.code).toBe(-32602)

        const internal500 = mapAcpInvalidParamsError(
          { name: "UnknownError", data: { message: "Unexpected crash" } },
          { sessionID: "ses_r20cc02" },
          500,
        )
        expect(internal500).toBeUndefined()
      },
    })
  })

  test("CD-01 & CD-02: compaction requests are session-scoped, replay settled outcomes durably, reject mismatched params, and support targeted abort for auto compaction_request", async () => {
    const projectA = await memoryProject("r20-cd01-a")
    const projectB = await memoryProject("r20-cd01-b")
    const app = new Hono()
      .onError(serverErrorResponse)
      .route("/session", SessionLifecycleRoutes())
      .route("/session", SessionMessageRoutes())

    let sesAID = ""
    let sesBID = ""
    const model = { providerID: "mock-provider", modelID: "mock-model" }

    await Instance.provide({
      directory: projectA.path,
      fn: async () => {
        const sessionA = await Session.create({ kind: "assistant", title: "CD-01 Session A" })
        sesAID = sessionA.id
        const userMsgID = Identifier.ascending("message")
        const summaryMsgID = Identifier.ascending("message")
        const now = Date.now()

        await Session.updateMessage({
          id: userMsgID,
          sessionID: sessionA.id,
          role: "user",
          author: "user",
          time: { created: now },
          agent: "chat",
          model,
        })
        const baseSummary = {
          id: summaryMsgID,
          sessionID: sessionA.id,
          role: "assistant" as const,
          author: "assistant",
          parentID: userMsgID,
          modelID: model.modelID,
          providerID: model.providerID,
          mode: "compaction",
          agent: "compaction",
          path: { cwd: projectA.path, root: projectA.path },
          summary: true,
          cost: 0,
          tokens: { total: 20, input: 10, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
        }
        await Session.updateMessage({ ...baseSummary, time: { created: now + 1 } })
        Database.immediateTransaction((db) => {
          db.insert(PartTable)
            .values({
              id: Identifier.ascending("part"),
              session_id: sessionA.id,
              message_id: summaryMsgID,
              time_created: now + 2,
              time_updated: now + 2,
              data: {
                type: "compaction",
                auto: false,
                anchor_id: userMsgID,
              },
            })
            .run()
        })
        await Session.updateMessage({
          ...baseSummary,
          finish: "stop",
          time: { created: now + 1, completed: now + 2 },
        })

        // Seed a durable consumed SessionControl matching deterministic request ID.
        const controlID = compactionRequestControlID(sessionA.id, "req-r20-replay")
        SessionControl.create({
          id: controlID,
          sessionID: sessionA.id,
          kind: "manual_summarize",
          payload: {
            source_user_message_id: userMsgID,
            model,
            overflow: false,
            focus: "preserve facts",
          },
        })
        SessionControl.consume({
          id: controlID,
          sessionID: sessionA.id,
          payload: {
            source_user_message_id: userMsgID,
            model,
            overflow: false,
            focus: "preserve facts",
            result_summary_message_id: summaryMsgID,
          },
        })

        // Exact retry replays durable checkpoint result with 200 true without invoking any LLM.
        const replayRes = await app.request(`/session/${sessionA.id}/summarize`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-opencorvus-compaction-request": "req-r20-replay",
          },
          body: JSON.stringify({ ...model, auto: false, focus: "preserve facts" }),
        })
        expect(replayRes.status).toBe(200)
        expect(await replayRes.json()).toBe(true)

        // Conflicting parameters with the same (sessionID, requestID) fail with 400.
        const conflictRes = await app.request(`/session/${sessionA.id}/summarize`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-opencorvus-compaction-request": "req-r20-replay",
          },
          body: JSON.stringify({ ...model, auto: false, focus: "different focus" }),
        })
        expect(conflictRes.status).toBe(400)

        // Durable cancelled control replays 409 CompactionCancelledError cleanly.
        const cancelledControlID = compactionRequestControlID(sessionA.id, "req-r20-cancelled")
        SessionControl.create({
          id: cancelledControlID,
          sessionID: sessionA.id,
          kind: "compaction_request",
          payload: {
            source_user_message_id: userMsgID,
            model,
            overflow: false,
          },
        })
        SessionControl.fail({
          id: cancelledControlID,
          sessionID: sessionA.id,
          error: "CompactionCancelledError: aborted by operator",
          payload: {
            error_name: "CompactionCancelledError",
            error_message: "aborted by operator",
            error_data: { sessionID: sessionA.id, message: "aborted by operator" },
          },
        })
        const cancelReplayRes = await app.request(`/session/${sessionA.id}/summarize`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-opencorvus-compaction-request": "req-r20-cancelled",
          },
          body: JSON.stringify({ ...model, auto: true }),
        })
        expect(cancelReplayRes.status).toBe(409)
        const cancelBody = (await cancelReplayRes.json()) as { name: string }
        expect(cancelBody.name).toBe("CompactionCancelledError")

        // CD-02: Harness interrupt op accepts explicit expectedControlID and cancels unleased auto compaction_request.
        const autoControlID = compactionRequestControlID(sessionA.id, "req-r20-auto-abort")
        SessionControl.create({
          id: autoControlID,
          sessionID: sessionA.id,
          kind: "compaction_request",
          payload: {
            source_user_message_id: userMsgID,
            model,
            overflow: false,
          },
        })
        const parsedInterrupt = HarnessOpSchema.parse({
          type: "interrupt",
          expectedControlID: autoControlID,
          reason: "operator aborted auto summarize",
        })
        expect(parsedInterrupt.type).toBe("interrupt")
        if (parsedInterrupt.type === "interrupt") {
          expect(parsedInterrupt.expectedControlID).toBe(autoControlID)
        }
        const { Plugin } = await import("@/plugin")
        const port = await Plugin.openHarnessPort(sessionA.id)
        await port.submit(parsedInterrupt)
        expect(SessionControl.get(autoControlID)?.status).toBe("failed")
      },
    })

    // Cross-session isolation: identical header key in Project B uses distinct map key & control ID.
    await Instance.provide({
      directory: projectB.path,
      fn: async () => {
        const sessionB = await Session.create({ kind: "assistant", title: "CD-01 Session B" })
        sesBID = sessionB.id
        expect(compactionRequestKey(sesAID, "shared-req")).not.toBe(compactionRequestKey(sesBID, "shared-req"))
        expect(compactionRequestControlID(sesAID, "shared-req")).not.toBe(
          compactionRequestControlID(sesBID, "shared-req"),
        )
      },
    })
  })

  test("CD-03: warm cached project config reads detect newly created non-canonical opencorvus.json and throw NonCanonicalConfigFileError", async () => {
    const project = await memoryProject("r20-cd03")
    const canonicalDir = path.join(project.path, ".opencorvus")
    await fs.mkdir(canonicalDir, { recursive: true })
    await fs.writeFile(path.join(canonicalDir, "opencorvus.jsonc"), JSON.stringify({ username: "r20-canonical" }), "utf8")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        // Warm the project config cache.
        const warm = await Config.get()
        expect(warm.username).toBe("r20-canonical")

        // Create a conflicting non-canonical file while the cache is warm.
        const conflictingPath = path.join(project.path, "opencorvus.json")
        await fs.writeFile(conflictingPath, JSON.stringify({ username: "conflicting" }), "utf8")

        let caught: unknown
        try {
          await Config.get()
        } catch (error) {
          caught = error
        }
        expect(ConfigPaths.NonCanonicalConfigFileError.isInstance(caught)).toBe(true)

        // Removing the conflicting file restores canonical reads immediately.
        await fs.rm(conflictingPath, { force: true })
        const recovered = await Config.get()
        expect(recovered.username).toBe("r20-canonical")
      },
    })
  })

  test("CD-04: shared JSON validator and RSI JSON validator reject raw duplicate object keys with HTTP 400", async () => {
    const bodySchema = z.object({ name: z.string(), expected: z.object({ revision: z.number() }).optional() })

    // 1. validateJsonRequestBody rejects duplicate keys
    const duplicateReq = new Request("http://localhost/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"name":"first","name":"second"}',
    })
    let bodyErr: unknown
    try {
      await validateJsonRequestBody(duplicateReq, bodySchema)
    } catch (error) {
      bodyErr = error
    }
    expect(bodyErr).toBeDefined()
    const bodyErrResponse = (bodyErr as { getResponse?: () => Response }).getResponse?.()
    expect(bodyErrResponse?.status).toBe(400)
    const bodyErrJson = (await bodyErrResponse?.json()) as { data?: { message?: string } }
    expect(bodyErrJson.data?.message).toContain('Duplicate JSON object key at "name"')

    // 2. shared Hono validator("json", ...) rejects nested duplicate keys
    const sharedApp = new Hono().post("/mutate", validator("json", bodySchema), (c) => c.json(c.req.valid("json")))
    const sharedDupRes = await sharedApp.request("/mutate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"name":"ok","expected":{"revision":1,"revision":2}}',
    })
    expect(sharedDupRes.status).toBe(400)
    const sharedDupJson = (await sharedDupRes.json()) as { data?: { message?: string } }
    expect(sharedDupJson.data?.message).toContain('Duplicate JSON object key at "expected.revision"')

    const sharedValidRes = await sharedApp.request("/mutate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"name":"ok","expected":{"revision":1}}',
    })
    expect(sharedValidRes.status).toBe(200)

    // 3. RSI PATCH /policy rejects duplicate keys with canonical RsiDomainError 400
    const rsiApp = new Hono().onError(serverErrorResponse).route("/gateway/rsi", createRsiRoutes("gateway"))
    const rsiDupRes = await rsiApp.request("/gateway/rsi/policy", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: '{"scope":"global","scope":"project","expected":{"revision":1}}',
    })
    expect(rsiDupRes.status).toBe(400)
    const rsiBody = (await rsiDupRes.json()) as { error?: { code?: string; message?: string } }
    expect(rsiBody.error?.code).toBe("invalid_request")
    expect(rsiBody.error?.message).toContain('Duplicate JSON object key at "scope"')
  })

  test("CD-05 & CD-06: POST /session with x-opencorvus-request-id converges idempotently, rejects already-claimed message IDs without orphan rows, and CLI enforces canonical message IDs", async () => {
    const project = await memoryProject("r20-cd05")
    const app = new Hono().onError(serverErrorResponse).route("/session", SessionLifecycleRoutes())

    // CD-06: canonical check rejects malformed IDs while accepting valid canonical message IDs.
    expect(Identifier.isCanonical("message", "msg_cdrun001")).toBe(true)
    expect(Identifier.isCanonical("message", "msg_?bad")).toBe(false)
    expect(Identifier.isCanonical("message", "msg_")).toBe(false)
    expect(Identifier.isCanonical("message", "msg_bad!")).toBe(false)

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const countSessions = () =>
          Database.use((db) =>
            db.select({ id: SessionTable.id }).from(SessionTable).where(eq(SessionTable.project_id, Instance.project.id)).all(),
          ).length

        // Concurrent + sequential POST /session with same x-opencorvus-request-id converge to 1 session.
        const [res1, res2] = await Promise.all([
          app.request("/session", {
            method: "POST",
            headers: { "content-type": "application/json", "x-opencorvus-request-id": "msg_cd05race" },
            body: JSON.stringify({ kind: "assistant", title: "CD-05 Race" }),
          }),
          app.request("/session", {
            method: "POST",
            headers: { "content-type": "application/json", "x-opencorvus-request-id": "msg_cd05race" },
            body: JSON.stringify({ kind: "assistant", title: "CD-05 Race" }),
          }),
        ])
        expect(res1.status).toBe(200)
        expect(res2.status).toBe(200)
        const s1 = (await res1.json()) as { id: string }
        const s2 = (await res2.json()) as { id: string }
        expect(s1.id).toBe(s2.id)
        expect(countSessions()).toBe(1)

        // If a message ID is already claimed on a different existing session, POST /session rejects 409 without creating an orphan.
        const other = await Session.create({ kind: "assistant", title: "Existing Owner" })
        const beforeConflictCount = countSessions()
        await Session.updateMessage({
          id: "msg_cd05bound",
          sessionID: other.id,
          role: "user",
          author: "user",
          time: { created: Date.now() },
          agent: "chat",
          model: { providerID: "mock", modelID: "mock" },
        })
        const conflictRes = await app.request("/session", {
          method: "POST",
          headers: { "content-type": "application/json", "x-opencorvus-request-id": "msg_cd05bound" },
          body: JSON.stringify({ kind: "assistant", title: "Should Not Create Orphan" }),
        })
        expect(conflictRes.status).toBe(409)
        const conflictBody = (await conflictRes.json()) as { name: string }
        expect(conflictBody.name).toBe("PublicSessionPromptIdentityConflictError")
        expect(countSessions()).toBe(beforeConflictCount)

        // Verify CLI selectSession forwards x-opencorvus-request-id header.
        let seenHeader: string | undefined
        const stubTarget = {
          directory: project.path,
          remote: false,
          sdk: {
            session: {
              create: async (_body: unknown, opts?: { headers?: Record<string, string> }) => {
                seenHeader = opts?.headers?.["x-opencorvus-request-id"]
                return { data: other }
              },
            },
          },
          at() {
            return stubTarget
          },
        } as unknown as Parameters<typeof selectSession>[0]
        await selectSession(stubTarget, { requestId: "msg_cd05cli", title: "CLI Run" })
        expect(seenHeader).toBe("msg_cd05cli")
      },
    })
  })

  test("CD-07: GET /command with x-opencorvus-command-resolve and CLI preflight surface CommandInvalidDefinitionError for broken definitions and NotFoundError for absent commands", async () => {
    const project = await memoryProject("r20-cd07")
    const commandsDir = path.join(project.path, ".opencorvus", "commands")
    await fs.mkdir(commandsDir, { recursive: true })
    await fs.writeFile(
      path.join(commandsDir, "cdbroken.md"),
      "---\ndescription: [bad\n---\nRun broken command\n",
      "utf8",
    )
    await fs.writeFile(
      path.join(commandsDir, "cdvalid.md"),
      "---\ndescription: Valid R20 command\n---\nRun valid command $ARGUMENTS\n",
      "utf8",
    )

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const app = new Hono().onError(serverErrorResponse).route("/", AppRoutes())

        const brokenRes = await app.request("/command?catalog=true", {
          headers: { "x-opencorvus-command-resolve": encodeURIComponent("cdbroken") },
        })
        expect(brokenRes.status).toBe(400)
        const brokenBody = (await brokenRes.json()) as { name: string; data: { command: string; file: string } }
        expect(brokenBody.name).toBe("CommandInvalidDefinitionError")
        expect(brokenBody.data.command).toBe("cdbroken")
        expect(brokenBody.data.file).toContain("cdbroken.md")

        const missingRes = await app.request("/command?catalog=true", {
          headers: { "x-opencorvus-command-resolve": encodeURIComponent("cdmissing") },
        })
        expect(missingRes.status).toBe(404)
        const missingBody = (await missingRes.json()) as { name: string }
        expect(missingBody.name).toBe("NotFoundError")

        const validRes = await app.request("/command?catalog=true", {
          headers: { "x-opencorvus-command-resolve": encodeURIComponent("cdvalid") },
        })
        expect(validRes.status).toBe(200)
        const validBody = (await validRes.json()) as Array<{ name: string }>
        expect(validBody.map((item) => item.name)).toEqual(["cdvalid"])

        // End-to-end CLI validateExecutionSubmissionPreflight via in-process fetch.
        const sdk = createOpenCorvusClient(inProcessRunClientOptions(project.path, createInProcessFetch()))
        const target = {
          directory: project.path,
          remote: false,
          sdk,
          at() {
            return target
          },
        }
        let preflightErr: unknown
        try {
          await validateExecutionSubmissionPreflight(target, { command: "cdbroken" })
        } catch (error) {
          preflightErr = error
        }
        expect((preflightErr as { name?: string })?.name).toBe("CommandInvalidDefinitionError")

        await expect(validateExecutionSubmissionPreflight(target, { command: "cdvalid" })).resolves.toBeUndefined()
      },
    })
  })
})
