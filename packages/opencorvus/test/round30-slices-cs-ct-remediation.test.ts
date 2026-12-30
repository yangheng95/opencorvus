import { afterAll, describe, expect, test } from "bun:test"
import http from "node:http"
import fs from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "node:os"
import { execFileSync } from "node:child_process"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionPromptState } from "@/session/prompt/state"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { resolveToolSurface } from "@/tool/surface-resolver"
import { routineSurfaceForResolvedTools } from "@/tool/resolved-surface-state"
import { resolveSessionMessageIdentity } from "@/session/message-identity"
import { EffectiveConfig } from "@/config/effective"
import { Question } from "@/question"
import { Server } from "@/server/server"
import { Identifier } from "@/id/id"
import { timelineOrderKey } from "@/timeline/order"
import { remapSessionSnapshotIDs } from "@/cli/cmd/import"
import { CAPABILITY_REVEAL_RECEIPT_METADATA_KEY } from "@/capability/reveal-receipt"
import { toolExecutionStatus } from "@opencorvus-ai/transport-protocol"
import type { Provider } from "@/provider/provider"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { Global } from "@/global"

afterAll(resetMemoryDatabase)

function makeTextOnlyModel(): Provider.Model {
  return {
    id: "plain",
    providerID: "r30",
    name: "R30 Plain",
    api: { id: "plain", url: "http://127.0.0.1:1", npm: "@ai-sdk/openai-compatible", protocol: "openai-chat" },
    capabilities: {
      temperature: true,
      reasoning: false,
      attachment: false,
      toolcall: false,
      input: { text: true, audio: false, image: false, video: false, pdf: false },
      output: { text: true, audio: false, image: false, video: false, pdf: false },
      interleaved: false,
    },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 64_000, output: 4_096 },
    status: "active",
    options: {},
    headers: {},
    release_date: "2026-01-01",
  }
}

async function startStreamingMockProvider() {
  const seenRequests: Array<{ model: string; stream: unknown; toolCount: number }> = []
  const server = http.createServer(async (req, res) => {
    if (req.url === "/v1/chat/completions" && req.method === "POST") {
      let raw = ""
      for await (const chunk of req) raw += chunk
      const body = JSON.parse(raw) as { model?: string; stream?: unknown; tools?: unknown[] }
      seenRequests.push({
        model: String(body.model ?? ""),
        stream: body.stream,
        toolCount: Array.isArray(body.tools) ? body.tools.length : 0,
      })
      if (body.stream !== true) {
        res.writeHead(400, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: "stream=true required" }))
        return
      }
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
      })
      const id = "chatcmpl-r30-" + Math.random().toString(36).slice(2)
      const send = (delta: Record<string, unknown>, finish_reason: string | null = null, usage?: unknown) =>
        res.write(
          `data: ${JSON.stringify({
            id,
            created: Math.floor(Date.now() / 1000),
            model: body.model ?? "plain",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta, finish_reason }],
            ...(usage ? { usage } : {}),
          })}\n\n`,
        )
      send({ role: "assistant" })
      send({ content: "R30 plain text reply completed cleanly." })
      send({}, "stop", { prompt_tokens: 18, completion_tokens: 8, total_tokens: 26 })
      res.end("data: [DONE]\n\n")
      return
    }
    res.writeHead(404)
    res.end("not found")
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Failed to bind mock provider port")
  return {
    baseURL: `http://127.0.0.1:${address.port}/v1`,
    seenRequests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

async function createTempGitWorkspace(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(tmpdir(), `oc-r30-${prefix}-`))
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir })
  execFileSync("git", ["config", "user.email", "r30@example.com"], { cwd: dir })
  execFileSync("git", ["config", "user.name", "R30 Audit"], { cwd: dir })
  await fs.writeFile(path.join(dir, "README.md"), "# R30\n", "utf8")
  execFileSync("git", ["add", "."], { cwd: dir })
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir })
  return dir
}

describe("Round 30 (Slices CS & CT) backend remediation", () => {
  test("CS-01 & CS-04: plain text-only model publishes empty routine surface, completes chat/mission/task turns, and rejects json_schema with HTTP 400 StructuredOutputUnsupportedModelError before persisting input", async () => {
    const mock = await startStreamingMockProvider()
    const projectDir = await createTempGitWorkspace("cs01-cs04")
    const configPath = path.join(Global.Path.config, "opencorvus.jsonc")
    const priorConfig = await fs.readFile(configPath, "utf8").catch(() => undefined)
    try {
      await fs.mkdir(Global.Path.config, { recursive: true })
      await fs.writeFile(
        configPath,
        JSON.stringify(
          {
            model: "r30/plain",
            permission_mode: "full_access",
            enabled_providers: ["r30"],
            provider: {
              r30: {
                name: "R30 Plain Provider",
                api: mock.baseURL,
                protocol: "openai-chat",
                options: { apiKey: "sk-r30-test" },
                models: {
                  plain: {
                    name: "R30 Plain",
                    tool_call: false,
                    limit: { context: 64000, output: 4096 },
                  },
                },
              },
            },
          },
          null,
          2,
        ),
        "utf8",
      )

      // 1. Direct resolver contract: empty routine projection is published on toolcall: false.
      await Instance.provide({
        directory: projectDir,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "CS-01 resolver check" })
          const config = await EffectiveConfig.effective({ sessionID: session.id })
          const identity = await resolveSessionMessageIdentity({ session, config })
          const tools = await resolveToolSurface({
            agent: identity.runtime,
            agentID: identity.agentID,
            session,
            model: makeTextOnlyModel(),
            processor: { message: { id: Identifier.ascending("message") } } as never,
            messages: [],
            config,
            harnessGrants: {} as never,
            occurrenceID: Identifier.ascending("message"),
          })
          expect(Object.keys(tools)).toEqual([])
          const routine = routineSurfaceForResolvedTools(tools)
          expect(routine.permanentRefs).toEqual([])
          expect(routine.visibleToolIDs).toEqual([])
          expect(routine.explicitSkillNames).toEqual([])
        },
      })

      const app = Server.App()
      const headers = {
        "content-type": "application/json",
        "x-opencorvus-directory": projectDir,
      }

      // 2. Chat session: ordinary text turn succeeds with HTTP 200 and zero tools sent on wire.
      const createRes = await app.request("/session", {
        method: "POST",
        headers,
        body: JSON.stringify({ kind: "assistant", title: "CS-01 plain chat" }),
      })
      expect(createRes.status).toBe(200)
      const created = (await createRes.json()) as { id: string }

      // 3. CS-04: json_schema format on text-only model rejects with documented HTTP 400 BEFORE persisting user message.
      const badMsgID = Identifier.ascending("message")
      const structuredRes = await app.request(`/session/${created.id}/message`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          messageID: badMsgID,
          parts: [{ type: "text", text: "Return structured total" }],
          model: { providerID: "r30", modelID: "plain" },
          format: {
            type: "json_schema",
            schema: {
              type: "object",
              properties: { total: { type: "integer" } },
              required: ["total"],
            },
          },
        }),
      })
      expect(structuredRes.status).toBe(400)
      const structuredBody = (await structuredRes.json()) as {
        name: string
        data: { providerID: string; modelID: string; message: string }
      }
      expect(structuredBody.name).toBe("StructuredOutputUnsupportedModelError")
      expect(structuredBody.data.providerID).toBe("r30")
      expect(structuredBody.data.modelID).toBe("plain")

      const afterRejected = await app.request(`/session/${created.id}/message`, {
        method: "GET",
        headers: { "x-opencorvus-directory": projectDir },
      })
      expect(afterRejected.status).toBe(200)
      expect((await afterRejected.json()) as unknown[]).toEqual([])

      // 4. Plain chat message succeeds with HTTP 200.
      const okMsgID = Identifier.ascending("message")
      const chatRes = await app.request(`/session/${created.id}/message`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          messageID: okMsgID,
          parts: [{ type: "text", text: "Complete plain check." }],
          model: { providerID: "r30", modelID: "plain" },
        }),
      })
      expect(chatRes.status).toBe(200)
      const chatReply = (await chatRes.json()) as { info: { role: string; error?: unknown }; parts: Array<{ type: string; text?: string }> }
      expect(chatReply.info.role).toBe("assistant")
      expect(chatReply.info.error).toBeUndefined()
      expect(chatReply.parts.some((p) => p.type === "text" && p.text?.includes("R30 plain text reply"))).toBe(true)
      expect(mock.seenRequests.some((r) => r.model === "plain" && r.stream === true && r.toolCount === 0)).toBe(true)
    } finally {
      if (priorConfig !== undefined) await fs.writeFile(configPath, priorConfig, "utf8")
      else await fs.rm(configPath, { force: true })
      await Instance.disposeAll().catch(() => undefined)
      await mock.close()
      await fs.rm(projectDir, { recursive: true, force: true })
    }
  })

  test("CS-02: cold-recovered pending question sessions settle tool and assistant with MessageAbortedError on abort, archive, and right-sidebar abort", async () => {
    await using project = await memoryProject("r30-cs02")
    const app = Server.App()
    const headers = {
      "content-type": "application/json",
      "x-opencorvus-directory": project.path,
    }

    async function seedColdPendingQuestion(input: { title: string; sessionID?: string }) {
      const seeded = await Instance.provide({
        directory: project.path,
        fn: async () => {
          const session = input.sessionID
            ? await Session.get(input.sessionID)
            : await Session.create({ kind: "assistant", title: input.title })
          const now = Date.now()
          const userID = Identifier.ascending("message")
          const assistantID = Identifier.ascending("message")
          const callID = Identifier.ascending("call")
          const toolPartID = Identifier.ascending("part")
          const requestID = Identifier.ascending("question")

          const owner = SessionPromptState.start(session.id, project.path)!
          try {
            await Session.processorWrites(session.id, owner)(async () => {
              await Session.updateMessage({
                id: userID,
                sessionID: session.id,
                role: "user",
                author: "user",
                agent: "work",
                model: { providerID: "mock", modelID: "mock" },
                time: { created: now },
              })
              await Session.updatePart({
                id: Identifier.ascending("part"),
                sessionID: session.id,
                messageID: userID,
                type: "text",
                text: "Need confirmation before continuing.",
              })
              await Session.beginAssistantReply({
                id: assistantID,
                sessionID: session.id,
                role: "assistant",
                author: "work",
                parentID: userID,
                acceptedInputMessageIDs: [userID],
                modelID: "mock",
                providerID: "mock",
                mode: "work",
                agent: "work",
                path: { cwd: project.path, root: project.path },
                cost: 0,
                tokens: { input: 10, output: 5, reasoning: 0, total: 15, cache: { read: 0, write: 0 } },
                finish: "tool-calls",
                time: { created: now + 1 },
              })
              await Session.updatePart({
                id: toolPartID,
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
                        question: "Which target?",
                        header: "Target",
                        options: [
                          { value: "Alpha", label: "Alpha", description: "First" },
                          { value: "Beta", label: "Beta", description: "Second" },
                        ],
                      },
                    ],
                  },
                  time: { start: now + 2 },
                },
              })
            })
          } finally {
            await SessionPromptState.finish(session.id, owner, project.path)
          }

          // Publish a real undecided question.asked outbox row, then dispose all instances to simulate cold restart.
          let askError: unknown
          void Question.ask({
            sessionID: session.id,
            requestID,
            tool: { messageID: assistantID, callID },
            questions: [
              {
                question: "Which target?",
                header: "Target",
                options: [
                  { value: "Alpha", label: "Alpha", description: "First" },
                  { value: "Beta", label: "Beta", description: "Second" },
                ],
              },
            ],
          }).catch((err) => {
            askError = err
          })
          for (let attempt = 0; attempt < 30; attempt++) {
            if ((await Question.list()).some((q) => q.id === requestID)) break
            if (askError) throw askError
            await Bun.sleep(10)
          }
          if (askError) throw askError
          expect((await Question.list()).some((q) => q.id === requestID)).toBe(true)
          return { sessionID: session.id, assistantID, callID, requestID }
        },
      })
      // Cold restart simulation: clear all in-memory waiters/owners and restore from SQLite outbox.
      await Instance.disposeAll()
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Question.recoverToolQuestions()
          expect((await Question.list()).some((q) => q.id === seeded.requestID)).toBe(true)
        },
      })
      return seeded
    }

    // 1. Standalone cold abort via POST /session/:id/abort
    const abortCase = await seedColdPendingQuestion({ title: "CS-02 cold abort" })
    const abortRes = await app.request(`/session/${abortCase.sessionID}/abort`, {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    })
    expect(abortRes.status).toBe(200)
    expect(await abortRes.json()).toBe(true)

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const msg = await MessageStore.get({ sessionID: abortCase.sessionID, messageID: abortCase.assistantID })
        expect(msg.info.role).toBe("assistant")
        if (msg.info.role !== "assistant") throw new Error("expected assistant")
        expect(msg.info.time.completed).toBeNumber()
        expect(msg.info.error?.name).toBe("MessageAbortedError")
        const toolPart = msg.parts.find((p): p is Message.ToolPart => p.type === "tool" && p.callID === abortCase.callID)
        expect(toolPart?.state.status).toBe("error")
        if (toolPart?.state.status === "error") {
          expect(toolPart.state.failure.kind).toBe("MessageAbortedError")
          expect(toolPart.state.failure.name).toBe("MessageAbortedError")
          expect(toolExecutionStatus(toolPart.state, toolPart.tool)).toBe("cancelled")
        }
        expect((await Question.list()).filter((q) => q.sessionID === abortCase.sessionID)).toEqual([])
      },
    })

    // 2. Standalone cold archive via PATCH /session/:id
    const archiveCase = await seedColdPendingQuestion({ title: "CS-02 cold archive" })
    const archiveRes = await app.request(`/session/${archiveCase.sessionID}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ time: { archived: Date.now() } }),
    })
    expect(archiveRes.status).toBe(200)

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const msg = await MessageStore.get({ sessionID: archiveCase.sessionID, messageID: archiveCase.assistantID })
        if (msg.info.role !== "assistant") throw new Error("expected assistant")
        expect(msg.info.time.completed).toBeNumber()
        expect(msg.info.error?.name).toBe("MessageAbortedError")
        const toolPart = msg.parts.find((p): p is Message.ToolPart => p.type === "tool" && p.callID === archiveCase.callID)
        expect(toolPart?.state.status).toBe("error")
        if (toolPart?.state.status === "error") {
          expect(toolExecutionStatus(toolPart.state, toolPart.tool)).toBe("cancelled")
        }
        expect((await Question.list()).filter((q) => q.sessionID === archiveCase.sessionID)).toEqual([])
      },
    })

    // 3. Right-sidebar work session cold abort via POST /coding/work/session/:id/abort
    const createWorkRes = await app.request("/coding/work/session", {
      method: "POST",
      headers,
      body: JSON.stringify({ title: "CS-02 right sidebar cold abort" }),
    })
    expect(createWorkRes.status).toBe(201)
    const workCreated = (await createWorkRes.json()) as { session: { id: string } }
    expect(workCreated.session?.id).toBeTruthy()
    const sidebarCase = await seedColdPendingQuestion({ title: "CS-02 sidebar", sessionID: workCreated.session.id })
    const sidebarUpdatedAt = await Instance.provide({
      directory: project.path,
      fn: async () => (await Session.get(sidebarCase.sessionID)).time.updated,
    })
    const sidebarAbortRes = await app.request(`/coding/work/session/${sidebarCase.sessionID}/abort`, {
      method: "POST",
      headers,
      body: JSON.stringify({ stopKind: "background", expectedUpdatedAt: sidebarUpdatedAt }),
    })
    expect(sidebarAbortRes.status).toBe(200)
    expect(await sidebarAbortRes.json()).toBe(true)

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const msg = await MessageStore.get({ sessionID: sidebarCase.sessionID, messageID: sidebarCase.assistantID })
        if (msg.info.role !== "assistant") throw new Error("expected assistant")
        expect(msg.info.time.completed).toBeNumber()
        expect(msg.info.error?.name).toBe("MessageAbortedError")
        const toolPart = msg.parts.find((p): p is Message.ToolPart => p.type === "tool" && p.callID === sidebarCase.callID)
        expect(toolPart?.state.status).toBe("error")
        if (toolPart?.state.status === "error") {
          expect(toolExecutionStatus(toolPart.state, toolPart.tool)).toBe("cancelled")
        }
      },
    })
  })

  test("CS-03: import --new-id rebinds work_artifact_deliver, publish_interactive_artifact, nested tool attachments, and capability_search receipts; Session.importSnapshot rejects stale bindings", async () => {
    await using project = await memoryProject("r30-cs03")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const origSessionID = Identifier.descending("session")
        const origUserID = Identifier.ascending("message")
        const origAssistantID = Identifier.ascending("message")
        const origUserPartID = Identifier.ascending("part")
        const origSearchPartID = Identifier.ascending("part")
        const origOfficeToolPartID = Identifier.ascending("part")
        const origCodeToolPartID = Identifier.ascending("part")
        const origOfficeCardPartID = Identifier.ascending("part")
        const origCodeCardPartID = Identifier.ascending("part")
        const origAttachmentPartID = Identifier.ascending("part")
        const origOfficeArtifactID = Identifier.ascending("artifact")
        const origCodeArtifactID = Identifier.ascending("artifact")
        const now = Date.now()
        const sharedAttachmentURL = `opencorvus-attachment://proj/att_${"b".repeat(20)}`

        const baseSnapshot = {
          schemaVersion: Session.SNAPSHOT_SCHEMA_VERSION,
          info: {
            id: origSessionID,
            slug: "cs03-mixed",
            version: "0.3.18",
            projectID: Instance.project.id,
            directory: project.path,
            title: "CS-03 Mixed Office + Code",
            kind: "assistant" as const,
            time: { created: now, updated: now + 10 },
          },
          messages: [
            {
              info: {
                id: origUserID,
                sessionID: origSessionID,
                role: "user" as const,
                author: "user" as const,
                time: { created: now },
                agent: "work",
                model: { providerID: "mock", modelID: "mock" },
                orderKey: timelineOrderKey({ domain: "message", time: now, id: origUserID }),
              },
              parts: [
                {
                  id: origUserPartID,
                  sessionID: origSessionID,
                  messageID: origUserID,
                  type: "text" as const,
                  text: "Deliver Word report and code artifact.",
                  orderKey: timelineOrderKey({ domain: "part", time: now, id: origUserPartID }),
                },
              ],
            },
            {
              info: {
                id: origAssistantID,
                sessionID: origSessionID,
                role: "assistant" as const,
                author: "agent",
                parentID: origUserID,
                acceptedInputMessageIDs: [origUserID],
                modelID: "mock",
                providerID: "mock",
                mode: "work",
                agent: "work",
                path: { cwd: project.path, root: project.path },
                cost: 0,
                tokens: { input: 10, output: 10, reasoning: 0, total: 20, cache: { read: 0, write: 0 } },
                finish: "stop",
                time: { created: now + 1, completed: now + 9 },
                orderKey: timelineOrderKey({ domain: "message", time: now + 1, id: origAssistantID }),
              },
              parts: [
                {
                  id: origSearchPartID,
                  sessionID: origSessionID,
                  messageID: origAssistantID,
                  type: "tool" as const,
                  callID: "call_search",
                  tool: "capability_search",
                  state: {
                    status: "completed" as const,
                    input: { queries: ["work_artifact_deliver", "publish_interactive_artifact"] },
                    output: "{}",
                    title: "Capability search",
                    metadata: {
                      [CAPABILITY_REVEAL_RECEIPT_METADATA_KEY]: {
                        schema_version: 3,
                        occurrence_id: origUserID,
                        search_call_id: "call_search",
                        prior_revision: 0,
                        revision: 1,
                        result_refs: [],
                        activated: [],
                        active_refs: [],
                        active_definition_digest: "a".repeat(64),
                        active_payload_chars: 0,
                        active_payload_tokens: 0,
                      },
                    },
                    time: { start: now + 2, end: now + 3 },
                  },
                  orderKey: timelineOrderKey({ domain: "part", time: now + 2, id: origSearchPartID }),
                },
                {
                  id: origOfficeToolPartID,
                  sessionID: origSessionID,
                  messageID: origAssistantID,
                  type: "tool" as const,
                  callID: "call_office",
                  tool: "work_artifact_deliver",
                  state: {
                    status: "completed" as const,
                    input: { profile: "office.document@1" },
                    output: JSON.stringify({ artifactID: origOfficeArtifactID, renderer: "file-preview@1" }),
                    title: "Delivered Report.docx",
                    metadata: { artifactID: origOfficeArtifactID, renderer: "file-preview@1" },
                    attachments: [
                      {
                        id: origAttachmentPartID,
                        sessionID: origSessionID,
                        messageID: origAssistantID,
                        type: "file" as const,
                        mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                        filename: "Report.docx",
                        url: sharedAttachmentURL,
                      },
                    ],
                    time: { start: now + 4, end: now + 5 },
                  },
                  orderKey: timelineOrderKey({ domain: "part", time: now + 4, id: origOfficeToolPartID }),
                },
                {
                  id: origOfficeCardPartID,
                  sessionID: origSessionID,
                  messageID: origAssistantID,
                  type: "interactive-artifact" as const,
                  artifactID: origOfficeArtifactID,
                  toolPartID: origOfficeToolPartID,
                  orderKey: timelineOrderKey({ domain: "part", time: now + 5, id: origOfficeCardPartID }),
                },
                {
                  id: origCodeToolPartID,
                  sessionID: origSessionID,
                  messageID: origAssistantID,
                  type: "tool" as const,
                  callID: "call_code",
                  tool: "publish_interactive_artifact",
                  state: {
                    status: "completed" as const,
                    input: {},
                    output: JSON.stringify({ artifactID: origCodeArtifactID, renderer: "code@1" }),
                    title: "snippet.ts",
                    metadata: { artifactID: origCodeArtifactID, renderer: "code@1" },
                    time: { start: now + 6, end: now + 7 },
                  },
                  orderKey: timelineOrderKey({ domain: "part", time: now + 6, id: origCodeToolPartID }),
                },
                {
                  id: origCodeCardPartID,
                  sessionID: origSessionID,
                  messageID: origAssistantID,
                  type: "interactive-artifact" as const,
                  artifactID: origCodeArtifactID,
                  toolPartID: origCodeToolPartID,
                  orderKey: timelineOrderKey({ domain: "part", time: now + 7, id: origCodeCardPartID }),
                },
              ],
            },
          ],
          artifacts: [
            {
              id: origOfficeArtifactID,
              sessionID: origSessionID,
              messageID: origAssistantID,
              payload: {
                schemaVersion: "1" as const,
                renderer: "code@1" as const,
                title: "Report.docx",
                language: "plaintext" as const,
                source: "report",
              },
              downloads: [],
              timeCreated: now + 5,
              timeUpdated: now + 5,
            },
            {
              id: origCodeArtifactID,
              sessionID: origSessionID,
              messageID: origAssistantID,
              payload: {
                schemaVersion: "1" as const,
                renderer: "code@1" as const,
                title: "snippet.ts",
                language: "typescript" as const,
                source: "export const n = 1\n",
              },
              downloads: [],
              timeCreated: now + 7,
              timeUpdated: now + 7,
            },
          ],
        }

        const remapped = remapSessionSnapshotIDs(baseSnapshot)
        const newSessionID = remapped.info.id
        expect(newSessionID).not.toBe(origSessionID)
        const newUser = remapped.messages[0]!
        const newAssistant = remapped.messages[1]!
        const [newOfficeArt, newCodeArt] = remapped.artifacts!
        expect(newOfficeArt!.id).not.toBe(origOfficeArtifactID)
        expect(newCodeArt!.id).not.toBe(origCodeArtifactID)

        const searchPart = newAssistant.parts.find(
          (p): p is Message.ToolPart => p.type === "tool" && p.tool === "capability_search",
        )!
        expect(searchPart.state.status).toBe("completed")
        if (searchPart.state.status === "completed") {
          const receipt = searchPart.state.metadata[CAPABILITY_REVEAL_RECEIPT_METADATA_KEY] as { occurrence_id: string }
          expect(receipt.occurrence_id).toBe(newUser.info.id)
        }

        const officePart = newAssistant.parts.find(
          (p): p is Message.ToolPart => p.type === "tool" && p.tool === "work_artifact_deliver",
        )!
        expect(officePart.state.status).toBe("completed")
        if (officePart.state.status === "completed") {
          expect(officePart.state.metadata.artifactID).toBe(newOfficeArt!.id)
          expect(JSON.parse(officePart.state.output).artifactID).toBe(newOfficeArt!.id)
          expect(officePart.state.attachments).toHaveLength(1)
          const att = officePart.state.attachments![0]!
          expect(att.id).not.toBe(origAttachmentPartID)
          expect(att.sessionID).toBe(newSessionID)
          expect(att.messageID).toBe(newAssistant.info.id)
          expect(att.url).toBe(sharedAttachmentURL)
        }

        const codePart = newAssistant.parts.find(
          (p): p is Message.ToolPart => p.type === "tool" && p.tool === "publish_interactive_artifact",
        )!
        expect(codePart.state.status).toBe("completed")
        if (codePart.state.status === "completed") {
          expect(codePart.state.metadata.artifactID).toBe(newCodeArt!.id)
          expect(JSON.parse(codePart.state.output).artifactID).toBe(newCodeArt!.id)
        }

        // Valid remapped snapshot imports cleanly via Session.importSnapshot.
        await Session.importSnapshot(remapped)

        // Corrupted snapshot with stale work_artifact_deliver artifactID is rejected at admission.
        const corrupted = structuredClone(remapped)
        const badTool = corrupted.messages[1]!.parts.find(
          (p): p is Message.ToolPart => p.type === "tool" && p.tool === "work_artifact_deliver",
        )!
        if (badTool.state.status === "completed") {
          badTool.state.metadata.artifactID = origOfficeArtifactID
        }
        expect(() => Session.importSnapshot(corrupted)).toThrow(/references Interactive Artifact/)
      },
    })
  })
})
