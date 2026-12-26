import { afterEach, describe, expect, test } from "bun:test"
import { Bus } from "@/bus"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionInbox } from "@/session/inbox"
import { SessionInboxRunner } from "@/session/inbox-runner"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionPromptOwnerTable } from "@/session/session.sql"
import { Database } from "@/storage/db"
import { Filesystem } from "@/util/filesystem"
import { configurePermissionProject, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { holdPromptOwner } from "./fixture/session-prompt-owner"

afterEach(resetMemoryDatabase)

function insertDeadPeerOwner(input: {
  sessionID: string
  projectID: string
  directory: string
  inboxWakeSeq?: number
}) {
  const generation = Identifier.ascending("call")
  Database.immediateTransaction((db) => {
    db.insert(SessionPromptOwnerTable)
      .values({
        session_id: input.sessionID,
        project_id: input.projectID,
        directory: Filesystem.resolve(input.directory),
        generation,
        owner_pid: 999_999,
        owner_process_instance_id: "dead-peer-process-instance",
        owner_occurrence_id: "dead-peer-occurrence",
        time_acquired: Date.now() - 60_000,
        active_input_message_id: null,
        inbox_closing: false,
        inbox_wake_seq: input.inboxWakeSeq ?? 0,
      })
      .run()
  })
  return generation
}

describe("Phase 2C real-machine QA remediation contracts", () => {
  test("R2-07: resumeParked, enqueueAndWake, sendNow, and replay transfer wake past a dead process owner and drain immediately", async () => {
    await using project = await memoryProject()
    const provider = startControlledStreamingProvider({ autoRelease: true })
    const model = { providerID: "qa-phase2c-inbox", modelID: "controlled-chat" }
    try {
      await configurePermissionProject(project.path, model, provider.apiURL)
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          using _deadPeer = SessionPromptOwner.TestHooks.installOwnerObservation((authority) =>
            authority.owner_process_instance_id === "dead-peer-process-instance" ? "dead_or_reused" : "exact_live",
          )

          // 1. Cold restart with dead owner row + parked inbox item -> resumeParked must drain immediately.
          const resumeSession = await Session.create({ kind: "assistant", title: "Dead owner resume" })
          const parked = SessionInbox.enqueue(
            {
              sessionID: resumeSession.id,
              model,
              agent: "chat",
              parts: [{ type: "text", text: "Drain after dead owner crash" }],
            },
            { wakeup: false },
          )
          const deadGen = insertDeadPeerOwner({
            sessionID: resumeSession.id,
            projectID: resumeSession.projectID,
            directory: resumeSession.directory,
          })

          const resumed = SessionInboxRunner.resumeParked({
            sessionID: resumeSession.id,
            directory: resumeSession.directory,
          })
          expect(resumed.resumed).toBe(true)
          expect(resumed.view.parked).toBe(false)
          expect(SessionPromptOwner.pendingHandoff(resumeSession.id)).toBe(parked.view.revision)

          await SessionInboxRunner.waitForDrainForTest(resumeSession.id)
          const history = await Session.messages({ sessionID: resumeSession.id })
          expect(history.map((row) => row.parts.find((part) => part.type === "text")?.text)).toEqual([
            "Drain after dead owner crash",
            "provider reply 1",
          ])
          expect(SessionInbox.view(resumeSession.id)).toMatchObject({
            parked: false,
            nextTurn: [],
            nextStep: [],
          })
          const activeAfter = SessionPromptOwner.current(resumeSession.id)
          if (activeAfter) {
            expect(activeAfter.generation === deadGen).toBe(false)
          }

          // 2. Dead owner row carrying a pre-crash wake transfers cleanly on deduplicated replay.
          const replaySession = await Session.create({ kind: "assistant", title: "Dead owner replay" })
          const queued = SessionInbox.enqueue(
            {
              sessionID: replaySession.id,
              requestID: "req-dead-replay",
              model,
              agent: "chat",
              parts: [{ type: "text", text: "Replay after dead owner" }],
            },
            { wakeup: false },
          )
          insertDeadPeerOwner({
            sessionID: replaySession.id,
            projectID: replaySession.projectID,
            directory: replaySession.directory,
            inboxWakeSeq: queued.view.revision,
          })

          const replayed = SessionInboxRunner.enqueueAndWake({
            sessionID: replaySession.id,
            directory: replaySession.directory,
            requestID: "req-dead-replay",
            model,
            agent: "chat",
            parts: [{ type: "text", text: "Replay after dead owner" }],
          })
          expect(replayed.deduplicated).toBe(true)
          await SessionInboxRunner.waitForDrainForTest(replaySession.id)
          const replayHistory = await Session.messages({ sessionID: replaySession.id })
          expect(replayHistory.map((row) => row.parts.find((part) => part.type === "text")?.text)).toEqual([
            "Replay after dead owner",
            "provider reply 2",
          ])
        },
      })
    } finally {
      provider.server.stop(true)
    }
  }, 60_000)

  test("F-24: publishCurrentView deduplicates identical parked snapshots with monotonic timestamps and updateAfter detects parked transitions on unchanged revision", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Inbox parked transition" })
        const events: Array<{ revision: number; parked: boolean; steer: boolean; resume: boolean; updatedAt: number }> = []
        const unsub = Bus.subscribe(SessionInbox.Event.Updated, (event) => {
          if (event.properties.sessionID !== session.id) return
          events.push({
            revision: event.properties.view.revision,
            parked: event.properties.view.parked,
            steer: event.properties.view.capabilities.steer,
            resume: event.properties.view.capabilities.resume,
            updatedAt: event.properties.updatedAt,
          })
        })
        try {
          {
            using _owner = holdPromptOwner(session.id)
            const authority = SessionPromptOwner.current(session.id)!
            SessionPromptOwner.setExecutionInput(authority, "msg_active_1")
            SessionInbox.enqueue(
              {
                sessionID: session.id,
                parts: [{ type: "text", text: "Queued while active" }],
              },
              { wakeup: false },
            )
            // Snapshot while running (parked: false, steer: true, resume: false).
            const activeView = SessionInbox.view(session.id)
            expect(activeView.parked).toBe(false)
            expect(activeView.capabilities.steer).toBe(true)
          }

          // After owner releases (e.g. loop exit then abortSession), publishCurrentView + ifChanged emits parked: true ONCE.
          const first = SessionInbox.publishCurrentView(session.id)
          const second = SessionInbox.publishCurrentView(session.id, { ifChanged: true })
          expect(first.parked).toBe(true)
          expect(second).toEqual(first)

          // Wait one microtask for Bus delivery.
          await Promise.resolve()
          const parkedEvents = events.filter((entry) => entry.parked)
          expect(parkedEvents).toHaveLength(1)
          expect(events.length).toBe(2)
          expect(events[1]!.updatedAt).toBeGreaterThan(events[0]!.updatedAt)

          // Peer SSE cursor tracking detects parked/steer/resume flip even at the same revision.
          const peerDelta = SessionInbox.updateAfter(session.id, {
            revision: first.revision,
            parked: false,
            steer: true,
            resume: false,
          })
          expect(peerDelta?.view).toMatchObject({
            revision: first.revision,
            parked: true,
            capabilities: { steer: false, resume: true },
          })
        } finally {
          unsub()
        }
      },
    })
  })
})
