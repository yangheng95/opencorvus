import { z } from "zod"
import { Message } from "@/session/message"
import { SessionConnectedEvent } from "@/engine/model"
import { rightSidebarConversationExperience } from "@/chat/identity"
import { GlobalChatStartIdentityConflictError } from "@/chat/global-chat-start"
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { Provider, type Provider as ProviderType } from "@/provider/provider"
import { Server } from "@/server/server"
import { RuntimeExecutionSettlement } from "@/runtime/execution-settlement"
import { Session } from "@/session"
import * as PromptParts from "@/session/prompt/parts"
import { SessionEventLog } from "@/session/event-log"
import { Identifier } from "@/id/id"
import { SessionPrompt } from "@/session/prompt"
import { SessionProcessor } from "@/session/processor"
import { withPreparedProcessorStep } from "../fixture/prepared-stream"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { GlobalCreationAllocationTable, ProjectTable } from "@/project/project.sql"
import { Database, eq } from "@/storage/db"
import { EngineService } from "@/task-api"

const model = { providerID: "global-chat-start-test", modelID: "stream-model" }
const laterModelID = "later-session-model"

function providerModel(): ProviderType.Model {
  return {
    id: model.modelID,
    providerID: model.providerID,
    name: "Global Chat Start Stream Test",
    limit: { context: 1_000_000, input: 900_000, output: 4_096 },
    cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
    capabilities: {
      toolcall: true,
      attachment: false,
      reasoning: false,
      temperature: true,
      interleaved: false,
      input: { text: true, image: false, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
    },
    api: { id: model.modelID, url: "https://global-chat-start.test.invalid", npm: "@ai-sdk/anthropic" },
    options: {},
    headers: {},
    status: "active",
    release_date: "2026-08-28",
  } as ProviderType.Model
}

beforeAll(async () => {
  await Config.updateGlobalPatch({
    model: `${model.providerID}/${model.modelID}`,
    provider: {
      [model.providerID]: {
        name: "Global Chat Start Test Provider",
        npm: "@ai-sdk/openai-compatible",
        api: "http://127.0.0.1:9/stream-model",
        models: {
          [model.modelID]: {
            name: "Global Chat Start Test Model",
            tool_call: true,
            modalities: { input: ["text"], output: ["text"] },
            limit: { context: 1_000_000, output: 4_096 },
          },
          [laterModelID]: {
            name: "Later Session Model",
            tool_call: true,
            modalities: { input: ["text"], output: ["text"] },
            limit: { context: 1_000_000, output: 4_096 },
          },
        },
      },
    },
  })
})

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

afterAll(resetMemoryDatabase)

function sessionEventReader(response: Response) {
  if (!response.body) throw new Error("Global Chat Session event stream response has no body")
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffered = ""
  return {
    async next(type: string): Promise<unknown> {
      const deadline = Date.now() + 5_000
      while (Date.now() < deadline) {
        const frames = buffered.split("\n\n")
        buffered = frames.pop() ?? ""
        for (const frame of frames) {
          const data = frame
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n")
          if (!data) continue
          const event = JSON.parse(data)
          if (event.type === type) return event
        }
        const remaining = deadline - Date.now()
        const result = await Promise.race([
          reader.read(),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error(`Timed out waiting for ${type}`)), remaining),
          ),
        ])
        if (result.done) break
        buffered += decoder.decode(result.value, { stream: true })
      }
      throw new Error(`Global Chat Session event stream closed before ${type}`)
    },
    cancel: () => reader.cancel(),
  }
}

describe("global Chat start API", () => {
  test("accepts one visible streamed Chat turn and converges an exact retry", async () => {
    let physicalTurns = 0
    let releaseAssistant!: () => void
    const assistantGate = new Promise<void>((resolve) => {
      releaseAssistant = resolve
    })
    const provider = spyOn(Provider, "getModel").mockResolvedValue(providerModel())
    const persist = PromptParts.persistMaterializedUserMessage
    const bothWakeRequests = Promise.withResolvers<void>()
    const firstAssistantStarted = Promise.withResolvers<void>()
    let wakeRequests = 0
    using beforeCommit = spyOn(PromptParts, "persistMaterializedUserMessage").mockImplementation(async (...args) => {
      const { info } = args[0]
      if (info.extra?.wake_reason?.source !== "api.chat") return persist(...args)
      const firstWake = ++wakeRequests === 1
      if (!firstWake) bothWakeRequests.resolve()
      await bothWakeRequests.promise
      // Both requests saw the Message missing. The first assistant now
      // makes that accepted input immutable before the peer starts its write.
      if (!firstWake) await firstAssistantStarted.promise
      return persist(...args)
    })
    const create = SessionProcessor.create
    const processor = spyOn(SessionProcessor, "create").mockImplementation(input => {
      const assistant = input.assistantMessage
      const withWrites = Session.processorWrites(input.sessionID, input.promptGenerationOwner ?? input.abort)
      return {
        ...create(input),
        process: withPreparedProcessorStep(async () => {
          physicalTurns += 1
          firstAssistantStarted.resolve()
          await assistantGate
          await withWrites(() => Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: assistant.sessionID,
            messageID: assistant.id,
            type: "text",
            text: "global Chat streamed reply",
          }))
          assistant.finish = "stop"
          assistant.time.completed = Date.now()
          await withWrites(() => Session.updateMessage(assistant))
          return "stop"
        }),
      }
    })
    try {
      const body = {
        requestID: "global-chat-start-contract-1",
        text: "Start one canonical global Chat",
        attachments: [
          {
            data: "TQ==",
            filename: "brief.txt",
            mime: "text/plain",
          },
        ],
      }
      const send = async (value: typeof body) => {
        const response = await Server.App().request("/global/chat/start", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(value),
        })
        if (response.status !== 202) {
          bothWakeRequests.resolve()
          firstAssistantStarted.resolve()
        }
        return response
      }

      const [firstResponse, concurrentResponse] = await Promise.all([
        send(body),
        send({ ...body, attachments: [{ ...body.attachments[0], data: "TQ" }] }),
      ])
      const first = (await firstResponse.json()) as {
        requestID: string
        session: Session.Info
        messageID: string
      }
      const concurrent = (await concurrentResponse.json()) as typeof first
      expect(firstResponse.status, JSON.stringify(first)).toBe(202)
      expect(concurrentResponse.status, JSON.stringify(concurrent)).toBe(202)
      const streamResponse = await Server.App().request(
        `/session/${encodeURIComponent(first.session.id)}/events?directory=${encodeURIComponent(first.session.directory)}`,
      )
      const events = sessionEventReader(streamResponse)
      const connected = SessionConnectedEvent.parse(await events.next("session.connected"))
      const liveAssistantPartPromise = (async () => {
        while (true) {
          const event = z.object({ payload: z.object({ part: Message.VisiblePart }) }).parse(await events.next("message.part.updated"))
          if (
            event.payload.part.messageID !== first.messageID &&
            event.payload.part.type === "text" &&
            event.payload.part.text === "global Chat streamed reply"
          ) {
            return event.payload.part
          }
        }
      })()
      releaseAssistant()
      const liveAssistantPart = await liveAssistantPartPromise
      await SessionPrompt.waitForFinish(first.session.id, first.session.directory)
      await events.cancel()
      const messages = await Session.messages({ sessionID: first.session.id })
      const ledgerResponse = await Server.App().request("/work-ledger")
      const ledger = (await ledgerResponse.json()) as {
        rows: Array<{ kind: string; sessionID?: string }>
      }
      const visibleChat = ledger.rows.find((row) => row.kind === "chat" && row.sessionID === first.session.id)
      const retryResponse = await send({
        ...body,
        attachments: [{ ...body.attachments[0], data: "TQ" }],
      })
      const retry = (await retryResponse.json()) as typeof first
      // A replay can return before the detached wake acquires a Prompt owner.
      using settlement = RuntimeExecutionSettlement.acquireSettlementGate()
      await settlement.waitForIdle(["session_wake_loop"], 10_000)
      const promotionParent = path.join(process.env.OPENCORVUS_TEST_PROCESS_ROOT!, "promoted-global-chat")
      await mkdir(promotionParent, { recursive: true })
      const promotionResponse = await Server.App().request(
        `/project/current/promote-anonymous?directory=${encodeURIComponent(first.session.directory)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ destinationParent: promotionParent, name: "saved-chat" }),
        },
      )
      const promotion = (await promotionResponse.json()) as { directory: string }
      expect(promotionResponse.status, JSON.stringify(promotion)).toBe(200)
      const promotedRetryResponse = await send(body)
      const promotedRetry = (await promotedRetryResponse.json()) as typeof first
      const currentDefaults = spyOn(Config, "getGlobal").mockRejectedValue(
        new Error("current Global Chat defaults are no longer resolvable"),
      )
      const invalidDefaultRetryResponse = await send(body)
      const invalidDefaultRetry = (await invalidDefaultRetryResponse.json()) as typeof first
      const invalidDefaultConflictResponse = await send({
        ...body,
        text: "Changed payload while the current model default is invalid",
      })
      currentDefaults.mockRestore()

      const wakeReceipts = SessionEventLog.list(first.session.id, { kinds: ["session_control"] })
        .filter((event) => event.payload.control_kind === "wake_reason")
      expect(wakeReceipts.map((event) => event.payload.action)).toEqual(["consumed"])

      expect({
        status: firstResponse.status,
        concurrentStatus: concurrentResponse.status,
        concurrentSessionID: concurrent.session.id,
        concurrentMessageID: concurrent.messageID,
        retryStatus: retryResponse.status,
        requestID: first.requestID,
        sessionID: first.session.id,
        messageID: first.messageID,
        experience: rightSidebarConversationExperience(first.session),
        connectedSessionID: connected.payload.sessionID,
        connectedMessageIDs: connected.payload.conversationSnapshot.transcript.map((message) => message.info.id),
        liveAssistantSessionID: liveAssistantPart.sessionID,
        liveAssistantMessageID: liveAssistantPart.messageID,
        liveAssistantText: liveAssistantPart.text,
        roles: messages.map((message) => message.info.role),
        texts: messages.flatMap((message) =>
          message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])),
        ),
        files: messages.flatMap((message) =>
          message.parts.flatMap((part) =>
            part.type === "file" ? [{ filename: part.filename, mime: part.mime, url: part.url }] : [],
          ),
        ),
        ledgerStatus: ledgerResponse.status,
        visibleChat: visibleChat && { kind: visibleChat.kind, sessionID: visibleChat.sessionID },
        retryRequestID: retry.requestID,
        retrySessionID: retry.session.id,
        retryMessageID: retry.messageID,
        promotedRetryStatus: promotedRetryResponse.status,
        promotedDirectory: promotedRetry.session.directory,
        promotedRetrySessionID: promotedRetry.session.id,
        promotedRetryMessageID: promotedRetry.messageID,
        invalidDefaultRetryStatus: invalidDefaultRetryResponse.status,
        invalidDefaultRetrySessionID: invalidDefaultRetry.session.id,
        invalidDefaultConflictStatus: invalidDefaultConflictResponse.status,
        invalidDefaultConflictName: GlobalChatStartIdentityConflictError.Schema.parse(await invalidDefaultConflictResponse.json()).name,
        physicalTurns,
      }).toEqual({
        status: 202,
        concurrentStatus: 202,
        concurrentSessionID: first.session.id,
        concurrentMessageID: first.messageID,
        retryStatus: 202,
        requestID: body.requestID,
        sessionID: expect.stringMatching(/^ses_/),
        messageID: expect.stringMatching(/^msg_/),
        experience: "chat",
        connectedSessionID: first.session.id,
        connectedMessageIDs: expect.arrayContaining([first.messageID]),
        liveAssistantSessionID: first.session.id,
        liveAssistantMessageID: messages.find((message) => message.info.role === "assistant")!.info.id,
        liveAssistantText: "global Chat streamed reply",
        roles: ["user", "assistant"],
        texts: [body.text, "global Chat streamed reply"],
        files: [
          {
            filename: body.attachments[0].filename,
            mime: body.attachments[0].mime,
            url: expect.stringMatching(/^\/attachment\//),
          },
        ],
        ledgerStatus: 200,
        visibleChat: { kind: "chat", sessionID: first.session.id },
        retryRequestID: first.requestID,
        retrySessionID: first.session.id,
        retryMessageID: first.messageID,
        promotedRetryStatus: 202,
        promotedDirectory: promotion.directory,
        promotedRetrySessionID: first.session.id,
        promotedRetryMessageID: first.messageID,
        invalidDefaultRetryStatus: 202,
        invalidDefaultRetrySessionID: first.session.id,
        invalidDefaultConflictStatus: 409,
        invalidDefaultConflictName: "GlobalChatStartIdentityConflictError",
        physicalTurns: 1,
      })

      const conflictResponse = await send({ ...body, text: "Changed payload under the same request identity" })
      expect({ status: conflictResponse.status, body: await conflictResponse.json() }).toMatchObject({
        status: 409,
        body: {
          name: "GlobalChatStartIdentityConflictError",
          data: { requestID: body.requestID, sessionID: first.session.id },
        },
      })
      await Instance.provide({
        directory: promotion.directory,
        fn: () =>
          Session.mergeConfigOverlayInProject({
            sessionID: first.session.id,
            projectID: first.session.projectID,
            patch: { model: `${model.providerID}/${laterModelID}` },
          }),
      })
      await settlement.waitForIdle(["session_wake_loop"], 10_000)
      expect(await EngineService.deleteSession(first.session.id, { projectID: first.session.projectID })).toEqual({
        ok: true,
        status: "tombstoned",
        sessionID: first.session.id,
        sessionHistoryRetained: true,
        authorizationAuditRetained: true,
        retainedProjectMemoryEntries: 1,
        residue: [],
      })
      const deletedReplay = await send(body)
      expect({ status: deletedReplay.status, body: await deletedReplay.json() }).toMatchObject({
        status: 410,
        body: {
          name: "GlobalCreationAcceptedTargetUnavailableError",
          data: { requestID: body.requestID, projectID: first.session.projectID, targetID: first.session.id },
        },
      })
      await Instance.disposeAll()
      Database.transaction((db) => db.delete(ProjectTable).where(eq(ProjectTable.id, first.session.projectID)).run())
    } finally {
      releaseAssistant()
      processor.mockRestore()
      provider.mockRestore()
    }
  }, 60_000)

  test("maps a request-derived Message occurrence already owned by another Session to a typed conflict", async () => {
    const requestID = "global-chat-start-foreign-message-claim"
    const messageID = Identifier.deterministic("message", `global.chat.start.v1\0${requestID}\0message`)
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const foreign = await Session.create({
          kind: "assistant",
          title: "Foreign Message occurrence owner",
        })
        await Session.updateMessage({
          id: messageID,
          sessionID: foreign.id,
          role: "user",
          author: "user",
          time: { created: Date.now() },
          agent: "chat",
          model,
        })
      },
    })

    const response = await Server.App().request("/global/chat/start", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestID, text: "Do not join a foreign Message occurrence" }),
    })

    expect({ status: response.status, body: await response.json() }).toMatchObject({
      status: 409,
      body: {
        name: "GlobalChatStartIdentityConflictError",
        data: { requestID },
      },
    })
  })

  test("maps an empty inline attachment MIME to the declared request validation error", async () => {
    const response = await Server.App().request("/global/chat/start", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        requestID: "global-chat-start-invalid-inline-mime",
        text: "Validate the initial attachment before allocating the Chat",
        attachments: [{ data: Buffer.from("invalid MIME", "utf8").toString("base64"), mime: "" }],
      }),
    })

    expect({ status: response.status, body: await response.json() }).toMatchObject({
      status: 400,
      body: {
        success: false,
        error: [
          { code: "too_small", path: ["attachments", 0, "mime"] },
          { code: "custom", path: ["attachments", 0, "mime"], message: "Invalid attachment media type: " },
        ],
      },
    })
  })

  test("rejects an unavailable explicit model before reserving a Global Chat allocation or Project", async () => {
    const facts = () =>
      Database.use((db) => ({
        allocations: db.select().from(GlobalCreationAllocationTable).all(),
        projects: db.select().from(ProjectTable).all(),
      }))
    const before = facts()
    const response = await Server.App().request("/global/chat/start", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        requestID: "global-chat-start-unavailable-model",
        text: "Validate this model before publishing a carrying Project",
        model: "missing-provider/missing-model",
      }),
    })
    expect({ status: response.status, body: await response.json() }).toMatchObject({
      status: 400,
      body: {
        name: "ProviderModelNotFoundError",
        data: { providerID: "missing-provider", modelID: "missing-model" },
      },
    })
    expect(facts()).toEqual(before)
  })
})
