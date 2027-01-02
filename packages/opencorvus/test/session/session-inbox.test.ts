import { processorWithStep } from "../fixture/processor"
import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { Bus } from "@/bus"
import { Identifier } from "@/id/id"
import { UserInputProvenance } from "@/memory/user-input-provenance"
import { ensureMissionSession } from "@/mission/session"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import { Session, SessionStatus } from "@/session"
import { resolveSessionActivityStatus } from "@/session/lifecycle"
import { SessionInbox } from "@/session/inbox"
import { SessionInboxRunner } from "@/session/inbox-runner"
import { SessionLoop } from "@/session/loop"
import { holdPromptOwner } from "../fixture/session-prompt-owner"
import { MessageStore } from "@/session/message-store"
import { SessionPrompt } from "@/session/prompt"
import { SessionProcessor } from "@/session/processor"
import { SessionInboxEventTable } from "@/session/session.sql"
import { Database, and, eq } from "@/storage/db"
import { withPreparedProcessorStep } from "../fixture/prepared-stream"
import { createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { goalContinuationFrontier } from "@/continuous-goal/controller"
import { resolveGoalOwner } from "@/continuous-goal/store"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

const testModel = { providerID: "test", modelID: "session-inbox-mock" }

function mockProviderModel(): Provider.Model {
  return Provider.Model.parse({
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
    api: { id: testModel.modelID, url: "https://session-inbox.test.invalid", npm: "@ai-sdk/anthropic", protocol: "anthropic-messages" },
    options: {},
    headers: {},
    status: "active",
    release_date: "2026-12-11",
  })
}

type ProcessorCreateInput = Parameters<typeof SessionProcessor.create>[0]

function processorReplyWriter(input: ProcessorCreateInput) {
  const withWrites = Session.processorWrites(input.sessionID, input.promptGenerationOwner ?? input.abort)
  return async (text: string): Promise<void> => {
    const now = Date.now()
    await withWrites(() =>
      Session.updatePart({
        id: Identifier.ascending("part"),
        sessionID: input.sessionID,
        messageID: input.assistantMessage.id,
        type: "text",
        text,
      }),
    )
    input.assistantMessage.finish = "stop"
    input.assistantMessage.time.completed = now
    await withWrites(() => Session.updateMessage(input.assistantMessage))
  }
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("SessionInbox durable reducer and operations", () => {
  test("text edits keep ordered originals through steer replay, claim and owner recovery", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Review diagrams" })
        const image = { type: "file", mime: "image/jpeg", filename: "review.jpg", presentation: "attachment-index" } as const
        const left = { ...image, url: "/attachment/project/left.jpg" }
        const right = { ...image, url: "/attachment/project/right.jpg" }
        const note = { type: "file", url: "data:text/plain;base64,aGVsbG8=", mime: "text/plain", filename: "note.txt" } as const
        const body = { type: "text", text: "First", source: "user", kind: "user_content" } as const
        const input: SessionInbox.EnqueueInput = {
          sessionID, lane: "next_step", requestID: "review-steer",
          parts: [left, body, note, right],
          metadata: UserInputProvenance.create({ surface: "chat", literalText: body.text }),
        }
        const { item } = SessionInbox.enqueue(input)
        const draft = { sessionID, itemID: item.id, expectedText: body.text, text: "  Both\nviews  " }
        const saved = SessionInbox.edit(draft)
        const parts = [left, { ...body, text: draft.text }, note, right]
        expect(saved.item.parts).toEqual(parts)
        // Every process replays edited.parts as the complete saved message.
        const event = SessionInboxEventTable
        const stored = Database.use((db) => db.select().from(event)
          .where(and(eq(event.session_id, sessionID), eq(event.kind, "edited"))).get())
        expect(stored?.payload).toEqual({ itemID: item.id, parts })
        expect(UserInputProvenance.read(saved.item.metadata)).toMatchObject({ literalText: draft.text, surface: "chat" })
        expect(SessionInbox.edit(draft).view.revision).toBe(saved.view.revision)
        expect(() => SessionInbox.edit({ ...draft, text: "Competing draft" })).toThrow(SessionInbox.EditConflictError)
        const replay = SessionInbox.enqueue(input)
        expect(replay.deduplicated).toBe(true)
        expect(replay.item.parts).toEqual(parts)
        {
          using owner = holdPromptOwner(sessionID)
          const batch = SessionInbox.claim({ sessionID, target: "next_step", ownerGeneration: owner.generation })
          expect(batch?.claim.items[0]?.parts).toEqual(parts)
          expect(SessionInbox.enqueue(input)).toMatchObject({
            deduplicated: true, position: -1, item: { id: item.id, parts, timeUpdated: saved.item.timeUpdated },
          })
          expect(() => SessionInbox.edit(draft)).toThrow(SessionInbox.ItemNotPendingError)
        }
        expect(SessionInbox.recoverDeadOwnerClaim(sessionID)).toBe(true)
        expect(SessionInbox.view(sessionID).nextTurn[0]?.parts).toEqual(parts)
      },
    })
  })

  test("file-only messages accept a leading instruction and structured text has an explicit error", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { id: sessionID } = await ensureMissionSession({
          missionID: "document-corrections",
          defaultCwd: project.path,
          productPillar: "code",
          heldExpertSquadIDs: ["base"],
        })
        const file = { type: "file", url: "data:text/plain;base64,aGVsbG8=", mime: "text/plain", filename: "note.txt" } as const
        const { item } = SessionInbox.enqueue({ sessionID, sourceKind: "mission", parts: [file] })
        const text = "Read this"
        const edited = SessionInbox.edit({ sessionID, itemID: item.id, expectedText: "", text })
        expect(edited.item.parts).toEqual([{ type: "text", text }, file])
        const caption = { type: "text", text: "caption" } as const
        for (const parts of [[caption, file, caption], [{ ...caption, kind: "control" as const }, file]]) {
          const { item } = SessionInbox.enqueue({ sessionID, parts })
          expect(() => SessionInbox.edit({ sessionID, itemID: item.id, expectedText: SessionInbox.literalText(parts), text }))
            .toThrow(SessionInbox.EditUnsupportedError)
        }
      },
    })
  })

  test.each(["assistant", "mission"] as const)(
    "%s queue clears text on same-name multi-file entries and rejects clearing text-only entries",
    async (kind) => {
      await using project = await memoryProject(`inbox-clear-text-${kind}`)
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const sessionID =
            kind === "mission"
              ? (await ensureMissionSession({
                  missionID: "dispatch-clear-text", defaultCwd: project.path, productPillar: "work", heldExpertSquadIDs: ["base"],
                })).id
              : (await Session.create({ kind: "assistant", title: "Dispatch clear text" })).id
          const files = [
            { type: "file", mime: "text/csv", url: "/attachment/project/hedi.csv", filename: "配送单.csv", presentation: "attachment-index" },
            { type: "file", mime: "text/csv", url: "/attachment/project/shuguang.csv", filename: "配送单.csv", presentation: "attachment-index" },
          ] as const
          const source = { sessionID, sourceKind: kind === "mission" ? "mission" : "user", agent: kind === "mission" ? "mission" : "chat" } as const
          const { item } = SessionInbox.enqueue({
            ...source, requestID: `same-name-pair-${kind}`, parts: [...files],
            metadata: UserInputProvenance.create({ surface: "session.inbox", literalText: "" }),
          })
          const instruction = "另扣河堤 8 袋"
          expect(SessionInbox.edit({ sessionID, itemID: item.id, expectedText: "", text: instruction }).item.parts)
            .toEqual([{ type: "text", text: instruction }, ...files])
          expect(() => SessionInbox.edit({ sessionID, itemID: item.id, expectedText: "", text: "" }))
            .toThrow(SessionInbox.EditConflictError)

          const cleared = SessionInbox.edit({ sessionID, itemID: item.id, expectedText: instruction, text: "" })
          expect(cleared.item).toMatchObject({ id: item.id, parts: [...files], textPreview: "", editable: true, attachmentCount: 2 })
          expect(UserInputProvenance.read(cleared.item.metadata)).toMatchObject({ surface: "session.inbox", literalText: "" })
          const editedEvents = Database.use((db) => db.select().from(SessionInboxEventTable)
            .where(and(eq(SessionInboxEventTable.session_id, sessionID), eq(SessionInboxEventTable.kind, "edited"))).all())
          expect(editedEvents.at(-1)?.payload).toEqual({ itemID: item.id, parts: [...files] })
          expect(SessionInbox.view(sessionID).nextTurn[0]).toMatchObject({
            id: item.id, parts: [...files], textPreview: "", editable: true, attachmentCount: 2,
          })
          for (const retryText of ["", "  \n\t "]) {
            expect(SessionInbox.edit({ sessionID, itemID: item.id, expectedText: instruction, text: retryText }).view.revision)
              .toBe(cleared.view.revision)
          }

          const literal = "  二班核对\n保留首尾空白  "
          expect(SessionInbox.edit({ sessionID, itemID: item.id, expectedText: "", text: literal }).item.parts)
            .toEqual([{ type: "text", text: literal }, ...files])
          const blankCleared = SessionInbox.edit({ sessionID, itemID: item.id, expectedText: literal, text: " \n\t " })
          expect(blankCleared.item).toMatchObject({ id: item.id, parts: [...files], textPreview: "", editable: true, attachmentCount: 2 })
          expect(SessionInbox.edit({ sessionID, itemID: item.id, expectedText: literal, text: "" }).view.revision)
            .toBe(blankCleared.view.revision)

          const textOnly = SessionInbox.enqueue({ ...source, requestID: `text-only-${kind}`, parts: [{ type: "text", text: "纯文字待发" }] })
          for (const blank of ["", "   "]) {
            expect(() => SessionInbox.edit({ sessionID, itemID: textOnly.item.id, expectedText: "纯文字待发", text: blank }))
              .toThrow(SessionInbox.EditUnsupportedError)
          }
          expect(SessionInbox.view(sessionID).nextTurn.find((entry) => entry.id === textOnly.item.id)?.parts)
            .toEqual([{ type: "text", text: "纯文字待发" }])
        },
      })
    },
  )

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
        expect(withAttachment.item.editable).toBe(true)
        expect(withAttachment.item.attachmentCount).toBe(1)

        const corrected = SessionInbox.edit({
          sessionID: session.id, itemID: withAttachment.item.id, expectedText: "With attachment", text: "Read note",
        })
        expect(corrected.item.parts).toEqual([{ type: "text", text: "Read note" }, withAttachment.item.parts[1]])

        // Edit text-only item and reorder second before first.
        const edited = SessionInbox.edit({
          sessionID: session.id, itemID: second.item.id, expectedText: "Second follow-up", text: "Second edited",
        })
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

        const goalOwner = resolveGoalOwner({ kind: "chat", id: session.id })
        expect(SessionInbox.hasPending([session.id], { includeClaim: true })).toBe(true)

        // A steer left at a new turn boundary needs its own reply.
        const steer = SessionInbox.enqueue({
          sessionID: session.id,
          lane: "next_step",
          parts: [{ type: "text", text: "Mid-turn steer" }],
        })
        {
          using owner = holdPromptOwner(session.id)
          const claimed = SessionInbox.claim({
            sessionID: session.id,
            target: "next_turn",
            ownerGeneration: owner.generation,
          })
          expect(claimed?.claim.items).toMatchObject([{ id: steer.item.id, lane: "next_turn" }])
          expect(claimed?.view.nextTurn.map((item) => item.id)).toEqual([second.item.id, first.item.id])
        }
        expect(SessionInbox.recoverDeadOwnerClaim(session.id)).toBe(true)
        const restored = SessionInbox.view(session.id)
        expect(restored.parked).toBe(true)
        expect(restored.nextTurn.map((item) => item.id)).toEqual([steer.item.id, second.item.id, first.item.id])

        // Clear removes all remaining pending items cleanly.
        const cleared = SessionInbox.clear({ sessionID: session.id, reason: "test_clear" })
        expect(cleared.removedCount).toBe(3)
        expect(cleared.view.nextTurn).toEqual([])
        expect(cleared.view.parked).toBe(false)
        expect(goalContinuationFrontier(goalOwner)).toBe("start")
      },
    })
  })
})

describe("SessionLoop dual-lane execution, mid-turn steer, and Stop parking", () => {
  test.each(["park", "resume", "send_now", "enqueue", "resume_mixed", "send_steer", "send_turn", "move_mixed"])("honors %s while a cancelled inbox owner is releasing", async (action) => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Resume during Stop" })
        const target = { sessionID: session.id, directory: session.directory }
        const started = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        const inputs: string[] = []
        const modelSpy = spyOn(Provider, "getModel").mockResolvedValue(mockProviderModel())
        const processorSpy = spyOn(SessionProcessor, "create").mockImplementation(processorWithStep((input) => {
          const writeReply = processorReplyWriter(input)
          return withPreparedProcessorStep(async ({ abort }) => {
            const messages = await Session.messages({ sessionID: session.id })
            const text = messages.findLast((m) => m.info.role === "user")!.parts.find((p) => p.type === "text")!.text
            inputs.push(text)
            if (inputs.length === 1) {
              started.resolve()
              await release.promise
              abort.throwIfAborted()
            }
            await writeReply(`reply to ${text}`)
            return "stop" as const
          })
        }))
        try {
          const enqueue = (text: string) =>
            SessionInboxRunner.enqueueAndWake({ ...target, model: testModel, parts: [{ type: "text", text }] })
          enqueue("initial")
          const first = enqueue("first")
          await started.promise
          const second = enqueue("second")
          const mixed = ["resume_mixed", "send_steer", "send_turn", "move_mixed"].includes(action)
          const correction = (text: string) => SessionInboxRunner.enqueueAndWake({
            ...target,
            model: testModel,
            requestID: text,
            lane: "next_step",
            parts: [{ type: "text", text }],
          })
          const corrections = mixed ? [correction("B"), correction("C")] : []
          if (action === "move_mixed") {
            const running = SessionInbox.move({
              sessionID: session.id, itemID: second.item.id, toIndex: 0, expectedNeighborID: first.item.id,
            }).view
            expect(running.nextTurn.map((item) => item.textPreview)).toEqual(["second", "first"])
            expect(running.nextStep.map((item) => item.textPreview)).toEqual(["B", "C"])
          }
          const stopping = SessionInboxRunner.abortSession({
            session,
            origin: createExecutionCancellationOrigin({
              actor: "user",
              source: "session.abort",
              surface: "session",
              reason: "Stop",
              targetSessionID: session.id,
            }),
          })
          expect(SessionInbox.view(session.id).parked).toBe(true)
          const order = ["first", "second"]
          const steer: Parameters<typeof SessionInboxRunner.enqueueAndWake>[0] = {
            ...target,
            model: testModel,
            requestID: "during-stop",
            lane: "next_step",
            parts: [{ type: "text", text: "third" }],
          }
          if (mixed) {
            expect(SessionInbox.view(session.id).nextStep.map((item) => item.textPreview)).toEqual(["B", "C"])
            if (action === "move_mixed") {
              const parked = SessionInbox.move({
                sessionID: session.id, itemID: corrections[1]!.item.id, toIndex: 2, expectedNeighborID: second.item.id,
              }).view
              order.splice(0, 2, "B", "second", "C", "first")
              expect(parked.parked).toBe(true)
              expect(parked.nextTurn.map((item) => item.textPreview)).toEqual(order)
              expect(correction("C")).toMatchObject({ deduplicated: true, position: 2, item: { id: corrections[1]!.item.id } })
              expect(SessionInboxRunner.resumeParked(target).resumed).toBe(true)
            } else if (action === "resume_mixed") {
              expect(SessionInboxRunner.resumeParked(target).resumed).toBe(true)
              order.unshift("B", "C")
            } else {
              const itemID = action === "send_steer" ? corrections[1]!.item.id : second.item.id
              expect(SessionInboxRunner.sendNow({ ...target, itemID }).mode).toBe("resumed")
              if (action === "send_steer") order.unshift("C", "B")
              else order.splice(0, 2, "second", "B", "C", "first")
            }
          } else if (action === "resume") {
            expect(SessionInboxRunner.resumeParked(target).resumed).toBe(true)
          } else if (action === "send_now") {
            expect(SessionInboxRunner.sendNow({ ...target, itemID: second.item.id }).mode).toBe("resumed")
            order.reverse()
          } else if (action === "enqueue") {
            expect(SessionInboxRunner.enqueueAndWake(steer)).toMatchObject({
              item: { lane: "next_turn", textPreview: "third" },
              position: 2,
            })
            order.push("third")
          }
          release.resolve()
          await stopping
          await SessionInboxRunner.waitForDrainForTest(session.id)
          if (action === "enqueue") {
            expect(SessionInboxRunner.enqueueAndWake(steer)).toMatchObject({ deduplicated: true, position: -1 })
            expect(() => SessionInboxRunner.enqueueAndWake({ ...steer, lane: "next_turn" }))
              .toThrow(SessionInbox.RequestConflictError)
          }
          if (action === "park") {
            expect(SessionInbox.view(session.id)).toMatchObject({
              parked: true,
              nextTurn: [{ textPreview: "first" }, { textPreview: "second" }],
            })
            SessionInboxRunner.resumeParked(target)
            await SessionInboxRunner.waitForDrainForTest(session.id)
          }
          expect(inputs).toEqual(["initial", ...order])
          const replies = (await Session.messages({ sessionID: session.id }))
            .filter((m) => m.info.role === "assistant" && m.info.finish === "stop")
            .flatMap((m) => m.parts.filter((p) => p.type === "text").map((p) => p.text))
          expect(replies).toEqual(order.map((text) => `reply to ${text}`))
          if (mixed) {
            expect(correction("C")).toMatchObject({ deduplicated: true, position: -1, item: { id: corrections[1]!.item.id } })
          }
        } finally {
          release.resolve()
          modelSpy.mockRestore()
          processorSpy.mockRestore()
        }
      },
    })
  }, 30_000)

  test("edits compare literal item text across moves, independent updates, retries and competing writers", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Inbox edit concurrency" })
        const sessionID = session.id
        const first = SessionInbox.enqueue({ sessionID, parts: [{ type: "text", text: "First" }] })
        const second = SessionInbox.enqueue({
          sessionID,
          parts: [{ type: "text", text: "  A" }, { type: "text", text: "B  " }],
        })
        const draft = { sessionID, itemID: second.item.id, expectedText: "  A\n\nB  ", text: "  A\nB  " }
        SessionInbox.move({ sessionID, itemID: second.item.id, toIndex: 0 })
        SessionInbox.edit({ sessionID, itemID: first.item.id, expectedText: "First", text: "Sibling" })
        const saved = SessionInbox.edit(draft)
        expect(saved.view.nextTurn.map((entry) => SessionInbox.literalText(entry.parts))).toEqual(["  A\nB  ", "Sibling"])
        expect(SessionInbox.edit(draft).view.revision).toBe(saved.view.revision)
        expect(() => SessionInbox.edit({ ...draft, text: "Stale edit" })).toThrow(SessionInbox.EditConflictError)
        const merged = SessionInbox.edit({ ...draft, expectedText: draft.text, text: "  A\nB + C  " })
        expect(merged.view.revision).toBe(saved.view.revision + 1)
        expect(SessionInbox.literalText(merged.item.parts)).toBe("  A\nB + C  ")

        const steer = SessionInbox.enqueue({ sessionID, lane: "next_step", parts: [{ type: "text", text: "Steer" }] })
        const correction = { sessionID, itemID: steer.item.id, expectedText: "Steer", text: "Steer 2" }
        expect(SessionInbox.edit(correction).view.nextStep[0].textPreview).toBe("Steer 2")
        expect(() => SessionInbox.edit({ ...correction, text: "Steer 3" })).toThrow(SessionInbox.EditConflictError)
      },
    })
  })

  test("delivers mid-turn next_step steer before turn end, enforces one-send-one-turn, parks on Stop, and resumes explicitly", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Dual-lane live loop" })
        const modelSpy = spyOn(Provider, "getModel").mockResolvedValue(mockProviderModel())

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

        const processorSpy = spyOn(SessionProcessor, "create").mockImplementation(processorWithStep((createInput) => {
          const writeReply = processorReplyWriter(createInput)
          return withPreparedProcessorStep(async (processInput) => {
            callCount += 1
            const messages = await Session.messages({ sessionID: session.id })
            const lastUser = messages.findLast((m) => m.info.role === "user")!
            const text = lastUser.parts
              .filter((p): p is Extract<typeof p, { type: "text" }> => p.type === "text" && p.kind !== "context")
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

            await writeReply(`reply-${callCount}:${text}`)
            return "stop" as const
          })
        }))

        try {
          // 1. Enqueue Turn 1 into idle Session -> starts draining immediately.
          const firstInput: Parameters<typeof SessionInboxRunner.enqueueAndWake>[0] = {
            sessionID: session.id,
            directory: session.directory,
            requestID: "turn-1",
            lane: "next_turn",
            model: testModel,
            parts: [{ type: "text", text: "Turn 1 prompt" }],
          }
          const first = SessionInboxRunner.enqueueAndWake(firstInput)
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

          const parkedInput: Parameters<typeof SessionInboxRunner.enqueueAndWake>[0] = {
            sessionID: session.id,
            directory: session.directory,
            requestID: "turn-4",
            lane: "next_turn",
            model: testModel,
            parts: [{ type: "text", text: "Turn 4 parked after stop" }],
          }
          const turn4 = SessionInboxRunner.enqueueAndWake(parkedInput)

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
          // Retrying either receipt must preserve the operator's parked queue.
          for (const [input, item, position] of [[firstInput, first.item, -1], [parkedInput, turn4.item, 0]] as const) {
            const receipt = SessionInboxRunner.enqueueAndWake(input)
            expect(receipt).toMatchObject({ deduplicated: true, position, item: { id: item.id } })
            await SessionInboxRunner.waitForDrainForTest(session.id)
            expect(SessionInbox.view(session.id)).toEqual(abortResult.view)
          }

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
          processorSpy.mockRestore()
        }
      },
    })
  }, 30_000)

  test("keeps session activity status active across next_turn inbox handoff and settles to idle when queue drains", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Queued handoff activity continuity" })
        const modelSpy = spyOn(Provider, "getModel").mockResolvedValue(mockProviderModel())

        let callCount = 0
        let releaseTurn1!: () => void
        const turn1Gate = new Promise<void>((resolve) => {
          releaseTurn1 = resolve
        })
        let turn1Started!: () => void
        const waitTurn1Started = new Promise<void>((resolve) => {
          turn1Started = resolve
        })

        const observedOnLifecycleEvents: Array<{ lifecycle: string; activity: string }> = []
        const unsubscribe = Bus.subscribe(SessionStatus.Event.Status, (event) => {
          if (event.properties.sessionID !== session.id) return
          observedOnLifecycleEvents.push({
            lifecycle: event.properties.status.type,
            activity: resolveSessionActivityStatus(session.id),
          })
        })

        const processorSpy = spyOn(SessionProcessor, "create").mockImplementation(processorWithStep((createInput) => {
          const writeReply = processorReplyWriter(createInput)
          return withPreparedProcessorStep(async () => {
            callCount += 1
            if (callCount === 1) {
              turn1Started()
              await turn1Gate
            }
            await writeReply(`handoff-reply-${callCount}`)
            return "stop" as const
          })
        }))

        try {
          SessionInboxRunner.enqueueAndWake({
            sessionID: session.id,
            directory: session.directory,
            lane: "next_turn",
            model: testModel,
            parts: [{ type: "text", text: "Turn 1" }],
          })
          await waitTurn1Started
          expect(resolveSessionActivityStatus(session.id)).toBe("active")

          SessionInboxRunner.enqueueAndWake({
            sessionID: session.id,
            directory: session.directory,
            lane: "next_turn",
            model: testModel,
            parts: [{ type: "text", text: "Turn 2" }],
          })

          releaseTurn1()
          await SessionInboxRunner.waitForDrainForTest(session.id)
          await SessionPrompt.waitForFinish(session.id, session.directory)

          // Ordinary stop-drain publishes the final occurrence's idle status before
          // beginTermination/finish releases durable execution ownership; activity
          // settles to idle and clears steer once owner release completes.
          expect(observedOnLifecycleEvents).toEqual([
            { lifecycle: "streaming", activity: "active" },
            { lifecycle: "idle", activity: "active" },
            { lifecycle: "streaming", activity: "active" },
            { lifecycle: "idle", activity: "active" },
          ])
          expect(resolveSessionActivityStatus(session.id)).toBe("idle")
          expect(SessionInbox.view(session.id)).toMatchObject({
            nextTurn: [],
            nextStep: [],
            parked: false,
            capabilities: { steer: false },
          })
        } finally {
          unsubscribe()
          releaseTurn1()
          modelSpy.mockRestore()
          processorSpy.mockRestore()
        }
      },
    })
  }, 30_000)

  test("delivers a pendingDelivery follow-up message after next_turn handoff while preserving active status", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Pending delivery follow-up" })
        const modelSpy = spyOn(Provider, "getModel").mockResolvedValue(mockProviderModel())

        let callCount = 0
        let releaseTurn1!: () => void
        const turn1Gate = new Promise<void>((resolve) => {
          releaseTurn1 = resolve
        })
        let turn1Started!: () => void
        const waitTurn1Started = new Promise<void>((resolve) => {
          turn1Started = resolve
        })
        const activityDuringAccept: string[] = []

        const processorSpy = spyOn(SessionProcessor, "create").mockImplementation(processorWithStep((createInput) => {
          const writeReply = processorReplyWriter(createInput)
          return withPreparedProcessorStep(async () => {
            callCount += 1
            activityDuringAccept.push(resolveSessionActivityStatus(session.id))
            if (callCount === 1) {
              turn1Started()
              await turn1Gate
            }
            await writeReply(`reply-${callCount}`)
            return "stop" as const
          })
        }))

        try {
          const turn1Promise = SessionPrompt.prompt({
            sessionID: session.id,
            author: "user",
            agent: "chat",
            model: testModel,
            parts: [{ type: "text", text: "Turn 1" }],
          })
          await waitTurn1Started

          // Persist an overlapping direct prompt while Turn 1 owns the Session:
          // it is stamped pendingDelivery=true and must clear cleanly in
          // beginAssistantReplyWithCommit before streaming lifecycle publishes.
          const turn2ID = Identifier.ascending("message")
          const turn2Promise = SessionPrompt.prompt({
            sessionID: session.id,
            messageID: turn2ID,
            author: "user",
            agent: "chat",
            model: testModel,
            parts: [{ type: "text", text: "Turn 2 overlapping pendingDelivery" }],
          })
          const deadline = Date.now() + 5_000
          while (true) {
            const messages = await Session.messages({ sessionID: session.id })
            const queued = messages.find((m) => m.info.id === turn2ID)
            if (queued?.info.role === "user" && queued.info.pendingDelivery === true) break
            if (Date.now() >= deadline) throw new Error("Timed out waiting for pendingDelivery user message")
            await Bun.sleep(10)
          }

          const pending = MessageStore.pendingInputCount(session.id)
          releaseTurn1()
          const [turn1Reply, turn2Reply] = await Promise.all([turn1Promise, turn2Promise])
          await SessionPrompt.waitForFinish(session.id, session.directory)

          expect(turn1Reply.info.role).toBe("assistant")
          expect(turn2Reply.info.role === "assistant" && turn2Reply.info.finish).toBe("stop")
          expect(turn2Reply.info.role === "assistant" && turn2Reply.info.acceptedInputMessageIDs).toEqual([turn2ID])
          expect(activityDuringAccept).toEqual(["active", "active"])

          expect([pending, MessageStore.pendingInputCount(session.id)]).toEqual([1, 0])
          expect((await Session.messages({ sessionID: session.id })).at(-1)?.info)
            .toMatchObject({ role: "assistant", id: turn2Reply.info.id, finish: "stop", acceptedInputMessageIDs: [turn2ID] })
          expect(resolveSessionActivityStatus(session.id)).toBe("idle")
        } finally {
          releaseTurn1()
          modelSpy.mockRestore()
          processorSpy.mockRestore()
        }
      },
    })
  }, 30_000)

  test("keeps session activity active across continue-mode standby boundary when next_turn inbox item is queued", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Continue-mode handoff continuity" })
        const modelSpy = spyOn(Provider, "getModel").mockResolvedValue(mockProviderModel())

        let callCount = 0
        let releaseTurn1!: () => void
        const turn1Gate = new Promise<void>((resolve) => {
          releaseTurn1 = resolve
        })
        let turn1Started!: () => void
        const waitTurn1Started = new Promise<void>((resolve) => {
          turn1Started = resolve
        })
        let resolveStandby!: () => void
        const waitStandby = new Promise<void>((resolve) => {
          resolveStandby = resolve
        })
        const standbyEntries: number[] = []
        using _standby = SessionLoop.TestHooks.installStandbyObserver(() => {
          standbyEntries.push(callCount)
          if (callCount >= 2) resolveStandby()
        })

        const observedOnLifecycle: Array<{ lifecycle: string; activity: string }> = []
        const observedOnInbox: Array<{ pending: number; steer: boolean; activity: string }> = []
        const unsubStatus = Bus.subscribe(SessionStatus.Event.Status, (event) => {
          if (event.properties.sessionID !== session.id) return
          observedOnLifecycle.push({
            lifecycle: event.properties.status.type,
            activity: resolveSessionActivityStatus(session.id),
          })
        })
        const unsubInbox = Bus.subscribe(SessionInbox.Event.Updated, (event) => {
          if (event.properties.sessionID !== session.id) return
          observedOnInbox.push({
            pending: event.properties.view.nextTurn.length + event.properties.view.nextStep.length,
            steer: event.properties.view.capabilities.steer,
            activity: resolveSessionActivityStatus(session.id),
          })
        })

        // Match real SessionProcessor.process() which returns "continue" on normal finish="stop" turns.
        const processorSpy = spyOn(SessionProcessor, "create").mockImplementation(processorWithStep((createInput) => {
          const writeReply = processorReplyWriter(createInput)
          return withPreparedProcessorStep(async () => {
            callCount += 1
            if (callCount === 1) {
              turn1Started()
              await turn1Gate
            }
            await writeReply(`continue-reply-${callCount}`)
            return "continue" as const
          })
        }))

        try {
          const turn1Promise = SessionPrompt.prompt({
            sessionID: session.id,
            author: "user",
            agent: "chat",
            model: testModel,
            parts: [{ type: "text", text: "Turn 1 interactive prompt" }],
          })
          await waitTurn1Started

          SessionInboxRunner.enqueueAndWake({
            sessionID: session.id,
            directory: session.directory,
            lane: "next_turn",
            model: testModel,
            parts: [{ type: "text", text: "Turn 2 queued via inbox" }],
          })

          releaseTurn1()
          const turn1Reply = await turn1Promise
          expect(turn1Reply.info.role).toBe("assistant")
          await waitStandby

          // Must never have entered standby between Turn 1 and Turn 2; only after Turn 2 settled.
          expect(standbyEntries).toEqual([2])
          expect(observedOnLifecycle).toEqual([
            { lifecycle: "streaming", activity: "active" },
            { lifecycle: "idle", activity: "active" },
            { lifecycle: "streaming", activity: "active" },
            { lifecycle: "idle", activity: "idle" },
          ])
          // Active handoff emits enqueue/claim/admit views while active and steerable;
          // enterStandby then clears execution ownership to idle before publishing the
          // final empty-queue view that withdraws steer.
          expect(observedOnInbox).toEqual([
            { pending: 1, steer: true, activity: "active" },
            { pending: 0, steer: true, activity: "active" },
            { pending: 0, steer: true, activity: "active" },
            { pending: 0, steer: false, activity: "idle" },
          ])
          expect(resolveSessionActivityStatus(session.id)).toBe("idle")
        } finally {
          unsubStatus()
          unsubInbox()
          releaseTurn1()
          await SessionPrompt.release(session.id, session.directory)
          modelSpy.mockRestore()
          processorSpy.mockRestore()
        }
      },
    })
  }, 30_000)
})

test("a successful retry releases two next_turn items to the same prompt owner", async () => {
  await using project = await memoryProject("retry-inbox")
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID } = await Session.create({ kind: "assistant", title: "Retry and queued follow-ups" })
    const user = await Session.updateMessage({
      role: "user", author: "operator", agent: "chat", sessionID, id: Identifier.ascending("message"),
      time: { created: Date.now() }, model: testModel,
    })
    await Session.updatePart({ type: "text", id: Identifier.ascending("part"), sessionID, messageID: user.id, text: "retry" })
    const now = Date.now()
    await Session.persistMessage({ info: {
      id: Identifier.ascending("message"), role: "assistant", author: "chat", agent: "chat", sessionID,
      parentID: user.id, acceptedInputMessageIDs: [user.id], ...testModel, cost: 0, finish: "error",
      time: { created: now, completed: now }, path: { cwd: project.path, root: project.path },
      tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
    }, parts: [] })
    using model = spyOn(Provider, "getModel").mockResolvedValue(mockProviderModel())
    const replies: string[] = []
    const owners = new Set<AbortSignal>()
    const complete = Promise.withResolvers<void>()
    using processor = spyOn(SessionProcessor, "create").mockImplementation(processorWithStep((createInput) => {
      const writeReply = processorReplyWriter(createInput)
      const { assistantMessage: reply, abort } = createInput
      return withPreparedProcessorStep(async () => {
        owners.add(abort)
        const parts = await MessageStore.parts(reply.parentID)
        const input = parts.find(part => part.type === "text" && part.kind !== "context")
        if (input?.type !== "text") throw new Error("Missing admitted text")
        replies.push(input.text)
        if (replies.length === 1) {
          for (const text of ["second", "third"]) {
            SessionInbox.enqueue({ sessionID, lane: "next_turn", model: testModel, parts: [{ type: "text", text }] }, { wakeup: true })
          }
        }
        await writeReply("Reply " + input.text)
        if (replies.length === 3) complete.resolve()
        return "stop"
      })
    }))
    const first = await SessionLoop.loop({ sessionID, reply_to_message_id: user.id, retry_failed_reply: true })
    expect(first.info).toMatchObject({ parentID: user.id, finish: "stop" })
    await complete.promise
    await SessionPrompt.release(sessionID, project.path)
    expect(replies).toEqual(["retry", "second", "third"])
    expect(owners.size).toBe(1)
    const history = await Session.messages({ sessionID })
    expect(history.filter(row => row.info.role === "assistant" && row.info.finish === "stop")
      .map(row => row.parts.find(part => part.type === "text")?.text)).toEqual(["Reply retry", "Reply second", "Reply third"])
  } })
}, 30000)
