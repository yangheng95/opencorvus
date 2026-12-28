import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Hono } from "hono"
import { HTTPException } from "hono/http-exception"
import { ImportFileInvalidJsonError, readSessionImportFile } from "@/cli/cmd/import"
import { acquireControlLeaseInTransaction } from "@/engine/control-lease"
import { ExpertSquadConfigurationStore } from "@/expert-squad/configuration"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { ProtocolStore } from "@/protocol/store"
import { Question } from "@/question"
import { currentRuntimeProcessOccurrence } from "@/runtime/process-occurrence"
import { selectProjectDirectory } from "@/server/directory"
import { readExplicitRequestIDHeader, resolveIdempotentRequestID, serverErrorResponse } from "@/server/error-handler"
import { HttpGlobalTaskListQuery, HttpTaskListQuery } from "@/server/query-schema"
import { GlobalEventRoutes } from "@/server/routes/global-events"
import { MailboxRoutes } from "@/server/routes/mailbox"
import { QuestionRoutes } from "@/server/routes/question"
import { SessionLifecycleRoutes } from "@/server/routes/session/lifecycle"
import { SessionMessageRoutes } from "@/server/routes/session/messages"
import { readCompactionRequestHeader } from "@/server/routes/session/shared"
import { CatalogQuery } from "@/server/routes/squad-route-contracts"
import { Session } from "@/session"
import { publishCompactionCheckpoint } from "@/session/assistant-commits"
import { CompactionCoverage } from "@/session/compaction-coverage"
import { SessionDeletionRuntimeNotSettledError } from "@/session/deletion-authority"
import { Message } from "@/session/message"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionPromptOwnerTable, SessionTable } from "@/session/session.sql"
import { Database, eq } from "@/storage/db"
import { readSessionDeletionBoundariesSince } from "@/task-api/retention-boundaries"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

const tempDirs: string[] = []

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

describe("Round 22 Slices CK & CL positive backend remediation contracts", () => {
  test("CK-01: write-only Expert Squad secrets stay protected across secret-to-text schema changes", async () => {
    const identity = {
      installationScope: "global" as const,
      projectID: null,
      namespace: "local" as const,
      id: "ck01-secret-guard",
    }
    const secretSchema = {
      fields: [
        {
          key: "sample",
          label: "Sample Secret",
          type: "secret" as const,
          required: true,
        },
      ],
    }
    const textSchema = {
      fields: [
        {
          key: "sample",
          label: "Sample Text",
          type: "text" as const,
          required: true,
        },
      ],
    }

    try {
      const saved = await ExpertSquadConfigurationStore.update({
        identity,
        configuration: secretSchema,
        updates: { sample: "CK-marker-only" },
      })
      expect(saved.fields[0]).toMatchObject({ key: "sample", type: "secret", configured: true })
      expect("value" in saved.fields[0]!).toBe(false)

      await expect(
        ExpertSquadConfigurationStore.assertStoredCompatible({
          identity,
          configuration: textSchema,
        }),
      ).rejects.toThrow(/expected text, stored secret/)

      const inspectedAsText = await ExpertSquadConfigurationStore.inspect({
        identity,
        configuration: textSchema,
      })
      expect(inspectedAsText.fields[0]).toMatchObject({ key: "sample", type: "text", configured: false })
      expect("value" in inspectedAsText.fields[0]!).toBe(false)

      const runtimeValuesAsText = await ExpertSquadConfigurationStore.values({
        identity,
        configuration: textSchema,
      })
      expect(runtimeValuesAsText).toEqual({})

      // Explicit replacement after clearing permits switching to a new text value.
      await ExpertSquadConfigurationStore.update({
        identity,
        configuration: secretSchema,
        updates: { sample: null },
      })
      await ExpertSquadConfigurationStore.assertStoredCompatible({
        identity,
        configuration: textSchema,
      })
      const replaced = await ExpertSquadConfigurationStore.update({
        identity,
        configuration: textSchema,
        updates: { sample: "public-label" },
      })
      expect(replaced.fields[0]).toMatchObject({ key: "sample", type: "text", configured: true, value: "public-label" })
    } finally {
      await ExpertSquadConfigurationStore.remove(identity)
    }
  })

  test("CK-02: repeated directory query parameters fail with HTTP 400 while single selectors resolve cleanly", () => {
    expect(selectProjectDirectory({ queryDirectories: ["/proj/a"], headerDirectory: "/proj/b" })).toBe("/proj/a")
    expect(selectProjectDirectory({ queryDirectories: [], headerDirectory: "/proj/b" })).toBe("/proj/b")

    let caught: unknown
    try {
      selectProjectDirectory({ queryDirectories: ["/proj/a", "/proj/b"] })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(HTTPException)
    expect((caught as HTTPException).status).toBe(400)
    expect((caught as HTTPException).message).toContain("Repeated directory query parameter")
  })

  test("CK-03: x-opencorvus-request-id enforces the canonical 200-character limit identically to requestID bodies", () => {
    const exact200 = "r".repeat(200)
    expect(readExplicitRequestIDHeader(exact200)).toBe(exact200)

    const mockContext = (headerValue: string | undefined) => ({
      req: {
        header: (name: string) => (name.toLowerCase() === "x-opencorvus-request-id" ? headerValue : undefined),
      },
    })
    expect(resolveIdempotentRequestID(mockContext(exact200), undefined)).toBe(exact200)

    let caught: unknown
    try {
      resolveIdempotentRequestID(mockContext("r".repeat(201)), undefined)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(HTTPException)
    expect((caught as HTTPException).status).toBe(400)
    expect((caught as HTTPException).message).toContain("200")
  })

  test("CK-04: CLI snapshot import rejects duplicate JSON keys with ImportFileInvalidJsonError", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "r22-ck04-"))
    tempDirs.push(dir)
    const dupFile = path.join(dir, "dup-snapshot.json")
    await fs.writeFile(
      dupFile,
      '{"schemaVersion":2,"schemaVersion":1,"info":{"id":"ses_ck04dup","title":"A","title":"B"},"messages":[]}',
      "utf8",
    )

    let caught: unknown
    try {
      await readSessionImportFile(dupFile)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(ImportFileInvalidJsonError)
    expect((caught as Error).message).toContain("duplicate JSON key")
    expect((caught as Error).message).toContain("schemaVersion")
  })

  test("CK-05: mailbox routes reject unexpected fields and non-empty/duplicate read-all bodies with HTTP 400", async () => {
    const app = new Hono().onError(serverErrorResponse).route("/mailbox", MailboxRoutes())

    const badReadAllBody = await app.request("http://localhost/mailbox/read-all", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dryRun: true, projectID: "prj_other" }),
    })
    expect(badReadAllBody.status).toBe(400)

    const dupReadAllBody = await app.request("http://localhost/mailbox/read-all", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: '{"projectID":"a","projectID":"b"}',
    })
    expect(dupReadAllBody.status).toBe(400)

    const okEmptyReadAll = await app.request("http://localhost/mailbox/read-all", {
      method: "PATCH",
    })
    expect(okEmptyReadAll.status).toBe(200)
    expect(await okEmptyReadAll.json()).toEqual({ changedCount: 0 })

    const badAction = await app.request("http://localhost/mailbox/mbx_test", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "archive", dryRun: true }),
    })
    expect(badAction.status).toBe(400)

    const badQuery = await app.request("http://localhost/mailbox?projectID=prj_x")
    expect(badQuery.status).toBe(400)
  })

  test("CK-06 & CK-07: Task list query and Squad catalog query reject unsupported/misspelled filter keys", () => {
    expect(HttpTaskListQuery.safeParse({ q: "alpha", limit: "10" }).success).toBe(true)
    const badTaskQuery = HttpTaskListQuery.safeParse({ search: "alpha", projectID: "prj_b" })
    expect(badTaskQuery.success).toBe(false)
    if (!badTaskQuery.success) {
      expect(badTaskQuery.error.issues[0]?.code).toBe("unrecognized_keys")
    }

    const badGlobalTaskQuery = HttpGlobalTaskListQuery.safeParse({ projectID: "prj_b" })
    expect(badGlobalTaskQuery.success).toBe(false)

    expect(CatalogQuery.safeParse({ sessionID: "ses_valid1234" }).success).toBe(true)
    expect(CatalogQuery.safeParse({}).success).toBe(true)
    const badCatalogQuery = CatalogQuery.safeParse({ sessionId: "ses_valid1234" })
    expect(badCatalogQuery.success).toBe(false)
    if (!badCatalogQuery.success) {
      expect(badCatalogQuery.error.issues[0]?.code).toBe("unrecognized_keys")
    }
  })

  test("CL-01: exporting a compacted session and restoring into an empty database preserves checkpoint and orderKey", async () => {
    const project = await memoryProject("r22-cl01")
    let exported!: Parameters<typeof Session.importSnapshot>[0]
    let originalCompactionOrderKey = ""

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "CL-01 Compacted" })
        const t0 = Date.now() - 60_000
        const userID = Identifier.ascending("message")
        const userTextID = Identifier.ascending("part")
        const summaryID = Identifier.ascending("message")
        const summaryTextID = Identifier.ascending("part")
        const compactionPartID = Identifier.ascending("part")

        await Session.updateMessage(
          Message.User.parse({
            id: userID,
            sessionID: session.id,
            role: "user",
            author: "operator",
            time: { created: t0 },
            agent: "build",
            model: { providerID: "r22", modelID: "r22-stream" },
          }),
        )
        await Session.updatePart(
          Message.TextPart.parse({
            id: userTextID,
            sessionID: session.id,
            messageID: userID,
            type: "text",
            text: "Summarize the project status.",
          }),
        )

        const summaryInfo = Message.Assistant.parse({
          id: summaryID,
          sessionID: session.id,
          role: "assistant",
          author: "compaction",
          summary: true,
          parentID: userID,
          acceptedInputMessageIDs: [userID],
          time: { created: t0 + 1000, completed: t0 + 2000 },
          modelID: "r22-stream",
          providerID: "r22",
          mode: "compaction",
          agent: "compaction",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 20, input: 10, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
          finish: "stop",
        })
        await Session.updateMessage({ ...summaryInfo, time: { created: t0 + 1000 } })
        await Session.updatePart(
          Message.TextPart.parse({
            id: summaryTextID,
            sessionID: session.id,
            messageID: summaryID,
            type: "text",
            text: "Compacted handoff summary.",
          }),
        )
        const persistedUserMessages = await Session.messages({ sessionID: session.id })
        const coveredParts = CompactionCoverage.snapshot(persistedUserMessages)
        const checkpoint = await publishCompactionCheckpoint({
          info: summaryInfo,
          part: Message.CompactionPart.parse({
            id: compactionPartID,
            sessionID: session.id,
            messageID: summaryID,
            type: "compaction",
            auto: false,
            covered_parts: coveredParts,
          }),
        })
        originalCompactionOrderKey = checkpoint.part.orderKey ?? ""
        expect(originalCompactionOrderKey.length).toBeGreaterThan(0)

        exported = {
          info: await Session.get(session.id),
          messages: await Session.messages({ sessionID: session.id }),
        }
      },
    })

    // Wipe the database completely so restore runs into an empty DB with no pre-existing session rows.
    await Instance.disposeAll()
    await resetMemoryDatabase()

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Session.importSnapshot(exported)
        const restored = await Session.get(exported.info.id)
        expect(restored.id).toBe(exported.info.id)
        const restoredMessages = await Session.messages({ sessionID: restored.id })
        const restoredSummary = restoredMessages.find((m) => m.info.role === "assistant" && m.info.summary === true)
        expect(restoredSummary).toBeDefined()
        const restoredCheckpoint = restoredSummary?.parts.find((p) => p.type === "compaction")
        expect(restoredCheckpoint?.type).toBe("compaction")
        expect(restoredCheckpoint?.orderKey).toBe(originalCompactionOrderKey)
      },
    })
  })

  test("CL-02: physical session deletion stores pre-delete info in protocol_event for cross-process /global/event SSE", async () => {
    const project = await memoryProject("r22-cl02")
    let deletedSession!: Session.Info
    let beforeRowID = 0

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        deletedSession = await Session.create({ kind: "assistant", title: "CL-02 Physical Delete" })
        beforeRowID = readSessionDeletionBoundariesSince(0).at(-1)?.rowid ?? 0
        const operationID = Identifier.ascending("call")
        const ownerOccurrenceID = JSON.stringify({
          operationID,
          pid: process.pid,
          processInstanceID: currentRuntimeProcessOccurrence().processInstanceID,
          occurrenceID: currentRuntimeProcessOccurrence().occurrenceID,
        })
        Database.immediateTransaction((db) => {
          const lease = acquireControlLeaseInTransaction(db, {
            target: "session_deletion",
            targetID: deletedSession.id,
            ownerOccurrenceID,
            now: Date.now(),
            leaseMilliseconds: 60_000,
          })
          expect(lease.acquired).toBe(true)
          const authority = ProtocolStore.authorizePhysicalSessionDeletionInTransaction({
            sessionID: deletedSession.id,
            cleanupOperationID: operationID,
            leaseID: lease.lease.id,
            ownerOccurrenceID,
            now: Date.now(),
            info: deletedSession,
          })
          db.delete(SessionTable).where(eq(SessionTable.id, deletedSession.id)).run()
          ProtocolStore.appendPhysicalSessionDeletedInTransaction(authority)
        })
      },
    })

    // Confirm row is physically gone while protocol_event still carries full Session.Info.
    const gone = Database.use((db) =>
      db.select().from(SessionTable).where(eq(SessionTable.id, deletedSession.id)).get(),
    )
    expect(gone).toBeUndefined()

    const boundaries = readSessionDeletionBoundariesSince(beforeRowID)
    const match = boundaries.find((b) => b.sessionID === deletedSession.id)
    expect(match?.info?.id).toBe(deletedSession.id)
    expect(match?.info?.title).toBe("CL-02 Physical Delete")

    // Verify GlobalEventRoutes SSE emits physical deletion boundaries written externally.
    const app = new Hono().route("/global", GlobalEventRoutes())
    const controller = new AbortController()
    const streamRes = await app.request("http://localhost/global/event", { signal: controller.signal })
    expect(streamRes.status).toBe(200)
    const reader = streamRes.body!.getReader()
    const decoder = new TextDecoder()
    let buffer = ""
    // Read initial server.connected frame
    const first = await reader.read()
    buffer += decoder.decode(first.value ?? new Uint8Array(), { stream: true })
    expect(buffer).toContain("server.connected")

    // Now simulate an external CLI physical deletion after stream connected
    let externalDeleted!: Session.Info
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        externalDeleted = await Session.create({ kind: "assistant", title: "CL-02 External Physical" })
        const operationID = Identifier.ascending("call")
        const ownerOccurrenceID = JSON.stringify({
          operationID,
          pid: process.pid,
          processInstanceID: currentRuntimeProcessOccurrence().processInstanceID,
          occurrenceID: currentRuntimeProcessOccurrence().occurrenceID,
        })
        Database.immediateTransaction((db) => {
          const lease = acquireControlLeaseInTransaction(db, {
            target: "session_deletion",
            targetID: externalDeleted.id,
            ownerOccurrenceID,
            now: Date.now(),
            leaseMilliseconds: 60_000,
          })
          expect(lease.acquired).toBe(true)
          const authority = ProtocolStore.authorizePhysicalSessionDeletionInTransaction({
            sessionID: externalDeleted.id,
            cleanupOperationID: operationID,
            leaseID: lease.lease.id,
            ownerOccurrenceID,
            now: Date.now(),
            info: externalDeleted,
          })
          db.delete(SessionTable).where(eq(SessionTable.id, externalDeleted.id)).run()
          ProtocolStore.appendPhysicalSessionDeletedInTransaction(authority)
        })
      },
    })

    const deadline = Date.now() + 5000
    while (Date.now() < deadline && !(buffer.includes("session.deleted") && buffer.includes(externalDeleted.id))) {
      const next = await Promise.race([
        reader.read(),
        new Promise<{ done: true; value: undefined }>((resolve) =>
          setTimeout(() => resolve({ done: true, value: undefined }), 1200),
        ),
      ])
      if (next.value) buffer += decoder.decode(next.value, { stream: true })
    }
    controller.abort()
    expect(buffer).toContain("session.deleted")
    expect(buffer).toContain(externalDeleted.id)
    expect(buffer).toContain("CL-02 External Physical")
  })

  test("CL-03: settleForDeletion distinguishes live peer idle standby with ownerPid and retires self idle standby", async () => {
    const project = await memoryProject("r22-cl03")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const peerSession = await Session.create({ kind: "assistant", title: "CL-03 Peer Standby" })
        const selfSession = await Session.create({ kind: "assistant", title: "CL-03 Self Standby" })
        const selfProc = currentRuntimeProcessOccurrence()
        const now = Date.now()

        Database.immediateTransaction((db) => {
          db.insert(SessionPromptOwnerTable)
            .values([
              {
                session_id: peerSession.id,
                project_id: Instance.project.id,
                generation: Identifier.ascending("call"),
                owner_pid: 424242,
                owner_process_instance_id: "peer-live-instance",
                owner_occurrence_id: "peer-live-occurrence",
                directory: project.path,
                active_input_message_id: null,
                inbox_wake_seq: 0,
                inbox_closing: 0,
                time_acquired: now,
                time_heartbeat: now,
              },
              {
                session_id: selfSession.id,
                project_id: Instance.project.id,
                generation: Identifier.ascending("call"),
                owner_pid: selfProc.pid,
                owner_process_instance_id: selfProc.processInstanceID,
                owner_occurrence_id: selfProc.occurrenceID,
                directory: project.path,
                active_input_message_id: null,
                inbox_wake_seq: 0,
                inbox_closing: 0,
                time_acquired: now,
                time_heartbeat: now,
              },
            ])
            .run()
        })

        using _hook = SessionPromptOwner.TestHooks.installOwnerObservation(() => "exact_live")

        let caught: unknown
        try {
          SessionPromptOwner.settleForDeletion([peerSession.id])
        } catch (error) {
          caught = error
        }
        expect(caught).toBeInstanceOf(SessionDeletionRuntimeNotSettledError)
        const typed = caught as SessionDeletionRuntimeNotSettledError
        expect(typed.reason).toBe("live_peer_standby")
        expect(typed.ownerPid).toBe(424242)
        expect(typed.message).toContain("idle standby")
        expect(typed.message).toContain("424242")

        // Current process's own idle standby retires cleanly under settleForDeletion.
        expect(() => SessionPromptOwner.settleForDeletion([selfSession.id])).not.toThrow()
        expect(SessionPromptOwner.current(selfSession.id)).toBeUndefined()
      },
    })
  })

  test("CL-04: Question routes enforce strict query, strict reply body, and empty/duplicate-free reject body", async () => {
    const project = await memoryProject("r22-cl04")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const app = new Hono().onError(serverErrorResponse).route("/question", QuestionRoutes())

        const badListQuery = await app.request("http://localhost/question?sessionID=ses_extra")
        expect(badListQuery.status).toBe(400)

        const okList = await app.request("http://localhost/question")
        expect(okList.status).toBe(200)
        expect(await okList.json()).toEqual([])

        const parsedExtraReply = Question.Reply.safeParse({ answers: [["yes"]], extraField: 1 })
        expect(parsedExtraReply.success).toBe(false)

        const badRejectBody = await app.request("http://localhost/question/que_test1234/reject", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ reject: false, answers: [["keep"]] }),
        })
        expect(badRejectBody.status).toBe(400)

        const dupRejectBody = await app.request("http://localhost/question/que_test1234/reject", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: '{"a":1,"a":2}',
        })
        expect(dupRejectBody.status).toBe(400)
      },
    })
  })

  test("CL-05 & CL-06: summarize rejects unknown fields and summarize/abort reject duplicate folded compaction headers", async () => {
    const project = await memoryProject("r22-cl05-06")
    expect(readCompactionRequestHeader("req-1")).toBe("req-1")
    for (const bad of ["", "   ", "req-1, req-1", "req-1, req-2", "x".repeat(201)]) {
      let caught: unknown
      try {
        readCompactionRequestHeader(bad)
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(HTTPException)
      expect((caught as HTTPException).status).toBe(400)
    }

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "CL-05/06 Summarize" })
        const app = new Hono()
          .onError(serverErrorResponse)
          .route("/session", SessionLifecycleRoutes())
          .route("/session", SessionMessageRoutes())

        const badBodyRes = await app.request(`http://localhost/session/${session.id}/summarize`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            providerID: "r22",
            modelID: "r22-stream",
            automatic: true,
            focusText: "should reject",
          }),
        })
        expect(badBodyRes.status).toBe(400)

        const dupHeaderSummarize = await app.request(`http://localhost/session/${session.id}/summarize`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-opencorvus-compaction-request": "dup-key, dup-key",
          },
          body: JSON.stringify({ providerID: "r22", modelID: "r22-stream" }),
        })
        expect(dupHeaderSummarize.status).toBe(400)

        const dupHeaderAbort = await app.request(`http://localhost/session/${session.id}/abort`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-opencorvus-compaction-request": "dup-key, dup-key",
          },
          body: "{}",
        })
        expect(dupHeaderAbort.status).toBe(400)
      },
    })
  })
})
