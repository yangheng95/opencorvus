import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Config } from "@/config/config"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { ProjectDirectoryAdmission } from "@/project/directory-admission"
import { Provider } from "@/provider/provider"
import { Server } from "@/server/server"
import { createInProcessRequest } from "@/server/in-process-client"
import { Session } from "@/session"
import { SessionEventLog } from "@/session/event-log"
import { ROLLOUT_HYDRATION_KEY } from "@/session/rollout-hydration"
import { RolloutImportError } from "@/session/rollout-resources"
import { SessionImportRolloutCommand } from "@/cli/cmd/session-history"
import { AttachmentStore } from "@/storage/attachment-store"
import { Database, NotFoundError } from "@/storage/db"
import { GlobalUserMemory } from "@/memory/global-user-memory"
import { readStoredEnvelope } from "@/memory/global-user-memory-facts"
import { ProjectMemoryOrganizer } from "@/memory/project-memory-organizer"
import { storedEnvelope } from "@/memory/project/document-store"
import { insertEntry } from "@/memory/project-memory-entry"
import { UsageLedger, UsageStats } from "@/usage"
import { Worktree } from "@/worktree"
import { GlobTool } from "@/tool/glob"
import { ListTool } from "@/tool/ls"
import { streamText } from "@/llm/api"
import { BrowserOperatorPage, BrowserScreencastFrame } from "@/browser-use/protocol"
import { PageReceipt, pageInfo } from "@/browser-use/browser-receipts"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

const testToolContext = async (sessionID: string) => ({
  sessionID,
  messageID: Identifier.ascending("message"),
  agent: "coding",
  abort: new AbortController().signal,
  callID: Identifier.ascending("part"),
  extra: {},
  messages: [],
  executionAuthority: await resolveSessionExecutionAuthority({
    sessionID,
    projectID: Instance.project.id,
    expected: { kind: "conversation" },
  }),
  metadata: () => {},
  ask: async () => {},
})

test("EU-01: 0-message rollouts carry a v4 hydration bundle, round-trip into an empty project, and reject headless or populated-target imports", async () => {
  await using sourceProject = await memoryProject("r40-eu01-src")
  let exported = ""
  await Instance.provide({
    directory: sourceProject.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Zero-message rollout" })
      SessionEventLog.append({
        sessionID: session.id,
        kind: "session_control",
        refID: "ctrl-eu01-zero",
        payload: { control_kind: "note", marker: "eu-01-zero" },
      })
      exported = await SessionEventLog.exportJsonl(session.id)
      const firstLine = JSON.parse(exported.trim().split("\n")[0]!)
      expect(firstLine.payload[ROLLOUT_HYDRATION_KEY]).toMatchObject({
        version: 4,
        event_count: 1,
        messages: [],
      })
    },
  })

  await using emptyTarget = await memoryProject("r40-eu01-empty")
  await Instance.provide({
    directory: emptyTarget.path,
    fn: async () => {
      const targetSession = await Session.create({ kind: "assistant", title: "Empty target" })
      const imported = await SessionEventLog.importJsonl(targetSession.id, exported)
      expect(imported).toHaveLength(1)
      expect(imported[0]!.payload).toMatchObject({ control_kind: "note", marker: "eu-01-zero" })
    },
  })

  await using populatedTarget = await memoryProject("r40-eu01-populated")
  await Instance.provide({
    directory: populatedTarget.path,
    fn: async () => {
      const targetSession = await Session.create({ kind: "assistant", title: "Populated target" })
      SessionEventLog.append({
        sessionID: targetSession.id,
        kind: "session_control",
        refID: "ctrl-eu01-existing",
        payload: { control_kind: "existing" },
      })
      await expect(SessionEventLog.importJsonl(targetSession.id, exported)).rejects.toMatchObject({
        name: RolloutImportError.name,
        data: { code: "target_not_empty" },
      })

      const headlessLine = JSON.stringify({
        version: 1,
        session_id: "src-headless",
        seq: 1,
        kind: "session_control",
        ref_id: "ctrl-orphan",
        payload: { control_kind: "orphan" },
        time_created: Date.now(),
      })
      await expect(SessionEventLog.importJsonl(targetSession.id, `${headlessLine}\n`)).rejects.toMatchObject({
        name: RolloutImportError.name,
        data: { code: "invalid_bundle" },
      })
      expect(SessionEventLog.list(targetSession.id)).toHaveLength(1)
    },
  })
})

test("EU-02: unpublished raw attachment blobs return NotFoundError (HTTP 404) and rollout import publishes attachments atomically with DB commit", async () => {
  await using project = await memoryProject("r40-eu02-raw")
  let projectID = ""
  let rawUrl = ""
  let rawName = ""
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      projectID = Instance.project.id
      const saved = await AttachmentStore.write(projectID, Buffer.from("uncommitted-bytes"), "text/plain", {
        filename: "draft.txt",
      })
      rawUrl = saved.url
      rawName = AttachmentStore.nameFromUrl(saved.url)!.name
    },
  })
  const blobPath = AttachmentStore.resolveAbsolute(projectID, rawName)!
  // Remove only the metadata sidecar to simulate an interrupted bare-blob write.
  await fs.unlink(`${blobPath}.metadata.json`)

  await expect(AttachmentStore.readReference(projectID, rawName)).rejects.toBeInstanceOf(NotFoundError)
  await expect(AttachmentStore.readVerifiedReference({ projectID, url: rawUrl, mime: "text/plain" })).rejects.toBeInstanceOf(NotFoundError)

  const reqUrl = new URL(`http://localhost${rawUrl}`)
  reqUrl.searchParams.set("directory", project.path)
  const res = await Server.App().fetch(createInProcessRequest(reqUrl, { method: "GET" }))
  expect(res.status).toBe(404)

  // Atomic rollout attachment commit + rollback
  await using srcProject = await memoryProject("r40-eu02-src")
  let exported = ""
  let originalUrl = ""
  const payloadBytes = Buffer.from("rollout-atomic-attachment-payload")
  await Instance.provide({
    directory: srcProject.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "With attachment" })
      const saved = await AttachmentStore.write(Instance.project.id, payloadBytes, "text/plain", {
        filename: "evidence.txt",
      })
      originalUrl = saved.url
      const user = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: session.id,
        role: "user",
        author: "user",
        agent: "chat",
        time: { created: Date.now() },
        model: { providerID: "local", modelID: "test" },
      })
      await Session.updatePart({
        id: Identifier.ascending("part"),
        sessionID: session.id,
        messageID: user.id,
        type: "file",
        mime: "text/plain",
        filename: "evidence.txt",
        url: saved.url,
      })
      SessionEventLog.append({
        sessionID: session.id,
        kind: "session_control",
        refID: "ctrl-eu02-checkpoint",
        payload: { control_kind: "checkpoint" },
      })
      exported = await SessionEventLog.exportJsonl(session.id)
    },
  })

  await using dstProject = await memoryProject("r40-eu02-dst")
  await Instance.provide({
    directory: dstProject.path,
    fn: async () => {
      const dstSession = await Session.create({ kind: "assistant", title: "Target" })
      const originalRestore = AttachmentStore.restoreSnapshot
      const restoreSpy = spyOn(AttachmentStore, "restoreSnapshot").mockImplementationOnce((pid, resources, _commit) =>
        originalRestore(pid, resources, () => {
          throw new Error("simulated-db-commit-failure")
        }),
      )
      try {
        await expect(SessionEventLog.importJsonl(dstSession.id, exported)).rejects.toThrow("simulated-db-commit-failure")
        expect(restoreSpy).toHaveBeenCalledTimes(1)
      } finally {
        restoreSpy.mockRestore()
      }
      const parsed = AttachmentStore.nameFromUrl(originalUrl)!
      await expect(AttachmentStore.readReference(Instance.project.id, parsed.name)).rejects.toBeInstanceOf(NotFoundError)

      const imported = await SessionEventLog.importJsonl(dstSession.id, exported)
      expect(imported).toHaveLength(2)
      const hydrated = await AttachmentStore.read(Instance.project.id, parsed.name)
      expect(hydrated).toEqual(payloadBytes)
    },
  })
})

test("EU-03: rollout parser rejects duplicate JSON object keys and CLI import-rollout rejects invalid UTF-8 bytes", async () => {
  const duplicateKeyLine = `{"seq":1,"kind":"session_control","payload":{"k":"first","k":"second"},"time_created":1}\n`
  expect(() => SessionEventLog.parseJsonl(duplicateKeyLine)).toThrow(RolloutImportError)

  await using project = await memoryProject("r40-eu03-utf8")
  let sessionID = ""
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "UTF-8 test" })
      sessionID = session.id
    },
  })
  const invalidFile = path.join(project.path, "invalid-utf8.jsonl")
  await fs.writeFile(invalidFile, Buffer.from([0x7b, 0xff, 0xfe, 0x7d, 0x0a]))

  await expect(
    SessionImportRolloutCommand.handler({
      _: [],
      $0: "opencorvus",
      sessionID,
      file: invalidFile,
      json: false,
      dir: project.path,
    }),
  ).rejects.toMatchObject({ name: "CliInputError" })
})

test("EU-04: forked sessions with historical unresolved tool requests round-trip cleanly while local unresolved tool requests remain rejected", async () => {
  await using srcProject = await memoryProject("r40-eu04-src")
  let forkedExport = ""
  let localOpenExport = ""
  await Instance.provide({
    directory: srcProject.path,
    fn: async () => {
      const original = await Session.create({ kind: "assistant", title: "Original with open tool" })
      const now = Date.now()
      const user = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: original.id,
        role: "user",
        author: "user",
        agent: "chat",
        time: { created: now },
        model: { providerID: "local", modelID: "test" },
      })
      const assistant = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: original.id,
        role: "assistant",
        author: "assistant",
        parentID: user.id,
        agent: "chat",
        providerID: "local",
        modelID: "test",
        mode: "chat",
        path: { cwd: srcProject.path, root: srcProject.path },
        cost: 0,
        tokens: { total: 15, input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
        finish: "tool-calls",
        time: { created: now + 1 },
      })
      await Session.updatePart({
        id: Identifier.ascending("part"),
        sessionID: original.id,
        messageID: assistant.id,
        type: "tool",
        callID: "call_open_1",
        tool: "read",
        state: {
          status: "running",
          input: { filePath: "README.md" },
          time: { start: now + 2 },
        },
      })
      SessionEventLog.append({
        sessionID: original.id,
        kind: "session_control",
        refID: "ctrl-eu04-open",
        payload: { control_kind: "open-original" },
      })
      localOpenExport = await SessionEventLog.exportJsonl(original.id)

      const forked = await Session.fork({ sessionID: original.id })
      SessionEventLog.append({
        sessionID: forked.id,
        kind: "session_control",
        refID: "ctrl-eu04-forked",
        payload: { control_kind: "forked-snapshot" },
      })
      forkedExport = await SessionEventLog.exportJsonl(forked.id)
    },
  })

  await using dstProject = await memoryProject("r40-eu04-dst")
  await Instance.provide({
    directory: dstProject.path,
    fn: async () => {
      const targetForLocal = await Session.create({ kind: "assistant", title: "Reject local open" })
      await expect(SessionEventLog.importJsonl(targetForLocal.id, localOpenExport)).rejects.toMatchObject({
        name: RolloutImportError.name,
        data: { code: "invalid_bundle" },
      })

      const targetForFork = await Session.create({ kind: "assistant", title: "Accept forked open" })
      const imported = await SessionEventLog.importJsonl(targetForFork.id, forkedExport)
      expect(imported.length).toBeGreaterThanOrEqual(1)
      const messages = await Session.messages({ sessionID: targetForFork.id })
      const copiedAssistant = messages.find((m) => m.info.role === "assistant")
      expect(copiedAssistant?.info.role === "assistant" && copiedAssistant.info.copySources).toBeDefined()
      expect(copiedAssistant?.parts.some((p) => p.type === "tool" && p.callID === "call_open_1")).toBe(true)
    },
  })
})

test("EU-05: failing automatic global and project memory organizers persist retryBackoff and defer unchanged automatic retries until manual trigger", async () => {
  let requests = 0
  let shouldFail = true
  let mode: "global" | "project" = "global"
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch() {
      requests += 1
      const payload = shouldFail
        ? "malformed-not-json-candidate"
        : mode === "global"
          ? JSON.stringify({ baseRevision: 0, disposition: "organized", markdown: "## User Preferences\n- Prefer concise summaries." })
          : JSON.stringify({
              baseRevision: 0,
              coveredOccurrenceIDs: ["occ-eu05-1"],
              disposition: "organized",
              markdown: "# Project Memory\n- Use Bun.",
            })
      const sse =
        `data: ${JSON.stringify({ id: "mem-1", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta: { role: "assistant", content: payload }, finish_reason: null }] })}\n\n` +
        `data: ${JSON.stringify({ id: "mem-1", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n` +
        `data: [DONE]\n\n`
      return new Response(sse, { headers: { "content-type": "text/event-stream" } })
    },
  })
  try {
    await using project = await memoryProject("r40-eu05-backoff")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const providerID = "r40-eu05-mock"
        await Config.updateProjectPatch({
          model: `${providerID}/m`,
          small_model: `${providerID}/m`,
          enabled_providers: [providerID],
          provider: {
            [providerID]: {
              name: "R40 Memory Mock",
              npm: "@ai-sdk/openai-compatible",
              api: `http://127.0.0.1:${server.port}/v1`,
              models: {
                m: {
                  name: "Mock",
                  tool_call: false,
                  modalities: { input: ["text"], output: ["text"] },
                  limit: { context: 128_000, output: 4_096 },
                },
              },
            },
          },
        })
        await Config.updateGlobalPatch({
          model: `${providerID}/m`,
          small_model: `${providerID}/m`,
          enabled_providers: [providerID],
          provider: {
            [providerID]: {
              name: "R40 Memory Mock",
              npm: "@ai-sdk/openai-compatible",
              api: `http://127.0.0.1:${server.port}/v1`,
              models: {
                m: {
                  name: "Mock",
                  tool_call: false,
                  modalities: { input: ["text"], output: ["text"] },
                  limit: { context: 128_000, output: 4_096 },
                },
              },
            },
          },
        })

        // 1) Global user memory automatic backoff + explicit manual bypass
        mode = "global"
        shouldFail = true
        requests = 0
        GlobalUserMemory.addNote({ content: "Prefer concise summaries in Chinese." })
        await expect(GlobalUserMemory.organize({ automatic: true })).rejects.toThrow()
        expect(requests).toBe(1)
        const globalEnvelopeAfterFail = Database.use((db) => readStoredEnvelope(db))
        expect(globalEnvelopeAfterFail?.status).toBe("retry_wait")
        expect(globalEnvelopeAfterFail?.retryBackoff?.retryAfter).toBeGreaterThan(Date.now())

        const deferredGlobal = await GlobalUserMemory.organize({ automatic: true })
        expect(deferredGlobal.status).toBe("retry_wait")
        expect(requests).toBe(1)

        shouldFail = false
        const manualGlobal = await GlobalUserMemory.organize()
        expect(manualGlobal.status).toBe("idle")
        expect(requests).toBe(2)
        expect(Database.use((db) => readStoredEnvelope(db))?.retryBackoff).toBeUndefined()

        // 2) Project memory organizer automatic backoff + explicit manual bypass
        mode = "project"
        shouldFail = true
        requests = 0
        const session = await Session.create({ kind: "assistant", title: "Project memory owner" })
        Database.immediateTransaction((db) => {
          insertEntry(db, {
            version: 1,
            projectID: Instance.project.id,
            sessionID: session.id,
            ownerKind: "conversation",
            ownerID: session.id,
            ownerNameAtCapture: "Project memory owner",
            surface: "test",
            text: "Use Bun for backend tests.",
            timeCreated: Date.now(),
            occurrenceID: "occ-eu05-1",
            occurrenceKind: "message",
            attachments: [],
            context: [],
          })
        })
        const failedProject = await ProjectMemoryOrganizer.run({
          projectID: Instance.project.id,
          sessionID: session.id,
          automatic: true,
        })
        expect(failedProject.status).toBe("retry_wait")
        expect(requests).toBe(1)
        const projectEnvelopeAfterFail = Database.use((db) => storedEnvelope(db, Instance.project.id))
        expect(projectEnvelopeAfterFail?.status).toBe("retry_wait")
        expect(projectEnvelopeAfterFail?.retryBackoff?.retryAfter).toBeGreaterThan(Date.now())

        const deferredProject = await ProjectMemoryOrganizer.run({
          projectID: Instance.project.id,
          sessionID: session.id,
          automatic: true,
        })
        expect(deferredProject.status).toBe("retry_wait")
        expect(requests).toBe(1)

        shouldFail = false
        const manualProject = await ProjectMemoryOrganizer.run({
          projectID: Instance.project.id,
          sessionID: session.id,
        })
        expect(manualProject.status).toBe("idle")
        expect(requests).toBe(2)
        expect(Database.use((db) => storedEnvelope(db, Instance.project.id))?.retryBackoff).toBeUndefined()
      },
    })
  } finally {
    server.stop(true)
  }
})

test("EU-06: rollout timeline declares historical_assistant_events scope and session usage reports purposeBreakdown", async () => {
  await using project = await memoryProject("r40-eu06-usage")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Usage scope" })
      const timeline = SessionEventLog.projectTimeline(SessionEventLog.list(session.id))
      expect(timeline.scope).toBe("historical_assistant_events")

      const billing = { status: "priced" as const, reason: "catalog" as const }
      UsageLedger.record({
        providerID: "local",
        modelID: "m",
        purpose: "session",
        agentID: "coding",
        sessionID: session.id,
        projectID: Instance.project.id,
        tokens: { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 }, total: 120 },
        costUSD: 0.01,
        billing,
      })
      UsageLedger.record({
        providerID: "local",
        modelID: "m",
        purpose: "session",
        agentID: "compaction",
        sessionID: session.id,
        projectID: Instance.project.id,
        tokens: { input: 50, output: 10, reasoning: 0, cache: { read: 0, write: 0 }, total: 60 },
        costUSD: 0.005,
        billing,
      })
      UsageLedger.record({
        providerID: "local",
        modelID: "m",
        purpose: "global-memory",
        agentID: "memory",
        sessionID: session.id,
        projectID: Instance.project.id,
        tokens: { input: 30, output: 5, reasoning: 0, cache: { read: 0, write: 0 }, total: 35 },
        costUSD: 0.002,
        billing,
      })

      const summary = UsageStats.forSession(session.id)
      expect(summary.calls).toBe(3)
      expect(summary.tokens.total).toBe(215)
      expect(summary.purposeBreakdown).toEqual({
        foreground: { calls: 1, tokens: 120 },
        compaction: { calls: 1, tokens: 60 },
        helper: { calls: 1, tokens: 35 },
      })
    },
  })
})

test("EU-07: closing ProjectDirectoryAdmission surfaces ProjectDirectoryAdmission.ClosedError from Worktree.remove and maps to HTTP 409", async () => {
  await using project = await memoryProject("r40-eu07-worktree")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const created = await Worktree.create({ name: "r40-eu07-wt" })
      const listed = await Worktree.listProjectWorktrees()
      const createdInfo = listed.find((item) => path.resolve(item.directory) === path.resolve(created.directory))
      if (!createdInfo) throw new Error("Created worktree missing from listProjectWorktrees")
      const closedError = new ProjectDirectoryAdmission.ClosedError({
        directory: created.directory,
        operationID: "r40-eu07-op",
        kind: "registration",
        message: "Admission closed by concurrent registration",
      })
      const acquireSpy = spyOn(ProjectDirectoryAdmission, "acquire").mockRejectedValue(closedError)
      try {
        await expect(
          Worktree.removeProjectWorktree({ directory: created.directory, occurrenceID: createdInfo.occurrenceID }),
        ).rejects.toMatchObject({
          name: "ProjectDirectoryAdmissionClosedError",
          data: {
            operationID: "r40-eu07-op",
            kind: "registration",
          },
        })

        const url = new URL("http://localhost/experimental/worktree")
        url.searchParams.set("directory", project.path)
        const response = await Server.App().fetch(
          createInProcessRequest(url, {
            method: "DELETE",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ directory: created.directory, occurrenceID: createdInfo.occurrenceID }),
          }),
        )
        expect(response.status).toBe(409)
        const body = await response.json()
        expect(body).toMatchObject({
          name: "ProjectDirectoryAdmissionClosedError",
          data: {
            operationID: "r40-eu07-op",
            kind: "registration",
          },
        })
      } finally {
        acquireSpy.mockRestore()
      }
      await Worktree.removeProjectWorktree({ directory: created.directory, occurrenceID: createdInfo.occurrenceID })
    },
  })
})

test("EV-01: OpenAPI marks all 18 RSI JSON body operations required across gateway and global mounts", async () => {
  const spec = await Server.openapi()
  const requiredRsiOps: string[] = []
  for (const [routePath, methods] of Object.entries(spec.paths ?? {})) {
    if (!routePath.includes("/rsi/")) continue
    for (const [method, operation] of Object.entries(methods as Record<string, { requestBody?: { required?: boolean } }>)) {
      if (!operation?.requestBody) continue
      if (operation.requestBody.required === true) requiredRsiOps.push(`${method.toUpperCase()} ${routePath}`)
    }
  }
  expect(requiredRsiOps.length).toBe(18)
})

test("EV-02: GlobTool and ListTool emit '.' title when targeting the project worktree root", async () => {
  await using project = await memoryProject("r40-ev02-root-title")
  await fs.writeFile(path.join(project.path, "hello.txt"), "hello\n")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Root titles" })
      const globImpl = await GlobTool.init()
      const listImpl = await ListTool.init()
      const ctx = await testToolContext(session.id)
      const globRes = await globImpl.execute({ pattern: "*.txt" }, ctx)
      const listRes = await listImpl.execute({}, ctx)
      expect(globRes.title).toBe(".")
      expect(listRes.title).toBe(".")
    },
  })
})

test("EV-03: streamText delivers transport failure via fullStream error chunk and supports explicit onError callbacks cleanly", async () => {
  // Bind and immediately release an ephemeral port so connections deterministically fail with ECONNREFUSED.
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("ok") })
  const closedPort = probe.port
  probe.stop(true)

  await using project = await memoryProject("r40-ev03-stream-error")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const providerID = "r40-ev03-closed"
      await Config.updateProjectPatch({
        model: `${providerID}/m`,
        enabled_providers: [providerID],
        provider: {
          [providerID]: {
            name: "Closed Port",
            npm: "@ai-sdk/openai-compatible",
            api: `http://127.0.0.1:${closedPort}/v1`,
            models: {
              m: {
                name: "Closed",
                tool_call: false,
                modalities: { input: ["text"], output: ["text"] },
                limit: { context: 16_000, output: 1_024 },
              },
            },
          },
        },
      })
      const model = await Provider.getModel(providerID, "m")
      const language = await Provider.getLanguage(model)
      const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {})
      try {
        const result = streamText({
          model: language,
          abortSignal: AbortSignal.timeout(10_000),
          messages: [{ role: "user", content: "ping" }],
        })
        const errorParts: unknown[] = []
        for await (const part of result.fullStream) {
          if (part.type === "error") errorParts.push(part.error)
        }
        expect(errorParts.length).toBeGreaterThanOrEqual(1)
        // Verify explicit caller onError still receives the transport failure.
        const customErrors: unknown[] = []
        const customResult = streamText({
          model: language,
          abortSignal: AbortSignal.timeout(10_000),
          messages: [{ role: "user", content: "ping" }],
          onError: ({ error }) => {
            customErrors.push(error)
          },
        })
        for await (const _part of customResult.fullStream) {
          // drain
        }
        expect(customErrors.length).toBeGreaterThanOrEqual(1)
        expect(consoleErrorSpy.mock.calls).toEqual([])
      } finally {
        consoleErrorSpy.mockRestore()
      }
    },
  })
})

test("EX-01-BE: browser worker schemas and pageInfo project navigation generation", () => {
  const page = BrowserOperatorPage.parse({
    sessionId: "br_1",
    tabId: "tab_1",
    url: "http://127.0.0.1:9999/order",
    title: "Order",
    navigation: 4,
  })
  expect(page.navigation).toBe(4)

  const frame = BrowserScreencastFrame.parse({
    sessionId: "br_1",
    tabId: "tab_1",
    url: "http://127.0.0.1:9999/order",
    title: "Order",
    width: 1280,
    height: 720,
    mimeType: "image/jpeg",
    dataBase64: "AAAA",
    timestamp: Date.now(),
    navigation: 4,
  })
  expect(frame.navigation).toBe(4)

  const receipt = PageReceipt.parse({
    session_id: "br_1",
    tab_id: "tab_1",
    url: "http://127.0.0.1:9999/order",
    title: "Order",
    navigation: 7,
  })
  expect(pageInfo(receipt)).toEqual({
    sessionId: "br_1",
    tabId: "tab_1",
    url: "http://127.0.0.1:9999/order",
    title: "Order",
    navigation: 7,
  })
})
