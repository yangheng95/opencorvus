import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Hono } from "hono"
import z from "zod"
import { ArtifactSpace } from "@/artifact-space"
import { interactiveSpaceEntryID } from "@/artifact-space/classify"
import { Bus } from "@/bus"
import { rightSidebarConversationMetadata } from "@/chat/identity"
import { rightSidebarConversationSelectedTaskID, setRightSidebarConversationSelectedTask } from "@/chat/session"
import { projectConversationView } from "@/conversation/view"
import { EngineTaskTable } from "@/engine/engine.sql"
import { File } from "@/file"
import { fileEntryChanged, isObservedFileEntryChangedError } from "@/file/paths"
import { Identifier } from "@/id/id"
import { publishInteractiveArtifact } from "@/interactive-artifact/persist"
import { PermissionAuthority } from "@/permission/authority"
import { permissionRequestIdentity } from "@/permission/ledger-facts"
import { PermissionLedgerTable } from "@/permission/permission.sql"
import { Instance } from "@/project/instance"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { AutomationFireTable } from "@/scheduler/automation.sql"
import { create as createAutomation, update as updateAutomation } from "@/scheduler/automation/commands"
import { listFireHistory } from "@/scheduler/automation/views"
import { serverErrorResponse } from "@/server/error-handler"
import { AttachmentRoutes } from "@/server/routes/attachment"
import { GlobalEventRoutes } from "@/server/routes/global-events"
import { RightSidebarConversationRoutes } from "@/server/routes/right-sidebar-conversation"
import { SessionLifecycleRoutes } from "@/server/routes/session/lifecycle"
import { SessionQueryRoutes } from "@/server/routes/session/query"
import { assertEmptyJsonBody } from "@/server/routes/squad-route-operations"
import { validateOptionalJsonRequestBody } from "@/server/validator"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { summarizeSettledTurnUsage } from "@/session/turn-usage"
import { Snapshot } from "@/snapshot"
import { snapshotArgs } from "@/snapshot/revert"
import { Database, eq } from "@/storage/db"
import { appendSessionDeletedBoundaryInTransaction, appendTaskDeletedBoundaryInTransaction } from "@/task-api/retention-boundaries"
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

async function seedPendingPermissionRow(input: {
  projectID: string
  directory: string
  sessionID: string
  messageID: string
  toolCallID: string
}): Promise<string> {
  const now = Date.now()
  const userMessageID = Identifier.ascending("message")
  const toolPartID = Identifier.ascending("part")
  await Session.updateMessage(
    Message.User.parse({
      id: userMessageID,
      sessionID: input.sessionID,
      role: "user",
      author: "operator",
      time: { created: now },
      agent: "build",
      model: { providerID: "r21", modelID: "r21-stream" },
    }),
  )
  await Session.updateMessage(
    Message.Assistant.parse({
      id: input.messageID,
      sessionID: input.sessionID,
      role: "assistant",
      author: "build",
      parentID: userMessageID,
      acceptedInputMessageIDs: [userMessageID],
      time: { created: now + 1 },
      modelID: "r21-stream",
      providerID: "r21",
      mode: "build",
      agent: "build",
      path: { cwd: input.directory, root: input.directory },
      cost: 0,
      tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    }),
  )
  await Session.updatePart(
    Message.ToolPart.parse({
      id: toolPartID,
      sessionID: input.sessionID,
      messageID: input.messageID,
      type: "tool",
      callID: input.toolCallID,
      tool: "write",
      state: {
        status: "running",
        input: { filePath: path.join(input.directory, "note.txt"), content: "draft" },
        time: { start: now + 2 },
      },
    }),
  )
  const scope = {
    provider_kind: "builtin",
    provider_id: "write",
    provider_digest: "d".repeat(64),
    tool_name: "write",
    effect_class: "write",
    resource: { path: "note.txt" },
  }
  const fingerprint = `fp_${input.sessionID}_${input.toolCallID}`
  const requestID = permissionRequestIdentity({
    projectID: input.projectID,
    sessionID: input.sessionID,
    messageID: input.messageID,
    toolCallID: input.toolCallID,
    mode: "ask",
    policyRevision: "rev_r21",
    providerKind: "builtin",
    providerID: "write",
    providerDigest: "d".repeat(64),
    toolName: "write",
    effectClass: "write",
    scopeVersion: "2",
    scope,
    fingerprint,
    summary: "Write note.txt",
  })
  Database.immediateTransaction((db) => {
    db.insert(PermissionLedgerTable)
      .values({
        id: Identifier.ascending("permission"),
        request_id: requestID,
        project_id: input.projectID,
        session_id: input.sessionID,
        message_id: input.messageID,
        tool_call_id: input.toolCallID,
        event_type: "requested",
        mode: "ask",
        policy_revision: "rev_r21",
        provider_kind: "builtin",
        provider_id: "write",
        provider_digest: "d".repeat(64),
        tool_name: "write",
        effect_class: "write",
        scope_version: "2",
        scope,
        fingerprint,
        summary: "Write note.txt",
        decision_slot: null,
        metadata: {},
        time_created: now + 3,
      })
      .run()
  })
  return requestID
}

describe("Round 21 Slices CG, CH & CI-01 positive backend remediation contracts", () => {
  test("CG-01: archiving or aborting a session with a recovered pending permission settles its decision slot to cancelled", async () => {
    const project = await memoryProject("r21-cg01")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectID = Instance.project.id
        const archivedSession = await Session.create({ kind: "assistant", title: "CG-01 Archive" })
        const abortedSession = await Session.create({ kind: "assistant", title: "CG-01 Abort" })
        const workSession = await Session.create({
          kind: "assistant",
          title: "CG-01 Work Archive",
          metadata: rightSidebarConversationMetadata("work"),
        })

        const archiveMsgID = Identifier.ascending("message")
        const abortMsgID = Identifier.ascending("message")
        const workMsgID = Identifier.ascending("message")
        const reqArchive = await seedPendingPermissionRow({
          projectID,
          directory: project.path,
          sessionID: archivedSession.id,
          messageID: archiveMsgID,
          toolCallID: "call_archive",
        })
        const reqAbort = await seedPendingPermissionRow({
          projectID,
          directory: project.path,
          sessionID: abortedSession.id,
          messageID: abortMsgID,
          toolCallID: "call_abort",
        })
        const reqWork = await seedPendingPermissionRow({
          projectID,
          directory: project.path,
          sessionID: workSession.id,
          messageID: workMsgID,
          toolCallID: "call_work",
        })

        expect((await PermissionAuthority.list(projectID)).map((r) => r.id).sort()).toEqual(
          [reqArchive, reqAbort, reqWork].sort(),
        )

        const app = new Hono()
          .onError(serverErrorResponse)
          .route("/session", SessionLifecycleRoutes())
          .route("/coding/work", RightSidebarConversationRoutes("work"))

        const archiveRes = await app.request(`http://localhost/session/${archivedSession.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ time: { archived: Date.now() } }),
        })
        expect(archiveRes.status).toBe(200)

        const abortRes = await app.request(`http://localhost/session/${abortedSession.id}/abort`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        })
        expect(abortRes.status).toBe(200)
        expect(await abortRes.json()).toBe(true)

        const workArchiveRes = await app.request(`http://localhost/coding/work/session/${workSession.id}/archive`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ archived: true }),
        })
        expect(workArchiveRes.status).toBe(200)

        expect(await PermissionAuthority.list(projectID)).toEqual([])

        for (const requestID of [reqArchive, reqAbort, reqWork]) {
          const decisionRow = Database.use((db) =>
            db
              .select({ event_type: PermissionLedgerTable.event_type })
              .from(PermissionLedgerTable)
              .where(eq(PermissionLedgerTable.decision_slot, requestID))
              .get(),
          )
          expect(decisionRow?.event_type).toBe("cancelled")
        }

        for (const [sessionID, messageID] of [
          [archivedSession.id, archiveMsgID],
          [abortedSession.id, abortMsgID],
          [workSession.id, workMsgID],
        ] as const) {
          const settled = await MessageStore.get({ sessionID, messageID })
          expect(settled.info.role).toBe("assistant")
          if (settled.info.role === "assistant") {
            expect(settled.info.time.completed).toBeGreaterThan(0)
          }
          const tool = settled.parts.find((p) => p.type === "tool")
          expect(tool?.type === "tool" ? tool.state.status : undefined).toBe("error")
        }
      },
    })
  })

  test("CG-02: optional JSON bodies on abort, side-chat, and squad empty-body validators reject duplicate JSON keys with 400", async () => {
    const project = await memoryProject("r21-cg02")
    const schema = z.object({ clearInbox: z.boolean().optional() }).strict()

    const emptyResult = await validateOptionalJsonRequestBody(
      new Request("http://localhost/test", { method: "POST", body: "" }),
      schema,
    )
    expect(emptyResult).toEqual({})

    let dupStatus = 0
    try {
      await validateOptionalJsonRequestBody(
        new Request("http://localhost/test", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: '{"clearInbox":false,"clearInbox":true}',
        }),
        schema,
      )
    } catch (error) {
      const response = (error as { getResponse?: () => Response }).getResponse?.()
      dupStatus = response?.status ?? 0
    }
    expect(dupStatus).toBe(400)

    await expect(
      assertEmptyJsonBody({
        header: () => "application/json",
        text: async () => '{"a":1,"a":2}',
      }),
    ).rejects.toThrow(/duplicate JSON object key/i)

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "CG-02 Session" })
        const app = new Hono()
          .onError(serverErrorResponse)
          .route("/session", SessionLifecycleRoutes())

        const abortDup = await app.request(`http://localhost/session/${session.id}/abort`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: '{"clearInbox":false,"clearInbox":true}',
        })
        expect(abortDup.status).toBe(400)

        const sideDup = await app.request(`http://localhost/session/${session.id}/side-chat`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: '{"requestID":"one","requestID":"two"}',
        })
        expect(sideDup.status).toBe(400)
      },
    })
  })

  test("CG-03: snapshotArgs resolves a short relative --git-dir so deep paths enumerate and track snapshots cleanly", async () => {
    const project = await memoryProject("r21-cg03")
    await fs.writeFile(path.join(project.path, "hello.txt"), "deep snapshot check\n", "utf8")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const deepGit = path.join(project.path, ".opencorvus", ".r", "project", "cache", "snapshots", Instance.project.id)
        const args = snapshotArgs(deepGit, project.path)
        const gitDirIndex = args.indexOf("--git-dir")
        expect(gitDirIndex).toBeGreaterThan(-1)
        const passedGitDir = args[gitDirIndex + 1]!
        expect(path.isAbsolute(passedGitDir)).toBe(false)
        expect(passedGitDir.length).toBeLessThan(deepGit.length)

        const hash = await Snapshot.trackRequired()
        expect(hash).toMatch(/^[a-f0-9]{40}$/)
      },
    })
  })

  test("CG-04: settled turn usage excludes later compaction summary assistants sharing parentID", () => {
    const userID = Identifier.ascending("message")
    const replyID = Identifier.ascending("message")
    const compactionID = Identifier.ascending("message")

    const usage = summarizeSettledTurnUsage(
      [
        {
          info: {
            id: replyID,
            role: "assistant",
            parentID: userID,
            acceptedInputMessageIDs: [userID],
            tokens: { total: 118, input: 101, output: 17, reasoning: 0, cache: { read: 0, write: 0 } },
            cost: 0.000152,
            billing: { status: "priced" },
          },
          parts: [
            {
              type: "step-finish",
              tokens: { total: 118, input: 101, output: 17, reasoning: 0, cache: { read: 0, write: 0 } },
              cost: 0.000152,
              billing: { status: "priced" },
            },
          ],
        },
        {
          info: {
            id: compactionID,
            role: "assistant",
            parentID: userID,
            summary: true,
            tokens: { total: 118, input: 101, output: 17, reasoning: 0, cache: { read: 0, write: 0 } },
            cost: 0.000152,
            billing: { status: "priced" },
          },
          parts: [
            {
              type: "step-finish",
              tokens: { total: 118, input: 101, output: 17, reasoning: 0, cache: { read: 0, write: 0 } },
              cost: 0.000152,
              billing: { status: "priced" },
            },
          ],
        },
      ],
      userID,
    )

    expect(usage.stepCount).toBe(1)
    expect(usage.tokens.input).toBe(101)
    expect(usage.tokens.output).toBe(17)
    expect(usage.costUSD).toBeCloseTo(0.000152, 8)
  })

  test("CG-05: snapshot import and session fork enforce canonical message and part identifier syntax", async () => {
    const project = await memoryProject("r21-cg05")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "CG-05 Source" })
        const app = new Hono()
          .onError(serverErrorResponse)
          .route("/session", SessionLifecycleRoutes())

        const forkBadRes = await app.request(`http://localhost/session/${session.id}/fork`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ throughMessageID: "msg_?invalid" }),
        })
        expect(forkBadRes.status).toBe(400)

        const badMsgID = "msg_?invalid"
        const importSessionID = Identifier.descending("session")
        let importErr: unknown
        try {
          await Session.importSnapshot({
            info: {
              ...session,
              id: importSessionID,
              title: "Imported Bad Msg",
            },
            messages: [
              {
                info: {
                  id: badMsgID,
                  sessionID: importSessionID,
                  role: "user",
                  author: "user",
                  agent: "chat",
                  time: { created: Date.now() },
                  model: { providerID: "test", modelID: "test" },
                },
                parts: [
                  {
                    id: "prt_?",
                    sessionID: importSessionID,
                    messageID: badMsgID,
                    type: "text",
                    text: "bad",
                  },
                ],
              },
            ],
          })
        } catch (error) {
          importErr = error
        }
        expect(String(importErr)).toMatch(/Invalid canonical/i)
      },
    })
  })

  test("CG-06: cross-process session.deleted protocol boundary surfaces onto connected /global/event SSE streams", async () => {
    const project = await memoryProject("r21-cg06")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "CG-06 External Delete" })
        const app = new Hono().route("/global", GlobalEventRoutes())
        const controller = new AbortController()
        const response = await app.request("http://localhost/global/event", {
          headers: { accept: "text/event-stream" },
          signal: controller.signal,
        })
        expect(response.status).toBe(200)
        const reader = response.body!.getReader()
        const decoder = new TextDecoder()

        // Read initial server.connected frame.
        const firstChunk = await reader.read()
        const firstText = decoder.decode(firstChunk.value)
        expect(firstText).toContain("server.connected")

        // Simulate an external CLI process writing session.deleted directly into SQLite without touching GlobalBus.
        Database.immediateTransaction((db) => {
          appendSessionDeletedBoundaryInTransaction(db, session.id)
        })

        let sawDeleted = false
        const deadline = Date.now() + 2500
        while (Date.now() < deadline && !sawDeleted) {
          const readPromise = reader.read()
          const next = await Promise.race([
            readPromise,
            new Promise<{ done: true; value: undefined }>((resolve) =>
              setTimeout(() => resolve({ done: true, value: undefined }), 400),
            ),
          ])
          if (next.value) {
            const chunkText = decoder.decode(next.value)
            if (chunkText.includes("session.deleted") && chunkText.includes(session.id)) {
              sawDeleted = true
            }
          }
        }
        controller.abort()
        await reader.cancel().catch(() => {})
        expect(sawDeleted).toBe(true)
      },
    })
  })

  test("CG-07: PATCH /session/:id and GET /session reject unsupported fields and query filters with 400", async () => {
    const project = await memoryProject("r21-cg07")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "CG-07 Strict" })
        const app = new Hono()
          .onError(serverErrorResponse)
          .route("/session", SessionLifecycleRoutes())
          .route("/session", SessionQueryRoutes())

        for (const body of [{ archived: true }, { time: { archivedAt: Date.now() } }, { unknown: 2 }, {}]) {
          const res = await app.request(`http://localhost/session/${session.id}`, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          })
          expect(res.status).toBe(400)
        }

        for (const qs of ["?projectID=prj_other", "?cursor=bad", "?cursorUpdated=bad"]) {
          const res = await app.request(`http://localhost/session${qs}`)
          expect(res.status).toBe(400)
        }

        const okList = await app.request(`http://localhost/session?limit=5&roots=true`)
        expect(okList.status).toBe(200)
      },
    })
  })

  test("CH-01: ERR_FILE_ENTRY_CHANGED maps to canonical 409 FileEntryChangedError on file relocation conflicts", () => {
    const raw = Object.assign(new Error("File entry changed while observing its address: foo.txt"), {
      code: "ERR_FILE_ENTRY_CHANGED",
      path: "foo.txt",
    })
    expect(isObservedFileEntryChangedError(raw)).toBe(true)
    const typed = fileEntryChanged({ path: "资料/并行 操作 [v1].txt" })
    expect(typed.name).toBe("FileEntryChangedError")
  })

  test("CH-02: deleting a selected Task clears right-sidebar selectedTaskID on read and prevents forks from copying deleted tasks", async () => {
    const project = await memoryProject("r21-ch02")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const chatSession = await Session.create({
          kind: "assistant",
          title: "CH-02 Chat",
          metadata: rightSidebarConversationMetadata("chat"),
        })
        const taskID = Identifier.ascending("task")
        Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: null,
              source: "api",
              product_pillar: "work",
              title: "CH-02 Deletable Task",
              request: "Inspect selection cleanup",
              time_created: Date.now(),
            })
            .run()
        })
        await setRightSidebarConversationSelectedTask({ session: chatSession, taskID })
        const before = await Session.get(chatSession.id)
        expect(rightSidebarConversationSelectedTaskID(before)).toBe(taskID)

        // Commit the durable Task deletion boundary in SQLite.
        Database.immediateTransaction((db) => {
          appendTaskDeletedBoundaryInTransaction(db, {
            id: taskID,
            project_id: Instance.project.id,
            directory: Instance.directory,
            session_id: null,
            title: "CH-02 Deletable Task",
          } as Parameters<typeof appendTaskDeletedBoundaryInTransaction>[1])
        })

        const app = new Hono()
          .onError(serverErrorResponse)
          .route("/coding/chat", RightSidebarConversationRoutes("chat"))

        const detailRes = await app.request(`http://localhost/coding/chat/session/${chatSession.id}`)
        expect(detailRes.status).toBe(200)
        const detail = (await detailRes.json()) as { session: Session.Info }
        expect(rightSidebarConversationSelectedTaskID(detail.session)).toBeUndefined()

        const forked = await Session.fork({ sessionID: chatSession.id, purpose: "fork", title: "CH-02 Fork" })
        expect(rightSidebarConversationSelectedTaskID(forked)).toBeUndefined()
      },
    })
  })

  test("CH-03: newly authored original work in a retained side chat after source deletion is indexed and readable in Artifact Space", async () => {
    const project = await memoryProject("r21-ch03")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const source = await Session.create({
          kind: "assistant",
          title: "CH-03 Source Chat",
          metadata: rightSidebarConversationMetadata("chat"),
        })
        const sideChat = await Session.fork({
          sessionID: source.id,
          purpose: "side-chat",
        })

        // Delete/tombstone the source session while keeping the independent side chat live.
        Database.immediateTransaction((db) => {
          appendSessionDeletedBoundaryInTransaction(db, source.id)
        })

        const userMsg = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: sideChat.id,
          role: "user",
          author: "user",
          agent: "chat",
          time: { created: Date.now() },
          model: { providerID: "test", modelID: "test" },
        })
        const assistantMsg = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: sideChat.id,
          role: "assistant",
          author: "chat",
          agent: "chat",
          parentID: userMsg.id,
          modelID: "test",
          providerID: "test",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 10, input: 5, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: Date.now(), completed: Date.now() + 1 },
        })
        const art = await publishInteractiveArtifact({
          sessionID: sideChat.id,
          messageID: assistantMsg.id,
          payload: {
            schemaVersion: "1",
            renderer: "document@1",
            title: "Retained Side-Chat Report",
            markdown: "# Independent Side Work\nPublished after source deletion.",
          },
        })

        const entryID = interactiveSpaceEntryID(sideChat.id, art.id)
        const item = ArtifactSpace.get(entryID)
        expect(item.id).toBe(entryID)
        expect(item.ownerID).toBe(sideChat.id)
        expect(item.sessionID).toBe(sideChat.id)
        expect(ArtifactSpace.list().items.map((row) => row.id)).toContain(entryID)
      },
    })
  })

  test("CH-04: automation fire history cursors remain valid after a name-only revision supersedes the scheduled fire", async () => {
    const project = await memoryProject("r21-ch04")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const created = await createAutomation({
          name: "CH-04 Original Name",
          prompt: "Check cursor persistence",
          recurrence: "DTSTART;TZID=Asia/Shanghai:20261229T090000\nRRULE:FREQ=DAILY;BYHOUR=9;BYMINUTE=0",
          target: { scope: "project", projectIds: [Instance.project.id] },
        })
        const now = Date.now()
        const olderFireID = Identifier.ascending("call")
        const oldestFireID = Identifier.ascending("call")
        Database.immediateTransaction((db) => {
          db.insert(AutomationFireTable)
            .values([
              {
                id: olderFireID,
                automation_revision_id: created.revisionId,
                origin: "manual_api",
                scheduled_due_at: now - 60_000,
                time_created: now - 60_000,
              },
              {
                id: oldestFireID,
                automation_revision_id: created.revisionId,
                origin: "manual_api",
                scheduled_due_at: now - 120_000,
                time_created: now - 120_000,
              },
            ])
            .run()
        })

        // Page 1 returns the future scheduled fire from revision 1.
        const firstPage = listFireHistory(created.id, { limit: 1 })
        expect(firstPage).toHaveLength(1)
        const cursor = firstPage[0]!.fireId

        const beforeRename = listFireHistory(created.id, { limit: 1, cursor })
        expect(beforeRename).toHaveLength(1)
        expect(beforeRename[0]!.fireId).toBe(olderFireID)

        // Name-only revision supersedes revision 1's future scheduled fire.
        await updateAutomation(
          {
            id: created.id,
            expectedRevisionId: created.revisionId,
            name: "CH-04 Renamed",
          },
          "ch04-rename",
        )

        // Cursor issued before rename must still resolve the exact next older page.
        const afterRename = listFireHistory(created.id, { limit: 1, cursor })
        expect(afterRename).toHaveLength(1)
        expect(afterRename[0]!.fireId).toBe(olderFireID)
      },
    })
  })

  test("CH-05: positive PNG cover fixture passes real /attachment upload validation", async () => {
    const project = await memoryProject("r21-ch05")
    const validPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAK0lEQVR4nO3NQQkAAAgEMGOZ90pZxxQ+hMH+q86cKoFAIBAIBAKBQJAnwQI3XMRbDMx7WQAAAABJRU5ErkJggg==",
      "base64",
    )
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const app = new Hono()
          .onError(serverErrorResponse)
          .route("/attachment", AttachmentRoutes())
        const res = await app.request("http://localhost/attachment?filename=cover.png", {
          method: "POST",
          headers: { "content-type": "image/png" },
          body: validPng,
        })
        expect(res.status).toBe(200)
      },
    })
  })

  test("CI-01: restored conversation view preserves distinct authored delegated worker objectives past runtime preamble", () => {
    const now = Date.now()
    const makeDelegatedUser = (sessionID: string, instruction: string) => ({
      info: {
        id: Identifier.ascending("message"),
        sessionID,
        role: "user" as const,
        author: "work" as const,
        agent: "work",
        agentID: "work",
        channel: "subagent" as const,
        originSource: "subagent" as const,
        time: { created: now },
        model: { providerID: "test", modelID: "test" },
      },
      parts: [
        {
          id: Identifier.ascending("part"),
          sessionID,
          messageID: Identifier.ascending("message"),
          type: "text" as const,
          text: [
            "You are a session-local child of the work assistant.",
            "Complete the bounded instruction below in this independent context.",
            "",
            "This is not an engine task or expert-squad dispatch. Do not create or manage tasks, goals, Mission state, schedules, or further child agents.",
            "Read-only delegation. Inspect and report findings without workspace changes or shell commands.",
            "You may inspect Work Artifacts with work_artifact_inspect. Leave changes, validation and delivery to the parent.",
            "",
            "Use ordinary visible narrative while you work: report confirmed facts, the next action, changed assumptions, blockers, and verification outcomes without exposing private chain-of-thought. Finish with a concise evidence-backed handoff for the parent assistant, including files changed, validation performed, and unresolved issues.",
            "Answer and hand off in the language used by the delegated instruction's authored request. Runtime scaffolding and quoted source material do not change that language.",
            "",
            "## Delegated instruction",
            instruction,
          ].join("\n"),
        },
      ],
    })

    const sesAlpha = Identifier.descending("session")
    const sesBeta = Identifier.descending("session")
    const alphaMsg = makeDelegatedUser(sesAlpha, "ALPHA inspect the scratch marker and report progress.")
    const betaMsg = makeDelegatedUser(sesBeta, "BETA inspect bilingual file headings and report progress.")
    alphaMsg.parts[0]!.messageID = alphaMsg.info.id
    betaMsg.parts[0]!.messageID = betaMsg.info.id

    const view = projectConversationView({
      transcript: [alphaMsg, betaMsg],
      ledgerSessions: [
        { sessionID: sesAlpha, agentID: "work", stage: "subagent" },
        { sessionID: sesBeta, agentID: "work", stage: "subagent" },
      ],
    })

    const alphaView = view.sessions.find((s) => s.sessionID === sesAlpha)
    const betaView = view.sessions.find((s) => s.sessionID === sesBeta)
    expect(alphaView?.inputPreview?.text).toContain("ALPHA inspect the scratch marker")
    expect(betaView?.inputPreview?.text).toContain("BETA inspect bilingual file headings")
    expect(alphaView?.inputPreview?.text).not.toBe(betaView?.inputPreview?.text)
  })
})
