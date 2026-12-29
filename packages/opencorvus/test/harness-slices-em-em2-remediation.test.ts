import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { tmpdir } from "./fixture/fixture"
import { Instance, runOutsideInstanceContext } from "../src/project/instance"
import { Server } from "../src/server/server"
import { Identifier } from "../src/id/id"
import { Database, eq, sql } from "../src/storage/db"
import { ProjectTable } from "../src/project/project.sql"
import { Session } from "../src/session"
import { SessionTable, MessageTable } from "../src/session/session.sql"
import { SessionInbox } from "../src/session/inbox"
import { BackgroundWakeup } from "../src/session/background-wakeup"
import { discardManagedSubagent } from "../src/session/subagent-worktree"
import { EngineInteraction } from "../src/engine/interaction"
import { EngineService } from "../src/task-api"
import { findInteractionByExternal } from "../src/engine/store"
import { EngineTaskTable } from "../src/engine/engine.sql"
import { Question } from "../src/question"
import { createContinuousGoal, goalRecoveryHints } from "../src/continuous-goal/store"
import { File } from "../src/file"
import { assertValidToolFilePath } from "../src/tool/external-directory"
import { WriteTool } from "../src/tool/write"
import { ApplyPatchTool } from "../src/tool/apply_patch"
import { ReadTool } from "../src/tool/read"
import { collectSearchFiles } from "../src/tool/search-page"
import { WebFetchTool } from "../src/tool/webfetch"
import { Sandbox } from "../src/sandbox"
import { readSessionImportFile } from "../src/cli/cmd/import"
import { CliInputError } from "../src/cli/error"
import { Tool } from "../src/tool/tool"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

function makeToolCtx(sessionID: string, projectID = Instance.project.id): Tool.Context {
  return {
    sessionID,
    messageID: Identifier.ascending("message"),
    callID: Identifier.ascending("part"),
    agent: "build",
    abort: new AbortController().signal,
    messages: [],
    metadata: () => {},
    ask: async () => {},
    executionAuthority: {
      kind: "session",
      sessionID,
      projectID,
    },
  }
}

describe("Slices EM & EM-2 positive remediation contracts", () => {
  test("EM-01, EM-08, EM-16: tool path validation, apply_patch delete ENOENT & case-only rename, read NUL, and search ENOTDIR", async () => {
    await using project = await memoryProject("em-tool-contracts")

    // EM-01: valid normal paths pass; blank, NUL, and Windows reserved device names throw File.InvalidPathError
    expect(() => assertValidToolFilePath("notes/ok.txt")).not.toThrow()
    for (const invalid of ["", "   ", "bad\0name.txt", "nested/   /file.txt"]) {
      expect(() => assertValidToolFilePath(invalid)).toThrow(File.InvalidPathError)
    }
    if (process.platform === "win32") {
      for (const reserved of ["CON", "NUL.txt", "nested/AUX.log", "COM1"]) {
        expect(() => assertValidToolFilePath(reserved)).toThrow(File.InvalidPathError)
      }
    }

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant" })
        const ctx = makeToolCtx(session.id)
        const writeTool = await WriteTool.init()
        const applyPatchTool = await ApplyPatchTool.init()
        const readTool = await ReadTool.init()

        // EM-01: WriteTool rejects blank/NUL/reserved filenames and succeeds for valid paths
        await expect(writeTool.execute({ filePath: "bad\0.txt", content: "x" }, ctx)).rejects.toBeInstanceOf(
          File.InvalidPathError,
        )
        const writeOk = await writeTool.execute({ filePath: "sample.txt", content: "alpha\n" }, ctx)
        expect(writeOk.title).toContain("sample.txt")

        // EM-08: apply_patch delete on missing file throws File.EntryNotFoundError
        await expect(
          applyPatchTool.execute(
            { patchText: "*** Begin Patch\n*** Delete File: does-not-exist.txt\n*** End Patch" },
            ctx,
          ),
        ).rejects.toBeInstanceOf(File.EntryNotFoundError)

        // EM-08: case-only rename on Windows succeeds in one hunk
        if (process.platform === "win32") {
          const renameRes = await applyPatchTool.execute(
            {
              patchText: [
                "*** Begin Patch",
                "*** Update File: sample.txt",
                "*** Move to: Sample.txt",
                "@@",
                "-alpha",
                "+beta",
                "*** End Patch",
              ].join("\n"),
            },
            ctx,
          )
          expect(renameRes.output).toContain("Success")
          const entries = await fs.readdir(project.path)
          expect(entries).toContain("Sample.txt")
          expect(await fs.readFile(path.join(project.path, "Sample.txt"), "utf8")).toBe("beta\n")
        }

        // EM-16: ReadTool rejects NUL-byte paths cleanly with File.InvalidPathError
        await expect(readTool.execute({ filePath: "bad\0path.txt" }, ctx)).rejects.toBeInstanceOf(
          File.InvalidPathError,
        )

        // EM-16: collectSearchFiles throws ENOTDIR when given an existing regular file
        const existingFile = path.join(project.path, process.platform === "win32" ? "Sample.txt" : "sample.txt")
        await expect(collectSearchFiles(ctx, existingFile, [], 10)).rejects.toThrow("ENOTDIR")
      },
    })
  }, 30_000)

  test("EM-03, EM-04, EM-07, EM-09, EM-10, EM-15, EM-16: HTTP route validation, zero ghost project registration, command resolve parity, and CLI import directory guard", async () => {
    await using project = await memoryProject("em-http-contracts")
    const app = Server.App()
    const dirQ = encodeURIComponent(project.path)

    // EM-03: /file/upload rejects NUL byte targetDir with 400 UploadInvalidTargetError, and accepts valid targetDir
    await fs.mkdir(path.join(project.path, "uploads"), { recursive: true })
    const badUploadRes = await runOutsideInstanceContext(() =>
      app.request(`/file/upload?directory=${dirQ}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetDir: "bad\0dir",
          files: [{ name: "hello.txt", contentBase64: Buffer.from("hello").toString("base64") }],
        }),
      }),
    )
    expect(badUploadRes.status).toBe(400)
    const badUploadJson = (await badUploadRes.json()) as { name?: string }
    expect(badUploadJson.name).toBe("FileUploadInvalidTargetError")

    const okUploadRes = await runOutsideInstanceContext(() =>
      app.request(`/file/upload?directory=${dirQ}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetDir: "uploads",
          files: [{ name: "hello.txt", contentBase64: Buffer.from("hello").toString("base64") }],
        }),
      }),
    )
    if (okUploadRes.status !== 200) {
      throw new Error(`Unexpected /file/upload status ${okUploadRes.status}: ${await okUploadRes.text()}`)
    }
    expect(okUploadRes.status).toBe(200)

    // EM-04: failed POST /file/item, /file/upload, /pty on an unregistered temp directory register zero ghost projects
    await using ghost = await tmpdir({ git: false })
    const ghostQ = encodeURIComponent(ghost.path)
    const projectsBefore = Database.use((db) => db.select({ worktree: ProjectTable.worktree }).from(ProjectTable).all())
    const failFileRes = await runOutsideInstanceContext(() =>
      app.request(`/file/item?directory=${ghostQ}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: "../escape.txt", type: "file", content: "x" }),
      }),
    )
    expect(failFileRes.status).toBe(400)

    const failPtyRes = await runOutsideInstanceContext(() =>
      app.request(`/pty?directory=${ghostQ}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: path.join(ghost.path, "missing-subdir") }),
      }),
    )
    expect(failPtyRes.status).toBe(400)

    const projectsAfterFailure = Database.use((db) =>
      db.select({ worktree: ProjectTable.worktree }).from(ProjectTable).all(),
    )
    expect(projectsAfterFailure.length).toBe(projectsBefore.length)

    // Succeeding POST /file/item registers the project cleanly
    const okFileRes = await runOutsideInstanceContext(() =>
      app.request(`/file/item?directory=${ghostQ}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: "created.txt", type: "file", content: "ok" }),
      }),
    )
    expect(okFileRes.status).toBe(200)

    // EM-07: GET /command with x-opencorvus-command-resolve matches Command.list() substituted template
    const listRes = await runOutsideInstanceContext(() => app.request(`/command?directory=${dirQ}`))
    expect(listRes.status).toBe(200)
    const listBody = (await listRes.json()) as Array<{ name: string; template: string }>
    const initFromList = listBody.find((item) => item.name === "init")
    expect(initFromList).toBeDefined()

    const resolveRes = await runOutsideInstanceContext(() =>
      app.request(`/command?directory=${dirQ}`, {
        headers: { "x-opencorvus-command-resolve": "init" },
      }),
    )
    expect(resolveRes.status).toBe(200)
    const initFromResolve = (await resolveRes.json()) as Array<{ name: string; template: string }>
    expect(initFromResolve).toHaveLength(1)
    expect(initFromResolve[0]!.template).toBe(initFromList!.template)

    const missingCmdRes = await runOutsideInstanceContext(() =>
      app.request(`/command?directory=${dirQ}`, {
        headers: { "x-opencorvus-command-resolve": "definitely-missing-cmd" },
      }),
    )
    expect(missingCmdRes.status).toBe(404)

    // EM-09: POST /file/replace-plan rejects traversal, NUL, and inverted byte ranges with 400
    for (const badTarget of [
      { path: "../outside.txt", matches: [{ startByte: 0, endByte: 1, text: "a" }] },
      { path: "bad\0.txt", matches: [{ startByte: 0, endByte: 1, text: "a" }] },
      { path: "uploads/hello.txt", matches: [{ startByte: 4, endByte: 2, text: "a" }] },
    ]) {
      const rpRes = await runOutsideInstanceContext(() =>
        app.request(`/file/replace-plan?directory=${dirQ}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            pattern: "hello",
            replacement: "world",
            scope: "workspace",
            targets: [badTarget],
          }),
        }),
      )
      expect(rpRes.status).toBe(400)
    }

    // EM-10: readSessionImportFile rejects directories with structured CliInputError
    await expect(readSessionImportFile(project.path)).rejects.toBeInstanceOf(CliInputError)

    // EM-15: GET /config/prompt rejects blank sessionID; POST /config/proxy/test rejects unknown keys
    const blankSessionPrompt = await runOutsideInstanceContext(() =>
      app.request(`/config/prompt?directory=${dirQ}&sessionID=`),
    )
    expect(blankSessionPrompt.status).toBe(400)
    const strictProxyRes = await runOutsideInstanceContext(() =>
      app.request(`/config/proxy/test?directory=${dirQ}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "direct", unexpectedExtra: true }),
      }),
    )
    expect(strictProxyRes.status).toBe(400)

    // EM-16: /pty/:ptyID rejects whitespace-only IDs with 400
    const blankPtyRes = await runOutsideInstanceContext(() =>
      app.request(`/pty/%20%20?directory=${dirQ}`),
    )
    expect(blankPtyRes.status).toBe(400)
  }, 30_000)

  test("EM2-01, EM2-03, EM2-04, EM2-05, EM2-06: Task question crash recovery, Turn 2+ subagent wakeup, archived browser 409, continuous-goal filter, and worktree discard guard", async () => {
    await using project = await memoryProject("em2-runtime-contracts")
    const app = Server.App()
    const dirQ = encodeURIComponent(project.path)

    // EM2-01: Non-A2A tool-bound Task question is abandoned across restart while ordinary durable Task question is retained
    const em201 = await Instance.provide({
      directory: project.path,
      fn: async () => {
        EngineService.init()
        const taskSession = await Session.create({ kind: "assistant", title: "Task question crash recovery" })
        const taskID = Identifier.ascending("task")
        const now = Date.now()
        Database.use((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: taskSession.id,
              product_pillar: "work",
              title: "Question crash task",
              request: "Question crash test request",
              status: "running",
              time_created: now,
              time_updated: now,
            })
            .run()
        })
        const toolQuestionID = Identifier.ascending("question")
        const durableQuestionID = Identifier.ascending("question")
        void Question.ask({
          sessionID: taskSession.id,
          requestID: toolQuestionID,
          tool: { messageID: Identifier.ascending("message"), callID: "call_tool_q_crash" },
          questions: [{ header: "Tool Q", question: "Proceed with tool call?", options: [] }],
          expireOnDeadline: false,
        }).catch(() => undefined)
        void Question.ask({
          sessionID: taskSession.id,
          requestID: durableQuestionID,
          questions: [{ header: "Durable Q", question: "Retain ordinary durable question?", options: [] }],
          expireOnDeadline: false,
        }).catch(() => undefined)
        for (let attempt = 0; attempt < 50; attempt++) {
          if (findInteractionByExternal(toolQuestionID) && findInteractionByExternal(durableQuestionID)) break
          await Bun.sleep(10)
        }
        expect(findInteractionByExternal(toolQuestionID)?.status).toBe("pending")
        expect(findInteractionByExternal(durableQuestionID)?.status).toBe("pending")
        return { projectID: Instance.project.id, toolQuestionID, durableQuestionID }
      },
    })
    await Instance.disposeAll()

    const em204IDs = await Instance.provide({
      directory: project.path,
      fn: async () => {
        EngineService.init()
        const now = Date.now()
        const recovery = await EngineInteraction.reconcileRecoveredPendingWaiters({
          projectID: em201.projectID,
          timeResolved: Date.now(),
        })
        expect(recovery.abandoned.map((entry) => entry.externalID)).toContain(em201.toolQuestionID)
        expect(recovery.retainedRecoverableQuestions.map((entry) => entry.externalID)).toContain(
          em201.durableQuestionID,
        )

        // EM2-03: Turn 2+ settled background subagent is still discovered after Turn 1 wake exists
        const parent = await Session.create({ kind: "assistant", title: "Parent session" })
        const child = await Session.create({ kind: "delegated-worker", parentID: parent.id, title: "Background subagent" })
        Database.use((db) => {
          db.update(SessionTable)
            .set({
              metadata: {
                delegation: {
                  kind: "session-local",
                  background: true,
                  parentDirectory: project.path,
                },
              },
            })
            .where(eq(SessionTable.id, child.id))
            .run()
        })
        const msg1 = Identifier.ascending("message")
        const msg2 = Identifier.ascending("message")
        const t1 = Date.now()
        Database.use((db) => {
          db.insert(MessageTable)
            .values([
              {
                id: msg1,
                session_id: child.id,
                time_created: t1,
                time_updated: t1,
                data: {
                  role: "assistant",
                  time: { created: t1, completed: t1 + 10 },
                  parentID: Identifier.ascending("message"),
                  modelID: "m",
                  providerID: "p",
                  mode: "build",
                  agent: "build",
                  path: { cwd: project.path, root: project.path },
                  cost: 0,
                  tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
                },
              },
              {
                id: msg2,
                session_id: child.id,
                time_created: t1 + 20,
                time_updated: t1 + 20,
                data: {
                  role: "assistant",
                  time: { created: t1 + 20, completed: t1 + 30 },
                  parentID: Identifier.ascending("message"),
                  modelID: "m",
                  providerID: "p",
                  mode: "build",
                  agent: "build",
                  path: { cwd: project.path, root: project.path },
                  cost: 0,
                  tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
                },
              },
            ])
            .run()
        })
        SessionInbox.enqueue({
          sessionID: parent.id,
          lane: "next_turn",
          sourceKind: "subagent",
          requestID: `subagent-settled:${child.id}:${msg1}`,
          parts: [{ type: "text", text: "turn 1" }],
        })
        const turn2Pending = BackgroundWakeup.listUnreconciledSettledBackgroundSubagents(Instance.project.id)
        expect(turn2Pending.map((row) => row.childSessionID)).toContain(child.id)

        SessionInbox.enqueue({
          sessionID: parent.id,
          lane: "next_turn",
          sourceKind: "subagent",
          requestID: `subagent-settled:${child.id}:${msg2}`,
          parts: [{ type: "text", text: "turn 2" }],
        })
        const afterTurn2Wake = BackgroundWakeup.listUnreconciledSettledBackgroundSubagents(Instance.project.id)
        expect(afterTurn2Wake.filter((row) => row.childSessionID === child.id)).toEqual([])

        // EM2-04: prepare archived Chat session and archived bound Task session
        const archivedChat = await Session.create({ kind: "assistant", title: "Archived chat" })
        await Session.setArchived({ sessionID: archivedChat.id, time: Date.now() })

        const archivedTaskSession = await Session.create({ kind: "assistant", title: "Archived task session" })
        const archivedTaskID = Identifier.ascending("task")
        Database.use((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: archivedTaskID,
              project_id: Instance.project.id,
              session_id: archivedTaskSession.id,
              product_pillar: "work",
              title: "Archived task",
              request: "Archived task test request",
              status: "completed",
              time_archived: Date.now(),
              time_created: now,
              time_updated: now,
            })
            .run()
        })

        // EM2-05: prepare live & soon-to-be-deleted continuous-goal sessions
        const liveSession = await Session.create({ kind: "assistant", title: "Live goal session" })
        const deletedSession = await Session.create({ kind: "assistant", title: "Deleted goal session" })
        for (const s of [liveSession, deletedSession]) {
          createContinuousGoal(
            { kind: "chat", id: s.id },
            { objective: "Keep monitoring", requestID: `req-${s.id}` },
            "user",
          )
        }

        // EM2-06: discardManagedSubagent rejects already-applied worktree and is idempotent for already-discarded
        const appliedChild = await Session.create({ kind: "delegated-worker", parentID: parent.id, title: "Applied child" })
        const discardedChild = await Session.create({ kind: "delegated-worker", parentID: parent.id, title: "Discarded child" })
        for (const [id, state] of [
          [appliedChild.id, "applied"],
          [discardedChild.id, "discarded"],
        ] as const) {
          Database.use((db) => {
            db.update(SessionTable)
              .set({
                metadata: {
                  delegation: {
                    kind: "session-local",
                    worktreeIsolation: true,
                    worktreeState: state,
                    worktreeDirectory: path.join(project.path, `.fake-wt-${state}`),
                    baseWorktree: project.path,
                  },
                },
              })
              .where(eq(SessionTable.id, id))
              .run()
          })
        }
        await expect(
          discardManagedSubagent({
            parentSessionID: parent.id,
            sessionID: appliedChild.id,
            signal: new AbortController().signal,
          }),
        ).rejects.toThrow("already applied")

        const idempotentDiscard = await discardManagedSubagent({
          parentSessionID: parent.id,
          sessionID: discardedChild.id,
          signal: new AbortController().signal,
        })
        expect(idempotentDiscard.kind).toBe("discarded")
        expect(idempotentDiscard.worktree_cleaned_up).toBe(false)

        return {
          projectID: Instance.project.id,
          archivedChatID: archivedChat.id,
          archivedTaskSessionID: archivedTaskSession.id,
          liveSessionID: liveSession.id,
          deletedSessionID: deletedSession.id,
        }
      },
    })

    // EM2-05: deleting a session excludes it from active continuous goal recovery hints
    const deleteGoalRes = await runOutsideInstanceContext(() =>
      app.request(`/session/${em204IDs.deletedSessionID}?directory=${dirQ}`, {
        method: "DELETE",
      }),
    )
    expect(deleteGoalRes.status).toBe(200)
    const hints = goalRecoveryHints({ projectID: em204IDs.projectID })
    expect(hints.owners).toEqual([{ kind: "chat", id: em204IDs.liveSessionID }])

    // EM2-04: POST /browser/sessions/open rejects archived Chat session and archived bound Task with 409
    const archivedChatBrowser = await runOutsideInstanceContext(() =>
      app.request(`/browser/sessions/open?directory=${dirQ}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionID: em204IDs.archivedChatID, url: "https://example.com" }),
      }),
    )
    expect(archivedChatBrowser.status).toBe(409)
    const archivedChatBody = (await archivedChatBrowser.json()) as { name?: string }
    expect(archivedChatBody.name).toBe("ArchivedSessionMutationError")

    const archivedTaskBrowser = await runOutsideInstanceContext(() =>
      app.request(`/browser/sessions/open?directory=${dirQ}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionID: em204IDs.archivedTaskSessionID, url: "https://example.com" }),
      }),
    )
    expect(archivedTaskBrowser.status).toBe(409)
    const archivedTaskBody = (await archivedTaskBrowser.json()) as { name?: string }
    expect(archivedTaskBody.name).toBe("ArchivedSessionMutationError")
  }, 30_000)

  test("EM2-07 & EM2-08: credentialed URL rejection/redirect block and corrupt embedded data:image filtering", async () => {
    await using project = await memoryProject("em2-webfetch-contracts")

    // EM2-07: fetchWithRedirectGuard refuses cross-origin redirects from credentialed URLs
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () =>
      new Response(null, {
        status: 302,
        headers: { Location: "https://other.example.com/landing" },
      })) as unknown as typeof fetch
    try {
      await expect(
        Sandbox.fetchWithRedirectGuard({
          url: "https://alice:secret@origin.example.com/start", // secret-scan: ignore
          policy: Sandbox.resolvePolicy(project.path, {}),
          signal: new AbortController().signal,
          skipDnsResolution: true,
        }),
      ).rejects.toThrow("redirect across origins")
    } finally {
      globalThis.fetch = originalFetch
    }

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant" })
        const ctx = makeToolCtx(session.id)
        const webfetch = await WebFetchTool.init()

        // EM2-07: WebFetchTool rejects URLs containing embedded username/password credentials
        await expect(
          webfetch.execute(
            {
              url: "https://user:pass@example.com/private", // secret-scan: ignore
              format: "text",
            },
            ctx,
          ),
        ).rejects.toThrow("credentials")

        // EM2-08: corrupt embedded data:image/png;base64 payload is omitted safely instead of crashing
        const corruptHtml =
          '<html><body><p>Report body</p><img src="data:image/png;base64,bm90LWEtcG5n" alt="corrupt"/></body></html>'
        const server = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch: () => new Response(corruptHtml, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } }),
        })
        try {
          const result = await webfetch.execute(
            {
              url: `${server.url.origin}/report`,
              format: "markdown",
            },
            ctx,
          )
          expect(result.output).toContain("Report body")
          expect(result.output).toContain("[invalid embedded image/png data URL omitted]")
        } finally {
          server.stop(true)
        }
      },
    })
  }, 30_000)
})
