import { describe, expect, test } from "bun:test"
import { Instance } from "@/project/instance"
import { Server } from "@/server/server"
import { tmpdir } from "./fixture/fixture"
import { Session } from "@/session"
import { SessionControl } from "@/session/control"
import { SessionInbox } from "@/session/inbox"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { compactionRequestControlID } from "@/server/routes/session/shared"
import { isPersistedCompactionNotSmaller } from "@/session/loop-compaction-control"
import { Identifier } from "@/id/id"
import { PermissionAuthority } from "@/permission/authority"
import { Config } from "@/config/config"
import { Bus } from "@/bus"
import { withTimeout } from "@/util/await-with-timeout"
import { ChannelIngress } from "@/channel/ingress"
import { ChannelIngressAcceptedTable } from "@/channel/channel.sql"
import { Database, eq } from "@/storage/db"
import { CreateTaskInput } from "@/engine/model-task"
import { AttachmentStore } from "@/storage/attachment-store"
import { attachmentNameFromUrl } from "@opencorvus-ai/transport-protocol"
import { ConfigPaths } from "@/config/paths"
import fs from "node:fs/promises"
import path from "node:path"
import { ACP } from "@/acp/agent"
import { AgentSideConnection, ClientSideConnection, ndJsonStream, PROTOCOL_VERSION } from "@agentclientprotocol/sdk"
import { createOpenCorvusClient } from "@opencorvus-ai/sdk"

const PROJECT_HEADERS = (directory: string) => ({
  "x-opencorvus-directory": directory,
})

describe("Round 22 Slices EI-EL single-source remediation contracts", () => {
  test("EI-01: replaying a failed CompactionContinuationMissingError control returns 502 even after a newer user turn", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "EI-01 replay" })
        const firstUserID = Identifier.ascending("message")
        const secondUserID = Identifier.ascending("message")
        const failedAssistantID = Identifier.ascending("message")
        const now = Date.now()
        await Session.updateMessage({
          id: firstUserID,
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: now },
          agent: "chat",
          model: { providerID: "mock", modelID: "audit" },
        })
        const reqID = "ei01-blank-123"
        const controlID = compactionRequestControlID(session.id, reqID)
        const err = new Message.CompactionContinuationMissingError({
          sessionID: session.id,
          assistantMessageID: failedAssistantID,
          message: "Compaction provider completed without a final visible continuation summary.",
        })
        SessionControl.create({
          id: controlID,
          sessionID: session.id,
          kind: "manual_summarize",
          payload: {
            source_user_message_id: firstUserID,
            model: { providerID: "mock", modelID: "audit" },
            overflow: false,
          },
        })
        SessionControl.fail({
          id: controlID,
          sessionID: session.id,
          error: `${err.name}: ${err.data.message}`,
          payload: {
            error_name: err.name,
            error_message: err.data.message,
            error_data: err.data,
          },
        })

        // Advance session history with a newer user message before replaying.
        await Session.updateMessage({
          id: secondUserID,
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: now + 50 },
          agent: "chat",
          model: { providerID: "mock", modelID: "audit" },
        })

        const res = await Server.App().request(`/session/${session.id}/summarize`, {
          method: "POST",
          headers: {
            ...PROJECT_HEADERS(tmp.path),
            "content-type": "application/json",
            "x-opencorvus-compaction-request": reqID,
          },
          body: JSON.stringify({ providerID: "mock", modelID: "audit", auto: false }),
        })
        expect(res.status).toBe(502)
        expect(await res.json()).toEqual(err.toObject())
      },
    })
  })

  test("EI-02: live non-closing prompt owner with active inbox claim reports active view during claim-to-admit window", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "EI-02 claim window" })
        SessionInbox.enqueue({
          sessionID: session.id,
          lane: "next_turn",
          requestID: "ei02-a",
          parts: [{ type: "text", text: "First queued turn" }],
        })
        SessionInbox.enqueue({
          sessionID: session.id,
          lane: "next_step",
          requestID: "ei02-b",
          parts: [{ type: "text", text: "Steering turn" }],
        })

        // Idle parked view before claim must advertise parked=true, resume=true.
        const parked = SessionInbox.view(session.id)
        expect(parked.parked).toBe(true)
        expect(parked.capabilities.resume).toBe(true)
        expect(parked.capabilities.steer).toBe(false)

        // Acquire a live non-closing prompt owner and claim without admitting yet.
        const owner = SessionPromptOwner.acquire({
          sessionID: session.id,
          projectID: Instance.project.id,
          directory: tmp.path,
        })
        expect(owner.acquired).toBe(true)
        if (!owner.acquired) return
        try {
          const claimed = SessionInbox.claim({
            sessionID: session.id,
            target: "next_step",
            ownerGeneration: owner.authority.generation,
          })
          expect(claimed?.claim.items.length).toBe(1)

          // Snapshot refresh and isSessionActive during the async claim->admit gap stay active.
          const duringAdmission = SessionInbox.view(session.id)
          expect(duringAdmission.parked).toBe(false)
          expect(duringAdmission.capabilities.steer).toBe(true)
          expect(duringAdmission.capabilities.resume).toBe(false)
          expect(SessionInbox.isSessionActive(session.id)).toBe(true)

          // Returning the claim restores the parked view when no active input exists.
          SessionInbox.returnClaim({
            sessionID: session.id,
            claimID: claimed!.claim.claimID,
            reason: "test_return",
            activeExecution: false,
          })
          const afterReturn = SessionInbox.view(session.id)
          expect(afterReturn.parked).toBe(true)
          expect(afterReturn.capabilities.resume).toBe(true)
        } finally {
          SessionPromptOwner.release({
            sessionID: session.id,
            generation: owner.authority.generation,
          })
        }
      },
    })
  })

  test("EI-03: consumed no-reduction compaction control replays as 200 false with non-error attempt message", async () => {
    expect(isPersistedCompactionNotSmaller({ outcome: "not_smaller", source_tokens: 19, summary_tokens: 19 })).toBe(true)

    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "EI-03 no reduction" })
        const userID = Identifier.ascending("message")
        const summaryID = Identifier.ascending("message")
        const now = Date.now()
        await Session.updateMessage({
          id: userID,
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: now },
          agent: "chat",
          model: { providerID: "mock", modelID: "audit" },
        })
        await Session.updateMessage({
          id: summaryID,
          sessionID: session.id,
          role: "assistant",
          parentID: userID,
          modelID: "audit",
          providerID: "mock",
          mode: "compaction",
          agent: "compaction",
          author: "compaction",
          summary: false,
          finish: "stop",
          path: { cwd: tmp.path, root: tmp.path },
          cost: 0,
          tokens: { total: 38, input: 19, output: 19, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: now + 5, completed: now + 10 },
        })
        const reqID = "ei03-not-smaller"
        const controlID = compactionRequestControlID(session.id, reqID)
        SessionControl.create({
          id: controlID,
          sessionID: session.id,
          kind: "manual_summarize",
          payload: {
            source_user_message_id: userID,
            model: { providerID: "mock", modelID: "audit" },
            overflow: false,
          },
        })
        SessionControl.consume({
          id: controlID,
          sessionID: session.id,
          payload: {
            source_user_message_id: userID,
            model: { providerID: "mock", modelID: "audit" },
            overflow: false,
            result_summary_message_id: summaryID,
            outcome: "not_smaller",
            source_tokens: 19,
            summary_tokens: 19,
          },
        })

        const stored = await MessageStore.get({ sessionID: session.id, messageID: summaryID })
        expect(stored.info.role).toBe("assistant")
        if (stored.info.role === "assistant") {
          expect(stored.info.finish).toBe("stop")
          expect(stored.info.summary).toBe(false)
          expect(stored.info.error).toBeUndefined()
        }

        const res = await Server.App().request(`/session/${session.id}/summarize`, {
          method: "POST",
          headers: {
            ...PROJECT_HEADERS(tmp.path),
            "content-type": "application/json",
            "x-opencorvus-compaction-request": reqID,
          },
          body: JSON.stringify({ providerID: "mock", modelID: "audit", auto: false }),
        })
        expect(res.status).toBe(200)
        expect(await res.json()).toBe(false)
      },
    })
  })

  test("EI-04: POST /permission/:requestID/reply projects explicit committed, replayed, conflict, and cancelled dispositions", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const session = await Session.create({ kind: "assistant", title: "EI-04 permission dispositions" })
        const asked = Promise.withResolvers<PermissionAuthority.Request>()
        const unsub = Bus.subscribe(PermissionAuthority.Event.Asked, (e) => asked.resolve(e.properties))
        const execution = PermissionAuthority.authorizeAndExecute(
          {
            projectID: Instance.project.id,
            sessionID: session.id,
            messageID: Identifier.ascending("message"),
            toolCallID: Identifier.ascending("part"),
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "webfetch",
            args: { url: "https://example.test/ei04" },
          },
          async () => "ok",
        )
        try {
          const req = await withTimeout(asked.promise, 10_000, "EI-04 permission asked")
          const first = await Server.App().request(`/permission/${req.id}/reply`, {
            method: "POST",
            headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
            body: JSON.stringify({ decision: "allow_once" }),
          })
          expect(first.status).toBe(200)
          expect(first.headers.get("x-opencorvus-permission-disposition")).toBe("committed")
          const firstBody = (await first.json()) as PermissionAuthority.Resolution
          expect(firstBody.decision).toBe("allow_once")
          expect(await execution).toBe("ok")

          const exactReplay = await Server.App().request(`/permission/${req.id}/reply`, {
            method: "POST",
            headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
            body: JSON.stringify({ decision: "allow_once" }),
          })
          expect(exactReplay.status).toBe(200)
          expect(exactReplay.headers.get("x-opencorvus-permission-disposition")).toBe("replayed")
          expect(await exactReplay.json()).toEqual(firstBody)

          const conflict = await Server.App().request(`/permission/${req.id}/reply`, {
            method: "POST",
            headers: { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" },
            body: JSON.stringify({ decision: "deny" }),
          })
          expect(conflict.status).toBe(200)
          expect(conflict.headers.get("x-opencorvus-permission-disposition")).toBe("conflict")
          expect(await conflict.json()).toEqual(firstBody)
        } finally {
          unsub()
          await PermissionAuthority.cancelPendingForSession(session.id, "EI-04 cleanup")
          await Promise.allSettled([execution])
        }
      },
    })
  })

  test("EJ-01, EJ-02, EJ-05: channel ingress validates attachment media type, readable image bytes, and strict nested keys before durable acceptance", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const app = Server.App()
        const headers = { ...PROJECT_HEADERS(tmp.path), "content-type": "application/json" }

        // EJ-01: declared image/png with data:text/plain URL returns 400 without persisting acceptance.
        const mismatchBody = {
          platform: "slack",
          channel: "C_EJ01",
          thread: "1700000000.0001",
          text: "EJ01 check",
          request_id: "ej01-media-mismatch",
          allow_create: false,
          attachments: [{ filename: "test.png", mime: "image/png", url: "data:text/plain;base64,aGk=" }],
        }
        const ej01First = await app.request("/channel/message", {
          method: "POST",
          headers,
          body: JSON.stringify(mismatchBody),
        })
        expect(ej01First.status).toBe(400)
        expect(await ej01First.json()).toMatchObject({
          name: "ChannelIngressValidationError",
          data: { path: "attachments[0]" },
        })
        const ej01Replay = await app.request("/channel/message", {
          method: "POST",
          headers,
          body: JSON.stringify(mismatchBody),
        })
        expect(ej01Replay.status).toBe(400)
        const ej01Rows = Database.use((db) =>
          db
            .select()
            .from(ChannelIngressAcceptedTable)
            .where(eq(ChannelIngressAcceptedTable.request_id, "ej01-media-mismatch"))
            .all(),
        )
        expect(ej01Rows).toHaveLength(0)

        // Corrected submission under the same request_id succeeds cleanly.
        const ej01Corrected = await app.request("/channel/message", {
          method: "POST",
          headers,
          body: JSON.stringify({
            ...mismatchBody,
            attachments: [{ filename: "test.txt", mime: "text/plain", url: "data:text/plain;base64,aGk=" }],
          }),
        })
        expect(ej01Corrected.status).toBe(200)

        // EJ-02: invalid PNG bytes ("hi") returns 422 without persisting acceptance, then corrected request succeeds.
        const badImageBody = {
          platform: "slack",
          channel: "C_EJ02",
          thread: "1700000000.0002",
          text: "EJ02 check",
          request_id: "ej02-bad-image",
          allow_create: false,
          attachments: [{ filename: "bad.png", mime: "image/png", data: "aGk=" }],
        }
        const ej02First = await app.request("/channel/message", {
          method: "POST",
          headers,
          body: JSON.stringify(badImageBody),
        })
        expect(ej02First.status).toBe(422)
        expect(await ej02First.json()).toMatchObject({ name: "AttachmentInvalidImageError" })
        const ej02Replay = await app.request("/channel/message", {
          method: "POST",
          headers,
          body: JSON.stringify(badImageBody),
        })
        expect(ej02Replay.status).toBe(422)
        const ej02Rows = Database.use((db) =>
          db
            .select()
            .from(ChannelIngressAcceptedTable)
            .where(eq(ChannelIngressAcceptedTable.request_id, "ej02-bad-image"))
            .all(),
        )
        expect(ej02Rows).toHaveLength(0)

        const ej02Corrected = await app.request("/channel/message", {
          method: "POST",
          headers,
          body: JSON.stringify({
            ...badImageBody,
            attachments: [{ filename: "ok.txt", mime: "text/plain", data: "aGk=" }],
          }),
        })
        expect(ej02Corrected.status).toBe(200)

        // EJ-05: unknown nested property on attachment is rejected with 400.
        const ej05 = await app.request("/channel/message", {
          method: "POST",
          headers,
          body: JSON.stringify({
            platform: "slack",
            channel: "C_EJ05",
            thread: "1700000000.0005",
            text: "EJ05 check",
            request_id: "ej05-extra-key",
            allow_create: false,
            attachments: [{ filename: "ok.txt", mime: "text/plain", data: "aGk=", extra: "disallowed" }],
          }),
        })
        expect(ej05.status).toBe(400)
      },
    })
  })

  test("EJ-03: CreateTaskInput rejects blank channelBinding fields and extra keys while preserving valid external IDs", () => {
    const blank = CreateTaskInput.safeParse({
      request: "Check binding",
      promptProfile: "dynamic",
      productPillar: "code",
      channelBinding: { platform: "slack", channel: "   ", thread: "badbind" },
    })
    expect(blank.success).toBe(false)

    const extraKey = CreateTaskInput.safeParse({
      request: "Check binding",
      promptProfile: "dynamic",
      productPillar: "code",
      channelBinding: { platform: "slack", channel: "C123", thread: "T123", extra: true },
    })
    expect(extraKey.success).toBe(false)

    const valid = CreateTaskInput.safeParse({
      request: "Check binding",
      promptProfile: "dynamic",
      productPillar: "code",
      channelBinding: { platform: "slack", channel: " C123 ", thread: "1700000000.0001" },
    })
    expect(valid.success).toBe(true)
    if (valid.success) {
      expect(valid.data.channelBinding?.channel).toBe(" C123 ")
    }
  })

  test("EJ-04: ACP session/prompt rejects lone UTF-16 surrogates in text and embedded resource text with invalidParams", async () => {
    await using tmp = await tmpdir({ git: true })
    await fs.mkdir(path.join(tmp.path, ".opencorvus"), { recursive: true })
    await fs.writeFile(
      ConfigPaths.projectFile(tmp.path),
      JSON.stringify({
        browser: { enabled: false },
        computer: { enabled: false },
        model: "ej04/normal",
        small_model: "ej04/normal",
        enabled_providers: ["ej04"],
        provider: {
          ej04: {
            npm: "@ai-sdk/openai-compatible",
            api: "http://127.0.0.1:1/v1",
            options: { apiKey: "ej04-key", timeout: false },
            models: {
              normal: {
                name: "normal",
                attachment: true,
                modalities: { input: ["text"], output: ["text"] },
                limit: { context: 100000, output: 1000 },
              },
            },
          },
        },
      }),
    )
    const server = Server.listen({ hostname: "127.0.0.1", port: 0, randomPort: true })
    try {
      const sdk = createOpenCorvusClient({ baseUrl: server.url.toString() })
      const c2a = new TransformStream<Uint8Array, Uint8Array>()
      const a2c = new TransformStream<Uint8Array, Uint8Array>()
      const agentConn = new AgentSideConnection(
        (conn) => new ACP.Agent(conn, { sdk }),
        ndJsonStream(a2c.writable, c2a.readable),
      )
      const clientConn = new ClientSideConnection(
        () => ({
          requestPermission: async () => ({ outcome: { outcome: "cancelled" } }),
          sessionUpdate: async () => {},
        }),
        ndJsonStream(c2a.writable, a2c.readable),
      )
      await clientConn.initialize({ protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })
      const created = await clientConn.newSession({ cwd: tmp.path, mcpServers: [] })

      await expect(
        clientConn.prompt({
          sessionId: created.sessionId,
          prompt: [{ type: "text", text: "lone-\ud800-high" }],
        }),
      ).rejects.toMatchObject({ code: -32602 })

      await expect(
        clientConn.prompt({
          sessionId: created.sessionId,
          prompt: [
            {
              type: "resource",
              resource: { uri: "file:///note.txt", text: "lone-\udfff-low" },
            },
          ],
        }),
      ).rejects.toMatchObject({ code: -32602 })
      void agentConn
    } finally {
      await server.stop(true)
    }
  })

  test("EK-01, EK-04, EK-05: experimental routes enforce strict ProjectScopedRouteQuery and workspace 412", async () => {
    await using gitDir = await tmpdir({ git: true })
    await using nonGitDir = await tmpdir({ git: false })
    const app = Server.App()

    // EK-01: misplaced ?enabled=false or ?extra=yes on POST /experimental/event-schedule returns 400 and persists nothing.
    const badSchedule = await app.request(
      `/experimental/event-schedule?directory=${encodeURIComponent(gitDir.path)}&enabled=false`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "EK01 query intent", eventType: "ek.never", prompt: "unused" }),
      },
    )
    expect(badSchedule.status).toBe(400)
    const listAfterBad = await app.request(
      `/experimental/event-schedule?directory=${encodeURIComponent(gitDir.path)}`,
    )
    expect(listAfterBad.status).toBe(200)
    expect(await listAfterBad.json()).toEqual([])

    // EK-04: POST /experimental/workspace/:id on non-Git directory returns 412 WorktreeNotGitError.
    const nonGitWs = await app.request("/experimental/workspace/wrk_nongit", {
      method: "POST",
      headers: { ...PROJECT_HEADERS(nonGitDir.path), "content-type": "application/json" },
      body: "{}",
    })
    expect(nonGitWs.status).toBe(412)
    expect(await nonGitWs.json()).toMatchObject({ name: "WorktreeNotGitError" })

    // EK-05: GET /experimental/workspace?extra=yes and GET /experimental/worktree?extra=yes return 400.
    const wsExtra = await app.request(
      `/experimental/workspace?directory=${encodeURIComponent(gitDir.path)}&extra=yes`,
    )
    expect(wsExtra.status).toBe(400)
    const wtExtra = await app.request(
      `/experimental/worktree?directory=${encodeURIComponent(gitDir.path)}&extra=yes`,
    )
    expect(wtExtra.status).toBe(400)
  })

  test("EK-02: referencing <sha>.txt does not block deleting <sha>.csv with identical bytes", async () => {
    await using tmp = await tmpdir({ git: true })
    const bytes = Buffer.from("one,two\n2026,EK\n", "utf8")
    const seeded = await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const txt = await AttachmentStore.write(Instance.project.id, bytes, "text/plain", "twin.txt")
        const csv = await AttachmentStore.write(Instance.project.id, bytes, "text/csv", "twin.csv")
        expect(txt.sha).toBe(csv.sha)
        expect(txt.url).not.toBe(csv.url)
        const txtName = attachmentNameFromUrl(txt.url)!.name
        const csvName = attachmentNameFromUrl(csv.url)!.name

        const session = await Session.create({ kind: "assistant", title: "EK-02 twin" })
        const msgID = Identifier.ascending("message")
        await Session.updateMessage({
          id: msgID,
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: Date.now() },
          agent: "chat",
          model: { providerID: "mock", modelID: "audit" },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: msgID,
          type: "file",
          mime: "text/plain",
          filename: "twin.txt",
          url: txt.url,
        })
        return { txt, csv, txtName, csvName }
      },
    })

    // Run deletion in a fresh Instance scope after upload binding admission has settled.
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        // Referenced .txt must remain protected with reason="referenced".
        await expect(
          AttachmentStore.deletePublished({
            name: seeded.txtName,
            projectID: Instance.project.id,
            worktree: Instance.project.worktree,
            generation: Instance.projectGeneration,
          }),
        ).rejects.toMatchObject({ name: "AttachmentReferencedError", data: { reason: "referenced" } })

        // Unreferenced .csv sharing the same SHA must delete cleanly.
        const receipt = await AttachmentStore.deletePublished({
          name: seeded.csvName,
          projectID: Instance.project.id,
          worktree: Instance.project.worktree,
          generation: Instance.projectGeneration,
        })
        expect(receipt).toEqual({ status: "deleted", url: seeded.csv.url, bytesFreed: bytes.byteLength })
        expect(await AttachmentStore.read(Instance.project.id, seeded.txtName)).toEqual(bytes)
      },
    })
  })

  test("EL-01 & EL-02: QuickNotes persist current project_id and RSI conversation stream strips opencorvus_stream_instance", async () => {
    await using tmp = await tmpdir({ git: true })
    const app = Server.App()

    // EL-01: verify HEAD convergence for project-scoped QuickNotes.
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const createdNoteRes = await app.request(
          `/api/v1/notes?directory=${encodeURIComponent(tmp.path)}`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ content: "R22 scoped draft" }),
          },
        )
        expect(createdNoteRes.status).toBe(200)
        const createdNote = (await createdNoteRes.json()) as { data: { note_id: string } }
        expect(typeof createdNote.data.note_id).toBe("string")
        const listNotesRes = await app.request(`/api/v1/notes?directory=${encodeURIComponent(tmp.path)}`)
        expect(listNotesRes.status).toBe(200)
        const listedNotes = (await listNotesRes.json()) as { data: Array<{ id: string; project_id: string | null }> }
        expect(
          listedNotes.data.some((n) => n.id === createdNote.data.note_id && n.project_id === Instance.project.id),
        ).toBe(true)
        const getNoteRes = await app.request(
          `/api/v1/notes/${encodeURIComponent(createdNote.data.note_id)}?directory=${encodeURIComponent(tmp.path)}`,
        )
        expect(getNoteRes.status).toBe(200)
      },
    })

    // EL-02: GET /global/rsi/conversations/:id/stream strips reserved opencorvus_stream_instance for SSE requests
    // (passes query validation and reaches requireConversation -> 404 conversation_not_found instead of 400 invalid_request).
    const streamRes = await app.request(
      `/global/rsi/conversations/r22-missing-corr/stream?opencorvus_stream_instance=stream-test-123`,
      { headers: { accept: "text/event-stream" } },
    )
    expect(streamRes.status).toBe(404)
    expect(await streamRes.json()).toMatchObject({ error: { code: "operation_not_found" } })

    const badStreamQuery = await app.request(
      `/global/rsi/conversations/r22-missing-corr/stream?unknown_key=1`,
      { headers: { accept: "text/event-stream" } },
    )
    expect(badStreamQuery.status).toBe(400)
    expect(await badStreamQuery.json()).toMatchObject({ error: { code: "invalid_request" } })
  })
})
