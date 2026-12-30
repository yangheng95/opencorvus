import { afterEach, expect, test } from "bun:test"
import path from "node:path"
import { Bus } from "@/bus"
import { CliInputError } from "@/cli/error"
import { exportSession } from "@/cli/execution/export"
import { resolveTextOrJsonOutputFormat } from "@/cli/run-error"
import { cliOutputCapabilities } from "@/cli/command-info"
import { Identifier } from "@/id/id"
import { MemoryRolloutSummaryTable } from "@/memory/memory.sql"
import * as RolloutSummaryFacts from "@/memory/rollout-summary-facts"
import { classifyMemorySearchQuery, memoryLiteralExcerpt } from "@/memory/search-text"
import { deleteProject } from "@/project/delete"
import { projectControlReentry } from "@/project/independent-project-identity"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { Question } from "@/question"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { SessionPromptState } from "@/session/prompt/state"
import {
  assertTransferableSnapshotMessages,
  SessionSnapshotIncompleteToolError,
} from "@/session/snapshot-transfer"
import { Database } from "@/storage/db"
import { currentTestChildEnvironment } from "./fixture/current-test-child-environment"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

const PACKAGE_ROOT = path.resolve(import.meta.dir, "..")

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

test("CW-01: deleteProject immediately settles an active session prompt waiting on a pending question and projectControlReentry declines cleanly", async () => {
  await using project = await memoryProject("cw01-project-delete")

  let sessionID = ""
  let projectInfo!: Project.Info
  let promptAbort!: AbortController
  let questionOutcome!: Promise<{ status: "rejected"; error: unknown } | { status: "resolved"; value: unknown }>

  await Instance.provide({
    directory: project.path,
    fn: async () => {
      projectInfo = Instance.project
      const session = await Session.create({ kind: "assistant", title: "CW-01 pending question" })
      sessionID = session.id
      const started = SessionPromptState.start(sessionID)
      if (!started) throw new Error("Expected active SessionPromptState owner")
      promptAbort = started

      const asked = Promise.withResolvers<Question.Request>()
      const stopAsked = Bus.subscribe(Question.Event.Asked, ({ properties }) => {
        if (properties.sessionID === sessionID) asked.resolve(properties)
      })
      try {
        questionOutcome = Question.ask({
          sessionID,
          signal: promptAbort.signal,
          questions: [
            {
              question: "Proceed with cleanup?",
              header: "CW-01",
              options: [{ value: "yes", label: "Yes", description: "Continue" }],
            },
          ],
        }).then(
          (value) => ({ status: "resolved" as const, value }),
          (error) => ({ status: "rejected" as const, error }),
        )

        // Mirror the live prompt loop: finish SessionPromptState once Question.ask unwinds.
        void questionOutcome.finally(() => {
          void SessionPromptState.finish(sessionID, promptAbort)
        })

        const request = await Promise.race([
          asked.promise,
          questionOutcome.then((result) => {
            throw new Error(`Question.ask settled before Question.Event.Asked: ${JSON.stringify(result)}`)
          }),
        ])
        expect(request.sessionID).toBe(sessionID)
        const listed = await Question.list()
        expect(listed.some((item) => item.id === request.id)).toBe(true)
      } finally {
        stopAsked()
      }
    },
  })

  // Confirm projectControlReentry declines cleanly while project deletion closes admission,
  // whereas ordinary tryProvideActive without ifProjectClosing still enforces the deletion throw.
  {
    using closed = await Instance.closeProjectAdmission({
      projectID: projectInfo.id,
      directories: [project.path],
    })
    expect(closed.projectID).toBe(projectInfo.id)
    let entered = false
    const declined = await projectControlReentry(project.path)(async () => {
      entered = true
    })
    expect(declined).toBeUndefined()
    expect(entered).toBe(false)
    await expect(
      Instance.tryProvideActive({
        directory: project.path,
        admission: "identity",
        fn: async () => "unexpected",
      }),
    ).rejects.toThrow(`Project ${projectInfo.id} instance admission is closed during deletion`)
  }

  const startedAt = Date.now()
  const deleted = await deleteProject(projectInfo, {
    actor: "user",
    source: "project.delete",
    surface: "http",
    requestID: "req_cw01_delete",
    reason: "User deleted project during pending question",
  })
  const elapsedMs = Date.now() - startedAt

  expect(deleted.ok).toBe(true)
  expect(elapsedMs).toBeLessThan(4000)
  const settled = await questionOutcome
  expect(settled.status).toBe("rejected")
  expect(Project.get(projectInfo.id)).toBeUndefined()
})

test("CW-02: snapshot export and import share one transferable-history rule rejecting unsettled local tools while keeping copied fork history", async () => {
  await using project = await memoryProject("cw02-snapshot-transfer")

  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "CW-02 live tool" })
      const now = Date.now()
      const user: Message.User = {
        id: Identifier.ascending("message"),
        sessionID: session.id,
        role: "user",
        author: "user",
        agent: "chat",
        model: { providerID: "local", modelID: "stream" },
        time: { created: now },
      }
      await Session.saveMessage(user)
      const assistant: Message.Assistant = {
        id: Identifier.ascending("message"),
        sessionID: session.id,
        parentID: user.id,
        role: "assistant",
        author: "chat",
        agent: "chat",
        providerID: "local",
        modelID: "stream",
        path: { cwd: project.path, root: project.path },
        cost: 0,
        tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: now + 1 },
      }
      const runningTool: Message.ToolPart = {
        id: Identifier.ascending("part"),
        sessionID: session.id,
        messageID: assistant.id,
        type: "tool",
        callID: "call_cw02_running",
        tool: "question",
        state: {
          status: "running",
          input: { questions: [] },
          time: { start: now + 2 },
        },
      }
      const pendingTool: Message.ToolPart = {
        ...runningTool,
        id: Identifier.ascending("part"),
        callID: "call_cw02_pending",
        state: {
          status: "pending",
          input: {},
          raw: "{}",
        },
      }

      // 1. Shared validator rejects unsettled local running and pending tool parts with exact typed metadata.
      expect(() =>
        assertTransferableSnapshotMessages([{ info: assistant, parts: [runningTool] }]),
      ).toThrow(SessionSnapshotIncompleteToolError)
      try {
        assertTransferableSnapshotMessages([{ info: assistant, parts: [runningTool] }])
      } catch (error) {
        expect(SessionSnapshotIncompleteToolError.isInstance(error)).toBe(true)
        if (SessionSnapshotIncompleteToolError.isInstance(error)) {
          expect(error.data).toMatchObject({
            sessionID: session.id,
            messageID: assistant.id,
            partID: runningTool.id,
            tool: "question",
            status: "running",
          })
        }
      }

      try {
        assertTransferableSnapshotMessages([{ info: assistant, parts: [pendingTool] }])
      } catch (error) {
        expect(SessionSnapshotIncompleteToolError.isInstance(error)).toBe(true)
        if (SessionSnapshotIncompleteToolError.isInstance(error)) {
          expect(error.data).toMatchObject({
            sessionID: session.id,
            messageID: assistant.id,
            partID: pendingTool.id,
            status: "pending",
          })
        }
      }

      // 2. JSON export refuses to emit a snapshot containing an unsettled local running tool.
      const fakeTarget = {
        sdk: {
          session: {
            get: async () => ({ data: session, error: undefined }),
            messages: async () => ({ data: [{ info: user, parts: [] }, { info: assistant, parts: [runningTool] }], error: undefined }),
          },
        },
      } as unknown as Parameters<typeof exportSession>[0]

      await expect(exportSession(fakeTarget, session.id, "json")).rejects.toBeInstanceOf(
        SessionSnapshotIncompleteToolError,
      )

      // 3. Direct Session.importSnapshot rejects the local running tool before writing.
      const targetSession: Session.Info = {
        ...session,
        id: Identifier.descending("session"),
        title: "CW-02 rejected import",
      }
      await expect(
        Session.importSnapshot({
          schemaVersion: 1,
          info: targetSession,
          messages: [
            { info: { ...user, sessionID: targetSession.id }, parts: [] },
            {
              info: { ...assistant, sessionID: targetSession.id },
              parts: [{ ...runningTool, sessionID: targetSession.id }],
            },
          ],
        }),
      ).rejects.toBeInstanceOf(SessionSnapshotIncompleteToolError)

      // 4. Explicitly copied fork provenance (`copySources`) retains its historical contract.
      const copiedSession: Session.Info = {
        ...session,
        id: Identifier.descending("session"),
        title: "CW-02 copied fork import",
      }
      const copiedUser: Message.User = {
        ...user,
        id: Identifier.ascending("message"),
        sessionID: copiedSession.id,
        copySources: [],
      }
      const copiedAssistant: Message.Assistant = {
        ...assistant,
        id: Identifier.ascending("message"),
        sessionID: copiedSession.id,
        parentID: copiedUser.id,
        copySources: [],
      }
      const copiedPart: Message.ToolPart = {
        ...runningTool,
        id: Identifier.ascending("part"),
        sessionID: copiedSession.id,
        messageID: copiedAssistant.id,
      }
      await Session.importSnapshot({
        schemaVersion: 1,
        info: copiedSession,
        messages: [
          { info: copiedUser, parts: [] },
          { info: copiedAssistant, parts: [copiedPart] },
        ],
      })
      const stored = await Session.messages({ sessionID: copiedSession.id })
      expect(stored).toHaveLength(2)
      expect(stored[1]?.parts[0]).toMatchObject({
        id: copiedPart.id,
        type: "tool",
        state: { status: "running" },
      })
    },
  })
})

test("CW-03: centralized memory query classification gives rollout search project-scoped emoji/symbol literal matching", async () => {
  expect(classifyMemorySearchQuery("   ")).toEqual({ kind: "empty", query: "" })
  expect(classifyMemorySearchQuery("上海 rollout")).toMatchObject({
    kind: "fts",
    query: "上海 rollout",
  })
  expect(classifyMemorySearchQuery("🌊")).toMatchObject({
    kind: "literal",
    query: "🌊",
    globPattern: "*🌊*",
  })
  const excerpt = memoryLiteralExcerpt("Prefix CW 上海 🌊 suffix", "🌊")
  expect(excerpt).toEqual({
    text: "Prefix CW 上海 🌊 suffix",
    matchOffset: "Prefix CW 上海 ".length,
  })

  await using projectA = await memoryProject("cw03-rollout-a")
  await using projectB = await memoryProject("cw03-rollout-b")

  let projectAID = ""
  let sessionAID = ""

  await Instance.provide({
    directory: projectA.path,
    fn: async () => {
      projectAID = Instance.project.id
      const session = await Session.create({ kind: "assistant", title: "CW-03 A" })
      sessionAID = session.id
      const now = Date.now()
      Database.immediateTransaction((db) => {
        db.insert(MemoryRolloutSummaryTable)
          .values({
            session_id: session.id,
            project_id: projectAID,
            directory: projectA.path,
            git_branch: "main",
            slug: "cw-rollout",
            title: "CW 上海 🌊",
            outcome: "completed",
            handoff_summary: "Local fixture handoff :: verify",
            rollout_summary: "Detailed rollout summary for CW",
            keywords: ["上海"],
            pointers: [],
            global_preference_signals: [],
            token_count: 16,
            source_updated_at: now,
            extraction_status: "ready",
            usage_count: 2,
            time_created: now,
            time_updated: now,
          })
          .run()
        RolloutSummaryFacts.syncFtsInTransaction(db, {
          sessionID: session.id,
          projectID: projectAID,
          slug: "cw-rollout",
          title: "CW 上海 🌊",
          handoffSummary: "Local fixture handoff :: verify",
          rolloutSummary: "Detailed rollout summary for CW",
          keywords: ["上海"],
          pointers: [],
          status: "ready",
        })
      })
    },
  })

  await Instance.provide({
    directory: projectB.path,
    fn: async () => {
      const projectBID = Instance.project.id
      const session = await Session.create({ kind: "assistant", title: "CW-03 B" })
      const now = Date.now()
      Database.immediateTransaction((db) => {
        db.insert(MemoryRolloutSummaryTable)
          .values({
            session_id: session.id,
            project_id: projectBID,
            directory: projectB.path,
            git_branch: "main",
            slug: "other-rollout",
            title: "Other Project 🌊",
            outcome: "completed",
            handoff_summary: "Isolated project B",
            rollout_summary: "Should stay isolated from project A",
            keywords: [],
            pointers: [],
            global_preference_signals: [],
            token_count: 10,
            source_updated_at: now,
            extraction_status: "ready",
            usage_count: 0,
            time_created: now,
            time_updated: now,
          })
          .run()
        RolloutSummaryFacts.syncFtsInTransaction(db, {
          sessionID: session.id,
          projectID: projectBID,
          slug: "other-rollout",
          title: "Other Project 🌊",
          handoffSummary: "Isolated project B",
          rolloutSummary: "Should stay isolated from project A",
          keywords: [],
          pointers: [],
          status: "ready",
        })
      })
    },
  })

  const wave = RolloutSummaryFacts.search(projectAID, { query: "🌊" })
  expect(wave.query).toBe("🌊")
  expect(wave.results).toHaveLength(1)
  expect(wave.results[0]).toMatchObject({
    sessionID: sessionAID,
    projectID: projectAID,
    matchField: "title",
    excerpt: "CW 上海 🌊",
    matchOffset: "CW 上海 ".length,
  })
  expect(wave.results[0]!.score).toBeGreaterThan(0.7)

  const colons = RolloutSummaryFacts.search(projectAID, { query: "::" })
  expect(colons.results).toHaveLength(1)
  expect(colons.results[0]).toMatchObject({
    sessionID: sessionAID,
    matchField: "body",
  })
  expect(colons.results[0]!.excerpt).toContain("::")
})

test("CW-04: unified CLI output capabilities support --json and --format json on models and stats with structured JSON errors", async () => {
  expect(cliOutputCapabilities.formatJsonCommands).toContain("models")
  expect(cliOutputCapabilities.formatJsonCommands).toContain("stats")
  expect(cliOutputCapabilities.jsonFlagCommands).toContain("models")
  expect(cliOutputCapabilities.jsonFlagCommands).toContain("stats")
  expect(resolveTextOrJsonOutputFormat({ json: true })).toBe("json")
  expect(resolveTextOrJsonOutputFormat({ format: "json" })).toBe("json")
  expect(resolveTextOrJsonOutputFormat({ format: "text" })).toBe("text")
  expect(() => resolveTextOrJsonOutputFormat({ format: "text", json: true })).toThrow(TypeError)
  expect(() => resolveTextOrJsonOutputFormat({ format: "json", json: false })).toThrow(TypeError)

  await using project = await memoryProject("cw04-cli-json")
  const env = currentTestChildEnvironment()

  const runCli = (args: string[]) =>
    Bun.spawnSync([process.execPath, "run", "./src/index.ts", ...args], {
      cwd: PACKAGE_ROOT,
      env,
      stdout: "pipe",
      stderr: "pipe",
    })

  // models --json & --format json succeed with clean JSON payload
  for (const flagArgs of [["--json"], ["--format", "json"]]) {
    const res = runCli(["models", ...flagArgs, "--dir", project.path])
    expect(res.exitCode, res.stderr.toString()).toBe(0)
    const parsed = JSON.parse(res.stdout.toString()) as { models: unknown[] }
    expect(Array.isArray(parsed.models)).toBe(true)
  }

  // models unknown provider in --json emits structured CliInputError JSON on stdout
  const missingProvider = runCli(["models", "cw04-unknown-provider", "--json", "--dir", project.path])
  expect(missingProvider.exitCode).toBe(1)
  const missingErr = JSON.parse(missingProvider.stdout.toString()) as {
    type: string
    error: { name: string; data: { message: string } }
  }
  expect(missingErr).toMatchObject({
    type: "error",
    error: {
      name: CliInputError.name,
      data: {
        message: expect.stringContaining("cw04-unknown-provider"),
      },
    },
  })

  // stats --json & --format json succeed with structured usage payload
  for (const flagArgs of [["--json"], ["--format", "json"]]) {
    const res = runCli(["stats", ...flagArgs])
    expect(res.exitCode, res.stderr.toString()).toBe(0)
    const parsed = JSON.parse(res.stdout.toString()) as {
      days: number
      totalSessions: number
      totalMessages: number
      summary: { calls: number }
      models: unknown[]
      tools: unknown[]
    }
    expect(typeof parsed.days).toBe("number")
    expect(typeof parsed.totalSessions).toBe("number")
    expect(typeof parsed.totalMessages).toBe("number")
    expect(typeof parsed.summary.calls).toBe("number")
    expect(Array.isArray(parsed.models)).toBe(true)
    expect(Array.isArray(parsed.tools)).toBe(true)
  }

  // stats unknown project in --json emits structured CliInputError JSON on stdout
  const missingProject = runCli(["stats", "--project", "cw04-unknown-project", "--json"])
  expect(missingProject.exitCode).toBe(1)
  const statsErr = JSON.parse(missingProject.stdout.toString()) as {
    type: string
    error: { name: string; data: { message: string } }
  }
  expect(statsErr).toMatchObject({
    type: "error",
    error: {
      name: CliInputError.name,
      data: {
        message: expect.stringContaining("cw04-unknown-project"),
      },
    },
  })

  // conflicting --format text --json emits structured TypeError JSON on stdout
  const conflict = runCli(["models", "--format", "text", "--json", "--dir", project.path])
  expect(conflict.exitCode).toBe(1)
  const conflictErr = JSON.parse(conflict.stdout.toString()) as {
    type: string
    error: { name: string; data: { message: string } }
  }
  expect(conflictErr).toMatchObject({
    type: "error",
    error: {
      name: "TypeError",
      data: {
        message: expect.stringContaining("Conflicting output format flags"),
      },
    },
  })
}, 60_000)
