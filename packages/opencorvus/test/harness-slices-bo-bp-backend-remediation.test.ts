import { describe, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "./fixture/fixture"
import { Server } from "@/server/server"
import { Instance } from "@/project/instance"
import { Database, eq } from "@/storage/db"
import { Identifier } from "@/id/id"
import { LspManager } from "@/lsp/manager"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { upsertMessageRow, updatePartRow } from "@/session/message-row-writers"
import {
  MessageTable,
  PartTable,
  ProviderActivityOutcomeTable,
  ProviderActivityRequestTable,
  SessionPromptOwnerTable,
} from "@/session/session.sql"
import { ProviderUsageEventTable } from "@/usage/usage.sql"
import { UsageLedger, UsageStats } from "@/usage"
import {
  prepareInteractiveArtifact,
  insertInteractiveArtifactInTransaction,
} from "@/interactive-artifact/persist"
import { GlobalCreationAllocationTable } from "@/project/project.sql"
import { recoverStartedTaskExecutions } from "@/engine/host-recovery"
import { BrowserUseService } from "@/browser-use/service"
import { BrowserUseError } from "@/browser-use/protocol"
import { Config } from "@/config/config"

describe("Slices BO–BP + BO-2 backend positive remediation contracts", () => {
  test("BO-01 & BO-06: DELETE /session/:id enforces expectedArchivedAt (409) and tombstones POST /global/chat sessions", async () => {
    await using tmp = await tmpdir({ git: true })
    const app = Server.App()
    const dirQ = encodeURIComponent(tmp.path)

    // 1. Project chat: archive -> restore -> re-archive -> stale DELETE /session/:id returns 409 ArchiveTargetChangedError
    const createdRes = await app.request(`/coding/chat/session?directory=${dirQ}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestID: `bo01-req-${Date.now()}` }),
    })
    expect(createdRes.status).toBe(201)
    const created = (await createdRes.json()) as { session: { id: string } }
    const sid = created.session.id

    const arch1Res = await app.request(`/coding/chat/session/${sid}/archive?directory=${dirQ}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ archived: true }),
    })
    expect(arch1Res.status).toBe(200)
    const arch1 = (await arch1Res.json()) as { session: { time: { archived: number } } }
    const staleArchivedAt = arch1.session.time.archived

    const restoreRes = await app.request(`/coding/chat/session/${sid}/archive?directory=${dirQ}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ archived: false }),
    })
    expect(restoreRes.status).toBe(200)

    await Bun.sleep(15)
    const arch2Res = await app.request(`/coding/chat/session/${sid}/archive?directory=${dirQ}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ archived: true }),
    })
    expect(arch2Res.status).toBe(200)
    const arch2 = (await arch2Res.json()) as { session: { time: { archived: number } } }
    const currentArchivedAt = arch2.session.time.archived
    expect(currentArchivedAt).toBeGreaterThan(staleArchivedAt)

    const staleDeleteRes = await app.request(
      `/session/${sid}?directory=${dirQ}&expectedArchivedAt=${staleArchivedAt}`,
      { method: "DELETE" },
    )
    expect(staleDeleteRes.status).toBe(409)
    const staleBody = (await staleDeleteRes.json()) as { name?: string }
    expect(staleBody.name).toBe("ArchiveTargetChangedError")

    const currentDeleteRes = await app.request(
      `/session/${sid}?directory=${dirQ}&expectedArchivedAt=${currentArchivedAt}`,
      { method: "DELETE" },
    )
    expect(currentDeleteRes.status).toBe(200)

    // 2. BO-06: Global chat created via POST /global/chat is tombstoned with sessionHistoryRetained: true
    const globalCreateRes = await app.request(`/global/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestID: `bo06-global-${Date.now()}` }),
    })
    expect(globalCreateRes.status).toBe(201)
    const globalCreated = (await globalCreateRes.json()) as { session: { id: string; directory: string } }
    const globalDelRes = await app.request(
      `/session/${globalCreated.session.id}?directory=${encodeURIComponent(globalCreated.session.directory)}`,
      { method: "DELETE" },
    )
    expect(globalDelRes.status).toBe(200)
    const globalDel = (await globalDelRes.json()) as { status: string; sessionHistoryRetained: boolean }
    expect(globalDel.status).toBe("tombstoned")
    expect(globalDel.sessionHistoryRetained).toBe(true)
  })

  test("BO-02 & BO-05: POST /task rejects artifactSources before Git init and maps bad project/directory bindings to 409/412", async () => {
    await using tmpA = await tmpdir({ git: true })
    await using tmpB = await tmpdir({ git: true })
    await using tmpNonGit = await tmpdir({ git: false })
    const app = Server.App()

    // BO-02: Missing directory + forbidden artifactSources must fail 400 BEFORE creating directory or .git
    const missingDir = path.join(tmpNonGit.path, "never-created-by-invalid-task")
    const invalidRes = await app.request(`/task?directory=${encodeURIComponent(missingDir)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        requestID: `bo02-${Date.now()}`,
        productPillar: "code",
        promptProfile: "dynamic",
        title: "BO02",
        request: "Inspect readme",
        artifactSources: [],
      }),
    })
    expect(invalidRes.status).toBe(400)
    const statAfter = await fs.stat(missingDir).catch(() => null)
    expect(statAfter).toBeNull()

    // BO-05a: Mismatched project ID -> 409 TaskGlobalProjectBindingError
    const badProjectRes = await app.request(`/task?directory=${encodeURIComponent(tmpA.path)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        requestID: `bo05-proj-${Date.now()}`,
        project: "prj_nonexistent_mismatch",
        productPillar: "code",
        promptProfile: "dynamic",
        request: "Check binding",
      }),
    })
    expect(badProjectRes.status).toBe(409)
    expect(((await badProjectRes.json()) as { name?: string }).name).toBe("TaskGlobalProjectBindingError")

    // Ensure repo B is registered so foreign directory check triggers 409
    await Instance.provide({ directory: tmpB.path, fn: async () => Instance.project.id })
    const foreignDirRes = await app.request(`/task?directory=${encodeURIComponent(tmpA.path)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        requestID: `bo05-dir-${Date.now()}`,
        directory: tmpB.path,
        productPillar: "code",
        promptProfile: "dynamic",
        request: "Check foreign directory",
      }),
    })
    expect(foreignDirRes.status).toBe(409)
    expect(((await foreignDirRes.json()) as { name?: string }).name).toBe("TaskGlobalProjectBindingError")

    // BO-05b: Non-Git execution directory -> 412 WorktreeNotGitError
    const nonGitExecRes = await app.request(`/task?directory=${encodeURIComponent(tmpA.path)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        requestID: `bo05-nongit-${Date.now()}`,
        directory: tmpNonGit.path,
        productPillar: "code",
        promptProfile: "dynamic",
        request: "Check non-git execution directory",
      }),
    })
    expect(nonGitExecRes.status).toBe(412)
    expect(((await nonGitExecRes.json()) as { name?: string }).name).toBe("WorktreeNotGitError")
  })

  test("BO-03: POST /global/chat/start rejects blank text (400) and missing chat model (400) before allocation", async () => {
    const app = Server.App()
    const blankReqID = `bo03-blank-${Date.now()}`
    const blankRes = await app.request("/global/chat/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestID: blankReqID, text: "   " }),
    })
    expect(blankRes.status).toBe(400)
    const blankAlloc = Database.use((db) =>
      db.select().from(GlobalCreationAllocationTable).where(eq(GlobalCreationAllocationTable.request_id, blankReqID)).get(),
    )
    expect(blankAlloc).toBeUndefined()

    const missingModelReqID = `bo03-nomodel-${Date.now()}`
    const globalSpy = spyOn(Config, "getGlobal").mockResolvedValue({
      prompt_profile: { active: "dynamic" },
    } as unknown as Config.Info)
    try {
      const res = await app.request("/global/chat/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestID: missingModelReqID, text: "hello" }),
      })
      expect(res.status).toBe(400)
      const body = (await res.json()) as { name?: string }
      expect(body.name).toBe("MissingModelConfigError")
      const alloc = Database.use((db) =>
        db
          .select()
          .from(GlobalCreationAllocationTable)
          .where(eq(GlobalCreationAllocationTable.request_id, missingModelReqID))
          .get(),
      )
      expect(alloc).toBeUndefined()
    } finally {
      globalSpy.mockRestore()
    }
  })

  test("BO-04: BrowserUseService rejects stale tab writes with BROWSER_TAB_NOT_FOUND before taking over ownership", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        let ownership: "agent" | "human" = "agent"
        const hostStub = {
          ownerKeyForBrowserSession: () => "owner-1",
          getOwnership: () => ({
            sessionId: "bs_test",
            ownerSessionID: "ses_1",
            ownership,
            mode: "isolated" as const,
          }),
          bindSession: () => new AbortController().signal,
          request: async (_key: string, method: string, params: Record<string, unknown>) => {
            if (method === "session" && params.action === "tabs") {
              return {
                session_id: "bs_test",
                tabs: [{ tab_id: "tab_alive", url: "http://127.0.0.1/", title: "Alive", active: true }],
              }
            }
            throw new Error(`unexpected worker method ${method}`)
          },
          takeover: () => {
            ownership = "human"
          },
          unregisterSessionOwnership: () => {},
        }
        const service = new BrowserUseService(hostStub as never)
        await expect(service.operatorSelectTab("bs_test", "tab_dead")).rejects.toMatchObject({
          code: "BROWSER_TAB_NOT_FOUND",
        })
        expect(ownership).toBe("agent")
        await expect(service.operatorCloseTab("bs_test", "tab_dead")).rejects.toBeInstanceOf(BrowserUseError)
        expect(ownership).toBe("agent")
      },
    })
  })

  test("BO-07: Automation history routes reject unsupported filter query keys with 400", async () => {
    const app = Server.App()
    const autoID = Identifier.ascending("automation")
    const runsRes = await app.request(`/global/automations/${autoID}/runs?outcome=succeeded`)
    expect(runsRes.status).toBe(400)
    const firesRes = await app.request(`/global/automations/${autoID}/fires?state=succeeded`)
    expect(firesRes.status).toBe(400)
  })

  test("BO-08: LSP hover and definition expose availability status (ok / unavailable / disabled)", async () => {
    await using tmp = await tmpdir({ git: true })
    await fs.writeFile(path.join(tmp.path, "note.md"), "# Title\nhello\n", "utf8")
    await fs.writeFile(path.join(tmp.path, "sample.ts"), "const alpha: number = 1\nconst beta = alpha\n", "utf8")

    const mdHover = await LspManager.hoverForEditor({ workspaceRoot: tmp.path, path: "note.md", line: 1, character: 1 })
    expect(mdHover).toEqual({ status: "unavailable", found: false })
    const mdDef = await LspManager.definitionForEditor({ workspaceRoot: tmp.path, path: "note.md", line: 1, character: 1 })
    expect(mdDef).toEqual({ status: "unavailable", locations: [] })

    const disabledHover = await LspManager.hoverForEditor({
      workspaceRoot: tmp.path,
      path: "sample.ts",
      line: 2,
      character: 14,
      config: false,
    })
    expect(disabledHover).toEqual({ status: "disabled", found: false })

    const tsHover = await LspManager.hoverForEditor({ workspaceRoot: tmp.path, path: "sample.ts", line: 2, character: 14 })
    expect(tsHover.status).toBe("ok")
    expect(tsHover.found).toBe(true)

    const tsDef = await LspManager.definitionForEditor({
      workspaceRoot: tmp.path,
      path: "sample.ts",
      line: 2,
      character: 14,
    })
    expect(tsDef.status).toBe("ok")
    expect(tsDef.locations.length).toBeGreaterThan(0)
  })

  test("BO2-01, BO2-02, BO2-03, BO2-04 & BO2-05: terminal seal closes open timed parts, cold recovery reclaims dead standby owners, export includes interactive artifacts, and usage retains project_id & interrupted attempts", async () => {
    await using tmp = await tmpdir({ git: true })
    const app = Server.App()

    const { session, assistantID, reasoningPartID, artifactID, projectID } = await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "BO2 Combined Verification" })
        const userID = Identifier.ascending("message")
        const assistantID = Identifier.ascending("message")
        const now = Date.now()

        upsertMessageRow(
          Message.User.parse({
            id: userID,
            sessionID: session.id,
            role: "user",
            author: "user",
            time: { created: now },
            agent: "chat",
            model: { providerID: "deepseek", modelID: "deepseek-v4-flash" },
          }),
          { publishCreated: false, publishUpdated: false },
        )
        upsertMessageRow(
          Message.Assistant.parse({
            id: assistantID,
            sessionID: session.id,
            role: "assistant",
            author: "chat",
            parentID: userID,
            time: { created: now + 1 },
            modelID: "deepseek-v4-flash",
            providerID: "deepseek",
            mode: "chat",
            agent: "chat",
            path: { cwd: tmp.path, root: tmp.path },
            cost: 0,
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          }),
          { publishCreated: false, publishUpdated: false },
        )

        // BO2-01: open timed reasoning part before terminal assistant seal
        const reasoningPartID = Identifier.ascending("part")
        updatePartRow(
          Message.ReasoningPart.parse({
            id: reasoningPartID,
            sessionID: session.id,
            messageID: assistantID,
            type: "reasoning",
            text: "thinking...",
            time: { start: now + 2 },
          }),
          { publish: false },
        )

        // BO2-03: persist interactive artifact and part on assistant
        const requestPartID = Identifier.ascending("part")
        const artifactRecord = await prepareInteractiveArtifact({
          sessionID: session.id,
          messageID: assistantID,
          requestPartID,
          ordinal: 0,
          payload: {
            schemaVersion: "1",
            renderer: "document@1",
            title: "BO2-03 Canonical Artifact",
            markdown: "# Canonical Export Record\n",
          },
        })
        Database.immediateTransaction((db) => {
          insertInteractiveArtifactInTransaction(db, artifactRecord)
        })
        updatePartRow(
          Message.InteractiveArtifactPart.parse({
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: assistantID,
            type: "interactive-artifact",
            artifactID: artifactRecord.id,
          }),
          { publish: false },
        )

        // Seal parent assistant directly via upsertMessageRow -> must atomically close open timed reasoning part
        upsertMessageRow(
          Message.Assistant.parse({
            id: assistantID,
            sessionID: session.id,
            role: "assistant",
            author: "chat",
            parentID: userID,
            time: { created: now + 1, completed: now + 50 },
            modelID: "deepseek-v4-flash",
            providerID: "deepseek",
            mode: "chat",
            agent: "chat",
            path: { cwd: tmp.path, root: tmp.path },
            cost: 0,
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            finish: "error",
          }),
          { publishCreated: false, publishUpdated: false },
        )

        // BO2-04: record usage event and verify project_id persisted
        UsageLedger.record({
          occurredAt: now + 10,
          providerID: "deepseek",
          modelID: "deepseek-v4-flash",
          purpose: "session",
          tokens: { input: 100, output: 50, reasoning: 0, cache: { read: 0, write: 0 }, total: 150 },
          costUSD: 0.001,
          billing: { status: "priced" },
          sessionID: session.id,
          agentID: "chat",
        })

        // BO2-05: record an aborted provider activity outcome without usage receipt
        const abortedReqID = Identifier.ascending("part")
        Database.immediateTransaction((db) => {
          db.insert(ProviderActivityRequestTable)
            .values({ id: abortedReqID, assistant_message_id: assistantID, time_created: now + 20 })
            .run()
          db.insert(ProviderActivityOutcomeTable)
            .values({
              id: Identifier.ascending("part"),
              request_id: abortedReqID,
              data: { outcome: "aborted", attempt_count: 1 },
              time_created: now + 25,
            })
            .run()
        })

        // BO2-02: plant a dead-PID idle standby prompt owner row
        Database.immediateTransaction((db) => {
          db.insert(SessionPromptOwnerTable)
            .values({
              session_id: session.id,
              project_id: session.projectID,
              directory: tmp.path,
              generation: "dead-standby-gen",
              owner_pid: 999_999_999,
              owner_process_instance_id: "dead-proc-instance",
              owner_occurrence_id: "dead-occ-1",
              time_acquired: now,
              inbox_wake_seq: 0,
              inbox_closing: false,
              active_input_message_id: null,
            })
            .onConflictDoNothing()
            .run()
        })

        return {
          session,
          assistantID,
          reasoningPartID,
          artifactID: artifactRecord.id,
          projectID: session.projectID,
        }
      },
    })

    // Verify BO2-01: reasoning part was closed atomically at assistant seal
    const partRow = Database.use((db) => db.select().from(PartTable).where(eq(PartTable.id, reasoningPartID)).get())
    const partTime = (partRow?.data as { time?: { start?: number; end?: number } } | undefined)?.time
    expect(partTime?.start).toBeDefined()
    expect(partTime?.end).toBeGreaterThanOrEqual(partTime!.start!)

    // Verify BO2-02: cold recovery reclaims the dead standby prompt owner row
    await recoverStartedTaskExecutions({ scopeProjectWorktree: tmp.path })
    const remainingOwner = Database.use((db) =>
      db.select().from(SessionPromptOwnerTable).where(eq(SessionPromptOwnerTable.session_id, session.id)).get(),
    )
    expect(remainingOwner).toBeUndefined()

    // Verify BO2-03: GET /export/session/:id includes canonical artifacts
    const exportRes = await app.request(`/export/session/${session.id}?directory=${encodeURIComponent(tmp.path)}`)
    expect(exportRes.status).toBe(200)
    const exported = (await exportRes.json()) as {
      artifacts?: Array<{ id: string; payload: { title: string } }>
    }
    expect(exported.artifacts?.length).toBe(1)
    expect(exported.artifacts?.[0]?.id).toBe(artifactID)
    expect(exported.artifacts?.[0]?.payload.title).toBe("BO2-03 Canonical Artifact")

    // Verify BO2-05: UsageStats.forSession & UsageStats.read report exact unmeasuredInterruptedAttempts
    const sessionUsage = UsageStats.forSession(session.id)
    expect(sessionUsage.calls).toBe(1)
    expect(sessionUsage.unmeasuredInterruptedAttempts).toBe(1)
    const globalUsage = await UsageStats.read({ period: "day", timeZone: "UTC" })
    expect(globalUsage.current.summary.unmeasuredInterruptedAttempts).toBeGreaterThanOrEqual(1)

    // Verify BO2-04: project_id survives physical session deletion
    const usageRowBefore = Database.use((db) =>
      db.select().from(ProviderUsageEventTable).where(eq(ProviderUsageEventTable.session_id, session.id)).get(),
    )
    expect(usageRowBefore?.project_id).toBe(projectID)
    const delRes = await app.request(`/session/${session.id}?directory=${encodeURIComponent(tmp.path)}`, {
      method: "DELETE",
    })
    expect(delRes.status).toBe(200)
    const usageRowAfter = Database.use((db) =>
      db.select().from(ProviderUsageEventTable).where(eq(ProviderUsageEventTable.session_id, session.id)).get(),
    )
    expect(usageRowAfter?.project_id).toBe(projectID)
    const deletedMsg = Database.use((db) => db.select().from(MessageTable).where(eq(MessageTable.id, assistantID)).get())
    expect(deletedMsg).toBeUndefined()
  })
})
