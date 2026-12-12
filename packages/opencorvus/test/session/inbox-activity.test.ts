import { afterEach, expect, test } from "bun:test"
import { Bus } from "@/bus"
import { Identifier } from "@/id/id"
import { ensureMissionSession } from "@/mission/session"
import { Instance } from "@/project/instance"
import { Session, SessionStatus } from "@/session"
import { settleInboxOnLoopExit } from "@/session/conversation-turn-adapter"
import { SessionInbox } from "@/session/inbox"
import { SessionInboxRunner } from "@/session/inbox-runner"
import { SessionPromptState } from "@/session/prompt/state"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test.each(["assistant", "mission"] as const)("%s publishes the parked inbox after the originating request exits", async (kind) => {
  await using project = await memoryProject(`inbox-exit-${kind}`)
  const exit = Promise.withResolvers<void>()
  const views: SessionInbox.View[] = []
  const run = await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = kind === "mission"
        ? await ensureMissionSession({
            missionID: "inbox-exit",
            defaultCwd: project.path,
            productPillar: "work",
            heldExpertSquadIDs: ["base"],
          })
        : await Session.create({ kind, title: "Queue exit" })
      const queued = SessionInbox.enqueue({
        sessionID: session.id,
        lane: "next_turn",
        parts: [{ type: "text", text: "Inspect the report" }],
      })
      const unsubscribe = Bus.subscribe(SessionInbox.Event.Updated, ({ properties }) => {
        if (properties.sessionID === session.id) views.push(properties.view)
      })
      return {
        queued,
        unsubscribe,
        finished: exit.promise.then(() => settleInboxOnLoopExit({ session, directory: project.path })),
      }
    },
  })
  try {
    exit.resolve()
    await run.finished
    expect(views).toMatchObject([{
      revision: run.queued.view.revision,
      nextTurn: [{ id: run.queued.item.id }],
      parked: true,
      capabilities: { resume: true },
    }])
  } finally {
    run.unsubscribe()
  }
})

test("inbox stays steerable between assistant steps and parks at standby", async () => {
  await using project = await memoryProject("inbox-activity")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Preparing step" })
      const other = await Session.create({ kind: "assistant", title: "Parked" })
      const sessionID = session.id
      const user = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID,
        role: "user",
        author: "user",
        agent: "work",
        model: { providerID: "test", modelID: "inbox-activity" },
        time: { created: Date.now() },
      })
      const owner = SessionPromptState.start(sessionID, project.path)
      if (!owner) throw new Error("Expected a local prompt owner")
      try {
        SessionStatus.beginExecutionOccurrence(sessionID, user.id, owner)
        await SessionStatus.set(sessionID, { type: "streaming" }, { promptGenerationOwner: owner })
        const parts = [{ type: "text" as const, text: "Also report returns" }]
        const queued = SessionInbox.enqueue({ sessionID, parts, lane: "next_turn" })
        expect(queued.view).toMatchObject({ parked: false, capabilities: { steer: true } })
        expect(SessionInbox.enqueue({ sessionID: other.id, parts, lane: "next_turn" }).view.parked).toBe(true)
        const sent = SessionInboxRunner.sendNow({ sessionID, directory: project.path, itemID: queued.item.id })
        expect(sent).toMatchObject({ mode: "steered", view: { nextStep: [{ id: queued.item.id }] } })
        await SessionStatus.settleAcceptedExecutionOccurrence(sessionID, owner)
        expect(SessionInbox.view(sessionID)).toMatchObject({ parked: true, capabilities: { resume: true } })
      } finally {
        await SessionPromptState.finish(sessionID, owner, project.path)
      }
    },
  })
})
