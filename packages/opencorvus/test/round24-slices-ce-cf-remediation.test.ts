import { describe, expect, test } from "bun:test"
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js"
import { tmpdir } from "./fixture/fixture"
import { Server } from "@/server/server"
import { Instance } from "@/project/instance"
import { Database, eq } from "@/storage/db"
import { Identifier } from "@/id/id"
import { Config } from "@/config/config"
import { AutomationTable } from "@/scheduler/automation.sql"
import { AutomationService } from "@/scheduler/automation-service"
import { ensureScheduledAutomationFireFrontierInTransaction } from "@/scheduler/automation-fire-frontier"
import { ProviderInUseByAutomationError } from "@/config/automation-model-dependencies"
import { Session } from "@/session"
import { MessageStore } from "@/session/message-store"
import { Bus } from "@/bus"
import { Question } from "@/question"
import { hasUndecidedStandaloneQuestionWait } from "@/question/publication"
import { recoverStartedTaskExecutions } from "@/engine/host-recovery"
import { terminalizeRecoveredIncompleteAssistant } from "@/session/interrupted-assistant-recovery"
import { collectMcpResourceTemplatePages } from "@/mcp/pagination"
import { commitConnectionCapabilityInventory, emptyInventory } from "@/mcp/inventory"
import { catalogResourceBindings } from "@/mcp/catalog-bindings"
import type { McpConnection } from "@/mcp/contracts"
import { extractTitle } from "@/quicknote/text-processor"
import { Memory } from "@/memory"
import { formatSettledAssistantExcerpt } from "@/engine/mailbox"
import { markdownPreviewText } from "@opencorvus-ai/util/markdown-preview"

async function jsonRequest(directory: string | undefined, method: string, route: string, body?: unknown) {
  const headers: Record<string, string> = {}
  if (directory) headers["x-opencorvus-directory"] = directory
  if (body !== undefined) headers["content-type"] = "application/json"
  return Server.App().request(route, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

async function seedStandaloneQuestionSession(title: string) {
  const session = await Session.create({ kind: "assistant", title })
  const userID = Identifier.ascending("message")
  await Session.updateMessage({
    id: userID,
    sessionID: session.id,
    role: "user",
    author: "user",
    time: { created: Date.now() },
    agent: "default",
    model: { providerID: "mock", modelID: "mock-model" },
  })
  const assistantID = Identifier.ascending("message")
  const now = Date.now()
  await Session.updateMessage({
    id: assistantID,
    sessionID: session.id,
    role: "assistant",
    author: "work",
    parentID: userID,
    acceptedInputMessageIDs: [userID],
    time: { created: now },
    agent: "work",
    modelID: "mock-model",
    providerID: "mock",
    path: { cwd: session.directory, root: session.directory },
    cost: 0,
    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  })
  const callID = `call_${crypto.randomUUID().slice(0, 8)}`
  await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID: session.id,
    messageID: assistantID,
    type: "tool",
    callID,
    tool: "question",
    state: {
      status: "running",
      input: {
        questions: [
          {
            header: "Decision",
            question: "Proceed with release?",
            options: [
              { value: "yes", label: "Yes", description: "Ship now" },
              { value: "no", label: "No", description: "Hold" },
            ],
          },
        ],
      },
      time: { start: now },
    },
  })
  const request = Question.Request.parse({
    id: Identifier.ascending("question"),
    sessionID: session.id,
    timeCreated: now,
    tool: { messageID: assistantID, callID },
    questions: [
      {
        header: "Decision",
        question: "Proceed with release?",
        options: [
          { value: "yes", label: "Yes", description: "Ship now" },
          { value: "no", label: "No", description: "Hold" },
        ],
      },
    ],
  })
  Database.immediateTransaction(() => {
    Bus.publishOwnedInTransaction(Question.Event.Asked, request)
  })
  return { session, assistantID, callID, request }
}

describe("Round 24 Slices CE & CF backend remediation contracts", () => {
  test("CE-01 & CE-03: OpenAPI schemas declare ProviderInUseByAutomationError on config PATCHes and SessionDeletionFenceError on session mutation routes", async () => {
    const openapi = await Server.openapi()
    const paths = openapi.paths as Record<string, Record<string, { responses?: Record<string, unknown> }>>

    // CE-01: PATCH /global/config and PATCH /config declare 409 ProviderInUseByAutomationError
    expect(JSON.stringify(paths["/global/config"]?.patch?.responses?.["409"])).toContain("ProviderInUseByAutomationError")
    expect(JSON.stringify(paths["/config"]?.patch?.responses?.["409"])).toContain("ProviderInUseByAutomationError")

    // CE-03: Session mutation routes guarded by session deletion fence declare 409 SessionDeletionFenceError
    const fencedRoutes: Array<[string, "patch" | "post"]> = [
      ["/session/{sessionID}", "patch"],
      ["/session/{sessionID}/config", "patch"],
      ["/session/{sessionID}/fork", "post"],
      ["/session/{sessionID}/rewind", "post"],
      ["/session/{sessionID}/message", "post"],
      ["/session/{sessionID}/shell", "post"],
      ["/session/{sessionID}/command", "post"],
      ["/session/{sessionID}/summarize", "post"],
    ]
    for (const [route, method] of fencedRoutes) {
      expect(JSON.stringify(paths[route]?.[method]?.responses?.["409"])).toContain("SessionDeletionFenceError")
    }
  })

  test("CE-01: PATCH /global/config and PATCH /config reject disabling or removing a provider/model bound by an active Scheduled Automation with 409 ProviderInUseByAutomationError", async () => {
    await using project = await tmpdir({ git: true })
    const providerID = `ce01prov_${crypto.randomUUID().slice(0, 8)}`
    const modelID = "ce01-model"
    const automationID = Identifier.ascending("automation")
    let globalAdded = false

    const providerConfig = {
      name: "CE-01 Test Provider",
      npm: "@ai-sdk/openai-compatible",
      options: { baseURL: "http://127.0.0.1:9/v1", apiKey: "test-key" },
      models: {
        [modelID]: { name: "CE-01 Model" },
      },
    }

    try {
      // Seed custom provider in global config
      const addGlobal = await jsonRequest(undefined, "PATCH", "/global/config", {
        provider: { [providerID]: providerConfig },
      })
      expect(addGlobal.status).toBe(200)
      globalAdded = true

      // Seed active global Scheduled Automation bound to providerID/modelID
      const now = Date.now()
      Database.immediateTransaction((db) => {
        const row = {
          id: automationID,
          definition_id: automationID,
          revision: 1,
          project_id: null,
          session_id: null,
          name: "CE-01 Active Schedule",
          kind: "recurring" as const,
          scope: "global" as const,
          status: "active" as const,
          prompt: "Reply ok",
          recurrence: "DTSTART:20301230T000000Z\nRRULE:FREQ=DAILY",
          agent: "default",
          model_provider_id: providerID,
          model_id: modelID,
          reasoning_effort: null,
          execution_mode: "worktree" as const,
          time_created: now,
          time_updated: now,
        }
        db.insert(AutomationTable).values(row).run()
        const inserted = db.select().from(AutomationTable).where(eq(AutomationTable.id, automationID)).get()!
        ensureScheduledAutomationFireFrontierInTransaction(db, inserted, Date.UTC(2030, 11, 30, 0, 0, 0), now)
      })

      // 1. PATCH /global/config disabling provider must return 409 ProviderInUseByAutomationError
      const disableGlobal = await jsonRequest(undefined, "PATCH", "/global/config", {
        disabled_providers: [providerID],
      })
      expect(disableGlobal.status).toBe(409)
      expect(await disableGlobal.json()).toMatchObject({
        name: ProviderInUseByAutomationError.name,
        data: { providerID, scope: "global", automationIDs: [automationID] },
      })

      // 2. PATCH /global/config deleting provider via null merge-patch must return 409
      const deleteGlobal = await jsonRequest(undefined, "PATCH", "/global/config", {
        provider: { [providerID]: null },
      })
      expect(deleteGlobal.status).toBe(409)
      expect(await deleteGlobal.json()).toMatchObject({
        name: ProviderInUseByAutomationError.name,
        data: { providerID, scope: "global", automationIDs: [automationID] },
      })

      // 3. PATCH /global/config deleting only the bound model must return 409
      const deleteModel = await jsonRequest(undefined, "PATCH", "/global/config", {
        provider: { [providerID]: { models: { [modelID]: null } } },
      })
      expect(deleteModel.status).toBe(409)
      expect(await deleteModel.json()).toMatchObject({
        name: ProviderInUseByAutomationError.name,
        data: { providerID, scope: "global", automationIDs: [automationID] },
      })

      // 4. Project-scoped automation blocked by PATCH /config disabling the provider
      const projectAutoID = Identifier.ascending("automation")
      const projectInfo = await Instance.provide({
        directory: project.path,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "CE-01 Project Auto Session" })
          return { projectID: Instance.project.id, sessionID: session.id }
        },
      })
      Database.immediateTransaction((db) => {
        const row = {
          id: projectAutoID,
          definition_id: projectAutoID,
          revision: 1,
          project_id: projectInfo.projectID,
          session_id: projectInfo.sessionID,
          name: "CE-01 Session Schedule",
          kind: "recurring" as const,
          scope: "session" as const,
          status: "active" as const,
          prompt: "Reply ok",
          recurrence: "DTSTART:20301230T000000Z\nRRULE:FREQ=DAILY",
          agent: "default",
          model_provider_id: providerID,
          model_id: modelID,
          reasoning_effort: null,
          execution_mode: "worktree" as const,
          time_created: now,
          time_updated: now,
        }
        db.insert(AutomationTable).values(row).run()
        const inserted = db.select().from(AutomationTable).where(eq(AutomationTable.id, projectAutoID)).get()!
        ensureScheduledAutomationFireFrontierInTransaction(db, inserted, Date.UTC(2030, 11, 30, 0, 0, 0), now)
      })
      try {
        const disableProject = await jsonRequest(project.path, "PATCH", "/config", {
          disabled_providers: [providerID],
        })
        expect(disableProject.status).toBe(409)
        expect(await disableProject.json()).toMatchObject({
          name: ProviderInUseByAutomationError.name,
          data: { providerID, scope: "project", automationIDs: [projectAutoID] },
        })
      } finally {
        await AutomationService.remove(projectAutoID, projectAutoID)
      }
    } finally {
      try {
        AutomationService.remove(automationID, automationID)
      } catch {}
      if (globalAdded) {
        await jsonRequest(undefined, "PATCH", "/global/config", {
          provider: { [providerID]: null },
        }).catch(() => undefined)
        await Config.getGlobal().catch(() => undefined)
      }
    }
  }, 60_000)

  test("CE-02: Standalone pending question survives cold crash recovery, accepts reply/reject via HTTP, and explicit cancellation still abandons with 410", async () => {
    await using project = await tmpdir({ git: true })
    const seeded = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const replyCase = await seedStandaloneQuestionSession("CE-02 Reply Survival")
        const rejectCase = await seedStandaloneQuestionSession("CE-02 Reject Survival")
        const cancelCase = await seedStandaloneQuestionSession("CE-02 Explicit Cancel")
        return { replyCase, rejectCase, cancelCase }
      },
    })

    // Simulate process restart + cold recovery
    await Instance.disposeAll()
    const report = await recoverStartedTaskExecutions({ scopeProjectWorktree: project.path })
    expect(report.failures).toEqual([])

    // Pending questions survive in GET /question
    const listRes = await jsonRequest(project.path, "GET", "/question")
    expect(listRes.status).toBe(200)
    const listed = (await listRes.json()) as Array<{ id: string }>
    expect(listed.map((q) => q.id)).toContain(seeded.replyCase.request.id)
    expect(listed.map((q) => q.id)).toContain(seeded.rejectCase.request.id)

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        expect(hasUndecidedStandaloneQuestionWait({ sessionID: seeded.replyCase.session.id })).toBe(true)
      },
    })

    // Reply settles the persisted ToolPart with formatted answers and completes the assistant message
    const replyRes = await jsonRequest(project.path, "POST", `/question/${seeded.replyCase.request.id}/reply`, {
      answers: [["yes"]],
    })
    expect(replyRes.status).toBe(200)

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        expect(hasUndecidedStandaloneQuestionWait({ sessionID: seeded.replyCase.session.id })).toBe(false)
        const msg = await MessageStore.get({
          sessionID: seeded.replyCase.session.id,
          messageID: seeded.replyCase.assistantID,
        })
        expect(msg.info.role === "assistant" && msg.info.time.completed).toEqual(expect.any(Number))
        expect(msg.parts).toMatchObject([
          {
            type: "tool",
            tool: "question",
            callID: seeded.replyCase.callID,
            state: {
              status: "completed",
              title: "Asked 1 question",
              output: 'User answered:\n"Proceed with release?" -> Yes [yes]',
              metadata: { status: "answered", answers: [["yes"]] },
            },
          },
        ])
      },
    })

    // Reject settles the second recovered ToolPart cleanly
    const rejectRes = await jsonRequest(project.path, "POST", `/question/${seeded.rejectCase.request.id}/reject`, {})
    expect(rejectRes.status).toBe(200)

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const msg = await MessageStore.get({
          sessionID: seeded.rejectCase.session.id,
          messageID: seeded.rejectCase.assistantID,
        })
        expect(msg.parts).toMatchObject([
          {
            type: "tool",
            tool: "question",
            state: {
              status: "completed",
              metadata: { status: "rejected", answers: null },
            },
          },
        ])

        // Explicit cancellation still fails the ToolPart and abandons the question
        await terminalizeRecoveredIncompleteAssistant(
          seeded.cancelCase.session.id,
          undefined,
          undefined,
          undefined,
          { cancelled: { reason: "User stopped session" } },
        )
      },
    })

    const abandonedReply = await jsonRequest(project.path, "POST", `/question/${seeded.cancelCase.request.id}/reply`, {
      answers: [["yes"]],
    })
    expect(abandonedReply.status).toBe(410)
    expect(await abandonedReply.json()).toMatchObject({
      name: "QuestionRequestAbandonedError",
      data: { requestID: seeded.cancelCase.request.id, origin: "infrastructure" },
    })
  }, 60_000)

  test("CE-04: MCP resource templates are paginated, gracefully skip MethodNotFound, update inventory_revision, and surface in capability_search", async () => {
    // 1. Paginated collection sorts deterministically by uriTemplate
    let pagesRead = 0
    const templates = await collectMcpResourceTemplatePages(
      {
        async listResourceTemplates(params) {
          pagesRead += 1
          if (!params?.cursor) {
            return {
              resourceTemplates: [
                {
                  uriTemplate: "memo://z/{id}",
                  name: "Z Memo Template",
                  description: "Fetch Z memo by id",
                  mimeType: "text/plain",
                },
              ],
              nextCursor: "page-2",
            }
          }
          return {
            resourceTemplates: [
              {
                uriTemplate: "memo://a/{slug}",
                name: "A Memo Template",
                description: "Fetch A memo by slug",
                mimeType: "text/markdown",
              },
            ],
          }
        },
      },
      5_000,
    )
    expect(pagesRead).toBe(2)
    expect(templates.map((t) => t.uriTemplate)).toEqual(["memo://a/{slug}", "memo://z/{id}"])

    // 2. MethodNotFound (-32601) gracefully yields empty list
    const unsupported = await collectMcpResourceTemplatePages(
      {
        async listResourceTemplates() {
          throw new McpError(ErrorCode.MethodNotFound, "resources/templates/list not implemented")
        },
      },
      5_000,
    )
    expect(unsupported).toEqual([])

    // 3. Snapshot commit tracks resource templates in inventory_revision and catalog publication exposes them
    const fakeConnection = {
      capabilitySnapshot: emptyInventory,
      listChangeGeneration: 0,
    } as unknown as McpConnection
    const committed = commitConnectionCapabilityInventory(
      fakeConnection,
      { snapshot: emptyInventory, generation: 0 },
      {
        toolDefinitions: [],
        promptDefinitions: [],
        resourceDefinitions: [],
        resourceTemplateDefinitions: templates,
      },
    )
    expect(committed).toBeDefined()
    expect(committed!.inventory_revision).not.toBe(emptyInventory.inventory_revision)
    expect(committed!.resource_template_definitions).toEqual(templates)

    const resourceBindings = catalogResourceBindings("memo_srv", committed!)
    expect(resourceBindings).toHaveLength(2)
    const templateBinding = resourceBindings.find((item) => item.uriTemplate === "memo://a/{slug}")
    expect(templateBinding).toBeDefined()
    expect(templateBinding).toMatchObject({
      server_id: "memo_srv",
      capability_name: "A Memo Template",
      uriTemplate: "memo://a/{slug}",
      description: "Fetch A memo by slug",
    })
  })

  test("CE-05: Remote MCP 401 auth failure and 500 server failure preserve distinct httpStatus and failureCategory on status and 502 error", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === "/auth-fail") {
          return new Response(JSON.stringify({ error: "invalid_token" }), {
            status: 401,
            headers: { "content-type": "application/json" },
          })
        }
        return new Response(JSON.stringify({ error: "upstream_exploded" }), {
          status: 500,
          headers: { "content-type": "application/json" },
        })
      },
    })

    await using project = await tmpdir({ git: true })
    try {
      const addAuth = await jsonRequest(project.path, "POST", "/mcp", {
        name: "ce05_auth",
        config: {
          type: "remote",
          transport: "streamable-http",
          url: `http://127.0.0.1:${server.port}/auth-fail`,
          oauth: false,
          timeout: 3_000,
        },
      })
      const addAuthBody = await addAuth.json()
      expect(addAuth.status, JSON.stringify(addAuthBody)).toBe(200)
      const authStatuses = addAuthBody as Record<string, { status: string; error?: string; httpStatus?: number; failureCategory?: string }>
      expect(authStatuses.ce05_auth).toMatchObject({
        status: "failed",
        httpStatus: 401,
        failureCategory: "auth",
      })

      const connectAuth = await jsonRequest(project.path, "POST", "/mcp/connect", { name: "ce05_auth" })
      expect(connectAuth.status).toBe(502)
      expect(await connectAuth.json()).toMatchObject({
        name: "MCPConnectionFailedError",
        data: {
          mcpName: "ce05_auth",
          httpStatus: 401,
          failureCategory: "auth",
        },
      })

      const addServer = await jsonRequest(project.path, "POST", "/mcp", {
        name: "ce05_server",
        config: {
          type: "remote",
          transport: "streamable-http",
          url: `http://127.0.0.1:${server.port}/server-fail`,
          oauth: false,
          timeout: 3_000,
        },
      })
      expect(addServer.status).toBe(200)
      const serverStatuses = (await addServer.json()) as Record<string, { status: string; error?: string; httpStatus?: number; failureCategory?: string }>
      expect(serverStatuses.ce05_server).toMatchObject({
        status: "failed",
        httpStatus: 500,
        failureCategory: "server",
      })

      const connectServer = await jsonRequest(project.path, "POST", "/mcp/connect", { name: "ce05_server" })
      expect(connectServer.status).toBe(502)
      expect(await connectServer.json()).toMatchObject({
        name: "MCPConnectionFailedError",
        data: {
          mcpName: "ce05_server",
          httpStatus: 500,
          failureCategory: "server",
        },
      })
    } finally {
      server.stop(true)
    }
  }, 30_000)

  test("CE-06: QuickNote extractTitle preserves combining grapheme clusters within the 15-code-point ceiling", () => {
    expect(extractTitle("12345678901234e\u0301suffix")).toBe("12345678901234")
    expect(extractTitle("1234567890123e\u0301suffix")).toBe("1234567890123e\u0301")
    expect(extractTitle("12345678901234🙂suffix")).toBe("12345678901234🙂")
  })

  test("CE-07: Project Memory search matches symbol/emoji and NFC-equivalent queries consistently with Global User Memory and QuickNote", async () => {
    await using project = await tmpdir({ git: true })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectId = Instance.project.id
        Memory.writeFile({
          projectId,
          title: "Emoji & Unicode Note",
          kind: "fact",
          source: "user",
          content: "Pinned celebration marker 🙂 and Cafe\u0301 checklist.",
        })

        const emojiHits = Memory.search({ projectId, query: "🙂" })
        expect(emojiHits.length).toBeGreaterThanOrEqual(1)
        expect(emojiHits[0]!.content).toContain("🙂")

        const nfcHits = Memory.search({ projectId, query: "Café" })
        expect(nfcHits.length).toBeGreaterThanOrEqual(1)
        expect(nfcHits[0]!.content).toContain("Cafe\u0301")
      },
    })
  })

  test("CF-03: Mailbox task.settled assistant excerpt strips GFM tables, code fences, and math delimiters before whitespace collapsing", () => {
    const markdown = [
      "| Region | Revenue |",
      "| --- | --- |",
      "| APAC | $12M |",
      "",
      "$$E = mc^2$$",
      "",
      "```ts",
      "const status = 'ready'",
      "```",
    ].join("\n")

    const preview = markdownPreviewText(markdown)
    expect(preview).toContain("Region · Revenue")
    expect(preview).toContain("APAC · $12M")
    expect(preview).toContain("E = mc^2")
    expect(preview).toContain("const status = 'ready'")

    const excerpt = formatSettledAssistantExcerpt([{ type: "text", text: markdown }])
    expect(excerpt).toBeDefined()
    expect(excerpt!).toContain("Region · Revenue")
    expect(excerpt!).toContain("APAC · $12M")
    expect(excerpt!).toContain("E = mc^2")
    expect(excerpt!).toContain("const status = 'ready'")
  })
})
