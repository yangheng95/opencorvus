import { afterEach, expect, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import fs from "node:fs/promises"
import path from "node:path"
import { Patch } from "@/patch"
import { normalizeCodeIntelResult } from "@/tool/code-intel"
import { LspClient } from "@/lsp/client"
import { LspManager } from "@/lsp/manager"
import { mapAcpSessionLookupError } from "@/acp/session"
import { RuntimeExecutionSettlement } from "@/runtime/execution-settlement"
import { Session } from "@/session"
import { SessionInboxRunner } from "@/session/inbox-runner"
import { Message } from "@/session/message"
import { AttachmentStore } from "@/storage/attachment-store"
import { ArtifactSpace } from "@/artifact-space"
import { Database, NotFoundError } from "@/storage/db"
import { inspectDatabaseHealth, repairDatabase } from "@/storage/db-doctor"
import { Bus } from "@/bus"
import { GlobalBus } from "@/bus/global"
import { Project } from "@/project/project"
import { deleteProject } from "@/project/delete"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { Server } from "@/server/server"
import { exportSession } from "@/cli/execution/export"
import { diagnose } from "@/cli/execution/diagnostics"
import type { Target } from "@/cli/execution/target"
import { Identifier } from "@/id/id"
import { tmpdir } from "./fixture/fixture"
import { createTestDatabase, resetDatabase } from "./fixture/db"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await LspManager.disposeAll()
})

test("J-03: Patch.deriveNewContentsFromContent preserves UTF-8 BOM when replacing first or later lines", () => {
  const original = "\uFEFFconst alpha = 1\nconst beta = 2\n"
  const firstLinePatched = Patch.deriveNewContentsFromContent("sample.ts", original, [
    {
      change_context: undefined,
      old_lines: ["const alpha = 1"],
      new_lines: ["const alpha = 42"],
      is_end_of_file: false,
    },
  ])
  expect(firstLinePatched).toBe("\uFEFFconst alpha = 42\nconst beta = 2\n")

  const laterLinePatched = Patch.deriveNewContentsFromContent("sample.ts", original, [
    {
      change_context: undefined,
      old_lines: ["const beta = 2"],
      new_lines: ["const beta = 99"],
      is_end_of_file: false,
    },
  ])
  expect(laterLinePatched).toBe("\uFEFFconst alpha = 1\nconst beta = 99\n")
})

test("J-04: normalizeCodeIntelResult converts originSelectionRange along with target ranges to 1-based coordinates", () => {
  const workspaceRoot = path.resolve("workspace-j04")
  const normalized = normalizeCodeIntelResult(
    [
      {
        targetUri: "file:///workspace-j04/src/util.ts",
        originSelectionRange: {
          start: { line: 0, character: 2 },
          end: { line: 0, character: 7 },
        },
        targetRange: {
          start: { line: 4, character: 0 },
          end: { line: 6, character: 1 },
        },
        targetSelectionRange: {
          start: { line: 4, character: 10 },
          end: { line: 4, character: 15 },
        },
      },
    ],
    workspaceRoot,
  ) as Array<Record<string, unknown>>

  expect(normalized[0]).toMatchObject({
    originSelectionRange: {
      start: { line: 1, character: 3 },
      end: { line: 1, character: 8 },
    },
    targetRange: {
      start: { line: 5, character: 1 },
      end: { line: 7, character: 2 },
    },
    targetSelectionRange: {
      start: { line: 5, character: 11 },
      end: { line: 5, character: 16 },
    },
  })
})

test("J-05 & J-06: LspManager.queryCodeIntelligence serves TS diagnostics, hover, and definition via embedded TS service", async () => {
  await using project = await tmpdir({ git: true })
  await fs.writeFile(
    path.join(project.path, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { strict: true, target: "ES2022" }, include: ["*.ts"] }),
  )
  await fs.writeFile(path.join(project.path, "lib.ts"), "export const metricCount: number = 7\n")
  const entryPath = path.join(project.path, "entry.ts")
  await fs.writeFile(
    entryPath,
    'import { metricCount } from "./lib"\nconst bad: string = metricCount\n',
  )

  const diagResult = (await LspManager.queryCodeIntelligence({
    workspaceRoot: project.path,
    action: "diagnostics",
    filePath: entryPath,
  })) as { serverID?: string; result: { diagnostics: Array<{ code?: number; range?: { start?: { line: number } } }> } }
  expect(diagResult.serverID).toBe("ts")
  expect(diagResult.result.diagnostics[0]).toMatchObject({
    code: 2322,
    range: { start: { line: 1 } },
  })

  const hoverResult = (await LspManager.queryCodeIntelligence({
    workspaceRoot: project.path,
    action: "hover",
    filePath: entryPath,
    line: 2,
    character: 22,
  })) as { serverID?: string; result: { contents?: { value?: string } } | null }
  expect(hoverResult.serverID).toBe("ts")
  expect(hoverResult.result?.contents?.value).toContain("metricCount: number")

  const defResult = (await LspManager.queryCodeIntelligence({
    workspaceRoot: project.path,
    action: "definition",
    filePath: entryPath,
    line: 2,
    character: 22,
  })) as { serverID?: string; result: Array<{ uri?: string; range?: { start?: { line: number } } }> }
  expect(defResult.serverID).toBe("ts")
  expect(defResult.result.length).toBeGreaterThan(0)
  expect(defResult.result[0]?.uri).toContain("lib.ts")
  expect(defResult.result[0]?.range?.start?.line).toBe(0)
}, 30_000)

test("J-01, J-07, J-09 & K-15: DELETE message under PersistedProjectContext, archive Space event, read-tool filter, and clean Markdown subtitle", async () => {
  await using project = await tmpdir({ git: true })
  const created = await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Round4 Space Session" })
      const userID = Identifier.ascending("message")
      const assistantID = Identifier.ascending("message")
      const now = Date.now()
      await Session.updateMessage({
        id: userID,
        sessionID: session.id,
        role: "user",
        author: "user",
        time: { created: now },
        agent: "build",
        model: { providerID: "deepseek", modelID: "deepseek-flash" },
      })
      await Session.updateMessage({
        id: assistantID,
        sessionID: session.id,
        role: "assistant",
        author: "build",
        parentID: userID,
        time: { created: now + 1, completed: now + 2 },
        agent: "build",
        modelID: "deepseek-flash",
        providerID: "deepseek",
        path: { cwd: project.path, root: project.path },
        cost: 0,
        tokens: { total: 20, input: 10, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
      })
      const pngBytes = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2S8AAAAASUVORK5CYII=",
        "base64",
      )
      const imgRef = await AttachmentStore.write(Instance.project.id, pngBytes, "image/png", "preview.png")

      Database.immediateTransaction((db) => {
        ArtifactSpace.syncInteractiveArtifactInTransaction(db, {
          record: {
            id: "art_doc_k15",
            sessionID: session.id,
            messageID: assistantID,
            payload: {
              schemaVersion: "1",
              renderer: "document@1",
              title: "Brief Analysis",
              markdown: "# Brief\n\nTotal is **84**.\n\n| City | Sales |\n|---|---:|\n| Beijing | 39 |\n",
            },
            timeCreated: now + 2,
            timeUpdated: now + 2,
          },
        })
        // J-09: read-tool preview attachment must NOT be indexed as a generated deliverable
        ArtifactSpace.syncToolOutcomeAttachmentsInTransaction(db, {
          sessionID: session.id,
          messageID: assistantID,
          toolPartID: "prt_read_img",
          toolName: "read",
          attachments: [{ url: imgRef.url, mime: "image/png", filename: "preview.png" }],
          timeCreated: now + 3,
        })
        // J-09 positive: bash-generated image IS indexed as deliverable
        ArtifactSpace.syncToolOutcomeAttachmentsInTransaction(db, {
          sessionID: session.id,
          messageID: assistantID,
          toolPartID: "prt_bash_img",
          toolName: "bash",
          attachments: [{ url: imgRef.url, mime: "image/png", filename: "chart.png" }],
          timeCreated: now + 4,
        })
      })

      const listed = ArtifactSpace.list({ directory: project.path, limit: 20 })
      const docItem = listed.items.find((item) => item.title === "Brief Analysis")
      const toolImages = listed.items.filter((item) => item.sourceKind === "session_file")

      // J-07: archiving a regular session owning artifacts emits ArtifactSpace.Event.Changed
      const spaceEvents: Array<{ type: string; projectID?: string }> = []
      const listener = (event: { payload?: { type?: string; properties?: { projectID?: string } } }) => {
        if (event.payload?.type === ArtifactSpace.Event.Changed.type) {
          spaceEvents.push({ type: event.payload.type, projectID: event.payload.properties?.projectID })
        }
      }
      GlobalBus.on("event", listener)
      try {
        await Session.setArchived({ sessionID: session.id, time: Date.now() })
        await Session.setArchived({ sessionID: session.id, time: null })
      } finally {
        GlobalBus.off("event", listener)
      }

      return {
        sessionID: session.id,
        assistantID,
        projectID: Instance.project.id,
        docSubtitle: docItem?.subtitle ?? "",
        toolImageTitles: toolImages.map((item) => item.title),
        spaceEventCount: spaceEvents.length,
      }
    },
  })

  // K-15: clean Markdown subtitle without raw bold markers or table separator pipes
  expect(created.docSubtitle).toBe("Brief Total is 84. City · Sales Beijing · 39")

  // J-09: only bash-generated deliverable indexed, not read-tool preview
  expect(created.toolImageTitles).toEqual(["chart.png"])

  // J-07: archive & unarchive emitted ArtifactSpace.Event.Changed
  expect(created.spaceEventCount).toBe(2)

  // J-01: dispose active Instance so DELETE runs under PersistedProjectContext
  await Database.awaitEffectIdle(10_000)
  await Instance.disposeAll()
  const deleteResponse = await runOutsideInstanceContext(() =>
    Server.App().request(`/session/${created.sessionID}/message/${created.assistantID}`, {
      method: "DELETE",
      headers: { "x-opencorvus-directory": project.path },
    }),
  )
  expect(deleteResponse.status).toBe(200)
  expect(await deleteResponse.json()).toBe(true)

  // Verify deleted message's Artifact Space entries are gone
  const afterDelete = ArtifactSpace.list({ directory: project.path, limit: 20 })
  expect(afterDelete.items).toEqual([])
  await Database.awaitEffectIdle(10_000)
  await Bus.TestHooks.disposeOwnedState()
  await Instance.disposeAll()
}, 30_000)

test("J-08: deleteProject publishes Project.Event.Deleted on GlobalBus", async () => {
  await using project = await tmpdir({ git: true })
  const info = await Instance.provide({
    directory: project.path,
    fn: async () => Project.get(Instance.project.id)!,
  })
  await Instance.disposeAll()

  const deletedEvents: Array<{ id: string; worktree: string }> = []
  const listener = (event: { payload?: { type?: string; properties?: { id?: string; worktree?: string } } }) => {
    if (event.payload?.type === Project.Event.Deleted.type && event.payload.properties?.id) {
      deletedEvents.push({
        id: event.payload.properties.id,
        worktree: event.payload.properties.worktree ?? "",
      })
    }
  }
  GlobalBus.on("event", listener)
  try {
    const result = await deleteProject(info, {
      source: "project.delete",
      requestID: "round4-delete",
      actor: "user",
      surface: "api",
      reason: "round4 test deletion",
    })
    expect(result.ok).toBe(true)
  } finally {
    GlobalBus.off("event", listener)
  }
  expect(deletedEvents).toEqual([{ id: info.id, worktree: info.worktree }])
  await Database.awaitEffectIdle(10_000)
  await Instance.disposeAll()
}, 30_000)

test("I-02 & I-08: exportSession bundles schemaVersion 1 + attachments and importSnapshot materializes or rejects invalid snapshots", async () => {
  await using project = await tmpdir({ git: true })
  const noteText = "本地附件校验词：南塘白鹭"
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Attachment Export Session" })
      const ref = await AttachmentStore.write(
        Instance.project.id,
        Buffer.from(noteText, "utf8"),
        "text/plain",
        "note.txt",
      )
      const userID = Identifier.ascending("message")
      const partID = Identifier.ascending("part")
      await Session.updateMessage({
        id: userID,
        sessionID: session.id,
        role: "user",
        author: "user",
        time: { created: Date.now() },
        agent: "build",
        model: { providerID: "deepseek", modelID: "deepseek-flash" },
      })
      await Session.updatePart({
        id: partID,
        sessionID: session.id,
        messageID: userID,
        type: "file",
        mime: "text/plain",
        url: ref.url,
        filename: "note.txt",
      })
      const info = await Session.get(session.id)
      const messages = await Session.messages({ sessionID: session.id })
      const fakeTarget = {
        directory: project.path,
        remote: false,
        sdk: {
          session: {
            get: async () => ({ data: info }),
            messages: async () => ({ data: messages }),
          },
        },
        at: () => fakeTarget,
      } as unknown as Target

      const exportedText = await exportSession(fakeTarget, session.id, "json")
      const exported = JSON.parse(exportedText) as {
        schemaVersion: number
        info: Session.Info
        messages: Message.WithParts[]
        attachments: Array<{ url: string; sha: string; size: number; mime: string; base64: string }>
      }
      expect(exported.schemaVersion).toBe(1)
      expect(exported.attachments).toHaveLength(1)
      expect(exported.attachments[0]?.url).toBe(ref.url)

      // I-08: reject unknown future schemaVersion cleanly before writing
      await expect(
        Session.importSnapshot({ ...exported, schemaVersion: 999 }),
      ).rejects.toBeInstanceOf(Session.SnapshotVersionError)

      // Remove attachment blob from disk to prove materialization restores it
      const located = AttachmentStore.nameFromUrl(ref.url)!
      const absBlob = AttachmentStore.resolveAbsolute(located.projectID, located.name)!
      await fs.rm(absBlob, { force: true })
      await fs.rm(`${absBlob}.metadata.json`, { force: true })

      // Incomplete snapshot (referenced URL missing on disk & not bundled) is rejected
      await expect(
        Session.importSnapshot({
          schemaVersion: 1,
          info: exported.info,
          messages: exported.messages,
        }),
      ).rejects.toBeInstanceOf(Session.SnapshotAttachmentError)

      // Complete snapshot restores attachment bytes cleanly
      await Session.importSnapshot(exported)
      const verified = await AttachmentStore.readVerifiedReference({
        projectID: Instance.project.id,
        url: ref.url,
      })
      expect(verified.bytes.toString("utf8")).toBe(noteText)
    },
  })
  await Database.awaitEffectIdle(10_000)
  await Instance.disposeAll()
}, 30_000)

test("I-03: RuntimeExecutionSettlement.cancelAndWaitTaskActivations aborts and settles active task_control_activation reservations", async () => {
  const taskID = "tsk_round4_cancel_settle"
  let aborted = false
  let releaseActivation!: () => void
  const activationFinished = new Promise<void>((resolve) => {
    releaseActivation = resolve
  })
  const reservation = RuntimeExecutionSettlement.reserve("task_control_activation", `task-control:${taskID}:occ_1`)
  reservation.onCancel(() => {
    aborted = true
    releaseActivation()
  })
  reservation.settleWith(activationFinished)
  await RuntimeExecutionSettlement.cancelAndWaitTaskActivations({
    taskID,
    reason: "stop",
    inactivityTimeoutMilliseconds: 5_000,
  })
  expect(aborted).toBe(true)
  expect(reservation.signal.aborted).toBe(true)
})

test("I-04: diagnose reports non-runnable credentials warning when configured model provider has apiKeyConfigured=false", async () => {
  const fakeTarget = {
    directory: process.cwd(),
    remote: true,
    host: "http://127.0.0.1:17861",
    sdk: {
      config: {
        get: async () => ({ data: { model: "deepseek/deepseek-chat" } }),
      },
      provider: {
        list: async () => ({
          data: {
            connected: ["deepseek"],
            issues: [],
            all: [
              {
                id: "deepseek",
                name: "DeepSeek",
                apiKeyConfigured: false,
                models: { "deepseek-chat": { id: "deepseek-chat", name: "DeepSeek Chat" } },
              },
            ],
            default: { deepseek: "deepseek-chat" },
          },
        }),
      },
      vcs: { get: async () => ({ data: { branch: "main" } }) },
      permission: { list: async () => ({ data: [] }) },
      question: { list: async () => ({ data: [] }) },
      session: { list: async () => ({ data: [] }) },
      mcp: { status: async () => ({ data: {} }) },
      global: { health: async () => ({ data: { healthy: true, version: "local" } }) },
    },
    at: () => fakeTarget,
  } as unknown as Target

  const report = await diagnose({ target: fakeTarget })
  expect(report.workspace?.runnable).toBe(false)
  const credCheck = report.items.find((check) => check.id === "credentials")
  const modelCheck = report.items.find((check) => check.id === "model")
  expect(credCheck?.state).toBe("warn")
  expect(modelCheck?.state).toBe("warn")
})

test("I-06 & I-09: db-doctor detects conversation_user_fts drift, repairs it automatically, and classifies SQLITE_NOTADB as integrity_error", async () => {
  await resetDatabase()
  try {
    await createTestDatabase()
    const dbPath = Database.Path()

    // Seed a real user message & text part and populate conversation_user_fts
    {
      using sqlite = new SQLite(dbPath)
      sqlite.exec(`
        INSERT INTO project(id,worktree,time_created,time_updated,sandboxes,generation)
          VALUES ('prj_i06','/proj-i06',1,1,'[]','5e570747-cdb9-4b3a-8c07-c5ac6089bf42');
        INSERT INTO session(id,project_id,slug,directory,title,version,kind,time_created,time_updated)
          VALUES ('ses_i06','prj_i06','chat','/proj-i06','Chat I06','1','assistant',1,1);
        INSERT INTO message(id,session_id,time_created,time_updated,data)
          VALUES ('msg_i06','ses_i06',2,2,'{"role":"user","author":"user","time":{"created":2}}');
        INSERT INTO part(id,message_id,time_created,time_updated,data)
          VALUES ('prt_i06','msg_i06',2,2,'{"type":"text","text":"CHILD_FTS_SENTINEL_ROUND4"}');
      `)
    }
    await repairDatabase({ rebuildFts: true })

    // Verify FTS hit exists, then delete it to simulate content drift
    {
      using sqlite = new SQLite(dbPath)
      const before = sqlite
        .query("SELECT rowid FROM conversation_user_fts WHERE conversation_user_fts MATCH 'CHILD_FTS_SENTINEL_ROUND4'")
        .all()
      expect(before.length).toBe(1)
      sqlite.exec("DELETE FROM conversation_user_fts")
    }

    const drifted = inspectDatabaseHealth({ databasePath: dbPath })
    expect(drifted.status).toBe("reconcilable_drift")
    expect(drifted.staleDerivedIndexes).toContain("conversation_user_fts")

    const repaired = repairDatabase()
    expect(repaired.rebuiltDerivedIndexes).toEqual(["conversation_user_fts"])
    expect(inspectDatabaseHealth({ databasePath: dbPath }).status).toBe("healthy")

    {
      using sqlite = new SQLite(dbPath, { readonly: true })
      const restored = sqlite
        .query("SELECT rowid FROM conversation_user_fts WHERE conversation_user_fts MATCH 'CHILD_FTS_SENTINEL_ROUND4'")
        .all()
      expect(restored.length).toBe(1)
    }

    // I-09: Non-SQLite file must report integrity_error with SQLITE_NOTADB
    const notADbPath = path.join(path.dirname(dbPath), "corrupt-notadb.db")
    await fs.writeFile(notADbPath, "not a SQLite database.\n".repeat(128), "utf8")
    const corruptHealth = inspectDatabaseHealth({ databasePath: notADbPath })
    expect(corruptHealth.status).toBe("integrity_error")
    expect(corruptHealth.errorCode).toBe("SQLITE_NOTADB")
  } finally {
    await resetDatabase()
  }
})

test("I-07: mapAcpSessionLookupError maps missing-session 404/NotFoundError to JSON-RPC Invalid params (-32602)", () => {
  const err404 = { data: { statusCode: 404, name: "NotFoundError", message: "Session not found: ses_absent_r4" } }
  let caught: unknown
  try {
    mapAcpSessionLookupError("ses_absent_r4", "session/load", err404)
  } catch (error) {
    caught = error
  }
  expect(caught).toMatchObject({
    code: -32602,
    data: expect.objectContaining({
      sessionId: "ses_absent_r4",
      operation: "session/load",
    }),
  })

  let caughtNotFound: unknown
  try {
    mapAcpSessionLookupError("ses_absent_r4", "session/resume", new NotFoundError({ message: "Session not found" }))
  } catch (error) {
    caughtNotFound = error
  }
  expect(caughtNotFound).toMatchObject({ code: -32602 })
})

test("I-10 & I-11: sandbox CLI help requires subcommand and overlay-server parses option values before subcommand", async () => {
  const indexEntry = path.resolve(import.meta.dir, "../src/index.ts")
  const overlayEntry = path.resolve(import.meta.dir, "../src/overlay-server.ts")

  const sandboxHelp = Bun.spawn([process.execPath, indexEntry, "--help"], { stdout: "pipe", stderr: "pipe" })
  const [sandboxOut, , sandboxExit] = await Promise.all([
    new Response(sandboxHelp.stdout).text(),
    new Response(sandboxHelp.stderr).text(),
    sandboxHelp.exited,
  ])
  expect(sandboxExit).toBe(0)
  expect(sandboxOut).toContain("sandbox <subcommand>")

  const proc = Bun.spawn([process.execPath, overlayEntry, "--log-level", "INFO", "serve", "--help"], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, HTTP_PROXY: "http://127.0.0.1:0", HTTPS_PROXY: "http://127.0.0.1:0" },
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  expect(exitCode).toBe(0)
  expect(stderr.trim()).toBe("")
  expect(stdout).toContain("serve")
}, 20_000)

test("L-01 backend: POST /session/:id/abort accepts matching expectedInputMessageID during preparing window", async () => {
  await using project = await tmpdir({ git: true })
  const sessionID = await Instance.provide({
    directory: project.path,
    fn: async () => (await Session.create({ kind: "assistant", title: "Early Stop Prep Session" })).id,
  })
  let aborted = false
  using _prep = SessionInboxRunner.preparing(
    { id: sessionID, directory: project.path },
    () => {
      aborted = true
    },
    "msg_prep_round4",
  )
  expect(SessionInboxRunner.hasLocalTurnForInput(sessionID, project.path, "msg_prep_round4")).toBe(true)

  // Mismatched input messageID must NOT abort our preparing turn
  const mismatchRes = await runOutsideInstanceContext(() =>
    Server.App().request(`/session/${sessionID}/abort`, {
      method: "POST",
      headers: {
        "x-opencorvus-directory": project.path,
        "content-type": "application/json",
      },
      body: JSON.stringify({ expectedInputMessageID: "msg_unrelated" }),
    }),
  )
  expect(mismatchRes.status).toBe(200)
  expect(await mismatchRes.json()).toBe(false)
  expect(aborted).toBe(false)

  // Matching input messageID MUST be accepted and abort the preparing signal
  const matchRes = await runOutsideInstanceContext(() =>
    Server.App().request(`/session/${sessionID}/abort`, {
      method: "POST",
      headers: {
        "x-opencorvus-directory": project.path,
        "content-type": "application/json",
      },
      body: JSON.stringify({ expectedInputMessageID: "msg_prep_round4" }),
    }),
  )
  expect(matchRes.status).toBe(200)
  expect(await matchRes.json()).toBe(true)
  expect(aborted).toBe(true)
  await Database.awaitEffectIdle(10_000)
  await Instance.disposeAll()
}, 30_000)

test("J-02: LspClient receives unversioned textDocument/publishDiagnostics on didOpen and didChange", async () => {
  await using project = await tmpdir()
  const peer = String.raw`
let buffer = Buffer.alloc(0)
function send(msg) {
  const body = JSON.stringify(msg)
  process.stdout.write("Content-Length: " + Buffer.byteLength(body) + "\r\n\r\n" + body)
}
process.stdin.on("data", chunk => {
  buffer = Buffer.concat([buffer, chunk])
  while (true) {
    const start = buffer.indexOf("\r\n\r\n")
    if (start < 0) return
    const end = start + 4 + Number(/Content-Length: (\d+)/i.exec(buffer.subarray(0, start).toString())[1])
    if (buffer.length < end) return
    const { id, method, params } = JSON.parse(buffer.subarray(start + 4, end).toString())
    buffer = buffer.subarray(end)
    if (method === "exit") process.exit(0)
    if (id !== undefined) { send({ jsonrpc: "2.0", id, result: {} }); continue }
    if (method === "textDocument/didOpen" || method === "textDocument/didChange") {
      const uri = params.textDocument.uri
      const text = method === "textDocument/didOpen" ? params.textDocument.text : params.contentChanges[0].text
      const diagnostics = text.includes("ERR")
        ? [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, severity: 1, code: 2322, source: "ts", message: "Unversioned diagnostic" }]
        : []
      send({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { uri, diagnostics } })
    }
  }
})
`
  const client = new LspClient({ id: "unversioned-ts", command: [process.execPath, "-e", peer], cwd: project.path })
  try {
    const file = path.join(project.path, "probe.ts")
    await client.ready()
    const first = await client.documentDiagnostics(file, "const ERR = 1\n", false, 3_000)
    expect(first.status).toBe("received")
    expect(first.diagnostics).toMatchObject([{ code: 2322, message: "Unversioned diagnostic" }])

    const second = await client.documentDiagnostics(file, "const OK = 1\n", false, 3_000)
    expect(second.status).toBe("received")
    expect(second.diagnostics).toEqual([])
  } finally {
    await client.dispose()
  }
}, 30_000)

test("I-05: headless run validates missing --file before creating a ghost session", async () => {
  await using project = await tmpdir({ git: true })
  const indexEntry = path.resolve(import.meta.dir, "../src/index.ts")
  const proc = Bun.spawn(
    [
      process.execPath,
      indexEntry,
      "run",
      "--dir",
      project.path,
      "--format",
      "json",
      "--file",
      path.join(project.path, "definitely-missing-file.txt"),
      "hello",
    ],
    {
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, OPENCORVUS_HOME: path.join(project.path, ".isolated-home") },
    },
  )
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  expect(exitCode).toBe(1)
  expect(`${stdout}\n${stderr}`).toMatch(/definitely-missing-file\.txt/)
  const dbFile = path.join(project.path, ".isolated-home", "data", "opencorvus.db")
  using sqlite = new SQLite(dbFile, { readonly: true })
  const count = sqlite.query("SELECT COUNT(*) AS n FROM session").get() as { n: number }
  expect(count.n).toBe(0)
}, 30_000)
