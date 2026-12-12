import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Provider, type Provider as ProviderType } from "@/provider/provider"
import { Session } from "@/session"
import { SessionInbox } from "@/session/inbox"
import { SessionInboxRunner } from "@/session/inbox-runner"
import { SessionLoop } from "@/session/loop"
import { SessionProcessor } from "@/session/processor"
import { withPreparedProcessorStep } from "../fixture/prepared-stream"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { goalContinuationFrontier } from "@/continuous-goal/controller"
import { resolveGoalOwner } from "@/continuous-goal/store"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

const testModel = { providerID: "test", modelID: "session-inbox-mock" }

function mockProviderModel(): ProviderType.Model {
  return {
    id: testModel.modelID,
    providerID: testModel.providerID,
    name: "Session Inbox Test Model",
    limit: { context: 200_000, input: 180_000, output: 4_096 },
    cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
    capabilities: {
      toolcall: true,
      attachment: true,
      reasoning: false,
      temperature: true,
      interleaved: false,
      input: { text: true, image: true, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
    },
    api: { id: testModel.modelID, url: "https://session-inbox.test.invalid", npm: "@ai-sdk/anthropic" },
    options: {},
    headers: {},
    status: "active",
    release_date: "2026-12-11",
  } as ProviderType.Model
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("SessionInbox durable reducer and operations", () => {
  test("enforces requestID idempotency, edit/reorder/remove/clear, one-send-one-turn claiming, and dead-owner recovery", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Inbox reducer contract" })

        const first = SessionInbox.enqueue({
          sessionID: session.id,
          requestID: "req-first",
          lane: "next_turn",
          parts: [{ type: "text", text: "First follow-up" }],
        })
        expect(first.deduplicated).toBe(false)
        expect(first.position).toBe(0)

        // Exact replay is deduplicated.
        const replay = SessionInbox.enqueue({
          sessionID: session.id,
          requestID: "req-first",
          lane: "next_turn",
          parts: [{ type: "text", text: "First follow-up" }],
        })
        expect(replay.deduplicated).toBe(true)
        expect(replay.item.id).toBe(first.item.id)

        // Conflicting body for the same requestID raises typed conflict error.
        expect(() =>
          SessionInbox.enqueue({
            sessionID: session.id,
            requestID: "req-first",
            lane: "next_turn",
            parts: [{ type: "text", text: "Different text" }],
          }),
        ).toThrow(SessionInbox.RequestConflictError)

        const second = SessionInbox.enqueue({
          sessionID: session.id,
          requestID: "req-second",
          lane: "next_turn",
          parts: [{ type: "text", text: "Second follow-up" }],
        })
        const withAttachment = SessionInbox.enqueue({
          sessionID: session.id,
          requestID: "req-attach",
          lane: "next_turn",
          parts: [
            { type: "text", text: "With attachment" },
            { type: "file", url: "data:text/plain;base64,aGVsbG8=", mime: "text/plain", filename: "note.txt" },
          ],
        })
        expect(withAttachment.item.editable).toBe(false)
        expect(withAttachment.item.attachmentCount).toBe(1)

        // Non-text items reject inline edit cleanly.
        expect(() =>
          SessionInbox.edit({ sessionID: session.id, itemID: withAttachment.item.id, text: "nope" }),
        ).toThrow(SessionInbox.EditUnsupportedError)

        // Edit text-only item and reorder second before first.
        const edited = SessionInbox.edit({ sessionID: session.id, itemID: second.item.id, text: "Second edited" })
        expect(edited.item.textPreview).toBe("Second edited")
        const moved = SessionInbox.move({ sessionID: session.id, itemID: second.item.id, toIndex: 0 })
        expect(moved.view.nextTurn.map((item) => item.id)).toEqual([
          second.item.id,
          first.item.id,
          withAttachment.item.id,
        ])

        // Remove attachment item.
        const afterRemove = SessionInbox.remove({ sessionID: session.id, itemID: withAttachment.item.id })
        expect(afterRemove.view.nextTurn.map((item) => item.id)).toEqual([second.item.id, first.item.id])

        // Continuous goal frontier defers while human inbox items are pending.
        const goalOwner = resolveGoalOwner({ kind: "chat", id: session.id })
        expect(goalContinuationFrontier(goalOwner)).toBeUndefined()

        // One-send-one-turn: claim('next_turn') claims ONLY head item (`second`), leaving `first` queued!
        const steer = SessionInbox.enqueue({
          sessionID: session.id,
          lane: "next_step",
          parts: [{ type: "text", text: "Mid-turn steer" }],
        })
        const claimed = SessionInbox.claim({
          sessionID: session.id,
          target: "next_turn",
          ownerGeneration: "gen-dead-owner",
        })
        expect(claimed?.claim.items.map((item) => item.id)).toEqual([steer.item.id, second.item.id])
        expect(claimed?.view.nextTurn.map((item) => item.id)).toEqual([first.item.id])
        expect(claimed?.view.nextStep).toEqual([])

        // Simulate process death before admission: dead-owner recovery restores claimed batch to head of next_turn!
        expect(SessionInbox.recoverDeadOwnerClaim(session.id)).toBe(true)
        const restored = SessionInbox.view(session.id)
        expect(restored.parked).toBe(true)
        expect(restored.nextTurn.map((item) => item.id)).toEqual([steer.item.id, second.item.id, first.item.id])

        // Clear removes all remaining pending items cleanly.
        const cleared = SessionInbox.clear({ sessionID: session.id, reason: "test_clear" })
        expect(cleared.removedCount).toBe(3)
        expect(cleared.view.nextTurn).toEqual([])
        expect(cleared.view.parked).toBe(false)
      },
    })
  })
})

describe("SessionLoop dual-lane execution, mid-turn steer, and Stop parking", () => {
  test("delivers mid-turn next_step steer before turn end, enforces one-send-one-turn, parks on Stop, and resumes explicitly", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Dual-lane live loop" })
        const modelSpy = spyOn(Provider, "getModel").mockResolvedValue(mockProviderModel())
        const defaultSpy = spyOn(Provider, "defaultModel").mockResolvedValue(testModel)

        let callCount = 0
        const observedTurns: Array<{ step: number; userText: string; deliveryLane?: string }> = []
        let releaseTurn1!: () => void
        const turn1Gate = new Promise<void>((resolve) => {
          releaseTurn1 = resolve
        })
        let turn1Started!: () => void
        const waitTurn1Started = new Promise<void>((resolve) => {
          turn1Started = resolve
        })

        let releaseTurn3!: () => void
        const turn3Gate = new Promise<void>((resolve) => {
          releaseTurn3 = resolve
        })
        let turn3Started!: () => void
        const waitTurn3Started = new Promise<void>((resolve) => {
          turn3Started = resolve
        })

        const processorSpy = spyOn(SessionProcessor, "create").mockImplementation(((createInput: any) => ({
          message: createInput.assistantMessage,
          process: withPreparedProcessorStep(async (processInput) => {
            callCount += 1
            const messages = await Session.messages({ sessionID: session.id })
            const lastUser = messages.findLast((m) => m.info.role === "user")!
            const text = lastUser.parts
              .filter((p): p is Extract<typeof p, { type: "text" }> => p.type === "text")
              .map((p) => p.text)
              .join("")
            observedTurns.push({
              step: callCount,
              userText: text,
              deliveryLane: lastUser.info.role === "user" ? lastUser.info.deliveryLane : undefined,
            })

            if (callCount === 1) {
              turn1Started()
              await turn1Gate
            }
            if (callCount === 4) {
              turn3Started()
              await new Promise<void>((resolve, reject) => {
                if (processInput.abort.aborted) {
                  reject(processInput.abort.reason)
                  return
                }
                const onAbort = () => reject(processInput.abort.reason)
                processInput.abort.addEventListener("abort", onAbort, { once: true })
                turn3Gate.then(() => {
                  processInput.abort.removeEventListener("abort", onAbort)
                  resolve()
                })
              })
            }

            const now = Date.now()
            await Session.updatePart({
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: createInput.assistantMessage.id,
              type: "text",
              text: `reply-${callCount}:${text}`,
            })
            createInput.assistantMessage.finish = "stop"
            createInput.assistantMessage.time.completed = now
            await Session.updateMessage(createInput.assistantMessage)
            return "stop" as const
          }),
        })) as any)

        try {
          // 1. Enqueue Turn 1 into idle Session -> starts draining immediately.
          SessionInboxRunner.enqueueAndWake({
            sessionID: session.id,
            directory: session.directory,
            lane: "next_turn",
            model: testModel,
            parts: [{ type: "text", text: "Turn 1 prompt" }],
          })
          await waitTurn1Started

          // 2. While Turn 1 is active: enqueue Turn 2 (next_turn) AND a mid-turn steer (next_step).
          SessionInboxRunner.enqueueAndWake({
            sessionID: session.id,
            directory: session.directory,
            lane: "next_turn",
            model: testModel,
            parts: [{ type: "text", text: "Turn 2 follow-up" }],
          })
          SessionInboxRunner.enqueueAndWake({
            sessionID: session.id,
            directory: session.directory,
            lane: "next_step",
            model: testModel,
            parts: [{ type: "text", text: "Mid-turn correction" }],
          })

          // Release Turn 1 -> mid-turn steer MUST run as step 2 BEFORE Turn 2 follow-up runs as step 3!
          releaseTurn1()
          await SessionInboxRunner.waitForDrainForTest(session.id)

          expect(observedTurns).toEqual([
            { step: 1, userText: "Turn 1 prompt", deliveryLane: "next_turn" },
            { step: 2, userText: "Mid-turn correction", deliveryLane: "next_step" },
            { step: 3, userText: "Turn 2 follow-up", deliveryLane: "next_turn" },
          ])
          expect(SessionInbox.hasPending(session.id)).toBe(false)

          // 3. Now start Turn 3, enqueue Turn 4 behind it, then click Stop (keepInbox=true).
          SessionInboxRunner.enqueueAndWake({
            sessionID: session.id,
            directory: session.directory,
            lane: "next_turn",
            model: testModel,
            parts: [{ type: "text", text: "Turn 3 will abort" }],
          })
          await waitTurn3Started

          const turn4 = SessionInboxRunner.enqueueAndWake({
            sessionID: session.id,
            directory: session.directory,
            lane: "next_turn",
            model: testModel,
            parts: [{ type: "text", text: "Turn 4 parked after stop" }],
          })

          const abortResult = await SessionInboxRunner.abortSession({
            session,
            origin: createExecutionCancellationOrigin({
              actor: "user",
              source: "session.abort",
              surface: "session",
              reason: "operator stop",
              targetSessionID: session.id,
            }),
          })
          await SessionInboxRunner.waitForDrainForTest(session.id)
          releaseTurn3()

          // Turn 4 MUST remain parked (NOT auto-executed!) until user explicitly resumes or sends now.
          expect(abortResult.view.parked).toBe(true)
          expect(abortResult.view.nextTurn.map((item) => item.id)).toEqual([turn4.item.id])
          expect(observedTurns).toHaveLength(4)
          expect(SessionPromptOwner.activeExecution(session.id)).toBeUndefined()

          // 4. Explicitly resume parked queue -> Turn 4 runs and completes cleanly!
          const resumed = SessionInboxRunner.resumeParked({ sessionID: session.id, directory: session.directory })
          expect(resumed.resumed).toBe(true)
          await SessionInboxRunner.waitForDrainForTest(session.id)

          expect(observedTurns.at(-1)).toEqual({
            step: 5,
            userText: "Turn 4 parked after stop",
            deliveryLane: "next_turn",
          })
          expect(SessionInbox.view(session.id).nextTurn).toEqual([])
          expect(SessionInbox.view(session.id).parked).toBe(false)
        } finally {
          releaseTurn1()
          releaseTurn3()
          modelSpy.mockRestore()
          defaultSpy.mockRestore()
          processorSpy.mockRestore()
        }
      },
    })
  }, 30_000)
})
