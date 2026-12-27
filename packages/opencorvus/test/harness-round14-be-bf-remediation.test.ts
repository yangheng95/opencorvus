import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import {
  attachmentDownloadUrl,
  sanitizeAttachmentDownloadFilename,
} from "@opencorvus-ai/transport-protocol"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { SessionLoop } from "@/session/loop"
import { PermissionAuthority } from "@/permission/authority"
import { appendEvent } from "@/permission/authority-ledger"
import { PermissionLedgerTable } from "@/permission/permission.sql"
import { formatSideChatTitle, nextForkedTitleInProject } from "@/session/fork-lineage"
import { materializeMcpToolResult } from "@/mcp/materialize"
import { syncToolOutcomeAttachmentsInTransaction } from "@/artifact-space/projection"
import { assertValidCliBooleanFlags } from "@/cli/run-error"
import { ExpertSquadCatalogSearchQuerySchema } from "@/expert-squad/catalog"
import { Server } from "@/server/server"
import { Database, asc, eq, sql } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { configurePermissionProject, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Round 14 Phase A (BE-01..02, BF-01..05) positive contract verification", () => {
  test("BE-01: waiterless denied permission reply settles ToolPart with PermissionRejectedError, completes turn, resumes loop, and converges", async () => {
    await using project = await memoryProject("r14-be01-waiterless-deny")
    const targetFile = path.join(path.dirname(project.path), `be01-source-${Identifier.ascending("part")}.txt`)
    await fs.writeFile(targetFile, "protected external content\n")
    const provider = startControlledStreamingProvider({
      autoRelease: true,
      promptToolCalls: [],
    })
    const model = { providerID: "r14-be01-provider", modelID: "session-prompt-owner-model" }
    let server: ReturnType<typeof Server.listen> | undefined
    try {
      await configurePermissionProject(project.path, model, provider.apiURL)
      const setup = await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Config.updateProjectPatch({ permission_mode: "ask" })
          const session = await Session.create({ kind: "assistant", title: "Waiterless deny recovery" })
          const now = Date.now()
          const user = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "user",
            time: { created: now },
            agent: "chat",
            model,
          })
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: user.id,
            type: "text",
            text: `Read ${targetFile}`,
          })
          const assistant = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "assistant",
            author: "chat",
            parentID: user.id,
            acceptedInputMessageIDs: [user.id],
            time: { created: now + 1 },
            agent: "chat",
            providerID: model.providerID,
            modelID: model.modelID,
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
          })
          const callID = "call_be01_waiterless_read"
          const partID = Identifier.ascending("part")
          await Session.updatePart({
            id: partID,
            sessionID: session.id,
            messageID: assistant.id,
            type: "tool",
            callID,
            tool: "read",
            state: {
              status: "running",
              input: { filePath: targetFile },
              time: { start: now + 2 },
            },
          })
          const controller = new AbortController()
          const pending = PermissionAuthority.authorizeAndExecute(
            {
              projectID: Instance.project.id,
              sessionID: session.id,
              messageID: assistant.id,
              toolCallID: callID,
              toolPartID: partID,
              providerKind: "builtin",
              providerID: "builtin",
              toolName: "read",
              args: { filePath: targetFile },
            },
            async () => {
              throw new Error("Denied read must execute zero times")
            },
            controller.signal,
          )
          void pending.catch(() => undefined)
          let request: PermissionAuthority.Request | undefined
          const deadline = Date.now() + 5_000
          while (!request && Date.now() < deadline) {
            request = (await PermissionAuthority.list()).find((item) => item.toolCallID === callID)
            if (!request) await Bun.sleep(15)
          }
          if (!request) throw new Error("Expected pending permission request")
          // Simulate cold process restart by aborting the in-memory waiter while leaving ledger & ToolPart durable.
          controller.abort(new Error("simulated cold restart"))
          await Promise.allSettled([pending])
          return { session, user, assistant, callID, partID, request }
        },
      })

      await Instance.disposeAll()

      server = Server.listen({ hostname: "127.0.0.1", port: 0, randomPort: true })
      const headers = { "content-type": "application/json", "x-opencorvus-directory": project.path }
      const replyRes = await fetch(new URL(`/permission/${setup.request.id}/reply`, server.url), {
        method: "POST",
        headers,
        body: JSON.stringify({ decision: "deny", message: "Keep private file unread after restart." }),
      })
      expect(replyRes.status).toBe(200)
      expect(await replyRes.json()).toMatchObject({
        request: { id: setup.request.id },
        decision: "deny",
        outcomeStatus: "resolved",
      })

      const settled = await Instance.provide({
        directory: project.path,
        fn: async () => {
          const original = await MessageStore.get({ sessionID: setup.session.id, messageID: setup.assistant.id })
          const toolPart = original.parts.find((part) => part.type === "tool" && part.callID === setup.callID)
          const messages = await Session.messages({ sessionID: setup.session.id })
          const ledger = Database.use((db) =>
            db
              .select({ event_type: PermissionLedgerTable.event_type })
              .from(PermissionLedgerTable)
              .where(eq(PermissionLedgerTable.request_id, setup.request.id))
              .orderBy(asc(sql`rowid`))
              .all()
              .map((row) => row.event_type),
          )
          const rescan = await PermissionAuthority.resumeApprovedContinuations()
          return { original, toolPart, messages, ledger, rescan }
        },
      })

      expect(settled.toolPart).toMatchObject({
        type: "tool",
        callID: setup.callID,
        state: {
          status: "error",
          failure: {
            name: "PermissionRejectedError",
            message: "The operator denied this Tool call: Keep private file unread after restart.",
          },
        },
      })
      expect(settled.original.info).toMatchObject({
        role: "assistant",
        finish: "tool-calls",
        time: { completed: expect.any(Number) },
      })
      const finalAssistant = settled.messages.findLast((msg) => msg.info.role === "assistant" && msg.info.id !== setup.assistant.id)
      expect(finalAssistant?.info).toMatchObject({
        role: "assistant",
        finish: "stop",
        time: { completed: expect.any(Number) },
      })
      expect(settled.ledger).toEqual(["requested", "denied"])
      expect(settled.rescan).toEqual({ resumed: 0, live: 0, retired: 0, retryable: 0 })
    } finally {
      await server?.stop(true)
      await Promise.all(provider.requests.map((req) => req.responded))
      await provider.server.stop(true)
      await fs.rm(targetFile, { force: true })
    }
  }, 60_000)

  test("BE-01 horizontal: interrupted assistant recovery preserves committed PermissionRejectedError instead of ProcessExecutionInterruptedError", async () => {
    await using project = await memoryProject("r14-be01-interrupted-recovery")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const session = await Session.create({ kind: "assistant", title: "Committed denial before crash" })
        const now = Date.now()
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: now },
          agent: "chat",
          model: { providerID: "test", modelID: "test-model" },
        })
        const assistant = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "assistant",
          author: "chat",
          parentID: user.id,
          acceptedInputMessageIDs: [user.id],
          time: { created: now + 1 },
          agent: "chat",
          providerID: "test",
          modelID: "test-model",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        })
        const callID = "call_be01_crashed_after_deny"
        const partID = Identifier.ascending("part")
        await Session.updatePart({
          id: partID,
          sessionID: session.id,
          messageID: assistant.id,
          type: "tool",
          callID,
          tool: "write",
          state: {
            status: "running",
            input: { filePath: path.join(project.path, "blocked.txt"), content: "blocked" },
            time: { start: now + 2 },
          },
        })
        const controller = new AbortController()
        const pending = PermissionAuthority.authorizeAndExecute(
          {
            projectID: Instance.project.id,
            sessionID: session.id,
            messageID: assistant.id,
            toolCallID: callID,
            toolPartID: partID,
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "write",
            args: { filePath: path.join(project.path, "blocked.txt"), content: "blocked" },
          },
          async () => "unreachable",
          controller.signal,
        )
        void pending.catch(() => undefined)
        let request: PermissionAuthority.Request | undefined
        const deadline = Date.now() + 5_000
        while (!request && Date.now() < deadline) {
          request = (await PermissionAuthority.list()).find((item) => item.toolCallID === callID)
          if (!request) await Bun.sleep(15)
        }
        if (!request) throw new Error("Expected pending permission request")
        controller.abort(new Error("crash before settlement"))
        await Promise.allSettled([pending])

        // Commit durable denial directly (simulating crash between ledger commit and ToolPart outcome write).
        appendEvent(request, "denied", {
          decision_slot: request.id,
          decision_scope: "invocation",
          actor_id: "local-operator",
          reason: "Operator declined write before crash",
        })

        const terminalized = await SessionLoop.terminalizeRecoveredIncompleteAssistant(session.id, undefined, [
          { messageID: assistant.id, completedAt: now + 50 },
        ])
        expect(terminalized).toBe(true)

        const recovered = await MessageStore.get({ sessionID: session.id, messageID: assistant.id })
        const toolPart = recovered.parts.find((part) => part.type === "tool" && part.callID === callID)
        expect(toolPart).toMatchObject({
          type: "tool",
          callID,
          state: {
            status: "error",
            failure: {
              name: "PermissionRejectedError",
              message: "The operator denied this Tool call: Operator declined write before crash",
            },
          },
        })
        expect(await PermissionAuthority.resumeApprovedContinuations()).toEqual({
          resumed: 0,
          live: 0,
          retired: 0,
          retryable: 0,
        })
      },
    })
  }, 30_000)

  test("BE-02: fork and side-chat auto-derived titles fit within 200-char TitleSchema with monotonic numbering and valid UTF-16", async () => {
    await using project = await memoryProject("r14-be02-title-length")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        // 198 ASCII chars + 1 surrogate-pair emoji (2 UTF-16 code units) = exact 200 UTF-16 length.
        const maxTitle = "A".repeat(198) + "🧭"
        expect(maxTitle.length).toBe(200)
        expect(Session.TitleSchema.parse(maxTitle)).toBe(maxTitle)

        const original = await Session.create({ kind: "assistant", title: maxTitle })
        const fork1 = await Session.fork({ sessionID: original.id })
        const fork2 = await Session.fork({ sessionID: original.id })
        const side = await Session.fork({ sessionID: original.id, purpose: "side-chat" })

        expect(fork1.title.length).toBeLessThanOrEqual(200)
        expect(fork2.title.length).toBeLessThanOrEqual(200)
        expect(side.title.length).toBeLessThanOrEqual(200)
        expect(fork1.title.endsWith(" (fork #1)")).toBe(true)
        expect(fork2.title.endsWith(" (fork #2)")).toBe(true)
        expect(side.title.startsWith("Side chat · ")).toBe(true)

        // Confirm every generated title passes TitleSchema and PATCH/Session.setTitle round-trip.
        for (const generated of [fork1, fork2, side]) {
          expect(Session.TitleSchema.parse(generated.title)).toBe(generated.title)
          expect(generated.title.isWellFormed()).toBe(true)
          const updated = await Session.setTitle({ sessionID: generated.id, title: generated.title })
          expect(updated.title).toBe(generated.title)
        }

        // Verify nextForkedTitleInProject and formatSideChatTitle at surrogate boundary (189 + emoji).
        const emojiBoundary = "B".repeat(189) + "🧭" + "C".repeat(9)
        const formattedFork = Database.use((db) => nextForkedTitleInProject(db, original.projectID, emojiBoundary))
        const formattedSide = formatSideChatTitle("B".repeat(187) + "🧭" + "C".repeat(11))
        expect(formattedFork.length).toBeLessThanOrEqual(200)
        expect(formattedFork.isWellFormed()).toBe(true)
        expect(formattedSide.length).toBeLessThanOrEqual(200)
        expect(formattedSide.isWellFormed()).toBe(true)
      },
    })
  }, 30_000)

  test("BF-01: MCP embedded resource URI materializes safe download basename, preserves URI provenance, and downloads with HTTP 200", async () => {
    expect(sanitizeAttachmentDownloadFilename("file:///bf-alpha.txt")).toBe("bf-alpha.txt")
    expect(sanitizeAttachmentDownloadFilename("https://example.test/dir/sub/report%20v1.pdf?raw=1#top")).toBe("report v1.pdf")
    expect(sanitizeAttachmentDownloadFilename("nested/path\\notes.md")).toBe("notes.md")

    await using project = await memoryProject("r14-bf01-mcp-resource-filename")
    let server: ReturnType<typeof Server.listen> | undefined
    try {
      const materialized = await Instance.provide({
        directory: project.path,
        fn: async () => {
          const result = await materializeMcpToolResult({
            projectID: Instance.project.id,
            result: {
              content: [
                {
                  type: "resource",
                  resource: {
                    uri: "file:///bf-alpha.txt",
                    mimeType: "text/plain",
                    blob: Buffer.from("BF alpha payload\n").toString("base64"),
                  },
                },
              ],
            },
          })
          const attachment = result.attachments[0]!
          const session = await Session.create({ kind: "assistant", title: "MCP space projection" })
          const now = Date.now()
          const user = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "user",
            time: { created: now },
            agent: "chat",
            model: { providerID: "test", modelID: "test-model" },
          })
          const assistant = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "assistant",
            author: "chat",
            parentID: user.id,
            time: { created: now + 1 },
            agent: "chat",
            providerID: "test",
            modelID: "test-model",
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
          })
          const projected: Array<{ title: string; source_download_json: string | null }> = []
          Database.transaction((db) => {
            // Also verify defensive sanitization when a legacy attachment carries a raw URI filename.
            syncToolOutcomeAttachmentsInTransaction(
              db,
              {
                sessionID: session.id,
                messageID: assistant.id,
                toolPartID: Identifier.ascending("part"),
                toolName: "mcp_demo_fetch",
                attachments: [
                  { url: attachment.url, mime: attachment.mime, filename: "file:///bf-alpha.txt", size: attachment.size },
                ],
                timeCreated: now + 2,
              },
              (row) => {
                projected.push({ title: row.title, source_download_json: row.source_download_json ?? null })
              },
            )
          })
          return { attachment, projected }
        },
      })

      expect(materialized.attachment.filename).toBe("bf-alpha.txt")
      expect(materialized.attachment.source).toBe("file:///bf-alpha.txt")
      const downloadPath = attachmentDownloadUrl(materialized.attachment)
      expect(downloadPath).toBe(`${materialized.attachment.url}?download=bf-alpha.txt`)

      expect(materialized.projected).toHaveLength(1)
      expect(materialized.projected[0]!.title).toBe("bf-alpha.txt")
      const projectedDownload = JSON.parse(materialized.projected[0]!.source_download_json!) as { filename: string; url: string }
      expect(projectedDownload.filename).toBe("bf-alpha.txt")

      server = Server.listen({ hostname: "127.0.0.1", port: 0, randomPort: true })
      const res = await fetch(new URL(downloadPath, server.url), {
        headers: { "x-opencorvus-directory": project.path },
      })
      expect(res.status).toBe(200)
      expect(await res.text()).toBe("BF alpha payload\n")
      expect(res.headers.get("content-disposition")).toContain("bf-alpha.txt")
    } finally {
      await server?.stop(true)
    }
  }, 30_000)

  test("BF-02, BF-03, BF-04: CLI boolean flag validation consumes adjacent literals, scopes stats --project, and validates --verbose", () => {
    // BF-02: adjacent boolean literal consumption
    expect(() => assertValidCliBooleanFlags(["mission", "list", "--archived", "false", "--archived=true"])).toThrow(
      "Conflicting --archived values: specify true or false, not both",
    )
    expect(assertValidCliBooleanFlags(["mission", "list", "--archived", "false", "--archived=false"])).toBeUndefined()
    expect(assertValidCliBooleanFlags(["run", "--thinking", "false", "--no-thinking", "hello"])).toBeUndefined()
    expect(() => assertValidCliBooleanFlags(["run", "--thinking", "true", "--no-thinking", "hello"])).toThrow(
      "Conflicting --thinking values: specify true or false, not both",
    )

    // BF-03: stats --project is a string selector, while config --project remains boolean
    expect(assertValidCliBooleanFlags(["stats", "--project=proj_bf03"])).toBeUndefined()
    expect(assertValidCliBooleanFlags(["stats", "--project="])).toBeUndefined()
    expect(assertValidCliBooleanFlags(["--log-level", "ERROR", "stats", "--project=proj_bf03"])).toBeUndefined()
    expect(() => assertValidCliBooleanFlags(["config", "--project=proj_bf03"])).toThrow(
      'Invalid --project value "proj_bf03": must be true or false',
    )

    // BF-04: models --verbose enforces strict boolean spellings and conflict detection
    expect(() => assertValidCliBooleanFlags(["models", "bf", "--verbose=wrong"])).toThrow(
      'Invalid --verbose value "wrong": must be true or false',
    )
    expect(() => assertValidCliBooleanFlags(["models", "bf", "--no-verbose", "--verbose"])).toThrow(
      "Conflicting --verbose values: specify true or false, not both",
    )
    expect(assertValidCliBooleanFlags(["models", "bf", "--verbose=true"])).toBeUndefined()
    expect(assertValidCliBooleanFlags(["models", "bf", "--verbose", "false", "--no-verbose"])).toBeUndefined()
  })

  test("BF-05: /expert-squad/search rejects hex and scientific limit values with HTTP 400 and accepts decimal limits", async () => {
    expect(ExpertSquadCatalogSearchQuerySchema.safeParse({ limit: "2" })).toMatchObject({
      success: true,
      data: { limit: 2 },
    })
    expect(ExpertSquadCatalogSearchQuerySchema.safeParse({ limit: "0x2" }).success).toBe(false)
    expect(ExpertSquadCatalogSearchQuerySchema.safeParse({ limit: "2e0" }).success).toBe(false)

    await using project = await memoryProject("r14-bf05-squad-search-limit")
    const server = Server.listen({ hostname: "127.0.0.1", port: 0, randomPort: true })
    try {
      const headers = { "x-opencorvus-directory": project.path }
      const [hexRes, sciRes, okRes] = await Promise.all([
        fetch(new URL("/expert-squad/search?limit=0x2", server.url), { headers }),
        fetch(new URL("/expert-squad/search?limit=2e0", server.url), { headers }),
        fetch(new URL("/expert-squad/search?limit=2", server.url), { headers }),
      ])
      expect(hexRes.status).toBe(400)
      expect(sciRes.status).toBe(400)
      expect(okRes.status).toBe(200)
      const body = (await okRes.json()) as { entries: unknown[] }
      expect(Array.isArray(body.entries)).toBe(true)
      expect(body.entries.length).toBeLessThanOrEqual(2)
    } finally {
      await server.stop(true)
    }
  }, 30_000)
})
