import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { Bus } from "@/bus"
import { EffectiveConfig } from "@/config/effective"
import { Identifier } from "@/id/id"
import { ProjectMemory } from "@/memory/project-memory"
import { ProjectMemoryOrganizer } from "@/memory/project-memory-organizer"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Database } from "@/storage/db"
import type { Message } from "@/session/message"
import { configurePermissionProject, startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function waitFor(predicate: () => boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("condition did not settle in time")
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

function userMessage(sessionID: string, text: string) {
  const info: Message.User = {
    id: Identifier.ascending("message"),
    sessionID,
    role: "user",
    author: "user",
    agent: "assistant",
    model: { providerID: "test", modelID: "organizer-background" },
    time: { created: Date.now() },
    extra: ProjectMemory.userInputExtra({ surface: "test.prompt", literalText: text }),
  }
  const part: Message.TextPart = {
    id: Identifier.ascending("part"),
    sessionID,
    messageID: info.id,
    type: "text",
    text,
    kind: "user_content",
    source: "user",
  }
  return { info, parts: [part] }
}

describe("organizer runs behind the request, not inside it", () => {
  test("an incomplete decision retains the committed memory and pending prefix for retry", async () => {
    await using project = await memoryProject("organizer-incomplete")
    const provider = startControlledStreamingProvider({
      autoRelease: true, finishReasons: ["stop", "length", "content_filter", "stop"],
    })
    try {
      const model = { providerID: "local-memory", modelID: "session-prompt-owner-model" }
      await configurePermissionProject(project.path, model, provider.apiURL)
      await Instance.provide({ directory: project.path, fn: async () => {
        const projectID = Instance.project.id
        const session = await Session.create({ kind: "assistant", title: "Durable instructions" })
        const first = userMessage(session.id, "Keep the signed report in the archive.")
        await Session.persistMessage(first)
        expect(await ProjectMemoryOrganizer.run()).toMatchObject({ revision: 1, coveredOccurrenceIDs: [first.info.id] })
        const saved = ProjectMemory.read(projectID)
        const next = userMessage(session.id, "Use the east office archive.")
        const correction = userMessage(session.id, "Correction: use the west office.")
        await Session.persistMessage(next)
        await Session.persistMessage(correction)
        const ids = [next.info.id, correction.info.id]
        for (const reason of ["length", "content-filter"]) {
          const attempt = await ProjectMemoryOrganizer.run().catch(error => error)
          expect(ProjectMemory.read(projectID)).toMatchObject({
            status: "retry_wait", revision: 1, content: saved.content, pendingCount: 2,
          })
          expect(ProjectMemory.pending(projectID).map(row => row.occurrenceID)).toEqual(ids)
          expect(attempt).toMatchObject({ message: expect.stringContaining(reason) })
        }
        expect(await ProjectMemoryOrganizer.run()).toMatchObject({ revision: 2, coveredOccurrenceIDs: ids })
        expect(ProjectMemory.read(projectID)).toMatchObject({ status: "idle", revision: 2, pendingCount: 0 })
        expect(provider.requests.map(request => request.kind)).toEqual(["memory", "memory", "memory", "memory"])
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 60_000)

  test.each(["automatic", "paused"])("startup resumes an abandoned lease with %s delivery", async (delivery) => {
    await using project = await memoryProject("abandoned-organizer")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectID = Instance.project.id
        const session = await Session.create({
          kind: "assistant",
          title: "Recover a durable handoff",
          metadata: { configOverlay: { model: null } },
        })
        const input = userMessage(session.id, "Keep the signed invoice in the current archive.")
        await Session.persistMessage(input)
        await waitFor(() => Bus.TestHooks.outbox().length === 0)
        const lease = Database.immediateTransaction((db) =>
          ProjectMemory.beginOrganizerAttemptInTransaction(db, {
            projectID, leaseID: "previous-runtime", expectedRevision: 0, leaseTtlMs: 1_500,
          }),
        )!
        ProjectMemoryOrganizer.init()
        await waitFor(() => Bus.TestHooks.outbox().length === 0)
        expect(ProjectMemory.readForOrganization(projectID).snapshot.organizerLease).toEqual(lease)
        if (delivery === "paused") {
          using _pause = Bus.TestHooks.suppressAutomaticDurableDrain()
          const wakeups = () =>
            Bus.TestHooks.outbox().filter((row) => row.event_type === ProjectMemory.Event.OrganizationRequested.type)
          await waitFor(() => wakeups().length > 0, 6_000)
          expect(ProjectMemory.read(projectID)).toMatchObject({ status: "retry_wait", pendingCount: 1 })
          expect(wakeups().map((row) => row.project_id)).toEqual([projectID])
        }
        if (delivery === "paused") Bus.resumeDurablePublications()
        await waitFor(() => ProjectMemory.read(projectID).status === "unavailable", 6_000)
        const current = ProjectMemory.read(projectID)
        expect(current.timeUpdated).toBeGreaterThanOrEqual(lease.expiresAt)
        expect(current).toMatchObject({
          status: "unavailable", pendingCount: 1, droppedPendingCount: 0,
        })
        expect(ProjectMemory.readForOrganization(projectID).snapshot).toMatchObject({
          status: "unavailable",
          unavailableGeneration: expect.stringContaining(input.info.id),
        })
        expect(ProjectMemory.pending(projectID).map((row) => row.occurrenceID)).toEqual([input.info.id])
      },
    })
  }, 30_000)

  test("a peer that finishes first retains its committed revision past the original deadline", async () => {
    await using project = await memoryProject("organizer-peer")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectID = Instance.project.id
        const session = await Session.create({ kind: "assistant", title: "Peer handoff" })
        const input = userMessage(session.id, "Archive the delivery receipts in the east office.")
        await Session.persistMessage(input)
        await waitFor(() => Bus.TestHooks.outbox().length === 0)
        const lease = Database.immediateTransaction((db) =>
          ProjectMemory.beginOrganizerAttemptInTransaction(db, {
            projectID, leaseID: "active-writer", expectedRevision: 0, leaseTtlMs: 1_500,
          }),
        )!
        ProjectMemoryOrganizer.init()
        expect(await ProjectMemoryOrganizer.run({ projectID })).toEqual({ status: "organizing", revision: 0 })
        const markdown = "# Receipts\n\nThe east office holds the original delivery receipts."
        const result = Database.immediateTransaction((db) =>
          ProjectMemory.commitOrganizationInTransaction(db, {
            projectID, leaseID: lease.id, baseRevision: 0, coveredOccurrenceIDs: [input.info.id], markdown,
          }),
        )
        expect(result).toMatchObject({ revision: 1, coveredOccurrenceIDs: [input.info.id] })
        await Bun.sleep(Math.max(0, lease.expiresAt - Date.now()) + 100)
        expect(ProjectMemory.read(projectID)).toMatchObject({
          status: "idle", revision: 1, content: markdown + "\n", pendingCount: 0,
        })
      },
    })
  }, 30_000)

  test("a user message's own settlement does not wait for the organizer's turn", async () => {
    await using project = await memoryProject()

    let releaseOrganizer!: () => void
    const organizerHeld = new Promise<void>((resolve) => {
      releaseOrganizer = resolve
    })
    let organizerEntered = false
    const configSpy = spyOn(EffectiveConfig, "effective").mockImplementation(async () => {
      organizerEntered = true
      // Hold the organizer where its model turn would run. The message that
      // triggered it must settle while this is held — awaiting the turn inside
      // the durable delivery is exactly what coupled a session's HTTP
      // settlement to model latency.
      await organizerHeld
      return {} as never
    })
    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          ProjectMemoryOrganizer.init()
          const session = await Session.create({ kind: "assistant", title: "Organizer decoupling" })
          const settled = Session.persistMessage(userMessage(session.id, "Remember this input"))
          await Promise.race([
            settled,
            new Promise((_resolve, reject) =>
              setTimeout(() => reject(new Error("message settlement waited on the organizer")), 8_000),
            ),
          ])

          // The organizer really was triggered by that message and is running
          // in the background right now.
          await waitFor(() => organizerEntered)

          // Releasing it lets the run settle through its own durable states —
          // with an empty effective config the model is unresolvable, which is
          // the deterministic `unavailable` settlement.
          releaseOrganizer()
          await waitFor(() => ProjectMemory.read(Instance.project.id).status === "unavailable")
        },
      })
    } finally {
      releaseOrganizer()
      configSpy.mockRestore()
    }
  }, 60_000)
})
