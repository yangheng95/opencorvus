import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { Hono } from "hono"
import { Identifier } from "@/id/id"
import { ProjectMemory } from "@/memory/project-memory"
import { Instance } from "@/project/instance"
import { Provider, type Provider as ProviderType } from "@/provider/provider"
import { ensureSessionProtocolBridge } from "@/protocol/session-mirror"
import { ProtocolStore } from "@/protocol/store"
import { serverErrorResponse } from "@/server/error-handler"
import { SessionRoutes } from "@/server/routes/session"
import { Session } from "@/session"
import { SessionInbox } from "@/session/inbox"
import { SessionInboxRunner } from "@/session/inbox-runner"
import { SessionProcessor } from "@/session/processor"
import { withPreparedProcessorStep } from "../fixture/prepared-stream"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

const testModel = { providerID: "test", modelID: "inbox-http-mock" }

function mockProviderModel(): ProviderType.Model {
  return {
    id: testModel.modelID,
    providerID: testModel.providerID,
    name: "Inbox HTTP Test Model",
    limit: { context: 200_000, input: 180_000, output: 4_096 },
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
    api: { id: testModel.modelID, url: "https://inbox-http.test.invalid", npm: "@ai-sdk/anthropic" },
    options: {},
    headers: {},
    status: "active",
    release_date: "2026-12-11",
  } as ProviderType.Model
}

function createApp() {
  const app = new Hono()
  app.onError((error, c) => serverErrorResponse(error, c))
  app.route("/session", SessionRoutes())
  return app
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Session inbox HTTP and SSE routes", () => {
  test("supports enqueue, idempotency, edit, move, remove, clear, parked send_now, and live session.inbox.updated protocol events", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        ensureSessionProtocolBridge()
        const session = await Session.create({ kind: "assistant", title: "Inbox HTTP contract" })
        const app = createApp()

        const mirrorEvents: Array<{ type: string; revision?: number }> = []
        const stopMirror = ProtocolStore.subscribeEvents(
          (event) => {
            if (event.sessionID === session.id && event.type === "session.inbox.updated") {
              mirrorEvents.push({ type: event.type, revision: (event.payload as any)?.view?.revision })
            }
          },
          { aggregate: "session", types: ["session.inbox.updated"] },
        )

        try {
          // 1. Empty GET /inbox
          const initialRes = await app.request(`/session/${session.id}/inbox`)
          expect(initialRes.status).toBe(200)
          expect(await initialRes.json()).toMatchObject({
            sessionID: session.id,
            revision: 0,
            nextTurn: [],
            nextStep: [],
            parked: false,
            capabilities: { enqueue: true, edit: true, remove: true, reorder: true },
          })

          // 2. Non-waking enqueue (`wakeup: false`) lets us test edit/move/remove/steer-conflict deterministically while idle.
          const enq1 = await app.request(`/session/${session.id}/inbox`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              requestID: "http-req-1",
              lane: "next_turn",
              wakeup: false,
              model: testModel,
              parts: [{ type: "text", text: "Queued item A" }],
            }),
          })
          expect(enq1.status).toBe(200)
          const body1 = (await enq1.json()) as any
          expect(body1.accepted).toBe(true)
          expect(body1.deduplicated).toBe(false)
          expect(body1.view.parked).toBe(true)

          // Idempotent replay
          const enq1Replay = await app.request(`/session/${session.id}/inbox`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              requestID: "http-req-1",
              lane: "next_turn",
              wakeup: false,
              model: testModel,
              parts: [{ type: "text", text: "Queued item A" }],
            }),
          })
          expect(enq1Replay.status).toBe(200)
          expect(((await enq1Replay.json()) as any).deduplicated).toBe(true)

          // Conflicting requestID returns 409 SessionInboxRequestConflictError
          const enq1Conflict = await app.request(`/session/${session.id}/inbox`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              requestID: "http-req-1",
              lane: "next_turn",
              wakeup: false,
              model: testModel,
              parts: [{ type: "text", text: "Conflicting body" }],
            }),
          })
          expect(enq1Conflict.status).toBe(409)

          const enq2 = await app.request(`/session/${session.id}/inbox`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              requestID: "http-req-2",
              lane: "next_turn",
              wakeup: false,
              model: testModel,
              parts: [{ type: "text", text: "Queued item B" }],
            }),
          })
          expect(enq2.status).toBe(200)
          const itemA = body1.item.id as string
          const itemB = ((await enq2.json()) as any).item.id as string

          // 3. Edit item B and move it ahead of item A.
          const revisedText = "Queued item B\n(edited)"
          const editRes = await app.request(`/session/${session.id}/inbox/${itemB}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ kind: "edit", text: revisedText }),
          })
          expect(editRes.status).toBe(200)

          const moveRes = await app.request(`/session/${session.id}/inbox/${itemB}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ kind: "move", toIndex: 0 }),
          })
          expect(moveRes.status).toBe(200)
          const movedBody = (await moveRes.json()) as any
          expect(movedBody.view.nextTurn.map((i: any) => i.textPreview)).toEqual([
            "Queued item B (edited)",
            "Queued item A",
          ])

          // 4. Steer while idle returns 409 SessionInboxSteerUnavailableError.
          const steerIdle = await app.request(`/session/${session.id}/inbox/${itemB}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ kind: "steer" }),
          })
          expect(steerIdle.status).toBe(409)

          // 5. Remove item A and verify repeat delete returns 409 SessionInboxItemNotPendingError.
          const rmRes = await app.request(`/session/${session.id}/inbox/${itemA}`, { method: "DELETE" })
          expect(rmRes.status).toBe(200)
          const rmAgain = await app.request(`/session/${session.id}/inbox/${itemA}`, { method: "DELETE" })
          expect(rmAgain.status).toBe(409)

          // 6. Verify send_now dispatches parked item B through a real mocked turn.
          const modelSpy = spyOn(Provider, "getModel").mockResolvedValue(mockProviderModel())
          const defaultSpy = spyOn(Provider, "defaultModel").mockResolvedValue(testModel)
          const processorSpy = spyOn(SessionProcessor, "create").mockImplementation(((createInput: any) => ({
            message: createInput.assistantMessage,
            process: withPreparedProcessorStep(async () => {
              await Session.updatePart({
                id: Identifier.ascending("part"),
                sessionID: session.id,
                messageID: createInput.assistantMessage.id,
                type: "text",
                text: "done-from-send-now",
              })
              createInput.assistantMessage.finish = "stop"
              createInput.assistantMessage.time.completed = Date.now()
              await Session.updateMessage(createInput.assistantMessage)
              return "stop" as const
            }),
          })) as any)

          try {
            const sendNowRes = await app.request(`/session/${session.id}/inbox/${itemB}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ kind: "send_now" }),
            })
            expect(sendNowRes.status).toBe(200)
            await SessionInboxRunner.waitForDrainForTest(session.id)
            const finalView = SessionInbox.view(session.id)
            expect(finalView.nextTurn).toEqual([])
            expect(finalView.parked).toBe(false)
            const transcript = await Session.messages({ sessionID: session.id })
            const admitted = transcript.find((m) => m.info.role === "user")!
            expect(admitted.parts).toMatchObject([{ type: "text", text: revisedText }])
            expect(ProjectMemory.pending(session.projectID)).toMatchObject([
              { occurrenceID: admitted.info.id, surface: "session.inbox", text: revisedText },
            ])
            expect(transcript.some((m) => m.info.role === "assistant" && m.info.finish === "stop")).toBe(true)
          } finally {
            modelSpy.mockRestore()
            defaultSpy.mockRestore()
            processorSpy.mockRestore()
          }

          await stopMirror.drain()
          expect(mirrorEvents.length).toBeGreaterThanOrEqual(4)
        } finally {
          stopMirror()
        }
      },
    })
  }, 30_000)
})
